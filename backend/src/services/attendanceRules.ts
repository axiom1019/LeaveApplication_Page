/*
 * Pure rules for the biometric upload (no database): suggesting who an AC-No. belongs to from the
 * name typed on the device, and merging a person's Morning and Afternoon rows into one day.
 */
import type { BiometricRow } from '@shared/attendance';

export interface PersonName {
  id: string;
  firstName: string;
  lastName: string;
  biometricId: string | null;
}

/** "María B. Peña-Cruz" → ['MARIA', 'PENA', 'CRUZ']: capitals, no accents, no initials. */
const SURNAME_PREFIXES = new Set(['DE', 'DEL', 'DELA', 'DELOS', 'DE LA', 'LA', 'LOS', 'SAN', 'STA', 'STA.', 'STO', 'STO.', 'VAN', 'VON', 'MAC', 'MC']);
const titleCase = (w: string) => w.toLowerCase().replace(/(^|[\s'-])([a-z\u00e0-\u00ff])/g, (_, a: string, b: string) => a + b.toUpperCase());

/**
 * A device name ("TEBEN LUKE G. CURIG", "JUAN DELA CRUZ") as first / middle / last name. The last word is the
 * last name (with a "DE", "DELA", "SAN"… before it); a lone initial is the middle name; the rest is the first name.
 */
export function splitDeviceName(name: string): { firstName: string; middleName: string; lastName: string } {
  const words = name.replace(/,/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return { firstName: '', middleName: '', lastName: '' };
  if (words.length === 1) return { firstName: titleCase(words[0] as string), middleName: '', lastName: '' };
  let lastStart = words.length - 1;
  while (lastStart > 1 && SURNAME_PREFIXES.has((words[lastStart - 1] as string).toUpperCase())) lastStart--;
  const rest = words.slice(0, lastStart);
  let middleName = '';
  const initial = rest.length > 1 ? rest[rest.length - 1] : undefined;
  if (initial && /^[A-Za-z]\.?$/.test(initial)) {
    middleName = initial.charAt(0).toUpperCase();
    rest.pop();
  }
  return { firstName: titleCase(rest.join(' ')), middleName, lastName: titleCase(words.slice(lastStart).join(' ')) };
}

export function nameWords(name: string): string[] {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter((word) => word.length > 1);
}

/** True when the device name has the person's whole last name and the first word of their first name. */
function looksLike(deviceWords: Set<string>, person: PersonName): boolean {
  const last = nameWords(person.lastName);
  const first = nameWords(person.firstName)[0];
  return (
    last.length > 0 && first !== undefined && deviceWords.has(first) && last.every((w) => deviceWords.has(w))
  );
}

/**
 * For each unlinked AC-No., the one person whose name matches, if exactly one does. People who already
 * have a Biometric ID are not suggested, and a person who matches two AC-Nos. is suggested for neither:
 * HR picks by hand then.
 */
export function suggestPeople(
  unlinked: { acNo: string; name: string }[],
  people: PersonName[],
): Map<string, string> {
  const free = people.filter((p) => p.biometricId === null);
  const found = new Map<string, string>();
  for (const { acNo, name } of unlinked) {
    const words = new Set(nameWords(name));
    const matches = free.filter((p) => looksLike(words, p));
    if (matches.length === 1) {
      found.set(acNo, (matches[0] as PersonName).id);
    }
  }
  const count = new Map<string, number>();
  for (const id of found.values()) {
    count.set(id, (count.get(id) ?? 0) + 1);
  }
  for (const [acNo, id] of found) {
    if ((count.get(id) ?? 0) > 1) {
      found.delete(acNo);
    }
  }
  return found;
}

export interface DayPunches {
  amIn: string | null;
  amOut: string | null;
  pmIn: string | null;
  pmOut: string | null;
}

/** One AC-No.'s rows → its days ('YYYY-MM-DD' → punches). A blank cell is null; a later row's punch wins. */
export function daysOf(
  rows: Pick<BiometricRow, 'date' | 'part' | 'clockIn' | 'clockOut'>[],
): Map<string, DayPunches> {
  const days = new Map<string, DayPunches>();
  for (const row of rows) {
    const day = days.get(row.date) ?? { amIn: null, amOut: null, pmIn: null, pmOut: null };
    const inKey = row.part === 'AM' ? 'amIn' : 'pmIn';
    const outKey = row.part === 'AM' ? 'amOut' : 'pmOut';
    if (row.clockIn !== '') {
      day[inKey] = row.clockIn;
    }
    if (row.clockOut !== '') {
      day[outKey] = row.clockOut;
    }
    days.set(row.date, day);
  }
  return days;
}

/** Uploading a day again: the new file's punches win, and the ones it leaves blank are kept. */
export function mergeDay(old: DayPunches | undefined, fresh: DayPunches): DayPunches {
  return {
    amIn: fresh.amIn ?? old?.amIn ?? null,
    amOut: fresh.amOut ?? old?.amOut ?? null,
    pmIn: fresh.pmIn ?? old?.pmIn ?? null,
    pmOut: fresh.pmOut ?? old?.pmOut ?? null,
  };
}

export const hasPunch = (day: DayPunches) =>
  [day.amIn, day.amOut, day.pmIn, day.pmOut].some((t) => t !== null);
