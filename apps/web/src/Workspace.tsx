import { hasCompanyAccess, type Me } from './me';
import type { NotificationList } from './notification-text';
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { message, request, type Session } from './api';
import { Attribution, Brand } from './Brand';
import { brand } from './brand';
import { DataTable, EntryForm, Loading, type Field } from './components';
import { Icon } from './Icon';
import { Button } from './ui/Button';
import { Drawer } from './ui/Drawer';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { EmptyState, Notice } from './ui/Feedback';
import { SupportContact } from './SupportContact';
import { TextField } from './ui/Field';
import { Form } from './ui/Form';
import { PageActions, Section } from './ui/Layout';
import { PageActionSlot } from './ui/page-slot';
import type { Theme } from './ThemeToggle';
import { ThemeToggle } from './ThemeToggle';
import { useRemote } from './useRemote';
import { nextPayMonth, periodRange } from './pay-months';
import { longDate, monthName } from './readiness';

// Pages load on demand so the first download stays small on mobile data.
const Overview = lazy(() =>
  import('./Overview').then((m) => ({ default: m.Overview })),
);
const Setup = lazy(() => import('./Setup').then((m) => ({ default: m.Setup })));
const Employees = lazy(() =>
  import('./Employees').then((m) => ({ default: m.Employees })),
);
const Payroll = lazy(() =>
  import('./Payroll').then((m) => ({ default: m.Payroll })),
);
const Reports = lazy(() =>
  import('./Reports').then((m) => ({ default: m.Reports })),
);
const Filings = lazy(() =>
  import('./Reports').then((m) => ({ default: m.Filings })),
);
const Settings = lazy(() =>
  import('./Settings').then((m) => ({ default: m.Settings })),
);
const StatutoryRules = lazy(() =>
  import('./Settings').then((m) => ({ default: m.StatutoryRules })),
);
const Team = lazy(() => import('./Team').then((m) => ({ default: m.Team })));
const Banking = lazy(() =>
  import('./Banking').then((m) => ({ default: m.Banking })),
);
const ExportWorkspace = lazy(() =>
  import('./exports').then((m) => ({ default: m.ExportWorkspace })),
);
const About = lazy(() => import('./About').then((m) => ({ default: m.About })));
const Notifications = lazy(() =>
  import('./Notifications').then((m) => ({ default: m.Notifications })),
);
const AccountSecurity = lazy(() =>
  import('./AccountSecurity').then((m) => ({ default: m.AccountSecurity })),
);
const Leave = lazy(() => import('./Leave').then((m) => ({ default: m.Leave })));
const Billing = lazy(() =>
  import('./Billing').then((m) => ({ default: m.Billing })),
);
const MyWork = lazy(() =>
  import('./MyWork').then((m) => ({ default: m.MyWork })),
);
const MyPayPage = lazy(() =>
  import('./MyWork').then((m) => ({ default: m.MyPayPage })),
);
const MyLeavePage = lazy(() =>
  import('./MyWork').then((m) => ({ default: m.MyLeavePage })),
);
const MyDocumentsPage = lazy(() =>
  import('./MyWork').then((m) => ({ default: m.MyDocumentsPage })),
);
const MyDetailsPage = lazy(() =>
  import('./MyWork').then((m) => ({ default: m.MyDetailsPage })),
);

const pages = [
  'My Work',
  'My pay',
  'My leave',
  'My documents',
  'My details',
  'Notifications',
  'Security',
  'Overview',
  'Setup',
  'People',
  'Leave',
  'Payroll',
  'Payroll periods',
  'Reports',
  'ZRA returns',
  'Bank batches',
  'Settings',
  'Statutory rules',
  'Team',
  'Billing',
  'Gratuity',
  'Compliance',
  'About',
] as const;
export type Page = (typeof pages)[number];

/** An employee's own pages, which are their whole navigation (ADR 0016). */
const myWorkPages = [
  'My Work',
  'My pay',
  'My leave',
  'My documents',
  'My details',
] as const satisfies readonly Page[];
type MyWorkPage = (typeof myWorkPages)[number];
const isMyWorkPage = (page: Page): page is MyWorkPage =>
  (myWorkPages as readonly Page[]).includes(page);

