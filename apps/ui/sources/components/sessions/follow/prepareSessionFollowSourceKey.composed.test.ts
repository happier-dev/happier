import { MachineSessionFollowSourceGrantV1Schema, machineSecretGrantXWingContextV1, openMachineSecretGrantBoxV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openMachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { bindSessionFollowGuestSourceKeyPathV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceKeyPreparationV1';
import { installationRecipientAnswerFixture, installationXWingSeedFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { expect, it, vi } from 'vitest';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPredecessorSessionOwnerWriteContentFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { createSessionDataKeyCipher } from '@/sync/encryption/sessionDataKeyCipher';
import { createSessionCreateOrLoad } from '@/sync/domains/session/hostedSystemSession';
import { storage } from '@/sync/domains/state/storage';
import { createFakeCryptoWorker } from '@/sync/encryption/nativeCryptoWorker/fakeCryptoWorker';
import type { NativeCryptoWorkerDataKeyEnvelopeRequest } from '@/sync/encryption/nativeCryptoWorker/types';
import { resolveScopedAccountEncryption } from '@/sync/encryption/scopedAccountEncryption';

import { prepareSessionFollowSourceKey } from '@/components/sessions/follow/prepareSessionFollowSourceKey';

it.each(['current', 'unrelated-key', 'offline-guest', 'guest-destination-key-changed', 'old-home', 'source-forbidden'] as const)('prepares Follow from the served source (%s)', async (mode) => {
    const homes = createHomeGovernanceHarness();
    const request = createSessionReadBatchFetchBoundary(homes.request);
    const restoreState = storage.getState();
    const serverUrl = 'https://follow-source.test';
    const accountId = 'follow-owner';
    const homeId = 'srv_follow_source';
    const secret = new Uint8Array(32).fill(13);
    const credentials = { token: createAccountTokenForTests(accountId), secret: Buffer.from(secret).toString('base64url') };
    installHomeGovernanceBoundaries({ ...homes, request });
    installDisconnectedServerSocketBoundary();
    const serverId = await homes.addHome({ name: 'Follow', serverUrl, accountId, credentials, accountEncryptionMode: 'e2ee', serverIdentityId: homeId });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createLegacyAccountEncryptionCurrentnessFixture({ secret }) });
    homes.answer(serverId, 'POST /v1/sessions', { select: input => {
        if (!input || typeof input !== 'object' || !('sharedMetadata' in input)) throw new Error('Expected Session birth');
        if (!('preparedFinalSessionId' in input) || typeof input.preparedFinalSessionId !== 'string') throw new Error('Expected a prepared Session id');
        const sharedMetadata = input.sharedMetadata;
        if (!sharedMetadata || typeof sharedMetadata !== 'object' || !('ciphertext' in sharedMetadata)) throw new Error('Expected encrypted Session metadata');
        const body = V2SessionByIdResponseSchema.parse({ session: {
            ...input, id: input.preparedFinalSessionId, seq: 0, createdAt: 1, updatedAt: 1, active: false, activeAt: 1,
            metadata: sharedMetadata.ciphertext, metadataVersion: 0, agentStateVersion: 0, share: null,
        } });
        homes.answer(serverId, `/v2/sessions/${body.session.id}`, { body });
        return { body: { ...body, created: true } };
    } });
    const restored = await restoreServerAccountForTest({ serverUrl, accountId, credentials, request, serverIdentityId: homeId });
    try {
        await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true));
        const createSession = async (tag: string) => createSessionCreateOrLoad({
            credentials, accountMode: 'e2ee', encryption: await createEncryptionFromAuthCredentials(credentials),
            accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('e2ee', credentials),
            selfBirthTarget: { machineId: 'source-machine', installationId: 'source-installation' },
            tag, metadata: { name: tag }, randomBytes: getRandomBytes, assertCurrent: () => {},
            request: (path, init) => request(new URL(path, serverUrl).href, init),
        });
        const { session } = await createSession('source');
        if (!session.dataEncryptionKey || readEncryptedDataKeyEnvelopeV1Base64Tag(session.dataEncryptionKey) !== ENCRYPTED_DATA_KEY_SELF_TAG) {
            throw new Error('The Session writer did not publish a current source envelope');
        }
        // A Runner without Follow support reports that limitation after the source opens.
        const isGuest = mode === 'offline-guest' || mode === 'guest-destination-key-changed' || mode === 'old-home' || mode === 'source-forbidden';
        const custodianAccountId = 'runner-owner';
        const installationId = 'runner-installation';
        const runner = isGuest
            ? createMachineFixture({ id: 'runner', kind: 'persistent', active: false, installationId, metadata: null,
                availability: { kind: 'locked', reason: 'encryption_material_unavailable' },
                access: { role: 'use', resourceMode: 'e2ee', accessState: 'ready',
                    custodian: { accountId: custodianAccountId, displayName: 'Owner' } },
            })
            : createMachineFixture({ id: 'runner', kind: 'ephemeral_session_runner' });
        const destinationRecord = mode === 'offline-guest' || mode === 'guest-destination-key-changed'
            ? (await createSession('destination')).session : null;
        const destination = createSessionFixture({ id: destinationRecord?.id ?? 'destination', serverId, ownerAccountId: accountId,
            metadata: { host: 'runner', machineId: runner.id,
                ...(isGuest ? { sessionDirectoryV1: { v: 1, kind: 'managed' } } : { path: '/workspace' }) } });
        storage.setState(state => ({
            sessions: { ...state.sessions, [destination.id]: destination },
            machineListByServerId: { ...state.machineListByServerId, [serverId]: [runner] },
            machineListStatusByServerId: { ...state.machineListStatusByServerId, [serverId]: 'idle' },
        }));
        const input = { serverId, sourceSessionId: session.id, destinationSessionId: destination.id };
        if (isGuest) {
            const path = bindSessionFollowGuestSourceKeyPathV1(input);
            const get = expect.objectContaining({ serverId, method: 'GET', token: credentials.token });
            if (mode === 'old-home' || mode === 'source-forbidden') {
                homes.answer(serverId, 'GET ' + path, mode === 'old-home'
                    ? { status: 404 }
                    : { status: 403, body: { error: 'session_follow_source_forbidden' } });
                await expect(prepareSessionFollowSourceKey(input)).resolves.toEqual(mode === 'old-home'
                    ? { kind: 'waiting', reason: 'runner_key_unavailable' }
                    : { kind: 'waiting', reason: 'source_key_unavailable', cause: 'session_follow_source_forbidden' });
                expect(homes.requests.filter(request => request.path === path)).toEqual([get]);
                return;
            }

            const keys = deriveEd25519KeyPair(new Uint8Array(32).fill(9));
            const installationRecipient = { ...installationRecipientAnswerFixture(keys, installationId), accessClass: 'full' };
            const attachedAt = 123;
            homes.answer(serverId, 'GET ' + path, { body: { v: 1, outcome: 'recipient', homeId, requesterAccountId: accountId,
                custodianAccountId, machineId: runner.id, installationId, attachedAt, installationRecipient } });
            homes.answer(serverId, 'PUT ' + path, { body: { v: 1, outcome: 'installed' } });
            if (mode === 'guest-destination-key-changed' && destinationRecord) {
                homes.answer(serverId, `/v2/sessions/${destination.id}`, { body: { session: {
                    ...destinationRecord, dataEncryptionKey: session.dataEncryptionKey, metadata: session.metadata,
                } } });
                await expect(prepareSessionFollowSourceKey(input)).resolves.toEqual({ kind: 'waiting', reason: 'runner_key_unavailable' });
                expect(homes.requests.filter(request => request.path === path)).toEqual([get]);
                return;
            }
            await expect(prepareSessionFollowSourceKey(input)).resolves.toEqual({ kind: 'prepared' });
            const requests = homes.requests.filter(request => request.path === path);
            expect(requests).toEqual([get, expect.objectContaining({ serverId, method: 'PUT', token: credentials.token })]);
            expect(MachineSessionFollowSourceGrantV1Schema.safeParse(requests[1]?.input).success).toBe(true);
            const grant = MachineSessionFollowSourceGrantV1Schema.parse(requests[1]?.input);
            expect(grant).toMatchObject({ installationId, credential: { attachedAt, sourceSessionId: session.id } });
            const installationXWingSeed = installationXWingSeedFixture(keys.publicKey);
            const issuer = { homeId, accountId };
            const outer = await openMachineSecretGrantBoxV1({
                sealedContent: grant.sealedContent, recipientXWingSeed: installationXWingSeed,
                context: machineSecretGrantXWingContextV1(grant, issuer),
            });
            expect(outer !== null).toBe(true);
            expect(() => JSON.parse(new TextDecoder().decode(outer!))).toThrow(SyntaxError);
            const accountEncryption = await resolveScopedAccountEncryption({ serverId, serverUrl, credentials });
            const sourceDataKey = await accountEncryption?.decryptEncryptionKey(session.dataEncryptionKey, {
                serverId, accountId, sessionId: session.id, dataKeyPurpose: 'session', currentDataKeyOnly: true,
            });
            const destinationDataKey = destinationRecord?.dataEncryptionKey && await accountEncryption?.decryptEncryptionKey(
                destinationRecord.dataEncryptionKey, { serverId, accountId, sessionId: destination.id,
                    dataKeyPurpose: 'session', currentDataKeyOnly: true },
            );
            if (!sourceDataKey || !destinationDataKey) throw new Error('Expected the authored Session keys');
            const opened = await openMachineSessionSecretGrantV1({ issuer, grant, installationXWingSeed, installationId,
                sessionId: destination.id, machineId: runner.id, sessionCipher: createSessionDataKeyCipher(destinationDataKey) });
            expect(opened?.kind === 'followSource' && opened.sourceDataEncryptionKeyBase64 === encodeBase64(sourceDataKey)).toBe(true);
            return;
        }
        if (mode === 'unrelated-key') {
            await expect(prepareSessionFollowSourceKey(input)).resolves.toEqual({ kind: 'waiting', reason: 'unsupported' });
            const { session: other } = await createSession('other');
            homes.answer(serverId, `/v2/sessions/${session.id}`, { body: { session: {
                ...session, dataEncryptionKey: other.dataEncryptionKey, metadata: other.metadata,
            } } });
            await expect(prepareSessionFollowSourceKey(input)).resolves.toEqual({ kind: 'waiting', reason: 'source_key_unavailable' });
            return;
        }
        const encryption = await resolveScopedAccountEncryption({ serverId, serverUrl, credentials });
        if (!encryption) throw new Error('Expected the scoped Account opener');
        const worker = createFakeCryptoWorker();
        const opening = createDeferred<NativeCryptoWorkerDataKeyEnvelopeRequest>();
        const releaseWorker = createDeferred<void>();
        encryption.configureNativeCryptoWorker({ routing: { mode: 'require', minPayloadBytes: 0 }, worker: {
            ...worker,
            async decryptDataKeyEnvelopeV1(request) {
                opening.resolve(request);
                await releaseWorker.promise;
                return await worker.decryptDataKeyEnvelopeV1(request);
            },
        } });
        const abort = new AbortController();
        let settled = false;
        const follow = prepareSessionFollowSourceKey({ ...input, signal: abort.signal })
            .then(result => ({ result }), (error: unknown) => ({ error }))
            .finally(() => { settled = true; });
        try {
            const request = await Promise.race([opening.promise, follow.then(() => { throw new Error('Follow returned before opening the Session envelope'); })]);
            expect(request).toMatchObject({ scope: { serverId: homeId, accountId }, workClass: 'interactive' });
            abort.abort();
            await vi.waitFor(() => expect(settled, 'the cancelled Follow releases its opening while the worker is held').toBe(true));
            await expect(follow).resolves.toMatchObject({ error: { name: 'AbortError' } });
        } finally {
            releaseWorker.resolve();
            await follow;
        }
        await expect(prepareSessionFollowSourceKey(input))
            .resolves.toEqual({ kind: 'waiting', reason: 'unsupported' });
    } finally {
        await restored.dispose();
        await homes.reset();
        storage.setState(restoreState, true);
    }
});
