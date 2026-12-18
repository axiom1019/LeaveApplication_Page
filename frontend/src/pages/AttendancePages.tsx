/*
 * Attendance pages, the same as in the full-stack HRIS:
 * - My DTR (everyone): a month of the Daily Time Record with late and undertime, print CS Form 48, and the
 *   Travel Orders and Locator Slips. HR and the administrator can pick anyone and fix a day's times.
 * - Upload biometrics (HR): load the ZKTeco report (.xls or CSV), check who each AC-No. is, then save.
 * - Attendance summary (HR): everyone's month, and sending late + undertime to leave credits.
 */
import { useMemo, useState } from 'react';
import type { EmployeeDto } from '@shared/api';
import {
  DAY_PART_LABELS,
  DAY_PARTS,
  TRAVEL_KIND_LABELS,
  TRAVEL_KIND_SHORT,
  TRAVEL_KINDS,
  readBiometricTable,
  type AttendanceUploadResult,
  type BiometricPersonPreview,
  type BiometricRow,
  type DtrDayDto,
  type PunchField,
  type SaveTravelMarkInput,
  type SendTardinessResult,
  type TravelMarkDto,
  NEW_PERSON,
  halfLabel,
  printsByQuincena,
  type DtrHalf,
} from '@shared/attendance';
import { formatInclusiveDates, manilaDate } from '@shared/dates';
import { DTR_STATUS_LABELS, hoursMinutes } from '@shared/dtrRules';
import { XlsReadError, readXls } from '@shared/xls';
import { api, errorText, fieldErrors } from '../api/client';
import { downloadBase64, printHtml } from '../components/print';
import { Field, Loading, Modal, useLoad, useToast, DivisionTag } from '../components/ui';
import { useSession } from '../session';
import { isDtrOfficer, seesDtr } from '@shared/access';
import { parseCsv } from './ImportPage';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const monthLabel = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return `${MONTHS[m - 1] ?? ''} ${y}`;
};
const validMonth = (m: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m);

function usePeople(enabled: boolean) {
  const list = useLoad(() => (enabled ? api('api_listEmployees') : Promise.resolve([] as EmployeeDto[])), [enabled]);
  return useMemo(
    () =>
      (list.data ?? [])
        .filter((e) => e.isActive)
        .sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName))
        .map((e) => ({ value: e.employeeId, label: `${e.lastName}, ${e.firstName}` })),
    [list.data],
  );
}

// ---------------------------------------------------------------- My DTR

/** A punch time; times HR changed by hand are bold, as on the printed DTR. */
function punch(day: DtrDayDto, field: PunchField) {
  return day.correctedTimes.includes(field) ? <strong title="Changed by HR">{day[field]}</strong> : day[field];
}

function remarks(day: DtrDayDto): string {
  const leave = day.leave.map((l) => {
    const half = l.part === 'WHOLE_DAY' ? '' : ` (${DAY_PART_LABELS[l.part].toLowerCase()})`;
    return l.approved ? `${l.label}${half}` : `${l.label}${half}: filed, not yet signed`;
  });
  const travel = day.marks.map((m) => `${TRAVEL_KIND_SHORT[m.kind]} No. ${m.number}${m.part === 'WHOLE_DAY' ? '' : ` (${DAY_PART_LABELS[m.part]})`}`);
  const parts = [...leave, ...travel];
  if (day.status === 'HOLIDAY') parts.push(day.holidayName || 'Holiday');
  else if (day.status === 'DAY_OFF' && day.weekday >= 1 && day.weekday <= 5) parts.push('Compressed (day off)');
  else if (day.status !== 'TRAVEL' && day.status !== 'LEAVE' && DTR_STATUS_LABELS[day.status]) parts.push(DTR_STATUS_LABELS[day.status]);
  if (day.schedule === 'MEMO_8_TO_5' && day.status !== 'HOLIDAY') parts.push('Office memo: 8:00 to 5:00');
  if (day.correction) parts.push(`Corrected by ${day.correction.by}: ${day.correction.reason}`);
  if (day.lateMinutes > 0) parts.push(`Late ${day.lateMinutes} min`);
  if (day.undertimeMinutes > 0) parts.push(`Undertime ${day.undertimeMinutes} min`);
  return parts.join(' · ');
}

