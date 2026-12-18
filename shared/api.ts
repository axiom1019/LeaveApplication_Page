import type { ApplicationStatus, EmploymentType, PersonSchedule, WorkSchedule, ErrorCode, LeaveCreditsMode, Role, Section, SignMethod, Signatory, StepSignatory } from './constants';
import type { LeaveTypeCode } from './leaveTypes';
import type { ScheduleChange } from './schedule';
import type { z } from 'zod';
import type * as S from './schemas';
import type * as A from './attendance';
import type { HolidayItem } from './holidays';

export type ApiError = { code: ErrorCode; message: string; details?: unknown };
export type ApiResult<T> = { ok: true; data: T; requestId: string } | { ok: false; error: ApiError; requestId: string };

export interface EmployeeDto {
  employeeId: string;
  email: string;
  lastName: string;
  firstName: string;
  middleName: string;
  fullName: string;
  divisionId: string;
  divisionName: string;
  /** Short name (e.g. AFD), for tables on small screens. */
  divisionCode: string;
  position: string;
  salary: string;
  employmentType: EmploymentType;
  soloParent: boolean;
  workSchedule: PersonSchedule;
  roles: Role[];
  isActive: boolean;
  /** HR removed the account (soft delete): hidden from People unless "Show removed" is ticked. */
  removed: boolean;
  hasSignature: boolean;
  version: number;
}

export interface DivisionDto {
  divisionId: string;
  code: string;
  name: string;
  chiefEmployeeId: string;
  chiefName: string;
  noChief: boolean;
  isActive: boolean;
}

export interface SettingsDto {
  agencyName: string;
  agencyAddress: string;
  signatoryFlow: { signatory: Signatory; section: Section }[];
  leaveCreditsMode: LeaveCreditsMode;
  pilotDivisionIds: string[];
  esignEnabled: boolean;
  hrNotifyEmail: string;
  /** Staff may correct their own name, position and salary under My profile. */
  profileSelfEdit: boolean;
  /** The Chief Administrative Officer also recommends (7.B), after the Supervising AO. */
  caoRecommends: boolean;
}

export interface Me {
  employee: EmployeeDto;
  /** Roles plus the derived ones: OIC (assigned for today) and OWNER (deploying account). */
  isOicToday: boolean;
  /** The person's work schedule changes (their usual schedule is employee.workSchedule). */
  scheduleChanges: ScheduleChange[];
  isOwner: boolean;
  /** What the person may do: their roles, with the office account's VIEWER (or ADMIN on a new install). */
  roles: Role[];
  /** Signs something: has a signatory role, chairs a division, or has been named OIC. */
  isSignatory: boolean;
  canFile: boolean;
  cannotFileReason: string;
  inboxCount: number;
}

export interface SessionState {
  initialized: boolean;
  /** Signed in (govmail recognised automatically, or a valid session token). */
  me: Me | null;
  /** Google account the browser is signed in with, when Google shares it (govmail only). */
  googleEmail: string;
  /** Set when that Google account is not registered. */
  denied: boolean;
  environment: string;
  privacy: { text: string; approved: boolean; version: string };
}

export interface BootstrapDto {
  settings: SettingsDto;
  holidays: { date: string; name: string }[];
  today: string;
}

export interface ApplicationSummary {
  applicationId: string;
  filedOn: string;
  applicantId: string;
  applicantName: string;
  divisionName: string;
  /** Short name (e.g. AFD), for tables on small screens. */
  divisionCode: string;
  leaveType: LeaveTypeCode;
  leaveTypeLabel: string;
  inclusiveDates: string;
  firstDate: string;
  workingDays: number;
  status: ApplicationStatus;
  statusLabel: string;
  /** Who it is waiting for, e.g. "Division Chief (Juan Dela Cruz)". Empty when not pending. */
  waitingFor: string;
}

export interface SignatureDto {
  signerName: string;
  signerTitle: string;
  method: SignMethod;
  decision: string;
  reason: string;
  credits: z.infer<typeof S.creditsCert> | null;
  daysWithPay: string;
  daysWithoutPay: string;
  othersSpecify: string;
  signedAt: string;
  recordedByName: string;
}

export interface StepDto {
  index: number;
  signatory: StepSignatory;
  section: Section;
  label: string;
  /** Who is expected to sign (name and title), or a note when nobody is assigned. */
  assignee: string;
  state: 'DONE' | 'CURRENT' | 'WAITING' | 'SKIPPED';
  signature: SignatureDto | null;
}

