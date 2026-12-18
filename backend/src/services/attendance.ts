/*
 * Attendance and the Daily Time Record (CS Form 48), the same rules as the full-stack HRIS.
 *
 * - Biometric upload (HR): the browser reads the ZKTeco report (.xls or CSV) and sends its rows. People are
 *   matched by AC-No. (kept as their Biometric ID); an AC-No. nobody has yet gets a suggestion by name for
 *   HR to confirm. Uploading a day again: the file's punches win, its blanks keep the old ones, and days HR
 *   corrected by hand are left alone.
 * - DTR: every day of a month with its punches, the schedule in force, holidays, approved leave, Travel
 *   Orders and Locator Slips, and the late and undertime minutes (shared/dtrRules.ts).
 * - Travel Orders and Locator Slips: staff type the number (no approval, Ace 2026-12-16).
 * - HR tools: type a day's times by hand (e.g. from the logbook) with a reason, the month's summary, and
 *   sending late + undertime to leave credits (Tardiness). A late day earns no COC (office rule).
 */
import {
  NEW_PERSON,
  PUNCH_FIELDS,
  type AttendanceSummaryRow,
  type AttendanceUploadDto,
  type AttendanceUploadResult,
  type BiometricPersonPreview,
  type CorrectDayInput,
  type DayPart,
  type DtrDayDto,
  type DtrDto,
  type DtrLeave,
  type PunchField,
  type SaveTravelMarkInput,
  type SendTardinessResult,
  type TravelKind,
  type TravelMarkDto,
  type UploadAttendanceInput,
  halfLabel,
  printsByQuincena,
  type DtrHalf,
} from '@shared/attendance';
import { dateRange, manilaDate, normalizeDates, weekday } from '@shared/dates';
import { dtrDay, halfDayLeavePart } from '@shared/dtrRules';
import { leaveType } from '@shared/leaveTypes';
import { isWorkday, scheduleOn } from '@shared/schedule';
import type { RowOf } from '../repository/schema';
import type { Db, Deps } from '../platform/types';
import { daysOf, hasPunch, mergeDay, splitDeviceName, suggestPeople, type DayPunches } from './attendanceRules';
import { audit } from './audit';
import { requireAccess, type Caller } from './auth';
import { isDtrOfficer, seesDtr } from '@shared/access';
import { renderDtr } from './dtrForm';
import { AppError } from './errors';
import { dayTimesProblem } from '@shared/checks';
import { employeeRow, fullName, loadDivisions, loadEmployees, loadScheduleChanges, toApplication, toEmployee, type Employee, loadHolidays } from './model';

const nowIso = (deps: Deps) => new Date(deps.nowMs()).toISOString();
const dayId = (employeeId: string, date: string) => `${employeeId}|${date}`;
const orNull = (t: string) => (t === '' ? null : t);

// ---------------------------------------------------------------- biometric upload

type UploadInput = Omit<UploadAttendanceInput, 'links'> & { links: NonNullable<UploadAttendanceInput['links']> };
type UploadRow = UploadInput['rows'][number];

function dayRow(employeeId: string, date: string, p: DayPunches, uploadId: string, at: string): RowOf<'AttendanceDays'> {
  return {
    day_id: dayId(employeeId, date),
    employee_id: employeeId,
    date,
    am_in: p.amIn ?? '',
    am_out: p.amOut ?? '',
    pm_in: p.pmIn ?? '',
    pm_out: p.pmOut ?? '',
    upload_id: uploadId,
    corrected_by: '',
    correction_reason: '',
    corrected_at: '',
    corrected_fields: '',
    updated_at: at,
  };
}

const punchesOf = (r: RowOf<'AttendanceDays'>): DayPunches => ({ amIn: orNull(r.am_in), amOut: orNull(r.am_out), pmIn: orNull(r.pm_in), pmOut: orNull(r.pm_out) });

