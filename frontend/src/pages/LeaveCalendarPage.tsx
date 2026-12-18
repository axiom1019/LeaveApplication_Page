import { useMemo, useState, type CSSProperties } from 'react';
import type { LeaveCalendarDto } from '@shared/api';
import { formatLongDate, weekday } from '@shared/dates';
import { LEAVE_SHORT, LEAVE_TYPES, type LeaveTypeCode } from '@shared/leaveTypes';
import { api } from '../api/client';
import { ApplicationModal } from '../components/ApplicationModal';
import { Loading, StatusPill, useLoad } from '../components/ui';
import { useSession } from '../session';
import { seesLeave } from '@shared/access';

/** One colour per leave type: the ink for text and the wash behind it. */
const COLOURS: Partial<Record<LeaveTypeCode, [string, string]>> = {
  VL: ['#1d4ed8', '#dbe6fe'],
  FL: ['#4338ca', '#e0e7ff'],
  SL: ['#b42318', '#fee4e2'],
  SPL: ['#7e22ce', '#f3e8ff'],
  ML: ['#be185d', '#fce7f3'],
  PL: ['#0f766e', '#ccfbf1'],
  SOLO: ['#c2410c', '#ffedd5'],
  WELLNESS: ['#067647', '#dcfae6'],
  CTO: ['#b54708', '#fef0c7'],
  HOME: ['#854d0e', '#fef9c3'],
};
const colour = (code: LeaveTypeCode) => COLOURS[code] ?? ['#374151', '#e5e7eb'];
/** The columns the office's sheet always has, in its order; other types appear when used. */
const SHEET_ORDER: LeaveTypeCode[] = ['VL', 'SL', 'SPL', 'ML', 'WELLNESS', 'CTO', 'HOME'];
const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

type Person = LeaveCalendarDto['people'][number];
type Tip = { x: number; y: number; person: Person; date: string; applicationId: string; half: boolean };

const monthLabel = (m: string) => new Intl.DateTimeFormat('en-PH', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${m}-01T00:00:00Z`));
const shiftMonth = (m: string, n: number) => {
  const d = new Date(`${m}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
};
const fmt = (n: number) => String(Math.round(n * 100) / 100);

