import { describe, expect, it } from 'vitest';

import { loadEnvironment } from '../src/config/environment.js';

describe('loadEnvironment', () => {
  it('uses safe local defaults', () => {
    expect(
      loadEnvironment({
        DATABASE_URL: 'postgresql://app:test@localhost:5432/zampayroll',
      }),
    ).toEqual({
      DATABASE_CONNECTION_TIMEOUT_MS: 5_000,
      DATABASE_IDLE_TIMEOUT_MS: 30_000,
      DATABASE_POOL_MAX: 10,
      DATABASE_SSL: false,
      DATABASE_STATEMENT_TIMEOUT_MS: 5_000,
      DATABASE_URL: 'postgresql://app:test@localhost:5432/zampayroll',
      DEPLOYMENT_ENV: 'development',
      HOST: '127.0.0.1',
      LOG_LEVEL: 'info',
      NODE_ENV: 'development',
      PORT: 3000,
      SESSION_ABSOLUTE_TTL_SECONDS: 28_800,
      SESSION_COOKIE_SECURE: false,
      SESSION_IDLE_TTL_SECONDS: 1_800,
      TRUST_PROXY: false,
      WEB_ORIGIN: 'http://127.0.0.1:5173',
      BACKGROUND_JOBS: 'in-process',
      RETENTION_MODE: 'dry-run',
      SELF_SIGNUP: 'open',
      EXPENSIVE_REQUESTS_PER_MINUTE: 30,
      EMAIL_OUTBOX_POLL_MS: 5_000,
      MAIL_FROM: 'ZamPayroll <no-reply@zampayroll.invalid>',
      MAIL_OUTBOX_DIR: '.mail-outbox',
      MFA_ENFORCEMENT: 'required',
    });
  });

  it('allows two-step enforcement off only in automated tests', () => {
    const base = {
      DATABASE_URL: 'postgresql://app:test@localhost:5432/zampayroll',
    };
    expect(() => loadEnvironment({ ...base, MFA_ENFORCEMENT: 'off' })).toThrow(
      'MFA_ENFORCEMENT',
    );
    expect(loadEnvironment({ ...base, NODE_ENV: 'test' }).MFA_ENFORCEMENT).toBe(
      'off',
    );
    expect(
      loadEnvironment({
        ...base,
        NODE_ENV: 'test',
        MFA_ENFORCEMENT: 'required',
      }).MFA_ENFORCEMENT,
    ).toBe('required');
  });

  it('treats blank encryption and SMTP settings as unset', () => {
    const environment = loadEnvironment({
      DATABASE_URL: 'postgresql://app:test@localhost:5432/zampayroll',
      DATA_ENCRYPTION_KEY: '',
      SMTP_URL: '',
    });
    expect(environment.DATA_ENCRYPTION_KEY).toBeUndefined();
    expect(environment.SMTP_URL).toBeUndefined();
  });

  it('requires an encryption key and SMTP outside development', () => {
    expect(() =>
      loadEnvironment({
        NODE_ENV: 'production',
        DEPLOYMENT_ENV: 'production',
        DATABASE_URL: 'postgresql://app:test@localhost:5432/zampayroll',
        WEB_ORIGIN: 'https://payroll.example.com',
        SESSION_COOKIE_SECURE: 'true',
      }),
    ).toThrow(/DATA_ENCRYPTION_KEY.*SMTP_URL|SMTP_URL.*DATA_ENCRYPTION_KEY/);
    expect(() =>
      loadEnvironment({
        DATABASE_URL: 'postgresql://app:test@localhost:5432/zampayroll',
        DATA_ENCRYPTION_KEY: 'k1:short',
      }),
    ).toThrow(/DATA_ENCRYPTION_KEY/);
  });

  it('requires HTTPS and secure cookies in production', () => {
    const production = {
      NODE_ENV: 'production',
      DEPLOYMENT_ENV: 'production',
      DATABASE_URL: 'postgresql://app:test@localhost:5432/zampayroll',
      WEB_ORIGIN: 'https://payroll.example.com',
      SESSION_COOKIE_SECURE: 'true',
      DATA_ENCRYPTION_KEY: `k1:${'A'.repeat(43)}=`,
      SMTP_URL: 'smtp://mail.example.com:587',
    };
    expect(loadEnvironment(production).SESSION_COOKIE_SECURE).toBe(true);
    expect(() =>
      loadEnvironment({ ...production, SESSION_COOKIE_SECURE: 'false' }),
    ).toThrow('SESSION_COOKIE_SECURE');
    expect(() =>
      loadEnvironment({
        ...production,
        WEB_ORIGIN: 'http://payroll.example.com',
      }),
    ).toThrow('HTTPS');
  });

  it('requires staging and production deployment labels to use production mode', () => {
    const secureDeployment = {
      DATABASE_URL: 'postgresql://app:test@localhost:5432/zampayroll',
      WEB_ORIGIN: 'https://staging.example.com',
      SESSION_COOKIE_SECURE: 'true',
      DATA_ENCRYPTION_KEY: `k1:${'A'.repeat(43)}=`,
      SMTP_URL: 'smtp://mail.example.com:587',
    };

    expect(() =>
      loadEnvironment({ ...secureDeployment, DEPLOYMENT_ENV: 'staging' }),
    ).toThrow('NODE_ENV');
    expect(() =>
      loadEnvironment({
        ...secureDeployment,
        DEPLOYMENT_ENV: 'development',
        NODE_ENV: 'production',
      }),
    ).toThrow('DEPLOYMENT_ENV');
    expect(
      loadEnvironment({
        ...secureDeployment,
        DEPLOYMENT_ENV: 'staging',
        NODE_ENV: 'production',
      }).DEPLOYMENT_ENV,
    ).toBe('staging');
  });

  it.each([
    'https://user:pass@example.com',
    'https://example.com/path',
    'https://example.com?token=hidden',
    'ftp://example.com',
  ])('rejects an ambiguous web origin without echoing its value', (origin) => {
    expect(() =>
      loadEnvironment({
        DATABASE_URL: 'postgresql://app:test@localhost:5432/zampayroll',
        WEB_ORIGIN: origin,
      }),
    ).toThrow('WEB_ORIGIN');
  });

  it('rejects an invalid port without echoing unrelated values', () => {
    expect(() =>
      loadEnvironment({
        DATABASE_URL: 'postgresql://app:test@localhost:5432/zampayroll',
        PORT: '70000',
        SECRET_VALUE: 'do-not-log',
      }),
    ).toThrow('Invalid environment configuration: PORT');

    try {
      loadEnvironment({
        DATABASE_URL: 'postgresql://app:test@localhost:5432/zampayroll',
        PORT: '70000',
        SECRET_VALUE: 'do-not-log',
      });
    } catch (error) {
      expect(String(error)).not.toContain('do-not-log');
    }
  });

  it('rejects a non-PostgreSQL database URL', () => {
    expect(() =>
      loadEnvironment({ DATABASE_URL: 'https://example.com' }),
    ).toThrow('DATABASE_URL: must be a PostgreSQL URL');
  });

  it('requires the absolute session lifetime to cover the idle lifetime', () => {
    expect(() =>
      loadEnvironment({
        DATABASE_URL: 'postgresql://app:test@localhost:5432/zampayroll',
        SESSION_ABSOLUTE_TTL_SECONDS: '900',
        SESSION_IDLE_TTL_SECONDS: '1800',
      }),
    ).toThrow('SESSION_ABSOLUTE_TTL_SECONDS');
  });

  it('runs background jobs in the API unless a separate worker is chosen', () => {
    const base = {
      DATABASE_URL: 'postgresql://app:test@localhost:5432/zampayroll',
    };
    expect(
      loadEnvironment({ ...base, BACKGROUND_JOBS: 'worker' }),
    ).toMatchObject({ BACKGROUND_JOBS: 'worker' });
    expect(() => loadEnvironment({ ...base, BACKGROUND_JOBS: 'cron' })).toThrow(
      'BACKGROUND_JOBS',
    );
  });
});
