import { encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import { encodeBase64, decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { updateMachineOwnerShareStatementV1 } from '@happier-dev/protocol/machines/machineOwnerShareStatementV1';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import { AES256Encryption, SecretBoxEncryption } from './encryptor';
import type { MachineAccessRecipientCensusResponseV1, MachineRecipientKeyEnvelopeCommitInputV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { prepareCurrentMachineDataKeyEnvelopes } from './prepareCurrentMachineDataKeyEnvelopes';
import { Encryption } from './encryption';
import type { MachinePublishedRowV1 } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';

const homeId = 'srv_machine-home';
const installationId = 'installation';
const recoverySecret = new Uint8Array(32).fill(44);
const shareOwner = { accountId: 'owner', contentRoot: deriveAccountContentRootV2(recoverySecret) };
const target = { serverId: 'home', homeId, machineId: 'machine', shareOwner };
const key = new Uint8Array(32).fill(37);
const holder = nacl.box.keyPair();
const recipient = nacl.box.keyPair();
const signing = nacl.sign.keyPair();
const ownerEnvelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: key, recipientPublicKey: holder.publicKey, randomBytes: nacl.randomBytes }));
const fingerprint = computeContentPublicKeyFingerprint(recipient.publicKey);
const page: MachineAccessRecipientCensusResponseV1 = {
    machineId: 'machine', installationId, custodianAccountId: 'owner', encryptionMode: 'e2ee',
    machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(ownerEnvelope)), callerDataEncryptionKey: ownerEnvelope,
    nextCursor: null,
    content: { metadata: '', metadataVersion: 3, daemonState: null, daemonStateVersion: 4 },
    recipients: [{ recipientAccountId: 'later-team-member', teamIds: ['team'], contentKey: {
        status: 'available', accountSigningPublicKey: Array.from(signing.publicKey, byte => byte.toString(16).padStart(2, '0')).join(''),
        contentPublicKey: encodeBase64(recipient.publicKey), contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey, contentPublicKey: recipient.publicKey })),
    }, contentPublicKeyFingerprint: fingerprint, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }],
};
/** The computer's published metadata after its owner shared it with the Team. */
let sharedMetadata: Record<string, unknown> = {
    host: 'host', platform: 'linux', happyCliVersion: '0.3', homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier',
};
beforeAll(async () => {
    expect(await updateMachineOwnerShareStatementV1({ contentRoot: shareOwner.contentRoot, randomBytes: nacl.randomBytes,
        identity: { homeId, accountId: 'owner', machineId: 'machine', installationId },
        change: { principal: { kind: 'team', teamId: 'team' }, role: 'use' }, port: {
            read: async () => ({ status: 'ready', metadata: sharedMetadata, metadataVersion: 0 }),
            compareAndSwap: async write => { sharedMetadata = write.metadata; return { status: 'applied', metadata: sharedMetadata, metadataVersion: 1 }; },
        } })).toBe('applied');
    page.content.metadata = encodeBase64((await new AES256Encryption(key).encrypt([sharedMetadata]))[0]!);
});

