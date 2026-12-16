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

describe('double clicks do not save twice', () => {
  it('refuses the same COC entry saved again within two minutes, allows it later', () => {
    const deps = seededDeps();
    deps.setActiveEmail(PEOPLE.hr);
    const entry = { employeeId: deps.ids.staff, earnedOn: '2026-11-02', hours: 8, reference: 'OT-R1' };
    ok(endpoints.api_saveCoc(deps, entry));
    expect(err(endpoints.api_saveCoc(deps, entry)).code).toBe('CONFLICT');
    ok(endpoints.api_saveCoc(deps, { ...entry, reference: 'OT-R2' }));
    deps.advance(3 * 60_000);
    expect(ok(endpoints.api_saveCoc(deps, entry)).filter((x) => x.reference === 'OT-R1')).toHaveLength(2);
  });

  it('refuses the same late and undertime entry twice in a row', () => {
    const deps = seededDeps();
    deps.setActiveEmail(PEOPLE.hr);
    const entry = { employeeId: deps.ids.staff, month: '2026-11', minutes: 30 };
    ok(endpoints.api_saveTardiness(deps, entry));
    expect(err(endpoints.api_saveTardiness(deps, entry)).code).toBe('CONFLICT');
  });

  it('refuses the same Travel Order on the same dates', () => {
    const deps = seededDeps();
    deps.setActiveEmail(PEOPLE.staff);
    const mark = { kind: 'TRAVEL_ORDER', number: '2026-15', dateFrom: '2026-11-24', dateTo: '2026-11-25' } as const;
    ok(endpoints.api_addTravelMark(deps, mark));
    expect(err(endpoints.api_addTravelMark(deps, mark)).code).toBe('CONFLICT');
    ok(endpoints.api_addTravelMark(deps, { ...mark, number: '2026-16' }));
  });
});
