import { useCallback, useEffect, useMemo, useState } from 'react';
import type { BootstrapDto, SessionState } from '@shared/api';
import { api, errorText, onBusyChange, setSignedOut, setToken, setUnauthenticatedHandler } from './api/client';
import { Menu, X } from 'lucide-react';
import barChart from 'react-useanimations/lib/barChart';
import calendar from 'react-useanimations/lib/calendar';
import grid from 'react-useanimations/lib/grid';
import clock from 'react-useanimations/lib/clock';
import uploadIcon from 'react-useanimations/lib/upload';
import edit from 'react-useanimations/lib/edit';
import inbox from 'react-useanimations/lib/inbox';
import list from 'react-useanimations/lib/list';
import logOut from 'react-useanimations/lib/logOut';
import settings from 'react-useanimations/lib/settings';
import user from 'react-useanimations/lib/user';
import users from 'react-useanimations/lib/users';
import fileText from 'react-useanimations/lib/fileText';
import uploadCloud from 'react-useanimations/lib/uploadCloud';
import activity from 'react-useanimations/lib/activity';
import { APP_FULL_NAME, APP_NAME, ROLE_LABELS, type Role } from '@shared/constants';
import { isLeaveOfficer, seesDtr, seesLeave, seesSchedules } from '@shared/access';
import seal from './assets/seal.png';
import { AnimatedIcon, type AnimatedIconData } from './components/AnimatedIcon';
import { Centered, Loading } from './components/ui';
import { LoginPage } from './pages/LoginPage';
import { CreditsPage } from './pages/CreditsPage';
import { AllApplicationsPage, InboxPage, MyLeavePage } from './pages/lists';
import { AttendanceSummaryPage, BiometricUploadPage, DtrPage } from './pages/AttendancePages';
import { ImportPage } from './pages/ImportPage';
import { LeaveCalendarPage } from './pages/LeaveCalendarPage';
import { PeoplePage } from './pages/PeoplePage';
import { ProfilePage } from './pages/ProfilePage';
import { SchedulesPage } from './pages/SchedulesPage';
import { SetupPage } from './pages/SetupPage';
import { SignaturePage } from './pages/SignaturePage';
import { Session, type SessionCtx } from './session';

type Page = 'mine' | 'dtr' | 'inbox' | 'all' | 'calendar' | 'credits' | 'schedules' | 'biometrics' | 'attendance' | 'import' | 'people' | 'setup' | 'signature' | 'profile';

