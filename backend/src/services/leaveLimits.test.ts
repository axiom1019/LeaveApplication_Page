/*
 * Ace's rules of 2026-12-17: leave can't be longer than the credits left, signatories see what is
 * left, and only sick leave may be filed for days that have passed.
 */
import { describe, expect, it } from 'vitest';
import type { ApiResult } from '@shared/api';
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
const NOW = Date.parse('2026-12-16T03:00:00Z'); // Wednesday 2026-12-16, Manila
let n = 0;
const key = () => `00000000-0000-4000-9200-${(++n).toString(16).padStart(12, '0')}`;

function setup(vl = 2, sl = 1) {
  const deps = seededDeps({ nowMs: NOW });
  deps.setActiveEmail(PEOPLE.hr);
  ok(endpoints.api_saveCredits(deps, { employeeId: deps.ids.staff, asOf: '2026-11-30', vlBalance: vl, slBalance: sl }));
  deps.setActiveEmail(PEOPLE.staff);
  const file = (leaveType: string, dates: string[], details: Record<string, unknown> = {}) =>
    endpoints.api_fileLeave(deps, { idempotencyKey: key(), form: { leaveType, details, dates, commutation: 'NOT_REQUESTED' } as never });
  return { deps, file };
}

describe('leave limits', () => {
  it('refuses vacation leave longer than the days left (no full month since the as-of date)', () => {
    const { file } = setup(2, 1);
    const e = err(file('VL', ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-28'], { location: 'PH' }));
    expect(e.message).toContain('2 days of Vacation Leave left');
    ok(file('VL', ['2026-12-21', '2026-12-22'], { location: 'PH' }));
    // 2 on hold now, 0 left.
    expect(err(file('VL', ['2026-12-28', '2026-12-29'], { location: 'PH' })).message).toContain('on hold');
  });

  it('sick leave beyond its balance comes out of vacation leave, up to what VL has', () => {
    const { deps, file } = setup(2, 1);
    const sick = { sick: 'OUTPATIENT', illness: 'flu' };
    // 1 SL + 2 VL = 3 days at most.
    expect(err(file('SL', ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'], sick)).message).toContain('at most 3');
    const app = ok(file('SL', ['2026-12-07', '2026-12-08'], sick));
    expect(app.creditsLeft).toEqual([
      { label: 'Sick Leave', unit: 'days', before: 1, thisApplication: 1, after: 0, note: '' },
      { label: 'Vacation Leave', unit: 'days', before: 2, thisApplication: 1, after: 1, note: '' },
    ]);
    // The day beyond SL is on hold against VL now: 1 VL day left.
    const mine = ok(endpoints.api_myCredits(deps, {}));
    expect(mine.lines.find((l) => l.code === 'SL')!.available).toBe(0);
    expect(mine.lines.find((l) => l.code === 'VL')!.available).toBe(1);
    expect(err(file('VL', ['2026-12-21', '2026-12-22'], { location: 'PH' })).message).toContain('1 day of Vacation Leave left');
  });

  it('forced leave also needs the vacation leave', () => {
    const { file } = setup(0, 5);
    // FL has 5 days, but VL has 0.
    expect(err(file('FL', ['2026-12-21', '2026-12-22'])).message).toContain('Vacation Leave left');
  });

  it('only sick leave can be filed for days that have passed', () => {
    const { file } = setup(10, 10);
    expect(err(file('VL', ['2026-12-14'], { location: 'PH' })).message).toContain('Only sick leave');
    expect(err(file('SPL', ['2026-12-15'], { location: 'PH' })).message).toContain('Only sick leave');
    ok(file('SL', ['2026-12-14'], { sick: 'OUTPATIENT', illness: 'flu' }));
    ok(file('VL', ['2026-12-16'], { location: 'PH' })); // today is fine
  });

  it('the application shows the credits left to signatories', () => {
    const { deps, file } = setup(5, 5);
    const app = ok(file('VL', ['2026-12-21', '2026-12-22'], { location: 'PH' }));
    deps.setActiveEmail(PEOPLE.chief);
    const seen = ok(endpoints.api_getApplication(deps, { applicationId: app.applicationId }));
    expect(seen.creditsLeft).toEqual([{ label: 'Vacation Leave', unit: 'days', before: 5, thisApplication: 2, after: 3, note: '' }]);
  });
});
