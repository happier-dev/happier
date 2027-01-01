import { Platform } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { storage } from '@/sync/domains/state/storage';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import * as envelopeCodec from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { sealPreparedSessionGrantRecipientV1 } from '@happier-dev/protocol/sessions/access/sessionRecipientEnvelopeBindingV1';
import { createSessionDataKeyHydrationPlan, hydrateSessionDataKeys } from './sessionDataKeyHydration';
import nacl from 'tweetnacl';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { adoptHomeProfile, resolveServerProfileScopeIdForIdentifier, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { setRuntimeFetch, resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { readHomeTransportFailure } from '@/sync/http/client';
import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRotatedRecoveryAccountFixture } from '@/dev/testkit/fixtures/rotatedRecoveryAccount';
import { createSocketAccountEncryptionObservation, invalidateAccountEncryptionModeCache, invalidateAccountEncryptionModeCacheForChanges } from '@/sync/api/account/apiAccountEncryptionMode';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { installOptionalNativeModuleForTests } from '@/dev/expoModulesCoreStub';
import { createFakeCryptoWorker } from './nativeCryptoWorker/fakeCryptoWorker';
import { readScopedAccountEncryptionIdentity, resolveScopedAccountEncryption, resolveSessionContentReader } from './scopedAccountEncryption';
import { DataKeyOpeningCancelledError } from './dataKeyOpenings';
import { AccountEncryptionMaterialUnavailableError } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1, computeAccountRecoveryHistoryDigestV1, createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { clearRecoverySelectedResealHistory, sealAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { openApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { openXWingBoxV1WithPortableKem } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { createXWingDraft11Recipient, deriveAccountXWingDraft11PublicKey, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealPublicShareReviewEmailV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { projectSessionDisplayV1, sealSessionOwnerDisplayEnvelopeV1, sealSessionSharedDisplayEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplayEnvelopesV1';
import { deriveAccountSigningPublicKey } from '@/auth/flows/challenge';
import { Encryption, deriveLegacyAccountContentKey } from './encryption';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { prepareApiTokenEncryptionAccess } from '@/sync/ops/account/prepareApiTokenEncryptionAccess';


vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
installDisconnectedServerSocketBoundary();

afterEach(() => { invalidateAccountEncryptionModeCache(); resetRuntimeFetch(); });

describe('Home Account encryption material lifetime', () => {
    it.each(['Session history', 'API token reissue', 'cold Session list', 'exact Session history', 'Artifact review email', 'mixed Machine history'] as const)('admits rotated current custody for %s', async (journey) => {
        const locks = installWebLockManagerMock();
        const oldSecret = new Uint8Array(32).fill(54);
        const currentSecret = new Uint8Array(32).fill(55);
        const accountId = `rotated-material-${journey.toLowerCase().replaceAll(' ', '-')}`;
        const homeId = 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z';
        const url = 'https://rotated-material.example.test';
        const claims = btoa(JSON.stringify({ sub: accountId }));
        const token = journey === 'cold Session list'
            ? createAccountTokenForTests(accountId, { currentAccount: true })
            : `e30.${claims}.signature`;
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
        let pauseNextHistoryRead: (() => Promise<void>) | undefined;
        let historyCapsule = encodeBase64(capsule, 'base64url');
        let historyUnreachable = false;
        let historyStatus = 200;
        const serveAccountEncryption = async (path: string, init?: RequestInit) => {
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
                const pause = pauseNextHistoryRead;
                pauseNextHistoryRead = undefined;
                if (pause) await pause();
                if (historyUnreachable) throw new TypeError('Failed to fetch');
                if (historyStatus !== 200) return new Response(null, { status: historyStatus });
                return Response.json({ binding, possessionSignature: encodeBase64(signature, 'base64url'), historyCapsule });
            }
            return new Response(null, { status: 404 });
        };
        setRuntimeFetch((input, init) => serveAccountEncryption(new URL(String(input)).pathname, init));
        try {
            const home = await adoptHomeProfile({ source: 'manual',
                descriptor: { v: 1, revision: 1, homeServerIdentityId: homeId, canonicalServerUrl: url,
                    endpoints: [{ kind: 'https', url }] } });
            if (journey === 'API token reissue') {
                const tokenContext = { serverIdentityId: homeId, accountId, tokenId: '11111111-1111-4111-8111-111111111111' };
                const issuance = { credentials: pairedCredentials, currentness: accountCurrentness,
                    serverId: home.id, serverUrl: url, ...tokenContext };
                historyCapsule = encodeBase64(new Uint8Array(capsule.length).fill(1), 'base64url');
                await expect(prepareApiTokenEncryptionAccess(issuance)).rejects.toThrow('api_token_encryption_not_ready');
                historyCapsule = encodeBase64(capsule, 'base64url');
                const prepared = await prepareApiTokenEncryptionAccess(issuance);
                expect(await openApiTokenEncryptionAccessV2({
                    context: { ...tokenContext, contentPublicKey: encodeBase64(nacl.box.keyPair.fromSecretKey(legacyContentKey).publicKey),
                        accountXWingPublicKey: binding.xWingDraft11Pk },
                    wrappingSecret: prepared.wrappingSecret, encryptionAccess: prepared.encryptionAccess,
                })).toEqual({ contentPrivateKey: legacyContentKey, contentRoot: root });
                return;
            }
            const encryption = await resolveScopedAccountEncryption({ serverId: home.id, serverUrl: url, credentials });
            if (!encryption) throw new Error('Current recovery custody did not resolve');
            if (journey === 'mixed Machine history') {
                const currentKey = getRandomBytes(32);
                const historicalKey = getRandomBytes(32);
                const seal = (contentRoot: Uint8Array, dataKey: Uint8Array) =>
                    encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                        suite: 'self', purpose: 'machine', dataKey, contentRoot, randomBytes: getRandomBytes,
                    }));
                const scope = { dataKeyPurpose: 'machine', onUnavailable: () => undefined } as const;
                const current = seal(root, currentKey);
                const historical = seal(oldRoot, historicalKey);
                historyStatus = 503;
                const historyInFlight = createDeferred<void>();
                const releaseHistory = createDeferred<void>();
                pauseNextHistoryRead = () => {
                    historyInFlight.resolve();
                    return releaseHistory.promise;
                };
                const listed = encryption.decryptEncryptionKeys([current, historical], scope);
                try {
                    await historyInFlight.promise;
                    await expect(encryption.decryptEncryptionKey(current, scope)).resolves.toEqual(currentKey);
                } finally {
                    releaseHistory.resolve();
                }
                await expect(listed).resolves.toEqual([currentKey, null]);
                expect(requests.filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1)).toHaveLength(1);
                historyStatus = 200;
                // A dropped connection locks a list's row, and stays "unreachable" for a reader that needs the key.
                historyUnreachable = true;
                await expect(encryption.decryptEncryptionKeys([current, historical], scope)).resolves.toEqual([currentKey, null]);
                await expect(encryption.decryptEncryptionKeys([historical], { dataKeyPurpose: 'machine' }))
                    .rejects.toSatisfy(error => readHomeTransportFailure(error) !== null);
                historyUnreachable = false;
                // A busy Home settles nothing about the key either.
                historyStatus = 429;
                await expect(encryption.decryptEncryptionKeys([historical], { dataKeyPurpose: 'machine' })).rejects.toThrow();
                historyStatus = 200;
                await expect(encryption.decryptEncryptionKeys([current, historical], scope))
                    .resolves.toEqual([currentKey, historicalKey]);
                expect(requests.filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1)).toHaveLength(5);
                return;
            }
            if (journey === 'Artifact review email') {
                const nativeOpen = vi.fn(async (body: string, material: Readonly<{
                    otherRecipientSeedBase64: string; otherRecipientPublicKeyBase64: string; otherPurpose: 'public-artifact-review-email';
                }>, context: string) => {
                    const plaintext = await openXWingBoxV1WithPortableKem({
                        envelope: Uint8Array.of(ENCRYPTED_DATA_KEY_OTHER_TAG, ...decodeBase64(body)),
                        recipient: { publicKey: decodeBase64(material.otherRecipientPublicKeyBase64), secretKey: decodeBase64(material.otherRecipientSeedBase64) },
                        purpose: material.otherPurpose, context: decodeBase64(context),
                    });
                    return plaintext ? encodeBase64(plaintext) : null;
                });
                const restoreWorker = installOptionalNativeModuleForTests('HappierCryptoWorker', {
                    getCapabilities: async () => ({ moduleVersion: 1, supportedOperations: ['openXWingBoxV1'] }),
                    echoBatchForDiagnostics: async (values: readonly string[]) => values,
                    openXWingBoxV1: nativeOpen,
                });
                const originalPlatform = Platform.OS;
                Platform.OS = 'ios';
                vi.stubGlobal('__DEV__', false);
                try {
                    const current = await sealPublicShareReviewEmailV1('current@example.test',
                        { mode: 'encrypted-other', publicKey: encodeBase64(recipient.publicKey) }, getRandomBytes);
                    await expect(encryption.openPublicShareReviewEmails([current])).resolves.toEqual(['current@example.test']);
                    expect(requests).toEqual(['/v1/account/encryption/currentness']);
                    expect(nativeOpen).toHaveBeenCalledTimes(1);
                    nativeOpen.mockClear();
                    const [historical, legacy] = await Promise.all([
                        sealPublicShareReviewEmailV1('predecessor@example.test', {
                            mode: 'encrypted-other', publicKey: encodeBase64(await deriveAccountXWingDraft11PublicKey(oldRoot)),
                        }, getRandomBytes),
                        sealPublicShareReviewEmailV1('legacy@example.test', {
                            mode: 'encrypted', publicKey: encodeBase64(nacl.box.keyPair.fromSecretKey(legacyContentKey).publicKey),
                        }, getRandomBytes),
                    ]);
                    const review = [legacy, undefined, current, historical];
                    historyCapsule = encodeBase64(new Uint8Array(capsule.length).fill(1), 'base64url');
                    await expect(encryption.openPublicShareReviewEmails(review))
                        .resolves.toEqual([null, null, 'current@example.test', null]);
                    expect(requests.splice(1)).toEqual([ACCOUNT_RECOVERY_HISTORY_PATH_V1]);

                    historyUnreachable = true;
                    await expect(encryption.openPublicShareReviewEmails(review))
                        .resolves.toEqual([null, null, 'current@example.test', null]);
                    expect(requests.splice(1)).toEqual([ACCOUNT_RECOVERY_HISTORY_PATH_V1]);

                    const abort = new AbortController();
                    const cancelled = new Error('Owner closed the review');
                    const opening = encryption.openPublicShareReviewEmails(review, abort.signal);
                    abort.abort(cancelled);
                    await expect(opening).rejects.toBe(cancelled);
                    expect(requests).toEqual(['/v1/account/encryption/currentness']);

                    historyCapsule = encodeBase64(capsule, 'base64url');
                    historyUnreachable = false;
                    nativeOpen.mockClear();
                    await expect(encryption.openPublicShareReviewEmails(review))
                        .resolves.toEqual(['legacy@example.test', null, 'current@example.test', 'predecessor@example.test']);
                    expect(requests.splice(1)).toEqual([ACCOUNT_RECOVERY_HISTORY_PATH_V1]);
                    expect(nativeOpen.mock.calls.map(([, material]) => material.otherRecipientPublicKeyBase64)).toEqual([
                        encodeBase64(recipient.publicKey), encodeBase64(recipient.publicKey), encodeBase64(await deriveAccountXWingDraft11PublicKey(oldRoot)),
                    ]);

                    // Exercise the worker failure last because its platform capability stays retired.
                    nativeOpen.mockRejectedValueOnce(new Error('Native bridge unavailable'));
                    await expect(encryption.openPublicShareReviewEmails([legacy, current])).resolves.toEqual(['legacy@example.test', null]);
                    expect(requests.splice(1)).toEqual([]);
                    return;
                } finally {
                    Platform.OS = originalPlatform;
                    vi.unstubAllGlobals();
                    restoreWorker();
                    encryption.retireAccountMaterial();
                }
            }
            if (journey === 'exact Session history') {
                const { fetchAndApplySessionById } = await import('@/sync/engine/sessions/sessionById');
                const { getScopedSessionByIdEncryption } = await import('@/sync/runtime/orchestration/serverScopedRpc/fetchSessionByIdWithServerScope');
                const { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } =
                    await import('@/dev/testkit/fixtures/sessionFixtures');
                const { AES256Encryption } = await import('./encryptor');
                const predecessor = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(oldRoot));
                const predecessorPublicKey = predecessor.publicKey;
                predecessor.secretKey.fill(0);
                const kem = await loadXWingDraft11();
                const dataKey = getRandomBytes(32);
                const envelope = () => encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                    suite: 'other', purpose: 'session', dataKey, recipientPublicKey: predecessorPublicKey, kem, randomBytes: getRandomBytes,
                }));
                const [metadata] = await new AES256Encryption(dataKey).encrypt([
                    { v: 1, summary: { text: 'Retained Machine Session', updatedAt: 3 } },
                ]);
                const owned = createPlainSessionByIdResponseFixture(createSessionFixture({
                    id: 'retained-owner-by-id', metadataVersion: 3, access: createSessionAccessFixture(),
                })).session;
                const workspace = { name: owned.id, path: `/workspace/${owned.id}` };
                const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({ ownerMetadata: { v: 1, workspace },
                    material: { type: 'contentRoot', contentRoot: oldRoot },
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 2 }), randomBytes: getRandomBytes });
                const ownedEnvelope = envelope();
                const recipient = createPlainSessionByIdResponseFixture(createSessionFixture({
                    id: 'retained-recipient-only', metadataVersion: 3, access: createSessionAccessFixture('view'), agentState: null,
                })).session;
                const applySessions = vi.fn<Parameters<typeof fetchAndApplySessionById>[0]['applySessions']>();
                const open = (row: typeof owned, dataEncryptionKey: string, demanded: boolean) => fetchAndApplySessionById({
                    sessionId: row.id, serverId: resolveServerProfileScopeIdForIdentifier(home.id), credentials, accountCurrentness,
                    encryption: getScopedSessionByIdEncryption(encryption), sessionDataKeys: new Map(),
                    request: async (path, init) => {
                        expect(path).toBe(`/v2/sessions/${row.id}`);
                        expect(init.method).toBe('GET');
                        return Response.json({ session: { ...row, encryptionMode: 'e2ee', displayProjectionV1: undefined,
                            metadata: encodeBase64(metadata!), dataEncryptionKey } });
                    },
                    isHistoricalSessionDemandCurrent: () => demanded,
                    applySessions, log: { log: () => {} },
                });
                const before = requests.length;
                const readable = { encryptedContentAvailability: 'ready',
                    metadata: { summary: { text: 'Retained Machine Session' } } };
                const ownedRow = { ...owned, ownerMetadata, agentState: null };
                try {
                    const ownedResult = await open(ownedRow, ownedEnvelope, true);
                    expect(ownedResult).toMatchObject({ ok: true, session: {
                        ...readable, ownerMetadataView: workspace,
                    } });
                    expect(ownedResult.session?.historicalContentReadOnly).toBeUndefined();
                    expect.soft(requests.splice(before), 'one Home history POST for predecessor owner metadata and the by-ID Session key')
                        .toEqual([ACCOUNT_RECOVERY_HISTORY_PATH_V1]);
                    await expect(open(ownedRow, ownedEnvelope, false)).resolves.toMatchObject({ ok: true, session: {
                        encryptedContentAvailability: 'encrypted_access_needs_repair', metadata: null,
                        ownerMetadataView: { name: owned.id },
                    } });
                    expect(requests.splice(before), 'owner metadata can reuse verified history without opening the Session key')
                        .toEqual([]);
                    await expect(open(recipient, envelope(), true)).resolves.toMatchObject({ ok: true, session: {
                        ...readable, historicalContentReadOnly: true, access: { role: 'recipient' },
                    } });
                    expect(requests.splice(before), 'recipient-only demand opens its independently admitted key from the verified history')
                        .toEqual([]);
                    const { hasSessionAgentInputAccess } = await import('@/sync/engine/sessions/normalizeSessionAccessProjection');
                    applySessions.mockClear();
                    await open(recipient, envelope(), true);
                    const viewerSession = applySessions.mock.lastCall?.[0][0];
                    const editor = createPlainSessionByIdResponseFixture(createSessionFixture({
                        id: 'retained-recipient-editor', metadataVersion: 3, access: createSessionAccessFixture('edit'), agentState: null,
                    })).session;
                    const editable = await open(editor, envelope(), true);
                    expect(editable).toMatchObject({ ok: true, session: { ...readable, access: { role: 'recipient' } } });
                    const editorSession = applySessions.mock.lastCall?.[0][0];
                    if (viewerSession?.id !== recipient.id || editorSession?.id !== editor.id) {
                        throw new Error('Expected the published viewer and editor Sessions');
                    }
                    expect(hasSessionAgentInputAccess(viewerSession)).toBe(false);
                    expect.soft(hasSessionAgentInputAccess(editorSession)).toBe(true);
                    await expect(encryption.getSessionEncryption(editor.id)?.encryptRaw({ text: 'New message' }))
                        .resolves.toEqual(expect.any(String));
                } finally {
                    dataKey.fill(0);
                }
                return;
            }
            if (journey === 'cold Session list') {
                const { fetchAndApplySessions } = await import('@/sync/engine/sessions/sessionSnapshot');
                const { retainVisibleSessionListSurfaces } = await import('@/sync/domains/session/sessionSurfaceVisibility');
                const { serveAccountHomes } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
                const { createEmptyAccountBootstrapHttpResponse } = await import('@/dev/testkit/fixtures/accountBootstrapHttpBoundary');
                const { sync } = await import('@/sync/syncEngine');
                const { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture, createSessionViewerFixture } =
                    await import('@/dev/testkit/fixtures/sessionFixtures');
                const { SessionReadBatchRequestV1Schema } = await import('@happier-dev/protocol/sessions/read/sessionReadBatchV1');
                const { AES256Encryption } = await import('./encryptor');
                const initialState = storage.getState();

                const currentKey = getRandomBytes(32);
                const sharedKey = getRandomBytes(32);
                const retainedKey = getRandomBytes(32);
                const offscreenKey = getRandomBytes(32);
                const previousWriter = await Encryption.createFromContentKeyPair({
                    publicKey: keyPair.publicKey, machineKey: keyPair.secretKey, contentRoot: oldRoot,
                });
                const sealSelf = async (writer: Encryption, key: Uint8Array) =>
                    encodeBase64(await writer.encryptEncryptionKey(key, { suite: 'self', purpose: 'session' }));
                const grant = await sealPreparedSessionGrantRecipientV1({
                    homeId, accountId, dataKey: sharedKey, randomBytes: getRandomBytes,
                    prepared: { kind: 'other', recipientAccountId: accountId, recipientEd25519Pk: binding.ed25519Pk,
                        pqEnrollment: { binding, possessionSignature: encodeBase64(signature, 'base64url') } },
                });
                if (!grant) throw new Error('Expected the direct-share Session writer to produce an envelope');

                const makeRow = async (id: string, key: Uint8Array, envelope: string | null, revision = 2, inline = false,
                    ownerRoot = root) => {
                    const owned = id !== 'cold-shared' && id !== 'cold-unavailable' && id !== 'visible-retained-recipient';
                    const access = createSessionAccessFixture(owned ? 'owner' : 'view');
                    const base = createPlainSessionByIdResponseFixture(createSessionFixture({ id, active: false, access,
                        metadataVersion: revision, agentState: null })).session;
                    const shared = { v: 1 as const, summary: { text: `${id} revision ${revision}`, updatedAt: revision } };
                    const owner = { v: 1 as const, workspace: { name: `${id} private revision ${revision}`, path: '/workspace', host: 'devbox' } };
                    const cipher = new AES256Encryption(key);
                    const seal = async (value: unknown) => encodeBase64((await cipher.encrypt([value]))[0]!);
                    const ownerSeal = { material: { type: 'contentRoot' as const, contentRoot: ownerRoot },
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 2 }), randomBytes: getRandomBytes };
                    const display = projectSessionDisplayV1({ sharedMetadata: shared, ...(owned ? { ownerMetadata: owner } : {}) });
                    const sharedDisplay = inline ? await sealSessionSharedDisplayEnvelopeV1({
                        sessionMode: 'e2ee', display: display.shared, encryptPayload: seal,
                    }) : undefined;
                    if (sharedDisplay && !sharedDisplay.ok) throw new Error('Expected the Session display writer to seal');
                    const ownerDisplay = inline && display.owner ? sealSessionOwnerDisplayEnvelopeV1({
                        ...ownerSeal, accountMode: 'e2ee', display: display.owner,
                    }) : undefined;
                    if (ownerDisplay && !ownerDisplay.ok) throw new Error('Expected the Session owner display writer to seal');
                    return {
                        ...base, seq: revision, updatedAt: base.updatedAt + revision, encryptionMode: 'e2ee' as const,
                        dataEncryptionKey: envelope, metadata: await seal(shared), displayProjectionV1: sharedDisplay?.ok ? {
                            v: 1 as const, sourceMetadataVersion: revision, metadataLayoutVersion: 1 as const,
                            shared: sharedDisplay.envelope,
                            ...(ownerDisplay?.ok ? { owner: ownerDisplay.envelope } : {}),
                        } : undefined,
                        ...(owned ? { ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ ...ownerSeal, ownerMetadata: owner }) } : {}),
                    };
                };
                const currentSelf = await makeRow('cold-self', currentKey, await sealSelf(encryption, currentKey));
                const currentOther = await makeRow('cold-shared', sharedKey, grant.encryptedDataKey);
                const retained = await makeRow('cold-retained', retainedKey, await sealSelf(previousWriter, retainedKey), 2, false, oldRoot);
                const unavailable = await makeRow('cold-unavailable', getRandomBytes(32), null);
                const offscreen = await makeRow('cold-offscreen', offscreenKey, await sealSelf(previousWriter, offscreenKey));
                const inlineKey = getRandomBytes(32);
                const inline = await makeRow('cold-retained-inline', inlineKey, await sealSelf(previousWriter, inlineKey), 2, true, oldRoot);
                const lateKey = getRandomBytes(32);
                const secondLate = await makeRow('cold-late-second', lateKey, await sealSelf(previousWriter, lateKey));
                let rows = [currentSelf, currentOther, retained, inline, unavailable, offscreen, secondLate];
                let servePage = false;
                const listReads: string[] = [];
                const batches: string[][] = [];
                const homes = await serveAccountHomes({
                    homes: [{ key: 'owner', serverUrl: url, serverIdentityId: homeId, accountId,
                        accountMode: 'e2ee', encryptionCurrentness: () => accountCurrentness, credentials }],
                    route: request => {
                        if (servePage && request.path === '/v2/sessions/query') {
                            expect(request.accountId).toBe(accountId);
                            listReads.push(request.path);
                            return Response.json({ sessions: rows.map(row => ({ ...row, viewer: createSessionViewerFixture() })),
                                nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false });
                        }
                        if (request.path === '/v2/sessions/read-batch') {
                            expect(request.accountId).toBe(accountId);
                            batches.push(SessionReadBatchRequestV1Schema.parse(request.body).sessionIds);
                            return undefined;
                        }
                        if (request.path === ACCOUNT_RECOVERY_HISTORY_PATH_V1) {
                            expect(request.accountId).toBe(accountId);
                            return serveAccountEncryption(request.path, { method: request.method, headers: request.headers,
                                body: JSON.stringify(request.body), signal: request.signal });
                        }
                        const row = rows.find(row => request.path === `/v2/sessions/${encodeURIComponent(row.id)}`);
                        if (row) {
                            expect(request.accountId).toBe(accountId);
                            return Response.json({ session: row });
                        }
                        return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method,
                            headers: request.headers, ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) }) ?? undefined;
                    },
                });
                const serverId = homes.homes.owner!.id;
                const request = (path: string, init: RequestInit) => homes.fetch(new URL(path, url), init);
                const listEncryption = await resolveScopedAccountEncryption({ serverId, serverUrl: url, credentials });
                if (!listEncryption) {
                    await homes.dispose();
                    throw new Error('Expected the served list Account to resolve its current encryption');
                }
                const worker = createFakeCryptoWorker();
                const dispatches: { other: boolean; workClass: string | undefined; rows: string[] }[] = [];
                listEncryption.configureNativeCryptoWorker({
                    routing: { mode: 'require' },
                    worker: { ...worker, decryptDataKeyEnvelopeV1: request => {
                        dispatches.push({ other: request.other !== undefined, workClass: request.workClass,
                            rows: request.items.map(({ envelopeBase64 }) => rows.find(row =>
                                row.dataEncryptionKey === envelopeBase64)?.id ?? 'unexpected') });
                        return worker.decryptDataKeyEnvelopeV1(request);
                    } },
                });
                const readRow = (id: string) => storage.getState().sessionListRowsByServerId[serverId]?.[id];
                const ready = [currentSelf.id, currentOther.id, retained.id, inline.id];
                const list = (sessionListBackgroundHydrationMaxRows = 0) => fetchAndApplySessions({
                    serverId, credentials, encryption: listEncryption, accountCurrentness, request,
                    source: { kind: 'query', allowV1Fallback: false, body: { v: 1, storage: 'active', includeInactive: true, scope: 'all_accessible', attention: 'any',
                        audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] } } },
                    sessionDataKeys: new Map(), sessionDataKeyEnvelopes: new Map(),
                    sessionListBackgroundHydrationMaxRows,
                    ...(sessionListBackgroundHydrationMaxRows ? { priorityHydrationSessionIds: [...ready, unavailable.id] } : {}),
                    getCurrentSessionListRenderable: readRow,
                    applySessionListRenderables: visible => storage.getState().applyServerScopedSessionListRows(
                        serverId, visible, { source: 'query', mode: 'replace' }),
                    applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
                    applySessions: () => {}, log: { log() {} },
                });
                const retain = (ids: readonly string[]) => retainVisibleSessionListSurfaces(
                    ids.map(sessionId => ({ serverId, sessionId })), 'list-display');
                let release: (() => void) | undefined;
                const published: string[] = [];
                const unsubscribe = storage.subscribe((next, previous) => {
                    for (const id of ready) {
                        if (next.sessionListRowsByServerId[serverId]?.[id] !== previous.sessionListRowsByServerId[serverId]?.[id]) {
                            published.push(id);
                        }
                    }
                });
                const historyReads = () => requests.filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1).length;
                try {
                    // Boot the actual Home with an empty ordinary page first.
                    await sync.refreshSessions({ awaitSessionListHydration: true });
                    batches.length = 0;
                    dispatches.length = 0;
                    servePage = true;
                    release = retain([...ready, unavailable.id]);
                    const before = historyReads();

                    // Allow one speculative row through the existing background admission.
                    await list(1);
                    expect.soft(ready.map(id => readRow(id)?.metadata?.summaryText)).toEqual(ready.map(id => `${id} revision 2`));
                    expect.soft(readRow(retained.id)?.metadata?.name).toBe(`${retained.id} private revision 2`);
                    expect.soft(readRow(inline.id)?.metadata?.name).toBe(`${inline.id} private revision 2`);
                    expect.soft(readRow(unavailable.id)?.encryptedContentAvailability).toBe('encrypted_access_pending');
                    expect.soft(readRow(offscreen.id)).toMatchObject({ encryptedContentAvailability: 'ready',
                        metadata: { name: `${offscreen.id} private revision 2`, summaryText: `${offscreen.id} revision 2` } });
                    expect.soft(historyReads() - before, 'one Home history POST for predecessor owner display, owner metadata and Session keys').toBe(1);
                    expect.soft(listReads).toHaveLength(1);
                    // One full read for the wanted rows, one owner-only read for the row nothing asked for.
                    expect.soft(batches).toHaveLength(2);
                    expect.soft(batches[1]).toEqual([secondLate.id]);
                    expect.soft(new Set(batches[0])).toEqual(new Set([currentSelf, currentOther, retained, unavailable, offscreen].map(row => row.id)));
                    expect.soft(dispatches.filter(dispatch => dispatch.other)).toEqual([
                        { other: true, workClass: 'interactive', rows: [currentOther.id] },
                    ]);
                    expect.soft(dispatches.filter(dispatch => dispatch.workClass === 'interactive').flatMap(dispatch => dispatch.rows).sort())
                        .toEqual([...ready].sort());
                    expect.soft(dispatches.filter(dispatch => dispatch.workClass !== 'interactive').flatMap(dispatch => dispatch.rows))
                        .toEqual([offscreen.id]);
                    const unchanged = ready.map(readRow);
                    const afterCold = historyReads();
                    release();
                    release = retain(ready);
                    batches.length = 0;
                    dispatches.length = 0;
                    published.length = 0;
                    await list();
                    ready.forEach((id, index) => expect.soft(readRow(id)).toBe(unchanged[index]));
                    expect.soft(batches).toEqual([]);
                    expect.soft(dispatches).toEqual([]);
                    expect.soft(published).toEqual([]);
                    expect.soft(historyReads(), 'unchanged reopen').toBe(afterCold);

                    const replacementKey = getRandomBytes(32);
                    const changed = await makeRow(retained.id, replacementKey, await sealSelf(previousWriter, replacementKey), 3, true);
                    rows = rows.map(row => row.id === changed.id ? changed : row);
                    const beforeChange = historyReads();
                    dispatches.length = 0;
                    published.length = 0;
                    await list();
                    expect.soft(readRow(changed.id)?.metadata?.summaryText).toBe(`${changed.id} revision 3`);
                    for (const [index, id] of ready.entries()) {
                        if (id !== changed.id) expect.soft(readRow(id), `unchanged after edit ${id}`).toBe(unchanged[index]);
                    }
                    expect.soft(historyReads() - beforeChange, 'changed predecessor envelope reuses verified history').toBe(0);
                    expect.soft(listReads).toHaveLength(3);
                    expect.soft(batches).toEqual([]);
                    expect.soft(dispatches.flatMap(dispatch => dispatch.rows)).toEqual([changed.id]);
                    expect.soft(new Set(published)).toEqual(new Set([changed.id]));

                    const lateIds = [offscreen.id, secondLate.id];
                    const addresses = lateIds.map(sessionId => ({ serverId, sessionId }));
                    const beforeLate = historyReads();
                    const beforeLateBatches = batches.length;
                    await sync.hydrateSessionListRows(addresses, { contentDemand: 'list-display' });
                    expect.soft(batches).toHaveLength(beforeLateBatches);
                    expect.soft(historyReads(), 'offscreen demand does not read history').toBe(beforeLate);

                    release();
                    release = retain([...ready, ...lateIds]);
                    await sync.hydrateSessionListRows(addresses, { contentDemand: 'list-display' });
                    for (const id of lateIds) {
                        expect.soft(readRow(id), `late viewport entrant ${id}`).toMatchObject({
                            encryptedContentAvailability: 'ready', metadata: { summaryText: `${id} revision 2` },
                        });
                    }
                    expect.soft(batches.slice(beforeLateBatches).flat().sort()).toEqual([...lateIds].sort());
                    expect.soft(historyReads() - beforeLate, 'two late entrants reuse verified history').toBe(0);

                    const previousRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(oldRoot));
                    const retainedShareEnvelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                        suite: 'other', purpose: 'session', dataKey: sharedKey, recipientPublicKey: previousRecipient.publicKey,
                        kem: await loadXWingDraft11(), randomBytes: getRandomBytes,
                    }));
                    previousRecipient.secretKey.fill(0);
                    const visibleRecipient = await makeRow('visible-retained-recipient', sharedKey, retainedShareEnvelope);
                    const offscreenOwnerKey = getRandomBytes(32);
                    const offscreenOwner = await makeRow('offscreen-retained-owner', offscreenOwnerKey,
                        await sealSelf(previousWriter, offscreenOwnerKey), 2, false, oldRoot);
                    rows = [offscreenOwner, visibleRecipient];
                    release();
                    release = retain([visibleRecipient.id]);
                    batches.length = 0;
                    dispatches.length = 0;
                    const beforeRecipient = historyReads();
                    await list(1);
                    expect.soft(batches.flat().sort()).toEqual([offscreenOwner.id, visibleRecipient.id].sort());
                    expect.soft(readRow(visibleRecipient.id)).toMatchObject({
                        accessLevel: 'view', encryptedContentAvailability: 'ready',
                        metadata: { summaryText: `${visibleRecipient.id} revision 2` },
                    });
                    expect.soft(readRow(offscreenOwner.id)?.metadata).toMatchObject({
                        name: `${offscreenOwner.id} private revision 2`, summaryText: `${offscreenOwner.id} revision 2` });
                    expect.soft(dispatches.filter(dispatch => dispatch.workClass === 'interactive').flatMap(dispatch => dispatch.rows))
                        .toEqual([visibleRecipient.id, visibleRecipient.id]);
                    expect.soft(historyReads() - beforeRecipient,
                        'offscreen owner metadata and a visible recipient reuse verified history').toBe(0);
                } finally {
                    release?.();
                    unsubscribe();
                    try {
                        await homes.dispose();
                    } finally {
                        storage.setState(initialState, true);
                        previousWriter.retireAccountMaterial();
                    }
                }
                return;
            }
            const dataKey = new Uint8Array(32).fill(81);
            const demand = { dataKeyPurpose: 'session' as const, workClass: 'interactive' as const };
            const self = (contentRoot: Uint8Array) => encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                suite: 'self', dataKey, purpose: 'session', contentRoot, randomBytes: getRandomBytes,
            }));
            expect(await encryption.decryptEncryptionKey(self(root), demand)).toEqual(dataKey);
            expect(requests).toEqual(['/v1/account/encryption/currentness']);
            const { fetchAndApplySessions } = await import('@/sync/engine/sessions/sessionSnapshot');
            const { createPlainSessionCurrentProjectionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
            const { createCompactSessionListFetchBoundary } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
            const { retainVisibleSessionListSurfaces } = await import('@/sync/domains/session/sessionSurfaceVisibility');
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
            const serverId = resolveServerProfileScopeIdForIdentifier(home.id);
            const readRow = (id: string) => storage.getState().sessionListRowsByServerId[serverId]?.[id];
            const readList = async (rows: readonly (typeof currentRow)[]) => {
                const request = createCompactSessionListFetchBoundary(async (path, init) =>
                    new URL(path, url).pathname === '/v2/sessions' && (init.method ?? 'GET') === 'GET'
                        ? Response.json({ sessions: rows, nextCursor: null, hasNext: false })
                        : undefined);
                const release = retainVisibleSessionListSurfaces(rows.map(({ id }) => ({ serverId, sessionId: id })), 'list-display');
                try {
                    await fetchAndApplySessions({ serverId, credentials, encryption, accountCurrentness,
                        sessionDataKeys: new Map(), contentDemand: 'list-display', sessionListBackgroundHydrationMaxRows: 0,
                        request,
                        getCurrentSessionListRenderable: readRow,
                        applySessionListRenderables: visible => storage.getState().applyServerScopedSessionListRows(serverId, visible, { source: 'ordinary', mode: 'replace' }),
                        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
                        applySessions: () => {}, log: { log: () => {} },
                    });
                    return rows.map(row => readRow(row.id)?.metadata?.name);
                } finally {
                    release();
                }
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
            expect(requests.splice(beforeSessionOwnerReads)).toEqual([ACCOUNT_RECOVERY_HISTORY_PATH_V1]);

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
                expect(requests.slice(priorRequests)).toEqual([]);
                await expect(historical.encryptMetadata({ path: '/write', host: 'current-device' }))
                    .rejects.toMatchObject({ code: 'encryption-material-unavailable' });
                requests.splice(priorRequests);
                const v0 = encodeBase64(await predecessor.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' }));
                expect(await encryption.decryptEncryptionKeys([v0, self(oldRoot)], { dataKeyPurpose: 'session' })).toEqual([dataKey, dataKey]);
                expect(requests).toEqual(['/v1/account/encryption/currentness']);
                const historicalKey = await encryption.decryptEncryptionKey(v0, demand);
                expect(historicalKey).toEqual(dataKey);
                await expect((await encryption.openEncryption(historicalKey)).encrypt([{ stale: true }]))
                    .rejects.toMatchObject({ code: 'encryption-material-unavailable' });
                // A successfully cached read must not transfer its key for a new grant.
                const currentOnly = { ...demand, currentDataKeyOnly: true };
                expect(await encryption.decryptEncryptionKey(v0, currentOnly)).toBeNull();
                expect(await encryption.decryptEncryptionKey(self(oldRoot), currentOnly)).toBeNull();
                expect(requests.filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1)).toHaveLength(0);
                expect(await encryption.decryptEncryptionKey(self(oldRoot), demand)).toEqual(dataKey);
                await expect(encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' })).rejects.toMatchObject({ code: 'encryption-material-unavailable' });
                const requestsBeforeBirth = requests.length;
                const newSessionKey = encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'self', purpose: 'session' }));
                await expect(encryption.decryptEncryptionKey(newSessionKey, currentOnly)).resolves.toEqual(dataKey);
                expect(requests).toHaveLength(requestsBeforeBirth);

                historyCapsule = encodeBase64(capsule, 'base64url');

                const requestGrant = async (dataKey: Uint8Array) => {
                    const grant = await sealPreparedSessionGrantRecipientV1({
                        homeId, accountId, dataKey, randomBytes: getRandomBytes,
                        prepared: {
                            kind: 'other', recipientAccountId: accountId, recipientEd25519Pk: binding.ed25519Pk,
                            pqEnrollment: { binding, possessionSignature: encodeBase64(signature, 'base64url') },
                        },
                    });
                    if (!grant) throw new Error('Expected the direct-share Session writer to produce an envelope');
                    return grant.encryptedDataKey;
                };
                const sharedKey = getRandomBytes(32);
                const secondSharedKey = getRandomBytes(32);
                const legacyKey = getRandomBytes(32);
                const currentKey = getRandomBytes(32);
                const [shared, secondShared] = await Promise.all([requestGrant(sharedKey), requestGrant(secondSharedKey)]);
                const previousRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(oldRoot));
                const historicalOtherKey = getRandomBytes(32);
                const historicalOther = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                    suite: 'other', purpose: 'session', dataKey: historicalOtherKey, recipientPublicKey: previousRecipient.publicKey,
                    kem: await loadXWingDraft11(), randomBytes: getRandomBytes,
                }));
                previousRecipient.secretKey.fill(0);
                const mixedEncryption = await resolveScopedAccountEncryption({ serverId: home.id, serverUrl: url, credentials: pairedCredentials });
                if (!mixedEncryption) throw new Error('Expected the paired Account reader for a cold mixed read');
                const newEnvelope = async (key: Uint8Array, purpose: 'session' | 'machine') =>
                    encodeBase64(await mixedEncryption.encryptEncryptionKey(key, { suite: 'self', purpose }));
                const rows = [
                    { id: 'legacy', dataEncryptionKey: encodeBase64(await predecessor.encryptEncryptionKey(legacyKey, { suite: 'legacy', purpose: 'session' })) },
                    { id: 'shared', dataEncryptionKey: shared, viewerRole: 'recipient' as const },
                    { id: 'wrong-purpose', dataEncryptionKey: await newEnvelope(getRandomBytes(32), 'machine') },
                    { id: 'current-self', dataEncryptionKey: await newEnvelope(currentKey, 'session') },
                    { id: 'shared-repeat', dataEncryptionKey: shared, viewerRole: 'recipient' as const },
                    { id: 'historical-self', dataEncryptionKey: self(oldRoot) },
                    { id: 'historical-other', dataEncryptionKey: historicalOther, viewerRole: 'recipient' as const },
                    { id: 'second-shared', dataEncryptionKey: secondShared, viewerRole: 'recipient' as const },
                    { id: 'missing', dataEncryptionKey: null, viewerRole: 'recipient' as const },
                ].map(row => ({ ...row, encryptionMode: 'e2ee' }));
                const expectedKeys = new Map([
                    ['legacy', legacyKey], ['shared', sharedKey], ['current-self', currentKey],
                    ['shared-repeat', sharedKey], ['historical-self', dataKey], ['historical-other', historicalOtherKey], ['second-shared', secondSharedKey],
                ]);
                const scope = { ...demand, accountId, serverId: home.id };
                const buildPage = (sessions = rows, signal?: AbortSignal) => {
                    const sessionDataKeys = new Map<string, Uint8Array>();
                    const sessionDataKeyEnvelopes = new Map<string, string>();
                    const plan = createSessionDataKeyHydrationPlan({
                        sessions, credentialKind: 'legacy_secret', sessionDataKeys, sessionDataKeyEnvelopes,
                    });
                    return {
                        sessionDataKeys, sessionDataKeyEnvelopes,
                        result: hydrateSessionDataKeys({
                            plan, encryption: mixedEncryption, sessionDataKeys, sessionDataKeyEnvelopes, scope: { ...scope, signal },
                        }),
                    };
                };
                const worker = createFakeCryptoWorker();
                const dispatches: { other: boolean; rows: string[] }[] = [];
                mixedEncryption.configureNativeCryptoWorker({
                    routing: { mode: 'require' },
                    worker: { ...worker, decryptDataKeyEnvelopeV1: request => {
                        dispatches.push({
                            other: request.other !== undefined,
                            rows: request.items.map(({ envelopeBase64 }) =>
                                rows.find(row => row.dataEncryptionKey === envelopeBase64)?.id ?? 'changed'),
                        });
                        return worker.decryptDataKeyEnvelopeV1(request);
                    } },
                });
                const open = vi.spyOn(envelopeCodec, 'openEncryptedDataKeyEnvelopeV1');
                const historyInFlight = createDeferred<void>();
                const releaseHistory = createDeferred<void>();
                const abort = new AbortController();
                const beforeMixedReads = requests.length;
                try {
                    pauseNextHistoryRead = () => {
                        historyInFlight.resolve();
                        return releaseHistory.promise;
                    };
                    const abandoned = buildPage(rows, abort.signal);
                    await Promise.race([
                        historyInFlight.promise,
                        abandoned.result.then(() => { throw new Error('Hydration completed before requesting scoped history'); }),
                    ]);
                    const firstHistoricalOpen = open.mock.calls.length;
                    const firstHistoricalDispatch = dispatches.length;
                    abort.abort();
                    const cancelled = await abandoned.result;
                    expect(cancelled.stale).toBe(true);
                    expect(cancelled.states.size).toBe(0);
                    expect(cancelled.sessionEncryptionClears).toEqual([]);
                    expect(abandoned.sessionDataKeys.size).toBe(0);
                    expect(abandoned.sessionDataKeyEnvelopes.size).toBe(0);

                    const reopened = buildPage();
                    releaseHistory.resolve();
                    const mixed = await reopened.result;
                    expect([...mixed.sessionKeys.keys()]).toEqual([...expectedKeys.keys()]);
                    expect([...mixed.sessionKeys].flatMap(([id, key]) => {
                        const expected = expectedKeys.get(id);
                        return expected && key?.length === expected.length
                            && key.every((byte, index) => byte === expected[index]) ? [] : [id];
                    })).toEqual([]);
                    expect(mixed.sessionEncryptionClears).toEqual(['wrong-purpose', 'missing']);
                    expect(mixed.states.get('wrong-purpose')).toBe('unopenable_envelope');
                    expect(mixed.states.get('missing')).toBe('missing_envelope');
                    expect(requests.slice(beforeMixedReads)).toEqual([ACCOUNT_RECOVERY_HISTORY_PATH_V1]);
                    const currentDispatches = dispatches.slice(0, firstHistoricalDispatch);
                    expect(currentDispatches.filter(dispatch => dispatch.other)).toEqual([
                        { other: true, rows: ['shared', 'historical-other', 'second-shared'] },
                    ]);
                    expect(dispatches.slice(firstHistoricalDispatch)).toEqual([
                        { other: false, rows: ['legacy'] },
                        { other: true, rows: ['historical-other'] },
                    ]);
                    const currentAttempts = currentDispatches.flatMap(dispatch => dispatch.rows);
                    expect(currentAttempts).toHaveLength(new Set(currentAttempts).size);
                    expect(open.mock.calls.slice(firstHistoricalOpen).map(([input]) => envelopeCodec.readEncryptedDataKeyEnvelopeV1Tag(input.envelope)))
                        .toEqual([ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_SELF_TAG, ENCRYPTED_DATA_KEY_SELF_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG]);

                    // A refused row is eligible for a later explicit retry. The next view requests
                    // the ready rows and the absent grant only, using fresh caller maps.
                    const readyAndAbsent = rows.filter(row => row.id !== 'wrong-purpose');
                    const coldDispatchCount = dispatches.length;
                    expect([...(await buildPage(readyAndAbsent).result).sessionKeys.keys()]).toEqual([...expectedKeys.keys()]);
                    expect(dispatches).toHaveLength(coldDispatchCount);
                    expect(requests.slice(beforeMixedReads)).toEqual([ACCOUNT_RECOVERY_HISTORY_PATH_V1]);

                    const changedKey = getRandomBytes(32);
                    const changedEnvelope = await newEnvelope(changedKey, 'session');
                    const changedRows = readyAndAbsent.map(row => row.id === 'current-self'
                        ? { ...row, dataEncryptionKey: changedEnvelope } : row);
                    const changed = await buildPage(changedRows).result;
                    expect(changed.sessionKeys.get('current-self')?.every((byte, index) => byte === changedKey[index])).toBe(true);
                    expect(dispatches.slice(coldDispatchCount)).toEqual([{ other: false, rows: ['changed'] }]);
                    expect(requests.slice(beforeMixedReads)).toEqual([ACCOUNT_RECOVERY_HISTORY_PATH_V1]);
                } finally {
                    abort.abort();
                    releaseHistory.resolve();
                    pauseNextHistoryRead = undefined;
                    open.mockRestore();
                }

                // App attachment may construct the scoped reader before any protected crypto demand.
                const wrongSecret = new Uint8Array(32).fill(56);
                const wrongCustody = { ...credentials, secret: encodeBase64(wrongSecret, 'base64url') };
                const attached = await resolveScopedAccountEncryption({ serverId: home.id, serverUrl: url, credentials: wrongCustody });
                if (!attached) throw new Error('Expected the scoped reader to attach without proving unused crypto material');
                const startupRequests = requests.length;
                expect(await attached.decryptEncryptionKeys([v0], { dataKeyPurpose: 'session', currentDataKeyOnly: true })).toEqual([null]);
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

    it.each([
        { keys: 'the replacing recovery key', history: 'own', opens: true },
        { keys: 'a trusted device\'s content access', history: 'own', opens: true },
        { keys: 'the replacing recovery key', history: 'another key', opens: false },
    ] as const)('reads content from before a key replacement on a plain Account with $keys and the history of $history', async ({ keys, history, opens }) => {
        const locks = installWebLockManagerMock();
        const accountId = 'replaced-key-plain-account';
        const homeId = 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z';
        const url = 'https://replaced-key-plain.example.test';
        const previousSecret = new Uint8Array(32).fill(61);
        const currentSecret = new Uint8Array(32).fill(62);
        const rotated = await createRotatedRecoveryAccountFixture({ homeId, accountId, previousSecret, currentSecret });
        // Validly signed for the same Account, but not by the key this device kept.
        const served = history === 'own' ? rotated
            : await createRotatedRecoveryAccountFixture({ homeId, accountId, previousSecret, currentSecret: new Uint8Array(32).fill(63) });
        const token = `e30.${btoa(JSON.stringify({ sub: accountId }))}.signature`;
        const credentials = keys === 'the replacing recovery key'
            ? { token, secret: encodeBase64(currentSecret, 'base64url'), recoveryLocator: rotated.recoveryLocator, custody: 'historical' as const }
            : { token, custody: 'historical' as const, rotatedContent: {
                contentRoot: encodeBase64(deriveAccountContentRootV2(currentSecret)), recoveryLocator: encodeBase64(rotated.locator) } };
        const requests: string[] = [];
        setRuntimeFetch(async input => {
            const path = new URL(String(input)).pathname;
            requests.push(path);
            // A plain Account's Home names no replaced key, so only the kept key can.
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === ACCOUNT_RECOVERY_HISTORY_PATH_V1) return Response.json(served.historyResponse);
            return new Response(null, { status: 404 });
        });
        try {
            const home = await adoptHomeProfile({ source: 'manual', descriptor: { v: 1, revision: 1, homeServerIdentityId: homeId,
                canonicalServerUrl: url, endpoints: [{ kind: 'https', url }] } });
            const predecessor = await Encryption.create(previousSecret);
            const dataKeys = [1, 2, 3].map(value => new Uint8Array(32).fill(value));
            const envelopes = [
                await predecessor.encryptEncryptionKey(dataKeys[0]!, { suite: 'legacy', purpose: 'session' }),
                await predecessor.encryptEncryptionKey(dataKeys[1]!, { suite: 'self', purpose: 'session' }),
                sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session', dataKey: dataKeys[2]!,
                    contentRoot: deriveAccountContentRootV2(currentSecret), randomBytes: getRandomBytes }),
            ].map(envelope => encodeBase64(envelope));

            // The kept key never makes the Account encrypted.
            await expect(resolveScopedAccountEncryption({ serverId: home.id, serverUrl: url, credentials })).resolves.toBeNull();
            expect(requests).not.toContain(ACCOUNT_RECOVERY_HISTORY_PATH_V1);
            const reader = resolveSessionContentReader<Encryption>(null, home.id);
            if (!reader) throw new Error('Expected a reader for the kept key');
            expect(await reader.decryptEncryptionKeys(envelopes, { dataKeyPurpose: 'session', workClass: 'interactive' }))
                .toEqual(opens ? dataKeys : [null, null, dataKeys[2]]);
        } finally { locks.restore(); }
    });

    it.each([
        { change: 'the Account finishes its encryption setup', next: { pqEnrollmentAvailable: true as const }, keeps: true },
        { change: 'the key changes with it', next: { pqEnrollmentAvailable: true as const, contentKeyFingerprint: 'another-key' }, keeps: false },
        { change: 'the Account switches to its newer write rule', next: { accountScopedWriteV2At: 5 }, keeps: true },
        { change: 'both happen at once', next: { pqEnrollmentAvailable: true as const, accountScopedWriteV2At: 5 }, keeps: true },
        { change: 'the key changes with the write rule', next: { accountScopedWriteV2At: 5, contentKeyFingerprint: 'another-key' }, keeps: false },
        { change: 'the write rule changes again', first: { accountScopedWriteV2At: 5 }, next: { accountScopedWriteV2At: 6 }, keeps: false },
    ])('keeps the open Account\'s keys only while they stay the same: $change', async ({ first, next, keeps }: Readonly<{ first?: object; next: object; keeps: boolean }>) => {
        const locks = installWebLockManagerMock();
        const secret = new Uint8Array(32).fill(47);
        const credentials = { token: `e30.${btoa(JSON.stringify({ sub: 'enrolling-account' }))}.signature`,
            secret: encodeBase64(secret, 'base64url') };
        const url = 'https://enrolling-account.example.test';
        const before = { ...createLegacyAccountEncryptionCurrentnessFixture({ secret }), ...first };
        let currentness: typeof before = before;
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
            currentness = { ...before, ...next, version: before.version + 1 };
            observation.update({ id: 'identity-change', seq: 2, createdAt: 2,
                body: { t: 'update-account', id: 'enrolling-account', encryptionCurrentness: currentness } });
            expect(encryption.isCurrentEncryptionGenerationScope(scope)).toBe(keeps);
            // The same owner is what lets Sync keep the open screens instead of starting the Account again.
            expect(await resolve().then(value => value === encryption, () => false)).toBe(keeps);
            if (keeps) expect(readScopedAccountEncryptionIdentity(home.id, credentials)).toMatchObject(next);
        } finally { observation?.dispose(); locks.restore(); }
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
            const opens = async () => (await encryption.decryptEncryptionKey(envelope, { dataKeyPurpose: undefined }).catch((error: unknown) => {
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
            const opens = async () => (await encryption.decryptEncryptionKey(envelope, { dataKeyPurpose: undefined }).catch((error: unknown) => {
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
            expect((await fresh.decryptEncryptionKey(envelope, { dataKeyPurpose: undefined }))?.every((byte, index) => byte === key[index])).toBe(true);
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
