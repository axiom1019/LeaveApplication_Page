/*
 * The split office roles (Ace, 2026-12-18): one leave officer per group of staff (regular, COS/JO), a DTR
 * officer, a schedule officer, a view-only role for the office account, and People for the administrator.
 */
import { describe, expect, it } from 'vitest';
import type { ApiResult } from '@shared/api';
import { endpoints } from '../api/endpoints';
import { PEOPLE, seededDeps } from '../testing/fixtures';

type Deps = ReturnType<typeof seededDeps>;

function ok<T>(r: ApiResult<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.data;
}
function err<T>(r: ApiResult<T>) {
  if (r.ok) throw new Error('expected an error');
  return r.error;
}
const as = (deps: Deps, email: string) => deps.setActiveEmail(email);

const OFFICERS = {
  leaveRegular: 'leave.regular@dhsud.gov.ph',
  leaveCos: 'leave.cos@dhsud.gov.ph',
  dtr: 'dtr@dhsud.gov.ph',
  schedules: 'schedules@dhsud.gov.ph',
  viewer: 'viewer@dhsud.gov.ph',
} as const;

function withOfficers() {
  const deps = seededDeps();
  as(deps, PEOPLE.owner);
  const add = (email: string, last: string, roles: string[]) =>
    ok(endpoints.api_saveEmployee(deps, { email, lastName: last, firstName: 'Test', divisionId: deps.divisionId, position: 'Administrative Aide', salary: '20,000', employmentType: 'REGULAR', roles, isActive: true })).employeeId;
  add(OFFICERS.leaveRegular, 'Regular', ['LEAVE_REGULAR']);
  add(OFFICERS.leaveCos, 'Cos', ['LEAVE_COS']);
  add(OFFICERS.dtr, 'Dtr', ['DTR']);
  add(OFFICERS.schedules, 'Schedules', ['SCHEDULES']);
  add(OFFICERS.viewer, 'Viewer', ['VIEWER']);
  return deps;
}

const ROW = [{ acNo: '7', name: 'CARLO BAUTISTA', date: '2026-11-26', part: 'AM' as const, clockIn: '07:00', clockOut: '12:00' }];

let keyN = 0;
const key = () => `00000000-0000-4000-8000-${(++keyN).toString(16).padStart(12, '0').replace(/^0/, 'b')}`;
function fileVl(deps: Deps) {
  as(deps, PEOPLE.staff);
  return ok(endpoints.api_fileLeave(deps, { idempotencyKey: key(), form: { leaveType: 'VL', details: { location: 'PH', locationText: 'Bukidnon' }, dates: ['2026-12-07'], commutation: 'NOT_REQUESTED' } }));
}

describe('leave officers', () => {
  it('each handles only their own group of staff', () => {
    const deps = withOfficers();
    const app = fileVl(deps); // a regular employee's

    as(deps, OFFICERS.leaveRegular);
    expect(ok(endpoints.api_listApplications(deps, {})).map((a) => a.applicationId)).toEqual([app.applicationId]);
    expect(ok(endpoints.api_getApplication(deps, { applicationId: app.applicationId })).can.recordPaper).toBe(true);
    const credits = ok(endpoints.api_listCredits(deps, {}));
    expect(credits.every((c) => c.employmentType === 'REGULAR')).toBe(true);
    ok(endpoints.api_saveCredits(deps, { employeeId: deps.ids.staff, asOf: '2026-11-30', vlBalance: 10, slBalance: 10 }));
    expect(err(endpoints.api_saveCoc(deps, { employeeId: deps.ids.cos, earnedOn: '2026-11-30', hours: 8, reference: 'x', kind: 'EARNED' })).code).toBe('FORBIDDEN');

    as(deps, OFFICERS.leaveCos);
    expect(ok(endpoints.api_listApplications(deps, {}))).toEqual([]);
    expect(err(endpoints.api_getApplication(deps, { applicationId: app.applicationId })).code).toBe('NOT_FOUND');
    expect(ok(endpoints.api_listCredits(deps, {})).map((c) => c.employeeId)).toEqual([deps.ids.cos]);
    expect(err(endpoints.api_saveCredits(deps, { employeeId: deps.ids.staff, asOf: '2026-11-30', vlBalance: 1, slBalance: 1 })).code).toBe('FORBIDDEN');
    ok(endpoints.api_saveCoc(deps, { employeeId: deps.ids.cos, earnedOn: '2026-11-30', hours: 8, reference: 'Beginning balance', kind: 'EARNED' }));
  });

  it('do not open the DTR, schedules or People pages', () => {
    const deps = withOfficers();
    as(deps, OFFICERS.leaveRegular);
    expect(err(endpoints.api_attendanceSummary(deps, { month: '2026-11' })).code).toBe('FORBIDDEN');
    expect(err(endpoints.api_dtr(deps, { month: '2026-11', employeeId: deps.ids.staff })).code).toBe('FORBIDDEN');
    expect(err(endpoints.api_weekSchedules(deps, { week: '2026-12-07' })).code).toBe('FORBIDDEN');
    expect(err(endpoints.api_importStaff(deps, { apply: false, rows: [{ email: 'new.person@dhsud.gov.ph' }] })).code).toBe('FORBIDDEN');
  });
});

