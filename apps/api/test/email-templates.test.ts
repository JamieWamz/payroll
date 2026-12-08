import { describe, expect, it } from 'vitest';

import {
  emailTemplates,
  renderEmail,
} from '../src/modules/notifications/templates.js';

const context = {
  productName: 'ZamPayroll',
  webOrigin: 'https://payroll.example.com',
};

describe('email templates', () => {
  it('puts the invitation token only in the link', () => {
    const email = renderEmail(
      'invitation',
      { companyName: 'Fixture School', roleName: 'Accountant' },
      'token-123',
      context,
    );
    expect(email.subject).toBe(
      'You’re invited to Fixture School on ZamPayroll',
    );
    expect(email.text).toContain(
      'https://payroll.example.com/#invite=token-123',
    );
    expect(email.html).toContain('#invite=token-123');
    expect(email.text).toContain('as Accountant');
  });

  it('tells an invited employee they need their employee number, without giving it', () => {
    const employee = renderEmail(
      'invitation',
      { companyName: 'Fixture School', employeeInvitation: 'true' },
      'token',
      context,
    );
    expect(employee.text).toContain('employee number');
    expect(employee.text).toContain('48 hours');
    const staff = renderEmail(
      'invitation',
      { companyName: 'Fixture School' },
      'token',
      context,
    );
    expect(staff.text).not.toContain('employee number');
  });

  it('escapes company names in HTML', () => {
    const email = renderEmail(
      'invitation',
      { companyName: '<b>Acme & Co</b>' },
      'token',
      context,
    );
    expect(email.html).toContain('&lt;b&gt;Acme &amp; Co&lt;/b&gt;');
    expect(email.html).not.toContain('<b>Acme');
  });

  it('refuses token links without a token', () => {
    expect(() => renderEmail('invitation', {}, undefined, context)).toThrow();
    expect(() =>
      renderEmail('password-reset', {}, undefined, context),
    ).toThrow();
  });

  it('renders every template', () => {
    for (const template of emailTemplates) {
      const email = renderEmail(template, {}, 'token', context);
      expect(email.subject).toContain('ZamPayroll');
      expect(email.text.length).toBeGreaterThan(20);
    }
  });
});

describe('profile change emails', () => {
  it('name the section and the decision, never personal values', () => {
    const requested = renderEmail(
      'profile-change-requested',
      { section: 'next_of_kin', companyName: 'Kafue Fixture Ltd' },
      undefined,
      context,
    );
    expect(requested.subject).toContain('next of kin');
    const rejected = renderEmail(
      'profile-change-decided',
      {
        section: 'contact',
        decision: 'rejected',
        companyName: 'Kafue Fixture Ltd',
      },
      undefined,
      context,
    );
    expect(rejected.subject).toContain('was not approved');
    expect(rejected.text).toContain('Sign in to see the reason');
  });

  it('warn the employee about every bank change', () => {
    for (const [event, words] of [
      ['requested', 'someone asked to change'],
      ['approved', 'was changed'],
      ['rejected', 'was not approved'],
    ] as const) {
      const email = renderEmail(
        'profile-bank-change-alert',
        { event, companyName: 'Kafue Fixture Ltd' },
        undefined,
        context,
      );
      expect(email.subject).toContain(words);
      expect(email.text).toContain('If you didn’t ask for this');
    }
  });
});
