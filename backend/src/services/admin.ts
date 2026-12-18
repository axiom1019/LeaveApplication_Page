import type { DivisionDto, EmployeeDto, OfficeHoursDto, OicDto, SettingsDto, WeekScheduleRow } from '@shared/api';
import type { PersonSchedule, Role, WorkSchedule } from '@shared/constants';
import { scheduleOn } from '@shared/schedule';
import { allHolidays, yearlyHolidays, type HolidayItem } from '@shared/holidays';
import { manilaDate } from '@shared/dates';
import type { RemoveEmployeeInput, SaveEmployeeInput, SaveMyProfileInput, SettingsInput } from '@shared/schemas';
import type { Deps } from '../platform/types';
import { audit } from './audit';
import { requireAccess, requireRole, type Caller } from './auth';
import { hasOfficeRole, isLeaveOfficer, isScheduleOfficer, seesPrivateDetails, seesSchedules, isViewer } from '@shared/access';
import { AppError } from './errors';
import {
  divisionRow,
  employeeDto,
  employeeRow,
  fullName,
  loadDivisions,
  loadEmployees,
  readSettings,
  toEmployee,
  toOic,
  writeSettings,
  type Division,
  type Employee,
  loadScheduleChanges,
  holidayRows,
  loadOfficeMemos,
} from './model';

const now = (deps: Deps) => new Date(deps.nowMs()).toISOString();

// ---------------------------------------------------------------- employees (HR registers users)

/** Everyone with an office role (person pickers, People); emails and salaries only for those who handle them. */
export function listEmployees(deps: Deps, c: Caller): EmployeeDto[] {
  requireAccess(hasOfficeRole(c.roles) || c.roles.has('SUPERVISING_AO'));
  const db = deps.db.get();
  const divisions = loadDivisions(db);
  const hide = !seesPrivateDetails(c.roles);
  return [...loadEmployees(db).values()]
    .map((e) => employeeDto(e, divisions))
    .map((e) => (hide ? { ...e, email: '', salary: '' } : e))
    .sort((a, b) => a.lastName.localeCompare(b.lastName));
}

/** Short list for signatories and HR pickers (name + id), visible to HR, admin and the RD. */
export function saveEmployee(deps: Deps, c: Caller, input: SaveEmployeeInput): EmployeeDto {
  // People and roles are the system administrator's alone (Ace, 2026-12-18); nobody grants ADMIN here.
  requireRole(c, 'ADMIN');
  return deps.lock.run(() => {
    const db = deps.db.get();
    const divisions = loadDivisions(db);
    if (!divisions.has(input.divisionId)) throw new AppError('VALIDATION', 'Choose a division.', { fields: { divisionId: 'Choose a division' } });
    const all = db.readAll('Employees').map(toEmployee);
    const email = input.email.toLowerCase();
    const dupe = all.find((e) => e.email === email && e.employeeId !== input.employeeId);
    if (dupe) {
      const where = dupe.removedAt ? ' (a removed account: tick "Show removed" on People and restore it)' : '';
      throw new AppError('CONFLICT', `${email} is already registered to ${fullName(dupe)}${where}.`, { fields: { email: 'Already registered' } });
    }

    const prev = input.employeeId ? all.find((e) => e.employeeId === input.employeeId) : undefined;
    if (input.employeeId && !prev) throw new AppError('NOT_FOUND', 'Employee not found.');
    if (prev && input.version !== undefined && prev.version !== input.version) throw new AppError('STALE_VERSION', 'Someone else changed this record. Reload and try again.');
    if (prev && prev.employeeId === c.employee.employeeId && prev.isActive && !input.isActive) throw new AppError('VALIDATION', 'You cannot deactivate your own account.');

    // The administrator role is not given or removed here: setup gives it to the owner account and
    // the addresses in admins.local.json. Whoever has it keeps it.
    const roles: Role[] = [...new Set(input.roles.filter((r) => r !== 'ADMIN'))];
    if (prev?.roles.includes('ADMIN')) roles.push('ADMIN');

    const e: Employee = {
      employeeId: prev?.employeeId ?? deps.uuid(),
      email,
      lastName: input.lastName,
      firstName: input.firstName,
      middleName: input.middleName ?? '',
      divisionId: input.divisionId,
      position: input.position,
      salary: input.salary ?? '',
      employmentType: input.employmentType,
      soloParent: input.employmentType === 'COS' ? false : !!input.soloParent,
      workSchedule: input.workSchedule ?? prev?.workSchedule ?? 'STANDARD',
      biometricId: prev?.biometricId ?? '',
      roles,
      signatureFileId: prev?.signatureFileId ?? '',
      // A removed account stays off until it is restored.
      isActive: prev?.removedAt ? false : input.isActive,
      removedAt: prev?.removedAt ?? '',
      removedBy: prev?.removedBy ?? '',
      createdAt: prev?.createdAt ?? now(deps),
      updatedAt: now(deps),
      version: (prev?.version ?? 0) + 1,
    };
    if (prev) db.replace('Employees', e.employeeId, employeeRow(e));
    else db.append('Employees', employeeRow(e));
    audit(deps, c.employee.employeeId, c.email, prev ? 'UPDATE_EMPLOYEE' : 'REGISTER_EMPLOYEE', e.employeeId, {
      email: e.email,
      roles: e.roles,
      isActive: e.isActive,
      soloParent: e.soloParent,
      workSchedule: e.workSchedule,
      before: prev ? { email: prev.email, roles: prev.roles, isActive: prev.isActive, soloParent: prev.soloParent, workSchedule: prev.workSchedule } : null,
    });
    return employeeDto(e, divisions);
  });
}

