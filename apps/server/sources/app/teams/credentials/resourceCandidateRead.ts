import type { TeamCredentialSourceLocatorV1, TeamCredentialResourcesCursorV1 } from '@happier-dev/protocol/teams';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks, portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
import { teamCredentialRecipientCatalogSql } from './resourceAccess';
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';

type SelectedResourceIdentity = Readonly<{ id: string; teamId: string | null }>;

export async function readSelectedTeamCredentialResourceIdentitiesInTx(tx: Tx, resourceIds: readonly string[]) {
    const rows: SelectedResourceIdentity[] = [];
    for (const ids of portableQueryChunks({ values: [...new Set(resourceIds)], bindingsPerValue: 1 })) {
        rows.push(...await tx.teamCredentialResource.findMany({
            where: { id: { in: [...ids] } }, select: { id: true, teamId: true },
        }));
    }
    return rows;
}

type ResourceSelection = Readonly<
    | { kind: 'recipient'; accountId: string; teamIds: readonly string[]; resourceId?: string; selectedResources?: readonly SelectedResourceIdentity[]; includeOwnBrokeredTeamShares?: true }
    | { kind: 'custodian'; accountId: string; teamId?: string; source?: TeamCredentialSourceLocatorV1; deliveryMode?: 'direct' | 'brokered'; brokerPermissionPreparation?: true }
> & Readonly<{ includeAccountShares?: true }>;

/** Administration and custodian selection use the same stored audience routes. */
export function teamCredentialAudienceDeliveryWhere(mode: 'direct' | 'brokered', includeAccountShares?: true) {
    const deliveryModes = [mode, 'both'];
    const grantMode = { OR: [{ deliveryMode: { in: deliveryModes } }, { deliveryMode: { contains: JSON.stringify(mode) } }] };
    return { OR: [
        { allMembersDeliveryMode: { in: deliveryModes } },
        { allMembersDeliveryMode: { contains: JSON.stringify(mode) } },
        { groupGrants: { some: grantMode } },
        { memberGrants: { some: grantMode } },
        ...(includeAccountShares ? [{ teamId: null, accountGrants: { some: grantMode } }] : []),
    ] };
}

/** One candidate-window owner for exact recipient, source and custodian reads.
 * Callers retain their existing authorization and current-source projections. */
