/**
 * LOCAL DEVELOPMENT ONLY (left out of production builds).
 * Runs the real backend endpoints in the browser on an in-memory database with sample people.
 * Pick who you are with ?as=staff|cos|chief|ao|rd|oic|hr|owner|stranger. Data resets on reload.
 */
import type { ApiName, ApiResult } from '@shared/api';
import { endpoints } from '@backend/api/endpoints';
import { PEOPLE, seededDeps } from '@backend/testing/fixtures';

const params = new URLSearchParams(location.search);
const who = params.get('as') ?? 'staff';
const deps = seededDeps({ nowMs: Date.now() });

// A sample application waiting for the Division Chief, plus a holiday.
deps.setActiveEmail(PEOPLE.owner);
endpoints.api_saveHoliday(deps, { date: '2026-12-08', name: 'Feast of the Immaculate Conception' });
endpoints.api_saveHoliday(deps, { date: '2026-12-25', name: 'Christmas Day' });
endpoints.api_saveHoliday(deps, { date: '2026-12-30', name: 'Rizal Day' });
// Sample leave credits: a leave card balance for the regular staff member, COCs for the COS worker.
endpoints.api_saveCredits(deps, { employeeId: deps.ids.staff, asOf: '2026-10-31', vlBalance: 12.5, slBalance: 9.75 });
endpoints.api_saveCoc(deps, { employeeId: deps.ids.cos, earnedOn: '2026-10-17', hours: 8, reference: 'OT authority 2026-10-02' });
endpoints.api_saveCoc(deps, { employeeId: deps.ids.cos, earnedOn: '2026-11-14', hours: 12, reference: 'OT authority 2026-11-05' });
endpoints.api_saveCoc(deps, { employeeId: deps.ids.staff, earnedOn: '2026-11-28', hours: 4, reference: 'OT authority 2026-11-20', kind: 'OVERTIME' });
deps.setActiveEmail(PEOPLE.staff);
endpoints.api_fileLeave(deps, {
  idempotencyKey: '00000000-0000-4000-8000-0000000000aa',
  form: { leaveType: 'VL', details: { location: 'PH', locationText: 'Camiguin' }, dates: ['2026-12-21', '2026-12-22', '2026-12-23'], commutation: 'NOT_REQUESTED' },
});

// More sample leave for the HR leave calendar: some approved, some still being signed.
let n = 0;
const sampleLeave = (email: string, form: Record<string, unknown>, signers: [string, string, Record<string, unknown>?][] = []) => {
  deps.setActiveEmail(email);
  const r = endpoints.api_fileLeave(deps, { idempotencyKey: `00000000-0000-4000-8000-0000000001${String(++n).padStart(2, '0')}`, form: { commutation: 'NOT_REQUESTED', ...form } as never });
  if (!r.ok) return;
  const id = r.data.applicationId;
  for (const [who, decision, extra] of signers) {
    deps.setActiveEmail(who);
    const app = endpoints.api_getApplication(deps, { applicationId: id });
    if (!app.ok) return;
    if (who === PEOPLE.hr) endpoints.api_recordPaperSignature(deps, { applicationId: id, version: app.data.version, decision, ...extra } as never);
    else endpoints.api_sign(deps, { applicationId: id, version: app.data.version, method: 'PAPER', decision, ...extra } as never);
  }
  if (signers.length) {
    deps.setActiveEmail(PEOPLE.hr);
    endpoints.api_fileApplication(deps, { applicationId: id });
  }
};
const fullChain: [string, string, Record<string, unknown>?][] = [
  [PEOPLE.chief, 'FOR_APPROVAL'],
  [PEOPLE.ao, 'CERTIFIED'],
  [PEOPLE.rd, 'APPROVED', { daysWithPay: '1' }],
];
sampleLeave(PEOPLE.chief, { leaveType: 'SL', details: { sick: 'OUTPATIENT' }, dates: ['2026-12-02', '2026-12-03'] }, [
  [PEOPLE.ao, 'CERTIFIED'],
  [PEOPLE.rd, 'APPROVED', { daysWithPay: '2' }],
]);
sampleLeave(PEOPLE.staff, { leaveType: 'SPL', details: { location: 'PH', locationText: 'Cagayan de Oro' }, dates: ['2026-12-11'] }, fullChain);
// The RD's own leave: certified by the SAO, then forwarded by HR to Central Office.
sampleLeave(PEOPLE.rd, { leaveType: 'HOME', details: {}, dates: ['2026-12-14', '2026-12-15', '2026-12-16'] }, [[PEOPLE.ao, 'CERTIFIED']]);
sampleLeave(PEOPLE.cos, { leaveType: 'WELLNESS', details: { purpose: 'Rest day' }, dates: ['2026-12-18'] });
sampleLeave(PEOPLE.oic, { leaveType: 'VL', details: { location: 'PH', locationText: 'Bukidnon' }, dates: ['2026-12-28', '2026-12-29'] });
sampleLeave(PEOPLE.ao, { leaveType: 'FL', details: {}, dates: ['2026-12-22', '2026-12-23', '2026-12-24'] });

const emails: Record<string, string> = { ...PEOPLE, stranger: 'stranger@dhsud.gov.ph' };
// The COS worker has a personal address, so Google does not share it: they sign in with a code.
deps.setActiveEmail(who === 'cos' ? '' : (emails[who] ?? ''));
if (who === 'cos') {
  // Show the code in the console instead of emailing it.
  const send = deps.mail.send;
  deps.mail.send = (to, subject, body) => {
    console.info(`[dev] email to ${to}: ${subject}`);
    send(to, subject, body);
  };
}

export async function devTransport(name: ApiName, input: unknown): Promise<ApiResult<unknown>> {
  await new Promise((r) => setTimeout(r, Number(new URLSearchParams(location.search).get("delay") ?? 120)));
  return structuredClone(endpoints[name](deps, structuredClone(input)) as ApiResult<unknown>);
}
