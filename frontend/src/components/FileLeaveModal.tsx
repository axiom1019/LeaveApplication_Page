import { useMemo, useRef, useState } from 'react';
import type { ApplicationDetail } from '@shared/api';
import { COC_RULES } from '@shared/cocRules';
import { ROLE_LABELS, WORK_SCHEDULE_INFO } from '@shared/constants';
import { isWorkday, leaveDays, scheduleOn } from '@shared/schedule';
import { formatInclusiveDates, formatLongDate } from '@shared/dates';
import { leaveTypesFor, LOCATION_CHOICES, OTHER_PURPOSE_CHOICES, SICK_CHOICES, STUDY_CHOICES, leaveType, type LeaveTypeCode } from '@shared/leaveTypes';
import { leaveForm, type LeaveDetails } from '@shared/schemas';
import { api, errorText, fieldErrors, newKey } from '../api/client';
import { useSession } from '../session';
import { DatePicker } from './Calendar';
import { Field, Modal, useLoad } from './ui';

/** CSC Form No. 6 in one modal. Items 1–5 come from the person's record; 6.A–6.D are filled in here. */
export function FileLeaveModal(props: { onClose: () => void; onFiled: (app: ApplicationDetail) => void }) {
  const { me, boot, privacy } = useSession();
  const e = me.employee;
  const [type, setType] = useState<LeaveTypeCode | ''>('');
  const [other, setOther] = useState('');
  const [details, setDetails] = useState<LeaveDetails>({});
  const [dates, setDates] = useState<string[]>([]);
  const [commutation, setCommutation] = useState<'REQUESTED' | 'NOT_REQUESTED'>('NOT_REQUESTED');
  const [agree, setAgree] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const key = useRef(newKey());
  const credits = useLoad(() => api('api_myCredits'));
  const types = leaveTypesFor(e);
  // Each leave type's balance, shown beside it; types with none left are greyed out.
  const lineOf = (code: string) => credits.data?.lines.find((l) => l.code === code);
  const fmt = (n: number) => String(Math.round(n * 1000) / 1000);
  const balanceOf = (code: string): { left: number; text: string; muted?: boolean } | null => {
    if (code === 'CTO') {
      const l = lineOf('CTO');
      if (!l) return null;
      const hours = Math.max(0, l.available) * 8;
      return { left: l.available, text: `${fmt(hours)} hour${hours === 1 ? '' : 's'} left` };
    }
    // Sick leave beyond its balance comes out of vacation leave (CSC rules).
    if (code === 'SL') {
      const sl = lineOf('SL');
      const vl = lineOf('VL');
      if (!sl || !vl) return null;
      if (!credits.data?.asOf) return { left: 1, text: 'balance not entered yet', muted: true };
      const left = Math.max(0, sl.available) + Math.max(0, vl.available);
      return { left, text: `${fmt(left)} day${left === 1 ? '' : 's'} left, counting vacation leave` };
    }
    // Forced leave needs both its yearly 5 days and VL to take it from.
    const codes = code === 'FL' ? ['FL', 'VL'] : [code];
    const ls = codes.map(lineOf);
    if (ls.some((l) => !l)) return null;
    // VL and SL count only once HR has entered the leave card balance.
    if ((code === 'VL' || code === 'SL' || code === 'FL') && !credits.data?.asOf) return { left: 1, text: 'balance not entered yet', muted: true };
    const left = Math.min(...ls.map((l) => l!.available));
    return { left, text: `${fmt(left)} day${left === 1 ? '' : 's'} left` };
  };
  // Forced leave is charged to VL, and sick leave beyond its balance too, so show both.
  const creditLines = (credits.data?.lines ?? []).filter((l) => l.code === type || ((type === 'FL' || type === 'SL') && l.code === 'VL'));

  const holidays = useMemo(() => new Map(boot.holidays.map((h) => [h.date, h.name])), [boot.holidays]);
  const holidaySet = useMemo(() => new Set(holidays.keys()), [holidays]);
  // Each date counts by the schedule in force that week (skeletal or compressed).
  const changes = me.scheduleChanges;
  const allDays = leaveDays(dates, holidaySet, e.workSchedule, changes);
  const workDates = allDays.workDates;
  const halfDays = (details.halfDays ?? []).filter((d) => workDates.includes(d));
  const days = leaveDays(dates, holidaySet, e.workSchedule, changes, halfDays);
  const working = days.workingDays;
  const sched = WORK_SCHEDULE_INFO[scheduleOn(e.workSchedule, changes, dates[0] ?? boot.today)];
  // VL, SL and forced leave are counted in 8-hour days: a compressed-week day takes 1.25.
  const creditTaken = type === 'VL' || type === 'SL' || type === 'FL' ? days.creditDays : null;
  const toggleHalf = (d: string) => set({ halfDays: halfDays.includes(d) ? halfDays.filter((x) => x !== d) : [...halfDays, d].sort() });
  const kind = type ? leaveType(type).details : 'NONE';
  const set = (patch: Partial<LeaveDetails>) => setDetails((d) => ({ ...d, ...patch }));

  const submit = async () => {
    setFormError('');
    const form = { leaveType: type as LeaveTypeCode, leaveTypeOther: other || undefined, details: { ...details, halfDays: halfDays.length ? halfDays : undefined }, dates, commutation };
    const local = leaveForm.safeParse(form);
    const errs: Record<string, string> = {};
    if (!type) errs.leaveType = 'Choose the type of leave';
    if (!local.success) for (const i of local.error.issues) errs[i.path.join('.')] ??= i.message;
    if (!agree) errs.agree = 'Please confirm you have read the privacy notice';
    setErrors(errs);
    if (Object.keys(errs).length) {
      setFormError('Please check the highlighted items.');
      return;
    }
    setBusy(true);
    try {
      const app = await api('api_fileLeave', { idempotencyKey: key.current, form });
      props.onFiled(app);
    } catch (err) {
      setErrors(fieldErrors(err));
      setFormError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="File leave"
      subtitle="Application for Leave (CSC Form No. 6, Revised 2020)"
      onClose={props.onClose}
      footer={
        <>
          <button className="btn" onClick={props.onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" onClick={submit} disabled={busy}>
            {busy ? 'Filing…' : 'File and prepare the form'}
          </button>
        </>
      }
    >
      {formError && <div className="form-err" role="alert">{formError}</div>}
      <div className="readonly-grid" aria-label="Items 1 to 5, from your record">
        <div>
          <span>1. Office/Department</span>
          <b>{e.divisionName}</b>
        </div>
        <div>
          <span>2. Name</span>
          <b>
            {e.lastName}, {e.firstName} {e.middleName}
          </b>
        </div>
        <div>
          <span>3. Date of filing</span>
          <b>{formatLongDate(boot.today)}</b>
        </div>
        <div>
          <span>4. Position · 5. Salary</span>
          <b>
            {e.position}
            {e.salary ? ` · ${e.salary}` : ''}
          </b>
        </div>
      </div>
      <p className="small muted" style={{ marginTop: -10, marginBottom: 16 }}>
        {boot.settings.profileSelfEdit
          ? 'If any of these is wrong, correct it under My profile before filing (ask HR for the office/division).'
          : 'If any of these is wrong, ask HR to correct your record before filing.'}
      </p>

      <div className="section-title">6.A Type of leave</div>
      <div className="type-grid" role="radiogroup" aria-label="Type of leave">
        {types.map((t) => {
          const b = balanceOf(t.code);
          const empty = b !== null && b.left <= 0;
          return (
            <label key={t.code} className={`choice${empty ? ' is-empty' : ''}`} title={empty ? 'No credits left for this leave' : undefined}>
              <input
                type="radio"
                name="leaveType"
                checked={type === t.code}
                disabled={empty}
                onChange={() => {
                  setType(t.code);
                  setDetails({});
                }}
              />
              <span>
                {t.label}
                {b && <span className={`left${empty || b.muted ? ' none' : ''}`}>{empty ? 'No credits left' : b.text}</span>}
                {t.basis && <small>{t.basis}</small>}
              </span>
            </label>
          );
        })}
      </div>
      {errors.leaveType && <div className="err small" style={{ color: 'var(--red)' }}>{errors.leaveType}</div>}
      {creditLines.map((l) => (
        <div key={l.code} className={`notice ${l.available > 0 ? 'info' : ''}`} style={{ marginTop: 10, marginBottom: 0 }}>
          <b>{l.label}:</b> {l.available} day{l.available === 1 ? '' : 's'} available
          {l.onHold ? `, after ${l.onHold} on hold in other applications` : ''}. <span className="muted">{l.note}</span>
        </div>
      ))}
      {type === 'OTHERS' && (
        <div style={{ marginTop: 10 }}>
          <Field label="Others (specify)" error={errors.leaveTypeOther}>
            <input type="text" value={other} onChange={(ev) => setOther(ev.target.value)} maxLength={120} />
          </Field>
        </div>
      )}

      {type && kind !== 'NONE' && (
        <>
          <div className="section-title" style={{ marginTop: 18 }}>
            6.B Details of leave
          </div>
          {kind === 'LOCATION' && (
            <>
              <div className="choices" style={{ marginBottom: 10 }}>
                {(Object.keys(LOCATION_CHOICES) as (keyof typeof LOCATION_CHOICES)[]).map((k) => (
                  <label key={k} className="choice">
                    <input type="radio" name="loc" checked={details.location === k} onChange={() => set({ location: k })} />
                    <span>{LOCATION_CHOICES[k]}</span>
                  </label>
                ))}
              </div>
              {errors['details.location'] && <div className="field"><div className="err">{errors['details.location']}</div></div>}
              <Field label={details.location === 'ABROAD' ? 'Country (specify)' : 'Where (optional)'} error={errors['details.locationText']}>
                <input type="text" value={details.locationText ?? ''} onChange={(ev) => set({ locationText: ev.target.value })} maxLength={200} />
              </Field>
            </>
          )}
          {kind === 'SICK' && (
            <>
              <div className="choices" style={{ marginBottom: 10 }}>
                {(Object.keys(SICK_CHOICES) as (keyof typeof SICK_CHOICES)[]).map((k) => (
                  <label key={k} className="choice">
                    <input type="radio" name="sick" checked={details.sick === k} onChange={() => set({ sick: k })} />
                    <span>{SICK_CHOICES[k]}</span>
                  </label>
                ))}
              </div>
              {errors['details.sick'] && <div className="field"><div className="err">{errors['details.sick']}</div></div>}
              <Field label="Illness (specify)" hint="Visible only to you, your signatories and HR. Never included in emails.">
                <input type="text" value={details.illness ?? ''} onChange={(ev) => set({ illness: ev.target.value })} maxLength={200} />
              </Field>
            </>
          )}
          {kind === 'ILLNESS' && (
            <Field label="Illness (specify)" hint="Visible only to you, your signatories and HR. Never included in emails.">
              <input type="text" value={details.illness ?? ''} onChange={(ev) => set({ illness: ev.target.value })} maxLength={200} />
            </Field>
          )}
          {kind === 'STUDY' && (
            <div className="choices">
              {(Object.keys(STUDY_CHOICES) as (keyof typeof STUDY_CHOICES)[]).map((k) => (
                <label key={k} className="choice">
                  <input type="radio" name="study" checked={details.study === k} onChange={() => set({ study: k })} />
                  <span>{STUDY_CHOICES[k]}</span>
                </label>
              ))}
              {errors['details.study'] && <div className="err small" style={{ color: 'var(--red)' }}>{errors['details.study']}</div>}
            </div>
          )}
          {kind === 'HOURS' && (
            <Field
              label="Hours of CTO to use"
              error={errors['details.hours']}
              hint={
                working
                  ? `Up to ${days.hours} hours for the ${working} working day${working === 1 ? '' : 's'} you picked (${sched.hours}-hour days). CTO is taken in blocks of ${sched.hours / 2} (half day) or ${sched.hours} (whole day) hours, at most ${COC_RULES.maxCtoDays} working days at a time.`
                  : `Your workday is ${sched.hours} hours. Pick the dates below. CTO is taken in blocks of ${sched.hours / 2} (half day) or ${sched.hours} (whole day) hours, at most ${COC_RULES.maxCtoDays} working days at a time.`
              }
            >
              <input
                type="number"
                min="0.5"
                step="0.5"
                inputMode="decimal"
                value={details.hours ?? ''}
                onChange={(ev) => set({ hours: ev.target.value === '' ? undefined : Number(ev.target.value) })}
              />
            </Field>
          )}
          {kind === 'PURPOSE' && (
            <Field label="Purpose of leave" error={errors['details.purpose']} hint="Prints on the Wellness Leave form (FORM-ASHRDD-031).">
              <textarea value={details.purpose ?? ''} onChange={(ev) => set({ purpose: ev.target.value })} maxLength={300} />
            </Field>
          )}
          {kind === 'OTHER' && (
            <div className="choices">
              <span className="small muted">Other purpose (optional)</span>
              {(Object.keys(OTHER_PURPOSE_CHOICES) as (keyof typeof OTHER_PURPOSE_CHOICES)[]).map((k) => (
                <label key={k} className="choice">
                  <input type="checkbox" checked={details.otherPurpose === k} onChange={(ev) => set({ otherPurpose: ev.target.checked ? k : undefined })} />
                  <span>{OTHER_PURPOSE_CHOICES[k]}</span>
                </label>
              ))}
            </div>
          )}
        </>
      )}

      <div className="section-title" style={{ marginTop: 18 }}>
        6.C Inclusive dates
      </div>
      <DatePicker value={dates} onChange={setDates} holidays={holidays} today={boot.today} isWorkday={(d) => isWorkday(e.workSchedule, changes, d)} />
      <div className="days-summary" aria-live="polite">
        {dates.length ? (
          <>
            <b>{working}</b> working day{working === 1 ? '' : 's'} applied for · {formatInclusiveDates(dates)}
            {creditTaken !== null && creditTaken !== working && (
              <div className="small">
                Takes <b>{creditTaken}</b> days of leave credit: on a compressed week a day counts as 1.25 and a half day as 0.625.
              </div>
            )}
            {workDates.length !== dates.length && <div className="small muted">Days off and holidays you picked are not counted.</div>}
          </>
        ) : (
          'No dates picked yet.'
        )}
      </div>
      {errors.dates && <div className="err small" style={{ color: 'var(--red)', marginTop: 4 }}>{errors.dates}</div>}
      {workDates.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div className="small" style={{ fontWeight: 500, marginBottom: 6 }}>
            Half days <span className="muted">(tick a day you take only half of)</span>
          </div>
          <div className="type-grid">
            {workDates.map((d) => (
              <label key={d} className="choice">
                <input type="checkbox" checked={halfDays.includes(d)} onChange={() => toggleHalf(d)} />
                <span>{formatLongDate(d)}: half day</span>
              </label>
            ))}
          </div>
          {errors['details.halfDays'] && <div className="err small" style={{ color: 'var(--red)' }}>{errors['details.halfDays']}</div>}
        </div>
      )}

      <div className="section-title" style={{ marginTop: 18 }}>
        6.D Commutation
      </div>
      <div className="cols-2">
        <label className="choice">
          <input type="radio" name="comm" checked={commutation === 'NOT_REQUESTED'} onChange={() => setCommutation('NOT_REQUESTED')} />
          <span>Not requested</span>
        </label>
        <label className="choice">
          <input type="radio" name="comm" checked={commutation === 'REQUESTED'} onChange={() => setCommutation('REQUESTED')} />
          <span>Requested</span>
        </label>
      </div>

      <details style={{ marginTop: 18 }}>
        <summary className="small" style={{ cursor: 'pointer', fontWeight: 700 }}>
          Privacy notice{privacy.approved ? '' : ' (draft, awaiting DPO approval)'}
        </summary>
        <div className="small muted" style={{ whiteSpace: 'pre-line', marginTop: 8 }}>
          {privacy.text}
        </div>
      </details>
      <label className="choice" style={{ marginTop: 8 }}>
        <input type="checkbox" checked={agree} onChange={(ev) => setAgree(ev.target.checked)} />
        <span>I have read the privacy notice, and the details above are true.</span>
      </label>
      {errors.agree && <div className="err small" style={{ color: 'var(--red)' }}>{errors.agree}</div>}
      <p className="small muted" style={{ marginTop: 12 }}>
        After filing, print the form, sign it, and pass it to the {ROLE_LABELS[boot.settings.signatoryFlow[0]?.signatory ?? 'DIVISION_CHIEF']}. You can follow its status here.
      </p>
    </Modal>
  );
}