/** apply = false: a preview, nothing saved. apply = true: saves the linked people's days. */
export function uploadAttendance(deps: Deps, c: Caller, input: UploadInput): AttendanceUploadResult {
  requireAccess(isDtrOfficer(c.roles));
  const run = () => {
    const db = deps.db.get();
    const people = [...loadEmployees(db).values()];
    const byId = new Map(people.map((p) => [p.employeeId, p]));
    const byBiometric = new Map(people.filter((p) => p.biometricId !== '').map((p) => [p.biometricId, p]));

    const groups = new Map<string, { name: string; rows: UploadRow[] }>();
    const todayIso = manilaDate(deps.nowMs());
    const future = input.rows.filter((r) => r.date > todayIso).length;
    for (const row of input.rows.filter((r) => r.date <= todayIso)) {
      const group = groups.get(row.acNo) ?? { name: row.name, rows: [] };
      group.rows.push(row);
      groups.set(row.acNo, group);
    }
    const chosen = new Map(input.links.map((l) => [l.acNo, l.employeeId]));
    // "Add as new person": on save, create them from the device name, then link like a person HR picked.
    const added = new Set<string>();
    // Adding staff is the system administrator's job (Ace, 2026-12-18).
    if (!c.roles.has('ADMIN') && [...chosen.values()].includes(NEW_PERSON)) {
      throw new AppError('FORBIDDEN', 'Only the system administrator can add new people. Ask them to add these people, or pick who they are.');
    }
    for (const [acNo, id] of chosen) {
      if (id !== NEW_PERSON) continue;
      const group = groups.get(acNo);
      if (!group) {
        chosen.delete(acNo);
        continue;
      }
      if (!input.apply) continue;
      const e = newPersonFromDevice(deps, db, people, acNo, group.name);
      people.push(e);
      byId.set(e.employeeId, e);
      chosen.set(acNo, e.employeeId);
      added.add(acNo);
    }
    const suggested = suggestPeople(
      [...groups].filter(([acNo]) => !chosen.has(acNo) && !byBiometric.has(acNo)).map(([acNo, g]) => ({ acNo, name: g.name })),
      people.map((p) => ({ id: p.employeeId, firstName: p.firstName, lastName: p.lastName, biometricId: p.biometricId || null })),
    );

    const problems: string[] = [];
    if (future) problems.push(`${future} row(s) dated after today were left out (check the device's date).`);
    const preview: BiometricPersonPreview[] = [];
    const toSave = new Map<string, { employeeId: string; days: Map<string, DayPunches> }>();
    for (const [acNo, group] of [...groups].sort(([a], [b]) => Number(a) - Number(b) || a.localeCompare(b))) {
      let match: BiometricPersonPreview['match'] = 'NONE';
      let employeeId: string | null = null;
      if (chosen.get(acNo) === NEW_PERSON) {
        match = 'NEW';
      } else if (chosen.has(acNo)) {
        employeeId = chosen.get(acNo) ?? null;
        if (employeeId !== null && !byId.has(employeeId)) {
          problems.push(`AC-No. ${acNo}: the person picked no longer exists.`);
          employeeId = null;
        }
        match = employeeId === null ? 'NONE' : byBiometric.get(acNo)?.employeeId === employeeId ? 'LINKED' : 'CHOSEN';
      } else if (byBiometric.has(acNo)) {
        employeeId = byBiometric.get(acNo)?.employeeId ?? null;
        match = 'LINKED';
      } else if (suggested.has(acNo)) {
        employeeId = suggested.get(acNo) ?? null;
        match = 'SUGGESTED';
      }
      if (added.has(acNo)) match = 'NEW';
      const days = daysOf(group.rows);
      const person = employeeId === null ? undefined : byId.get(employeeId);
      preview.push({
        acNo,
        nameInFile: group.name,
        match,
        employeeId,
        employeeName: person ? fullName(person) : match === 'NEW' ? fullName(splitDeviceName(group.name)) : '',
        days: days.size,
        daysWithPunches: [...days.values()].filter(hasPunch).length,
      });
      if (employeeId !== null && (match === 'LINKED' || match === 'CHOSEN' || match === 'NEW')) {
        const twice = [...toSave].find(([, v]) => v.employeeId === employeeId);
        if (twice) problems.push(`AC-No. ${twice[0]} and ${acNo} are both linked to ${person ? fullName(person) : 'one person'}. Pick one.`);
        toSave.set(acNo, { employeeId, days });
      }
    }

    const dates = input.rows.map((r) => r.date).sort();
    const result: AttendanceUploadResult = {
      saved: false,
      dateFrom: dates[0] ?? '',
      dateTo: dates[dates.length - 1] ?? '',
      people: preview,
      daysToSave: [...toSave.values()].reduce((n, v) => n + v.days.size, 0),
      problems,
    };
    if (!input.apply) return result;
    if (problems.length > 0) throw new AppError('VALIDATION', problems.join(' '));
    if (toSave.size === 0) throw new AppError('VALIDATION', 'No AC-No. in this file is linked to a person, so there is nothing to save.');

    const at = nowIso(deps);
    // Biometric IDs HR picked in this upload. Whoever had that number before loses it.
    const newLinks = [...toSave].filter(([acNo, v]) => byBiometric.get(acNo)?.employeeId !== v.employeeId);
    for (const [acNo, v] of newLinks) {
      for (const p of people) {
        const give = p.employeeId === v.employeeId;
        if (!give && p.biometricId !== acNo) continue;
        const next: Employee = { ...p, biometricId: give ? acNo : '', updatedAt: at, version: p.version + 1 };
        db.replace('Employees', p.employeeId, employeeRow(next));
        p.biometricId = next.biometricId;
        p.version = next.version;
      }
    }

    const uploadId = deps.uuid();
    db.append('BiometricUploads', {
      upload_id: uploadId,
      file_name: (input.fileName || 'biometric report').slice(0, 200),
      date_from: result.dateFrom,
      date_to: result.dateTo,
      people: String(toSave.size),
      days: String(result.daysToSave),
      uploaded_by: c.employee.employeeId,
      uploaded_at: at,
    });

    // Merge with what is saved: the file's punches win, its blanks keep the old ones; HR's corrections stay.
    const old = new Map(db.readAll('AttendanceDays').map((r) => [r.day_id, r]));
    const fresh: RowOf<'AttendanceDays'>[] = [];
    for (const v of toSave.values()) {
      for (const [date, punches] of v.days) {
        const prev = old.get(dayId(v.employeeId, date));
        if (prev?.corrected_by) continue;
        fresh.push(dayRow(v.employeeId, date, mergeDay(prev ? punchesOf(prev) : undefined, punches), uploadId, at));
      }
    }
    const replaced = new Set(fresh.map((r) => r.day_id));
    if (fresh.some((r) => old.has(r.day_id))) db.deleteRows('AttendanceDays', (r) => replaced.has(r.day_id));
    db.appendMany('AttendanceDays', fresh);

    audit(deps, c.employee.employeeId, c.email, 'UPLOAD_BIOMETRIC', uploadId, {
      fileName: input.fileName,
      dateFrom: result.dateFrom,
      dateTo: result.dateTo,
      people: toSave.size,
      days: fresh.length,
      newBiometricIds: Object.fromEntries(newLinks.map(([acNo, v]) => [acNo, v.employeeId])),
      addedPeople: [...added],
    });
    return { ...result, saved: true, people: preview.map((p) => (p.match === 'CHOSEN' ? { ...p, match: 'LINKED' as const } : p)) };
  };
  return input.apply ? deps.lock.run(run) : run();
}

