import type { ApplicationDetail, ApplicationSummary, CreditsLeftRow, SettingsDto, SignatureDto, StepDto } from '@shared/api';
import { WORK_SCHEDULE_INFO, ROLE_LABELS, SECTION_LABELS, STATUS_LABELS, type EmploymentType, type Section, type WorkSchedule } from '@shared/constants';
import { formatInclusiveDates, manilaDate, manilaDateTime, normalizeDates } from '@shared/dates';
import { leaveDays, scheduleOn } from '@shared/schedule';
import { COC_RULES, ctoAvailmentProblem } from '@shared/cocRules';
import { isLeaveOfficer, managesLeaveOf, seesLeave, seesLeaveOf } from '@shared/access';
import { CREDIT_RULES, leaveType, leaveTypesFor } from '@shared/leaveTypes';
import { creditsFor } from './credits';
import type { LeaveForm, SignInput } from '@shared/schemas';
import { int } from '../repository/cells';
import type { Db, Deps } from '../platform/types';
import { audit } from './audit';
import type { Caller } from './auth';
import { AppError } from './errors';
import {
  OIC_RD_TITLE,
  activeSignatures,
  applicationRow,
  fullName,
  loadDivisions,
  loadEmployees,
  loadScheduleChanges,
  readSettings,
  signatureRow,
  toApplication,
  toOic,
  type Application,
  type Division,
  type Employee,
  type FlowStep,
  type Oic,
  type Signature, loadHolidays } from './model';
import { notifyApplicant, notifyHr, notifySigners } from './notify';

/** Everything needed to work out who may act on an application, read once per request. */
export interface Ctx {
  deps: Deps;
  db: Db;
  employees: Map<string, Employee>;
  divisions: Map<string, Division>;
  settings: SettingsDto;
  oics: Oic[];
  holidays: Set<string>;
  today: string;
}

export function loadCtx(deps: Deps): Ctx {
  const db = deps.db.get();
  return {
    deps,
    db,
    employees: loadEmployees(db),
    divisions: loadDivisions(db),
    settings: readSettings(db),
    oics: db.readAll('OicAssignments').map(toOic).filter((o) => !o.deletedAt),
    holidays: new Set(loadHolidays(db, manilaDate(deps.nowMs())).keys()),
    today: manilaDate(deps.nowMs()),
  };
}

const nowIso = (deps: Deps) => new Date(deps.nowMs()).toISOString();

// ---------------------------------------------------------------- who signs

export interface Eligible {
  employee: Employee;
  title: string;
  /** Signs as the OIC Regional Director assigned for today. */
  oic?: boolean;
}

/** OIC Regional Director assignments that cover `date`. */
export function oicOn(ctx: Ctx, date: string): Oic[] {
  return ctx.oics.filter((o) => o.startDate <= date && date <= o.endDate);
}

/**
 * People who may sign this step today. The applicant can never sign their own application.
 * Division Chief: the chief set on the applicant's division.
 * Supervising AO: anyone with that role.
 * Regional Director: the OIC whose term covers the filing date, else the OIC on duty today, else anyone with that role.
 */
export function eligibleSigners(ctx: Ctx, app: Application, step: FlowStep): Eligible[] {
  const active = (id: string) => {
    const e = ctx.employees.get(id);
    return e?.isActive ? e : undefined;
  };
  const out: Eligible[] = [];
  if (step.signatory === 'DIVISION_CHIEF') {
    const chief = active(ctx.divisions.get(app.divisionId)?.chiefEmployeeId ?? '');
    if (chief) out.push({ employee: chief, title: chief.position || ROLE_LABELS.DIVISION_CHIEF });
  } else if (step.signatory === 'SUPERVISING_AO') {
    for (const e of ctx.employees.values()) if (e.isActive && e.roles.includes('SUPERVISING_AO')) out.push({ employee: e, title: e.position || ROLE_LABELS.SUPERVISING_AO });
  } else if (step.signatory === 'CAO') {
    for (const e of ctx.employees.values()) if (e.isActive && e.roles.includes('CAO')) out.push({ employee: e, title: e.position || ROLE_LABELS.CAO });
  } else {
    // The OIC whose term covers the day the leave was filed signs in the Regional Director's place, even after
    // the term ends and even if they were named after it was filed. Leave filed outside any OIC term goes to the
    // OIC on duty today, if there is one. Otherwise (or when the OIC is the applicant) the RD signs.
    for (const date of [normalizeDates([app.filedOn])[0] ?? app.filedOn, ctx.today]) {
      for (const o of oicOn(ctx, date)) {
        const e = active(o.employeeId);
        if (e && e.employeeId !== app.applicantId && !out.some((x) => x.employee.employeeId === e.employeeId)) {
          out.push({ employee: e, title: OIC_RD_TITLE, oic: true });
        }
      }
      if (out.length) break;
    }
    if (!out.length) {
      for (const e of ctx.employees.values()) if (e.isActive && e.roles.includes('REGIONAL_DIRECTOR')) out.push({ employee: e, title: e.position || ROLE_LABELS.REGIONAL_DIRECTOR });
    }
  }
  return out.filter((x) => x.employee.employeeId !== app.applicantId);
}

function assigneeText(ctx: Ctx, app: Application, step: FlowStep): string {
  const list = eligibleSigners(ctx, app, step);
  if (!list.length) {
    return step.signatory === 'DIVISION_CHIEF' ? 'No Division Chief is set for this division (HR can record the paper signature)' : `No ${ROLE_LABELS[step.signatory]} is registered`;
  }
  return list.map((x) => `${fullName(x.employee)} (${x.title})`).join(' or ');
}

