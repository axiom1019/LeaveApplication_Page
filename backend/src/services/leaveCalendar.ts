/*
 * HR leave calendar: who is on leave on each working day of a month, and which leave, like the
 * office's "Monitoring of Leave of Absence" sheet (staff by division, a column per day). Filled in
 * from the applications: approved leave, and leave still being signed or waiting for HR filing.
 * Cancelled and disapproved leave is left out.
 */
import type { LeaveCalendarDto } from '@shared/api';
import { STATUS_LABELS } from '@shared/constants';
import { formatInclusiveDates, normalizeDates, weekday } from '@shared/dates';
import { leaveType } from '@shared/leaveTypes';
import { leaveDays } from '@shared/schedule';
import type { Deps } from '../platform/types';
import { loadCtx } from './applications';
import { requireAccess, type Caller } from './auth';
import { seesLeave } from '@shared/access';
import { loadScheduleChanges, toApplication, type Employee, loadHolidays } from './model';

const SHOWN = new Set(['PENDING', 'FOR_FILING', 'FORWARDED', 'APPROVED']);

const sheetName = (e: Employee) => `${e.lastName.toUpperCase()}, ${e.firstName}${e.middleName ? ` ${e.middleName.charAt(0)}.` : ''}`;

export function leaveCalendar(deps: Deps, c: Caller, month: string): LeaveCalendarDto {
  // HR and the administrator; the Regional Director may look too (opening an application stays HR's).
  requireAccess(seesLeave(c.roles) || c.roles.has('REGIONAL_DIRECTOR'));
  const ctx = loadCtx(deps);
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const names = loadHolidays(ctx.db, `${month}-01` > ctx.today ? `${month}-01` : ctx.today);
  const days: LeaveCalendarDto['days'] = [];
  for (let d = 1; d <= last; d++) {
    const date = `${month}-${String(d).padStart(2, '0')}`;
    const wd = weekday(date);
    if (wd >= 1 && wd <= 5) days.push({ date, holiday: names.get(date) ?? '' });
  }

  const changes = loadScheduleChanges(ctx.db);
  const perPerson = new Map<string, LeaveCalendarDto['people'][number]['days']>();
  const applications: LeaveCalendarDto['applications'] = {};
  for (const a of ctx.db.readAll('Applications').map(toApplication)) {
    if (!SHOWN.has(a.status) || !a.dates.some((d) => d.startsWith(month))) continue;
    const e = ctx.employees.get(a.applicantId);
    if (!e) continue;
    // The working days of the leave, by the schedule in force each week (a compressed Friday is a day off).
    const half = new Set(normalizeDates(a.details.halfDays ?? []));
    const { workDates } = leaveDays(a.dates, ctx.holidays, e.workSchedule, changes.get(e.employeeId) ?? [], [...half]);
    const inMonth = workDates.filter((d) => d.startsWith(month));
    if (!inMonth.length) continue;
    const list = perPerson.get(e.employeeId) ?? [];
    for (const date of inMonth) list.push({ date, applicationId: a.applicationId, half: half.has(date) });
    perPerson.set(e.employeeId, list);
    applications[a.applicationId] = {
      applicationId: a.applicationId,
      leaveType: a.leaveType,
      leaveTypeLabel: a.leaveType === 'OTHERS' && a.leaveTypeOther ? a.leaveTypeOther : leaveType(a.leaveType).label,
      inclusiveDates: formatInclusiveDates(a.dates),
      workingDays: a.workingDays,
      status: a.status,
      statusLabel: STATUS_LABELS[a.status],
      filedOn: a.filedOn,
    };
  }

  // Divisions in the order they were set up (ORD first), then people by surname, as on the sheet.
  const order = [...ctx.divisions.keys()];
  const people = [...ctx.employees.values()]
    .filter((e) => e.isActive || perPerson.has(e.employeeId))
    .map((e) => {
      const div = ctx.divisions.get(e.divisionId);
      return {
        employeeId: e.employeeId,
        name: sheetName(e),
        position: e.position,
        divisionId: e.divisionId,
        divisionCode: div?.code ?? '',
        divisionName: div?.name ?? 'No division',
        employmentType: e.employmentType,
        isActive: e.isActive,
        days: (perPerson.get(e.employeeId) ?? []).sort((a, b) => a.date.localeCompare(b.date)),
      };
    })
    .sort((a, b) => {
      const da = order.indexOf(a.divisionId);
      const db = order.indexOf(b.divisionId);
      return (da < 0 ? 999 : da) - (db < 0 ? 999 : db) || a.name.localeCompare(b.name);
    });
  return { month, days, people, applications };
}
