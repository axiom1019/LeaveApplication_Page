/*
 * Transaction details for each leave credit: every amount earned and every amount deducted, oldest
 * first, with the balance after each one (like the leave card). Built from the same records and rules
 * as the credits table (credits.ts), so each history ends at the "Available" figure of its line.
 *
 * VL and SL: the leave card balance, 1.25 at each month-end since, leave dated after the card date,
 * late/undertime (VL) and sick leave beyond the SL balance (charged to VL). FL, SPL, solo parent and
 * wellness: the yearly allowance on January 1, less leave that year. CTO: COC earned, CTO taken, HR's
 * deductions and COC that lapsed unused (8 hours make a day).
 */
import type { ApplicationSummary, CreditHistoryDto, CreditTransaction } from '@shared/api';
import { applicationsOf } from './applications';
import { cocExpiresOn, cocLapsedOn } from '@shared/cocRules';
import { formatLongDate, manilaDate } from '@shared/dates';
import { CREDIT_RULES } from '@shared/leaveTypes';
import type { Db, Deps } from '../platform/types';
import type { Caller } from './auth';
import { canView, yearlyOpening, cocEntries, cocLedger, creditsFor, ctoHours, tardinessDays, tardinessEntries } from './credits';
import { AppError } from './errors';
import { loadDivisions, loadEmployees, toApplication, type Application, type Employee } from './model';

const round = (n: number) => Math.round(n * 1000) / 1000;
const ON_HOLD = new Set(['PENDING', 'FOR_FILING', 'FORWARDED']);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const LEAVE_NAMES: Record<string, string> = {
  VL: 'Vacation leave',
  FL: 'Forced leave',
  SL: 'Sick leave',
  SPL: 'Special privilege leave',
  SOLO: 'Solo parent leave',
  WELLNESS: 'Wellness leave',
  CTO: 'Compensatory time-off',
};

/** 'YYYY-MM' → "November 2026" */
const monthLabel = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
/** The last day of the month of an ISO date or 'YYYY-MM'. */
const lastDayOf = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
const nextMonth = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

/** Every month-end after `from` up to and including `to`: the days 1.25 of VL and SL is earned. */
export function monthEndsBetween(from: string, to: string): string[] {
  const ends: string[] = [];
  for (let month = from.slice(0, 7); lastDayOf(month) <= to; month = nextMonth(month)) {
    if (lastDayOf(month) > from) ends.push(lastDayOf(month));
  }
  return ends;
}

/** A transaction before the running balance is worked out. `order` keeps earnings before deductions on one day. */
interface Entry {
  date: string;
  order: number;
  description: string;
  reference: string;
  amount: number;
  onHold: boolean;
}
const EARN = 0;
const DEDUCT = 1;
const LAPSE = 2;

function withBalances(entries: Entry[]): CreditTransaction[] {
  const sorted = [...entries].sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order || a.reference.localeCompare(b.reference));
  let balance = 0;
  return sorted.map((x) => {
    balance = round(balance + x.amount);
    return { date: x.date, description: x.description, reference: x.reference, earned: x.amount > 0 ? round(x.amount) : 0, deducted: x.amount < 0 ? round(-x.amount) : 0, balance, onHold: x.onHold };
  });
}

const plural = (n: number, unit: string) => `${round(n)} ${unit}${round(n) === 1 ? '' : 's'}`;
const earn = (date: string, description: string, amount: number): Entry => ({ date, order: EARN, description, reference: '', amount, onHold: false });

/** A leave application taken from a credit. */
function leaveEntry(a: Application, amount: number, extra = ''): Entry {
  const first = a.dates[0] ?? a.filedOn;
  const last = a.dates[a.dates.length - 1] ?? first;
  const count = a.leaveType === 'CTO' ? plural(ctoHours(a), 'hour') : plural(a.workingDays, 'day');
  const span = last === first ? count : `${count} until ${formatLongDate(last)}`;
  return { date: first, order: DEDUCT, description: `${LEAVE_NAMES[a.leaveType] ?? a.leaveType}, ${span}${extra}`, reference: a.applicationId, amount: -amount, onHold: ON_HOLD.has(a.status) };
}