function waitingFor(ctx: Ctx, app: Application): string {
  if (app.status !== 'PENDING') return '';
  const step = app.flow[app.currentStep];
  if (!step) return '';
  const names = eligibleSigners(ctx, app, step).map((x) => fullName(x.employee));
  return `${ROLE_LABELS[step.signatory]}${names.length ? ` (${names.join(' or ')})` : ''}`;
}

// ---------------------------------------------------------------- access

/** Regular or COS/JO: decides which leave officer handles the application (Ace, 2026-12-18). */
const typeOf = (ctx: Ctx, app: Application): EmploymentType => ctx.employees.get(app.applicantId)?.employmentType ?? 'REGULAR';
/** The leave officer for the applicant's group (or the administrator). */
const handles = (ctx: Ctx, c: Caller, app: Application) => managesLeaveOf(c.roles, typeOf(ctx, app));
function requireHandles(ctx: Ctx, c: Caller, app: Application): void {
  if (!handles(ctx, c, app)) {
    const group = typeOf(ctx, app) === 'REGULAR' ? 'regular' : 'COS/JO';
    throw new AppError('FORBIDDEN', `Only the leave officer for ${group} staff can do this.`);
  }
}

function canView(ctx: Ctx, c: Caller, app: Application, sigs: Map<number, Signature>): boolean {
  if (app.applicantId === c.employee.employeeId || seesLeaveOf(c.roles, typeOf(ctx, app))) return true;
  for (const s of sigs.values()) if (s.signerId === c.employee.employeeId) return true;
  const step = app.flow[app.currentStep];
  return app.status === 'PENDING' && !!step && eligibleSigners(ctx, app, step).some((x) => x.employee.employeeId === c.employee.employeeId);
}

export function getApplicationRecord(ctx: Ctx, applicationId: string): Application {
  const row = ctx.db.findOne('Applications', 'application_id', applicationId);
  if (!row) throw new AppError('NOT_FOUND', 'Application not found.');
  return toApplication(row);
}

export function loadViewable(ctx: Ctx, c: Caller, applicationId: string): { app: Application; sigs: Map<number, Signature> } {
  const app = getApplicationRecord(ctx, applicationId);
  const sigs = activeSignatures(ctx.db, app.applicationId);
  if (!canView(ctx, c, app, sigs)) throw new AppError('NOT_FOUND', 'Application not found.');
  return { app, sigs };
}

// ---------------------------------------------------------------- DTOs

export function summary(ctx: Ctx, app: Application): ApplicationSummary {
  const t = leaveType(app.leaveType);
  return {
    applicationId: app.applicationId,
    filedOn: app.filedOn,
    applicantId: app.applicantId,
    applicantName: fullName(app),
    divisionName: ctx.divisions.get(app.divisionId)?.name ?? app.office,
    divisionCode: ctx.divisions.get(app.divisionId)?.code ?? '',
    leaveType: app.leaveType,
    leaveTypeLabel: app.leaveType === 'OTHERS' && app.leaveTypeOther ? `Others: ${app.leaveTypeOther}` : t.label,
    inclusiveDates: formatInclusiveDates(app.dates),
    firstDate: app.dates[0] ?? '',
    workingDays: app.workingDays,
    status: app.status,
    statusLabel: STATUS_LABELS[app.status],
    waitingFor: waitingFor(ctx, app),
  };
}

function signatureDto(ctx: Ctx, s: Signature): SignatureDto {
  const signer = ctx.employees.get(s.signerId);
  const recorder = s.recordedBy ? ctx.employees.get(s.recordedBy) : undefined;
  return {
    signerName: signer ? fullName(signer) : '',
    signerTitle: s.signerTitle,
    method: s.method,
    decision: s.decision,
    reason: s.data.reason ?? '',
    credits: (s.data.credits as SignatureDto['credits']) ?? null,
    daysWithPay: s.data.daysWithPay ?? '',
    daysWithoutPay: s.data.daysWithoutPay ?? '',
    othersSpecify: s.data.othersSpecify ?? '',
    signedAt: manilaDateTime(Date.parse(s.signedAt)),
    recordedByName: recorder ? fullName(recorder) : '',
  };
}

export function steps(ctx: Ctx, app: Application, sigs: Map<number, Signature>): StepDto[] {
  return app.flow.map((step, index) => {
    const sig = sigs.get(index);
    const state: StepDto['state'] = sig ? 'DONE' : app.status === 'CANCELLED' ? 'SKIPPED' : index === app.currentStep && app.status === 'PENDING' ? 'CURRENT' : 'WAITING';
    return {
      index,
      signatory: step.signatory,
      section: step.section,
      label: `${ROLE_LABELS[step.signatory]}: ${SECTION_LABELS[step.section]}`,
      assignee: sig ? '' : assigneeText(ctx, app, step),
      state,
      signature: sig ? signatureDto(ctx, sig) : null,
    };
  });
}

function creditsPrefill(ctx: Ctx, app: Application): ApplicationDetail['creditsPrefill'] {
  if (ctx.settings.leaveCreditsMode !== 'TRACKED') return null;
  const applicant = ctx.employees.get(app.applicantId);
  if (!applicant || applicant.employmentType === 'COS') return null;
  const cr = creditsFor(ctx.db, applicant, ctx.divisions, ctx.today);
  if (!cr.asOf) return null;
  // Balances before this application: earned less approved leave already taken.
  const before = (code: string) => {
    const l = cr.lines.find((x) => x.code === code);
    return l ? l.earned - l.used : 0;
  };
  const vl = before('VL');
  const sl = before('SL');
  const days = app.creditDays;
  // Forced leave is charged to vacation leave; special privilege leave has its own 3-day credit.
  // Sick leave beyond the SL balance is charged to vacation leave (CSC rules).
  const lessSl = app.leaveType === 'SL' ? Math.min(days, Math.max(0, sl)) : 0;
  const lessVl = app.leaveType === 'VL' || app.leaveType === 'FL' ? days : app.leaveType === 'SL' ? days - lessSl : 0;
  const f = (n: number) => (Math.round(n * 1000) / 1000).toString();
  return {
    asOf: ctx.today,
    vlEarned: f(vl),
    vlLess: f(lessVl),
    vlBalance: f(vl - lessVl),
    slEarned: f(sl),
    slLess: f(lessSl),
    slBalance: f(sl - lessSl),
  };
}