/** Five areas (docs/archive/ui-redesign.md §5); each page belongs to one. */
const areas: readonly {
  key:
    | 'My Work'
    | 'Overview'
    | 'People'
    | 'Payroll'
    | 'Reports'
    | 'Settings'
    | 'Account';
  pages: readonly Page[];
}[] = [
  { key: 'My Work', pages: myWorkPages },
  { key: 'Overview', pages: ['Overview', 'Setup'] },
  { key: 'People', pages: ['People', 'Leave'] },
  { key: 'Payroll', pages: ['Payroll', 'Payroll periods'] },
  { key: 'Reports', pages: ['Reports', 'ZRA returns', 'Bank batches'] },
  {
    key: 'Settings',
    pages: [
      'Settings',
      'Statutory rules',
      'Team',
      'Billing',
      'Gratuity',
      'Compliance',
      'About',
    ],
  },
  // The signed-in person's own pages: reached from the account sheet and
  // the notifications button, not from the main navigation.
  { key: 'Account', pages: ['Security', 'Notifications'] },
];

/** Plain-language titles; the hash route keeps the page key. */
const pageTitle: Readonly<Record<Page, string>> = {
  'My Work': 'My work',
  'My pay': 'My pay',
  'My leave': 'My leave',
  'My documents': 'My documents',
  'My details': 'My details',
  Notifications: 'Notifications',
  Security: 'Password and sign-in',
  Overview: 'Overview',
  Setup: 'Get set up',
  People: 'People',
  Leave: 'Leave',
  Payroll: 'Payroll runs',
  'Payroll periods': 'Pay schedule',
  Reports: 'Documents',
  'ZRA returns': 'Filings',
  'Bank batches': 'Bank',
  Settings: 'Company',
  'Statutory rules': 'Statutory rules',
  Team: 'Team',
  Billing: 'Billing',
  Gratuity: 'Gratuity',
  Compliance: 'Industry checks',
  About: `About ${brand.productName}`,
};

const permissionByPage: Readonly<Record<Page, string | null>> = {
  'My Work': 'self.profile.view',
  'My pay': 'self.payslips.view',
  'My leave': 'self.leave.request',
  'My documents': 'self.documents.view',
  'My details': 'self.profile.view',
  Notifications: 'self.notifications.view',
  Security: null,
  Overview: 'payroll.view',
  Setup: 'company.edit',
  People: 'employee.view',
  Leave: 'leave.view',
  Payroll: 'payroll.view',
  'Payroll periods': 'payroll.view',
  Reports: 'reports.view',
  'ZRA returns': 'reports.view',
  'Bank batches': 'reports.view',
  Settings: 'company.edit',
  'Statutory rules': 'statutory.view',
  Team: 'users.manage',
  Billing: 'billing.manage',
  Gratuity: 'compensation.view',
  Compliance: 'employee.view',
  About: null,
};

/** Short labels for an employee's own pages in the navigation. */
const myWorkNavLabel: Readonly<Record<MyWorkPage, string>> = {
  'My Work': 'My work',
  'My pay': 'Pay',
  'My leave': 'Leave',
  'My documents': 'Docs',
  'My details': 'Details',
};

const areaOf = (page: Page) =>
  areas.find((area) => area.pages.includes(page)) ?? areas[0]!;

interface Policy {
  id: string;
  name: string;
  policyReference: string;
  ratePercent: string;
  startsOn: string;
  endsOn: string | null;
  rowVersion: number;
}
export interface Configuration {
  id: string;
  version: string;
  status: string;
  effectiveFrom: string;
  effectiveTo: string | null;
}
export interface Operation {
  id: string;
  kind: string;
  settings: Record<string, unknown>;
}
export interface Operations {
  resources?: {
    id: string;
    purpose: string;
    title: string;
    status: string;
    sourceUri: string;
    guideUri?: string;
  }[];
  items: Operation[];
  banks: { name: string; connectionStatus: string }[];
}
export interface CompanyProps {
  base: string;
  csrf: string;
  permissions?: readonly string[];
}

