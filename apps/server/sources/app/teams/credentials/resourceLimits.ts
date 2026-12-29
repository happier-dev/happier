import { deleteTeamCredentialUsageCountersInTx } from './teamCredentialUsageCounters';
import {
    TeamCredentialUsageLimitDeleteInputV1Schema,
    TeamCredentialUsageLimitListInputV1Schema,
    TeamCredentialUsageLimitUpsertInputV1Schema,
    TeamCredentialUsageLimitSubjectKindV1Schema,
    TeamCredentialUsageLimitPeriodV1Schema,
    TeamCredentialUsageLimitMetricV1Schema,
    decodeTeamKeysetCursorV1,
    encodeTeamKeysetCursorV1,
    readTeamKeysetIdV1,
    readTeamKeysetTimeV1,
    type TeamCredentialUsageLimitV1,
    type TeamCredentialUsageLimitUpsertInputV1,
    type TeamCredentialUsageCapabilitiesV1,
} from '@happier-dev/protocol/teams';
import { portableQueryChunks, portableQueryMaxChunkSize } from "@/storage/portableQueryChunks";
import type { Tx } from '@/storage/inTx';
import { acquireTeamMutationAccountAdmissionInTx } from '../memberships/sessionAccessEffects';
import type { Prisma } from '@prisma/client';
import { AccountStatus } from '@/storage/enums.generated';
import { resolveEffectiveTeamGroupIdsForAccountInTx } from '../groups/effectiveGroupMembership';
import { resolveTeamActorContextInTx, type TeamOperationAuthenticationContext } from '../actorContext';
import { resolveTeamCredentialCapabilities } from '../capabilities';
import { recordTeamCredentialResourceActivityInTx, teamCredentialResourceActivityScope } from './resourceActivity';
import { admitAccountCredentialResourceCustodianInTx } from './resourceAccess';
import { admitTeamCredentialAccountResourceMutationInTx, publishTeamCredentialResourceChangedInTx } from './resourcePublication';
import { canonicalUsageLimitMaximum, projectTeamCredentialUsageLimitV1, projectTeamCredentialUsageLimitsInTx, type TeamCredentialUsageLimitRow } from './teamCredentialUsageLimits';
import { admitTeamCredentialResourceReaderInTx, qualifyTeamCredentialOperationInTx } from './resourceRead';
import { resolveCurrentTeamCredentialUsageCapabilitiesForResource } from './usageCapabilities';
import { admitTeamCredentialWithdrawalInTx } from './resourceWithdrawalAdmission';
import { readTeamCredentialResourceDisplayNameStored } from './privateLabels';

type LimitError = 'invalid_limit' | 'not_found_or_not_visible' | 'forbidden' | 'resource_changed'
    | 'limit_identity_immutable' | 'subject_not_in_team' | 'token_limit_unavailable' | 'cost_limit_unavailable'
    | 'resource_corrupt' | 'team_authentication_required' | 'team_authentication_policy_unavailable';

const MANAGER_RESOURCE_SELECT = {
    id: true,
    teamId: true,
    custodianAccountId: true,
    displayName: true,
    revision: true,
    allMembersDeliveryMode: true,
    sessionUsePolicy: true,
} as const;

const READABLE_RESOURCE_SELECT = {
    id: true,
    teamId: true,
    custodianAccountId: true,
    allMembersDeliveryMode: true,
    sessionUsePolicy: true,
} as const;

const USAGE_LIMIT_ROW_SELECT = {
    id: true,
    resourceId: true,
    subjectKind: true,
    subjectId: true,
    period: true,
    metric: true,
    maximum: true,
    enabled: true,
    createdAt: true,
} as const;

