/*
 * API entry points: parse input → identify caller → call a service → wrap the result.
 * Every input may carry `token` (the session token from code sign-in). The backend never trusts
 * the browser's own validation; each input is parsed again here.
 */
import type { ApiContract, ApiName, ApiResult, Me } from '@shared/api';
import { PRIVACY_NOTICE } from '@shared/privacy';
import { hasOfficeRole } from '@shared/access';
import * as A from '@shared/attendance';
import * as S from '@shared/schemas';
import { z } from 'zod';
import type { Deps } from '../platform/types';
import * as admin from '../services/admin';
import * as apps from '../services/applications';
import * as att from '../services/attendance';
import { listAudit } from '../services/audit';
import * as credits from '../services/credits';
import * as creditHistory from '../services/creditHistory';
import { currentCaller, findActiveEmployeeByEmail, requestCode, requireCaller, requireRole, signOut, verifyCode, type Caller } from '../services/auth';
import { AppError, isAppError } from '../services/errors';
import { activeSignatures, employeeDto, loadScheduleChanges } from '../services/model';
import { form6FileName, form6Html } from '../services/printout';
import { exportData } from '../services/exportData';
import { importStaff } from '../services/importStaff';
import { leaveCalendar } from '../services/leaveCalendar';

type Out<K extends ApiName> = ApiContract[K][1];
export type Endpoints = { [K in ApiName]: (deps: Deps, input: unknown) => ApiResult<Out<K>> };

const tokenOf = (input: unknown): string | undefined => {
  const t = (input as { token?: unknown } | null)?.token;
  return typeof t === 'string' && t.length <= 200 ? t : undefined;
};
/** Set by the browser after Sign out: don't sign the person back in from their Google account. */
const skipGoogleOf = (input: unknown): boolean => (input as { signedOut?: unknown } | null)?.signedOut === true;

/** Zod's built-in messages ("Too big: expected number to be <=400") in plain words. */
function plainMessage(i: z.core.$ZodIssue): string {
  const v = (i as { maximum?: unknown; minimum?: unknown }).maximum ?? (i as { minimum?: unknown }).minimum;
  const n = typeof v === 'bigint' ? Number(v) : (v as number | undefined);
  const kind = (i as { origin?: string }).origin;
  if (i.code === 'too_big' && kind === 'number') return `Must be ${n} or less.`;
  if (i.code === 'too_small' && kind === 'number') return `Must be ${n} or more.`;
  if (i.code === 'too_big' && kind === 'string') return `Too long: use at most ${n} characters.`;
  if (i.code === 'too_small' && kind === 'string') return n === 1 ? 'This is required.' : `Too short: use at least ${n} characters.`;
  if (i.code === 'invalid_type') return 'This is required or has the wrong kind of value.';
  return i.message;
}

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const { token: _t, signedOut: _s, ...rest } = (input ?? {}) as Record<string, unknown>;
  const r = schema.safeParse(rest);
  if (!r.success) {
    const fields: Record<string, string> = {};
    for (const i of r.error.issues) fields[i.path.join('.') || '_'] ??= plainMessage(i);
    throw new AppError('VALIDATION', Object.values(fields)[0] ?? 'Check the form and try again.', { fields });
  }
  return r.data;
}

function wrap<K extends ApiName>(name: K, fn: (deps: Deps, input: unknown) => Out<K>) {
  return (deps: Deps, input: unknown): ApiResult<Out<K>> => {
    const requestId = deps.uuid();
    try {
      return { ok: true, data: fn(deps, input), requestId };
    } catch (e) {
      if (isAppError(e)) return { ok: false, error: { code: e.code, message: e.message, details: e.details }, requestId };
      deps.log('error', `${name} failed`, { requestId, error: e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e) });
      return { ok: false, error: { code: 'INTERNAL', message: `Something went wrong. Reference: ${requestId.slice(0, 8)}` }, requestId };
    }
  };
}

/** Signed-in endpoint. */
function authed<K extends ApiName>(name: K, fn: (deps: Deps, c: Caller, input: unknown) => Out<K>) {
  return wrap(name, (deps, input) => fn(deps, requireCaller(deps, tokenOf(input), skipGoogleOf(input)), input));
}

function buildMe(deps: Deps, c: Caller): Me {
  const ctx = apps.loadCtx(deps);
  const block = apps.filingBlock(ctx, c.employee);
  return {
    employee: employeeDto(c.employee, ctx.divisions),
    isOicToday: apps.oicOn(ctx, ctx.today).some((o) => o.employeeId === c.employee.employeeId),
    scheduleChanges: loadScheduleChanges(ctx.db, c.employee.employeeId).get(c.employee.employeeId) ?? [],
    isOwner: c.isOwner,
    roles: [...c.roles],
    isSignatory: admin.isSignatory(deps, c),
    canFile: !block,
    cannotFileReason: block,
    inboxCount: apps.inbox(deps, c, ctx).length,
  };
}

