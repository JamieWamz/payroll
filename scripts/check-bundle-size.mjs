// Fails the web build when bundles exceed the budgets in docs/archive/ui-redesign.md §8,
// so the app stays light on weak mobile data.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const dist = process.argv[2] ?? 'dist';
const budgets = { initialJs: 90, chunkJs: 40, css: 20 }; // KB, gzipped
const kb = (file) => gzipSync(readFileSync(join(dist, file))).length / 1024;

const html = readFileSync(join(dist, 'index.html'), 'utf8');
const entry = /<script[^>]+src="\/(assets\/[^"]+\.js)"/.exec(html)?.[1];
if (!entry) throw new Error('Could not find the entry script in index.html');

const failures = [];
const report = [];
for (const name of readdirSync(join(dist, 'assets'))) {
  const file = join('assets', name);
  const size = kb(file);
  const limit = name.endsWith('.css')
    ? budgets.css
    : file === entry
      ? budgets.initialJs
      : name.endsWith('.js')
        ? budgets.chunkJs
        : undefined;
  if (limit === undefined) continue;
  report.push(`${size.toFixed(1).padStart(6)} KB / ${limit} KB  ${name}`);
  if (size > limit)
    failures.push(
      `${name} is ${size.toFixed(1)} KB gzipped (budget ${limit} KB)`,
    );
}
console.log(`Bundle budgets (gzip):\n${report.join('\n')}`);
if (failures.length) {
  console.error(`\nBundle budget exceeded:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
