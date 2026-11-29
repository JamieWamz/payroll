import { parentPort } from 'node:worker_threads';

import { ImportFileError } from './limits.js';
import { readXlsxWorkbook } from './xlsx-reader.js';

// Only a result or an error code leaves this worker. Error messages and stack
// traces are never posted because they could quote workbook contents.
parentPort?.once('message', (bytes: Uint8Array) => {
  try {
    parentPort?.postMessage({ ok: true, workbook: readXlsxWorkbook(bytes) });
  } catch (error) {
    parentPort?.postMessage({
      ok: false,
      code: error instanceof ImportFileError ? error.code : 'XML_INVALID',
    });
  }
});
