/*
 * Leave credits: what each person has left.
 *
 * Regular staff: HR enters the VL and SL balance from the leave card with an "as of" date. The
 * app adds 1.25 days of each for every month since, and deducts approved leave dated after it.
 * Forced leave (taken from VL) and special privilege leave have yearly allowances.
 * Everyone: CTO from the COCs HR records (hours, 8 to a day, lapsing after December 31 of the year
 * after they are earned, oldest used first). HR records a day's overtime and the app works out the COC
 * (1 or 1.5 per hour, 2-hour minimum, 40 hours a month, 120-hour balance; shared/cocRules.ts). Each
 * month a Certificate of COC Earned is issued. Everyone also gets 5 days of wellness leave a year.
 * Leave that is filed but not yet decided is shown "on hold" and already counts against what is
 * available, so nobody files the same days twice.
 */
import { refuseDoubleSave } from './duplicates';
import { asOfProblem, MAX_OVERTIME_HOURS_PER_DAY } from '@shared/checks';
import type { CocCertificateDto, CocCertificateUse, CocDto, CreditLine, CreditsDto } from '@shared/api';
import { COC_RULES, cocExpiresOn, cocFromOvertime, cocLapsedOn, monthEnd, overtimeRate } from '@shared/cocRules';
import { CREDIT_RULES } from '@shared/leaveTypes';
import type { Db, Deps } from '../platform/types';
import { audit } from './audit';
import { requireAccess, type Caller } from './auth';
import { managesLeaveOf, seesLeave, seesLeaveOf } from '@shared/access';
import type { EmploymentType } from '@shared/constants';
import { AppError } from './errors';
import { fullName, readSettings, loadDivisions, loadEmployees, loadScheduleChanges, toApplication, toEmployee, type Application, type Division, type Employee, loadHolidays } from './model';
import { formatLongDate, manilaDate } from '@shared/dates';
import { renderCocCertificate } from './cocCertificate';
import { wasLate } from './attendance';

const round = (n: number) => Math.round(n * 1000) / 1000;
const ON_HOLD = new Set(['PENDING', 'FOR_FILING', 'FORWARDED']);

/** Shown with sick leave wherever its balance appears. */
export const SL_FROM_VL = 'Sick leave beyond the sick leave balance is taken from vacation leave (CSC rules).';

/** Same day `months` later (clamped to the month's last day). */
export function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}

const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** How many month-ends fall on or before `iso`. */
const monthEndsUpTo = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return y * 12 + m - (d >= lastDay(y, m) ? 0 : 1);
};

/** Months of credit earned after `from` up to `to`: leave credits are earned at the end of each month. */
export function monthsBetween(from: string, to: string): number {
  if (!from || to <= from) return 0;
  return Math.max(0, monthEndsUpTo(to) - monthEndsUpTo(from));
}

export interface CocEntry {
  entryId: string;
  employeeId: string;
  earnedOn: string;
  hours: number;
  reference: string;
  /** Overtime hours rendered, when the COC was worked out from overtime (counts toward the monthly cap). */
  overtimeHours: number | null;
  rate: number | null;
  note: string;
}

const numOrNull = (v: string | undefined) => (v ? Number(v) : null);

export function cocEntries(db: Db, employeeId: string): CocEntry[] {
  return db
    .readAll('CocEntries')
    .filter((r) => r.employee_id === employeeId && !r.deleted_at)
    .map((r) => ({
      entryId: r.entry_id,
      employeeId: r.employee_id,
      earnedOn: r.earned_on,
      hours: Number(r.hours) || 0,
      reference: r.reference,
      overtimeHours: numOrNull(r.overtime_hours),
      rate: numOrNull(r.rate),
      note: r.note ?? '',
    }))
    .sort((a, b) => a.earnedOn.localeCompare(b.earnedOn) || a.entryId.localeCompare(b.entryId));
}

interface CocTaken {
  entryId: string;
  date: string;
  reference: string;
  hours: number;
}

/**
 * Applies approved CTO (and HR's deductions) to COCs, oldest first, using only COCs earned on or before
 * the leave and not yet lapsed on it. Returns each entry's remaining hours, and what each use took from
 * which entry (for the back of the Certificate of COC Earned).
 */
