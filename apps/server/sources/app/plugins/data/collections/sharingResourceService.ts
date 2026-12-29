import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import * as privacyKit from 'privacy-kit';
import type { Prisma } from '@prisma/client';
import type { PluginCollectionSharingAddressV1, PluginCollectionSharingErrorV1, PluginCollectionSharingGetRequestV1,
    PluginCollectionSharingResourceV1, PluginCollectionSharingPutRequestV1, PluginCollectionSharingListRequestV1,
    PluginCollectionSharingListResponseV1, PluginCollectionSharingIdentityV1 } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import type { PluginCollectionContentEnvelopeV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { assertPluginCollectionContentEnvelopeForModeV1, PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/protocol/plugins/data/collectionQueryWireV1';
import type { Tx } from '@/storage/inTx';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { resourceGrantPageAccessArms } from '@/app/teams/resourceGrantAccess';
import { resolveGrantableTeamForActorInTx } from '@/app/teams/queries';
import { admitCollectionRows, admitCollectionRowsInTx, collectionAccessFactsSelect } from './sharingStorage';
import { readOwedCollectionRecipientCensusesInTx, type CollectionRecipientRepairTarget } from './sharingRecipientCensus';
import { projectResourceRecipientEnvelope } from '@/app/teams/resourceGrantAccess';
import { RECIPIENT_READINESS_SELECT, type RecipientReadinessRow } from '@/app/session/encryption/sessionDataKeyRecipientProjection';
import { materializeDirectCollectionRow, prepareCurrentContractsForAccountsInTx, readSharedCollectionIndexPageInTx, resolveCurrentContract } from './uiQuery';
import { mutatePluginCollectionInTx } from './mutation';
import { readPluginsFeatureEnv } from '@/app/features/catalog/readFeatureEnv';
import { diagnosePluginCollectionReadRefusal } from './readRefusal';
import { mergeCollectionRowPagesInTx } from './rowPageOrder';
import { readRefusedMemberTeamsInTx, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { resourceTeamShareScopeV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';

export class CollectionSharingError extends Error {
    constructor(readonly code: PluginCollectionSharingErrorV1, readonly signInTeamId?: string) { super(code); this.name = 'CollectionSharingError'; }
}
export type CollectionActorInput = PluginCollectionSharingAddressV1 & Readonly<{ actorAccountId: string; authentication?: SessionAccessAuthentication }>;
export function collectionIdentityWhere(input: PluginCollectionSharingAddressV1) {
    return { accountId: input.ownerAccountId, pluginId: input.pluginId, collectionId: input.collectionId, rowId: input.rowId, deletedAt: null };
}
export function collectionSharingReadSelect(actorAccountId: string, includeBody = true) {
    return { ...collectionAccessFactsSelect(actorAccountId), id: true, rowId: true, pluginId: true, collectionId: true,
        schemaVersion: true, contractDigest: true, revision: includeBody, contentEnvelope: includeBody,
        projections: includeBody ? { select: { fieldId: true, typedEncodedValue: true, rowRevision: true } } : false,
        keyEnvelopes: includeBody ? { where: { recipientAccountId: actorAccountId }, select: {
            recipientAccountId: true, encryptedDataKey: true, recipientContentPublicKeyFingerprint: true,
        } } : false } as const;
}
export async function resolveCollectionSharingContextInTx(tx: Tx, input: CollectionActorInput) {
    const row = await tx.pluginCollectionRow.findFirst({ where: collectionIdentityWhere(input), select: collectionSharingReadSelect(input.actorAccountId) });
    if (!row) throw new CollectionSharingError('collection_unavailable');
    const admission = await admitCollectionRowsInTx(tx, [row], input.actorAccountId, input.authentication);
    return { row, ...admitLoadedCollectionSharingRow(row, admission) };
}

export function admitLoadedCollectionSharingRow(
    row: Parameters<Awaited<ReturnType<typeof admitCollectionRowsInTx>>['accessTo']>[0] & { contentEnvelope: unknown },
    admission: Awaited<ReturnType<typeof admitCollectionRowsInTx>>,
) {
    const access = admission.accessTo(row);
    if (!access) throw new CollectionSharingError('collection_unavailable', admission.signInTeamIdFor(row));
    if (!access.encryptionMode) throw new CollectionSharingError('collection_content_mode_mismatch');
    let content: PluginCollectionContentEnvelopeV1;
    try { content = assertPluginCollectionContentEnvelopeForModeV1(row.contentEnvelope, access.encryptionMode); }
    catch { throw new CollectionSharingError('collection_content_mode_mismatch'); }
    return { access, content };
}
export type CollectionSharingContext = Awaited<ReturnType<typeof resolveCollectionSharingContextInTx>>;

function assertCurrentCollectionSharingRow(
    row: Pick<CollectionSharingContext['row'], 'contractDigest' | 'schemaVersion'>,
    request: PluginCollectionSharingGetRequestV1,
    current: Awaited<ReturnType<typeof resolveCurrentContract>>,
) {
    if (row.contractDigest !== current.storageContract.contractDigest || row.schemaVersion !== current.storageContract.schemaVersion) {
        throw diagnosePluginCollectionReadRefusal(new CollectionSharingError('collection_update_required'),
            'shared_row_writer_mismatch', request, current.storageContract);
    }
}

/** A grant is admitted before contract, body or revision disclosure. */
export async function readSharedCollectionResourceInTx(tx: Tx, input: CollectionActorInput & Readonly<{
    request: PluginCollectionSharingGetRequestV1;
}>,
    context?: Pick<CollectionSharingContext, 'row' | 'access'>, current?: Awaited<ReturnType<typeof resolveCurrentContract>>, caller?: Readonly<{ account: RecipientReadinessRow;
        currentRecipient?: Parameters<typeof projectResourceRecipientEnvelope>[3] }> | null): Promise<PluginCollectionSharingResourceV1> {
    const admitted = context ?? await resolveCollectionSharingContextInTx(tx, input);
    const { row, access } = admitted;
    const resolved = current ?? await resolveCurrentContract({ accountId: input.ownerAccountId, request: input.request }, tx);
    assertCurrentCollectionSharingRow(row, input.request, resolved);
    const materialized = materializeDirectCollectionRow({ current: resolved, row });
    let encryptedDataKey: string | null = null;
    if (materialized.content.t === 'encrypted') {
        if (materialized.content.k !== 'collection') {
            if (access.level !== 'owner') throw new CollectionSharingError('collection_content_unavailable');
        } else {
            const envelope = row.keyEnvelopes[0];
            const account = caller === undefined ? await tx.account.findUnique({
                where: { id: input.actorAccountId }, select: RECIPIENT_READINESS_SELECT,
            }) : caller?.account;
            const currentRecipient = caller === undefined && envelope?.encryptedDataKey[0] === ENCRYPTED_DATA_KEY_OTHER_TAG
                ? (await readCurrentAccountResourceRecipientsInTx(tx, [input.actorAccountId])).get(input.actorAccountId) : caller?.currentRecipient;
            const key = account && envelope && projectResourceRecipientEnvelope(account, envelope, undefined, currentRecipient,
                access.level === 'owner' ? 'owner' : undefined);
            if (!key) throw new CollectionSharingError('collection_content_unavailable');
            encryptedDataKey = privacyKit.encodeBase64(key);
        }
    }
    return { ownerAccountId: input.ownerAccountId, pluginId: input.pluginId, collectionId: input.collectionId,
        rowId: row.rowId, access: access.level, encryptionMode: access.encryptionMode!, encryptedDataKey,
        row: materialized };
}

export function readSharedCollectionResource(actorAccountId: string, request: PluginCollectionSharingGetRequestV1, authentication?: SessionAccessAuthentication) {
    return inReadSnapshot(tx => readSharedCollectionResourceInTx(tx, { actorAccountId, authentication, ...request, request }));
}

/** All grantee edits enter the existing Collection writer, preserving CAS, projection, relations and quota. */
export function putSharedCollectionResource(actorAccountId: string, request: PluginCollectionSharingPutRequestV1, authentication: SessionAccessAuthentication) {
    return inTx(async tx => {
        const input = { actorAccountId, authentication, ...request };
        const context = await resolveCollectionSharingContextInTx(tx, input);
        if (context.access.level === 'view') throw new CollectionSharingError('collection_unavailable');
        const admitted = await readSharedCollectionResourceInTx(tx, {
            ...input,
            request: { ...request, readerContext: request.writerContext },
        }, context);
        const result = await mutatePluginCollectionInTx({ tx, accountId: request.ownerAccountId, actorAccountId,
            request: { pluginId: request.pluginId, collectionId: request.collectionId,
                writerContext: { schemaVersion: request.writerContext.schemaVersion, contractDigest: request.writerContext.contractDigest },
                operations: [{ kind: 'put', rowId: request.rowId, expectedRevision: request.expectedRevision, content: request.content, projection: request.projection }] },
            deployment: readPluginsFeatureEnv(process.env).collectionLimits, authentication });
        if (result.status !== 'updated') throw new CollectionSharingError('collection_revision_conflict');
        return { ...admitted, row: { rowId: request.rowId, revision: result.results[0]!.revision,
            content: request.content, projection: request.projection } };
    });
}

/** Counts and pages share the candidate access arms; scope is independent of read admission.
 * A selected Team resolves candidate row IDs through PluginCollectionGrant's team/group indexes
 * instead of scanning PluginCollectionRow with correlated OR predicates; otherwise each received
 * grant arm is its own index-servable query and callers merge them. */
async function sharedCollectionCandidatesInTx(tx: Tx, actorAccountId: string, sharedWithTeamId?: string,
    refusedTeamIds: readonly string[] = []): Promise<readonly Prisma.PluginCollectionRowWhereInput[]> {
    if (sharedWithTeamId && !await resolveGrantableTeamForActorInTx(tx, { actorAccountId, teamId: sharedWithTeamId })) {
        return [];
    }
    const access = resourceGrantPageAccessArms(actorAccountId, (arm, grantWhere): Prisma.PluginCollectionRowWhereInput =>
        ({ grants: { some: { principalKind: arm, ...grantWhere } } }), undefined, refusedTeamIds);
    if (!sharedWithTeamId) return access.received.map(arm => ({ deletedAt: null, ...arm }));
    const rowAccessWhere: Prisma.PluginCollectionRowWhereInput = { deletedAt: null, OR: [access.owned, ...access.received] };
    const rowIds = new Set<string>();
    const teamGrants = await tx.pluginCollectionGrant.findMany({
        where: { principalKind: 'team', teamId: sharedWithTeamId, row: rowAccessWhere },
        select: { rowDbId: true },
    });
    for (const grant of teamGrants) rowIds.add(grant.rowDbId);
    const teamGroupIds = (await tx.teamGroup.findMany({
        where: { teamId: sharedWithTeamId },
        select: { id: true },
    })).map(group => group.id);
    for (const groupIds of portableQueryChunks({ values: teamGroupIds, bindingsPerValue: 1, fixedBindings: 32 + 2 * refusedTeamIds.length })) {
        const groupGrants = await tx.pluginCollectionGrant.findMany({
            where: { principalKind: 'group', teamGroupId: { in: [...groupIds] }, row: rowAccessWhere },
            select: { rowDbId: true },
        });
        for (const grant of groupGrants) rowIds.add(grant.rowDbId);
    }
    if (rowIds.size === 0) return [];
    const sortedRowIds = [...rowIds].sort();
    return portableQueryChunks({ values: sortedRowIds, bindingsPerValue: 1, fixedBindings: 16 })
        .map(chunk => ({ deletedAt: null, id: { in: [...chunk] } }));
}

/** Existing Collection rows/grants own discovery; no declaration or inventory registry is read. */
export async function countTeamSharedCollectionsInTx(tx: Tx, input: Readonly<{ actorAccountId: string; sharedWithTeamId: string }>): Promise<Readonly<{
    ok: true; collections: readonly Readonly<{ collection: Pick<PluginCollectionSharingAddressV1, 'pluginId' | 'collectionId'>; count: number }>[];
}>> {
    const candidates = await sharedCollectionCandidatesInTx(tx, input.actorAccountId, input.sharedWithTeamId);
    if (candidates.length === 0) return { ok: true as const, collections: [] };
    if (candidates.length === 1) {
        const rows = await tx.pluginCollectionRow.groupBy({ by: ['pluginId', 'collectionId'], where: candidates[0]!, _count: { _all: true } });
        return { ok: true as const, collections: rows.map(row => ({ collection: { pluginId: row.pluginId, collectionId: row.collectionId }, count: row._count._all })) };
    }
    const counts = new Map<string, { collection: Pick<PluginCollectionSharingAddressV1, 'pluginId' | 'collectionId'>; count: number }>();
    for (const where of candidates) {
        const rows = await tx.pluginCollectionRow.groupBy({ by: ['pluginId', 'collectionId'], where, _count: { _all: true } });
        for (const row of rows) {
            const key = JSON.stringify([row.pluginId, row.collectionId]);
            const existing = counts.get(key);
            if (existing) existing.count += row._count._all;
            else counts.set(key, { collection: { pluginId: row.pluginId, collectionId: row.collectionId }, count: row._count._all });
        }
    }
    return { ok: true as const, collections: [...counts.values()] };
}

/** Cursor pages candidates at the shared grant owner; no ungranted body reaches a caller. */
export async function listSharedCollectionResources(actorAccountId: string, request: PluginCollectionSharingListRequestV1,
    authentication?: SessionAccessAuthentication): Promise<PluginCollectionSharingListResponseV1> {
    const { response, repairTargets } = await inReadSnapshot(async tx => {
        if (request.cursor && !/^[A-Za-z0-9_-]+$/.test(request.cursor)) throw new CollectionSharingError('collection_cursor_invalid');
        if (request.query && (request.cursor !== undefined || request.limit !== undefined)) {
            throw new CollectionSharingError('collection_query_invalid');
        }
        const limit = request.query?.limit ?? request.limit ?? PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1;
        const includeBody = request.projection !== 'identity';
        // One answer for the page, its cursor and its rows.
        const refused = authentication && await readRefusedMemberTeamsInTx(tx, { accountId: actorAccountId, authentication });
        const refusedTeamIds = [...refused?.keys() ?? []];
        const declaredIndex = request.query !== undefined && request.query.index !== PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1;
        const candidates = declaredIndex ? [] : await sharedCollectionCandidatesInTx(tx, actorAccountId, request.sharedWithTeamId, refusedTeamIds);
        const pageWhere = { pluginId: request.pluginId, collectionId: request.collectionId, ...(request.cursor ? { id: { gt: request.cursor } } : {}) };
        // Declared indexes scope the rows in SQL after the selected Team admits the caller.
        const canReadIndex = declaredIndex
            ? !request.sharedWithTeamId || await resolveGrantableTeamForActorInTx(tx, { actorAccountId, teamId: request.sharedWithTeamId })
            : candidates.length > 0;
        const indexPage = request.query && canReadIndex
            ? await readSharedCollectionIndexPageInTx({ tx, actorAccountId, request, query: request.query, candidates, refusedTeamIds })
            : null;
        // Several arms merge their page-sized keyset positions before one content read.
        let positions: readonly { id: string }[] | null;
        if (indexPage) {
            positions = indexPage.positions;
        } else if (candidates.length <= 1) {
            positions = null;
        } else {
            const armPages: Array<Array<{ id: string }>> = [];
            for (const arm of candidates) {
                armPages.push(await tx.pluginCollectionRow.findMany({
                    where: { ...pageWhere, AND: [arm] },
                    select: { id: true },
                    orderBy: { id: 'asc' },
                    take: limit + 1,
                }));
            }
            positions = await mergeCollectionRowPagesInTx(tx, armPages, 'asc', limit + 1);
        }
        const scope = positions === null ? candidates[0] : positions.length ? { id: { in: positions.map(row => row.id) } } : undefined;
        const rows = scope ? await tx.pluginCollectionRow.findMany({ where: { ...pageWhere, AND: [scope] },
            select: collectionSharingReadSelect(actorAccountId, includeBody), orderBy: { id: 'asc' }, take: limit + 1 }) : [];
        const rowsById = indexPage && new Map(rows.map(row => [row.id, row]));
        const page = indexPage && rowsById ? indexPage.positions.map(position => {
            const row = rowsById.get(position.id);
            if (!row || (includeBody && row.revision !== position.rowRevision)) {
                throw new CollectionSharingError('collection_index_not_ready');
            }
            return row;
        }) : rows.slice(0, limit);
        const callerWhere = { id: actorAccountId };
        const caller = includeBody && page.some(row => row.account.encryptionMode === 'e2ee')
            ? await tx.account.findUnique({ where: callerWhere, select: { ...RECIPIENT_READINESS_SELECT, seq: true } }) : null;
        // The grant owner publishes relevant writes to the viewer's AccountChange
        // stream. Read that existing cursor from the same snapshot as the rows.
        const changeCursor = includeBody && request.query?.index === PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1
            ? caller?.seq ?? (await tx.account.findUnique({ where: callerWhere, select: { seq: true } }))?.seq
            : undefined;
        const { accessTo } = admitCollectionRows(actorAccountId, refused);
        const admittedRows = page.flatMap((row) => {
            const access = accessTo(row);
            return access ? [{ row, access }] : [];
        });
        const currentRecipient = caller && admittedRows.some(({ row }) => row.keyEnvelopes?.[0]?.encryptedDataKey[0] === ENCRYPTED_DATA_KEY_OTHER_TAG)
            ? (await readCurrentAccountResourceRecipientsInTx(tx, [actorAccountId])).get(actorAccountId) : undefined;
        const resolveOwnerContract = await prepareCurrentContractsForAccountsInTx({
            accountIds: admittedRows.map(({ row }) => row.accountId),
            request,
        }, tx);
        const resources: PluginCollectionSharingResourceV1[] = [];
        const identities: PluginCollectionSharingIdentityV1[] = [];
        const repairTargets: CollectionRecipientRepairTarget[] = [];
        for (const { row, access } of admittedRows) {
            const address = { ownerAccountId: row.accountId, pluginId: row.pluginId, collectionId: row.collectionId, rowId: row.rowId };
            const readRequest = { ...address, readerContext: request.readerContext };
            const current = resolveOwnerContract(row.accountId, readRequest);
            const sharedWithTeamScope = request.sharedWithTeamId === undefined ? undefined : resourceTeamShareScopeV1(access.level === 'owner'
                ? {
                    team: row.grants.some(grant => grant.principalKind === 'team' && grant.teamId === request.sharedWithTeamId),
                    group: row.grants.some(grant => grant.principalKind === 'group' && grant.teamGroup?.teamId === request.sharedWithTeamId),
                } : {
                    team: access.matchedGrants.some(grant => grant.kind === 'team' && grant.teamId === request.sharedWithTeamId),
                    group: row.grants.some(grant => grant.principalKind === 'group' && grant.teamGroup?.teamId === request.sharedWithTeamId
                        && access.matchedGrants.some(matched => matched.kind === 'group' && matched.teamGroupId === grant.teamGroupId)),
                });
            const scopeField = sharedWithTeamScope === undefined ? {} : { sharedWithTeamScope };
            if (!includeBody) {
                assertCurrentCollectionSharingRow(row, readRequest, current);
                identities.push({ ownerAccountId: row.accountId, rowId: row.rowId, ...scopeField });
            } else {
                let resource: PluginCollectionSharingResourceV1;
                try {
                    resource = await readSharedCollectionResourceInTx(tx, { actorAccountId, ...address,
                        request: readRequest }, { row, access }, current, caller && { account: caller, currentRecipient });
                } catch (cause) {
                    if (request.sharedWithTeamId === undefined || !(cause instanceof CollectionSharingError)
                        || cause.code !== 'collection_content_unavailable') throw cause;
                    identities.push({ ownerAccountId: row.accountId, rowId: row.rowId, ...scopeField });
                    continue;
                }
                resources.push({ ...resource, ...scopeField });
                if (resource.access === 'owner' && resource.encryptionMode === 'e2ee' && resource.encryptedDataKey) {
                    repairTargets.push({ rowDbId: row.id, address });
                }
            }
        }
        const nextCursor = indexPage ? indexPage.nextCursor : rows.length > limit ? page.at(-1)!.id : null;
        const response = { resources, ...(!includeBody || identities.length > 0 ? { identities } : {}), nextCursor,
            ...(changeCursor === undefined ? {} : { changeCursor }) };
        return { response, repairTargets };
    });
    if (repairTargets.length === 0) return response;
    // Settle the authorized page first so a repair read failure cannot roll back the list.
    const recipientKeyCensuses = await inReadSnapshot(tx =>
        readOwedCollectionRecipientCensusesInTx(tx, actorAccountId, repairTargets)).catch(() => []);
    return recipientKeyCensuses.length > 0 ? { ...response, recipientKeyCensuses } : response;
}