const withApp = (deps: Deps, c: Caller, applicationId: string) => {
  const ctx = apps.loadCtx(deps);
  const { app, sigs } = apps.loadViewable(ctx, c, applicationId);
  return { ctx, app, sigs };
};

export const endpoints: Endpoints = {
  api_session: wrap('api_session', (deps, input) => {
    const privacy = { text: PRIVACY_NOTICE.text, approved: PRIVACY_NOTICE.approved, version: PRIVACY_NOTICE.version };
    if (!deps.db.isInitialized()) return { initialized: false, me: null, googleEmail: '', denied: false, environment: deps.environment, privacy };
    const skip = skipGoogleOf(input);
    const c = currentCaller(deps, tokenOf(input), skip);
    const googleEmail = deps.identity.activeEmail();
    const googleRegistered = !!googleEmail && !!findActiveEmployeeByEmail(deps, googleEmail);
    return { initialized: true, me: c ? buildMe(deps, c) : null, googleEmail, denied: !c && !!googleEmail && !(skip && googleRegistered), environment: deps.environment, privacy };
  }),
  api_requestCode: wrap('api_requestCode', (deps, input) => requestCode(deps, parse(S.requestCodeInput, input).email)),
  api_verifyCode: wrap('api_verifyCode', (deps, input) => {
    const v = parse(S.verifyCodeInput, input);
    const { token, employee } = verifyCode(deps, v.email, v.code);
    const c = currentCaller(deps, token);
    if (!c) throw new AppError('UNAUTHENTICATED', 'Sign-in failed. Try again.');
    return { token, me: buildMe(deps, { ...c, employee }) };
  }),
  api_signOut: wrap('api_signOut', (deps, input) => {
    signOut(deps, tokenOf(input));
    return { ok: true };
  }),
  api_bootstrap: authed('api_bootstrap', (deps) => {
    const ctx = apps.loadCtx(deps);
    return { settings: ctx.settings, holidays: admin.listHolidays(deps).filter((h) => !h.removed).map(({ date, name }) => ({ date, name })), today: ctx.today };
  }),
  api_myApplications: authed('api_myApplications', (deps, c) => apps.myApplications(deps, c)),
  api_fileLeave: authed('api_fileLeave', (deps, c, input) => {
    const v = parse(S.fileLeaveInput, input);
    return apps.fileLeave(deps, c, v.idempotencyKey, v.form);
  }),
  api_getApplication: authed('api_getApplication', (deps, c, input) => {
    const { ctx, app, sigs } = withApp(deps, c, parse(S.applicationRef, input).applicationId);
    return apps.detail(ctx, c, app, sigs);
  }),
  api_cancelApplication: authed('api_cancelApplication', (deps, c, input) => {
    const v = parse(S.cancelInput, input);
    return apps.cancel(deps, c, v.applicationId, v.reason);
  }),
  api_formHtml: authed('api_formHtml', (deps, c, input) => {
    const { ctx, app, sigs } = withApp(deps, c, parse(S.applicationRef, input).applicationId);
    return { html: form6Html(ctx, app, sigs), fileName: form6FileName(app) };
  }),
  api_formPdf: authed('api_formPdf', (deps, c, input) => {
    const { ctx, app, sigs } = withApp(deps, c, parse(S.applicationRef, input).applicationId);
    const fileName = form6FileName(app);
    return { base64: deps.pdf.fromHtml(form6Html(ctx, app, sigs), fileName), fileName };
  }),
  api_inbox: authed('api_inbox', (deps, c) => apps.inbox(deps, c)),
  api_sign: authed('api_sign', (deps, c, input) => apps.sign(deps, c, parse(S.signInput, input))),
  api_recordPaperSignature: authed('api_recordPaperSignature', (deps, c, input) => apps.recordPaper(deps, c, parse(S.recordPaperInput, input))),
  api_withdrawSignature: authed('api_withdrawSignature', (deps, c, input) => apps.withdraw(deps, c, parse(S.applicationRef, input).applicationId)),
  api_recordCentralOffice: authed('api_recordCentralOffice', (deps, c, input) => apps.recordCentralOffice(deps, c, parse(S.centralOfficeInput, input))),
  api_fileApplication: authed('api_fileApplication', (deps, c, input) => {
    const v = parse(S.fileApplicationInput, input);
    // The final PDF (with every signature recorded) is archived in the private Drive folder.
    return apps.fileApplication(deps, c, v.applicationId, v.remarks, (ctx, app) => {
      const name = form6FileName(app);
      const html = form6Html(ctx, app, activeSignatures(ctx.db, app.applicationId));
      return deps.files.save('pdf', name, deps.pdf.fromHtml(html, name), 'application/pdf');
    });
  }),
  api_listApplications: authed('api_listApplications', (deps, c, input) => apps.listAll(deps, c, parse(S.listApplicationsInput, input))),
  api_leaveCalendar: authed('api_leaveCalendar', (deps, c, input) => leaveCalendar(deps, c, parse(S.monthRef, input).month)),
  api_listEmployees: authed('api_listEmployees', (deps, c) => {
    // Signatories and the RD need the employee list for OIC naming; full records stay with HR/admin.
    if (c.roles.has('REGIONAL_DIRECTOR') && !hasOfficeRole(c.roles) && !c.roles.has('SUPERVISING_AO')) {
      return admin.listEmployees(deps, { ...c, roles: new Set([...c.roles, 'VIEWER']) }).filter((e) => e.isActive && !e.removed);
    }
    return admin.listEmployees(deps, c);
  }),
  api_saveEmployee: authed('api_saveEmployee', (deps, c, input) => admin.saveEmployee(deps, c, parse(S.saveEmployeeInput, input))),
  api_removeEmployee: authed('api_removeEmployee', (deps, c, input) => admin.removeEmployee(deps, c, parse(S.removeEmployeeInput, input))),
  api_listDivisions: authed('api_listDivisions', (deps) => admin.listDivisions(deps)),
  api_saveDivision: authed('api_saveDivision', (deps, c, input) => admin.saveDivision(deps, c, parse(S.saveDivisionInput, input))),
  api_listHolidays: authed('api_listHolidays', (deps) => admin.listHolidays(deps)),
  api_saveHoliday: authed('api_saveHoliday', (deps, c, input) => {
    const v = parse(S.saveHolidayInput, input);
    return admin.saveHoliday(deps, c, v.date, v.name);
  }),
  api_deleteHoliday: authed('api_deleteHoliday', (deps, c, input) => admin.deleteHoliday(deps, c, parse(S.deleteHolidayInput, input).date)),
  api_listOic: authed('api_listOic', (deps, c) => admin.listOic(deps, c)),
  api_saveOic: authed('api_saveOic', (deps, c, input) => {
    const oic = parse(S.saveOicInput, input);
    const saved = admin.saveOic(deps, c, oic);
    apps.notifyOicOfWaiting(deps, oic.employeeId);
    return saved;
  }),
  api_deleteOic: authed('api_deleteOic', (deps, c, input) => admin.deleteOic(deps, c, parse(S.deleteOicInput, input).assignmentId)),
  api_getSettings: authed('api_getSettings', (deps, c) => admin.getSettings(deps, c)),
  api_saveSettings: authed('api_saveSettings', (deps, c, input) => admin.saveSettings(deps, c, parse(S.settingsInput, input))),
  api_myCredits: authed('api_myCredits', (deps, c) => credits.myCredits(deps, c)),
  api_listCredits: authed('api_listCredits', (deps, c) => credits.listCredits(deps, c)),
  api_saveCredits: authed('api_saveCredits', (deps, c, input) => credits.saveCredits(deps, c, parse(S.saveCreditsInput, input))),
  api_listCoc: authed('api_listCoc', (deps, c, input) => credits.listCoc(deps, c, parse(S.employeeRef, input).employeeId)),
  api_saveCoc: authed('api_saveCoc', (deps, c, input) => credits.saveCoc(deps, c, parse(S.saveCocInput, input))),
  api_deleteCoc: authed('api_deleteCoc', (deps, c, input) => credits.deleteCoc(deps, c, parse(S.deleteCocInput, input).entryId)),
  api_myCoc: authed('api_myCoc', (deps, c) => credits.myCoc(deps, c)),
  api_myCreditHistory: authed('api_myCreditHistory', (deps, c) => creditHistory.myCreditHistory(deps, c)),
  api_leaveAppliedOf: authed('api_leaveAppliedOf', (deps, c, input) => creditHistory.appliedOf(deps, c, parse(S.employeeRef, input).employeeId)),
  api_creditHistory: authed('api_creditHistory', (deps, c, input) => creditHistory.creditHistory(deps, c, parse(S.employeeRef, input).employeeId)),
  api_myCocCertificates: authed('api_myCocCertificates', (deps, c) => credits.myCertificates(deps, c)),
  api_listCocCertificates: authed('api_listCocCertificates', (deps, c, input) => credits.listCertificates(deps, c, parse(S.employeeRef, input).employeeId)),
  api_cocCertificateHtml: authed('api_cocCertificateHtml', (deps, c, input) => {
    const ref = parse(S.cocCertificateRef, input);
    return credits.certificateHtml(deps, c, ref.employeeId, ref.month);
  }),
  api_weekSchedules: authed('api_weekSchedules', (deps, c, input) => admin.weekSchedules(deps, c, parse(S.weekRef, input).week)),
  api_saveWeekSchedules: authed('api_saveWeekSchedules', (deps, c, input) => admin.saveWeekSchedules(deps, c, parse(S.saveWeekSchedulesInput, input))),
  api_listOfficeHours: authed('api_listOfficeHours', (deps, c) => admin.listOfficeHours(deps, c)),
  api_saveOfficeHours: authed('api_saveOfficeHours', (deps, c, input) => admin.saveOfficeHours(deps, c, parse(S.saveOfficeHoursInput, input))),
  api_removeOfficeHours: authed('api_removeOfficeHours', (deps, c, input) => admin.removeOfficeHours(deps, c, parse(S.removeOfficeHoursInput, input).entryId)),
  api_importStaff: authed('api_importStaff', (deps, c, input) => {
    const v = parse(S.importStaffInput, input);
    return importStaff(deps, c, v.rows, v.apply);
  }),
  api_listTardiness: authed('api_listTardiness', (deps, c, input) => credits.listTardiness(deps, c, parse(S.employeeRef, input).employeeId)),
  api_saveTardiness: authed('api_saveTardiness', (deps, c, input) => credits.saveTardiness(deps, c, parse(S.saveTardinessInput, input))),
  api_deleteTardiness: authed('api_deleteTardiness', (deps, c, input) => credits.deleteTardiness(deps, c, parse(S.deleteTardinessInput, input).entryId)),
  api_uploadSignature: authed('api_uploadSignature', (deps, c, input) => admin.uploadSignature(deps, c, parse(S.uploadSignatureInput, input).pngBase64)),
  api_mySignature: authed('api_mySignature', (deps, c) => admin.mySignature(deps, c)),
  api_saveMyProfile: authed('api_saveMyProfile', (deps, c, input) => admin.saveMyProfile(deps, c, parse(S.saveMyProfileInput, input))),
  api_audit: authed('api_audit', (deps, c, input) => {
    requireRole(c, 'ADMIN', 'VIEWER');
    const v = parse(S.auditInput, input);
    return listAudit(deps, v.entityId, v.limit);
  }),
  api_exportData: authed('api_exportData', (deps, c) => exportData(deps, c)),
  // Attendance and the DTR (CS Form 48)
  api_uploadAttendance: authed('api_uploadAttendance', (deps, c, input) => att.uploadAttendance(deps, c, parse(A.uploadAttendanceInput, input))),
  api_listUploads: authed('api_listUploads', (deps, c) => att.listUploads(deps, c)),
  api_dtr: authed('api_dtr', (deps, c, input) => {
    const v = parse(A.dtrQuery, input);
    return att.monthDtr(deps, c, v.employeeId, v.month);
  }),
  api_dtrFormHtml: authed('api_dtrFormHtml', (deps, c, input) => {
    const v = parse(A.dtrQuery, input);
    return att.dtrFormHtml(deps, c, v.employeeId, v.month, v.half);
  }),
  api_dtrFormPdf: authed('api_dtrFormPdf', (deps, c, input) => {
    const v = parse(A.dtrQuery, input);
    const form = att.dtrFormHtml(deps, c, v.employeeId, v.month, v.half);
    return { base64: deps.pdf.fromHtml(form.html, form.fileName), fileName: form.fileName };
  }),
  api_addTravelMark: authed('api_addTravelMark', (deps, c, input) => att.addTravelMark(deps, c, parse(A.saveTravelMarkInput, input))),
  api_removeTravelMark: authed('api_removeTravelMark', (deps, c, input) => att.removeTravelMark(deps, c, parse(A.removeTravelMarkInput, input).markId)),
  api_correctDay: authed('api_correctDay', (deps, c, input) => att.correctDay(deps, c, parse(A.correctDayInput, input))),
  api_attendanceSummary: authed('api_attendanceSummary', (deps, c, input) => att.attendanceSummary(deps, c, parse(A.monthInput, input).month)),
  api_sendDtrTardiness: authed('api_sendDtrTardiness', (deps, c, input) => att.sendDtrTardiness(deps, c, parse(A.sendTardinessInput, input).month)),
};