/** HR leave calendar: one month, staff by division, the leave on each working day. */
export interface LeaveCalendarDto {
  /** 'YYYY-MM'. */
  month: string;
  /** Monday to Friday of the month; holidays carry their name. */
  days: { date: string; holiday: string }[];
  people: {
    employeeId: string;
    /** "LASTNAME, Firstname M." */
    name: string;
    position: string;
    divisionId: string;
    divisionCode: string;
    divisionName: string;
    employmentType: EmploymentType;
    isActive: boolean;
    /** One entry per working day on leave in the month. */
    days: { date: string; applicationId: string; half: boolean }[];
  }[];
  /** The applications behind the entries, for the pop-up. */
  applications: Record<string, Pick<ApplicationSummary, 'applicationId' | 'leaveType' | 'leaveTypeLabel' | 'inclusiveDates' | 'workingDays' | 'status' | 'statusLabel' | 'filedOn'>>;
}

export interface CreditsLeftRow {
  label: string;
  unit: 'days' | 'hours';
  /** Left before this application (other pending applications already taken off). */
  before: number;
  thisApplication: number;
  after: number;
  /** Set when there is no balance on record, so the numbers mean nothing. */
  note: string;
}

export interface ApplicationDetail extends ApplicationSummary {
  version: number;
  office: string;
  lastName: string;
  firstName: string;
  middleName: string;
  position: string;
  salary: string;
  leaveTypeOther: string;
  details: z.infer<typeof S.leaveDetails>;
  dates: string[];
  commutation: 'REQUESTED' | 'NOT_REQUESTED';
  steps: StepDto[];
  hrRemarks: string;
  cancelReason: string;
  /** Prefill for 7.A when leave credits are tracked in the app. */
  creditsPrefill: z.infer<typeof S.creditsCert> | null;
  /** What the applicant has left of the credits this leave uses, so signatories can see it. */
  creditsLeft: CreditsLeftRow[];
  can: {
    cancel: boolean;
    /** The caller can sign the current step themselves. */
    sign: boolean;
    esign: boolean;
    /** HR can record a hand signature already on paper for the current step. */
    recordPaper: boolean;
    withdraw: boolean;
    file: boolean;
    /** HR can record Central Office's decision on forwarded leave. */
    centralOffice: boolean;
  };
}

export interface OicDto {
  assignmentId: string;
  employeeId: string;
  employeeName: string;
  startDate: string;
  endDate: string;
  remarks: string;
  createdBy: string;
}

export type CreditCode = 'VL' | 'SL' | 'FL' | 'SPL' | 'SOLO' | 'CTO' | 'WELLNESS';

/** One row of a leave credits table. Figures are working days. */
export interface CreditLine {
  code: CreditCode;
  label: string;
  /** Balance on record plus monthly earnings (VL, SL), the yearly allowance (FL, SPL, Wellness), or unexpired COC (CTO). */
  earned: number;
  /** Approved leave already taken from it. */
  used: number;
  /** Leave filed and not yet decided or filed by HR. */
  onHold: number;
  available: number;
  note: string;
}

export interface CreditsDto {
  employeeId: string;
  employeeName: string;
  divisionName: string;
  /** Short name (e.g. AFD), for tables on small screens. */
  divisionCode: string;
  employmentType: EmploymentType;
  /** Date of the VL/SL balance HR entered from the leave card; '' if none yet. */
  asOf: string;
  vlBalance: number;
  slBalance: number;
  /** Days of the yearly SPL, forced leave and wellness allowance left on asOf (HR's summary); null = not given. */
  splLeft: number | null;
  flLeft: number | null;
  wellnessLeft: number | null;
  lines: CreditLine[];
}

/** A Central Office memo setting 8:00 AM to 5:00 PM for everyone on some dates. */
export interface OfficeHoursDto {
  entryId: string;
  dateFrom: string;
  dateTo: string;
  memo: string;
  createdAt: string;
}

/** One person's work schedule for a week (HR's weekly schedule page). */
export interface WeekScheduleRow {
  employeeId: string;
  employeeName: string;
  divisionName: string;
  /** Short name (e.g. AFD), for tables on small screens. */
  divisionCode: string;
  usual: PersonSchedule;
  schedule: PersonSchedule;
  /** True when this week's schedule was set for this very week (not carried over). */
  setThisWeek: boolean;
}

/** One spreadsheet row for "Import staff and credits"; every cell is text, blanks keep what is on record. */
export interface ImportStaffRow {
  lastName?: string;
  firstName?: string;
  middleName?: string;
  email?: string;
  division?: string;
  position?: string;
  salary?: string;
  employmentType?: string;
  vlBalance?: string;
  slBalance?: string;
  asOf?: string;
  schedule?: string;
  soloParent?: string;
  cocHours?: string;
  splLeft?: string;
  flLeft?: string;
  wellnessLeft?: string;
}

