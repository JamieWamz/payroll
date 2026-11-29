import { useState } from 'react';
import { request } from './api';
import { ActionButton, Loading } from './components';
import { useRemote } from './useRemote';
import type { CompanyProps } from './Workspace';
import { notificationText, type NotificationList } from './notification-text';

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
}: CompanyProps & { onChanged?: () => void }) {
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
      <section className="card empty-state">
        <h2>No notifications yet</h2>
        <p>
          Updates about your payroll and your account will appear here, such as
          when a payroll is approved or finalized.
        </p>
      </section>
    );
  return (
    <section className="card">
      <div className="notifications-heading">
        <h2>{data.unread ? `${data.unread} unread` : 'You’re up to date'}</h2>
        {data.unread > 0 && (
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
        )}
      </div>
      <ul className="notification-list">
        {data.items.map((item) => (
          <li key={item.id} data-unread={item.readAt === null}>
            <div>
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
          </li>
        ))}
      </ul>
    </section>
  );
}