/** The credit lines a leave type uses. Forced leave also comes off vacation leave. */
const CREDIT_LINES: Record<string, string[]> = { VL: ['VL'], FL: ['FL', 'VL'], SL: ['SL', 'VL'], SPL: ['SPL'], SOLO: ['SOLO'], WELLNESS: ['WELLNESS'], CTO: ['CTO'] };

function creditsLeft(ctx: Ctx, app: Application): CreditsLeftRow[] {
  const codes = CREDIT_LINES[app.leaveType];
  const applicant = ctx.employees.get(app.applicantId);
  if (!codes || !applicant) return [];
  const others = ctx.db.readAll('Applications').map(toApplication).filter((a) => a.applicationId !== app.applicationId);
  const cr = creditsFor(ctx.db, applicant, ctx.divisions, ctx.today, others);
  const r = (n: number) => Math.round(n * 1000) / 1000;
  const rows: CreditsLeftRow[] = [];
  let slShort = 0;
  for (const code of codes) {
    const l = cr.lines.find((x) => x.code === code);
    if (!l) continue;
    const hours = code === 'CTO';
    const k = hours ? CREDIT_RULES.hoursPerDay : 1;
    const before = r(l.available * k);
    let need = hours ? (app.details.hours ?? app.workingDays * k) : code === 'SPL' || code === 'SOLO' || code === 'WELLNESS' ? app.workingDays : app.creditDays;
    let note = (code === 'VL' || code === 'SL') && !cr.asOf ? 'HR has not entered the balance from the leave card yet.' : '';
    if (app.leaveType === 'SL' && cr.asOf) {
      // Sick leave beyond the SL balance comes out of vacation leave (CSC rules).
      if (code === 'SL') {
        slShort = r(Math.max(0, need - Math.max(0, before)));
        need = r(need - slShort);
      } else {
        if (!slShort) continue;
        need = slShort;
        note = '';
      }
    }
    rows.push({ label: l.label, unit: hours ? 'hours' : 'days', before, thisApplication: r(need), after: r(before - need), note });
  }
  return rows;
}

export function detail(ctx: Ctx, c: Caller, app: Application, sigs: Map<number, Signature>): ApplicationDetail {
  const me = c.employee.employeeId;
  const step = app.flow[app.currentStep];
  const eligible = app.status === 'PENDING' && step ? eligibleSigners(ctx, app, step) : [];
  const canSign = eligible.some((x) => x.employee.employeeId === me);
  const last = sigs.get(app.currentStep - 1);
  return {
    ...summary(ctx, app),
    version: app.version,
    office: app.office,
    lastName: app.lastName,
    firstName: app.firstName,
    middleName: app.middleName,
    position: app.position,
    salary: app.salary,
    leaveTypeOther: app.leaveTypeOther,
    details: app.details,
    dates: app.dates,
    commutation: app.commutation,
    steps: steps(ctx, app, sigs),
    hrRemarks: app.hrRemarks,
    cancelReason: app.cancelReason,
    creditsPrefill: step?.section === '7A' && (canSign || handles(ctx, c, app)) ? creditsPrefill(ctx, app) : null,
    creditsLeft: creditsLeft(ctx, app),
    can: {
      cancel: app.status === 'PENDING' && sigs.size === 0 && (app.applicantId === me || handles(ctx, c, app)),
      sign: canSign,
      esign: canSign && ctx.settings.esignEnabled && !!c.employee.signatureFileId,
      recordPaper: app.status === 'PENDING' && handles(ctx, c, app) && app.applicantId !== me,
      withdraw: (app.status === 'PENDING' || app.status === 'FOR_FILING') && !!last && last.signerId === me && !last.recordedBy,
      file: app.status === 'FOR_FILING' && handles(ctx, c, app) && app.applicantId !== me,
      centralOffice: app.status === 'FORWARDED' && handles(ctx, c, app) && app.applicantId !== me,
    },
  };
}

// ---------------------------------------------------------------- filing

export function filingBlock(ctx: Ctx, e: Employee): string {
  if (!e.divisionId || !ctx.divisions.get(e.divisionId)?.isActive) return 'Your division is not set. Ask HR to update your record.';
  const pilot = ctx.settings.pilotDivisionIds;
  if (pilot.length && !pilot.includes(e.divisionId)) return 'Online filing is open only to the pilot division for now. Please file on paper.';
  return '';
}

const CLOSED = new Set(['CANCELLED', 'DISAPPROVED']);

