import { afterEach, describe, expect, it } from 'vitest';
import nacl from 'tweetnacl';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { adoptHomeProfile, resolveServerProfileScopeIdForIdentifier, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { setRuntimeFetch, resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createSocketAccountEncryptionObservation, invalidateAccountEncryptionModeCache, invalidateAccountEncryptionModeCacheForChanges } from '@/sync/api/account/apiAccountEncryptionMode';
import { encodeBase64 } from '@/encryption/base64';
import { createFakeCryptoWorker } from './nativeCryptoWorker/fakeCryptoWorker';
import { resolveScopedAccountEncryption } from './scopedAccountEncryption';
import { DataKeyOpeningCancelledError } from './dataKeyOpenings';
import { AccountEncryptionMaterialUnavailableError } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1, computeAccountRecoveryHistoryDigestV1, createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { clearRecoverySelectedResealHistory, sealAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { openApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { projectSessionDisplayV1, sealSessionOwnerDisplayEnvelopeV1, sealSessionSharedDisplayEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplayEnvelopesV1';
import { deriveAccountSigningPublicKey } from '@/auth/flows/challenge';
import { Encryption, deriveLegacyAccountContentKey } from './encryption';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { prepareApiTokenEncryptionAccess } from '@/sync/ops/account/prepareApiTokenEncryptionAccess';


afterEach(() => { invalidateAccountEncryptionModeCache(); resetRuntimeFetch(); });

describe('Home Account encryption material lifetime', () => {
    it.each(['Session history', 'API token reissue'] as const)('admits rotated current custody for %s', async (journey) => {
        const locks = installWebLockManagerMock();
        const oldSecret = new Uint8Array(32).fill(54);
        const currentSecret = new Uint8Array(32).fill(55);
        const accountId = 'rotated-material-account';
        const homeId = 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z';
        const url = 'https://rotated-material.example.test';
        const claims = btoa(JSON.stringify({ sub: accountId }));
        const token = `e30.${claims}.signature`;
        const pairedToken = `e30.${claims}.paired-signature`;
        const locator = deriveAccountSigningPublicKey(oldSecret);
        const root = deriveAccountContentRootV2(currentSecret);
        const oldRoot = deriveAccountContentRootV2(oldSecret);
        const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(root));
        const legacyContentKey = await deriveLegacyAccountContentKey(oldSecret);
        const keyPair = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(59));
        const pairedCredentials = {
            token: pairedToken,
            encryption: { type: 'dataKey' as const, publicKey: encodeBase64(keyPair.publicKey, 'base64'),
                machineKey: encodeBase64(keyPair.secretKey, 'base64'), contentRoot: encodeBase64(root, 'base64') },
        };
        const accountCurrentness = { ...createLegacyAccountEncryptionCurrentnessFixture({ secret: oldSecret }),
            accountScopedWriteV2At: 2, signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(locator),
            rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(recipient.publicKey) };
        const credentials = {
            token,
            secret: encodeBase64(currentSecret, 'base64url'),
            recoveryLocator: encodeBase64(locator, 'base64url'),
            legacyContentKey: encodeBase64(legacyContentKey, 'base64url'),
        };
        const capsule = sealAccountRecoveryHistoryV1({ scope: { homeId, accountId, locator },
            recoverySecret: currentSecret, legacyContentKey, legacySecretboxKey: oldSecret,
            predecessorContentRoots: [oldRoot], randomBytes: getRandomBytes });
        const signingSeed = deriveAccountSigningSeedV2(currentSecret);
        const binding = { v: 2 as const, homeId, accountId, ed25519Pk: credentials.recoveryLocator,
            mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url'),
            xWingDraft11Pk: encodeBase64(recipient.publicKey, 'base64url'),
            previousBindingDigest: encodeBase64(new Uint8Array(32).fill(7), 'base64url'),
            historyDigest: computeAccountRecoveryHistoryDigestV1(capsule), expectedPasswordRevision: null, passwordEnvelopeDigest: null };
        const signature = await signAccountMlDsa65(createAccountRecoveryRotationPossessionSigningInputV1(binding), signingSeed, getRandomBytes);
        const requests: string[] = [];
        let historyCapsule = encodeBase64(capsule, 'base64url');
        setRuntimeFetch(async (input, init) => {
            const path = new URL(String(input)).pathname;
            requests.push(path);
            if (path === '/v1/account/encryption/currentness') {
                return Response.json(accountCurrentness);
            }
            if (path === ACCOUNT_RECOVERY_HISTORY_PATH_V1) {
                expect(init?.method).toBe('POST');
                const authorization = new Headers(init?.headers).get('authorization');
                const paired = authorization === `Bearer ${pairedToken}`;
                expect(authorization).toBe(`Bearer ${paired ? pairedToken : token}`);
                expect(JSON.parse(String(init?.body))).toEqual(paired ? { homeId, accountId }
                    : { homeId, accountId, locator: credentials.recoveryLocator });
                return Response.json({ binding, possessionSignature: encodeBase64(signature, 'base64url'), historyCapsule });
            }
            return new Response(null, { status: 404 });
        });
        try {
            const home = await adoptHomeProfile({ source: 'manual',
                descriptor: { v: 1, revision: 1, homeServerIdentityId: homeId, canonicalServerUrl: url,
                    endpoints: [{ kind: 'https', url }] } });
            if (journey === 'API token reissue') {
                const tokenContext = { serverIdentityId: homeId, accountId, tokenId: '11111111-1111-4111-8111-111111111111' };
                const issuance = { credentials: pairedCredentials, currentness: accountCurrentness,
                    serverId: home.id, serverUrl: url, ...tokenContext };
                const prepared = await prepareApiTokenEncryptionAccess(issuance);
                expect(await openApiTokenEncryptionAccessV2({
                    context: { ...tokenContext, contentPublicKey: encodeBase64(nacl.box.keyPair.fromSecretKey(legacyContentKey).publicKey),
                        accountXWingPublicKey: binding.xWingDraft11Pk },
                    wrappingSecret: prepared.wrappingSecret, encryptionAccess: prepared.encryptionAccess,
                })).toEqual({ contentPrivateKey: legacyContentKey, contentRoot: root });
                historyCapsule = encodeBase64(new Uint8Array(capsule.length).fill(1), 'base64url');
                await expect(prepareApiTokenEncryptionAccess(issuance)).rejects.toThrow('api_token_encryption_not_ready');
                return;
            }
            const encryption = await resolveScopedAccountEncryption({ serverId: home.id, serverUrl: url, credentials });
            if (!encryption) throw new Error('Current recovery custody did not resolve');
            const dataKey = new Uint8Array(32).fill(81);
            const demand = { dataKeyPurpose: 'session' as const, workClass: 'interactive' as const };
            const self = (contentRoot: Uint8Array) => encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                suite: 'self', dataKey, purpose: 'session', contentRoot, randomBytes: getRandomBytes,
            }));
            expect(await encryption.decryptEncryptionKey(self(root), demand)).toEqual(dataKey);
            expect(requests).toEqual(['/v1/account/encryption/currentness']);
            const { storage } = await import('@/sync/domains/state/storage');
            const { fetchAndApplySessions } = await import('@/sync/engine/sessions/sessionSnapshot');
            const { createPlainSessionCurrentProjectionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
            const { createCompactSessionListRowFixture } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
            const { fetchAndApplySessionById } = await import('@/sync/engine/sessions/sessionById');
            const { getScopedSessionByIdEncryption } = await import('@/sync/runtime/orchestration/serverScopedRpc/fetchSessionByIdWithServerScope');
            const createOwnerRow = async (id: string, generation: 'v1' | 'previous-root' | 'current') => {
                const ownerMetadata = { v: 1 as const, workspace: { name: id, path: `/workspace/${id}` } };
                const sharedMetadata = { v: 1 as const, summary: { text: 'Shared Session title', updatedAt: 3 } };
                const facts = projectSessionDisplayV1({ ownerMetadata, sharedMetadata });
                const material = generation === 'v1' ? { type: 'legacy' as const, secret: oldSecret }
                    : { type: 'contentRoot' as const, contentRoot: generation === 'current' ? root : oldRoot };
                const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: generation === 'v1' ? null : 2 });
                const openedSharedDisplay = await sealSessionSharedDisplayEnvelopeV1({ sessionMode: 'plain', display: facts.shared });
                const openedOwnerDisplay = sealSessionOwnerDisplayEnvelopeV1({
                    accountMode: 'e2ee', display: facts.owner!, material, writePolicy, randomBytes: getRandomBytes,
                });
                if (!openedSharedDisplay.ok || !openedOwnerDisplay.ok) throw new Error('Expected typed Session display fixtures');
                return { ...createPlainSessionCurrentProjectionRecordFixture({ id, metadataVersion: 3 }),
                    metadata: JSON.stringify(sharedMetadata),
                    ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ ownerMetadata, material, writePolicy, randomBytes: getRandomBytes }),
                    displayProjectionV1: { v: 1 as const, metadataLayoutVersion: 1 as const, sourceMetadataVersion: 3,
                        shared: openedSharedDisplay.envelope, owner: openedOwnerDisplay.envelope } };
            };
            const currentRow = await createOwnerRow('current-owner', 'current');
            const retainedV1 = await createOwnerRow('retained-owner-v1', 'v1');
            const retainedV2 = await createOwnerRow('retained-owner-v2', 'previous-root');
            const homeScopeId = resolveServerProfileScopeIdForIdentifier(home.id);
            const readRow = (id: string) => storage.getState().sessionListRowsByServerId[homeScopeId]?.[id];
            const readList = async (rows: readonly (typeof currentRow)[]) => {
                await fetchAndApplySessions({ serverId: home.id, credentials, encryption, accountCurrentness,
                    sessionDataKeys: new Map(), contentDemand: 'list-display', sessionListBackgroundHydrationMaxRows: 0,
                    request: async path => path.startsWith('/v2/sessions?')
                        ? Response.json({ sessions: rows.map(createCompactSessionListRowFixture), nextCursor: null, hasNext: false })
                        : new Response(null, { status: 404 }),
                    getCurrentSessionListRenderable: readRow,
                    applySessionListRenderables: visible => storage.getState().applyServerScopedSessionListRows(home.id, visible, { source: 'ordinary', mode: 'replace' }),
                    applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(home.id, patches),
                    applySessions: () => {}, log: { log: () => {} },
                });
                return rows.map(row => readRow(row.id)?.metadata?.name);
            };
            const beforeSessionOwnerReads = requests.length;
            await expect(readList([currentRow])).resolves.toEqual(['current-owner']);
            expect(requests.slice(beforeSessionOwnerReads)).toEqual([]);
            await expect(readList([retainedV1, retainedV2, currentRow])).resolves.toEqual([
                'retained-owner-v1', 'retained-owner-v2', 'current-owner',
            ]);
            expect(requests.slice(beforeSessionOwnerReads)).toEqual([ACCOUNT_RECOVERY_HISTORY_PATH_V1]);
            await expect(fetchAndApplySessionById({
                sessionId: retainedV1.id, credentials, accountCurrentness, encryption: getScopedSessionByIdEncryption(encryption),
                sessionDataKeys: new Map(), request: async () => Response.json({ session: retainedV1 }),
                applySessions: () => {}, log: { log: () => {} },
            })).resolves.toMatchObject({ ok: true, session: { ownerMetadataView: { name: retainedV1.id, path: `/workspace/${retainedV1.id}` } } });
            expect(requests.splice(beforeSessionOwnerReads)).toEqual([ACCOUNT_RECOVERY_HISTORY_PATH_V1, ACCOUNT_RECOVERY_HISTORY_PATH_V1]);
            const predecessor = await Encryption.create(oldSecret);
            try {
                await predecessor.initializeSessions(new Map([['raw-history', null]]));
                const original = predecessor.getSessionEncryption('raw-history');
                if (!original) throw new Error('Released keyless Session must have its original reader');
                const encryptedMetadata = await original.encryptMetadata({ path: '/old', host: 'released-device' });
                const encryptedAgentState = await original.encryptAgentState({ controlledByUser: true });
                const priorRequests = requests.length;
                await encryption.initializeSessions(new Map([['raw-history', null]]));
                const historical = encryption.getSessionEncryption('raw-history');
                if (!historical) throw new Error('Expected the authorized keyless Session reader');

                const background = await historical.decryptSessionSnapshotStateResult(31, encryptedMetadata, 7, encryptedAgentState);
                expect(background).toEqual({ metadata: null, agentState: { status: 'unavailable' } });
                expect(requests).toHaveLength(priorRequests);
                const readById = (isHistoricalSessionDemandCurrent?: () => boolean) => fetchAndApplySessionById({
                    isHistoricalSessionDemandCurrent,
                    includeMetadataTupleMutationSnapshot: true,
                    sessionId: 'raw-history', credentials, encryption: getScopedSessionByIdEncryption(encryption),
                    sessionDataKeys: new Map(), request: async () => Response.json({ session: {
                        id: 'raw-history', createdAt: 1, updatedAt: 1, seq: 0, active: false, activeAt: 0,
                        encryptionMode: 'e2ee', dataEncryptionKey: null, metadataLayoutVersion: 0, share: null,
                        metadataVersion: 31, metadata: encryptedMetadata, agentStateVersion: 7, agentState: encryptedAgentState,
                    } }), applySessions: () => {}, log: { log: () => {} },
                });
                const backgroundById = await readById();
                expect(backgroundById.sessionDataKeyHydration?.states.get('raw-history')).toBe('legacy_fallback_ready');
                expect(requests).toHaveLength(priorRequests);
                await expect(readById(() => true)).resolves.toMatchObject({
                    ok: true, metadataTupleMutationSnapshot: null,
                    session: { historicalContentReadOnly: true, metadata: { path: '/old', host: 'released-device' }, agentState: { controlledByUser: true } },
                });
                expect(requests.slice(priorRequests)).toEqual([ACCOUNT_RECOVERY_HISTORY_PATH_V1]);
                await expect(historical.encryptMetadata({ path: '/write', host: 'current-device' }))
                    .rejects.toMatchObject({ code: 'encryption-material-unavailable' });
                requests.splice(priorRequests);
                const v0 = encodeBase64(await predecessor.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' }));
                expect(await encryption.decryptEncryptionKeys([v0, self(oldRoot)], { dataKeyPurpose: 'session' })).toEqual([null, null]);
                expect(requests).toEqual(['/v1/account/encryption/currentness']);
                const historicalKey = await encryption.decryptEncryptionKey(v0, demand);
                expect(historicalKey).toEqual(dataKey);
                await expect((await encryption.openEncryption(historicalKey)).encrypt([{ stale: true }]))
                    .rejects.toMatchObject({ code: 'encryption-material-unavailable' });
                // A successfully cached read must not transfer its key for a new grant.
                const currentOnly = { ...demand, currentDataKeyOnly: true };
                expect(await encryption.decryptEncryptionKey(v0, currentOnly)).toBeNull();
                expect(requests.filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1)).toHaveLength(1);
                expect(await encryption.decryptEncryptionKey(self(oldRoot), demand)).toEqual(dataKey);
                historyCapsule = encodeBase64(new Uint8Array(capsule.length).fill(1), 'base64url');
                expect(await encryption.decryptEncryptionKey(self(oldRoot), demand)).toBeNull();
                await expect(encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' })).rejects.toMatchObject({ code: 'encryption-material-unavailable' });
                const requestsBeforeBirth = requests.length;
                const newSessionKey = encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'self', purpose: 'session' }));
                await expect(encryption.decryptEncryptionKey(newSessionKey, currentOnly)).resolves.toEqual(dataKey);
                expect(requests).toHaveLength(requestsBeforeBirth);

                // App attachment may construct the scoped reader before any protected crypto demand.
                const wrongSecret = new Uint8Array(32).fill(56);
                const wrongCustody = { ...credentials, secret: encodeBase64(wrongSecret, 'base64url') };
                const attached = await resolveScopedAccountEncryption({ serverId: home.id, serverUrl: url, credentials: wrongCustody });
                if (!attached) throw new Error('Expected the scoped reader to attach without proving unused crypto material');
                const startupRequests = requests.length;
                expect(await attached.decryptEncryptionKeys([v0], { dataKeyPurpose: 'session' })).toEqual([null]);
                expect(requests).toHaveLength(startupRequests);
                // Even genuine ciphertext built from the wrong root cannot authorize that root.
                await expect(attached.decryptEncryptionKey(self(deriveAccountContentRootV2(wrongSecret)), demand))
                    .rejects.toMatchObject({ code: 'encryption-material-unavailable' });
                expect(requests).toHaveLength(startupRequests);

                historyCapsule = encodeBase64(capsule, 'base64url');
                const paired = await resolveScopedAccountEncryption({ serverId: home.id, serverUrl: url, credentials: pairedCredentials });
                if (!paired) throw new Error('Expected the paired Account encryption to attach');
                const history = await paired.readAdmittedAccountResealHistory(computeAccountEncryptionMigrateKeyFingerprintV1(recipient.publicKey));
                try {
                    expect(history).toEqual({ legacyContentKey, predecessorContentRoots: [oldRoot] });
                } finally { clearRecoverySelectedResealHistory(history); }

            } finally { predecessor.retireAccountMaterial(); }
        } finally { locks.restore(); }
    });

    it('refuses self-consistent material that differs from the persisted Account key binding', async () => {
        const locks = installWebLockManagerMock();
        const credentials = { token: `e30.${btoa(JSON.stringify({ sub: 'material-mismatch-account' }))}.signature`,
            secret: encodeBase64(new Uint8Array(32).fill(43), 'base64url') };
        const url = 'https://material-mismatch.example.test';
        const currentness = createLegacyAccountEncryptionCurrentnessFixture({ secret: new Uint8Array(32).fill(44) });
        setRuntimeFetch(async input => new URL(String(input)).pathname === '/v1/account/encryption/currentness'
            ? Response.json(currentness) : Response.json({ mode: 'e2ee', updatedAt: 1 }));
        try {
            const home = await upsertServerProfile({ serverUrl: url });
            const outcome = await resolveScopedAccountEncryption({ serverId: home.id, serverUrl: url, credentials }).then(
                () => 'material-admitted',
                error => error instanceof AccountEncryptionMaterialUnavailableError ? error.code : 'unexpected-error',
            );
            expect(outcome).toBe('encryption-material-unavailable');
        } finally { locks.restore(); }
    });

    it('initializes from historical-custody keys: plain resolves without material, a re-enabled E2EE Account opens them', async () => {
        // After convert-to-plain or "Keep keys and continue" this device's keys are history, not authority.
        const locks = installWebLockManagerMock();
        const secret = new Uint8Array(32).fill(47);
        const credentials = { token: `e30.${btoa(JSON.stringify({ sub: 'historical-custody-account' }))}.signature`,
            secret: encodeBase64(secret, 'base64url'), custody: 'historical' as const };
        const url = 'https://historical-custody.example.test';
        let mode: 'plain' | 'e2ee' = 'plain';
        setRuntimeFetch(async input => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode, updatedAt: mode === 'plain' ? 1 : 2 });
            if (path === '/v1/account/encryption/currentness') return Response.json(mode === 'plain'
                ? createPlainAccountEncryptionCurrentnessFixture({ version: 1, updatedAt: 1 })
                : { ...createLegacyAccountEncryptionCurrentnessFixture({ secret }), version: 2, updatedAt: 2 });
            return new Response(null, { status: 404 });
        });
        try {
            const home = await upsertServerProfile({ serverUrl: url });
            const resolve = () => resolveScopedAccountEncryption({ serverId: home.id, serverUrl: url, credentials });
            await expect(resolve()).resolves.toBeNull();
            mode = 'e2ee';
            invalidateAccountEncryptionModeCache();
            expect(await resolve()).not.toBeNull();
        } finally { locks.restore(); }
    });

    it('retires retained material on a same-mode persisted key-binding change', async () => {
        const locks = installWebLockManagerMock();
        const secret = new Uint8Array(32).fill(45);
        const credentials = { token: `e30.${btoa(JSON.stringify({ sub: 'material-binding-account' }))}.signature`,
            secret: encodeBase64(secret, 'base64url') };
        const url = 'https://material-binding.example.test';
        let currentness = createLegacyAccountEncryptionCurrentnessFixture({ secret });
        setRuntimeFetch(async input => new URL(String(input)).pathname === '/v1/account/encryption/currentness'
            ? Response.json(currentness) : Response.json({ mode: 'e2ee', updatedAt: currentness.updatedAt }));
        let observation: ReturnType<typeof createSocketAccountEncryptionObservation> | undefined;
        try {
            const home = await upsertServerProfile({ serverUrl: url });
            const resolve = () => resolveScopedAccountEncryption({ serverId: home.id, serverUrl: url, credentials });
            const encryption = await resolve();
            if (!encryption) throw new Error('Expected E2EE material');
            const scope = encryption.getCurrentEncryptionGenerationScope();
            observation = createSocketAccountEncryptionObservation({ serverId: home.id, endpointUrl: url,
                runtimeOrigin: url, homeCarrierEndpointId: null, credentials, isCurrent: () => true,
                request: async () => Response.json(currentness) });
            observation.connected();
            await observation.binding.read();
            currentness = { ...createLegacyAccountEncryptionCurrentnessFixture({ secret: new Uint8Array(32).fill(46) }),
                version: 2, updatedAt: 2 };
            observation.update({ id: 'new-binding', seq: 2, createdAt: 2,
                body: { t: 'update-account', id: 'material-binding-account', encryptionCurrentness: currentness } });
            expect(encryption.isCurrentEncryptionGenerationScope(scope)).toBe(false);
            const outcome = await resolve().then(() => 'material-admitted',
                error => error instanceof AccountEncryptionMaterialUnavailableError ? error.code : 'unexpected-error');
            expect(outcome).toBe('encryption-material-unavailable');
        } finally { observation?.dispose(); locks.restore(); }
    });

    it('rejects a 503 revalidation once while retaining the working owner and recovers on demand', async () => {
        const locks = installWebLockManagerMock();
        const secret = new Uint8Array(32).fill(18);
        const credentials = { token: `e30.${btoa(JSON.stringify({ sub: 'mode-failure-account' }))}.signature`,
            secret: encodeBase64(secret, 'base64url') };
        const url = 'https://material-mode-failure.example.test';
        let unavailable = false;
        let reads = 0;
        setRuntimeFetch(async input => {
            if (new URL(String(input)).pathname === '/v1/account/encryption/currentness') {
                reads += 1;
                return unavailable ? Response.json({ error: 'unavailable' }, { status: 503 })
                    : Response.json(createLegacyAccountEncryptionCurrentnessFixture({ secret }));
            }
            if (new URL(String(input)).pathname === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
            return Response.json({});
        });
        try {
            const home = await upsertServerProfile({ serverUrl: url });
            const resolve = () => resolveScopedAccountEncryption({ serverId: home.id, serverUrl: url, credentials });
            const encryption = await resolve();
            if (!encryption) throw new Error('Expected E2EE material');
            const captured = encryption.getCurrentEncryptionGenerationScope();
            const key = new Uint8Array(32).fill(92);
            const envelope = encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'session' }));
            // Retired material cancels the opening; it never yields the key.
            const opens = async () => (await encryption.decryptEncryptionKey(envelope).catch((error: unknown) => {
                if (error instanceof DataKeyOpeningCancelledError) return null;
                throw error;
            }))?.every((byte, index) => byte === key[index]) === true;
            expect(await opens()).toBe(true);
            unavailable = true;
            invalidateAccountEncryptionModeCache({ serverId: home.id });
            const before = reads;
            await expect(resolve()).rejects.toMatchObject({ code: 'account-encryption-currentness-unavailable', canTryAgain: true });
            expect(reads - before).toBe(1);
            expect(encryption.isCurrentEncryptionGenerationScope(captured)).toBe(true);
            expect(await opens()).toBe(true);
            unavailable = false;
            expect(await resolve() === encryption).toBe(true);
        } finally { locks.restore(); }
    });

    it('keeps admitted material through transport and equal-mode invalidations without extra mode reads or openings', async () => {
        const locks = installWebLockManagerMock();
        const secret = new Uint8Array(32).fill(17);
        const credentials = { token: `e30.${btoa(JSON.stringify({ sub: 'material-account' }))}.signature`,
            secret: encodeBase64(secret, 'base64url') };
        const url = 'https://material-lifetime.example.test';
        let modeReads = 0;
        let mode: 'plain' | 'e2ee' = 'e2ee';
        setRuntimeFetch(async input => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption') { modeReads += 1; return Response.json({ mode, updatedAt: 1 }); }
            if (path === '/v1/account/encryption/currentness') return Response.json(mode === 'plain'
                ? createPlainAccountEncryptionCurrentnessFixture()
                : createLegacyAccountEncryptionCurrentnessFixture({ secret }));
            if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
            return new Response(null, { status: 404 });
        });
        let observation: ReturnType<typeof createSocketAccountEncryptionObservation> | undefined;
        try {
            const home = await upsertServerProfile({ serverUrl: url });
            const resolve = () => resolveScopedAccountEncryption({ serverId: home.id, serverUrl: url, credentials });
            const encryption = (await resolve())!;
            const worker = createFakeCryptoWorker();
            let openings = 0;
            encryption.configureNativeCryptoWorker({ worker: { ...worker, decryptDataKeyEnvelopeV1: async request => {
                openings += request.items.length;
                return worker.decryptDataKeyEnvelopeV1(request);
            } }, routing: { mode: 'require', minPayloadBytes: 0 } });
            const key = new Uint8Array(32).fill(91);
            const envelope = encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'session' }));
            // Retired material cancels the opening; it never yields the key.
            const opens = async () => (await encryption.decryptEncryptionKey(envelope).catch((error: unknown) => {
                if (error instanceof DataKeyOpeningCancelledError) return null;
                throw error;
            }))?.every((byte, index) => byte === key[index]) === true;
            expect(await opens()).toBe(true);
            const context = encryption.captureMachineEncryptionContext('controller', { dataEncryptionKey: null, expectedDataEncryptionKey: null });
            expect(context.isCurrent()).toBe(true);
            observation = createSocketAccountEncryptionObservation({ serverId: home.id, endpointUrl: url,
                runtimeOrigin: url, homeCarrierEndpointId: null, credentials, isCurrent: () => true,
                request: async () => Response.json(createLegacyAccountEncryptionCurrentnessFixture({ secret })) });
            observation.connected();
            expect(context.isCurrent()).toBe(true);
            const readCount = modeReads;
            for (let cycle = 0; cycle < 20; cycle += 1) {
                observation.disconnected(); observation.connected();
                expect(await resolve() === encryption).toBe(true);
            }
            expect(modeReads).toBe(readCount);
            expect(context.isCurrent()).toBe(true);
            for (let revision = 2; revision < 22; revision += 1) {
                // Feed withdrawal can precede the admitted socket value for the
                // same change. That known equal mode must settle re-admission.
                invalidateAccountEncryptionModeCache({ serverId: home.id });
                observation.update({ id: `equal-mode-${revision}`, seq: revision, createdAt: revision,
                    body: { t: 'update-account', id: 'material-account', encryptionCurrentness: {
                        ...createLegacyAccountEncryptionCurrentnessFixture({ secret }), version: revision,
                    } } });
                expect(context.isCurrent()).toBe(true);
                expect(await resolve() === encryption).toBe(true);
                expect(await opens()).toBe(true);
            }
            expect(modeReads).toBe(readCount);
            expect(openings).toBe(1);
            // Current username publication emits string/null, also the moving
            // 0.2 predecessor's string shape. Neither changes encryption identity.
            for (const hint of [{ username: 'renamed' }, { username: null }, { name: true }, { linkedProviders: true }]) {
                invalidateAccountEncryptionModeCacheForChanges([{ kind: 'account', entityId: 'self', hint }], { serverId: home.id });
                expect(context.isCurrent()).toBe(true);
                expect(await resolve() === encryption).toBe(true);
            }
            expect(modeReads).toBe(readCount);
            mode = 'plain';
            observation.update({ id: 'plain-mode', seq: 30, createdAt: 30,
                body: { t: 'update-account', id: 'material-account', encryptionCurrentness:
                    createPlainAccountEncryptionCurrentnessFixture({ version: 30, updatedAt: 30 }) } });
            // This device still holds the keys as active: the push is the typed downgrade refusal,
            // publishes no plain, and captured material stays E2EE (never plaintext).
            await expect(resolve()).rejects.toMatchObject({ code: 'account_mode_downgrade_unverified' });
            expect(context.isCurrent()).toBe(true);
            // Once this device confirms its keys as history, plain resolves without material and
            // the active-custody owner retires.
            await expect(resolveScopedAccountEncryption({ serverId: home.id, serverUrl: url,
                credentials: { ...credentials, custody: 'historical' } })).resolves.toBeNull();
            expect(context.isCurrent()).toBe(false);
            expect(await opens()).toBe(false);
            mode = 'e2ee';
            observation.update({ id: 'e2ee-mode', seq: 31, createdAt: 31,
                body: { t: 'update-account', id: 'material-account', encryptionCurrentness: {
                    ...createLegacyAccountEncryptionCurrentnessFixture({ secret }), version: 31, updatedAt: 31,
                } } });
            const fresh = await resolve();
            if (!fresh) throw new Error('Expected fresh E2EE material');
            expect(fresh === encryption).toBe(false);
            expect((await fresh.decryptEncryptionKey(envelope))?.every((byte, index) => byte === key[index])).toBe(true);
            const freshContext = fresh.captureMachineEncryptionContext('controller', { dataEncryptionKey: null, expectedDataEncryptionKey: null });
            mode = 'plain';
            invalidateAccountEncryptionModeCacheForChanges([{ kind: 'account', entityId: 'self',
                hint: { username: 'renamed', encryptionMode: 'plain' } }], { serverId: home.id });
            await expect(resolve()).rejects.toMatchObject({ code: 'account_mode_downgrade_unverified' });
            // A refused downgrade retires nothing: captured material stays E2EE, never plaintext.
            expect(freshContext.isCurrent()).toBe(true);
        } finally { observation?.dispose(); locks.restore(); }
    });
});