/**
 * Remove an account (soft delete), e.g. a duplicate or someone who left. The row stays, so their
 * applications, credits, DTR and the audit trail keep their name; the account is switched off, can't
 * sign in, and is hidden from People and every picker. restore: true brings it back as active.
 */
export function removeEmployee(deps: Deps, c: Caller, input: RemoveEmployeeInput): EmployeeDto {
  requireRole(c, 'ADMIN');
  return deps.lock.run(() => {
    const db = deps.db.get();
    const row = db.findOne('Employees', 'employee_id', input.employeeId);
    if (!row) throw new AppError('NOT_FOUND', 'Employee not found.');
    const prev = toEmployee(row);
    const divisions = loadDivisions(db);
    if (input.restore) {
      if (!prev.removedAt) return employeeDto(prev, divisions);
    } else {
      if (prev.removedAt) return employeeDto(prev, divisions);
      if (prev.employeeId === c.employee.employeeId) throw new AppError('VALIDATION', 'You cannot remove your own account.');
      if (prev.roles.includes('ADMIN')) throw new AppError('VALIDATION', 'The system administrator account cannot be removed.');
      const chiefOf = [...divisions.values()].find((d) => d.isActive && d.chiefEmployeeId === prev.employeeId);
      if (chiefOf) throw new AppError('VALIDATION', `${fullName(prev)} is the chief of ${chiefOf.name}. Choose another chief under Setup first.`);
    }
    const e: Employee = {
      ...prev,
      isActive: !!input.restore,
      removedAt: input.restore ? '' : now(deps),
      removedBy: input.restore ? '' : c.employee.employeeId,
      updatedAt: now(deps),
      version: prev.version + 1,
    };
    db.replace('Employees', e.employeeId, employeeRow(e));
    audit(deps, c.employee.employeeId, c.email, input.restore ? 'RESTORE_EMPLOYEE' : 'REMOVE_EMPLOYEE', e.employeeId, { email: e.email, name: fullName(e) });
    return employeeDto(e, divisions);
  });
}

