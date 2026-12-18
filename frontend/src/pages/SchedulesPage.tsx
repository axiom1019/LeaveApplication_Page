import { useState } from 'react';
import type { OfficeHoursDto, WeekScheduleRow } from '@shared/api';
import { WORK_SCHEDULES, type PersonSchedule } from '@shared/constants';
import { addDays, formatInclusiveDates, formatLongDate } from '@shared/dates';
import { mondayOf } from '@shared/schedule';
import { api, errorText } from '../api/client';
import { Loading, useLoad, useToast, DivisionTag, Modal, Field } from '../components/ui';
import { useSession } from '../session';
import { isScheduleOfficer } from '@shared/access';

const SHORT: Record<PersonSchedule, string> = { STANDARD: 'Skeletal (8 h, Mon–Fri)', COMPRESSED: 'Compressed (10 h, Mon–Thu)' };

/** HR sets who works skeletal or compressed, week by week. A change lasts until the next one. */
export function SchedulesPage() {
  const { boot, roles } = useSession();
  // The schedule officer changes schedules; the viewer only looks.
  const canEdit = isScheduleOfficer(roles);
  const toast = useToast();
  const [week, setWeek] = useState(() => mondayOf(boot.today));
  const list = useLoad(() => api('api_weekSchedules', { week }), [week]);
  const [edits, setEdits] = useState<Record<string, PersonSchedule>>({});
  const [q, setQ] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const rows = (list.data ?? []).filter((r) => !q || `${r.employeeName} ${r.divisionName} ${r.divisionCode}`.toLowerCase().includes(q.toLowerCase()));
  const current = (r: WeekScheduleRow) => edits[r.employeeId] ?? r.schedule;
  const changed = (list.data ?? []).filter((r) => edits[r.employeeId] && edits[r.employeeId] !== r.schedule);
  const go = (n: number) => {
    setEdits({});
    setWeek(addDays(week, n * 7));
  };
  const setAll = (s: PersonSchedule) => setEdits(Object.fromEntries(rows.map((r) => [r.employeeId, s])));

  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      list.setData(await api('api_saveWeekSchedules', { week, changes: changed.map((r) => ({ employeeId: r.employeeId, schedule: edits[r.employeeId]! })) }));
      setEdits({});
      toast(`Saved ${changed.length} schedule${changed.length === 1 ? '' : 's'} from ${formatLongDate(week)}.`);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Work schedules</h1>
          <p>
            Who works skeletal or compressed, week by week. A change starts on the Monday of the week shown and stays until you change it again. Leave days
            are counted by the schedule of their week: a compressed-week day takes 1.25 of VL/SL, and its Friday is a day off.
          </p>
        </div>
      </div>
      <OfficeHoursMemos week={week} canEdit={canEdit} />
      <div className="filters" style={{ alignItems: 'center' }}>
        <button className="btn" style={{ minWidth: 0 }} onClick={() => go(-1)} aria-label="Previous week">
          ‹
        </button>
        <b style={{ minWidth: 220, textAlign: 'center' }}>
          Week of {formatLongDate(week)} – {formatLongDate(addDays(week, 4))}
        </b>
        <button className="btn" style={{ minWidth: 0 }} onClick={() => go(1)} aria-label="Next week">
          ›
        </button>
        <input type="text" placeholder="Search name or division" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
      </div>
      {err && <div className="form-err">{err}</div>}
      {list.data ? (
        <>
          {canEdit && (
          <div className="actions" style={{ marginBottom: 12 }}>
            <button className="btn" onClick={() => setAll('STANDARD')}>
              Set all shown to skeletal
            </button>
            <button className="btn" onClick={() => setAll('COMPRESSED')}>
              Set all shown to compressed
            </button>
          </div>
          )}
          <div className="card table-wrap">
            <table className="grid">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>This week</th>
                  <th>Usual</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.employeeId}>
                    <td>
                      <b>{r.employeeName}</b>
                      <div className="small muted"><DivisionTag code={r.divisionCode} name={r.divisionName} /></div>
                    </td>
                    <td>
                      {canEdit ? (
                      <select
                        value={current(r)}
                        onChange={(e) => setEdits({ ...edits, [r.employeeId]: e.target.value as PersonSchedule })}
                        aria-label={`Schedule of ${r.employeeName} this week`}
                        style={{ maxWidth: 260 }}
                      >
                        {WORK_SCHEDULES.map((s) => (
                          <option key={s} value={s}>
                            {SHORT[s]}
                          </option>
                        ))}
                      </select>
                      ) : (
                        SHORT[current(r)]
                      )}
                      {edits[r.employeeId] && edits[r.employeeId] !== r.schedule && <div className="small" style={{ color: 'var(--warn)' }}>Not saved yet</div>}
                    </td>
                    <td className="small muted">{SHORT[r.usual]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {canEdit && (
          <div className="actions" style={{ marginTop: 16, justifyContent: 'flex-end' }}>
            <button className="btn" disabled={!changed.length || busy} onClick={() => setEdits({})}>
              Undo changes
            </button>
            <button className="btn primary" disabled={!changed.length || busy} onClick={() => void save()}>
              {busy ? 'Saving…' : `Save ${changed.length || ''} change${changed.length === 1 ? '' : 's'}`}
            </button>
          </div>
          )}
        </>
      ) : (
        <Loading error={list.error} />
      )}
    </>
  );
}

