import { describe, expect, it } from 'vitest';

import { myTasks } from './my-work-tasks';

const profile = (overrides: Record<string, unknown> = {}) => ({
  linked: true as const,
  canSuggest: true,
  contact: { phone: '0977000000' },
  nextOfKin: { kin1Name: 'Fixture Kin' },
  bank: { bankName: 'Fixture Bank' },
  requests: [],
  ...overrides,
});

describe('things an employee should do next', () => {
  it('asks for missing details only when the employee may suggest them', () => {
    const missing = profile({ bank: {}, nextOfKin: {} });
    expect(myTasks({ profile: missing }).map((task) => task.id)).toEqual([
      'profile:bank',
      'profile:next_of_kin',
    ]);
    expect(myTasks({ profile: { ...missing, canSuggest: false } })).toEqual([]);
  });

  it('shows a change waiting for HR instead of asking again', () => {
    const tasks = myTasks({
      profile: profile({
        bank: {},
        requests: [
          {
            id: 'r1',
            section: 'bank',
            status: 'pending',
            proposed: {},
            reviewNote: null,
            createdAt: '2026-02-01T08:00:00Z',
            decidedAt: null,
          },
        ],
      }),
    });
    expect(tasks).toEqual([
      expect.objectContaining({
        id: 'profile-waiting:bank',
        kind: 'info',
        label: 'Your change to your bank account is with HR',
      }),
    ]);
  });

  it('lists documents still to confirm, not ones already confirmed or optional', () => {
    const tasks = myTasks({
      documents: [
        {
          id: 'a',
          title: 'Contract',
          acknowledgementRequired: true,
          acknowledgedAt: null,
        },
        {
          id: 'b',
          title: 'Policy',
          acknowledgementRequired: true,
          acknowledgedAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 'c',
          title: 'Letter',
          acknowledgementRequired: false,
          acknowledgedAt: null,
        },
      ],
    });
    expect(tasks.map((task) => task.id)).toEqual(['document:a']);
    expect(tasks[0]?.fix?.page).toBe('My documents');
  });

  it('has nothing to do for a complete profile', () => {
    expect(myTasks({ profile: profile() })).toEqual([]);
    expect(myTasks({ profile: { linked: false } })).toEqual([]);
  });
});
