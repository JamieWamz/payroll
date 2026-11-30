// Writes the FICTIONAL import fixture workbooks to a git-ignored folder, so
// people can try the import wizard by hand with the same files the tests use:
//   npx tsx scripts/fixtures/generate-workbooks.mts [output-folder]
// Every name, NRC (999…) and TPIN (999…) in these files is invented.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  edgeCaseWorkbook,
  scaleWorkbook,
} from '../../apps/api/test/fixtures/import/payroll-workbooks.ts';

const output = resolve(process.argv[2] ?? 'fixtures-output/import');
mkdirSync(output, { recursive: true });

const files: Record<string, Uint8Array> = {
  'fictional-300-employees.xlsx': scaleWorkbook(300),
  'fictional-2000-employees.xlsx': scaleWorkbook(2000),
  'fictional-edge-cases.xlsx': edgeCaseWorkbook(),
};
for (const [name, bytes] of Object.entries(files)) {
  writeFileSync(join(output, name), bytes);
  console.log(`${join(output, name)} (${bytes.length} bytes)`);
}
