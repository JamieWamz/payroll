// Email templates. Params are small flat strings with no secrets; the one-time
// token (when a template needs one) is passed separately at send time and
// appears only in the message body.

export const emailTemplates = [
  'invitation',
  'password-reset',
  'password-changed',
  'mfa-enabled',
  'recovery-code-used',
] as const;
export type EmailTemplate = (typeof emailTemplates)[number];

export interface RenderedEmail {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export interface TemplateContext {
  readonly productName: string;
  readonly webOrigin: string;
}

type Params = Readonly<Record<string, string>>;

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        character
      ]!,
  );

interface Body {
  subject: string;
  paragraphs: string[];
  action?: { label: string; url: string };
  closing: string;
}

function render(body: Body, context: TemplateContext): RenderedEmail {
  const text = [
    ...body.paragraphs,
    ...(body.action ? [`${body.action.label}: ${body.action.url}`] : []),
    body.closing,
    `— ${context.productName}`,
  ].join('\n\n');
  const html = `<!doctype html><html><body style="font-family:Inter,Arial,sans-serif;color:#0E2B25;line-height:1.5;max-width:560px">${body.paragraphs
    .map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`)
    .join('')}${
    body.action
      ? `<p><a href="${escapeHtml(body.action.url)}" style="display:inline-block;padding:12px 20px;background:#0E2B25;color:#ffffff;text-decoration:none;border-radius:6px">${escapeHtml(body.action.label)}</a></p><p style="font-size:13px;color:#3D5A52">Or open this link: ${escapeHtml(body.action.url)}</p>`
      : ''
  }<p>${escapeHtml(body.closing)}</p><p style="font-size:13px;color:#3D5A52">${escapeHtml(context.productName)}</p></body></html>`;
  return { subject: body.subject, text, html };
}

export function renderEmail(
  template: EmailTemplate,
  params: Params,
  secret: string | undefined,
  context: TemplateContext,
): RenderedEmail {
  const company = params['companyName'] ?? 'your company';
  switch (template) {
    case 'invitation':
      if (!secret) throw new Error('Invitation email needs its token');
      return render(
        {
          subject: `You’re invited to ${company} on ${context.productName}`,
          paragraphs: [
            `${company} has invited you to ${context.productName} as ${params['roleName'] ?? 'a team member'}.`,
            'The invitation works once and expires in 48 hours.',
            ...(params['employeeInvitation'] === 'true'
              ? [
                  'To accept, you’ll also need your employee number. Ask your employer for it if you don’t know it.',
                ]
              : []),
          ],
          action: {
            label: 'Accept the invitation',
            url: `${context.webOrigin}/#invite=${secret}`,
          },
          closing: 'If you weren’t expecting this, you can ignore this email.',
        },
        context,
      );
    case 'password-reset':
      if (!secret) throw new Error('Password reset email needs its token');
      return render(
        {
          subject: `Reset your ${context.productName} password`,
          paragraphs: [
            'Someone asked to reset the password for this email address.',
            'The link works once and expires in 30 minutes.',
          ],
          action: {
            label: 'Choose a new password',
            url: `${context.webOrigin}/#reset=${secret}`,
          },
          closing:
            'If you didn’t ask for this, ignore this email. Your password stays the same.',
        },
        context,
      );
    case 'password-changed':
      return render(
        {
          subject: `Your ${context.productName} password was changed`,
          paragraphs: [
            'The password for your account was just changed, and you were signed out on your other devices.',
          ],
          closing:
            'If this wasn’t you, reset your password now and tell your company’s Owner.',
        },
        context,
      );
    case 'mfa-enabled':
      return render(
        {
          subject: `Two-step sign-in is on for ${context.productName}`,
          paragraphs: [
            'Your account now asks for a code from your authenticator app when you sign in.',
          ],
          closing:
            'If this wasn’t you, reset your password now and tell your company’s Owner.',
        },
        context,
      );
    case 'recovery-code-used':
      return render(
        {
          subject: `A recovery code was used for ${context.productName}`,
          paragraphs: [
            'Someone signed in to your account with one of your recovery codes. Each code works only once.',
            `You have ${params['remaining'] ?? 'some'} recovery codes left.`,
          ],
          closing:
            'If this wasn’t you, reset your password now and tell your company’s Owner.',
        },
        context,
      );
  }
}