/** Staff correct their own name, position and salary, when the administrator allows it (Settings). */
export function saveMyProfile(deps: Deps, c: Caller, input: SaveMyProfileInput): EmployeeDto {
  return deps.lock.run(() => {
    const db = deps.db.get();
    if (!readSettings(db).profileSelfEdit) throw new AppError('FORBIDDEN', 'Editing your own profile is switched off. Ask HR to correct your record.');
    const row = db.findOne('Employees', 'employee_id', c.employee.employeeId);
    if (!row) throw new AppError('NOT_FOUND', 'Employee not found.');
    const prev = toEmployee(row);
    if (prev.version !== input.version) throw new AppError('STALE_VERSION', 'Your record was changed in the meantime. Reload and try again.');
    const e: Employee = {
      ...prev,
      lastName: input.lastName,
      firstName: input.firstName,
      middleName: input.middleName ?? '',
      position: input.position,
      salary: input.salary ?? '',
      updatedAt: now(deps),
      version: prev.version + 1,
    };
    db.replace('Employees', e.employeeId, employeeRow(e));
    const pick = (x: Employee) => ({ lastName: x.lastName, firstName: x.firstName, middleName: x.middleName, position: x.position, salary: x.salary });
    audit(deps, c.employee.employeeId, c.email, 'UPDATE_OWN_PROFILE', e.employeeId, { before: pick(prev), after: pick(e) });
    return employeeDto(e, loadDivisions(db));
  });
}

// ---------------------------------------------------------------- divisions

function divisionDto(d: Division, employees: Map<string, Employee>): DivisionDto {
  const chief = employees.get(d.chiefEmployeeId);
  return { ...d, chiefName: chief ? fullName(chief) : '' };
}

export function listDivisions(deps: Deps): DivisionDto[] {
  const db = deps.db.get();
  const employees = loadEmployees(db);
  return [...loadDivisions(db).values()].map((d) => divisionDto(d, employees)).sort((a, b) => a.name.localeCompare(b.name));
}

export function saveDivision(deps: Deps, c: Caller, input: { divisionId?: string; name: string; code: string; chiefEmployeeId?: string; noChief?: boolean; isActive: boolean }): DivisionDto {
  requireRole(c, 'ADMIN');
  return deps.lock.run(() => {
    const db = deps.db.get();
    const employees = loadEmployees(db);
    const divisions = loadDivisions(db);
    if (input.chiefEmployeeId && !employees.get(input.chiefEmployeeId)?.isActive) throw new AppError('VALIDATION', 'Choose an active employee as chief.');
    const prev = input.divisionId ? divisions.get(input.divisionId) : undefined;
    if (input.divisionId && !prev) throw new AppError('NOT_FOUND', 'Division not found.');
    const d: Division = {
      divisionId: prev?.divisionId ?? deps.uuid(),
      code: input.code,
      name: input.name,
      chiefEmployeeId: input.noChief ? '' : (input.chiefEmployeeId ?? ''),
      noChief: !!input.noChief,
      isActive: input.isActive,
    };
    if (prev) db.replace('Divisions', d.divisionId, divisionRow(d));
    else db.append('Divisions', divisionRow(d));
    audit(deps, c.employee.employeeId, c.email, prev ? 'UPDATE_DIVISION' : 'CREATE_DIVISION', d.divisionId, { ...d, before: prev ?? null });
    return divisionDto(d, employees);
  });
}

// ---------------------------------------------------------------- holidays

/** Every holiday (yearly ones included, and yearly ones HR turned off for a year), oldest first. */
export function listHolidays(deps: Deps): HolidayItem[] {
  return allHolidays(holidayRows(deps.db.get()), manilaDate(deps.nowMs()));
}

/** Adds a holiday, renames one, or turns a yearly holiday back on for that date. */
export function saveHoliday(deps: Deps, c: Caller, date: string, name: string) {
  requireAccess(isScheduleOfficer(c.roles));
  deps.lock.run(() => {
    const db = deps.db.get();
    const row = { date, name, removed: '' };
    if (db.findOne('Holidays', 'date', date)) db.replace('Holidays', date, row);
    else db.append('Holidays', row);
    audit(deps, c.employee.employeeId, c.email, 'SAVE_HOLIDAY', date, { name });
  });
  return listHolidays(deps);
}

/**
 * Removes a holiday. A yearly holiday cannot be deleted for good: it is turned off for that one year
 * (e.g. moved by proclamation). Calling it again on a turned-off yearly holiday turns it back on.
 */
