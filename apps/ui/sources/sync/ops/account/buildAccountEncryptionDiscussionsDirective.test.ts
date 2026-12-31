import { makeSignedAccountResourceRecipient, saveAccountResourceRecipientTestHome } from '@/dev/testkit/harness/accountResourceRecipient';
import { describe, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { DiscussionAccountEncryptionInventoryV1Schema } from '@happier-dev/protocol/discussions/accountEncryptionMigration';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import { Encryption } from '@/sync/encryption/encryption';
import { buildAccountEncryptionDiscussionsDirective } from './buildAccountEncryptionDiscussionsDirective';
import { hashBinaryContent, openBinaryContent, createBinaryContentEncryption } from '@/sync/encryption/binaryContent';
import type { BinaryBlobStoredContentV1 } from '@happier-dev/protocol/storage/binaryBlobV1';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { openSessionStoredContent } from '@happier-dev/sync-client';
import { resourceStoredContentContext } from '@/sync/encryption/resourceStoredContent';

async function prepareDiscussionTransitionTarget() {
    const recoverySecret = new Uint8Array(32).fill(7);
    const homeId = 'srv_discussion_conversion_test';
    const accountId = 'owner';
    const encryption = await Encryption.create(recoverySecret);
    const serverId = await saveAccountResourceRecipientTestHome(homeId);
    const { verified } = await makeSignedAccountResourceRecipient({ homeId, accountId, recoverySecret });
    return { encryption, targetAccountRecipient: verified, scope: { scope: { serverId, accountId }, isCurrent: () => true } };
}

describe('Account Discussion conversion client', () => {
    it.each(['reactions', 'guestReactions'] as const)('opens and reseals %s with the replacement Discussion key', async field => {
        const { encryption, scope, targetAccountRecipient } = await prepareDiscussionTransitionTarget();
        const titleContent = { t: 'plain' as const, v: { v: 1, title: 'Reactions' } };
        const content = { t: 'plain' as const, v: { v: 1, parts: [{ t: 'text', text: 'Discuss' }] } };
        const reaction = { kind: 'unicode' as const, emoji: '👍' };
        const identity = { targetKind: 'discussion_message' as const, targetId: 'message',
            actorId: field === 'reactions' ? 'teammate' : 'guest-grant' };
        const source = { ...identity, equalityToken: deriveMessageReactionEqualityTokenV1(identity, reaction, null),
            encryptedPayload: { t: 'plain' as const, v: reaction } };
        const item = { discussionId: 'discussion', titleContent, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            messages: [{ id: 'message', content, [field]: [source] }], recipients: {
                discussionId: 'discussion', ownerAccountId: 'owner', encryptionMode: 'plain' as const, access: 'owner' as const,
                dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
            } };
        const encrypted = await buildAccountEncryptionDiscussionsDirective({ inventory: { items: [item] }, fromMode: 'plain', toMode: 'e2ee',
            sourceEncryption: null, targetAccountRecipient, scope });
        const converted = encrypted.items[0]!;
        expect(readEncryptedDataKeyEnvelopeV1Base64Tag(converted.dataEncryptionKey))
            .toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
        const [change] = converted.messages[0]![field] ?? [];
        expect(change?.expected).toEqual(source);
        expect(change?.replacement).toMatchObject({ ...identity,
            encryptedPayload: { t: 'encrypted' } });
        expect(change?.replacement.equalityToken).not.toBe(source.equalityToken);
        expect(JSON.stringify(change?.replacement)).not.toContain(reaction.emoji);

        const reverseInventory = DiscussionAccountEncryptionInventoryV1Schema.parse({ items: [{ ...item,
            titleContent: converted.titleContent, dataEncryptionKey: converted.dataEncryptionKey,
            messages: [{ id: 'message', content: converted.messages[0]!.content, [field]: [change?.replacement] }],
            recipients: { ...item.recipients, encryptionMode: 'e2ee', dataEncryptionKey: converted.dataEncryptionKey,
                callerDataEncryptionKey: converted.dataEncryptionKey },
        }] });
        const plain = await buildAccountEncryptionDiscussionsDirective({ inventory: reverseInventory, fromMode: 'e2ee', toMode: 'plain',
            sourceEncryption: encryption, scope });
        expect(plain.items[0]!.messages[0]![field]).toEqual([{ expected: change?.replacement, replacement: source }]);
    });

    it('reseals folder leaf bytes through staged custody and retains empty directories in both directions', async () => {
        const { encryption, scope, targetAccountRecipient } = await prepareDiscussionTransitionTarget();
        const bytes = Uint8Array.of(0, 255, 18, 23);
        const blobId = 'a70dc166-a682-42cf-a1bf-09cc07dadcaa';
        const reference = { blobId, mime: 'application/octet-stream', sizeBytes: bytes.length, sha256: hashBinaryContent(bytes) };
        const titleContent = { t: 'plain' as const, v: { v: 1, title: 'Folder' } };
        const content = { t: 'plain' as const, v: { v: 1, parts: [{ t: 'attachment', attachment: {
            kind: 'folder', id: '842b1ec7-7b89-408d-a7fe-eb36592b5b33', name: 'Tree',
            entries: [{ relativePath: 'nested/file.bin', file: reference }], directories: ['nested', 'empty'],
        } }, { t: 'attachment', attachment: { kind: 'folder', id: '9fa28429-94a0-4c8a-b07e-a614267fe38c',
            name: 'Empty folder', entries: [], directories: [] } }] } };
        const inventory = DiscussionAccountEncryptionInventoryV1Schema.parse({ items: [{ discussionId: 'discussion', titleContent,
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, messages: [{ id: 'message', content,
                attachments: [{ blobId, encryptionMode: 'plain', storedSizeBytes: bytes.length }] }], recipients: {
                discussionId: 'discussion', ownerAccountId: 'owner', encryptionMode: 'plain', access: 'owner',
                dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
            } }] });
        let stored: BinaryBlobStoredContentV1 = { t: 'plain', v: 'AP8SFw==' };
        let acquisitions = 0;
        // The callbacks stand in for authenticated network/private-storage IO only.
        const readAttachment = async () => { acquisitions++; return { blobId, content: stored }; };
        const stageAttachment = async (_discussionId: string, _messageId: string, _blobId: string, next: BinaryBlobStoredContentV1) => {
            stored = next;
            return { t: next.t, uploadId: '36f558cc-8c97-45a9-b71c-7c4764bc5a78',
                contentSha256: hashBinaryContent(decodeBase64(next.t === 'plain' ? next.v : next.c)) };
        };
        const encrypted = await buildAccountEncryptionDiscussionsDirective({ inventory, fromMode: 'plain', toMode: 'e2ee',
            sourceEncryption: null, targetAccountRecipient, scope, readAttachment, stageAttachment });
        const original = inventory.items[0]!;
        if (!('recipients' in original)) throw new Error('Expected the independent Discussion census');
        const converted = encrypted.items[0]!;
        const readStoredContent = (): BinaryBlobStoredContentV1 => stored;
        const encryptedContent = readStoredContent();
        expect(converted.messages[0]!.attachments).toEqual([{ blobId, expectedContentSha256: reference.sha256,
            content: { t: 'encrypted', uploadId: '36f558cc-8c97-45a9-b71c-7c4764bc5a78',
                contentSha256: hashBinaryContent(decodeBase64(encryptedContent.t === 'plain' ? encryptedContent.v : encryptedContent.c)) } }]);
        expect(JSON.stringify(converted.messages[0]!.attachments)).not.toContain('AP8SFw==');
        const dataKey = await encryption.decryptEncryptionKey(converted.dataEncryptionKey, { ...scope.scope, dataKeyPurpose: 'discussion' });
        expect(await openBinaryContent({ reference, content: encryptedContent, mode: 'e2ee', encryption: createBinaryContentEncryption(dataKey!) })).toEqual(bytes);
        const reverse = DiscussionAccountEncryptionInventoryV1Schema.parse({ items: [{ ...original,
            titleContent: converted.titleContent, dataEncryptionKey: converted.dataEncryptionKey,
            messages: converted.messages.map(message => ({ id: message.id, content: message.content,
                attachments: [{ blobId, encryptionMode: 'e2ee', storedSizeBytes: bytes.length }] })),
            recipients: { ...original.recipients, encryptionMode: 'e2ee', dataEncryptionKey: converted.dataEncryptionKey,
                callerDataEncryptionKey: converted.dataEncryptionKey },
        }] });
        const plain = await buildAccountEncryptionDiscussionsDirective({ inventory: reverse, fromMode: 'e2ee', toMode: 'plain',
            sourceEncryption: encryption, scope, readAttachment, stageAttachment });
        expect(plain.items[0]!.messages[0]!.content).toEqual(content);
        expect(stored).toEqual({ t: 'plain', v: 'AP8SFw==' });
        expect(acquisitions).toBe(2);
    });
    it('names a Discussion with content that stays closed, and passes a lost connection through', async () => {
        const { encryption, scope, targetAccountRecipient } = await prepareDiscussionTransitionTarget();
        const plain = DiscussionAccountEncryptionInventoryV1Schema.parse({ items: [{ discussionId: 'discussion',
            titleContent: { t: 'plain', v: { v: 1, title: 'Release plan' } }, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            messages: [{ id: 'message', content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Text' }] } } }],
            recipients: { discussionId: 'discussion', ownerAccountId: 'owner', encryptionMode: 'plain', access: 'owner',
                dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] } }] });
        const row = plain.items[0]!;
        if (!('recipients' in row)) throw new Error('Expected the independent Discussion census');
        const { items: [sealed] } = await buildAccountEncryptionDiscussionsDirective({ inventory: plain, fromMode: 'plain', toMode: 'e2ee',
            sourceEncryption: null, targetAccountRecipient, scope });
        const { titleContent, dataEncryptionKey } = sealed!;
        const closed = { t: 'encrypted' as const, c: encodeBase64(new Uint8Array(64).fill(3)) };
        const turnOff = (changed: Partial<Pick<typeof row, 'titleContent' | 'messages'>>) => buildAccountEncryptionDiscussionsDirective({
            inventory: { items: [{ ...row, dataEncryptionKey, titleContent,
                messages: [{ id: 'message', content: sealed!.messages[0]!.content }], ...changed,
                recipients: { ...row.recipients, encryptionMode: 'e2ee', dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey } }] },
            fromMode: 'e2ee', toMode: 'plain', sourceEncryption: encryption, scope });
        await expect(turnOff({ messages: [{ id: 'message', content: closed }] })).rejects.toMatchObject({
            name: 'AccountEncryptionMigrationItemReadError', item: { kind: 'discussion', title: 'Release plan' } });
        await expect(turnOff({ titleContent: closed })).rejects.toMatchObject({ item: { kind: 'discussion', title: undefined } });
        const openKey = vi.spyOn(encryption, 'decryptEncryptionKey');
        openKey.mockResolvedValueOnce(null);
        await expect(turnOff({})).rejects.toMatchObject({ item: { kind: 'discussion' } });
        const lostConnection = new TypeError('Failed to fetch');
        openKey.mockRejectedValueOnce(lostConnection);
        await expect(turnOff({})).rejects.toBe(lostConnection);
    });
    it('refuses a retained byte binding absent from the opened message before changing Account mode', async () => {
        const { scope, targetAccountRecipient } = await prepareDiscussionTransitionTarget();
        const inventory = { items: [{ discussionId: 'discussion',
            titleContent: { t: 'plain' as const, v: { v: 1, title: 'Private title' } },
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            messages: [{ id: 'message', content: { t: 'plain' as const, v: { v: 1, parts: [{ t: 'text', text: 'Text' }] } },
                attachments: [{ blobId: 'a70dc166-a682-42cf-a1bf-09cc07dadcaa', encryptionMode: 'plain' as const, storedSizeBytes: 3 }] }],
            recipients: { discussionId: 'discussion', ownerAccountId: 'owner', encryptionMode: 'plain' as const,
                access: 'owner' as const, dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] },
        }] };
        await expect(buildAccountEncryptionDiscussionsDirective({ inventory, fromMode: 'plain', toMode: 'e2ee',
            sourceEncryption: null, targetAccountRecipient, scope,
        })).rejects.toThrow('attachment census');
    });
    it('uses the resource DEK codec to preserve title and every message in both directions', async () => {
        const { encryption, scope, targetAccountRecipient } = await prepareDiscussionTransitionTarget();
        const titleContent = { t: 'plain' as const, v: { v: 1, title: 'Private title' } };
        const content = { t: 'plain' as const, v: { v: 1, parts: [{ t: 'text', text: 'Private message' }] } };
        const inventory = DiscussionAccountEncryptionInventoryV1Schema.parse({ items: [{ discussionId: 'discussion', titleContent,
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, messages: [{ id: 'message', content }], recipients: {
                discussionId: 'discussion', ownerAccountId: 'owner', encryptionMode: 'plain', access: 'owner',
                dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
            } }] });
        const encrypted = await buildAccountEncryptionDiscussionsDirective({ inventory, fromMode: 'plain', toMode: 'e2ee',
            sourceEncryption: null, targetAccountRecipient, scope });
        const original = inventory.items[0]!;
        if (!('recipients' in original)) throw new Error('Expected the independent Discussion census');
        const converted = encrypted.items[0]!;
        expect(converted.titleContent.t).toBe('encrypted');
        const targetBytes = JSON.stringify({ title: converted.titleContent, messages: converted.messages.map(message => message.content) });
        expect(targetBytes).not.toContain('Private title');
        // From now on the title says which Discussion it belongs to, so a later share can rely on it.
        const targetKey = await encryption.decryptEncryptionKey(converted.dataEncryptionKey, { ...scope.scope, dataKeyPurpose: 'discussion' });
        expect(await openSessionStoredContent(resourceStoredContentContext({ mode: 'e2ee', dataKey: targetKey!, dataEncryptionKey: converted.dataEncryptionKey }), converted.titleContent))
            .toEqual({ status: 'ready', value: { v: 1, title: 'Private title', discussionId: 'discussion' } });
        expect(targetBytes).not.toContain('Private message');
        const reverseInventory = DiscussionAccountEncryptionInventoryV1Schema.parse({ items: [{ ...original,
            titleContent: converted.titleContent, dataEncryptionKey: converted.dataEncryptionKey,
            messages: converted.messages.map(message => ({ id: message.id, content: message.content })),
            recipients: { ...original.recipients, encryptionMode: 'e2ee',
                dataEncryptionKey: converted.dataEncryptionKey, callerDataEncryptionKey: converted.dataEncryptionKey },
        }] });
        const plain = await buildAccountEncryptionDiscussionsDirective({ inventory: reverseInventory, fromMode: 'e2ee', toMode: 'plain',
            sourceEncryption: encryption, scope });
        expect(plain.items[0]!.titleContent).toEqual(titleContent);
        expect(plain.items[0]).toMatchObject({ dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            messages: [{ id: 'message', content }], recipientKeyEnvelopes: [] });
        await expect(buildAccountEncryptionDiscussionsDirective({ inventory: reverseInventory, fromMode: 'e2ee', toMode: 'plain',
            sourceEncryption: null, scope })).rejects.toThrow('key unavailable');
    });
});