/** HR's monthly leave calendar, like the "Monitoring of Leave of Absence" sheet, filled in from the applications. */
export function LeaveCalendarPage() {
  const { boot, roles } = useSession();
  // Leave officers and the viewer open the application from a day; the Regional Director only sees the pop-up.
  const canOpen = seesLeave(roles);
  const [month, setMonth] = useState(boot.today.slice(0, 7));
  const cal = useLoad(() => api('api_leaveCalendar', { month }), [month]);
  const [division, setDivision] = useState('');
  const [q, setQ] = useState('');
  const [approvedOnly, setApprovedOnly] = useState(false);
  const [onlyOnLeave, setOnlyOnLeave] = useState(false);
  const [tip, setTip] = useState<Tip | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const data = cal.data;
  const view = useMemo(() => {
    if (!data) return null;
    const keep = (applicationId: string) => !approvedOnly || data.applications[applicationId]?.status === 'APPROVED';
    const people = data.people
      .map((p) => ({ ...p, days: p.days.filter((d) => keep(d.applicationId)) }))
      .filter((p) => (!division || p.divisionId === division) && (!q || `${p.name} ${p.position}`.toLowerCase().includes(q.toLowerCase())) && (!onlyOnLeave || p.days.length));
    const codeOf = (applicationId: string) => data.applications[applicationId]?.leaveType ?? 'OTHERS';
    const used = new Set(people.flatMap((p) => p.days.map((d) => codeOf(d.applicationId))));
    const codes = [...SHEET_ORDER, ...LEAVE_TYPES.map((t) => t.code).filter((c) => !SHEET_ORDER.includes(c) && used.has(c))];
    const totals = (p: Person) => {
      const t: Partial<Record<LeaveTypeCode, number>> = {};
      for (const d of p.days) t[codeOf(d.applicationId)] = (t[codeOf(d.applicationId)] ?? 0) + (d.half ? 0.5 : 1);
      return t;
    };
    const perDay = new Map<string, number>();
    for (const p of people) for (const d of p.days) perDay.set(d.date, (perDay.get(d.date) ?? 0) + 1);
    const busiest = [...perDay.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    const staffOnLeave = people.filter((p) => p.days.length).length;
    const dayCount = people.reduce((n, p) => n + p.days.reduce((m, d) => m + (d.half ? 0.5 : 1), 0), 0);
    // Rows grouped by division, as on the sheet.
    const groups: { name: string; code: string; people: Person[] }[] = [];
    for (const p of people) {
      const g = groups.at(-1);
      if (g && g.name === p.divisionName) g.people.push(p);
      else groups.push({ name: p.divisionName, code: p.divisionCode, people: [p] });
    }
    return { people, groups, codes, totals, perDay, busiest, staffOnLeave, dayCount, codeOf };
  }, [data, division, q, approvedOnly, onlyOnLeave]);

  const divisions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const p of data?.people ?? []) if (!seen.has(p.divisionId)) seen.set(p.divisionId, p.divisionName);
    return [...seen.entries()];
  }, [data]);

  const downloadCsv = () => {
    if (!data || !view) return;
    const cell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const head = ['No.', 'Name', 'Position', 'Division', ...data.days.map((d) => `${Number(d.date.slice(8))} (${WEEKDAY[weekday(d.date)]!.toUpperCase()})`), ...view.codes.map((c) => `Total ${LEAVE_SHORT[c]}`)];
    const rows = view.people.map((p, i) => {
      const t = view.totals(p);
      return [
        i + 1,
        p.name,
        p.position,
        p.divisionCode || p.divisionName,
        ...data.days.map((d) =>
          p.days
            .filter((x) => x.date === d.date)
            .map((x) => `${LEAVE_SHORT[view.codeOf(x.applicationId)]}${x.half ? ' (half)' : ''}`)
            .join(' + '),
        ),
        ...view.codes.map((c) => fmt(t[c] ?? 0)),
      ];
    });
    const csv = [[`Monitoring of leave of absence, ${monthLabel(month)}`], head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `Leave calendar ${month}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const show = (el: HTMLElement, t: Omit<Tip, 'x' | 'y'>) => {
    const r = el.getBoundingClientRect();
    setTip({ ...t, x: r.left + r.width / 2, y: r.bottom });
  };

  const cols = data ? data.days.length : 0;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Leave calendar</h1>
          <p>Who is on leave each working day, by division, filled in from the applications. Point at a day to see the leave.{canOpen ? ' Click it to open the application.' : ''}</p>
        </div>
        <button className="btn" onClick={downloadCsv} disabled={!view}>
          Download for Sheets (CSV)
        </button>
      </div>

      <div className="filters" style={{ alignItems: 'center' }}>
        <button className="btn" style={{ minWidth: 0 }} onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Previous month">
          ‹
        </button>
        <b style={{ minWidth: 150, textAlign: 'center' }}>{monthLabel(month)}</b>
        <button className="btn" style={{ minWidth: 0 }} onClick={() => setMonth(shiftMonth(month, 1))} aria-label="Next month">
          ›
        </button>
        {month !== boot.today.slice(0, 7) && (
          <button className="btn" style={{ minWidth: 0 }} onClick={() => setMonth(boot.today.slice(0, 7))}>
            This month
          </button>
        )}
        <select value={division} onChange={(e) => setDivision(e.target.value)} aria-label="Division">
          <option value="">All divisions</option>
          {divisions.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <input type="text" placeholder="Search name or position" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
      </div>
      <div className="filters cal-toggles">
        <label className="check">
          <input type="checkbox" checked={approvedOnly} onChange={(e) => setApprovedOnly(e.target.checked)} /> Approved leave only
        </label>
        <label className="check">
          <input type="checkbox" checked={onlyOnLeave} onChange={(e) => setOnlyOnLeave(e.target.checked)} /> Only staff with leave this month
        </label>
      </div>

      {data && view ? (
        <>
          <div className="cal-stats">
            <div>
              <b>{view.staffOnLeave}</b>
              <span>staff on leave</span>
            </div>
            <div>
              <b>{fmt(view.dayCount)}</b>
              <span>days of leave</span>
            </div>
            <div>
              <b>{view.busiest ? `${view.busiest[1]}` : '0'}</b>
              <span>{view.busiest ? `out on ${formatLongDate(view.busiest[0]).replace(/, \d{4}$/, '')}, the busiest day` : 'nobody out this month'}</span>
            </div>
          </div>

          <div className="cal-legend" aria-label="Legend">
            {view.codes.map((c) => (
              <span key={c} className="cal-key">
                <span className="cal-chip" style={chipStyle(c, false)}>
                  {LEAVE_SHORT[c]}
                </span>
                {LEAVE_TYPES.find((t) => t.code === c)?.label}
              </span>
            ))}
            {!approvedOnly && (
              <span className="cal-key">
                <span className="cal-chip" style={chipStyle('VL', true)}>
                  VL
                </span>
                Dashed: not yet approved
              </span>
            )}
          </div>

          <p className="phone-only muted small" style={{ marginBottom: 8 }}>
            Swipe the table sideways to see every day.
          </p>
          <div className="card table-wrap cal-wrap">
            <table className="cal">
              <thead>
                <tr>
                  <th className="cal-name">Name</th>
                  {data.days.map((d) => (
                    <th key={d.date} className={`cal-day${weekday(d.date) === 1 ? ' is-monday' : ''}${d.holiday ? ' is-holiday' : ''}${d.date === boot.today ? ' is-today' : ''}`} title={d.holiday || undefined}>
                      <span>{Number(d.date.slice(8))}</span>
                      <small>{WEEKDAY[weekday(d.date)]}</small>
                    </th>
                  ))}
                  {view.codes.map((c) => (
                    <th key={c} className="cal-total">
                      {LEAVE_SHORT[c]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {view.groups.map((g) => (
                  <GroupRows key={g.name} group={g} days={data.days} codes={view.codes} totals={view.totals} codeOf={view.codeOf} pendingOf={(id) => data.applications[id]?.status !== 'APPROVED'} today={boot.today} onTip={show} onHide={() => setTip(null)} onOpen={canOpen ? setOpen : undefined} />
                ))}
                {!view.people.length && (
                  <tr>
                    <td colSpan={cols + view.codes.length + 1} className="muted" style={{ padding: 24 }}>
                      Nobody matches.
                    </td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                <tr>
                  <th className="cal-name">On leave</th>
                  {data.days.map((d) => (
                    <td key={d.date} className={`cal-count${weekday(d.date) === 1 ? ' is-monday' : ''}${d.holiday ? ' is-holiday' : ''}`}>
                      {view.perDay.get(d.date) || ''}
                    </td>
                  ))}
                  {view.codes.map((c) => (
                    <td key={c} className="cal-total">
                      {fmt(view.people.reduce((n, p) => n + (view.totals(p)[c] ?? 0), 0)) || ''}
                    </td>
                  ))}
                </tr>
              </tfoot>
            </table>
          </div>
          {data.days.some((d) => d.holiday) && (
            <p className="small muted" style={{ marginTop: 8 }}>
              Holidays (shaded): {data.days.filter((d) => d.holiday).map((d) => `${formatLongDate(d.date).replace(/, \d{4}$/, '')} ${d.holiday}`).join(' · ')}
            </p>
          )}
        </>
      ) : (
        <Loading error={cal.error} />
      )}

      {tip && data && <CalendarTip tip={tip} app={data.applications[tip.applicationId]} />}
      {open && <ApplicationModal applicationId={open} onClose={() => setOpen(null)} onChanged={cal.reload} />}
    </>
  );
}

function chipStyle(code: LeaveTypeCode, pending: boolean): CSSProperties {
  const [ink, wash] = colour(code);
  return pending ? { color: ink, background: '#fff', borderColor: ink, borderStyle: 'dashed' } : { color: ink, background: wash, borderColor: wash };
}

function GroupRows(props: {
  group: { name: string; code: string; people: Person[] };
  days: LeaveCalendarDto['days'];
  codes: LeaveTypeCode[];
  totals: (p: Person) => Partial<Record<LeaveTypeCode, number>>;
  codeOf: (applicationId: string) => LeaveTypeCode;
  pendingOf: (applicationId: string) => boolean;
  today: string;
  onTip: (el: HTMLElement, t: Omit<Tip, 'x' | 'y'>) => void;
  onHide: () => void;
  onOpen?: (applicationId: string) => void;
}) {
  const { group, days, codes } = props;
  return (
    <>
      <tr className="cal-group">
        <th className="cal-name" scope="rowgroup">
          {group.name}
          {group.code && group.code !== group.name ? <span className="muted"> ({group.code})</span> : null}
        </th>
        <td colSpan={days.length + codes.length} />
      </tr>
      {group.people.map((p) => {
        const t = props.totals(p);
        const byDate = new Map<string, Person['days']>();
        for (const d of p.days) byDate.set(d.date, [...(byDate.get(d.date) ?? []), d]);
        return (
          <tr key={p.employeeId}>
            <th className="cal-name" scope="row">
              <b>{p.name}</b>
              <small>
                {p.position}
                {p.employmentType === 'COS' ? ' · COS' : ''}
                {!p.isActive ? ' · inactive' : ''}
              </small>
            </th>
            {days.map((d) => {
              const entries = byDate.get(d.date) ?? [];
              return (
                <td key={d.date} className={`cal-cell${weekday(d.date) === 1 ? ' is-monday' : ''}${d.holiday ? ' is-holiday' : ''}${d.date === props.today ? ' is-today' : ''}`}>
                  {entries.map((x) => {
                    const code = props.codeOf(x.applicationId);
                    return (
                      <CalChip
                        key={x.applicationId}
                        code={code}
                        half={x.half}
                        pending={props.pendingOf(x.applicationId)}
                        appId={x.applicationId}
                        person={p}
                        date={d.date}
                        onTip={props.onTip}
                        onHide={props.onHide}
                        onOpen={props.onOpen}
                      />
                    );
                  })}
                </td>
              );
            })}
            {codes.map((c) => (
              <td key={c} className="cal-total">
                {t[c] ? fmt(t[c]!) : ''}
              </td>
            ))}
          </tr>
        );
      })}
    </>
  );
}

/** One day of leave: a coloured chip with the short code; dashed while not yet approved. */
function CalChip(props: {
  code: LeaveTypeCode;
  half: boolean;
  pending: boolean;
  appId: string;
  person: Person;
  date: string;
  onTip: (el: HTMLElement, t: Omit<Tip, 'x' | 'y'>) => void;
  onHide: () => void;
  onOpen?: (applicationId: string) => void;
}) {
  const { code, half, pending, appId, person, date } = props;
  const tip = (el: HTMLElement) => props.onTip(el, { person, date, applicationId: appId, half });
  return (
    <button
      type="button"
      className={`cal-chip${half ? ' is-half' : ''}`}
      aria-label={`${person.name}, ${LEAVE_SHORT[code]}${half ? ', half day' : ''}, ${formatLongDate(date)}`}
      onMouseEnter={(e) => tip(e.currentTarget)}
      onFocus={(e) => tip(e.currentTarget)}
      onMouseLeave={props.onHide}
      onBlur={props.onHide}
      onClick={() => props.onOpen?.(appId)}
      style={{ ...chipStyle(code, pending), cursor: props.onOpen ? 'pointer' : 'default' }}
    >
      {LEAVE_SHORT[code]}
      {half && <sup>½</sup>}
    </button>
  );
}

function CalendarTip({ tip, app }: { tip: Tip; app: LeaveCalendarDto['applications'][string] | undefined }) {
  if (!app) return null;
  const [ink, wash] = colour(app.leaveType);
  const left = Math.max(12, Math.min(tip.x - 150, window.innerWidth - 312));
  const below = tip.y + 220 < window.innerHeight;
  const style: CSSProperties = below ? { left, top: tip.y + 8 } : { left, bottom: window.innerHeight - tip.y + 40 };
  return (
    <div className="cal-tip" role="tooltip" style={style}>
      <div className="cal-tip-head" style={{ background: wash, color: ink }}>
        <b>{app.leaveTypeLabel}</b>
        <span>{LEAVE_SHORT[app.leaveType]}</span>
      </div>
      <div className="cal-tip-body">
        <b>{tip.person.name}</b>
        <div className="small muted">
          {[tip.person.position, tip.person.divisionCode || tip.person.divisionName].filter(Boolean).join(' · ')}
        </div>
        <dl>
          <dt>This day</dt>
          <dd>
            {formatLongDate(tip.date)}
            {tip.half ? ' (half day)' : ''}
          </dd>
          <dt>Inclusive dates</dt>
          <dd>{app.inclusiveDates}</dd>
          <dt>Working days</dt>
          <dd>{fmt(app.workingDays)}</dd>
          <dt>Status</dt>
          <dd>
            <StatusPill status={app.status} />
          </dd>
          <dt>Application</dt>
          <dd>
            {app.applicationId}, filed {formatLongDate(app.filedOn)}
          </dd>
        </dl>
      </div>
    </div>
  );
}
