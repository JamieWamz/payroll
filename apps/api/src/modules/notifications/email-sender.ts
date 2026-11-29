import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

import nodemailer from 'nodemailer';

import type { Environment } from '../../config/environment.js';
import type { RenderedEmail } from './templates.js';

export interface EmailMessage extends RenderedEmail {
  readonly to: string;
}

/** A channel that delivers email. SMS and WhatsApp channels come later. */
export interface EmailSender {
  readonly kind: 'file' | 'smtp' | 'memory';
  send(message: EmailMessage): Promise<void>;
}

/**
 * Development and test sender: writes each message as an .eml file that only
 * the current user can read. Refuses to run in staging or production.
 */
export function createFileEmailSender(
  directory: string,
  from: string,
  deploymentEnv: Environment['DEPLOYMENT_ENV'],
): EmailSender {
  if (deploymentEnv !== 'development') {
    throw new Error('The file email sender is for development only');
  }
  const folder = resolve(directory);
  const builder = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: 'unix',
  });
  return {
    kind: 'file',
    async send(message) {
      const built = await builder.sendMail({ from, ...message });
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}.eml`;
      await writeFile(resolve(folder, name), built.message as Buffer, {
        mode: 0o600,
        flag: 'wx',
      });
    },
  };
}

export function createSmtpEmailSender(url: string, from: string): EmailSender {
  const transport = nodemailer.createTransport(url);
  return {
    kind: 'smtp',
    async send(message) {
      await transport.sendMail({ from, ...message });
    },
  };
}

/** Collects messages in memory, for tests. */
export function createMemoryEmailSender(): EmailSender & {
  readonly sent: EmailMessage[];
  failNext: number;
} {
  const sent: EmailMessage[] = [];
  const sender = {
    kind: 'memory' as const,
    sent,
    failNext: 0,
    async send(message: EmailMessage) {
      if (sender.failNext > 0) {
        sender.failNext -= 1;
        throw Object.assign(new Error('Simulated failure'), {
          code: 'ESIMULATED',
        });
      }
      sent.push(message);
    },
  };
  return sender;
}

export function createEmailSender(environment: Environment): EmailSender {
  return environment.SMTP_URL
    ? createSmtpEmailSender(environment.SMTP_URL, environment.MAIL_FROM)
    : createFileEmailSender(
        environment.MAIL_OUTBOX_DIR,
        environment.MAIL_FROM,
        environment.DEPLOYMENT_ENV,
      );
}
