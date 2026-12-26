import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EmployeeImportWizard } from './EmployeeImportWizard';
import {
  thisMonth,
  type Draft,
  type PreviewRow,
  type RulesPeriod,
} from './import-wizard';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const fields: Draft['fields'] = [
  { key: 'employeeNumber', label: 'Employee number', group: 'person' },
  { key: 'fullName', label: 'Full name (we split it)', group: 'person' },
  { key: 'givenName', label: 'First name(s)', group: 'person' },
  { key: 'familyName', label: 'Surname', group: 'person' },
  { key: 'positionTitle', label: 'Job title', group: 'job' },
  { key: 'startsOn', label: 'Start date', group: 'job' },
  { key: 'salary', label: 'Monthly basic salary (ZMW)', group: 'job' },
  { key: 'accountNumber', label: 'Account number', group: 'bank' },
  {
    key: 'openingTaxableIncome',
    label: 'Taxable income so far this year (ZMW)',
    group: 'opening',
  },
  {
    key: 'openingPaye',
    label: 'PAYE paid so far this year (ZMW)',
    group: 'opening',
  },
];

const ready: PreviewRow = {
  row: 4,
  status: 'create',
  values: {
    employeeNumber: 'EMP-001',
    givenName: 'Chanda',
    familyName: 'Phiri',
    positionTitle: 'Teacher',
    startsOn: '2015-01-01',
    salary: '12500.00',
  },
  display: {
    salary: 'K 12,500.00',
    positionTitle: 'Teacher',
    startsOn: '2015-01-01',
  },
  payItems: [],
  issues: [],
  changes: [
    {
      field: 'salary',
      from: 'K12,500',
      to: 'K 12,500.00',
      rule: 'money-format',
    },
  ],
  edited: [],
};
const broken: PreviewRow = {
  row: 5,
  status: 'needs-fixing',
  values: {
    employeeNumber: 'EMP-002',
    givenName: 'Mwila',
    familyName: 'Tembo',
    positionTitle: 'Bursar',
    salary: '9000.00',
  },
  display: { salary: 'K 9,000.00', positionTitle: 'Bursar' },
  payItems: [],
  issues: [
    {
      field: 'startsOn',
      severity: 'error',
      message: "We couldn't read this date.",
    },
  ],
  changes: [],
  edited: [],
};
const existing: PreviewRow = {
  row: 6,
  status: 'skip',
  skipReason: 'existing',
  values: {
    employeeNumber: 'EMP-003',
    givenName: 'Natasha',
    familyName: 'Banda',
    accountNumber: '0001234567',
  },
  display: {},
  payItems: [],
  issues: [],
  changes: [],
  edited: [],
  match: {
    employeeId: 'e3',
    employeeNumber: 'EMP-003',
    name: 'Natasha Banda',
    matchedBy: ['employeeNumber'],
    action: 'skip',
    fields: [
      {
        field: 'accountNumber',
        label: 'Account number',
        current: '999',
        incoming: '0001234567',
        selected: false,
        updatable: true,
      },
      {
        field: 'salary',
        label: 'Monthly basic salary (ZMW)',
        current: 'K 8,000.00',
        incoming: 'K 8,500.00',
        selected: false,
        updatable: false,
        reason: 'Payroll is already finalized for that month.',
      },
    ],
  },
};