export function deleteHoliday(deps: Deps, c: Caller, date: string) {
  requireAccess(isScheduleOfficer(c.roles));
  deps.lock.run(() => {
    const db = deps.db.get();
    const yearly = yearlyHolidays(Number(date.slice(0, 4))).find((h) => h.date === date);
    const row = db.findOne('Holidays', 'date', date);
    if (!yearly) {
      db.deleteRows('Holidays', (r) => r.date === date);
      audit(deps, c.employee.employeeId, c.email, 'DELETE_HOLIDAY', date, {});
    } else if (row && row.removed === '1') {
      db.deleteRows('Holidays', (r) => r.date === date);
      audit(deps, c.employee.employeeId, c.email, 'RESTORE_HOLIDAY', date, { name: yearly.name });
    } else {
      const off = { date, name: yearly.name, removed: '1' };
      if (row) db.replace('Holidays', date, off);
      else db.append('Holidays', off);
      audit(deps, c.employee.employeeId, c.email, 'TURN_OFF_HOLIDAY', date, { name: yearly.name });
    }
  });
  return listHolidays(deps);
}

// ---------------------------------------------------------------- OIC Regional Director

const canManageOic = (c: Caller) => c.roles.has('REGIONAL_DIRECTOR') || c.roles.has('ADMIN');

export function listOic(deps: Deps, c: Caller): OicDto[] {
  if (!canManageOic(c) && !isLeaveOfficer(c.roles) && !isViewer(c.roles)) throw new AppError('FORBIDDEN', 'You do not have access to this.');
  const db = deps.db.get();
  const employees = loadEmployees(db);
  return db
    .readAll('OicAssignments')
    .map(toOic)
    .filter((o) => !o.deletedAt)
    .map((o) => {
      const e = employees.get(o.employeeId);
      const by = employees.get(o.createdBy);
      return { assignmentId: o.assignmentId, employeeId: o.employeeId, employeeName: e ? fullName(e) : '(unknown)', startDate: o.startDate, endDate: o.endDate, remarks: o.remarks, createdBy: by ? fullName(by) : '' };
    })
    .sort((a, b) => b.startDate.localeCompare(a.startDate));
}

export function saveOic(deps: Deps, c: Caller, input: { employeeId: string; startDate: string; endDate: string; remarks?: string }): OicDto[] {
  if (!canManageOic(c)) throw new AppError('FORBIDDEN', 'Only the Regional Director or the system administrator can name an OIC.');
  deps.lock.run(() => {
    const db = deps.db.get();
    const e = db.findOne('Employees', 'employee_id', input.employeeId);
    if (!e || !toEmployee(e).isActive) throw new AppError('VALIDATION', 'Choose an active employee.');
    const overlap = db
      .readAll('OicAssignments')
      .map(toOic)
      .find((o) => !o.deletedAt && o.startDate <= input.endDate && input.startDate <= o.endDate);
    if (overlap) throw new AppError('CONFLICT', `Another OIC is already assigned from ${overlap.startDate} to ${overlap.endDate}.`);
    const id = deps.uuid();
    db.append('OicAssignments', {
      assignment_id: id,
      employee_id: input.employeeId,
      start_date: input.startDate,
      end_date: input.endDate,
      remarks: input.remarks ?? '',
      created_by: c.employee.employeeId,
      created_at: now(deps),
      deleted_at: '',
    });
    audit(deps, c.employee.employeeId, c.email, 'ASSIGN_OIC', id, input);
  });
  return listOic(deps, c);
}

export function deleteOic(deps: Deps, c: Caller, assignmentId: string): OicDto[] {
  if (!canManageOic(c)) throw new AppError('FORBIDDEN', 'Only the Regional Director or the system administrator can change OIC assignments.');
  deps.lock.run(() => {
    const db = deps.db.get();
    const row = db.findOne('OicAssignments', 'assignment_id', assignmentId);
    if (!row) throw new AppError('NOT_FOUND', 'Assignment not found.');
    db.replace('OicAssignments', assignmentId, { ...row, deleted_at: now(deps) });
    audit(deps, c.employee.employeeId, c.email, 'REMOVE_OIC', assignmentId, {});
  });
  return listOic(deps, c);
}

