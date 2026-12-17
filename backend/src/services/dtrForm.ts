/*
 * Civil Service Form No. 48, Daily Time Record, as one HTML document: two identical copies side by side
 * on an A4 page, as the paper form is usually printed. Each copy has the 31-day table (A.M. and P.M.
 * arrival and departure, undertime in hours and minutes), the total, the employee's certification and
 * the "In Charge" line, who is the Regional Director (Ace, 2026-12-16). Approved leave, Travel Orders and
 * Locator Slips are written across the day (or half-day). Times HR changed by hand print in bold, so they
 * stand out from the device's (Ace, 2026-12-16). Pure function: no database.
 */
import { halfLabel, inHalf, TRAVEL_KIND_SHORT, type DtrDayDto, type DtrDto, type DtrHalf, type PunchField } from '@shared/attendance';
import { OFFICE_HOURS } from '@shared/dtrRules';
import { esc } from './form6';

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export interface DtrView {
  dtr: DtrDto;
  /** The Regional Director, who verifies the DTR. '' prints a blank line. */
  inCharge: string;
  /**
   * COS/JO staff print by quincena (Ace, 2026-12-17): only days 1-15 or 16 to the end are filled in,
   * the other rows stay blank, and the total covers those days. Left out for the whole month.
   */
  half?: DtrHalf;
}

const CSS = `
  @page { size: A4; margin: 0.35in 0.3in; }
  body { font-family: 'Times New Roman', Times, serif; color: #000; margin: 0; font-size: 9pt; }
  .sheet { display: flex; justify-content: space-between; }
  /* A hair of padding so the table's outer border never sits on the page/copy edge, where the print
     preview can drop it when it scales the page (Ace, 2026-12-17). */
  .copy { width: 3.65in; box-sizing: border-box; padding: 0 1.5px; }
  .formno { font-size: 8pt; font-style: italic; }
  .title { text-align: center; font-weight: bold; font-size: 11pt; letter-spacing: 0.5px; margin-top: 4px; }
  .orn { text-align: center; font-size: 8pt; margin-bottom: 6px; }
  .name { text-align: center; font-weight: bold; font-size: 10pt; border-bottom: 1px solid #000; min-height: 14px; }
  .cap { text-align: center; font-size: 7.5pt; margin-bottom: 4px; }
  .line { font-size: 8.5pt; margin: 2px 0; }
  .ln { display: inline-block; border-bottom: 1px solid #000; min-width: 1.6in; text-align: center; }
  table { border-collapse: collapse; width: 100%; margin-top: 4px; border: 1.5px solid #000; }
  th, td { border: 1px solid #000; text-align: center; padding: 0 2px; height: 0.205in; font-size: 8.5pt; }
  th { font-weight: normal; font-size: 8pt; height: auto; padding: 1px; }
  td.day { width: 0.32in; }
  td b { font-weight: bold; }
  td.note { font-size: 7.5pt; letter-spacing: 0.3px; }
  tr.total td { font-weight: bold; }
  .cert { font-size: 8pt; text-align: justify; margin-top: 8px; line-height: 1.25; }
  .sign { margin: 22px auto 0; width: 2.6in; text-align: center; font-size: 8pt; }
  .sign .who { font-weight: bold; font-size: 9pt; border-bottom: 1px solid #000; min-height: 14px; }
  .verified { font-size: 8pt; margin-top: 10px; }
  .incharge { margin: 22px auto 0; width: 2.6in; text-align: center; font-size: 8pt; }
  .incharge .who { font-weight: bold; font-size: 9pt; border-bottom: 1px solid #000; min-height: 14px; }
`;

/** 7:00 → '7:00', 16:00 → '4:00'. */
function clock(time: string): string {
  const [h, m] = time.split(':').map(Number) as [number, number];
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')}`;
}

/**
 * The official hours line, from the schedule most of the month's workdays follow. Days of an office
 * hours memo (8:00 to 5:00) are left out of the count; their times show on their rows.
 */
function officialHours(days: DtrDayDto[]): string {
  const own = days.filter((d) => d.schedule !== 'MEMO_8_TO_5');
  if (own.length === 0 && days.length > 0) return 'Mon-Fri 8:00 AM - 12:00 NN, 1:00 - 5:00 PM (office memo)';
  const compressed = own.filter((d) => d.schedule === 'COMPRESSED').length;
  const schedule = compressed > own.length / 2 ? 'COMPRESSED' : 'STANDARD';
  const h = OFFICE_HOURS[schedule];
  const span = `${clock(h.amIn)} AM - ${clock(h.amOut)} NN, ${clock(h.pmIn)} - ${clock(h.pmOut)} PM`;
  return schedule === 'COMPRESSED' ? `Mon-Thu ${span}` : `Mon-Fri ${span}`;
}

const WEEKDAY = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

/** "T.O. No. 2026-12" for the marks covering a part of the day ('AM', 'PM' or the whole day). */
function markText(day: DtrDayDto, part: 'AM' | 'PM' | 'WHOLE_DAY'): string {
  return day.marks
    .filter((m) => m.part === part || m.part === 'WHOLE_DAY')
    .map((m) => `${TRAVEL_KIND_SHORT[m.kind]} No. ${m.number}`)
    .join(', ');
}

