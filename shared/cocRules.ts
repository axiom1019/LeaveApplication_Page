/*
 * COC and CTO rules from CSC-DBM Joint Circular No. 2, s. 2004 (as amended by No. 2-A, s. 2005) and
 * the office's own 2-hour rule, as Ace set them on 2026-12-15:
 * - Overtime earns COC 1:1 on a working day and 1.5 per hour on a weekend, holiday or the person's day
 *   off (Friday on a compressed week). Overtime under 2 hours on a day earns nothing (office rule).
 * - At most 40 hours of COC a month, and the unused balance may never go over 120 hours. Hours past
 *   either cap are not counted.
 * - CTO is taken in blocks of half a day or a whole day of the person's schedule (4 or 8 hours; 5 or
 *   10 on a compressed week) and at most 5 working days in one application.
 * - Each month a Certificate of COC Earned (Annex A) is issued for the COC earned that month.
 */
import { WORK_SCHEDULE_INFO, type WorkSchedule } from './constants';
import { isWorkday, type ScheduleChange } from './schedule';

export const COC_RULES = {
  minOvertimeHours: 2,
  monthlyCapHours: 40,
  balanceCapHours: 120,
  workdayRate: 1,
  dayOffRate: 1.5,
  maxCtoDays: 5,
} as const;

/** 1.5 on a weekend, holiday or day off of the person's schedule that day; 1 on a working day. */
export function overtimeRate(
  date: string,
  holidays: ReadonlySet<string>,
  usual: WorkSchedule,
  changes: readonly ScheduleChange[],
): number {
  if (holidays.has(date) || !isWorkday(usual, changes, date)) {
    return COC_RULES.dayOffRate;
  }
  return COC_RULES.workdayRate;
}

export interface OvertimeCoc {
  /** Hours of COC before the caps: overtime hours × rate. */
  computed: number;
  /** Hours of COC that count after the 40-hour monthly and 120-hour balance caps. */
  credited: number;
  /** Why fewer hours count than were computed; '' if all count. */
  note: string;
}

const round1 = (value: number) => Math.round(value * 10) / 10;

/**
 * COC from one day's overtime. `earnedThisMonth` is the COC already credited from overtime in the same
 * month; `balance` is the unused, unexpired COC the person has now.
 */
export function cocFromOvertime(
  overtimeHours: number,
  rate: number,
  earnedThisMonth: number,
  balance: number,
): OvertimeCoc {
  if (overtimeHours < COC_RULES.minOvertimeHours) {
    return {
      computed: 0,
      credited: 0,
      note: `Overtime under ${COC_RULES.minOvertimeHours} hours does not earn COC.`,
    };
  }
  const computed = round1(overtimeHours * rate);
  const monthRoom = Math.max(0, COC_RULES.monthlyCapHours - earnedThisMonth);
  const balanceRoom = Math.max(0, COC_RULES.balanceCapHours - balance);
  const credited = round1(Math.min(computed, monthRoom, balanceRoom));
  let note = '';
  if (credited < computed) {
    const lost = round1(computed - credited);
    note =
      balanceRoom < monthRoom
        ? `${lost} hours not counted: the COC balance may not go over ${COC_RULES.balanceCapHours} hours.`
        : `${lost} hours not counted: at most ${COC_RULES.monthlyCapHours} hours of COC a month.`;
  }
  return { computed, credited, note };
}

/** Hours in one CTO block: half of the schedule's working day (4 on a standard week, 5 compressed). */
export function ctoBlockHours(schedule: WorkSchedule): number {
  return WORK_SCHEDULE_INFO[schedule].hours / 2;
}

/**
 * Why the CTO hours or days are not allowed, or '' if they are. `schedules` are the schedules in force
 * on the working days picked.
 */
export function ctoAvailmentProblem(hours: number, workingDays: number, schedules: WorkSchedule[]): string {
  if (workingDays > COC_RULES.maxCtoDays) {
    return `CTO is at most ${COC_RULES.maxCtoDays} working days in one application. File the rest separately.`;
  }
  const blocks = [...new Set(schedules.length > 0 ? schedules : (['STANDARD'] as WorkSchedule[]))].map(
    ctoBlockHours,
  );
  if (!blocks.some((block) => Number.isInteger(Math.round(hours * 1000) / 1000 / block))) {
    const list = blocks.map((block) => `${block} (half day) or ${block * 2} (whole day)`).join(', or ');
    return `CTO is taken in blocks of ${list} hours. ${hours} hours is not a whole number of blocks.`;
  }
  return '';
}

/**
 * The last day a COC can be used: December 31 of the year after it was earned (CSC-DBM JC No. 2-A,
 * s. 2005: "within the year these are earned until the immediately succeeding year"). Still usable on
 * that day and lapsed from January 1. Replaces the app's earlier 12-months rule.
 */
export function cocExpiresOn(earnedOn: string): string {
  return `${Number(earnedOn.slice(0, 4)) + 1}-12-31`;
}

/** True if a COC earned on `earnedOn` can no longer be used on `date`. */
export function cocLapsedOn(earnedOn: string, date: string): boolean {
  return cocExpiresOn(earnedOn) < date;
}

/** The last day of the month, the date a Certificate of COC Earned is issued. 'YYYY-MM' → 'YYYY-MM-DD'. */
export function monthEnd(month: string): string {
  const [year, mon] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, mon, 0)).toISOString().slice(0, 10);
}