// ---------------------------------------------------------------- settings

export function getSettings(deps: Deps, c: Caller): SettingsDto {
  requireRole(c, 'ADMIN', 'VIEWER');
  return readSettings(deps.db.get());
}

export function saveSettings(deps: Deps, c: Caller, input: SettingsInput): SettingsDto {
  requireRole(c, 'ADMIN');
  return deps.lock.run(() => {
    const db = deps.db.get();
    const before = readSettings(db);
    writeSettings(deps, db, input, c.employee.employeeId);
    audit(deps, c.employee.employeeId, c.email, 'SAVE_SETTINGS', 'settings', { before, after: input });
    return readSettings(db);
  });
}

// ---------------------------------------------------------------- specimen signature

const SIGNERS = ['DIVISION_CHIEF', 'SUPERVISING_AO', 'CAO', 'REGIONAL_DIRECTOR'] as const;

/** Anyone uploads their own e-signature (specimen signature). */
export function uploadSignature(deps: Deps, c: Caller, pngBase64: string): { ok: true } {
  // Everyone may keep an e-signature: it prints as the applicant's signature on their own forms,
  // and signatories also use it when they e-sign.
  const db = deps.db.get();
  const fileId = deps.files.save('signature', `signature-${c.employee.employeeId}.png`, pngBase64, 'image/png');
  deps.lock.run(() => {
    const row = db.findOne('Employees', 'employee_id', c.employee.employeeId);
    if (!row) throw new AppError('NOT_FOUND', 'Employee not found.');
    const e = toEmployee(row);
    const old = e.signatureFileId;
    e.signatureFileId = fileId;
    e.updatedAt = now(deps);
    e.version++;
    db.replace('Employees', e.employeeId, employeeRow(e));
    if (old) {
      try {
        deps.files.trash(old);
      } catch {
        /* the old image stays in the private folder */
      }
    }
    audit(deps, c.employee.employeeId, c.email, 'UPLOAD_SIGNATURE', e.employeeId, {});
  });
  return { ok: true };
}

export function mySignature(deps: Deps, c: Caller): { pngBase64: string | null } {
  return { pngBase64: c.employee.signatureFileId ? deps.files.readBase64(c.employee.signatureFileId) : null };
}

/** Anyone who can sign something (used for the "My signature" menu and the HR paper-signature picker). */
export function isSignatory(deps: Deps, c: Caller): boolean {
  if (SIGNERS.some((r) => c.roles.has(r))) return true;
  const db = deps.db.get();
  return (
    [...loadDivisions(db).values()].some((d) => d.chiefEmployeeId === c.employee.employeeId) ||
    db.readAll('OicAssignments').some((r) => r.employee_id === c.employee.employeeId && !r.deleted_at)
  );
}

// ---------------------------------------------------------------- weekly work schedules

/** Everyone's schedule for the week starting `week` (a Monday). */
export function weekSchedules(deps: Deps, c: Caller, week: string): WeekScheduleRow[] {
  requireAccess(seesSchedules(c.roles));
  const db = deps.db.get();
  const divisions = loadDivisions(db);
  const changes = loadScheduleChanges(db, undefined, false);
  return [...loadEmployees(db).values()]
    .filter((e) => e.isActive)
    .map((e) => {
      const list = changes.get(e.employeeId) ?? [];
      return {
        employeeId: e.employeeId,
        employeeName: fullName(e),
        divisionName: divisions.get(e.divisionId)?.name ?? '',
        divisionCode: divisions.get(e.divisionId)?.code ?? '',
        usual: e.workSchedule,
        schedule: scheduleOn(e.workSchedule, list, week) as PersonSchedule,
        setThisWeek: list.some((x) => x.from === week),
      };
    })
    .sort((a, b) => a.divisionName.localeCompare(b.divisionName) || a.employeeName.localeCompare(b.employeeName));
}

