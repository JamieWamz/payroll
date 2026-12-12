// Email templates. Params are small flat strings with no secrets; the one-time
// token (when a template needs one) is passed separately at send time and
// appears only in the message body.

export const emailTemplates = [
  'invitation',
  'password-reset',
  'password-changed',
  'mfa-enabled',
  'recovery-code-used',
  'profile-change-requested',
  'profile-change-decided',
  'profile-bank-change-alert',
  'leave-requested',
  'leave-decided',
  'payslip-ready',
  'two-step-reset',
  'billing-invoice',
  'billing-receipt',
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

/** Plain names for profile sections; params carry the code only. */
const sectionNames: Readonly<Record<string, string>> = {
  contact: 'contact details',
  next_of_kin: 'next of kin',
  bank: 'bank account',
};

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
    case 'profile-change-requested': {
      const section = sectionNames[params['section'] ?? ''] ?? 'details';
      return render(
        {
          subject: `Review a change to an employee’s ${section} on ${context.productName}`,
          paragraphs: [
            `Someone at ${company} asked to change their ${section}. You can review it in ${context.productName}.`,
          ],
          action: {
            label: 'Review the change',
            url: `${context.webOrigin}/`,
          },
          closing:
            'You get this email because you can review changes to employee details.',
        },
        context,
      );
    }
    case 'profile-change-decided': {
      const section = sectionNames[params['section'] ?? ''] ?? 'details';
      const approved = params['decision'] === 'approved';
      return render(
        {
          subject: approved
            ? `Your ${section} change on ${context.productName} was approved`
            : `Your ${section} change on ${context.productName} was not approved`,
          paragraphs: [
            approved
              ? `${company} approved your change to your ${section}. It is now on your record.`
              : `${company} did not approve your change to your ${section}. Sign in to see the reason.`,
          ],
          action: { label: 'Open My Work', url: `${context.webOrigin}/` },
          closing: 'If you didn’t ask for this change, tell HR now.',
        },
        context,
      );
    }
    case 'leave-requested':
      return render(
        {
          subject: `Review a leave request on ${context.productName}`,
          paragraphs: [
            `Someone at ${company} asked for leave. You can review it in ${context.productName}.`,
          ],
          action: { label: 'Review leave', url: `${context.webOrigin}/` },
          closing: 'You get this email because you can approve leave.',
        },
        context,
      );
    case 'leave-decided': {
      const decision = params['decision'];
      return render(
        {
          subject:
            decision === 'approved'
              ? `Your leave on ${context.productName} was approved`
              : decision === 'cancelled'
                ? `Your approved leave on ${context.productName} was cancelled`
                : `Your leave request on ${context.productName} was not approved`,
          paragraphs: [
            decision === 'approved'
              ? `${company} approved your leave request.`
              : decision === 'cancelled'
                ? `${company} cancelled leave it had approved. Sign in to see the reason.`
                : `${company} did not approve your leave request. Sign in to see the reason.`,
          ],
          action: { label: 'Open My Work', url: `${context.webOrigin}/` },
          closing: 'Questions about your leave go to HR.',
        },
        context,
      );
    }
    case 'two-step-reset':
      return render(
        {
          subject: `Your ${context.productName} two-step sign-in was reset`,
          paragraphs: [
            'After an identity check, our support team reset two-step sign-in on your account and signed you out everywhere.',
            'Next time you sign in, set up your authenticator app again and keep your new recovery codes somewhere safe.',
          ],
          action: { label: 'Sign in', url: `${context.webOrigin}/` },
          closing:
            'If you did not ask for this, reset your password now and contact us immediately.',
        },
        context,
      );
    case 'billing-invoice':
      return render(
        {
          subject: `Invoice ${params['invoiceNumber'] ?? ''} for ${company} on ${context.productName}`,
          paragraphs: [
            `Invoice ${params['invoiceNumber'] ?? ''} for your ${context.productName} subscription is ready: K ${params['amount'] ?? ''}, due by ${params['dueOn'] ?? ''}.`,
            'Download it, and see how to pay, under Company → Billing. Use the invoice number as your payment reference.',
          ],
          action: {
            label: 'Open billing',
            url: `${context.webOrigin}/#Billing`,
          },
          closing:
            'If you think this invoice is wrong, reply to this email before paying.',
        },
        context,
      );
    case 'billing-receipt':
      return render(
        {
          subject: `Receipt ${params['receiptNumber'] ?? ''} for ${company} on ${context.productName}`,
          paragraphs: [
            `Thank you. We received K ${params['amount'] ?? ''} for invoice ${params['invoiceNumber'] ?? ''}. Your receipt is ${params['receiptNumber'] ?? ''}.`,
            params['balance'] === '0.00'
              ? 'The invoice is now paid in full.'
              : `K ${params['balance'] ?? ''} is still due on this invoice.`,
            'Download the receipt under Company → Billing.',
          ],
          action: {
            label: 'Open billing',
            url: `${context.webOrigin}/#Billing`,
          },
          closing: 'Keep this email for your records.',
        },
        context,
      );
    case 'payslip-ready':
      return render(
        {
          subject: `Your payslip from ${company} is ready on ${context.productName}`,
          paragraphs: [
            `${company} has finalized payroll${params['period'] ? ` for ${params['period']}` : ''}. Your payslip is ready in ${context.productName}.`,
            'For your privacy, pay details are not sent by email. Sign in to view or download your payslip.',
          ],
          action: { label: 'View your payslip', url: `${context.webOrigin}/` },
          closing: 'If you think something is wrong with your pay, tell HR.',
        },
        context,
      );
    case 'profile-bank-change-alert': {
      const event = params['event'];
      return render(
        {
          subject:
            event === 'approved'
              ? `${context.productName}: your bank account for pay was changed`
              : event === 'rejected'
                ? `${context.productName}: a change to your bank account for pay was not approved`
                : `${context.productName}: someone asked to change your bank account for pay`,
          paragraphs: [
            event === 'approved'
              ? `${company} approved a change to the bank account your pay goes to. Your next pay goes to the new account.`
              : event === 'rejected'
                ? `${company} did not approve a change to the bank account your pay goes to. Your pay still goes to your current account.`
                : `A change to the bank account your pay goes to was requested from your ${context.productName} login at ${company}. HR will review it.`,
          ],
          closing:
            'If you didn’t ask for this, tell HR and reset your password now.',
        },
        context,
      );
    }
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
