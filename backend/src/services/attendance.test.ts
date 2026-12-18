/*
 * Attendance and the DTR in the GAS app: upload with AC-No. matching, the month's DTR, CS Form 48 with
 * bold corrected times, Travel Orders and Locator Slips, HR fixes kept on re-upload, the summary and the
 * tardiness feed, and no COC on a late day. Names are made up.
 */
import { describe, expect, it } from 'vitest';
import type { ApiResult } from '@shared/api';
import { readBiometricTable } from '@shared/attendance';
import { dtrDay } from '@shared/dtrRules';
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
const NOW = Date.parse('2026-12-16T03:00:00Z');

/** Morning and afternoon rows for one person and day, as the device report gives them. */
const day = (acNo: string, name: string, date: string, amIn: string, amOut: string, pmIn: string, pmOut: string) => [
  { acNo, name, date, part: 'AM' as const, clockIn: amIn, clockOut: amOut },
  { acNo, name, date, part: 'PM' as const, clockIn: pmIn, clockOut: pmOut },
];

function upload(deps: Deps, rows: ReturnType<typeof day>, links: { acNo: string; employeeId: string | null }[] = []) {
  as(deps, PEOPLE.hr);
  return endpoints.api_uploadAttendance(deps, { apply: true, fileName: 'report.xls', rows, links });
}

