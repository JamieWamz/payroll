import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StatutoryRules } from './Settings';

// Fictional rates and sources: test data only, never defaults.
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const contribution = {
  employeeRatePercent: '5',
  employerRatePercent: '5',
  employeeMonthlyCap: '1000.00',
  employerMonthlyCap: '1000.00',
};
const sources = ['zra', 'napsa', 'nhima'].map((authority) => ({
  authority,
  title: `${authority.toUpperCase()} test evidence`,
  uri: `https://www.${authority}.example/`,
  accessedOn: '2026-01-05',
}));
const reference = {
  version: 'TEST-2026',
  effectiveFrom: '2026-01-01',
  effectiveTo: '2026-12-31',
  reviewedOn: '2026-01-05',
  notes: 'Fictional notes.',
  parameters: {
    paye: {
      bands: [
        { upTo: '1000.00', ratePercent: '0' },
        { upTo: null, ratePercent: '10' },
      ],
    },
    napsa: contribution,
    nhima: contribution,
  },
  sources,
};
const verified = {
  id: 'r1',
  version: 'TEST-2026',
  status: 'verified',
  effectiveFrom: '2026-01-01',
  effectiveTo: '2026-12-31',
  rowVersion: 2,
  parameters: {
    schemaVersion: 'ZAMBIA-MONTHLY-1',
    ...reference.parameters,
    componentTreatments: {
      BASE_SALARY: { paye: 'taxable', napsa: 'included', nhima: 'included' },
    },
  },
  sources,
  verification: {
    verifiedAt: '2026-01-06T08:00:00.000Z',
    verifiedByMembershipId: 'm1',
    verifiedByYou: false,
    verifiedByName: 'Mutale Reviewer',
  },
};

function stubApi(rule: object = verified) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      calls.push({
        method,
        url,
        body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      if (url.endsWith('/references/zambia-2026')) return json(reference);
      if (url.endsWith('/pay-items'))
        return json({
          items: [
            {
              kind: 'allowance',
              code: 'HOUSING_ALLOWANCE',
              name: 'Housing Allowance',
              people: 10,
            },
            {
              kind: 'deduction',
              code: 'STAFF_LOAN',
              name: 'Staff Loan',
              people: 2,
            },
          ],
        });
      if (url.includes('/statutory-configurations?'))
        return json({ items: [verified] });
      if (url.endsWith('/statutory-configurations/r1')) return json(rule);
      if (url.endsWith('/statutory-configurations/r1/retire'))
        return json({ ...verified, status: 'retired', rowVersion: 3 });
      if (method === 'POST' && url.endsWith('/statutory-configurations'))
        return json({ id: 'r2' }, 201);
      return json({ message: 'unexpected' }, 500);
    }),
  );
  return calls;
}

const select = (label: RegExp) =>
  screen.getByLabelText(label) as HTMLSelectElement;
const form = () =>
  screen.getByRole('button', { name: 'Save draft rules' }).closest('form')!;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('statutory rules for pay items (ADR 0038, 0039)', () => {
  it('lists each allowance people get with nothing chosen, and refuses to save until it is', async () => {
    const calls = stubApi();
    render(<StatutoryRules base="/companies/c1" csrf="token" />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Use 2026 rates' }),
    );
    expect(await screen.findByText('HOUSING_ALLOWANCE')).toBeInTheDocument();
    expect(
      screen.getByText('Housing Allowance · 10 people'),
    ).toBeInTheDocument();
    // Deductions need no tax treatment.
    expect(screen.queryByText('STAFF_LOAN')).toBeNull();
    for (const authority of ['PAYE', 'NAPSA', 'NHIMA'])
      expect(
        select(new RegExp(`^${authority} for Housing Allowance`)),
      ).toHaveValue('');

    fireEvent.submit(form());
    expect(
      await screen.findByText(
        'Choose the PAYE, NAPSA and NHIMA treatment for every earning, allowances included.',
      ),
    ).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);

    fireEvent.change(select(/^PAYE for Housing Allowance/), {
      target: { value: 'taxable' },
    });
    fireEvent.change(select(/^NAPSA for Housing Allowance/), {
      target: { value: 'included' },
    });
    fireEvent.change(select(/^NHIMA for Housing Allowance/), {
      target: { value: 'excluded' },
    });
    fireEvent.submit(form());
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({
        parameters: {
          componentTreatments: {
            BASE_SALARY: {
              paye: 'taxable',
              napsa: 'included',
              nhima: 'included',
            },
            HOUSING_ALLOWANCE: {
              paye: 'taxable',
              napsa: 'included',
              nhima: 'excluded',
            },
          },
        },
      }),
    );
  });

  it('starts a new version from verified rules, leaving the start date to the reviewer', async () => {
    stubApi();
    render(<StatutoryRules base="/companies/c1" csrf="token" />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Review evidence' }),
    );
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'New version from these rules',
      }),
    );
    expect(await screen.findByLabelText('Version name')).toHaveValue(
      'TEST-2026-2',
    );
    expect(screen.getByLabelText('Effective from')).toHaveValue('');
    expect(screen.getByLabelText('Effective to (optional)')).toHaveValue(
      '2026-12-31',
    );
    expect(screen.getByDisplayValue('BASE_SALARY')).toBeInTheDocument();
    expect(await screen.findByText('HOUSING_ALLOWANCE')).toBeInTheDocument();
    expect(screen.getByLabelText('NAPSA employee rate (%)')).toHaveValue('5');
  });
});