/**
 * A person added from the biometric file, to be completed later under People: named as on the device, a
 * placeholder email (they can't sign in until HR enters the real one), the ORD division, regular, no roles.
 */
function newPersonFromDevice(deps: Deps, db: Db, people: Employee[], acNo: string, deviceName: string): Employee {
  const name = splitDeviceName(deviceName);
  if (!name.firstName && !name.lastName) name.firstName = `AC-No. ${acNo}`;
  const slug = (s: string) => s.normalize('NFD').replace(/[^A-Za-z]+/g, '').toLowerCase();
  const taken = new Set(people.map((p) => p.email));
  let email = `${[slug(name.firstName), slug(name.lastName)].filter(Boolean).join('.') || 'staff'}@placeholder.invalid`;
  if (taken.has(email)) email = email.replace('@', `.${acNo.replace(/[^0-9A-Za-z]/g, '')}@`);
  const divisions = [...loadDivisions(db).values()].filter((d) => d.isActive);
  const division = divisions.find((d) => d.code === 'ORD') ?? divisions[0];
  if (!division) throw new AppError('VALIDATION', 'Add a division under Setup before adding people.');
  const at = nowIso(deps);
  const e: Employee = {
    employeeId: deps.uuid(),
    email,
    ...name,
    divisionId: division.divisionId,
    position: '',
    salary: '',
    employmentType: 'REGULAR',
    soloParent: false,
    workSchedule: 'STANDARD',
    biometricId: '',
    roles: [],
    signatureFileId: '',
    isActive: true,
    removedAt: '',
    removedBy: '',
    createdAt: at,
    updatedAt: at,
    version: 1,
  };
  db.append('Employees', employeeRow(e));
  return e;
}

