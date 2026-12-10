import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { pqcWriterActivationEnabled } from '@happier-dev/protocol/crypto/pqcWriterActivation';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import * as privacyKit from 'privacy-kit';
import { PluginCollectionProjectionV1Schema } from '@happier-dev/protocol/plugins/data/collectionsV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { PluginCollectionSharingSetGrantRequestV1, PluginCollectionSharingRevokeGrantRequestV1,
    PluginCollectionSharingCensusRequestV1, PluginCollectionSharingCensusResponseV1, PluginCollectionSharingGrantsResponseV1,
    PluginCollectionSharingCommitKeysRequestV1, PluginCollectionSharingAddressV1 } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import type { ResourceRecipientKeyEnvelopeInputV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { inTx, inReadSnapshot, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { readPluginsFeatureEnv } from '@/app/features/catalog/readFeatureEnv';
import { RECIPIENT_READINESS_SELECT } from '@/app/session/encryption/sessionDataKeyRecipientProjection';
import { classicalRecipientEnvelopeWriteFilter, deriveAccountRecipientEnvelopeReadinessFromRow } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { mayManageResourceGrants, projectResourceGrantRows, validateResourceGrantPrincipalInTx, readResourceGrantPrincipalAudienceInTx,
    resolveResourceGrantAudienceFromFacts, resolveResourceGrantAccessFromFacts,
    projectResourceRecipientCensus, projectResourceRecipientCensusRow, projectResourceRecipientEnvelope, projectCurrentResourceRecipientEnvelope,
    validateResourceRecipientEnvelopeCommit, validateResourceRecipientKeyEnvelopes, applyResourceRecipientKeyEnvelopesInTx } from '@/app/teams/resourceGrantAccess';
import { collectionGrantStorageAdapter, collectionRecipientEnvelopeStorageAdapter, resolveCollectionAudienceInTx, publishCollectionSharingChangedInTx } from './sharingStorage';
import { CollectionSharingError, collectionIdentityWhere, resolveCollectionSharingContextInTx, type CollectionSharingContext, type CollectionActorInput } from './sharingResourceService';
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
    await acquireAccountChangePublicationLocksInTx(tx, [input.ownerAccountId, ...audience], { includeSingleAccount: true, intent: 'serializing' });
    const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, input.ownerAccountId, 'serializing');
    if (fence.status !== 'ready') throw new CollectionSharingError('collection_content_mode_mismatch');
    return resolveCollectionSharingContextInTx(tx, input);
}
function requireManage(context: CollectionSharingContext) {
    if (!mayManageResourceGrants(context.access)) throw new CollectionSharingError('collection_access_forbidden');
}
function address(input: PluginCollectionSharingAddressV1) {
    return { ownerAccountId: input.ownerAccountId, pluginId: input.pluginId, collectionId: input.collectionId, rowId: input.rowId };
}
export function listCollectionGrants(actorAccountId: string, input: PluginCollectionSharingAddressV1): Promise<PluginCollectionSharingGrantsResponseV1> {
    return inReadSnapshot(async tx => {
        const { row, access } = await resolveCollectionSharingContextInTx(tx, { ...input, actorAccountId });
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
export function readCollectionRecipientCensus(actorAccountId: string, input: PluginCollectionSharingCensusRequestV1): Promise<PluginCollectionSharingCensusResponseV1> {
    return inReadSnapshot(tx => readCollectionRecipientCensusInTx(tx, { ...input, actorAccountId }));
}

export async function readCollectionRecipientCensusInTx(tx: Tx, input: CollectionActorInput & Readonly<{ principal?: PrincipalRefV1 }>): Promise<PluginCollectionSharingCensusResponseV1> {
        const actorAccountId = input.actorAccountId;
        const context = await resolveCollectionSharingContextInTx(tx, { ...input, actorAccountId });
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
        const audience = [...new Set([...await resolveCollectionAudienceInTx(tx, row.id), ...additional])]
            .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
        const readAccounts = (ids: readonly string[]) => tx.account.findMany({
            where: { id: { in: [...ids] } },
            select: RECIPIENT_READINESS_SELECT,
            orderBy: { id: 'asc' },
        });
        const audienceChunks = portableQueryChunks({ values: audience, bindingsPerValue: 1, fixedBindings: 2 });
        const accounts: Awaited<ReturnType<typeof readAccounts>> = [];
        for (const ids of audienceChunks) {
            accounts.push(...await readAccounts(ids));
        }
        if (audienceChunks.length > 1) {
            accounts.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
        }
        const envelopes = await tx.pluginCollectionKeyEnvelope.findMany({ where: { rowDbId: row.id } });
        const currentEnvelopeAccounts = new Set(envelopes.filter(envelope => envelope.encryptedDataKey[0] === ENCRYPTED_DATA_KEY_OTHER_TAG)
            .map(envelope => envelope.recipientAccountId));
        const eligibleAccountIds = audience.filter(accountId => pqcWriterActivationEnabled || currentEnvelopeAccounts.has(accountId));
        const currentRecipients = eligibleAccountIds.length ? await readCurrentAccountResourceRecipientsInTx(tx, eligibleAccountIds) : undefined;
        const projectedAccounts = accounts.map(account => ({ account, readiness: deriveAccountRecipientEnvelopeReadinessFromRow(account),
            currentRecipient: currentRecipients?.get(account.id) }));
        const owner = envelopes.find(envelope => envelope.recipientAccountId === input.ownerAccountId);
        const ownerKey = owner?.encryptedDataKey ?? new Uint8Array();
        const caller = accounts.find(account => account.id === actorAccountId);
        const callerEnvelope = envelopes.find(envelope => envelope.recipientAccountId === actorAccountId);
        const callerKey = caller && callerEnvelope ? projectResourceRecipientEnvelope(caller, callerEnvelope, undefined, currentRecipients?.get(actorAccountId)) : null;
        if (access.encryptionMode === 'e2ee' && !owner && access.level === 'owner') {
            return { ...address(input), access: access.level, encryptionMode: 'e2ee', dataEncryptionKey: null, callerDataEncryptionKey: null,
                recipients: projectedAccounts.map(({ account, readiness, currentRecipient }) => projectResourceRecipientCensusRow({ access,
                    ownerDataEncryptionKey: ownerKey, account, readiness, currentRecipient })) };
        }
        const result = projectResourceRecipientCensus({ access, ownerDataEncryptionKey: ownerKey,
            callerDataEncryptionKey: callerKey, accounts: projectedAccounts, envelopes });
        if (!result.ok) throw new CollectionSharingError('collection_content_unavailable');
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

/** Batched owner census across many shared rows in one chunked read per table (zero N+1 during account transitions). */
export async function readCollectionResourceRecipientCensusesBatchInTx(
    tx: Tx,
    input: Readonly<{ ownerAccountId: string; rowDbIds: readonly string[] }>,
): Promise<ReadonlyMap<string, CollectionResourceRecipientCensus>> {
    const uniqueRowDbIds = [...new Set(input.rowDbIds)];
    if (uniqueRowDbIds.length === 0) return new Map();

    const factsByRowId = await collectionGrantStorageAdapter.readAccessFactsBatchInTx(tx, uniqueRowDbIds);
    const audienceByRowId = new Map<string, readonly string[]>();
    const accessByRowId = new Map<string, NonNullable<ReturnType<typeof resolveResourceGrantAccessFromFacts>>>();
    const allAccountIds = new Set<string>();

    for (const rowDbId of uniqueRowDbIds) {
        const facts = factsByRowId.get(rowDbId);
        if (!facts) throw new CollectionSharingError('collection_unavailable');
        const access = resolveResourceGrantAccessFromFacts(facts, input.ownerAccountId);
        if (!access || !access.encryptionMode) throw new CollectionSharingError('collection_unavailable');
        accessByRowId.set(rowDbId, access);
        const audience = [...new Set(resolveResourceGrantAudienceFromFacts(facts))]
            .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
        audienceByRowId.set(rowDbId, audience);
        for (const accountId of audience) allAccountIds.add(accountId);
    }

    const envelopesByRowId = new Map<string, Array<{
        rowDbId: string;
        recipientAccountId: string;
        encryptedDataKey: Uint8Array<ArrayBuffer>;
        recipientContentPublicKeyFingerprint: string;
    }>>();
    for (const ids of portableQueryChunks({ values: uniqueRowDbIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.pluginCollectionKeyEnvelope.findMany({
            where: { rowDbId: { in: [...ids] } },
        });
        for (const envelope of rows) {
            const list = envelopesByRowId.get(envelope.rowDbId);
            if (list) list.push(envelope);
            else envelopesByRowId.set(envelope.rowDbId, [envelope]);
        }
    }

    const sortedAccountIds = [...allAccountIds].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
    const readAccounts = (ids: readonly string[]) => tx.account.findMany({
        where: { id: { in: [...ids] } },
        select: RECIPIENT_READINESS_SELECT,
    });
    const accountById = new Map<string, Awaited<ReturnType<typeof readAccounts>>[number]>();
    for (const ids of portableQueryChunks({ values: sortedAccountIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        for (const account of await readAccounts(ids)) accountById.set(account.id, account);
    }

    const eligibleAccountIds = new Set<string>();
    if (pqcWriterActivationEnabled) {
        for (const accountId of sortedAccountIds) eligibleAccountIds.add(accountId);
    } else {
        for (const envelopes of envelopesByRowId.values()) {
            for (const envelope of envelopes) {
                if (envelope.encryptedDataKey[0] === ENCRYPTED_DATA_KEY_OTHER_TAG) {
                    eligibleAccountIds.add(envelope.recipientAccountId);
                }
            }
        }
    }
    const currentRecipients = eligibleAccountIds.size > 0
        ? await readCurrentAccountResourceRecipientsInTx(tx, [...eligibleAccountIds])
        : undefined;

    const results = new Map<string, CollectionResourceRecipientCensus>();
    for (const rowDbId of uniqueRowDbIds) {
        const access = accessByRowId.get(rowDbId)!;
        const audience = audienceByRowId.get(rowDbId)!;
        const envelopes = envelopesByRowId.get(rowDbId) ?? [];
        const accounts = audience.flatMap((id) => {
            const account = accountById.get(id);
            return account ? [account] : [];
        });
        const projectedAccounts = accounts.map((account) => ({
            account,
            readiness: deriveAccountRecipientEnvelopeReadinessFromRow(account),
            currentRecipient: currentRecipients?.get(account.id),
        }));
        const owner = envelopes.find((envelope) => envelope.recipientAccountId === input.ownerAccountId);
        const ownerKey = owner?.encryptedDataKey ?? new Uint8Array();
        const caller = accountById.get(input.ownerAccountId);
        const callerEnvelope = owner;
        const callerKey = caller && callerEnvelope
            ? projectResourceRecipientEnvelope(caller, callerEnvelope, undefined, currentRecipients?.get(input.ownerAccountId))
            : null;
        if (access.encryptionMode === 'e2ee' && !owner && access.level === 'owner') {
            results.set(rowDbId, {
                ownerAccountId: input.ownerAccountId,
                access: access.level,
                encryptionMode: 'e2ee',
                dataEncryptionKey: null,
                callerDataEncryptionKey: null,
                recipients: projectedAccounts.map(({ account, readiness, currentRecipient }) => projectResourceRecipientCensusRow({
                    access,
                    ownerDataEncryptionKey: ownerKey,
                    account,
                    readiness,
                    currentRecipient,
                })),
            });
            continue;
        }
        const projected = projectResourceRecipientCensus({
            access,
            ownerDataEncryptionKey: ownerKey,
            callerDataEncryptionKey: callerKey,
            accounts: projectedAccounts,
            envelopes,
        });
        if (!projected.ok) throw new CollectionSharingError('collection_content_unavailable');
        results.set(rowDbId, {
            ownerAccountId: input.ownerAccountId,
            access: access.level,
            encryptionMode: projected.value.encryptionMode,
            dataEncryptionKey: projected.value.dataEncryptionKey,
            callerDataEncryptionKey: projected.value.callerDataEncryptionKey,
            recipients: projected.value.recipients,
        });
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
function validEnvelopes(envelopes: readonly ResourceRecipientKeyEnvelopeInputV1[]) {
    if (!validateResourceRecipientKeyEnvelopes(envelopes)) throw new CollectionSharingError('collection_invalid_recipient_envelope');
}

/** First E2EE share commits canonical body CAS, owner/recipient wraps and grant together. */
export function setCollectionGrant(actorAccountId: string, input: PluginCollectionSharingSetGrantRequestV1, authentication: SessionAccessAuthentication) {
    return inTx(async tx => {
        const context = await lockMutation(tx, { ...input, actorAccountId }, input.principal);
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
        const previousAudience = await resolveCollectionAudienceInTx(tx, row.id);
        if (promotion) {
            if (resource || promotion.content.t !== 'encrypted' || promotion.content.k !== 'collection'
                || promotion.ownerKeyEnvelope.recipientAccountId !== input.ownerAccountId) throw new CollectionSharingError('collection_invalid_recipient_envelope');
            if (promotion.expectedRevision !== input.expectedRevision) throw new CollectionSharingError('collection_revision_conflict');
            validEnvelopes([promotion.ownerKeyEnvelope, ...promotion.recipientKeyEnvelopes]);
            const owner = await tx.account.findUnique({ where: { id: input.ownerAccountId,
                ...(!pqcWriterActivationEnabled && classicalRecipientEnvelopeWriteFilter()) }, select: RECIPIENT_READINESS_SELECT });
            const currentRecipient = pqcWriterActivationEnabled
                ? (await readCurrentAccountResourceRecipientsInTx(tx, [input.ownerAccountId])).get(input.ownerAccountId) : undefined;
            if (!owner || (pqcWriterActivationEnabled && !currentRecipient)
                || !projectCurrentResourceRecipientEnvelope(owner, { ...promotion.ownerKeyEnvelope,
                    encryptedDataKey: privacyKit.decodeBase64(promotion.ownerKeyEnvelope.encryptedDataKey) }, undefined, currentRecipient)) {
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
            await collectionRecipientEnvelopeStorageAdapter.writeRecipientEnvelopeInTx(tx, row.id, promotion.ownerKeyEnvelope);
        }
        const wraps = promotion?.recipientKeyEnvelopes ?? input.recipientKeyEnvelopes ?? [];
        validEnvelopes(wraps);
        const changed = previous?.accessLevel !== input.accessLevel;
        if (changed) await writeGrant(tx, input, row.id, actorAccountId);
        if (wraps.length) await applyResourceRecipientKeyEnvelopesInTx(tx, { ...collectionRecipientEnvelopeStorageAdapter,
            publishRecipientsChangedInTx: async () => {} }, { resourceId: row.id, recipientKeyEnvelopes: wraps });
        if (changed || promotion || wraps.length) await publishCollectionSharingChangedInTx(tx, row.id, previousAudience);
        return { changed: changed || Boolean(promotion) || wraps.length > 0 };
    });
}

/** Access ends at the next request; old recipient wraps never admit a reader. */
export function revokeCollectionGrant(actorAccountId: string, input: PluginCollectionSharingRevokeGrantRequestV1) {
    return inTx(async tx => {
        const context = await lockMutation(tx, { ...input, actorAccountId });
        requireManage(context);
        const rowDbId = context.row.id;
        const audience = await resolveCollectionAudienceInTx(tx, rowDbId);
        const principal = input.principal;
        const removed = principal.kind === 'account'
            ? await tx.pluginCollectionGrant.deleteMany({ where: { rowDbId, accountId: principal.accountId } })
            : principal.kind === 'team' ? await tx.pluginCollectionGrant.deleteMany({ where: { rowDbId, teamId: principal.teamId } })
                : await tx.pluginCollectionGrant.deleteMany({ where: { rowDbId, teamGroupId: principal.groupId } });
        if (removed.count) await publishCollectionSharingChangedInTx(tx, rowDbId, audience);
        return { changed: removed.count > 0 };
    });
}

export function commitCollectionRecipientKeys(actorAccountId: string, input: PluginCollectionSharingCommitKeysRequestV1) {
    return inTx(async tx => {
        const context = await lockMutation(tx, { ...input, actorAccountId });
        if (context.access.level === 'view') throw new CollectionSharingError('collection_access_forbidden');
        if (context.access.encryptionMode !== 'e2ee') throw new CollectionSharingError('collection_content_mode_mismatch');
        const ownerEnvelope = await tx.pluginCollectionKeyEnvelope.findUnique({ where: { rowDbId_recipientAccountId: {
            rowDbId: context.row.id, recipientAccountId: input.ownerAccountId } } });
        if (!ownerEnvelope) throw new CollectionSharingError('collection_content_unavailable');
        const error = validateResourceRecipientEnvelopeCommit({ ownerDataEncryptionKey: ownerEnvelope.encryptedDataKey,
            expectedDataEncryptionKey: input.expectedDataEncryptionKey, recipientKeyEnvelopes: input.recipientKeyEnvelopes });
        if (error) throw new CollectionSharingError(error === 'data_key_changed' ? 'collection_revision_conflict' : 'collection_invalid_recipient_envelope');
        return applyResourceRecipientKeyEnvelopesInTx(tx, collectionRecipientEnvelopeStorageAdapter,
            { resourceId: context.row.id, recipientKeyEnvelopes: input.recipientKeyEnvelopes });
    });
}
