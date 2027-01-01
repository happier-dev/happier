import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { IDBFactory } from 'fake-indexeddb';
import type { Socket } from 'socket.io-client';
import { Platform } from 'react-native';
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest';

import { transitionSessionArchiveStateInTx } from '../../../server/sources/app/session/archive/transitionSessionArchiveStateInTx';
import { createSessionPublisherPresence } from '../../../server/sources/app/presence/sessionPublisherPresence';
import { materializeNextPendingMessage } from '../../../server/sources/app/session/pending/materializeNextPendingMessage';
import { resolveAcceptedPendingDelivery } from '../../../server/sources/app/session/pending/pendingMessageService';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { renderHook } from '@/dev/testkit';
import { PENDING_INPUT_PROTOCOL_VERSION_V5 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createMachineDataEncryptionKeyV1, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { buildSessionMetadataEnvelopeCreateFields } from '../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createTestMetadata } from '../../../cli/src/testkit/backends/sessionMetadata';
import { machinesRoutes } from '../../../server/sources/app/api/routes/machines/machinesRoutes';
import { createAuthenticatedTestApp } from '../../../server/sources/app/api/testkit/sqliteFastify';
import { sessionPendingRoutes } from '../../../server/sources/app/api/routes/session/pendingRoutes';
import { registerSessionMessageRoutes } from '../../../server/sources/app/api/routes/session/registerSessionMessageRoutes';
import { inTx } from '../../../server/sources/storage/inTx';
import { db } from '../../../server/sources/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '../../../server/sources/testkit/lightSqliteHarness';
import { createPendingMessageComposerDocumentOwner, withdrawPendingMessageToComposerWithActionApproval } from '@/components/sessions/composer/pendingMessageComposerDocumentOwner';
import type { RuntimeFetch } from '@/utils/system/runtimeFetch';
import type { SubmitSessionUserMessageOptions } from '@/sync/domains/session/input/types';
import type { Session } from '@/sync/domains/state/storageTypes';
import { deriveAccountSigningPublicKey } from '@/auth/flows/challenge';
import { buildContentKeyBinding } from '@/auth/oauth/contentKeyBinding';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { encodeBase64 } from '@/encryption/base64';
import { getPendingMessageVisualState } from '@/components/sessions/pending/pendingMessageVisualState';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createLockedEncryptedSessionByIdResponseFixture, createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { serveAccountHomes, type ServedHomeRequest } from '@/dev/testkit/harness/actionHomesHttpHarness';
import {
    configureConnectedServerSocketBoundary,
    installDisconnectedServerSocketBoundary,
    settleInitialHomeReadsForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { loadPendingOutboxForSession, removePendingOutboxMessage, savePendingOutboxMessage } from '@/sync/domains/state/pendingOutboxPersistence';

// Phones send through Expo's fetch. Its JS is real here; only the native module beneath it is a stand-in.
const nativeFetchFailure = vi.hoisted(() => ({ message: '' }));
vi.mock('expo/fetch', async () => {
    const { installOptionalNativeModuleForTests } = await import('@/dev/expoModulesCoreStub');
    const { EventEmitter } = await import('node:events');
    installOptionalNativeModuleForTests('ExpoFetchModule', {
        NativeResponse: EventEmitter,
        NativeRequest: class {
            async start() { throw new Error(nativeFetchFailure.message); }
            cancel() {}
        },
    });
    return await import('expo/src/winter/fetch/index');
});

const originalHomeIdentity = 'srv_01234567890123456789012345678901';
let database: LightSqliteHarness;
beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'happier-pending-offline-', initAuth: true, initEncrypt: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_SERVER_IDENTITY_ID: originalHomeIdentity } });
});
afterAll(async () => { if (database) await database.close(); });

type HomeFixtureOptions = Readonly<{
    settings?: Readonly<Record<string, unknown>>;
    session?: Partial<Session>;
    encryption?: 'with_session_key' | 'without_session_key';
    guest?: 'edit' | 'admin';
    stoppedByPerson?: boolean;
    machineActive?: boolean;
    sleepingCloudMachine?: boolean;
    directSendMachine?: boolean;
    omitMachineInventory?: boolean;
    answerProjectDefaults?: () => Promise<Response>;
}>;
type ComposerSendFixtureOptions = Pick<SubmitSessionUserMessageOptions, 'localId' | 'metaOverrides' | 'requestedAction' | 'homePictureSubmission'>;

