import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import * as privacyKit from 'privacy-kit';
import type { Prisma } from '@prisma/client';
import { PluginCollectionProjectionV1Schema } from '@happier-dev/protocol/plugins/data/collectionsV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { PluginCollectionSharingSetGrantRequestV1, PluginCollectionSharingRevokeGrantRequestV1, PluginCollectionSharingRevokeTeamGrantsRequestV1,
    PluginCollectionSharingCensusRequestV1, PluginCollectionSharingCensusResponseV1, PluginCollectionSharingGrantsResponseV1,
    PluginCollectionSharingCommitKeysRequestV1, PluginCollectionSharingAddressV1 } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import type { ResourceRecipientKeyEnvelopeInputV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { inTx, inReadSnapshot, type Tx } from '@/storage/inTx';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { readPluginsFeatureEnv } from '@/app/features/catalog/readFeatureEnv';
import { RECIPIENT_READINESS_SELECT } from '@/app/session/encryption/sessionDataKeyRecipientProjection';
import { mayManageResourceGrants, projectResourceGrantRows, validateResourceGrantPrincipalInTx, readResourceGrantPrincipalAudienceInTx,
    projectCurrentResourceRecipientEnvelope, resolveResourceGrantAudienceFromFacts,
    validateResourceRecipientEnvelopeCommit, validateResourceRecipientKeyEnvelopes, applyResourceRecipientKeyEnvelopesInTx } from '@/app/teams/resourceGrantAccess';
import { admitCollectionRowsInTx, collectionGrantFacts, collectionRecipientEnvelopeStorageAdapter, deleteCollectionGrantsInTx,
    publishCollectionSharingChangedInTx, publishLoadedCollectionSharingRowsChangedInTx,
    readCollectionWithdrawalRowsInTx, resolveCollectionAudienceInTx } from './sharingStorage';
import { captureCollectionRecipientCensusesInTx, projectCollectionRecipientCensus, readCollectionRecipientAudiencesInTx } from './sharingRecipientCensus';
import { admitLoadedCollectionSharingRow, CollectionSharingError, collectionIdentityWhere, resolveCollectionSharingContextInTx, type CollectionSharingContext, type CollectionActorInput } from './sharingResourceService';
import { mutatePluginCollectionInTx } from './mutation';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { projectTeamGroupNameForRecipient } from '@/app/teams/groups/privateLabels';

async function readPrincipalGrant(tx: Tx, rowDbId: string, principal: PrincipalRefV1) {
    return principal.kind === 'account' ? tx.pluginCollectionGrant.findUnique({ where: { rowDbId_accountId: { rowDbId, accountId: principal.accountId } } })
        : principal.kind === 'team' ? tx.pluginCollectionGrant.findUnique({ where: { rowDbId_teamId: { rowDbId, teamId: principal.teamId } } })
            : tx.pluginCollectionGrant.findUnique({ where: { rowDbId_teamGroupId: { rowDbId, teamGroupId: principal.groupId } } });
}
async function lockMutation(tx: Tx, input: CollectionActorInput, principal?: PrincipalRefV1) {
    const row = await tx.pluginCollectionRow.findFirst({ where: collectionIdentityWhere(input), select: { id: true } });
    if (!row) throw new CollectionSharingError('collection_unavailable');
    const audience = await resolveCollectionAudienceInTx(tx, row.id);
    if (principal) audience.push(...await readResourceGrantPrincipalAudienceInTx(tx, { ownerAccountId: input.ownerAccountId, principal }));
    await lockSharingAudienceInTx(tx, input.ownerAccountId, audience);
    return resolveCollectionSharingContextInTx(tx, input);
}

async function lockSharingAudienceInTx(tx: Tx, ownerAccountId: string, audience: readonly string[]) {
    await acquireAccountChangePublicationLocksInTx(tx, [ownerAccountId, ...audience], { includeSingleAccount: true, intent: 'serializing' });
    const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, ownerAccountId, 'serializing');
    if (fence.status !== 'ready') throw new CollectionSharingError('collection_content_mode_mismatch');
}

