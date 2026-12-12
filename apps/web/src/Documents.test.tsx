import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EmployeeDocuments, MyDocuments } from './Documents';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const json = (body: unknown, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

// Fictional document.
const contract = {
  id: 'd-1',
  title: 'Employment contract',
  category: 'contract',
  fileName: 'contract.pdf',
  byteSize: 2048,
  sharedWithEmployee: true,
  acknowledgementRequired: true,
  acknowledgedAt: null,
  uploadedAt: '2026-02-01T09:00:00Z',
  removedAt: null,
  version: 1,
};

describe('employee documents', () => {
  it('lets HR see sharing state and hides upload without permission', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ items: [contract] })),
    );
    render(
      <EmployeeDocuments
        base="/companies/c"
        csrf="t"
        employeeId="e"
        canUpload={false}
      />,
    );
    expect(await screen.findByText('Employment contract')).toBeTruthy();
    expect(screen.getByText('Waiting for acknowledgement')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add document' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });

  it('lets the employee confirm they have read a document', async () => {
    const posted: string[] = [];
    let acknowledged = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          posted.push(url);
          acknowledged = true;
          return json(null, 204);
        }
        return json({
          items: [
            {
              ...contract,
              acknowledgedAt: acknowledged ? '2026-02-02T09:00:00Z' : null,
            },
          ],
        });
      }),
    );
    render(<MyDocuments base="/companies/c" csrf="t" />);
    const button = await screen.findByRole('button', {
      name: 'I have read it',
    });
    await act(async () => {
      button.click();
    });
    expect(posted).toEqual(['/api/companies/c/me/documents/d-1/acknowledge']);
    expect(await screen.findByText(/you confirmed it/)).toBeTruthy();
  });
});