/**
 * Sets schedules from the week starting `week`; each stays until another change. A change set
 * again for the same week replaces the earlier one.
 */
export function saveWeekSchedules(deps: Deps, c: Caller, input: { week: string; changes: { employeeId: string; schedule: WorkSchedule }[] }): WeekScheduleRow[] {
  requireAccess(isScheduleOfficer(c.roles));
  deps.lock.run(() => {
    const db = deps.db.get();
    const employees = loadEmployees(db);
    const all = loadScheduleChanges(db, undefined, false);
    const at = new Date(deps.nowMs()).toISOString();
    for (const ch of input.changes) {
      const e = employees.get(ch.employeeId);
      if (!e) throw new AppError('NOT_FOUND', 'Employee not found.');
      if (scheduleOn(e.workSchedule, all.get(e.employeeId) ?? [], input.week) === ch.schedule) continue;
      for (const r of db.readAll('ScheduleChanges')) {
        if (r.employee_id === ch.employeeId && r.effective_from === input.week && !r.deleted_at) db.replace('ScheduleChanges', r.entry_id, { ...r, deleted_at: at });
      }
      const entryId = deps.uuid();
      db.append('ScheduleChanges', { entry_id: entryId, employee_id: ch.employeeId, effective_from: input.week, schedule: ch.schedule, created_by: c.employee.employeeId, created_at: at, deleted_at: '' });
      audit(deps, c.employee.employeeId, c.email, 'SET_SCHEDULE', ch.employeeId, { week: input.week, schedule: ch.schedule });
    }
  });
  return weekSchedules(deps, c, input.week);
}

// ---------------------------------------------------------------- office hours memos

/** Central Office memos setting 8:00 AM to 5:00 PM for everyone on some dates (HR, administrator). */
export function listOfficeHours(deps: Deps, c: Caller): OfficeHoursDto[] {
  requireAccess(seesSchedules(c.roles));
  return loadOfficeMemos(deps.db.get()).map(({ entryId, dateFrom, dateTo, memo, createdAt }) => ({ entryId, dateFrom, dateTo, memo, createdAt }));
}

export function saveOfficeHours(deps: Deps, c: Caller, input: { dateFrom: string; dateTo: string; memo: string }): OfficeHoursDto[] {
  requireAccess(isScheduleOfficer(c.roles));
  deps.lock.run(() => {
    const db = deps.db.get();
    const overlap = loadOfficeMemos(db).find((m) => m.dateFrom <= input.dateTo && m.dateTo >= input.dateFrom);
    if (overlap) throw new AppError('CONFLICT', `These dates overlap the memo "${overlap.memo}" (${overlap.dateFrom} to ${overlap.dateTo}). Remove it first.`);
    const entryId = deps.uuid();
    db.append('OfficeHours', {
      entry_id: entryId,
      date_from: input.dateFrom,
      date_to: input.dateTo,
      schedule: 'MEMO_8_TO_5',
      memo: input.memo,
      created_by: c.employee.employeeId,
      created_at: now(deps),
      deleted_at: '',
    });
    audit(deps, c.employee.employeeId, c.email, 'ADD_OFFICE_HOURS', entryId, input);
  });
  return listOfficeHours(deps, c);
}

export function removeOfficeHours(deps: Deps, c: Caller, entryId: string): OfficeHoursDto[] {
  requireAccess(isScheduleOfficer(c.roles));
  deps.lock.run(() => {
    const db = deps.db.get();
    const row = db.findOne('OfficeHours', 'entry_id', entryId);
    if (!row || row.deleted_at) throw new AppError('NOT_FOUND', 'Memo not found.');
    db.replace('OfficeHours', entryId, { ...row, deleted_at: now(deps) });
    audit(deps, c.employee.employeeId, c.email, 'REMOVE_OFFICE_HOURS', entryId, { dateFrom: row.date_from, dateTo: row.date_to, memo: row.memo });
  });
  return listOfficeHours(deps, c);
}
