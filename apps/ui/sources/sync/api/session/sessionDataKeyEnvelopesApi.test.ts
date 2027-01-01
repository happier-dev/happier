import 'fake-indexeddb/auto';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionPendingHttpBoundary } from '@/dev/testkit/harness/sessionPendingHttpBoundary';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';

// Transform the real transport graph during collection, before per-request assertions.
import './sessionDataKeyEnvelopesApi';

afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetModules();
});

/**
 * The manager Account's real content key pair. Persisted data-key credentials carry the content
 * private key as `machineKey`, which is exactly what the canonical Account encryption owner opens
 * the caller's own Session envelope with — so the composed test never fabricates a key.
 */
const MANAGER_CONTENT_KEYS = tweetnacl.box.keyPair();

/** A Session's stored shared metadata ciphertext as the Home serves it, sealed with `key`. */
async function sealSharedMetadata(key: Uint8Array, plaintext: unknown): Promise<string> {
    const { AES256Encryption } = await import('@/sync/encryption/encryptor');
    const { encodeBase64 } = await import('@/encryption/base64');
    const [sealed] = await new AES256Encryption(key).encrypt([plaintext]);
    return encodeBase64(sealed!, 'base64');
}

/** The canonical layout-1 owner tuple sealed to the manager, as the Home serves it beside shared metadata. */
async function sealedOwnerMetadata(sessionDataKey?: Uint8Array) {
    const { createPlainSessionCurrentProjectionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { nameSessionInOwnerMetadataV1, sealSessionOwnerMetadataEnvelopeV1 } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1');
    const current = createPlainSessionCurrentProjectionRecordFixture({ metadata: null });
    if (current.ownerMetadata?.t !== 'plain') throw new Error('Expected the canonical owner fixture');
    return sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: { type: 'dataKey', machineKey: MANAGER_CONTENT_KEYS.secretKey },
        ownerMetadata: { ...current.ownerMetadata.v, ...(sessionDataKey ? nameSessionInOwnerMetadataV1('same', sessionDataKey) : {}) }, randomBytes: tweetnacl.randomBytes });
}

const TARGET_HOME_ID = 'srv_envelope_target';

/** An enrolled person: the signed current key the App seals to, and the only one who can open the result. */
async function createAvailableRecipient(recipientAccountId: string, envelopeState: 'missing' | 'prepared' = 'missing') {
    const [{ createFirstAccountPqEnrollmentFromRecoverySecretV1 }, { deriveAccountContentRootV2, deriveAccountXWingSeedV1 },
        { createXWingDraft11Recipient, loadXWingDraft11 }, { openEncryptedDataKeyEnvelopeV1 }, { decodeBase64 }] = await Promise.all([
        import('@happier-dev/protocol/crypto/accountPqEnrollment'), import('@happier-dev/protocol/crypto/keyDerivation'),
        import('@happier-dev/protocol/crypto/xWingDraft11'), import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1'),
        import('@/encryption/base64')]);
    const recoverySecret = tweetnacl.randomBytes(32);
    const signedXWingRecipient = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
        homeId: TARGET_HOME_ID, accountId: recipientAccountId, recoverySecret, randomBytes: tweetnacl.randomBytes });
    const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(recoverySecret)));
    const kem = await loadXWingDraft11();
    return {
        open: (encryptedDataKey: string) => openEncryptedDataKeyEnvelopeV1({
            envelope: decodeBase64(encryptedDataKey, 'base64'), purpose: 'session', recipient, kem }),
        item: {
            recipientAccountId, envelopeState,
            contentKey: { status: 'unavailable' as const, reason: 'encryption_setup_required' as const },
            currentRecipient: { recipientEd25519Pk: signedXWingRecipient.binding.ed25519Pk, signedXWingRecipient },
        },
    };
}

async function setup(options?: Readonly<{ accountEncryption?: 'plain' | 'e2ee'; identifiedHome?: boolean; storageScope?: string }>) {
    vi.stubEnv('EXPO_PUBLIC_HAPPY_STORAGE_SCOPE', options?.storageScope ?? `envelope-${crypto.randomUUID()}`);
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    const active = await upsertAndActivateServer({ serverUrl: 'https://active.example', name: 'Active' });
    const { resolveServerProfileScopeId, setServerProfileIdentityForUrl, upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
    const unidentified = await upsertServerProfile({ serverUrl: 'https://target.example', name: 'Target' });
    // Sealing to an enrolled person needs the Home their signed key names.
    const profile = options?.identifiedHome
        ? await setServerProfileIdentityForUrl(unidentified.serverUrl, TARGET_HOME_ID) ?? unidentified : unidentified;
    const target = { ...profile, id: resolveServerProfileScopeId(profile) };
    const { storage } = await import('@/sync/domains/state/storageStore');
    storage.getState().activateProfileScope({ serverId: active.id, accountId: 'active-account' });
    const token = (sub: string) => `e30.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature`;
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { encodeBase64 } = await import('@/encryption/base64');
    // Persistent credentials and HTTP are the replaced system boundaries.
    vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementation(async url => ({
        token: token(url === 'https://target.example' ? 'target-account' : 'active-account'),
        ...(options?.accountEncryption === 'e2ee' ? {
            encryption: {
                publicKey: encodeBase64(MANAGER_CONTENT_KEYS.publicKey, 'base64'),
                machineKey: encodeBase64(MANAGER_CONTENT_KEYS.secretKey, 'base64'),
            },
        } : {}),
    }));
    const request = vi.fn(async (_url: string, _init?: RequestInit): Promise<Response> => new Response(JSON.stringify({ status: 'not_required' })));
    const sessionBoundary = createSessionReadBatchHttpBoundary(component => component.path === '/v2/sessions/read-batch'
        ? undefined : request(String(component.url), { method: component.method, headers: component.headers, signal: component.signal }));
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    setRuntimeFetch(async (url, init) => {
        const targetUrl = new URL(String(url));
        if (targetUrl.pathname === '/v1/auth/ping') return new Response('{}');
        // The persisted key binding the Account encryption owner admits material against comes from
        // the canonical currentness fixture, derived from the credentials this device holds.
        if (targetUrl.pathname === '/v1/account/encryption/currentness' && options?.accountEncryption === 'e2ee') {
            const { createAccountEncryptionCurrentnessFixtureForCredentials } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
            const credentials = await TokenStorage.getCredentialsForServerUrl(targetUrl.origin);
            return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(credentials!));
        }
        if (targetUrl.pathname === '/v2/sessions/read-batch') {
            const response = await sessionBoundary.handle({ home: targetUrl.origin, method: init?.method ?? 'GET',
                path: targetUrl.pathname, url: targetUrl, accountId: null, headers: new Headers(init?.headers),
                body: JSON.parse(String(init?.body)), signal: init?.signal });
            if (!response) throw new Error('Session batch boundary omitted its response');
            return response;
        }
        return request(String(url), init);
    });
    return { target, request, token, TokenStorage };
}

