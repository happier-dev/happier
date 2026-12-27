import type { Prisma } from '@prisma/client';
import { isDeepStrictEqual } from 'node:util';
import * as privacyKit from 'privacy-kit';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import type { VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import { isLegacyEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { DiscussionMessageContentV1StoredSchema, DiscussionTitleV1StoredSchema, readDiscussionAttachmentReferencesV1 } from '@happier-dev/protocol/discussions/content';
import { DiscussionWrappedKeyV1Schema } from '@happier-dev/protocol/discussions/models';
import { StrictSessionStoredMessageContentEnvelopeSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import type { AccountEncryptionMigrateDiscussionsDirectiveV1, DiscussionAccountEncryptionInventoryV1 } from '@happier-dev/protocol/discussions/accountEncryptionMigration';
import type { ReactionFactV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import { RECIPIENT_READINESS_SELECT } from '@/app/session/encryption/sessionDataKeyRecipientProjection';
import { canWriteClassicalRecipientEnvelopeSetInTx, deriveAccountRecipientEnvelopeReadinessFromRow } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { classifyReactionRepresentation, readMessageReactionsForTargetsInTx, readPublicShareGuestReactionsForTargetsInTx } from '@/app/expressions/messageReactions';
import { projectResourceRecipientEnvelope, validateResourceAccountEncryptionMigrationKeysInTx } from '@/app/teams/resourceGrantAccess';
import { readOwnedTaskMigrationKeysInTx } from '@/app/todos/accountEncryptionMigration';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { storageSql } from '@/storage/storageSql';
import { resolveDiscussionAudiencesInTx, resolveDiscussionCommentedItemAccessInTx } from './access';
import { readDiscussionRecipientCensusInTx } from './accessService';
import { markDiscussionAudiencesChangedInTx } from './changes';
import { discussionConversionAttachmentCustody, discussionConversionAttachmentKey, type PreparedDiscussionAttachmentConversions } from './attachmentEncryptionConversion';
import { discussionAttachmentCandidateStorageKey, discussionAttachmentRejectedUploadReuseKey } from './attachmentService';
import { taskRowIdForDiscussion } from './taskDiscussionIdentity';

type ReactionChanges = NonNullable<AccountEncryptionMigrateDiscussionsDirectiveV1['items'][number]['messages'][number]['reactions']>;

// Plain item-wide comments by an encrypted Account already have the intended
// plaintext representation. They never enter that Account's decryption directive.
const plainItemComments = { encryptionMode: 'plain', anchorArtifactId: { not: null } } satisfies Prisma.DiscussionWhereInput;

async function readRows(tx: Tx, accountId: string, options?: {
    exclude?: Prisma.DiscussionWhereInput;
    plaintextReplayItems?: ReadonlySet<string>;
    retainInaccessibleItemComments?: { authentication?: SessionAccessAuthentication };
}) {
    const ownedRows = await tx.discussion.findMany({ where: { ownerAccountId: accountId, NOT: options?.exclude }, orderBy: { id: 'asc' },
        select: { id: true, ownerAccountId: true, encryptionMode: true, dataEncryptionKey: true, artifactWrappedKey: true, anchorArtifactId: true, titleContent: true, grants: { select: { accountId: true, teamId: true, teamGroupId: true } },
            messages: { orderBy: { id: 'asc' }, select: { id: true, content: true,
                attachments: { orderBy: { blobId: 'asc' }, select: { blobId: true, messageId: true, storageKey: true, encryptionMode: true,
                    storedSizeBytes: true, removedByAccountId: true } } } },
            keyEnvelopes: { orderBy: { recipientAccountId: 'asc' }, select: { recipientAccountId: true,
                encryptedDataKey: true, recipientContentPublicKeyFingerprint: true } } } });
    let rows = ownedRows;
    let retainedPlainItemCommentIds: ReadonlySet<string> | undefined;
    if (options?.retainInaccessibleItemComments) {
        const { lostItemRowIds } = await resolveDiscussionCommentedItemAccessInTx(tx, {
            accountId, authentication: options.retainInaccessibleItemComments.authentication,
        }, rows.filter(row => row.encryptionMode === 'plain' && row.anchorArtifactId !== null));
        retainedPlainItemCommentIds = lostItemRowIds;
        rows = rows.filter(row => !lostItemRowIds.has(row.id));
    }
    const replayItems = options?.plaintextReplayItems;
    if (replayItems) rows = rows.filter(row =>
        row.encryptionMode !== 'plain' || row.anchorArtifactId === null || replayItems.has(row.id));
    const messageIds = rows.flatMap(row => row.messages.map(message => message.id));
    const reactionsByTarget = await readMessageReactionsForTargetsInTx(tx, 'discussion_message', messageIds, { failOnMalformed: true });
    const guestReactionsByTarget = await readPublicShareGuestReactionsForTargetsInTx(tx, messageIds, { failOnMalformed: true });
    return { rows, reactionsByTarget, guestReactionsByTarget, retainedPlainItemCommentIds };
}

/** Owner-only inventory includes archived resources and every retained message. */
export async function readDiscussionAccountEncryptionInventoryInTx(tx: Tx, input: Readonly<{
    accountId: string; authentication: SessionAccessAuthentication;
}>): Promise<DiscussionAccountEncryptionInventoryV1> {
    const items: DiscussionAccountEncryptionInventoryV1['items'] = [];
    const { rows, reactionsByTarget, guestReactionsByTarget } = await readRows(tx, input.accountId, {
        exclude: { ...plainItemComments, ownerAccount: { encryptionMode: 'e2ee' } },
        retainInaccessibleItemComments: { authentication: input.authentication },
    });
    const taskKeys = await readOwnedTaskMigrationKeysInTx(tx, input.accountId, rows.flatMap(row => taskRowIdForDiscussion(row.id) ?? []));
    for (const row of rows) {
        const storedMode = row.encryptionMode;
        if (storedMode !== 'plain' && storedMode !== 'e2ee') throw new Error('Discussion content mode unavailable');
        // Declared, because the narrowed text widens to `string` again inside the attachments below.
        const mode: 'plain' | 'e2ee' = storedMode;
        const taskRowId = taskRowIdForDiscussion(row.id);
        const common = { discussionId: row.id, dataEncryptionKey: privacyKit.encodeBase64(row.dataEncryptionKey),
            titleContent: StrictSessionStoredMessageContentEnvelopeSchema.parse(row.titleContent),
            messages: row.messages.map(message => {
                const reactions = reactionsByTarget.get(message.id);
                const guestReactions = guestReactionsByTarget.get(message.id);
                const invalid = (fact: ReactionFactV1) => classifyReactionRepresentation(fact, mode) !== null;
                if (reactions?.some(invalid) || guestReactions?.some(invalid)) {
                    throw new Error('Stored Discussion reaction unavailable');
                }
                return { id: message.id,
                    content: StrictSessionStoredMessageContentEnvelopeSchema.parse(message.content),
                    ...(reactions ? { reactions } : {}),
                    ...(guestReactions ? { guestReactions } : {}),
                    ...removedAttachmentIds(message.attachments),
                    attachments: message.attachments.filter(row => row.removedByAccountId === null).map(attachment => {
                        if (attachment.encryptionMode !== mode) throw new Error('Discussion attachment mode unavailable');
                        return { blobId: attachment.blobId, encryptionMode: mode, storedSizeBytes: Number(attachment.storedSizeBytes) };
                    }) };
            }) };
        if (taskRowId !== null) {
            const taskKey = taskKeys.get(taskRowId);
            if (!taskKey || row.grants.length || row.keyEnvelopes.length
                || !keyMatchesMode(common.dataEncryptionKey, mode, true, 'stored')) throw new Error('Discussion Task key unavailable');
            items.push({ ...common, taskKey });
        } else {
            const census = await readDiscussionRecipientCensusInTx(tx, { actorAccountId: input.accountId,
                discussionId: row.id, authentication: input.authentication });
            if (!census.ok) throw new Error(census.error);
            items.push({ ...common, recipients: census.value, ...(row.anchorArtifactId === null ? {} : { commentedArtifactId: row.anchorArtifactId }),
                // An encrypted Account keeps a record of its own.
                ...(mode === 'plain' && row.grants.length ? { audience: {
                    accountIds: row.grants.flatMap(grant => grant.accountId ?? []),
                    teamIds: row.grants.flatMap(grant => grant.teamId ?? []),
                    groupIds: row.grants.flatMap(grant => grant.teamGroupId ?? []),
                } } : {}) });
        }
    }
    return { items };
}

function removedAttachmentIds(attachments: readonly { blobId: string; removedByAccountId: string | null }[]) {
    const removed = attachments.filter(row => row.removedByAccountId !== null).map(row => row.blobId);
    return removed.length ? { removedAttachmentBlobIds: removed } : {};
}

const UTF8_DECODER = new TextDecoder();

function matchesMode(content: unknown, mode: 'plain' | 'e2ee', title = false): boolean {
    const parsed = StrictSessionStoredMessageContentEnvelopeSchema.safeParse(content);
    if (!parsed.success || parsed.data.t !== (mode === 'plain' ? 'plain' : 'encrypted')) return false;
    return parsed.data.t === 'encrypted' || (title ? DiscussionTitleV1StoredSchema : DiscussionMessageContentV1StoredSchema).safeParse(parsed.data.v).success;
}
function keyMatchesMode(key: string, mode: 'plain' | 'e2ee', taskOwned: boolean, admission: 'stored' | 'write'): boolean {
    if (mode === 'plain') return key === ARTIFACT_PLAIN_DATA_KEY_MARKER;
    try {
        const bytes = privacyKit.decodeBase64(key);
        if (!taskOwned) {
            const tag = readEncryptedDataKeyEnvelopeV1Tag(bytes);
            if (admission === 'stored') return tag !== null;
            return tag === ENCRYPTED_DATA_KEY_OTHER_TAG;
        }
        return DiscussionWrappedKeyV1Schema.safeParse(UTF8_DECODER.decode(bytes)).success;
    }
    catch { return false; }
}

function reactionKey(fact: ReactionFactV1): string {
    return JSON.stringify([fact.actorId, fact.equalityToken]);
}

function reactionCensusMatches(facts: readonly ReactionFactV1[], changes: ReactionChanges, side: 'expected' | 'replacement'): boolean {
    if (facts.length !== changes.length) return false;
    const byKey = new Map(facts.map(fact => [reactionKey(fact), fact]));
    return changes.every(change => {
        const fact = change[side];
        const key = reactionKey(fact);
        return isDeepStrictEqual(byKey.get(key), fact) && byKey.delete(key);
    });
}

function reactionConversionMatches(facts: readonly ReactionFactV1[], changes: ReactionChanges, fromMode: 'plain' | 'e2ee', toMode: 'plain' | 'e2ee'): boolean {
    if (!reactionCensusMatches(facts, changes, 'expected')) return false;
    // Tokens change with the representation. Disjoint keys also let each row be replaced in place.
    const occupiedKeys = new Set(facts.map(reactionKey));
    return changes.every(({ expected, replacement }) => {
        const key = reactionKey(replacement);
        if (replacement.targetKind !== expected.targetKind || replacement.targetId !== expected.targetId
            || replacement.actorId !== expected.actorId || occupiedKeys.has(key)
            || classifyReactionRepresentation(expected, fromMode) !== null || classifyReactionRepresentation(replacement, toMode) !== null) {
            return false;
        }
        occupiedKeys.add(key);
        return true;
    });
}

/** Read-only exact post-state matching; a replay cannot rewrite or republish. */
export async function matchDiscussionAccountEncryptionMigrationPostStateInTx(tx: Tx, input: Readonly<{
    accountId: string; toMode: 'plain' | 'e2ee'; directive?: AccountEncryptionMigrateDiscussionsDirectiveV1;
    preparedAttachments?: PreparedDiscussionAttachmentConversions;
    managedTasks?: ReadonlySet<string>;
}>): Promise<{ status: 'matched' | 'mismatch' }> {
    const items = new Map(input.directive?.items.map(item => [item.discussionId, item]));
    // The committed directive records which item comments conversion admitted.
    // Previously retained plaintext comments are outside its post-state check.
    const { rows, reactionsByTarget, guestReactionsByTarget } = await readRows(tx, input.accountId, {
        plaintextReplayItems: new Set(items.keys()),
    });
    if (items.size !== (input.directive?.items.length ?? 0) || items.size !== rows.length) return { status: 'mismatch' };
    for (const row of rows) {
        const item = items.get(row.id);
        if (!item || row.encryptionMode !== input.toMode || !isDeepStrictEqual(row.titleContent, item.titleContent)
            || privacyKit.encodeBase64(row.dataEncryptionKey) !== item.dataEncryptionKey
            || (row.artifactWrappedKey ? privacyKit.encodeBase64(row.artifactWrappedKey) : undefined) !== item.artifactWrappedKey) return { status: 'mismatch' };
        const taskRowId = taskRowIdForDiscussion(row.id);
        if (taskRowId !== null && (!input.managedTasks?.has(taskRowId) || row.grants.length !== 0 || row.keyEnvelopes.length !== 0
            || item.recipientKeyEnvelopes.length !== 0 || !keyMatchesMode(item.dataEncryptionKey, input.toMode, true, 'stored'))) return { status: 'mismatch' };
        const messages = new Map(item.messages.map(message => [message.id, message]));
        if (messages.size !== item.messages.length || messages.size !== row.messages.length
            || row.messages.some(message => {
                const replacement = messages.get(message.id);
                return !replacement || !isDeepStrictEqual(message.content, replacement.content)
                    || !reactionCensusMatches(reactionsByTarget.get(message.id) ?? [], replacement.reactions ?? [], 'replacement')
                    || !reactionCensusMatches(guestReactionsByTarget.get(message.id) ?? [], replacement.guestReactions ?? [], 'replacement');
            })) return { status: 'mismatch' };
        for (const message of row.messages) {
            const attachments = messages.get(message.id)?.attachments ?? [];
            const currentByBlobId = new Map(message.attachments.filter(row => row.removedByAccountId === null).map(row => [row.blobId, row]));
            if (attachments.length !== currentByBlobId.size || new Set(attachments.map(attachment => attachment.blobId)).size !== attachments.length) return { status: 'mismatch' };
            for (const attachment of attachments) {
                const current = currentByBlobId.get(attachment.blobId);
                const prepared = input.preparedAttachments?.get(discussionConversionAttachmentKey(message.id, attachment.blobId));
                if (!current || current.encryptionMode !== input.toMode || !prepared
                    || current.storageKey !== discussionAttachmentCandidateStorageKey(attachment.blobId, attachment.content.uploadId)
                    || prepared.target.row.storageKey !== current.storageKey || prepared.target.row.storedSizeBytes !== current.storedSizeBytes
                    || prepared.target.contentSha256 !== attachment.content.contentSha256) return { status: 'mismatch' };
            }
        }
        const envelopes = new Map(item.recipientKeyEnvelopes.map(envelope => [envelope.recipientAccountId, envelope]));
        if (envelopes.size !== row.keyEnvelopes.length || row.keyEnvelopes.some(envelope => {
            const expected = envelopes.get(envelope.recipientAccountId);
            return !expected || expected.encryptedDataKey !== privacyKit.encodeBase64(envelope.encryptedDataKey)
                || expected.recipientContentPublicKeyFingerprint !== envelope.recipientContentPublicKeyFingerprint;
        })) return { status: 'mismatch' };
    }
    return { status: 'matched' };
}

/** Conversion participates in the incumbent Account transaction and source fence. */
export async function migrateDiscussionAccountEncryptionInTx(tx: Tx, input: Readonly<{
    accountId: string; fromMode: 'plain' | 'e2ee'; toMode: 'plain' | 'e2ee'; directive?: AccountEncryptionMigrateDiscussionsDirectiveV1;
    preparedAttachments?: PreparedDiscussionAttachmentConversions;
    managedTasks?: ReadonlySet<string>;
    targetRecipient?: VerifiedOtherResourceRecipientV1;
    authentication?: SessionAccessAuthentication;
}>): Promise<
    | { status: 'applied'; retainedPlainItemCommentIds?: ReadonlySet<string> }
    | { status: 'migration_incomplete' }
> {
    const { rows, reactionsByTarget, guestReactionsByTarget, retainedPlainItemCommentIds } = await readRows(tx, input.accountId,
        input.fromMode === 'e2ee' ? { exclude: plainItemComments }
            : { retainInaccessibleItemComments: { authentication: input.authentication } });
    const items = new Map(input.directive?.items.map(item => [item.discussionId, item]));
    if (items.size !== (input.directive?.items.length ?? 0) || items.size !== rows.length) return { status: 'migration_incomplete' };
    const expectedTargetCustody: Array<Readonly<{ storageKey: string; reuseKey: string }>> = [];
    const sourceUploadsByPath = new Map<string, string>();
    const nonTaskRows: typeof rows = [];
    // Validate the entire source and target census before changing any resource.
    for (const row of rows) {
        const item = items.get(row.id);
        const taskRowId = taskRowIdForDiscussion(row.id);
        const taskOwned = taskRowId !== null;
        if (!item || row.encryptionMode !== input.fromMode || !isDeepStrictEqual(row.titleContent, item.expectedTitleContent)
            || privacyKit.encodeBase64(row.dataEncryptionKey) !== item.expectedDataEncryptionKey
            || !keyMatchesMode(item.expectedDataEncryptionKey, input.fromMode, taskOwned, 'stored')
            || !keyMatchesMode(item.dataEncryptionKey, input.toMode, taskOwned, 'write')
            || !matchesMode(row.titleContent, input.fromMode, true) || !matchesMode(item.titleContent, input.toMode, true)
            || item.artifactWrappedKey !== undefined && (input.toMode !== 'e2ee' || row.anchorArtifactId === null)) return { status: 'migration_incomplete' };
        if (taskOwned && (!input.managedTasks?.has(taskRowId) || row.grants.length !== 0 || row.keyEnvelopes.length !== 0
            || item.recipientKeyEnvelopes.length !== 0)) return { status: 'migration_incomplete' };
        const messages = new Map(item.messages.map(message => [message.id, message]));
        if (messages.size !== item.messages.length || messages.size !== row.messages.length
            || row.messages.some(message => {
                const replacement = messages.get(message.id);
                return !replacement || !isDeepStrictEqual(message.content, replacement.expectedContent)
                    || !matchesMode(message.content, input.fromMode) || !matchesMode(replacement.content, input.toMode)
                    || !reactionConversionMatches(reactionsByTarget.get(message.id) ?? [], replacement.reactions ?? [], input.fromMode, input.toMode)
                    || !reactionConversionMatches(guestReactionsByTarget.get(message.id) ?? [], replacement.guestReactions ?? [], input.fromMode, input.toMode);
            })) return { status: 'migration_incomplete' };
        for (const message of row.messages) {
            const replacement = messages.get(message.id)!;
            const attachments = replacement.attachments ?? [];
            const attachmentIds = new Set(attachments.map(attachment => attachment.blobId));
            const sourceByBlobId = new Map(message.attachments.filter(row => row.removedByAccountId === null).map(row => [row.blobId, row]));
            if (attachments.length !== sourceByBlobId.size || attachmentIds.size !== attachments.length) return { status: 'migration_incomplete' };
            const messageAttachmentIds = new Set(message.attachments.map(row => row.blobId));
            const sourceEnvelope = StrictSessionStoredMessageContentEnvelopeSchema.parse(message.content);
            const sourceReferences = sourceEnvelope.t === 'plain'
                ? readDiscussionAttachmentReferencesV1(DiscussionMessageContentV1StoredSchema.parse(sourceEnvelope.v)) : null;
            const targetReferences = replacement.content.t === 'plain'
                ? readDiscussionAttachmentReferencesV1(DiscussionMessageContentV1StoredSchema.parse(replacement.content.v)) : null;
            for (const references of [sourceReferences, targetReferences]) {
                if (references && (new Set(references.map(reference => reference.blobId)).size !== messageAttachmentIds.size
                    || references.some(reference => !messageAttachmentIds.has(reference.blobId)))) return { status: 'migration_incomplete' };
            }
            const targetByBlobId = new Map(targetReferences?.map(reference => [reference.blobId, reference]));
            const sourceReferenceByBlobId = new Map(sourceReferences?.map(reference => [reference.blobId, reference]));
            for (const attachment of attachments) {
                const source = sourceByBlobId.get(attachment.blobId);
                const candidate = input.preparedAttachments?.get(discussionConversionAttachmentKey(message.id, attachment.blobId));
                if (!source || !candidate || source.encryptionMode !== input.fromMode
                    || candidate.source.messageId !== message.id || candidate.source.blobId !== source.blobId
                    || candidate.source.storageKey !== source.storageKey || candidate.source.encryptionMode !== source.encryptionMode
                    || candidate.source.storedSizeBytes !== source.storedSizeBytes || candidate.expectedContentSha256 !== attachment.expectedContentSha256
                    || candidate.target.accountId !== input.accountId || candidate.target.row.messageId !== message.id
                    || candidate.target.row.blobId !== source.blobId || !candidate.target.candidate
                    || candidate.target.row.encryptionMode !== input.toMode || attachment.content.t !== (input.toMode === 'plain' ? 'plain' : 'encrypted')
                    || candidate.target.row.storageKey !== discussionAttachmentCandidateStorageKey(source.blobId, attachment.content.uploadId)
                    || candidate.target.contentSha256 !== attachment.content.contentSha256) return { status: 'migration_incomplete' };
                expectedTargetCustody.push({
                    storageKey: candidate.target.row.storageKey,
                    reuseKey: discussionConversionAttachmentCustody(candidate.target.row),
                });
                sourceUploadsByPath.set(candidate.source.storageKey, discussionAttachmentRejectedUploadReuseKey(source.blobId));
                const targetReference = targetByBlobId.get(source.blobId);
                const sourceReference = sourceReferenceByBlobId.get(source.blobId);
                if (sourceReference && (sourceReference.sha256 !== candidate.expectedContentSha256
                    || sourceReference.sizeBytes !== candidate.sourceSizeBytes)) return { status: 'migration_incomplete' };
                if (targetReference && (targetReference.sizeBytes !== candidate.target.sizeBytes
                    || targetReference.sha256 !== candidate.target.contentSha256)) return { status: 'migration_incomplete' };
            }
        }
        if (!taskOwned) {
            if (input.toMode === 'plain' && item.recipientKeyEnvelopes.length > 0) return { status: 'migration_incomplete' };
            nonTaskRows.push(row);
        }
    }
    const audiences = await resolveDiscussionAudiencesInTx(tx, rows.map(row => row.id));
    if (input.toMode === 'e2ee' && nonTaskRows.length > 0) {
        const { targetRecipient, authentication } = input;
        if (!targetRecipient || !authentication) return { status: 'migration_incomplete' };
        for (const row of nonTaskRows) {
            const item = items.get(row.id)!;
            const census = await readDiscussionRecipientCensusInTx(tx, { actorAccountId: input.accountId,
                discussionId: row.id, authentication });
            if (!census.ok || !await validateResourceAccountEncryptionMigrationKeysInTx(tx, {
                ownerAccountId: input.accountId, toMode: input.toMode, targetRecipient, recipients: census.value.recipients,
                recipientKeyEnvelopes: [{ recipientAccountId: input.accountId, encryptedDataKey: item.dataEncryptionKey,
                    recipientContentPublicKeyFingerprint: targetRecipient.bindingFingerprint }, ...item.recipientKeyEnvelopes],
            })) return { status: 'migration_incomplete' };
        }
    } else if (nonTaskRows.length > 0) {
        const uniqueOtherRecipientIds = new Set<string>();
        for (const row of nonTaskRows) {
            for (const accountId of audiences.get(row.id) ?? []) {
                if (accountId !== input.accountId) uniqueOtherRecipientIds.add(accountId);
            }
        }
        const readRecipientChunk = (ids: readonly string[]) =>
            tx.account.findMany({ where: { id: { in: [...ids] } }, select: RECIPIENT_READINESS_SELECT });
        type RecipientReadinessAccount = Awaited<ReturnType<typeof readRecipientChunk>>[number];
        const byAccountId = new Map<string, RecipientReadinessAccount>();
        const readinessByAccountId = new Map<string, ReturnType<typeof deriveAccountRecipientEnvelopeReadinessFromRow>>();
        if (uniqueOtherRecipientIds.size > 0) {
            for (const ids of portableQueryChunks({ values: [...uniqueOtherRecipientIds], bindingsPerValue: 1 })) {
                const accounts = await readRecipientChunk(ids);
                for (const account of accounts) {
                    byAccountId.set(account.id, account);
                    readinessByAccountId.set(account.id, deriveAccountRecipientEnvelopeReadinessFromRow(account));
                }
            }
        }
        const allEnvelopeRecipientIds = new Set<string>();
        for (const row of nonTaskRows) {
            const item = items.get(row.id)!;
            const audience = audiences.get(row.id) ?? [];
            const audienceSet = new Set(audience);
            if (input.toMode === 'e2ee') {
                let readyRecipientCount = 0;
                for (const accountId of audienceSet) {
                    if (accountId !== input.accountId && readinessByAccountId.get(accountId)?.status === 'available') {
                        readyRecipientCount += 1;
                    }
                }
                if (readyRecipientCount !== item.recipientKeyEnvelopes.length) return { status: 'migration_incomplete' };
            }
            const recipientIds = new Set<string>();
            for (const envelope of item.recipientKeyEnvelopes) {
                const account = byAccountId.get(envelope.recipientAccountId);
                const encryptedDataKey = privacyKit.decodeBase64(envelope.encryptedDataKey);
                if (!isLegacyEncryptedDataKeyEnvelopeV1(encryptedDataKey) || recipientIds.has(envelope.recipientAccountId) || envelope.recipientAccountId === input.accountId
                    || !audienceSet.has(envelope.recipientAccountId) || !account
                    || !projectResourceRecipientEnvelope(account, { ...envelope, encryptedDataKey })) return { status: 'migration_incomplete' };
                recipientIds.add(envelope.recipientAccountId);
                allEnvelopeRecipientIds.add(envelope.recipientAccountId);
            }
        }
        if (allEnvelopeRecipientIds.size > 0 && !await canWriteClassicalRecipientEnvelopeSetInTx(tx, allEnvelopeRecipientIds)) {
            return { status: 'migration_incomplete' };
        }
    }
    const existingUploadReuseKeyByPath = new Map<string, string | null>();
    if (expectedTargetCustody.length > 0 || sourceUploadsByPath.size > 0) {
        const pathsToLookup = [...new Set([
            ...expectedTargetCustody.map(entry => entry.storageKey),
            ...sourceUploadsByPath.keys(),
        ])];
        for (const paths of portableQueryChunks({ values: pathsToLookup, bindingsPerValue: 1, fixedBindings: 1 })) {
            const uploaded = await tx.uploadedFile.findMany({
                where: { accountId: input.accountId, path: { in: [...paths] } },
                select: { path: true, reuseKey: true },
            });
            for (const row of uploaded) existingUploadReuseKeyByPath.set(row.path, row.reuseKey);
        }
        for (const entry of expectedTargetCustody) {
            if (existingUploadReuseKeyByPath.get(entry.storageKey) !== entry.reuseKey) return { status: 'migration_incomplete' };
        }
    }
    const targetCustodyToConsume: Array<Readonly<{ path: string; reuseKey: string }>> = [];
    const nonTaskEnvelopeDiscussionIds: string[] = [];
    const replacementKeyEnvelopes: Prisma.DiscussionKeyEnvelopeCreateManyInput[] = [];
    const discussionUpdates: Array<Readonly<{ id: string; dataEncryptionKey: Uint8Array<ArrayBuffer>;
        titleContent: Prisma.InputJsonValue; artifactWrappedKey: Uint8Array<ArrayBuffer> | null }>> = [];
    const messageUpdates: Array<Readonly<{ id: string; content: Prisma.InputJsonValue }>> = [];
    const reactionUpdates: ReactionChanges = [];
    const guestReactionUpdates: ReactionChanges = [];
    const attachmentUpdates: Array<Readonly<{
        blobId: string;
        messageId: string;
        sourceStorageKey: string;
        sourceStoredSizeBytes: bigint;
        targetStorageKey: string;
        targetStoredSizeBytes: bigint;
    }>> = [];
    for (const row of rows) {
        const item = items.get(row.id)!;
        discussionUpdates.push({
            id: row.id,
            dataEncryptionKey: privacyKit.decodeBase64(item.dataEncryptionKey),
            titleContent: item.titleContent as Prisma.InputJsonValue,
            artifactWrappedKey: item.artifactWrappedKey ? privacyKit.decodeBase64(item.artifactWrappedKey) : null,
        });
        for (const message of item.messages) {
            messageUpdates.push({ id: message.id, content: message.content as Prisma.InputJsonValue });
            for (const change of message.reactions ?? []) reactionUpdates.push(change);
            for (const change of message.guestReactions ?? []) guestReactionUpdates.push(change);
            for (const attachment of message.attachments ?? []) {
                const prepared = input.preparedAttachments!.get(discussionConversionAttachmentKey(message.id, attachment.blobId))!;
                attachmentUpdates.push({
                    blobId: attachment.blobId,
                    messageId: message.id,
                    sourceStorageKey: prepared.source.storageKey,
                    sourceStoredSizeBytes: prepared.source.storedSizeBytes,
                    targetStorageKey: prepared.target.row.storageKey,
                    targetStoredSizeBytes: prepared.target.row.storedSizeBytes,
                });
                targetCustodyToConsume.push({
                    path: prepared.target.row.storageKey,
                    reuseKey: discussionConversionAttachmentCustody(prepared.target.row),
                });
            }
        }
        if (taskRowIdForDiscussion(row.id) === null) {
            nonTaskEnvelopeDiscussionIds.push(row.id);
            for (const envelope of item.recipientKeyEnvelopes) {
                replacementKeyEnvelopes.push({
                    discussionId: row.id,
                    ...envelope,
                    encryptedDataKey: privacyKit.decodeBase64(envelope.encryptedDataKey),
                });
            }
        }
    }

    const rawTx = tx as Partial<Pick<Tx, '$executeRaw'>>;
    const canExecuteRaw = typeof rawTx.$executeRaw === 'function';
    const provider = canExecuteRaw ? getDbProviderFromEnv(process.env, 'postgres') : 'postgres';
    const sqlCtx = canExecuteRaw ? storageSql() : null;
    const jsonExpr = (value: unknown) => {
        const { sql } = sqlCtx!;
        const serialized = JSON.stringify(value);
        if (provider === 'postgres') return sql.sql`CAST(${serialized} AS jsonb)`;
        if (provider === 'mysql') return sql.sql`CAST(${serialized} AS JSON)`;
        return sql.sql`${serialized}`;
    };
    const now = new Date();

    if (discussionUpdates.length > 1 && canExecuteRaw) {
        const { sql, identifier } = sqlCtx!;
        const table = identifier('Discussion');
        const idCol = identifier('id');
        const modeCol = identifier('encryptionMode');
        const dekCol = identifier('dataEncryptionKey');
        const titleCol = identifier('titleContent');
        const wrapCol = identifier('artifactWrappedKey');
        const updatedAtCol = identifier('updatedAt');
        for (const chunk of portableQueryChunks({ values: discussionUpdates, bindingsPerValue: 7, fixedBindings: 2 })) {
            const dekCases = sql.join(chunk.map((entry) => sql.sql`WHEN ${entry.id} THEN ${entry.dataEncryptionKey}`), ' ');
            const titleCases = sql.join(chunk.map((entry) => sql.sql`WHEN ${entry.id} THEN ${jsonExpr(entry.titleContent)}`), ' ');
            // The old value was sealed for the thread's old key, so a thread without a new one keeps none. NULLIF gives the NULL the column's type.
            const wrapped = chunk.filter((entry) => entry.artifactWrappedKey !== null);
            const wrapValue = wrapped.length === 0 ? sql.sql`NULL` : sql.sql`CASE ${idCol} ${sql.join(wrapped.map((entry) =>
                sql.sql`WHEN ${entry.id} THEN ${entry.artifactWrappedKey}`), ' ')} ELSE NULLIF(${wrapCol}, ${wrapCol}) END`;
            const idList = sql.join(chunk.map((entry) => sql.sql`${entry.id}`));
            await rawTx.$executeRaw!(sql.sql`
                UPDATE ${table}
                SET ${modeCol} = ${input.toMode},
                    ${dekCol} = CASE ${idCol} ${dekCases} ELSE ${dekCol} END,
                    ${titleCol} = CASE ${idCol} ${titleCases} ELSE ${titleCol} END,
                    ${wrapCol} = ${wrapValue},
                    ${updatedAtCol} = ${now}
                WHERE ${idCol} IN (${idList})
            `);
        }
    } else {
        for (const entry of discussionUpdates) {
            await tx.discussion.update({
                where: { id: entry.id },
                data: { encryptionMode: input.toMode, dataEncryptionKey: entry.dataEncryptionKey, titleContent: entry.titleContent, artifactWrappedKey: entry.artifactWrappedKey },
                select: { id: true },
            });
        }
    }

    if (messageUpdates.length > 1 && canExecuteRaw) {
        const { sql, identifier } = sqlCtx!;
        const table = identifier('DiscussionMessage');
        const idCol = identifier('id');
        const contentCol = identifier('content');
        for (const chunk of portableQueryChunks({ values: messageUpdates, bindingsPerValue: 3, fixedBindings: 0 })) {
            const contentCases = sql.join(chunk.map((entry) => sql.sql`WHEN ${entry.id} THEN ${jsonExpr(entry.content)}`), ' ');
            const idList = sql.join(chunk.map((entry) => sql.sql`${entry.id}`));
            await rawTx.$executeRaw!(sql.sql`
                UPDATE ${table}
                SET ${contentCol} = CASE ${idCol} ${contentCases} ELSE ${contentCol} END
                WHERE ${idCol} IN (${idList})
            `);
        }
    } else {
        for (const entry of messageUpdates) {
            await tx.discussionMessage.update({ where: { id: entry.id }, data: { content: entry.content }, select: { id: true } });
        }
    }

    async function rewriteReactionBatches(tableName: 'MessageReaction' | 'PublicShareGuestReaction', changes: ReactionChanges): Promise<boolean> {
        const { sql, identifier } = sqlCtx!;
        const table = identifier(tableName);
        const targetIdCol = identifier('targetId');
        const accountReactions = tableName === 'MessageReaction';
        const actorIdCol = identifier(accountReactions ? 'actorId' : 'guestGrantId');
        const tokenCol = identifier('equalityToken');
        const payloadCol = identifier('encryptedPayload');
        // Two CASE columns use 4 bindings/row each; the old key predicate uses 3.
        for (const chunk of portableQueryChunks({ values: changes, bindingsPerValue: 11, fixedBindings: accountReactions ? 1 : 0 })) {
            const keys = chunk.map(({ expected }) => sql.sql`(${targetIdCol} = ${expected.targetId}
                AND ${actorIdCol} = ${expected.actorId} AND ${tokenCol} = ${expected.equalityToken})`);
            const tokens = sql.join(chunk.map(({ replacement }, index) => sql.sql`WHEN ${keys[index]!} THEN ${replacement.equalityToken}`), ' ');
            const payloads = sql.join(chunk.map(({ replacement }, index) => sql.sql`WHEN ${keys[index]!} THEN ${jsonExpr(replacement.encryptedPayload)}`), ' ');
            const targets = sql.join(keys, ' OR ');
            const where = accountReactions ? sql.sql`${identifier('targetKind')} = ${'discussion_message'} AND (${targets})` : targets;
            // MySQL evaluates SET in order. Match the payload against the old token before replacing it.
            const updatedCount = await tx.$executeRaw(sql.sql`
                UPDATE ${table}
                SET ${payloadCol} = CASE ${payloads} ELSE ${payloadCol} END,
                    ${tokenCol} = CASE ${tokens} ELSE ${tokenCol} END
                WHERE ${where}
            `);
            if (Number(updatedCount) !== chunk.length) return false;
        }
        return true;
    }

    if (reactionUpdates.length > 1 && canExecuteRaw) {
        if (!await rewriteReactionBatches('MessageReaction', reactionUpdates)) return { status: 'migration_incomplete' };
    } else {
        for (const { expected, replacement } of reactionUpdates) {
            const migrated = await tx.messageReaction.updateMany({
                where: {
                    targetKind: expected.targetKind,
                    targetId: expected.targetId,
                    actorId: expected.actorId,
                    equalityToken: expected.equalityToken,
                },
                data: {
                    equalityToken: replacement.equalityToken,
                    encryptedPayload: replacement.encryptedPayload,
                },
            });
            if (migrated.count !== 1) return { status: 'migration_incomplete' };
        }
    }
    if (guestReactionUpdates.length > 0 && !await rewriteReactionBatches('PublicShareGuestReaction', guestReactionUpdates)) {
        return { status: 'migration_incomplete' };
    }

    if (attachmentUpdates.length > 1 && canExecuteRaw) {
        const { sql, identifier } = sqlCtx!;
        const table = identifier('DiscussionAttachment');
        const blobIdCol = identifier('blobId');
        const messageIdCol = identifier('messageId');
        const storageKeyCol = identifier('storageKey');
        const modeCol = identifier('encryptionMode');
        const sizeCol = identifier('storedSizeBytes');
        // 2 CASE cols (2 binds/row each) + 4 WHERE binds/row = 8 binds/row; 2 fixed binds (toMode, fromMode).
        for (const chunk of portableQueryChunks({ values: attachmentUpdates, bindingsPerValue: 8, fixedBindings: 2 })) {
            const keyCases = sql.join(chunk.map((entry) => sql.sql`WHEN ${entry.blobId} THEN ${entry.targetStorageKey}`), ' ');
            const sizeCases = sql.join(chunk.map((entry) => sql.sql`WHEN ${entry.blobId} THEN ${entry.targetStoredSizeBytes}`), ' ');
            const predicates = sql.join(
                chunk.map((entry) => sql.sql`(${blobIdCol} = ${entry.blobId} AND ${messageIdCol} = ${entry.messageId} AND ${storageKeyCol} = ${entry.sourceStorageKey} AND ${sizeCol} = ${entry.sourceStoredSizeBytes})`),
                ' OR ',
            );
            const updatedCount = await rawTx.$executeRaw!(sql.sql`
                UPDATE ${table}
                SET ${storageKeyCol} = CASE ${blobIdCol} ${keyCases} ELSE ${storageKeyCol} END,
                    ${modeCol} = ${input.toMode},
                    ${sizeCol} = CASE ${blobIdCol} ${sizeCases} ELSE ${sizeCol} END
                WHERE ${modeCol} = ${input.fromMode}
                    AND (${predicates})
            `);
            if (Number(updatedCount) !== chunk.length) throw new Error('Discussion attachment migration source changed');
        }
    } else {
        for (const entry of attachmentUpdates) {
            const migrated = await tx.discussionAttachment.updateMany({
                where: {
                    blobId: entry.blobId,
                    messageId: entry.messageId,
                    storageKey: entry.sourceStorageKey,
                    encryptionMode: input.fromMode,
                    storedSizeBytes: entry.sourceStoredSizeBytes,
                },
                data: {
                    storageKey: entry.targetStorageKey,
                    encryptionMode: input.toMode,
                    storedSizeBytes: entry.targetStoredSizeBytes,
                },
            });
            if (migrated.count !== 1) throw new Error('Discussion attachment migration source changed');
        }
    }

    if (sourceUploadsByPath.size > 0) {
        const missingSourceUploads: Array<Readonly<{ accountId: string; path: string; reuseKey: string }>> = [];
        const sourceUploadsToUpdate: Array<Readonly<{ path: string; reuseKey: string }>> = [];
        for (const [path, reuseKey] of sourceUploadsByPath) {
            if (!existingUploadReuseKeyByPath.has(path)) {
                missingSourceUploads.push({ accountId: input.accountId, path, reuseKey });
            } else if (existingUploadReuseKeyByPath.get(path) !== reuseKey) {
                sourceUploadsToUpdate.push({ path, reuseKey });
            }
        }
        if (sourceUploadsToUpdate.length > 1 && canExecuteRaw) {
            const { sql, identifier } = sqlCtx!;
            const table = identifier('UploadedFile');
            const accountIdCol = identifier('accountId');
            const pathCol = identifier('path');
            const reuseKeyCol = identifier('reuseKey');
            const updatedAtCol = identifier('updatedAt');
            for (const chunk of portableQueryChunks({ values: sourceUploadsToUpdate, bindingsPerValue: 3, fixedBindings: 2 })) {
                const cases = sql.join(chunk.map((entry) => sql.sql`WHEN ${entry.path} THEN ${entry.reuseKey}`), ' ');
                const pathList = sql.join(chunk.map((entry) => sql.sql`${entry.path}`));
                await rawTx.$executeRaw!(sql.sql`
                    UPDATE ${table}
                    SET ${reuseKeyCol} = CASE ${pathCol} ${cases} ELSE ${reuseKeyCol} END,
                        ${updatedAtCol} = ${now}
                    WHERE ${accountIdCol} = ${input.accountId}
                        AND ${pathCol} IN (${pathList})
                `);
            }
        } else {
            for (const { path, reuseKey } of sourceUploadsToUpdate) {
                await tx.uploadedFile.update({
                    where: { accountId_path: { accountId: input.accountId, path } },
                    data: { reuseKey },
                    select: { id: true },
                });
            }
        }
        for (const chunk of portableQueryChunks({ values: missingSourceUploads, bindingsPerValue: 3 })) {
            await tx.uploadedFile.createMany({ data: [...chunk] });
        }
    }
    for (const ids of portableQueryChunks({ values: nonTaskEnvelopeDiscussionIds, bindingsPerValue: 1 })) {
        await tx.discussionKeyEnvelope.deleteMany({ where: { discussionId: { in: [...ids] } } });
    }
    for (const chunk of portableQueryChunks({ values: replacementKeyEnvelopes, bindingsPerValue: 5 })) {
        await tx.discussionKeyEnvelope.createMany({ data: [...chunk] });
    }
    await markDiscussionAudiencesChangedInTx(tx, audiences, true);
    if (targetCustodyToConsume.length > 0) {
        const uniquePaths = new Set(targetCustodyToConsume.map(entry => entry.path));
        if (uniquePaths.size !== targetCustodyToConsume.length) throw new Error('Discussion attachment migration source changed');
        for (const chunk of portableQueryChunks({ values: targetCustodyToConsume, bindingsPerValue: 3, fixedBindings: 1 })) {
            const consumed = await tx.uploadedFile.deleteMany({
                where: {
                    accountId: input.accountId,
                    path: { in: chunk.map(entry => entry.path) },
                    OR: chunk.map(entry => ({ path: entry.path, reuseKey: entry.reuseKey })),
                },
            });
            if (consumed.count !== chunk.length) throw new Error('Discussion attachment migration source changed');
        }
    }
    return retainedPlainItemCommentIds?.size
        ? { status: 'applied', retainedPlainItemCommentIds }
        : { status: 'applied' };
}
