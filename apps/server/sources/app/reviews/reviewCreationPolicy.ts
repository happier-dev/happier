import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { ArtifactMutationAdmission } from '@/app/artifacts/artifactAccessService';
import { resolveProjectSourceAccessInTx, resolveProjectSourcesAccessInTx } from '@/app/projects/sources/projectSourceService';
import { projectTeamCreationPolicy } from '@/app/teams/creationPolicy';
import { validateResourceGrantPrincipalsInTx } from '@/app/teams/resourceGrantAccess';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { classifySubjectsExternalToTeamsInTx, enforceTeamsExternalSharingPolicyInTx } from '@/app/session/access/sessionAccessExternalSharingPolicy';

function projectSourceAuthentication(authentication?: SessionAccessAuthentication) {
    return authentication
        ? { env: authentication.env, authenticationAuthority: authentication.authority,
            authenticationEvidence: authentication.authenticationEvidence }
        : {};
}

function teamIdsFromProjectSourceAccess(
    access: Extract<Awaited<ReturnType<typeof resolveProjectSourceAccessInTx>>, { ok: true }>,
): readonly string[] {
    return [...new Set([access.owner, ...access.source.audience.map(grant => grant.principal)]
        .flatMap(principal => principal.kind === 'account' ? [] : [principal.teamId]))];
}

async function resolveReviewProjectTeamIdsInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; projectSourceId: string; authentication?: SessionAccessAuthentication;
}>): Promise<readonly string[] | null> {
    const access = await resolveProjectSourceAccessInTx(tx, input.actorAccountId, input.projectSourceId,
        projectSourceAuthentication(input.authentication));
    if (!access.ok) return null;
    return teamIdsFromProjectSourceAccess(access);
}