/** api_exportData: the JSON file saved in the private "Data exports" Drive folder, and the rows per tab. */
export interface ExportResult {
  fileName: string;
  fileId: string;
  counts: Record<string, number>;
}

export interface ImportRowResult {
  /** Spreadsheet row number (the header is row 1). */
  row: number;
  name: string;
  email: string;
  action: 'ADD' | 'UPDATE' | 'ERROR';
  problems: string[];
  details: string;
}

/** A month's late and undertime HR recorded, and the VL it takes. */
export interface TardinessDto {
  entryId: string;
  employeeId: string;
  month: string;
  minutes: number;
  remarks: string;
  days: number;
}

/**
 * One transaction in a leave credit's history: what was earned or deducted on a date, and what was left
 * after it. Figures are working days (CTO too: 8 COC hours make a day). Leave filed and not yet decided
 * is on hold: it already counts against the balance, as it does in the credits table.
 */
export interface CreditTransaction {
  date: string;
  description: string;
  /** The leave application number; '' if none. */
  reference: string;
  earned: number;
  deducted: number;
  /** What is left after this transaction. */
  balance: number;
  onHold: boolean;
}

/** Transaction details: one entry per line of the credits table, same order. */
export interface CreditHistoryDto {
  code: CreditLine['code'];
  label: string;
  /** Where the history starts (e.g. "From the leave card balance as of ..."). */
  note: string;
  transactions: CreditTransaction[];
}

export interface CocDto {
  entryId: string;
  employeeId: string;
  earnedOn: string;
  hours: number;
  reference: string;
  expiresOn: string;
  remainingHours: number;
  /** EARNED: COC from overtime. DEDUCTED: hours HR took off by hand. */
  kind: 'EARNED' | 'DEDUCTED';
  /** Hours of overtime rendered, when the COC was worked out from overtime; null otherwise. */
  overtimeHours: number | null;
  /** 1 (working day) or 1.5 (weekend, holiday, day off), with overtimeHours. */
  rate: number | null;
  /** Why fewer hours counted than were worked out (the 40 or 120-hour cap); '' if none. */
  note: string;
}

/** One row on the back of a Certificate of COC Earned: a CTO (or HR deduction) taken from it. */
export interface CocCertificateUse {
  date: string;
  /** The leave application number, or HR's reference for a deduction. */
  reference: string;
  usedHours: number;
  remainingHours: number;
}

/** A Certificate of COC Earned (Annex A of CSC-DBM JC No. 2, s. 2004) for one person and month. */
export interface CocCertificateDto {
  employeeId: string;
  employeeName: string;
  /** 'YYYY-MM' */
  month: string;
  /** COC earned in the month. */
  hours: number;
  /** The last day of the month; the certificate is issued then. */
  dateIssued: string;
  /** False while the month is not over yet. */
  issued: boolean;
  validUntil: string;
  uses: CocCertificateUse[];
  remainingHours: number;
}

export interface AuditDto {
  at: string;
  actor: string;
  action: string;
  entityId: string;
  detail: string;
}

type In<T extends z.ZodType> = z.input<T>;
type Empty = Record<string, never>;