/** The latest uploads, newest first. */
export function listUploads(deps: Deps, c: Caller): AttendanceUploadDto[] {
  requireAccess(seesDtr(c.roles));
  const db = deps.db.get();
  const people = loadEmployees(db);
  return db
    .readAll('BiometricUploads')
    .sort((a, b) => b.uploaded_at.localeCompare(a.uploaded_at))
    .slice(0, 50)
    .map((u) => {
      const by = people.get(u.uploaded_by);
      return {
        uploadId: u.upload_id,
        fileName: u.file_name,
        dateFrom: u.date_from,
        dateTo: u.date_to,
        people: Number(u.people) || 0,
        days: Number(u.days) || 0,
        uploadedBy: by ? fullName(by) : '',
        uploadedAt: u.uploaded_at,
      };
    });
}

// ---------------------------------------------------------------- the month's DTR

/** '2026-11' → every date of November 2026. */
export function monthDates(month: string): string[] {
  const [year, mon] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  return dateRange(`${month}-01`, `${month}-${String(last).padStart(2, '0')}`);
}

/** Signed (or approved) leave counts on the DTR; leave still being signed is only shown. */
const COUNTED = new Set(['FOR_FILING', 'APPROVED']);
const SHOWN = new Set(['PENDING', 'FOR_FILING', 'FORWARDED', 'APPROVED']);

function toMarkDto(r: RowOf<'TravelMarks'>, people: Map<string, Employee>): TravelMarkDto {
  const by = people.get(r.created_by);
  return {
    markId: r.mark_id,
    kind: r.kind as TravelKind,
    number: r.number,
    dateFrom: r.date_from,
    dateTo: r.date_to,
    part: (r.part || 'WHOLE_DAY') as DayPart,
    purpose: r.purpose,
    createdBy: by ? fullName(by) : '',
    createdAt: r.created_at,
  };
}

/** Everything the DTR needs, read once (the summary reads it for everyone). */
interface DtrData {
  people: Map<string, Employee>;
  divisions: ReturnType<typeof loadDivisions>;
  holidays: Map<string, string>;
  changes: ReturnType<typeof loadScheduleChanges>;
  days: Map<string, RowOf<'AttendanceDays'>>;
  marks: RowOf<'TravelMarks'>[];
  applications: ReturnType<typeof toApplication>[];
}