/** Refuses leave types the person is not entitled to, and CTO, wellness, SPL or solo parent leave beyond what is left. */
function checkCredits(ctx: Ctx, me: Employee, code: string, dates: string[], workingDays: number, all: Application[], hours?: number, maxHours?: number, schedules: WorkSchedule[] = [], creditDays = workingDays) {
  if (!leaveTypesFor(me).some((t) => t.code === code)) {
    const msg =
      me.employmentType === 'COS'
        ? 'Contract of service staff can file CTO or Wellness Leave only.'
        : code === 'SOLO'
          ? 'Solo parent leave is for staff HR has marked as solo parents.'
          : code === 'HOME'
            ? 'Home visit leave is for the Regional Director.'
            : 'This leave type is not available to you.';
    throw new AppError('VALIDATION', msg, { fields: { leaveType: msg } });
  }
  const cap = maxHours ?? workingDays * WORK_SCHEDULE_INFO[me.workSchedule].hours;
  if (code === 'CTO' && hours !== undefined && hours > cap) {
    const msg = `${hours} hours is more than the ${workingDays} working day${workingDays === 1 ? '' : 's'} you picked (${cap} hours).`;
    throw new AppError('VALIDATION', msg, { fields: { 'details.hours': msg } });
  }
  if (code === 'CTO') {
    // CSC-DBM JC No. 2, s. 2004, 5.9: half or whole-day blocks of the schedule, at most 5 days per availment.
    const problem = ctoAvailmentProblem(hours ?? workingDays * CREDIT_RULES.hoursPerDay, workingDays, schedules);
    if (problem) throw new AppError('VALIDATION', problem, { fields: { [workingDays > COC_RULES.maxCtoDays ? 'dates' : 'details.hours']: problem } });
  }
  if (code === 'SPL') {
    // Special privilege leave is for the year it is filed in: filed on Dec 29 for Jan 1 to 3 is not allowed.
    const year = ctx.today.slice(0, 4);
    if (dates.some((d) => d.slice(0, 4) !== year)) {
      const msg = `Special privilege leave can only be filed for dates in ${year}, the year you file it.`;
      throw new AppError('VALIDATION', msg, { fields: { dates: msg } });
    }
  }
  if (code === 'SL') {
    // Sick leave beyond the SL balance is charged to vacation leave (CSC rules; Ace 2026-12-17).
    const cr = creditsFor(ctx.db, me, ctx.divisions, ctx.today, all);
    const sl = cr.lines.find((l) => l.code === 'SL');
    const vl = cr.lines.find((l) => l.code === 'VL');
    if (!sl || !vl || !cr.asOf) return;
    const left = Math.max(0, sl.available) + Math.max(0, vl.available);
    if (creditDays > left + 1e-9) {
      const held = sl.onHold + vl.onHold;
      const msg = `You have ${Math.max(0, sl.available)} day(s) of Sick Leave and ${Math.max(0, vl.available)} day(s) of Vacation Leave left${held ? `, after ${held} on hold in other applications` : ''}. Sick leave beyond its balance comes from vacation leave, so this application can use at most ${left}. It needs ${creditDays}.`;
      throw new AppError('VALIDATION', msg, { fields: { dates: msg } });
    }
    return;
  }
  if (code === 'VL' || code === 'FL') {
    // Ace 2026-12-17: no leave longer than the credits left (forced leave also needs the vacation leave).
    const cr = creditsFor(ctx.db, me, ctx.divisions, ctx.today, all);
    for (const lineCode of CREDIT_LINES[code] ?? []) {
      const line = cr.lines.find((l) => l.code === lineCode);
      // No balance on record yet: nothing to check against (signatories see that on the form).
      if (!line || ((lineCode === 'VL' || lineCode === 'SL') && !cr.asOf)) continue;
      if (creditDays > line.available + 1e-9) {
        const left = Math.max(0, line.available);
        const msg = `You have ${left} day${left === 1 ? '' : 's'} of ${line.label} left${line.onHold ? `, after ${line.onHold} on hold in other applications` : ''}. This application needs ${creditDays}.`;
        throw new AppError('VALIDATION', msg, { fields: { dates: msg } });
      }
    }
    return;
  }
  if (!['CTO', 'WELLNESS', 'SPL', 'SOLO'].includes(code)) return;
  const leaveYear = (dates[0] ?? ctx.today).slice(0, 4);
  // Yearly allowances are counted for the year of the leave; CTO against COC unexpired today.
  const asOf = code === 'CTO' || leaveYear === ctx.today.slice(0, 4) ? ctx.today : `${leaveYear}-01-01`;
  const line = creditsFor(ctx.db, me, ctx.divisions, asOf, all).lines.find((l) => l.code === code);
  const need = code === 'CTO' ? (hours ?? workingDays * CREDIT_RULES.hoursPerDay) / CREDIT_RULES.hoursPerDay : workingDays;
  if (line && need > line.available + 1e-9) {
    const left = Math.max(0, line.available);
    const unit = code === 'CTO' ? `${Math.round(left * CREDIT_RULES.hoursPerDay * 100) / 100} hours` : `${left} day${left === 1 ? '' : 's'}`;
    const asked = code === 'CTO' ? `${hours} hours` : `${workingDays}`;
    const msg = `You have ${unit} of ${line.label} left${line.onHold ? `, after ${line.onHold} on hold in other applications` : ''}. This application needs ${asked}.`;
    throw new AppError('VALIDATION', msg, { fields: { [code === 'CTO' ? 'details.hours' : 'dates']: msg } });
  }
}

/**
 * The signing steps for a new application. A Division Chief's own leave, and leave from a division
 * that has no chief (Legal, the Office of the RD), skip the Division Chief step: the Regional
 * Director approves it directly (there is no Assistant Regional Director). The final approval step (7.C) is never skipped.
 */
