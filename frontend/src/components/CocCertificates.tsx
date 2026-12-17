/*
 * Certificates of COC Earned (CSC-DBM JC No. 2, s. 2004, Annex A): one for each month the person earned
 * COC, issued at the end of that month. Print shows the certificate with the CTO taken from it on the
 * back; the print dialog can also save it as a PDF. On "My leave" and in HR's credits window.
 */
import { useState } from 'react';
import type { CocCertificateDto } from '@shared/api';
import { formatLongDate, manilaDate } from '@shared/dates';
import { api, errorText } from '../api/client';
import { printHtml } from './print';
import { Loading, useLoad } from './ui';

const monthName = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
};

/** `mine` for your own; otherwise HR's view of `employeeId`. */
export function CocCertificates(props: { employeeId: string; mine?: boolean; reloadKey?: unknown }) {
  const list = useLoad<CocCertificateDto[]>(
    () => (props.mine ? api('api_myCocCertificates') : api('api_listCocCertificates', { employeeId: props.employeeId })),
    [props.employeeId, props.reloadKey],
  );
  const [err, setErr] = useState('');
  const print = async (month: string) => {
    try {
      printHtml((await api('api_cocCertificateHtml', { employeeId: props.employeeId, month })).html);
      setErr('');
    } catch (x) {
      setErr(errorText(x));
    }
  };
  // COC left after the Valid Until date is forfeited, so a lapsed certificate has no hours left.
  const lapsed = (validUntil: string) => manilaDate(Date.now()) > validUntil;
  return (
    <>
      <div className="section-title">Certificates of COC Earned</div>
      {err && <div className="form-err">{err}</div>}
      {list.data ? (
        list.data.length === 0 ? (
          <p className="small muted">No COC earned yet.</p>
        ) : (
          <div className="card table-wrap">
            <table className="grid">
              <thead>
                <tr>
                  <th>Month</th>
                  <th className="num">COC earned (hours)</th>
                  <th className="num">Hours left</th>
                  <th>Valid until</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.data.map((x) => (
                  <tr key={x.month}>
                    <td className="small">{monthName(x.month)}</td>
                    <td className="num">{x.hours}</td>
                    <td className="num">{lapsed(x.validUntil) ? 0 : x.remainingHours}</td>
                    <td className="small">{formatLongDate(x.validUntil)}</td>
                    <td className="small">{lapsed(x.validUntil) ? 'Lapsed' : x.issued ? 'Issued' : 'Month not over yet'}</td>
                    <td>
                      <button className="btn" onClick={() => print(x.month)}>
                        Print
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : (
        <Loading error={list.error} />
      )}
      <p className="small muted" style={{ marginTop: 8 }}>
        One for each month COC was earned, issued at the end of the month. The back lists the CTO taken from it.
      </p>
    </>
  );
}