async function resolveManagerResourceInTx(
    tx: Tx,
    actorAccountId: string,
    resourceId: string,
    authentication: TeamOperationAuthenticationContext,
    preloadedResource?: Prisma.TeamCredentialResourceGetPayload<{ select: typeof MANAGER_RESOURCE_SELECT }>,
) {
    const resource = preloadedResource ?? await tx.teamCredentialResource.findUnique({
        where: { id: resourceId },
        select: MANAGER_RESOURCE_SELECT,
    });
    if (!resource) return { ok: false as const, error: 'not_found_or_not_visible' as const };
    if (resource.teamId === null) {
        if (!await admitAccountCredentialResourceCustodianInTx(tx, { custodianAccountId: resource.custodianAccountId, actorAccountId })) {
            return { ok: false as const, error: 'not_found_or_not_visible' as const };
        }
    } else {
        const actor = await resolveTeamActorContextInTx(tx, { teamId: resource.teamId, actorAccountId });
        // A non-member cannot tell this resource from a missing one.
        if (!actor?.membership) return { ok: false as const, error: 'not_found_or_not_visible' as const };
        if (actor.accountStatus !== AccountStatus.active) return { ok: false as const, error: 'forbidden' as const };
        const caps = resolveTeamCredentialCapabilities({ ...actor, teamArchivedAt: actor.team.archivedAt });
        if (!caps.manageCredentials) return { ok: false as const, error: 'forbidden' as const };
        const qualification = await qualifyTeamCredentialOperationInTx(tx, actor, authentication);
        if (!qualification.ok) return qualification;
    }
    // Stored-row state is disclosed only to the authorized, qualified manager.
    const displayName = readTeamCredentialResourceDisplayNameStored(resource.displayName);
    if (displayName === null) return { ok: false as const, error: 'resource_corrupt' as const };
    return { ok: true as const, resource, displayName };
}

async function resolveReadableResourceInTx(
    tx: Tx,
    actorAccountId: string,
    resourceId: string,
    authentication: TeamOperationAuthenticationContext,
) {
    const resource = await tx.teamCredentialResource.findUnique({
        where: { id: resourceId },
        select: READABLE_RESOURCE_SELECT,
    });
    if (!resource) return { ok: false as const, error: 'not_found_or_not_visible' as const };
    const admitted = await admitTeamCredentialResourceReaderInTx(tx, { resource, actorAccountId, authentication });
    return admitted.ok ? { ok: true as const, resource, manager: admitted.manager } : admitted;
}

type UsageLimitSubject = Pick<TeamCredentialUsageLimitUpsertInputV1['limit'], 'subjectKind' | 'subjectId'>;
type AccountGrantSubject = Readonly<{ accountId: string }>;
type UsageLimitSubjects = Readonly<{
    team_group: ReadonlySet<string>;
    team_member: ReadonlySet<string>;
}>;