function requireManage(context: Pick<CollectionSharingContext, 'access'>) {
    if (!mayManageResourceGrants(context.access)) throw new CollectionSharingError('collection_access_forbidden');
}
function address(input: PluginCollectionSharingAddressV1) {
    return { ownerAccountId: input.ownerAccountId, pluginId: input.pluginId, collectionId: input.collectionId, rowId: input.rowId };
}
export function listCollectionGrants(actorAccountId: string, input: PluginCollectionSharingAddressV1, authentication?: SessionAccessAuthentication): Promise<PluginCollectionSharingGrantsResponseV1> {
    return inReadSnapshot(async tx => {
        const { row, access } = await resolveCollectionSharingContextInTx(tx, { ...input, actorAccountId, authentication });
        const grants = await tx.pluginCollectionGrant.findMany({ where: { rowDbId: row.id }, include: {
            team: { select: { name: true } }, teamGroup: { select: { name: true, teamId: true } },
        } });
        const { accountGrants: accounts, teamGrants: teams, groupGrants: groups } = projectResourceGrantRows(grants);
        return { ...address(input), access: access.level, grants: [
            ...accounts.map(grant => ({ principal: { kind: 'account' as const, accountId: grant.accountId }, accessLevel: grant.accessLevel,
                createdByAccountId: grant.createdByAccountId, createdAt: grant.createdAt.getTime(), display: { name: null } })),
            ...teams.map(grant => ({ principal: { kind: 'team' as const, teamId: grant.teamId }, accessLevel: grant.accessLevel,
                createdByAccountId: grant.createdByAccountId, createdAt: grant.createdAt.getTime(), display: { name: grant.team.name } })),
            ...groups.map(grant => ({ principal: { kind: 'group' as const, teamId: grant.teamGroup.teamId, groupId: grant.teamGroupId }, accessLevel: grant.accessLevel,
                createdByAccountId: grant.createdByAccountId, createdAt: grant.createdAt.getTime(), display: { name: null },
                groupName: projectTeamGroupNameForRecipient({ serialized: grant.teamGroup.name, recipientAccountId: actorAccountId }) })),
        ] };
    });
}

/** Prospective audiences prepare recipient keys without creating a grant. */
export function readCollectionRecipientCensus(actorAccountId: string, input: PluginCollectionSharingCensusRequestV1, authentication?: SessionAccessAuthentication): Promise<PluginCollectionSharingCensusResponseV1> {
    return inReadSnapshot(tx => readCollectionRecipientCensusInTx(tx, { ...input, actorAccountId, authentication }));
}

export async function readCollectionRecipientCensusInTx(tx: Tx, input: CollectionActorInput & Readonly<{ principal?: PrincipalRefV1 }>): Promise<PluginCollectionSharingCensusResponseV1> {
    const { actorAccountId } = input;
    const context = await resolveCollectionSharingContextInTx(tx, input);
    const { row, access } = context;
    let additional: string[] = [];
    if (input.principal) {
        requireManage(context);
        const previous = await readPrincipalGrant(tx, row.id, input.principal);
        const error = await validateResourceGrantPrincipalInTx(tx, { actorAccountId, ownerAccountId: input.ownerAccountId,
            principal: input.principal, hasExistingGrant: previous !== null });
        if (error) throw new CollectionSharingError(`collection_${error}`);
        additional = await readResourceGrantPrincipalAudienceInTx(tx, { ownerAccountId: input.ownerAccountId, principal: input.principal });
    }
    const accountIds = [...await resolveCollectionAudienceInTx(tx, row.id), ...additional];
    const captured = await captureCollectionRecipientCensusesInTx(tx, actorAccountId, new Map([[row.id, { access, accountIds }]]));
    const result = projectCollectionRecipientCensus(captured.get(row.id)!);
    if (!result.ok) throw new CollectionSharingError(result.error);
    return { ...address(input), ...result.value };
}

/** Account conversion consumes the common resource census without HTTP address extensions. */
export async function readCollectionResourceRecipientCensusInTx(tx: Tx, input: CollectionActorInput) {
    const census = await readCollectionRecipientCensusInTx(tx, input);
    return { ownerAccountId: census.ownerAccountId, access: census.access, encryptionMode: census.encryptionMode,
        dataEncryptionKey: census.dataEncryptionKey, callerDataEncryptionKey: census.callerDataEncryptionKey,
        recipients: census.recipients };
}