export function Workspace({
  session,
  onLogout,
  onSessionUpdated,
  theme,
  toggleTheme,
}: {
  session: Session;
  onLogout: () => void;
  onSessionUpdated: (session: Session) => void;
  theme: Theme;
  toggleTheme: () => void;
}) {
  const [companyId, setCompanyId] = useState(session.companies[0]?.id ?? '');
  const [page, setPage] = useState<Page>(() => readPage());
  const [sheet, setSheet] = useState<'account' | 'more' | ''>('');
  const [announcement, setAnnouncement] = useState('');
  const [actionSlot, setActionSlot] = useState<HTMLElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const me = useRemote<Me>(`/companies/${companyId}/me`);
  const [notificationRevision, setNotificationRevision] = useState(0);
  const canSeeNotifications = Boolean(
    me.data?.permissions.includes('self.notifications.view'),
  );
  const inbox = useRemote<NotificationList>(
    canSeeNotifications ? `/companies/${companyId}/notifications` : '',
    notificationRevision,
  );
  const unread = inbox.data?.unread ?? 0;
  const permissions = me.data?.permissions;
  // Employees and Managers have no company-wide access: they work in My Work.
  const selfOnly = permissions !== undefined && !hasCompanyAccess(permissions);
  const showMyWork = selfOnly || Boolean(me.data?.employee);
  const allowed = (item: Page) => {
    if (isMyWorkPage(item) && permissions && !showMyWork) return false;
    const needed = permissionByPage[item];
    return !needed || !permissions || permissions.includes(needed);
  };
  useEffect(() => {
    const changed = () => setPage(readPage());
    window.addEventListener('hashchange', changed);
    window.addEventListener('popstate', changed);
    return () => {
      window.removeEventListener('hashchange', changed);
      window.removeEventListener('popstate', changed);
    };
  }, []);
  useEffect(() => {
    document.title = `${pageTitle[page]} · ${brand.productName}`;
    // Move focus to the new page heading after in-app navigation.
    if (moved.current) heading.current?.focus();
  }, [page]);
  const navigate = (next: Page) => {
    window.history.pushState(null, '', `#${encodeURIComponent(next)}`);
    moved.current = true;
    setSheet('');
    setPage(next);
    setNotificationRevision((value) => value + 1);
  };
  const [error, setError] = useState('');
  const [loggingOut, setLoggingOut] = useState(false);
  const company = session.companies.find((item) => item.id === companyId);
  const current: Page = selfOnly && !allowed(page) ? 'My Work' : page;
  const area = areaOf(current);
  // Employees' own pages are their main navigation, so they need no tabs.
  const sections = selfOnly ? [] : area.pages.filter(allowed);
  const initial = session.user.displayName.slice(0, 1).toUpperCase();
  // Company areas first; My Work last for people who also run payroll.
  const visibleAreas = areas
    .filter(
      (item) =>
        item.key !== 'Account' &&
        item.pages.some(allowed) &&
        (!selfOnly || item.key === 'My Work'),
    )
    .sort((a, b) => Number(a.key === 'My Work') - Number(b.key === 'My Work'));
  // Phones show at most five tabs: four areas and More when there are six.
  const overflow = visibleAreas.length > 5 ? visibleAreas.slice(4) : [];
  const areaButton = (item: (typeof areas)[number], extra = '') => (
    <button
      key={item.key}
      type="button"
      className={`app-nav-item${extra}`}
      aria-current={area.key === item.key ? 'page' : undefined}
      onClick={() => navigate(item.pages.find(allowed) ?? item.pages[0]!)}
    >
      <Icon name={item.key} />
      <span>{item.key}</span>
    </button>
  );
  // An employee sees each of their own pages as a main navigation item.
  const pageButton = (item: MyWorkPage) => (
    <button
      key={item}
      type="button"
      className="app-nav-item"
      aria-current={current === item ? 'page' : undefined}
      onClick={() => navigate(item)}
    >
      <Icon name={item} />
      <span>{myWorkNavLabel[item]}</span>
    </button>
  );
  const signOut = () => {
    setLoggingOut(true);
    void request('/auth/logout', {
      method: 'POST',
      csrf: session.csrfToken,
    })
      .then(onLogout)
      .catch((failure: unknown) => {
        setSheet('');
        setError(message(failure));
      })
      .finally(() => setLoggingOut(false));
  };
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className="app-rail">
        <header className="app-bar">
          <a
            className="brand-home"
            href="#Overview"
            onClick={(event) => {
              event.preventDefault();
              navigate(selfOnly ? 'My Work' : 'Overview');
            }}
          >
            <Brand />
          </a>
          {session.companies.length > 1 ? (
            <label className="company-switch">
              <span className="company-switch-label">Company</span>
              <select
                value={companyId}
                onChange={(event) => {
                  const next = session.companies.find(
                    (item) => item.id === event.target.value,
                  );
                  setCompanyId(event.target.value);
                  if (next) setAnnouncement(`Now working in ${next.name}`);
                }}
              >
                {session.companies.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p className="company-switch company-switch--single">
              <span className="company-switch-label">Company</span>
              <span className="company-switch-name">{company?.name}</span>
            </p>
          )}
        </header>

        <nav className="app-nav" aria-label="Main navigation">
          {selfOnly
            ? myWorkPages.filter(allowed).map(pageButton)
            : visibleAreas.map((item) =>
                areaButton(
                  item,
                  overflow.includes(item) ? ' app-nav-item--overflow' : '',
                ),
              )}
          {!selfOnly && overflow.length > 0 && (
            <button
              type="button"
              className="app-nav-item app-nav-more"
              aria-haspopup="dialog"
              aria-current={
                overflow.some((item) => item.key === area.key)
                  ? 'page'
                  : undefined
              }
              onClick={() => setSheet('more')}
            >
              <Icon name="More" />
              <span>More</span>
            </button>
          )}
        </nav>

        <div className="app-rail-foot">
          {canSeeNotifications && (
            <button
              type="button"
              className="rail-button notification-bell"
              aria-current={current === 'Notifications' ? 'page' : undefined}
              onClick={() => navigate('Notifications')}
            >
              <Icon name="Notifications" />
              <span className="rail-label">Notifications</span>
              {unread > 0 && (
                <>
                  <span className="notification-count" aria-hidden="true">
                    {unread > 9 ? '9+' : unread}
                  </span>
                  <span className="visually-hidden">, {unread} unread</span>
                </>
              )}
            </button>
          )}
          <button
            type="button"
            className="rail-button account-trigger"
            aria-haspopup="dialog"
            onClick={() => setSheet('account')}
          >
            <span className="user-avatar" aria-hidden="true">
              {initial}
            </span>
            <span className="visually-hidden">Account and settings, </span>
            <span className="rail-label account-trigger-text">
              <strong>{session.user.displayName}</strong>{' '}
              <small>{session.user.email}</small>
            </span>
          </button>
        </div>
      </div>

      <main id="main" className="app-main">
        <header className="page-header">
          <h1 ref={heading} tabIndex={-1}>
            {pageTitle[current]}
          </h1>
          <div className="page-header-actions" ref={setActionSlot} />
        </header>
        {sections.length > 1 && (
          <nav className="section-tabs" aria-label={`${area.key} sections`}>
            {sections.map((item) => (
              <button
                key={item}
                type="button"
                aria-current={item === current ? 'page' : undefined}
                onClick={() => navigate(item)}
              >
                {pageTitle[item]}
              </button>
            ))}
          </nav>
        )}
        {error && (
          <Notice tone="danger" role="alert">
            {error}
          </Notice>
        )}
        <PageActionSlot.Provider value={actionSlot}>
          {company && !permissions ? (
            <Loading error={me.error} />
          ) : company && !allowed(current) ? (
            <EmptyState
              title="Access is limited for your role"
              action={
                <Button onClick={() => navigate('Overview')}>
                  Return to overview
                </Button>
              }
            >
              <p>
                This page needs company permissions you don't have. Ask your
                company owner if you need access.
              </p>
            </EmptyState>
          ) : company ? (
            <ErrorBoundary key={`${company.id}:${current}`} scope="page">
              <Suspense fallback={<Loading error="" />}>
                <CompanyPage
                  page={current}
                  base={`/companies/${company.id}`}
                  csrf={session.csrfToken}
                  navigate={navigate}
                  onNotificationsChanged={() =>
                    setNotificationRevision((value) => value + 1)
                  }
                  {...(permissions ? { permissions } : {})}
                />
              </Suspense>
            </ErrorBoundary>
          ) : (
            <EmptyState title="No company yet">
              <p>Your account has no active company membership.</p>
            </EmptyState>
          )}
        </PageActionSlot.Provider>
        <footer className="app-footer">
          <Attribution />
          <SupportContact />
          <button
            type="button"
            className="text-button"
            onClick={() => navigate('About')}
          >
            About
          </button>
        </footer>
      </main>

      <Drawer title="More" open={sheet === 'more'} onClose={() => setSheet('')}>
        <nav className="sheet-nav" aria-label="More areas">
          {overflow.map((item) => areaButton(item, ' sheet-nav-item'))}
        </nav>
      </Drawer>

      <Drawer
        title="Your account"
        placement="start"
        open={sheet === 'account'}
        onClose={() => setSheet('')}
      >
        <AccountMenu
          session={session}
          initial={initial}
          theme={theme}
          toggleTheme={toggleTheme}
          unread={canSeeNotifications ? unread : undefined}
          loggingOut={loggingOut}
          navigate={navigate}
          signOut={signOut}
          onSessionUpdated={onSessionUpdated}
        />
      </Drawer>
      {/* Announces company switches without adding another status region. */}
      <p className="visually-hidden" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}

/**
 * The signed-in person: who they are, their name, password and sign-in,
 * notifications, the theme and signing out. The same sheet at every width.
 */
function AccountMenu({
  session,
  initial,
  theme,
  toggleTheme,
  unread,
  loggingOut,
  navigate,
  signOut,
  onSessionUpdated,
}: {
  session: Session;
  initial: string;
  theme: Theme;
  toggleTheme: () => void;
  unread: number | undefined;
  loggingOut: boolean;
  navigate: (page: Page) => void;
  signOut: () => void;
  onSessionUpdated: (session: Session) => void;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="account-menu">
      <div className="account-identity">
        <span className="user-avatar user-avatar--large" aria-hidden="true">
          {initial}
        </span>
        <div>
          <strong>{session.user.displayName}</strong>
          <small>{session.user.email}</small>
        </div>
      </div>
      {editing ? (
        <Form
          aria-label="Your name"
          submitLabel="Save profile"
          busyLabel="Saving…"
          secondary={
            <Button variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          }
          action={async (values) => {
            const updated = await request<Session>('/auth/profile', {
              body: { displayName: values['displayName'] ?? '' },
              csrf: session.csrfToken,
              method: 'PATCH',
            });
            onSessionUpdated(updated);
            setEditing(false);
          }}
        >
          <TextField
            label="Your name"
            name="displayName"
            autoComplete="name"
            defaultValue={session.user.displayName}
            required
            maxLength={120}
          />
        </Form>
      ) : (
        <ul className="account-links">
          <li>
            <button type="button" onClick={() => setEditing(true)}>
              Edit profile
            </button>
          </li>
          <li>
            <button type="button" onClick={() => navigate('Security')}>
              Password and sign-in
            </button>
          </li>
          {unread !== undefined && (
            <li>
              <button type="button" onClick={() => navigate('Notifications')}>
                Notifications
                {unread > 0 && (
                  <span className="account-links-count">{unread} unread</span>
                )}
              </button>
            </li>
          )}
          <li>
            <ThemeToggle
              theme={theme}
              toggle={toggleTheme}
              className="theme-toggle"
            />
          </li>
          <li>
            <button type="button" onClick={() => navigate('About')}>
              About {brand.productName}
            </button>
          </li>
        </ul>
      )}
      <div className="account-signout">
        <Button
          variant="secondary"
          block
          busy={loggingOut}
          busyLabel="Signing out…"
          onClick={signOut}
        >
          Sign out
        </Button>
      </div>
    </div>
  );
}

/** Reads the page from the URL; older links such as #Setup keep working. */
function readPage(): Page {
  let value: string;
  try {
    value = decodeURIComponent(window.location.hash.slice(1));
  } catch {
    return 'Overview';
  }
  return pages.includes(value as Page) ? (value as Page) : 'Overview';
}

function CompanyPage({
  page,
  navigate,
  onNotificationsChanged,
  ...props
}: CompanyProps & {
  page: Page;
  navigate: (page: Page) => void;
  onNotificationsChanged: () => void;
}): ReactNode {
  if (page === 'My Work') return <MyWork {...props} navigate={navigate} />;
  if (page === 'My pay') return <MyPayPage {...props} />;
  if (page === 'My leave') return <MyLeavePage {...props} />;
  if (page === 'My documents') return <MyDocumentsPage {...props} />;
  if (page === 'My details') return <MyDetailsPage {...props} />;
  if (page === 'Security') return <AccountSecurity {...props} />;
  if (page === 'Notifications')
    return (
      <Notifications
        {...props}
        navigate={navigate}
        onChanged={onNotificationsChanged}
      />
    );
  if (page === 'Team') return <Team {...props} />;
  if (page === 'Billing') return <Billing {...props} />;
  if (page === 'Setup') return <Setup {...props} navigate={navigate} />;
  if (page === 'People') return <Employees {...props} />;
  if (page === 'Leave') return <Leave {...props} />;
  if (page === 'Payroll') return <Payroll {...props} navigate={navigate} />;
  if (page === 'Reports') return <Reports {...props} />;
  if (page === 'Settings') return <Settings {...props} />;
  if (page === 'Statutory rules') return <StatutoryRules {...props} />;
  if (page === 'Payroll periods') return <Periods {...props} />;
  if (page === 'Gratuity') return <Gratuity {...props} />;
  if (page === 'Compliance') return <Compliance {...props} />;
  if (page === 'About') return <About />;
  if (page === 'ZRA returns')
    return (
      <>
        <Filings {...props} />
        <details className="advanced-section">
          <summary>PAYE export templates & reference guides</summary>
          <ExportWorkspace {...props} purpose="paye_return" />
        </details>
      </>
    );
  if (page === 'Bank batches') return <Banking {...props} />;
  return <Overview {...props} navigate={navigate} />;
}

export function Periods({ base, csrf }: CompanyProps) {
  const [revision, setRevision] = useState(0);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState('');
  const { data, error } = useRemote<{
    items: {
      code: string;
      kind: string;
      startsOn: string;
      endsOn: string;
      paymentDate: string;
    }[];
  }>(`${base}/payroll-periods?limit=100`, revision);
  const latest = data?.items
    .filter((item) => item.kind === 'regular')
    .reduce<string | undefined>(
      (max, item) => (!max || item.startsOn > max ? item.startsOn : max),
      undefined,
    );
  const next = data
    ? nextPayMonth(latest, new Date().toISOString().slice(0, 10))
    : undefined;
  const addNext = async () => {
    if (!next) return;
    setAdding(true);
    setNotice('');
    try {
      await request(`${base}/payroll-periods`, { csrf, body: next });
      setNotice(`${monthName(next.startsOn)} added.`);
      setRevision((value) => value + 1);
    } catch (e) {
      setNotice(message(e));
    } finally {
      setAdding(false);
    }
  };
  return (
    <>
      {next && (
        <PageActions>
          <Button
            busy={adding}
            busyLabel="Adding…"
            onClick={() => void addNext()}
          >
            {`Add ${monthName(next.startsOn)}`}
          </Button>
        </PageActions>
      )}
      <p className="page-lede">
        Each pay month sets the dates a payroll covers and when people are paid.
        Adding one does not calculate or pay anyone.
        {next &&
          ` Next: ${periodRange(next.startsOn, next.endsOn)}, paid ${longDate(next.paymentDate)}.`}
      </p>
      {notice && <Notice role="status">{notice}</Notice>}
      {data ? (
        <DataTable
          caption="Pay months, newest first"
          columns={['Month', 'Covers', 'Pay date', 'Type']}
          rows={data.items.map((item) => [
            item.kind === 'regular'
              ? monthName(item.startsOn)
              : `${monthName(item.startsOn)} (${item.code})`,
            periodRange(item.startsOn, item.endsOn),
            longDate(item.paymentDate),
            item.kind === 'regular' ? 'Monthly' : 'Off-cycle',
          ])}
          empty="No pay months yet. Add the first one above."
        />
      ) : (
        <Loading error={error} />
      )}
      <details className="schedule-custom">
        <summary>Different dates or an off-cycle run</summary>
        <EntryForm
          title="Add a pay month with your own dates"
          submit="Save pay month"
          fields={[
            {
              name: 'code',
              label: 'Short name',
              hint: 'For example 2026-12, or 2026-12-BONUS for an off-cycle run.',
            },
            {
              name: 'kind',
              label: 'Type',
              options: [
                { value: 'regular', label: 'Monthly' },
                {
                  value: 'off_cycle',
                  label: 'Off-cycle (for example a bonus)',
                },
              ],
            },
            { name: 'startsOn', label: 'First day', type: 'date' },
            { name: 'endsOn', label: 'Last day', type: 'date' },
            { name: 'paymentDate', label: 'Pay date', type: 'date' },
          ]}
          action={async (values) => {
            await request(`${base}/payroll-periods`, { csrf, body: values });
            setRevision((value) => value + 1);
            return 'Pay month saved.';
          }}
        />
      </details>
    </>
  );
}

function Gratuity({ base, csrf }: CompanyProps) {
  const [revision, setRevision] = useState(0);
  const policies = useRemote<{ items: Policy[] }>(
    `${base}/gratuity-policies?limit=100`,
    revision,
  );
  const configurations = useRemote<{ items: Configuration[] }>(
    `${base}/statutory-configurations?status=verified&limit=100`,
  );
  const options = (policies.data?.items ?? []).map((item) => ({
    value: item.id,
    label: `${item.name} · ${item.ratePercent}% · ${item.startsOn}`,
  }));
  return (
    <>
      <Notice>
        Contract-expiry preview only. Confirm legal coverage, contract terms and
        applicable exemptions. Enter total basic pay actually earned during the
        contract—not the final month's salary. This preview does not post a
        benefit into payroll.
      </Notice>
      <Section title="Company gratuity policies" variant="plain">
        {policies.data ? (
          <DataTable
            caption="Saved gratuity policies"
            columns={['Policy', 'Rate', 'From', 'To', 'Reference']}
            rows={policies.data.items.map((item) => [
              item.name,
              `${item.ratePercent}%`,
              item.startsOn,
              item.endsOn ?? 'Open-ended',
              item.policyReference,
            ])}
          />
        ) : (
          <Loading error={policies.error} />
        )}
      </Section>
      <EntryForm
        title="Create a policy version"
        submit="Save gratuity policy"
        fields={[
          { name: 'name', label: 'Policy name', maxLength: 80 },
          {
            name: 'policyReference',
            label: 'Company policy / agreement reference',
          },
          {
            name: 'ratePercent',
            label: 'Gratuity rate (%)',
            hint: 'Up to two decimal places. Must meet the applicable minimum when previewed.',
          },
          { name: 'startsOn', label: 'Effective from', type: 'date' },
          {
            name: 'endsOn',
            label: 'Effective to (optional)',
            type: 'date',
            optional: true,
          },
        ]}
        action={async (values) => {
          await request(`${base}/gratuity-policies`, { csrf, body: values });
          setRevision((value) => value + 1);
          return 'Gratuity policy saved.';
        }}
      />
      <EntryForm
        title="End an existing policy"
        submit="End policy version"
        fields={[
          {
            name: 'policyId',
            label: 'Open policy',
            options: options.filter(
              (option) =>
                !policies.data?.items.find((item) => item.id === option.value)
                  ?.endsOn,
            ),
          },
          { name: 'endsOn', label: 'Last effective date', type: 'date' },
        ]}
        action={async (values) => {
          const policy = policies.data?.items.find(
            (item) => item.id === values['policyId'],
          );
          if (!policy) throw new Error('Select a policy.');
          await request(`${base}/gratuity-policies/${policy.id}/end`, {
            method: 'PATCH',
            csrf,
            body: {
              endsOn: values['endsOn'],
              expectedRowVersion: policy.rowVersion,
            },
          });
          setRevision((value) => value + 1);
          return 'Policy ended. A replacement must start after this date.';
        }}
      />
      {configurations.error && <Loading error={configurations.error} />}
      <EntryForm
        title="Preview contract-expiry gratuity"
        submit="Calculate preview"
        fields={[
          { name: 'policyId', label: 'Policy', options },
          configurationField(configurations.data?.items),
          { name: 'basicPayEarned', label: 'Total basic pay earned (ZMW)' },
          { name: 'contractEndsOn', label: 'Contract end', type: 'date' },
          { name: 'settlementDate', label: 'Settlement date', type: 'date' },
        ]}
        action={async ({ policyId, ...values }) => {
          const result = await request<{ amount: { amount: string } }>(
            `${base}/gratuity-policies/${policyId}/preview`,
            { csrf, body: values },
          );
          return `Preview gratuity: ZMW ${result.amount.amount}. No payment has been created.`;
        }}
      />
    </>
  );
}

function configurationField(items: Configuration[] | undefined): Field {
  return {
    name: 'statutoryConfigurationId',
    label: 'Verified statutory configuration',
    hint: 'Must include applicable labour evidence and rules.',
    options: (items ?? []).map((item) => ({
      value: item.id,
      label: `${item.version} · ${item.effectiveFrom}`,
    })),
  };
}

function Compliance({ base, csrf }: CompanyProps) {
  const [revision, setRevision] = useState(0);
  const operations = useRemote<Operations>(`${base}/operations`, revision);
  const configurations = useRemote<{ items: Configuration[] }>(
    `${base}/statutory-configurations?status=verified&limit=100`,
  );
  const profiles =
    operations.data?.items.filter(
      (item) => item.kind === 'compliance_profile',
    ) ?? [];
  return (
    <>
      <Notice>
        This check covers configured monthly basic-pay minimums only. It does
        not certify working hours, overtime, leave, notice, redundancy, contract
        classification or collective-agreement compliance. Industry orders and
        exemptions require an authorized review.
      </Notice>
      <Section title="Industry and agreement profiles" variant="plain">
        {operations.data ? (
          <DataTable
            caption="Saved industry profiles"
            columns={['Industry', 'Worker category', 'Agreement reference']}
            rows={profiles.map((item) => [
              String(item.settings['industry']),
              String(item.settings['workerCategory']),
              String(item.settings['agreementReference']),
            ])}
          />
        ) : (
          <Loading error={operations.error} />
        )}
      </Section>
      {configurations.error && <Loading error={configurations.error} />}
      <EntryForm
        title="Save an industry profile"
        submit="Save profile"
        fields={[
          {
            name: 'industry',
            label: 'Industry',
            hint: 'Must match the reviewed rule exactly.',
          },
          { name: 'workerCategory', label: 'Worker category' },
          {
            name: 'agreementReference',
            label: 'Wage order / collective agreement reference',
          },
          configurationField(configurations.data?.items),
        ]}
        action={async (values) => {
          await request(`${base}/operations`, {
            csrf,
            body: { kind: 'compliance_profile', settings: values },
          });
          setRevision((value) => value + 1);
          return 'New profile version saved.';
        }}
      />
      <EntryForm
        title="Check monthly basic pay"
        submit="Check configured minimum"
        fields={[
          {
            name: 'profileId',
            label: 'Industry profile',
            options: profiles.map((item) => ({
              value: item.id,
              label: `${String(item.settings['industry'])} · ${String(item.settings['workerCategory'])}`,
            })),
          },
          { name: 'date', label: 'Assessment date', type: 'date' },
          {
            name: 'monthlyBasicPay',
            label: 'Monthly basic pay (ZMW)',
            hint: 'Use two decimal places, for example 5000.00.',
          },
        ]}
        action={async (values) => {
          const result = await request<{
            result: string;
            minimumMonthlyBasicPay: string;
          }>(`${base}/operations/compliance-preview`, { csrf, body: values });
          return `${result.result === 'meets_configured_minimum' ? 'Meets' : 'Below'} the configured monthly basic-pay minimum of ZMW ${result.minimumMonthlyBasicPay}. Other legal requirements have not been assessed.`;
        }}
      />
    </>
  );
}
