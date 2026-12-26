// GET /public/settings: whether sign-up is open and how to reach support.
// The API enforces sign-up itself; the screens only stop offering it.
import { useEffect, useState } from 'react';

export interface PublicSettings {
  selfSignup: 'open' | 'invitation-only';
  support: { email: string | null; phone: string | null } | null;
}

/**
 * A plain fetch, not the API client: this public request must never count
 * as a session ending. Any failure leaves the settings unknown (undefined).
 */
export function usePublicSettings(): PublicSettings | undefined {
  const [settings, setSettings] = useState<PublicSettings>();
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/public/settings', {
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then((response) =>
        response.ok ? (response.json() as Promise<PublicSettings>) : undefined,
      )
      .then((value) => {
        if (!controller.signal.aborted) setSettings(value);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  return settings;
}