/** [input, output] per API function. The session token is added to every input by the client. */
export interface ApiContract {
  api_session: [Empty, SessionState];
  api_requestCode: [In<typeof S.requestCodeInput>, { sent: true }];
  api_verifyCode: [In<typeof S.verifyCodeInput>, { token: string; me: Me }];
  api_signOut: [Empty, { ok: true }];
  api_bootstrap: [Empty, BootstrapDto];
  api_myApplications: [Empty, ApplicationSummary[]];
  api_fileLeave: [In<typeof S.fileLeaveInput>, ApplicationDetail];
  api_getApplication: [In<typeof S.applicationRef>, ApplicationDetail];
  api_cancelApplication: [In<typeof S.cancelInput>, ApplicationDetail];
  api_formHtml: [In<typeof S.applicationRef>, { html: string; fileName: string }];
  api_formPdf: [In<typeof S.applicationRef>, { base64: string; fileName: string }];
  api_inbox: [Empty, ApplicationSummary[]];
  api_sign: [In<typeof S.signInput>, ApplicationDetail];
  api_recordPaperSignature: [In<typeof S.recordPaperInput>, ApplicationDetail];
  api_withdrawSignature: [In<typeof S.applicationRef>, ApplicationDetail];
  api_fileApplication: [In<typeof S.fileApplicationInput>, ApplicationDetail];
  api_recordCentralOffice: [In<typeof S.centralOfficeInput>, ApplicationDetail];
  api_listApplications: [In<typeof S.listApplicationsInput>, ApplicationSummary[]];
  api_leaveCalendar: [In<typeof S.monthRef>, LeaveCalendarDto];
  api_listEmployees: [Empty, EmployeeDto[]];
  api_saveEmployee: [In<typeof S.saveEmployeeInput>, EmployeeDto];
  api_removeEmployee: [In<typeof S.removeEmployeeInput>, EmployeeDto];
  api_listDivisions: [Empty, DivisionDto[]];
  api_saveDivision: [In<typeof S.saveDivisionInput>, DivisionDto];
  api_listHolidays: [Empty, HolidayItem[]];
  api_saveHoliday: [In<typeof S.saveHolidayInput>, HolidayItem[]];
  api_deleteHoliday: [In<typeof S.deleteHolidayInput>, HolidayItem[]];
  api_listOic: [Empty, OicDto[]];
  api_saveOic: [In<typeof S.saveOicInput>, OicDto[]];
  api_deleteOic: [In<typeof S.deleteOicInput>, OicDto[]];
  api_getSettings: [Empty, SettingsDto];
  api_saveSettings: [In<typeof S.settingsInput>, SettingsDto];
  api_myCredits: [Empty, CreditsDto];
  api_listCredits: [Empty, CreditsDto[]];
  api_saveCredits: [In<typeof S.saveCreditsInput>, CreditsDto[]];
  api_listCoc: [In<typeof S.employeeRef>, CocDto[]];
  api_saveCoc: [In<typeof S.saveCocInput>, CocDto[]];
  api_deleteCoc: [In<typeof S.deleteCocInput>, CocDto[]];
  api_myCoc: [Empty, CocDto[]];
  api_myCreditHistory: [Empty, CreditHistoryDto[]];
  api_creditHistory: [In<typeof S.employeeRef>, CreditHistoryDto[]];
  api_leaveAppliedOf: [In<typeof S.employeeRef>, ApplicationSummary[]];
  api_myCocCertificates: [Empty, CocCertificateDto[]];
  api_listCocCertificates: [In<typeof S.employeeRef>, CocCertificateDto[]];
  api_cocCertificateHtml: [In<typeof S.cocCertificateRef>, { html: string; fileName: string }];
  api_importStaff: [In<typeof S.importStaffInput>, ImportRowResult[]];
  api_weekSchedules: [In<typeof S.weekRef>, WeekScheduleRow[]];
  api_saveWeekSchedules: [In<typeof S.saveWeekSchedulesInput>, WeekScheduleRow[]];
  api_listOfficeHours: [Empty, OfficeHoursDto[]];
  api_saveOfficeHours: [In<typeof S.saveOfficeHoursInput>, OfficeHoursDto[]];
  api_removeOfficeHours: [In<typeof S.removeOfficeHoursInput>, OfficeHoursDto[]];
  api_listTardiness: [In<typeof S.employeeRef>, TardinessDto[]];
  api_saveTardiness: [In<typeof S.saveTardinessInput>, TardinessDto[]];
  api_deleteTardiness: [In<typeof S.deleteTardinessInput>, TardinessDto[]];
  api_uploadSignature: [In<typeof S.uploadSignatureInput>, { ok: true }];
  api_mySignature: [Empty, { pngBase64: string | null }];
  api_saveMyProfile: [In<typeof S.saveMyProfileInput>, EmployeeDto];
  api_audit: [In<typeof S.auditInput>, AuditDto[]];
  api_exportData: [Empty, ExportResult];
  api_uploadAttendance: [In<typeof A.uploadAttendanceInput>, A.AttendanceUploadResult];
  api_listUploads: [Empty, A.AttendanceUploadDto[]];
  api_dtr: [In<typeof A.dtrQuery>, A.DtrDto];
  api_dtrFormHtml: [In<typeof A.dtrQuery>, { html: string; fileName: string }];
  api_dtrFormPdf: [In<typeof A.dtrQuery>, { base64: string; fileName: string }];
  api_addTravelMark: [In<typeof A.saveTravelMarkInput>, A.TravelMarkDto];
  api_removeTravelMark: [In<typeof A.removeTravelMarkInput>, { ok: true }];
  api_correctDay: [In<typeof A.correctDayInput>, { ok: true }];
  api_attendanceSummary: [In<typeof A.monthInput>, A.AttendanceSummaryRow[]];
  api_sendDtrTardiness: [In<typeof A.sendTardinessInput>, A.SendTardinessResult];
}
export type ApiName = keyof ApiContract;
