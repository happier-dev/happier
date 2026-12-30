import type { LocalServicePublicExposureAudienceV1 } from '@happier-dev/protocol/local/services/public/v1';
import { inReadSnapshot } from '@/storage/inTx';
import { findSignInTeamId, readRefusedTeamCredentialsInTx, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { projectResourceGrantRows, readResourceGrantPrincipalRowsInTx, resolveResourceGrantAccessFromFacts, resourceGrantCallerTeams,
    validateResourceGrantPrincipalsInTx, withoutRefusedTeamGrants } from '@/app/teams/resourceGrantAccess';

/**
 * A `people` Service preview share stores its audience on the in-memory exposure, not in a
 * grant table: the exposure is never persisted. Who may be named and who is a member are
 * still decided by the one resource-grant owner (share eligibility; Team grants exclude
 * guests, explicit Group grants admit them).
 */
export async function isLocalServicePublicAudienceEligible(input: Readonly<{
    actorAccountId: string; ownerAccountId: string; audience: LocalServicePublicExposureAudienceV1;
}>): Promise<boolean> {
    if (input.audience.length === 0) return true;
    return await inReadSnapshot(async (tx) => {
        const error = await validateResourceGrantPrincipalsInTx(tx, {
            actorAccountId: input.actorAccountId,
            ownerAccountId: input.ownerAccountId,
            principals: input.audience,
            hasExistingGrant: false,
        });
        return error === null;
    });
}

/** `signInTeamId` names the viewer's own Team that lets them in once they use its sign-in. */
export type LocalServicePublicAudienceMembership = Readonly<{ inAudience: boolean; signInTeamId?: string }>;

export async function readLocalServicePublicAudienceMembership(input: Readonly<{
    sharerAccountId: string; audience: LocalServicePublicExposureAudienceV1; viewerAccountId: string; authentication?: SessionAccessAuthentication;
}>): Promise<LocalServicePublicAudienceMembership> {
    return await inReadSnapshot(async (tx) => {
        const { viewerAccountId, sharerAccountId, authentication } = input;
        const grants = await readResourceGrantPrincipalRowsInTx(tx, { principals: input.audience, actorAccountId: viewerAccountId });
        const refused = authentication && viewerAccountId !== sharerAccountId ? await readRefusedTeamCredentialsInTx(tx, {
            accountId: viewerAccountId, authentication, teams: resourceGrantCallerTeams(grants, viewerAccountId) }) : new Map<string, never>();
        const opens = (withheld: Pick<ReadonlyMap<string, unknown>, 'has'>) => resolveResourceGrantAccessFromFacts({ ownerAccountId: sharerAccountId,
            encryptionMode: null, ...projectResourceGrantRows(withoutRefusedTeamGrants(grants, withheld)) }, viewerAccountId) !== null;
        if (opens(refused)) return { inAudience: true };
        const signInTeamId = findSignInTeamId(refused, opens);
        return { inAudience: false, ...(signInTeamId ? { signInTeamId } : {}) };
    });
}
