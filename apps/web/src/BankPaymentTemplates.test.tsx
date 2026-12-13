import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BankPaymentTemplates } from './BankPaymentTemplates';
import type {
  BankPaymentLibrary,
  Configuration,
  Definition,
  PaymentFilePreview,
} from './bank-payment-types';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

// Fictional banks, people and accounts only.
const definition: Definition = {
  delimiter: ',',
  encoding: 'utf-8',
  lineEnding: 'crlf',
  headerRow: true,
  quoting: 'as_needed',
  amount: { style: 'decimal', decimalSeparator: '.' },
  dateFormat: 'YYYY-MM-DD',
  columns: [
    {
      header: 'Name',
      source: { kind: 'field', field: 'beneficiaryName' },
      required: true,
    },
    {
      header: 'Account',
      source: { kind: 'field', field: 'accountNumber' },
      required: true,
    },
    {
      header: 'Amount',
      source: { kind: 'field', field: 'amount' },
      required: true,
    },
    {
      header: 'Reference',
      source: { kind: 'field', field: 'reference' },
      required: true,
    },
    {
      header: 'Debit account',
      source: { kind: 'company', key: 'debitAccount', label: 'debit account' },
      required: true,
    },
  ],
};
const template: Configuration = {
  id: 'cfg-1',
  lineageId: 'line-1',
  version: 1,
  name: 'Salaries',
  bankName: 'Example Bank',
  formatId: null,
  submissionId: null,
  status: 'structurally_validated',
  definition,
  companyValues: { debitAccount: '0090000001' },
  bankTestReference: null,
  bankTestedAt: null,
  createdAt: '2026-12-01T00:00:00Z',
  exports: 0,
};
const library = (configurations: Configuration[] = []): BankPaymentLibrary => ({
  banks: ['Example Bank', 'Other Bank'],
  libraryBank: 'Any bank',
  formats: [
    {
      id: 'fmt-1',
      formatKey: 'example-bulk',
      version: 2,
      bankName: 'Example Bank',
      productName: 'Example bulk salary CSV',
      origin: 'customer_submission',
      status: 'bank_tested',
      definition,
    },
    {
      id: 'fmt-2',
      formatKey: 'other-bulk',
      version: 1,
      bankName: 'Other Bank',
      productName: 'Other bank file',
      origin: 'customer_submission',
      status: 'structurally_validated',
      definition,
    },
  ],
  configurations,
  submissions: [],
});
const preview = (
  over: Partial<PaymentFilePreview> = {},
): PaymentFilePreview => ({
  run: { id: 'run-1', code: 'JAN-2026' },
  configuration: {
    id: 'cfg-1',
    name: 'Salaries',
    bankName: 'Example Bank',
    version: 1,
    status: 'structurally_validated',
  },
  format: null,
  currency: 'ZMW',
  employees: 3,
  paymentCount: 2,
  excludedCount: 1,
  total: '5000.02',
  excluded: [
    {
      employeeNumber: 'E-3',
      employeeName: 'Test Banda',
      amount: '1200.00',
      reasons: ['No bank account number in the finalized payroll.'],
    },
  ],
  errors: [],
  warnings: [],
  reconciliation: {
    status: 'balanced_with_exclusions',
    approvedNetPay: '6200.02',
    fileTotal: '5000.02',
    excludedTotal: '1200.00',
    problems: [],
  },
  canDownload: true,
  requiresAcknowledgement: true,
  ...over,
});
const runs = {
  items: [
    { id: 'run-1', code: 'JAN-2026', status: 'finalized', reversedAt: null },
  ],
};