export type CollectionResourceRecipientCensus = Awaited<ReturnType<typeof readCollectionResourceRecipientCensusInTx>>;

/** Account conversion requires the complete census for every selected row in its transaction. */
export async function readCollectionResourceRecipientCensusesBatchInTx(
    tx: Tx,
    input: Readonly<{ ownerAccountId: string; rowDbIds: readonly string[] }>,
): Promise<ReadonlyMap<string, CollectionResourceRecipientCensus>> {
    const { ownerAccountId, rowDbIds } = input;
    const admitted = await readCollectionRecipientAudiencesInTx(tx, ownerAccountId, rowDbIds);
    const audiences = new Map([...admitted].map(([rowDbId, result]) => {
        if (!result.ok) throw new CollectionSharingError(result.error);
        if (result.value.access.ownerAccountId !== ownerAccountId) throw new CollectionSharingError('collection_unavailable');
        return [rowDbId, result.value] as const;
    }));
    const captured = await captureCollectionRecipientCensusesInTx(tx, ownerAccountId, audiences);
    const results = new Map<string, CollectionResourceRecipientCensus>();
    for (const [rowDbId, facts] of captured) {
        const result = projectCollectionRecipientCensus(facts);
        if (!result.ok) throw new CollectionSharingError(result.error);
        results.set(rowDbId, result.value);
    }
    return results;
}

async function writeGrant(tx: Tx, input: PluginCollectionSharingSetGrantRequestV1, rowDbId: string, actorAccountId: string) {
    const { principal } = input;
    const data = { accessLevel: input.accessLevel, createdByAccountId: actorAccountId };
    if (principal.kind === 'account') await tx.pluginCollectionGrant.upsert({ where: { rowDbId_accountId: { rowDbId, accountId: principal.accountId } },
        create: { rowDbId, principalKind: 'account', accountId: principal.accountId, ...data }, update: data });
    else if (principal.kind === 'team') await tx.pluginCollectionGrant.upsert({ where: { rowDbId_teamId: { rowDbId, teamId: principal.teamId } },
        create: { rowDbId, principalKind: 'team', teamId: principal.teamId, ...data }, update: data });
    else await tx.pluginCollectionGrant.upsert({ where: { rowDbId_teamGroupId: { rowDbId, teamGroupId: principal.groupId } },
        create: { rowDbId, principalKind: 'group', teamGroupId: principal.groupId, ...data }, update: data });
}
function validEnvelopes(envelopes: readonly ResourceRecipientKeyEnvelopeInputV1[], ownerAccountId?: string) {
    if (!validateResourceRecipientKeyEnvelopes(envelopes, ownerAccountId)) throw new CollectionSharingError('collection_invalid_recipient_envelope');
}