function dayRow(n: number, day: DtrDayDto | undefined): string {
  if (day === undefined) {
    return `<tr><td class="day">${n}</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>`;
  }
  const punched = day.amIn !== '' || day.amOut !== '' || day.pmIn !== '' || day.pmOut !== '';
  const note =
    day.status === 'HOLIDAY'
      ? `HOLIDAY${day.holidayName ? ` - ${day.holidayName.toUpperCase()}` : ''}`
      : day.status === 'DAY_OFF'
        ? // A weekday off is the compressed week's day off (Ace, 2026-12-17); weekends print their name.
          day.weekday >= 1 && day.weekday <= 5
          ? 'COMPRESSED'
          : (WEEKDAY[day.weekday] ?? '')
        : day.status === 'LEAVE'
          ? day.leave
              .filter((l) => l.approved)
              .map((l) => l.label.toUpperCase())
              .join(', ')
          : day.status === 'TRAVEL'
            ? markText(day, 'WHOLE_DAY')
            : day.status === 'ABSENT'
              ? 'ABSENT'
              : '';
  const ut = day.lateMinutes + day.undertimeMinutes;
  const utCells =
    ut > 0 ? `<td>${Math.floor(ut / 60) || ''}</td><td>${ut % 60 || ''}</td>` : '<td></td><td></td>';
  if (!punched && note !== '') {
    return `<tr><td class="day">${n}</td><td class="note" colspan="4">${esc(note)}</td>${utCells}</tr>`;
  }
  const time = (field: PunchField) => {
    const value = day[field];
    if (value === '') return '';
    return day.correctedTimes.includes(field) ? `<b>${clock(value)}</b>` : clock(value);
  };
  // A half-day leave, Travel Order or Locator Slip with no punches in that half: written across the half.
  const half = (inField: PunchField, outField: PunchField, part: 'AM' | 'PM') => {
    const inTime = day[inField];
    const outTime = day[outField];
    const leave = day.leave.filter((l) => l.approved && l.part === part).map((l) => `${l.code} (1/2 day)`);
    const text =
      inTime === '' && outTime === '' ? [...leave, markText(day, part)].filter(Boolean).join(', ') : '';
    return text !== ''
      ? `<td class="note" colspan="2">${esc(text)}</td>`
      : `<td>${time(inField)}</td><td>${time(outField)}</td>`;
  };
  return `<tr><td class="day">${n}</td>${half('amIn', 'amOut', 'AM')}${half('pmIn', 'pmOut', 'PM')}${utCells}</tr>`;
}

function copy(view: DtrView): string {
  const { dtr } = view;
  const [year, mon] = dtr.month.split('-').map(Number) as [number, number];
  const days = view.half ? dtr.days.filter((d) => inHalf(d.date, view.half!)) : dtr.days;
  const byDay = new Map(days.map((d) => [Number(d.date.slice(8)), d]));
  const rows = Array.from({ length: 31 }, (_, i) => dayRow(i + 1, byDay.get(i + 1))).join('');
  const total = view.half
    ? days.reduce((n, d) => n + d.lateMinutes + d.undertimeMinutes, 0)
    : dtr.totals.lateMinutes + dtr.totals.undertimeMinutes;
  const period = view.half
    ? `For the period <span class="ln">${esc(MONTH_NAMES[mon - 1] ?? '')} ${esc(halfLabel(dtr.month, view.half))}, ${year}</span>`
    : `For the month of <span class="ln">${esc(MONTH_NAMES[mon - 1] ?? '')} ${year}</span>`;
  return `<div class="copy">
    <div class="formno">Civil Service Form No. 48</div>
    <div class="title">DAILY TIME RECORD</div>
    <div class="orn">-----o0o-----</div>
    <div class="name">${esc(dtr.name.toUpperCase())}</div>
    <div class="cap">(Name)</div>
    <div class="line">${period}</div>
    <div class="line">Official hours for arrival and departure</div>
    <div class="line">&nbsp;&nbsp;Regular days <span class="ln" style="min-width:2.4in">${esc(officialHours(days))}</span></div>
    <div class="line">&nbsp;&nbsp;Saturdays <span class="ln" style="min-width:2.55in">&nbsp;</span></div>
    <table>
      <thead>
        <tr><th rowspan="2">Day</th><th colspan="2">A.M.</th><th colspan="2">P.M.</th><th colspan="2">Undertime</th></tr>
        <tr><th>Arrival</th><th>Departure</th><th>Arrival</th><th>Departure</th><th>Hours</th><th>Minutes</th></tr>
      </thead>
      <tbody>${rows}
        <tr class="total"><td colspan="5" style="text-align:right">TOTAL&nbsp;</td><td>${total > 0 ? Math.floor(total / 60) : ''}</td><td>${total > 0 ? total % 60 : ''}</td></tr>
      </tbody>
    </table>
    <div class="cert">I certify on my honor that the above is a true and correct report of the hours of work
      performed, record of which was made daily at the time of arrival and departure from office.</div>
    <div class="sign"><div class="who">${esc(dtr.name.toUpperCase())}</div></div>
    <div class="verified">VERIFIED as to the prescribed office hours:</div>
    <div class="incharge"><div class="who">${esc(view.inCharge.toUpperCase())}</div>In Charge</div>
  </div>`;
}

export function renderDtr(view: DtrView): string {
  const one = copy(view);
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Daily Time Record</title><style>${CSS}</style></head><body><div class="sheet">${one}${one}</div></body></html>`;
}
