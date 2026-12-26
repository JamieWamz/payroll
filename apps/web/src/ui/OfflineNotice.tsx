import { useSyncExternalStore } from 'react';

const subscribe = (changed: () => void) => {
  window.addEventListener('online', changed);
  window.addEventListener('offline', changed);
  return () => {
    window.removeEventListener('online', changed);
    window.removeEventListener('offline', changed);
  };
};

/**
 * Says when the device reports no connection. It only informs: browsers can
 * be wrong about this, so nothing is blocked. The live region is always in
 * the page, so screen readers hear the message when it appears.
 */
export function OfflineNotice() {
  const online = useSyncExternalStore(
    subscribe,
    () => navigator.onLine,
    () => true,
  );
  return (
    <div aria-live="polite" className="offline-status">
      {!online && (
        <p className="offline-notice">
          Your device looks offline. Saving may not work until you reconnect.
        </p>
      )}
    </div>
  );
}
