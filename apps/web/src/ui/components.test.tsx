import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Button } from './Button';
import { DataList } from './DataList';
import { EmptyState, ErrorState, Notice, StatusBadge } from './Feedback';
import { Field, PasswordField, TextField } from './Field';
import { Form } from './Form';
import { PageHeader, Section } from './Layout';

afterEach(() => {
  cleanup();
});

describe('Button', () => {
  it('locks and says what is happening while busy', () => {
    render(
      <Button busy busyLabel="Saving…">
        Save
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Saving…' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
  });

  it('keeps the legacy class names so older screens style it', () => {
    render(<Button variant="secondary">Cancel</Button>);
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveClass(
      'btn--secondary',
      'secondary',
    );
  });
});

describe('TextField', () => {
  it('wires the label, hint and error to the input', () => {
    render(
      <TextField label="Company code" hint="Lower case." error="Taken." />,
    );
    const input = screen.getByLabelText('Company code');
    expect(input).toHaveAccessibleDescription('Lower case. Error:Taken.');
    expect(input).toHaveAttribute('aria-invalid', 'true');
  });

  it('explains a problem in words when the person leaves the field', () => {
    render(<TextField label="Email address" type="email" />);
    const input = screen.getByLabelText('Email address');
    fireEvent.change(input, { target: { value: 'not-an-email' } });
    fireEvent.blur(input);
    expect(
      screen.getByText('Enter an email address like name@company.com.'),
    ).toBeVisible();
    fireEvent.change(input, { target: { value: 'chipo@example.com' } });
    expect(screen.queryByText(/Enter an email address/)).toBeNull();
  });

  it('shows every missing field at once on submit, focusing the first', async () => {
    const action = vi.fn(async () => undefined);
    render(
      <Form action={action} submitLabel="Save">
        <TextField label="Your name" name="name" required />
        <TextField label="Company name" name="company" required />
      </Form>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Enter your name.')).toBeVisible();
    expect(screen.getByText('Enter company name.')).toBeVisible();
    expect(screen.getByLabelText('Your name')).toHaveFocus();
    expect(action).not.toHaveBeenCalled();
  });
});

describe('PasswordField', () => {
  it('shows and hides the password', () => {
    render(<PasswordField label="Password" />);
    const input = screen.getByLabelText('Password');
    expect(input).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(input).toHaveAttribute('type', 'text');
    const hide = screen.getByRole('button', { name: 'Hide password' });
    // A changing label, so no aria-pressed as well (one signal, not two).
    expect(hide).not.toHaveAttribute('aria-pressed');
  });

  it('lets a confirmation field follow the main field’s toggle', () => {
    render(
      <>
        <PasswordField label="Password" visible />
        <PasswordField label="Confirm password" visible toggle={false} />
      </>,
    );
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByLabelText('Confirm password')).toHaveAttribute(
      'type',
      'text',
    );
  });
});

describe('Field', () => {
  it('wires a select to its label and hint', () => {
    render(
      <Field label="Role" hint="What they can do.">
        {(control) => (
          <select {...control}>
            <option>Accountant</option>
          </select>
        )}
      </Field>,
    );
    expect(screen.getByLabelText('Role')).toHaveAccessibleDescription(
      'What they can do.',
    );
  });
});

describe('Form', () => {
  it('sends the entered values and shows the confirmation', async () => {
    const action = vi.fn(async () => 'Saved.');
    render(
      <Form action={action} submitLabel="Save">
        <TextField label="Your name" name="name" defaultValue="Chipo" />
      </Form>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.');
    expect(action).toHaveBeenCalledWith({ name: 'Chipo' });
  });

  it('keeps the values and focuses the error when the action fails', async () => {
    render(
      <Form
        action={() => Promise.reject(new Error('That code is taken.'))}
        submitLabel="Save"
      >
        <TextField label="Code" name="code" defaultValue="chilanga" />
      </Form>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That code is taken.',
    );
    expect(screen.getByLabelText('Code')).toHaveValue('chilanga');
    await waitFor(() =>
      expect(screen.getByRole('alert').parentElement).toHaveFocus(),
    );
  });
});

describe('DataList', () => {
  const rows = [
    { id: '1', name: 'Chipo Fixture', email: 'chipo@example.com' },
    { id: '2', name: 'Bwalya Sample', email: 'bwalya@example.com' },
  ];
  it('renders one labelled table that phones restack by column labels', () => {
    render(
      <DataList
        caption="Members"
        rows={rows}
        rowKey={(row) => row.id}
        columns={[
          { key: 'name', header: 'Person', primary: true, cell: (r) => r.name },
          { key: 'email', header: 'Email', cell: (r) => r.email },
          {
            key: 'act',
            header: 'Actions',
            action: true,
            cell: (r) => <button type="button">Suspend {r.name}</button>,
          },
        ]}
      />,
    );
    expect(screen.getByRole('table', { name: 'Members' })).toBeVisible();
    expect(screen.getAllByRole('row')).toHaveLength(3);
    const cell = screen.getByText('chipo@example.com').closest('td');
    expect(cell).toHaveAttribute('data-label', 'Email');
    expect(screen.getByText('Chipo Fixture').closest('td')).toHaveClass(
      'is-primary',
    );
  });

  it('says what goes here when there are no rows', () => {
    render(
      <DataList
        caption="Members"
        rows={[]}
        rowKey={() => ''}
        columns={[]}
        empty="No invitations yet."
      />,
    );
    expect(screen.getByText('No invitations yet.')).toBeVisible();
    expect(screen.queryByRole('table')).toBeNull();
  });
});

describe('feedback and layout', () => {
  it('pairs every notice and badge with words', () => {
    render(
      <>
        <Notice tone="danger" role="alert" title="Not saved">
          Try again.
        </Notice>
        <StatusBadge tone="success">Active</StatusBadge>
      </>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Not savedTry again.');
    expect(screen.getByText('Active')).toBeVisible();
  });

  it('offers a retry on error', () => {
    const retry = vi.fn();
    render(<ErrorState message="Payslips are unavailable." onRetry={retry} />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('keeps heading levels in order', () => {
    render(
      <>
        <PageHeader title="Team" description="Who can do what." />
        <Section title="Members">
          <EmptyState title="Nobody yet" headingLevel={3} />
        </Section>
      </>,
    );
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Team');
    expect(screen.getByRole('region', { name: 'Members' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent(
      'Nobody yet',
    );
  });
});
