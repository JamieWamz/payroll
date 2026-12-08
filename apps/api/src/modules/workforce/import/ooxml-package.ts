import { Inflate } from 'fflate';
import { SaxesParser } from 'saxes';

import { ImportFileError, importLimits } from './limits.js';

/*
 * Shared, read-only access to Office Open XML packages (.xlsx and .docx):
 * a ZIP directory reader that counts real inflated bytes instead of trusting
 * sizes declared inside the ZIP, and an XML parser that rejects any DOCTYPE
 * or entity declaration. Moved unchanged from xlsx-reader.ts (ADR 0022).
 */

export interface ZipEntry {
  readonly name: string;
  readonly method: number;
  readonly compressedSize: number;
  readonly declaredSize: number;
  readonly localOffset: number;
}

export interface InflateBudget {
  total: number;
}

export const u16 = (data: Uint8Array, offset: number) =>
  data[offset]! | (data[offset + 1]! << 8);
export const u32 = (data: Uint8Array, offset: number) =>
  (data[offset]! |
    (data[offset + 1]! << 8) |
    (data[offset + 2]! << 16) |
    (data[offset + 3]! << 24)) >>>
  0;

function assertRange(data: Uint8Array, start: number, length: number) {
  if (start < 0 || length < 0 || start + length > data.length)
    throw new ImportFileError('ZIP_INVALID');
}

