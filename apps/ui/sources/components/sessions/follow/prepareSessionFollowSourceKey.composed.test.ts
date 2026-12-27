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
import { createSessionCreateOrLoad } from '@/sync/domains/session/hostedSystemSession';
import { storage } from '@/sync/domains/state/storage';
import { createFakeCryptoWorker } from '@/sync/encryption/nativeCryptoWorker/fakeCryptoWorker';
import type { NativeCryptoWorkerDataKeyEnvelopeRequest } from '@/sync/encryption/nativeCryptoWorker/types';
import { resolveScopedAccountEncryption } from '@/sync/encryption/scopedAccountEncryption';

import { prepareSessionFollowSourceKey } from '@/components/sessions/follow/prepareSessionFollowSourceKey';

it.each(['current', 'unrelated-key'] as const)('prepares Follow from the served source (%s)', async (mode) => {
    const homes = createHomeGovernanceHarness();
    const request = createSessionReadBatchFetchBoundary(homes.request);
    const restoreState = storage.getState();
    const serverUrl = 'https://follow-source.test';
    const accountId = 'follow-owner';
    const secret = new Uint8Array(32).fill(13);
    const credentials = { token: createAccountTokenForTests(accountId), secret: Buffer.from(secret).toString('base64url') };
    installHomeGovernanceBoundaries({ ...homes, request });
    installDisconnectedServerSocketBoundary();
    const serverId = await homes.addHome({ name: 'Follow', serverUrl, accountId, credentials, accountEncryptionMode: 'e2ee' });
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
    const restored = await restoreServerAccountForTest({ serverUrl, accountId, credentials, request });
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
        const runner = createMachineFixture({ id: 'runner', kind: 'ephemeral_session_runner' });
        const destination = createSessionFixture({ id: 'destination', serverId, ownerAccountId: accountId,
            metadata: { path: '/workspace', host: 'runner', machineId: runner.id } });
        storage.setState(state => ({
            sessions: { ...state.sessions, [destination.id]: destination },
            machineListByServerId: { ...state.machineListByServerId, [serverId]: [runner] },
            machineListStatusByServerId: { ...state.machineListStatusByServerId, [serverId]: 'idle' },
        }));
        const input = { serverId, sourceSessionId: session.id, destinationSessionId: destination.id };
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
            expect(request).toMatchObject({ scope: { serverId, accountId }, workClass: 'interactive' });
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
