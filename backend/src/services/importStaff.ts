/*
 * Import staff and their leave credits from a spreadsheet (one row per person), so HR does not
 * register everyone by hand. Always previewed first: the same checks run with apply = false and
 * nothing is written. With apply = true every valid row is written in one go; rows with problems
 * are skipped and reported. People are matched by email: an existing person is updated (their
 * roles, signature and anything the file leaves blank stay as they are), a new one is added.
 */
import type { ImportRowResult, ImportStaffRow } from '@shared/api';
import { isValidIsoDate } from '@shared/dates';
import { COC_RULES } from '@shared/cocRules';
import { asOfProblem, parseAmount } from '@shared/checks';
import type { Deps } from '../platform/types';
import { audit } from './audit';
import { requireRole, type Caller } from './auth';
import { employeeRow, loadDivisions, toEmployee, type Division, type Employee } from './model';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const num = (v: string | undefined) => {
  const n = parseAmount(v);
  return n === null ? NaN : n;
};
const yes = (v: string | undefined) => /^(y|yes|true|1|x|✓)$/i.test((v ?? '').trim());
const no = (v: string | undefined) => /^(n|no|false|0)$/i.test((v ?? '').trim());

/** Excel dates come as "2026-10-31", "10/31/2026" or "October 31, 2026". */
export function toIsoDate(v: string | undefined): string {
  const s = (v ?? '').trim();
  if (!s) return '';
  if (isValidIsoDate(s)) return s;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (us) {
    const iso = `${us[3]}-${us[1]!.padStart(2, '0')}-${us[2]!.padStart(2, '0')}`;
    return isValidIsoDate(iso) ? iso : 'invalid';
  }
  const t = Date.parse(`${s} 12:00 UTC`);
  if (Number.isNaN(t)) return 'invalid';
  return new Date(t).toISOString().slice(0, 10);
}

function findDivision(divisions: Map<string, Division>, v: string): Division | undefined {
  const k = v.trim().toLowerCase();
  if (!k) return undefined;
  const all = [...divisions.values()];
  return (
    all.find((d) => d.code.toLowerCase() === k) ??
    all.find((d) => d.name.toLowerCase() === k) ??
    all.find((d) => d.name.toLowerCase().replace(/[^a-z]/g, '').startsWith(k.replace(/[^a-z]/g, '')) && k.length >= 4)
  );
}

