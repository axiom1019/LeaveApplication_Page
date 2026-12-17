import { addDays, weekday } from "./dates";

/**
 * Philippine holidays that come back every year (RA 9492 and the yearly proclamation), so HR does not
 * type them each year. Holidays whose date is announced each year (Chinese New Year, Eid'l Fitr,
 * Eid'l Adha) and local or one-off holidays are still added by hand under Setup → Holidays.
 * "Special working" days (e.g. EDSA anniversary) are ordinary working days and are not listed.
 */
export const YEARLY_HOLIDAYS: readonly { md: string; name: string }[] = [
  { md: "01-01", name: "New Year's Day" },
  { md: "04-09", name: "Araw ng Kagitingan" },
  { md: "05-01", name: "Labor Day" },
  { md: "06-12", name: "Independence Day" },
  { md: "08-21", name: "Ninoy Aquino Day" },
  { md: "11-01", name: "All Saints' Day" },
  { md: "11-02", name: "All Souls' Day" },
  { md: "11-30", name: "Bonifacio Day" },
  { md: "12-08", name: "Feast of the Immaculate Conception of Mary" },
  { md: "12-24", name: "Christmas Eve" },
  { md: "12-25", name: "Christmas Day" },
  { md: "12-30", name: "Rizal Day" },
  { md: "12-31", name: "Last Day of the Year" },
];

/** Yearly holidays are filled in from this year on (earlier years keep only what HR typed). */
export const YEARLY_HOLIDAYS_FROM = 2025;
/** …and this many years past the current one. */
const YEARS_AHEAD = 5;

/** Easter Sunday (Gregorian, anonymous algorithm). */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Last Monday of August (National Heroes Day). */
function lastMondayOfAugust(year: number): string {
  let d = `${year}-08-31`;
  while (weekday(d) !== 1) d = addDays(d, -1);
  return d;
}

/** The yearly holidays of one year, by date. */
export function yearlyHolidays(year: number): { date: string; name: string }[] {
  const easter = easterSunday(year);
  const list = [
    ...YEARLY_HOLIDAYS.map((h) => ({ date: `${year}-${h.md}`, name: h.name })),
    { date: addDays(easter, -3), name: "Maundy Thursday" },
    { date: addDays(easter, -2), name: "Good Friday" },
    { date: addDays(easter, -1), name: "Black Saturday" },
    { date: lastMondayOfAugust(year), name: "National Heroes Day" },
  ];
  return list.sort((x, y) => x.date.localeCompare(y.date));
}

/** A row HR saved: a holiday they added or renamed, or (removed) a yearly holiday that is not a holiday that year. */
export interface HolidayRow {
  date: string;
  name: string;
  removed?: boolean;
}

export interface HolidayItem {
  date: string;
  name: string;
  /** Comes from the yearly list. */
  yearly: boolean;
  /** A yearly holiday HR turned off for that year. */
  removed: boolean;
}

/** Every holiday: the yearly list (from YEARLY_HOLIDAYS_FROM to a few years ahead) merged with HR's rows. */
export function allHolidays(
  rows: readonly HolidayRow[],
  today: string,
): HolidayItem[] {
  const byDate = new Map<string, HolidayItem>();
  const last = Number(today.slice(0, 4)) + YEARS_AHEAD;
  for (let y = YEARLY_HOLIDAYS_FROM; y <= last; y++) {
    for (const h of yearlyHolidays(y)) {
      const prev = byDate.get(h.date);
      // Two yearly holidays on one day (e.g. Black Saturday on Apr 9): keep both names.
      byDate.set(h.date, {
        date: h.date,
        name: prev ? `${prev.name} / ${h.name}` : h.name,
        yearly: true,
        removed: false,
      });
    }
  }
  for (const r of rows) {
    const yearly = byDate.get(r.date)?.yearly ?? false;
    if (r.removed) {
      if (yearly) byDate.set(r.date, { ...byDate.get(r.date)!, removed: true });
      continue;
    }
    byDate.set(r.date, { date: r.date, name: r.name, yearly, removed: false });
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Holidays in force (removed ones left out), date → name. */
export function holidayMap(
  rows: readonly HolidayRow[],
  today: string,
): Map<string, string> {
  return new Map(
    allHolidays(rows, today)
      .filter((h) => !h.removed)
      .map((h) => [h.date, h.name]),
  );
}
