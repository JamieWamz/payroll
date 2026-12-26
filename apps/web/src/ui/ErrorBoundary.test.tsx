import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from './ErrorBoundary';
import { OfflineNotice } from './OfflineNotice';

function Broken(): never {
  throw new Error('internal detail');
}

describe('error screen', () => {
  // React also reports a caught error to the console.
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('replaces only the broken page and offers a reload', () => {
    render(
      <>
        <nav>Menu</nav>
        <ErrorBoundary scope="page">
          <Broken />
        </ErrorBoundary>
      </>,
    );
    expect(screen.getByText('Menu')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'This page stopped working',
    );
    expect(screen.getByRole('button', { name: 'Reload' })).toBeVisible();
    // Technical details stay out of sight.
    expect(document.body).not.toHaveTextContent('internal detail');
  });

  it('clears when another page opens', () => {
    const { rerender } = render(
      <ErrorBoundary key="People" scope="page">
        <Broken />
      </ErrorBoundary>,
    );
    rerender(
      <ErrorBoundary key="Payroll" scope="page">
        <p>Payroll runs</p>
      </ErrorBoundary>,
    );
    expect(screen.getByText('Payroll runs')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('covers a failure of the whole app', () => {
    render(
      <ErrorBoundary scope="app">
        <Broken />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('main')).toHaveTextContent(
      'ZamPayroll stopped working',
    );
  });
});

describe('offline message', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('appears and clears with the connection, in one live region', () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const { container } = render(<OfflineNotice />);
    const status = container.querySelector('[aria-live="polite"]');
    expect(status).toBeEmptyDOMElement();
    online.mockReturnValue(false);
    fireEvent(window, new Event('offline'));
    expect(status).toHaveTextContent('Your device looks offline.');
    online.mockReturnValue(true);
    fireEvent(window, new Event('online'));
    expect(status).toBeEmptyDOMElement();
  });
});