export function flowFor(ctx: Ctx, applicant: Employee, leaveType = ''): FlowStep[] {
  // The Regional Director's own leave: the Supervising AO certifies credits, then HR forwards it to
  // DHSUD Central Office, which approves it outside this app (see recordCentralOffice).
  if (applicant.roles.includes('REGIONAL_DIRECTOR')) return [{ signatory: 'SUPERVISING_AO', section: '7A' }];
  const division = ctx.divisions.get(applicant.divisionId);
  const isChief = applicant.roles.includes('DIVISION_CHIEF') || [...ctx.divisions.values()].some((d) => d.isActive && d.chiefEmployeeId === applicant.employeeId);
  const skipChief = isChief || !!division?.noChief;
  const flow: FlowStep[] = ctx.settings.signatoryFlow.filter((s) => !(skipChief && s.signatory === 'DIVISION_CHIEF' && s.section !== '7C'));
  // The CAO also recommends (7.B), right before final approval, when Settings say so and someone
  // holds the role. Not for the CAO's own leave, nor COS wellness leave (its form has no place for it).
  const cao = [...ctx.employees.values()].some((e) => e.isActive && e.roles.includes('CAO') && e.employeeId !== applicant.employeeId);
  const cosWellness = leaveType === 'WELLNESS' && applicant.employmentType === 'COS';
  if (ctx.settings.caoRecommends && cao && !cosWellness && !applicant.roles.includes('CAO')) {
    const at = flow.findIndex((s) => s.section === '7C');
    flow.splice(at < 0 ? flow.length : at, 0, { signatory: 'CAO', section: '7B' });
  }
  return flow;
}

export function fileLeave(deps: Deps, c: Caller, idempotencyKey: string, form: LeaveForm): ApplicationDetail {
  return deps.lock.run(() => {
    const ctx = loadCtx(deps);
    const me = ctx.employees.get(c.employee.employeeId) ?? c.employee;
    const existing = ctx.db.readAll('Applications').map(toApplication);
    const replay = existing.find((a) => a.idempotencyKey === idempotencyKey && a.applicantId === me.employeeId);
    if (replay) return detail(ctx, c, replay, activeSignatures(ctx.db, replay.applicationId));

    const block = filingBlock(ctx, me);
    if (block) throw new AppError('FORBIDDEN', block);

    const dates = normalizeDates(form.dates);
    // Ace 2026-12-17: only sick leave may be filed for days that have passed.
    if (form.leaveType !== 'SL' && dates.some((d) => d < ctx.today)) {
      const msg = 'Only sick leave can be filed for days that have passed. Pick dates from today on.';
      throw new AppError('VALIDATION', msg, { fields: { dates: msg } });
    }
    // Each date counts by the work schedule in force that week (skeletal or compressed).
    const changes = loadScheduleChanges(ctx.db, me.employeeId).get(me.employeeId) ?? [];
    const halfDays = normalizeDates(form.details.halfDays ?? []);
    const days = leaveDays(dates, ctx.holidays, me.workSchedule, changes, halfDays);
    if (halfDays.some((d) => !days.workDates.includes(d))) {
      throw new AppError('VALIDATION', 'A half day must be one of your working days in the dates picked.', { fields: { 'details.halfDays': 'Pick half days among your working days' } });
    }
    const workingDays = days.workingDays;
    if (workingDays === 0 && form.leaveType !== 'ML') {
      throw new AppError('VALIDATION', 'The dates you picked are all days off or holidays.', { fields: { dates: 'Pick at least one working day' } });
    }
    const mine = new Set(dates);
    const clash = existing.find((a) => a.applicantId === me.employeeId && !CLOSED.has(a.status) && a.dates.some((d) => mine.has(d)));
    if (clash) {
      throw new AppError('CONFLICT', `You already have leave application ${clash.applicationId} covering some of these dates.`, { fields: { dates: 'Overlaps another application' } });
    }
    const schedules = days.workDates.map((d) => scheduleOn(me.workSchedule, changes, d));
    checkCredits(ctx, me, form.leaveType, dates, workingDays, existing, form.leaveType === 'CTO' ? form.details.hours : undefined, days.hours, schedules, days.creditDays);

    const year = ctx.today.slice(0, 4);
    const prefix = `LA-${year}-`;
    const seq = existing.filter((a) => a.applicationId.startsWith(prefix)).reduce((m, a) => Math.max(m, int(a.applicationId.slice(prefix.length))), 0) + 1;
    const division = ctx.divisions.get(me.divisionId);
    const details = { ...form.details };
    // Keep only the 6.B details that belong to the chosen type.
    const kind = leaveType(form.leaveType).details;
    const keep: Record<string, (keyof typeof details)[]> = {
      LOCATION: ['location', 'locationText', 'halfDays'],
      SICK: ['sick', 'illness', 'halfDays'],
      ILLNESS: ['illness', 'halfDays'],
      STUDY: ['study', 'halfDays'],
      OTHER: ['otherPurpose', 'halfDays'],
      PURPOSE: ['purpose', 'halfDays'],
      HOURS: ['hours', 'halfDays'],
      NONE: ['halfDays'],
    };
    for (const k of Object.keys(details) as (keyof typeof details)[]) if (!keep[kind]?.includes(k)) delete details[k];

    const app: Application = {
      applicationId: `${prefix}${String(seq).padStart(4, '0')}`,
      applicantId: me.employeeId,
      filedOn: ctx.today,
      filedAt: nowIso(deps),
      office: division?.name ?? '',
      divisionId: me.divisionId,
      lastName: me.lastName,
      firstName: me.firstName,
      middleName: me.middleName,
      position: me.position,
      salary: me.salary,
      leaveType: form.leaveType,
      leaveTypeOther: form.leaveType === 'OTHERS' ? (form.leaveTypeOther ?? '') : '',
      details,
      dates,
      workingDays,
      creditDays: days.creditDays,
      commutation: form.commutation,
      flow: flowFor(ctx, me, form.leaveType),
      currentStep: 0,
      status: 'PENDING',
      hrRemarks: '',
      filedBy: '',
      closedAt: '',
      cancelReason: '',
      pdfFileId: '',
      idempotencyKey,
      updatedAt: nowIso(deps),
      version: 1,
    };
    ctx.db.append('Applications', applicationRow(app));
    audit(deps, me.employeeId, me.email, 'FILE_LEAVE', app.applicationId, { leaveType: app.leaveType, dates: app.dates, workingDays });
    const first = app.flow[0];
    if (first) notifySigners(deps, app, eligibleSigners(ctx, app, first).map((x) => x.employee), fullName(app));
    notifyApplicant(deps, app, me, waitingFor(ctx, app));
    return detail(ctx, c, app, new Map());
  });
}

