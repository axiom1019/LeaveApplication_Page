/*
 * Daily Time Record (CS Form 48) rules: from a day's four punches, how late and how much undertime.
 *
 * Office hours (Ace, 2026-12-16): work starts at 7:00 AM. Skeletal/regular ends at 4:00 PM (Monday to
 * Friday), compressed at 6:00 PM (Monday to Thursday). Lunch is 12:00 to 1:00 PM: staff punch out at
 * 12:00-12:15 and back in by 12:59. There is no grace period: 7:01 is one minute late.
 *
 *   late      = minutes after 7:00 AM in the morning + minutes after 1:00 PM after lunch
 *   undertime = minutes before 12:00 noon going out + minutes before the end of the day going out
 *
 * CS Form 48's "Undertime" column shows the two together. A late day also means no COC or overtime for
 * that day (office rule), so each day says whether it was late.
 *
 * A Travel Order or Locator Slip covers the whole day, the morning or the afternoon; approved leave covers
 * the whole day or half of it. The part covered counts no late, undertime or absence.
 */
import type { WorkSchedule } from './constants';

export const OFFICE_HOURS: Record<
  WorkSchedule,
  { amIn: string; amOut: string; pmIn: string; pmOut: string }
> = {
  STANDARD: { amIn: '07:00', amOut: '12:00', pmIn: '13:00', pmOut: '16:00' },
  COMPRESSED: { amIn: '07:00', amOut: '12:00', pmIn: '13:00', pmOut: '18:00' },
  MEMO_8_TO_5: { amIn: '08:00', amOut: '12:00', pmIn: '13:00', pmOut: '17:00' },
};

/** 'HH:MM' → minutes after midnight. */
export const minutesOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** 75 → '1:15' (hours:minutes), 0 → ''. */
export function hoursMinutes(minutes: number): string {
  return minutes <= 0 ? '' : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

export interface Punches {
  amIn: string | null;
  amOut: string | null;
  pmIn: string | null;
  pmOut: string | null;
}

/**
 * How a day reads on the DTR.
 * - OK: worked (late and undertime may still be above 0)
 * - ABSENT / HALF_ABSENT: a workday with no punches at all, or none for the morning or the afternoon
 * - INCOMPLETE: a half-day with only its in or only its out (forgot to punch; HR checks it)
 * - NOT_UPLOADED: no biometric data for that day yet
 * - DAY_OFF / HOLIDAY: not a workday (punches, if any, are still shown)
 * - TRAVEL: the whole workday is covered by a Travel Order or Locator Slip
 * - LEAVE: the whole workday is approved leave (from the leave app)
 */
export type DtrDayStatus =
  | 'OK'
  | 'ABSENT'
  | 'HALF_ABSENT'
  | 'INCOMPLETE'
  | 'NOT_UPLOADED'
  | 'DAY_OFF'
  | 'HOLIDAY'
  | 'TRAVEL'
  | 'LEAVE';

/** Which halves of the day a Travel Order, Locator Slip or approved leave covers. */
export interface Excused {
  am: boolean;
  pm: boolean;
  /** What covers the whole day, when both halves are covered. Travel if not given. */
  by?: 'TRAVEL' | 'LEAVE';
}
export const NOT_EXCUSED: Excused = { am: false, pm: false };

export interface DayResult {
  status: DtrDayStatus;
  lateMinutes: number;
  undertimeMinutes: number;
  /** Late at all that day: no COC or overtime for it. */
  late: boolean;
}

const after = (time: string | null, limit: string) =>
  time === null ? 0 : Math.max(0, minutesOf(time) - minutesOf(limit));
const before = (time: string | null, limit: string) =>
  time === null ? 0 : Math.max(0, minutesOf(limit) - minutesOf(time));

/**
 * One day. `punches` is null when nothing was uploaded for the day. `workday` is false on weekends and
 * a compressed schedule's Friday; `holiday` wins over both. `excused` is the part a Travel Order or
 * Locator Slip covers.
 */
export function dtrDay(
  punches: Punches | null,
  schedule: WorkSchedule,
  workday: boolean,
  holiday: boolean,
  excused: Excused = NOT_EXCUSED,
): DayResult {
  const none = { lateMinutes: 0, undertimeMinutes: 0, late: false };
  if (holiday) {
    return { status: 'HOLIDAY', ...none };
  }
  if (!workday) {
    return { status: 'DAY_OFF', ...none };
  }
  if (excused.am && excused.pm) {
    return { status: excused.by ?? 'TRAVEL', ...none };
  }
  if (punches === null) {
    return { status: 'NOT_UPLOADED', ...none };
  }
  const hours = OFFICE_HOURS[schedule];
  // A half the travel mark covers counts as if worked in full.
  const am = excused.am ? { in: hours.amIn, out: hours.amOut } : { in: punches.amIn, out: punches.amOut };
  // Morning off but at work in the afternoon: the device may file the arrival as a morning clock-in.
  const pmArrival = excused.am && punches.pmIn === null ? punches.amIn : punches.pmIn;
  const pm = excused.pm ? { in: hours.pmIn, out: hours.pmOut } : { in: pmArrival, out: punches.pmOut };
  const amNone = am.in === null && am.out === null;
  const pmNone = pm.in === null && pm.out === null;
  if (amNone && pmNone) {
    return { status: 'ABSENT', ...none };
  }
  const lateMinutes = after(am.in, hours.amIn) + after(pm.in, hours.pmIn);
  const undertimeMinutes = before(am.out, hours.amOut) + before(pm.out, hours.pmOut);
  const halfMissing =
    (!amNone && (am.in === null || am.out === null)) || (!pmNone && (pm.in === null || pm.out === null));
  const status: DtrDayStatus = halfMissing ? 'INCOMPLETE' : amNone || pmNone ? 'HALF_ABSENT' : 'OK';
  return { status, lateMinutes, undertimeMinutes, late: lateMinutes > 0 };
}

export const DTR_STATUS_LABELS: Record<DtrDayStatus, string> = {
  OK: '',
  ABSENT: 'Absent',
  HALF_ABSENT: 'Half day absent',
  INCOMPLETE: 'Missing punch',
  NOT_UPLOADED: 'No biometric data yet',
  DAY_OFF: 'Day off',
  HOLIDAY: 'Holiday',
  TRAVEL: 'Travel / locator slip',
  LEAVE: 'On leave',
};

/**
 * Which half a half-day leave covers. The leave form doesn't say, so the punches tell (Ace, 2026-12-16):
 * someone on duty in the morning has no afternoon check-in, so the leave is the afternoon; someone on
 * duty in the afternoon has no morning check-out, so the leave is the morning. Morning if unclear.
 */
export function halfDayLeavePart(punches: Punches | null): 'AM' | 'PM' {
  if (punches === null || punches.amOut === null) {
    return 'AM';
  }
  return punches.pmIn === null ? 'PM' : 'AM';
}
