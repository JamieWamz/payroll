import { readFileSync } from 'node:fs';

import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';

import {
  expensiveRequestLimit,
  isExpensiveRoute,
  registerExpensiveRequestLimit,
} from '../src/routes/expensive-request-limit.js';

const expensive = [
  '/api/companies/:companyId/me/payslips/:payslipId/pdf',
  '/api/companies/:companyId/me/pay-years/:year/pdf',
  '/api/companies/:companyId/billing/invoices/:invoiceId/pdf',
  '/api/companies/:companyId/employees/:employeeId/documents/:documentId/file',
  '/api/companies/:companyId/me/data-export',
  '/api/companies/:companyId/payroll-runs/:runId/documents/:kind',
  '/api/companies/:companyId/payroll-runs/:runId/documents/payment-schedule',
  '/api/companies/:companyId/payroll-runs/:runId/template-export/:templateId',
  '/api/companies/:companyId/payroll-runs/:runId/calculate',
  '/api/companies/:companyId/payroll-runs/:runId/documents/layout-sheet',
  '/api/companies/:companyId/payroll-runs/:runId/bank-payment-file',
  '/api/companies/:companyId/payroll-runs/:runId/bank-payment-preview',
  '/api/companies/:companyId/bank-payments/analyse',
  '/api/companies/:companyId/bank-payments/validate',
];
const ordinary = [
  '/api/companies/:companyId/me/payslips',
  '/api/companies/:companyId/employees',
  '/api/companies/:companyId/payroll-runs/:runId',
  '/api/companies/:companyId/bank-payments',
  '/api/companies/:companyId/payroll-layout',
  '/api/auth/session',
];

describe('limits on expensive requests (audit finding S2)', () => {
  it('covers file, export and calculation routes, not ordinary reads', () => {
    for (const url of expensive) expect(isExpensiveRoute(url), url).toBe(true);
    for (const url of [...ordinary, undefined])
      expect(isExpensiveRoute(url), String(url)).toBe(false);
  });

  it('names the same routes as the proxy, which limits each address', () => {
    const config = readFileSync(
      new URL('../../../deploy/oci/nginx/zampayroll.conf', import.meta.url),
      'utf8',
    );
    const rules = [
      ...config.matchAll(
        /location ~ (\S+) \{\s+limit_req zone=zampayroll_expensive /g,
      ),
    ].map(([, pattern]) => new RegExp(pattern!));
    expect(rules).not.toHaveLength(0);
    const limited = (route: string) =>
      rules.some((rule) => rule.test(route.replace(/:\w+/g, '0b1c-2d3e')));
    for (const url of expensive) expect(limited(url), url).toBe(true);
    for (const url of ordinary) expect(limited(url), url).toBe(false);
  });

  it('holds one session to the budget while another session is unaffected', async () => {
    const app = Fastify();
    await app.register(cookie);
    registerExpensiveRequestLimit(app);
    app.get('/api/companies/:companyId/me/payslips/:payslipId/pdf', () => 'ok');
    app.get('/api/companies/:companyId/me/payslips', () => 'ok');
    const pdf = (session: string) =>
      app.inject({
        method: 'GET',
        url: '/api/companies/c/me/payslips/p/pdf',
        cookies: { zampayroll_session: session },
      });
    for (let index = 0; index < expensiveRequestLimit.max; index += 1)
      expect((await pdf('first')).statusCode).toBe(200);
    const refused = await pdf('first');
    expect(refused.statusCode).toBe(429);
    expect(refused.headers['retry-after']).toBe('60');
    expect((await pdf('second')).statusCode).toBe(200);
    // Ordinary reads are never limited here.
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/companies/c/me/payslips',
          cookies: { zampayroll_session: 'first' },
        })
      ).statusCode,
    ).toBe(200);
    await app.close();
  });
});
