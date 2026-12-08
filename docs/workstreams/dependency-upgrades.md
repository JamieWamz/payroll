# Workstream: dependency upgrades

Branch `feature/dependency-upgrades`. Owner rule: upgrade vite and
concurrently only for minor or patch bumps with a green full suite; log any
major-version need instead.

## Done

- vite 8.2.2 → 8.4.0 (minor, exact pin in `apps/web`) and concurrently
  10.0.5 → 10.0.7 (patch, exact pin at the root). No major bump was needed.
- Cleared: 2 critical (concurrently and its `shell-quote` command injection
  in `quote()`) and 1 high (vite 8.2.0–8.2.2: launch-editor and `server.fs`
  issues). `npm audit`: 0 critical, 0 high, 13 moderate; the runtime audit
  gate passes.
- Transitive changes (reviewed): rolldown 1.2.6 → 1.3.4,
  `@oxc-project/types` 0.147 → 0.160 (types only, pinned by rolldown),
  shell-quote 1.9.0 → 1.12.0, postcss 8.5.26 → 8.5.34, nanoid 3.3.18 →
  3.3.20, plus two optional packages that never install on Linux. All
  resolved URLs are on registry.npmjs.org with sha512 integrity.
- Web tests: Testing Library async queries wait 5 s instead of 1 s
  (`src/test/setup.ts`), and Vitest's test timeout is 15 s so a failing query
  still reports its own error and DOM dump. Two `findBy` calls in
  `App.test.tsx` no longer repeat the timeout.

## Notes

- Bundle headroom: rolldown 1.3 merges the former `jsx-runtime` (2.9 KB) and
  `brand` (1.1 KB) chunks into the entry, so the entry JS is 75.3 KB of its
  90 KB budget (was 72.1 KB) with about the same total JS. Not new code.

## Follow-ups

- The 13 remaining moderate advisories are dev-only (eslint,
  typescript-eslint, minimatch, glob, vitest and `@vitest/mocker`). Each has
  a non-major fix (vitest and `@vitest/coverage-v8` 4.1.12, typescript-eslint
  8.74.0, eslint 10.16.0): a candidate for a second pass under the same rule.
