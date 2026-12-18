import { useState } from 'react';
import { Upload } from 'lucide-react';
import type { ImportRowResult, ImportStaffRow } from '@shared/api';
import { api, errorText } from '../api/client';
import { useToast } from '../components/ui';

type Key = keyof ImportStaffRow;
const COLUMNS: { key: Key; header: string; aliases: string[] }[] = [
  { key: 'lastName', header: 'Last name', aliases: ['last name', 'lastname', 'surname', 'last'] },
  { key: 'firstName', header: 'First name', aliases: ['first name', 'firstname', 'given name', 'first'] },
  { key: 'middleName', header: 'Middle name', aliases: ['middle name', 'middlename', 'middle', 'mi', 'middle initial'] },
  { key: 'email', header: 'Email', aliases: ['email', 'email address', 'e-mail', 'govmail'] },
  { key: 'division', header: 'Division', aliases: ['division', 'office', 'unit', 'office/division', 'office/department'] },
  { key: 'position', header: 'Position', aliases: ['position', 'designation', 'position title'] },
  { key: 'salary', header: 'Salary', aliases: ['salary', 'monthly salary', 'basic salary'] },
  { key: 'employmentType', header: 'Employment (Regular or COS)', aliases: ['employment (regular or cos)', 'employment', 'employment type', 'status', 'type'] },
  { key: 'vlBalance', header: 'VL balance', aliases: ['vl balance', 'vl', 'vacation leave', 'vacation leave balance', 'vacation'] },
  { key: 'slBalance', header: 'SL balance', aliases: ['sl balance', 'sl', 'sick leave', 'sick leave balance', 'sick'] },
  { key: 'asOf', header: 'Balance as of', aliases: ['balance as of', 'as of', 'as of date', 'date'] },
  { key: 'schedule', header: 'Schedule (skeletal or compressed)', aliases: ['schedule (skeletal or compressed)', 'schedule', 'work schedule'] },
  { key: 'soloParent', header: 'Solo parent (yes/no)', aliases: ['solo parent (yes/no)', 'solo parent', 'solo'] },
  { key: 'cocHours', header: 'COC hours', aliases: ['coc hours', 'coc', 'cto hours', 'cto'] },
  { key: 'splLeft', header: 'SPL left', aliases: ['spl left', 'spl', 'special privilege leave', 'special leave'] },
  { key: 'flLeft', header: 'Forced leave left', aliases: ['forced leave left', 'fl left', 'forced leave', 'mandatory leave', 'ml', 'fl'] },
  { key: 'wellnessLeft', header: 'Wellness left', aliases: ['wellness left', 'wellness', 'wellness leave'] },
];
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** CSV as saved by Excel or Google Sheets: commas or semicolons, quoted cells, quotes doubled. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const sep = (src.split('\n')[0] ?? '').split(';').length > (src.split('\n')[0] ?? '').split(',').length ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cellText = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') (cellText += '"'), i++;
      else if (ch === '"') quoted = false;
      else cellText += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) row.push(cellText), (cellText = '');
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cellText);
      rows.push(row);
      row = [];
      cellText = '';
    } else cellText += ch;
  }
  if (cellText || row.length) row.push(cellText), rows.push(row);
  return rows.filter((r) => r.some((x) => x.trim()));
}

function toRows(table: string[][]): { rows: ImportStaffRow[]; unknown: string[] } {
  const [head, ...body] = table;
  if (!head) return { rows: [], unknown: [] };
  const keys = head.map((h) => COLUMNS.find((c) => c.aliases.includes(norm(h)))?.key);
  const unknown = head.filter((h, i) => h.trim() && !keys[i]);
  const rows = body.map((r) => {
    const o: ImportStaffRow = {};
    keys.forEach((k, i) => {
      if (k && r[i]?.trim()) o[k] = r[i]!.trim();
    });
    return o;
  });
  return { rows, unknown };
}