export function myApplications(deps: Deps, c: Caller): ApplicationSummary[] {
  return applicationsOf(deps, c.employee.employeeId);
}

/** Every leave one person applied for, newest first (their own list, and the "Leave applied" tab). */
export function applicationsOf(deps: Deps, employeeId: string): ApplicationSummary[] {
  const ctx = loadCtx(deps);
  return ctx.db
    .readAll('Applications')
    .filter((r) => r.applicant_id === employeeId)
    .map((r) => summary(ctx, toApplication(r)))
    .sort((a, b) => b.applicationId.localeCompare(a.applicationId));
}

export function inbox(deps: Deps, c: Caller, ctxIn?: Ctx): ApplicationSummary[] {
  const ctx = ctxIn ?? loadCtx(deps);
  const me = c.employee.employeeId;
  return ctx.db
    .readAll('Applications')
    .filter((r) => r.status === 'PENDING')
    .map(toApplication)
    .filter((a) => {
      const step = a.flow[a.currentStep];
      return !!step && eligibleSigners(ctx, a, step).some((x) => x.employee.employeeId === me);
    })
    .map((a) => summary(ctx, a))
    .sort((a, b) => a.applicationId.localeCompare(b.applicationId));
}

export function listAll(deps: Deps, c: Caller, f: { status?: string; query?: string; year?: number }): ApplicationSummary[] {
  if (!seesLeave(c.roles)) throw new AppError('FORBIDDEN', 'Only the leave officers can see all applications.');
  const ctx = loadCtx(deps);
  const q = (f.query ?? '').toLowerCase();
  return ctx.db
    .readAll('Applications')
    .map(toApplication)
    .filter((a) => seesLeaveOf(c.roles, typeOf(ctx, a)))
    .filter((a) => (!f.status || a.status === f.status) && (!f.year || a.filedOn.startsWith(String(f.year))))
    .map((a) => summary(ctx, a))
    .filter((s) => !q || `${s.applicationId} ${s.applicantName} ${s.divisionName}`.toLowerCase().includes(q))
    .sort((a, b) => b.applicationId.localeCompare(a.applicationId));
}

// ---------------------------------------------------------------- actions

const DECISIONS: Record<Section, string[]> = {
  '7A': ['CERTIFIED'],
  '7B': ['FOR_APPROVAL', 'FOR_DISAPPROVAL'],
  '7C': ['APPROVED', 'DISAPPROVED'],
};

function checkDecision(section: Section, input: Omit<SignInput, 'method'>, method: 'PAPER' | 'ESIGN'): void {
  if (!DECISIONS[section].includes(input.decision)) throw new AppError('VALIDATION', 'That decision does not apply to this section.');
  const needsReason = input.decision === 'FOR_DISAPPROVAL' || input.decision === 'DISAPPROVED';
  // On paper the reason is written on the form; for an e-signature it must be typed here.
  if (needsReason && method === 'ESIGN' && !input.reason) {
    throw new AppError('VALIDATION', 'Give the reason for disapproval.', { fields: { reason: 'Required' } });
  }
}

function mutate(deps: Deps, c: Caller, applicationId: string, fn: (ctx: Ctx, app: Application, sigs: Map<number, Signature>) => void): ApplicationDetail {
  return deps.lock.run(() => {
    const ctx = loadCtx(deps);
    const app = getApplicationRecord(ctx, applicationId);
    const sigs = activeSignatures(ctx.db, applicationId);
    if (!canView(ctx, c, app, sigs)) throw new AppError('NOT_FOUND', 'Application not found.');
    fn(ctx, app, sigs);
    app.version++;
    app.updatedAt = nowIso(deps);
    ctx.db.replace('Applications', app.applicationId, applicationRow(app));
    return detail(ctx, c, app, activeSignatures(ctx.db, applicationId));
  });
}

function advance(ctx: Ctx, app: Application): void {
  app.currentStep++;
  const applicant = ctx.employees.get(app.applicantId);
  if (app.currentStep >= app.flow.length) {
    app.status = 'FOR_FILING';
    notifyApplicant(ctx.deps, app, applicant, '');
    notifyHr(ctx.deps, app, [...ctx.employees.values()].filter((e) => e.isActive && e.roles.includes(typeOf(ctx, app) === 'REGULAR' ? 'LEAVE_REGULAR' : 'LEAVE_COS')), ctx.settings.hrNotifyEmail);
  } else {
    const next = app.flow[app.currentStep] as FlowStep;
    notifySigners(ctx.deps, app, eligibleSigners(ctx, app, next).map((x) => x.employee), fullName(app));
    notifyApplicant(ctx.deps, app, applicant, waitingFor(ctx, app));
  }
}

