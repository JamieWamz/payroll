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
      workerData: { kind },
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
    // PDF.js decodes into memory the worker's heap limit does not cover, so
    // the process itself is watched while a PDF is read. The baseline is
    // taken once the worker has loaded its code, so the budget measures
    // reading the file, not loading PDF.js.
    let watchdog: NodeJS.Timeout | undefined;
    const watch = () => {
      if (kind !== 'pdf') return;
      const baseline = process.memoryUsage.rss();
      watchdog = setInterval(() => {
        if (
          process.memoryUsage.rss() - baseline >
          importLimits.pdfProcessGrowthMb * 1024 * 1024
        )
          fail('TOO_COMPLEX');
      }, importLimits.pdfMemoryCheckMs);
    };
    const finish = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(startup);
      clearTimeout(parsing);
      clearInterval(watchdog);
      activeParses--;
      if (kind === 'pdf') activePdfParses--;
      void worker.terminate();
      outcome();
    };
    const fail = (code: ImportFileErrorCode) =>
      finish(() => reject(new ImportFileError(code)));
    let parsing: NodeJS.Timeout | undefined;
    // Nothing of the file has been sent yet, so a slow start means a busy
    // server and never a difficult file.
    const startup = setTimeout(
      () => fail('BUSY'),
      importLimits.workerStartupTimeoutMs,
    );
    // The worker says when its reader is loaded; then the file is sent.
    worker.on('message', (reply: WorkerReply | { ready: true }) => {
      if ('ready' in reply) {
        clearTimeout(startup);
        parsing = setTimeout(
          () => fail('TIMEOUT'),
          kind === 'pdf'
            ? importLimits.pdfWorkerTimeoutMs
            : importLimits.workerTimeoutMs,
        );
        watch();
        worker.postMessage({ kind, bytes });
        return;
      }
      if (reply.ok) finish(() => resolve(reply.workbook));
      else fail(reply.code);
    });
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
