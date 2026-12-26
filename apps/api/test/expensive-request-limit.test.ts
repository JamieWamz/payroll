import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';

import {
  expensiveRequestLimit,
  isExpensiveRoute,
  registerExpensiveRequestLimit,
} from '../src/routes/expensive-request-limit.js';

describe('limits on expensive requests (audit finding S2)', () => {
  it('covers file, export and calculation routes, not ordinary reads', () => {
    for (const url of [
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
    ])
      expect(isExpensiveRoute(url), url).toBe(true);
    for (const url of [
      '/api/companies/:companyId/me/payslips',
      '/api/companies/:companyId/employees',
      '/api/companies/:companyId/payroll-runs/:runId',
      '/api/companies/:companyId/bank-payments',
      '/api/companies/:companyId/payroll-layout',
      '/api/auth/session',
      undefined,
    ])
      expect(isExpensiveRoute(url), String(url)).toBe(false);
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