function writeSignature(ctx: Ctx, app: Application, step: FlowStep, signer: Eligible | { employee: Employee | null; title: string }, method: 'PAPER' | 'ESIGN', input: Omit<SignInput, 'method'>, recordedBy: string): Signature {
  if (step.section === '7C') {
    // Days with and without pay can't add up to more than the days applied for.
    const n = (v: string | undefined) => Number((v ?? '').replace(/,/g, '')) || 0;
    const total = n(input.daysWithPay) + n(input.daysWithoutPay);
    if (total > app.workingDays + 1e-9) {
      const msg = `Days with and without pay add up to ${total}, but the application is for ${app.workingDays} working day${app.workingDays === 1 ? '' : 's'}.`;
      throw new AppError('VALIDATION', msg, { fields: { daysWithPay: msg } });
    }
  }
  if (step.section === '7A' && input.credits) {
    // Balance = total earned less this application, when all three are typed.
    const n = (v: string | undefined) => (v ? Number(v.replace(/,/g, '')) : null);
    for (const [label, earned, less, balance] of [
      ['Vacation leave', input.credits.vlEarned, input.credits.vlLess, input.credits.vlBalance],
      ['Sick leave', input.credits.slEarned, input.credits.slLess, input.credits.slBalance],
    ] as const) {
      const [e, l, b] = [n(earned), n(less), n(balance)];
      if (e !== null && l !== null && b !== null && Math.abs(e - l - b) > 0.0005) {
        const msg = `${label}: ${e} less ${l} is ${Math.round((e - l) * 1000) / 1000}, not ${b}.`;
        throw new AppError('VALIDATION', msg);
      }
    }
  }
  const sig: Signature = {
    signatureId: ctx.deps.uuid(),
    applicationId: app.applicationId,
    stepIndex: app.currentStep,
    section: step.section,
    signatory: step.signatory,
    signerId: signer.employee?.employeeId ?? '',
    signerTitle: signer.title,
    method,
    decision: input.decision,
    data: {
      reason: input.reason || undefined,
      credits: step.section === '7A' ? input.credits : undefined,
      daysWithPay: step.section === '7C' ? input.daysWithPay : undefined,
      daysWithoutPay: step.section === '7C' ? input.daysWithoutPay : undefined,
      othersSpecify: step.section === '7C' ? input.othersSpecify : undefined,
    },
    signedAt: nowIso(ctx.deps),
    recordedBy,
    withdrawnAt: '',
  };
  ctx.db.append('Signatures', signatureRow(sig));
  return sig;
}

/** A signatory signs their own step: on paper (they mark it signed) or with their e-signature. */
export function sign(deps: Deps, c: Caller, input: SignInput): ApplicationDetail {
  return mutate(deps, c, input.applicationId, (ctx, app) => {
    if (app.status !== 'PENDING') throw new AppError('CONFLICT', 'This application is no longer waiting for signatures.');
    if (app.version !== input.version) throw new AppError('STALE_VERSION', 'The application changed while you were reviewing it. Please review it again.');
    const step = app.flow[app.currentStep];
    if (!step) throw new AppError('CONFLICT', 'Nothing to sign.');
    const me = eligibleSigners(ctx, app, step).find((x) => x.employee.employeeId === c.employee.employeeId);
    if (!me) throw new AppError('FORBIDDEN', 'Only the signatory named for this section can sign it.');
    if (input.method === 'ESIGN') {
      if (!ctx.settings.esignEnabled) throw new AppError('FORBIDDEN', 'E-signing is not switched on yet.');
      if (!me.employee.signatureFileId) throw new AppError('VALIDATION', 'Upload your specimen signature first (My signature).');
    }
    checkDecision(step.section, input, input.method);
    writeSignature(ctx, app, step, me, input.method, input, '');
    audit(deps, c.employee.employeeId, c.email, input.method === 'ESIGN' ? 'ESIGN' : 'SIGN_PAPER', app.applicationId, { step: app.currentStep, section: step.section, decision: input.decision, as: me.title });
    advance(ctx, app);
  });
}

/** HR records a hand signature that is already on the paper form. */
export function recordPaper(deps: Deps, c: Caller, input: Omit<SignInput, 'method'> & { signerEmployeeId?: string }): ApplicationDetail {
  if (!isLeaveOfficer(c.roles)) throw new AppError('FORBIDDEN', 'Only a leave officer can record paper signatures.');
  return mutate(deps, c, input.applicationId, (ctx, app) => {
    requireHandles(ctx, c, app);
    if (app.status !== 'PENDING') throw new AppError('CONFLICT', 'This application is no longer waiting for signatures.');
    if (app.version !== input.version) throw new AppError('STALE_VERSION', 'The application changed. Please review it again.');
    if (app.applicantId === c.employee.employeeId) throw new AppError('FORBIDDEN', 'You cannot record signatures on your own application.');
    const step = app.flow[app.currentStep];
    if (!step) throw new AppError('CONFLICT', 'Nothing to sign.');
    const eligible = eligibleSigners(ctx, app, step);
    let signer: Eligible | { employee: Employee | null; title: string };
    if (input.signerEmployeeId) {
      const e = ctx.employees.get(input.signerEmployeeId);
      if (!e || e.employeeId === app.applicantId) throw new AppError('VALIDATION', 'Choose who signed the form.', { fields: { signerEmployeeId: 'Choose who signed' } });
      signer = eligible.find((x) => x.employee.employeeId === e.employeeId) ?? { employee: e, title: e.position || ROLE_LABELS[step.signatory] };
    } else if (eligible.length === 1) {
      signer = eligible[0] as Eligible;
    } else {
      throw new AppError('VALIDATION', 'Choose who signed the form.', { fields: { signerEmployeeId: 'Choose who signed' } });
    }
    checkDecision(step.section, input, 'PAPER');
    writeSignature(ctx, app, step, signer, 'PAPER', input, c.employee.employeeId);
    audit(deps, c.employee.employeeId, c.email, 'RECORD_PAPER_SIGNATURE', app.applicationId, { step: app.currentStep, section: step.section, decision: input.decision, signer: signer.employee?.employeeId });
    advance(ctx, app);
  });
}