describe('bank payment templates', () => {
  it('shows only formats for the chosen bank and adopts one with the company’s own value, no upload', async () => {
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/bank-payments/configurations'))
        return json({ id: 'new' }, 201);
      void init;
      return json(library());
    });
    vi.stubGlobal('fetch', fetcher);
    render(<BankPaymentTemplates base="/companies/c" csrf="t" />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Set up a template' }),
    );
    expect(screen.getByText(/Example bulk salary CSV/)).toBeInTheDocument();
    expect(screen.queryByText(/Other bank file/)).not.toBeInTheDocument();
    expect(screen.getByText('Bank tested')).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('radio', { name: /Example bulk salary CSV/ }),
    );
    fireEvent.change(screen.getByLabelText('Template name'), {
      target: { value: 'Monthly' },
    });
    fireEvent.change(screen.getByLabelText('Your debit account'), {
      target: { value: '0090000009' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save template' }));
    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        '/api/companies/c/bank-payments/configurations',
        expect.objectContaining({ method: 'POST' }),
      ),
    );
    const call = fetcher.mock.calls.find(([u]) =>
      String(u).endsWith('/configurations'),
    )!;
    expect(JSON.parse(String(call[1]!.body))).toEqual({
      name: 'Monthly',
      bankName: 'Example Bank',
      source: { kind: 'library', formatId: 'fmt-1' },
      companyValues: { debitAccount: '0090000009' },
    });
  });

  it('needs a passing check before saving an uploaded layout', async () => {
    const analysis = {
      encoding: 'utf-8',
      delimiter: ';',
      headerRow: true,
      sampleRows: 0,
      issues: [],
      columns: definition.columns.map((c, index) => ({
        index,
        header: c.header,
        duplicateHeader: false,
        shape: 'empty',
        suggestion: { confidence: 'high', reason: '' },
      })),
      definition: { ...definition, delimiter: ';' },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/analyse')) return json(analysis);
        if (url.endsWith('/validate')) return json({ valid: true, issues: [] });
        return json(library());
      }),
    );
    render(<BankPaymentTemplates base="/companies/c" csrf="t" />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Set up a template' }),
    );
    fireEvent.click(screen.getByRole('radio', { name: /Upload my bank/ }));
    fireEvent.change(screen.getByLabelText('Template name'), {
      target: { value: 'Ours' },
    });
    fireEvent.change(screen.getByLabelText('Bank CSV template'), {
      target: {
        files: [
          new File(
            ['Name;Account;Amount;Reference;Debit account\n'],
            'bank.csv',
            { type: 'text/csv' },
          ),
        ],
      },
    });
    expect(await screen.findByText(/Semicolon-separated/)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Save template' }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Check template' }));
    expect(await screen.findByText(/read back exactly/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save template' })).toBeEnabled();
  });

  it('shows the reconciliation and exclusions, and downloads only after acknowledgement', async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.includes('/payroll-runs?')) return json(runs);
      if (url.includes('/bank-payment-preview')) return json(preview());
      if (url.endsWith('/bank-payment-file'))
        return new Response('csv', { status: 200 });
      return json(library([template]));
    });
    vi.stubGlobal('fetch', fetcher);
    vi.stubGlobal(
      'URL',
      Object.assign(URL, {
        createObjectURL: () => 'blob:x',
        revokeObjectURL: () => undefined,
      }),
    );
    render(<BankPaymentTemplates base="/companies/c" csrf="t" />);
    expect(
      await screen.findByText(/Reconciled with approved net pay/),
    ).toBeInTheDocument();
    expect(screen.getByText(/approved net pay K 6,200.02/)).toBeInTheDocument();
    expect(screen.getByText('2 of 3')).toBeInTheDocument();
    expect(
      screen.getAllByText(/No bank account number/).length,
    ).toBeGreaterThan(0);
    const button = screen.getByRole('button', { name: 'Download bank file' });
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /I have reviewed/ }));
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(await screen.findByText(/No payment was sent/)).toBeInTheDocument();
    const call = fetcher.mock.calls.find(([u]) =>
      String(u).endsWith('/bank-payment-file'),
    )!;
    expect(
      JSON.parse(String((call as unknown as [string, RequestInit])[1].body)),
    ).toEqual({ configurationId: 'cfg-1', acknowledged: true });
  });

  it('never offers a download when the file does not reconcile', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/payroll-runs?')) return json(runs);
        if (url.includes('/bank-payment-preview'))
          return json(
            preview({
              canDownload: false,
              requiresAcknowledgement: false,
              excluded: [],
              reconciliation: {
                ...preview().reconciliation,
                status: 'failed',
                problems: ['Approved net pay differs.'],
              },
            }),
          );
        return json(library([template]));
      }),
    );
    render(<BankPaymentTemplates base="/companies/c" csrf="t" />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Does not reconcile/,
    );
    expect(
      screen.getByRole('button', { name: 'Download bank file' }),
    ).toBeDisabled();
  });

  it('renders nothing for someone without payments.export', () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const { container } = render(
      <BankPaymentTemplates
        base="/companies/c"
        csrf="t"
        permissions={['reports.view']}
      />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
