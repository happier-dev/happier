import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { ReviewCreationAudienceV1 } from '@happier-dev/protocol/reviews/reviewCreationAudienceV1';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { resolveProjectSourceAccessInTx, resolveProjectSourcesAccessInTx } from '@/app/projects/sources/projectSourceService';
import { projectTeamCreationPolicy } from '@/app/teams/creationPolicy';
import { readStoredTeamRequiredReviewerAccountIds } from '@/app/teams/storedPolicyDocument';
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

/** A new Review chooses its audience and required people once. Updates and exact-id retries do not call this owner. */
export async function resolveReviewCreationPolicyInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; projectSourceId: string | null; authentication?: SessionAccessAuthentication;
}>) {
    const teams: ReviewCreationAudienceV1['teams'] = [];
    const requiredReviewerPolicySources: NonNullable<ReviewCreationAudienceV1['requiredReviewerPolicySources']> = [];
    const requiredReviewerAccountIds = new Set<string>();
    if (input.projectSourceId === null) return { ok: true as const, teams, requiredReviewerAccountIds, requiredReviewerPolicySources };
    const access = await resolveProjectSourceAccessInTx(tx, input.actorAccountId, input.projectSourceId,
        projectSourceAuthentication(input.authentication));
    if (!access.ok) return { ok: false as const, error: access.failure.error };
    if (access.requiredReviewerAccountIds?.length) {
        requiredReviewerPolicySources.push('project');
        for (const accountId of access.requiredReviewerAccountIds) requiredReviewerAccountIds.add(accountId);
    }
    let teamPolicyRequiresReviewers = false;
    const teamIds = teamIdsFromProjectSourceAccess(access);
    for (const ids of portableQueryChunks({ values: teamIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.team.findMany({ where: { id: { in: [...ids] } },
            select: { id: true, name: true, reviewCreationPolicy: true, managedDefaults: true } });
        for (const team of rows) {
            const decision = projectTeamCreationPolicy(team.reviewCreationPolicy);
            if (decision.defaultGrant) teams.push({ teamId: team.id, name: team.name,
                accessLevel: decision.defaultGrant.accessLevel, requiredByTeamPolicy: decision.requiredByPolicy });
            const parsed = readStoredTeamRequiredReviewerAccountIds(team.managedDefaults);
            if (!parsed.success) return { ok: false as const, error: 'source_invalid' as const };
            if (parsed.data?.length) {
                teamPolicyRequiresReviewers = true;
                for (const accountId of parsed.data) requiredReviewerAccountIds.add(accountId);
            }
        }
    }
    if (teamPolicyRequiresReviewers) requiredReviewerPolicySources.push('team');
    const error = teams.length > 0 ? await validateResourceGrantPrincipalsInTx(tx, {
        actorAccountId: input.actorAccountId, ownerAccountId: input.actorAccountId,
        principals: teams.map(({ teamId }) => ({ kind: 'team', teamId })), hasExistingGrant: false,
    }) : null;
    return error ? { ok: false as const, error } : { ok: true as const, teams, requiredReviewerAccountIds, requiredReviewerPolicySources };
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
    items: readonly Readonly<{ id: string; accountId?: string | null }>[];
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
