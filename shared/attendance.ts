/*
 * Attendance (DTR) part 1: HR uploads the biometric device's report and the app saves each person's
 * time in and out per day.
 *
 * The ZKTeco report has one row per person per half-day: "Morning" or "Afternoon", with the Clock In
 * and Clock Out the device software picked. People are matched by AC-No., the number they use on the
 * device; the app keeps it as the person's Biometric ID. The report's own On duty / Off duty, Late and
 * Early columns are ignored: they come from the device's settings, not the office's real hours.
 */
import { z } from 'zod';
import type { EmploymentType, WorkSchedule } from './constants';
import type { DtrDayStatus } from './dtrRules';
import { isValidIsoDate } from './dates';

const isoDate = z.string().refine(isValidIsoDate, 'Use a valid date');

/** One half-day from the report. */
export interface BiometricRow {
  /** Line in the file (the header is line 1), for messages. */
  line: number;
  /** AC-No.: the person's number on the device. */
  acNo: string;
  /** The name as typed on the device (only shown to HR, never matched blindly). */
  name: string;
  /** 'YYYY-MM-DD' */
  date: string;
  part: 'AM' | 'PM';
  /** 'HH:MM' (24-hour), or '' when there is no punch. */
  clockIn: string;
  clockOut: string;
}

export interface ReadBiometricResult {
  rows: BiometricRow[];
  /** Lines that could not be read, with the reason. */
  problems: string[];
}

/** Header names in the report (any case, spaces and dots ignored) → our field. */
const HEADERS: Record<string, keyof Omit<BiometricRow, 'line'> | 'timetable'> = {
  acno: 'acNo',
  name: 'name',
  date: 'date',
  timetable: 'timetable',
  clockin: 'clockIn',
  clockout: 'clockOut',
};
const key = (header: string) => header.toLowerCase().replace(/[^a-z]/g, '');

