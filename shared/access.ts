/**
 * Who may do what (Ace, 2026-12-18). Used by the server, which enforces it, and by the screens, which
 * hide what a person cannot use. The system administrator can do everything.
 */
import type { EmploymentType, Role } from './constants';

export interface RoleSet {
  has(role: Role): boolean;
}

export const roleSet = (roles: Iterable<Role>): RoleSet => new Set(roles);

export const isAdmin = (r: RoleSet) => r.has('ADMIN');
export const isViewer = (r: RoleSet) => r.has('VIEWER');

/** Handles the leave of staff of this employment type (regular, or COS/JO). */
export const managesLeaveOf = (r: RoleSet, type: EmploymentType) =>
  isAdmin(r) || (type === 'REGULAR' ? r.has('LEAVE_REGULAR') : r.has('LEAVE_COS'));
/** A leave officer for at least one group of staff. */
export const isLeaveOfficer = (r: RoleSet) => isAdmin(r) || r.has('LEAVE_REGULAR') || r.has('LEAVE_COS');
/** Sees leave of this employment type: its officer, or the viewer. */
export const seesLeaveOf = (r: RoleSet, type: EmploymentType) => managesLeaveOf(r, type) || isViewer(r);
/** Sees the office leave pages (all applications, credits): any leave officer, or the viewer. */
export const seesLeave = (r: RoleSet) => isLeaveOfficer(r) || isViewer(r);

export const isDtrOfficer = (r: RoleSet) => isAdmin(r) || r.has('DTR');
/** Sees anyone's DTR, the uploads and the attendance summary. */
export const seesDtr = (r: RoleSet) => isDtrOfficer(r) || isViewer(r);

export const isScheduleOfficer = (r: RoleSet) => isAdmin(r) || r.has('SCHEDULES');
export const seesSchedules = (r: RoleSet) => isScheduleOfficer(r) || isViewer(r);

/** Uses some office page (People's person pickers, etc.). */
export const hasOfficeRole = (r: RoleSet) => seesLeave(r) || seesDtr(r) || seesSchedules(r);
/** Sees staff emails and salaries: everyone with an office role except the viewer (Ace, 2026-12-18). */
export const seesPrivateDetails = (r: RoleSet) => isAdmin(r) || ((isLeaveOfficer(r) || isDtrOfficer(r) || isScheduleOfficer(r)) && !isViewer(r));
