import { AppError } from './errors';

/** How long an identical entry counts as a double click rather than a real second entry. */
export const DOUBLE_SAVE_WINDOW_MS = 2 * 60_000;

/**
 * Refuses a save when the same entry (same values, not deleted) was saved within the last two
 * minutes: a double click, or a second click while the first save was still running.
 */
export function refuseDoubleSave(rows: { created_at: string; deleted_at: string }[], nowMs: number, what: string): void {
  const twin = rows.find((r) => !r.deleted_at && nowMs - Date.parse(r.created_at) < DOUBLE_SAVE_WINDOW_MS);
  if (twin) throw new AppError('CONFLICT', `This ${what} was already saved a moment ago (the button was clicked twice). Check the list before adding it again.`);
}