/** '27/11/2026' (day first, as the device writes it) → '2026-11-27', or null. */
export function deviceDate(text: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text.trim());
  if (!m) {
    return null;
  }
  const iso = `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(iso) ? iso : null;
}

/** '7:40' or '07:40' → '07:40'; '' stays ''; anything else is null. */
export function deviceTime(text: string): string | null {
  const t = text.trim();
  if (t === '') {
    return '';
  }
  const m = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) {
    return null;
  }
  return `${m[1]!.padStart(2, '0')}:${m[2]}`;
}

/** Morning → AM, Afternoon → PM. */
function partOf(text: string): 'AM' | 'PM' | null {
  const t = text.trim().toLowerCase();
  if (t.startsWith('morn') || t === 'am') {
    return 'AM';
  }
  if (t.startsWith('after') || t === 'pm') {
    return 'PM';
  }
  return null;
}

/** Rows of text (from the .xls or a CSV of it) → half-days. */
export function readBiometricTable(table: string[][]): ReadBiometricResult {
  const headerAt = table.findIndex(
    (r) => r.some((c) => key(c) === 'acno') && r.some((c) => key(c) === 'clockin'),
  );
  if (headerAt === -1) {
    return {
      rows: [],
      problems: ['No header row with "AC-No." and "Clock In" was found. Is this the attendance report?'],
    };
  }
  const cols = new Map<string, number>();
  (table[headerAt] as string[]).forEach((c, i) => {
    const field = HEADERS[key(c)];
    if (field && !cols.has(field)) {
      cols.set(field, i);
    }
  });
  const missing = ['acNo', 'date', 'timetable', 'clockIn', 'clockOut'].filter((f) => !cols.has(f));
  if (missing.length > 0) {
    return { rows: [], problems: [`The report is missing these columns: ${missing.join(', ')}.`] };
  }
  const cell = (r: string[], field: string) => (r[cols.get(field) ?? -1] ?? '').trim();

  const rows: BiometricRow[] = [];
  const problems: string[] = [];
  table.slice(headerAt + 1).forEach((r, i) => {
    const line = headerAt + i + 2;
    if (r.every((c) => c.trim() === '')) {
      return;
    }
    const acNo = cell(r, 'acNo');
    const date = deviceDate(cell(r, 'date'));
    const part = partOf(cell(r, 'timetable'));
    const clockIn = deviceTime(cell(r, 'clockIn'));
    const clockOut = deviceTime(cell(r, 'clockOut'));
    const bad = [
      acNo === '' && 'no AC-No.',
      date === null && `date "${cell(r, 'date')}" is not day/month/year`,
      part === null && `timetable "${cell(r, 'timetable')}" is not Morning or Afternoon`,
      clockIn === null && `clock in "${cell(r, 'clockIn')}" is not a time`,
      clockOut === null && `clock out "${cell(r, 'clockOut')}" is not a time`,
    ].filter((p): p is string => typeof p === 'string');
    if (bad.length > 0) {
      problems.push(`Line ${line}: ${bad.join('; ')}`);
      return;
    }
    rows.push({
      line,
      acNo,
      name: cell(r, 'name'),
      date: date as string,
      part: part as 'AM' | 'PM',
      clockIn: clockIn as string,
      clockOut: clockOut as string,
    });
  });
  return { rows, problems };
}

// ---------- api_uploadAttendance ----------

const time = z.string().regex(/^$|^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');

export const biometricRowInput = z.object({
  acNo: z.string().trim().min(1).max(20),
  name: z.string().trim().max(120),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  part: z.enum(['AM', 'PM']),
  clockIn: time,
  clockOut: time,
});

/** HR's choice for one AC-No.: link it to this person (or leave it unlinked with null). */
/** A link's employeeId meaning "add this AC-No. as a new person, named as on the device". */
export const NEW_PERSON = 'NEW';

export const biometricLinkInput = z.object({
  acNo: z.string().trim().min(1).max(20),
  employeeId: z.string().min(1).max(60).nullable(),
});

/** Preview with apply: false (nothing saved), then save with apply: true. */
export const uploadAttendanceInput = z.object({
  apply: z.boolean(),
  fileName: z.string().trim().max(200),
  rows: z
    .array(biometricRowInput)
    .min(1, 'The file has no attendance rows')
    .max(8000, 'Upload at most one month at a time'),
  links: z.array(biometricLinkInput).max(1000).default([]),
});
export type UploadAttendanceInput = z.input<typeof uploadAttendanceInput>;

/** How an AC-No. was matched to a person. */
export type BiometricMatch =
  /** The person already has this Biometric ID. */
  | 'LINKED'
  /** HR picked the person in this upload (saved as their Biometric ID on save). */
  | 'CHOSEN'
  /** Not linked yet; the name in the file looks like this person. HR confirms. */
  | 'SUGGESTED'
  /** HR chose "Add as new person": saving creates them from the device name and links the AC-No. */
  | 'NEW'
  /** Nobody: these rows are skipped. */
  | 'NONE';

export interface BiometricPersonPreview {
  acNo: string;
  nameInFile: string;
  match: BiometricMatch;
  employeeId: string | null;
  employeeName: string;
  /** Days in the file for this AC-No. */
  days: number;
  /** Days with at least one punch. */
  daysWithPunches: number;
}

export interface AttendanceUploadResult {
  saved: boolean;
  dateFrom: string;
  dateTo: string;
  people: BiometricPersonPreview[];
  /** Days that will be (or were) saved, for people who are linked. */
  daysToSave: number;
  /** Problems that stop the save, e.g. two AC-Nos. picked for one person. */
  problems: string[];
}

export interface AttendanceUploadDto {
  uploadId: string;
  fileName: string;
  dateFrom: string;
  dateTo: string;
  people: number;
  days: number;
  uploadedBy: string;
  uploadedAt: string;
}

// ---------- api_dtr, api_dtrFormHtml, api_dtrFormPdf ----------

const monthText = z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/, 'Choose a month');
const personId = z.string().min(1).max(60);

/** A month of someone's DTR. No employeeId: the caller's own (anyone else's needs HR). */
/**
 * Regular staff print a monthly DTR; everyone else (COS/JO) prints one per quincena: days 1-15 and
 * 16 to the end of the month (Ace, 2026-12-17).
 */
export const DTR_HALVES = ['FIRST', 'SECOND'] as const;
export type DtrHalf = (typeof DTR_HALVES)[number];

/** "1-15" or "16-31" for the month. */
export function halfLabel(month: string, half: DtrHalf): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return half === 'FIRST' ? '1-15' : `16-${last}`;
}

export function inHalf(date: string, half: DtrHalf): boolean {
  const day = Number(date.slice(8, 10));
  return half === 'FIRST' ? day <= 15 : day >= 16;
}

/** Monthly for regular staff, a quincena for everyone else. */
export function printsByQuincena(employmentType: EmploymentType): boolean {
  return employmentType !== 'REGULAR';
}

export const dtrQuery = z.object({
  employeeId: personId.optional(),
  month: monthText,
  /** The quincena to print, for staff who are not regular (ignored for regular staff). */
  half: z.enum(DTR_HALVES).optional(),
});

export interface DtrDayDto {
  date: string;
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
  schedule: WorkSchedule;
  holidayName: string;
  amIn: string;
  amOut: string;
  pmIn: string;
  pmOut: string;
  status: DtrDayStatus;
  lateMinutes: number;
  undertimeMinutes: number;
  late: boolean;
  /** Travel Orders and Locator Slips covering this day. */
  marks: { kind: TravelKind; number: string; part: DayPart }[];
  /** Leave applications covering this day (only approved ones excuse the day). */
  leave: DtrLeave[];
  /** Set when HR corrected the day's punches by hand. */
  correction: { by: string; reason: string } | null;
  /** The times HR changed by hand; the DTR shows them in bold so they stand out from the device's. */
  correctedTimes: PunchField[];
}

export const PUNCH_FIELDS = ['amIn', 'amOut', 'pmIn', 'pmOut'] as const;
export type PunchField = (typeof PUNCH_FIELDS)[number];

export interface DtrLeave {
  applicationId: string;
  /** 'VL', 'SL', … */
  code: string;
  /** "Vacation Leave", or what was typed for Others. */
  label: string;
  /** The half it covers for a half-day leave; WHOLE_DAY otherwise. */
  part: DayPart;
  /** Signed by everyone (or approved). False: filed but still being signed: shown, not counted. */
  approved: boolean;
}

export interface DtrDto {
  employeeId: string;
  name: string;
  position: string;
  divisionName: string;
  /** Short name (e.g. AFD), for tables on small screens. */
  divisionCode: string;
  /** Regular staff print monthly; COS/JO print by quincena. */
  employmentType: EmploymentType;
  month: string;
  days: DtrDayDto[];
  totals: {
    lateMinutes: number;
    undertimeMinutes: number;
    /** Whole days; a half-day absence counts 0.5. */
    absentDays: number;
    lateDays: number;
    missingPunchDays: number;
    /** Approved leave on workdays; a half day counts 0.5. */
    leaveDays: number;
  };
  /** True if the person has no Biometric ID yet (HR links it on the upload page). */
  notLinked: boolean;
  /** Travel Orders and Locator Slips that touch this month. */
  marks: TravelMarkDto[];
}

// ---------- Travel Orders and Locator Slips ----------

export const TRAVEL_KINDS = ['TRAVEL_ORDER', 'LOCATOR_SLIP'] as const;
export type TravelKind = (typeof TRAVEL_KINDS)[number];
export const DAY_PARTS = ['WHOLE_DAY', 'AM', 'PM'] as const;
export type DayPart = (typeof DAY_PARTS)[number];

export const TRAVEL_KIND_LABELS: Record<TravelKind, string> = {
  TRAVEL_ORDER: 'Travel Order',
  LOCATOR_SLIP: 'Locator Slip',
};
/** As printed on CS Form 48: "T.O. No. 2026-123". */
export const TRAVEL_KIND_SHORT: Record<TravelKind, string> = { TRAVEL_ORDER: 'T.O.', LOCATOR_SLIP: 'L.S.' };
export const DAY_PART_LABELS: Record<DayPart, string> = {
  WHOLE_DAY: 'Whole day',
  AM: 'Morning',
  PM: 'Afternoon',
};

/** api_addTravelMark. No employeeId: the caller's own. */
export const saveTravelMarkInput = z
  .object({
    employeeId: personId.optional(),
    kind: z.enum(TRAVEL_KINDS),
    number: z.string().trim().min(1, 'Type the number').max(60),
    dateFrom: isoDate,
    dateTo: isoDate,
    part: z.enum(DAY_PARTS).default('WHOLE_DAY'),
    purpose: z.string().trim().max(200).optional(),
  })
  .refine((m) => m.dateTo >= m.dateFrom, { path: ['dateTo'], message: 'Must be on or after the first day' })
  .refine((m) => (Date.parse(m.dateTo) - Date.parse(m.dateFrom)) / 86_400_000 <= 62, {
    path: ['dateTo'],
    message: 'At most two months at a time',
  })
  .refine((m) => m.part === 'WHOLE_DAY' || m.dateFrom === m.dateTo, {
    path: ['part'],
    message: 'Morning or afternoon only for a single day',
  });
export type SaveTravelMarkInput = z.input<typeof saveTravelMarkInput>;

export interface TravelMarkDto {
  markId: string;
  kind: TravelKind;
  number: string;
  dateFrom: string;
  dateTo: string;
  part: DayPart;
  purpose: string;
  createdBy: string;
  createdAt: string;
}

// ---------- HR tools: corrections, month summary, tardiness ----------

/** api_correctDay (HR). Blank = no punch. */
export const correctDayInput = z.object({
  employeeId: personId,
  date: isoDate,
  amIn: time,
  amOut: time,
  pmIn: time,
  pmOut: time,
  reason: z.string().trim().min(1, 'Say why (e.g. forgot to punch out, per logbook)').max(200),
});
export type CorrectDayInput = z.infer<typeof correctDayInput>;

/** api_attendanceSummary: one row per active person. */
export interface AttendanceSummaryRow {
  employeeId: string;
  name: string;
  divisionName: string;
  /** Short name (e.g. AFD), for tables on small screens. */
  divisionCode: string;
  employmentType: 'REGULAR' | 'COS';
  linked: boolean;
  lateMinutes: number;
  undertimeMinutes: number;
  lateDays: number;
  absentDays: number;
  missingPunchDays: number;
  leaveDays: number;
  /** Minutes already sent to leave credits for this month from the DTR (null = not sent). */
  sentMinutes: number | null;
}

/** api_sendDtrTardiness: the month's late + undertime to each regular person's leave credits. */
export const sendTardinessInput = z.object({ month: monthText });
export const monthInput = z.object({ month: monthText });
export const removeTravelMarkInput = z.object({ markId: z.string().min(1).max(60) });

export interface SendTardinessResult {
  /** People whose minutes were recorded (or updated). */
  sent: number;
  /** People with nothing to deduct, COS staff (no VL) and people not linked to the device. */
  skipped: number;
}
