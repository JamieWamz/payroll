// Shared fictional seeding and timing helpers for the scripts in
// scripts/perf (docs/performance.md). Everything goes through the HTTP API
// in-process (Fastify inject), except the operator invitation, which uses
// the same function as `npm run access:workspace`. Every name and
// identifier is generated; statutory rules are the synthetic TEST fixture.
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

import { issueWorkspaceInvitation } from '../../apps/api/src/modules/identity-access/application/workspace-invitations.ts';
import { importLimits } from '../../apps/api/src/modules/workforce/import/limits.ts';
import { buildXlsx } from '../../apps/api/test/fixtures/import/build-workbooks.ts';
import { testStatutoryConfiguration } from '../../apps/api/test/helpers/test-statutory-configuration.ts';

export async function timed(fn) {
  const started = performance.now();
  const value = await fn();
  return { ms: performance.now() - started, value };
}

export function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q) =>
    sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return {
    n: sorted.length,
    medianMs: round(at(0.5)),
    p95Ms: round(at(0.95)),
    maxMs: round(sorted.at(-1)),
  };
}
export const round = (ms) => Math.round(ms * 10) / 10;

export function expectStatus(response, status, what) {
  if (response.statusCode !== status)
    throw new Error(
      `${what}: expected ${status}, got ${response.statusCode}: ${response.body.slice(0, 300)}`,
    );
  return response;
}