/** VL and SL from the leave card balance, monthly earnings, leave, late/undertime and SL charged to VL. */
function cardHistory(db: Db, e: Employee, asOf: string, vlBalance: number, slBalance: number, counted: Application[], today: string) {
  if (!asOf) return { vl: [] as Entry[], sl: [] as Entry[] };
  const after = counted.filter((a) => (a.dates[0] ?? '') > asOf);
  const byDate = (a: Application, b: Application) => (a.dates[0] ?? '').localeCompare(b.dates[0] ?? '');
  const vl: Entry[] = [earn(asOf, 'Balance from the leave card', vlBalance)];
  const sl: Entry[] = [earn(asOf, 'Balance from the leave card', slBalance)];
  const monthEnds = monthEndsBetween(asOf, today);
  for (const end of monthEnds) {
    vl.push(earn(end, `Earned for ${monthLabel(end.slice(0, 7))}`, CREDIT_RULES.monthlyAccrual));
    sl.push(earn(end, `Earned for ${monthLabel(end.slice(0, 7))}`, CREDIT_RULES.monthlyAccrual));
  }
  for (const a of after.filter((x) => x.leaveType === 'VL' || x.leaveType === 'FL')) vl.push(leaveEntry(a, a.creditDays));
  const asOfMonth = asOf.slice(0, 7);
  for (const t of tardinessEntries(db, e.employeeId)) {
    if (t.month <= asOfMonth) continue;
    const remarks = t.remarks ? ` (${t.remarks})` : '';
    vl.push({ date: lastDayOf(t.month), order: DEDUCT, description: `Late and undertime for ${monthLabel(t.month)}: ${plural(t.minutes, 'minute')}${remarks}`, reference: '', amount: -tardinessDays(t.minutes), onHold: false });
  }
  // Sick leave beyond the SL balance is charged to VL, the same totals as the credits table: the
  // excess of approved SL first, then of SL on hold, taken from the latest applications.
  const slEarned = slBalance + monthEnds.length * CREDIT_RULES.monthlyAccrual;
  const slApproved = after.filter((a) => a.leaveType === 'SL' && a.status === 'APPROVED').sort(byDate);
  const slHeld = after.filter((a) => a.leaveType === 'SL' && ON_HOLD.has(a.status)).sort(byDate);
  const sum = (apps: Application[]) => apps.reduce((n, a) => n + a.creditDays, 0);
  const overUsed = Math.max(0, sum(slApproved) - slEarned);
  const overHeld = Math.max(0, sum(slApproved) + sum(slHeld) - slEarned) - overUsed;
  const charge = (apps: Application[], excess: number) => {
    let left = round(excess);
    for (const a of [...apps].reverse()) {
      const toVl = round(Math.min(left, a.creditDays));
      left = round(left - toVl);
      const toSl = round(a.creditDays - toVl);
      if (toSl > 0 || toVl === 0) sl.push(leaveEntry(a, toSl, toVl > 0 ? `, ${plural(toVl, 'day')} charged to vacation leave` : ''));
      if (toVl > 0) vl.push(leaveEntry(a, toVl, ', sick leave beyond the sick leave balance'));
    }
  };
  charge(slApproved, overUsed);
  charge(slHeld, overHeld);
  return { vl, sl };
}

/** A yearly allowance (FL, SPL, solo parent, wellness): the allowance on January 1, less leave that year. */
function yearlyHistory(code: string, allowance: number, counted: Application[], year: string, opening: { asOf: string; usedBefore: number } | null = null): Entry[] {
  const entries = [earn(`${year}-01-01`, `Allowance for ${year}`, allowance)];
  // HR's summary already covers leave up to its date (Ace, 2026-12-18).
  if (opening) {
    entries.push({ date: opening.asOf, order: DEDUCT, description: `Used by ${formatLongDate(opening.asOf)} (leave card)`, reference: '', amount: -opening.usedBefore, onHold: false });
  }
  for (const a of counted) {
    const day = a.dates[0] ?? a.filedOn;
    if (a.leaveType !== code || day.slice(0, 4) !== year || (opening && day <= opening.asOf)) continue;
    entries.push(code === 'FL' ? leaveEntry(a, a.creditDays, ', also taken from vacation leave') : leaveEntry(a, a.workingDays));
  }
  return entries;
}