/** First E2EE share commits canonical body CAS, owner/recipient wraps and grant together. */
export function setCollectionGrant(actorAccountId: string, input: PluginCollectionSharingSetGrantRequestV1, authentication: SessionAccessAuthentication) {
    return inTx(async tx => {
        const context = await lockMutation(tx, { ...input, actorAccountId, authentication }, input.principal);
        requireManage(context);
        const { row, access } = context;
        const previous = await readPrincipalGrant(tx, row.id, input.principal);
        const error = await validateResourceGrantPrincipalInTx(tx, { actorAccountId, ownerAccountId: input.ownerAccountId,
            principal: input.principal, hasExistingGrant: previous !== null });
        if (error) throw new CollectionSharingError(`collection_${error}`);
        if (row.revision !== input.expectedRevision) throw new CollectionSharingError('collection_revision_conflict');
        const promotion = input.promotion;
        if (promotion && input.recipientKeyEnvelopes) throw new CollectionSharingError('collection_invalid_recipient_envelope');
        const resource = context.content.t === 'encrypted' && context.content.k === 'collection';
        if (access.encryptionMode === 'plain' && (promotion || input.recipientKeyEnvelopes?.length)) throw new CollectionSharingError('collection_content_mode_mismatch');
        if (access.encryptionMode === 'e2ee' && !resource && !promotion) throw new CollectionSharingError('collection_promotion_required');
        const wraps = promotion?.recipientKeyEnvelopes ?? input.recipientKeyEnvelopes ?? [];
        const ownerSelfRefreshAccountId = !promotion && access.level === 'owner' ? input.ownerAccountId : undefined;
        validEnvelopes(wraps, ownerSelfRefreshAccountId);
        const previousAudience = await resolveCollectionAudienceInTx(tx, row.id);
        let revision: number | undefined;
        if (promotion) {
            if (resource || promotion.content.t !== 'encrypted' || promotion.content.k !== 'collection'
                || promotion.ownerKeyEnvelope.recipientAccountId !== input.ownerAccountId) throw new CollectionSharingError('collection_invalid_recipient_envelope');
            if (promotion.expectedRevision !== input.expectedRevision) throw new CollectionSharingError('collection_revision_conflict');
            validEnvelopes([promotion.ownerKeyEnvelope], input.ownerAccountId);
            const owner = await tx.account.findUnique({ where: { id: input.ownerAccountId }, select: RECIPIENT_READINESS_SELECT });
            const currentRecipient = (await readCurrentAccountResourceRecipientsInTx(tx, [input.ownerAccountId])).get(input.ownerAccountId);
            if (!owner || !currentRecipient
                || !projectCurrentResourceRecipientEnvelope(owner, { ...promotion.ownerKeyEnvelope,
                    encryptedDataKey: privacyKit.decodeBase64(promotion.ownerKeyEnvelope.encryptedDataKey) }, undefined, currentRecipient, false, true)) {
                throw new CollectionSharingError('collection_invalid_recipient_envelope');
            }
            const projection = Object.fromEntries(row.projections.map(field => [field.fieldId, JSON.parse(field.typedEncodedValue) as unknown]));
            const result = await mutatePluginCollectionInTx({ tx, accountId: input.ownerAccountId,
                request: { pluginId: input.pluginId, collectionId: input.collectionId,
                    writerContext: { schemaVersion: row.schemaVersion, contractDigest: row.contractDigest },
                    operations: [{ kind: 'put', rowId: row.rowId, expectedRevision: input.expectedRevision, content: promotion.content,
                        projection: PluginCollectionProjectionV1Schema.parse(projection) }] },
                deployment: readPluginsFeatureEnv(process.env).collectionLimits, authentication, resourcePromotionRowId: row.rowId });
            if (result.status !== 'updated') throw new CollectionSharingError('collection_revision_conflict');
            revision = result.results[0]!.revision;
            await collectionRecipientEnvelopeStorageAdapter.writeRecipientEnvelopeInTx(tx, row.id, promotion.ownerKeyEnvelope);
        }
        // A read-only share is additive even if an editor changed the grant while the sheet was open.
        const keepsEdit = input.preserveHigherAccess && input.accessLevel === 'view' && previous?.accessLevel === 'edit';
        const changed = !keepsEdit && previous?.accessLevel !== input.accessLevel;
        if (changed) await writeGrant(tx, input, row.id, actorAccountId);
        if (wraps.length) await applyResourceRecipientKeyEnvelopesInTx(tx, { ...collectionRecipientEnvelopeStorageAdapter,
            publishRecipientsChangedInTx: async () => {} }, { resourceId: row.id, recipientKeyEnvelopes: wraps, actorAccountId: ownerSelfRefreshAccountId, ownerSelfRefreshAccountId });
        if (changed || promotion || wraps.length) await publishCollectionSharingChangedInTx(tx, row.id, previousAudience);
        return { changed: changed || Boolean(promotion) || wraps.length > 0, ...(revision === undefined ? {} : { revision }) };
    });
}