function loadDtrData(db: Db, month: string): DtrData {
  return {
    people: loadEmployees(db),
    divisions: loadDivisions(db),
    holidays: loadHolidays(db, `${month}-01`),
    changes: loadScheduleChanges(db),
    days: new Map(db.readAll('AttendanceDays').filter((r) => r.date.startsWith(month)).map((r) => [r.day_id, r])),
    marks: db.readAll('TravelMarks').filter((r) => !r.deleted_at),
    applications: db.readAll('Applications').map(toApplication).filter((a) => SHOWN.has(a.status) && a.dates.some((d) => d.startsWith(month))),
  };
}

function buildDtr(data: DtrData, person: Employee, month: string): DtrDto {
  const dates = monthDates(month);
  const first = dates[0] as string;
  const last = dates[dates.length - 1] as string;
  const changes = data.changes.get(person.employeeId) ?? [];
  const marks = data.marks
    .filter((m) => m.employee_id === person.employeeId && m.date_from <= last && m.date_to >= first)
    .sort((a, b) => a.date_from.localeCompare(b.date_from) || a.created_at.localeCompare(b.created_at))
    .map((m) => toMarkDto(m, data.people));

  const leaveByDate = new Map<string, { leave: Omit<DtrLeave, 'part'>; half: boolean }[]>();
  for (const a of data.applications) {
    if (a.applicantId !== person.employeeId) continue;
    const half = new Set(normalizeDates(a.details.halfDays ?? []));
    const label = a.leaveType === 'OTHERS' && a.leaveTypeOther ? a.leaveTypeOther : leaveType(a.leaveType).label;
    for (const date of normalizeDates(a.dates)) {
      if (!date.startsWith(month)) continue;
      const list = leaveByDate.get(date) ?? [];
      list.push({ leave: { applicationId: a.applicationId, code: a.leaveType, label, approved: COUNTED.has(a.status) }, half: half.has(date) });
      leaveByDate.set(date, list);
    }
  }

  const days: DtrDayDto[] = dates.map((date) => {
    const schedule = scheduleOn(person.workSchedule, changes, date);
    const row = data.days.get(dayId(person.employeeId, date));
    const punch = row ? punchesOf(row) : null;
    const onDay = marks.filter((m) => m.dateFrom <= date && date <= m.dateTo);
    const leave: DtrLeave[] = (leaveByDate.get(date) ?? []).map((l) => (l.half ? { ...l.leave, part: halfDayLeavePart(punch) } : { ...l.leave, part: 'WHOLE_DAY' }));
    const approved = leave.filter((l) => l.approved);
    const leaveAm = approved.some((l) => l.part !== 'PM');
    const leavePm = approved.some((l) => l.part !== 'AM');
    const travelAm = onDay.some((m) => m.part !== 'PM');
    const travelPm = onDay.some((m) => m.part !== 'AM');
    const excused = {
      am: leaveAm || travelAm,
      pm: leavePm || travelPm,
      // Whole-day leave reads "On leave"; travel only when no leave covers the day.
      by: leaveAm && leavePm ? ('LEAVE' as const) : travelAm && travelPm ? ('TRAVEL' as const) : ('LEAVE' as const),
    };
    const result = dtrDay(punch, schedule, isWorkday(person.workSchedule, changes, date), data.holidays.has(date), excused);
    const corrector = row?.corrected_by ? data.people.get(row.corrected_by) : undefined;
    const fields = new Set((row?.corrected_fields ?? '').split(',').map((s) => s.trim()));
    return {
      date,
      weekday: weekday(date),
      schedule,
      holidayName: data.holidays.get(date) ?? '',
      amIn: row?.am_in ?? '',
      amOut: row?.am_out ?? '',
      pmIn: row?.pm_in ?? '',
      pmOut: row?.pm_out ?? '',
      ...result,
      marks: onDay.map((m) => ({ kind: m.kind, number: m.number, part: m.part })),
      leave,
      correction: row?.corrected_by ? { by: corrector ? fullName(corrector) : 'HR', reason: row.correction_reason } : null,
      correctedTimes: PUNCH_FIELDS.filter((f) => fields.has(f)),
    };
  });

  const sum = (pick: (d: DtrDayDto) => number) => days.reduce((n, d) => n + pick(d), 0);
  return {
    employeeId: person.employeeId,
    name: fullName(person),
    position: person.position,
    divisionName: data.divisions.get(person.divisionId)?.name ?? '',
    divisionCode: data.divisions.get(person.divisionId)?.code ?? '',
    month,
    days,
    totals: {
      lateMinutes: sum((d) => d.lateMinutes),
      undertimeMinutes: sum((d) => d.undertimeMinutes),
      absentDays: sum((d) => (d.status === 'ABSENT' ? 1 : d.status === 'HALF_ABSENT' ? 0.5 : 0)),
      lateDays: sum((d) => (d.late ? 1 : 0)),
      missingPunchDays: sum((d) => (d.status === 'INCOMPLETE' ? 1 : 0)),
      leaveDays: sum((d) => (d.status === 'LEAVE' ? 1 : d.leave.some((l) => l.approved && l.part !== 'WHOLE_DAY') ? 0.5 : 0)),
    },
    employmentType: person.employmentType,
    notLinked: person.biometricId === '',
    marks,
  };
}