/** The signer takes back their own signature, only while the next signatory hasn't acted. */
export function withdraw(deps: Deps, c: Caller, applicationId: string): ApplicationDetail {
  return mutate(deps, c, applicationId, (ctx, app, sigs) => {
    if (app.status !== 'PENDING' && app.status !== 'FOR_FILING') throw new AppError('CONFLICT', 'This application is already closed.');
    const last = sigs.get(app.currentStep - 1);
    if (!last || last.signerId !== c.employee.employeeId || last.recordedBy) {
      throw new AppError('FORBIDDEN', 'Only the person who signed last can withdraw, and only before the next signatory acts.');
    }
    last.withdrawnAt = nowIso(deps);
    ctx.db.replace('Signatures', last.signatureId, signatureRow(last));
    app.currentStep--;
    app.status = 'PENDING';
    audit(deps, c.employee.employeeId, c.email, 'WITHDRAW_SIGNATURE', app.applicationId, { step: last.stepIndex, section: last.section });
  });
}

export function cancel(deps: Deps, c: Caller, applicationId: string, reason: string | undefined): ApplicationDetail {
  return mutate(deps, c, applicationId, (ctx, app, sigs) => {
    if (app.applicantId !== c.employee.employeeId && !handles(ctx, c, app)) throw new AppError('FORBIDDEN', 'Only the applicant or their leave officer can cancel.');
    if (app.status !== 'PENDING' || sigs.size > 0) throw new AppError('CONFLICT', 'An application can be cancelled only before anyone signs it. Ask HR.');
    app.status = 'CANCELLED';
    app.cancelReason = reason ?? '';
    app.closedAt = nowIso(deps);
    audit(deps, c.employee.employeeId, c.email, 'CANCEL', app.applicationId, { reason });
  });
}

/**
 * HR files the signed paper copy. The final status follows the 7.C/7.D decision. Leave with no
 * 7.C step in the app (the Regional Director's own) is forwarded to Central Office instead.
 */
export function fileApplication(deps: Deps, c: Caller, applicationId: string, remarks: string | undefined, archive: (ctx: Ctx, app: Application) => string): ApplicationDetail {
  if (!isLeaveOfficer(c.roles)) throw new AppError('FORBIDDEN', 'Only a leave officer can file applications.');
  const result = mutate(deps, c, applicationId, (ctx, app, sigs) => {
    requireHandles(ctx, c, app);
    if (app.status !== 'FOR_FILING') throw new AppError('CONFLICT', 'Only fully signed applications can be filed.');
    if (app.applicantId === c.employee.employeeId) throw new AppError('FORBIDDEN', 'Another HR staff member must file your own application.');
    const finalStep = app.flow.findIndex((s) => s.section === '7C');
    const decision = sigs.get(finalStep)?.decision;
    app.status = finalStep < 0 ? 'FORWARDED' : decision === 'DISAPPROVED' ? 'DISAPPROVED' : 'APPROVED';
    app.hrRemarks = remarks ?? '';
    app.filedBy = c.employee.employeeId;
    if (app.status !== 'FORWARDED') app.closedAt = nowIso(deps);
    try {
      app.pdfFileId = archive(ctx, app);
    } catch (e) {
      deps.log('error', 'PDF archive failed', { applicationId, error: e instanceof Error ? e.message : String(e) });
    }
    audit(deps, c.employee.employeeId, c.email, 'FILE_BY_HR', app.applicationId, { status: app.status, remarks });
    notifyApplicant(deps, app, ctx.employees.get(app.applicantId), '');
  });
  return result;
}

/**
 * HR records what Central Office decided on leave it forwarded (the Regional Director's own).
 * Approved leave is then deducted from the leave credits like any other.
 */
export function recordCentralOffice(deps: Deps, c: Caller, input: { applicationId: string; decision: 'APPROVED' | 'DISAPPROVED'; remarks?: string }): ApplicationDetail {
  if (!isLeaveOfficer(c.roles)) throw new AppError('FORBIDDEN', 'Only a leave officer can record the Central Office decision.');
  return mutate(deps, c, input.applicationId, (ctx, app) => {
    requireHandles(ctx, c, app);
    if (app.status !== 'FORWARDED') throw new AppError('CONFLICT', 'This application is not waiting for Central Office.');
    if (app.applicantId === c.employee.employeeId) throw new AppError('FORBIDDEN', 'Another HR staff member must record this on your own application.');
    app.status = input.decision;
    if (input.remarks) app.hrRemarks = [app.hrRemarks, input.remarks].filter(Boolean).join(' · ');
    app.closedAt = nowIso(deps);
    audit(deps, c.employee.employeeId, c.email, 'CENTRAL_OFFICE_DECISION', app.applicationId, { status: app.status, remarks: input.remarks });
    notifyApplicant(deps, app, ctx.employees.get(app.applicantId), '');
  });
}

/**
 * When an OIC Regional Director is named, applications already waiting at the Regional Director's step that
 * now go to them (filed in their term, or waiting during it) get one email to the OIC each.
 */
export function notifyOicOfWaiting(deps: Deps, oicEmployeeId: string): void {
  const ctx = loadCtx(deps);
  for (const r of ctx.db.readAll('Applications')) {
    if (r.status !== 'PENDING') continue;
    const app = toApplication(r);
    const step = app.flow[app.currentStep];
    if (!step || step.signatory !== 'REGIONAL_DIRECTOR') continue;
    const oics = eligibleSigners(ctx, app, step).filter((x) => x.oic && x.employee.employeeId === oicEmployeeId);
    if (oics.length) notifySigners(deps, app, oics.map((x) => x.employee), fullName(app));
  }
}
