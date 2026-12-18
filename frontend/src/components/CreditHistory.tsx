/*
 * Transaction details of one person's leave credits: pick a kind of leave and see every amount earned
 * (balance from the leave card, monthly earnings, yearly allowance, COC) and every amount deducted
 * (leave, late/undertime, COC that lapsed), oldest first, with the balance after each. The last balance
 * is the "Available" figure in the credits table. The last tab, "Leave applied", lists every leave the
 * person applied for, whatever its status. On "My leave" and in HR's credits window.
 */
import { useState } from 'react';
import type { ApplicationSummary, CreditHistoryDto } from '@shared/api';
import { formatLongDate } from '@shared/dates';
import { api } from '../api/client';
import { Loading, useLoad } from './ui';

const fmt = (n: number) => String(Math.round(n * 1000) / 1000);
const APPLIED = 'APPLIED';

/** `mine` for your own; otherwise HR's view of `employeeId`. */
export function CreditHistory(props: { employeeId: string; mine?: boolean; reloadKey?: unknown }) {
  const list = useLoad<CreditHistoryDto[]>(
    () => (props.mine ? api('api_myCreditHistory') : api('api_creditHistory', { employeeId: props.employeeId })),
    [props.employeeId, props.reloadKey],
  );
  const applied = useLoad<ApplicationSummary[]>(
    () => (props.mine ? api('api_myApplications') : api('api_leaveAppliedOf', { employeeId: props.employeeId })),
    [props.employeeId, props.reloadKey],
  );
  const [picked, setPicked] = useState('');
  const showApplied = picked === APPLIED;
  const lines = list.data ?? [];
  const shown = lines.find((l) => l.code === picked) ?? lines[0];
  return (
    <>
      <div className="section-title">Transaction details</div>
      {!list.data ? (
        <Loading error={list.error} />
      ) : shown ? (
        <>
          <div className="subtabs" role="group" aria-label="Kind of leave">
            {lines.map((l) => (
              <button key={l.code} type="button" aria-pressed={!showApplied && l.code === shown.code} onClick={() => setPicked(l.code)}>
                {l.label}
              </button>
            ))}
            <button type="button" aria-pressed={showApplied} onClick={() => setPicked(APPLIED)}>
              Leave applied
            </button>
          </div>
          {showApplied ? (
            <AppliedTable rows={applied.data} error={applied.error} />
          ) : (
            <>
          <p className="small muted" style={{ marginTop: -8, marginBottom: 10 }}>
            {shown.note} Figures are working days; leave not yet decided already counts against the balance.
          </p>
          {shown.transactions.length === 0 ? (
            <p className="small muted">No transactions yet.</p>
          ) : (
            <div className="card table-wrap">
              <table className="grid">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Transaction</th>
                    <th>Application</th>
                    <th className="num">Earned</th>
                    <th className="num">Deducted</th>
                    <th className="num">Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.transactions.map((t) => (
                    <tr key={`${t.date}|${t.reference}|${t.description}`}>
                      <td className="small" style={{ whiteSpace: 'nowrap' }}>{formatLongDate(t.date)}</td>
                      <td className="small">
                        {t.description} {t.onHold && <span className="pill PENDING">On hold</span>}
                      </td>
                      <td className="small" style={{ whiteSpace: 'nowrap' }}>{t.reference}</td>
                      <td className="num">{t.earned > 0 ? fmt(t.earned) : ''}</td>
                      <td className="num">{t.deducted > 0 ? fmt(t.deducted) : ''}</td>
                      <td className="num">
                        <b className={t.balance < 0 ? 'neg' : undefined}>{fmt(t.balance)}</b>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
            </>
          )}
        </>
      ) : null}
    </>
  );
}

/** Every leave the person applied for, newest first, whatever its status. */
function AppliedTable(props: { rows: ApplicationSummary[] | null; error?: string | null }) {
  if (!props.rows) return <Loading error={props.error} />;
  return (
    <>
      <p className="small muted" style={{ marginTop: -8, marginBottom: 10 }}>
        Every leave applied for, newest first, including leave that was disapproved or cancelled.
      </p>
      {props.rows.length === 0 ? (
        <p className="small muted">No leave applied for yet.</p>
      ) : (
        <div className="card table-wrap">
          <table className="grid">
            <thead>
              <tr>
                <th>Filed on</th>
                <th>Application</th>
                <th>Leave</th>
                <th>Dates</th>
                <th className="num">Days</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {props.rows.map((a) => (
                <tr key={a.applicationId}>
                  <td className="small" style={{ whiteSpace: 'nowrap' }}>{formatLongDate(a.filedOn)}</td>
                  <td className="small" style={{ whiteSpace: 'nowrap' }}>{a.applicationId}</td>
                  <td className="small">{a.leaveTypeLabel}</td>
                  <td className="small">{a.inclusiveDates}</td>
                  <td className="num">{fmt(a.workingDays)}</td>
                  <td>
                    <span className={`pill ${a.status}`}>{a.statusLabel}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