/** Access ends at the next request; old recipient wraps never admit a reader. */
async function withdrawCollectionGrants(actorAccountId: string, input: PluginCollectionSharingRevokeTeamGrantsRequestV1,
    grant: Prisma.PluginCollectionGrantWhereInput, point?: Readonly<{ authentication?: SessionAccessAuthentication }>) {
    const rowIds = [...new Set(input.rowIds)];
    if (!rowIds.length) return { changed: false };
    return inTx(async tx => {
        const readRows = async () => {
            const rows = await readCollectionWithdrawalRowsInTx(tx, { ...input, rowIds }, grant);
            if (rows.length !== rowIds.length) throw new CollectionSharingError('collection_unavailable');
            return rows;
        };
        let rows = await readRows();
        const candidates = rows.filter(row => row._count.grants > 0);
        if (point || candidates.length) {
            const audience = new Set(candidates.flatMap(row => resolveResourceGrantAudienceFromFacts(collectionGrantFacts(row))));
            await lockSharingAudienceInTx(tx, input.ownerAccountId, [...audience]);
            // The grant writers take the same owner fence. Use the rows under it for deletion and publication.
            rows = await readRows();
        }
        const admission = await admitCollectionRowsInTx(tx, rows, actorAccountId, point?.authentication);
        for (const row of rows) requireManage(admitLoadedCollectionSharingRow(row, admission));
        const affected = rows.filter(row => row._count.grants > 0);
        if (!(await deleteCollectionGrantsInTx(tx, affected.map(row => row.id), grant))) return { changed: false };
        // A withdrawal only shrinks the audience. Publish to everyone who had access before it.
        await publishLoadedCollectionSharingRowsChangedInTx(tx, affected);
        return { changed: true };
    });
}

export function revokeCollectionGrant(actorAccountId: string, input: PluginCollectionSharingRevokeGrantRequestV1, authentication?: SessionAccessAuthentication) {
    const { principal } = input;
    const grant = principal.kind === 'account' ? { accountId: principal.accountId }
        : principal.kind === 'team' ? { teamId: principal.teamId } : { teamGroupId: principal.groupId };
    return withdrawCollectionGrants(actorAccountId, { ...input, rowIds: [input.rowId] }, grant, { authentication });
}

export async function revokeCollectionTeamGrants(actorAccountId: string, input: PluginCollectionSharingRevokeTeamGrantsRequestV1) {
    if (actorAccountId !== input.ownerAccountId) throw new CollectionSharingError('collection_access_forbidden');
    return withdrawCollectionGrants(actorAccountId, input, { principalKind: { in: ['team', 'group'] } });
}

export function commitCollectionRecipientKeys(actorAccountId: string, input: PluginCollectionSharingCommitKeysRequestV1, authentication?: SessionAccessAuthentication) {
    return inTx(async tx => {
        const context = await lockMutation(tx, { ...input, actorAccountId, authentication });
        if (context.access.level === 'view') throw new CollectionSharingError('collection_access_forbidden');
        if (context.access.encryptionMode !== 'e2ee') throw new CollectionSharingError('collection_content_mode_mismatch');
        const ownerEnvelope = await tx.pluginCollectionKeyEnvelope.findUnique({ where: { rowDbId_recipientAccountId: {
            rowDbId: context.row.id, recipientAccountId: input.ownerAccountId } } });
        if (!ownerEnvelope) throw new CollectionSharingError('collection_content_unavailable');
        const ownerSelfRefreshAccountId = context.access.level === 'owner' ? input.ownerAccountId : undefined;
        const error = validateResourceRecipientEnvelopeCommit({ ownerDataEncryptionKey: ownerEnvelope.encryptedDataKey, ownerSelfRefreshAccountId,
            expectedDataEncryptionKey: input.expectedDataEncryptionKey, recipientKeyEnvelopes: input.recipientKeyEnvelopes });
        if (error) throw new CollectionSharingError(error === 'data_key_changed' ? 'collection_revision_conflict' : 'collection_invalid_recipient_envelope');
        return applyResourceRecipientKeyEnvelopesInTx(tx, collectionRecipientEnvelopeStorageAdapter,
            { resourceId: context.row.id, recipientKeyEnvelopes: input.recipientKeyEnvelopes, actorAccountId, ownerSelfRefreshAccountId,
                async readRecipientCensusInTx(accountIds) {
                    const captured = await captureCollectionRecipientCensusesInTx(tx, actorAccountId,
                        new Map([[context.row.id, { access: context.access, accountIds: [actorAccountId, ...accountIds] }]]));
                    const census = projectCollectionRecipientCensus(captured.get(context.row.id)!);
                    if (!census.ok) throw new CollectionSharingError(census.error);
                    return census.value.recipients;
                } });
    });
}