/** Resolve Team existence or use the caller's current or prospective Account grant audience. */
export async function readTeamCredentialUsageLimitSubjectsInTx(
    tx: Tx,
    scope: string | Readonly<{ teamId: null; accountGrants: readonly AccountGrantSubject[] }>,
    limits: readonly UsageLimitSubject[],
): Promise<UsageLimitSubjects> {
    if (typeof scope !== 'string') {
        return { team_group: new Set(), team_member: new Set(scope.accountGrants.map(grant => grant.accountId)) };
    }
    const teamId = scope;
    const groupIds = new Set<string>();
    const accountIds = new Set<string>();
    for (const { subjectKind, subjectId } of limits) {
        if (subjectKind === 'team_group') groupIds.add(subjectId);
        if (subjectKind === 'team_member') accountIds.add(subjectId);
    }

    const groups = new Set<string>();
    const members = new Set<string>();
    // Team equality and Prisma's OFFSET consume two additional binds.
    for (const chunk of portableQueryChunks({ values: [...groupIds], bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.teamGroup.findMany({
            where: { teamId, id: { in: [...chunk] } }, select: { id: true },
        });
        for (const { id } of rows) groups.add(id);
    }
    for (const chunk of portableQueryChunks({ values: [...accountIds], bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.teamMembership.findMany({
            where: { teamId, accountId: { in: [...chunk] } }, select: { accountId: true },
        });
        for (const { accountId } of rows) members.add(accountId);
    }
    return { team_group: groups, team_member: members };
}

export async function validateTeamCredentialUsageLimitDraftInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string | null;
        accountGrants?: readonly AccountGrantSubject[];
        limit: TeamCredentialUsageLimitUpsertInputV1['limit'];
        usageCapabilities?: TeamCredentialUsageCapabilitiesV1;
        subjects?: UsageLimitSubjects;
    }>,
): Promise<Readonly<{ ok: true; maximum: string }> | Readonly<{ ok: false; error: LimitError }>> {
    if (!input.usageCapabilities || input.usageCapabilities.limitCoverage !== 'brokered_only') {
        return { ok: false, error: 'invalid_limit' };
    }
    if (input.limit.metric === 'total_tokens'
        && input.usageCapabilities.totalTokens !== 'available') {
        return { ok: false, error: 'token_limit_unavailable' };
    }
    if (input.limit.metric === 'cost_usd'
        && input.usageCapabilities.costUsd !== 'available') {
        return { ok: false, error: 'cost_limit_unavailable' };
    }
    const { subjectKind, subjectId } = input.limit;
    if (subjectKind === 'team_group' || subjectKind === 'team_member') {
        const scope = input.teamId ?? { teamId: null, accountGrants: input.accountGrants ?? [] };
        const subjects = input.subjects ?? await readTeamCredentialUsageLimitSubjectsInTx(tx, scope, [input.limit]);
        if (!subjects[subjectKind].has(subjectId)) return { ok: false, error: 'subject_not_in_team' };
    }
    const maximum = canonicalUsageLimitMaximum(input.limit.maximum, input.limit.metric);
    return maximum === null ? { ok: false, error: 'invalid_limit' } : { ok: true, maximum };
}

function limitsCursorQueryKey(resourceId: string, actorAccountId: string): string {
    return `team-credential-limits:v1:${resourceId}:${actorAccountId}`;
}

function parseLimitRow(row: {
    id: string; resourceId: string; subjectKind: string; subjectId: string; period: string; metric: string;
    maximum: string; enabled: boolean; createdAt: Date;
}): TeamCredentialUsageLimitRow {
    return {
        id: row.id,
        resourceId: row.resourceId,
        subjectKind: TeamCredentialUsageLimitSubjectKindV1Schema.parse(row.subjectKind) as TeamCredentialUsageLimitV1['subjectKind'],
        subjectId: row.subjectId,
        period: TeamCredentialUsageLimitPeriodV1Schema.parse(row.period) as TeamCredentialUsageLimitV1['period'],
        metric: TeamCredentialUsageLimitMetricV1Schema.parse(row.metric) as TeamCredentialUsageLimitV1['metric'],
        maximum: row.maximum,
        enabled: row.enabled,
        createdAt: row.createdAt,
    };
}

export async function listTeamCredentialUsageLimitsInTx(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; resourceId: string; cursor?: string; limit?: number; authentication: TeamOperationAuthenticationContext }>,
) {
    const parsed = TeamCredentialUsageLimitListInputV1Schema.safeParse({
        resourceId: input.resourceId, cursor: input.cursor, limit: input.limit,
    });
    if (!parsed.success) return { ok: false as const, error: 'invalid_limit' as const };
    const auth = await resolveReadableResourceInTx(tx, input.actorAccountId, input.resourceId, input.authentication);
    if (!auth.ok) return auth;
    const queryKey = limitsCursorQueryKey(input.resourceId, input.actorAccountId);
    const decoded = parsed.data.cursor ? decodeTeamKeysetCursorV1(parsed.data.cursor, queryKey) : null;
    const afterCreatedAt = decoded?.status === 'ok' ? readTeamKeysetTimeV1(decoded.parts[0]) : null;
    const afterId = decoded?.status === 'ok' ? readTeamKeysetIdV1(decoded.parts[1]) : null;
    if (parsed.data.cursor && (decoded?.status !== 'ok' || afterCreatedAt === null || afterId === null)) {
        return { ok: false as const, error: 'invalid_limit' as const };
    }
    const groupIds = auth.manager || auth.resource.teamId === null ? [] : await resolveEffectiveTeamGroupIdsForAccountInTx(tx, {
        teamId: auth.resource.teamId,
        accountId: input.actorAccountId,
    });
    const cursorWhere: Prisma.TeamCredentialUsageLimitWhereInput = afterCreatedAt !== null && afterId !== null
        ? {
            AND: [{
                OR: [
                    { createdAt: { gt: new Date(afterCreatedAt) } },
                    { createdAt: new Date(afterCreatedAt), id: { gt: afterId } },
                ],
            }],
        }
        : {};
    const limitTake = parsed.data.limit + 1;
    const maxGroupChunk = portableQueryMaxChunkSize({ bindingsPerValue: 1, fixedBindings: 16 });
    let rows: Array<Awaited<ReturnType<typeof tx.teamCredentialUsageLimit.findMany<{ select: typeof USAGE_LIMIT_ROW_SELECT }>>>[number]>;
    if (auth.manager || groupIds.length <= maxGroupChunk) {
        const visibleWhere: Prisma.TeamCredentialUsageLimitWhereInput = auth.manager ? {} : {
            enabled: true,
            OR: [
                { subjectKind: 'resource' },
                { subjectKind: 'each_member' },
                { subjectKind: 'team_member', subjectId: input.actorAccountId },
                ...(groupIds.length > 0 ? [{ subjectKind: 'team_group', subjectId: { in: [...groupIds] } }] : []),
            ],
        };
        rows = await tx.teamCredentialUsageLimit.findMany({
            where: {
                resourceId: input.resourceId,
                ...visibleWhere,
                ...cursorWhere,
            },
            select: USAGE_LIMIT_ROW_SELECT,
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: limitTake,
        });
    } else {
        const byId = new Map<string, (typeof rows)[number]>();
        const baseRows = await tx.teamCredentialUsageLimit.findMany({
            where: {
                resourceId: input.resourceId,
                enabled: true,
                OR: [
                    { subjectKind: 'resource' },
                    { subjectKind: 'each_member' },
                    { subjectKind: 'team_member', subjectId: input.actorAccountId },
                ],
                ...cursorWhere,
            },
            select: USAGE_LIMIT_ROW_SELECT,
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: limitTake,
        });
        for (const row of baseRows) byId.set(row.id, row);
        for (const chunk of portableQueryChunks({ values: groupIds, bindingsPerValue: 1, fixedBindings: 16 })) {
            const chunkRows = await tx.teamCredentialUsageLimit.findMany({
                where: {
                    resourceId: input.resourceId,
                    enabled: true,
                    subjectKind: 'team_group',
                    subjectId: { in: [...chunk] },
                    ...cursorWhere,
                },
                select: USAGE_LIMIT_ROW_SELECT,
                orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                take: limitTake,
            });
            for (const row of chunkRows) byId.set(row.id, row);
        }
        rows = [...byId.values()]
            .sort((a, b) => {
                const timeDiff = a.createdAt.getTime() - b.createdAt.getTime();
                if (timeDiff !== 0) return timeDiff;
                return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
            })
            .slice(0, limitTake);
    }
    const page = rows.slice(0, parsed.data.limit);
    if (page.length === 0) {
        return { ok: true as const, limits: [], nextCursor: null };
    }
    const parsedRows = page.map(parseLimitRow);
    const evaluation = await projectTeamCredentialUsageLimitsInTx(tx, {
        resourceId: input.resourceId,
        custodianAccountId: auth.resource.custodianAccountId,
        actorAccountId: input.actorAccountId,
        limits: parsedRows,
    });
    if (!evaluation.ok && 'unavailable' in evaluation) {
        return { ok: false as const, error: 'cost_limit_unavailable' as const };
    }
    const decisions = new Map(evaluation.applied.map((decision) => [decision.limitId, decision]));
    const limits = parsedRows.map((row) => {
        const decision = decisions.get(row.id);
        if (!decision) throw new Error(`Team credential usage limit was not projected: ${row.id}`);
        return projectTeamCredentialUsageLimitV1(row, decision);
    });
    const last = page[page.length - 1];
    const nextCursor = rows.length > parsed.data.limit && last
        ? encodeTeamKeysetCursorV1({ queryKey, parts: [last.createdAt.getTime(), last.id] })
        : null;
    return { ok: true as const, limits, nextCursor };
}

async function recordUsageLimitChangeInTx(tx: Tx, input: Readonly<{
    resource: Readonly<{ id: string; teamId: string | null; custodianAccountId: string }>;
    actorAccountId: string;
    accountGrants: readonly AccountGrantSubject[];
    displayName: NonNullable<ReturnType<typeof readTeamCredentialResourceDisplayNameStored>>;
}>): Promise<void> {
    await recordTeamCredentialResourceActivityInTx(tx, {
        ...teamCredentialResourceActivityScope(input.resource),
        resourceId: input.resource.id,
        kind: 'limits_changed',
        actor: { kind: 'account', accountId: input.actorAccountId },
        subjectDisplayName: input.displayName,
    });
    await publishTeamCredentialResourceChangedInTx(tx, {
        teamId: input.resource.teamId,
        custodianAccountId: input.resource.custodianAccountId,
        accountIds: [input.actorAccountId, ...input.accountGrants.map(grant => grant.accountId)],
    });
}

export async function upsertTeamCredentialUsageLimitInTx(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; body: unknown; authentication: TeamOperationAuthenticationContext }>,
): Promise<Readonly<{ ok: true; resourceId: string; revision: number; limit: TeamCredentialUsageLimitV1 } | { ok: false; error: LimitError }>> {
    const parsed = TeamCredentialUsageLimitUpsertInputV1Schema.safeParse(input.body);
    if (!parsed.success) return { ok: false, error: 'invalid_limit' };
    const body = parsed.data;
    const resourceIdentity = await tx.teamCredentialResource.findUnique({
        where: { id: body.resourceId }, select: { teamId: true, custodianAccountId: true, revision: true },
    });
    if (!resourceIdentity) return { ok: false, error: 'not_found_or_not_visible' };
    const accountGrants = resourceIdentity.teamId === null ? await tx.teamCredentialAccountGrant.findMany({
        where: { resourceId: body.resourceId }, select: { accountId: true, deliveryMode: true },
    }) : [];
    if (resourceIdentity.teamId === null) {
        await admitTeamCredentialAccountResourceMutationInTx(tx, {
            custodianAccountId: resourceIdentity.custodianAccountId,
            accountIds: [input.actorAccountId, ...accountGrants.map(grant => grant.accountId)],
        });
    } else {
        await acquireTeamMutationAccountAdmissionInTx(tx, {
            teamId: resourceIdentity.teamId,
            accountIds: [input.actorAccountId, resourceIdentity.custodianAccountId,
                ...(body.limit.subjectKind === 'team_member' ? [body.limit.subjectId] : [])],
            discussions: 'unchanged',
        });
    }
    const auth = await resolveManagerResourceInTx(tx, input.actorAccountId, body.resourceId, input.authentication);
    if (!auth.ok) return auth;
    if (auth.resource.revision !== body.expectedRevision
        || (auth.resource.teamId === null && auth.resource.revision !== resourceIdentity.revision)) {
        return { ok: false, error: 'resource_changed' };
    }
    const groupGrants = auth.resource.teamId === null ? [] : await tx.teamCredentialGroupGrant.findMany({
        where: { resourceId: auth.resource.id }, select: { deliveryMode: true },
    });
    const memberGrants = auth.resource.teamId === null ? [] : await tx.teamCredentialMemberGrant.findMany({
        where: { resourceId: auth.resource.id }, select: { deliveryMode: true },
    });
    const validated = await validateTeamCredentialUsageLimitDraftInTx(tx, {
        teamId: auth.resource.teamId,
        limit: body.limit,
        accountGrants,
        usageCapabilities: resolveCurrentTeamCredentialUsageCapabilitiesForResource({
            teamId: auth.resource.teamId,
            allMembersDeliveryMode: auth.resource.allMembersDeliveryMode,
            groupGrants,
            memberGrants,
            accountGrants,
            sessionUsePolicy: auth.resource.sessionUsePolicy,
        }),
    });
    if (!validated.ok) return validated;
    const maximum = validated.maximum;
    const existing = body.limit.id
        ? await tx.teamCredentialUsageLimit.findUnique({
            where: { id: body.limit.id },
            select: { id: true, resourceId: true, subjectKind: true, subjectId: true, period: true, metric: true },
        })
        : await tx.teamCredentialUsageLimit.findUnique({
            where: {
                resourceId_subjectKind_subjectId_period_metric: {
                    resourceId: auth.resource.id,
                    subjectKind: body.limit.subjectKind,
                    subjectId: body.limit.subjectId,
                    period: body.limit.period,
                    metric: body.limit.metric,
                },
            },
            select: { id: true, resourceId: true, subjectKind: true, subjectId: true, period: true, metric: true },
        });
    if (existing && existing.resourceId !== auth.resource.id) return { ok: false, error: 'not_found_or_not_visible' };
    if (existing && (existing.subjectKind !== body.limit.subjectKind || existing.subjectId !== body.limit.subjectId
        || existing.period !== body.limit.period || existing.metric !== body.limit.metric)) {
        return { ok: false, error: 'limit_identity_immutable' };
    }
    // CAS only: a limit is enforced by usage admission, not an authority fact,
    // so it keeps the authority revision and admitted broker jobs stay current.
    const updated = await tx.teamCredentialResource.updateMany({
        where: { id: auth.resource.id, revision: body.expectedRevision },
        data: { revision: body.expectedRevision },
    });
    if (updated.count !== 1) return { ok: false, error: 'resource_changed' };
    const row = existing
        ? await tx.teamCredentialUsageLimit.update({ where: { id: existing.id }, data: { maximum, enabled: body.limit.enabled } })
        : await tx.teamCredentialUsageLimit.create({ data: {
            resourceId: auth.resource.id, subjectKind: body.limit.subjectKind, subjectId: body.limit.subjectId,
            period: body.limit.period, metric: body.limit.metric, maximum, enabled: body.limit.enabled,
        } });
    await recordUsageLimitChangeInTx(tx, { resource: auth.resource, actorAccountId: input.actorAccountId, accountGrants, displayName: auth.displayName });
    const parsedRow = parseLimitRow(row);
    const projection = await projectTeamCredentialUsageLimitsInTx(tx, {
        resourceId: auth.resource.id,
        custodianAccountId: auth.resource.custodianAccountId,
        actorAccountId: input.actorAccountId,
        limits: [parsedRow],
    });
    if (!projection.ok && 'unavailable' in projection) {
        return { ok: false, error: 'cost_limit_unavailable' };
    }
    const decision = projection.applied.find((entry) => entry.limitId === row.id);
    if (!decision) throw new Error(`Team credential usage limit was not projected: ${row.id}`);
    return {
        ok: true,
        resourceId: auth.resource.id,
        revision: body.expectedRevision,
        limit: projectTeamCredentialUsageLimitV1(parsedRow, decision),
    };
}

