import { Worker } from 'node:worker_threads';

import {
  ImportFileError,
  importLimits,
  type ImportFileErrorCode,
} from './limits.js';
import { readCsvWorkbook, type ParsedWorkbook } from './workbook.js';

export type UploadKind = 'xlsx' | 'csv';

let activeParses = 0;

const runningFromSource = import.meta.url.endsWith('.ts');
const workerUrl = new URL(
  runningFromSource ? './xlsx-worker.ts' : './xlsx-worker.js',
  import.meta.url,
);

type WorkerReply =
  | { ok: true; workbook: ParsedWorkbook }
  | { ok: false; code: ImportFileErrorCode };

/**
 * Parses an untrusted .xlsx in a resource-limited worker thread with a hard
 * timeout, so a hostile file cannot block or exhaust the API process.
 */
export function readXlsxInWorker(bytes: Uint8Array): Promise<ParsedWorkbook> {
  if (activeParses >= importLimits.concurrentParses)
    return Promise.reject(new ImportFileError('BUSY'));
  activeParses++;
  return new Promise<ParsedWorkbook>((resolve, reject) => {
    const worker = new Worker(workerUrl, {
      // Development and tests run TypeScript sources through tsx.
      execArgv: runningFromSource ? ['--import', 'tsx'] : [],
      env: {},
      stdout: true,
      stderr: true,
      resourceLimits: {
        maxOldGenerationSizeMb: importLimits.workerOldGenerationMb,
        maxYoungGenerationSizeMb: importLimits.workerYoungGenerationMb,
        stackSizeMb: importLimits.workerStackMb,
      },
    });
    let settled = false;
    const finish = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(startup);
      clearTimeout(parsing);
      activeParses--;
      void worker.terminate();
      outcome();
    };
    const fail = (code: ImportFileErrorCode) =>
      finish(() => reject(new ImportFileError(code)));
    let parsing: NodeJS.Timeout | undefined;
    const startup = setTimeout(
      () => fail('TIMEOUT'),
      importLimits.workerStartupTimeoutMs,
    );
    worker.once('online', () => {
      clearTimeout(startup);
      parsing = setTimeout(() => fail('TIMEOUT'), importLimits.workerTimeoutMs);
      worker.postMessage(bytes);
    });
    worker.once('message', (reply: WorkerReply) =>
      reply.ok ? finish(() => resolve(reply.workbook)) : fail(reply.code),
    );
    worker.once('error', (error: NodeJS.ErrnoException) =>
      fail(
        error.code === 'ERR_WORKER_OUT_OF_MEMORY'
          ? 'TOO_COMPLEX'
          : 'XML_INVALID',
      ),
    );
    worker.once('exit', () => fail('XML_INVALID'));
  });
}

export function uploadKind(
  contentType: string | undefined,
  fileName: string,
): UploadKind {
  const type = (contentType ?? '').split(';')[0]!.trim().toLowerCase();
  if (type === 'text/csv' || /\.csv$/i.test(fileName)) return 'csv';
  return 'xlsx';
}

export async function readUpload(
  bytes: Uint8Array,
  kind: UploadKind,
  readXlsx: (bytes: Uint8Array) => Promise<ParsedWorkbook> = readXlsxInWorker,
): Promise<ParsedWorkbook> {
  if (bytes.length === 0) throw new ImportFileError('EMPTY_FILE');
  if (bytes.length > importLimits.uploadBytes)
    throw new ImportFileError('FILE_TOO_LARGE');
  return kind === 'csv' ? readCsvWorkbook(bytes) : readXlsx(bytes);
}