describe('Machine current key preparation', () => {
    it('converts historical owner content once, preserving raw private bytes even after a lost acknowledgement', async () => {
        const { projection } = await makeSignedAccountResourceRecipient({ homeId, accountId: 'owner', recoverySecret });
        const encryption = await Encryption.createFromContentKeyPair({
            publicKey: holder.publicKey, machineKey: holder.secretKey, contentRoot: shareOwner.contentRoot,
        });
        const rawPrivate = { status: 'running', privateWorkspace: { token: 'must-not-disclose' } };
        const historical = new AES256Encryption(holder.secretKey);
        let row: MachinePublishedRowV1 = { id: 'machine', managedMachineRef: null, dataEncryptionKey: null, metadataVersion: 3, daemonStateVersion: 4,
            metadata: encodeBase64((await historical.encrypt([sharedMetadata]))[0]!),
            daemonState: encodeBase64((await historical.encrypt([rawPrivate]))[0]!), storageMode: 'e2ee' };
        let transmissions = 0;
        const prepared = await encryption.prepareMachineContentKey({ machineId: 'machine', custodianAccountId: 'owner', readAccountMode: async () => 'e2ee',
            accountE2eeCustody: 'active', observe: async () => row,
            accountRecipient: { homeId, read: async () => projection },
            transition: async input => { transmissions++; row = { ...row, ...input.next, metadataVersion: 4, daemonStateVersion: 5 }; throw new Error('lost acknowledgement'); },
            isCurrent: () => true,
        });
        expect(transmissions).toBe(1);
        expect(prepared.encryptionKey).not.toEqual(holder.secretKey);
        expect(await encryption.readTransferableMachineDataKey(row.dataEncryptionKey!)).toEqual(prepared.encryptionKey);
        expect(await new AES256Encryption(prepared.encryptionKey!).decrypt([decodeBase64(row.daemonState!)])).toEqual([rawPrivate]);
        const patchPage = vi.fn();
        expect(await prepareCurrentMachineDataKeyEnvelopes({ ...target, transport: {
            fetchPage: async () => ({ ...page, callerDataEncryptionKey: row.dataEncryptionKey!, machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(row.dataEncryptionKey!)),
                content: { metadata: row.metadata!, metadataVersion: 4, daemonState: row.daemonState, daemonStateVersion: 5 } }), patchPage,
        }, resolveTransferableMachineDataKey: async () => prepared.encryptionKey ?? null, isHostScopeCurrent: () => true })).toEqual({ kind: 'pending_holder' });
        expect(patchPage).not.toHaveBeenCalled();
    });
    it('admits an own row the Home reports Plain only when this device keeps its Account keys as history', async () => {
        const encryption = await Encryption.createFromContentKeyPair({ publicKey: holder.publicKey, machineKey: holder.secretKey });
        const row: MachinePublishedRowV1 = { id: 'machine', managedMachineRef: null, dataEncryptionKey: null, metadataVersion: 1, daemonStateVersion: 0,
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: '0.3', homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier' }),
            daemonState: null, storageMode: 'plain' };
        const prepare = (accountE2eeCustody: 'active' | 'historical') => encryption.prepareMachineContentKey({ machineId: 'machine',
            custodianAccountId: 'owner', readAccountMode: async () => 'e2ee', accountE2eeCustody, observe: async () => row,
            transition: async () => { throw new Error('a Plain row is never transitioned'); }, isCurrent: () => true });
        await expect(prepare('active')).rejects.toMatchObject({ code: 'encryption_material_unavailable' });
        await expect(prepare('historical')).resolves.toMatchObject({ encryptionMode: 'plain' });
    });
    it('opens a current owner key with rotated-only custody, which holds no predecessor Account material', async () => {
        const root = new Uint8Array(32).fill(41);
        const encryption = Encryption.createForRotatedAccount({ readContentRoot: async () => root.slice() });
        const current = new Uint8Array(32).fill(43);
        const row: MachinePublishedRowV1 = { id: 'machine', managedMachineRef: null, metadataVersion: 2, daemonStateVersion: 0,
            dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'machine', contentRoot: root,
                dataKey: current, randomBytes: nacl.randomBytes })),
            metadata: encodeBase64((await new AES256Encryption(current).encrypt([{ host: 'host', platform: 'linux', happyCliVersion: '0.3',
                homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier' }]))[0]!),
            daemonState: null, storageMode: 'e2ee' };
        const prepared = await encryption.prepareMachineContentKey({ machineId: 'machine', custodianAccountId: 'owner',
            readAccountMode: async () => 'e2ee', accountE2eeCustody: 'active', observe: async () => row,
            transition: async () => { throw new Error('a current owner key is never transitioned'); }, isCurrent: () => true });
        expect(prepared).toMatchObject({ encryptionMode: 'e2ee', encryptionKey: current });
    });
    it.each([
        { scenario: 'converts unwrapped AES with paired custody', format: 'dataKey', recovery: false, allowed: true },
        { scenario: 'converts unwrapped SecretBox with Recovery Key custody', format: 'secretbox', recovery: true, allowed: true },
        { scenario: 'withholds unwrapped SecretBox with paired custody only', format: 'secretbox', recovery: false, allowed: false },
    ] as const)('$scenario', async ({ format, recovery, allowed }) => {
        const { projection } = await makeSignedAccountResourceRecipient({ homeId, accountId: 'owner', recoverySecret });
        const predecessor = new Uint8Array(32).fill(17);
        const historical = format === 'dataKey' ? new AES256Encryption(predecessor) : new SecretBoxEncryption(predecessor);
        const readContent = async () => ({ legacyContentKey: format === 'dataKey' ? predecessor.slice() : key.slice(), predecessorContentRoots: [] });
        const encryption = Encryption.createForRotatedAccount({
            readContentRoot: async () => deriveAccountContentRootV2(recoverySecret),
            contentKeyFingerprint: 'verified-rotation-fingerprint',
            readHistory: {
                readContent,
                ...(recovery ? { readSelected: async () => ({ ...await readContent(), legacySecretboxKey: predecessor.slice() }) } : {}),
            },
        });
        const metadata = { host: 'host', privateWorkspace: { value: 'retained' } };
        const daemonState = { status: 'running' };
        const [encodedMetadata, encodedState] = await historical.encrypt([metadata, daemonState]);
        let row: MachinePublishedRowV1 = {
            id: 'machine', managedMachineRef: null, dataEncryptionKey: null, storageMode: 'e2ee',
            metadata: encodeBase64(encodedMetadata!), daemonState: encodeBase64(encodedState!),
            metadataVersion: 3, daemonStateVersion: 4,
        };
        const prepare = encryption.prepareMachineContentKey({
            machineId: row.id, custodianAccountId: 'owner', readAccountMode: async () => 'e2ee',
            accountE2eeCustody: 'active', observe: async () => row,
            accountRecipient: { homeId, read: async () => projection }, isCurrent: () => true,
            transition: async input => {
                row = { ...row, ...input.next, metadataVersion: 4, daemonStateVersion: 5 };
                return { kind: 'committed', machine: row };
            },
        });
        if (!allowed) {
            await expect(prepare).rejects.toMatchObject({ code: 'encryption_material_unavailable' });
            expect(row.dataEncryptionKey).toBeNull();
            expect(row.metadata).toBe(encodeBase64(encodedMetadata!));
            expect(row.daemonState).toBe(encodeBase64(encodedState!));
            return;
        }
        const prepared = await prepare;
        expect(prepared.encryptionKey).toBeDefined();
        expect(prepared.encryptionKey).not.toEqual(predecessor);
        expect(await encryption.readTransferableMachineDataKey(row.dataEncryptionKey!)).toEqual(prepared.encryptionKey);
        expect(await new AES256Encryption(prepared.encryptionKey!).decrypt([decodeBase64(row.metadata!), decodeBase64(row.daemonState!)]))
            .toEqual([metadata, daemonState]);
    });

    it('custodian material selection rejects Account borrowing and opens an independent current owner key', async () => {
        const encryption = await Encryption.createFromContentKeyPair({ publicKey: holder.publicKey, machineKey: holder.secretKey });
        const borrowedEnvelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'saved-secret', suite: 'legacy', dataKey: holder.secretKey, recipientPublicKey: holder.publicKey, randomBytes: nacl.randomBytes }));
        expect(await encryption.readTransferableMachineDataKey(borrowedEnvelope)).toBeNull();
        expect(await encryption.readTransferableMachineDataKey(ownerEnvelope)).toEqual(key);
    });
    it('does not send a Machine key to an Account with only a predecessor recipient', async () => {
        let committed = false;
        const patchPage = vi.fn(async () => {
            committed = true;
            return { appliedRecipientAccountIds: ['later-team-member'], skippedRecipientAccountIds: [] };
        });
        const outcome = await prepareCurrentMachineDataKeyEnvelopes({ ...target, transport: {
            fetchPage: async () => ({ ...page, recipients: committed ? [] : page.recipients }), patchPage,
        }, resolveTransferableMachineDataKey: async () => key, isHostScopeCurrent: () => true });
        expect(patchPage).not.toHaveBeenCalled();
        expect(outcome).toMatchObject({ kind: 'recipient_incompatible' });
    });

    it('seals the owner’s key to a later Team member, and nothing from another Manage holder', async () => {
        const { projection, verified, xWingSeed } = await makeSignedAccountResourceRecipient({
            homeId,
            accountId: page.recipients[0]!.recipientAccountId,
            recoverySecret: new Uint8Array(32).fill(45),
        });
        const currentRecipient = { ...page.recipients[0]!, ...projection, contentPublicKeyFingerprint: verified.bindingFingerprint };
        const xWing = await createXWingDraft11Recipient(xWingSeed);
        const kem = await loadXWingDraft11();
        let committed = false;
        const fetchPage = vi.fn(async () => ({ ...page, recipients: committed ? [] : [currentRecipient] }));
        const patchPage = vi.fn(async (request: MachineRecipientKeyEnvelopeCommitInputV1) => {
            expect(request.expectedMachineOwnerEnvelopeFingerprint).toBe(page.machineOwnerEnvelopeFingerprint);
            expect(request.expectedCallerDataEncryptionKey).toBe(ownerEnvelope);
            expect(openEncryptedDataKeyEnvelopeV1({
                envelope: decodeBase64(request.recipientKeyEnvelopes[0]!.encryptedDataKey),
                purpose: 'machine',
                recipient: xWing,
                kem,
            })).toEqual(key);
            committed = true;
            return { appliedRecipientAccountIds: ['later-team-member'], skippedRecipientAccountIds: [] };
        });
        const pass = { ...target, transport: { fetchPage, patchPage },
            resolveTransferableMachineDataKey: async (current: typeof page) => openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(current.callerDataEncryptionKey!), recipientSecretKeyOrSeed: holder.secretKey }),
            isHostScopeCurrent: () => true };
        expect(await prepareCurrentMachineDataKeyEnvelopes({ ...pass, shareOwner: { ...shareOwner, accountId: 'manager' } }))
            .toEqual({ kind: 'pending_holder' });
        expect(patchPage).not.toHaveBeenCalled();
        expect(await prepareCurrentMachineDataKeyEnvelopes(pass)).toEqual({ kind: 'prepared' });
        expect(committed).toBe(true);
    });

    it('settles Plain permission-only without opening fictional material', async () => {
        const resolveTransferableMachineDataKey = vi.fn(async () => null);
        const patchPage = vi.fn();
        expect(await prepareCurrentMachineDataKeyEnvelopes({ ...target, transport: {
            fetchPage: async () => ({ ...page, encryptionMode: 'plain', callerDataEncryptionKey: null, recipients: [] }), patchPage,
        }, resolveTransferableMachineDataKey, isHostScopeCurrent: () => true })).toEqual({ kind: 'prepared' });
        expect(resolveTransferableMachineDataKey).not.toHaveBeenCalled();
        expect(patchPage).not.toHaveBeenCalled();
    });

    it('holds pending when the current key is not transferable and never patches', async () => {
        const patchPage = vi.fn();
        expect(await prepareCurrentMachineDataKeyEnvelopes({ ...target, transport: { fetchPage: async () => page, patchPage },
            resolveTransferableMachineDataKey: async () => null, isHostScopeCurrent: () => true,
        })).toEqual({ kind: 'pending_holder' });
        expect(patchPage).not.toHaveBeenCalled();
    });

    it.each(['missing', 'for another installation'] as const)('asks the owner to share again when the share record is %s', async record => {
        const { ownerShareStatement: _record, ...unrecorded } = sharedMetadata;
        const metadata = encodeBase64((await new AES256Encryption(key).encrypt([record === 'missing' ? unrecorded : sharedMetadata]))[0]!);
        const patchPage = vi.fn();
        expect(await prepareCurrentMachineDataKeyEnvelopes({ ...target, transport: {
            fetchPage: async () => ({ ...page, ...(record === 'missing' ? {} : { installationId: 'another' }), content: { ...page.content, metadata } }), patchPage,
        }, resolveTransferableMachineDataKey: async () => key, isHostScopeCurrent: () => true }))
            .toEqual({ kind: 'unavailable', code: 'machine_owner_share_required' });
        expect(patchPage).not.toHaveBeenCalled();
    });

    it('refuses a Plain recipient of E2EE without sealing', async () => {
        const patchPage = vi.fn();
        expect(await prepareCurrentMachineDataKeyEnvelopes({ ...target, transport: {
            fetchPage: async () => ({ ...page, recipients: [{ ...page.recipients[0]!, contentKey: { status: 'unavailable', reason: 'plain_account' } }] }), patchPage,
        }, resolveTransferableMachineDataKey: async () => key, isHostScopeCurrent: () => true })).toEqual({ kind: 'recipient_incompatible' });
        expect(patchPage).not.toHaveBeenCalled();
    });

    it('retires an opened key when owner basis changes before preparation', async () => {
        let current = true;
        const patchPage = vi.fn();
        expect(await prepareCurrentMachineDataKeyEnvelopes({ ...target, transport: { fetchPage: async () => page, patchPage },
            resolveTransferableMachineDataKey: async () => { current = false; return key; }, isHostScopeCurrent: () => current,
        })).toEqual({ kind: 'unavailable', code: 'machine_key_changed' });
        expect(patchPage).not.toHaveBeenCalled();
    });

    it('does not disclose a key when any part of the whole blob retains private work', async () => {
        const privateState = encodeBase64((await new AES256Encryption(key).encrypt([
            { status: 'running', workspaceSync: { relationships: [{ id: 'private-relationship', targetPath: '/private/project' }] } },
        ]))[0]!);
        const patchPage = vi.fn();
        expect(await prepareCurrentMachineDataKeyEnvelopes({ ...target, transport: {
            fetchPage: async () => ({ ...page, content: { ...page.content, daemonState: privateState } }), patchPage,
        }, resolveTransferableMachineDataKey: async () => key, isHostScopeCurrent: () => true })).toEqual({ kind: 'pending_holder' });
        expect(patchPage).not.toHaveBeenCalled();
    });
});
