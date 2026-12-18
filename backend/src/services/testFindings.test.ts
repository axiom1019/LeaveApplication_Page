/*
 * Careless-user checks found by the Playwright run on 2026-12-17: each typo or impossible value is
 * refused with a plain message instead of being saved.
 */
import { describe, expect, it } from 'vitest';
import type { ApiResult } from '@shared/api';
import { asOfProblem, dayTimesProblem, parseAmount } from '@shared/checks';
import { endpoints } from '../api/endpoints';
import { PEOPLE, seededDeps } from '../testing/fixtures';

function ok<T>(r: ApiResult<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.data;
}
function err<T>(r: ApiResult<T>) {
  if (r.ok) throw new Error('expected an error');
  return r.error;
}
const NOW = Date.parse('2026-12-16T03:00:00Z');
let n = 0;
const key = () => `00000000-0000-4000-9100-${(++n).toString(16).padStart(12, '0')}`;

describe('shared checks', () => {
  it('reads amounts strictly', () => {
    expect(parseAmount('1,250.5')).toBe(1250.5);
    expect(parseAmount('')).toBeUndefined();
    expect(parseAmount('abc')).toBeNull();
    expect(parseAmount('12abc')).toBeNull();
  });
  it('keeps the leave card date sensible', () => {
    expect(asOfProblem('2026-11-30', '2026-12-16')).toBeNull();
    expect(asOfProblem('2027-03-31', '2026-12-16')).toContain('future');
    expect(asOfProblem('1990-01-31', '2026-12-16')).toContain('years ago');
  });
  it('keeps the four DTR times in order', () => {
    expect(dayTimesProblem({ amIn: '06:50', amOut: '12:03', pmIn: '12:45', pmOut: '16:05' })).toBeNull();
    expect(dayTimesProblem({ amIn: '', amOut: '12:03', pmIn: '', pmOut: '16:05' })).toBeNull();
    expect(dayTimesProblem({ amIn: '17:00', amOut: '08:00', pmIn: '12:45', pmOut: '16:05' })).toContain('morning');
    expect(dayTimesProblem({ amIn: '08:00', amOut: '07:00', pmIn: '', pmOut: '' })).toContain('earlier than AM in');
    expect(dayTimesProblem({ amIn: '07:00', amOut: '12:00', pmIn: '13:00', pmOut: '12:30' })).toContain('earlier than PM in');
  });
});