export function cocLedger(entries: CocEntry[], approvedCto: Application[]): { left: Map<string, number>; taken: CocTaken[] } {
  const earned = entries.filter((e) => e.hours > 0);
  const left = new Map(earned.map((e) => [e.entryId, e.hours]));
  const taken: CocTaken[] = [];
  // HR's manual deductions (negative entries) are used up the same way as approved CTO.
  const uses = [
    ...approvedCto.map((a) => ({ date: a.dates[0] ?? '', hours: ctoHours(a), reference: a.applicationId })),
    ...entries.filter((e) => e.hours < 0).map((e) => ({ date: e.earnedOn, hours: -e.hours, reference: e.reference })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  for (const u of uses) {
    let need = u.hours;
    for (const e of earned) {
      if (need <= 0) break;
      if (e.earnedOn > u.date || cocLapsedOn(e.earnedOn, u.date)) continue;
      const take = Math.min(need, left.get(e.entryId) ?? 0);
      if (take <= 0) continue;
      left.set(e.entryId, (left.get(e.entryId) ?? 0) - take);
      taken.push({ entryId: e.entryId, date: u.date, reference: u.reference, hours: take });
      need -= take;
    }
  }
  return { left, taken };
}

const cocRemaining = (entries: CocEntry[], approvedCto: Application[]) => cocLedger(entries, approvedCto).left;

/** Unused COC hours not lapsed on `today`. */
function cocBalance(entries: CocEntry[], approvedCto: Application[], today: string): number {
  const left = cocRemaining(entries, approvedCto);
  return round(entries.filter((x) => x.hours > 0 && !cocLapsedOn(x.earnedOn, today)).reduce((n, x) => n + (left.get(x.entryId) ?? 0), 0));
}

/** Hours HR deducted by hand (CTO taken outside the app, corrections). */
const deductedHours = (entries: CocEntry[]) => entries.filter((e) => e.hours < 0).reduce((n, e) => n - e.hours, 0);

const days = (apps: Application[]) => apps.reduce((n, a) => n + a.workingDays, 0);
/** VL/SL credit taken: working days x workday hours / 8 (1.25 a day on a compressed week). */
const creditDays = (apps: Application[]) => apps.reduce((n, a) => n + a.creditDays, 0);

export interface TardinessEntry {
  entryId: string;
  employeeId: string;
  month: string;
  minutes: number;
  remarks: string;
}

export function tardinessEntries(db: Db, employeeId: string): TardinessEntry[] {
  return db
    .readAll('Tardiness')
    .filter((r) => r.employee_id === employeeId && !r.deleted_at)
    .map((r) => ({ entryId: r.entry_id, employeeId: r.employee_id, month: r.month, minutes: Number(r.minutes) || 0, remarks: r.remarks }))
    .sort((a, b) => b.month.localeCompare(a.month) || a.entryId.localeCompare(b.entryId));
}

/** Late and undertime in days of VL: hours / 8 + minutes / 8 / 60 (the office's calculator, CSC MC No. 16, s. 2010). */
export const tardinessDays = (minutes: number) => round(minutes / 60 / 8);
/** Hours of COC a CTO application uses: the hours the applicant chose, or whole days for older ones. */
export const ctoHours = (a: Application) => a.details.hours ?? a.workingDays * CREDIT_RULES.hoursPerDay;
const hoursOf = (apps: Application[]) => apps.reduce((n, a) => n + ctoHours(a), 0);

type YearlyCode = 'SPL' | 'FL' | 'WELLNESS';
const YEARLY: Record<YearlyCode, { field: string; allowance: number }> = {
  SPL: { field: 'spl_left', allowance: CREDIT_RULES.splDays },
  FL: { field: 'fl_left', allowance: CREDIT_RULES.forcedLeaveDays },
  WELLNESS: { field: 'wellness_left', allowance: CREDIT_RULES.wellnessDays },
};
const leftOf = (row: Record<string, string> | null | undefined, field: string): number | null => {
  const v = (row?.[field] ?? '').trim();
  return v === '' || Number.isNaN(Number(v)) ? null : Number(v);
};

/**
 * What HR's summary says was already used of a yearly allowance (SPL, forced leave, wellness) by the leave
 * card date, for that year only (Ace, 2026-12-18). Leave in the app on or before that date is already in it,
 * so only leave after it counts on top. null = no summary figure for this year: count every leave in the app.
 */
export function yearlyOpening(db: Db, employeeId: string, code: YearlyCode, year: string): { asOf: string; usedBefore: number } | null {
  const row = db.findOne('LeaveCredits', 'employee_id', employeeId);
  const asOf = row?.as_of ?? '';
  const left = leftOf(row, YEARLY[code].field);
  if (!asOf || left === null || asOf.slice(0, 4) !== year) return null;
  return { asOf, usedBefore: round(Math.max(0, YEARLY[code].allowance - left)) };
}

function line(code: CreditLine['code'], label: string, earned: number, used: number, onHold: number, note = ''): CreditLine {
  return { code, label, earned: round(earned), used: round(used), onHold: round(onHold), available: round(earned - used - onHold), note };
}

/** One person's credits table, as of `today`. */
export function creditsFor(db: Db, e: Employee, divisions: Map<string, Division>, today: string, allApps?: Application[]): CreditsDto {
  const apps = (allApps ?? db.readAll('Applications').map(toApplication)).filter((a) => a.applicantId === e.employeeId);
  const approved = apps.filter((a) => a.status === 'APPROVED');
  const held = apps.filter((a) => ON_HOLD.has(a.status));
  const year = today.slice(0, 4);
  const inYear = (a: Application) => (a.dates[0] ?? a.filedOn).slice(0, 4) === year;
  const of = (list: Application[], ...codes: string[]) => list.filter((a) => codes.includes(a.leaveType));
  const row = db.findOne('LeaveCredits', 'employee_id', e.employeeId);
  const asOf = row?.as_of ?? '';
  const vlBalance = Number(row?.vl_balance) || 0;
  const slBalance = Number(row?.sl_balance) || 0;
  const lines: CreditLine[] = [];

  // CTO: anyone can earn COC, regular and COS staff alike.
  const entries = cocEntries(db, e.employeeId);
  const liveHours = cocBalance(entries, of(approved, 'CTO'), today);
  const usedHours = hoursOf(of(approved, 'CTO')) + deductedHours(entries);
  const h = CREDIT_RULES.hoursPerDay;
  // "Earned" is what is still usable plus what was used, so earned − used = unexpired COC left.
  const ctoLine = line('CTO', 'Compensatory Time-Off (CTO)', (liveHours + usedHours) / h, usedHours / h, hoursOf(of(held, 'CTO')) / h, `${round(liveHours)} hours of unexpired COC left (${h} hours = 1 day). COCs lapse after December 31 of the year after they are earned.`);

  /** A yearly allowance line, starting from HR's summary figure when there is one for this year. */
  const yearly = (code: YearlyCode, label: string, count: (apps: Application[]) => number, note: string) => {
    const opening = yearlyOpening(db, e.employeeId, code, year);
    const counted = (a: Application) => inYear(a) && (!opening || (a.dates[0] ?? a.filedOn) > opening.asOf);
    const from = opening ? ` ${round(YEARLY[code].allowance - opening.usedBefore)} left as of ${formatLongDate(opening.asOf)} (leave card).` : '';
    return line(code, label, YEARLY[code].allowance, (opening?.usedBefore ?? 0) + count(of(approved, code).filter(counted)), count(of(held, code).filter(counted)), `${note}${from}`);
  };
  const wellnessLine = yearly('WELLNESS', 'Wellness Leave', days, `${CREDIT_RULES.wellnessDays} days for ${year}, not carried over.`);

  if (e.employmentType === 'COS') {
    lines.push(
      ctoLine,
      wellnessLine,
    );
  } else {
    const months = asOf ? monthsBetween(asOf, today) : 0;
    const after = (a: Application) => !asOf || (a.dates[0] ?? '') > asOf;
    const noRecord = 'HR has not entered the balance from the leave card yet';
    // Late and undertime HR recorded for months after the leave card date come off VL.
    const asOfMonth = asOf.slice(0, 7);
    const lateDays = round(tardinessEntries(db, e.employeeId).filter((t) => !asOf || t.month > asOfMonth).reduce((n, t) => n + tardinessDays(t.minutes), 0));
    const compressedAny = e.workSchedule === 'COMPRESSED' || (loadScheduleChanges(db, e.employeeId).get(e.employeeId) ?? []).some((c) => c.schedule === 'COMPRESSED');
    const perDay = compressedAny ? ' On a compressed week each leave day takes 1.25 (half day 0.625).' : '';
    const earning = (bal: number) => (asOf ? `${bal} as of ${formatLongDate(asOf)}, plus ${CREDIT_RULES.monthlyAccrual} a month (${months} month${months === 1 ? '' : 's'})` : noRecord);
    // Sick leave beyond the SL balance is charged to vacation leave (CSC rules; Ace 2026-12-17).
    const slEarned = asOf ? slBalance + months * CREDIT_RULES.monthlyAccrual : 0;
    let slUsed = creditDays(of(approved, 'SL').filter(after));
    let slHeld = creditDays(of(held, 'SL').filter(after));
    let overUsed = 0;
    let overHeld = 0;
    if (asOf) {
      overUsed = Math.max(0, slUsed - slEarned);
      overHeld = Math.max(0, slUsed + slHeld - slEarned) - overUsed;
      slUsed -= overUsed;
      slHeld -= overHeld;
    }
    const over = round(overUsed + overHeld);
    const fromSl = over ? ` Includes ${over} day${over === 1 ? '' : 's'} of sick leave beyond the sick leave balance.` : '';
    lines.push(
      line('VL', 'Vacation Leave', asOf ? vlBalance + months * CREDIT_RULES.monthlyAccrual : 0, creditDays(of(approved, 'VL', 'FL').filter(after)) + lateDays + overUsed, creditDays(of(held, 'VL', 'FL').filter(after)) + overHeld, `${earning(vlBalance)}. Includes forced leave${lateDays ? ` and ${lateDays} day${lateDays === 1 ? '' : 's'} for late and undertime` : ''}.${fromSl}${perDay}`),
      line('SL', 'Sick Leave', slEarned, slUsed, slHeld, `${earning(slBalance)}. ${SL_FROM_VL}${perDay}`),
      yearly('FL', 'Mandatory/Forced Leave', creditDays, `${CREDIT_RULES.forcedLeaveDays} days to take in ${year}, taken from vacation leave.`),
      yearly('SPL', 'Special Privilege Leave', days, `${CREDIT_RULES.splDays} days for ${year}, not carried over.`),
    );
    if (e.soloParent) {
      lines.push(line('SOLO', 'Solo Parent Leave', CREDIT_RULES.soloParentDays, days(of(approved, 'SOLO').filter(inYear)), days(of(held, 'SOLO').filter(inYear)), `${CREDIT_RULES.soloParentDays} days for ${year} (RA 8972), not carried over`));
    }
    lines.push(wellnessLine, ctoLine);
  }
  return {
    employeeId: e.employeeId,
    employeeName: fullName(e),
    divisionName: divisions.get(e.divisionId)?.name ?? '',
    divisionCode: divisions.get(e.divisionId)?.code ?? '',
    employmentType: e.employmentType,
    asOf,
    vlBalance,
    slBalance,
    splLeft: leftOf(row, 'spl_left'),
    flLeft: leftOf(row, 'fl_left'),
    wellnessLeft: leftOf(row, 'wellness_left'),
    lines,
  };
}

const today = (deps: Deps) => manilaDate(deps.nowMs());

export function myCredits(deps: Deps, c: Caller): CreditsDto {
  const db = deps.db.get();
  const e = loadEmployees(db).get(c.employee.employeeId) ?? c.employee;
  return creditsFor(db, e, loadDivisions(db), today(deps));
}

/**
 * Each leave officer sees and changes the credits of their own group (regular, or COS/JO); the viewer
 * and the Supervising AO (for 7.A) may look at everyone's but not change them (Ace, 2026-12-18).
 */
const seesCreditsOf = (c: Caller, type: EmploymentType) => seesLeaveOf(c.roles, type) || c.roles.has('SUPERVISING_AO');
function typeOfEmployee(db: Db, employeeId: string): EmploymentType {
  const row = db.findOne('Employees', 'employee_id', employeeId);
  if (!row) throw new AppError('NOT_FOUND', 'Employee not found.');
  return toEmployee(row).employmentType;
}
export const canView = (deps: Deps, c: Caller, employeeId: string) => requireAccess(seesCreditsOf(c, typeOfEmployee(deps.db.get(), employeeId)));
const canManage = (deps: Deps, c: Caller, employeeId: string) => requireAccess(managesLeaveOf(c.roles, typeOfEmployee(deps.db.get(), employeeId)));

export function listCredits(deps: Deps, c: Caller): CreditsDto[] {
  requireAccess(seesLeave(c.roles) || c.roles.has('SUPERVISING_AO'));
  const db = deps.db.get();
  const divisions = loadDivisions(db);
  const apps = db.readAll('Applications').map(toApplication);
  const t = today(deps);
  return [...loadEmployees(db).values()]
    .filter((e) => e.isActive && seesCreditsOf(c, e.employmentType))
    .map((e) => creditsFor(db, e, divisions, t, apps))
    .sort((a, b) => a.divisionName.localeCompare(b.divisionName) || a.employeeName.localeCompare(b.employeeName));
}

export function saveCredits(
  deps: Deps,
  c: Caller,
  input: { employeeId: string; asOf: string; vlBalance: number; slBalance: number; splLeft?: number | null; flLeft?: number | null; wellnessLeft?: number | null },
): CreditsDto[] {
  canManage(deps, c, input.employeeId);
  deps.lock.run(() => {
    const db = deps.db.get();
    if (!db.findOne('Employees', 'employee_id', input.employeeId)) throw new AppError('NOT_FOUND', 'Employee not found.');
    const badAsOf = asOfProblem(input.asOf, today(deps));
    if (badAsOf) throw new AppError('VALIDATION', badAsOf, { fields: { asOf: badAsOf } });
    const left = (v: number | null | undefined) => (v === null || v === undefined ? '' : String(v));
    const row = {
      employee_id: input.employeeId,
      as_of: input.asOf,
      vl_balance: String(input.vlBalance),
      sl_balance: String(input.slBalance),
      spl_left: left(input.splLeft),
      fl_left: left(input.flLeft),
      wellness_left: left(input.wellnessLeft),
      updated_by: c.employee.employeeId,
      updated_at: new Date(deps.nowMs()).toISOString(),
    };
    if (db.findOne('LeaveCredits', 'employee_id', input.employeeId)) db.replace('LeaveCredits', input.employeeId, row);
    else db.append('LeaveCredits', row);
    audit(deps, c.employee.employeeId, c.email, 'SAVE_CREDITS', input.employeeId, input);
  });
  return listCredits(deps, c);
}

export function listCoc(deps: Deps, c: Caller, employeeId: string): CocDto[] {
  canView(deps, c, employeeId);
  return cocList(deps, employeeId);
}

/** Your own COC entries, with the date each lapses. */
export function myCoc(deps: Deps, c: Caller): CocDto[] {
  return cocList(deps, c.employee.employeeId);
}

const approvedCtoOf = (db: Db, employeeId: string) =>
  db.readAll('Applications').map(toApplication).filter((a) => a.applicantId === employeeId && a.leaveType === 'CTO' && a.status === 'APPROVED');

function cocList(deps: Deps, employeeId: string): CocDto[] {
  const db = deps.db.get();
  const entries = cocEntries(db, employeeId);
  const left = cocRemaining(entries, approvedCtoOf(db, employeeId));
  const t = today(deps);
  return entries
    .map((e) => {
      if (e.hours < 0) return { ...e, kind: 'DEDUCTED' as const, hours: -e.hours, expiresOn: '', remainingHours: 0 };
      const expiresOn = cocExpiresOn(e.earnedOn);
      return { ...e, kind: 'EARNED' as const, expiresOn, remainingHours: cocLapsedOn(e.earnedOn, t) ? 0 : round(left.get(e.entryId) ?? 0) };
    })
    .reverse();
}

/** The COC a day's overtime earns, after the 2-hour minimum and the 40 and 120-hour caps. */
function overtimeCoc(db: Db, emp: Employee, date: string, overtimeHours: number, t: string) {
  const holidays = new Set(loadHolidays(db, date > t ? date : t).keys());
  const changes = loadScheduleChanges(db, emp.employeeId).get(emp.employeeId) ?? [];
  const rate = overtimeRate(date, holidays, emp.workSchedule, changes);
  const entries = cocEntries(db, emp.employeeId);
  const month = date.slice(0, 7);
  const earnedThisMonth = entries.filter((e) => e.overtimeHours !== null && e.earnedOn.slice(0, 7) === month).reduce((n, e) => n + e.hours, 0);
  const balance = cocBalance(entries, approvedCtoOf(db, emp.employeeId), t);
  return { rate, ...cocFromOvertime(overtimeHours, rate, earnedThisMonth, balance) };
}

/**
 * HR records a day's overtime (the app works out the COC), adds COC hours as they are (a beginning
 * balance or a correction), or deducts hours (CTO taken outside the app, corrections).
 */
export function saveCoc(deps: Deps, c: Caller, input: { employeeId: string; earnedOn: string; hours: number; reference: string; kind?: 'OVERTIME' | 'EARNED' | 'DEDUCTED' }): CocDto[] {
  canManage(deps, c, input.employeeId);
  deps.lock.run(() => {
    const db = deps.db.get();
    const e = db.findOne('Employees', 'employee_id', input.employeeId);
    if (!e) throw new AppError('NOT_FOUND', 'Employee not found.');
    const deduct = input.kind === 'DEDUCTED';
    if (input.earnedOn > today(deps)) {
      throw new AppError('VALIDATION', deduct ? 'The date is in the future.' : 'The COC date is in the future.', { fields: { earnedOn: deduct ? 'Use the date the CTO was taken' : 'Use the date the overtime was rendered' } });
    }
    if (deduct) {
      const emp = toEmployee(e);
      const cto = creditsFor(db, emp, loadDivisions(db), today(deps)).lines.find((l) => l.code === 'CTO');
      const leftHours = round(Math.max(0, cto?.available ?? 0) * CREDIT_RULES.hoursPerDay);
      if (input.hours > leftHours + 1e-9) {
        const msg = `Only ${leftHours} hours of CTO are left to deduct.`;
        throw new AppError('VALIDATION', msg, { fields: { hours: msg } });
      }
    }
    let hours = deduct ? -input.hours : input.hours;
    let overtime: { overtimeHours: number; rate: number; note: string } | null = null;
    if (input.kind === 'OVERTIME') {
      const sameDay = db
        .readAll('CocEntries')
        .filter((r) => !r.deleted_at && r.employee_id === input.employeeId && r.earned_on === input.earnedOn && r.overtime_hours)
        .reduce((sum, r) => sum + Number(r.overtime_hours), 0);
      if (sameDay + input.hours > MAX_OVERTIME_HOURS_PER_DAY) {
        const msg = sameDay
          ? `Overtime on one day can't be more than ${MAX_OVERTIME_HOURS_PER_DAY} hours. ${sameDay} hours are already recorded for that day.`
          : `Overtime on one day can't be more than ${MAX_OVERTIME_HOURS_PER_DAY} hours.`;
        throw new AppError('VALIDATION', msg, { fields: { hours: msg } });
      }
      // Office rule (Ace, 2026-12-16): someone late that day earns no COC or overtime for it.
      if (wasLate(db, input.employeeId, input.earnedOn)) {
        const msg = 'The DTR shows this person was late that day, so the day earns no COC (office rule).';
        throw new AppError('VALIDATION', msg, { fields: { earnedOn: msg } });
      }
      const coc = overtimeCoc(db, toEmployee(e), input.earnedOn, input.hours, today(deps));
      if (coc.credited <= 0) {
        const msg = coc.note || 'This overtime earns no COC.';
        throw new AppError('VALIDATION', msg, { fields: { hours: msg } });
      }
      hours = coc.credited;
      overtime = { overtimeHours: input.hours, rate: coc.rate, note: coc.note };
    } else if (!deduct) {
      const cto = creditsFor(db, toEmployee(e), loadDivisions(db), today(deps)).lines.find((l) => l.code === 'CTO');
      const balance = round(Math.max(0, cto?.available ?? 0) * CREDIT_RULES.hoursPerDay);
      if (balance + input.hours > COC_RULES.balanceCapHours + 1e-9) {
        const msg = `The COC balance may not go over ${COC_RULES.balanceCapHours} hours. Only ${round(Math.max(0, COC_RULES.balanceCapHours - balance))} more hours fit.`;
        throw new AppError('VALIDATION', msg, { fields: { hours: msg } });
      }
    }
    refuseDoubleSave(
      db.readAll('CocEntries').filter((r) => r.employee_id === input.employeeId && r.earned_on === input.earnedOn && Number(r.hours) === hours && r.reference === input.reference),
      deps.nowMs(),
      deduct ? 'deduction' : 'COC entry',
    );
    const entryId = deps.uuid();
    db.append('CocEntries', {
      entry_id: entryId,
      employee_id: input.employeeId,
      earned_on: input.earnedOn,
      hours: String(hours),
      reference: input.reference,
      created_by: c.employee.employeeId,
      created_at: new Date(deps.nowMs()).toISOString(),
      deleted_at: '',
      overtime_hours: overtime ? String(overtime.overtimeHours) : '',
      rate: overtime ? String(overtime.rate) : '',
      note: overtime?.note ?? '',
    });
    audit(deps, c.employee.employeeId, c.email, deduct ? 'DEDUCT_CTO' : 'ADD_COC', input.employeeId, { entryId, ...input, ...(overtime ? { cocHours: hours, rate: overtime.rate, note: overtime.note } : {}) });
  });
  return listCoc(deps, c, input.employeeId);
}

export function deleteCoc(deps: Deps, c: Caller, entryId: string): CocDto[] {
  const employeeId = deps.lock.run(() => {
    const db = deps.db.get();
    const r = db.findOne('CocEntries', 'entry_id', entryId);
    if (!r || r.deleted_at) throw new AppError('NOT_FOUND', 'COC entry not found.');
    canManage(deps, c, r.employee_id);
    db.replace('CocEntries', entryId, { ...r, deleted_at: new Date(deps.nowMs()).toISOString() });
    if (Number(r.hours) > 0) {
      // Removing hours that filed or approved CTO already uses would leave a negative CTO balance.
      const e = db.findOne('Employees', 'employee_id', r.employee_id);
      const cto = e ? creditsFor(db, toEmployee(e), loadDivisions(db), today(deps)).lines.find((l) => l.code === 'CTO') : undefined;
      if (cto && cto.available < -1e-9) {
        db.replace('CocEntries', entryId, r);
        const short = round(-cto.available * CREDIT_RULES.hoursPerDay);
        throw new AppError(
          'CONFLICT',
          `These COC hours are already used by CTO that was filed or approved (${short} hours would be missing). Cancel or disapprove that CTO first, or deduct the hours instead.`,
        );
      }
    }
    audit(deps, c.employee.employeeId, c.email, 'DELETE_COC', r.employee_id, { entryId, earnedOn: r.earned_on, hours: r.hours, reference: r.reference });
    return r.employee_id;
  });
  return listCoc(deps, c, employeeId);
}

// ---------------------------------------------------------------- Certificates of COC Earned

/**
 * Certificates of COC Earned (CSC-DBM JC No. 2, s. 2004, item 5.8 and Annex A): one for each month the
 * person earned COC, issued at the end of that month, newest first. The back lists the CTO (and HR's
 * deductions) taken from that month's COC. Nothing is stored; each is worked out when shown.
 */
export function certificatesFor(db: Db, e: Employee, t: string): CocCertificateDto[] {
  const entries = cocEntries(db, e.employeeId);
  const { taken } = cocLedger(entries, approvedCtoOf(db, e.employeeId));
  const monthOf = new Map<string, string>();
  const earned = new Map<string, number>();
  for (const x of entries) {
    if (x.hours <= 0) continue;
    const month = x.earnedOn.slice(0, 7);
    monthOf.set(x.entryId, month);
    earned.set(month, (earned.get(month) ?? 0) + x.hours);
  }
  const out: CocCertificateDto[] = [];
  for (const [month, hours] of earned) {
    // One row per CTO or deduction, even if it took from several entries of the month.
    const byUse = new Map<string, { date: string; reference: string; hours: number }>();
    for (const tk of taken) {
      if (monthOf.get(tk.entryId) !== month) continue;
      const key = `${tk.date}|${tk.reference}`;
      const row = byUse.get(key) ?? { date: tk.date, reference: tk.reference, hours: 0 };
      row.hours += tk.hours;
      byUse.set(key, row);
    }
    let remaining = hours;
    const uses: CocCertificateUse[] = [...byUse.values()]
      .sort((a, b) => a.date.localeCompare(b.date) || a.reference.localeCompare(b.reference))
      .map((u) => {
        remaining -= u.hours;
        return { date: u.date, reference: u.reference, usedHours: round(u.hours), remainingHours: round(remaining) };
      });
    const dateIssued = monthEnd(month);
    out.push({ employeeId: e.employeeId, employeeName: fullName(e), month, hours: round(hours), dateIssued, issued: t >= dateIssued, validUntil: cocExpiresOn(`${month}-01`), uses, remainingHours: round(remaining) });
  }
  return out.sort((a, b) => b.month.localeCompare(a.month));
}

export function myCertificates(deps: Deps, c: Caller): CocCertificateDto[] {
  return certificatesFor(deps.db.get(), c.employee, today(deps));
}

export function listCertificates(deps: Deps, c: Caller, employeeId: string): CocCertificateDto[] {
  canView(deps, c, employeeId);
  const db = deps.db.get();
  const e = loadEmployees(db).get(employeeId);
  if (!e) throw new AppError('NOT_FOUND', 'Employee not found.');
  return certificatesFor(db, e, today(deps));
}

/** The printable certificate: the person themselves, HR, the administrator and the Supervising AO. */
export function certificateHtml(deps: Deps, c: Caller, employeeId: string, month: string): { html: string; fileName: string } {
  const self = c.employee.employeeId === employeeId;
  if (!self && !seesCreditsOf(c, typeOfEmployee(deps.db.get(), employeeId))) throw new AppError('NOT_FOUND', 'Certificate not found.');
  const db = deps.db.get();
  const people = loadEmployees(db);
  const e = people.get(employeeId);
  if (!e) throw new AppError('NOT_FOUND', 'Employee not found.');
  const certificate = certificatesFor(db, e, today(deps)).find((x) => x.month === month);
  if (!certificate) throw new AppError('NOT_FOUND', 'No COC was earned that month.');
  const holder = (role: 'REGIONAL_DIRECTOR' | 'SUPERVISING_AO') => {
    const p = [...people.values()].find((x) => x.isActive && x.roles.includes(role));
    return p ? fullName(p) : '';
  };
  const settings = readSettings(db);
  const html = renderCocCertificate({ certificate, headOfOffice: holder('REGIONAL_DIRECTOR'), hrmo: holder('SUPERVISING_AO'), agencyName: settings.agencyName, agencyAddress: settings.agencyAddress });
  return { html, fileName: `COC Certificate ${month} ${certificate.employeeName.replace(/[^A-Za-z0-9 .-]/g, '').trim()}.pdf` };
}

// ---------------------------------------------------------------- late and undertime

export function listTardiness(deps: Deps, c: Caller, employeeId: string): (TardinessEntry & { days: number })[] {
  canView(deps, c, employeeId);
  return tardinessEntries(deps.db.get(), employeeId).map((t) => ({ ...t, days: tardinessDays(t.minutes) }));
}

/** HR records a month's total late and undertime for a person; it is deducted from VL. */
export function saveTardiness(deps: Deps, c: Caller, input: { employeeId: string; month: string; minutes: number; remarks?: string }) {
  canManage(deps, c, input.employeeId);
  deps.lock.run(() => {
    const db = deps.db.get();
    const e = db.findOne('Employees', 'employee_id', input.employeeId);
    if (!e) throw new AppError('NOT_FOUND', 'Employee not found.');
    if (toEmployee(e).employmentType === 'COS') throw new AppError('VALIDATION', 'Late and undertime are deducted from VL, which COS staff do not have.');
    if (input.month > today(deps).slice(0, 7)) throw new AppError('VALIDATION', 'That month has not come yet.', { fields: { month: 'Choose this month or an earlier one' } });
    refuseDoubleSave(
      db.readAll('Tardiness').filter((r) => r.employee_id === input.employeeId && r.month === input.month && Number(r.minutes) === input.minutes),
      deps.nowMs(),
      'late and undertime entry',
    );
    const entryId = deps.uuid();
    db.append('Tardiness', {
      entry_id: entryId,
      employee_id: input.employeeId,
      month: input.month,
      minutes: String(input.minutes),
      remarks: input.remarks ?? '',
      created_by: c.employee.employeeId,
      created_at: new Date(deps.nowMs()).toISOString(),
      deleted_at: '',
    });
    audit(deps, c.employee.employeeId, c.email, 'ADD_TARDINESS', input.employeeId, { entryId, ...input, days: tardinessDays(input.minutes) });
  });
  return listTardiness(deps, c, input.employeeId);
}

export function deleteTardiness(deps: Deps, c: Caller, entryId: string) {
  const employeeId = deps.lock.run(() => {
    const db = deps.db.get();
    const r = db.findOne('Tardiness', 'entry_id', entryId);
    if (!r || r.deleted_at) throw new AppError('NOT_FOUND', 'Entry not found.');
    canManage(deps, c, r.employee_id);
    db.replace('Tardiness', entryId, { ...r, deleted_at: new Date(deps.nowMs()).toISOString() });
    audit(deps, c.employee.employeeId, c.email, 'DELETE_TARDINESS', r.employee_id, { entryId, month: r.month, minutes: r.minutes });
    return r.employee_id;
  });
  return listTardiness(deps, c, employeeId);
}
