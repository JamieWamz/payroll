/**
 * jsdom has no showModal()/close(). This stands in for the browser
 * behaviour the Drawer relies on, so focus handling can be tested:
 * - showModal() opens the dialog and remembers what had focus;
 * - close() returns focus to that element if focus was in the dialog, then
 *   fires `close` in a later task, as browsers do;
 * - Escape in an open dialog closes it.
 * Returns a function that removes the stand-in again.
 */
export function installDialogStandIn(): () => void {
  const proto = HTMLDialogElement.prototype as Partial<HTMLDialogElement>;
  const previous = new WeakMap<HTMLDialogElement, Element | null>();
  proto.showModal = function (this: HTMLDialogElement) {
    previous.set(this, document.activeElement);
    this.setAttribute('open', '');
  };
  proto.close = function (this: HTMLDialogElement) {
    if (!this.hasAttribute('open')) return;
    this.removeAttribute('open');
    const before = previous.get(this);
    if (this.contains(document.activeElement) && before instanceof HTMLElement)
      before.focus();
    setTimeout(() => this.dispatchEvent(new Event('close')), 0);
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    const dialog = document.querySelector('dialog[open]');
    if (dialog instanceof HTMLDialogElement) dialog.close();
  };
  document.addEventListener('keydown', escape);
  return () => {
    document.removeEventListener('keydown', escape);
    delete proto.showModal;
    delete proto.close;
  };
}