describe('the server refuses careless values', () => {
  it('import: the template sample row, letters for numbers, yes/no and the COC cap', () => {
    const deps = seededDeps({ nowMs: NOW });
    deps.setActiveEmail(PEOPLE.owner);
    const base = { lastName: 'Santos', firstName: 'Maria', division: 'AFD', position: 'Clerk' };
    const rows = [
      { ...base, email: 'a@dhsud.gov.ph', salary: '35,000', vlBalance: '12.5', slBalance: '10.25', asOf: '2026-11-30', schedule: 'skeletal', soloParent: 'no' },
      { ...base, email: 'b@dhsud.gov.ph', vlBalance: 'abc', slBalance: '3', asOf: '2026-11-30' },
      { ...base, email: 'c@dhsud.gov.ph', soloParent: 'maybe' },
      { ...base, email: 'd@dhsud.gov.ph', cocHours: '500' },
      { ...base, email: 'e@dhsud.gov.ph', vlBalance: '5', slBalance: '5', asOf: '2027-05-31' },
    ];
    const r = ok(endpoints.api_importStaff(deps, { apply: false, rows }));
    expect(r.map((x) => x.action)).toEqual(['ADD', 'ERROR', 'ERROR', 'ERROR', 'ERROR']);
    expect(r[1]!.problems.join()).toContain('VL balance is not a number');
    expect(r[2]!.problems.join()).toContain('yes or no');
    expect(r[3]!.problems.join()).toContain('120-hour');
    expect(r[4]!.problems.join()).toContain('future');
  });

  it('leave card: no future or ancient "as of" date', () => {
    const deps = seededDeps({ nowMs: NOW });
    deps.setActiveEmail(PEOPLE.hr);
    const save = (asOf: string) => endpoints.api_saveCredits(deps, { employeeId: deps.ids.staff, asOf, vlBalance: 10, slBalance: 8 });
    ok(save('2026-11-30'));
    expect(err(save('2027-03-31')).message).toContain('future');
    expect(err(save('1990-01-31')).message).toContain('years ago');
  });

  it('overtime: at most 16 hours on one day, counting what is already there', () => {
    const deps = seededDeps({ nowMs: NOW });
    deps.setActiveEmail(PEOPLE.hr);
    const ot = (hours: number, reference: string) => endpoints.api_saveCoc(deps, { employeeId: deps.ids.staff, earnedOn: '2026-11-02', hours, reference, kind: 'OVERTIME' });
    expect(err(ot(30, 'A')).message).toContain('16 hours');
    ok(ot(10, 'B'));
    expect(err(ot(8, 'C')).message).toContain('10 hours are already recorded');
  });

  it('Fix: refuses times out of order or in the wrong box, and days to come', () => {
    const deps = seededDeps({ nowMs: NOW });
    deps.setActiveEmail(PEOPLE.hr);
    const fix = (date: string, amIn: string, amOut: string) => endpoints.api_correctDay(deps, { employeeId: deps.ids.staff, date, amIn, amOut, pmIn: '12:45', pmOut: '16:05', reason: 'logbook' });
    expect(err(fix('2026-11-05', '17:00', '08:00')).message).toContain('morning');
    expect(err(fix('2026-12-20', '07:00', '12:00')).message).toContain('not come yet');
    ok(fix('2026-11-05', '06:50', '12:03'));
  });

  it('biometric upload leaves out days after today', () => {
    const deps = seededDeps({ nowMs: NOW });
    deps.setActiveEmail(PEOPLE.hr);
    const row = (date: string) => ({ acNo: '101', name: 'Carlo', date, part: 'AM' as const, clockIn: '07:00', clockOut: '12:00' });
    const r = ok(endpoints.api_uploadAttendance(deps, { apply: false, fileName: 'x.csv', rows: [row('2026-11-02'), row('2027-12-15')], links: [] }));
    expect(r.problems.join()).toContain('after today');
  });

  it('removing COC that filed CTO already uses is refused', () => {
    const deps = seededDeps({ nowMs: NOW });
    deps.setActiveEmail(PEOPLE.hr);
    const list = ok(endpoints.api_saveCoc(deps, { employeeId: deps.ids.staff, earnedOn: '2026-11-02', hours: 8, reference: 'OT', kind: 'EARNED' }));
    deps.setActiveEmail(PEOPLE.staff);
    ok(endpoints.api_fileLeave(deps, { idempotencyKey: key(), form: { leaveType: 'CTO', details: { hours: 8 }, dates: ['2026-12-21'], commutation: 'NOT_REQUESTED' } }));
    deps.setActiveEmail(PEOPLE.hr);
    expect(err(endpoints.api_deleteCoc(deps, { entryId: list[0]!.entryId })).code).toBe('CONFLICT');
    expect(ok(endpoints.api_listCoc(deps, { employeeId: deps.ids.staff }))).toHaveLength(1);
  });

  it('7.A and 7.C take numbers that add up', () => {
    const deps = seededDeps({ nowMs: NOW });
    deps.setActiveEmail(PEOPLE.staff);
    const app = ok(endpoints.api_fileLeave(deps, { idempotencyKey: key(), form: { leaveType: 'VL', details: { location: 'PH' }, dates: ['2026-12-21'], commutation: 'NOT_REQUESTED' } }));
    const id = app.applicationId;
    const version = () => ok(endpoints.api_getApplication(deps, { applicationId: id })).version;
    deps.setActiveEmail(PEOPLE.chief);
    ok(endpoints.api_sign(deps, { applicationId: id, version: version(), method: 'PAPER', decision: 'FOR_APPROVAL' }));
    deps.setActiveEmail(PEOPLE.ao);
    const sign7a = (credits: Record<string, string>) => endpoints.api_sign(deps, { applicationId: id, version: version(), method: 'PAPER', decision: 'CERTIFIED', credits });
    expect(err(sign7a({ vlEarned: 'abc' })).message).toContain('number');
    expect(err(sign7a({ vlEarned: '-5' })).message).toContain('number');
    expect(err(sign7a({ vlEarned: '13.75', vlLess: '1', vlBalance: '20' })).message).toContain('not 20');
    ok(sign7a({ vlEarned: '13.75', vlLess: '1', vlBalance: '12.75' }));
    deps.setActiveEmail(PEOPLE.rd);
    const sign7c = (daysWithPay: string, daysWithoutPay = '') => endpoints.api_sign(deps, { applicationId: id, version: version(), method: 'PAPER', decision: 'APPROVED', daysWithPay, daysWithoutPay });
    expect(err(sign7c('7')).message).toContain('1 working day');
    expect(err(sign7c('1', 'abc')).message).toContain('number');
    ok(sign7c('1'));
  });

  it('turns built-in validation messages into plain words', () => {
    const deps = seededDeps({ nowMs: NOW });
    deps.setActiveEmail(PEOPLE.hr);
    const e = err(endpoints.api_saveCoc(deps, { employeeId: deps.ids.staff, earnedOn: '2026-11-02', hours: 500, reference: 'X', kind: 'EARNED' }));
    expect(e.message).toBe('Must be 400 or less.');
  });
});
