/* Ace 2026-12-17: the Philippine holidays repeat every year on their own; announced ones are added by hand. */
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
let n = 0;
const key = () => `00000000-0000-4000-9300-${(++n).toString(16).padStart(12, '0')}`;

describe('yearly holidays', () => {
  it('are there every year without HR typing them, and leave files around them', () => {
    const deps = seededDeps({ nowMs: Date.parse('2026-12-16T03:00:00Z'), yearlyHolidays: true });
    deps.setActiveEmail(PEOPLE.hr);
    const list = ok(endpoints.api_listHolidays(deps, {}));
    const names = new Map(list.map((h) => [h.date, h.name]));
    expect(names.get('2026-12-25')).toBe('Christmas Day');
    expect(names.get('2027-03-25')).toBe('Maundy Thursday');
    expect(names.get('2027-08-30')).toBe('National Heroes Day');
    expect(names.get('2031-06-12')).toBe('Independence Day');
    expect(list.find((h) => h.date === '2027-12-30')).toMatchObject({ yearly: true, removed: false });
    // Bootstrap (date picker) carries them too.
    expect(ok(endpoints.api_bootstrap(deps, {})).holidays.some((h) => h.date === '2027-01-01')).toBe(true);

    deps.setActiveEmail(PEOPLE.staff);
    const file = (dates: string[]) =>
      endpoints.api_fileLeave(deps, { idempotencyKey: key(), form: { leaveType: 'SPL', details: { location: 'PH' }, dates, commutation: 'NOT_REQUESTED' } as never });
    expect(err(file(['2026-12-24', '2026-12-25'])).message).toContain('days off or holidays');
    expect(err(endpoints.api_deleteHoliday(deps, { date: '2026-12-24' })).code).toBe('FORBIDDEN');
  });

  it('can be turned off for one year (moved by proclamation) and back on; announced ones are added by hand', () => {
    const deps = seededDeps({ nowMs: Date.parse('2026-12-16T03:00:00Z'), yearlyHolidays: true });
    deps.setActiveEmail(PEOPLE.hr);
    let list = ok(endpoints.api_deleteHoliday(deps, { date: '2027-08-21' }));
    expect(list.find((h) => h.date === '2027-08-21')).toMatchObject({ yearly: true, removed: true });
    expect(list.find((h) => h.date === '2028-08-21')).toMatchObject({ removed: false });
    expect(ok(endpoints.api_bootstrap(deps, {})).holidays.some((h) => h.date === '2027-08-21')).toBe(false);
    list = ok(endpoints.api_saveHoliday(deps, { date: '2027-08-23', name: 'Ninoy Aquino Day (moved)' }));
    expect(list.find((h) => h.date === '2027-08-23')).toMatchObject({ yearly: false, removed: false });
    list = ok(endpoints.api_deleteHoliday(deps, { date: '2027-08-21' }));
    expect(list.find((h) => h.date === '2027-08-21')).toMatchObject({ name: 'Ninoy Aquino Day', removed: false });
    list = ok(endpoints.api_saveHoliday(deps, { date: '2027-02-06', name: 'Chinese New Year' }));
    list = ok(endpoints.api_deleteHoliday(deps, { date: '2027-02-06' }));
    expect(list.some((h) => h.date === '2027-02-06')).toBe(false);
    // A renamed yearly holiday keeps the new name; removing it turns it off instead of deleting it.
    list = ok(endpoints.api_saveHoliday(deps, { date: '2027-12-24', name: 'Christmas Eve (no work)' }));
    expect(list.find((h) => h.date === '2027-12-24')).toMatchObject({ name: 'Christmas Eve (no work)', yearly: true });
    list = ok(endpoints.api_deleteHoliday(deps, { date: '2027-12-24' }));
    expect(list.find((h) => h.date === '2027-12-24')).toMatchObject({ name: 'Christmas Eve', removed: true });
  });
});
