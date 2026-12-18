/*
 * Transaction details: each kind of leave lists what was earned and deducted, oldest first, and ends at
 * the "Available" figure of the same line in the credits table.
 */
import { describe, expect, it } from 'vitest';
import type { ApiResult } from '@shared/api';
import { endpoints } from '../api/endpoints';
import { PEOPLE, seededDeps } from '../testing/fixtures';
import { monthEndsBetween } from './creditHistory';

type Deps = ReturnType<typeof seededDeps>;
function ok<T>(r: ApiResult<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.data;
}
const as = (deps: Deps, email: string) => deps.setActiveEmail(email);
let n = 0;
const key = () => `00000000-0000-4000-9100-${(++n).toString(16).padStart(12, '0')}`;
const file = (deps: Deps, leaveType: string, dates: string[], details: Record<string, string | number>) => {
  as(deps, PEOPLE.staff);
  return ok(endpoints.api_fileLeave(deps, { idempotencyKey: key(), form: { leaveType, details, dates, commutation: 'NOT_REQUESTED' } }));
};
const approve = (deps: Deps, applicationId: string) => {
  for (const [email, decision] of [[PEOPLE.chief, 'FOR_APPROVAL'], [PEOPLE.ao, 'CERTIFIED'], [PEOPLE.rd, 'APPROVED']] as const) {
    as(deps, email);
    const a = ok(endpoints.api_getApplication(deps, { applicationId }));
    ok(endpoints.api_sign(deps, { applicationId, version: a.version, method: 'PAPER', decision }));
  }
  as(deps, PEOPLE.hr);
  ok(endpoints.api_fileApplication(deps, { applicationId }));
};

describe('credit transaction details', () => {
  it('lists the month-ends credits are earned on', () => {
    expect(monthEndsBetween('2026-09-15', '2026-12-17')).toEqual(['2026-09-30', '2026-10-31', '2026-11-30']);
    expect(monthEndsBetween('2026-09-30', '2026-10-31')).toEqual(['2026-10-31']);
    expect(monthEndsBetween('2026-11-20', '2027-01-05')).toEqual(['2026-11-30', '2026-12-31']);
  });

  it('shows earnings and deductions and ends at the available figure of each line', () => {
    const deps = seededDeps(); // today is 2026-12-01
    as(deps, PEOPLE.hr);
    ok(endpoints.api_saveCredits(deps, { employeeId: deps.ids.staff, asOf: '2026-09-15', vlBalance: 10, slBalance: 3 }));
    ok(endpoints.api_saveTardiness(deps, { employeeId: deps.ids.staff, month: '2026-10', minutes: 240 }));
    ok(endpoints.api_saveCoc(deps, { employeeId: deps.ids.staff, earnedOn: '2026-11-02', hours: 8, reference: 'OT-R1' }));
    const vl = file(deps, 'VL', ['2026-12-07', '2026-12-08'], { location: 'PH' });
    approve(deps, vl.applicationId);
    const sl = file(deps, 'SL', ['2026-11-25', '2026-11-26'], { sick: 'OUTPATIENT', illness: 'Flu' });
    file(deps, 'CTO', ['2026-12-09'], { hours: 4 });

    as(deps, PEOPLE.staff);
    const credits = ok(endpoints.api_myCredits(deps, {}));
    const history = ok(endpoints.api_myCreditHistory(deps, {}));
    expect(history.map((h) => h.code)).toEqual(credits.lines.map((l) => l.code));
    for (const line of credits.lines) {
      const rows = history.find((h) => h.code === line.code)!.transactions;
      expect(rows.at(-1)?.balance ?? 0, line.code).toBeCloseTo(line.available, 3);
    }
    const vlRows = history.find((h) => h.code === 'VL')!.transactions;
    expect(vlRows.map((r) => [r.date, r.earned, r.deducted, r.balance])).toEqual([
      ['2026-09-15', 10, 0, 10],
      ['2026-09-30', 1.25, 0, 11.25],
      ['2026-10-31', 1.25, 0, 12.5],
      ['2026-10-31', 0, 0.5, 12],
      ['2026-11-30', 1.25, 0, 13.25],
      ['2026-12-07', 0, 2, 11.25],
    ]);
    expect(vlRows[5]).toMatchObject({ reference: vl.applicationId, description: 'Vacation leave, 2 days until December 8, 2026', onHold: false });
    const slRows = history.find((h) => h.code === 'SL')!.transactions;
    expect(slRows.find((r) => r.reference === sl.applicationId)).toMatchObject({ reference: sl.applicationId, deducted: 2, onHold: true });
    const ctoRows = history.find((h) => h.code === 'CTO')!.transactions;
    expect(ctoRows.map((r) => [r.description, r.balance])).toEqual([
      ['COC earned: 8 hours (OT-R1)', 1],
      ['Compensatory time-off, 4 hours', 0.5],
    ]);
    // Leave applied: every application, newest first, whatever its status.
    as(deps, PEOPLE.hr);
    expect(ok(endpoints.api_leaveAppliedOf(deps, { employeeId: deps.ids.staff })).map((a) => [a.leaveType, a.status])).toEqual([
      ['CTO', 'PENDING'],
      ['SL', 'PENDING'],
      ['VL', 'APPROVED'],
    ]);
  });

  it("shows someone else's details only to their leave officer, admins and the Supervising AO", () => {
    const deps = seededDeps();
    as(deps, PEOPLE.staff);
    const r = endpoints.api_creditHistory(deps, { employeeId: deps.ids.cos });
    expect(r.ok ? '' : r.error.code).toBe('FORBIDDEN');
    as(deps, PEOPLE.ao);
    expect(ok(endpoints.api_creditHistory(deps, { employeeId: deps.ids.cos })).map((h) => h.code)).toEqual(['CTO', 'WELLNESS']);
    as(deps, PEOPLE.staff);
    const r2 = endpoints.api_leaveAppliedOf(deps, { employeeId: deps.ids.cos });
    expect(r2.ok ? '' : r2.error.code).toBe('FORBIDDEN');
  });
});