export function importStaff(deps: Deps, c: Caller, rows: ImportStaffRow[], apply: boolean): ImportRowResult[] {
  requireRole(c, 'ADMIN');
  const run = () => {
    const db = deps.db.get();
    const divisions = loadDivisions(db);
    const existing = db.readAll('Employees').map(toEmployee);
    const byEmail = new Map(existing.map((e) => [e.email, e]));
    const seen = new Set<string>();
    const today = new Date(deps.nowMs()).toISOString();
    const out: ImportRowResult[] = [];

    rows.forEach((r, i) => {
      const problems: string[] = [];
      const email = (r.email ?? '').trim().toLowerCase();
      const name = [r.firstName, r.lastName].filter(Boolean).join(' ') || email || `Row ${i + 2}`;
      if (!EMAIL.test(email)) problems.push('missing or invalid email');
      else if (seen.has(email)) problems.push('email appears twice in the file');
      seen.add(email);
      const prev = byEmail.get(email);
      if (prev?.removedAt) problems.push('this email belongs to a removed account (restore it under People first)');
      if (!prev && !(r.lastName ?? '').trim()) problems.push('missing last name');
      if (!prev && !(r.firstName ?? '').trim()) problems.push('missing first name');
      const division = r.division?.trim() ? findDivision(divisions, r.division) : undefined;
      if (r.division?.trim() && !division) problems.push(`unknown division "${r.division}"`);
      if (!prev && !division) problems.push('missing division');
      if (!prev && !(r.position ?? '').trim()) problems.push('missing position');
      const type = (r.employmentType ?? '').trim().toUpperCase();
      const cos = type.startsWith('COS') || type.includes('CONTRACT');
      const vl = num(r.vlBalance);
      const sl = num(r.slBalance);
      const coc = num(r.cocHours);
      const asOf = toIsoDate(r.asOf);
      if (Number.isNaN(vl) || (vl ?? 0) < 0) problems.push('VL balance is not a number');
      if (Number.isNaN(sl) || (sl ?? 0) < 0) problems.push('SL balance is not a number');
      if (Number.isNaN(coc) || (coc ?? 0) < 0) problems.push('COC hours is not a number');
      const hasBalance = vl !== undefined || sl !== undefined;
      // Days of this year's SPL, forced leave and wellness still left on the "as of" date (HR's summary).
      const yearly = { spl_left: [num(r.splLeft), 3, 'SPL left'], fl_left: [num(r.flLeft), 5, 'Forced leave left'], wellness_left: [num(r.wellnessLeft), 5, 'Wellness left'] } as const;
      for (const [value, max, label] of Object.values(yearly)) {
        if (Number.isNaN(value) || (value ?? 0) < 0 || (value ?? 0) > max) problems.push(`${label} should be a number from 0 to ${max}`);
        else if (value !== undefined && !hasBalance) problems.push(`${label} needs the VL/SL balance and "as of" date in the same row`);
      }
      if (hasBalance && cos) problems.push('COS staff have no VL/SL balance');
      if (hasBalance && !asOf) problems.push('VL/SL balance needs an "as of" date');
      if (asOf === 'invalid') problems.push(`"as of" date "${r.asOf}" is not a date`);
      else if (asOf) {
        const bad = asOfProblem(asOf, today.slice(0, 10));
        if (bad) problems.push(bad);
      }
      if ((coc ?? 0) > COC_RULES.balanceCapHours) problems.push(`COC hours is over the ${COC_RULES.balanceCapHours}-hour limit`);
      if ((r.soloParent ?? '').trim() && !yes(r.soloParent) && !no(r.soloParent)) problems.push(`solo parent "${r.soloParent}" should be yes or no`);
      const schedule = (r.schedule ?? '').trim().toLowerCase();
      if (schedule && !schedule.startsWith('comp') && !schedule.startsWith('skel') && !schedule.startsWith('reg') && !schedule.startsWith('stan')) {
        problems.push(`unknown schedule "${r.schedule}" (use compressed or skeletal)`);
      }

      if (problems.length) {
        out.push({ row: i + 2, name, email, action: 'ERROR', problems, details: '' });
        return;
      }

      const parts: string[] = [];
      if (hasBalance) parts.push(`VL ${vl ?? 0}, SL ${sl ?? 0} as of ${asOf}`);
      const leftParts = Object.values(yearly).filter(([v]) => v !== undefined).map(([v, , label]) => `${label} ${v}`);
      if (leftParts.length) parts.push(leftParts.join(', '));
      if (coc) parts.push(`${coc} hours of COC`);
      out.push({ row: i + 2, name, email, action: prev ? 'UPDATE' : 'ADD', problems: [], details: parts.join(' · ') });
      if (!apply) return;

      const keep = (v: string | undefined, old: string) => (v !== undefined && v.trim() !== '' ? v.trim() : old);
      const e: Employee = {
        employeeId: prev?.employeeId ?? deps.uuid(),
        email,
        lastName: keep(r.lastName, prev?.lastName ?? ''),
        firstName: keep(r.firstName, prev?.firstName ?? ''),
        middleName: keep(r.middleName, prev?.middleName ?? ''),
        divisionId: division?.divisionId ?? prev!.divisionId,
        position: keep(r.position, prev?.position ?? ''),
        salary: keep(r.salary, prev?.salary ?? ''),
        employmentType: type ? (cos ? 'COS' : 'REGULAR') : (prev?.employmentType ?? 'REGULAR'),
        soloParent: r.soloParent?.trim() ? yes(r.soloParent) && !cos : (prev?.soloParent ?? false),
        workSchedule: schedule ? (schedule.startsWith('comp') ? 'COMPRESSED' : 'STANDARD') : (prev?.workSchedule ?? 'STANDARD'),
        biometricId: prev?.biometricId ?? '',
        roles: prev?.roles ?? [],
        signatureFileId: prev?.signatureFileId ?? '',
        isActive: prev?.isActive ?? true,
        removedAt: '',
        removedBy: '',
        createdAt: prev?.createdAt ?? today,
        updatedAt: today,
        version: (prev?.version ?? 0) + 1,
      };
      if (prev) db.replace('Employees', e.employeeId, employeeRow(e));
      else db.append('Employees', employeeRow(e));

      if (hasBalance) {
        const old = db.findOne('LeaveCredits', 'employee_id', e.employeeId);
        // A blank cell keeps the figure on record, but only for the same "as of" date it belongs to.
        const left = (field: keyof typeof yearly) => {
          const v = yearly[field][0];
          return v !== undefined ? String(v) : old?.as_of === asOf ? (old?.[field] ?? '') : '';
        };
        const row = {
          employee_id: e.employeeId,
          as_of: asOf,
          vl_balance: String(vl ?? 0),
          sl_balance: String(sl ?? 0),
          spl_left: left('spl_left'),
          fl_left: left('fl_left'),
          wellness_left: left('wellness_left'),
          updated_by: c.employee.employeeId,
          updated_at: today,
        };
        if (old) db.replace('LeaveCredits', e.employeeId, row);
        else db.append('LeaveCredits', row);
      }
      if (coc) {
        db.append('CocEntries', {
          entry_id: deps.uuid(),
          employee_id: e.employeeId,
          earned_on: asOf && asOf !== 'invalid' ? asOf : today.slice(0, 10),
          hours: String(coc),
          reference: 'Opening COC balance (import)',
          created_by: c.employee.employeeId,
          created_at: today,
          deleted_at: '',
          overtime_hours: '',
          rate: '',
          note: '',
        });
      }
      byEmail.set(email, e);
    });

    if (apply) {
      const done = out.filter((o) => o.action !== 'ERROR');
      audit(deps, c.employee.employeeId, c.email, 'IMPORT_STAFF', 'employees', {
        added: done.filter((o) => o.action === 'ADD').length,
        updated: done.filter((o) => o.action === 'UPDATE').length,
        skipped: out.length - done.length,
        people: done.map((o) => o.email),
      });
    }
    return out;
  };
  return apply ? deps.lock.run(run) : run();
}
