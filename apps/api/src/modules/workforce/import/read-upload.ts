import { Worker } from 'node:worker_threads';

import {
  ImportFileError,
  importLimits,
  type ImportFileErrorCode,
} from './limits.js';
import {
  readCsvWorkbook,
  type ImportFileKind,
  type ParsedWorkbook,
} from './workbook.js';

export type UploadKind = ImportFileKind;

let activeParses = 0;
let activePdfParses = 0;

const runningFromSource = import.meta.url.endsWith('.ts');
const workerUrl = new URL(
  runningFromSource ? './import-worker.ts' : './import-worker.js',
  import.meta.url,
);

type WorkerReply =
  | { ok: true; workbook: ParsedWorkbook }
  | { ok: false; code: ImportFileErrorCode };

/**
 * Parses an untrusted .xlsx, .docx or .pdf in a resource-limited worker
 * thread with a hard timeout, so a hostile file cannot block or exhaust the
 * API process.
 */
export function readInWorker(
  bytes: Uint8Array,
  kind: Exclude<UploadKind, 'csv'>,
): Promise<ParsedWorkbook> {
  if (
    activeParses >= importLimits.concurrentParses ||
    (kind === 'pdf' && activePdfParses >= importLimits.concurrentPdfParses)
  )
    return Promise.reject(new ImportFileError('BUSY'));
  activeParses++;
  if (kind === 'pdf') activePdfParses++;
  return new Promise<ParsedWorkbook>((resolve, reject) => {
    const worker = new Worker(workerUrl, {
      // Development and tests run TypeScript sources through tsx.
      execArgv: runningFromSource ? ['--import', 'tsx'] : [],
      env: {},
      stdout: true,
      stderr: true,
      resourceLimits: {
        maxOldGenerationSizeMb:
          kind === 'pdf'
            ? importLimits.pdfWorkerOldGenerationMb
            : importLimits.workerOldGenerationMb,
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
      if (kind === 'pdf') activePdfParses--;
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
      parsing = setTimeout(
        () => fail('TIMEOUT'),
        kind === 'pdf'
          ? importLimits.pdfWorkerTimeoutMs
          : importLimits.workerTimeoutMs,
      );
      worker.postMessage({ kind, bytes });
    });
    worker.once('message', (reply: WorkerReply) =>
      reply.ok ? finish(() => resolve(reply.workbook)) : fail(reply.code),
    );
    worker.once('error', (error: NodeJS.ErrnoException) =>
      fail(
        error.code === 'ERR_WORKER_OUT_OF_MEMORY'
          ? 'TOO_COMPLEX'
          : kind === 'pdf'
            ? 'PDF_INVALID'
            : 'XML_INVALID',
      ),
    );
    worker.once('exit', () =>
      fail(kind === 'pdf' ? 'PDF_INVALID' : 'XML_INVALID'),
    );
  });
}

/** The Excel reader in its worker (kept for the existing callers and tests). */
export function readXlsxInWorker(bytes: Uint8Array): Promise<ParsedWorkbook> {
  return readInWorker(bytes, 'xlsx');
}

const contentTypes: Readonly<Record<string, UploadKind>> = {
  'text/csv': 'csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    'docx',
  'application/pdf': 'pdf',
};

export function uploadKind(
  contentType: string | undefined,
  fileName: string,
): UploadKind {
  const type = (contentType ?? '').split(';')[0]!.trim().toLowerCase();
  const byType = contentTypes[type];
  if (byType) return byType;
  if (/\.csv$/i.test(fileName)) return 'csv';
  if (/\.docx$/i.test(fileName)) return 'docx';
  if (/\.pdf$/i.test(fileName)) return 'pdf';
  return 'xlsx';
}

export async function readUpload(
  bytes: Uint8Array,
  kind: UploadKind,
  readFile: (
    bytes: Uint8Array,
    kind: Exclude<UploadKind, 'csv'>,
  ) => Promise<ParsedWorkbook> = readInWorker,
): Promise<ParsedWorkbook> {
  if (bytes.length === 0) throw new ImportFileError('EMPTY_FILE');
  if (bytes.length > importLimits.uploadBytes)
    throw new ImportFileError('FILE_TOO_LARGE');
  return kind === 'csv' ? readCsvWorkbook(bytes) : readFile(bytes, kind);
}
