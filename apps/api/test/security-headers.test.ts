import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { documentLimits } from '../src/modules/documents/domain/file-check.js';
import { importLimits } from '../src/modules/workforce/import/limits.js';
import { loadEnvironment } from '../src/config/environment.js';
import {
  apiContentSecurityPolicy,
  strictTransportSecurity,
} from '../src/config/security-headers.js';
import type { Database } from '../src/infrastructure/database.js';
import { createMemoryEmailSender } from '../src/modules/notifications/email-sender.js';

const apps: Awaited<ReturnType<typeof buildApp>>[] = [];

const database: Database = {
  async checkHealth() {},
  async close() {},
  async withSystemTransaction() {
    throw new Error('Unexpected database use in header test');
  },
  async withTenantTransaction() {
    throw new Error('Unexpected database use in header test');
  },
};

const base = {
  DATABASE_URL: 'postgresql://app:test@localhost:5432/zampayroll',
  NODE_ENV: 'test',
};
const deployed = {
  DATABASE_URL: base.DATABASE_URL,
  DATA_ENCRYPTION_KEY: `k1:${Buffer.alloc(32, 7).toString('base64')}`,
  NODE_ENV: 'production',
  SESSION_COOKIE_SECURE: 'true',
  SMTP_URL: 'smtp://mail.example.invalid:587',
  WEB_ORIGIN: 'https://payroll.example.invalid',
};

async function app(variables: Record<string, string> = base) {
  const instance = await buildApp({
    database,
    environment: loadEnvironment(variables),
    emailSender: createMemoryEmailSender(),
  });
  instance.get('/api/test/request-id', async (request) => ({
    id: request.id,
  }));
  instance.get('/api/test/client-ip', async (request) => ({
    ip: request.ip,
  }));
  instance.get('/api/test/cached', async (_request, reply) =>
    reply.header('cache-control', 'private, max-age=60').send({ ok: true }),
  );
  instance.get('/api/test/download', async (_request, reply) =>
    reply
      .header('content-disposition', 'attachment; filename="payslip.pdf"')
      .type('application/pdf')
      .send(Buffer.from('%PDF-1.7 fixture')),
  );
  apps.push(instance);
  return instance;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map(async (instance) => instance.close()));
});

const baseline = {
  'content-security-policy': apiContentSecurityPolicy,
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
};

describe('API security header baseline', () => {
  it('is sent on success, guard refusals and unknown routes', async () => {
    const api = await app();
    for (const [url, status] of [
      ['/api/health/live', 200],
      ['/api/companies/7b0f8f3e-2a51-4d7c-9a8e-3f1d2c4b5a69/employees', 401],
      ['/api/auth/session', 401],
      ['/api/does-not-exist', 404],
    ] as const) {
      const response = await api.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(status);
      expect(response.headers, url).toMatchObject({
        ...baseline,
        'cache-control': 'no-store',
      });
      expect(response.headers['strict-transport-security'], url).toBe(
        undefined,
      );
    }
  });

  it('defaults to no-store on auth answers and keeps a route’s own policy', async () => {
    const api = await app();
    const login = await api.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {},
    });
    expect(login.headers['cache-control']).toBe('no-store');

    const cached = await api.inject({ method: 'GET', url: '/api/test/cached' });
    expect(cached.headers['cache-control']).toBe('private, max-age=60');
  });

  it('leaves file downloads intact', async () => {
    const api = await app();
    const response = await api.inject({
      method: 'GET',
      url: '/api/test/download',
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers).toMatchObject({
      ...baseline,
      'cache-control': 'no-store',
      'content-disposition': 'attachment; filename="payslip.pdf"',
      'content-type': 'application/pdf',
    });
    expect(response.body).toBe('%PDF-1.7 fixture');
  });
});

describe('Strict-Transport-Security', () => {
  const https = { 'x-forwarded-proto': 'https' };

  it('is sent in staging and production behind a trusted HTTPS proxy', async () => {
    for (const DEPLOYMENT_ENV of ['staging', 'production']) {
      const api = await app({
        ...deployed,
        DEPLOYMENT_ENV,
        TRUST_PROXY: 'true',
      });
      const response = await api.inject({
        method: 'GET',
        url: '/api/health/live',
        headers: https,
      });
      expect(response.headers['strict-transport-security']).toBe(
        strictTransportSecurity,
      );
    }
  });

  it('is not sent over plain HTTP, without a trusted proxy, or in development', async () => {
    const cases = [
      {
        variables: {
          ...deployed,
          DEPLOYMENT_ENV: 'production',
          TRUST_PROXY: 'true',
        },
        headers: {},
      },
      {
        variables: {
          ...deployed,
          DEPLOYMENT_ENV: 'production',
          TRUST_PROXY: 'false',
        },
        headers: https,
      },
      { variables: { ...base, TRUST_PROXY: 'true' }, headers: https },
    ];
    for (const { variables, headers } of cases) {
      const api = await app(variables);
      const response = await api.inject({
        method: 'GET',
        url: '/api/health/live',
        headers,
      });
      expect(response.headers['strict-transport-security']).toBe(undefined);
    }
  });
});

