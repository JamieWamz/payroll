import { z } from 'zod';

/** Treats an empty variable (as in a copied .env.example) as unset. */
const blankToUndefined = (value: unknown) => (value === '' ? undefined : value);

const environmentSchema = z
  .object({
    DEPLOYMENT_ENV: z
      .enum(['development', 'staging', 'production'])
      .default('development'),
    DATABASE_CONNECTION_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(30_000)
      .default(5_000),
    DATABASE_IDLE_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(300_000)
      .default(30_000),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
    DATABASE_SSL: z.stringbool().default(false),
    DATABASE_STATEMENT_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(30_000)
      .default(5_000),
    DATABASE_URL: z.url().refine(
      (value) => {
        const protocol = new URL(value).protocol;
        return protocol === 'postgres:' || protocol === 'postgresql:';
      },
      { message: 'must be a PostgreSQL URL' },
    ),
    HOST: z.string().min(1).default('127.0.0.1'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    SESSION_ABSOLUTE_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(900)
      .max(604_800)
      .default(28_800),
    SESSION_COOKIE_SECURE: z.stringbool().default(false),
    SESSION_IDLE_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(86_400)
      .default(1_800),
    TRUST_PROXY: z.stringbool().default(false),
    /** "<key-id>:<32 random bytes as base64>"; required outside development. */
    DATA_ENCRYPTION_KEY: z.preprocess(
      blankToUndefined,
      z
        .string()
        .regex(/^[a-z0-9-]{1,16}:[A-Za-z0-9+/]{43}=$/, {
          message: 'must be "<key-id>:<32 bytes as base64>"',
        })
        .optional(),
    ),
    /**
     * Retired keys, comma-separated, same format: still used to decrypt values
     * written before a rotation, never to encrypt (docs/operations-runbook.md).
     */
    DATA_ENCRYPTION_PREVIOUS_KEYS: z.preprocess(
      blankToUndefined,
      z
        .string()
        .transform((value) => value.split(',').map((key) => key.trim()))
        .pipe(
          z
            .array(
              z.string().regex(/^[a-z0-9-]{1,16}:[A-Za-z0-9+/]{43}=$/, {
                message: 'must be "<key-id>:<32 bytes as base64>" entries',
              }),
            )
            .max(5),
        )
        .optional(),
    ),
    /** smtp:// or smtps:// URL; without it, email is written to MAIL_OUTBOX_DIR. */
    SMTP_URL: z.preprocess(
      blankToUndefined,
      z
        .url()
        .refine(
          (value) => ['smtp:', 'smtps:'].includes(new URL(value).protocol),
          {
            message: 'must be an smtp:// or smtps:// URL',
          },
        )
        .optional(),
    ),
    MAIL_FROM: z
      .string()
      .trim()
      .min(3)
      .max(200)
      .default('ZamPayroll <no-reply@zampayroll.invalid>'),
    MAIL_OUTBOX_DIR: z.string().trim().min(1).max(500).default('.mail-outbox'),
    /** Two-step sign-in for Owners, Administrators and enrolled users. */
    MFA_ENFORCEMENT: z.enum(['required', 'off']).optional(),
    /**
     * Where email sending and the daily retention job run (ADR 0035):
     * inside the API process, or in the separate worker (`dist/worker.js`).
     */
    BACKGROUND_JOBS: z.enum(['in-process', 'worker']).default('in-process'),
    /**
     * ADR 0031 amendment: retention only reports what it would remove unless
     * this is set to "apply" deliberately.
     */
    RETENTION_MODE: z.enum(['dry-run', 'apply']).default('dry-run'),
    /**
     * Whether anyone may create a workspace from the sign-in page, or only
     * someone holding an operator's workspace invitation (controlled launch).
     */
    SELF_SIGNUP: z.enum(['open', 'invitation-only']).default('open'),
    /** Per-session budget for PDFs, files, exports and calculation. */
    EXPENSIVE_REQUESTS_PER_MINUTE: z.coerce
      .number()
      .int()
      .min(5)
      .max(600)
      .default(30),
    /** Shown on the sign-in page, About and the footer when set. */
    SUPPORT_EMAIL: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.email().optional(),
    ),
    SUPPORT_PHONE: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .string()
        .trim()
        .regex(/^[+0-9 ()-]{6,30}$/)
        .optional(),
    ),
    EMAIL_OUTBOX_POLL_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(600_000)
      .default(5_000),
    WEB_ORIGIN: z.url().default('http://127.0.0.1:5173'),
  })
  .refine(
    (environment) =>
      environment.SESSION_ABSOLUTE_TTL_SECONDS >=
      environment.SESSION_IDLE_TTL_SECONDS,
    {
      message: 'must be at least the session idle TTL',
      path: ['SESSION_ABSOLUTE_TTL_SECONDS'],
    },
  )
  .superRefine((environment, context) => {
    let origin: URL;
    try {
      origin = new URL(environment.WEB_ORIGIN);
    } catch {
      return;
    }
    if (
      !['http:', 'https:'].includes(origin.protocol) ||
      origin.origin !== environment.WEB_ORIGIN
    ) {
      context.addIssue({
        code: 'custom',
        path: ['WEB_ORIGIN'],
        message:
          'must be an HTTP(S) origin without credentials, path, query or fragment',
      });
    }
    if (environment.NODE_ENV === 'production') {
      if (!environment.SESSION_COOKIE_SECURE) {
        context.addIssue({
          code: 'custom',
          path: ['SESSION_COOKIE_SECURE'],
          message: 'must be true in production',
        });
      }
      if (origin.protocol !== 'https:') {
        context.addIssue({
          code: 'custom',
          path: ['WEB_ORIGIN'],
          message: 'must use HTTPS in production',
        });
      }
    }
    if (
      environment.MFA_ENFORCEMENT === 'off' &&
      environment.NODE_ENV !== 'test'
    ) {
      context.addIssue({
        code: 'custom',
        path: ['MFA_ENFORCEMENT'],
        message: 'can be off only in automated tests',
      });
    }
    if (['staging', 'production'].includes(environment.DEPLOYMENT_ENV)) {
      if (environment.DATA_ENCRYPTION_KEY === undefined)
        context.addIssue({
          code: 'custom',
          path: ['DATA_ENCRYPTION_KEY'],
          message: 'is required for staging and production deployments',
        });
      if (environment.SMTP_URL === undefined)
        context.addIssue({
          code: 'custom',
          path: ['SMTP_URL'],
          message: 'is required for staging and production deployments',
        });
    }
    if (
      ['staging', 'production'].includes(environment.DEPLOYMENT_ENV) &&
      environment.NODE_ENV !== 'production'
    ) {
      context.addIssue({
        code: 'custom',
        path: ['NODE_ENV'],
        message: 'must be production for staging and production deployments',
      });
    }
    if (
      environment.NODE_ENV === 'production' &&
      environment.DEPLOYMENT_ENV === 'development'
    ) {
      context.addIssue({
        code: 'custom',
        path: ['DEPLOYMENT_ENV'],
        message: 'must be staging or production when NODE_ENV is production',
      });
    }
  })
  // Tests default to off; MFA tests turn it on. Everything else is required.
  .transform((environment) => ({
    ...environment,
    MFA_ENFORCEMENT:
      environment.MFA_ENFORCEMENT ??
      (environment.NODE_ENV === 'test' ? 'off' : 'required'),
  }))
  .readonly();

export type Environment = z.infer<typeof environmentSchema>;

export function loadEnvironment(
  input: NodeJS.ProcessEnv = process.env,
): Environment {
  const result = environmentSchema.safeParse(input);

  if (!result.success) {
    const failures = result.error.issues
      .map(
        (issue) => `${issue.path.join('.') || 'environment'}: ${issue.message}`,
      )
      .join('; ');

    throw new Error(`Invalid environment configuration: ${failures}`);
  }

  return result.data;
}