async function openHome(options: HomeFixtureOptions = {}) {
    const secret = options.encryption ? randomBytes(32) : null;
    const sessionKey = secret ? randomBytes(32) : null;
    const mode = secret ? 'e2ee' : 'plain';
    const contentBinding = secret ? await buildContentKeyBinding(secret) : null;
    const owner = await db.account.create({ data: {
        encryptionMode: mode,
        ...(secret && contentBinding ? {
            publicKey: Buffer.from(deriveAccountSigningPublicKey(secret)).toString('hex'),
            contentPublicKey: Buffer.from(contentBinding.contentPublicKey, 'base64'),
            contentPublicKeySig: Buffer.from(contentBinding.contentPublicKeySig, 'base64'),
        } : {}),
    } });
    const anotherAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
    const sender = options.guest ? anotherAccount : owner;
    const machineMetadata = {
        host: 'outbox', platform: 'linux', happyCliVersion: 'test', homeDir: tmpdir(), happyHomeDir: tmpdir(),
    };
    const installationId = randomUUID();
    const machineDataKey = secret
        ? Buffer.from(createMachineDataEncryptionKeyV1({ material: { type: 'legacy', secret }, randomBytes }).dataEncryptionKey)
        : Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64');
    const machine = await db.machine.create({ data: {
        accountId: owner.id, id: randomUUID(), active: options.machineActive ?? true, lastActiveAt: new Date(), installationId,
        metadata: secret ? 'opaque-encrypted-machine' : encodePlainMachineStoredContent(machineMetadata),
        dataEncryptionKey: machineDataKey,
        operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3] } },
    } });
    const managedMachine = options.sleepingCloudMachine ? await db.managedMachine.create({ data: {
        homeId: originalHomeIdentity, custodianAccountId: owner.id, admittedActionRequestId: randomUUID(), admittedInput: {},
        allocation: 'bound', enrolledMachineId: machine.id,
        launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Cloud computer', choices: {} },
        resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
        observation: { observedAt: Date.now(), availability: 'present', power: 'stopped', storage: 'retained' },
    } }) : null;
    const explicitStop = options.stoppedByPerson ? { sessionExplicitStopV1: {
        v: 1, cause: 'explicit_stop', requestId: randomUUID(), requestedAtMs: Date.now() - 1_000,
    } as const } : {};
    const metadata = createTestMetadata({ machineId: machine.id, path: tmpdir(), ...explicitStop });
    const sessionId = randomUUID();
    const storedInput = {
        preparedFinalSessionId: sessionId,
        writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
        credentials: { token: 'unused', encryption: secret ? { type: 'legacy', secret } : null },
        accountEncryptionMode: mode, metadata, agentState: null,
    } satisfies Omit<Parameters<typeof buildSessionMetadataEnvelopeCreateFields>[0], 'storedContentMode'>;
    const stored = buildSessionMetadataEnvelopeCreateFields(sessionKey
        ? { ...storedInput, storedContentMode: 'e2ee', encryptionKey: sessionKey, encryptionVariant: 'dataKey' }
        : { ...storedInput, storedContentMode: 'plain' });
    const row = await db.session.create({ data: {
        accountId: owner.id, id: sessionId, tag: randomUUID(), active: options.session?.active ?? true, lastActiveAt: new Date(), encryptionMode: mode,
        metadataLayoutVersion: stored.metadataLayoutVersion, metadata: stored.sharedMetadata.ciphertext,
        ownerMetadata: JSON.stringify(stored.ownerMetadata), agentState: stored.agentState,
    } });
    await db.accessKey.create({ data: { accountId: owner.id, sessionId, machineId: machine.id, data: 'test-key' } });
    await db.session.update({ where: { id: sessionId }, data: { runtimeMachineTarget: {
        homeId: originalHomeIdentity, accountId: owner.id, sessionId, machineId: machine.id, installationId,
    } } });
    if (options.guest) {
        await db.sessionGrant.create({ data: {
            principalKind: 'account', sessionId, createdByAccountId: owner.id, accountId: sender.id,
            accessLevel: options.guest, canApprovePermissions: false,
        } });
    }
    const sessionPath = `/v2/sessions/${sessionId}`;
    const pendingPath = `${sessionPath}/pending`;
    const transcriptLookupPath = `${sessionPath}/messages/by-local-id/`;
    const snapshot = createSessionFixture({ id: sessionId, ownerAccountId: owner.id,
        metadata: { path: metadata.path, host: metadata.host, homeDir: metadata.homeDir, machineId: machine.id, ...explicitStop },
        active: true, activeAt: row.lastActiveAt.getTime(),
        pendingVersion: 0, pendingCount: 0, encryptionMode: mode,
        ...(options.encryption === 'without_session_key' ? { encryptedContentAvailability: 'encrypted_access_pending' } : {}),
        ...(options.guest ? { access: createSessionAccessFixture(options.guest) } : {}),
        ...options.session });
    const token = await createAccountTokenForTests(sender.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const credentials: AuthCredentials = secret ? { token, secret: encodeBase64(secret, 'base64') } : { token };
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    sessionPendingRoutes(app);
    registerSessionMessageRoutes(app);
    machinesRoutes(app);
    await app.ready();
    onTestFinished(() => app.close());
    let socket: Socket | undefined;
    let socketReachable = true;
    const socketBoundary = installDisconnectedServerSocketBoundary(peer => {
        configureConnectedServerSocketBoundary(peer);
        if (typeof peer.auth === 'object' && peer.auth.clientPurpose === 'sync') {
            socket = peer;
            const connect = peer.connect;
            peer.connect = () => socketReachable ? connect.call(peer) : peer;
        }
    });
    onTestFinished(socketBoundary.dispose);
    let link: 'up' | 'down' | 'lose_ack' = 'up';
    let originalHomeAway = false;
    let homeFetchFailure = 'Failed to fetch';
    let cutLinkOnPath: string | undefined;
    const awayRequests: { path: string; method: string }[] = [];
    let pendingPostFailure: number | null = null;
    let pendingReadsAvailable = false;
    let pendingReadsBlocked = false;
    let pendingReadGate: { entered: ReturnType<typeof createDeferred<void>>;
        release: ReturnType<typeof createDeferred<void>> } | undefined;
    let pendingReadStatus: number | null = null;
    let withdrawRouteAvailable = true;
    const acceptedBodies: unknown[] = [];
    const enqueueRefusals: string[] = [];
    const transcriptLookups: (number | 'disconnected')[] = [];
    let transcriptLinksAvailable = true;
    let pendingPostGate: { entered: ReturnType<typeof createDeferred<void>>;
        release: ReturnType<typeof createDeferred<void>>; fail: boolean; reachesHome: boolean } | undefined;
    const injectHome = async (request: ServedHomeRequest) => {
        const response = await app.inject({
            method: request.method as 'GET' | 'POST' | 'DELETE' | 'PATCH' | 'PUT',
            url: request.url.pathname + request.url.search,
            headers: Object.fromEntries(request.headers),
            ...(request.body === undefined ? {} : { payload: JSON.stringify(request.body) }),
        });
        return response;
    };
    const homes = await serveAccountHomes({
        homes: [
            { key: 'other', serverUrl: `https://${anotherAccount.id}.other-outbox.test`, accountId: anotherAccount.id, currentAccount: true },
            { key: 'original', serverUrl: `https://${owner.id}.outbox.test`, accountId: sender.id, currentAccount: true,
                serverIdentityId: originalHomeIdentity,
                credentials, accountMode: mode,
                settings: secret ? undefined : { sessionMessageSendMode: 'server_pending', sessionInactiveResumePolicy: 'manual', ...options.settings } },
        ],
        route: async request => {
            if (request.home === 'original' && options.answerProjectDefaults) {
                if (request.path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`) return options.answerProjectDefaults();
                if (request.path === '/v1/home/governance/get') return Response.json({ homeDefaults: null });
            }
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                const features = createRootLayoutFeaturesResponse();
                if (request.home === 'original') features.capabilities.serverIdentity = { serverIdentityId: originalHomeIdentity };
                features.capabilities.session.pendingInput = { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 };
                return Response.json(features);
            }
            if (request.path === sessionPath && request.accountId === sender.id) {
                return Response.json(secret
                    ? await createLockedEncryptedSessionByIdResponseFixture({ ...snapshot, encryptedContentAvailability: 'encrypted_access_pending' })
                    : createPlainSessionByIdResponseFixture(snapshot));
            }
            if (request.home === 'original' && request.path.startsWith(transcriptLookupPath)) {
                if (!transcriptLinksAvailable) {
                    transcriptLookups.push('disconnected');
                    throw new TypeError('Failed to fetch');
                }
                const response = await injectHome(request);
                transcriptLookups.push(response.statusCode);
                return new Response(response.body || null, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
            }
            if (request.path === pendingPath || request.path.startsWith(`${pendingPath}/`)) {
                if (request.method === 'GET' ? pendingReadsBlocked || link === 'down' && !pendingReadsAvailable : link === 'down') {
                    throw new TypeError('Failed to fetch');
                }
                if (request.method === 'GET' && request.path === pendingPath) {
                    const gate = pendingReadGate;
                    if (gate) {
                        gate.entered.resolve();
                        await gate.release.promise;
                    }
                    if (pendingReadStatus !== null) return Response.json({}, { status: pendingReadStatus });
                }
                if (!withdrawRouteAvailable && request.method === 'POST' && request.path.endsWith('/withdraw')) {
                    return Response.json({ error: 'Not found', path: request.path, method: request.method }, { status: 404 });
                }
                if (link === 'up' && request.method === 'POST' && request.path === pendingPath && pendingPostGate) {
                    const gate = pendingPostGate;
                    pendingPostGate = undefined;
                    if (gate.reachesHome) {
                        expect((await injectHome(request)).statusCode).toBe(200);
                        acceptedBodies.push(request.body);
                    }
                    gate.entered.resolve();
                    await new Promise<void>((resolve, reject) => {
                        void gate.release.promise.then(resolve);
                        request.signal?.addEventListener('abort', () => reject(new TypeError('Failed to fetch')), { once: true });
                    });
                    if (gate.fail) throw new TypeError('Failed to fetch');
                }
                if (request.method === 'POST' && request.path.startsWith(pendingPath) && pendingPostFailure !== null) {
                    return Response.json({ error: 'machine_reach_denied' }, { status: pendingPostFailure });
                }
                const response = await injectHome(request);
                if (request.method === 'POST' && request.path === pendingPath && response.statusCode >= 400) {
                    const { code } = response.json<{ code?: string }>();
                    if (code) enqueueRefusals.push(code);
                }
                if (request.method === 'POST' && request.path === pendingPath && response.statusCode === 200) {
                    acceptedBodies.push(request.body);
                    if (link === 'lose_ack') {
                        link = 'down';
                        throw new TypeError('Failed to fetch');
                    }
                }
                return new Response(response.body || null, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
            }
            if (request.home === 'original' && /^\/v[123]\/machines(?:\/|$)/.test(request.path)) {
                const response = await injectHome(request);
                return new Response(response.body || null, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
            }
            return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method, headers: request.headers,
                ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) }) ?? undefined;
        },
    });
    onTestFinished(homes.dispose);
    const { pushRuntimeFetchOverlay, resetRuntimeFetch, setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    resetRuntimeFetch();
    let appFetch!: RuntimeFetch;
    pushRuntimeFetchOverlay(next => { appFetch = next; return next; })();
    setRuntimeFetch((input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.origin === homes.homes.original!.serverUrl) {
            const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
            if (url.pathname === cutLinkOnPath) {
                cutLinkOnPath = undefined;
                originalHomeAway = true;
            }
            if (originalHomeAway) {
                awayRequests.push({ path: url.pathname, method });
                if (Platform.OS === 'android' || Platform.OS === 'ios') return appFetch(input, init);
                return Promise.reject(new TypeError(homeFetchFailure));
            }
        }
        return homes.fetch(input, init);
    });
    await settleInitialHomeReadsForTest();
    const { sync } = await import('@/sync/sync');
    const { submitAppSessionComposerMessage } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
    const { createSyncBackedSubmitPort } = await import('@/sync/domains/session/input/syncBackedSubmitPort');
    const { readSessionResumeCapabilityOptions } = await import('@/sync/domains/session/input/readSessionResumeCapabilityOptions');
    const { getPermissionModeOverrideForSpawn } = await import('@/sync/domains/permissions/permissionModeOverride');
    const { apiSocket } = await import('@/sync/api/session/apiSocket');
    const { storage } = await import('@/sync/domains/state/storage');
    const connection = await import('@/sync/runtime/orchestration/connectionManager');
    const runtime = await import('@/sync/domains/server/serverRuntime');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const scope = { serverId: homes.homes.original!.id, accountId: sender.id };
    if (sessionKey && options.encryption === 'with_session_key') {
        if (!sync.encryption) throw new Error('Expected the signed-in Account to have encryption');
        await sync.encryption.initializeSessions(new Map([[sessionId, sessionKey]]), scope);
    }
    storage.getState().applySessions([{ ...snapshot, serverId: scope.serverId }]);
    await publishMachineInventoryForTest(scope, options.omitMachineInventory ? [] : [createMachineFixture({
        id: machine.id, active: machine.active, activeAt: Date.now(), installationId, metadata: machineMetadata,
        ...(options.machineActive !== undefined ? { presenceProtocolVersion: 1 } : {}),
        ...(managedMachine ? {
            managedMachineRef: { homeId: managedMachine.homeId, managedId: managedMachine.id },
            managedInputRuntime: { nativeReady: false, wakeState: 'asleep' },
        } : {}),
        storageMode: mode, dataEncryptionKey: machineDataKey.toString('base64'),
        access: { custodian: { accountId: owner.id, displayName: 'Machine owner' }, role: 'manage',
            resourceMode: mode, accessState: 'ready', effectiveAccessClass: 'restricted',
            ...(options.directSendMachine ? {} : { sessionStart: 'scoped' as const }) },
    })]);
    const localId = randomUUID();
    const uploadedFileMeta: SubmitSessionUserMessageOptions['metaOverrides'] = {
        happierStructuredInputV1: { v: 1, sessionAttachments: [{ v: 1, sessionId, id: randomUUID() }] },
    };
    const send = async (submissionLocalId = localId, text = 'keep this message', recipient?: { kind: 'execution_run'; runId: string }) => {
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the signed-in Home Account');
        const result = await sync.submitMessage(sessionId, text, undefined, undefined, {
            serverId: scope.serverId, accountLifetime, localId: submissionLocalId,
            ...(recipient ? { recipient } : {}),
        });
        expect(result).toMatchObject({ localId: submissionLocalId, persistence: 'pending' });
    };
    const visualState = () => {
        const message = storage.getState().sessionPending[sessionId]?.messages.find(message => message.localId === localId);
        return message && getPendingMessageVisualState(message);
    };
    return {
        sessionId, localId, sync, send, scope, connection, homes, uploadedFileMeta,
        senderId: sender.id, ownerId: owner.id,
        runRecipient: { kind: 'execution_run' as const, runId: randomUUID() },
        machineIsReachable: () => createSyncBackedSubmitPort(sync).isMachineReachable?.(machine.id, { serverId: scope.serverId }),
        async markHomeAway() {
            originalHomeAway = true;
            await apiSocket.recheckHome();
            const { isHomeKnownUnreachable } = await import('@/sync/runtime/orchestration/serverScopedRpc/resolveServerAccountRequestContext');
            expect(isHomeKnownUnreachable(scope.serverId)).toBe(true);
        },
        async reopenPending() {
            const accountLifetime = captureActiveServerAccountScopeLifetime();
            if (!accountLifetime) throw new Error('Expected the reopened Home Account');
            await sync.fetchPendingMessages(sessionId, undefined, undefined, { reason: 'session_open', accountLifetime });
        },
        async forgetWireFeatures() {
            const { deleteServerFeaturesSnapshot, getCachedServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
            deleteServerFeaturesSnapshot({ serverId: scope.serverId });
            expect(getCachedServerFeaturesSnapshot({ serverId: scope.serverId })).toBeNull();
        },
        setHttpReachable() { originalHomeAway = false; link = 'up'; },
        recheckHome: () => apiSocket.recheckHome(),
        watchSocketReconnect: (listener: () => void) => apiSocket.onReconnected(listener),
        captureActiveServerAccountScopeLifetime,
        awayRequests,
        cutLinkAt(path: string, errorMessage: string, phone?: 'android' | 'ios') {
            homeFetchFailure = errorMessage;
            if (phone) {
                nativeFetchFailure.message = errorMessage;
                const platform = Platform as { OS: string };
                const previous = platform.OS;
                platform.OS = phone;
                onTestFinished(() => { platform.OS = previous; });
            }
            cutLinkOnPath = path;
        },
        async sendFromComposer(text: string, onOutboundHandoff?: SubmitSessionUserMessageOptions['onOutboundHandoff'],
            overrides: ComposerSendFixtureOptions = {}): Promise<Awaited<ReturnType<typeof submitAppSessionComposerMessage>>> {
            const accountLifetime = captureActiveServerAccountScopeLifetime();
            if (!accountLifetime) throw new Error('Expected the signed-in Home Account');
            const { settings } = storage.getState();
            const session = storage.getState().sessions[sessionId] ?? snapshot;
            return submitAppSessionComposerMessage(createSyncBackedSubmitPort(sync), {
                actionContext: { surface: 'ui' }, sessionId, session, text, localId,
                configuredMode: settings.sessionMessageSendMode,
                busySteerSendPolicy: settings.sessionBusySteerSendPolicy,
                sessionInactiveResumePolicy: settings.sessionInactiveResumePolicy,
                resumeCapabilityOptions: readSessionResumeCapabilityOptions(session, { serverId: scope.serverId, accountLifetime }),
                permissionOverride: getPermissionModeOverrideForSpawn(session),
                serverId: scope.serverId, accountLifetime: accountLifetime.scope.serverId === scope.serverId ? accountLifetime : undefined, callerSurface: 'session_composer', onOutboundHandoff, ...overrides,
            });
        },
        async removeFromComposer(text: string) {
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected the signed-in Home Account');
            const composer = createPendingMessageComposerDocumentOwner({
                ref: { kind: 'pendingMessage', sessionId, localId },
                initialDocument: { text: '', structuredInputMentions: [], composerAttachments: [] },
                isCurrent: lifetime.isCurrent,
            });
            return withdrawPendingMessageToComposerWithActionApproval({
                composer, document: { text, structuredInputMentions: [], composerAttachments: [] },
                isCurrent: lifetime.isCurrent, scope, actionExecutor: createDefaultActionExecutor(),
                withdrawInput: { sessionId, localId, serverId: scope.serverId },
                context: { surface: 'ui', defaultSessionId: sessionId, serverId: scope.serverId, expectedAccountId: scope.accountId },
                registerApproval: () => { throw new Error('Unexpected approval'); },
            });
        },
        async acceptSavedBodyAtHome(): Promise<void> {
            const [saved] = await loadPendingOutboxForSession(sessionId, scope);
            if (!saved) throw new Error('Expected the composer to have saved a body for a same-ID replay');
            const receipt = await app.inject({
                method: 'POST', url: pendingPath, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
                payload: saved.request.body,
            });
            expect(receipt.statusCode).toBe(200);
            acceptedBodies.push(JSON.parse(saved.request.body));
        },
        allowPendingReads() { pendingReadsAvailable = true; },
        blockPendingReads() { pendingReadsBlocked = true; },
        failPendingReads(status: number) { pendingReadStatus = status; },
        useReleasedWithdrawRoutes() { withdrawRouteAvailable = false; },
        deletes: () => homes.httpRequests.filter(request => request.path.startsWith(pendingPath) && request.method === 'DELETE'),
        acceptedBodies, enqueueRefusals, transcriptLookups,
        setTranscriptLink(available: boolean) { transcriptLinksAvailable = available; },
        archive: () => inTx(tx => transitionSessionArchiveStateInTx({ tx, sessionId, accountId: owner.id,
            wasArchived: false, archivedAt: new Date() })),
        delivered: () => db.sessionMessage.count({ where: { sessionId, localId } }),
        activeScope: () => captureActiveServerAccountScopeLifetime()?.scope ?? null,
        holdPendingReads() {
            const entered = createDeferred<void>();
            const release = createDeferred<void>();
            pendingReadGate = { entered, release };
            const unblock = () => {
                pendingReadGate = undefined;
                release.resolve();
            };
            onTestFinished(unblock);
            return { entered: entered.promise, release: unblock };
        },
        holdNextPost(fail = false, reachesHome = false) {
            const entered = createDeferred<void>();
            const release = createDeferred<void>();
            onTestFinished(() => release.resolve());
            pendingPostGate = { entered, release, fail, reachesHome };
            return { entered: entered.promise, release: () => release.resolve() };
        },
        async settleAtHome(expectedLocalIds: readonly string[] = [localId]) {
            const binding = { accountId: owner.id, machineId: machine.id, sessionId };
            const publisher = await createSessionPublisherPresence().registerPublisher({ socket: {}, binding,
                completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
            if (publisher.status !== 'registered') throw new Error('Expected the Home to register the Session publisher');
            const publisherAuthority = { ...binding, committedFence: publisher.committedFence };
            const take = () => materializeNextPendingMessage({ actorUserId: owner.id, sessionId, publisherAuthority,
                deliveryTiming: 'after_foreground_ready', deliveryState: 'provider', foregroundState: 'ready' });
            for (const expectedLocalId of expectedLocalIds) {
                await expect(take()).resolves.toMatchObject({
                    ok: true, didMaterialize: true, message: { localId: expectedLocalId },
                });
                await expect(resolveAcceptedPendingDelivery({
                    actorUserId: owner.id, sessionId, localId: expectedLocalId, publisherAuthority,
                })).resolves.toMatchObject({ ok: true });
                expect(await db.sessionMessage.count({ where: { sessionId, localId: expectedLocalId } })).toBe(1);
            }
            await expect(take()).resolves.toMatchObject({ ok: true, didMaterialize: false });
        },
        async changeAccount() { await homes.switchAccount('original', anotherAccount.id); },
        async signOut() {
            const serverUrl = homes.homes.original!.serverUrl;
            expect(await TokenStorage.removeCredentialsForServerUrl(serverUrl, {
                serverId: scope.serverId, expectedCredentials: { token }, deliberateSignOut: true,
            })).toBe(true);
            await connection.switchConnectionToActiveServer();
        },
        rows: () => db.sessionPendingMessage.findMany({ where: { sessionId }, select: { localId: true } }),
        queuedAuthors: () => db.sessionPendingMessage.findMany({
            where: { sessionId, status: 'queued' }, select: { localId: true, authorAccountId: true },
        }),
        queuedRows: () => db.sessionPendingMessage.findMany({
            where: { sessionId, status: 'queued' }, select: { localId: true },
        }),
        outbox: () => loadPendingOutboxForSession(sessionId, scope),
        writes: () => homes.httpRequests.filter(request => request.path === pendingPath && request.method === 'POST'),
        status: () => visualState()?.kind,
        reason: () => visualState()?.deliveryBlockedPresentation?.labelKey,
        disconnect(mode: 'down' | 'lose_ack' = 'down') {
            link = mode;
            socketReachable = false;
            if (socket?.connected) {
                socket.connected = false;
                for (const listener of socket.listeners('disconnect')) listener('transport close');
            }
        },
        async reconnect(coldOpen = false) {
            let connected = false;
            const onConnected = () => {
                link = 'up';
                connected = true;
            };
            const unsubscribe = coldOpen
                ? apiSocket.onStatusChange(status => { if (status === 'connected') onConnected(); })
                : apiSocket.onReconnected(onConnected);
            try {
                if (originalHomeAway) {
                    originalHomeAway = false;
                    link = 'up';
                }
                socketReachable = true;
                // The supervisor owns redial after it retires a timed-out Socket.IO peer.
                if (socket?.listeners('connect').length) socket.connect();
                await vi.waitFor(() => expect(connected).toBe(true), { timeout: 33_000 });
            } finally {
                unsubscribe();
            }
        },
        restoreLink() { link = 'up'; },
        async returnEndpointOnline(): Promise<void> {
            originalHomeAway = false;
            link = 'up';
            socketReachable = true;
            if (socket?.listeners('connect').length) socket.connect();
            await apiSocket.recheckHome();
            const { isHomeKnownUnreachable } = await import('@/sync/runtime/orchestration/serverScopedRpc/resolveServerAccountRequestContext');
            await vi.waitFor(() => expect(isHomeKnownUnreachable(scope.serverId)).toBe(false), { timeout: 2_000 });
            sync.onEndpointOnline();
        },
        failPendingPosts(status: number | null) { pendingPostFailure = status; },
        async changeHome() {
            await runtime.setActiveServer({ serverId: homes.homes.other!.profileId });
            await connection.switchConnectionToActiveServer();
        },
    };
}

function controlRetryClock() {
    // Let SQLite and IndexedDB perform their real asynchronous I/O.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    onTestFinished(() => { vi.useRealTimers(); });
}

async function drainReconnectReads() {
    // Reconnect also restarts the singleton Account queues. Drain those reads before dropping their clock.
    let readsSettled = false;
    const settling = settleInitialHomeReadsForTest().then(() => { readsSettled = true; });
    await vi.waitFor(() => expect(readsSettled).toBe(true), { timeout: 10_000 });
    await settling;
}

const backoffsBeforeFinalAttempt = [1_250, 2_250, 4_250, 8_250, 16_250];
async function elapseRetryBackoffs(outage: 'short' | 'long' = 'long') {
    const intervals = outage === 'short' ? backoffsBeforeFinalAttempt : [...backoffsBeforeFinalAttempt, 30_250, 60_000];
    for (const interval of intervals) await vi.advanceTimersByTimeAsync(interval);
}

it('queues one message through the online composer control', async () => {
    const home = await openHome();
    await home.send();
    expect(await home.rows()).toEqual([{ localId: home.localId }]);
    expect(await home.outbox()).toEqual([]);
    await home.settleAtHome();
});

it('records that Project settings were unavailable when Send is kept on the device while their read is open', async () => {
    const entered = createDeferred<void>();
    const release = createDeferred<void>();
    onTestFinished(() => release.resolve());
    const projectKey = '/work/loading-project';
    const home = await openHome({
        session: { projectKey },
        answerProjectDefaults: async () => {
            entered.resolve();
            await release.promise;
            return Response.json({ status: 'absent' });
        },
    });
    const { useProjectSessionDefaults } = await import('@/hooks/projects/useProjectSessionDefaults');
    const { applyHomeSessionDefaultsProjection, retireHomeSessionDefaultsSnapshot } =
        await import('@/sync/store/home/governance/homeSessionDefaultsSnapshots');
    applyHomeSessionDefaultsProjection(home.scope, { homeDefaults: null }, true);
    onTestFinished(() => retireHomeSessionDefaultsSnapshot(home.scope));
    const observation = await renderHook(() => useProjectSessionDefaults({
        projectRef: { serverId: home.scope.serverId, projectKey }, demanded: true,
    }));
    onTestFinished(() => observation.unmount());
    await entered.promise;
    expect(observation.getCurrent().status).toBe('loading');

    controlRetryClock();
    home.disconnect();
    await home.markHomeAway();
    await expect(home.sendFromComposer('saved while the Project read is still open')).resolves.toMatchObject({
        persistence: 'pending', localId: home.localId,
    });
    const [saved] = await home.outbox();
    expect(saved).toHaveProperty('rawRecord.meta.workStartPreferencesV1', { v: 1, notices: [
        { id: 'coordinationBigWork', status: 'unavailable', source: 'personal-project' },
        { id: 'coordinationSaveAsTasks', status: 'unavailable', source: 'personal-project' },
    ] });
    expect(home.writes()).toHaveLength(0);
});

it('keeps the composer send when the Home is already known away and delivers it once on reconnect', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.markHomeAway();
    const handoff = vi.fn();
    const text = 'written in flight mode';
    home.awayRequests.length = 0;

    await expect(home.sendFromComposer(text, handoff)).resolves.toMatchObject({
        persistence: 'pending', localId: home.localId,
    });
    expect(handoff).toHaveBeenCalledExactlyOnceWith({ persistence: 'pending', localId: home.localId });
    expect(await home.outbox()).toEqual([expect.objectContaining({ localId: home.localId, text })]);
    expect(home.writes()).toHaveLength(0);
    expect(home.awayRequests.filter(request => request.method === 'POST' && request.path.endsWith('/pending'))).toEqual([]);
    expect(home.awayRequests.filter(request => request.path === '/v1/auth/ping')).toHaveLength(1);

    await home.reconnect();
    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]));
    expect(home.acceptedBodies.length).toBeGreaterThan(0);
    for (const body of home.acceptedBodies) {
        expect(body).toMatchObject({
            localId: home.localId, content: { t: 'plain', v: expect.objectContaining({ content: { type: 'text', text } }) },
        });
    }
    await home.settleAtHome();
    await drainReconnectReads();
});

it.each([
    { targetRead: 'Machine', path: '/v1/machines/read-batch', transportError: 'Network request failed' },
    { targetRead: 'Session', path: '/v2/sessions/read-batch', transportError: 'Network request failed' },
    { targetRead: 'Session', path: '/v2/sessions/read-batch', transportError: 'Failed to fetch' },
    { targetRead: 'Session', path: '/v2/sessions/read-batch', phone: 'android', transportError: 'java.net.SocketException: Software caused connection abort' },
    { targetRead: 'Session', path: '/v2/sessions/read-batch', phone: 'ios', transportError: 'The network connection was lost.' },
] as const)(
    'keeps a direct Send when the $targetRead read loses Home after the press ($transportError)',
    async ({ targetRead, path, transportError, ...device }) => {
        const home = await openHome({
            encryption: 'with_session_key', machineActive: true, directSendMachine: true, omitMachineInventory: targetRead === 'Session',
        });
        if (targetRead === 'Machine') expect(home.machineIsReachable()).toBe(true);
        const { isHomeKnownUnreachable } = await import('@/sync/runtime/orchestration/serverScopedRpc/resolveServerAccountRequestContext');
        expect(isHomeKnownUnreachable(home.scope.serverId)).toBe(false);
        home.cutLinkAt(path, transportError, 'phone' in device ? device.phone : undefined);
        const text = 'typed before flight mode';
        const handoff = vi.fn();

        const result = await home.sendFromComposer(text, handoff);
        expect(home.awayRequests).toContainEqual({ method: 'POST', path });
        expect(result).toMatchObject({ persistence: 'pending', localId: home.localId });
        expect(handoff).toHaveBeenCalledExactlyOnceWith({ persistence: 'pending', localId: home.localId });
        expect(await home.outbox()).toEqual([expect.objectContaining({ localId: home.localId, text })]);
        expect(home.writes()).toHaveLength(0);
        expect(await home.rows()).toEqual([]);

        await home.returnEndpointOnline();
        await vi.waitFor(async () => expect(await home.outbox()).toEqual([]));
        expect(home.acceptedBodies).toEqual([expect.objectContaining({
            localId: home.localId, ciphertext: expect.any(String),
        })]);
        await home.settleAtHome();
        await drainReconnectReads();
    },
);

it('records Remove through the composer Action while Home is known away and never delivers the message', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.markHomeAway();
    const text = 'remove while offline';
    await expect(home.sendFromComposer(text)).resolves.toMatchObject({ persistence: 'pending' });

    const removed = await home.removeFromComposer(text);
    expect(removed.failure).toBeUndefined();
    expect(await home.outbox()).toEqual([expect.objectContaining({ localId: home.localId, operation: 'cancel' })]);

    await home.reconnect();
    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]));
    expect(home.status()).toBeUndefined();
    await home.settleAtHome([]);
    expect(await home.delivered()).toBe(0);
    await drainReconnectReads();
});

type RefusedComposerCase = HomeFixtureOptions & ComposerSendFixtureOptions & Readonly<{ name: string; uploadedFile?: true }>;
it.each<RefusedComposerCase>([
    { name: 'Ask', settings: { actionsSettingsV1: { v: 1, actions: { 'session.message.send': { approvalRequiredSurfaces: ['ui'] } } } } },
    { name: 'Off', settings: { actionsSettingsV1: { v: 1, actions: { 'session.message.send': { disabledSurfaces: ['ui'] } } } } },
    { name: 'forbidden', session: { access: createSessionAccessFixture('view') } },
    { name: 'archived', session: { archivedAt: 123 } },
    { name: 'uploaded file', uploadedFile: true },
    { name: 'picture', homePictureSubmission: { drafts: [], uploadIds: ['staged-picture'] } },
])('leaves $name in the composer while Home is known away', async ({ settings, session, uploadedFile, homePictureSubmission }) => {
    const home = await openHome({ settings, session });
    home.disconnect();
    await home.markHomeAway();
    const handoff = vi.fn();

    await expect(home.sendFromComposer('keep this draft', handoff, { metaOverrides: uploadedFile ? home.uploadedFileMeta : undefined, homePictureSubmission })).rejects.toMatchObject({
        code: 'server_unreachable',
    });
    expect(handoff).not.toHaveBeenCalled();
    expect(await home.outbox()).toEqual([]);
});

it('carries a when-available start request for an inactive Session through Pending', async () => {
    const home = await openHome({ session: { active: false }, settings: { sessionInactiveResumePolicy: 'when_available' } });
    controlRetryClock();
    home.disconnect();
    await home.markHomeAway();
    await expect(home.sendFromComposer('start when this arrives')).resolves.toMatchObject({ persistence: 'pending' });
    const [saved] = await home.outbox();
    expect(JSON.parse(saved!.request.body)).toMatchObject({
        localId: home.localId, requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true,
    });

    await home.reconnect();
    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]));
    expect(home.acceptedBodies.length).toBeGreaterThan(0);
    for (const body of home.acceptedBodies) {
        expect(body).toMatchObject({ localId: home.localId, resumeWhenAvailable: true });
    }
    await drainReconnectReads();
});

it('carries a later start request when a person stopped the Session before sending', async () => {
    const home = await openHome({ session: { active: false }, stoppedByPerson: true,
        settings: { sessionInactiveResumePolicy: 'when_available' } });
    controlRetryClock();
    home.disconnect();
    await home.markHomeAway();
    await expect(home.sendFromComposer('start this Session again')).resolves.toMatchObject({ persistence: 'pending' });
    const [saved] = await home.outbox();
    expect(JSON.parse(saved!.request.body)).toMatchObject({ localId: home.localId, resumeWhenAvailable: true });
    await home.reconnect();
    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]));
    await drainReconnectReads();
    expect(home.acceptedBodies.length).toBeGreaterThan(0);
    for (const body of home.acceptedBodies) {
        expect(body).toMatchObject({ localId: home.localId, resumeWhenAvailable: true });
    }
    expect(await home.rows()).toEqual([{ localId: home.localId }]);
});

it.each([
    { presence: 'reachable', machineActive: true },
    { presence: 'unreachable', machineActive: false },
])('uses the last known $presence Machine for an online-only start while Home is away', async ({ machineActive }) => {
    const home = await openHome({ machineActive, session: { active: false },
        settings: { sessionInactiveResumePolicy: 'online_only' } });
    controlRetryClock();
    expect(home.machineIsReachable()).toBe(machineActive);
    home.disconnect();
    await home.markHomeAway();
    expect(home.machineIsReachable()).toBe(machineActive);

    await expect(home.sendFromComposer('send with the default start policy')).resolves.toMatchObject({ persistence: 'pending' });
    const [saved] = await home.outbox();
    const savedBody = JSON.parse(saved!.request.body);
    expect(savedBody).toMatchObject({ localId: home.localId });
    if (machineActive) expect(savedBody).toHaveProperty('resumeWhenAvailable', true);
    else expect(savedBody).not.toHaveProperty('resumeWhenAvailable');

    await home.reconnect();
    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]));
    expect(home.acceptedBodies.length).toBeGreaterThan(0);
    for (const body of home.acceptedBodies) {
        expect(body).toMatchObject({ localId: home.localId });
        if (machineActive) expect(body).toHaveProperty('resumeWhenAvailable', true);
        else expect(body).not.toHaveProperty('resumeWhenAvailable');
    }
    expect(await home.delivered()).toBe(0);
    await drainReconnectReads();
});

it.each([
    { target: 'a sleeping cloud computer', sleepingCloudMachine: true, expected: true },
    { target: 'a guest’s explicitly stopped Session', guest: 'edit' as const, stoppedByPerson: true, expected: true },
    { target: 'a sleeping cloud computer with automatic start disabled', sleepingCloudMachine: true, queueOnly: true, expected: false },
])('preserves the Home start intent for $target', async ({ expected, queueOnly, target: _target, ...facts }) => {
    const home = await openHome({ ...facts, machineActive: false, session: { active: false },
        settings: { sessionInactiveResumePolicy: queueOnly ? 'manual' : 'online_only' } });
    controlRetryClock();
    home.disconnect();
    await home.markHomeAway();
    await expect(home.sendFromComposer('keep my start choice')).resolves.toMatchObject({ persistence: 'pending', localId: home.localId });
    const [saved] = await home.outbox();
    expect(JSON.parse(saved!.request.body)).toMatchObject({ localId: home.localId, resumeWhenAvailable: expected });
    await home.reconnect();
    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]));
    expect(home.acceptedBodies.length).toBeGreaterThan(0);
    for (const body of home.acceptedBodies) {
        expect(body).toMatchObject({ localId: home.localId, resumeWhenAvailable: expected });
    }
    expect(await home.queuedAuthors()).toEqual([{ localId: home.localId, authorAccountId: home.senderId }]);
    await drainReconnectReads();
});

it('queues the real shared Session send under the guest’s Account', async () => {
    const home = await openHome({ guest: 'edit' });
    controlRetryClock();
    home.disconnect();
    await home.markHomeAway();
    await expect(home.sendFromComposer('written by the guest')).resolves.toMatchObject({ persistence: 'pending', localId: home.localId });
    expect(await home.outbox()).toEqual([expect.objectContaining({ localId: home.localId })]);
    await home.reconnect();
    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]));
    expect(home.senderId).not.toBe(home.ownerId);
    expect(await home.queuedAuthors()).toEqual([{ localId: home.localId, authorAccountId: home.senderId }]);
    await home.settleAtHome();
    await drainReconnectReads();
});

it('keeps the composer draft when a second Home that is not in use is away', async () => {
    const home = await openHome();
    await home.markHomeAway();
    await home.changeHome();
    expect(home.activeScope()?.serverId).not.toBe(home.scope.serverId);
    const handoff = vi.fn();
    await expect(home.sendFromComposer('keep this second Home draft', handoff)).resolves.toMatchObject({ persistence: 'none' });
    expect(handoff).not.toHaveBeenCalled();
    expect(await home.outbox()).toEqual([]);
    expect(await home.rows()).toEqual([]);
});

it('carries ordinary steering when a busy Session supports it', async () => {
    const home = await openHome({ session: {
        active: true, thinking: true, thinkingAt: Date.now(),
        agentState: { capabilities: { inFlightSteerSupported: true, inFlightSteerAvailable: true } },
    } });
    controlRetryClock();
    home.disconnect();
    await home.markHomeAway();
    await expect(home.sendFromComposer('steer the active turn')).resolves.toMatchObject({ persistence: 'pending' });
    const [saved] = await home.outbox();
    expect(JSON.parse(saved!.request.body)).toMatchObject({
        localId: home.localId, requestedAction: { v: 1, kind: 'steer_if_active' },
    });

    await home.reconnect();
    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]));
    expect(home.acceptedBodies.length).toBeGreaterThan(0);
    for (const body of home.acceptedBodies) {
        expect(body).toMatchObject({ localId: home.localId, requestedAction: { v: 1, kind: 'steer_if_active' } });
    }
    await drainReconnectReads();
});

it.each(['with_session_key', 'without_session_key'] as const)('handles E2EE known-away send %s', async encryption => {
    const home = await openHome({ encryption });
    controlRetryClock();
    home.disconnect();
    await home.markHomeAway();
    const text = 'only the recipient can read this';
    const handoff = vi.fn();
    if (encryption === 'without_session_key') {
        await expect(home.sendFromComposer(text, handoff)).rejects.toMatchObject({ code: 'server_unreachable' });
        expect(handoff).not.toHaveBeenCalled();
        expect(await home.outbox()).toEqual([]);
        return;
    }
    await expect(home.sendFromComposer(text, handoff)).resolves.toMatchObject({ persistence: 'pending', localId: home.localId });
    expect(handoff).toHaveBeenCalledExactlyOnceWith({ persistence: 'pending', localId: home.localId });
    await home.returnEndpointOnline();
    await vi.waitFor(async () => {
        expect({ written: home.writes().length, accepted: home.acceptedBodies.length, refused: home.enqueueRefusals })
            .toEqual({ written: 1, accepted: 1, refused: [] });
        expect(await home.outbox()).toEqual([]);
    }, { timeout: 5_000 });
    expect(home.acceptedBodies).toEqual([expect.objectContaining({ localId: home.localId,
        ciphertext: expect.any(String) })]);
    expect(home.acceptedBodies[0]).not.toHaveProperty('content');
    expect(JSON.stringify(home.writes().map(write => write.body))).not.toContain(text);
    expect(JSON.stringify(home.acceptedBodies)).not.toContain(text);
    await home.settleAtHome();
    await drainReconnectReads();
});

it('replays a known-away composer send once when Home already accepted the same ID', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.markHomeAway();
    home.blockPendingReads();

    await expect(home.sendFromComposer('keep this only once')).resolves.toMatchObject({
        persistence: 'pending', localId: home.localId,
    });
    await home.acceptSavedBodyAtHome();
    expect(await home.rows()).toEqual([{ localId: home.localId }]);
    await home.reconnect();

    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]), { timeout: 5_000 });
    expect(home.acceptedBodies.length).toBeGreaterThanOrEqual(2);
    for (const replay of home.acceptedBodies.slice(1)) expect(replay).toEqual(home.acceptedBodies[0]);
    await home.settleAtHome();
    await drainReconnectReads();
});

it.each(['short', 'long', 'ack lost'] as const)('settles one original send at reconnect (%s)', async (outage) => {
    const home = await openHome();
    controlRetryClock();
    // In the lost-response case, the next successful mutation must replay the original submission.
    if (outage === 'ack lost') home.blockPendingReads();
    home.disconnect(outage === 'ack lost' ? 'lose_ack' : 'down');
    await home.send();
    expect(await home.rows()).toEqual(outage === 'ack lost' ? [{ localId: home.localId }] : []);
    expect(home.status()).toBe('send_unconfirmed');
    if (outage === 'ack lost') expect(home.acceptedBodies).toHaveLength(1);
    await elapseRetryBackoffs(outage === 'short' ? 'short' : 'long');
    expect.soft(home.status()).toBe('send_unconfirmed');

    await home.reconnect();
    await vi.advanceTimersByTimeAsync(0);
    // Link recovery should wake this operation ahead of its sleeping retry.
    await vi.waitFor(async () => {
        expect(await home.outbox()).toEqual([]);
    }, { timeout: 500 });
    expect(await home.rows()).toEqual([{ localId: home.localId }]);
    expect(home.status()).not.toBe('send_failed');
    if (outage === 'ack lost') {
        expect(home.acceptedBodies).toEqual([home.acceptedBodies[0], home.acceptedBodies[0]]);
    } else {
        expect(home.acceptedBodies).toHaveLength(1);
    }
    await home.settleAtHome();
});

it('restores a waiting message after closing and reopening the Account', async () => {
    const home = await openHome();
    home.disconnect();
    await home.send();
    await home.connection.disconnectActiveServerConnection();
    expect(await home.outbox()).toEqual([expect.objectContaining({ localId: home.localId })]);
    home.allowPendingReads();
    await home.homes.restoreActiveConnection();
    await home.sync.fetchPendingMessages(home.sessionId, home.scope);
    expect(home.status()).toBe('send_unconfirmed');
    await home.reconnect(true);
    await vi.waitFor(async () => {
        expect(await home.rows()).toEqual([{ localId: home.localId }]);
        expect(await home.outbox()).toEqual([]);
    }, { timeout: 5_000 });
    await home.settleAtHome();
});

it('rebuilds the waiting row from saved work when reopening the App while Home is away', async () => {
    const home = await openHome();
    home.disconnect();
    await home.markHomeAway();
    await expect(home.sendFromComposer('reopen this draft')).resolves.toMatchObject({ persistence: 'pending' });
    await home.connection.disconnectActiveServerConnection();
    expect(await home.outbox()).toEqual([expect.objectContaining({ localId: home.localId })]);
    expect(home.status()).toBeUndefined();
    const restoring = home.homes.restoreActiveConnection();
    void restoring.catch(() => undefined);
    await vi.waitFor(() => expect(home.activeScope()).toEqual(home.scope), { timeout: 2_000 });
    expect(home.status()).toBeUndefined();
    void home.reopenPending().catch(() => undefined);
    await vi.waitFor(() => expect(home.status()).toBe('send_unconfirmed'), { timeout: 2_000 });
    expect(home.acceptedBodies).toEqual([]);
    await home.reconnect(true);
    await restoring;
    await vi.waitFor(async () => {
        expect(await home.rows()).toEqual([{ localId: home.localId }]);
        expect(await home.outbox()).toEqual([]);
    }, { timeout: 5_000 });
    await home.settleAtHome();
});

it('removes a reopened known-away row without a cached wire mode', async () => {
    const home = await openHome();
    home.disconnect();
    await home.markHomeAway();
    const text = 'remove after reopening';
    await expect(home.sendFromComposer(text)).resolves.toMatchObject({ persistence: 'pending' });
    await home.connection.disconnectActiveServerConnection();
    expect(home.status()).toBeUndefined();
    const restoring = home.homes.restoreActiveConnection();
    void restoring.catch(() => undefined);
    await vi.waitFor(() => expect(home.activeScope()).toEqual(home.scope), { timeout: 2_000 });
    void home.reopenPending().catch(() => undefined);
    await vi.waitFor(() => expect(home.status()).toBe('send_unconfirmed'), { timeout: 2_000 });
    await home.forgetWireFeatures();
    const removed = await home.removeFromComposer(text);
    expect(removed.failure).toBeUndefined();
    expect(await home.outbox()).toEqual([expect.objectContaining({ localId: home.localId, operation: 'cancel' })]);
    await home.reconnect(true);
    await restoring;
    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]));
    await home.settleAtHome([]);
    expect(await home.delivered()).toBe(0);
});

it.each(['before admission', 'ack lost'] as const)('settles an offline removal on reconnect (%s)', async (outage) => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect(outage === 'ack lost' ? 'lose_ack' : 'down');
    await home.send();
    expect(await home.rows()).toEqual(outage === 'ack lost' ? [{ localId: home.localId }] : []);

    const withdrawal = await home.sync.withdrawPendingMessage(home.sessionId, home.localId, {
        serverId: home.scope.serverId,
    }).catch(() => undefined);
    expect(withdrawal).not.toBe('removed');
    expect(home.status()).toBeDefined();
    expect.soft(await home.outbox()).toEqual([expect.objectContaining({ localId: home.localId, operation: 'cancel' })]);

    await home.reconnect();
    if (outage === 'ack lost') {
        await vi.waitFor(async () => expect(await home.outbox()).toEqual([]), { timeout: 500 });
        expect(home.status()).toBeUndefined();
    } else {
        await vi.waitFor(async () => expect(await home.outbox()).toEqual([]), { timeout: 500 });
        expect(home.status()).toBeUndefined();
    }
    expect(await home.queuedRows()).toEqual([]);
    await home.settleAtHome([]);
});

it('keeps the original send waiting when manual Retry also loses transport', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    await expect(home.sync.retryPendingMessageSend(home.sessionId, home.localId, {
        serverId: home.scope.serverId,
    })).resolves.toBe(true);
    expect(await home.outbox()).toEqual([expect.objectContaining({ localId: home.localId, operation: 'enqueue' })]);
    expect(home.status()).toBe('send_unconfirmed');
    expect(await home.rows()).toEqual([]);

    await home.reconnect();
    await vi.waitFor(async () => {
        expect(await home.outbox()).toEqual([]);
        expect(await home.rows()).toEqual([{ localId: home.localId }]);
    }, { timeout: 500 });
    await home.settleAtHome();
});

it('parks repeated Home 503s as Waiting and wakes on endpoint-online without a socket reconnect', async () => {
    const home = await openHome();
    controlRetryClock();
    home.failPendingPosts(503);
    await home.send();
    await elapseRetryBackoffs();
    expect(home.status()).toBe('send_unconfirmed');
    const attempts = home.writes().length;
    expect(attempts).toBeGreaterThan(1);
    expect(attempts).toBeLessThanOrEqual(7);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(home.writes()).toHaveLength(attempts);

    home.failPendingPosts(null);
    home.sync.onEndpointOnline();
    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]), { timeout: 500 });
    expect(home.acceptedBodies).toHaveLength(1);
    await home.settleAtHome();
});

it('wakes known-away work on real HTTP recovery without a socket reconnect', async () => {
    const home = await openHome();
    home.disconnect();
    await home.markHomeAway();
    const reconnect = vi.fn();
    const stopReconnectWatch = home.watchSocketReconnect(reconnect);
    onTestFinished(() => { stopReconnectWatch(); });
    await expect(home.sendFromComposer('recover over HTTP')).resolves.toMatchObject({ persistence: 'pending' });
    home.setHttpReachable();
    await home.recheckHome();
    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]), { timeout: 5_000 });
    expect(reconnect).not.toHaveBeenCalled();
    await home.settleAtHome();
});

it('wakes a newly saved row on the next recovery while the same Session’s queue read hangs', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.markHomeAway();
    await expect(home.sendFromComposer('first recovery')).resolves.toMatchObject({ persistence: 'pending' });
    const held = home.holdPendingReads();
    const entered = vi.fn();
    void held.entered.then(entered);
    home.setHttpReachable();
    await home.recheckHome();
    await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce(), { timeout: 1_900 });
    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]), { timeout: 1_900 });

    await home.markHomeAway();
    const laterId = randomUUID();
    await expect(home.sendFromComposer('next recovery', undefined, { localId: laterId }))
        .resolves.toMatchObject({ persistence: 'pending', localId: laterId });
    expect(await home.rows()).toEqual([{ localId: home.localId }]);
    home.setHttpReachable();
    await home.recheckHome();
    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]), { timeout: 1_900 });
    await home.settleAtHome([home.localId, laterId]);
    held.release();
    await drainReconnectReads();
});

it('lists the outbox again when recovery follows a save made after the first listing', async () => {
    const home = await openHome();
    controlRetryClock();
    const { Platform } = await import('react-native');
    const originalPlatform = Platform.OS;
    const originalIndexedDb = globalThis.indexedDB;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
    vi.stubGlobal('indexedDB', new IDBFactory());
    const browserRecords = await import('@/sync/domains/state/browserRecordStorage');
    const { scopedSessionLocalStateKey } = await import('@/sync/domains/state/sessionLocalStateKeys');
    const outboxKey = scopedSessionLocalStateKey('session-pending-outbox-v1', home.scope);
    const read = browserRecords.readBrowserRecord;
    const captured = createDeferred<void>();
    const release = createDeferred<void>();
    let hold = true;
    // Keep the first real device snapshot, but delay its completion to Sync until after another recovery.
    const storageBoundary = vi.spyOn(browserRecords, 'readBrowserRecord').mockImplementation(async key => {
        const snapshot = await read(key);
        if (key === outboxKey && hold) {
            hold = false;
            captured.resolve();
            await release.promise;
        }
        return snapshot;
    });
    onTestFinished(() => {
        release.resolve();
        storageBoundary.mockRestore();
        Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
        vi.stubGlobal('indexedDB', originalIndexedDb);
    });
    const capturedRead = vi.fn();
    void captured.promise.then(capturedRead);
    void home.sync.resumeSync('server-reachable');
    await vi.waitFor(() => expect(capturedRead).toHaveBeenCalledOnce(), { timeout: 1_900 });

    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
    home.disconnect();
    await home.markHomeAway();
    await expect(home.sendFromComposer('saved after the first listing')).resolves.toMatchObject({ persistence: 'pending' });
    home.setHttpReachable();
    await home.recheckHome();
    await vi.advanceTimersByTimeAsync(0);
    release.resolve();
    await vi.waitFor(async () => expect(await home.outbox()).toHaveLength(0), { timeout: 1_900 });
    await home.settleAtHome();
    await drainReconnectReads();
});

it('replaces a hanging recovery wake on the next socket reconnect and delivers both messages once in order', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.markHomeAway();
    const localIds = [home.localId, randomUUID()];
    for (const localId of localIds) {
        await expect(home.sendFromComposer('send after the link recovers', undefined, { localId }))
            .resolves.toMatchObject({ persistence: 'pending', localId });
        await vi.advanceTimersByTimeAsync(1);
    }
    const held = home.holdNextPost();
    const entered = vi.fn();
    void held.entered.then(entered);
    home.setHttpReachable();
    await home.recheckHome();
    await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce(), { timeout: 1_900 });
    expect(home.writes().map(request => request.body)).toEqual([expect.objectContaining({ localId: home.localId })]);
    expect(await home.rows()).toEqual([]);

    await home.reconnect();
    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]), { timeout: 1_900 });
    await home.settleAtHome(localIds);
    await drainReconnectReads();
});

it('retries known-away work when Home’s online status is published after the wake', async () => {
    const home = await openHome();
    home.disconnect();
    await home.markHomeAway();
    controlRetryClock();
    const localIds = [home.localId, randomUUID()];
    for (const [index, localId] of localIds.entries()) {
        await expect(home.sendFromComposer(`late online message ${index + 1}`, undefined, { localId }))
            .resolves.toMatchObject({ persistence: 'pending', localId });
        await vi.advanceTimersByTimeAsync(1);
    }
    // The early socket signal may leave Account catch-up parked while the Home is away.
    void home.sync.resumeSync('socket-reconnect').catch(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(home.writes()).toHaveLength(0);
    const socketReconnect = vi.fn();
    const stopSocketReconnectWatch = home.watchSocketReconnect(socketReconnect);
    onTestFinished(() => { stopSocketReconnectWatch(); });
    home.setHttpReachable();
    await home.recheckHome();
    // Settle before the first transport backoff could release either row on its own.
    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]), { timeout: 1_900 });
    expect(socketReconnect).not.toHaveBeenCalled();
    expect(home.writes().map(request => request.body)).toEqual(localIds.map(localId => expect.objectContaining({ localId })));
    await home.settleAtHome(localIds);
    await drainReconnectReads();
});

it('fails a never-arrived replay after a plain Home refusal and does not replay it from Pending', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    home.restoreLink();
    home.failPendingPosts(403);

    await home.reconnect();
    await vi.waitFor(() => expect(home.status()).toBe('send_failed'), { timeout: 500 });
    expect(home.transcriptLookups).toEqual([404]);
    const writesAfterRefusal = home.writes().length;
    expect(writesAfterRefusal).toBeGreaterThan(0);
    await home.sync.fetchPendingMessages(home.sessionId, home.scope);
    expect(home.status()).toBe('send_failed');
    expect(home.writes()).toHaveLength(writesAfterRefusal);
    expect(await home.outbox()).toHaveLength(1);
});

it('settles a replay refused plainly when the first send is already in the transcript', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect('lose_ack');
    await home.send();
    await home.settleAtHome();
    home.restoreLink();
    home.failPendingPosts(403);

    await home.reconnect();
    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]), { timeout: 500 });
    expect(home.transcriptLookups).toEqual([200]);
    expect(home.writes()).toHaveLength(2);
    expect(home.status()).toBeUndefined();
    expect(await home.delivered()).toBe(1);
});

it('keeps a plain refusal Waiting when the arrival check is unreadable', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    home.restoreLink();
    home.setTranscriptLink(false);
    home.failPendingPosts(403);

    await home.reconnect();
    await vi.waitFor(() => expect(home.transcriptLookups).toEqual(['disconnected']), { timeout: 500 });
    expect(home.status()).toBe('send_unconfirmed');
    expect(await home.outbox()).toHaveLength(1);
});

it('fails a Run replay on an unsupported Home without an arrival read', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    const original = (await home.outbox())[0]!;
    const body = JSON.parse(original.request.body) as Record<string, unknown>;
    await removePendingOutboxMessage(home.sessionId, home.localId, home.scope, 'enqueue');
    await savePendingOutboxMessage({
        ...original,
        operation: 'enqueue',
        request: {
            v: 1,
            recipient: home.runRecipient,
            body: JSON.stringify({
                v: 1,
                localId: home.localId,
                content: body.content,
                usageTimingV1: body.usageTimingV1,
                messageRole: 'user',
                requestedAction: body.requestedAction,
            }),
        },
    }, home.scope);
    home.restoreLink();
    home.failPendingPosts(404);
    await home.sync.retryPendingMessageSend(home.sessionId, home.localId, { serverId: home.scope.serverId });
    await vi.waitFor(() => expect(home.status()).toBe('send_failed'), { timeout: 500 });
    expect(home.transcriptLookups).toEqual([]);
    expect(await home.outbox()).toHaveLength(1);
});

it('does not turn a lost acknowledgement into Failed when Home refuses Retry', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect('lose_ack');
    await home.send();
    expect(await home.rows()).toEqual([{ localId: home.localId }]);
    home.restoreLink();
    home.failPendingPosts(403);

    await expect(home.sync.retryPendingMessageSend(home.sessionId, home.localId, {
        serverId: home.scope.serverId,
    })).resolves.toBe(true);
    expect(home.status()).toBe('queued');
    expect(await home.outbox()).toEqual([]);
    expect(home.transcriptLookups).toEqual([]);
    expect(home.acceptedBodies).toHaveLength(1);
    await home.settleAtHome();
});

it('shows the archive refusal once when the first send did not reach Home', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    expect(await home.rows()).toEqual([]);
    await home.archive();

    await home.reconnect();
    await vi.waitFor(() => {
        expect(home.status()).toBe('send_failed');
        expect(home.reason()).toBe('session.pendingMessages.admissionRejected.archived');
    }, { timeout: 500 });
    expect(home.transcriptLookups).toEqual([404]);
    expect(home.enqueueRefusals).toEqual(['session_input_archived']);

    await home.sync.fetchPendingMessages(home.sessionId, home.scope);
    expect(home.status()).toBe('send_failed');
    expect(home.reason()).toBe('session.pendingMessages.admissionRejected.archived');
    home.disconnect();
    await home.reconnect();
    await elapseRetryBackoffs();
    expect(home.enqueueRefusals).toEqual(['session_input_archived']);
    expect(home.status()).toBe('send_failed');
    expect(await home.outbox()).toHaveLength(1);
    expect(await home.delivered()).toBe(0);
});

it('shows the archive refusal without retrying it once the failure is visible', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.markHomeAway();
    const text = 'retain this refused draft';
    await expect(home.sendFromComposer(text)).resolves.toMatchObject({ persistence: 'pending' });
    expect(await home.rows()).toEqual([]);
    await home.archive();

    await home.reconnect();
    await vi.waitFor(() => {
        expect(home.status()).toBe('send_failed');
        expect(home.reason()).toBe('session.pendingMessages.admissionRejected.archived');
    }, { timeout: 5_000 });
    const attemptsAtFailure = home.writes().length;

    await home.sync.fetchPendingMessages(home.sessionId, home.scope);
    expect(home.status()).toBe('send_failed');
    expect(home.reason()).toBe('session.pendingMessages.admissionRejected.archived');
    home.disconnect();
    await home.reconnect();
    await elapseRetryBackoffs();
    expect(home.writes()).toHaveLength(attemptsAtFailure);
    expect(home.status()).toBe('send_failed');
    expect(await home.outbox()).toEqual([expect.objectContaining({ localId: home.localId, text })]);
    expect(home.reason()).toBe('session.pendingMessages.admissionRejected.archived');
    expect(await home.rows()).toEqual([]);
    expect(await home.delivered()).toBe(0);
});

it('settles an archived send already in the transcript despite a lost reply', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect('lose_ack');
    await home.send();
    await home.settleAtHome();
    await home.archive();

    await home.reconnect();
    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]), { timeout: 500 });
    expect(home.transcriptLookups).toEqual([200]);
    expect(home.enqueueRefusals).toEqual(['session_input_archived']);
    expect(home.status()).toBeUndefined();
    expect(await home.delivered()).toBe(1);
});

it('waits when the archive refusal cannot resolve arrival and retries on reconnect', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    await home.archive();
    home.setTranscriptLink(false);

    await home.reconnect();
    await vi.waitFor(() => expect(home.transcriptLookups).toEqual(['disconnected']), { timeout: 500 });
    expect(home.status()).toBe('send_unconfirmed');
    expect(await home.outbox()).toHaveLength(1);

    home.disconnect();
    home.setTranscriptLink(true);
    await home.reconnect();
    await vi.waitFor(() => expect(home.status()).toBe('send_failed'), { timeout: 500 });
    expect(home.reason()).toBe('session.pendingMessages.admissionRejected.archived');
    expect(home.transcriptLookups).toEqual(['disconnected', 404]);
    expect(home.enqueueRefusals).toEqual(['session_input_archived', 'session_input_archived']);
    expect(await home.delivered()).toBe(0);

    await drainReconnectReads();
});

it('delivers several retained messages exactly once in their original order', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    const localIds = [home.localId, randomUUID(), randomUUID()];
    for (const [index, localId] of localIds.entries()) {
        await home.send(localId, `message ${index + 1}`);
        await vi.advanceTimersByTimeAsync(1);
    }
    expect(await home.rows()).toEqual([]);
    const retainedIds = (await home.outbox()).map(row => row.localId);
    expect(retainedIds).toHaveLength(localIds.length);
    expect(retainedIds).toEqual(expect.arrayContaining(localIds));

    await elapseRetryBackoffs();
    await home.reconnect();
    await vi.waitFor(async () => {
        expect(await home.outbox()).toEqual([]);
        expect(await home.queuedRows()).toHaveLength(localIds.length);
    }, { timeout: 500 });
    await home.settleAtHome(localIds);
});

it('delivers two known-away composer messages once in their original order', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.markHomeAway();
    const localIds = [home.localId, randomUUID()];
    for (const [index, localId] of localIds.entries()) {
        await expect(home.sendFromComposer(`message ${index + 1}`, undefined, { localId })).resolves.toMatchObject({
            persistence: 'pending', localId,
        });
        await vi.advanceTimersByTimeAsync(1);
    }
    expect(await home.rows()).toEqual([]);
    const retainedIds = (await home.outbox()).map(row => row.localId);
    expect(retainedIds).toEqual(localIds);

    await home.reconnect();
    await vi.waitFor(async () => {
        expect(await home.outbox()).toEqual([]);
        expect(await home.queuedRows()).toHaveLength(localIds.length);
    }, { timeout: 5_000 });
    await home.settleAtHome(localIds);
    await drainReconnectReads();
});

it('reserves one reconnect wake while the older attempt still has no result', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    home.restoreLink();
    const held = home.holdNextPost(true);
    await vi.advanceTimersByTimeAsync(1_250);
    await held.entered;
    try {
        await home.reconnect();
    } finally {
        held.release();
    }

    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]), { timeout: 500 });
    expect(home.acceptedBodies).toHaveLength(1);
    await home.settleAtHome();
});

it.each([
    ['first send', false], ['first send', true], ['retry', false], ['retry', true],
] as const)('delivers once and at once on a new connection while the older %s hangs (at Home: %s)', async (attempt, reachesHome) => {
    const home = await openHome();
    controlRetryClock();
    if (attempt === 'retry') {
        home.disconnect();
        await home.send();
        home.restoreLink();
    }
    const held = home.holdNextPost(false, reachesHome);
    const sending = attempt === 'retry' ? vi.advanceTimersByTimeAsync(1_250) : home.send();
    await held.entered;
    if (attempt === 'first send') home.disconnect();
    await home.reconnect();
    const connectedAt = Date.now();

    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]), { timeout: 500 });
    expect(Date.now() - connectedAt).toBeLessThan(1_000);
    await sending;
    // The App repeats the same send, or reads first that the Home already has it.
    for (const body of home.acceptedBodies) expect(body).toEqual(home.acceptedBodies[0]);
    expect(await home.rows()).toEqual([{ localId: home.localId }]);
    await home.settleAtHome();
    await drainReconnectReads();
});

it('serializes manual Retry behind an already in-flight automatic attempt', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    home.restoreLink();
    const held = home.holdNextPost();
    await vi.advanceTimersByTimeAsync(1_250);
    await expect(vi.waitFor(async () => {
        expect(home.writes()).toHaveLength(2);
        await held.entered;
    })).resolves.toBeUndefined();
    const manual = home.sync.retryPendingMessageSend(home.sessionId, home.localId, { serverId: home.scope.serverId });
    held.release();
    await expect(manual).resolves.toBe(true);
    await elapseRetryBackoffs();
    expect(await home.rows()).toEqual([{ localId: home.localId }]);
    expect(await home.outbox()).toEqual([]);
    expect(home.status()).not.toBe('send_failed');
    expect(home.writes()).toHaveLength(2);
});

it('keeps Failed visible when Retry waits behind an automatic refusal', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    home.restoreLink();
    const held = home.holdNextPost();
    await vi.advanceTimersByTimeAsync(1_250);
    await held.entered;

    const retry = home.sync.retryPendingMessageSend(home.sessionId, home.localId, { serverId: home.scope.serverId });
    home.failPendingPosts(403);
    held.release();
    await retry;
    expect(home.status()).toBe('send_failed');
    await home.sync.fetchPendingMessages(home.sessionId, home.scope);
    expect(home.status()).toBe('send_failed');
    expect(home.writes()).toHaveLength(2);
    expect(await home.delivered()).toBe(0);
});

it('keeps withdrawal unknown when its Pending presence read returns 503', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    home.restoreLink();
    home.failPendingReads(503);

    await expect(home.sync.withdrawPendingMessage(home.sessionId, home.localId, {
        serverId: home.scope.serverId,
    })).resolves.toBe('delivery_unknown');
    expect(await home.outbox()).toEqual([]);
    expect(await home.queuedRows()).toEqual([]);
    expect(await home.delivered()).toBe(0);
});

it.each([true, false])('uses released Home DELETE only for saved withdrawal (saved row: %s)', async saved => {
    const home = await openHome();
    controlRetryClock();
    if (saved) home.disconnect('lose_ack');
    await home.send();
    home.restoreLink();
    home.useReleasedWithdrawRoutes();
    expect(await home.queuedRows()).toEqual([{ localId: home.localId }]);
    expect(await home.outbox()).toHaveLength(saved ? 1 : 0);

    await expect(home.sync.withdrawPendingMessage(home.sessionId, home.localId, {
        serverId: home.scope.serverId,
    })).resolves.toBe(saved ? 'removed' : 'delivery_unknown');
    expect(home.deletes()).toHaveLength(saved ? 1 : 0);
    expect(await home.queuedRows()).toEqual(saved ? [] : [{ localId: home.localId }]);
    expect(await home.outbox()).toEqual([]);
});

it('records Remove durably while the previous send still awaits a response', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    home.restoreLink();
    const held = home.holdNextPost();
    await vi.advanceTimersByTimeAsync(1_250);
    await held.entered;

    const withdrawal = home.sync.withdrawPendingMessage(home.sessionId, home.localId, { serverId: home.scope.serverId });
    try {
        await vi.waitFor(async () => {
            expect(await home.outbox()).toEqual([expect.objectContaining({ localId: home.localId, operation: 'cancel' })]);
        }, { timeout: 500 });
        expect(home.status()).toBe('cancelling');
    } finally {
        held.release();
    }

    await expect(withdrawal).resolves.toBe('removed');
    expect(await home.outbox()).toEqual([]);
    await home.settleAtHome([]);
});

it.each(['sign out', 'another Account', 'another Home'] as const)('keeps waiting work scoped after %s', async move => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    if (move === 'another Home') await home.changeHome();
    else if (move === 'another Account') await home.changeAccount();
    else await home.signOut();
    expect(home.activeScope()).not.toEqual(home.scope);
    home.restoreLink();
    await elapseRetryBackoffs();
    expect(await home.outbox()).toEqual([expect.objectContaining({ localId: home.localId })]);
    for (const write of home.writes()) {
        expect({ home: write.home, accountId: write.accountId }).toEqual({ home: 'original', accountId: home.scope.accountId });
    }
    expect(await home.rows()).toEqual([]);
});
