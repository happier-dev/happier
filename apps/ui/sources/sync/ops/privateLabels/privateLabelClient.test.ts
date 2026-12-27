import { afterEach, describe, expect, it, vi } from 'vitest';

import { teamUsageNamesBindingV1 } from '@happier-dev/protocol/teams/teamUsageNamesV1';
import { readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import tweetnacl from 'tweetnacl';
import { enrollAccountFromRecoverySecretV1, type AccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { renderHook } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { Encryption } from '@/sync/encryption/encryption';

const {
    createPrivateLabelActionOpener,
    createPrivateLabelClient,
    createPrivateLabelClientForActionAccountContext,
    createPrivateLabelClientForAccountContext,
    isPrivateLabelLifecycleFailureV1,
} = await import('./privateLabelClient');
const { useOpenedPrivateLabels } = await import('./useOpenedPrivateLabels');
// The lifecycle case needs the real Account capture graph before case deadlines.
await import('@/sync/ops/actions/actionAccountContext');
type LabelRequests = Parameters<typeof useOpenedPrivateLabels>[0];

it('opens a directory Team Group label through the captured Account after rotation', async () => {
    const accountId = 'directory-member';
    const serverId = 'directory-home';
    const contentRoot = new Uint8Array(32).fill(11);
    const currentRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
    const dataKey = new Uint8Array(32).fill(12);
    const { recipientAccountId, ...envelope } = await sealAccountRecipientDataKey({
        recipient: { kind: 'other', recipient: { recipientAccountId: accountId, publicKey: currentRecipient.publicKey,
            bindingFingerprint: computeContentPublicKeyFingerprint(currentRecipient.publicKey) } },
        dataKey, purpose: 'private-label', randomBytes: length => new Uint8Array(length).fill(13),
    });
    const binding = { entity: 'team_group', field: 'name', id: 'group-current-label' } as const;
    const stored = sealPrivateLabelV1({ mode: 'e2ee', binding, value: 'Rotated label', dataKey,
        recipients: [{ accountId: recipientAccountId, envelope }], randomBytes: length => new Uint8Array(length).fill(14) });
    const label = projectPrivateLabelForRecipientV1({ stored, recipientAccountId: accountId });
    const encryption = Encryption.createForRotatedAccount({
        readContentRoot: async () => contentRoot,
        readHistory: { readContent: async () => null },
    });
    try {
        const client = createPrivateLabelClientForActionAccountContext({ accountId, serverId,
            assertCurrent: () => undefined, request: async () => { throw new Error('Unneeded transport'); },
            resolveAccountEncryption: async () => ({ accountMode: 'e2ee' as const, encryption }),
        });
        await expect(client.open({ binding, label, readPolicy: { kind: 'team-resource' } })).resolves.toBe('Rotated label');
    } finally {
        encryption.retireAccountMaterial();
    }
});

it('seals an ordinary Home Action label for its signed current Account', async () => {
    const homeId = 'srv_12345678901234567890123456789012';
    const accountId = 'owner';
    const recoverySecret = new Uint8Array(32).fill(17);
    const ed25519Pk = encodeBase64(tweetnacl.sign.keyPair.fromSeed(recoverySecret).publicKey, 'base64url');
    const facts = { homeId, accountId, ed25519Pk, predecessorInstallations: [] };
    const proof: { value?: AccountPqEnrollmentV1 } = {};
    await enrollAccountFromRecoverySecretV1({ ...facts, recoverySecret, randomBytes: n => new Uint8Array(n).fill(31),
        credentialIsCurrent: async () => true,
        mutate: async request => {
            if (request.operation === 'prepare_pq_enrollment') return { status: 'ready', ...facts };
            const { mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = request;
            proof.value = { binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, incumbentSignature, possessionSignature };
            return { status: 'enrolled', enrollment: proof.value };
        },
    });
    const row = { ...recipient(accountId, tweetnacl.box.keyPair().publicKey),
        signedXWingRecipient: proof.value, recipientEd25519Pk: ed25519Pk };
    const encryption = Encryption.createForRotatedAccount({
        readContentRoot: async () => deriveAccountContentRootV2(recoverySecret),
        readHistory: { readContent: async () => null },
    });
    const context = { accountId, serverId: homeId, serverIdentityId: homeId, assertCurrent: () => undefined,
        request: async () => new Response(JSON.stringify({ contentEncryptionMode: 'e2ee', recipients: [row] })),
        resolveAccountEncryption: async () => ({ accountMode: 'e2ee' as const, encryption }),
    };
    const input = {
        owner: { kind: 'account', accountId } as const,
        binding: { entity: 'account_api_token', field: 'label', id: 'api-token' } as const,
        value: 'Rotated label',
    };
    try {
        const client = createPrivateLabelClientForActionAccountContext(context);
        const stored = await client.seal(input);
        if (!stored) throw new Error('Current Account label preparation was refused');
        const label = projectPrivateLabelForRecipientV1({ stored, recipientAccountId: accountId });
        const envelope = stored.recipients[0]?.envelope.encryptedDataKey ?? '';
        expect(readEncryptedDataKeyEnvelopeV1Tag(decodeBase64(envelope))).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
        await expect(client.open({ binding: input.binding, label, readPolicy: { kind: 'team-resource' } })).resolves.toBe(input.value);
        const wrongHome = createPrivateLabelClientForActionAccountContext({ ...context, serverIdentityId: 'srv_00000000000000000000000000000000' });
        await expect(wrongHome.seal(input)).rejects.toMatchObject({
            code: 'recipient_key_unavailable', reason: 'encryption_inconsistent',
        });
    } finally {
        encryption.retireAccountMaterial();
    }
});

function labelRequest(key: string, value: string): LabelRequests['requests'][number] {
    return {
        key,
        binding: { entity: 'team_credential_resource', field: 'displayName', id: key },
        label: { content: { t: 'plain', v: value }, recipientEnvelope: null },
        readPolicy: { kind: 'team-resource' },
    };
}

function recipient(accountId: string, contentPublicKey: Uint8Array) {
    return {
        account: { kind: 'account' as const, accountId, name: null, firstName: accountId, lastName: null, username: accountId, avatarUrl: null },
        readiness: {
            status: 'available' as const,
            contentPublicKey: encodeBase64(contentPublicKey, 'base64'),
            contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(contentPublicKey),
        },
        envelopeStatus: 'missing' as const,
    };
}

const HOME_ID = 'srv_12345678901234567890123456789012';

/** An enrolled Account: the Home's signed X-Wing census row and the device Encryption that opens what is sealed to it. */
async function signedAccount(accountId: string, seed: number) {
    const recoverySecret = new Uint8Array(32).fill(seed);
    const { projection } = await makeSignedAccountResourceRecipient({ homeId: HOME_ID, accountId, recoverySecret });
    const encryption = Encryption.createForRotatedAccount({
        readContentRoot: async () => deriveAccountContentRootV2(recoverySecret),
        readHistory: { readContent: async () => null },
    });
    return { encryption, row: { ...recipient(accountId, tweetnacl.box.keyPair().publicKey), ...projection } };
}

/** A captured Account context whose census is the given rows and whose keys are the enrolled Account's own. */
function signedContext(accountId: string, encryption: Encryption, rows: () => readonly unknown[]) {
    return {
        accountId, homeId: HOME_ID, isCurrent: () => true,
        resolveContentEncryptionMode: async () => 'e2ee' as const,
        request: async () => ({ ok: true, body: { contentEncryptionMode: 'e2ee', recipients: rows() } }),
        readXWingPublicKey: async () => encryption.readOwnAccountXWingPublicKey(),
        decryptEncryptionKey: async (encryptedDataKey: string) => await encryption.decryptEncryptionKey(encryptedDataKey,
            { serverId: HOME_ID, accountId, dataKeyPurpose: 'private-label', workClass: 'interactive' }),
    } satisfies Parameters<typeof createPrivateLabelClientForAccountContext>[0];
}

afterEach(async () => {
    standardCleanup();
});

describe('private label client', () => {
    it('rewraps a saved Team label for a later member without rewriting ciphertext or adding removed members', async () => {
        const owner = await signedAccount('owner', 61);
        const newcomer = await signedAccount('new', 62);
        const audience = [owner.row];
        const client = createPrivateLabelClientForAccountContext(signedContext('owner', owner.encryption, () => audience));
        const binding = { entity: 'team_group', field: 'description', id: 'group' };
        const stored = await client.seal({ owner: { kind: 'team', teamId: 'team' }, binding, value: 'Before join' });
        if (!stored) throw new Error('Fixture seal failed');
        audience.push(newcomer.row);
        const repaired = await client.rewrap({ binding, label: { content: stored.content,
            recipientEnvelope: stored.recipients[0]!.envelope }, teamId: 'team', recipients: audience });
        expect(repaired?.content).toEqual(stored.content);
        expect(repaired?.recipients.map(row => row.accountId)).toEqual(['owner', 'new']);
        const reader = createPrivateLabelClientForAccountContext({
            ...signedContext('new', newcomer.encryption, () => []), resolveContentEncryptionMode: async () => 'plain',
        });
        expect(await reader.open({ binding, readPolicy: { kind: 'team-resource' }, label: {
            content: repaired!.content, recipientEnvelope: repaired!.recipients[1]!.envelope,
        } })).toBe('Before join');
        audience.pop();
        const afterRemoval = await client.rewrap({ binding, label: { content: stored.content,
            recipientEnvelope: stored.recipients[0]!.envelope }, teamId: 'team', recipients: audience });
        expect(afterRemoval?.recipients.map(row => row.accountId)).toEqual(['owner']);
    });

    it.each(['names another Team', 'names no Team'] as const)('gives nobody the key of a saved label that %s', async named => {
        const owner = await signedAccount('owner', 61);
        const newcomer = await signedAccount('new', 62);
        const client = createPrivateLabelClientForAccountContext(signedContext('owner', owner.encryption, () => [owner.row]));
        const binding = { entity: 'team_group', field: 'name', id: 'group' };
        const stored = await client.seal({ binding, value: 'Private name',
            owner: named === 'names no Team' ? { kind: 'account', accountId: 'owner' } : { kind: 'team', teamId: 'chosen-team' } });
        if (!stored) throw new Error('Fixture seal failed');
        await expect(client.rewrap({ binding, label: { content: stored.content, recipientEnvelope: stored.recipients[0]!.envelope },
            teamId: 'team-the-home-names', recipients: [owner.row, newcomer.row] })).resolves.toBeNull();
    });

    it("doesn't seal an Account's own label for somebody else the Home lists", async () => {
        const owner = await signedAccount('owner', 61);
        const other = await signedAccount('other', 62);
        const client = createPrivateLabelClientForAccountContext(signedContext('owner', owner.encryption, () => [owner.row, other.row]));
        const label = { binding: { entity: 'machine_pool', field: 'name', id: 'pool' }, value: 'Private name' };
        await expect(client.seal({ ...label, owner: { kind: 'account', accountId: 'owner' } })).resolves.toBeNull();
        await expect(client.seal({ ...label, owner: { kind: 'team', teamId: 'team' } })).resolves.toMatchObject({ recipients: [{ accountId: 'owner' }, { accountId: 'other' }] });
    });

    it("seals a label for a Team's owners and admins, and gives its key to no other member later", async () => {
        const member = await signedAccount('member', 61);
        const manager = await signedAccount('manager', 62);
        const other = await signedAccount('other', 63);
        const client = createPrivateLabelClientForAccountContext(signedContext('member', member.encryption, () => [member.row, manager.row]));
        const binding = teamUsageNamesBindingV1('membership', 'projects');
        const stored = await client.seal({ binding, value: '{}', owner: { kind: 'team_managers', teamId: 'team' } });
        expect(stored?.recipients.map(row => row.accountId)).toEqual(['member', 'manager']);
        await expect(client.rewrap({ binding, label: { content: stored!.content, recipientEnvelope: stored!.recipients[0]!.envelope },
            teamId: 'team', recipients: [member.row, manager.row, other.row] })).resolves.toBeNull();
    });

    it('retains unchanged labels while withdrawing only a changed request and removed rows', async () => {
        const observations: Readonly<Record<string, string | null>>[] = [];
        const scope = { serverId: 'viewer-home', accountId: 'viewer' };
        const first = labelRequest('first', 'First');
        const other = labelRequest('other', 'Other');
        const hook = await renderHook((params: LabelRequests) => {
            const value = useOpenedPrivateLabels(params);
            observations.push(value);
            return value;
        }, { initialProps: { scope, requests: [first, other] } });
        await vi.waitFor(() => expect(hook.getCurrent()).toEqual({ first: 'First', other: 'Other' }));

        observations.length = 0;
        await hook.rerender({ scope, requests: [labelRequest('first', 'Renamed'), other] });
        expect(observations[0]).not.toHaveProperty('first');
        expect(observations.every(value => value.other === 'Other')).toBe(true);
        await vi.waitFor(() => expect(hook.getCurrent()).toEqual({ first: 'Renamed', other: 'Other' }));

        observations.length = 0;
        await hook.rerender({ scope, requests: [other] });
        expect(observations.every(value => !Object.hasOwn(value, 'first') && value.other === 'Other')).toBe(true);
    });

    it.each(['binding', 'readPolicy', 'label', 'scope'] as const)('withdraws opened values when the request %s changes', async change => {
        const observations: Readonly<Record<string, string | null>>[] = [];
        const scope = { serverId: 'viewer-home', accountId: 'viewer' };
        const request = labelRequest('resource', 'Private name');
        const other = labelRequest('other', 'Other');
        const hook = await renderHook((params: LabelRequests) => {
            const value = useOpenedPrivateLabels(params);
            observations.push(value);
            return value;
        }, { initialProps: { scope, requests: [request, other] } });
        await vi.waitFor(() => expect(hook.getCurrent().resource).toBe('Private name'));
        const changed: LabelRequests['requests'][number] = change === 'binding'
            ? { ...request, binding: { ...request.binding, id: 'another-resource' } }
            : change === 'readPolicy'
                ? { ...request, readPolicy: { kind: 'account-owned', contentEncryptionMode: 'e2ee' } }
                : change === 'label' ? { ...request, label: null } : request;
        observations.length = 0;
        await hook.rerender({ scope: change === 'scope' ? { ...scope, accountId: 'other-viewer' } : scope, requests: [changed, other] });
        expect(observations[0]).not.toHaveProperty('resource');
        if (change === 'scope') expect(observations[0]).not.toHaveProperty('other');
        if (change === 'label' || change === 'readPolicy') {
            await vi.waitFor(() => expect(hook.getCurrent()).toEqual({ resource: null, other: 'Other' }));
        }
    });

    it('withdraws retained siblings when a changed label loses its Home lifecycle', async () => {
        const scope = { serverId: 'missing-label-home', accountId: 'viewer' };
        const first = labelRequest('first', 'First');
        const other = labelRequest('other', 'Other');
        const encrypted: NonNullable<LabelRequests['requests'][number]['label']> = {
            content: { t: 'encrypted', c: 'unopened' },
            recipientEnvelope: { encryptedDataKey: 'wrapped', recipientContentPublicKeyFingerprint: 'fingerprint' },
        };
        await expect(createPrivateLabelClient(scope).open({
            binding: first.binding, label: encrypted, readPolicy: first.readPolicy,
        })).rejects.toThrow('action_home_not_found');
        const hook = await renderHook((params: LabelRequests) => useOpenedPrivateLabels(params), {
            initialProps: { scope, requests: [first, other] },
        });
        await vi.waitFor(() => expect(hook.getCurrent()).toEqual({ first: 'First', other: 'Other' }));
        await hook.rerender({ scope, requests: [{ ...first, label: encrypted }, other] });
        await vi.waitFor(() => expect(hook.getCurrent()).toEqual({}));
    });

    it('forwards Team-resource policy through the collection opener without consulting viewer mode', async () => {
        const opened = await renderHook(() => useOpenedPrivateLabels({
            scope: { serverId: 'viewer-home', accountId: 'e2ee-viewer' },
            requests: [{
                key: 'resource-1',
                binding: { entity: 'team_credential_resource', field: 'displayName', id: 'resource-1' },
                label: { content: { t: 'plain', v: 'Engineering' }, recipientEnvelope: null },
                readPolicy: { kind: 'team-resource' },
            }],
        }));

        await vi.waitFor(() => expect(opened.getCurrent()).toEqual({ 'resource-1': 'Engineering' }));
    });

    it('rejects a Plain Account-owned projection for an E2EE Account without treating a Team resource as viewer-owned', async () => {
        const binding = { entity: 'account_api_token', field: 'label', id: 'token-1' } as const;
        const plain = { content: { t: 'plain' as const, v: 'Account label' }, recipientEnvelope: null };
        const client = createPrivateLabelClientForAccountContext({
            accountId: 'viewer', isCurrent: () => true,
            resolveContentEncryptionMode: async () => 'e2ee',
            request: async () => null,
        });

        // A captured E2EE Account must not disclose an account-owned plaintext
        // projection, even though it has no key operation to perform.
        await expect(client.open({
            binding,
            label: plain,
            readPolicy: { kind: 'account-owned', contentEncryptionMode: 'e2ee' },
        })).resolves.toBeNull();

        await expect(client.open({ binding, label: { ...plain, legacyPlaintext: true },
            readPolicy: { kind: 'account-owned', contentEncryptionMode: 'e2ee' },
        })).resolves.toBe('Account label');

        // A Team resource has no viewer-mode equivalence rule: its strict stored
        // arm is decided by the Team label owner and remains readable to E2EE viewers.
        await expect(client.open({
            binding: { ...binding, entity: 'team_credential_resource', id: 'resource-1' },
            label: plain,
            readPolicy: { kind: 'team-resource' },
        })).resolves.toBe('Account label');
    });

    it('never emits a plain label when the captured E2EE mode disagrees with its census', async () => {
        const order: string[] = [];
        const client = createPrivateLabelClientForAccountContext({
            accountId: 'owner',
            isCurrent: () => true,
            resolveContentEncryptionMode: async () => {
                order.push('captured-mode');
                return 'e2ee' as const;
            },
            request: async () => {
                order.push('census');
                return { ok: true, body: { contentEncryptionMode: 'plain', recipients: [] } };
            },
        });

        const label = await client.seal({
            owner: { kind: 'account', accountId: 'owner' },
            binding: { entity: 'team_credential_resource', field: 'displayName', id: 'resource-1' },
            value: 'must-not-be-sent-as-plain',
        });

        // Census selects recipients only. The captured Account mode must still
        // be checked before any plaintext/ciphertext label is constructed.
        expect(order).toEqual(['census', 'captured-mode']);
        expect(label).toBeNull();
    });

    it('preserves captured-context retirement and cancellation while opening a label', async () => {
        const binding = { entity: 'team_credential_resource', field: 'displayName', id: 'resource-1' } as const;
        const encrypted = {
            content: { t: 'encrypted' as const, c: 'not-opened-before-key-read' },
            recipientEnvelope: { encryptedDataKey: 'opaque', recipientContentPublicKeyFingerprint: 'fingerprint' },
        };
        const retired = Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' });
        expect(isPrivateLabelLifecycleFailureV1(retired)).toBe(true);
        const retiredClient = createPrivateLabelClientForAccountContext({
            accountId: 'directory-owner', isCurrent: () => true,
            resolveContentEncryptionMode: async () => 'e2ee',
            request: async () => null,
            decryptEncryptionKey: async () => { throw retired; },
        });

        await expect(retiredClient.open({ binding, label: encrypted, readPolicy: { kind: 'team-resource' } })).rejects.toBe(retired);

        const missingHome = Object.assign(new Error('action_home_not_found'), { code: 'action_home_not_found' });
        const missingHomeClient = createPrivateLabelClientForAccountContext({
            accountId: 'directory-owner', isCurrent: () => true,
            resolveContentEncryptionMode: async () => 'e2ee',
            request: async () => null,
            decryptEncryptionKey: async () => { throw missingHome; },
        });

        // A missing Home is the same withdrawn Account custody boundary as a
        // changed Account scope; it must never degrade into an unavailable row.
        await expect(missingHomeClient.open({ binding, label: encrypted, readPolicy: { kind: 'team-resource' } })).rejects.toBe(missingHome);

        const cancellation = new AbortController();
        cancellation.abort();
        const cancelled = new DOMException('aborted', 'AbortError');
        expect(isPrivateLabelLifecycleFailureV1(cancelled, cancellation.signal)).toBe(true);
        const cancelledClient = createPrivateLabelClientForAccountContext({
            accountId: 'directory-owner', isCurrent: () => true,
            resolveContentEncryptionMode: async () => 'e2ee',
            request: async () => null,
            decryptEncryptionKey: async () => { throw cancelled; },
        });

        // The boundary observes an already-cancelled signal before it asks the
        // key holder to decrypt, so preserve the signal's canonical reason.
        await expect(cancelledClient.open({ binding, label: encrypted, readPolicy: { kind: 'team-resource' }, signal: cancellation.signal }))
            .rejects.toBe(cancellation.signal.reason);
    });

    it('does not turn an already-retired or cancelled plain-label read into an unavailable label', async () => {
        const binding = { entity: 'team_credential_resource', field: 'displayName', id: 'resource-1' } as const;
        const plain = { content: { t: 'plain' as const, v: 'Visible only while current' }, recipientEnvelope: null };
        const retiredClient = createPrivateLabelClientForAccountContext({
            accountId: 'directory-owner', isCurrent: () => false,
            resolveContentEncryptionMode: async () => 'plain', request: async () => null,
        });

        await expect(retiredClient.open({ binding, label: plain, readPolicy: { kind: 'team-resource' } })).rejects.toMatchObject({
            code: 'action_account_scope_changed',
        });

        const cancellation = new AbortController();
        cancellation.abort();
        const currentClient = createPrivateLabelClientForAccountContext({
            accountId: 'directory-owner', isCurrent: () => true,
            resolveContentEncryptionMode: async () => 'plain', request: async () => null,
        });

        await expect(currentClient.open({ binding, label: plain, readPolicy: { kind: 'team-resource' }, signal: cancellation.signal }))
            .rejects.toBe(cancellation.signal.reason);

        let currentnessChecks = 0;
        const sealingClient = createPrivateLabelClientForAccountContext({
            accountId: 'owner',
            // The context changes after the census and persisted-mode checks but
            // before the final label construction guard.
            isCurrent: () => ++currentnessChecks < 5,
            resolveContentEncryptionMode: async () => 'plain',
            request: async () => ({ ok: true, body: { contentEncryptionMode: 'plain', recipients: [] } }),
        });

        await expect(sealingClient.seal({
            owner: { kind: 'account', accountId: 'owner' }, binding, value: 'must-not-be-returned',
        })).rejects.toMatchObject({ code: 'action_account_scope_changed' });
    });

    it('uses a captured account context for a Directory-held credential and content key', async () => {
        const directoryOwner = await signedAccount('directory-owner', 59);
        const context = {
            ...signedContext('directory-owner', directoryOwner.encryption, () => [directoryOwner.row]),
            request: async (path: string, init: RequestInit) => {
                expect(path).toBe(PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH);
                expect(init.method).toBe('POST');
                return { ok: true, body: { contentEncryptionMode: 'e2ee', recipients: [directoryOwner.row] } };
            },
        } satisfies Parameters<typeof createPrivateLabelClientForAccountContext>[0];
        const client = createPrivateLabelClientForAccountContext(context);
        const binding = { entity: 'account_home', field: 'label', id: 'home-1' } as const;

        const stored = await client.seal({ owner: { kind: 'account', accountId: 'directory-owner' }, binding, value: 'Personal Home' });
        const opened = await client.open({
            binding,
            readPolicy: { kind: 'account-owned', contentEncryptionMode: 'e2ee' },
            label: {
                content: stored!.content,
                recipientEnvelope: stored!.content.t === 'encrypted' ? stored!.recipients[0]!.envelope : null,
            },
        });

        expect(stored?.content.t).toBe('encrypted');
        expect(opened).toBe('Personal Home');
    });

    it('preserves the Home seal census refusal for a captured E2EE Account', async () => {
        const client = createPrivateLabelClientForAccountContext({
            accountId: 'owner', isCurrent: () => true,
            resolveContentEncryptionMode: async () => 'e2ee',
            request: async () => ({
                ok: true,
                body: { contentEncryptionMode: 'e2ee', recipients: [{
                    ...recipient('owner', new Uint8Array(32)),
                    readiness: { status: 'unavailable', reason: 'encryption_inconsistent' },
                }] },
            }),
        });
        await expect(client.seal({
            owner: { kind: 'account', accountId: 'owner' },
            binding: { entity: 'account_home', field: 'label', id: 'home-1' },
            value: 'Personal Home',
        })).rejects.toMatchObject({ code: 'recipient_key_unavailable', reason: 'encryption_inconsistent' });
    });

    it('seals a plain Team label only after the server selected its current audience', async () => {
        const requests: Array<{ path: string; init: RequestInit }> = [];
        const client = createPrivateLabelClientForAccountContext({
            accountId: 'owner', isCurrent: () => true,
            resolveContentEncryptionMode: async () => 'plain',
            request: async (path, init) => {
                requests.push({ path, init });
                return { ok: true, body: { contentEncryptionMode: 'plain', recipients: [] } };
            },
        });
        const binding = { entity: 'team_credential_resource', field: 'displayName', id: 'resource-1' } as const;

        const label = await client.seal({ owner: { kind: 'team', teamId: 'team-1' }, binding, value: 'Production deploy' });

        expect(requests).toHaveLength(1);
        expect(requests[0]?.path).toBe(PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH);
        expect(JSON.parse(String(requests[0]?.init.body))).toEqual({ owner: { kind: 'team', teamId: 'team-1' } });
        expect(label).toEqual({ content: { t: 'plain', v: 'Production deploy' }, recipients: [] });
        await expect(client.open({ binding, label, readPolicy: { kind: 'team-resource' } })).resolves.toBe('Production deploy');
    });

    it('seals for the server census and opens only the caller recipient envelope in E2EE mode', async () => {
        const owner = await signedAccount('owner', 61);
        const client = createPrivateLabelClientForAccountContext(signedContext('owner', owner.encryption, () => [owner.row]));
        const binding = { entity: 'team_credential_resource', field: 'displayName', id: 'resource-1' } as const;

        const label = await client.seal({ owner: { kind: 'team', teamId: 'team-1' }, binding, value: 'Production deploy' });

        expect(label).toMatchObject({
            content: { t: 'encrypted' },
            recipients: [{ accountId: 'owner', envelope: expect.objectContaining({ encryptedDataKey: expect.any(String) }) }],
        });
        const readerProjection = label && label.content.t === 'encrypted'
            ? { content: label.content, recipientEnvelope: label.recipients[0]?.envelope ?? null }
            : null;
        await expect(client.open({ binding, label: readerProjection, readPolicy: { kind: 'team-resource' } })).resolves.toBe('Production deploy');
    });
});


describe('captured Action private-label opener', () => {
    it('opens an encrypted credential through its captured Account key and preserves retirement', async () => {
        const { encryption, row } = await signedAccount('owner', 66);
        const binding = { entity: 'team_credential_resource', field: 'displayName', id: 'resource-1' } as const;
        const author = createPrivateLabelClientForAccountContext(signedContext('owner', encryption, () => [row]));
        const sealed = await author.seal({ owner: { kind: 'team', teamId: 'team-1' }, binding, value: 'Work credential' });
        if (!sealed) throw new Error('test author must seal');
        const label = { content: sealed.content, recipientEnvelope: sealed.recipients[0]?.envelope ?? null };
        let current = true;
        const open = createPrivateLabelActionOpener({ accountId: 'owner', serverId: 'captured-home',
            assertCurrent: () => { if (!current) throw Object.assign(new Error('retired'), { code: 'action_account_scope_changed' }); },
            request: async () => { throw new Error('opening must not request another Home'); },
            resolveAccountEncryption: async () => ({ accountMode: 'e2ee' as const, encryption }),
        });
        await expect(open({ binding, label, readPolicy: { kind: 'team-resource' } }, { surface: 'ui', serverId: 'captured-home' }))
            .resolves.toBe('Work credential');
        await expect(open({ binding: { ...binding, id: 'wrong' }, label, readPolicy: { kind: 'team-resource' } }, {}))
            .resolves.toBeNull();
        current = false;
        await expect(open({ binding, label, readPolicy: { kind: 'team-resource' } }, {}))
            .rejects.toMatchObject({ code: 'action_account_scope_changed' });
    });
});