export function readZipDirectory(data: Uint8Array): Map<string, ZipEntry> {
  let eocd = -1;
  for (
    let offset = data.length - 22;
    offset >= Math.max(0, data.length - 22 - 65_535);
    offset--
  ) {
    if (u32(data, offset) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new ImportFileError('ZIP_INVALID');
  const count = u16(data, eocd + 10);
  const directorySize = u32(data, eocd + 12);
  const directoryOffset = u32(data, eocd + 16);
  // ZIP64 markers: a real employee workbook never needs ZIP64.
  if (
    count === 0xffff ||
    directorySize === 0xffffffff ||
    directoryOffset === 0xffffffff
  )
    throw new ImportFileError('ZIP_INVALID');
  if (count > importLimits.zipEntries)
    throw new ImportFileError('ZIP_TOO_MANY_ENTRIES');
  assertRange(data, directoryOffset, directorySize);

  const entries = new Map<string, ZipEntry>();
  const names = new TextDecoder('utf-8');
  let offset = directoryOffset;
  for (let index = 0; index < count; index++) {
    assertRange(data, offset, 46);
    if (u32(data, offset) !== 0x02014b50)
      throw new ImportFileError('ZIP_INVALID');
    const flags = u16(data, offset + 8);
    const nameLength = u16(data, offset + 28);
    const extraLength = u16(data, offset + 30);
    const commentLength = u16(data, offset + 32);
    assertRange(data, offset + 46, nameLength);
    const name = names.decode(
      data.subarray(offset + 46, offset + 46 + nameLength),
    );
    if (flags & 0x1) throw new ImportFileError('ZIP_ENCRYPTED');
    if (entries.has(name)) throw new ImportFileError('ZIP_INVALID');
    entries.set(name, {
      name,
      method: u16(data, offset + 10),
      compressedSize: u32(data, offset + 20),
      declaredSize: u32(data, offset + 24),
      localOffset: u32(data, offset + 42),
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

export function inflateEntry(
  data: Uint8Array,
  entry: ZipEntry,
  budget: InflateBudget,
): Uint8Array {
  const local = entry.localOffset;
  assertRange(data, local, 30);
  if (u32(data, local) !== 0x04034b50) throw new ImportFileError('ZIP_INVALID');
  const start = local + 30 + u16(data, local + 26) + u16(data, local + 28);
  assertRange(data, start, entry.compressedSize);
  const compressed = data.subarray(start, start + entry.compressedSize);
  const limit = Math.min(
    importLimits.entryInflatedBytes,
    Math.max(entry.compressedSize, 1) * importLimits.compressionRatio,
  );
  const count = (length: number, produced: number) => {
    budget.total += length;
    if (produced > importLimits.entryInflatedBytes)
      throw new ImportFileError('ZIP_TOO_LARGE');
    if (produced > limit) throw new ImportFileError('ZIP_RATIO');
    if (budget.total > importLimits.totalInflatedBytes)
      throw new ImportFileError('ZIP_TOO_LARGE');
  };

  if (entry.method === 0) {
    count(compressed.length, compressed.length);
    return compressed.slice();
  }
  if (entry.method !== 8) throw new ImportFileError('ZIP_INVALID');
  if (entry.declaredSize > importLimits.entryInflatedBytes)
    throw new ImportFileError('ZIP_TOO_LARGE');
  if (entry.declaredSize > limit) throw new ImportFileError('ZIP_RATIO');

  const chunks: Uint8Array[] = [];
  let produced = 0;
  const inflater = new Inflate((chunk) => {
    produced += chunk.length;
    count(chunk.length, produced);
    chunks.push(chunk.slice());
  });
  try {
    const step = importLimits.inflateChunkBytes;
    if (!compressed.length) inflater.push(new Uint8Array(0), true);
    for (let at = 0; at < compressed.length; at += step)
      inflater.push(
        compressed.subarray(at, Math.min(at + step, compressed.length)),
        at + step >= compressed.length,
      );
  } catch (error) {
    if (error instanceof ImportFileError) throw error;
    throw new ImportFileError('ZIP_INVALID');
  }
  const output = new Uint8Array(produced);
  let at = 0;
  for (const chunk of chunks) {
    output.set(chunk, at);
    at += chunk.length;
  }
  return output;
}

export type XmlAttributes = Readonly<Record<string, string>>;

export interface XmlHandlers {
  open?: (name: string, attributes: XmlAttributes) => void;
  text?: (text: string) => void;
  close?: (name: string) => void;
}

export const localName = (name: string) => name.slice(name.indexOf(':') + 1);

export function attribute(attributes: XmlAttributes, name: string) {
  if (name in attributes) return attributes[name];
  for (const [key, value] of Object.entries(attributes))
    if (localName(key) === name) return value;
  return undefined;
}

export function parseXml(bytes: Uint8Array, handlers: XmlHandlers) {
  let xml: string;
  try {
    xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ImportFileError('XML_INVALID');
  }
  if (/<!DOCTYPE/i.test(xml) || /<!ENTITY/i.test(xml))
    throw new ImportFileError('XML_DOCTYPE');
  const parser = new SaxesParser({ xmlns: false, position: false });
  parser.on('doctype', () => {
    throw new ImportFileError('XML_DOCTYPE');
  });
  parser.on('error', () => {
    throw new ImportFileError('XML_INVALID');
  });
  parser.on('opentag', (tag) =>
    handlers.open?.(
      localName(tag.name),
      tag.attributes as Record<string, string>,
    ),
  );
  if (handlers.text) {
    const text = handlers.text;
    parser.on('text', text);
    parser.on('cdata', text);
  }
  parser.on('closetag', (tag) => handlers.close?.(localName(tag.name)));
  try {
    parser.write(xml).close();
  } catch (error) {
    if (error instanceof ImportFileError) throw error;
    throw new ImportFileError('XML_INVALID');
  }
}

export function resolvePart(base: string, target: string) {
  const parts = (
    target.startsWith('/') ? target.slice(1) : `${base}/${target}`
  ).split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (part === '..') resolved.pop();
    else if (part && part !== '.') resolved.push(part);
  }
  return resolved.join('/');
}

/** The first bytes of a legacy OLE file (.xls, .doc) or an encrypted package. */
export function isOleFile(input: Uint8Array): boolean {
  return (
    input.length >= 4 &&
    input[0] === 0xd0 &&
    input[1] === 0xcf &&
    input[2] === 0x11 &&
    input[3] === 0xe0
  );
}

export interface OpenPackage {
  readonly entries: Map<string, ZipEntry>;
  /** Inflates one part within the shared budget; undefined when absent. */
  readonly read: (name: string) => Uint8Array | undefined;
}

export function openPackage(input: Uint8Array): OpenPackage {
  const entries = readZipDirectory(input);
  const budget: InflateBudget = { total: 0 };
  return {
    entries,
    read: (name) => {
      const entry = entries.get(name);
      return entry ? inflateEntry(input, entry, budget) : undefined;
    },
  };
}
