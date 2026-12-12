import { useState } from 'react';
import { request } from './api';
import { ActionButton, Loading } from './components';
import { EmptyState } from './ui/Feedback';
import { PageActions, Section } from './ui/Layout';
import { useRemote } from './useRemote';
import type { CompanyProps, Page } from './Workspace';
import {
  notificationLink,
  notificationText,
  type NotificationList,
} from './notification-text';

const when = new Intl.DateTimeFormat('en-ZM', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Africa/Lusaka',
});

/** The signed-in person's own notifications in this company. */
export function Notifications({
  base,
  csrf,
  onChanged,
  navigate,
}: CompanyProps & {
  onChanged?: () => void;
  navigate?: (page: Page) => void;
}) {
  const [revision, setRevision] = useState(0);
  const { data, error } = useRemote<NotificationList>(
    `${base}/notifications`,
    revision,
  );
  if (!data) return <Loading error={error} />;
  const refresh = () => {
    setRevision((value) => value + 1);
    onChanged?.();
  };
  if (!data.items.length)
    return (
      <EmptyState title="No notifications yet">
        <p>
          Updates about your payroll and your account will appear here, such as
          when a payroll is approved or finalized.
        </p>
      </EmptyState>
    );
  return (
    <>
      {data.unread > 0 && (
        <PageActions>
          <ActionButton
            action={async () => {
              await request(`${base}/notifications/read-all`, {
                csrf,
                method: 'POST',
              });
              refresh();
            }}
          >
            Mark all as read
          </ActionButton>
        </PageActions>
      )}
      <Section
        title={data.unread ? `${data.unread} unread` : 'You’re up to date'}
        variant="plain"
      >
        <ul className="notification-list">
          {data.items.map((item) => (
            <li key={item.id} data-unread={item.readAt === null}>
              <span className="notification-dot" aria-hidden="true" />
              <div className="notification-text">
                <p>
                  {item.readAt === null && (
                    <span className="visually-hidden">Unread: </span>
                  )}
                  {notificationText(item)}
                </p>
                <small className="muted">
                  {when.format(new Date(item.createdAt))}
                </small>
              </div>
              <div className="notification-actions">
                {navigate && notificationLink(item.kind) && (
                  <ActionButton
                    className="text-button"
                    action={async () => {
                      // Opening it counts as reading it.
                      if (item.readAt === null) {
                        await request(`${base}/notifications/${item.id}/read`, {
                          csrf,
                          method: 'POST',
                        });
                        onChanged?.();
                      }
                      navigate(notificationLink(item.kind)!.page);
                    }}
                  >
                    {notificationLink(item.kind)!.label}
                  </ActionButton>
                )}
                {item.readAt === null && (
                  <ActionButton
                    className="text-button"
                    action={async () => {
                      await request(`${base}/notifications/${item.id}/read`, {
                        csrf,
                        method: 'POST',
                      });
                      refresh();
                    }}
                  >
                    Mark as read
                  </ActionButton>
                )}
              </div>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}