/** Whose DTR the caller may see (or, with `write`, change): their own, or anyone's for the DTR officer (the viewer only looks). */
function personFor(db: Db, c: Caller, employeeId: string | undefined, write = false): Employee {
  const id = employeeId ?? c.employee.employeeId;
  if (id !== c.employee.employeeId && !(write ? isDtrOfficer(c.roles) : seesDtr(c.roles))) throw new AppError('FORBIDDEN', 'You can only see your own DTR.');
  const row = db.findOne('Employees', 'employee_id', id);
  if (!row) throw new AppError('NOT_FOUND', 'Employee not found.');
  return toEmployee(row);
}

export function monthDtr(deps: Deps, c: Caller, employeeId: string | undefined, month: string): DtrDto {
  const db = deps.db.get();
  const person = personFor(db, c, employeeId);
  return buildDtr(loadDtrData(db, month), person, month);
}

/** The printable CS Form 48 for a month, verified by the Regional Director. */
/** CS Form 48: the whole month for regular staff, the chosen quincena (default 1-15) for everyone else. */
export function dtrFormHtml(deps: Deps, c: Caller, employeeId: string | undefined, month: string, half?: DtrHalf): { html: string; fileName: string } {
  const db = deps.db.get();
  const person = personFor(db, c, employeeId);
  const data = loadDtrData(db, month);
  const dtr = buildDtr(data, person, month);
  const rd = [...data.people.values()].filter((e) => e.isActive && e.roles.includes('REGIONAL_DIRECTOR')).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  const name = dtr.name.replace(/[^A-Za-z0-9 .-]/g, '').trim();
  const period = printsByQuincena(person.employmentType) ? (half ?? 'FIRST') : undefined;
  const label = period ? ` ${halfLabel(month, period)}` : '';
  return { html: renderDtr({ dtr, inCharge: rd ? fullName(rd) : '', half: period }), fileName: `DTR ${month}${label} ${name}.pdf` };
}

// ---------------------------------------------------------------- Travel Orders and Locator Slips

type MarkInput = Omit<SaveTravelMarkInput, 'part'> & { part: NonNullable<SaveTravelMarkInput['part']> };