function draft(
  overrides: Partial<Draft['preview']> = {},
  state: Partial<Draft['state']> = {},
): Draft {
  return {
    draftId: 'd1',
    revision: 1,
    fileName: 'March payroll.xlsx',
    kind: 'xlsx',
    sheets: [
      { index: 0, name: 'Summary', hidden: false, rows: 2 },
      { index: 1, name: 'March 2026', hidden: false, rows: 15 },
    ],
    sheetPreview: [
      ['Kafue Valley Academy: Payroll'],
      [],
      ['Man No.', 'Names', 'Basic Pay', 'Gross Pay'],
    ],
    state: {
      sheet: 1,
      headerRow: 2,
      mapping: ['employeeNumber', 'fullName', 'salary', null],
      nameOrder: 'auto',
      employeeNumberSource: 'column',
      opening: {
        enabled: false,
        blanksAsZero: { openingTaxableIncome: false, openingPaye: false },
      },
      fixes: {},
      skips: [],
      decisions: {},
      ...state,
    },
    fields,
    limits: { employeesPerImport: 250 },
    preview: {
      columns: [
        {
          index: 0,
          letter: 'A',
          header: 'Man No.',
          field: 'employeeNumber',
          suggestion: {
            field: 'employeeNumber',
            confidence: 'high',
            reason: 'exact',
          },
          samples: ['EMP-001', 'EMP-002'],
        },
        {
          index: 1,
          letter: 'B',
          header: 'Names',
          field: 'fullName',
          suggestion: {
            field: 'fullName',
            confidence: 'high',
            reason: 'saved',
          },
          samples: ['PHIRI, Chanda'],
        },
        {
          index: 2,
          letter: 'C',
          header: 'Basic Pay',
          field: 'salary',
          suggestion: { field: 'salary', confidence: 'high', reason: 'exact' },
          samples: ['K12,500'],
        },
        {
          index: 3,
          letter: 'D',
          header: 'Gross Pay',
          field: null,
          note: 'gross',
          samples: ['14000'],
        },
      ],
      rows: [ready, broken, existing],
      blockers: [],
      counts: {
        rows: 3,
        create: 1,
        update: 0,
        skip: 1,
        needsFixing: 1,
        warnings: 0,
        changes: 1,
      },
      dateOrderEvidence: { dayFirst: true, monthFirst: false },
      ...overrides,
    },
    previewDigest: 'a'.repeat(64),
  };
}

function stubApi(
  responses: {
    patch?: Draft[];
    commit?: unknown;
    created?: Draft;
    rules?: { verified: RulesPeriod[]; starting: RulesPeriod };
  } = {},
) {
  const calls: {
    method: string;
    url: string;
    body: unknown;
    headers: Record<string, string>;
  }[] = [];
  const patches = [...(responses.patch ?? [])];
  const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const body =
      typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    calls.push({
      method,
      url,
      body,
      headers: (init.headers ?? {}) as Record<string, string>,
    });
    if (url.endsWith('/employee-import-batches')) return json({ batches: [] });
    if (responses.rules && url.endsWith('/references/zambia-2026'))
      return json(responses.rules.starting);
    if (responses.rules && url.includes('/statutory-configurations?'))
      return json({
        items: responses.rules.verified.map((r) => ({
          ...r,
          status: 'verified',
        })),
      });
    if (method === 'POST' && url.endsWith('/employee-imports'))
      return json(responses.created ?? draft(), 201);
    if (method === 'PATCH') return json(patches.shift() ?? draft());
    if (url.endsWith('/commit'))
      return json(
        responses.commit ?? {
          batchId: 'b1',
          version: 1,
          created: 1,
          updated: 0,
          skipped: 2,
        },
        201,
      );
    if (url.endsWith('/cancel')) return new Response(null, { status: 204 });
    return json({ message: 'unexpected' }, 500);
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}

const renderWizard = (done = vi.fn()) =>
  render(
    <EmployeeImportWizard base="/companies/c1" csrf="token" done={done} />,
  );

