import { describe, expect, it } from 'vitest';

import {
  smtpTimeouts,
  smtpUrlWithTimeouts,
} from '../src/modules/notifications/email-sender.js';

describe('SMTP timeouts (ADR 0035)', () => {
  it('adds timeouts that keep one send inside the 120-second outbox lease', () => {
    const url = new URL(
      smtpUrlWithTimeouts('smtps://user:secret@mail.example.com:465'),
    );
    expect(Object.fromEntries(url.searchParams)).toEqual(smtpTimeouts);
    const worstCase = Object.values(smtpTimeouts).reduce(
      (total, value) => total + Number(value),
      0,
    );
    expect(worstCase).toBeLessThan(120_000);
  });

  it('keeps a timeout the operator set, and the rest of the URL', () => {
    const url = new URL(
      smtpUrlWithTimeouts(
        'smtp://user:secret@mail.example.com:587?socketTimeout=20000&pool=true',
      ),
    );
    expect(url.searchParams.get('socketTimeout')).toBe('20000');
    expect(url.searchParams.get('pool')).toBe('true');
    expect(url.searchParams.get('connectionTimeout')).toBe('10000');
    expect(url.username).toBe('user');
  });
});