/** Staff add their own; HR and the administrator can add for anyone. Returns the month's DTR. */
export function addTravelMark(deps: Deps, c: Caller, input: MarkInput): TravelMarkDto {
  return deps.lock.run(() => {
    const db = deps.db.get();
    const person = personFor(db, c, input.employeeId, true);
    const twin = db
      .readAll('TravelMarks')
      .find((r) => !r.deleted_at && r.employee_id === person.employeeId && r.kind === input.kind && r.number.trim().toLowerCase() === input.number.trim().toLowerCase() && r.date_from === input.dateFrom && r.date_to === input.dateTo && r.part === input.part);
    if (twin) throw new AppError('CONFLICT', `${input.kind === 'TRAVEL_ORDER' ? 'Travel Order' : 'Locator Slip'} ${input.number} is already on these dates.`);
    const markId = deps.uuid();
    const row: RowOf<'TravelMarks'> = {
      mark_id: markId,
      employee_id: person.employeeId,
      kind: input.kind,
      number: input.number,
      date_from: input.dateFrom,
      date_to: input.dateTo,
      part: input.part,
      purpose: input.purpose ?? '',
      created_by: c.employee.employeeId,
      created_at: nowIso(deps),
      deleted_at: '',
    };
    db.append('TravelMarks', row);
    audit(deps, c.employee.employeeId, c.email, 'ADD_TRAVEL_MARK', markId, { employeeId: person.employeeId, kind: input.kind, number: input.number, dateFrom: input.dateFrom, dateTo: input.dateTo, part: input.part });
    return toMarkDto(row, loadEmployees(db));
  });
}

/** The person's own mark, or anyone's for HR and the administrator. Kept with deleted_at for the audit trail. */
export function removeTravelMark(deps: Deps, c: Caller, markId: string): { ok: true } {
  return deps.lock.run(() => {
    const db = deps.db.get();
    const row = db.findOne('TravelMarks', 'mark_id', markId);
    if (!row || row.deleted_at || (row.employee_id !== c.employee.employeeId && !isDtrOfficer(c.roles))) {
      throw new AppError('NOT_FOUND', 'That Travel Order or Locator Slip is not there.');
    }
    db.replace('TravelMarks', markId, { ...row, deleted_at: nowIso(deps) });
    audit(deps, c.employee.employeeId, c.email, 'REMOVE_TRAVEL_MARK', markId, { employeeId: row.employee_id, number: row.number });
    return { ok: true as const };
  });
}

// ---------------------------------------------------------------- HR tools

/** HR types a day's times by hand (a missed punch, from the logbook) with a reason. Uploads then keep it. */
export function correctDay(deps: Deps, c: Caller, input: CorrectDayInput): { ok: true } {
  requireAccess(isDtrOfficer(c.roles));
  return deps.lock.run(() => {
    const db = deps.db.get();
    if (!db.findOne('Employees', 'employee_id', input.employeeId)) throw new AppError('NOT_FOUND', 'Employee not found.');
    if (input.date > manilaDate(deps.nowMs())) throw new AppError('VALIDATION', 'That day has not come yet.');
    const badTimes = dayTimesProblem(input);
    if (badTimes) throw new AppError('VALIDATION', badTimes);
    const id = dayId(input.employeeId, input.date);
    const before = db.findOne('AttendanceDays', 'day_id', id);
    const fields: Record<PunchField, keyof RowOf<'AttendanceDays'>> = { amIn: 'am_in', amOut: 'am_out', pmIn: 'pm_in', pmOut: 'pm_out' };
    // A time counts as altered once HR changes it from what the device gave; it stays altered after.
    const earlier = new Set((before?.corrected_fields ?? '').split(',').map((s) => s.trim()));
    const corrected = PUNCH_FIELDS.filter((f) => earlier.has(f) || input[f] !== (before?.[fields[f]] ?? ''));
    const at = nowIso(deps);
    const row: RowOf<'AttendanceDays'> = {
      day_id: id,
      employee_id: input.employeeId,
      date: input.date,
      am_in: input.amIn,
      am_out: input.amOut,
      pm_in: input.pmIn,
      pm_out: input.pmOut,
      upload_id: before?.upload_id ?? '',
      corrected_by: c.employee.employeeId,
      correction_reason: input.reason,
      corrected_at: at,
      corrected_fields: corrected.join(','),
      updated_at: at,
    };
    if (before) db.replace('AttendanceDays', id, row);
    else db.append('AttendanceDays', row);
    audit(deps, c.employee.employeeId, c.email, 'CORRECT_PUNCHES', input.employeeId, {
      date: input.date,
      reason: input.reason,
      before: before ? { amIn: before.am_in, amOut: before.am_out, pmIn: before.pm_in, pmOut: before.pm_out } : null,
      after: { amIn: input.amIn, amOut: input.amOut, pmIn: input.pmIn, pmOut: input.pmOut },
    });
    return { ok: true as const };
  });
}

