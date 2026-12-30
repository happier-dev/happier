import { afterEach, describe, expect, it, vi } from 'vitest';

import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { Encryption } from '@/sync/encryption/encryption';
import { encodeBase64 } from '@/encryption/base64';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/activity/accountNoticeArtifactKindsV1';
import { ENCRYPTED_DATA_KEY_ENVELOPE_SUITES, ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';

import { decryptArtifactListItems, fetchAndApplyArtifactsList, type ArtifactDataKeyCache } from './syncArtifacts';

const fetchArtifactsMock = vi.fn();
// Only HTTP is substituted; list selection, its cursor and response admission stay real.
const request = async () => Response.json(await fetchArtifactsMock());

vi.mock('@/log', () => ({
    log: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

/**
 * Boundary-only encryption double: the artifact body/header crypto below it is the
 * real `ArtifactEncryption`. Only the account-level envelope open — the curve25519
 * work this lane is counting — is stood in for, so the counts are the contract.
 */
function createEncryptionHarness(dataKeyByEnvelope: ReadonlyMap<string, Uint8Array>) {
    const decryptEncryptionKeys = vi.fn(async (values: readonly string[], _scope?: Readonly<{ dataKeyPurpose?: string; workClass?: string }>) =>
        values.map((value) => dataKeyByEnvelope.get(value) ?? null));
    const decryptEncryptionKey = vi.fn(async (value: string, _scope?: Readonly<{ dataKeyPurpose?: string; workClass?: string }>) =>
        dataKeyByEnvelope.get(value) ?? null);
    return {
        encryption: { decryptEncryptionKeys, decryptEncryptionKey,
            beginSessionRecoveryHistoryRead: Encryption.prototype.beginSessionRecoveryHistoryRead,
            confirmsWorkflowQuestion: Encryption.prototype.confirmsWorkflowQuestion } as never,
        decryptEncryptionKeys, decryptEncryptionKey,
    };
}

async function buildArtifact(id: string, envelope: string, dataKey: Uint8Array) {
    const artifactEncryption = new ArtifactEncryption(dataKey);
    return {
        id,
        // The Home stored no kind for it.
        kindHint: null as string | null | undefined,
        ownerAccountId: 'owner', access: 'owner' as const, encryptionMode: 'e2ee' as const,
        header: await artifactEncryption.encryptHeader({ v: 1, kind: 'artifact.legacy', title: `title-${id}` } as never),
        headerVersion: 1,
        body: undefined,
        bodyVersion: undefined,
        dataEncryptionKey: envelope,
        seq: 1,
        createdAt: 0,
        updatedAt: 0,
    };
}

describe('fetchAndApplyArtifactsList artifact data-key unwrapping', () => {
    afterEach(() => {
        fetchArtifactsMock.mockReset();
    });

    it('opens opt-in list bodies through the full reader while retaining one envelope batch', async () => {
        const keyA = new Uint8Array(32).fill(1);
        const keyB = new Uint8Array(32).fill(2);
        const artifacts = await Promise.all(([['a', keyA], ['b', keyB]] as const).map(async ([id, key]) => {
            return { ...await buildArtifact(id, `env-${id}`, key),
                body: await new ArtifactEncryption(key).encryptBody({ body: `private-${id}` }), bodyVersion: 1 };
        }));
        const { encryption, decryptEncryptionKeys } = createEncryptionHarness(new Map([['env-a', keyA], ['env-b', keyB]]));
        const opened = await decryptArtifactListItems({ artifacts, encryption, artifactDataKeys: new Map(), ...{ includeBody: true } });
        expect(opened.map((row) => row?.body)).toEqual(['private-a', 'private-b']);
        expect(decryptEncryptionKeys).toHaveBeenCalledTimes(1);
    });
    it('retains readable headers beside a bad body and an unavailable per-record key in one batch', async () => {
        const keyA = new Uint8Array(32).fill(1);
        const keyB = new Uint8Array(32).fill(2);
        const valid = { ...await buildArtifact('a', 'env-a', keyA),
            body: await new ArtifactEncryption(keyA).encryptBody({ body: 'valid' }), bodyVersion: 1 };
        const badBody = { ...await buildArtifact('b', 'env-b', keyB), body: 'bad ciphertext', bodyVersion: 1 };
        const unavailableKey = await buildArtifact('c', 'env-c', keyB);
        const { encryption, decryptEncryptionKeys } = createEncryptionHarness(new Map([['env-a', keyA], ['env-b', keyB]]));
        const opened = await decryptArtifactListItems({ artifacts: [valid, badBody, unavailableKey], encryption,
            artifactDataKeys: new Map(), includeBody: true });
        expect(opened[0]).toMatchObject({ title: 'title-a', body: 'valid' });
        expect(opened[1]).toMatchObject({ title: 'title-b', rawHeader: { title: 'title-b' }, isDecrypted: true });
        expect(opened[1]?.body).toBeUndefined();
        expect(opened[2]?.isDecrypted).toBe(false);
        // Only the row that didn't open is tried for the other purposes, once each.
        const [first, ...later] = decryptEncryptionKeys.mock.calls;
        expect(first![0]).toEqual(['env-a', 'env-b', 'env-c']);
        expect(later.every(([envelopes]) => envelopes.length === 1 && envelopes[0] === 'env-c')).toBe(true);
        const purposes = decryptEncryptionKeys.mock.calls.map(([, scope]) => scope?.dataKeyPurpose);
        expect(new Set(purposes).size).toBe(purposes.length);
    });

    it('opens a Home-sealed Account notice key with the notice purpose', async () => {
        // After rotation the Home wraps notice keys OTHER to the current PQ key; only a purpose-bound open reads them.
        const otherBytes = new Uint8Array(ENCRYPTED_DATA_KEY_ENVELOPE_SUITES[ENCRYPTED_DATA_KEY_OTHER_TAG].bytes);
        otherBytes[0] = ENCRYPTED_DATA_KEY_OTHER_TAG;
        const otherEnvelope = encodeBase64(otherBytes);
        const key = new Uint8Array(32).fill(5);
        const notice = { ...await buildArtifact('n', otherEnvelope, key), kindHint: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 };
        const { encryption, decryptEncryptionKeys, decryptEncryptionKey } = createEncryptionHarness(new Map());
        decryptEncryptionKeys.mockImplementation(async (values, scope) =>
            values.map((value) =>
                value === otherEnvelope && scope?.dataKeyPurpose === 'account-notice' && scope.workClass === 'interactive' ? key : null));
        const opened = await decryptArtifactListItems({ artifacts: [notice], encryption, artifactDataKeys: new Map() });
        expect(opened[0]).toMatchObject({ isDecrypted: true, title: 'title-n' });
        expect(decryptEncryptionKey).not.toHaveBeenCalled();
    });

    it('opens Reviews in one batch for their own purpose, older ones like every other item, and remembers which it was', async () => {
        const keys = new Map([['new-review', 'review'], ['older-review', 'artifact'], ['named', 'artifact'], ['unlisted-review', 'review']]
            .map(([id, purpose], index) => [`envelope-${id}`, { id: id!, purpose: purpose!, key: new Uint8Array(32).fill(index + 1) }]));
        const artifacts = await Promise.all([...keys].map(async ([envelope, { id, key }]) => ({ ...await buildArtifact(id, envelope, key),
            ...(id === 'named' ? { kindHint: 'workflow-definition.v1' } : id === 'unlisted-review' ? { kindHint: undefined } : { kindHint: 'review.v1' }) })));
        const { encryption, decryptEncryptionKeys } = createEncryptionHarness(new Map());
        decryptEncryptionKeys.mockImplementation(async (values, scope) => values.map(value => {
            const row = keys.get(value)!;
            return row.purpose === scope?.dataKeyPurpose ? row.key : null;
        }));
        const artifactDataKeys: ArtifactDataKeyCache = new Map();
        const opened = await decryptArtifactListItems({ artifacts, encryption, artifactDataKeys });
        expect(opened.map(item => item.isDecrypted)).toEqual([true, true, true, true]);
        expect(decryptEncryptionKeys.mock.calls.map(([values, scope]) => [scope?.dataKeyPurpose, values])).toEqual([
            ['review', ['envelope-new-review', 'envelope-older-review']], ['library-item', ['envelope-named']],
            ['artifact', ['envelope-unlisted-review']], ['artifact', ['envelope-older-review', 'envelope-named']],
            ['library-item', ['envelope-unlisted-review']], ['review', ['envelope-unlisted-review']]]);
        expect(Object.fromEntries([...artifactDataKeys].map(([id, entry]) => [id, entry.purpose]))).toEqual({
            'new-review': 'review', 'older-review': 'artifact', named: 'artifact', 'unlisted-review': 'review' });
    });

    it('opens an unchanged list header once across refreshes and reopens a revised one', async () => {
        const key = new Uint8Array(32).fill(1);
        const artifact = await buildArtifact('a', 'env-a', key);
        const { encryption } = createEncryptionHarness(new Map([['env-a', key]]));
        const artifactDataKeys: ArtifactDataKeyCache = new Map();
        const openHeader = vi.spyOn(ArtifactEncryption.prototype, 'decryptHeaderRaw');
        try {
            await decryptArtifactListItems({ artifacts: [artifact], encryption, artifactDataKeys });
            const refreshed = await decryptArtifactListItems({ artifacts: [artifact], encryption, artifactDataKeys });
            expect(refreshed[0]).toMatchObject({ isDecrypted: true, title: 'title-a' });
            expect(openHeader).toHaveBeenCalledTimes(1);

            const revised = { ...artifact, headerVersion: 2,
                header: await new ArtifactEncryption(key).encryptHeader({ v: 1, kind: 'artifact.legacy', title: 'renamed' } as never) };
            const reopened = await decryptArtifactListItems({ artifacts: [revised], encryption, artifactDataKeys });
            expect(reopened[0]).toMatchObject({ isDecrypted: true, title: 'renamed' });
            expect(openHeader).toHaveBeenCalledTimes(2);
        } finally {
            openHeader.mockRestore();
        }
    });

    it('opens every artifact envelope in one batch instead of one call per artifact', async () => {
        const keyA = new Uint8Array(32).fill(1);
        const keyB = new Uint8Array(32).fill(2);
        const keyC = new Uint8Array(32).fill(3);
        fetchArtifactsMock.mockResolvedValue([
            await buildArtifact('a', 'env-a', keyA),
            await buildArtifact('b', 'env-b', keyB),
            await buildArtifact('c', 'env-c', keyC),
        ]);
        const { encryption, decryptEncryptionKeys } = createEncryptionHarness(new Map([
            ['env-a', keyA],
            ['env-b', keyB],
            ['env-c', keyC],
        ]));
        const artifactDataKeys: ArtifactDataKeyCache = new Map();
        const applyArtifacts = vi.fn();

        await fetchAndApplyArtifactsList({ credentials: { token: 't', secret: 's' } as never, request, encryption, artifactDataKeys, applyArtifacts });

        expect(decryptEncryptionKeys).toHaveBeenCalledTimes(1);
        expect(decryptEncryptionKeys.mock.calls[0]![0]).toEqual(['env-a', 'env-b', 'env-c']);
        // Equal updatedAt rows apply in the transport keyset order (updatedAt desc, id desc; 7c4980006c).
        expect(applyArtifacts.mock.calls[0]![0].map((artifact: { title: string }) => artifact.title))
            .toEqual(['title-c', 'title-b', 'title-a']);
    });

    it('opens cold content and private attribution envelopes through their declared purpose batches', async () => {
        const key = new Uint8Array(32).fill(1);
        const artifacts = await Promise.all(['a', 'b'].map(async id => ({
            ...await buildArtifact(id, `content-${id}`, key), provenanceDataEncryptionKey: `provenance-${id}`,
        })));
        const { encryption, decryptEncryptionKeys, decryptEncryptionKey } = createEncryptionHarness(new Map(
            artifacts.flatMap(row => [[row.dataEncryptionKey, key], [row.provenanceDataEncryptionKey, key]] as const),
        ));
        const artifactDataKeys: ArtifactDataKeyCache = new Map();
        const opened = await decryptArtifactListItems({ artifacts, encryption, artifactDataKeys });
        expect(opened.map(row => row?.title)).toEqual(['title-a', 'title-b']);
        expect(decryptEncryptionKey).not.toHaveBeenCalled();
        expect(decryptEncryptionKeys).toHaveBeenCalledTimes(2);
        expect(decryptEncryptionKeys.mock.calls).toMatchObject([
            [['content-a', 'content-b'], { dataKeyPurpose: 'artifact' }],
            [['provenance-a', 'provenance-b'], { dataKeyPurpose: 'artifact-provenance' }],
        ]);
        await decryptArtifactListItems({ artifacts, encryption, artifactDataKeys });
        expect(decryptEncryptionKeys).toHaveBeenCalledTimes(2);
    });

    it('does not re-open an envelope whose unwrapped key is already cached', async () => {
        const keyA = new Uint8Array(32).fill(1);
        const keyB = new Uint8Array(32).fill(2);
        fetchArtifactsMock.mockResolvedValue([
            await buildArtifact('a', 'env-a', keyA),
            await buildArtifact('b', 'env-b', keyB),
        ]);
        const { encryption, decryptEncryptionKeys } = createEncryptionHarness(new Map([
            ['env-a', keyA],
            ['env-b', keyB],
        ]));
        const artifactDataKeys: ArtifactDataKeyCache = new Map();
        const applyArtifacts = vi.fn();
        const params = { credentials: { token: 't', secret: 's' } as never, request, encryption, artifactDataKeys, applyArtifacts };

        await fetchAndApplyArtifactsList(params);
        await fetchAndApplyArtifactsList(params);

        expect(decryptEncryptionKeys).toHaveBeenCalledTimes(1);
        expect(applyArtifacts).toHaveBeenCalledTimes(2);
        expect(applyArtifacts.mock.calls[1]![0].map((artifact: { title: string }) => artifact.title))
            .toEqual(['title-b', 'title-a']);
    });

    it('re-opens only the artifact whose envelope rotated', async () => {
        const keyA = new Uint8Array(32).fill(1);
        const keyB = new Uint8Array(32).fill(2);
        const rotatedKeyB = new Uint8Array(32).fill(7);
        const { encryption, decryptEncryptionKeys } = createEncryptionHarness(new Map([
            ['env-a', keyA],
            ['env-b', keyB],
            ['env-b-rotated', rotatedKeyB],
        ]));
        const artifactDataKeys: ArtifactDataKeyCache = new Map();
        const applyArtifacts = vi.fn();
        const params = { credentials: { token: 't', secret: 's' } as never, request, encryption, artifactDataKeys, applyArtifacts };

        fetchArtifactsMock.mockResolvedValue([
            await buildArtifact('a', 'env-a', keyA),
            await buildArtifact('b', 'env-b', keyB),
        ]);
        await fetchAndApplyArtifactsList(params);

        fetchArtifactsMock.mockResolvedValue([
            await buildArtifact('a', 'env-a', keyA),
            await buildArtifact('b', 'env-b-rotated', rotatedKeyB),
        ]);
        await fetchAndApplyArtifactsList(params);

        expect(decryptEncryptionKeys).toHaveBeenCalledTimes(2);
        expect(decryptEncryptionKeys.mock.calls[1]![0]).toEqual(['env-b-rotated']);
        expect(applyArtifacts.mock.calls[1]![0].map((artifact: { title: string }) => artifact.title))
            .toEqual(['title-b', 'title-a']);
    });

    it('drops the cached key when a rotated envelope fails to open', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const keyA = new Uint8Array(32).fill(1);
        const { encryption, decryptEncryptionKeys } = createEncryptionHarness(new Map([['env-a', keyA]]));
        const artifactDataKeys: ArtifactDataKeyCache = new Map();
        const applyArtifacts = vi.fn();
        const params = { credentials: { token: 't', secret: 's' } as never, request, encryption, artifactDataKeys, applyArtifacts };

        fetchArtifactsMock.mockResolvedValue([await buildArtifact('a', 'env-a', keyA)]);
        await fetchAndApplyArtifactsList(params);
        expect(artifactDataKeys.get('a')).toMatchObject({ envelope: 'env-a' });

        fetchArtifactsMock.mockResolvedValue([await buildArtifact('a', 'env-a-rotated', keyA)]);
        await fetchAndApplyArtifactsList(params);

        expect(decryptEncryptionKeys.mock.calls[0]![0]).toEqual(['env-a']);
        expect(decryptEncryptionKeys.mock.calls.slice(1).map(([envelopes]) => envelopes)).toContainEqual(['env-a-rotated']);
        expect(artifactDataKeys.has('a')).toBe(false);
        // ../dev keeps the row and surfaces it as locked rather than dropping it.
        expect(applyArtifacts.mock.calls[1]![0]).toMatchObject([
            { id: 'a', isDecrypted: false },
        ]);
        consoleError.mockRestore();
    });
});