/** Seeding helpers bound to one in-process app and an operator pool. */
export function createSeeder(app, operatorPool) {
  let address = 0;
  const nextAddress = () =>
    `198.18.${Math.floor(address / 250) % 250}.${(address++ % 250) + 1}`;

  async function registerCompany(label) {
    const code = `perf-${label}-${randomUUID().slice(0, 6)}`;
    const email = `${code}@example.invalid`;
    const invitation = await issueWorkspaceInvitation(operatorPool, {
      email,
      companyCode: code,
      companyName: `Perf Fixture ${label}`,
      operator: 'perf-baseline',
    });
    const response = expectStatus(
      await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        remoteAddress: nextAddress(),
        payload: {
          companyCode: code,
          companyName: `Perf Fixture ${label}`,
          displayName: 'Perf Owner',
          email,
          password: 'Correct horse battery staple 2026!',
          inviteToken: invitation.token,
        },
      }),
      201,
      'register',
    );
    const body = response.json();
    const companyId = body.companies[0].id;
    const headers = {
      cookie: response.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
      'x-csrf-token': body.csrfToken,
    };
    const callerFor =
      (sessionHeaders) =>
      (method, path, payload, extra = {}) =>
        app.inject({
          method,
          url: `/api/companies/${companyId}${path}`,
          headers: { ...sessionHeaders, ...extra },
          remoteAddress: nextAddress(),
          ...(payload === undefined ? {} : { payload }),
        });
    // Every authorized request updates its session row, so requests on one
    // session serialize on that row (see docs/performance.md). Seeding uses
    // one extra sign-in per worker, as several people or tabs would.
    const extraSession = async () => {
      const login = expectStatus(
        await app.inject({
          method: 'POST',
          url: '/api/auth/login',
          remoteAddress: nextAddress(),
          payload: { email, password: 'Correct horse battery staple 2026!' },
        }),
        200,
        'login',
      );
      return callerFor({
        cookie: login.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
        'x-csrf-token': login.json().csrfToken,
      });
    };
    return { companyId, call: callerFor(headers), extraSession };
  }

  async function prepareRules(call) {
    expectStatus(
      await call('PUT', '/payroll-settings', {
        expectedVersion: 0,
        details: {
          tpin: '1000000000',
          napsaNumber: 'PERF-NAPSA',
          nhimaNumber: 'PERF-NHIMA',
        },
      }),
      200,
      'payroll settings',
    );
    const rules = testStatutoryConfiguration('TEST-2026', '2026');
    rules.parameters.componentTreatments = {
      ...rules.parameters.componentTreatments,
      HOUSING: { paye: 'taxable', napsa: 'included', nhima: 'excluded' },
    };
    const id = expectStatus(
      await call('POST', '/statutory-configurations', rules),
      201,
      'rules',
    ).json().id;
    expectStatus(
      await call('POST', `/statutory-configurations/${id}/verify`, {
        expectedRowVersion: 1,
        evidenceAttestation: true,
      }),
      200,
      'verify rules',
    );
    return id;
  }

  const xlsxType =
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  /** A clean fictional workbook: employees `from` .. `from + count - 1`. */
  function seedWorkbook(from, count) {
    const rows = [
      [
        'Man No.',
        'Names',
        'NRC No',
        'Designation',
        'Date Engaged',
        'Basic Pay',
        'TPIN',
        'Bank',
        'Account Name',
        'A/C No',
        'NAPSA No',
        'NHIMA No',
      ],
    ];
    for (let i = from; i < from + count; i++)
      rows.push([
        `PF-${String(i + 1).padStart(5, '0')}`,
        `Given${i} Family${i % 397}`,
        `${String(500000 + i).slice(-6)}/${String(10 + (i % 80)).padStart(2, '0')}/1`,
        'Clerk',
        '1 Mar 2020',
        String(4000 + (i % 50) * 250),
        `3${String(i).padStart(9, '0')}`,
        'Perf Fixture Bank',
        `Given${i} Family${i % 397}`,
        String(9000000000 + i),
        `PERF-NAPSA-${i}`,
        `PERF-NHIMA-${i}`,
      ]);
    return buildXlsx({ sheets: [{ name: 'Staff', rows }] });
  }

  /** Upload, preview and commit one workbook; returns timings and counts. */
  async function importWorkbook(call, bytes, name) {
    const timings = {};
    const upload = await timed(() =>
      call('POST', '/employee-imports', Buffer.from(bytes), {
        'content-type': xlsxType,
        'x-import-file-name': encodeURIComponent(name),
      }),
    );
    timings.uploadAndPreviewMs = round(upload.ms);
    if (upload.value.statusCode !== 201)
      return {
        ...timings,
        uploadStatus: upload.value.statusCode,
        uploadError: upload.value.json().message,
      };
    let draft = upload.value.json();
    const patched = await timed(() =>
      call('PATCH', `/employee-imports/${draft.draftId}`, {
        expectedRevision: draft.revision,
        firstPayrollMonth: '2026-01',
        opening: {
          enabled: false,
          blanksAsZero: { openingTaxableIncome: true, openingPaye: true },
        },
      }),
    );
    timings.updatePreviewMs = round(patched.ms);
    if (patched.value.statusCode !== 200)
      return {
        ...timings,
        patchStatus: patched.value.statusCode,
        patchError: patched.value.json().message,
      };
    draft = patched.value.json();
    const commit = await timed(() =>
      call('POST', `/employee-imports/${draft.draftId}/commit`, {
        expectedRevision: draft.revision,
        previewDigest: draft.previewDigest,
        confirmed: true,
      }),
    );
    return {
      ...timings,
      counts: draft.preview.counts,
      blockers: draft.preview.blockers.map((b) => b.code),
      commitMs: round(commit.ms),
      commitStatus: commit.value.statusCode,
      ...(commit.value.statusCode >= 300
        ? { commitError: commit.value.json().message }
        : {}),
    };
  }

  async function seedByImport(call, size) {
    const batches = [];
    for (let from = 0; from < size; from += importLimits.employeesPerImport) {
      const count = Math.min(importLimits.employeesPerImport, size - from);
      const result = await importWorkbook(
        call,
        seedWorkbook(from, count),
        `seed-${from}.xlsx`,
      );
      if (result.commitStatus !== 201)
        throw new Error(`seed import failed: ${JSON.stringify(result)}`);
      batches.push(result);
    }
    const ids = [];
    for (let offset = 0; offset < size; offset += 100) {
      const page = expectStatus(
        await call('GET', `/employees?limit=100&offset=${offset}&sort=number`),
        200,
        'list for ids',
      ).json();
      ids.push(...page.items.map((e) => e.id));
    }
    return { batches, ids };
  }

  return {
    nextAddress,
    registerCompany,
    prepareRules,
    importWorkbook,
    seedByImport,
  };
}