describe('request ids', () => {
  const nginxId = '0123456789abcdef0123456789abcdef';
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const idOf = async (variables: Record<string, string>, header?: string) => {
    const api = await app(variables);
    const response = await api.inject({
      method: 'GET',
      url: '/api/test/request-id',
      headers: header === undefined ? {} : { 'x-request-id': header },
    });
    return response.json<{ id: string }>().id;
  };

  it('are random UUIDs, never client-chosen', async () => {
    expect(await idOf(base)).toMatch(uuid);
    expect(await idOf(base, nginxId)).toMatch(uuid);
    expect(
      await idOf({ ...base, TRUST_PROXY: 'true' }, 'attacker-chosen'),
    ).toMatch(uuid);
  });

  it('reuse the trusted Nginx $request_id to join proxy and API logs', async () => {
    expect(await idOf({ ...base, TRUST_PROXY: 'true' }, nginxId)).toBe(nginxId);
  });
});

describe('web Nginx /api/ location', () => {
  it('sets the same framing, sniffing and content policy as the API', () => {
    const conf = readFileSync(
      new URL('../../web/docker/default.conf', import.meta.url),
      'utf8',
    );
    const api = conf.slice(conf.indexOf('location /api/'));
    const block = api.slice(0, api.indexOf('\n  }'));
    expect(block).toContain(
      `add_header Content-Security-Policy "${apiContentSecurityPolicy}" always;`,
    );
    expect(block).toContain('add_header X-Frame-Options "DENY" always;');
    expect(block).toContain(
      'add_header X-Content-Type-Options "nosniff" always;',
    );
    for (const header of [
      'Content-Security-Policy',
      'X-Content-Type-Options',
      'X-Frame-Options',
    ])
      expect(block).toContain(`proxy_hide_header ${header};`);
  });

  it('compresses the app’s files but never an API answer', () => {
    const read = (path: string) =>
      readFileSync(new URL(path, import.meta.url), 'utf8');
    const types = /gzip_types ([^;]+);/.exec(
      read('../../web/docker/nginx.conf'),
    )?.[1];
    expect(types).toContain('application/javascript');
    expect(types).not.toMatch(/json|\*/);
    const site = read('../../web/docker/default.conf');
    const api = site.slice(site.indexOf('location /api/'));
    expect(api.slice(0, api.indexOf('\n  }'))).toContain('gzip off;');
    // Nothing in front may compress them either.
    expect(read('../../../deploy/oci/nginx/zampayroll.conf')).not.toMatch(
      /gzip/,
    );
  });

  it('keys the rate limit and the forwarded address on the real client, never on a client-written header', () => {
    const read = (path: string) =>
      readFileSync(new URL(path, import.meta.url), 'utf8');
    const main = read('../../web/docker/nginx.conf');
    const site = read('../../web/docker/default.conf');
    expect(main).toMatch(/limit_req_zone \$binary_remote_addr /);
    expect(main).not.toMatch(/limit_req_zone \$http_/);
    expect(site).toContain('real_ip_header X-Real-IP;');
    expect(site).toContain('proxy_set_header X-Forwarded-For $remote_addr;');
    expect(site).not.toContain('$proxy_add_x_forwarded_for');
    // The public proxy must overwrite X-Real-IP for real_ip to be trusted.
    const host = read('../../../deploy/oci/nginx/zampayroll.conf');
    expect(host).toContain('proxy_set_header X-Real-IP $remote_addr;');
    // The host proxy is the first hop: it overwrites, never appends.
    expect(host).toContain('proxy_set_header X-Forwarded-For $remote_addr;');
    expect(host).not.toContain('$proxy_add_x_forwarded_for');
  });

  it('lets the largest upload the API accepts through', () => {
    for (const path of [
      '../../web/docker/nginx.conf',
      '../../../deploy/oci/nginx/zampayroll.conf',
    ]) {
      const conf = readFileSync(new URL(path, import.meta.url), 'utf8');
      const megabytes = Number(/client_max_body_size (\d+)m;/.exec(conf)?.[1]);
      expect(megabytes * 1024 * 1024).toBeGreaterThan(
        Math.max(importLimits.uploadBytes, documentLimits.bytes),
      );
    }
  });
});

describe('client address behind the proxy', () => {
  it('believes only the address the trusted proxy added, never one the client wrote', async () => {
    const api = await app({
      ...deployed,
      DEPLOYMENT_ENV: 'production',
      TRUST_PROXY: 'true',
    });
    const response = await api.inject({
      method: 'GET',
      url: '/api/test/client-ip',
      remoteAddress: '172.18.0.5',
      headers: { 'x-forwarded-for': '203.0.113.99, 198.51.100.7' },
    });
    // The right-most entry is the one the bundled Nginx wrote.
    expect(response.json()).toEqual({ ip: '198.51.100.7' });
  });

  it('uses the socket address when no proxy is trusted', async () => {
    const api = await app({
      ...deployed,
      DEPLOYMENT_ENV: 'production',
      TRUST_PROXY: 'false',
    });
    const response = await api.inject({
      method: 'GET',
      url: '/api/test/client-ip',
      remoteAddress: '172.18.0.5',
      headers: { 'x-forwarded-for': '203.0.113.99' },
    });
    expect(response.json()).toEqual({ ip: '172.18.0.5' });
  });

  it('ignores forwarded headers from a public peer even when a proxy is trusted', async () => {
    const api = await app({
      ...deployed,
      DEPLOYMENT_ENV: 'production',
      TRUST_PROXY: 'true',
    });
    const response = await api.inject({
      method: 'GET',
      url: '/api/test/client-ip',
      remoteAddress: '203.0.113.10',
      headers: {
        'x-forwarded-for': '198.51.100.7',
        'x-forwarded-proto': 'https',
      },
    });
    expect(response.json()).toEqual({ ip: '203.0.113.10' });
    expect(response.headers['strict-transport-security']).toBeUndefined();
  });
});