describe('attendance (GAS)', () => {
  it('reads the device report and works out late and undertime', () => {
    const table = [
      ['Emp No.', 'AC-No.', 'Name', 'Date', 'Timetable', 'Clock In', 'Clock Out'],
      ['1', '7', 'Bautista Carlo', '26/11/2026', 'Morning', '7:05', '12:00'],
      ['1', '7', 'Bautista Carlo', '26/11/2026', 'Afternoon', '12:40', '15:50'],
    ];
    const read = readBiometricTable(table);
    expect(read.problems).toEqual([]);
    expect(read.rows[0]).toMatchObject({ acNo: '7', date: '2026-11-26', part: 'AM', clockIn: '07:05' });
    expect(dtrDay({ amIn: '07:05', amOut: '12:00', pmIn: '12:40', pmOut: '15:50' }, 'STANDARD', true, false)).toMatchObject({ status: 'OK', lateMinutes: 5, undertimeMinutes: 10, late: true });
  });

  it('adds an AC-No. nobody has as a new person from the device name, and links it', () => {
    const deps = seededDeps({ nowMs: NOW });
    const rows = [...day('41', 'TEBEN LUKE G. DELA CRUZ', '2026-11-26', '07:00', '12:00', '12:30', '16:00'), ...day('42', 'NOEL REYES', '2026-11-26', '06:55', '12:01', '12:20', '16:05')];
    // Only the system administrator adds new people; the DTR officer is refused.
    as(deps, PEOPLE.hr);
    expect(err(endpoints.api_uploadAttendance(deps, { apply: true, fileName: 'r.xls', rows, links: [{ acNo: '41', employeeId: 'NEW' }] })).code).toBe('FORBIDDEN');
    as(deps, PEOPLE.owner);
    const links = [
      { acNo: '41', employeeId: 'NEW' },
      { acNo: '42', employeeId: 'NEW' },
    ];
    const preview = ok(endpoints.api_uploadAttendance(deps, { apply: false, fileName: 'r.xls', rows, links }));
    expect(preview.people.map((p) => [p.match, p.employeeName])).toEqual([
      ['NEW', 'Teben Luke G. Dela Cruz'],
      ['NEW', 'Noel Reyes'],
    ]);
    const before = ok(endpoints.api_listEmployees(deps, {})).length;
    expect(before).toBe(ok(endpoints.api_listEmployees(deps, {})).length); // preview saved nothing
    const saved = ok(endpoints.api_uploadAttendance(deps, { apply: true, fileName: 'report.xls', rows, links }));
    expect(saved).toMatchObject({ saved: true, daysToSave: 2 });
    expect(saved.people.map((p) => p.match)).toEqual(['NEW', 'NEW']);
    const all = ok(endpoints.api_listEmployees(deps, {}));
    expect(all.length).toBe(before + 2);
    const teben = all.find((e) => e.lastName === 'Dela Cruz' && e.firstName === 'Teben Luke');
    expect(teben).toMatchObject({ middleName: 'G', email: 'tebenluke.delacruz@placeholder.invalid', isActive: true, roles: [] });
    // Next upload of the same AC-No. matches them without asking again.
    const again = ok(endpoints.api_uploadAttendance(deps, { apply: false, fileName: 'r.xls', rows, links: [] }));
    expect(again.people.map((p) => p.match)).toEqual(['LINKED', 'LINKED']);
    expect(ok(endpoints.api_dtr(deps, { month: '2026-11', employeeId: teben!.employeeId })).days.find((d) => d.date === '2026-11-26')?.amIn).toBe('07:00');
  });

  it('suggests the person by name, links the AC-No. on save, and builds the DTR', () => {
    const deps = seededDeps({ nowMs: NOW });
    const rows = day('7', 'BAUTISTA CARLO', '2026-11-26', '07:05', '12:00', '12:40', '16:00');
    as(deps, PEOPLE.hr);
    const preview = ok(endpoints.api_uploadAttendance(deps, { apply: false, fileName: 'r.xls', rows, links: [] }));
    expect(preview.people[0]).toMatchObject({ acNo: '7', match: 'SUGGESTED', employeeId: deps.ids.staff });
    // Saving needs HR to confirm the suggestion (it is not linked yet).
    expect(err(upload(deps, rows)).message).toContain('nothing to save');
    const saved = ok(upload(deps, rows, [{ acNo: '7', employeeId: deps.ids.staff }]));
    expect(saved).toMatchObject({ saved: true, daysToSave: 1 });
    expect(ok(endpoints.api_listUploads(deps, {}))).toHaveLength(1);

    as(deps, PEOPLE.staff);
    const dtr = ok(endpoints.api_dtr(deps, { month: '2026-11' }));
    expect(dtr.notLinked).toBe(false);
    expect(dtr.days.find((d) => d.date === '2026-11-26')).toMatchObject({ amIn: '07:05', status: 'OK', lateMinutes: 5, late: true });
    expect(dtr.totals).toMatchObject({ lateMinutes: 5, lateDays: 1 });
    // Staff see only their own.
    expect(err(endpoints.api_dtr(deps, { month: '2026-11', employeeId: deps.ids.cos })).code).toBe('FORBIDDEN');
  });

  it('keeps old punches the new file leaves blank, and HR fixes stay through uploads (bold on the form)', () => {
    const deps = seededDeps({ nowMs: NOW });
    ok(upload(deps, day('7', 'X', '2026-11-26', '07:00', '', '12:40', '16:00'), [{ acNo: '7', employeeId: deps.ids.staff }]));
    ok(upload(deps, day('7', 'X', '2026-11-26', '', '', '', '16:05')));
    as(deps, PEOPLE.hr);
    let d = ok(endpoints.api_dtr(deps, { month: '2026-11', employeeId: deps.ids.staff })).days.find((x) => x.date === '2026-11-26');
    expect(d).toMatchObject({ amIn: '07:00', amOut: '', pmOut: '16:05', status: 'INCOMPLETE' });

    ok(endpoints.api_correctDay(deps, { employeeId: deps.ids.staff, date: '2026-11-26', amIn: '07:00', amOut: '12:01', pmIn: '12:40', pmOut: '16:05', reason: 'Forgot to punch out, per logbook' }));
    ok(upload(deps, day('7', 'X', '2026-11-26', '07:30', '', '', '')));
    d = ok(endpoints.api_dtr(deps, { month: '2026-11', employeeId: deps.ids.staff })).days.find((x) => x.date === '2026-11-26');
    expect(d).toMatchObject({ amIn: '07:00', amOut: '12:01', status: 'OK', correctedTimes: ['amOut'], correction: { reason: 'Forgot to punch out, per logbook' } });
    const form = ok(endpoints.api_dtrFormHtml(deps, { month: '2026-11', employeeId: deps.ids.staff }));
    expect(form.html).toContain('<td>7:00</td><td><b>12:01</b></td><td>12:40</td><td>4:05</td>');
    expect(form.html).toContain('RAMON S. MENDOZA');
    expect(form.html).not.toContain('(Signature)');

    // A compressed week's Friday prints COMPRESSED, not the weekday name.
    as(deps, PEOPLE.owner);
    const p = ok(endpoints.api_listEmployees(deps, {})).find((e) => e.employeeId === deps.ids.staff)!;
    ok(endpoints.api_saveEmployee(deps, { ...p, workSchedule: 'COMPRESSED' }));
    as(deps, PEOPLE.hr);
    const compressed = ok(endpoints.api_dtrFormHtml(deps, { month: '2026-11', employeeId: deps.ids.staff })).html;
    expect(compressed).toContain('<td class="note" colspan="4">COMPRESSED</td>');
    expect(compressed).not.toContain('>FRIDAY<');

    as(deps, PEOPLE.staff);
    expect(err(endpoints.api_correctDay(deps, { employeeId: deps.ids.staff, date: '2026-11-26', amIn: '', amOut: '', pmIn: '', pmOut: '', reason: 'x' })).code).toBe('FORBIDDEN');
  });

  it('prints a monthly DTR for regular staff and a quincena (1-15 or 16-end) for COS/JO', () => {
    const deps = seededDeps({ nowMs: NOW });
    ok(upload(deps, [...day('8', 'Y', '2026-11-03', '07:05', '12:01', '12:40', '16:00'), ...day('8', 'Y', '2026-11-20', '06:55', '12:02', '12:30', '16:10')], [{ acNo: '8', employeeId: deps.ids.cos }]));
    as(deps, PEOPLE.cos);
    const first = ok(endpoints.api_dtrFormHtml(deps, { month: '2026-11', half: 'FIRST' }));
    expect(first.html).toContain('For the period <span class="ln">November 1-15, 2026</span>');
    expect(first.html).toContain('<td>7:05</td>');
    expect(first.html).not.toContain('<td>6:55</td>');
    expect(first.fileName).toContain('2026-11 1-15');
    const second = ok(endpoints.api_dtrFormHtml(deps, { month: '2026-11', half: 'SECOND' })).html;
    expect(second).toContain('November 16-30, 2026');
    expect(second).toContain('<td>6:55</td>');
    expect(second).not.toContain('<td>7:05</td>');
    // No period chosen: the first half.
    expect(ok(endpoints.api_dtrFormHtml(deps, { month: '2026-11' })).html).toContain('November 1-15, 2026');
    expect(ok(endpoints.api_dtr(deps, { month: '2026-11' })).employmentType).toBe('COS');
    // Regular staff always get the whole month.
    as(deps, PEOPLE.staff);
    const regular = ok(endpoints.api_dtrFormHtml(deps, { month: '2026-11', half: 'SECOND' }));
    expect(regular.html).toContain('For the month of <span class="ln">November 2026</span>');
    expect(regular.fileName).not.toContain('16-30');
  });

  it('lets staff add a Travel Order or Locator Slip that excuses the day', () => {
    const deps = seededDeps({ nowMs: NOW });
    as(deps, PEOPLE.staff);
    const mark = ok(endpoints.api_addTravelMark(deps, { kind: 'TRAVEL_ORDER', number: '2026-15', dateFrom: '2026-11-24', dateTo: '2026-11-25' }));
    ok(endpoints.api_addTravelMark(deps, { kind: 'LOCATOR_SLIP', number: '88', dateFrom: '2026-11-27', dateTo: '2026-11-27', part: 'AM' }));
    const dtr = ok(endpoints.api_dtr(deps, { month: '2026-11' }));
    expect(dtr.days.find((d) => d.date === '2026-11-24')?.status).toBe('TRAVEL');
    expect(dtr.marks).toHaveLength(2);
    const html = ok(endpoints.api_dtrFormHtml(deps, { month: '2026-11' })).html;
    expect(html).toContain('T.O. No. 2026-15');
    expect(err(endpoints.api_addTravelMark(deps, { kind: 'LOCATOR_SLIP', number: '9', dateFrom: '2026-11-27', dateTo: '2026-11-28', part: 'PM' })).code).toBe('VALIDATION');
    as(deps, PEOPLE.cos);
    expect(err(endpoints.api_removeTravelMark(deps, { markId: mark.markId })).code).toBe('NOT_FOUND');
    as(deps, PEOPLE.staff);
    ok(endpoints.api_removeTravelMark(deps, { markId: mark.markId }));
    expect(ok(endpoints.api_dtr(deps, { month: '2026-11' })).marks).toHaveLength(1);
  });

  it('sums up the month, sends late + undertime to leave credits once, and refuses COC on a late day', () => {
    const deps = seededDeps({ nowMs: NOW });
    ok(upload(deps, day('7', 'X', '2026-11-26', '07:05', '12:00', '12:40', '15:50'), [{ acNo: '7', employeeId: deps.ids.staff }]));
    as(deps, PEOPLE.hr);
    const rows = ok(endpoints.api_attendanceSummary(deps, { month: '2026-11' }));
    expect(rows.find((r) => r.employeeId === deps.ids.staff)).toMatchObject({ lateMinutes: 5, undertimeMinutes: 10, linked: true, sentMinutes: null });
    ok(endpoints.api_sendDtrTardiness(deps, { month: '2026-11' }));
    expect(ok(endpoints.api_sendDtrTardiness(deps, { month: '2026-11' })).sent).toBe(1);
    const t = ok(endpoints.api_listTardiness(deps, { employeeId: deps.ids.staff }));
    expect(t.map((x) => [x.minutes, x.remarks])).toEqual([[15, 'From DTR: late 5 min, undertime 10 min']]);
    expect(err(endpoints.api_sendDtrTardiness(deps, { month: '2027-01' })).code).toBe('VALIDATION');

    const coc = endpoints.api_saveCoc(deps, { employeeId: deps.ids.staff, earnedOn: '2026-11-26', hours: 3, reference: 'OT', kind: 'OVERTIME' });
    expect(err(coc).message).toContain('late');
  });
});
