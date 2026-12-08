import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { useEffect, useRef, useState } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { installDialogStandIn } from '../test/dialog';
import { Drawer } from './Drawer';

let removeStandIn = () => {};
beforeAll(() => {
  removeStandIn = installDialogStandIn();
});
afterAll(() => removeStandIn());
afterEach(() => cleanup());

/** Lets the dialog's queued `close` event run. */
const closeEventDelivered = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

/** A page with a sheet that navigates, as the workspace shell does. */
function Shell() {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState('Overview');
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) heading.current?.focus();
  }, [page]);
  return (
    <>
      <h1 ref={heading} tabIndex={-1}>
        {page}
      </h1>
      <button type="button" onClick={() => setOpen(true)}>
        Account
      </button>
      <Drawer title="Your account" open={open} onClose={() => setOpen(false)}>
        <button
          type="button"
          onClick={() => {
            moved.current = true;
            setOpen(false);
            setPage('Password and sign-in');
          }}
        >
          Password and sign-in
        </button>
      </Drawer>
    </>
  );
}

function openSheet() {
  const trigger = screen.getByRole('button', { name: 'Account' });
  trigger.focus();
  fireEvent.click(trigger);
  const choice = screen.getByRole('button', { name: 'Password and sign-in' });
  choice.focus();
  return { trigger, choice };
}

describe('Drawer focus', () => {
  it('leaves focus on the new page heading after a page is chosen', async () => {
    render(<Shell />);
    const { choice } = openSheet();
    fireEvent.click(choice);
    await closeEventDelivered();
    expect(
      screen.getByRole('heading', { name: 'Password and sign-in' }),
    ).toHaveFocus();
  });

  it('returns focus to the opener on Escape', async () => {
    render(<Shell />);
    const { trigger, choice } = openSheet();
    fireEvent.keyDown(choice, { key: 'Escape' });
    await closeEventDelivered();
    expect(trigger).toHaveFocus();
  });

  it('returns focus to the opener when Close is pressed', async () => {
    render(<Shell />);
    const { trigger } = openSheet();
    const close = screen.getByRole('button', { name: 'Close' });
    close.focus();
    fireEvent.click(close);
    await closeEventDelivered();
    expect(trigger).toHaveFocus();
  });
});