export async function deleteTeamCredentialUsageLimitInTx(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; body: unknown; authentication: TeamOperationAuthenticationContext }>,
): Promise<Readonly<{ ok: true; resourceId: string; revision: number } | { ok: false; error: LimitError }>> {
    const parsed = TeamCredentialUsageLimitDeleteInputV1Schema.safeParse(input.body);
    if (!parsed.success) return { ok: false, error: 'invalid_limit' };
    const resource = await admitTeamCredentialWithdrawalInTx(tx, { actorAccountId: input.actorAccountId, resourceId: parsed.data.resourceId });
    if (!resource) return { ok: false, error: 'not_found_or_not_visible' };
    const auth = await resolveManagerResourceInTx(tx, input.actorAccountId, parsed.data.resourceId, input.authentication, resource);
    if (!auth.ok) return auth;
    if (auth.resource.revision !== parsed.data.expectedRevision) return { ok: false, error: 'resource_changed' };
    const row = await tx.teamCredentialUsageLimit.findUnique({
        where: { id: parsed.data.limitId },
        select: { id: true, resourceId: true },
    });
    if (!row || row.resourceId !== auth.resource.id) return { ok: false, error: 'not_found_or_not_visible' };
    const updated = await tx.teamCredentialResource.updateMany({
        where: { id: auth.resource.id, revision: parsed.data.expectedRevision },
        data: { revision: parsed.data.expectedRevision },
    });
    if (updated.count !== 1) return { ok: false, error: 'resource_changed' };
    await tx.teamCredentialUsageLimit.delete({ where: { id: row.id } });
    await deleteTeamCredentialUsageCountersInTx(tx, auth.resource.custodianAccountId, row.id);
    const accountGrants = resource.teamId === null ? await tx.teamCredentialAccountGrant.findMany({
        where: { resourceId: resource.id }, select: { accountId: true },
    }) : [];
    await recordUsageLimitChangeInTx(tx, { resource: auth.resource, actorAccountId: input.actorAccountId, accountGrants, displayName: auth.displayName });
    return { ok: true, resourceId: auth.resource.id, revision: parsed.data.expectedRevision };
}