/** `start` opens someone's month (from the attendance summary). */
export function DtrPage({ start }: { start?: { who: string; month: string } }) {
  const { me, boot, roles } = useSession();
  // The DTR officer sees and fixes anyone's DTR; the viewer only looks.
  const hr = seesDtr(roles);
  const canFix = isDtrOfficer(roles);
  const [month, setMonth] = useState(start?.month ?? boot.today.slice(0, 7));
  const [who, setWho] = useState(start?.who ?? 'me');
  const [fixing, setFixing] = useState<DtrDayDto | null>(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  // COS/JO print by quincena; start on the half today falls in.
  const [half, setHalf] = useState<DtrHalf>(Number(boot.today.slice(8, 10)) > 15 ? 'SECOND' : 'FIRST');
  const people = usePeople(hr).filter((p) => p.value !== me.employee.employeeId);
  const employeeId = who === 'me' ? undefined : who;
  const dtr = useLoad(() => (validMonth(month) ? api('api_dtr', { month, employeeId }) : Promise.resolve(null)), [month, who]);
  const d = dtr.data;
  const byQuincena = d ? printsByQuincena(d.employmentType) : false;

  const print = async (pdf: boolean) => {
    setBusy(pdf ? 'pdf' : 'print');
    setErr('');
    try {
      if (pdf) {
        const f = await api('api_dtrFormPdf', { month, employeeId, half });
        downloadBase64(f.base64, f.fileName);
      } else {
        printHtml((await api('api_dtrFormHtml', { month, employeeId, half })).html);
      }
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy('');
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{who === 'me' ? 'My DTR' : 'Daily Time Record'}</h1>
          <p>
            Times in and out from the biometric device. Work starts at 7:00 AM and ends at 4:00 PM (6:00 PM on a compressed week), with lunch from 12:00 to
            1:00. There is no grace period, and a late day can't earn COC or overtime. Times HR typed by hand (for example from the logbook) are in bold.
          </p>
        </div>
      </div>
      <div className="filters" style={{ alignItems: 'flex-end' }}>
        <Field label="Month">
          <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        </Field>
        {hr && (
          <Field label="Person">
            <select value={who} onChange={(e) => setWho(e.target.value)}>
              <option value="me">Me</option>
              {people.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </Field>
        )}
        {d && byQuincena && validMonth(month) && (
          <Field label="Period (COS/JO print by quincena)">
            <select value={half} onChange={(e) => setHalf(e.target.value as DtrHalf)}>
              <option value="FIRST">{halfLabel(month, 'FIRST')}</option>
              <option value="SECOND">{halfLabel(month, 'SECOND')}</option>
            </select>
          </Field>
        )}
        {d && (
          <div className="actions">
            <button className="btn primary" disabled={!!busy} onClick={() => void print(false)}>
              {busy === 'print' ? 'Preparing…' : 'Print CS Form 48'}
            </button>
            <button className="btn" disabled={!!busy} onClick={() => void print(true)}>
              {busy === 'pdf' ? 'Preparing…' : 'PDF'}
            </button>
          </div>
        )}
      </div>
      {err && <div className="form-err">{err}</div>}
      {!d ? (
        <Loading error={dtr.error} />
      ) : (
        <>
          <p className="notice info" role="status">
            <b>{d.name}</b>
            {d.position && `, ${d.position}`} · {monthLabel(d.month)}: late <b>{d.totals.lateMinutes}</b> min on {d.totals.lateDays} day(s), undertime{' '}
            <b>{d.totals.undertimeMinutes}</b> min, absent <b>{d.totals.absentDays}</b> day(s)
            {d.totals.leaveDays > 0 && (
              <>
                , on leave <b>{d.totals.leaveDays}</b> day(s)
              </>
            )}
            {d.totals.missingPunchDays > 0 && (
              <>
                , missing punch on <b>{d.totals.missingPunchDays}</b> day(s)
              </>
            )}
            .
          </p>
          {d.notLinked && <p className="notice">This person is not linked to the biometric device yet. HR links them on the Upload biometrics page.</p>}
          <p className="phone-only muted small" style={{ marginBottom: 8 }}>Swipe the table sideways to see every column.</p>
          <div className="card table-wrap">
            <table className="grid keep">
              <thead>
                <tr>
                  <th>Day</th>
                  <th>AM in</th>
                  <th>AM out</th>
                  <th>PM in</th>
                  <th>PM out</th>
                  <th>Undertime (h:mm)</th>
                  <th>Remarks</th>
                  {canFix && <th aria-label="Fix" />}
                </tr>
              </thead>
              <tbody>
                {d.days.map((day) => (
                  <tr key={day.date}>
                    <td className="nowrap">
                      {Number(day.date.slice(8))} {DAY_NAMES[day.weekday]}
                    </td>
                    <td>{punch(day, 'amIn')}</td>
                    <td>{punch(day, 'amOut')}</td>
                    <td>{punch(day, 'pmIn')}</td>
                    <td>{punch(day, 'pmOut')}</td>
                    <td>{hoursMinutes(day.lateMinutes + day.undertimeMinutes)}</td>
                    <td className={`small ${day.status === 'ABSENT' || day.status === 'INCOMPLETE' || day.late ? 'neg' : 'muted'}`}>{remarks(day)}</td>
                    {canFix && (
                      <td>
                        <button className="btn" style={{ minWidth: 0 }} onClick={() => setFixing(day)}>
                          Fix
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {fixing && <FixPunchesModal employeeId={d.employeeId} day={fixing} onClose={() => setFixing(null)} onSaved={dtr.reload} />}
          <TravelMarks employeeId={employeeId} marks={d.marks} onChanged={dtr.reload} canEdit={!employeeId || canFix} />
        </>
      )}
    </>
  );
}

/** HR types a day's times by hand (a missed punch, from the logbook) with the reason. Blank = no punch. */
function FixPunchesModal(props: { employeeId: string; day: DtrDayDto; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [form, setForm] = useState({ amIn: props.day.amIn, amOut: props.day.amOut, pmIn: props.day.pmIn, pmOut: props.day.pmOut, reason: '' });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      await api('api_correctDay', { employeeId: props.employeeId, date: props.day.date, ...form });
      toast(`Saved the times for ${formatInclusiveDates([props.day.date])}.`);
      props.onSaved();
      props.onClose();
    } catch (e) {
      setErrs(fieldErrors(e));
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const time = (key: PunchField, label: string) => (
    <Field label={label} error={errs[key]}>
      <input type="time" value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
    </Field>
  );
  return (
    <Modal
      title={`Fix times, ${formatInclusiveDates([props.day.date])}`}
      narrow
      onClose={props.onClose}
      footer={
        <>
          <button className="btn" onClick={props.onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      <div className="cols-2">
        {time('amIn', 'AM in')}
        {time('amOut', 'AM out')}
        {time('pmIn', 'PM in')}
        {time('pmOut', 'PM out')}
      </div>
      <Field label="Reason" error={errs.reason} hint="For example: forgot to punch out, per logbook">
        <input type="text" maxLength={200} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
      </Field>
      <p className="small muted">Times you change print in bold on the DTR. Uploading the device file again will not change this day.</p>
      {err && <div className="form-err">{err}</div>}
    </Modal>
  );
}

const blankMark = (today: string): SaveTravelMarkInput => ({ kind: 'TRAVEL_ORDER', number: '', dateFrom: today, dateTo: today, part: 'WHOLE_DAY', purpose: '' });
const markDays = (m: TravelMarkDto) => (m.dateFrom === m.dateTo ? formatInclusiveDates([m.dateFrom]) : `${formatInclusiveDates([m.dateFrom])} to ${formatInclusiveDates([m.dateTo])}`);

/** Travel Orders and Locator Slips (pass slips): type the number and the days out of the office. No approval. */
function TravelMarks(props: { employeeId?: string; marks: TravelMarkDto[]; onChanged: () => void; canEdit: boolean }) {
  const { boot } = useSession();
  const toast = useToast();
  const [form, setForm] = useState<SaveTravelMarkInput | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const oneDay = form !== null && form.dateFrom === form.dateTo;

  const save = async () => {
    if (!form) return;
    setBusy(true);
    setErr('');
    try {
      await api('api_addTravelMark', { ...(oneDay ? form : { ...form, part: 'WHOLE_DAY' }), employeeId: props.employeeId });
      toast('Saved.');
      setForm(null);
      props.onChanged();
    } catch (e) {
      setErrs(fieldErrors(e));
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (markId: string) => {
    setErr('');
    try {
      await api('api_removeTravelMark', { markId });
      props.onChanged();
    } catch (e) {
      setErr(errorText(e));
    }
  };

  return (
    <div style={{ marginTop: 24 }}>
      <div className="page-head" style={{ marginBottom: 8 }}>
        <h2 className="section-title" style={{ border: 0, margin: 0 }}>
          Travel Orders and Locator Slips
        </h2>
        {props.canEdit && (
          <button
            className="btn"
            onClick={() => {
              setErrs({});
              setErr('');
              setForm(blankMark(boot.today));
            }}
          >
            Add Travel Order / Locator Slip
          </button>
        )}
      </div>
      {err && !form && <div className="form-err">{err}</div>}
      <div className="card table-wrap">
        {props.marks.length === 0 ? (
          <div className="empty">None this month.</div>
        ) : (
          <table className="grid">
            <thead>
              <tr>
                <th>Type</th>
                <th>No.</th>
                <th>Dates</th>
                <th>Part</th>
                <th>Purpose</th>
                {props.canEdit && <th aria-label="Remove" />}
              </tr>
            </thead>
            <tbody>
              {props.marks.map((m) => (
                <tr key={m.markId}>
                  <td>{TRAVEL_KIND_LABELS[m.kind]}</td>
                  <td>{m.number}</td>
                  <td>{markDays(m)}</td>
                  <td>{DAY_PART_LABELS[m.part]}</td>
                  <td>{m.purpose}</td>
                  {props.canEdit && (
                    <td>
                      <button className="btn" style={{ minWidth: 0 }} onClick={() => void remove(m.markId)}>
                        Remove
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {form && (
        <Modal
          title="Add Travel Order / Locator Slip"
          narrow
          onClose={() => setForm(null)}
          footer={
            <>
              <button className="btn" onClick={() => setForm(null)}>
                Cancel
              </button>
              <button className="btn primary" disabled={busy} onClick={() => void save()}>
                {busy ? 'Saving…' : 'Save'}
              </button>
            </>
          }
        >
          <Field label="Type">
            <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as SaveTravelMarkInput['kind'] })}>
              {TRAVEL_KINDS.map((k) => (
                <option key={k} value={k}>
                  {k === 'LOCATOR_SLIP' ? 'Locator Slip (pass slip)' : TRAVEL_KIND_LABELS[k]}
                </option>
              ))}
            </select>
          </Field>
          <Field label={form.kind === 'TRAVEL_ORDER' ? 'Travel Order No.' : 'Locator Slip No.'} error={errs.number}>
            <input type="text" maxLength={60} value={form.number} onChange={(e) => setForm({ ...form, number: e.target.value })} />
          </Field>
          <div className="cols-2">
            <Field label="From" error={errs.dateFrom}>
              <input
                type="date"
                value={form.dateFrom}
                onChange={(e) => {
                  const dateFrom = e.target.value;
                  setForm({ ...form, dateFrom, dateTo: form.dateTo < dateFrom ? dateFrom : form.dateTo });
                }}
              />
            </Field>
            <Field label="To" error={errs.dateTo}>
              <input type="date" min={form.dateFrom} value={form.dateTo} onChange={(e) => setForm({ ...form, dateTo: e.target.value })} />
            </Field>
          </div>
          {oneDay && (
            <Field label="Part of the day" error={errs.part}>
              <select value={form.part ?? 'WHOLE_DAY'} onChange={(e) => setForm({ ...form, part: e.target.value as SaveTravelMarkInput['part'] })}>
                {DAY_PARTS.map((p) => (
                  <option key={p} value={p}>
                    {DAY_PART_LABELS[p]}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="Purpose (optional)">
            <input type="text" maxLength={200} value={form.purpose ?? ''} onChange={(e) => setForm({ ...form, purpose: e.target.value })} />
          </Field>
          {err && <div className="form-err">{err}</div>}
        </Modal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Upload biometrics

/** The .xls straight from the device, or a CSV of it. */
async function readReport(file: File): Promise<{ rows: BiometricRow[]; problems: string[] }> {
  if (/\.(csv|txt)$/i.test(file.name)) return readBiometricTable(parseCsv(await file.text()));
  try {
    return readBiometricTable(readXls(new Uint8Array(await file.arrayBuffer())));
  } catch (e) {
    if (e instanceof XlsReadError) return { rows: [], problems: [e.message] };
    throw e;
  }
}

function MatchBadge({ person, choice }: { person: BiometricPersonPreview; choice: string }) {
  if (choice === '') return <span className="pill CANCELLED">Skipped</span>;
  if (choice === NEW_PERSON || person.match === 'NEW') return <span className="pill FOR_FILING">New person</span>;
  if (person.match === 'LINKED' && choice === person.employeeId) return <span className="pill APPROVED">Linked</span>;
  if (person.match === 'SUGGESTED' && choice === person.employeeId) return <span className="badge-warn">Suggested: check</span>;
  return <span className="pill PENDING">Picked</span>;
}

export function BiometricUploadPage() {
  const { roles } = useSession();
  const canUpload = isDtrOfficer(roles);
  // Adding staff is the system administrator's job (Ace, 2026-12-18).
  const canAddPeople = roles.has('ADMIN');
  const toast = useToast();
  const people = usePeople(true);
  const uploads = useLoad(() => api('api_listUploads'));
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<BiometricRow[]>([]);
  const [fileProblems, setFileProblems] = useState<string[]>([]);
  /** AC-No. → chosen employee id ('' = skip). */
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [result, setResult] = useState<AttendanceUploadResult | null>(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');

  const toInput = (list: BiometricRow[]) => list.map(({ line: _line, ...r }) => r);
  const load = async (file: File) => {
    setResult(null);
    setChoices({});
    setErr('');
    setFileName(file.name);
    const read = await readReport(file);
    // A day after today can't have punches yet: most likely the device clock or the date format is off.
    const today = manilaDate(Date.now());
    const future = read.rows.filter((r) => r.date > today);
    read.rows = read.rows.filter((r) => r.date <= today);
    if (future.length) read.problems.push(...future.map((r) => `Line ${r.line}: ${r.date} has not come yet (check the device's date)`));
    setRows(read.rows);
    setFileProblems(read.problems);
    if (read.rows.length === 0) return;
    setBusy('check');
    try {
      const preview = await api('api_uploadAttendance', { apply: false, fileName: file.name, rows: toInput(read.rows), links: [] });
      setResult(preview);
      setChoices(Object.fromEntries(preview.people.map((p) => [p.acNo, p.employeeId ?? ''])));
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy('');
    }
  };
  const save = async () => {
    setBusy('save');
    setErr('');
    try {
      const saved = await api('api_uploadAttendance', {
        apply: true,
        fileName,
        rows: toInput(rows),
        links: Object.entries(choices).map(([acNo, id]) => ({ acNo, employeeId: id === '' ? null : id })),
      });
      setResult(saved);
      toast(`Saved ${saved.daysToSave} days.`);
      uploads.reload();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy('');
    }
  };

  const saved = result?.saved === true;
  const list = result?.people ?? [];
  const chosenIds = Object.values(choices).filter((id) => id !== '' && id !== NEW_PERSON);
  const twice = new Set(chosenIds.filter((id, i) => chosenIds.indexOf(id) !== i));
  const linkedCount = list.filter((p) => (choices[p.acNo] ?? '') !== '').length;
  const toCheck = list.filter((p) => p.match === 'SUGGESTED' && choices[p.acNo] === p.employeeId).length;
  const skipped = list.filter((p) => (choices[p.acNo] ?? '') === '');
  const newCount = Object.values(choices).filter((id) => id === NEW_PERSON).length;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Upload biometrics</h1>
          <p>
            Load the attendance report from the biometric device. Each AC-No. (the number on the device) is matched to a person; the first time, check the
            suggested matches. Nothing is saved until you click Save.
          </p>
        </div>
      </div>
      {canUpload && (
      <div className="card card-pad">
        <div className="actions" style={{ alignItems: 'center' }}>
          <label className="btn primary">
            Choose report file
            <input
              type="file"
              className="sr-only"
              accept=".xls,.csv,application/vnd.ms-excel,text/csv"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void load(f);
                e.target.value = '';
              }}
            />
          </label>
          {fileName && <span className="small muted">{fileName}</span>}
        </div>
        <p className="small muted" style={{ marginTop: 8 }}>
          Use the .xls the device software exports (columns AC-No., Name, Date, Timetable, Clock In, Clock Out). Uploading the same days again updates them;
          times the new file leaves blank are kept, and days HR fixed by hand are not changed.
        </p>
      </div>
      )}
      {fileProblems.length > 0 && (
        <div className="notice" style={{ marginTop: 12 }}>
          {rows.length > 0 ? `${fileProblems.length} line(s) could not be read and are left out:` : 'The file could not be read:'}
          <ul>
            {fileProblems.slice(0, 10).map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}
      {err && <div className="form-err">{err}</div>}
      {busy === 'check' && <Loading />}
      {result && (
        <div style={{ marginTop: 16 }}>
          <p className="notice info" role="status">
            {saved ? 'Saved: ' : 'Preview: '}
            {result.dateFrom === result.dateTo ? result.dateFrom : `${result.dateFrom} to ${result.dateTo}`}, <b>{list.length}</b> AC-No(s). in the file,{' '}
            <b>{linkedCount}</b> {saved ? 'saved' : 'linked to a person'}
            {list.length - linkedCount > 0 && (
              <>
                , <b>{list.length - linkedCount}</b> skipped
              </>
            )}
            .{!saved && toCheck > 0 && ` Check the ${toCheck} suggested match(es) before saving.`}
          </p>
          <div className="card table-wrap">
            <table className="grid">
              <thead>
                <tr>
                  <th>AC-No.</th>
                  <th>Name on the device</th>
                  <th>Person in the app</th>
                  <th aria-label="Match" />
                  <th>Days</th>
                </tr>
              </thead>
              <tbody>
                {list.map((p) => (
                  <tr key={p.acNo}>
                    <td>{p.acNo}</td>
                    <td>{p.nameInFile}</td>
                    <td>
                      {saved ? (
                        p.employeeName || '—'
                      ) : (
                        <select aria-label={`Person for AC-No. ${p.acNo}`} value={choices[p.acNo] ?? ''} onChange={(e) => setChoices({ ...choices, [p.acNo]: e.target.value })}>
                          <option value="">Skip (not in the app)</option>
                          {canAddPeople && <option value={NEW_PERSON}>+ Add as new person: {p.nameInFile}</option>}
                          {people.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </td>
                    <td>
                      <MatchBadge person={p} choice={saved ? (p.employeeId ?? '') : (choices[p.acNo] ?? '')} />
                    </td>
                    <td className="small">
                      {p.daysWithPunches} of {p.days} with punches
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!saved && skipped.length > 0 && !canAddPeople && (
            <p className="small muted" style={{ marginTop: 8 }}>
              Someone is not in the app yet? Ask the system administrator to add them under People, then upload again.
            </p>
          )}
          {!saved && skipped.length > 0 && canAddPeople && (
            <div className="actions" style={{ marginTop: 8 }}>
              <button className="btn" type="button" onClick={() => setChoices({ ...choices, ...Object.fromEntries(skipped.map((p) => [p.acNo, NEW_PERSON])) })}>
                Add all {skipped.length} skipped as new people
              </button>
            </div>
          )}
          {!saved && newCount > 0 && (
            <p className="notice small" style={{ marginTop: 8 }}>
              {newCount} new {newCount === 1 ? 'person' : 'people'} will be added from the device name, in ORD, with a placeholder email (they can't sign in yet). Fill in their email,
              division and position under People.
            </p>
          )}
          {twice.size > 0 && !saved && <p className="neg small">One person is picked for two AC-Nos. Pick one AC-No. per person.</p>}
          {!saved && (
            <div className="actions" style={{ marginTop: 16, justifyContent: 'flex-end' }}>
              <button className="btn primary" disabled={!!busy || linkedCount === 0 || twice.size > 0} onClick={() => void save()}>
                {busy === 'save' ? 'Saving…' : `Save ${linkedCount} ${linkedCount === 1 ? 'person' : 'people'}`}
              </button>
            </div>
          )}
        </div>
      )}
      <h2 className="section-title" style={{ marginTop: 24 }}>
        Past uploads
      </h2>
      {uploads.data ? (
        <div className="card table-wrap">
          {uploads.data.length === 0 ? (
            <div className="empty">No uploads yet.</div>
          ) : (
            <table className="grid">
              <thead>
                <tr>
                  <th>Uploaded</th>
                  <th>By</th>
                  <th>File</th>
                  <th>Dates</th>
                  <th>People</th>
                  <th>Days</th>
                </tr>
              </thead>
              <tbody>
                {uploads.data.map((u) => (
                  <tr key={u.uploadId}>
                    <td>{new Date(u.uploadedAt).toLocaleString('en-PH')}</td>
                    <td>{u.uploadedBy}</td>
                    <td>{u.fileName}</td>
                    <td>{u.dateFrom === u.dateTo ? u.dateFrom : `${u.dateFrom} to ${u.dateTo}`}</td>
                    <td>{u.people}</td>
                    <td>{u.days}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <Loading error={uploads.error} />
      )}
    </>
  );
}

// ---------------------------------------------------------------- Attendance summary

export function AttendanceSummaryPage({ onOpen }: { onOpen: (who: string, month: string) => void }) {
  const { boot, roles } = useSession();
  const toast = useToast();
  const [month, setMonth] = useState(boot.today.slice(0, 7));
  const summary = useLoad(() => (validMonth(month) ? api('api_attendanceSummary', { month }) : Promise.resolve(null)), [month]);
  const [sent, setSent] = useState<SendTardinessResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const rows = summary.data ?? [];
  const toSend = rows.filter((r) => r.employmentType === 'REGULAR' && r.linked && r.lateMinutes + r.undertimeMinutes > 0);
  const problems = rows.filter((r) => r.missingPunchDays > 0).length;

  const send = async () => {
    setBusy(true);
    setErr('');
    try {
      const res = await api('api_sendDtrTardiness', { month });
      setSent(res);
      toast(`Sent for ${res.sent} people.`);
      summary.reload();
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
          <h1>Attendance summary</h1>
          <p>Everyone's month from the biometric uploads. Open a person to fix a missed punch. When the month is checked, send the late and undertime to leave credits (it comes off VL).</p>
        </div>
      </div>
      <div className="filters" style={{ alignItems: 'flex-end' }}>
        <Field label="Month">
          <input
            type="month"
            value={month}
            onChange={(e) => {
              setSent(null);
              setMonth(e.target.value);
            }}
          />
        </Field>
        {isDtrOfficer(roles) && (
          <button className="btn primary" disabled={!summary.data || busy || toSend.length === 0} onClick={() => void send()}>
            {busy ? 'Sending…' : `Send late and undertime to leave credits (${toSend.length})`}
          </button>
        )}
      </div>
      {err && <div className="form-err">{err}</div>}
      {sent && (
        <p className="notice ok" role="status">
          Sent for <b>{sent.sent}</b> people. Sending this month again replaces it.
        </p>
      )}
      {problems > 0 && (
        <p className="notice">
          {problems} {problems === 1 ? 'person has' : 'people have'} a missing punch this month. Fix those first.
        </p>
      )}
      {summary.data ? (
        <div className="card table-wrap">
          <table className="grid">
            <thead>
              <tr>
                <th>Name</th>
                <th>Division</th>
                <th>Late</th>
                <th>Undertime</th>
                <th>Absent</th>
                <th>Missing punch</th>
                <th>Leave</th>
                <th>Sent to credits</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.employeeId}>
                  <td>
                    <button className="btn" style={{ minWidth: 0, minHeight: 0, height: 'auto', border: 0, padding: 0, color: 'var(--brand)', background: 'none', textAlign: 'left' }} onClick={() => onOpen(r.employeeId, month)}>
                      {r.name}
                    </button>
                  </td>
                  <td className="small muted"><DivisionTag code={r.divisionCode} name={r.divisionName} /></td>
                  <td>{r.lateMinutes ? `${r.lateMinutes} min (${r.lateDays} days)` : ''}</td>
                  <td>{r.undertimeMinutes ? `${r.undertimeMinutes} min` : ''}</td>
                  <td>{r.absentDays || ''}</td>
                  <td>{r.missingPunchDays ? <span className="neg">{r.missingPunchDays} days</span> : ''}</td>
                  <td>{r.leaveDays || ''}</td>
                  <td className="small">{r.employmentType === 'COS' ? 'COS (no VL)' : !r.linked ? 'Not linked' : r.sentMinutes === null ? '' : hoursMinutes(r.sentMinutes) || '0'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Loading error={summary.error} />
      )}
    </>
  );
}
