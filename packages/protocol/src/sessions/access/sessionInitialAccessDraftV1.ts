import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import type { PrincipalRefV1 } from '../../teams/principal.js';
import { SessionGrantIntentV1Schema, SessionGrantMutationV1Schema } from './sessionAccessGrantV1.js';

function enforceUniqueSubjects(
  draft: Readonly<{ grants: readonly Readonly<{ subject: PrincipalRefV1 }>[] }>,
  ctx: z.core.$RefinementCtx,
) {
  const subjects = new Set<string>();
  for (const [index, grant] of draft.grants.entries()) {
    const subject = grant.subject;
    // Group IDs are Home-wide. Supplying another parent cannot create another grant.
    const key = JSON.stringify(subject.kind === 'account'
      ? ['account', subject.accountId]
      : subject.kind === 'team' ? ['team', subject.teamId] : ['group', subject.groupId]);
    if (subjects.has(key)) {
      ctx.addIssue({ code: 'custom', path: ['grants', index, 'subject'], message: 'Duplicate grant subject' });
    }
    subjects.add(key);
  }
}

/** Public desired-state access authored before a Session exists. */
export const SessionInitialAccessDraftV1Schema = lazyZodSchema(() => z.strictObject({
  grants: z.array(SessionGrantIntentV1Schema),
}).check(z.superRefine(enforceUniqueSubjects)));
export type SessionInitialAccessDraftV1 = z.infer<typeof SessionInitialAccessDraftV1Schema>;

/** Private create-request shape after the trusted creator host seals ready recipients. */
export const SessionInitialAccessMaterializedV1Schema = lazyZodSchema(() => z.strictObject({
  grants: z.array(SessionGrantMutationV1Schema),
}).check(z.superRefine(enforceUniqueSubjects)));
export type SessionInitialAccessMaterializedV1 = z.infer<typeof SessionInitialAccessMaterializedV1Schema>;

/** Whole Teams granted access in the proposed audience. */
export function readSessionInitialAccessVisibilityTeamIdsV1(draft?: SessionInitialAccessDraftV1 | null): string[] {
  return [...new Set((draft?.grants ?? []).flatMap(({ subject }) =>
    subject.kind === 'team' ? [subject.teamId] : []))];
}

/** Any explicit grants or Team context need the initial audience delivery path. */
export function hasSessionInitialAccessAudienceV1(input: Readonly<{
  initialAccess?: SessionInitialAccessDraftV1;
  primaryTeamId?: string | null;
}>): boolean {
  return input.primaryTeamId != null || (input.initialAccess?.grants.length ?? 0) > 0;
}

export function hasCollectiveSessionInitialAccessV1(input: Readonly<{
  initialAccess?: SessionInitialAccessDraftV1;
  primaryTeamId?: string | null;
}>): boolean {
  return Boolean(input.primaryTeamId) || (input.initialAccess?.grants.some(grant => grant.subject.kind !== 'account') ?? false);
}

/** Only direct Account grants carry recipient key envelopes in the birth request. */
export function hasDirectAccountSessionInitialAccessV1(input: Readonly<{
  initialAccess?: SessionInitialAccessDraftV1;
}>): boolean {
  return input.initialAccess?.grants.some(grant => grant.subject.kind === 'account') ?? false;
}
