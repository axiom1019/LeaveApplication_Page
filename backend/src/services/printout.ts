import { SECTIONS } from '@shared/constants';
import type { Application, Signature } from './model';
import { fullName } from './model';
import { eligibleSigners, type Ctx } from './applications';
import { OIC_RD_TITLE } from './model';
import { CREDIT_RULES } from '@shared/leaveTypes';
import { yearlyOpening } from './credits';
import { renderForm6, type SectionView } from './form6';
import { toApplication } from './model';
import { renderWellnessForm } from './wellnessForm';

/**
 * Builds the printable form for an application with the signatures recorded so far: the region's
 * Wellness Leave form (FORM-ASHRDD-031) for wellness leave, CSC Form No. 6 for everything else.
 */
export function form6Html(ctx: Ctx, app: Application, sigs: Map<number, Signature>): string {
  const sections: Partial<Record<(typeof SECTIONS)[number], SectionView>> = {};
  let cao: SectionView | undefined;
  app.flow.forEach((step, index) => {
    const sig = sigs.get(index) ?? null;
    let name = '';
    let title = '';
    let imageBase64: string | null = null;
    let forRd = false;
    if (sig) {
      const signer = ctx.employees.get(sig.signerId);
      name = signer ? fullName(signer) : '';
      title = sig.signerTitle;
      // The OIC signs "For the Regional Director," with their own position (Ace's form, 2026-12-17).
      if (sig.signerTitle === OIC_RD_TITLE) {
        forRd = true;
        title = signer?.position ?? '';
      }
      if (sig.method === 'ESIGN' && signer?.signatureFileId) imageBase64 = ctx.deps.files.readBase64(signer.signatureFileId);
    } else {
      // Print the expected signatory's name when there is exactly one (the OIC while one is assigned).
      const list = eligibleSigners(ctx, app, step);
      if (list.length === 1 && list[0]) {
        name = fullName(list[0].employee);
        forRd = list[0].oic === true;
        title = forRd ? list[0].employee.position : list[0].title;
      }
    }
    const view = { section: step.section, name, title, signature: sig, imageBase64, forRd };
    // The CAO's 7.B signature goes beside the Immediate Supervisor's, not over it.
    if (step.signatory === 'CAO') cao = view;
    else sections[step.section] = view;
  });
  const applicantSignatureBase64 = applicantSignature(ctx, app);
  if (usesWellnessForm(ctx, app)) return renderWellnessForm({ app, settings: ctx.settings, sections, remainingDays: wellnessLeft(ctx, app), applicantSignatureBase64 });
  return renderForm6({ app, settings: ctx.settings, sections, cao, applicantSignatureBase64 });
}

/** The applicant's e-signature, if they saved one under My e-signature. */
function applicantSignature(ctx: Ctx, app: Application): string | null {
  const fileId = ctx.employees.get(app.applicantId)?.signatureFileId;
  if (!fileId) return null;
  try {
    return ctx.deps.files.readBase64(fileId);
  } catch {
    return null;
  }
}

/** COS wellness leave prints on FORM-ASHRDD-031; regular staff's prints on CSC Form No. 6 (Others). */
function usesWellnessForm(ctx: Ctx, app: Application): boolean {
  return app.leaveType === 'WELLNESS' && ctx.employees.get(app.applicantId)?.employmentType === 'COS';
}

/** Wellness leave days the applicant has left in that year once this application is counted. */
function wellnessLeft(ctx: Ctx, app: Application): number {
  const year = (app.dates[0] ?? app.filedOn).slice(0, 4);
  const opening = yearlyOpening(ctx.db, app.applicantId, 'WELLNESS', year);
  const used = ctx.db
    .readAll('Applications')
    .map(toApplication)
    .filter(
      (a) =>
        a.applicantId === app.applicantId &&
        a.leaveType === 'WELLNESS' &&
        ['PENDING', 'FOR_FILING', 'FORWARDED', 'APPROVED'].includes(a.status) &&
        (a.dates[0] ?? a.filedOn).slice(0, 4) === year &&
        (!opening || (a.dates[0] ?? a.filedOn) > opening.asOf) &&
        a.applicationId <= app.applicationId,
    )
    .reduce((n, a) => n + a.workingDays, 0);
  return Math.max(0, CREDIT_RULES.wellnessDays - (opening?.usedBefore ?? 0) - used);
}

export const form6FileName = (app: Application) =>
  `${app.applicationId} ${app.leaveType === 'WELLNESS' ? 'Wellness Leave Application' : 'Application for Leave'} - ${app.lastName}.pdf`;
