/*
 * Certificate of COC Earned, Annex A of CSC-DBM Joint Circular No. 2, s. 2004, as one HTML document
 * (A4): the front (name, hours, Regional Director, date issued, valid until) and the back (the CTO taken
 * from it, approved by the Regional Director and claimed before the HRMO). Laid out like the circular's
 * sample; there is no editable copy of it. Pure function: no database.
 */
import type { CocCertificateDto } from '@shared/api';
import { formatLongDate } from '@shared/dates';
import { DHSUD_SEAL_PNG_BASE64 } from './seal';

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface CertificateView {
  certificate: CocCertificateDto;
  /** The Regional Director, who signs as Head of Office. */
  headOfOffice: string;
  /** The HRMO (the Supervising Administrative Officer), before whom the CTO is claimed. */
  hrmo: string;
  /** From Setup, as on the leave form's header. */
  agencyName: string;
  agencyAddress: string;
}

const CSS = `
  @page { size: A4; margin: 0.6in 0.7in; }
  body { font-family: Calibri, Arial, Helvetica, sans-serif; font-size: 11pt; color: #000; margin: 0; }
  .page { width: 6.85in; margin: 0 auto; }
  .annex { text-align: right; font-size: 10pt; margin-bottom: 4px; }
  .head { width: 100%; border-collapse: collapse; margin-bottom: 10px; }
  .head td { vertical-align: middle; }
  .agency { text-align: center; line-height: 1.35; font-family: Arial, Helvetica, sans-serif; }
  .agency .rp { font-size: 10pt; }
  .agency .nm { font-weight: bold; font-size: 11pt; text-transform: uppercase; }
  .agency .ad { font-weight: bold; font-style: italic; font-size: 8.5pt; }
  .side { font-size: 9pt; text-align: right; margin: 2px 0 6px; color: #333; }
  .card { border: 1.5px solid #000; padding: 18px 26px; }
  .front { min-height: 3.2in; }
  .back { min-height: 3.6in; padding: 0; margin-top: 18px; }
  .title { width: 62%; margin: 6px auto 26px; border: 1.5px solid #000; padding: 3px; }
  .title div { border: 1px solid #000; text-align: center; font-size: 15pt; padding: 5px 0; }
  .ln { display: inline-block; border-bottom: 1px solid #000; text-align: center; font-weight: bold; }
  .cap { font-size: 10pt; }
  .entitles { margin: 0 0 16px 40px; line-height: 2; }
  .sign { text-align: center; width: 2.4in; margin: 26px 0 18px auto; }
  .sign .name { border-bottom: 1px solid #000; font-weight: bold; min-height: 18px; }
  .dates td { padding: 3px 0; }
  table { border-collapse: collapse; width: 100%; }
  .ledger th { font-weight: normal; font-size: 10pt; text-align: left; padding: 4px 8px; vertical-align: top;
    border-bottom: 3px double #000; }
  .ledger td { font-size: 10pt; padding: 4px 8px; }
  .ledger .num { text-align: center; }
  .ledger .rows { height: 1.9in; vertical-align: top; }
  .foot { padding: 0 14px 12px; }
  .foot td { width: 50%; vertical-align: top; padding: 0 8px; font-size: 10pt; }
  .foot .name { border-bottom: 1px solid #000; text-align: center; font-weight: bold; min-height: 18px; margin-top: 18px; }
  .foot .role { text-align: center; }
  .foot .date { border-bottom: 1px solid #000; min-height: 18px; margin-top: 14px; text-align: center; }
  .draft { color: #a00; font-size: 9pt; text-align: center; margin-bottom: 6px; }
`;

const hours = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(1));

function ledgerRows(view: CertificateView): string {
  const cert = view.certificate;
  const rows = [
    `<tr><td class="num">${hours(cert.hours)}</td><td></td><td></td><td class="num">${hours(cert.hours)}</td><td>COC earned ${esc(monthName(cert.month))}</td></tr>`,
    ...cert.uses.map(
      (use) =>
        `<tr><td></td><td>${esc(formatLongDate(use.date))}</td><td class="num">${hours(use.usedHours)}</td><td class="num">${hours(use.remainingHours)}</td><td>${esc(use.reference)}</td></tr>`,
    ),
  ];
  return rows.join('');
}

function monthName(month: string): string {
  const [year, mon] = month.split('-').map(Number) as [number, number];
  const name = new Date(Date.UTC(year, mon - 1, 1)).toLocaleString('en-US', {
    month: 'long',
    timeZone: 'UTC',
  });
  return `${name} ${year}`;
}

export function renderCocCertificate(view: CertificateView): string {
  const cert = view.certificate;
  const draft = cert.issued
    ? ''
    : `<div class="draft">Preview: ${esc(monthName(cert.month))} is not over yet. The certificate is issued at the end of the month.</div>`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Certificate of COC Earned</title><style>${CSS}</style></head><body><div class="page">
  <div class="annex">Annex A</div>
  <table class="head"><tr>
    <td style="width:15%"><img src="data:image/png;base64,${DHSUD_SEAL_PNG_BASE64}" style="height:72px" alt="DHSUD seal"></td>
    <td class="agency"><span class="rp">Republic of the Philippines</span><br><span class="nm">${esc(view.agencyName)}</span><br><span class="ad">${esc(view.agencyAddress)}</span></td>
    <td style="width:15%"></td>
  </tr></table>
  ${draft}
  <div class="side">Front</div>
  <div class="card front">
    <div class="title"><div>Certificate of COC Earned</div></div>
    <div class="entitles">
      This certificate entitles Mr./Ms. <span class="ln" style="width:3.1in">${esc(cert.employeeName.toUpperCase())}</span> to<br>
      <span class="ln" style="width:1.6in">${hours(cert.hours)}</span> of Compensatory Overtime Credits.<br>
      <span class="cap" style="margin-left:0.25in">(number of hrs.)</span>
    </div>
    <div class="sign"><div class="name">${esc(view.headOfOffice.toUpperCase())}</div><div>Regional Director</div></div>
    <table class="dates">
      <tr><td style="width:1.1in">Date Issued:</td><td><span class="ln" style="width:1.9in">${cert.issued ? esc(formatLongDate(cert.dateIssued)) : '&nbsp;'}</span></td></tr>
      <tr><td>Valid Until:</td><td><span class="ln" style="width:1.9in">${esc(formatLongDate(cert.validUntil))}</span></td></tr>
    </table>
  </div>
  <div class="side" style="margin-top:18px">Back</div>
  <div class="card back" style="margin-top:0">
    <table class="ledger">
      <thead><tr>
        <th style="width:23%">No. of Hours of Earned COCs/Beginning Balance</th>
        <th style="width:20%">Date of CTO</th>
        <th style="width:14%">Used COCs</th>
        <th style="width:18%">Remaining COCs</th>
        <th>Remarks</th>
      </tr></thead>
      <tbody>${ledgerRows(view)}<tr><td class="rows" colspan="5"></td></tr></tbody>
    </table>
    <table class="foot"><tr>
      <td>Approved by:<div class="name">${esc(view.headOfOffice.toUpperCase())}</div><div class="role">Regional Director</div><div class="date"></div><div class="role">Date</div></td>
      <td>Claimed:<div class="name">${esc(view.hrmo.toUpperCase())}</div><div class="role">HRMO</div><div class="date"></div><div class="role">Date</div></td>
    </tr></table>
  </div>
</div></body></html>`;
}
