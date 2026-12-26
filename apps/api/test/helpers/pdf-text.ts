import { inflateSync } from 'node:zlib';

/**
 * Just enough PDF reading to check what a PDFKit document prints: PDFKit
 * writes text as glyph ids of an embedded font subset, so the bytes never
 * contain the text itself. This maps each glyph back through the font's
 * ToUnicode CMap, line by line. Test-only; it understands PDFKit's output,
 * not PDF in general, and throws rather than guess if it finds no text.
 */
interface PdfObject {
  dict: string;
  stream?: Buffer;
}

function readObjects(pdf: Buffer): Map<number, PdfObject> {
  const text = pdf.toString('latin1');
  const objects = new Map<number, PdfObject>();
  const header = /(\d+) 0 obj\s*/g;
  let match: RegExpExecArray | null;
  while ((match = header.exec(text))) {
    const start = match.index + match[0].length;
    const streamStart = /stream\r?\n/.exec(text.slice(start));
    const end = text.indexOf('endobj', start);
    if (!streamStart || start + streamStart.index > end) {
      objects.set(Number(match[1]), { dict: text.slice(start, end) });
      header.lastIndex = end;
      continue;
    }
    const dict = text.slice(start, start + streamStart.index);
    const length = Number(/\/Length (\d+)/.exec(dict)?.[1]);
    const dataStart = start + streamStart.index + streamStart[0].length;
    const raw = pdf.subarray(dataStart, dataStart + length);
    objects.set(Number(match[1]), {
      dict,
      stream: dict.includes('/FlateDecode') ? inflateSync(raw) : raw,
    });
    header.lastIndex = text.indexOf('endobj', dataStart + length);
  }
  return objects;
}

function hexCodes(hex: string): number[] {
  const codes: number[] = [];
  for (let i = 0; i + 4 <= hex.length; i += 4)
    codes.push(Number.parseInt(hex.slice(i, i + 4), 16));
  return codes;
}

function parseCMap(source: string): Map<number, string> {
  const map = new Map<number, string>();
  const unicode = (hex: string) =>
    String.fromCodePoint(...hexCodes(hex.replace(/\s/g, '')));
  for (const [, body] of source.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const [, from, to, list, single] of body!.matchAll(
      /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:\[([^\]]*)\]|<([0-9a-fA-F]+)>)/g,
    )) {
      const first = Number.parseInt(from!, 16);
      const last = Number.parseInt(to!, 16);
      if (list !== undefined) {
        // A ligature maps to several characters, written with spaces: "fi" is
        // <0066 0069>. Skipping one would shift every glyph after it.
        const targets = [...list.matchAll(/<([0-9a-fA-F\s]+)>/g)];
        targets.forEach(([, hex], index) =>
          map.set(first + index, unicode(hex!)),
        );
      } else {
        const base = Number.parseInt(single!, 16);
        for (let code = first; code <= last; code++)
          map.set(code, String.fromCodePoint(base + code - first));
      }
    }
  }
  for (const [, body] of source.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
    for (const [, code, hex] of body!.matchAll(
      /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g,
    ))
      map.set(Number.parseInt(code!, 16), unicode(hex!));
  return map;
}

/** The PDF's text, one line per PDFKit text operation, in page order. */
export function pdfText(pdf: Buffer): string {
  const objects = readObjects(pdf);
  const fonts = new Map<string, Map<number, string>>();
  for (const object of objects.values())
    for (const [, name, ref] of object.dict.matchAll(/\/(F\d+) (\d+) 0 R/g)) {
      const font = objects.get(Number(ref));
      const toUnicode = /\/ToUnicode (\d+) 0 R/.exec(font?.dict ?? '')?.[1];
      const cmap = toUnicode && objects.get(Number(toUnicode))?.stream;
      if (cmap) fonts.set(name!, parseCMap(cmap.toString('latin1')));
    }
  const lines: string[] = [];
  const pages = [...objects.values()].filter((object) =>
    /\/Type \/Page\b/.test(object.dict),
  );
  for (const page of pages) {
    const contents = /\/Contents (\d+) 0 R/.exec(page.dict)?.[1];
    const stream = contents && objects.get(Number(contents))?.stream;
    if (!stream) continue;
    let font: Map<number, string> | undefined;
    for (const [, name, array, single] of stream
      .toString('latin1')
      .matchAll(
        /\/(F\d+) [\d.]+ Tf|\[((?:[^\]])*)\] TJ|<([0-9a-fA-F]*)> Tj/g,
      )) {
      if (name) {
        font = fonts.get(name);
        continue;
      }
      if (!font) throw new Error('Text drawn before a known font');
      const hex =
        array !== undefined
          ? [...array.matchAll(/<([0-9a-fA-F]*)>/g)].map(([, h]) => h).join('')
          : single!;
      lines.push(
        hexCodes(hex)
          .map((code) => font!.get(code) ?? '�')
          .join(''),
      );
    }
  }
  if (!lines.length) throw new Error('No text found in the PDF');
  return lines.join('\n');
}