describe('Temporary computer Session initial access recovery', () => {
    it.each([
        'interrupted', 'already prepared', 'envelope request failed', 'envelope request failed after first-turn delivery',
        'owner Session key unavailable', 'reader needs key setup',
    ] as const)('settles Team access after an App restart (%s)', async (scenario) => {
        const browserStorage = installLocalStorageMock();
        try {
            const { createMaterializedRunnerProjectionFixture } = await import('@/dev/testkit/fixtures/runnerMaterializationFixtures');
            const { RunnerPreparedAuthoringV1Schema } = await import('@happier-dev/protocol/ephemeralRunner/launchManifest');
            const { makeSignedAccountResourceRecipient } = await import('@/dev/testkit/harness/accountResourceRecipient');
            const { ephemeralRunnerActivationPathV1 } = await import('@happier-dev/protocol/ephemeralRunner/routes');
            const { PatchSessionDataKeyEnvelopesV1Schema } = await import('@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes');
            const { encodeBase64 } = await import('@/encryption/base64');
            const { sealLegacySessionDataKeyEnvelopeFixtureV1: encryptDataKeyForRecipientV0 } = await import('@happier-dev/protocol/testing/legacySessionDataKeyEnvelopeFixture');
            const { acceptRunnerCreatorActivationBinding, writePreparedRunnerCreatorLaunchCustody } =
                await import('@/sync/domains/ephemeralRunner/runnerCreatorLaunchCustody');

            const setupOptions = { accountEncryption: 'e2ee', identifiedHome: true, storageScope: `envelope-${crypto.randomUUID()}` } as const;
            const startingApp = await setup(setupOptions);
            const scope = { serverId: startingApp.target.id, accountId: 'target-account' };
            const activationId = '00000000-0000-4000-8000-000000000096';
            const draftId = crypto.randomUUID();
            const sessionId = 'team-runner-session';
            const teamId = 'team-a';
            const deliverFirstTurn = scenario === 'envelope request failed after first-turn delivery';
            const shouldFailEnvelope = scenario === 'envelope request failed' || deliverFirstTurn;
            const ownerKeyUnavailable = scenario === 'owner Session key unavailable';
            const shouldRecoverEnvelope = shouldFailEnvelope || ownerKeyUnavailable;
            const readerNeedsKeySetup = scenario === 'reader needs key setup';
            const preparedAuthoring = RunnerPreparedAuthoringV1Schema.parse({
                v: 1, actionsSettings: { v: 1, actions: {} }, mcpMaterial: null, agentPluginDistribution: null,
                authoring: {
                    targetType: 'new_session',
                    executionTarget: { kind: 'temporary_computer', serverId: scope.serverId, artifactTarget: 'linux-x64',
                        workspace: { kind: 'choose_on_endpoint' } },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.codex', localId: 'codex' } },
                    permissionMode: 'default', modelSelection: null, transcriptStorage: 'persisted', profileId: null,
                    environmentVariables: null, capabilitySelection: { mcp: { v: 1, managedServersEnabled: true,
                        forceIncludeServerIds: [], forceExcludeServerIds: [] } },
                    connectedServices: null, checkoutCreationDraft: null, resumeSessionId: null, terminal: null,
                    windowsRemoteSessionLaunchMode: null, windowsRemoteSessionConsole: null, windowsTerminalWindowName: null,
                    acpSessionModeId: null, sessionConfigOptionOverrides: null, access: null, primaryTeamId: teamId,
                    organizationPlacement: { folderId: null, tagIds: [] },
                },
                composer: { text: shouldFailEnvelope ? 'Start the review' : '', references: [], attachments: [] }, files: [],
                attachmentDestination: { uploadLocation: 'workspace', workspaceRelativeDir: '.happier/uploads',
                    vcsIgnoreStrategy: 'git_info_exclude', vcsIgnoreWritesEnabled: true },
            });
            const { projection: accountRecipient } = await makeSignedAccountResourceRecipient({
                homeId: TARGET_HOME_ID, accountId: scope.accountId, recoverySecret: tweetnacl.randomBytes(32) });
            const projection = createMaterializedRunnerProjectionFixture({
                scope, activationId, draftId, sessionId, machineId: 'temporary-machine', preparedAuthoring,
                endpointFactsRecipient: {
                    mode: 'e2ee', creatorAccountId: scope.accountId,
                    accountSigningPublicKey: accountRecipient.recipientEd25519Pk, accountRecipient,
                },
            });
            await writePreparedRunnerCreatorLaunchCustody({ scope, activationId, preparedAuthoring,
                attachmentUpload: { attachmentMessageLocalId: 'attachments', firstTurnLocalId: 'first-turn',
                    maxFileBytes: 1024, files: [] } });
            await acceptRunnerCreatorActivationBinding(scope, { ...projection, state: 'consented', materialization: null });
            const persistRecoveryReference = async () => {
                const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
                await prepareSessionDraftPersistenceStorage();
                const { flushSessionDraftLocally, writeNewSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
                writeNewSessionDraft({ scope, draftId, materializationIntent: 'userEdit',
                    patch: { authoring: { temporaryComputerActivationRef: { v: 1, activationId, createdOnDeviceLabel: 'Creator device' } } } });
                await flushSessionDraftLocally({ scope, address: { kind: 'newSession', draftId } });
            };
            if (shouldFailEnvelope) await persistRecoveryReference();

            // The Home has committed the Session and its Team audience. The durable
            // recipient slot is still empty when the starting App loses its response.
            const sessionDataKey = tweetnacl.randomBytes(32);
            const reader = await createAvailableRecipient('team-reader');
            const row = {
                id: sessionId, createdAt: 1, updatedAt: 2, seq: 3, active: true, activeAt: 2,
                encryptionMode: 'e2ee', dataEncryptionKey: encryptDataKeyForRecipientV0(
                    sessionDataKey, encodeBase64(MANAGER_CONTENT_KEYS.publicKey, 'base64')),
                metadataLayoutVersion: 1, metadataVersion: 1,
                metadata: await sealSharedMetadata(sessionDataKey, { v: 1, teamShareStatementV1: { v: 1, teamIds: [teamId] } }),
                ownerMetadata: await sealedOwnerMetadata(),
                agentStateVersion: 0, agentState: null, share: null,
            };
            const envelopePath = `/v2/sessions/${sessionId}/data-key/envelopes`;
            const committedEnvelopes: string[] = [];
            const features = createRootLayoutFeaturesResponse();
            features.capabilities.session.pendingInput = { protocolVersion: 1 };
            const pendingPath = `/v2/sessions/${sessionId}/pending`;
            const pendingMessages = createSessionPendingHttpBoundary(sessionId);
            const firstTurnPath = `/v2/sessions/${sessionId}/messages/by-local-id/first-turn`;
            let firstTurnEnqueueRequests = 0;
            let firstTurnDelivered = false;
            const firstPromptEnqueued = createDeferred<void>();
            const envelopeFailure = new Error('Test Home disconnected during envelope delivery');
            let failNextEnvelopeWrite = shouldFailEnvelope;
            let serveOwnerKey = !ownerKeyUnavailable;
            const serveCommittedHome = async (url: string, init?: RequestInit): Promise<Response> => {
                const { pathname } = new URL(url);
                if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') return Response.json(features);
                if (pathname === ephemeralRunnerActivationPathV1(activationId)) return Response.json(projection);
                if (pathname === `/v2/sessions/${sessionId}`) {
                    return Response.json({ session: serveOwnerKey ? row : { ...row, dataEncryptionKey: null } });
                }
                if (pathname === firstTurnPath) {
                    const message = pendingMessages.enqueued.get('first-turn');
                    return firstTurnDelivered && message
                        ? Response.json({ message: { ...message, id: 'first-message', seq: 1, createdAt: 1 } })
                        : Response.json({ error: 'not_found' }, { status: 404 });
                }
                if (pathname === pendingPath && init?.method === 'GET') {
                    const pending = firstTurnDelivered ? [] : Array.from(pendingMessages.enqueued.values(), (message, index) => ({
                        ...message, status: 'queued', position: index + 1, createdAt: 1, updatedAt: 1,
                        discardedAt: null, discardedReason: null, authorAccountId: scope.accountId,
                    }));
                    return Response.json({ pending, pendingVersion: pending.length });
                }
                if (pathname === pendingPath && init?.method === 'POST') {
                    firstTurnEnqueueRequests++;
                    // Home refuses a new encrypted record for an already admitted local id.
                    if (pendingMessages.enqueued.has('first-turn')) {
                        return Response.json({ error: 'invalid-params', code: 'session_input_idempotency_conflict' }, { status: 400 });
                    }
                    const pendingResponse = pendingMessages.handle(url, init);
                    if (!pendingResponse) throw new Error('Pending boundary omitted its response');
                    firstPromptEnqueued.resolve();
                    return pendingResponse;
                }
                if (pathname === envelopePath && init?.method === 'PATCH') {
                    if (failNextEnvelopeWrite) {
                        failNextEnvelopeWrite = false;
                        // The first prompt must reach Home while the envelope pass is still pending.
                        await firstPromptEnqueued.promise;
                        throw envelopeFailure;
                    }
                    const { entries } = PatchSessionDataKeyEnvelopesV1Schema.parse(JSON.parse(String(init.body)));
                    expect(entries.map(entry => entry.recipientAccountId)).toEqual([reader.item.recipientAccountId]);
                    committedEnvelopes.push(entries[0]!.encryptedDataKey);
                    return Response.json({ appliedCount: entries.length });
                }
                if (pathname === envelopePath) {
                    if (readerNeedsKeySetup) return Response.json({ status: 'required',
                        summary: { pending: 0, prepared: 0, invalid: 0, recipientKeyUnavailable: 1 },
                        items: [{ ...reader.item, currentRecipient: undefined }], nextCursor: null });
                    const pending = committedEnvelopes.length === 0;
                    return Response.json({ status: 'required',
                        summary: { pending: pending ? 1 : 0, prepared: pending ? 0 : 1, invalid: 0, recipientKeyUnavailable: 0 },
                        items: pending ? [reader.item] : [], nextCursor: null });
                }
                if (pathname.endsWith('/turns')) return Response.json({ error: 'not_found' }, { status: 404 });
                throw new Error(`Unexpected request ${pathname}`);
            };
            startingApp.request.mockImplementation(serveCommittedHome);
            if (scenario === 'already prepared') {
                const { prepareSessionDataKeyEnvelopesDetached } = await import('./sessionDataKeyEnvelopesApi');
                await expect(prepareSessionDataKeyEnvelopesDetached({ scope, sessionId, availability: 'available' }))
                    .resolves.toMatchObject({ status: 'complete', preparedCount: 1 });
                expect(reader.open(committedEnvelopes[0]!)).toEqual(sessionDataKey);
            } else {
                expect(committedEnvelopes).toHaveLength(0);
            }

            // Reopen with the persisted device custody and the Home's committed result. No owner daemon is present.
            const openRecoveryApp = async (seedRecoveryReference = false) => {
                vi.resetModules();
                const reopenedApp = await setup(setupOptions);
                reopenedApp.request.mockImplementation(serveCommittedHome);
                const { loadPreparedSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
                const syncRuntime = await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: shouldRecoverEnvelope });
                onTestFinished(syncRuntime.dispose);
                if (seedRecoveryReference) await persistRecoveryReference();
                const { recoverMaterializedTemporaryComputerSessionForSession } =
                    await import('@/components/sessions/new/navigation/settleMaterializedTemporaryComputerSession');
                const { createRunnerActivationClient } = await import('@/sync/api/ephemeralRunner/runnerActivationClient');
                const { listNewSessionDraftProjections } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
                const { projectMaterializedTemporaryComputerRecoveryCandidates } =
                    await import('@/components/sessions/shell/useMaterializedTemporaryComputerSessionRecovery');
                const { createServerFetchAtEndpoint } = await import('@/sync/http/client');
                const { createServerRequestForServerAccountScope } =
                    await import('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope');
                const activationClient = createRunnerActivationClient(createServerRequestForServerAccountScope({
                    scope, activeRequest: createServerFetchAtEndpoint({ endpointUrl: reopenedApp.target.serverUrl, serverId: scope.serverId }),
                }));
                return () => recoverMaterializedTemporaryComputerSessionForSession({ scope, sessionId,
                    candidates: shouldRecoverEnvelope
                        ? projectMaterializedTemporaryComputerRecoveryCandidates(listNewSessionDraftProjections(scope))
                        : [{ draftId, activationId, launchUserAttemptId: null }],
                    readActivation: activationClient.read });
            };

            let recover = await openRecoveryApp(ownerKeyUnavailable);
            if (shouldFailEnvelope) {
                await expect.soft(recover()).rejects.toThrow();
                expect(failNextEnvelopeWrite).toBe(false);
                expect(committedEnvelopes).toHaveLength(0);
                expect([...pendingMessages.enqueued.keys()]).toEqual(['first-turn']);
                firstTurnDelivered = deliverFirstTurn;
                recover = await openRecoveryApp();
            }
            if (ownerKeyUnavailable) {
                await expect.soft(recover()).rejects.toMatchObject({ code: 'session_data_key_unavailable' });
                expect(committedEnvelopes).toHaveLength(0);
                serveOwnerKey = true;
                recover = await openRecoveryApp();
            }
            await expect(recover()).resolves.toBe('settled');
            await expect(recover()).resolves.toBe('not_found');
            expect(committedEnvelopes).toHaveLength(readerNeedsKeySetup ? 0 : 1);
            if (!readerNeedsKeySetup) expect(reader.open(committedEnvelopes[0]!)).toEqual(sessionDataKey);
            if (shouldFailEnvelope) {
                expect([...pendingMessages.enqueued.keys()]).toEqual(['first-turn']);
                expect(firstTurnEnqueueRequests).toBe(1);
            }
        } finally {
            browserStorage.restore();
        }
    });
});