/** CTO: COC earned, CTO taken, HR's deductions and COC that lapsed unused. 8 hours make a day. */
function ctoHistory(db: Db, e: Employee, counted: Application[], today: string): Entry[] {
  const h = CREDIT_RULES.hoursPerDay;
  const coc = cocEntries(db, e.employeeId);
  const entries: Entry[] = [];
  for (const x of coc) {
    const ref = x.reference ? ` (${x.reference})` : '';
    if (x.hours > 0) {
      const overtime = x.overtimeHours === null ? '' : ` from ${plural(x.overtimeHours, 'hour')} of overtime`;
      entries.push(earn(x.earnedOn, `COC earned: ${plural(x.hours, 'hour')}${overtime}${ref}`, x.hours / h));
    } else if (x.hours < 0) {
      entries.push({ date: x.earnedOn, order: DEDUCT, description: `CTO deducted by HR: ${plural(-x.hours, 'hour')}${ref}`, reference: '', amount: x.hours / h, onHold: false });
    }
  }
  const cto = counted.filter((a) => a.leaveType === 'CTO');
  for (const a of cto) entries.push(leaveEntry(a, ctoHours(a) / h));
  const { left } = cocLedger(coc, cto.filter((a) => a.status === 'APPROVED'));
  for (const x of coc) {
    const unused = left.get(x.entryId) ?? 0;
    if (x.hours > 0 && unused > 0 && cocLapsedOn(x.earnedOn, today)) {
      entries.push({ date: cocExpiresOn(x.earnedOn), order: LAPSE, description: `COC earned ${formatLongDate(x.earnedOn)} lapsed: ${plural(unused, 'hour')} unused`, reference: '', amount: -unused / h, onHold: false });
    }
  }
  return entries;
}

/** One person's transaction details for every line of their credits table, as of `today`. */
export function historyFor(db: Db, e: Employee, today: string): CreditHistoryDto[] {
  const apps = db.readAll('Applications').map(toApplication);
  const credits = creditsFor(db, e, loadDivisions(db), today, apps);
  const counted = apps.filter((a) => a.applicantId === e.employeeId && (a.status === 'APPROVED' || ON_HOLD.has(a.status)));
  const year = today.slice(0, 4);
  const card = e.employmentType === 'COS' ? { vl: [], sl: [] } : cardHistory(db, e, credits.asOf, credits.vlBalance, credits.slBalance, counted, today);
  const cardNote = credits.asOf ? `From the leave card balance as of ${formatLongDate(credits.asOf)}.` : 'HR has not entered the balance from the leave card yet.';
  return credits.lines.map((line): CreditHistoryDto => {
    const entries: Record<string, () => Entry[]> = {
      VL: () => card.vl,
      SL: () => card.sl,
      FL: () => yearlyHistory('FL', CREDIT_RULES.forcedLeaveDays, counted, year, yearlyOpening(db, e.employeeId, 'FL', year)),
      SPL: () => yearlyHistory('SPL', CREDIT_RULES.splDays, counted, year, yearlyOpening(db, e.employeeId, 'SPL', year)),
      SOLO: () => yearlyHistory('SOLO', CREDIT_RULES.soloParentDays, counted, year),
      WELLNESS: () => yearlyHistory('WELLNESS', CREDIT_RULES.wellnessDays, counted, year, yearlyOpening(db, e.employeeId, 'WELLNESS', year)),
      CTO: () => ctoHistory(db, e, counted, today),
    };
    const note =
      line.code === 'VL' || line.code === 'SL'
        ? cardNote
        : line.code === 'CTO'
          ? `Every COC recorded and every CTO taken. ${CREDIT_RULES.hoursPerDay} COC hours make a day.`
          : `Leave taken in ${year}.`;
    return { code: line.code, label: line.label, note, transactions: withBalances(entries[line.code]?.() ?? []) };
  });
}

/** Your own transaction details. */
export function myCreditHistory(deps: Deps, c: Caller): CreditHistoryDto[] {
  const db = deps.db.get();
  const e = loadEmployees(db).get(c.employee.employeeId) ?? c.employee;
  return historyFor(db, e, manilaDate(deps.nowMs()));
}

/** Someone's transaction details: whoever may see their credits (their leave officer, viewer, admin, SAO). */
export function creditHistory(deps: Deps, c: Caller, employeeId: string): CreditHistoryDto[] {
  canView(deps, c, employeeId);
  const db = deps.db.get();
  const e = loadEmployees(db).get(employeeId);
  if (!e) throw new AppError('NOT_FOUND', 'Employee not found.');
  return historyFor(db, e, manilaDate(deps.nowMs()));
}

/** Every leave someone applied for, whatever its status: whoever may see their credits. */
export function appliedOf(deps: Deps, c: Caller, employeeId: string): ApplicationSummary[] {
  canView(deps, c, employeeId);
  return applicationsOf(deps, employeeId);
}