const template = () => {
  const head = COLUMNS.map((c) => c.header).join(',');
  const sample = ['Dela Cruz', 'Juan', 'Santos', 'juan.delacruz@dhsud.gov.ph', 'AFD', 'Administrative Officer II', '"35,000"', 'Regular', '12.5', '10.25', '2026-11-30', 'skeletal', 'no', '', '3', '5', '5'].join(',');
  const url = URL.createObjectURL(new Blob([`${head}\n${sample}\n`], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'staff-import-template.csv';
  a.click();
  URL.revokeObjectURL(url);
};

/** HR and administrators: register many people and their leave card balances from one file. */
export function ImportPage() {
  const toast = useToast();
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<ImportStaffRow[]>([]);
  const [unknown, setUnknown] = useState<string[]>([]);
  const [preview, setPreview] = useState<ImportRowResult[] | null>(null);
  const [done, setDone] = useState<ImportRowResult[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async (file: File) => {
    setErr('');
    setPreview(null);
    setDone(null);
    setFileName(file.name);
    if (!/\.(csv|txt)$/i.test(file.name)) {
      setErr('Save the sheet as CSV first (Excel: File → Save As → CSV; Google Sheets: File → Download → CSV), then choose that file.');
      return;
    }
    const parsed = toRows(parseCsv(await file.text()));
    setRows(parsed.rows);
    setUnknown(parsed.unknown);
    if (!parsed.rows.length) return setErr('No rows found under the header row.');
    setBusy(true);
    try {
      setPreview(await api('api_importStaff', { apply: false, rows: parsed.rows }));
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await api('api_importStaff', { apply: true, rows });
      setDone(r);
      setPreview(null);
      const ok = r.filter((x) => x.action !== 'ERROR').length;
      toast(`Imported ${ok} ${ok === 1 ? 'person' : 'people'}.`);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const shown = done ?? preview;
  const count = (a: ImportRowResult['action']) => (shown ?? []).filter((x) => x.action === a).length;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Import staff and leave credits</h1>
          <p>
            Register many people and their leave card balances from one spreadsheet. People are matched by email: existing ones are updated (their roles stay),
            new ones are added. You see a preview first; nothing is saved until you click Import.
          </p>
        </div>
      </div>
      <div className="card card-pad">
        <div className="actions">
          <label className="btn primary">
            <Upload size={16} aria-hidden />
            Choose CSV file
            <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => e.target.files?.[0] && void load(e.target.files[0])} />
          </label>
          <button className="btn" onClick={template}>
            Download the template
          </button>
          {fileName && <span className="small muted" style={{ alignSelf: 'center' }}>{fileName}</span>}
        </div>
        <p className="small muted" style={{ marginTop: 10 }}>
          Columns: {COLUMNS.map((c) => c.header).join(', ')}. Division can be the code (AFD, HREDRD, HOACDD, ELUPDD, PHSD, LEGAL, ORD) or the name. Blank cells keep
          what is on record. A VL/SL balance needs its "as of" date.
        </p>
      </div>
      {err && <div className="form-err" style={{ marginTop: 16 }}>{err}</div>}
      {unknown.length > 0 && <div className="notice" style={{ marginTop: 16 }}>These columns were not recognised and are ignored: {unknown.join(', ')}.</div>}
      {busy && !shown && <div className="spinner">Checking the file…</div>}
      {shown && (
        <>
          <div className={`notice ${done ? 'ok' : 'info'}`} style={{ marginTop: 16 }}>
            {done ? 'Imported: ' : 'Preview: '}
            <b>{count('ADD')}</b> to add, <b>{count('UPDATE')}</b> to update{count('ERROR') ? <>, <b>{count('ERROR')}</b> with problems (skipped)</> : ''}.
            {!done && ' Fix the problem rows in your sheet and choose the file again, or import the rest now.'}
          </div>
          <div className="card table-wrap">
            <table className="grid">
              <thead>
                <tr>
                  <th>Row</th>
                  <th>Name</th>
                  <th>Email</th>
                  <th>{done ? 'Result' : 'Will be'}</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.row}>
                    <td className="small">{r.row}</td>
                    <td>{r.name}</td>
                    <td className="small">{r.email}</td>
                    <td>
                      {r.action === 'ERROR' ? (
                        <span className="pill DISAPPROVED">Skipped</span>
                      ) : r.action === 'ADD' ? (
                        <span className="pill APPROVED">{done ? 'Added' : 'Add'}</span>
                      ) : (
                        <span className="pill FOR_FILING">{done ? 'Updated' : 'Update'}</span>
                      )}
                    </td>
                    <td className="small">{r.problems.length ? <span style={{ color: 'var(--danger)' }}>{r.problems.join('; ')}</span> : r.details}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!done && (
            <div className="actions" style={{ marginTop: 16, justifyContent: 'flex-end' }}>
              <button className="btn primary" disabled={busy || !(count('ADD') + count('UPDATE'))} onClick={() => void apply()}>
                {busy ? 'Importing…' : `Import ${count('ADD') + count('UPDATE')} ${count('ADD') + count('UPDATE') === 1 ? 'person' : 'people'}`}
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}
