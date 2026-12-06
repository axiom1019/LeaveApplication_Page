/*
 * "Export data" (system administrator only): every sheet tab, row by row as stored (all text), in one
 * JSON file saved to a private Drive folder. The new full-stack app reads this file with
 * `npm run import:gas <file>` (see its docs/migrate-from-gas.md), so the format is fixed:
 * { format, version, exportedAt, exportedBy, environment, tables: { <tab name>: rows[] } }.
 */
import type { ExportResult } from '@shared/api';
import type { Deps } from '../platform/types';
import { TABLE_NAMES, type TableName } from '../repository/schema';
import { audit } from './audit';
import { requireRole, type Caller } from './auth';

export const EXPORT_FORMAT = 'dhsud-leave-gas-export';
export const EXPORT_VERSION = 1;

export interface ExportFile {
  format: typeof EXPORT_FORMAT;
  version: typeof EXPORT_VERSION;
  exportedAt: string;
  exportedBy: string;
  environment: string;
  tables: Record<TableName, Record<string, string>[]>;
}

/** The whole database as the export file. Read under the lock so no save lands half-way through. */
export function buildExport(deps: Deps, exportedBy: string): ExportFile {
  const db = deps.db.get();
  const tables = {} as ExportFile['tables'];
  for (const name of TABLE_NAMES) {
    tables[name] = db.readAll(name).map((row) => ({ ...(row as Record<string, string>) }));
  }
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: new Date(deps.nowMs()).toISOString(),
    exportedBy,
    environment: deps.environment,
    tables,
  };
}

export function exportData(deps: Deps, c: Caller): ExportResult {
  requireRole(c, 'ADMIN');
  return deps.lock.run(() => {
    const file = buildExport(deps, c.email);
    const stamp = file.exportedAt.replace(/[:.]/g, '-').slice(0, 19);
    const fileName = `leave-app-export-${deps.environment}-${stamp}.json`;
    const fileId = deps.files.saveText('export', fileName, JSON.stringify(file), 'application/json');
    const counts = Object.fromEntries(TABLE_NAMES.map((name) => [name, file.tables[name].length]));
    audit(deps, c.employee.employeeId, c.email, 'EXPORT_DATA', fileId, { fileName, counts });
    return { fileName, fileId, counts };
  });
}
