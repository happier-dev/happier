import { DiscussionAccountEncryptionInventoryV1Schema, AccountEncryptionMigrateDiscussionsDirectiveV1Schema,
    type DiscussionAccountEncryptionInventoryV1, type AccountEncryptionMigrateDiscussionsDirectiveV1 } from '@happier-dev/protocol/discussions/accountEncryptionMigration';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import { openDiscussionTaskWrappedKeyV1, sealDiscussionArtifactWrappedKeyV1, sealDiscussionTaskWrappedKeyV1 } from '@happier-dev/protocol/discussions/taskKeys';
import { DiscussionTitleV1Schema } from '@happier-dev/protocol/discussions/content';
import { readDiscussionTitleV1 } from '@happier-dev/protocol/discussions/sealedIdentityV1';
import { emptyItemSharesV1, HOME_READABLE_ITEM_RECIPIENTS_V1, setItemShareAudiencesV1, type ItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { createResourceRecipientVerificationPassV1, AccountRecipientKeyUnavailableError, sealResourceRecipientKeyEnvelopesV1, type VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { openSessionStoredContent, sealSessionStoredContent } from '@happier-dev/sync-client';
import { createResourceDataKey, openResourceDataKey } from '@/sync/encryption/resourceDataKey';
import { createUiTaskResourceCrypto } from '@/sync/encryption/taskResourceCrypto';
import { resourceStoredContentContext } from '@/sync/encryption/resourceStoredContent';
import { openMessageReaction, sealMessageReaction } from '@/sync/encryption/messageReactionContent';
import type { ResourceRecipientCensusRowV1 } from '@happier-dev/protocol/teams';
import type { ReactionFactV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import type { Encryption } from '@/sync/encryption/encryption';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { accountEncryptionMigrationResponseError } from '@/sync/api/account/apiAccountEncryptionMigrate';
import type { ServerFetch } from '@/sync/http/client';
import { assertAccountEncryptionMigrationScopeCurrent, type AccountEncryptionMigrationScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { DiscussionMessageContentV1StoredSchema, readDiscussionAttachmentReferencesV1 } from '@happier-dev/protocol/discussions/content';
import { BinaryBlobAccountEncryptionStageV1Schema, type BinaryBlobAccountEncryptionStageV1, type BinaryBlobStoredContentV1 } from '@happier-dev/protocol/storage/binaryBlobV1';
import { createBinaryContentEncryption, hashBinaryContent, openBinaryContent, sealBinaryContent } from '@/sync/encryption/binaryContent';
import { decodeBase64 } from '@/encryption/base64';
import type { DiscussionAttachmentReadResponseV1 } from '@happier-dev/protocol/discussions/attachments';
import { AccountEncryptionMigrationItemReadError } from './accountEncryptionMigrationItemReadError';
import type { TaskDiscussionMigrationDataKeys } from './buildAccountEncryptionTodosDirective';

export type DiscussionMigrationAttachmentTransport = Readonly<{
    readAttachment?: (discussionId: string, messageId: string, blobId: string) => Promise<DiscussionAttachmentReadResponseV1>;
    stageAttachment?: (discussionId: string, messageId: string, blobId: string, content: BinaryBlobStoredContentV1) => Promise<BinaryBlobAccountEncryptionStageV1>;
}>;

export async function fetchAccountEncryptionMigrationDiscussionInventory(input: Readonly<{
    request: ServerFetch; token: string; scope: AccountEncryptionMigrationScope;
}>): Promise<DiscussionAccountEncryptionInventoryV1> {
    assertAccountEncryptionMigrationScopeCurrent(input.scope);
    const response = await input.request('/v1/account/encryption/migrate/discussions/inventory', {
        method: 'GET', headers: { Authorization: `Bearer ${input.token}` },
    });
    assertAccountEncryptionMigrationScopeCurrent(input.scope);
    if (!response.ok) {
        throw accountEncryptionMigrationResponseError(
            response.status, await response.json().catch(() => null), response.headers.get('x-request-id') ?? undefined,
        );
    }
    const inventory = DiscussionAccountEncryptionInventoryV1Schema.parse(await response.json());
    assertAccountEncryptionMigrationScopeCurrent(input.scope);
    if (inventory.items.some(item => 'recipients' in item && item.recipients.ownerAccountId !== input.scope.scope.accountId)) {
        throw new Error('Account Discussion migration authority changed');
    }
    return inventory;
}

/** The first record of a Plain Account's shared Discussions, as they are shared now. Undefined when it shares none. */
export function readDiscussionSharesOfInventory(inventory: DiscussionAccountEncryptionInventoryV1 | undefined): ItemSharesV1 | undefined {
    const changes = inventory?.items.flatMap(item => 'audience' in item && item.audience ? [{ id: item.discussionId, audience: item.audience }] : []) ?? [];
    return changes.length ? setItemShareAudiencesV1(emptyItemSharesV1('discussion'), changes) : undefined;
}

/** Resource DEKs, shared recipient preparation and the explicit content codec remain authoritative. */
export async function buildAccountEncryptionDiscussionsDirective(input: Readonly<{
    inventory: DiscussionAccountEncryptionInventoryV1; fromMode: 'plain' | 'e2ee'; toMode: 'plain' | 'e2ee';
    sourceEncryption: Encryption | null; scope: AccountEncryptionMigrationScope;
    taskDataKeys?: ReadonlyMap<string, TaskDiscussionMigrationDataKeys>;
    /** The new keys of the Account's own Artifacts. A comment on somebody else's Artifact has none here. */
    artifactDataKeys?: ReadonlyMap<string, Uint8Array>;
    reportSharedRecipients?: (recipients: readonly ResourceRecipientCensusRowV1[]) => void;
    targetAccountRecipient?: VerifiedOtherResourceRecipientV1;
}> & DiscussionMigrationAttachmentTransport): Promise<AccountEncryptionMigrateDiscussionsDirectiveV1> {
    const items: AccountEncryptionMigrateDiscussionsDirectiveV1['items'] = [];
    const taskCrypto = createUiTaskResourceCrypto(null);
    const verifyRecipient = createResourceRecipientVerificationPassV1();
    for (const row of input.inventory.items) {
        assertAccountEncryptionMigrationScopeCurrent(input.scope);
        const recipients = 'recipients' in row ? row.recipients : null;
        const taskKeys = 'taskKey' in row ? input.taskDataKeys?.get(row.taskKey) : undefined;
        if (recipients ? recipients.ownerAccountId !== input.scope.scope.accountId || recipients.discussionId !== row.discussionId
            || recipients.encryptionMode !== input.fromMode : !taskKeys) throw new Error('Discussion migration source authority changed');
        // The thread of a Task is found and deleted with its Task.
        let title: string | undefined;
        const cannotOpen = (cause?: unknown) =>
            new AccountEncryptionMigrationItemReadError(taskKeys ? { kind: 'task' } : { kind: 'discussion', title }, cause);
        const sourceKey = await openResourceDataKey({ mode: input.fromMode,
            dataEncryptionKey: input.fromMode === 'plain' && row.dataEncryptionKey === ARTIFACT_PLAIN_DATA_KEY_MARKER ? null : row.dataEncryptionKey,
            decryptDataEncryptionKey: async value => taskKeys
                ? taskKeys.source && openDiscussionTaskWrappedKeyV1(new TextDecoder().decode(decodeBase64(value)), taskKeys.source, taskCrypto.open)
                : input.sourceEncryption?.decryptEncryptionKey(value, { ...input.scope.scope, workClass: 'interactive', dataKeyPurpose: 'discussion' }) ?? null });
        const currentRecipient = input.targetAccountRecipient;
        const useCurrentRecipient = input.toMode === 'e2ee' && !taskKeys;
        if (useCurrentRecipient && currentRecipient?.recipientAccountId !== input.scope.scope.accountId) {
            throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
        }
        const targetKey = useCurrentRecipient && currentRecipient ? await createResourceDataKey({ mode: 'e2ee',
            sealToAccount: { purpose: 'discussion', recipient: { kind: 'other', recipient: currentRecipient } },
        }) : await createResourceDataKey({ mode: input.toMode,
            encryptDataEncryptionKey: taskKeys
                ? async value => taskKeys.target && new TextEncoder().encode(await sealDiscussionTaskWrappedKeyV1(value, taskKeys.target, taskCrypto.seal))
                : undefined });
        const source = resourceStoredContentContext(sourceKey);
        const target = resourceStoredContentContext(targetKey);
        if (!source && (taskKeys || input.sourceEncryption)) throw cannotOpen();
        if (!source || !target || !targetKey) throw new Error('Discussion migration key unavailable');
        const convertTitle = async () => {
            const opened = await openSessionStoredContent(source, row.titleContent);
            const stored = opened.status === 'ready' ? readDiscussionTitleV1(opened.value, row.discussionId) : null;
            if (!stored) throw cannotOpen();
            title = stored.title;
            // Only an encrypted title names its Discussion. The thread of a Task belongs to the Task's key instead.
            const sealed = await sealSessionStoredContent(target, StrictJsonValueSchema.parse(DiscussionTitleV1Schema.parse({ v: 1, title: stored.title,
                ...(targetKey.mode === 'e2ee' && !taskKeys ? { discussionId: row.discussionId } : {}) })));
            if (sealed.status !== 'ready') throw new Error('Discussion migration target key unavailable');
            return sealed.content;
        };
        const titleContent = await convertTitle();
        const messages = [];
        for (const message of row.messages) {
            const convertReactions = async (facts: readonly ReactionFactV1[] | undefined) => {
                if (!facts?.length) return undefined;
                const changes = [];
                for (const expected of facts) {
                    if (expected.targetKind !== 'discussion_message' || expected.targetId !== message.id) {
                        throw new Error('Discussion migration reaction target changed');
                    }
                    const reaction = await openMessageReaction(expected, sourceKey);
                    if (!reaction) throw cannotOpen();
                    const sealed = await sealMessageReaction(expected, reaction, targetKey);
                    if (!sealed) throw new Error('Discussion migration reaction target key unavailable');
                    changes.push({ expected, replacement: { ...expected, ...sealed } });
                }
                return changes;
            };
            const reactions = await convertReactions(message.reactions);
            const guestReactions = await convertReactions(message.guestReactions);
            const opened = await openSessionStoredContent(source, message.content);
            const parsed = opened.status === 'ready' ? DiscussionMessageContentV1StoredSchema.safeParse(opened.value) : null;
            if (!parsed?.success) throw cannotOpen(parsed?.error);
            const content = parsed.data;
            const references = readDiscussionAttachmentReferencesV1(content);
            const byBlobId = new Map(references.map(reference => [reference.blobId, reference]));
            const bindings = message.attachments ?? [];
            const expectedIds = [...bindings.map(binding => binding.blobId), ...(message.removedAttachmentBlobIds ?? [])];
            if (references.some(reference => {
                const canonical = byBlobId.get(reference.blobId)!;
                return reference.sizeBytes !== canonical.sizeBytes || reference.sha256 !== canonical.sha256 || reference.mime !== canonical.mime;
            }) || byBlobId.size !== expectedIds.length || new Set(expectedIds).size !== expectedIds.length
                || expectedIds.some(id => !byBlobId.has(id)) || bindings.some(binding => binding.encryptionMode !== input.fromMode)) {
                throw new Error('Discussion migration attachment census changed');
            }
            const attachments = [];
            // Open and stage one leaf at a time; folder directories have no physical bytes.
            for (const binding of bindings) {
                assertAccountEncryptionMigrationScopeCurrent(input.scope);
                if (!input.readAttachment || !input.stageAttachment) throw new Error('Discussion migration attachment transport unavailable');
                const stored = await input.readAttachment(row.discussionId, message.id, binding.blobId);
                assertAccountEncryptionMigrationScopeCurrent(input.scope);
                if (stored.blobId !== binding.blobId || !('content' in stored)) throw new Error('Discussion migration attachment identity changed');
                const bytes = await openBinaryContent({ reference: byBlobId.get(binding.blobId)!, content: stored.content,
                    mode: input.fromMode, encryption: sourceKey?.mode === 'e2ee' ? createBinaryContentEncryption(sourceKey.dataKey) : null })
                    .catch((cause: unknown) => { throw cannotOpen(cause); });
                const expectedContentSha256 = hashBinaryContent(decodeBase64(stored.content.t === 'plain' ? stored.content.v : stored.content.c));
                const targetContent = await sealBinaryContent(bytes, input.toMode,
                    targetKey.mode === 'e2ee' ? createBinaryContentEncryption(targetKey.dataKey) : null);
                assertAccountEncryptionMigrationScopeCurrent(input.scope);
                const staged = BinaryBlobAccountEncryptionStageV1Schema.parse(await input.stageAttachment(row.discussionId, message.id, binding.blobId, targetContent));
                assertAccountEncryptionMigrationScopeCurrent(input.scope);
                if (staged.t !== targetContent.t || staged.contentSha256 !== hashBinaryContent(decodeBase64(
                    targetContent.t === 'plain' ? targetContent.v : targetContent.c))) throw new Error('Discussion migration attachment upload integrity changed');
                attachments.push({ blobId: binding.blobId, expectedContentSha256, content: staged });
            }
            const sealed = await sealSessionStoredContent(target, StrictJsonValueSchema.parse(content));
            if (sealed.status !== 'ready') throw new Error('Discussion migration target key unavailable');
            messages.push({ id: message.id, expectedContent: message.content, content: sealed.content, attachments,
                ...(reactions ? { reactions } : {}), ...(guestReactions ? { guestReactions } : {}) });
        }
        const sharedRecipients = recipients?.recipients.filter(recipient => recipient.recipientAccountId !== recipients.ownerAccountId) ?? [];
        const recipientKeyEnvelopes = targetKey.mode === 'e2ee' && recipients ? await sealResourceRecipientKeyEnvelopesV1({
            verifyRecipient, purpose: 'discussion', homeId: resolvePortableServerIdentityForRoutingId(input.scope.scope.serverId) ?? undefined,
            dataKey: targetKey.dataKey, recipients: sharedRecipients, randomBytes: getRandomBytes, replaceExisting: true, admits: HOME_READABLE_ITEM_RECIPIENTS_V1,
            actor: { accountId: input.scope.scope.accountId },
        }) : [];
        if (targetKey.mode === 'e2ee') input.reportSharedRecipients?.(sharedRecipients);
        const artifactDataKey = 'commentedArtifactId' in row && row.commentedArtifactId ? input.artifactDataKeys?.get(row.commentedArtifactId) : undefined;
        items.push({ discussionId: row.discussionId, expectedDataEncryptionKey: row.dataEncryptionKey,
            dataEncryptionKey: targetKey.dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
            expectedTitleContent: row.titleContent, titleContent, messages, recipientKeyEnvelopes,
            ...(targetKey.mode === 'e2ee' && artifactDataKey ? { artifactWrappedKey: await sealDiscussionArtifactWrappedKeyV1(
                row.discussionId, targetKey.dataKey, artifactDataKey, taskCrypto.seal) } : {}) });
    }
    assertAccountEncryptionMigrationScopeCurrent(input.scope);
    return AccountEncryptionMigrateDiscussionsDirectiveV1Schema.parse({ items });
}