describe('DTR and schedule officers', () => {
  it('the DTR officer sees anyone\'s DTR and the summary, but not leave or schedules', () => {
    const deps = withOfficers();
    as(deps, OFFICERS.dtr);
    ok(endpoints.api_dtr(deps, { month: '2026-11', employeeId: deps.ids.staff }));
    ok(endpoints.api_attendanceSummary(deps, { month: '2026-11' }));
    ok(endpoints.api_addTravelMark(deps, { employeeId: deps.ids.staff, kind: 'TRAVEL_ORDER', number: '1', dateFrom: '2026-11-24', dateTo: '2026-11-24' }));
    expect(err(endpoints.api_listApplications(deps, {})).code).toBe('FORBIDDEN');
    expect(err(endpoints.api_listCredits(deps, {})).code).toBe('FORBIDDEN');
    expect(err(endpoints.api_saveWeekSchedules(deps, { week: '2026-12-07', changes: [] })).code).toBe('FORBIDDEN');
  });

  it('the schedule officer sets schedules, memos and holidays, and nothing else', () => {
    const deps = withOfficers();
    as(deps, OFFICERS.schedules);
    ok(endpoints.api_saveWeekSchedules(deps, { week: '2026-12-07', changes: [{ employeeId: deps.ids.staff, schedule: 'COMPRESSED' }] }));
    ok(endpoints.api_saveOfficeHours(deps, { dateFrom: '2026-12-21', dateTo: '2026-12-23', memo: 'Memo 1' }));
    ok(endpoints.api_saveHoliday(deps, { date: '2026-12-24', name: 'Christmas Eve' }));
    expect(err(endpoints.api_uploadAttendance(deps, { apply: false, fileName: 'r.xls', rows: ROW, links: [] })).code).toBe('FORBIDDEN');
    expect(err(endpoints.api_listApplications(deps, {})).code).toBe('FORBIDDEN');
  });
});

describe('the viewer', () => {
  it('sees every office page but no emails or salaries, and cannot change anything', () => {
    const deps = withOfficers();
    const app = fileVl(deps);
    as(deps, OFFICERS.viewer);
    const people = ok(endpoints.api_listEmployees(deps, {}));
    expect(people.every((p) => p.email === '' && p.salary === '')).toBe(true);
    expect(ok(endpoints.api_listApplications(deps, {}))).toHaveLength(1);
    const detail = ok(endpoints.api_getApplication(deps, { applicationId: app.applicationId }));
    expect(Object.values(detail.can).some(Boolean)).toBe(false);
    ok(endpoints.api_listCredits(deps, {}));
    ok(endpoints.api_dtr(deps, { month: '2026-11', employeeId: deps.ids.staff }));
    ok(endpoints.api_weekSchedules(deps, { week: '2026-12-07' }));
    ok(endpoints.api_getSettings(deps, {}));

    const refused = [
      endpoints.api_recordPaperSignature(deps, { applicationId: app.applicationId, version: detail.version, decision: 'FOR_APPROVAL' }),
      endpoints.api_saveCredits(deps, { employeeId: deps.ids.staff, asOf: '2026-11-30', vlBalance: 1, slBalance: 1 }),
      endpoints.api_saveWeekSchedules(deps, { week: '2026-12-07', changes: [] }),
      endpoints.api_saveHoliday(deps, { date: '2026-12-24', name: 'Christmas Eve' }),
      endpoints.api_uploadAttendance(deps, { apply: false, fileName: 'r.xls', rows: ROW, links: [] }),
      endpoints.api_addTravelMark(deps, { employeeId: deps.ids.staff, kind: 'TRAVEL_ORDER', number: '1', dateFrom: '2026-11-24', dateTo: '2026-11-24' }),
      endpoints.api_saveEmployee(deps, { ...people[0]!, email: 'someone@dhsud.gov.ph' }),
      endpoints.api_importStaff(deps, { apply: false, rows: [{ email: 'new.person@dhsud.gov.ph' }] }),
    ];
    expect(refused.map((r) => (r.ok ? 'OK' : r.error.code))).toEqual(Array(refused.length).fill('FORBIDDEN'));
  });

  it('the office account becomes the viewer once a real administrator exists', () => {
    const deps = seededDeps();
    as(deps, PEOPLE.owner);
    expect(ok(endpoints.api_session(deps, {})).me!.roles).toContain('ADMIN');
    // Make the HR person an administrator directly in the sheet (the app never grants ADMIN).
    const db = deps.db.get();
    const row = db.findOne('Employees', 'employee_id', deps.ids.hr)!;
    db.replace('Employees', deps.ids.hr, { ...row, roles: 'ADMIN' });
    expect(ok(endpoints.api_session(deps, {})).me!.roles).toEqual(['VIEWER']);
    expect(err(endpoints.api_saveHoliday(deps, { date: '2026-12-24', name: 'Christmas Eve' })).code).toBe('FORBIDDEN');
    as(deps, PEOPLE.hr);
    expect(ok(endpoints.api_session(deps, {})).me!.roles).toEqual(['ADMIN']);
  });
});