export async function readTeamCredentialResourceCandidatesInTx(tx: Tx, input: Readonly<{
    selection: ResourceSelection;
    after: TeamCredentialResourcesCursorV1 | null;
    limit: number;
}>) {
    const after = input.after;
    // Labels are recipient-scoped opaque envelopes. Database ordering and
    // keysets intentionally use the public structural identifier only; the
    // client sorts/searches labels after opening its loaded projections.
    const keyset = after ? [{ id: { gt: after.id } }] : [];
    const selection = input.selection;
    if (selection.kind === 'custodian') {
        const source = selection.source;
        const sourceIdentityNeedle = !source ? undefined : source.kind === 'provider_connection'
            ? `"connectionId":${JSON.stringify(source.connectionId)}`
            : source.kind === 'connected_pool'
                ? `"groupId":${JSON.stringify(source.target.groupId)}`
                : source.kind === 'saved_secret' ? `"resourceId":${JSON.stringify(source.resourceId)}`
                    : `"accountId":${JSON.stringify(source.target.account.accountId)}`;
        return tx.teamCredentialResource.findMany({
            where: {
                custodianAccountId: selection.accountId,
                ...(sourceIdentityNeedle ? { sourceBindingJson: { contains: sourceIdentityNeedle } } : {}),
                ...(selection.teamId ? { teamId: selection.teamId } : selection.includeAccountShares ? {} : { teamId: { not: null } }),
                ...(selection.deliveryMode || selection.brokerPermissionPreparation ? {
                    enabled: true,
                    OR: [
                        { team: { archivedAt: null, memberships: { some: { accountId: selection.accountId, status: 'active' } } } },
                        ...(selection.includeAccountShares ? [{ teamId: null }] : []),
                    ],
                } : {}),
                AND: [
                    ...keyset,
                    ...(selection.deliveryMode === 'direct'
                        ? [{ OR: [{ disclosureCeiling: 'direct_allowed' }, { disclosureCeiling: { contains: '"direct"' } }] }]
                        : []),
                    ...(selection.deliveryMode ? [teamCredentialAudienceDeliveryWhere(selection.deliveryMode, selection.includeAccountShares)] : []),
                ],
            },
            orderBy: { id: 'asc' }, take: input.limit + 1,
        });
    }
    const sql = prismaRuntime.sql;
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    const resourceTable = prismaRuntime.raw(provider === 'mysql' ? '`TeamCredentialResource`' : '"TeamCredentialResource"');
    const idColumn = prismaRuntime.raw(provider === 'mysql' ? '`a`.`id`' : '"a"."id"');
    let candidateIds: string[] = [];
    // Derive the actual fixed bind cost from the one eligibility owner, retaining
    // room for the previous top page, the keyset and SQL LIMIT.
    const fixedBindings = teamCredentialRecipientCatalogSql({ accountId: selection.accountId,
        teamIds: [''], resourceId: selection.resourceId, includeAccountShares: selection.includeAccountShares,
        includeOwnBrokeredTeamShares: selection.includeOwnBrokeredTeamShares }).values.length - 1
        + input.limit + 1 + (after ? 1 : 0) + 1;
    const admittedTeams = new Set(selection.teamIds);
    const selections: ReadonlyArray<{
        teamIds: readonly string[];
        ids?: string[];
        includeAccountShares?: true;
    }> = selection.selectedResources !== undefined
        ? portableQueryChunks({
            values: selection.selectedResources.filter(row => row.teamId === null ? selection.includeAccountShares : admittedTeams.has(row.teamId)),
            bindingsPerValue: 2, fixedBindings,
        }).map(rows => ({
            teamIds: [...new Set(rows.flatMap(row => row.teamId === null ? [] : [row.teamId]))],
            ids: rows.map(row => row.id),
            includeAccountShares: rows.some(row => row.teamId === null) ? true : undefined,
        }))
        : selection.teamIds.length === 0 && selection.includeAccountShares
            ? [{ teamIds: [], includeAccountShares: true }]
            : portableQueryChunks({ values: selection.teamIds, bindingsPerValue: 1, fixedBindings })
                .map((teamIds, index) => ({ teamIds, includeAccountShares: index === 0 ? selection.includeAccountShares : undefined }));
    for (const { teamIds, ids, includeAccountShares } of selections) {
        const eligible = teamCredentialRecipientCatalogSql({ accountId: selection.accountId,
            teamIds, resourceId: selection.resourceId, includeAccountShares, includeOwnBrokeredTeamShares: selection.includeOwnBrokeredTeamShares });
        const rows = await tx.$queryRaw<{ id: string }[]>(sql`
            SELECT ${idColumn} AS id FROM ${resourceTable} a
            WHERE ((${eligible} ${ids ? sql`AND ${idColumn} IN (${prismaRuntime.join(ids)})` : sql``}) ${candidateIds.length === 0 ? sql`` : sql`OR ${idColumn} IN (${prismaRuntime.join(candidateIds)})`})
                ${after ? sql`AND ${idColumn} > ${after.id}` : sql``}
            ORDER BY ${idColumn} ASC LIMIT ${input.limit + 1}
        `);
        candidateIds = rows.map(row => row.id);
    }
    if (candidateIds.length === 0) return [];
    if (candidateIds.length <= portableQueryMaxChunkSize({ bindingsPerValue: 1, fixedBindings: 2 })) {
        return tx.teamCredentialResource.findMany({ where: { id: { in: candidateIds } }, orderBy: { id: 'asc' } });
    }
    const resources: Awaited<ReturnType<typeof tx.teamCredentialResource.findMany>> = [];
    for (const ids of portableQueryChunks({ values: candidateIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        resources.push(...await tx.teamCredentialResource.findMany({ where: { id: { in: [...ids] } }, orderBy: { id: 'asc' } }));
    }
    return resources.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}
