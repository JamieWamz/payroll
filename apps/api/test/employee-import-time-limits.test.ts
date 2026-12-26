import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ImportFileError,
  importFileErrorMessage,
  importLimits,
} from '../src/modules/workforce/import/limits.js';
import { readInWorker } from '../src/modules/workforce/import/read-upload.js';

interface StandInWorker {
  emit(event: 'message', reply: unknown): boolean;
  postMessage: ReturnType<typeof vi.fn>;
  terminate: ReturnType<typeof vi.fn>;
}
/** Every worker started, so a test decides when each one answers. */
const started = vi.hoisted(() => [] as StandInWorker[]);
vi.mock('node:worker_threads', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    Worker: class extends EventEmitter implements StandInWorker {
      postMessage = vi.fn();
      terminate = vi.fn(async () => 0);
      constructor() {
        super();
        started.push(this);
      }
    },
  };
});

const file = new Uint8Array([1, 2, 3]);
const refusal = (reading: Promise<unknown>) =>
  reading.then(
    () => {
      throw new Error('Expected the file to be refused');
    },
    (error: unknown) => error,
  );

describe('time limits on reading an uploaded file', () => {
  beforeEach(() => {
    started.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks to try again when the reader is slow to start, and never blames the file', async () => {
    const refused = refusal(readInWorker(file, 'docx'));
    const worker = started[0]!;
    await vi.advanceTimersByTimeAsync(importLimits.workerStartupTimeoutMs - 1);
    expect(worker.terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await refused).toEqual(new ImportFileError('BUSY'));
    expect(worker.terminate).toHaveBeenCalledOnce();
    // The file was never sent, so there is nothing for the person to change.
    expect(worker.postMessage).not.toHaveBeenCalled();
    for (const kind of ['docx', 'xlsx', 'pdf'] as const)
      expect(importFileErrorMessage('BUSY', kind)).toBe(
        'The server is busy right now, so your file was not read. Try again in a moment.',
      );
  });

  it.each([
    ['xlsx', importLimits.workerTimeoutMs],
    ['docx', importLimits.workerTimeoutMs],
    ['pdf', importLimits.pdfWorkerTimeoutMs],
  ] as const)('stops reading an .%s that takes too long', async (kind, ms) => {
    const refused = refusal(readInWorker(file, kind));
    const worker = started[0]!;
    // A slow start doesn't use up the time allowed for reading.
    await vi.advanceTimersByTimeAsync(importLimits.workerStartupTimeoutMs - 1);
    worker.emit('message', { ready: true });
    expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({
      kind,
      bytes: file,
    });
    await vi.advanceTimersByTimeAsync(ms - 1);
    expect(worker.terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await refused).toEqual(new ImportFileError('TIMEOUT'));
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('still reads the next file after slow starts', async () => {
    const slow = importLimits.concurrentParses + 1;
    for (let n = 0; n < slow; n++) {
      const refused = refusal(readInWorker(file, 'xlsx'));
      await vi.advanceTimersByTimeAsync(importLimits.workerStartupTimeoutMs);
      expect(await refused).toEqual(new ImportFileError('BUSY'));
    }
    const workbook = { kind: 'xlsx', sheets: [] };
    const reading = readInWorker(file, 'xlsx');
    // Each one started a worker: none was refused for lack of a free place.
    expect(started).toHaveLength(slow + 1);
    started.at(-1)!.emit('message', { ready: true });
    started.at(-1)!.emit('message', { ok: true, workbook });
    expect(await reading).toEqual(workbook);
    expect(vi.getTimerCount()).toBe(0);
  });
});
