/** SPL, forced leave and wellness left as of the leave card date, from HR's summary (Ace, 2026-12-18). */
import { describe, expect, it } from 'vitest';
import type { ApiResult, CreditsDto } from '@shared/api';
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
let n = 0;
const key = () => `00000000-0000-4000-9100-${(++n).toString(16).padStart(12, '0')}`;
const file = (deps: Deps, leaveType: string, dates: string[], details: Record<string, string> = { location: 'PH' }) => {
  as(deps, PEOPLE.staff);
  return endpoints.api_fileLeave(deps, { idempotencyKey: key(), form: { leaveType, details, dates, commutation: 'NOT_REQUESTED' } });
};
const mine = (deps: Deps) => {
  as(deps, PEOPLE.staff);
  return ok(endpoints.api_myCredits(deps, {}));
};
const lineOf = (c: CreditsDto, code: string) => c.lines.find((l) => l.code === code)!;

describe('yearly allowances from the leave card date', () => {
  it('starts SPL, forced leave and wellness from what was left, and counts only leave after that date', () => {
    const deps = seededDeps(); // today is 2026-12-01
    // Leave in the app before the date is already in HR's figure.
    ok(file(deps, 'SPL', ['2026-12-01'], { location: 'PH' }));
    as(deps, PEOPLE.hr);
    const saved = ok(
      endpoints.api_saveCredits(deps, { employeeId: deps.ids.staff, asOf: '2026-12-01', vlBalance: 10, slBalance: 8, splLeft: 1, flLeft: 2, wellnessLeft: 0 }),
    ).find((c) => c.employeeId === deps.ids.staff)!;
    expect([saved.splLeft, saved.flLeft, saved.wellnessLeft]).toEqual([1, 2, 0]);
    const c = mine(deps);
    expect([lineOf(c, 'SPL').used, lineOf(c, 'SPL').onHold, lineOf(c, 'SPL').available]).toEqual([2, 0, 1]);
    expect(lineOf(c, 'FL').available).toBe(2);
    expect(lineOf(c, 'WELLNESS').available).toBe(0);
    expect(lineOf(c, 'SPL').note).toContain('1 left as of December 1, 2026');
    // The filing check uses the same figure.
    expect(err(file(deps, 'SPL', ['2026-12-14', '2026-12-15'])).message).toContain('Special Privilege Leave');
    ok(file(deps, 'SPL', ['2026-12-14']));
    expect(lineOf(mine(deps), 'SPL').available).toBe(0);
    expect(err(file(deps, 'WELLNESS', ['2026-12-16'], { purpose: 'Rest' })).message).toContain('Wellness');
    // Transaction details show the opening line.
    const history = ok(endpoints.api_myCreditHistory(deps, {})).find((h) => h.code === 'SPL')!;
    expect(history.transactions.map((t) => t.description)).toContain('Used by December 1, 2026 (leave card)');
  });

  it('blank figures keep the full allowance, and a figure from last year is ignored', () => {
    const deps = seededDeps();
    as(deps, PEOPLE.hr);
    ok(endpoints.api_saveCredits(deps, { employeeId: deps.ids.staff, asOf: '2026-11-30', vlBalance: 10, slBalance: 8 }));
    expect(lineOf(mine(deps), 'SPL').available).toBe(3);
    as(deps, PEOPLE.hr);
    ok(endpoints.api_saveCredits(deps, { employeeId: deps.ids.staff, asOf: '2025-12-31', vlBalance: 10, slBalance: 8, splLeft: 0 }));
    expect(lineOf(mine(deps), 'SPL').available).toBe(3);
  });

  it('import reads SPL, forced leave and wellness left, and checks them', () => {
    const deps = seededDeps();
    as(deps, PEOPLE.owner);
    const base = { email: PEOPLE.staff, vlBalance: '10', slBalance: '8', asOf: '2026-12-01' };
    const bad = ok(
      endpoints.api_importStaff(deps, {
        apply: false,
        rows: [
          { ...base, splLeft: '4' },
          { email: PEOPLE.staff, wellnessLeft: '2' },
        ],
      }),
    );
    expect(bad[0]!.problems.join()).toContain('SPL left should be a number from 0 to 3');
    expect(bad[1]!.problems.join()).toContain('needs the VL/SL balance');
    ok(endpoints.api_importStaff(deps, { apply: true, rows: [{ ...base, splLeft: '2', flLeft: '5', wellnessLeft: '1' }] }));
    const c = mine(deps);
    expect([lineOf(c, 'SPL').available, lineOf(c, 'FL').available, lineOf(c, 'WELLNESS').available]).toEqual([2, 5, 1]);
    // Importing VL/SL again for the same date keeps the figures.
    as(deps, PEOPLE.owner);
    ok(endpoints.api_importStaff(deps, { apply: true, rows: [base] }));
    expect(lineOf(mine(deps), 'SPL').available).toBe(2);
  });
});
