/*
 * "Export data": the administrator saves every tab to one JSON file in the private export folder,
 * in the format the new app's importer reads. Nobody else may export.
 */
import { describe, expect, it } from 'vitest';
import { endpoints } from '../api/endpoints';
import { TABLE_NAMES } from '../repository/schema';
import { PEOPLE, seededDeps } from '../testing/fixtures';
import { EXPORT_FORMAT } from './exportData';

const ok = <T>(r: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
  if (!r.ok) throw new Error(r.error.message);
  return r.data;
};

describe('export data', () => {
  it('saves every tab as one JSON file for the administrator, and logs it', () => {
    const deps = seededDeps();
    deps.setActiveEmail(PEOPLE.owner);
    const result = ok(endpoints.api_exportData(deps, {}));
    expect(result.fileName).toMatch(/^leave-app-export-.*\.json$/);
    expect(result.fileId.startsWith('file-export')).toBe(true);
    const file = JSON.parse(deps.stored.get(result.fileId) ?? '{}');
    expect(file.format).toBe(EXPORT_FORMAT);
    expect(file.version).toBe(1);
    expect(Object.keys(file.tables).sort()).toEqual([...TABLE_NAMES].sort());
    expect(file.tables.Employees).toHaveLength(8);
    expect(result.counts.Employees).toBe(8);
    const staff = file.tables.Employees.find((r: Record<string, string>) => r.email === PEOPLE.staff);
    expect(staff.last_name).toBe('Bautista');
    expect(typeof staff.is_active).toBe('string');
    const log = deps.db.get().readAll('AuditLog').at(-1);
    expect(log?.action).toBe('EXPORT_DATA');
  });

  it('is only for the system administrator', () => {
    const deps = seededDeps();
    for (const who of [PEOPLE.hr, PEOPLE.rd, PEOPLE.staff]) {
      deps.setActiveEmail(who);
      const r = endpoints.api_exportData(deps, {});
      expect(r.ok ? '' : r.error.code).toBe('FORBIDDEN');
    }
  });
});
