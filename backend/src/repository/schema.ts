/**
 * Sheet definitions. Column order is used when a sheet is first created; afterwards columns are
 * mapped by header name, so reordering columns by hand is harmless. Every cell is stored as text.
 */
export const TABLES = {
  Employees: {
    id: 'employee_id',
    columns: [
      'employee_id', 'email', 'last_name', 'first_name', 'middle_name', 'division_id', 'position', 'salary',
      'employment_type', 'roles', 'signature_file_id', 'is_active', 'created_at', 'updated_at', 'version', 'solo_parent', 'work_schedule',
      // AC-No. on the biometric device (set on the first upload).
      'biometric_id',
      // Soft delete: a removed account is hidden from People and cannot sign in; its history stays.
      'removed_at', 'removed_by',
    ],
  },
  Divisions: { id: 'division_id', columns: ['division_id', 'code', 'name', 'chief_employee_id', 'no_chief', 'is_active'] },
  Applications: {
    id: 'application_id',
    columns: [
      'application_id', 'applicant_id', 'filed_on', 'filed_at', 'office', 'division_id', 'last_name', 'first_name', 'middle_name',
      'position', 'salary', 'leave_type', 'leave_type_other', 'details_json', 'dates_json', 'working_days', 'commutation', 'credit_days',
      'flow_json', 'current_step', 'status', 'hr_remarks', 'filed_by', 'closed_at', 'cancel_reason', 'pdf_file_id',
      'idempotency_key', 'updated_at', 'version',
    ],
  },
  Signatures: {
    id: 'signature_id',
    columns: [
      'signature_id', 'application_id', 'step_index', 'section', 'signatory', 'signer_id', 'signer_title', 'method',
      'decision', 'data_json', 'signed_at', 'recorded_by', 'withdrawn_at',
    ],
  },
  OicAssignments: {
    id: 'assignment_id',
    columns: ['assignment_id', 'employee_id', 'start_date', 'end_date', 'remarks', 'created_by', 'created_at', 'deleted_at'],
  },
  /** removed = '1': a yearly holiday (shared/holidays.ts) that is not a holiday that year. */
  Holidays: { id: 'date', columns: ['date', 'name', 'removed'] },
  LeaveCredits: {
    id: 'employee_id',
    // spl_left / fl_left / wellness_left: days of that year's allowance still left on as_of (from HR's summary); blank = not given.
    columns: ['employee_id', 'as_of', 'vl_balance', 'sl_balance', 'updated_by', 'updated_at', 'spl_left', 'fl_left', 'wellness_left'],
  },
  CocEntries: {
    id: 'entry_id',
    columns: ['entry_id', 'employee_id', 'earned_on', 'hours', 'reference', 'created_by', 'created_at', 'deleted_at', 'overtime_hours', 'rate', 'note'],
  },
  /** Work schedule changes: from `effective_from` (a Monday) the person works `schedule`. */
  ScheduleChanges: {
    id: 'entry_id',
    columns: ['entry_id', 'employee_id', 'effective_from', 'schedule', 'created_by', 'created_at', 'deleted_at'],
  },
  /** Tardiness and undertime HR records per month, deducted from VL (CSC MC No. 16, s. 2010). */
  Tardiness: {
    id: 'entry_id',
    columns: ['entry_id', 'employee_id', 'month', 'minutes', 'remarks', 'created_by', 'created_at', 'deleted_at'],
  },
  /** Each biometric report HR uploaded. */
  BiometricUploads: {
    id: 'upload_id',
    columns: ['upload_id', 'file_name', 'date_from', 'date_to', 'people', 'days', 'uploaded_by', 'uploaded_at'],
  },
  /**
   * One row per person per day: times in and out ('HH:MM', '' = no punch). day_id is "<employee_id>|<date>".
   * corrected_by is set when HR typed the times by hand (e.g. from the logbook); uploads then leave the day
   * alone. corrected_fields lists the times HR changed (printed in bold on the DTR).
   */
  AttendanceDays: {
    id: 'day_id',
    columns: [
      'day_id', 'employee_id', 'date', 'am_in', 'am_out', 'pm_in', 'pm_out', 'upload_id',
      'corrected_by', 'correction_reason', 'corrected_at', 'corrected_fields', 'updated_at',
    ],
  },
  /** Travel Orders and Locator Slips staff type in for days out of the office (kind TRAVEL_ORDER or LOCATOR_SLIP). */
  TravelMarks: {
    id: 'mark_id',
    columns: ['mark_id', 'employee_id', 'kind', 'number', 'date_from', 'date_to', 'part', 'purpose', 'created_by', 'created_at', 'deleted_at'],
  },
  /** Central Office memos setting office-wide hours for some dates (schedule MEMO_8_TO_5), over everyone's own schedule. */
  OfficeHours: {
    id: 'entry_id',
    columns: ['entry_id', 'date_from', 'date_to', 'schedule', 'memo', 'created_by', 'created_at', 'deleted_at'],
  },
  Settings: { id: 'key', columns: ['key', 'value', 'updated_by', 'updated_at'] },
  AuditLog: { id: 'log_id', columns: ['log_id', 'at', 'actor_id', 'actor_email', 'action', 'entity_id', 'detail_json'] },
} as const;

export type TableName = keyof typeof TABLES;
export type ColumnOf<T extends TableName> = (typeof TABLES)[T]['columns'][number];
export type RowOf<T extends TableName> = Record<ColumnOf<T>, string>;
export const TABLE_NAMES = Object.keys(TABLES) as TableName[];