export function App() {
  const [state, setState] = useState<SessionState | null>(null);
  const [boot, setBoot] = useState<BootstrapDto | null>(null);
  const [error, setError] = useState('');
  const [page, setPage] = useState<Page>('mine');
  const [menuOpen, setMenuOpen] = useState(false);
  const [saving, setSaving] = useState(0);
  useEffect(() => onBusyChange(setSaving), []);
  /** Someone's DTR opened from the attendance summary (key forces a fresh page). */
  const [dtrStart, setDtrStart] = useState<{ who: string; month: string; key: number } | null>(null);

  const load = useCallback(async () => {
    try {
      const s = await api('api_session');
      setState(s);
      if (s.me) setBoot(await api('api_bootstrap'));
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    setUnauthenticatedHandler(() => {
      setToken(null);
      void load();
    });
    void load();
  }, [load]);

  const ctx = useMemo<SessionCtx | null>(() => {
    if (!state?.me || !boot) return null;
    const roles = new Set<Role>(state.me.roles);
    return {
      me: state.me,
      boot,
      environment: state.environment,
      privacy: state.privacy,
      refreshMe: () => void load(),
      has: (...r: string[]) => r.some((x) => roles.has(x as Role)),
      roles,
    };
  }, [state, boot, load]);

  if (error) return <Loading error={error} />;
  if (!state) return <Loading />;
  if (!state.initialized) {
    return (
      <Centered>
        <h1>System not set up yet</h1>
        <p className="muted">The system owner runs setupDatabase once in the Apps Script editor. See the runbook.</p>
      </Centered>
    );
  }
  if (!state.me) return <LoginPage googleEmail={state.googleEmail} denied={state.denied} onSignedIn={load} />;
  if (!ctx) return <Loading />;

  const { me, has } = ctx;
  const { roles } = ctx;
  const sections: [Page, string, boolean, number?][] = [
    ['mine', 'My leave', true],
    ['dtr', 'My DTR', true],
    ['inbox', 'For my action', me.isSignatory || me.inboxCount > 0, me.inboxCount],
    ['all', 'All applications', seesLeave(roles)],
    ['calendar', 'Leave calendar', seesLeave(roles) || has('REGIONAL_DIRECTOR')],
    ['credits', 'Leave credits', seesLeave(roles) || has('SUPERVISING_AO')],
    ['schedules', 'Work schedules', seesSchedules(roles)],
    ['biometrics', 'Upload biometrics', seesDtr(roles)],
    ['attendance', 'Attendance summary', seesDtr(roles)],
    ['people', 'People', has('ADMIN')],
    ['import', 'Import staff', has('ADMIN')],
    ['setup', 'Setup', has('ADMIN', 'VIEWER', 'REGIONAL_DIRECTOR') || isLeaveOfficer(roles) || seesSchedules(roles)],
    ['signature', 'My e-signature', true],
    ['profile', 'My profile', true],
  ];
  const visible = sections.filter((n) => n[2]);
  const current = visible.some((n) => n[0] === page) ? page : 'mine';

  const go = (k: Page) => {
    if (k === 'dtr') setDtrStart(null);
    setPage(k);
    setMenuOpen(false);
  };
  const signOut = async () => {
    try {
      await api('api_signOut');
    } catch {
      /* signed out on this browser either way */
    } finally {
      // Also stop the server from signing the person straight back in from their Google account.
      setSignedOut(true);
      setToken(null);
      setBoot(null);
      setPage('mine');
      void load();
    }
  };
  const initials = me.employee.fullName
    .split(/\s+/)
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
  const roleLine = [me.employee.position || me.employee.roles.map((r) => ROLE_LABELS[r]).join(', '), me.employee.divisionName].filter(Boolean).join(' · ');

  const nav = (
    <nav aria-label="Main" className="side-nav">
      {visible.map(([k, label, , count]) => (
        <button key={k} className={current === k ? 'nav-item nav-active' : 'nav-item'} aria-current={current === k ? 'page' : undefined} onClick={() => go(k)}>
          <AnimatedIcon animation={NAV_ICONS[k]} size={18} />
          <span className="nav-label">{label}</span>
          {!!count && <span className="badge">{count}</span>}
        </button>
      ))}
    </nav>
  );
  const signOutLink = (
    <div className="side-foot">
      <button className="nav-item small" onClick={() => void signOut()}>
        <AnimatedIcon animation={logOut} size={16} />
        Sign out
      </button>
    </div>
  );

  return (
    <Session.Provider value={ctx}>
      <div className="shell">
        {state.environment !== 'production' && (
          <div className="env">{state.environment.toUpperCase()} environment · test data only. Records here are not official.</div>
        )}
        <div className="shell-body">
          <aside className="sidebar">
            <Brand />
            <div className="brand-rule" aria-hidden />
            {nav}
            {signOutLink}
          </aside>

          {menuOpen && (
            <div className="drawer" role="dialog" aria-modal="true" aria-label="Navigation">
              <div className="drawer-scrim" onClick={() => setMenuOpen(false)} />
              <aside className="sidebar open">
                <div className="drawer-head">
                  <Brand />
                  <button className="icon-btn" onClick={() => setMenuOpen(false)} aria-label="Close navigation">
                    <X size={20} aria-hidden />
                  </button>
                </div>
                <div className="brand-rule" aria-hidden />
                {nav}
                {signOutLink}
              </aside>
            </div>
          )}

          <div className="content">
            <header className="appbar">
              <button className="icon-btn menu-btn" onClick={() => setMenuOpen(true)} aria-label="Open navigation">
                <Menu size={20} aria-hidden />
              </button>
              <p className="today">{todayLabel()}</p>
              <div className="who">
                <div className="who-text">
                  <b>{me.employee.fullName}</b>
                  <span>{me.isOicToday ? 'OIC, Regional Director today' : roleLine}</span>
                </div>
                <div className="avatar" title={me.employee.email} aria-label={`Signed in as ${me.employee.email}`}>
                  {initials}
                </div>
              </div>
            </header>
            {saving > 0 && (
              <div className="saving-pill" role="status">
                Saving… please wait
              </div>
            )}
            <main>
              <div className="main-inner">
                {current === 'mine' && <MyLeavePage />}
                {current === 'dtr' && <DtrPage key={dtrStart?.key ?? 0} start={dtrStart ?? undefined} />}
                {current === 'biometrics' && <BiometricUploadPage />}
                {current === 'attendance' && (
                  <AttendanceSummaryPage
                    onOpen={(who, month) => {
                      setDtrStart({ who, month, key: Date.now() });
                      setPage('dtr');
                    }}
                  />
                )}
                {current === 'inbox' && <InboxPage />}
                {current === 'all' && <AllApplicationsPage />}
                {current === 'calendar' && <LeaveCalendarPage />}
                {current === 'credits' && <CreditsPage />}
                {current === 'schedules' && <SchedulesPage />}
                {current === 'people' && <PeoplePage />}
                {current === 'import' && <ImportPage />}
                {current === 'setup' && <SetupPage />}
                {current === 'signature' && <SignaturePage />}
                {current === 'profile' && <ProfilePage />}
              </div>
            </main>
          </div>
        </div>
      </div>
    </Session.Provider>
  );
}

const NAV_ICONS: Record<Page, AnimatedIconData> = {
  mine: calendar,
  dtr: fileText,
  biometrics: uploadCloud,
  attendance: activity,
  inbox: inbox,
  all: list,
  calendar: grid,
  credits: barChart,
  schedules: clock,
  import: uploadIcon,
  people: users,
  setup: settings,
  signature: edit,
  profile: user,
};

const todayLabel = () =>
  new Intl.DateTimeFormat('en-PH', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'Asia/Manila' }).format(new Date());

function Brand() {
  return (
    <div className="side-brand">
      <img src={seal} alt="" />
      <span>
        {APP_NAME}
        <small>{APP_FULL_NAME}</small>
      </span>
    </div>
  );
}