async function uploadFile(name = 'March payroll.xlsx') {
  const input = document.querySelector(
    'input[type="file"]',
  ) as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(['PK'], name)] } });
  await screen.findByRole('heading', {
    name: 'Which sheet has your employees?',
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('employee import wizard', () => {
  it('refuses older Word files with advice, before uploading', async () => {
    const calls = stubApi();
    renderWizard();
    const input = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    for (const name of ['list.doc', 'list.docm']) {
      fireEvent.change(input, { target: { files: [new File(['x'], name)] } });
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Word Document (.docx)',
      );
    }
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it('uploads a Word table and asks which table holds the employees', async () => {
    const calls = stubApi({ created: { ...draft(), kind: 'docx' } });
    renderWizard();
    const input = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(['PK'], 'Staff list.docx')] },
    });
    expect(
      await screen.findByRole('heading', {
        name: 'Which table has your employees?',
      }),
    ).toBeInTheDocument();
    expect(
      calls.find((c) => c.method === 'POST')!.headers['content-type'],
    ).toContain('wordprocessingml');
    expect(screen.queryByText('Read from a PDF')).not.toBeInTheDocument();
  });

  it('uploads a PDF and asks people to check every row', async () => {
    const calls = stubApi({ created: { ...draft(), kind: 'pdf' } });
    renderWizard();
    await uploadFile('Staff list.pdf');
    expect(
      calls.find((c) => c.method === 'POST')!.headers['content-type'],
    ).toBe('application/pdf');
    expect(screen.getByText('Read from a PDF')).toBeInTheDocument();
    expect(
      screen.getByText(/Check every row against the PDF/),
    ).toBeInTheDocument();
  });

  it('rejects legacy and oversized files before uploading', async () => {
    const calls = stubApi();
    renderWizard();
    const input = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(['x'], 'old.xls')] },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Save As');
    const big = new File(['x'], 'big.xlsx');
    Object.defineProperty(big, 'size', { value: 6 * 1024 * 1024 });
    fireEvent.change(input, { target: { files: [big] } });
    expect(screen.getByRole('alert')).toHaveTextContent('smaller than 5 MB');
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it(
    'uploads raw bytes with CSRF, then walks sheet, columns and setup',
    { timeout: 15_000 },
    async () => {
      const calls = stubApi({
        patch: [
          draft(),
          draft(
            {},
            {
              firstPayrollMonth: '2026-12',
              opening: {
                enabled: true,
                blanksAsZero: {
                  openingTaxableIncome: true,
                  openingPaye: false,
                },
              },
            },
          ),
        ],
      });
      renderWizard();
      await uploadFile();
      const upload = calls.find((c) => c.method === 'POST')!;
      expect(upload.headers['x-csrf-token']).toBe('token');
      expect(upload.headers['content-type']).toContain('spreadsheetml');
      expect(upload.body).toBeInstanceOf(File);
      expect(
        screen.getByText('Man No. · Names · Basic Pay · Gross Pay'),
      ).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      expect(
        await screen.findByRole('heading', { name: 'Match your columns' }),
      ).toBeInTheDocument();
      expect(screen.getByText('Used last time')).toBeInTheDocument();
      expect(
        screen.getByText(/Gross pay includes allowances/),
      ).toBeInTheDocument();
      expect(screen.getByText('PHIRI, Chanda')).toBeInTheDocument();
      fireEvent.change(
        screen.getByLabelText('Field for column D (Gross Pay)'),
        {
          target: { value: 'accountNumber' },
        },
      );
      fireEvent.click(
        screen.getByRole('button', { name: 'Save and continue' }),
      );
      await screen.findByRole('heading', {
        name: 'When is your first payroll in ZamPayroll?',
      });
      expect(calls.find((c) => c.method === 'PATCH')!.body).toMatchObject({
        expectedRevision: 1,
        mapping: ['employeeNumber', 'fullName', 'salary', 'accountNumber'],
        employeeNumberSource: 'column',
      });

      fireEvent.change(screen.getByLabelText('First payroll month'), {
        target: { value: '2026-12' },
      });
      fireEvent.click(
        screen.getByLabelText(/Include each person's taxable income/),
      );
      fireEvent.click(
        screen.getByLabelText('Treat blank taxable income as K 0.00'),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Review employees' }));
      await screen.findByRole('heading', { name: 'Review employees' });
      expect(calls.filter((c) => c.method === 'PATCH')[1]!.body).toMatchObject({
        firstPayrollMonth: '2026-12',
        opening: {
          enabled: true,
          blanksAsZero: { openingTaxableIncome: true, openingPaye: false },
        },
      });
    },
  );

  it('starts on this month and warns when no statutory rules cover the chosen month', async () => {
    stubApi({
      rules: {
        verified: [],
        starting: { effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31' },
      },
    });
    renderWizard();
    await uploadFile();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Save and continue' }),
    );
    const month = await screen.findByLabelText('First payroll month');
    expect(month).toHaveValue(thisMonth());

    fireEvent.change(month, { target: { value: '2027-01' } });
    expect(
      await screen.findByText('No statutory rules cover January 2027 yet'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/The rates in ZamPayroll end on 31 December 2026\./),
    ).toHaveTextContent(
      "January 2027 payroll can't be calculated until rules covering it are added and verified. You can still import now.",
    );

    fireEvent.change(month, { target: { value: '2026-12' } });
    await waitFor(() =>
      expect(screen.queryByText(/No statutory rules cover/)).toBeNull(),
    );

    fireEvent.click(
      screen.getByLabelText(/Include each person's taxable income/),
    );
    expect(
      screen.getByText(
        /A zero for someone paid this year makes their PAYE too low/,
      ),
    ).toBeInTheDocument();
  });

  it('counts verified rules the business added, and stays quiet without rules', async () => {
    stubApi({
      rules: {
        verified: [{ effectiveFrom: '2027-01-01', effectiveTo: null }],
        starting: { effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31' },
      },
    });
    renderWizard();
    await uploadFile();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Save and continue' }),
    );
    const month = await screen.findByLabelText('First payroll month');
    // Nothing covers 2025, which also proves both lookups have landed.
    fireEvent.change(month, { target: { value: '2025-06' } });
    const notice = await screen.findByText(
      'No statutory rules cover June 2025 yet',
    );
    expect(notice.nextElementSibling).not.toHaveTextContent(/rates .* end/);
    // The business's own verified rules run on from January 2027.
    fireEvent.change(month, { target: { value: '2027-03' } });
    await waitFor(() =>
      expect(screen.queryByText(/No statutory rules cover/)).toBeNull(),
    );
    cleanup();

    // Someone who can't see statutory rules gets no lookups and no notice.
    const calls = stubApi();
    render(
      <EmployeeImportWizard
        base="/companies/c1"
        csrf="token"
        permissions={['employee.import']}
        done={vi.fn()}
      />,
    );
    await uploadFile();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Save and continue' }),
    );
    await screen.findByLabelText('First payroll month');
    expect(calls.some((c) => c.url.includes('statutory'))).toBe(false);
  });

  async function reachReview() {
    renderWizard();
    await uploadFile();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Save and continue' }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Review employees' }),
    );
    await screen.findByRole('heading', { name: 'Review employees' });
  }

  it('says once when the file has no column for numbers payroll approval needs', async () => {
    stubApi();
    await reachReview();
    expect(screen.getByText('Payroll needs more numbers')).toBeInTheDocument();
    expect(
      screen.getByText(
        /Your file has no column for TPIN, NAPSA number or NHIMA number\./,
      ),
    ).toHaveTextContent(
      "payroll can't be approved until each new person's TPIN, NAPSA number and NHIMA number are added in their profile.",
    );
  });

  it('shows rows needing fixes first and sends inline fixes and skips', async () => {
    const calls = stubApi();
    await reachReview();
    const card = screen.getByRole('article', { name: 'Row 5: Mwila Tembo' });
    expect(
      within(card).getByText("We couldn't read this date."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Continue to import' }),
    ).toBeDisabled();

    fireEvent.click(within(card).getByRole('button', { name: 'Fix' }));
    fireEvent.change(within(card).getByLabelText('Start date'), {
      target: { value: '01/03/2024' },
    });
    fireEvent.click(within(card).getByRole('button', { name: 'Save fixes' }));
    await waitFor(() =>
      expect(calls.at(-1)!.body).toMatchObject({
        fixes: [{ row: 5, field: 'startsOn', value: '01/03/2024' }],
      }),
    );

    fireEvent.click(
      within(
        screen.getByRole('article', { name: 'Row 5: Mwila Tembo' }),
      ).getByRole('button', { name: 'Skip this row' }),
    );
    await waitFor(() =>
      expect(calls.at(-1)!.body).toMatchObject({ skips: [5] }),
    );
  });

  it('shows ZMW amounts and lists automatic changes', async () => {
    stubApi();
    await reachReview();
    fireEvent.click(screen.getByRole('tab', { name: /Ready/ }));
    const card = screen.getByRole('article', { name: 'Row 4: Chanda Phiri' });
    expect(within(card).getByText('K 12,500.00')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /Changes we made/ }));
    expect(screen.getByText('K12,500')).toHaveClass('from');
  });

  it('never pre-ticks updates for existing employees and disables locked fields', async () => {
    const calls = stubApi();
    await reachReview();
    fireEvent.click(screen.getByRole('tab', { name: /Already in ZamPayroll/ }));
    const card = screen.getByRole('article', { name: 'Row 6: Natasha Banda' });
    expect(
      within(card).getByLabelText(/Skip this row, keep what is in ZamPayroll/),
    ).toBeChecked();
    fireEvent.click(
      within(card).getByLabelText('Update only the fields I tick'),
    );
    const account = within(card).getByRole('checkbox', {
      name: /Account number/,
    });
    const salary = within(card).getByRole('checkbox', {
      name: /Monthly basic salary/,
    });
    expect(account).not.toBeChecked();
    expect(salary).toBeDisabled();
    expect(within(card).getByText(/already finalized/)).toBeInTheDocument();
    fireEvent.click(account);
    fireEvent.click(within(card).getByRole('button', { name: 'Save choice' }));
    await waitFor(() =>
      expect(calls.at(-1)!.body).toMatchObject({
        decisions: [{ row: 6, action: 'update', fields: ['accountNumber'] }],
      }),
    );
  });

  describe('monthly pay items (ADR 0038)', () => {
    const housing = {
      kind: 'allowance',
      code: 'HOUSING_ALLOWANCE',
      name: 'Housing Allowance',
    } as const;
    const withHousing = (
      rows: PreviewRow[],
      counts: Partial<Draft['preview']['counts']> = {},
    ) => {
      const base = draft();
      return draft(
        {
          columns: [
            ...base.preview.columns,
            {
              index: 4,
              letter: 'E',
              header: 'Housing Allowance',
              field: null,
              note: 'allowance',
              payItem: housing,
              samples: ['1,500.00'],
            },
          ],
          rows,
          counts: { ...base.preview.counts, ...counts },
        },
        {
          mapping: ['employeeNumber', 'fullName', 'salary', null, null],
          payItems: [null, null, null, null, housing],
          firstPayrollMonth: '2026-12',
        },
      );
    };
    const paid: PreviewRow = {
      ...ready,
      payItems: [
        { column: 4, ...housing, amount: '1500.00', display: 'K 1,500.00' },
      ],
    };

    it('lets each column become a monthly allowance or deduction with a code and name', async () => {
      const calls = stubApi({ created: withHousing([paid]) });
      renderWizard();
      await uploadFile();
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      const housingField = await screen.findByLabelText(
        'Field for column E (Housing Allowance)',
      );
      expect(housingField).toHaveValue('payItem:allowance');
      expect(screen.getByDisplayValue('Housing Allowance')).toBeInTheDocument();
      fireEvent.change(screen.getByDisplayValue('HOUSING_ALLOWANCE'), {
        target: { value: 'housing' },
      });
      expect(screen.getByDisplayValue('HOUSING')).toBeInTheDocument();

      // Gross pay can be turned into a deduction, then back again.
      const gross = screen.getByLabelText('Field for column D (Gross Pay)');
      fireEvent.change(gross, { target: { value: 'payItem:deduction' } });
      expect(screen.getByDisplayValue('GROSS_PAY')).toBeInTheDocument();
      expect(screen.getByDisplayValue('Gross Pay')).toBeInTheDocument();
      fireEvent.change(gross, { target: { value: '' } });
      expect(screen.queryByDisplayValue('GROSS_PAY')).toBeNull();

      fireEvent.click(
        screen.getByRole('button', { name: 'Save and continue' }),
      );
      await screen.findByRole('heading', {
        name: 'When is your first payroll in ZamPayroll?',
      });
      expect(calls.find((c) => c.method === 'PATCH')!.body).toMatchObject({
        mapping: ['employeeNumber', 'fullName', 'salary', null, null],
        payItems: [
          null,
          null,
          null,
          null,
          { kind: 'allowance', code: 'HOUSING', name: 'Housing Allowance' },
        ],
      });
    });

    it('shows each person’s pay items, names pay item problems and sends amount fixes', async () => {
      const wrong: PreviewRow = {
        ...broken,
        payItems: [],
        issues: [
          {
            column: 4,
            severity: 'error',
            message: "Amounts can't be negative here.",
          },
        ],
      };
      const review = withHousing([paid, wrong], { needsFixing: 1 });
      const calls = stubApi({
        created: review,
        patch: [review, review, review],
      });
      await reachReview();
      const card = screen.getByRole('article', { name: /^Row 5:/ });
      expect(card).toHaveTextContent(
        "Housing Allowance: Amounts can't be negative here.",
      );
      fireEvent.click(screen.getByRole('tab', { name: /Ready/ }));
      const first = screen.getByRole('article', { name: /^Row 4:/ });
      expect(first).toHaveTextContent('Housing AllowanceK 1,500.00');
      fireEvent.click(within(first).getByRole('button', { name: 'Edit' }));
      fireEvent.change(within(first).getByLabelText('Housing Allowance'), {
        target: { value: '1600.00' },
      });
      fireEvent.click(
        within(first).getByRole('button', { name: 'Save fixes' }),
      );
      await waitFor(() =>
        expect(calls.at(-1)!.body).toMatchObject({
          fixes: [{ row: 4, field: 'payItem:4', value: '1600.00' }],
        }),
      );
    });

    it('sums up pay items before importing and says tax treatment comes next', async () => {
      const clean = withHousing([paid], {
        rows: 1,
        create: 1,
        skip: 0,
        needsFixing: 0,
      });
      stubApi({ created: clean, patch: [clean, clean] });
      await reachReview();
      fireEvent.click(
        screen.getByRole('button', { name: 'Continue to import' }),
      );
      expect(
        screen.getByText(
          /Monthly pay items from the same date: Housing Allowance for 1 person\./,
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByText('Next: how each allowance is taxed'),
      ).toBeInTheDocument();
    });
  });

  it('keeps the layout only when asked, and never offers it for a plain staff list', async () => {
    const staffOnly = draft(
      {
        columns: draft().preview.columns.slice(0, 3),
        rows: [ready],
        counts: {
          rows: 1,
          create: 1,
          update: 0,
          skip: 0,
          needsFixing: 0,
          warnings: 0,
          changes: 1,
        },
      },
      {
        mapping: ['employeeNumber', 'fullName', 'salary'],
        firstPayrollMonth: '2026-12',
      },
    );
    const calls = stubApi({
      created: staffOnly,
      patch: [staffOnly, staffOnly],
    });
    await reachReview();
    fireEvent.click(screen.getByRole('button', { name: 'Continue to import' }));
    expect(
      screen.queryByLabelText("Use this sheet's layout for payroll downloads"),
    ).toBeNull();
    fireEvent.click(
      screen.getByLabelText('I reviewed these employees and salary amounts.'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 employees' }));
    await waitFor(() =>
      expect(calls.find((c) => c.url.endsWith('/commit'))?.body).toEqual({
        expectedRevision: 1,
        previewDigest: 'a'.repeat(64),
        confirmed: true,
      }),
    );
    cleanup();

    // A payroll sheet offers it, ticked; unticking sends nothing.
    const payroll = draft(
      {
        rows: [ready],
        counts: {
          rows: 1,
          create: 1,
          update: 0,
          skip: 0,
          needsFixing: 0,
          warnings: 0,
          changes: 1,
        },
      },
      { firstPayrollMonth: '2026-12' },
    );
    const again = stubApi({ created: payroll, patch: [payroll, payroll] });
    await reachReview();
    fireEvent.click(screen.getByRole('button', { name: 'Continue to import' }));
    fireEvent.click(
      screen.getByLabelText("Use this sheet's layout for payroll downloads"),
    );
    fireEvent.click(
      screen.getByLabelText('I reviewed these employees and salary amounts.'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 employees' }));
    await waitFor(() =>
      expect(again.find((c) => c.url.endsWith('/commit'))?.body).toEqual({
        expectedRevision: 1,
        previewDigest: 'a'.repeat(64),
        confirmed: true,
      }),
    );
  });

  it('commits with the reviewed digest, then offers the report and undo', async () => {
    const clean = draft(
      {
        rows: [ready],
        counts: {
          rows: 1,
          create: 1,
          update: 0,
          skip: 0,
          needsFixing: 0,
          warnings: 0,
          changes: 1,
        },
      },
      { firstPayrollMonth: '2026-12' },
    );
    const calls = stubApi({ patch: [clean, clean] });
    const done = vi.fn();
    renderWizard(done);
    await uploadFile();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Save and continue' }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Review employees' }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Continue to import' }),
    );
    expect(
      screen.getByText(/monthly basic salaries from 1 December 2026/),
    ).toBeInTheDocument();
    const importButton = screen.getByRole('button', {
      name: 'Import 1 employees',
    });
    expect(importButton).toBeDisabled();
    fireEvent.click(
      screen.getByLabelText('I reviewed these employees and salary amounts.'),
    );
    // The sheet has a gross pay column, so keeping its layout is offered
    // and ticked (ADR 0038).
    expect(
      screen.getByLabelText("Use this sheet's layout for payroll downloads"),
    ).toBeChecked();
    fireEvent.click(importButton);
    expect(
      await screen.findByText('Imported: 1 added, 0 updated, 2 skipped.'),
    ).toBeInTheDocument();
    expect(calls.find((c) => c.url.endsWith('/commit'))!.body).toEqual({
      expectedRevision: 1,
      previewDigest: 'a'.repeat(64),
      confirmed: true,
      saveLayout: true,
    });
    expect(
      screen.getByRole('button', { name: 'Undo import' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Go to employees' }));
    expect(done).toHaveBeenCalledWith(1);
  });
});