export const FROM_DTR = 'From DTR';

function summaryRows(db: Db, month: string): AttendanceSummaryRow[] {
  const data = loadDtrData(db, month);
  const sentBy = new Map(
    db
      .readAll('Tardiness')
      .filter((t) => !t.deleted_at && t.month === month && t.remarks.startsWith(FROM_DTR))
      .map((t) => [t.employee_id, Number(t.minutes) || 0]),
  );
  return [...data.people.values()]
    .filter((p) => p.isActive)
    .sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName))
    .map((p) => {
      const dtr = buildDtr(data, p, month);
      return {
        employeeId: p.employeeId,
        name: `${p.lastName}, ${p.firstName}`,
        divisionName: dtr.divisionName,
        divisionCode: dtr.divisionCode,
        employmentType: p.employmentType,
        linked: !dtr.notLinked,
        lateMinutes: dtr.totals.lateMinutes,
        undertimeMinutes: dtr.totals.undertimeMinutes,
        lateDays: dtr.totals.lateDays,
        absentDays: dtr.totals.absentDays,
        missingPunchDays: dtr.totals.missingPunchDays,
        leaveDays: dtr.totals.leaveDays,
        sentMinutes: sentBy.get(p.employeeId) ?? null,
      };
    });
}

/** Every active person's month, in name order. */
export function attendanceSummary(deps: Deps, c: Caller, month: string): AttendanceSummaryRow[] {
  requireAccess(seesDtr(c.roles));
  return summaryRows(deps.db.get(), month);
}

/**
 * Records each regular person's late + undertime for the month in Tardiness (deducted from VL), as one
 * "From DTR" row. Sending the same month again replaces that row. COS staff have no VL and are skipped,
 * as are people not linked to the device.
 */
export function sendDtrTardiness(deps: Deps, c: Caller, month: string): SendTardinessResult {
  requireAccess(isDtrOfficer(c.roles));
  if (month > manilaDate(deps.nowMs()).slice(0, 7)) throw new AppError('VALIDATION', 'That month has not come yet.', { fields: { month: 'Choose this month or an earlier one' } });
  return deps.lock.run(() => {
    const db = deps.db.get();
    const rows = summaryRows(db, month);
    const at = nowIso(deps);
    for (const t of db.readAll('Tardiness')) {
      if (!t.deleted_at && t.month === month && t.remarks.startsWith(FROM_DTR)) db.replace('Tardiness', t.entry_id, { ...t, deleted_at: at });
    }
    let sent = 0;
    for (const row of rows) {
      const minutes = row.lateMinutes + row.undertimeMinutes;
      if (row.employmentType === 'COS' || !row.linked || minutes === 0) continue;
      db.append('Tardiness', {
        entry_id: deps.uuid(),
        employee_id: row.employeeId,
        month,
        minutes: String(minutes),
        remarks: `${FROM_DTR}: late ${row.lateMinutes} min, undertime ${row.undertimeMinutes} min`,
        created_by: c.employee.employeeId,
        created_at: at,
        deleted_at: '',
      });
      sent += 1;
    }
    audit(deps, c.employee.employeeId, c.email, 'SEND_DTR_TARDINESS', month, { month, people: sent });
    return { sent, skipped: rows.length - sent };
  });
}

/** True if the person was late that day by the DTR (office rule: no COC or overtime then). */
export function wasLate(db: Db, employeeId: string, date: string): boolean {
  const row = db.findOne('Employees', 'employee_id', employeeId);
  if (!row) return false;
  const dtr = buildDtr(loadDtrData(db, date.slice(0, 7)), toEmployee(row), date.slice(0, 7));
  return dtr.days.find((d) => d.date === date)?.late ?? false;
}