const cells = (table: string) =>
  within(screen.getByRole('table', { name: table }))
    .getAllByRole('row')
    .slice(1)
    .map((row) =>
      [...row.querySelectorAll('th, td')].map((cell) => cell.textContent),
    );

it('shows the published rates from the API with their sources', async () => {
  stubApi();
  render(<StatutoryRules base="/companies/c1" csrf="token" />);
  await screen.findByRole('table', { name: '2026 rates by authority' });
  expect(cells('2026 rates by authority')).toEqual([
    [
      'ZRA (PAYE)',
      '0% and 10%',
      'Nothing',
      'Taxable pay, in bands ending at K 1,000.00 a month',
    ],
    [
      'NAPSA',
      '5%, at most K 1,000.00 a month',
      '5%, at most K 1,000.00 a month',
      'Gross earnings',
    ],
    [
      'NHIMA',
      '5%, at most K 1,000.00 a month',
      '5%, at most K 1,000.00 a month',
      'Basic salary',
    ],
  ]);
  expect(
    screen.getByRole('link', { name: 'NAPSA test evidence' }),
  ).toHaveAttribute('href', 'https://www.napsa.example/');
  expect(document.body).not.toHaveTextContent('Fictional notes.');
});

describe('reviewing one version', () => {
  const open = async () => {
    render(<StatutoryRules base="/companies/c1" csrf="token" />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Review evidence' }),
    );
    await screen.findByRole('heading', { name: 'Review TEST-2026' });
  };
  it('lays out the rates, limits and treatments, and names the reviewer', async () => {
    stubApi();
    await open();
    expect(cells('PAYE bands for one month')).toEqual([
      ['Up to K 1,000.00', '0%'],
      ['Above K 1,000.00', '10%'],
    ]);
    expect(cells('NAPSA and NHIMA rates')).toEqual([
      [
        'NAPSA',
        '5%, at most K 1,000.00 a month',
        '5%, at most K 1,000.00 a month',
      ],
      [
        'NHIMA',
        '5%, at most K 1,000.00 a month',
        '5%, at most K 1,000.00 a month',
      ],
    ]);
    expect(cells('Treatment of each earning')).toEqual([
      ['Basic salary (BASE_SALARY)', 'Taxable', 'Included', 'Included'],
    ]);
    expect(
      screen.getByText('Verified on 6 Jan 2026 by Mutale Reviewer.'),
    ).toBeVisible();
    // No stored JSON, timestamps or record numbers.
    expect(document.body).not.toHaveTextContent('schemaVersion');
    expect(document.body).not.toHaveTextContent('2026-01-06T');
    expect(document.body).not.toHaveTextContent('m1');
  });

  it('shows rules it can’t lay out exactly as stored', async () => {
    stubApi({
      ...verified,
      parameters: { ...verified.parameters, extraLevy: { ratePercent: '2' } },
      verification: {
        ...verified.verification,
        verifiedByYou: true,
        verifiedByName: null,
      },
    });
    await open();
    expect(screen.getByText(/"extraLevy"/)).toBeInTheDocument();
    expect(
      screen.queryByRole('table', { name: 'PAYE bands for one month' }),
    ).toBeNull();
    expect(
      screen.getByText('Verified on 6 Jan 2026 by you.'),
    ).toBeInTheDocument();
  });

  it('asks before retiring a version', async () => {
    const calls = stubApi();
    await open();
    const posts = () => calls.filter((c) => c.method === 'POST');
    fireEvent.click(screen.getByRole('button', { name: 'Retire version' }));
    expect(screen.getByText(/can’t be made active again/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Keep it active' }));
    expect(posts()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Retire version' }));
    fireEvent.click(screen.getByRole('button', { name: 'Retire TEST-2026' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toMatchObject({
      url: expect.stringContaining('/statutory-configurations/r1/retire'),
      body: { expectedRowVersion: 2 },
    });
  });
});
