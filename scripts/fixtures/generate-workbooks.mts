// Writes the FICTIONAL import fixture workbooks to the git-ignored
// fixtures-output/ folder at the repository root, so people can try the
// import wizard by hand with the same files the tests use:
//   npx tsx scripts/fixtures/generate-workbooks.mts [subfolder]
// The optional subfolder must stay inside fixtures-output/, so generated
// files never land where git would pick them up. Every name, NRC (999…)
// and TPIN (999…) in these files is invented.
import { mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  edgeCaseWorkbook,
  scaleWorkbook,
} from '../../apps/api/test/fixtures/import/payroll-workbooks.ts';

// Resolved from this script's location, not the current directory.
const root = fileURLToPath(new URL('../../fixtures-output/', import.meta.url));
const output = resolve(root, process.argv[2] ?? 'import');
const inside = relative(root, output);
if (!inside || inside.startsWith('..') || isAbsolute(inside)) {
  console.error(
    `Choose a subfolder of ${root}: generated files stay in the git-ignored fixtures-output folder.`,
  );
  process.exit(1);
}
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