describe('Session envelope exact Account transport', () => {
    it('admits a due page with a Team history cursor and refuses an extended recipient row', async () => {
        const env = await setup();
        const { readSessionDataKeyEnvelopeDuePage, runWithSessionEnvelopeAuthority } = await import('./sessionDataKeyEnvelopeTransport');
        const { encodeSessionTeamHistoryDueCursorV1 } = await import('@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes');
        const member = { teamId: 'team-1', teamMembershipId: 'membership-1', recipientAccountId: 'recipient-1' };
        const page = { items: [], embeds: [], teamMembers: [member],
            nextCursor: encodeSessionTeamHistoryDueCursorV1(member.teamMembershipId) };
        env.request.mockImplementationOnce(async () => Response.json({ ...page, serverHint: true }));
        env.request.mockImplementationOnce(async () => Response.json({
            ...page, teamMembers: [{ ...member, requiresFreshSignIn: true }],
        }));
        const read = () => runWithSessionEnvelopeAuthority({
            scope: { serverId: env.target.id, accountId: 'target-account' },
        }, bound => readSessionDataKeyEnvelopeDuePage(bound, null));

        await expect(read()).resolves.toEqual(page);
        await expect(read()).rejects.toThrow();
    });

    it('shares equivalent page reads across captured callers while cancellation detaches only one reader', async () => {
        const env = await setup();
        const { createSessionDataKeyEnvelopeClient } = await import('./sessionDataKeyEnvelopesApi');
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const signals: Array<AbortSignal | null | undefined> = [];
        env.request.mockImplementation(async (_url, init) => {
            signals.push(init?.signal);
            await Promise.race([held, new Promise<never>((_resolve, reject) => init?.signal?.addEventListener('abort',
                () => reject(new DOMException('Aborted', 'AbortError')), { once: true }))]);
            return Response.json({ status: 'not_required' });
        });
        const firstAbort = new AbortController();
        const options = { scope: { serverId: env.target.id, accountId: 'target-account' }, sessionId: 'same', availability: 'available' as const };
        const departed = createSessionDataKeyEnvelopeClient({ ...options, signal: firstAbort.signal }).fetchPage(null)
            .then(() => 'disclosed', () => 'cancelled');
        const survivor = createSessionDataKeyEnvelopeClient(options).fetchPage(null);
        await vi.waitFor(() => expect(signals.length).toBeGreaterThan(0));
        firstAbort.abort();
        await expect(departed).resolves.toBe('cancelled');
        const cancelledSurvivor = signals.at(-1)?.aborted;
        release();
        await expect(survivor).resolves.toEqual({ status: 'not_required' });
        expect(cancelledSurvivor).toBe(false);
        expect(env.request).toHaveBeenCalledTimes(1);
    });

    it('separates audience and cursor pages and never lets a post-PATCH read join a pre-write observation', async () => {
        const env = await setup();
        const { createSessionDataKeyEnvelopeClient } = await import('./sessionDataKeyEnvelopesApi');
        const { encodeSessionDataKeyEnvelopeCursorV1 } = await import('@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes');
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        let getCount = 0;
        env.request.mockImplementation(async (_url, init) => {
            if (init?.method === 'PATCH') return Response.json({ appliedCount: 0 });
            getCount += 1;
            if (getCount === 1) await held;
            return Response.json({ status: 'not_required' });
        });
        const options = { scope: { serverId: env.target.id, accountId: 'target-account' }, sessionId: 'same', availability: 'available' as const };
        const client = createSessionDataKeyEnvelopeClient(options);
        const old = client.fetchPage(null);
        try {
            await vi.waitFor(() => expect(getCount).toBe(1));
            await client.patchPage({ entries: [] });
            const current = client.fetchPage(null);
            await vi.waitFor(() => expect(getCount).toBe(2));
            release();
            await Promise.all([old, current]);
            await Promise.all([client.fetchPage(null),
                createSessionDataKeyEnvelopeClient({ ...options, state: 'all' }).fetchPage(null),
                client.fetchPage(encodeSessionDataKeyEnvelopeCursorV1('recipient'))]);
            expect(getCount).toBe(5);
        } finally { release(); await old; }
    });

    it.each([
        { payload: { error: 'credential_scope_denied' }, code: 'credential_scope_denied' },
        { payload: { error: 'credential_scope_denied', unknownTransitFact: true }, code: 'credential_scope_denied' },
        { payload: { error: 'credential_scope_denied', requestId: 42 }, code: 'session_data_key_envelope_request_failed' },
    ])('preserves the typed scope refusal: $code', async ({ payload, code }) => {
        const env = await setup();
        const { createSessionDataKeyEnvelopeClient } = await import('./sessionDataKeyEnvelopesApi');
        env.request.mockImplementation(async () => Response.json(payload, { status: 403 }));
        const client = createSessionDataKeyEnvelopeClient({ scope: { serverId: env.target.id, accountId: 'target-account' },
            sessionId: 'same', availability: 'available' });
        await expect(client.fetchPage(null)).rejects.toMatchObject({ code, status: 403 });
        await expect(client.patchPage({ entries: [] })).rejects.toMatchObject({ code, status: 403 });
    });

    it('reads the nested resource with target credentials and rejects an Account mismatch before discovery', async () => {
        const env = await setup();
        const { createSessionDataKeyEnvelopeClient } = await import('./sessionDataKeyEnvelopesApi');
        const args = {
            scope: { serverId: env.target.id, accountId: 'target-account' },
            sessionId: 'same/id', availability: 'available' as const,
            isCurrent: () => true,
        };
        await expect(createSessionDataKeyEnvelopeClient(args).fetchPage(null)).resolves.toEqual({ status: 'not_required' });
        expect(env.request.mock.calls[0]?.[0]).toBe('https://target.example/v2/sessions/same%2Fid/data-key/envelopes?state=action_required');
        expect(new Headers(env.request.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe(`Bearer ${env.token('target-account')}`);
        env.request.mockClear();
        await expect(createSessionDataKeyEnvelopeClient({ ...args, scope: { ...args.scope, accountId: 'wrong' } }).fetchPage(null)).rejects.toThrow();
        expect(env.request).not.toHaveBeenCalled();
    });

    it('fails unsupported collection access without probing and preserves typed server errors', async () => {
        const env = await setup();
        const { createSessionDataKeyEnvelopeClient } = await import('./sessionDataKeyEnvelopesApi');
        const args = { scope: { serverId: env.target.id, accountId: 'target-account' }, sessionId: 'same', isCurrent: () => true };
        await expect(createSessionDataKeyEnvelopeClient({ ...args, availability: 'unavailable' }).fetchPage(null)).rejects.toMatchObject({ code: 'session_access_sharing_unavailable' });
        expect(env.request).not.toHaveBeenCalled();
        env.request.mockImplementation(async () => new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 }));
        await expect(createSessionDataKeyEnvelopeClient({ ...args, availability: 'available' }).fetchPage(null)).rejects.toMatchObject({ code: 'forbidden', status: 403 });
        expect(env.request.mock.calls).toHaveLength(1);
    });

    it('preserves a missing Session refusal without discovering recipient identities', async () => {
        const env = await setup();
        const { prepareSessionDataKeyEnvelopesForScope } = await import('./sessionDataKeyEnvelopesApi');
        env.request.mockImplementation(async url => {
            const path = new URL(url).pathname;
            if (path.includes('/account/encryption')) return Response.json({ mode: 'plain', version: 1,
                signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
            if (path === '/v2/sessions/same') return Response.json({ error: 'Session not found' }, { status: 404 });
            throw new Error(`Unexpected request ${path}`);
        });
        await expect(prepareSessionDataKeyEnvelopesForScope({ scope: { serverId: env.target.id, accountId: 'target-account' },
            sessionId: 'same', availability: 'available', isCurrent: () => true }))
            .rejects.toMatchObject({ errorCode: 'not_found', httpStatus: 404 });
        expect(env.request.mock.calls.some(([url]) => url.endsWith('/turns') || url.includes('/data-key/envelopes'))).toBe(false);
    });

    it('prepares a plain Session without opening keys or discovering recipient identities', async () => {
        const env = await setup();
        const { prepareSessionDataKeyEnvelopesForScope } = await import('./sessionDataKeyEnvelopesApi');
        env.request.mockImplementation(async url => {
            const path = new URL(url).pathname;
            if (path.includes('/account/encryption')) return new Response(JSON.stringify({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
            if (path === '/v2/sessions/same') return new Response(JSON.stringify({ session: {
                id: 'same', createdAt: 1, updatedAt: 2, seq: 0, active: true, activeAt: 2,
                encryptionMode: 'plain', dataEncryptionKey: null, metadataVersion: 1, metadata: '{}',
                agentStateVersion: 1, agentState: null, share: null,
            } }));
            if (path.endsWith('/turns')) return Response.json({ error: 'not_found' }, { status: 404 });
            throw new Error(`Unexpected request ${path}`);
        });
        await expect(prepareSessionDataKeyEnvelopesForScope({
            scope: { serverId: env.target.id, accountId: 'target-account' },
            sessionId: 'same', availability: 'available', isCurrent: () => true,
        })).resolves.toMatchObject({ status: 'not_required', preparedCount: 0 });
        expect(env.request.mock.calls.every(([url]) => !url.includes('/data-key/envelopes'))).toBe(true);
        expect(env.request.mock.calls.some(([url]) => url.endsWith('/turns'))).toBe(false);
    });

    it.each([
        ['session_access_authentication_required', 403],
        ['session_access_authentication_unavailable', 503],
    ] as const)('preserves %s through the envelope transport and existing recovery presenter', async (code, status) => {
        const env = await setup();
        const { createSessionDataKeyEnvelopeClient } = await import('./sessionDataKeyEnvelopesApi');
        const { presentSessionAccessFailure, presentSessionAccessReason } = await import('@/components/sessions/access/presentSessionAccessFailure');
        env.request.mockImplementation(async () => new Response(JSON.stringify({ error: code }), { status }));
        const client = createSessionDataKeyEnvelopeClient({
            scope: { serverId: env.target.id, accountId: 'target-account' },
            sessionId: 'same', availability: 'available', isCurrent: () => true,
        });
        const failure = await client.fetchPage(null).catch((error: unknown) => error);
        expect(failure).toMatchObject({ code, status });
        expect(presentSessionAccessFailure(failure)).toEqual({ ...presentSessionAccessReason(code), retryable: false });
        // A sign-in requirement is surfaced once; the client cannot replay a mutation.
        expect(env.request.mock.calls).toHaveLength(1);
    });

    it.each(['missing', 'prepared'] as const)('prepares a real E2EE Session for a %s recipient so it opens the exact Session DEK', async (envelopeState) => {
        const env = await setup({ accountEncryption: 'e2ee', identifiedHome: true });
        const { encodeBase64, decodeBase64 } = await import('@/encryption/base64');
        const { sealLegacySessionDataKeyEnvelopeFixtureV1: encryptDataKeyForRecipientV0 } = await import('@happier-dev/protocol/testing/legacySessionDataKeyEnvelopeFixture');
        const { openEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
        const { prepareSessionDataKeyEnvelopesForScope } = await import('./sessionDataKeyEnvelopesApi');

        // The one Session DEK, sealed to the manager exactly as the Home stores it.
        const sessionDataKey = new Uint8Array(32).fill(11);
        const callerEnvelope = encryptDataKeyForRecipientV0(
            sessionDataKey,
            encodeBase64(MANAGER_CONTENT_KEYS.publicKey, 'base64'),
        );
        const recipient = await createAvailableRecipient('recipient-1', envelopeState);
        const { item } = recipient;

        const events: string[] = [];
        let uploaded: { recipientAccountId: string; encryptedDataKey: string } | null = null;
        let envelopePages = 0;
        env.request.mockImplementation(async (url, init) => {
            const path = new URL(url).pathname;
            if (path.includes('/account/encryption')) return new Response(JSON.stringify({
                mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing-current',
                contentKeyFingerprint: 'content-current', updatedAt: 1,
                recipientEnvelopeReadiness: { status: 'available' },
            }));
            if (path === '/v2/sessions/same') {
                events.push('session');
                return new Response(JSON.stringify({ session: {
                    id: 'same', createdAt: 1, updatedAt: 2, seq: 3, active: true, activeAt: 2,
                    encryptionMode: 'e2ee', dataEncryptionKey: callerEnvelope,
                    metadataLayoutVersion: 1, metadataVersion: 4, metadata: await sealSharedMetadata(sessionDataKey, { v: 1, teamShareStatementV1: { v: 1, teamIds: [], accountIds: ['recipient-1'] } }),
                    ownerMetadata: await sealedOwnerMetadata(sessionDataKey),
                    agentStateVersion: 5, agentState: null, share: null,
                } }));
            }
            if (path.endsWith('/turns')) return Response.json({ error: 'not_found' }, { status: 404 });
            if (path.endsWith('/data-key/envelopes') && init?.method === 'PATCH') {
                events.push('patch');
                const body = JSON.parse(String(init.body)) as { entries: typeof uploaded[] };
                expect(body.entries.map(entry => entry?.recipientAccountId)).toEqual(['recipient-1']);
                uploaded = body.entries[0] ?? null;
                return new Response(JSON.stringify({ appliedCount: 1 }));
            }
            if (path.endsWith('/data-key/envelopes')) {
                envelopePages += 1;
                events.push(`get:${envelopePages}`);
                const includesRecipient = envelopeState === 'missing' || new URL(url).searchParams.get('state') === 'all';
                return new Response(JSON.stringify(envelopePages === 1
                    ? { status: 'required', summary: { prepared: envelopeState === 'prepared' ? 2 : 0, pending: envelopeState === 'missing' ? 1 : 0, invalid: 0, recipientKeyUnavailable: 0 }, items: includesRecipient ? (envelopeState === 'prepared' ? [{ ...item, recipientAccountId: 'unrelated-recipient' }, item] : [item]) : [], nextCursor: null }
                    : { status: 'required', summary: { prepared: envelopeState === 'prepared' ? 2 : 1, pending: 0, invalid: 0, recipientKeyUnavailable: 0 }, items: [], nextCursor: null }));
            }
            throw new Error(`Unexpected request ${path}`);
        });

        const onProgress = vi.fn(() => { events.push('progress'); });
        const outcome = await prepareSessionDataKeyEnvelopesForScope({
            scope: { serverId: env.target.id, accountId: 'target-account' },
            sessionId: 'same', availability: 'available', isCurrent: () => true,
            ...(envelopeState === 'prepared' ? { reprepareRecipientAccountId: 'recipient-1' } : {}),
            onProgress,
        });

        expect(outcome.status).toBe('complete');
        const { SessionAccessEncryptionPrepareResultV1Schema } = await import('@happier-dev/protocol/sessions/access/sessionAccessActionsV1');
        expect(SessionAccessEncryptionPrepareResultV1Schema.parse(outcome)).toEqual(outcome);
        expect(outcome.preparedCount).toBe(1);
        expect(env.request.mock.calls.some(([url]) => url.endsWith('/turns'))).toBe(false);
        // The recipient recovers the exact 32 bytes the manager opened from its own envelope —
        // not a re-keyed value, and not the manager's Account material.
        const opened = recipient.open(uploaded!.encryptedDataKey);
        expect(opened).toEqual(sessionDataKey);
        expect(opened?.byteLength).toBe(32);
        // Nobody else can open it, including the manager whose envelope supplied the key.
        expect(openEncryptedDataKeyEnvelopeV1({
            envelope: decodeBase64(uploaded!.encryptedDataKey, 'base64'),
            recipientSecretKeyOrSeed: MANAGER_CONTENT_KEYS.secretKey,
        })).toBeNull();
        // Snapshot, then the served row that proves the key, before discovery; progress only after
        // the server acknowledged the commit.
        expect(events).toEqual(['session', 'session', 'get:1', 'patch', 'progress', 'get:2']);
        expect(onProgress).toHaveBeenCalledWith({
            preparedCount: 1,
            pagesCommitted: 1,
            actionableTotal: 1,
        });
        // The rendered aggregate is the server's own, refreshed by the final recheck page.
        expect(outcome.summary).toEqual({ prepared: envelopeState === 'prepared' ? 2 : 1, pending: 0, invalid: 0, recipientKeyUnavailable: 0 });
    });

    it.each([
        ['Saved Secret', 'its own non-Session content', { name: 'deploy token', value: 'redacted' }, null],
        ['Workflow', 'Session metadata it cannot open', { v: 1 }, new Uint8Array(32).fill(1)],
        ['Machine', 'layout-1 claimed over a flat record', { host: 'alice', platform: 'linux' }, null],
    ] as const)('seals nothing when a malicious Home serves a %s key as the Session key with %s', async (_resource, _case, plaintext, metadataKey) => {
        const env = await setup({ accountEncryption: 'e2ee' });
        const { encodeBase64 } = await import('@/encryption/base64');
        const { sealLegacySessionDataKeyEnvelopeFixtureV1: encryptDataKeyForRecipientV0 } = await import('@happier-dev/protocol/testing/legacySessionDataKeyEnvelopeFixture');
        const { prepareSessionDataKeyEnvelopesForScope } = await import('./sessionDataKeyEnvelopesApi');
        // A resource key this manager can open, listed by the Home as this Session's envelope.
        const foreignResourceKey = new Uint8Array(32).fill(0x5a);
        const metadata = await sealSharedMetadata(metadataKey ?? foreignResourceKey, plaintext);
        const ownerMetadata = await sealedOwnerMetadata();
        const recipient = await createAvailableRecipient('recipient-1');
        const patches: string[] = [];
        env.request.mockImplementation(async (url, init) => {
            const path = new URL(url).pathname;
            if (path.includes('/account/encryption')) return Response.json({ mode: 'e2ee', version: 1,
                signingKeyFingerprint: 'signing-current', contentKeyFingerprint: 'content-current', updatedAt: 1,
                recipientEnvelopeReadiness: { status: 'available' } });
            if (path === '/v2/sessions/same') return Response.json({ session: {
                id: 'same', createdAt: 1, updatedAt: 2, seq: 3, active: true, activeAt: 2,
                encryptionMode: 'e2ee',
                dataEncryptionKey: encryptDataKeyForRecipientV0(foreignResourceKey, encodeBase64(MANAGER_CONTENT_KEYS.publicKey, 'base64')),
                metadataLayoutVersion: 1, metadataVersion: 4, metadata, ownerMetadata,
                agentStateVersion: 5, agentState: null, share: null,
            } });
            if (path.endsWith('/turns')) return Response.json({ error: 'not_found' }, { status: 404 });
            if (init?.method === 'PATCH') { patches.push(path); return Response.json({ appliedCount: 1 }); }
            if (path.endsWith('/data-key/envelopes')) return Response.json({ status: 'required',
                summary: { prepared: 0, pending: 1, invalid: 0, recipientKeyUnavailable: 0 }, items: [recipient.item], nextCursor: null });
            throw new Error(`Unexpected request ${path}`);
        });
        await expect(prepareSessionDataKeyEnvelopesForScope({
            scope: { serverId: env.target.id, accountId: 'target-account' },
            sessionId: 'same', availability: 'available', isCurrent: () => true,
        })).resolves.toMatchObject({ status: 'session_data_key_unavailable', preparedCount: 0 });
        expect(patches).toEqual([]);
    });

    it.each([
        ['a private Session', undefined, []],
        ['a Session shared with one person', { v: 1, teamIds: [], accountIds: ['chosen'] }, ['chosen']],
    ])('gives the key of %s only to the people it names', async (_case, teamShareStatementV1, expected) => {
        const env = await setup({ accountEncryption: 'e2ee', identifiedHome: true });
        const { encodeBase64 } = await import('@/encryption/base64');
        const { sealLegacySessionDataKeyEnvelopeFixtureV1: encryptDataKeyForRecipientV0 } = await import('@happier-dev/protocol/testing/legacySessionDataKeyEnvelopeFixture');
        const { prepareSessionDataKeyEnvelopesForScope } = await import('./sessionDataKeyEnvelopesApi');
        const sessionDataKey = new Uint8Array(32).fill(23);
        const session = {
            id: 'same', createdAt: 1, updatedAt: 2, seq: 3, active: true, activeAt: 2, encryptionMode: 'e2ee',
            dataEncryptionKey: encryptDataKeyForRecipientV0(sessionDataKey, encodeBase64(MANAGER_CONTENT_KEYS.publicKey, 'base64')),
            metadataLayoutVersion: 1, metadataVersion: 4, ownerMetadata: await sealedOwnerMetadata(),
            metadata: await sealSharedMetadata(sessionDataKey, { v: 1, ...(teamShareStatementV1 ? { teamShareStatementV1 } : {}) }),
            agentStateVersion: 5, agentState: null, share: null,
        };
        const listed = await Promise.all([createAvailableRecipient('chosen'), createAvailableRecipient('not-chosen')]);
        const sealedTo: string[] = [];
        env.request.mockImplementation(async (url, init) => {
            const path = new URL(url).pathname;
            if (path.includes('/account/encryption')) return Response.json({ mode: 'e2ee', version: 1,
                signingKeyFingerprint: 'signing-current', contentKeyFingerprint: 'content-current', updatedAt: 1,
                recipientEnvelopeReadiness: { status: 'available' } });
            if (path === '/v2/sessions/same') return Response.json({ session });
            if (path.endsWith('/turns')) return Response.json({ error: 'not_found' }, { status: 404 });
            if (path.endsWith('/data-key/envelopes') && init?.method === 'PATCH') {
                const { entries } = JSON.parse(String(init.body)) as { entries: Array<{ recipientAccountId: string }> };
                sealedTo.push(...entries.map(entry => entry.recipientAccountId));
                return Response.json({ appliedCount: entries.length });
            }
            if (path.endsWith('/data-key/envelopes')) {
                const items = listed.map(({ item }) => item).filter(item => !sealedTo.includes(item.recipientAccountId));
                return Response.json({ status: 'required', items, nextCursor: null,
                    summary: { prepared: sealedTo.length, pending: items.length, invalid: 0, recipientKeyUnavailable: 0 } });
            }
            throw new Error(`Unexpected request ${path}`);
        });
        await expect(prepareSessionDataKeyEnvelopesForScope({
            scope: { serverId: env.target.id, accountId: 'target-account' },
            sessionId: 'same', availability: 'available', isCurrent: () => true,
        })).resolves.toMatchObject({ status: 'incomplete', preparedCount: expected.length });
        expect(sealedTo).toEqual(expected);
    });

    it('keeps a listed person waiting for a layout-0 Session until the owner chooses them, then shares the proven key', async () => {
        // The app entry registers this runtime; the tuple owner under it stays real.
        await import('@/sync/syncEngine');
        const env = await setup({ accountEncryption: 'e2ee', identifiedHome: true });
        const { encodeBase64, decodeBase64 } = await import('@/encryption/base64');
        const { sealLegacySessionDataKeyEnvelopeFixtureV1: encryptDataKeyForRecipientV0 } = await import('@happier-dev/protocol/testing/legacySessionDataKeyEnvelopeFixture');
        const { openEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
        const { createDataKeyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        const { prepareSessionDataKeyEnvelopesForScope } = await import('./sessionDataKeyEnvelopesApi');
        const sessionDataKey = new Uint8Array(32).fill(21);
        const recipient = await createAvailableRecipient('recipient-1');
        // A released 0.2 Session: one flat record sealed with its own key, no layout marker.
        let row: Record<string, unknown> = {
            id: 'same', createdAt: 1, updatedAt: 2, seq: 3, active: true, activeAt: 2, encryptionMode: 'e2ee',
            dataEncryptionKey: encryptDataKeyForRecipientV0(sessionDataKey, encodeBase64(MANAGER_CONTENT_KEYS.publicKey, 'base64')),
            metadataLayoutVersion: 0, metadataVersion: 4,
            metadata: await sealSharedMetadata(sessionDataKey, { path: '/repo', host: 'owner-laptop', summary: { text: 'Old work', updatedAt: 1 } }),
            agentStateVersion: 5, agentState: null, share: null,
        };
        const writes: string[] = [];
        let uploaded: string | null = null;
        env.request.mockImplementation(async (url, init) => {
            const path = new URL(url).pathname;
            const method = init?.method ?? 'GET';
            if (path === '/v1/account/encryption/currentness') return Response.json(createDataKeyAccountEncryptionCurrentnessFixture({
                machineKey: MANAGER_CONTENT_KEYS.secretKey, publicKey: MANAGER_CONTENT_KEYS.publicKey }));
            if (path.includes('/account/encryption')) return Response.json({ mode: 'e2ee', version: 1,
                signingKeyFingerprint: 'signing-current', contentKeyFingerprint: 'content-current', updatedAt: 1,
                recipientEnvelopeReadiness: { status: 'available' } });
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === '/v2/sessions/same' && method === 'PATCH' && row.metadataLayoutVersion === 1) {
                writes.push('statement');
                const body = JSON.parse(String(init?.body)) as { sharedMetadata: { ciphertext: string } };
                row = { ...row, metadataVersion: 6, metadata: body.sharedMetadata.ciphertext };
                return Response.json({ success: true, metadataLayoutVersion: 1,
                    sharedMetadata: { version: 6 }, agentState: { version: 6 } });
            }
            if (path === '/v2/sessions/same' && method === 'PATCH') {
                writes.push('layout');
                const body = JSON.parse(String(init?.body)) as { target: { metadataLayoutVersion: number;
                    sharedMetadata: { ciphertext: string }; ownerMetadata: unknown } };
                row = { ...row, metadataLayoutVersion: body.target.metadataLayoutVersion, metadataVersion: 5,
                    metadata: body.target.sharedMetadata.ciphertext, ownerMetadata: body.target.ownerMetadata, agentStateVersion: 6 };
                return Response.json({ success: true, metadataLayoutVersion: 1,
                    sharedMetadata: { version: 5 }, agentState: { version: 6 } });
            }
            if (path === '/v2/sessions/same') return Response.json({ session: row });
            if (path.endsWith('/turns')) return Response.json({ error: 'not_found' }, { status: 404 });
            if (path.endsWith('/data-key/envelopes') && method === 'PATCH') {
                writes.push('envelope');
                uploaded = (JSON.parse(String(init?.body)) as { entries: Array<{ encryptedDataKey: string }> }).entries[0]!.encryptedDataKey;
                return Response.json({ appliedCount: 1 });
            }
            if (path.endsWith('/data-key/envelopes')) {
                return Response.json({ status: 'required',
                    summary: { prepared: uploaded ? 1 : 0, pending: uploaded ? 0 : 1, invalid: 0, recipientKeyUnavailable: 0 },
                    items: uploaded ? [] : [recipient.item], nextCursor: null });
            }
            throw new Error(`Unexpected request ${method} ${path}`);
        });
        const options = {
            scope: { serverId: env.target.id, accountId: 'target-account' },
            sessionId: 'same', availability: 'available' as const, isCurrent: () => true,
        };
        await expect(prepareSessionDataKeyEnvelopesForScope(options)).resolves.toMatchObject({ status: 'incomplete', preparedCount: 0 });
        expect(writes).toEqual(['layout']);
        await expect(prepareSessionDataKeyEnvelopesForScope({ ...options, reprepareRecipientAccountId: 'recipient-1' }))
            .resolves.toMatchObject({ status: 'complete', preparedCount: 1 });
        // The Session names the person before the key is sealed to them.
        expect(writes).toEqual(['layout', 'statement', 'envelope']);
        const { AES256Encryption } = await import('@/sync/encryption/encryptor');
        const shared = (await new AES256Encryption(sessionDataKey).decrypt([decodeBase64(String(row.metadata), 'base64')]))[0];
        expect(shared).toMatchObject({ teamShareStatementV1: { v: 1, teamIds: [], accountIds: ['recipient-1'] } });
        expect(recipient.open(uploaded!)).toEqual(sessionDataKey);
    }, 180_000);

    it.each(['missing', 'legacy', 'another Session’s'] as const)('keeps %s standalone-key custody unavailable without turns or recipient discovery', async custody => {
        const env = await setup({ accountEncryption: 'e2ee' });
        const { encodeBase64 } = await import('@/encryption/base64');
        const { sealLegacySessionDataKeyEnvelopeFixtureV1: encryptDataKeyForRecipientV0 } = await import('@happier-dev/protocol/testing/legacySessionDataKeyEnvelopeFixture');
        if (custody === 'legacy') {
            vi.mocked(env.TokenStorage.getCredentialsForServerUrl).mockImplementation(async url => ({
                token: env.token(url === 'https://target.example' ? 'target-account' : 'active-account'),
                secret: Buffer.from(new Uint8Array(32).fill(7)).toString('base64url'),
            }));
        }
        env.request.mockImplementation(async url => {
            const path = new URL(url).pathname;
            if (path.includes('/account/encryption')) return Response.json({ mode: 'e2ee', version: 1,
                signingKeyFingerprint: 'signing-current', contentKeyFingerprint: 'content-current', updatedAt: 1,
                recipientEnvelopeReadiness: { status: 'available' } });
            if (path === '/v2/sessions/same' && custody === 'another Session’s') {
                const servedKey = new Uint8Array(32).fill(12);
                return Response.json({ session: {
                    id: 'same', createdAt: 1, updatedAt: 2, seq: 3, active: true, activeAt: 2, encryptionMode: 'e2ee',
                    dataEncryptionKey: encryptDataKeyForRecipientV0(servedKey, encodeBase64(MANAGER_CONTENT_KEYS.publicKey, 'base64')),
                    metadataLayoutVersion: 1, metadataVersion: 4, metadata: await sealSharedMetadata(servedKey, { v: 1 }),
                    ownerMetadata: await sealedOwnerMetadata(new Uint8Array(32).fill(11)), agentStateVersion: 5, agentState: null, share: null,
                } });
            }
            if (path === '/v2/sessions/same') return Response.json({ session: {
                id: 'same', createdAt: 1, updatedAt: 2, seq: 3, active: true, activeAt: 2,
                encryptionMode: 'e2ee', dataEncryptionKey: null, metadataLayoutVersion: 0,
                metadataVersion: 4, metadata: 'not-demanded', agentStateVersion: 5, agentState: null, share: null,
            } });
            throw new Error(`Unexpected request ${path}`);
        });
        const { prepareSessionDataKeyEnvelopesForScope } = await import('./sessionDataKeyEnvelopesApi');
        await expect(prepareSessionDataKeyEnvelopesForScope({ scope: { serverId: env.target.id, accountId: 'target-account' },
            sessionId: 'same', availability: 'available', isCurrent: () => true }))
            .resolves.toMatchObject({ status: 'session_data_key_unavailable', preparedCount: 0, summary: null });
        expect(env.request.mock.calls.some(([url]) => url.endsWith('/turns') || url.includes('/data-key/envelopes'))).toBe(false);
    });

    it('does not carry a Session DEK across an Account-encryption generation change while opening it', async () => {
        const env = await setup({ accountEncryption: 'e2ee' });
        const { encodeBase64 } = await import('@/encryption/base64');
        const { Encryption } = await import('@/sync/encryption/encryption');
        const { sealLegacySessionDataKeyEnvelopeFixtureV1: encryptDataKeyForRecipientV0 } = await import('@happier-dev/protocol/testing/legacySessionDataKeyEnvelopeFixture');
        const { prepareSessionDataKeyEnvelopesForScope } = await import('./sessionDataKeyEnvelopesApi');

        const sessionDataKey = new Uint8Array(32).fill(11);
        const callerEnvelope = encryptDataKeyForRecipientV0(
            sessionDataKey,
            encodeBase64(MANAGER_CONTENT_KEYS.publicKey, 'base64'),
        );
        const originalOpen = Encryption.prototype.decryptEncryptionKey;
        vi.spyOn(Encryption.prototype, 'decryptEncryptionKey').mockImplementation(async function (this: typeof Encryption.prototype, encrypted, scope) {
            const opened = await originalOpen.call(this, encrypted, scope);
            // This is the exact dangerous boundary: the caller's old Session DEK has opened, but
            // the Account encryption owner has moved to a new generation before recipient work
            // begins. Capturing generation only after this await would bless the retired bytes.
            const captured = this.getCurrentEncryptionGenerationScope({ serverId: env.target.id });
            this.configureNativeCryptoWorker({
                scope: {
                    accountId: captured.accountId,
                    serverId: captured.serverId,
                    generation: captured.generation + 1,
                },
            });
            return opened;
        });

        env.request.mockImplementation(async (url) => {
            const path = new URL(url).pathname;
            if (path.includes('/account/encryption')) return new Response(JSON.stringify({
                mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing-current',
                contentKeyFingerprint: 'content-current', updatedAt: 1,
                recipientEnvelopeReadiness: { status: 'available' },
            }));
            if (path === '/v2/sessions/same') return new Response(JSON.stringify({ session: {
                id: 'same', createdAt: 1, updatedAt: 2, seq: 3, active: true, activeAt: 2,
                encryptionMode: 'e2ee', dataEncryptionKey: callerEnvelope,
                metadataLayoutVersion: 0, metadataVersion: 4, metadata: 'sealed-metadata',
                agentStateVersion: 5, agentState: null, share: null,
            } }));
            if (path.endsWith('/turns')) return Response.json({ error: 'not_found' }, { status: 404 });
            if (path.endsWith('/data-key/envelopes')) {
                throw new Error('stale key material must not reach recipient discovery');
            }
            throw new Error(`Unexpected request ${path}`);
        });

        await expect(prepareSessionDataKeyEnvelopesForScope({
            scope: { serverId: env.target.id, accountId: 'target-account' },
            sessionId: 'same', availability: 'available', isCurrent: () => true,
        })).resolves.toMatchObject({ status: 'scope_changed', preparedCount: 0 });
        expect(env.request.mock.calls.every(([url]) => !url.includes('/data-key/envelopes'))).toBe(true);
    });

    it('returns scope_changed when Account encryption changes during the Session snapshot read', async () => {
        const env = await setup({ accountEncryption: 'e2ee' });
        const { Encryption } = await import('@/sync/encryption/encryption');
        const originalCreate = Encryption.createFromContentKeyPair;
        let manager: typeof Encryption.prototype | null = null;
        vi.spyOn(Encryption, 'createFromContentKeyPair').mockImplementation(async params => {
            manager = await originalCreate(params);
            return manager;
        });
        const { prepareSessionDataKeyEnvelopesForScope } = await import('./sessionDataKeyEnvelopesApi');
        env.request.mockImplementation(async url => {
            const path = new URL(url).pathname;
            if (path.includes('/account/encryption')) {
                return new Response(JSON.stringify({
                    mode: 'e2ee',
                    version: 1,
                    signingKeyFingerprint: 'signing-current',
                    contentKeyFingerprint: 'content-current',
                    updatedAt: 1,
                    recipientEnvelopeReadiness: { status: 'available' },
                }));
            }
            if (path === '/v2/sessions/same') {
                if (!manager) throw new Error('Expected Account encryption before Session fetch');
                const scope = manager.getCurrentEncryptionGenerationScope({ serverId: env.target.id });
                manager.configureNativeCryptoWorker({ scope: { ...scope, generation: scope.generation + 1 } });
                return new Response(JSON.stringify({ session: {
                    id: 'same', createdAt: 1, updatedAt: 2, seq: 3, active: true, activeAt: 2,
                    encryptionMode: 'e2ee', dataEncryptionKey: 'retired-envelope',
                    metadataLayoutVersion: 0, metadataVersion: 4, metadata: 'sealed',
                    agentStateVersion: 5, agentState: null, share: null,
                } }));
            }
            if (path.endsWith('/turns')) return Response.json({ error: 'not_found' }, { status: 404 });
            throw new Error(`Unexpected request ${path}`);
        });
        await expect(prepareSessionDataKeyEnvelopesForScope({
            scope: { serverId: env.target.id, accountId: 'target-account' },
            sessionId: 'same', availability: 'available', isCurrent: () => true,
        })).resolves.toMatchObject({ status: 'scope_changed', preparedCount: 0 });
    });

    it('suppresses a response after target credentials change', async () => {
        const env = await setup();
        const { createSessionDataKeyEnvelopeClient } = await import('./sessionDataKeyEnvelopesApi');
        env.request.mockImplementation(async () => {
            await env.TokenStorage.setCredentialsForServerUrl('https://target.example', { serverId: env.target.id }, { token: env.token('replacement') });
            return new Response(JSON.stringify({ status: 'not_required' }));
        });
        await expect(createSessionDataKeyEnvelopeClient({
            scope: { serverId: env.target.id, accountId: 'target-account' }, sessionId: 'same',
            availability: 'available', isCurrent: () => true,
        }).fetchPage(null)).rejects.toMatchObject({ code: 'scope_changed' });
    });
});
