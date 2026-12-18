/*
 * Ace 2026-12-17: on a holiday week Central Office sometimes sets 8:00 AM to 5:00 PM for the rest of the
 * week by memo; without a memo, skeletal and compressed stay. HR adds the memo's dates under Work schedules.
 */
import { describe, expect, it } from 'vitest';
import type { ApiResult } from '@shared/api';
import { leaveDays, memoChanges } from '@shared/schedule';
import { endpoints } from '../api/endpoints';
import type { Deps } from '../platform/types';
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
const as = (deps: Deps & { setActiveEmail(e: string): void }, email: string) => deps.setActiveEmail(email);

const day = (acNo: string, date: string, amIn: string, amOut: string, pmIn: string, pmOut: string) => [
  { acNo, name: 'X', date, part: 'AM' as const, clockIn: amIn, clockOut: amOut },
  { acNo, name: 'X', date, part: 'PM' as const, clockIn: pmIn, clockOut: pmOut },
];

describe('office hours memos', () => {
  it('counts leave days by the memo: 8 hours a day, Friday included, over a compressed week', () => {
    const memo = memoChanges([{ dateFrom: '2026-12-21', dateTo: '2026-12-23', schedule: 'MEMO_8_TO_5' }]);
    const compressed = [{ from: '2026-12-14', schedule: 'COMPRESSED' as const }];
    const inMemo = leaveDays(['2026-12-21', '2026-12-22'], new Set(), 'STANDARD', [...compressed, ...memo]);
    expect(inMemo).toMatchObject({ workingDays: 2, creditDays: 2, hours: 16 });
    const after = leaveDays(['2026-12-28', '2027-01-01'], new Set(), 'STANDARD', [...compressed, ...memo]);
    // After the memo the compressed week is back: Friday off, 1.25 a day.
    expect(after).toMatchObject({ workingDays: 1, creditDays: 1.25 });
  });

  it('sets 8:00 to 5:00 on the DTR for everyone on the memo dates; HR adds and removes memos', () => {
    const deps = seededDeps({ nowMs: NOW });
    as(deps, PEOPLE.owner);
    const p = ok(endpoints.api_listEmployees(deps, {})).find((e) => e.employeeId === deps.ids.staff)!;
    ok(endpoints.api_saveEmployee(deps, { ...p, workSchedule: 'COMPRESSED' }));
    as(deps, PEOPLE.hr);
    const rows = [...day('7', '2026-11-26', '07:55', '12:00', '12:40', '17:00'), ...day('7', '2026-11-27', '08:05', '12:00', '12:40', '17:00')];
    ok(endpoints.api_uploadAttendance(deps, { apply: true, fileName: 'r.xls', rows, links: [{ acNo: '7', employeeId: deps.ids.staff }] }));

    const before = ok(endpoints.api_dtr(deps, { month: '2026-11', employeeId: deps.ids.staff })).days;
    expect(before.find((d) => d.date === '2026-11-26')).toMatchObject({ schedule: 'COMPRESSED', undertimeMinutes: 60 });
    expect(before.find((d) => d.date === '2026-11-27')?.status).toBe('DAY_OFF');

    const list = ok(endpoints.api_saveOfficeHours(deps, { dateFrom: '2026-11-26', dateTo: '2026-11-27', memo: 'RO Memo 2026-88' }));
    expect(list).toHaveLength(1);
    const memo = ok(endpoints.api_dtr(deps, { month: '2026-11', employeeId: deps.ids.staff })).days;
    expect(memo.find((d) => d.date === '2026-11-26')).toMatchObject({ schedule: 'MEMO_8_TO_5', undertimeMinutes: 0, lateMinutes: 0 });
    expect(memo.find((d) => d.date === '2026-11-27')).toMatchObject({ schedule: 'MEMO_8_TO_5', lateMinutes: 5 });
    // Other days keep the person's own schedule.
    expect(memo.find((d) => d.date === '2026-11-25')?.schedule).toBe('COMPRESSED');
    // A person with no schedule changes of their own gets the memo too.
    expect(ok(endpoints.api_dtr(deps, { month: '2026-11', employeeId: deps.ids.cos })).days.find((d) => d.date === '2026-11-27')?.schedule).toBe('MEMO_8_TO_5');
    // The Work schedules page shows people's own schedules, not the memo.
    expect(ok(endpoints.api_weekSchedules(deps, { week: '2026-11-23' })).find((r) => r.employeeId === deps.ids.staff)?.schedule).toBe('COMPRESSED');

    expect(err(endpoints.api_saveOfficeHours(deps, { dateFrom: '2026-11-27', dateTo: '2026-11-30', memo: 'Other' })).code).toBe('CONFLICT');
    expect(err(endpoints.api_saveOfficeHours(deps, { dateFrom: '2026-11-27', dateTo: '2026-11-20', memo: 'Backwards' })).code).toBe('VALIDATION');
    as(deps, PEOPLE.staff);
    expect(err(endpoints.api_saveOfficeHours(deps, { dateFrom: '2026-12-01', dateTo: '2026-12-01', memo: 'Mine' })).code).toBe('FORBIDDEN');
    as(deps, PEOPLE.hr);
    expect(ok(endpoints.api_removeOfficeHours(deps, { entryId: list[0]!.entryId }))).toHaveLength(0);
    expect(ok(endpoints.api_dtr(deps, { month: '2026-11', employeeId: deps.ids.staff })).days.find((d) => d.date === '2026-11-27')?.status).toBe('DAY_OFF');
  });
});