/**
 * Central Office memos: on their dates everyone works 8:00 AM to 5:00 PM, Monday to Friday, whatever
 * their own schedule (e.g. the rest of a holiday week). Without a memo, skeletal and compressed stay.
 */
function OfficeHoursMemos({ week, canEdit }: { week: string; canEdit: boolean }) {
  const list = useLoad(() => api('api_listOfficeHours'));
  const [adding, setAdding] = useState(false);
  const [err, setErr] = useState('');
  const remove = async (entryId: string) => {
    try {
      list.setData(await api('api_removeOfficeHours', { entryId }));
      setErr('');
    } catch (e) {
      setErr(errorText(e));
    }
  };
  const friday = addDays(week, 4);
  const thisWeek = (list.data ?? []).filter((m) => m.dateFrom <= friday && m.dateTo >= week);
  return (
    <div className="card card-pad" style={{ marginBottom: 16 }}>
      <div className="filters" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
        <h2 style={{ fontSize: '1rem', margin: 0 }}>Office hours memos</h2>
        {canEdit && (
          <button className="btn primary" onClick={() => setAdding(true)}>
            Change Holiday Schedule
          </button>
        )}
      </div>
      <p className="small muted" style={{ marginBottom: 12 }}>
        When Central Office issues a memo (for example on a holiday week), add its dates here: everyone works 8:00 AM to 5:00 PM, Monday to Friday, on
        those dates. Without a memo, skeletal and compressed stay as set below.
      </p>
      {err && <div className="form-err">{err}</div>}
      {list.data ? (
        list.data.length > 0 ? (
          <table className="grid">
            <tbody>
              {list.data.map((m) => (
                <tr key={m.entryId}>
                  <td className="nowrap">{formatInclusiveDates(dateList(m.dateFrom, m.dateTo))}</td>
                  <td>
                    {m.memo} {thisWeek.includes(m) && <span className="badge-warn">This week</span>}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    {canEdit && (
                      <button className="btn danger" onClick={() => void remove(m.entryId)}>
                        Remove
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="small muted">No memos yet.</p>
        )
      ) : (
        <Loading error={list.error} />
      )}
      {adding && (
        <OfficeHoursForm
          onClose={() => setAdding(false)}
          onSaved={(rows) => {
            list.setData(rows);
            setErr('');
            setAdding(false);
          }}
        />
      )}
    </div>
  );
}

function OfficeHoursForm(props: { onClose: () => void; onSaved: (rows: OfficeHoursDto[]) => void }) {
  const [dateFrom, setFrom] = useState('');
  const [dateTo, setTo] = useState('');
  const [memo, setMemo] = useState('');
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (!dateFrom || !memo.trim()) {
      setErr('Enter the first day and the memo number or subject.');
      return;
    }
    setSaving(true);
    try {
      props.onSaved(await api('api_saveOfficeHours', { dateFrom, dateTo: dateTo || dateFrom, memo }));
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      narrow
      title="Add office hours memo"
      subtitle="Everyone works 8:00 AM to 5:00 PM, Monday to Friday, on these dates."
      onClose={props.onClose}
      footer={
        <>
          <button className="btn" onClick={props.onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={saving} onClick={() => void save()}>
            Save memo
          </button>
        </>
      }
    >
      {err && <div className="form-err">{err}</div>}
      <Field label="First day">
        <input type="date" value={dateFrom} onChange={(e) => setFrom(e.target.value)} />
      </Field>
      <Field label="Last day" hint="Leave blank for a one-day memo. At most 31 days.">
        <input type="date" value={dateTo} min={dateFrom} onChange={(e) => setTo(e.target.value)} />
      </Field>
      <Field label="Memo" hint="Memo number or subject.">
        <input type="text" value={memo} onChange={(e) => setMemo(e.target.value)} />
      </Field>
      <p className="small muted">
        Late, undertime and leave days follow 8:00 to 5:00 on these dates. Fridays are working days even for compressed staff. Noon punches work as usual.
      </p>
    </Modal>
  );
}

function dateList(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 40; d = addDays(d, 1)) out.push(d);
  return out;
}