/** A new Review chooses its audience once; updates and exact-id retries do not call this owner. */
export async function resolveReviewCreationPolicyInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; projectSourceId: string | null; authentication?: SessionAccessAuthentication;
}>): Promise<ArtifactMutationAdmission | null> {
    if (input.projectSourceId === null) return { publicationGrants: [] };
    const teamIds = await resolveReviewProjectTeamIdsInTx(tx, { ...input, projectSourceId: input.projectSourceId });
    if (!teamIds) return null;
    const publicationGrants: Array<ArtifactMutationAdmission['publicationGrants'][number]> = [];
    for (const ids of portableQueryChunks({ values: teamIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const teams = await tx.team.findMany({ where: { id: { in: [...ids] } }, select: { id: true, reviewCreationPolicy: true } });
        for (const team of teams) {
            const decision = projectTeamCreationPolicy(team.reviewCreationPolicy);
            if (decision.defaultGrant) publicationGrants.push({ principal: { kind: 'team', teamId: team.id },
                accessLevel: decision.defaultGrant.accessLevel, requiredByTeamPolicy: decision.requiredByPolicy });
        }
    }
    const error = publicationGrants.length > 0 ? await validateResourceGrantPrincipalsInTx(tx, {
        actorAccountId: input.actorAccountId, ownerAccountId: input.actorAccountId,
        principals: publicationGrants.map(grant => grant.principal), hasExistingGrant: false,
    }) : null;
    return error ? null : { publicationGrants };
}

function principalKey(principal: PrincipalRefV1): string {
    if (principal.kind === 'account') return `account:${principal.accountId}`;
    if (principal.kind === 'team') return `team:${principal.teamId}`;
    return `group:${principal.teamId}:${principal.groupId}`;
}

/**
 * Batch-admits external grants across a set of Review items and newly introduced principals.
 * Queries review metadata once (chunked), resolves each unique Project Source once, classifies each
 * unique principal once against its affected Team union, and enforces Team external-sharing policy once.
 */
export async function mayAdmitReviewExternalGrantsInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    items: readonly Readonly<{ id: string; accountId?: string }>[];
    principals: readonly PrincipalRefV1[];
    authentication?: SessionAccessAuthentication;
}>): Promise<boolean> {
    if (input.items.length === 0 || input.principals.length === 0) return true;
    const uniquePrincipals = [...new Map(input.principals.map(principal => [principalKey(principal), principal])).values()];
    const affectedItems = input.items.filter(item =>
        uniquePrincipals.some(principal => !(principal.kind === 'account' && principal.accountId === item.accountId)),
    );
    if (affectedItems.length === 0) return true;

    const sourceByArtifactId = new Map<string, string>();
    for (const ids of portableQueryChunks({ values: affectedItems.map(item => item.id), bindingsPerValue: 1, fixedBindings: 0 })) {
        const rows = await tx.reviewMetadata.findMany({
            where: { artifactId: { in: [...ids] } },
            select: { artifactId: true, projectSourceId: true },
        });
        for (const row of rows) {
            if (row.projectSourceId !== null) sourceByArtifactId.set(row.artifactId, row.projectSourceId);
        }
    }
    if (sourceByArtifactId.size === 0) return true;

    const uniqueSourceIds = [...new Set(sourceByArtifactId.values())];
    const sourceAccessById = await resolveProjectSourcesAccessInTx(
        tx,
        input.actorAccountId,
        uniqueSourceIds,
        projectSourceAuthentication(input.authentication),
    );
    const teamIdsBySourceId = new Map<string, readonly string[]>();
    for (const projectSourceId of uniqueSourceIds) {
        const access = sourceAccessById.get(projectSourceId);
        if (!access || !access.ok) return false;
        teamIdsBySourceId.set(projectSourceId, teamIdsFromProjectSourceAccess(access));
    }

    const candidateTeamIdsByPrincipal = new Map<PrincipalRefV1, Set<string>>();
    const allCandidateTeamIds = new Set<string>();
    for (const principal of uniquePrincipals) {
        const candidateTeamIds = new Set<string>();
        for (const item of affectedItems) {
            if (principal.kind === 'account' && principal.accountId === item.accountId) continue;
            const sourceId = sourceByArtifactId.get(item.id);
            if (!sourceId) continue;
            for (const teamId of teamIdsBySourceId.get(sourceId) ?? []) {
                candidateTeamIds.add(teamId);
                allCandidateTeamIds.add(teamId);
            }
        }
        if (candidateTeamIds.size > 0) candidateTeamIdsByPrincipal.set(principal, candidateTeamIds);
    }

    const externalTeamIds = new Set<string>();
    if (allCandidateTeamIds.size > 0 && candidateTeamIdsByPrincipal.size > 0) {
        const classifications = await classifySubjectsExternalToTeamsInTx(tx, {
            primaryTeamIds: [...allCandidateTeamIds],
            subjects: [...candidateTeamIdsByPrincipal.keys()],
        });
        for (const [principal, candidateTeamIds] of candidateTeamIdsByPrincipal) {
            const external = classifications.get(principal);
            if (!external) continue;
            for (const teamId of candidateTeamIds) {
                if (external.get(teamId)) externalTeamIds.add(teamId);
            }
        }
    }
    if (externalTeamIds.size === 0) return true;

    const primaryTeamIds = [...externalTeamIds];
    const decisions = await enforceTeamsExternalSharingPolicyInTx(tx, {
        actorAccountId: input.actorAccountId,
        primaryTeamIds,
        authentication: input.authentication ?? { env: process.env, authority: 'account_automation', authenticationEvidence: undefined },
    });
    return primaryTeamIds.every(teamId => !decisions.get(teamId));
}

/** A later grant increase uses current Source Team policy without rewriting any existing audience. */
export async function mayAdmitReviewExternalGrantInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; artifactId: string; principal: PrincipalRefV1; authentication?: SessionAccessAuthentication;
}>): Promise<boolean> {
    return mayAdmitReviewExternalGrantsInTx(tx, {
        actorAccountId: input.actorAccountId,
        items: [{ id: input.artifactId }],
        principals: [input.principal],
        authentication: input.authentication,
    });
}
