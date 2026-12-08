import { useEffect, useId, useRef, type ReactNode } from 'react';
import './drawer.css';

/**
 * Side sheet (768px+) or bottom sheet (phones) on the native <dialog>:
 * the browser traps focus and closes on Escape; focus returns to the
 * element that opened it, unless an action in the sheet has already moved
 * focus to the page it opened.
 */
export function Drawer({
  title,
  open,
  onClose,
  children,
  placement = 'end',
}: {
  title: string;
  /** Which edge the side sheet opens from on wide screens. */
  placement?: 'start' | 'end';
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      opener.current = document.activeElement;
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    } else if (!open && dialog.open) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    }
  }, [open]);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const closed = () => {
      onClose();
      // Choosing a page in the sheet moves focus to that page's heading
      // before this (queued) close event arrives: leave it there. Escape,
      // Close and the backdrop leave focus on the page body, in the sheet
      // or already back on the opener, so it returns to the opener.
      const active = document.activeElement;
      const movedOn =
        active !== null &&
        active !== document.body &&
        active !== opener.current &&
        !dialog.contains(active);
      if (!movedOn && opener.current instanceof HTMLElement)
        opener.current.focus();
    };
    dialog.addEventListener('close', closed);
    return () => dialog.removeEventListener('close', closed);
  }, [onClose]);
  return (
    <dialog
      ref={ref}
      className={`drawer drawer--${placement}`}
      aria-labelledby={titleId}
      onClick={(event) => {
        // A tap on the backdrop (outside the sheet) closes it.
        if (event.target === ref.current) ref.current?.close();
      }}
    >
      <div className="drawer-sheet">
        <header className="drawer-header">
          <h2 id={titleId}>{title}</h2>
          <button
            type="button"
            className="text-button"
            onClick={() => ref.current?.close()}
          >
            Close
          </button>
        </header>
        <div className="drawer-body">{open ? children : null}</div>
      </div>
    </dialog>
  );
}
