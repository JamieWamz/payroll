import { parentPort } from 'node:worker_threads';

import { readDocxDocument } from './docx-reader.js';
import { ImportFileError } from './limits.js';
import { readPdfDocument } from './pdf-reader.js';
import type { ImportFileKind } from './workbook.js';
import { readXlsxWorkbook } from './xlsx-reader.js';

// Only a result or an error code leaves this worker. Error messages and stack
// traces are never posted because they could quote the file's contents.
parentPort?.once(
  'message',
  (message: { kind: Exclude<ImportFileKind, 'csv'>; bytes: Uint8Array }) => {
    const read = async () =>
      message.kind === 'docx'
        ? readDocxDocument(message.bytes)
        : message.kind === 'pdf'
          ? await readPdfDocument(message.bytes)
          : readXlsxWorkbook(message.bytes);
    read().then(
      (workbook) => parentPort?.postMessage({ ok: true, workbook }),
      (error: unknown) =>
        parentPort?.postMessage({
          ok: false,
          code:
            error instanceof ImportFileError
              ? error.code
              : message.kind === 'pdf'
                ? 'PDF_INVALID'
                : 'XML_INVALID',
        }),
    );
  },
);
