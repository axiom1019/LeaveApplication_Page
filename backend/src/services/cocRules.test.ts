/*
 * The COC and CTO rules Ace set on 2026-12-15 (CSC-DBM JC No. 2, s. 2004 and the office's 2-hour rule):
 * COC worked out from overtime (1 or 1.5 per hour, 2-hour minimum, 40 hours a month, 120-hour balance),
 * CTO at most 5 days, and the monthly Certificate of COC Earned with the CTO taken from it.
 */
import { describe, expect, it } from 'vitest';
import type { ApiResult, CocDto } from '@shared/api';
import { cocFromOvertime, ctoAvailmentProblem, monthEnd, overtimeRate } from '@shared/cocRules';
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
let n = 0;
const key = () => `00000000-0000-4000-9100-${(++n).toString(16).padStart(12, '0')}`;
const overtime = (deps: Deps, employeeId: string, earnedOn: string, hours: number) => {
  deps.setActiveEmail(PEOPLE.hr);
  return endpoints.api_saveCoc(deps, { employeeId, earnedOn, hours, reference: `OT ${earnedOn}`, kind: 'OVERTIME' });
};
const on = (list: CocDto[], date: string) => list.find((x) => x.earnedOn === date)!;

describe('cocRules', () => {
  it('rates overtime 1 on a working day and 1.5 on a weekend, holiday or day off', () => {
    const none = new Set<string>();
    expect(overtimeRate('2026-11-24', none, 'STANDARD', [])).toBe(1);
    expect(overtimeRate('2026-11-28', none, 'STANDARD', [])).toBe(1.5);
    expect(overtimeRate('2026-11-24', new Set(['2026-11-24']), 'STANDARD', [])).toBe(1.5);
    expect(overtimeRate('2026-11-27', none, 'COMPRESSED', [])).toBe(1.5);
  });
  it('needs 2 hours and stops at 40 a month and a 120-hour balance', () => {
    expect(cocFromOvertime(1.5, 1, 0, 0).credited).toBe(0);
    expect(cocFromOvertime(10, 1.5, 35, 0)).toMatchObject({ computed: 15, credited: 5 });
    expect(cocFromOvertime(10, 1, 0, 115).note).toContain('120');
  });
  it('wants CTO in half or whole-day blocks, at most 5 days', () => {
    expect(ctoAvailmentProblem(6, 1, ['STANDARD'])).toContain('blocks of 4');
    expect(ctoAvailmentProblem(5, 1, ['COMPRESSED'])).toBe('');
    expect(ctoAvailmentProblem(48, 6, ['STANDARD'])).toContain('at most 5');
    expect(monthEnd('2026-02')).toBe('2026-02-28');
  });
});

describe('COC from overtime', () => {
  it('works out the COC and keeps to the caps', () => {
    const deps = seededDeps(); // today is 2026-12-01
    deps.setActiveEmail(PEOPLE.hr);
    ok(endpoints.api_saveHoliday(deps, { date: '2026-11-30', name: 'Bonifacio Day' }));
    expect(on(ok(overtime(deps, deps.ids.staff, '2026-11-24', 3)), '2026-11-24')).toMatchObject({ hours: 3, overtimeHours: 3, rate: 1 });
    expect(on(ok(overtime(deps, deps.ids.staff, '2026-11-28', 4)), '2026-11-28').hours).toBe(6);
    expect(on(ok(overtime(deps, deps.ids.staff, '2026-11-30', 2)), '2026-11-30').hours).toBe(3);
    expect(err(overtime(deps, deps.ids.staff, '2026-11-25', 1.5)).message).toContain('under 2 hours');
    ok(overtime(deps, deps.ids.staff, '2026-11-26', 10));
    ok(overtime(deps, deps.ids.staff, '2026-11-27', 10));
    const capped = on(ok(overtime(deps, deps.ids.staff, '2026-11-23', 10)), '2026-11-23');
    expect(capped.hours).toBe(8);
    expect(capped.note).toContain('at most 40 hours');
    expect(err(overtime(deps, deps.ids.staff, '2026-11-20', 3)).message).toContain('at most 40 hours');
  });

  it('never lets the balance go over 120 hours', () => {
    const deps = seededDeps();
    deps.setActiveEmail(PEOPLE.hr);
    ok(endpoints.api_saveCoc(deps, { employeeId: deps.ids.staff, earnedOn: '2026-10-01', hours: 110, reference: 'Balance', kind: 'EARNED' }));
    const capped = on(ok(overtime(deps, deps.ids.staff, '2026-11-24', 12)), '2026-11-24');
    expect(capped.hours).toBe(10);
    expect(capped.note).toContain('may not go over 120');
    expect(err(endpoints.api_saveCoc(deps, { employeeId: deps.ids.staff, earnedOn: '2026-11-25', hours: 1, reference: 'Fix', kind: 'EARNED' })).message).toContain('over 120');
  });
});

describe('CTO availment and the Certificate of COC Earned', () => {
  it('allows at most 5 days, and lists the CTO on the back of the month certificate', () => {
    const deps = seededDeps();
    for (const day of ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26']) ok(overtime(deps, deps.ids.staff, day, 10));
    deps.setActiveEmail(PEOPLE.staff);
    const week = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-14'];
    const fileCto = (dates: string[], hours: number) =>
      endpoints.api_fileLeave(deps, { idempotencyKey: key(), form: { leaveType: 'CTO', details: { hours }, dates, commutation: 'NOT_REQUESTED' } });
    expect(err(fileCto(week, 48)).message).toContain('at most 5 working days');
    const app = ok(fileCto(['2026-12-07'], 8));
    for (const [email, decision] of [[PEOPLE.chief, 'FOR_APPROVAL'], [PEOPLE.ao, 'CERTIFIED'], [PEOPLE.rd, 'APPROVED']] as const) {
      deps.setActiveEmail(email);
      const a = ok(endpoints.api_getApplication(deps, { applicationId: app.applicationId }));
      ok(endpoints.api_sign(deps, { applicationId: app.applicationId, version: a.version, method: 'PAPER', decision }));
    }
    deps.setActiveEmail(PEOPLE.hr);
    ok(endpoints.api_fileApplication(deps, { applicationId: app.applicationId }));

    deps.setActiveEmail(PEOPLE.staff);
    const [nov] = ok(endpoints.api_myCocCertificates(deps, {}));
    expect(nov).toMatchObject({ month: '2026-11', hours: 40, dateIssued: '2026-11-30', issued: true, validUntil: '2027-12-31', remainingHours: 32 });
    expect(nov!.uses).toEqual([{ date: '2026-12-07', reference: app.applicationId, usedHours: 8, remainingHours: 32 }]);
    expect(ok(endpoints.api_myCoc(deps, {})).reduce((sum, x) => sum + x.remainingHours, 0)).toBe(32);
    const html = ok(endpoints.api_cocCertificateHtml(deps, { employeeId: deps.ids.staff, month: '2026-11' })).html;
    expect(html).toContain('Certificate of COC Earned');
    expect(html).toContain('RAMON S. MENDOZA');
    expect(html).toContain('Republic of the Philippines');
    expect(html).toContain('data:image/png;base64,');
    expect(html).toContain('ANA S. GARCIA');
    deps.setActiveEmail(PEOPLE.cos);
    expect(err(endpoints.api_cocCertificateHtml(deps, { employeeId: deps.ids.staff, month: '2026-11' })).code).toBe('NOT_FOUND');
    deps.setActiveEmail(PEOPLE.hr);
    expect(ok(endpoints.api_listCocCertificates(deps, { employeeId: deps.ids.staff }))).toHaveLength(1);
  });
});
