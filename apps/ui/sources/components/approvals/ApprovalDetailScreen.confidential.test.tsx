import 'fake-indexeddb/auto';
import { ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
    AccountSettingsV2GetResponseSchema} from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { ApprovalRequestV2Schema} from '@happier-dev/protocol/approvals/approvalRequestV1';
import { settleApprovalRequestReplayInputs } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { CurrentCursorResponseSchema} from '@happier-dev/protocol/changes';
import {
    FeaturesResponseSchema} from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { SavedSecretResourceMaterialsResponseV1Schema} from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { buildApprovalRequestArtifactHeaderV1} from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import {
    createAccountScopedCryptoMaterialSnapshotV1} from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
} from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import {
    SHARED_SAVED_SECRET_ACTION_PATHS_V1,
    SharedSavedSecretCreateInputV1Schema,
    SharedSavedSecretListOutputV1Schema,
    type SharedSavedSecretCreateInputV1,
} from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { openSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { PrivateConfidentialContinuationV1Schema, PrivateSecretContinuationV1Schema } from '@happier-dev/protocol/approvals/privateSecretContinuationV1';
import { BrowserAutomationSecretFillRequestV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { ComputerSecretFillRequestV1Schema } from '@happier-dev/protocol/computer/v1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcTypes';
import { AccessibleMachineAccessV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { createSessionListRenderableSessionFixture, createTestSessionTranscriptSource, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { SessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { DestinationInstanceHost, type DestinationNavigation } from '@/components/appShell/workspace/DestinationInstanceHost';
import type { InboxModel } from '@/hooks/inbox/useInboxModel';
import { createInboxAttentionFixture } from '@/dev/testkit/fixtures/inboxFixtures';
import { readOpenApprovalInboxEntry } from '@/sync/domains/artifacts/approvalArtifactAdmission';
import { createAnsweredMachineFixture, createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture, createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createSessionListSourceFixture, createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture, type ArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { storage } from '@/sync/domains/state/storage';
import { publishMachineActivityForTest, publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import type { SavedSecret } from '@/sync/domains/settings/savedSecretTypes';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { buildInboxWorkGroups } from '@/activity/presentation/buildInboxWorkGroups';
import { buildInboxItems } from '@/components/inbox/inboxItems';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Only platform/navigation adapters and the actual network are substituted. The
// approval reader, confidential operation, catalog, Account lifetime and CAS stay real.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('expo-router/build/react-navigation/native/index', async (importOriginal) => ({
    ...await importOriginal<typeof import('expo-router/build/react-navigation/native/index')>(), useIsFocused: () => true,
}));
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key: string, params?: Readonly<Record<string, unknown>>) => key === 'approvals.confidential.commandGoesTo' ? `${key}:${params?.owner}` : key }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const personal: SavedSecret[] = [{ id: 'secret-1', name: 'Existing password', kind: 'apiKey',
    encryptedValue: { _isSecretValue: true, value: 'stored-value-must-not-be-delivered' }, createdAt: 1, updatedAt: 1 }];
const features = FeaturesResponseSchema.parse({ features: { teams: { enabled: true } }, capabilities: {} });
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let deliveries: unknown[] = [];
let writes: string[] = [];
let uncertain = false;
let submitUnknown = false;
let refusal: string | null = null;
let commandRefusal: string | null = null;
let home: ArtifactStoreBoundary | null = null;
let homeWritesUnavailable = false;
let machineActive: boolean | null = null;
let machineRow: ReturnType<typeof createPlainMachineRowFixture> | ReturnType<typeof createPlainSharedMachineRowFixture> | null = null;
let rememberSucceeds = false;
let rememberOutcomeUnknown = false;
let holdPrivateReply: Promise<void> | null = null;
let rememberedResource: SharedSavedSecretCreateInputV1 | null = null;
let savedResourceForChoice = false;
/** Beside this person's own saved secret, one that somebody else shared with them. */
let othersResourceForChoice = false;
let othersResourceIsOfTheirTeam = false;
let materialReads = 0;
let legacySettingsUnavailable = false;
const savedResourceRef = formatSharedSavedSecretRefV1('secret-1');
const othersResourceRef = formatSharedSavedSecretRefV1('secret-2');
let sessionInventory: ReturnType<typeof createPlainSessionCurrentProjectionRecordFixture>[] = [];

const presentMachine = (active: boolean) => createAnsweredMachineFixture({ storageMode: 'plain', active, activeAt: active ? Date.now() : 1 });

/** An Agent's Session command secret, waiting for its answer. */
function applyCommandSecretRequest(input: Readonly<{ machineId?: string | null; serverIdentityId?: string; sharedComputerUser?: true }> = {}) {
    const serverId = resolveServerProfileScopeIdForIdentifier(connection!.home.id);
    const actionId = SECRET_REQUEST_ACTION_ID_V1;
    const machineId = input.machineId === undefined ? 'machine-1' : input.machineId;
    const actionArgs = { purpose: 'Read the deployment log', delivery: { kind: 'session_commands', variable: 'DEPLOY_TOKEN' } };
    const approval = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'agent', sessionId: 'session-1' }, requestedSurface: 'agent',
        actionId, summary: 'Provide the deployment token', actionArgs,
        preview: { actionId, actionArgs, confidentialInputs: { kind: 'action_inputs', paths: ['value'] },
            ...(input.sharedComputerUser ? { sharedComputerUser: true } : {}) },
        executionOriginV1: { v: 1, authority: 'present_user', surface: 'agent', caller: { kind: 'host' },
            serverId, serverIdentityId: input.serverIdentityId ?? 'srv_confidential-home', sessionId: 'session-1', ...(machineId ? { machineId } : {}),
            target: { kind: 'session', sessionId: 'session-1' }, actionId, requestId: 'approval-command-secret' } });
    const existing = storage.getState().artifacts['approval-1'];
    if (!existing?.isDecrypted) throw new Error('Expected the readable approval fixture');
    const artifact = { ...existing, title: 'Provide the deployment token', header: buildApprovalRequestArtifactHeaderV1(approval),
        body: JSON.stringify(approval), headerVersion: 2, bodyVersion: 2, updatedAt: 2 };
    storage.getState().applyArtifacts([artifact]);
    return { approval, artifact, serverId };
}

async function renderSecretTray(request: ReturnType<typeof applyCommandSecretRequest>, stopped = false, options?: Parameters<typeof renderScreen>[1]) {
    const { AgentInputPermissionRequests } = await import('@/components/sessions/agentInput/components/AgentInputPermissionRequests');
    const phases: string[] = [];
    const sourceFor = (sessionStopped: boolean) => createTestSessionTranscriptSource({ sessionId: 'session-1', serverId: request.serverId,
        interaction: { canSendMessages: true, canApprovePermissions: !sessionStopped, canApproveActions: true },
        actions: { respondToPermission: async () => {}, answerUserAction: async () => {}, abort: async () => {}, submitMessage: async () => {} },
        navigate: () => {} });
    const sources = { running: sourceFor(false), stopped: sourceFor(true) };
    const renderTray = (maxHeightPx: number, sessionStopped = stopped) => <SessionTranscriptSourceProvider source={sessionStopped ? sources.stopped : sources.running}>
        <AgentInputPermissionRequests sessionId="session-1" serverId={request.serverId} permissionRequests={[]}
            approvalRequests={[{ artifact: request.artifact, approval: request.approval }]} permissionLocationsById={new Map()} metadata={null}
            canApprovePermissions={!sessionStopped} disabledReason={sessionStopped ? 'inactive' : undefined} maxHeightPx={maxHeightPx}
            onConfidentialSend={(_request, phase) => { phases.push(phase); }}
            onContentSizeChange={() => {}} onLayout={() => {}} onScroll={() => {}} />
    </SessionTranscriptSourceProvider>;
    const screen = await renderScreen(renderTray(480), options);
    return { screen, phases, resize: (height: number) => screen.update(renderTray(height)),
        setSessionStopped: (sessionStopped: boolean) => screen.update(renderTray(480, sessionStopped)) };
}

/** Every tree settles here: the request is drawn and done loading. What it offers is then asserted synchronously. */
/** Presence arrives for the Machine record the Home admitted, the way a heartbeat moves it. */
async function moveMachinePresence(serverId: string, active: boolean) {
    await act(async () => {
        const admitted = resolveServerScopedMachine(storage.getState(), serverId, 'machine-1');
        expect(admitted).not.toBeNull();
        publishMachineActivityForTest([admitted!], { active, activeAt: active ? Date.now() : 1 });
    });
    await flushHookEffects();
}

async function settleTray(screen: Awaited<ReturnType<typeof renderScreen>>) {
    await vi.waitFor(() => {
        expect(screen.findByTestId('approval-prompt')).toBeTruthy();
        expect(screen.getTextContent()).not.toContain('approvals.confidential.loading');
    }, { timeout: 5_000 });
    await flushHookEffects();
}

async function enterOnceValue(screen: Awaited<ReturnType<typeof renderScreen>>) {
    await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-value')?.props.editable).toBe(true), { timeout: 5_000 });
    await act(async () => { screen.changeTextByTestId('approvals.secret-value', 'one-time-value'); });
}

async function continueChoice(screen: Awaited<ReturnType<typeof renderScreen>>) {
    await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-continue')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('approvals.secret-continue');
    await vi.waitFor(() => expect(['filled', 'refused', 'unknown', 'canceled'].some(status =>
        screen.getTextContent().includes(`approvals.confidential.${status}`))).toBe(true));
}

installDisconnectedServerSocketBoundary(socket => {
    configureConnectedServerSocketBoundary(socket);
    vi.spyOn(socket, 'timeout').mockReturnValue(socket);
    vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, payload: unknown) => {
        if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
        if (!payload || typeof payload !== 'object') throw new Error('invalid_network_request');
        const method = Reflect.get(payload, 'method');
        if (method !== `machine-1:${RPC_METHODS.APPROVAL_REQUEST_SECRET_CONTINUE}`) throw new Error('unexpected_network_method');
        const continuation = PrivateConfidentialContinuationV1Schema.parse(Reflect.get(payload, 'params'));
        deliveries.push(JSON.parse(JSON.stringify(continuation)));
        await holdPrivateReply;
        // A consuming Action answers with its ordinary, value-free execution result.
        if ('kind' in continuation) {
            if (commandRefusal) return { ok: true, result: { ok: false, errorCode: commandRefusal, error: commandRefusal } };
            const result = continuation.actionId === SECRET_REQUEST_ACTION_ID_V1
                ? { kind: 'delivered', locator: '/synthetic/session-secret', variable: 'DEPLOY_TOKEN' }
                : { ok: true };
            return { ok: true, result: { ok: true, result } };
        }
        if (uncertain) throw new Error('one-time-value network error must not be shown');
        if (refusal) return { ok: true, result: { status: 'refused', code: refusal } };
        if (submitUnknown) return { ok: true, result: { status: 'filled', code: 'filled', submit: { status: 'unknown', code: 'submit_unknown' } } };
        return { ok: true, result: { status: 'filled', code: 'filled' } };
    });
});

describe('confidential approval human continuation', () => {
    beforeAll(loadSyncSingletonForTests);
    beforeEach(async () => {
        savedResourceForChoice = false;
        othersResourceForChoice = false;
        materialReads = 0;
        legacySettingsUnavailable = false;
        sessionInventory = [];
        home = null; commandRefusal = null; homeWritesUnavailable = false; machineActive = null; machineRow = null;
        deliveries = []; writes = []; uncertain = false; submitUnknown = false; refusal = null; rememberSucceeds = false; rememberOutcomeUnknown = false; rememberedResource = null; holdPrivateReply = null;
        connection = await restoreServerAccountForTest({ serverUrl: 'https://confidential-approval.example.test',
            serverIdentityId: 'srv_confidential-home', accountId: 'account-a', request: createSessionReadBatchFetchBoundary(async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/saved-secrets/resources/materials') materialReads += 1;
                if (homeWritesUnavailable && path === '/v1/artifacts/approval-1' && (init?.method ?? 'GET') !== 'GET') return new Response('{}', { status: 503 });
                const stored = path.startsWith('/v1/artifacts') ? home?.handle(path, init) : null;
                if (stored) return await stored;
                const readMachine = () => machineRow ?? createPlainMachineRowFixture({
                    id: 'machine-1', accountId: 'account-a', ...(machineActive === null ? {} : { machine: presentMachine(machineActive) }),
                });
                if (legacySettingsUnavailable && path === '/v2/account/settings') return new Response('{}', { status: 503 });
                if (path === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
                    id => id === 'machine-1' ? readMachine() : null);
                if (sessionInventory.length > 0 && (init?.method ?? 'GET') === 'GET' && (path === '/v2/sessions' || path === '/v2/sessions/active')) {
                    return Response.json(createSessionListSourceFixture({
                        sessions: path === '/v2/sessions/active' ? sessionInventory.filter(session => session.active) : sessionInventory, nextCursor: null,
                        hasNext: false, attentionNextCursor: null, attentionHasNext: false }));
                }
                if (path === '/v1/machines' && (init?.method ?? 'GET') === 'GET') {
                    return Response.json([readMachine()]);
                }
                // The catalog below is populated; the empty-Account adapter is only a fallback.
                const bootstrap = path.startsWith('/v1/account/saved-secrets/resources')
                    ? null : createEmptyAccountBootstrapHttpResponse(path, init);
                if (bootstrap) return bootstrap;
                if (path === '/v1/teams/members/list') return Response.json({ nextCursor: null, items: [{ v: 1, id: 'membership', teamId: 'team', accountId: 'avery',
                    account: { name: null, firstName: null, lastName: null, username: 'avery', avatarUrl: null }, role: 'member', status: 'active', historyAccess: 'all_existing',
                    management: { kind: 'native' }, joinedAt: 1, capabilities: { setRole: false, assignableRoles: [], suspend: false, reactivate: false, remove: false, setManagement: false } }] });
                if (init?.method && init.method !== 'GET') {
                    // The Home's applied bearer upgrades itself with a POST bootstrap; it mutates nothing the approval owns.
                    if (path !== ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1) writes.push(path);
                    if (rememberSucceeds && path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create']) {
                        rememberedResource = SharedSavedSecretCreateInputV1Schema.parse(JSON.parse(String(init.body)));
                        if (rememberOutcomeUnknown) throw new TypeError('Saved Secret receipt was lost');
                        return Response.json({ resourceId: rememberedResource.resourceId, revision: 1 });
                    }
                    return new Response('{}', { status: 503 });
                }
                if (path === '/health') return Response.json({ status: 'ok' });
                if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
                if (path === '/v1/account/profile') return Response.json(AccountProfileSchema.parse({ id: 'account-a' }));
                if (path === '/v2/cursor') return Response.json(CurrentCursorResponseSchema.parse({ cursor: 0, changesFloor: 0 }));
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/machines/machine-1') return Response.json({ machine: readMachine() });
                if (path === '/v1/artifacts/approval-1') {
                    const artifact = storage.getState().artifacts['approval-1'];
                    if (!artifact?.isDecrypted || typeof artifact.body !== 'string') return new Response('{}', { status: 404 });
                    return Response.json({ ...artifact, encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                        header: encodePlainArtifactStoredContent(artifact.header), body: encodePlainArtifactStoredContent({ body: artifact.body }) });
                }
                if (path === '/v2/account/settings') return Response.json(AccountSettingsV2GetResponseSchema.parse({
                    content: { t: 'plain', v: { secrets: [],
                        actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'secrets.shared.create': ['ui'] } } } }, version: 1,
                }));
                if (path === '/v1/account/saved-secrets/resources/materials' && rememberOutcomeUnknown && rememberedResource) return new Response('{}', { status: 503 });
                if (path === '/v1/account/saved-secrets/resources' || path === '/v1/account/saved-secrets/resources/materials') {
                    const material = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: rememberedResource ? [{
                    resourceId: rememberedResource.resourceId, encryptionMode: 'plain', recipientEnvelope: null,
                    entry: { ref: formatSharedSavedSecretRefV1(rememberedResource.resourceId), source: 'shared_resource', relationship: 'owner',
                        name: rememberedResource.displayName, kind: rememberedResource.kind, encryptionMode: 'plain', revision: 1,
                        materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
                    storedContent: rememberedResource.storedContent,
                }] : savedResourceForChoice ? [{
                    resourceId: 'secret-1', encryptionMode: 'plain', recipientEnvelope: null,
                    entry: { ref: savedResourceRef, source: 'shared_resource', relationship: 'owner',
                        name: personal[0].name, kind: personal[0].kind, encryptionMode: 'plain', revision: 1,
                        materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
                    storedContent: { t: 'plain', v: { v: 1, name: personal[0].name, kind: personal[0].kind, value: personal[0].encryptedValue.value } },
                    }, ...(othersResourceForChoice ? [{
                    resourceId: 'secret-2', encryptionMode: 'plain', recipientEnvelope: null,
                    entry: { ref: othersResourceRef, source: 'shared_resource', relationship: 'recipient',
                        ownerAccountId: 'kim', accessSources: othersResourceIsOfTheirTeam ? [{ kind: 'team', teamId: 'team', name: 'Team' }] : [], name: 'Shared by Kim', kind: personal[0].kind, encryptionMode: 'plain', revision: 1,
                        materialStatus: 'ready', capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
                    storedContent: { t: 'plain', v: { v: 1, name: 'Shared by Kim', kind: personal[0].kind, value: 'kims-value' } },
                    }] : [])] : [] });
                    return Response.json(path === '/v1/account/saved-secrets/resources'
                        ? SharedSavedSecretListOutputV1Schema.parse({ resources: material.resources.map(resource => resource.entry) })
                        : material);
                }
                return new Response('{}', { status: 404 });
            }) });
        const { sync } = await import('@/sync/sync');
        await sync.refreshProfile();
        const serverId = resolveServerProfileScopeIdForIdentifier(connection.home.id);
        await vi.waitFor(() => {
            expect(storage.getState().profile.id).toBe('account-a');
            expect(storage.getState().profileScope).toEqual({ serverId, accountId: 'account-a' });
        });
        storage.setState({ settingsVersion: 1 });
        await publishMachineInventoryForTest({ serverId, accountId: 'account-a' }, [presentMachine(true)]);
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'system', sessionId: 'session-1' }, requestedSurface: 'ui',
            actionId: 'browser.automation.secret.fill', summary: 'Sign in',
            executionOriginV1: { v: 1, authority: 'present_user', surface: 'ui', caller: { kind: 'host' },
                serverId, serverIdentityId: 'srv_confidential-home', sessionId: 'session-1', machineId: 'machine-1',
                target: { kind: 'session', sessionId: 'session-1' }, actionId: 'browser.automation.secret.fill', requestId: 'approval-operation-1' },
            actionArgs: { serverId, sessionId: 'session-1', machineId: 'machine-1', purpose: 'Sign in',
                browserSessionId: 'browser-1', viewId: 'view-1', tabId: 'tab-1', frameId: 'frame-1',
                documentId: 'document-1', navigationGeneration: 1, origin: 'https://example.com',
                field: { fieldId: 'password', focusId: 'focus-1', locator: '#password' } },
        });
        storage.getState().applyArtifacts([{ id: 'approval-1', title: 'Sign in', header: buildApprovalRequestArtifactHeaderV1(request),
            body: JSON.stringify(request), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
            isDecrypted: true, storageMode: 'plain', ownerAccountId: 'account-a', access: 'owner' }]);
    });
    afterEach(async () => { await standardCleanup(); await connection?.dispose(); connection = undefined; });

    it('presents a recorded code-only confidential refusal immediately without a live continuation reply', async () => {
        rememberSucceeds = true;
        refusal = 'target_changed';
        let releaseReply!: () => void;
        let pending: Promise<void> | undefined;
        holdPrivateReply = new Promise<void>(resolve => { releaseReply = resolve; });
        try {
            const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
            const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
            await enterOnceValue(screen);
            await act(async () => { screen.findByTestId('approvals.secret-remember')?.props.onValueChange(true); });
            await act(async () => {
                pending = screen.findByTestId('approvals.secret-continue')?.props.onPress();
                await vi.waitFor(() => expect(deliveries).toHaveLength(1));
            });
            const artifact = storage.getState().artifacts['approval-1'];
            if (typeof artifact?.body !== 'string') throw new Error('missing_test_approval');
            const request = ApprovalRequestV2Schema.parse({ ...JSON.parse(artifact.body), status: 'failed', updatedAtMs: 3,
                decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' },
                execution: { executedAtMs: 3, ok: false, errorCode: 'target_changed', error: 'target_changed' } });
            await act(async () => { storage.getState().applyArtifacts([{ ...artifact, bodyVersion: 2, headerVersion: 2,
                header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) }]); });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('approvals.confidential.targetChanged'));
            expect(screen.getTextContent()).toContain('approvals.confidential.nothingEntered');
            expect(screen.getTextContent()).not.toContain('approvals.failureNoReason');
            expect(writes).toEqual([]);
            expect(rememberedResource).toBeNull();
            await act(async () => { releaseReply(); await pending; });
            expect(writes).toEqual([]);
            expect(rememberedResource).toBeNull();
            expect(deliveries).toHaveLength(1);
        } finally { releaseReply(); }
    });

    it('masks the one-time choice, keeps Remember off, privately delivers once and clears the human input', async () => {
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
        expect(Boolean(screen.findByTestId('approvals.approve'))).toBe(false);
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-value')?.props.secureTextEntry).toBe(true));
        // The person can check what they typed (lab request-type), and hide it again.
        await screen.pressByTestIdAsync('approvals.secret-value.reveal');
        expect(screen.findByTestId('approvals.secret-value')?.props.secureTextEntry).toBe(false);
        await screen.pressByTestIdAsync('approvals.secret-value.reveal');
        expect(screen.findByTestId('approvals.secret-value')?.props.secureTextEntry).toBe(true);
        expect(screen.findByTestId('approvals.secret-remember')?.props.value).toBe(false);
        await enterOnceValue(screen);
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-continue')?.props.disabled).toBe(false));
        await continueChoice(screen);
        expect(deliveries).toEqual([expect.objectContaining({ artifactId: 'approval-1', requestId: 'approval-operation-1',
            accountEncryptionMode: 'plain', choice: { kind: 'once', value: 'one-time-value' }, submit: false })]);
        expect(writes).toEqual([]);
        expect(storage.getState().artifacts['approval-1']?.body).not.toContain('one-time-value');
        expect(screen.findByTestId('approvals.secret-value')?.props.value ?? '').toBe('');
        expect(screen.findByTestId('approvals.secret-continue')?.props.disabled ?? true).toBe(true);
    });

    it.each(['ordinary', 'bot'] as const)('opens the same confidential choice from the actual %s Session approval control without an ordinary approval hop', async kind => {
        const { ApprovalPromptCard } = await import('@/components/tools/shell/approvals/ApprovalPromptCard');
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const artifact = storage.getState().artifacts['approval-1'];
        if (typeof artifact?.body !== 'string') throw new Error('missing_test_approval');
        const approval = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
        const metadata = { path: '/project', host: 'tester.local', ...(kind === 'bot' ? { bot: { kind: 'bot' as const } } : {}) };
        const session = createSessionListRenderableSessionFixture({ id: 'session-1', metadata });
        sessionInventory = [createPlainSessionCurrentProjectionRecordFixture({ id: session.id, metadata,
            active: session.active, activeAt: session.activeAt })];
        storage.getState().applyServerScopedSessionListRows(connection!.home.id, [session], { source: 'ordinary', mode: 'replace' });
        const destinations: string[] = [];
        function SessionApprovalHost() {
            const [destination, setDestination] = React.useState<string | null>(null);
            const source = React.useMemo(() => createTestSessionTranscriptSource({
                sessionId: 'session-1', serverId: connection!.home.id,
                interaction: { canSendMessages: true, canApprovePermissions: true },
                actions: { respondToPermission: async () => {}, answerUserAction: async () => {},
                    abort: async () => {}, submitMessage: async () => {} },
                navigate: href => { destinations.push(href); setDestination(href); },
            }), []);
            return destination
                ? <ApprovalDetailScreen artifactId="approval-1" serverId={new URL(destination, 'https://app.example.test').searchParams.get('serverId') ?? undefined} />
                : <SessionTranscriptSourceProvider source={source}>
                    <ApprovalPromptCard artifact={artifact} approval={approval} sessionId="session-1" metadata={metadata} />
                </SessionTranscriptSourceProvider>;
        }
        const screen = await renderScreen(<SessionApprovalHost />);
        await screen.pressByTestIdAsync('approval-prompt-approve');
        expect(destinations).toEqual([`/inbox/approvals/approval-1?serverId=${encodeURIComponent(connection!.home.id)}`]);
        expect(deliveries).toEqual([]);
        expect(writes).toEqual([]);
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-value')?.props.secureTextEntry).toBe(true));
        await enterOnceValue(screen);
        await continueChoice(screen);
        expect(deliveries).toHaveLength(1);
        expect(writes).toEqual([]);
        expect(storage.getState().artifacts['approval-1']?.body).not.toContain('one-time-value');
        expect(JSON.stringify(storage.getState().sessionListRowsByServerId)).not.toContain('one-time-value');
        expect(screen.findByTestId('approvals.secret-value')?.props.value ?? '').toBe('');
    });

    it('withholds a confidential choice whose asking Home is unknown here, on the card, the page and the send itself', async () => {
        const { ApprovalPromptCard } = await import('@/components/tools/shell/approvals/ApprovalPromptCard');
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const stored = storage.getState().artifacts['approval-1'];
        if (typeof stored?.body !== 'string') throw new Error('missing_test_approval');
        const original = ApprovalRequestV2Schema.parse(JSON.parse(stored.body));
        // Another Home asked; this device has no profile for it and read the request from its own Home.
        const approval = ApprovalRequestV2Schema.parse({ ...original, executionOriginV1: { ...original.executionOriginV1,
            serverId: 'unknown-device-profile', serverIdentityId: 'srv_unknown-home' } });
        storage.getState().applyArtifacts([{ ...stored, header: buildApprovalRequestArtifactHeaderV1(approval), body: JSON.stringify(approval) }]);
        const artifact = storage.getState().artifacts['approval-1']!;
        const metadata = { path: '/project', host: 'tester.local' };
        const destinations: string[] = [];
        function SessionApprovalHost() {
            const [destination, setDestination] = React.useState<string | null>(null);
            const source = React.useMemo(() => createTestSessionTranscriptSource({
                sessionId: 'session-1', serverId: connection!.home.id,
                interaction: { canSendMessages: true, canApprovePermissions: true },
                actions: { respondToPermission: async () => {}, answerUserAction: async () => {},
                    abort: async () => {}, submitMessage: async () => {} },
                navigate: href => { destinations.push(href); setDestination(href); },
            }), []);
            return destination
                ? <ApprovalDetailScreen artifactId="approval-1" serverId={new URL(destination, 'https://app.example.test').searchParams.get('serverId') ?? undefined} />
                : <SessionTranscriptSourceProvider source={source}>
                    <ApprovalPromptCard artifact={artifact} approval={approval} sessionId="session-1" metadata={metadata} />
                </SessionTranscriptSourceProvider>;
        }
        const card = await renderScreen(<SessionApprovalHost />);
        // The card says the asking Home is unavailable here and offers neither answer, so it opens no page.
        expect(card.getTextContent()).toContain('actionConfirmations.homeUnavailable');
        expect(card.findByTestId('approval-prompt-approve')?.props.disabled).toBe(true);
        expect(card.findByTestId('approval-prompt-reject')?.props.disabled).toBe(true);
        await card.pressByTestIdAsync('approval-prompt-approve');
        expect(destinations).toEqual([]);
        expect(deliveries).toEqual([]);
        await card.unmount?.();
        // Opened directly on the Home it was read from, the page refuses the request and says why: the Home it
        // names is not on this device. The form that would take the secret is never drawn.
        const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" serverId={connection!.home.id} />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('actionConfirmations.homeUnavailable'), { timeout: 5_000 });
        expect(screen.getTextContent()).not.toContain('approvals.loadError');
        expect(screen.findByTestId('approvals.secret-continue')).toBeNull();
        expect(screen.findByTestId('approvals.secret-value')).toBeNull();
        expect(deliveries).toEqual([]);
        expect(writes).toEqual([]);
        // The decide call verifies the same identity itself: a choice sent to this Home is refused before delivery.
        const continuation = PrivateSecretContinuationV1Schema.parse({ v: 1, artifactId: 'approval-1',
            requestId: 'approval-operation-1', actionId: approval.actionId, request: approval.actionArgs,
            accountEncryptionMode: 'plain', choice: { kind: 'once', value: 'one-time-value' }, submit: false });
        const { continueConfidentialSecretFill } = await import('@/sync/ops/actions/confidentialSecretContinuation');
        const result = await continueConfidentialSecretFill({ continuation,
            scope: { serverId: resolveServerProfileScopeIdForIdentifier(connection!.home.id), accountId: 'account-a' }, isCurrent: () => true,
            expectedServerIdentityId: approval.executionOriginV1.serverIdentityId });
        expect(result.fill).toEqual({ status: 'refused', code: 'approval_changed' });
        expect(deliveries).toEqual([]);
        await screen.unmount?.();
        // The composer's private entry reads the same refusal: it names the cause and offers no answer to send anywhere.
        const { screen: tray } = await renderSecretTray(applyCommandSecretRequest({ serverIdentityId: 'srv_unknown-home' }));
        await settleTray(tray);
        expect(tray.getTextContent()).toContain('approvals.confidential.entryBlocked.homeUnknown');
        expect(tray.findByTestId('approvals.reject')).toBeFalsy();
        expect(tray.findByTestId('approvals.secret-retry')).toBeFalsy();
        await tray.pressByTestIdAsync('approvals.secret-dismiss');
        expect(tray.findByTestId('approvals.secret-unavailable')).toBeFalsy();
        expect(deliveries).toEqual([]);
        expect(writes).toEqual([]);
    });

    it('opens the confidential choice from the actual Inbox card in its exact Home and delivers only after the choice', async () => {
        const { InboxContent } = await import('@/components/inbox/InboxContent');
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const artifact = storage.getState().artifacts['approval-1'];
        if (!artifact?.isDecrypted) throw new Error('missing_test_approval');
        // The Inbox's public presentation input is a fixture; its card and
        // workspace navigation remain real, as do the destination's owners.
        const sessionPresentation = { sessionsNeedingAttention: [], readySessions: [], markAllReadTargets: [], pendingRequestHydrationTargets: [] };
        const workGroups = buildInboxWorkGroups({ sessionEntries: [], workflowRuns: [], automationRuns: [],
            automationServerId: null, openApprovals: [readOpenApprovalInboxEntry(artifact)!], stalledSessions: [], landings: [], snoozed: [],
            resolveSession: () => null, resolveOriginRunId: () => null });
        const model: InboxModel = {
            confirmMachineSignIn: async () => { throw new Error('Unexpected machine sign-in'); },
            invokePluginSessionControl: async () => ({ kind: 'unavailable' }),
            source: { isDataReady: true, audienceScopes: new Map(), sessionsById: {}, sessionListRowsByServerId: {},
                ordinarySessionListMembershipByServerId: {}, sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {} },
            openApprovals: [artifact], openUsageNotices: [], friendRequests: [],
            ...createInboxAttentionFixture(),
            sessionPresentation,
            items: buildInboxItems({ workGroups, sessionPresentation, workflowServerId: null,
                accountServerId: resolveServerProfileScopeIdForIdentifier(connection!.home.id), notices: [] }),
            targetBySessionAddress: new Map(), actionOperationEntries: [], pendingReadKeys: new Set(),
            readUnavailableReasonBySessionAddress: new Map(), markAllReadUnavailableReason: null,
            markAllPending: false, isLoading: false, hasPrimaryAttention: true, hasContent: true, showCaughtUp: false,
            workGroups,
            spansHomes: false,
            markRead: async () => new Map(), dismissUsageNotice: async () => {}, resolveActionOperation: () => {}, settle: async () => {}, setReminder: async () => {},
        };
        const destinations: string[] = [];
        function InboxApprovalHost() {
            const [route, setRoute] = React.useState('/inbox');
            const navigation = React.useMemo<DestinationNavigation>(() => ({
                push: href => { destinations.push(String(href)); setRoute(String(href)); },
                replace: href => setRoute(String(href)), back: () => setRoute('/inbox'),
            }), []);
            return <DestinationInstanceHost tabId="confidential-inbox" ref={{ kind: 'inbox', params: {} }} pathname={route} focused visible navigation={navigation}>
                {route === '/inbox' ? <InboxContent model={model} />
                    : <ApprovalDetailScreen artifactId="approval-1" serverId={new URL(route, 'https://app.example.test').searchParams.get('serverId') ?? undefined} />}
            </DestinationInstanceHost>;
        }
        const screen = await renderScreen(<InboxApprovalHost />);
        await screen.pressByTestIdAsync('inbox.approval.approval-1');
        expect(destinations).toEqual([`/inbox/approvals/approval-1?serverId=${encodeURIComponent(connection!.home.id)}`]);
        expect(deliveries).toEqual([]);
        expect(writes).toEqual([]);
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-value')?.props.secureTextEntry).toBe(true));
        await enterOnceValue(screen);
        await continueChoice(screen);
        expect(deliveries).toHaveLength(1);
        expect(writes).toEqual([]);
    });

    it('passes a Saved Secret reference and fingerprint, never the hydrated catalog value', async () => {
        savedResourceForChoice = true;
        // The resource catalog is available even when legacy settings cannot be read.
        const settingsScope = storage.getState().settingsScope;
        storage.setState({ settingsScope: null });
        const persisted = getPersistenceStorage();
        for (const key of persisted.getAllKeys()) if (key.startsWith('account-settings')) persisted.delete(key);
        legacySettingsUnavailable = true;
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
        await enterOnceValue(screen);
        await act(async () => { screen.findByTestId('approvals.secret-remember')?.props.onValueChange(true); });
        // Type once | Saved secret: the same choice the composer tray offers; the saved list waits for its tab.
        expect(screen.findByTestId(`saved-secret:${savedResourceRef}`)).toBeFalsy();
        await screen.pressByTestIdAsync('approvals.secret-mode:saved');
        // Choosing the saved tab drops the typed value and its Remember; there is nothing new to save.
        expect(screen.findByTestId('approvals.secret-value')).toBeFalsy();
        expect(screen.findByTestId('approvals.secret-remember')).toBeFalsy();
        await vi.waitFor(() => expect(screen.findByTestId(`saved-secret:${savedResourceRef}`)).toBeTruthy());
        await act(async () => { screen.pressByTestId(`saved-secret:${savedResourceRef}`); });
        storage.setState({ settingsScope });
        await continueChoice(screen);
        expect(deliveries).toEqual([expect.objectContaining({ choice: { kind: 'saved', ref: savedResourceRef, fingerprint: `shared:${savedResourceRef}:1`, revision: 1 } })]);
        expect(JSON.stringify(deliveries)).not.toContain(personal[0].encryptedValue.value);
        expect(writes).toEqual([]);
    });

    it.each([1, 2])('preselects a saved Run reference at revision %i only if it matches the catalog', async revision => {
        savedResourceForChoice = true;
        const { ConfidentialSecretApproval } = await import('./ConfidentialSecretApproval');
        const serverId = resolveServerProfileScopeIdForIdentifier(connection!.home.id);
        const screen = await renderScreen(<ConfidentialSecretApproval artifactId="approval-1" serverId={serverId}
            isOpen isDeciding={false} blocked={null} onDecision={async () => {}}
            approval={{ actionId: BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1, requestId: 'approval-operation-1',
                expectedServerIdentityId: 'srv_confidential-home',
                request: { serverId, machineId: 'machine-1', purpose: '#password',
                    browserSessionId: 'browser-1', viewId: 'view-1', tabId: 'tab-1', frameId: 'frame-1',
                    documentId: 'document-1', navigationGeneration: 1, origin: 'https://example.com',
                    field: { fieldId: 'password', focusId: 'focus-1', locator: '#password' },
                    executionOrigin: { kind: 'run', runId: 'saved-test', invocationRecordId: 'fill-1' },
                    savedSecretReference: { ref: savedResourceRef, revision } } }} />);
        const choice = 'approvals.secret-continue';
        await vi.waitFor(() => expect(screen.findByTestId(`saved-secret:${savedResourceRef}`)).toBeTruthy());
        await vi.waitFor(() => expect(screen.findByTestId(choice)?.props.disabled).toBe(revision !== 1));
        expect(deliveries).toEqual([]);
        expect(materialReads).toBe(0);
    });

    it('does not replay an issued uncertain delivery and clears its value without exposing the network error', async () => {
        uncertain = true;
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-value')).toBeTruthy());
        await enterOnceValue(screen);
        await continueChoice(screen);
        expect(deliveries).toHaveLength(1);
        expect(screen.findByTestId('approvals.secret-value')?.props.value ?? '').toBe('');
        expect(screen.findByTestId('approvals.secret-continue')?.props.disabled ?? true).toBe(true);
        expect(screen.getTextContent()).not.toContain('one-time-value');
    });

    it('awaits an admitted private delivery beyond the transport setup budget while its caller remains current', async () => {
        const artifact = storage.getState().artifacts['approval-1'];
        if (typeof artifact?.body !== 'string') throw new Error('missing_test_approval');
        const approval = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
        const continuation = PrivateSecretContinuationV1Schema.parse({ v: 1, artifactId: 'approval-1',
            requestId: 'approval-operation-1', actionId: approval.actionId, request: approval.actionArgs,
            accountEncryptionMode: 'plain', choice: { kind: 'once', value: 'one-time-value' }, submit: false });
        let release!: () => void;
        holdPrivateReply = new Promise<void>(resolve => { release = resolve; });
        const { continueConfidentialSecretFill } = await import('@/sync/ops/actions/confidentialSecretContinuation');
        let settled = false;
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const pending = continueConfidentialSecretFill({ continuation,
            scope: { serverId: resolveServerProfileScopeIdForIdentifier(connection!.home.id), accountId: 'account-a' },
            expectedServerIdentityId: 'srv_confidential-home', isCurrent: () => true,
        }).then(result => { settled = true; return result; });
        try {
            await vi.waitFor(() => expect(deliveries).toHaveLength(1));
            await vi.advanceTimersByTimeAsync(DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS + 1);
            expect(settled).toBe(false);
            release();
            await expect(pending).resolves.toEqual({ fill: { status: 'filled', code: 'filled' }, remember: 'not_requested' });
            expect(continuation.choice.kind === 'once' ? continuation.choice.value : null).toBe('');
        } finally {
            release();
            await pending;
            // Retire the fixture's real Sync owner and settle its scheduled
            // callbacks before restoring the boundary clock.
            await connection?.dispose();
            connection = undefined;
            await vi.runOnlyPendingTimersAsync();
            vi.useRealTimers();
        }
    });

    it('keeps a failed explicit Remember separate from the completed physical fill', async () => {
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-value')).toBeTruthy());
        await enterOnceValue(screen);
        await act(async () => { screen.findByTestId('approvals.secret-remember')?.props.onValueChange(true); });
        await act(async () => { screen.changeTextByTestId('approvals.secret-name', 'Remembered password'); });
        await continueChoice(screen);
        expect(deliveries).toHaveLength(1);
        expect(writes).toContain(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create']);
        expect(writes).not.toContain('/v2/account/settings');
        expect(screen.getTextContent()).toContain('approvals.confidential.filled');
        expect(screen.getTextContent()).toContain('approvals.confidential.rememberFailed');
        expect(screen.findByTestId('approvals.secret-value')?.props.value ?? '').toBe('');
        expect(screen.findByTestId('approvals.secret-continue')?.props.disabled ?? true).toBe(true);
    });

    it('preserves the immutable approved request across portable Home resolution', async () => {
        const artifact = storage.getState().artifacts['approval-1'];
        if (typeof artifact?.body !== 'string') throw new Error('missing_test_approval');
        const original = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
        const request = ApprovalRequestV2Schema.parse({ ...original,
            executionOriginV1: { ...original.executionOriginV1, serverId: 'origin-device-profile' },
            actionArgs: { ...BrowserAutomationSecretFillRequestV1Schema.parse(original.actionArgs), serverId: 'origin-device-profile' },
        });
        storage.getState().applyArtifacts([{ ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) }]);
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-value')).toBeTruthy());
        await enterOnceValue(screen);
        await continueChoice(screen);
        expect(deliveries).toEqual([expect.objectContaining({ request: request.actionArgs })]);
        expect(writes).toEqual([]);
    });

    it('refuses private delivery when the captured Home identity differs even if the local alias matches', async () => {
        const artifact = storage.getState().artifacts['approval-1'];
        if (typeof artifact?.body !== 'string') throw new Error('missing_test_approval');
        const approval = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
        const continuation = PrivateSecretContinuationV1Schema.parse({ v: 1, artifactId: 'approval-1',
            requestId: 'approval-operation-1', actionId: approval.actionId, request: approval.actionArgs,
            accountEncryptionMode: 'plain', choice: { kind: 'once', value: 'one-time-value' }, submit: false });
        const { continueConfidentialSecretFill } = await import('@/sync/ops/actions/confidentialSecretContinuation');
        const result = await continueConfidentialSecretFill({ continuation,
            scope: { serverId: resolveServerProfileScopeIdForIdentifier(connection!.home.id), accountId: 'account-a' }, isCurrent: () => true,
            expectedServerIdentityId: 'srv_other-home' });
        expect(result.fill).toEqual({ status: 'refused', code: 'approval_changed' });
        expect(deliveries).toEqual([]);
        expect(continuation.choice.kind === 'once' ? continuation.choice.value : null).toBe('');
    });

    it('refuses private delivery when the reviewed Account mode no longer matches persisted Account mode', async () => {
        const artifact = storage.getState().artifacts['approval-1'];
        if (typeof artifact?.body !== 'string') throw new Error('missing_test_approval');
        const approval = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
        const continuation = PrivateSecretContinuationV1Schema.parse({ v: 1, artifactId: 'approval-1',
            requestId: 'approval-operation-1', actionId: approval.actionId, request: approval.actionArgs,
            accountEncryptionMode: 'e2ee', choice: { kind: 'once', value: 'one-time-value' }, submit: false });
        const { continueConfidentialSecretFill } = await import('@/sync/ops/actions/confidentialSecretContinuation');
        const result = await continueConfidentialSecretFill({ continuation,
            scope: { serverId: resolveServerProfileScopeIdForIdentifier(connection!.home.id), accountId: 'account-a' }, isCurrent: () => true,
            expectedServerIdentityId: 'srv_confidential-home' });
        expect(result.fill).toEqual({ status: 'refused', code: 'approval_changed' });
        expect(deliveries).toEqual([]);
        expect(writes).toEqual([]);
        expect(continuation.choice.kind === 'once' ? continuation.choice.value : null).toBe('');
    });

    it('refuses an E2EE deciding Account credential before serializing it to an authenticated Plain shared Machine', async () => {
        const token = connection!.credentials.token;
        await connection!.dispose();
        connection = undefined;
        const access = AccessibleMachineAccessV1Schema.parse({ custodian: { accountId: 'plain-custodian', displayName: 'Custodian' },
            role: 'use', resourceMode: 'plain', accessState: 'ready' });
        const machine = createMachineFixture({ storageMode: 'plain' });
        const publishedMachine = createPlainMachineRowFixture({ id: machine.id, accountId: 'plain-custodian',
            machine: { ...machine, access } });
        const secret = new Uint8Array(32).fill(9);
        const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret } });
        connection = await restoreServerAccountForTest({ serverUrl: 'https://confidential-approval.example.test',
            serverIdentityId: 'srv_confidential-home', accountId: 'account-a',
            credentials: { token, secret: Buffer.from(secret).toString('base64') }, request: createSessionReadBatchFetchBoundary(async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
                    id => id === publishedMachine.id ? publishedMachine : null);
                if (path === '/v1/machines' && (init?.method ?? 'GET') === 'GET') return Response.json([publishedMachine]);
                const bootstrap = createEmptyAccountBootstrapHttpResponse(path, init);
                if (bootstrap) return bootstrap;
                if (init?.method && init.method !== 'GET') { writes.push(path); return new Response('{}', { status: 503 }); }
                if (path === '/health') return Response.json({ status: 'ok' });
                if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
                if (path === '/v2/cursor') return Response.json(CurrentCursorResponseSchema.parse({ cursor: 0, changesFloor: 0 }));
                if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json({ mode: 'e2ee', version: 1,
                    signingKeyFingerprint: null,
                    contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint),
                    updatedAt: 1, recipientEnvelopeReadiness: { status: 'available' } });
                if (path === '/v1/machines/machine-1') return Response.json({ machine: publishedMachine });
                return new Response('{}', { status: 404 });
            }) });
        await vi.waitFor(() => expect(storage.getState().machines['machine-1']?.access?.custodian.accountId).toBe('plain-custodian'));
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(connection.home.id);
        const serverId = account.serverId;
        try {
            const encryption = await account.resolveAccountEncryption();
            expect(encryption.accountMode).toBe('e2ee');
            expect(encryption.encryption).not.toBeNull();
        } finally { account.dispose(); }
        writes = []; deliveries = [];
        const continuation = PrivateSecretContinuationV1Schema.parse({ v: 1, artifactId: 'approval-1',
            requestId: 'approval-operation-1', actionId: 'browser.automation.secret.fill',
            request: { serverId, sessionId: 'session-1', machineId: 'machine-1', purpose: 'Sign in',
                browserSessionId: 'browser-1', viewId: 'view-1', tabId: 'tab-1', frameId: 'frame-1', documentId: 'document-1',
                navigationGeneration: 1, origin: 'https://example.com', field: { fieldId: 'password', focusId: 'focus-1', locator: '#password' } },
            accountEncryptionMode: 'e2ee', choice: { kind: 'once', value: 'one-time-value' }, submit: false });
        const { continueConfidentialSecretFill } = await import('@/sync/ops/actions/confidentialSecretContinuation');
        const { machineRpcWithServerScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
        const { resolveProductionMachineRpcDirectRoute } = await import('@/sync/domains/machines/peer/mediation/rpc/productionRoute');
        const route = await resolveProductionMachineRpcDirectRoute({ machineId: 'machine-1',
            serverId: connection.home.id, accountId: 'account-a', method: RPC_METHODS.APPROVAL_REQUEST_SECRET_CONTINUE });
        expect(route.kind).toBe('fallback');
        const unguarded = await machineRpcWithServerScope<unknown, typeof continuation>({ machineId: 'machine-1',
            serverId: connection.home.id, accountId: 'account-a', method: RPC_METHODS.APPROVAL_REQUEST_SECRET_CONTINUE,
            payload: PrivateSecretContinuationV1Schema.parse(continuation) });
        expect(unguarded).toEqual({ status: 'filled', code: 'filled' });
        expect(deliveries).toHaveLength(1);
        deliveries = [];
        const current = await captureLazyActionAccountContext(connection.home.id);
        try {
            expect(current.accountId).toBe('account-a');
            expect(current.serverIdentityId).toBe('srv_confidential-home');
            expect((await current.resolveAccountEncryption()).accountMode).toBe('e2ee');
            current.assertCurrent();
        } finally { current.dispose(); }
        expect(continuation.choice.kind === 'once' ? continuation.choice.value : null).toBe('one-time-value');
        const result = await continueConfidentialSecretFill({ continuation,
            scope: { serverId, accountId: 'account-a' }, isCurrent: () => true,
            expectedServerIdentityId: 'srv_confidential-home' });
        expect(result.fill).toEqual({ status: 'refused', code: 'target_unavailable' });
        expect(deliveries).toEqual([]);
        expect(writes).toEqual([]);
        expect(continuation.choice.kind === 'once' ? continuation.choice.value : null).toBe('');
    });

    it('requires an explicit separate choice for the reviewed submit control', async () => {
        const artifact = storage.getState().artifacts['approval-1'];
        if (typeof artifact?.body !== 'string') throw new Error('missing_test_approval');
        const original = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
        const request = ApprovalRequestV2Schema.parse({ ...original, actionArgs: { ...BrowserAutomationSecretFillRequestV1Schema.parse(original.actionArgs),
            submit: { controlId: 'sign-in', locator: '#sign-in', label: 'Sign in', consequence: 'Signs in to the reviewed account' },
        } });
        storage.getState().applyArtifacts([{ ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) }]);
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-value')).toBeTruthy());
        expect(screen.findByTestId('approvals.secret-submit')?.props.value).toBe(false);
        await enterOnceValue(screen);
        await act(async () => { screen.findByTestId('approvals.secret-submit')?.props.onValueChange(true); });
        await continueChoice(screen);
        expect(deliveries).toEqual([expect.objectContaining({ submit: true, request: request.actionArgs })]);
    });

    it('saves only an explicitly requested Remember through the strict Saved Secret Resource Action and reloads it', async () => {
        rememberSucceeds = true;
        let releaseReply!: () => void;
        holdPrivateReply = new Promise<void>(resolve => { releaseReply = resolve; });
        const logged: unknown[][] = [];
        const logSpies = (['log', 'warn', 'error'] as const).map(method => vi.spyOn(console, method).mockImplementation((...args) => { logged.push(args); }));
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-value')).toBeTruthy());
        await enterOnceValue(screen);
        await act(async () => { screen.findByTestId('approvals.secret-remember')?.props.onValueChange(true); });
        // Save for next time names the secret after the reviewed site; the person may rename it.
        expect(screen.findByTestId('approvals.secret-name')?.props.value).toBe('example.com');
        try {
            await act(async () => {
                screen.findByTestId('approvals.secret-continue')?.props.onPress();
                await vi.waitFor(() => expect(deliveries).toHaveLength(1));
            });
            expect(rememberedResource).toBeNull();
            expect(writes).toEqual([]);
        } finally { await act(async () => { releaseReply(); }); }
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('approvals.confidential.rememberSaved'));
        expect(deliveries).toHaveLength(1);
        expect(screen.getTextContent()).toContain('approvals.confidential.rememberSaved');
        expect(writes.filter(path => path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'])).toHaveLength(1);
        expect(writes.filter(path => path === '/v2/account/settings')).toEqual([]);
        const produced = SharedSavedSecretCreateInputV1Schema.parse(rememberedResource);
        expect(openSavedSecretResourceStoredContentV1({ resourceId: produced.resourceId, mode: 'plain', storedContent: produced.storedContent }))
            .toMatchObject({ name: 'example.com', kind: 'apiKey', value: 'one-time-value' });
        expect(JSON.stringify(logged)).not.toContain('one-time-value');
        for (const spy of logSpies) spy.mockRestore();
        expect(storage.getState().artifacts['approval-1']?.body).not.toContain('one-time-value');
        expect(screen.findByTestId('approvals.secret-value')?.props.value ?? '').toBe('');
    });

    it('keeps the private continuation and its Remember when settlement retires the replay envelope before the reply', async () => {
        // C61: an Agent's Ask carries its original invocation envelope until settlement retires it. That
        // lifecycle write lands before the private reply; it must not remount the prompt and cancel Remember.
        rememberSucceeds = true;
        const marker = 'c61-synthetic-marker';
        let releaseReply!: () => void;
        holdPrivateReply = new Promise<void>(resolve => { releaseReply = resolve; });
        const logged: unknown[][] = [];
        const logSpies = (['log', 'warn', 'error'] as const).map(method => vi.spyOn(console, method).mockImplementation((...args) => { logged.push(args); }));
        const artifact = storage.getState().artifacts['approval-1'];
        if (typeof artifact?.body !== 'string') throw new Error('missing_test_approval');
        const original = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
        const origin = original.executionOriginV1;
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: origin.requestId,
            target: { kind: 'session', sessionId: 'session-1' }, input: original.actionArgs });
        const open = ApprovalRequestV2Schema.parse({ ...original, executionOriginV1: { ...origin, accountId: 'account-a', originalActionEnvelope: envelope,
            externalActionExecutionAuthorization: { v: 1, token: 'signed-invocation', binding: { accountId: 'account-a',
                authentication: { kind: 'terminal', tokenEpoch: 1 }, custodianAccountId: 'account-a', serverIdentityId: 'srv_confidential-home',
                machineId: 'machine-1', installationId: 'machine-1-installation', accountEncryptionMode: 'plain', actionId: original.actionId,
                requestId: origin.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), target: envelope.target } } } });
        storage.getState().applyArtifacts([{ ...artifact, header: buildApprovalRequestArtifactHeaderV1(open), body: JSON.stringify(open) }]);
        try {
            const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
            const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
            await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-value')?.props.editable).toBe(true), { timeout: 5_000 });
            await act(async () => { screen.changeTextByTestId('approvals.secret-value', marker); });
            await act(async () => { screen.findByTestId('approvals.secret-remember')?.props.onValueChange(true); });
            await act(async () => { screen.changeTextByTestId('approvals.secret-name', 'Remembered password'); });
            await act(async () => {
                screen.findByTestId('approvals.secret-continue')?.props.onPress();
                await vi.waitFor(() => expect(deliveries).toHaveLength(1));
            });
            // Settlement retires the replay inputs of the open request, then stamps the terminal status (as the writers do).
            const executed = ApprovalRequestV2Schema.parse({ ...settleApprovalRequestReplayInputs(open), status: 'executed', updatedAtMs: 3,
                decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' },
                execution: { executedAtMs: 3, ok: true, result: { status: 'filled', code: 'filled' } } });
            expect(executed.executionOriginV1).not.toHaveProperty('originalActionEnvelope');
            await act(async () => { storage.getState().applyArtifacts([{ ...artifact, bodyVersion: 2, updatedAt: 3,
                header: buildApprovalRequestArtifactHeaderV1(executed), body: JSON.stringify(executed) }]); });
            expect(writes).toEqual([]);
            await act(async () => { releaseReply(); });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('approvals.confidential.rememberSaved'));
            expect(screen.getTextContent()).toContain('approvals.confidential.filled');
            expect(deliveries).toHaveLength(1);
            expect(writes.filter(path => path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'])).toHaveLength(1);
            const produced = SharedSavedSecretCreateInputV1Schema.parse(rememberedResource);
            expect(openSavedSecretResourceStoredContentV1({ resourceId: produced.resourceId, mode: 'plain', storedContent: produced.storedContent }))
                .toMatchObject({ name: 'Remembered password', value: marker });
            expect(JSON.stringify(Object.values(storage.getState().artifacts))).not.toContain(marker);
            expect(JSON.stringify(logged)).not.toContain(marker);
        } finally {
            releaseReply();
            for (const spy of logSpies) spy.mockRestore();
        }
    });

    it('does not claim Remember succeeded when the Saved Secret Resource Action is unavailable', async () => {
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
        await enterOnceValue(screen);
        await act(async () => { screen.findByTestId('approvals.secret-remember')?.props.onValueChange(true); });
        await act(async () => { screen.changeTextByTestId('approvals.secret-name', 'Remembered password'); });
        await continueChoice(screen);
        expect(writes).toContain(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create']);
        expect(screen.getTextContent()).toContain('approvals.confidential.rememberFailed');
        expect(screen.getTextContent()).not.toContain('approvals.confidential.rememberSaved');
    });

    it.each(['browser.automation.secret.fill', 'computer.secret.fill'] as const)('explains unsupported entry through the reviewed %s route without replay', async actionId => {
        refusal = 'field_verification_unsupported';
        if (actionId === 'computer.secret.fill') {
            const artifact = storage.getState().artifacts['approval-1'];
            if (typeof artifact?.body !== 'string') throw new Error('missing_test_approval');
            const original = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
            const request = ApprovalRequestV2Schema.parse({ ...original, actionId,
                executionOriginV1: { ...original.executionOriginV1, actionId },
                actionArgs: ComputerSecretFillRequestV1Schema.parse({
                    serverId: resolveServerProfileScopeIdForIdentifier(connection!.home.id), sessionId: 'session-1', machineId: 'machine-1', purpose: 'Sign in',
                    sourceId: 'native-window', target: { kind: 'window', displayId: 'primary', pid: 123, windowId: 456 },
                    captureId: 'capture', geometry: { captureWidth: 100, captureHeight: 100, nativeWidth: 100, nativeHeight: 100,
                        originX: 0, originY: 0, scaleX: 1, scaleY: 1, crop: { x: 0, y: 0, width: 100, height: 100 } },
                    field: { fieldId: 'password', focusId: 'focus' },
                }),
            });
            storage.getState().applyArtifacts([{ ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) }]);
        }
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
        await enterOnceValue(screen);
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-continue')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('approvals.secret-continue');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('approvals.confidential.fieldUnsupported'));
        expect(screen.getTextContent()).toContain('approvals.confidential.fieldUnsupportedBody');
        // One cause, said once: not the generic refusal beside it.
        expect(screen.getTextContent()).not.toContain('approvals.confidential.refused');
        expect(deliveries).toHaveLength(1);
        expect(PrivateSecretContinuationV1Schema.parse(deliveries[0]).actionId).toBe(actionId);
        expect(screen.findByTestId('approvals.secret-value')).toBeFalsy();
        expect(screen.findByTestId('approvals.secret-continue')).toBeFalsy();
        expect(writes).toEqual([]);
        expect(storage.getState().artifacts['approval-1']?.body).not.toContain('one-time-value');
    });

    it('reads a settled refused entry by its outcome, said once, with no unexplained failure', async () => {
        refusal = 'target_changed';
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
        await enterOnceValue(screen);
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-continue')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('approvals.secret-continue');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('approvals.confidential.targetChanged'));
        // The executor's durable receipt lands while the live answer is still on screen.
        const artifact = storage.getState().artifacts['approval-1'];
        if (typeof artifact?.body !== 'string') throw new Error('missing_test_approval');
        const settled = ApprovalRequestV2Schema.parse({ ...JSON.parse(artifact.body), status: 'executed', updatedAtMs: 3,
            decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' },
            execution: { executedAtMs: 3, effectAttempted: true, ok: true, result: { status: 'refused', code: 'target_changed' } } });
        await act(async () => {
            storage.getState().applyArtifacts([{ ...artifact, header: buildApprovalRequestArtifactHeaderV1(settled),
                body: JSON.stringify(settled), bodyVersion: 2, headerVersion: 2 }]);
        });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('approvals.status.notEntered'));
        const text = screen.getTextContent();
        expect(text.split('approvals.confidential.targetChanged')).toHaveLength(2);
        expect(text).toContain('approvals.confidential.nothingEntered');
        expect(text).not.toContain('approvals.failureNoReason');
        expect(text).not.toContain('approvals.failureNamed');
        expect(text).not.toContain('approvals.status.failed');
    });

    it('opens a settled entry as its target and outcome, without a form that can no longer be used', async () => {
        const artifact = storage.getState().artifacts['approval-1'];
        if (typeof artifact?.body !== 'string') throw new Error('missing_test_approval');
        const settled = ApprovalRequestV2Schema.parse({ ...JSON.parse(artifact.body), status: 'executed', updatedAtMs: 3,
            decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' },
            execution: { executedAtMs: 3, effectAttempted: true, ok: true, result: { status: 'refused', code: 'target_unavailable' } } });
        storage.getState().applyArtifacts([{ ...artifact, header: buildApprovalRequestArtifactHeaderV1(settled), body: JSON.stringify(settled) }]);
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('approvals.confidential.target'));
        expect(screen.getTextContent()).toContain('approvals.confidential.refused');
        expect(screen.findByTestId('approvals.secret-value')).toBeFalsy();
        expect(screen.findByTestId('approvals.secret-continue')).toBeFalsy();
        expect(screen.getTextContent()).not.toContain('approvals.confidential.description');
    });

    it('leaves only the finished entry once it succeeded: where, that it was entered and who allowed it', async () => {
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
        await enterOnceValue(screen);
        await continueChoice(screen);
        const expectNoForm = (shown: typeof screen) => {
            for (const control of ['value', 'remember', 'continue']) expect(shown.findByTestId(`approvals.secret-${control}`)).toBeFalsy();
            expect(shown.findByTestId('approvals.reject')).toBeFalsy();
            expect(shown.getTextContent()).not.toContain('approvals.confidential.description');
            expect(shown.getTextContent()).not.toContain('approvals.confidential.typeOnce');
            expect(shown.getTextContent()).toContain('https://example.com');
            expect(shown.getTextContent()).toContain('approvals.confidential.filled');
        };
        expectNoForm(screen);
        const artifact = storage.getState().artifacts['approval-1'];
        if (typeof artifact?.body !== 'string') throw new Error('missing_test_approval');
        const settled = ApprovalRequestV2Schema.parse({ ...JSON.parse(artifact.body), status: 'executed', updatedAtMs: 3,
            decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user', decidingAccountId: 'account-a' },
            execution: { executedAtMs: 3, effectAttempted: true, ok: true, result: { status: 'filled', code: 'filled' } } });
        await act(async () => {
            storage.getState().applyArtifacts([{ ...artifact, header: buildApprovalRequestArtifactHeaderV1(settled),
                body: JSON.stringify(settled), bodyVersion: 2, headerVersion: 2 }]);
        });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('sessionInstructions.approvedBy'));
        expectNoForm(screen);
        // Opened again later, the record alone says the same.
        await screen.unmount();
        const reopened = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
        await vi.waitFor(() => expect(reopened.getTextContent()).toContain('sessionInstructions.approvedBy'));
        expectNoForm(reopened);
    });

    it('shows known fill, unknown submit and successful Remember independently without replay', async () => {
        submitUnknown = true; rememberSucceeds = true;
        const artifact = storage.getState().artifacts['approval-1'];
        if (typeof artifact?.body !== 'string') throw new Error('missing_test_approval');
        const original = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
        const request = ApprovalRequestV2Schema.parse({ ...original, actionArgs: { ...BrowserAutomationSecretFillRequestV1Schema.parse(original.actionArgs),
            submit: { controlId: 'sign-in', locator: '#sign-in', label: 'Sign in', consequence: 'Signs in to the reviewed account' },
        } });
        storage.getState().applyArtifacts([{ ...artifact, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) }]);
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-value')).toBeTruthy());
        await enterOnceValue(screen);
        await act(async () => {
            screen.findByTestId('approvals.secret-submit')?.props.onValueChange(true);
            screen.findByTestId('approvals.secret-remember')?.props.onValueChange(true);
        });
        await act(async () => { screen.changeTextByTestId('approvals.secret-name', 'Remembered password'); });
        await continueChoice(screen);
        expect(deliveries).toHaveLength(1);
        expect(screen.getTextContent()).toContain('approvals.confidential.filled');
        expect(screen.getTextContent()).toContain('approvals.confidential.submitUnknown');
        expect(screen.getTextContent()).toContain('approvals.confidential.rememberSaved');
        expect(screen.findByTestId('approvals.secret-value')?.props.value ?? '').toBe('');
        expect(screen.findByTestId('approvals.secret-continue')?.props.disabled ?? true).toBe(true);
    });

    it('keeps an issued uncertain Remember distinct from both physical fill and a known save failure', async () => {
        rememberSucceeds = true; rememberOutcomeUnknown = true;
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-value')).toBeTruthy());
        await enterOnceValue(screen);
        await act(async () => { screen.findByTestId('approvals.secret-remember')?.props.onValueChange(true); });
        await act(async () => { screen.changeTextByTestId('approvals.secret-name', 'Remembered password'); });
        await continueChoice(screen);
        expect(deliveries).toHaveLength(1);
        expect(writes.filter(path => path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'])).toHaveLength(1);
        expect(writes.filter(path => path === '/v2/account/settings')).toEqual([]);
        expect(screen.getTextContent()).toContain('approvals.confidential.filled');
        expect(screen.getTextContent()).toContain('approvals.confidential.rememberUnknown');
        expect(screen.getTextContent()).not.toContain('approvals.confidential.rememberFailed');
        expect(screen.findByTestId('approvals.secret-value')?.props.value ?? '').toBe('');
        expect(screen.findByTestId('approvals.secret-continue')?.props.disabled ?? true).toBe(true);
    });

    it('finishes the same private continuation and Remember across executing and executed approval lifecycle updates', async () => {
        rememberSucceeds = true;
        let releaseReply!: () => void;
        holdPrivateReply = new Promise<void>(resolve => { releaseReply = resolve; });
        try {
            const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
            const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
            await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-value')).toBeTruthy());
            await enterOnceValue(screen);
            await act(async () => { screen.findByTestId('approvals.secret-remember')?.props.onValueChange(true); });
            await act(async () => { screen.changeTextByTestId('approvals.secret-name', 'Remembered password'); });
            await act(async () => {
                screen.findByTestId('approvals.secret-continue')?.props.onPress();
                await vi.waitFor(() => expect(deliveries).toHaveLength(1));
            });
            const artifact = storage.getState().artifacts['approval-1'];
            if (typeof artifact?.body !== 'string') throw new Error('missing_test_approval');
            const original = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
            const executing = ApprovalRequestV2Schema.parse({ ...original, status: 'executing', updatedAtMs: 2,
                decision: { kind: 'approve', decidedAtMs: 2 } });
            await act(async () => { storage.getState().applyArtifacts([{ ...artifact, bodyVersion: 2, updatedAt: 2,
                header: buildApprovalRequestArtifactHeaderV1(executing), body: JSON.stringify(executing) }]); });
            const executed = ApprovalRequestV2Schema.parse({ ...executing, status: 'executed', updatedAtMs: 3,
                execution: { executedAtMs: 3, ok: true, result: { status: 'filled', code: 'filled' } } });
            await act(async () => { storage.getState().applyArtifacts([{ ...artifact, bodyVersion: 3, updatedAt: 3,
                header: buildApprovalRequestArtifactHeaderV1(executed), body: JSON.stringify(executed) }]); });
            expect(writes).toEqual([]);
            await act(async () => { releaseReply(); });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('approvals.confidential.rememberSaved'));
            expect(deliveries).toHaveLength(1);
            expect(writes.filter(path => path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'])).toHaveLength(1);
            expect(writes.filter(path => path === '/v2/account/settings')).toEqual([]);
            expect(storage.getState().artifacts['approval-1']?.body).not.toContain('one-time-value');
        } finally { releaseReply(); }
    });

    it('discards a draft credential when the reviewed target changes before approval', async () => {
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-value')).toBeTruthy());
        await enterOnceValue(screen);
        const artifact = storage.getState().artifacts['approval-1'];
        if (typeof artifact?.body !== 'string') throw new Error('missing_test_approval');
        const original = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
        const request = ApprovalRequestV2Schema.parse({ ...original, actionArgs: { ...BrowserAutomationSecretFillRequestV1Schema.parse(original.actionArgs), documentId: 'document-2' } });
        await act(async () => { storage.getState().applyArtifacts([{ ...artifact, bodyVersion: 2, updatedAt: 2,
            header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) }]); });
        expect(screen.findByTestId('approvals.secret-value')?.props.value ?? '').toBe('');
        expect(screen.findByTestId('approvals.secret-continue')?.props.disabled).toBe(true);
        expect(deliveries).toEqual([]);
        expect(writes).toEqual([]);
    });

    it('leads with the credential form, names the site without the field id, and offers one way out', async () => {
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-value')).toBeTruthy());
        const text = screen.getTextContent();
        // What is decided leads; "Status: Pending" never stands before it.
        expect(text.indexOf('approvals.confidential.title')).toBeLessThan(text.indexOf('approvals.fieldStatus'));
        expect(text).not.toMatch(/·\s*password\s*·/);
        expect(screen.findByTestId('approvals.cancel')).toBeNull();
        expect(screen.findByTestId('approvals.reject')).not.toBeNull();
    });

    it('discards an unsubmitted credential when the person denies the approval', async () => {
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-value')).toBeTruthy());
        await enterOnceValue(screen);
        await screen.pressByTestIdAsync('approvals.reject');
        expect(screen.findByTestId('approvals.secret-value')?.props.value ?? '').toBe('');
        expect(deliveries).toEqual([]);
        expect(storage.getState().artifacts['approval-1']?.body).not.toContain('one-time-value');
    });

    it.each([['composer', 'saved'], ['inbox', 'saved'], ['composer', 'once']] as const)(
        'answers a Session command secret from %s using %s, and Send privately is the decision', async (surface, choiceMode) => {
        savedResourceForChoice = true;
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const { AgentInputPermissionRequests } = await import('@/components/sessions/agentInput/components/AgentInputPermissionRequests');
        const serverId = resolveServerProfileScopeIdForIdentifier(connection!.home.id);
        const actionId = SECRET_REQUEST_ACTION_ID_V1;
        const actionArgs = { purpose: 'Read the deployment log', delivery: { kind: 'session_commands', variable: 'DEPLOY_TOKEN' } };
        const approval = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent', sessionId: 'session-1' }, requestedSurface: 'agent',
            actionId, summary: 'Provide the deployment token', actionArgs,
            preview: { actionId, actionArgs, confidentialInputs: { kind: 'action_inputs', paths: ['value'] } },
            executionOriginV1: { v: 1, authority: 'present_user', surface: 'agent', caller: { kind: 'host' },
                serverId, serverIdentityId: 'srv_confidential-home', sessionId: 'session-1', machineId: 'machine-1',
                target: { kind: 'session', sessionId: 'session-1' }, actionId, requestId: 'approval-command-secret' } });
        const existingArtifact = storage.getState().artifacts['approval-1'];
        if (!existingArtifact?.isDecrypted) throw new Error('Expected the readable approval fixture');
        const artifact = { ...existingArtifact, title: 'Provide the deployment token',
            header: buildApprovalRequestArtifactHeaderV1(approval), body: JSON.stringify(approval),
            headerVersion: 2, bodyVersion: 2, updatedAt: 2 };
        storage.getState().applyArtifacts([artifact]);
        const destinations: string[] = [];
        const source = createTestSessionTranscriptSource({
            sessionId: 'session-1', serverId,
            interaction: { canSendMessages: true, canApprovePermissions: true },
            actions: { respondToPermission: async () => {}, answerUserAction: async () => {}, abort: async () => {}, submitMessage: async () => {} },
            navigate: href => { destinations.push(href); },
        });
        const screen = await renderScreen(surface === 'inbox' ? <ApprovalDetailScreen artifactId={artifact.id} serverId={serverId} />
            : <SessionTranscriptSourceProvider source={source}>
                <AgentInputPermissionRequests sessionId="session-1" serverId={serverId} permissionRequests={[]}
                    approvalRequests={[{ artifact, approval }]} permissionLocationsById={new Map()} metadata={null}
                    canApprovePermissions maxHeightPx={480} onContentSizeChange={() => {}} onLayout={() => {}} onScroll={() => {}} />
            </SessionTranscriptSourceProvider>);
        await enterOnceValue(screen);
        expect(screen.findByTestId('approvals.secret-value')?.props.secureTextEntry).toBe(true);
        expect(screen.findByTestId('approvals.secret-continue')?.props.disabled).toBe(false);
        expect(screen.findByTestId('approvals.secret-command-consent')).toBeFalsy();
        expect(screen.getTextContent()).toContain('approvals.confidential.commandConsequence');
        expect(screen.getTextContent()).toContain(actionArgs.purpose);
        expect(screen.getTextContent()).toContain(actionArgs.delivery.variable);
        // What it is for is said once: the private section states it, no second list of the request's fields does.
        expect(screen.getTextContent().split(actionArgs.purpose)).toHaveLength(2);

        if (choiceMode === 'once') {
            rememberSucceeds = true;
            let releaseReply!: () => void;
            holdPrivateReply = new Promise<void>(resolve => { releaseReply = resolve; });
            try {
                await act(async () => { screen.findByTestId('approvals.secret-remember')?.props.onValueChange(true); });
                await act(async () => {
                    screen.findByTestId('approvals.secret-value')?.props.onSubmitEditing();
                    await vi.waitFor(() => expect(deliveries).toHaveLength(1));
                });
                expect(deliveries).toEqual([expect.objectContaining({ actionId, request: actionArgs,
                    choices: [{ path: 'value', choice: { kind: 'once', value: 'one-time-value' } }],
                })]);
                expect(writes).toEqual([]);
                expect(screen.findByTestId('approvals.secret-value')?.props.value).toBe('');
                const settled = ApprovalRequestV2Schema.parse({ ...approval, status: 'executed', updatedAtMs: 3,
                    decision: { kind: 'approve', decidedAtMs: 2 },
                    execution: { executedAtMs: 3, ok: true, result: { kind: 'delivered', locator: '/synthetic/session-secret', variable: 'DEPLOY_TOKEN' } } });
                await act(async () => { storage.getState().applyArtifacts([{ ...artifact, bodyVersion: 3, headerVersion: 3, updatedAt: 3,
                    body: JSON.stringify(settled), header: buildApprovalRequestArtifactHeaderV1(settled) }]); });
                expect(writes).toEqual([]);
                await act(async () => { releaseReply(); });
                await vi.waitFor(() => expect(screen.getTextContent()).toContain('approvals.confidential.rememberSaved'));
                expect(writes.filter(path => path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'])).toHaveLength(1);
                expect(deliveries).toHaveLength(1);
                expect(storage.getState().artifacts[artifact.id]?.body).not.toContain('one-time-value');
            } finally { releaseReply(); }
            return;
        }

        const priorMaterialReads = materialReads;
        await screen.pressByTestIdAsync('approvals.secret-mode:saved');
        await vi.waitFor(() => expect(screen.findByTestId(`saved-secret:${savedResourceRef}`)).toBeTruthy());
        await screen.pressByTestIdAsync(`saved-secret:${savedResourceRef}`);
        expect(screen.findByTestId('approvals.secret-value')).toBeFalsy();
        expect(screen.findByTestId('approvals.secret-remember')).toBeFalsy();
        expect(deliveries).toEqual([]);
        expect(writes).toEqual([]);
        expect(materialReads).toBe(priorMaterialReads);
        expect(destinations).toEqual([]);
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-continue')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('approvals.secret-continue');
        await vi.waitFor(() => expect(deliveries).toEqual([expect.objectContaining({ actionId,
            kind: 'action_inputs', request: actionArgs,
            choices: [{ path: 'value', choice: { kind: 'saved', ref: savedResourceRef, fingerprint: `shared:${savedResourceRef}:1`, revision: 1 } }],
        })]));
        expect(JSON.stringify(deliveries)).not.toContain(personal[0].encryptedValue.value);
        expect(writes).toEqual([]);
    });

    it.each([
        { actionId: 'notifications.webhooks.signingSecret.set', actionArgs: { channelId: 'webhook-release-alerts' }, path: 'secret', label: 'Signing secret' },
        { actionId: 'secrets.create', actionArgs: { name: 'Deployment token', kind: 'token' }, path: 'value', label: 'Secret value' },
    ])('answers $actionId in the same masked prompt, privately, never by plain Approve', async ({ actionId, actionArgs, path, label }) => {
        const serverId = resolveServerProfileScopeIdForIdentifier(connection!.home.id);
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent', sessionId: 'session-1' }, requestedSurface: 'agent',
            actionId, summary: 'Provide the requested credential', actionArgs,
            preview: { actionId, actionArgs, confidentialInputs: { kind: 'action_inputs', paths: [path] } },
            executionOriginV1: { v: 1, authority: 'present_user', surface: 'agent', caller: { kind: 'host' },
                serverId, serverIdentityId: 'srv_confidential-home', sessionId: 'session-1', machineId: 'machine-1',
                target: { kind: 'session', sessionId: 'session-1' }, actionId,
                requestId: 'approval-operation-inputs' } });
        storage.getState().applyArtifacts([{ id: 'approval-1', title: 'Set the webhook signing secret', header: buildApprovalRequestArtifactHeaderV1(request),
            body: JSON.stringify(request), headerVersion: 2, bodyVersion: 2, seq: 2, createdAt: 1, updatedAt: 2,
            isDecrypted: true, storageMode: 'plain', ownerAccountId: 'account-a', access: 'owner' }]);
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" />);
        // The declared field is asked for by its own name, masked; the generic Approve cannot answer it.
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-value')?.props.secureTextEntry).toBe(true));
        expect(screen.findByTestId('approvals.secret-value')?.props.accessibilityLabel).toBe(label);
        expect(Boolean(screen.findByTestId('approvals.approve'))).toBe(false);
        await enterOnceValue(screen);
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-continue')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('approvals.secret-continue');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('approvals.confidential.inputsDone'));
        expect(deliveries).toEqual([expect.objectContaining({ kind: 'action_inputs', artifactId: 'approval-1',
            requestId: 'approval-operation-inputs', actionId, request: actionArgs,
            machineId: 'machine-1', accountEncryptionMode: 'plain',
            choices: [{ path, choice: { kind: 'once', value: 'one-time-value' } }] })]);
        expect(writes).toEqual([]);
        expect(storage.getState().artifacts['approval-1']?.body).not.toContain('one-time-value');
        expect(screen.findByTestId('approvals.secret-value')?.props.value ?? '').toBe('');
    });

    it('shows the private Team invitation reply after the Artifact retires the confidential prompt', async ({ onTestFailed }) => {
        let stage = 'produce the real Team Ask';
        onTestFailed(() => { console.info('Team approval witness stage:', stage); });
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const { ApprovalDecisionBar } = await import('./ApprovalDecisionBar');
        const actionId = 'teams.invitations.accept';
        const serverId = resolveServerProfileScopeIdForIdentifier(connection!.home.id);
        const artifact = storage.getState().artifacts['approval-1'];
        if (!artifact?.isDecrypted) throw new Error('Expected the readable approval fixture');
        const requests: unknown[] = [];
        const executor = createActionExecutor({ approvalsCreate: async ({ request }) => {
            requests.push(request);
            return { artifactId: 'approval-1' };
        } });
        await expect(executor.execute(actionId, { v: 1 }, {
            authority: 'account_automation', surface: 'agent', actionCaller: { kind: 'host' },
            serverId, serverIdentityId: 'srv_confidential-home', runtimeAccountId: 'account-a',
            actionRequestId: 'team-invite-accept', defaultSessionId: 'session-1', defaultSessionMachineId: 'machine-1',
        })).resolves.toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'approval-1' } });
        const produced = ApprovalRequestV2Schema.parse(requests[0]);
        expect(produced.preview).toMatchObject({ confidentialInputs: { kind: 'action_inputs', paths: ['token'] } });
        const origin = produced.executionOriginV1;
        const metadata = { path: '/project', host: 'tester.local', machineId: 'machine-1' };
        const requester = createSessionListRenderableSessionFixture({ id: 'session-1', metadata });
        sessionInventory = [createPlainSessionCurrentProjectionRecordFixture({
            id: requester.id, metadata, active: requester.active, activeAt: requester.activeAt,
        })];
        storage.getState().applyServerScopedSessionListRows(connection!.home.id, [requester], { source: 'ordinary', mode: 'replace' });
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: origin.requestId,
            target: origin.target, input: produced.actionArgs });
        // A paired terminal stamps its host surface while the request retains the Agent surface.
        const open = ApprovalRequestV2Schema.parse({ ...produced, executionOriginV1: { ...origin, surface: 'ui', originalActionEnvelope: envelope,
            externalActionExecutionAuthorization: { v: 1, token: 'signed-invocation', binding: { accountId: 'account-a',
                authentication: { kind: 'terminal', tokenEpoch: 1 }, custodianAccountId: 'account-a', serverIdentityId: 'srv_confidential-home',
                machineId: 'machine-1', installationId: 'machine-1-installation', accountEncryptionMode: 'plain', actionId,
                requestId: origin.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), target: envelope.target } } } });
        const artifactHome = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        home = artifactHome;
        const publish = (request: typeof open, version: number) => {
            const header = buildApprovalRequestArtifactHeaderV1(request);
            const updated = { ...artifact, title: request.summary, header, rawHeader: header, body: JSON.stringify(request),
                headerVersion: version, bodyVersion: version, updatedAt: request.updatedAtMs };
            artifactHome.replaceStoredRow(createPlainArtifactHttpFixture(updated, 'account-a'));
            storage.getState().applyArtifacts([updated]);
        };
        publish(open, 2);
        let releaseReply: (() => void) | undefined;
        let submission: Promise<void> | undefined;
        try {
            stage = 'mount the requester Home approval';
            const screen = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" serverId={connection!.home.id} />);
            stage = 'enter the confidential token';
            await enterOnceValue(screen);
            await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-continue')?.props.disabled).toBe(false));
            stage = 'dispatch the private reply request';
            holdPrivateReply = new Promise<void>(resolve => { releaseReply = resolve; });
            const approve = screen.findAllByType(ApprovalDecisionBar)
                .map(bar => bar.props.approve)
                .find(action => action?.testID === 'approvals.secret-continue');
            if (!approve) throw new Error('Expected the mounted private approval action');
            act(() => {
                submission = Promise.resolve(approve.onPress());
            });
            await vi.waitFor(() => expect(deliveries).toEqual([expect.objectContaining({ actionId, request: { v: 1 },
                choices: [{ path: 'token', choice: { kind: 'once', value: 'one-time-value' } }],
            })]));
            stage = 'render the durable terminal Artifact';
            const decidedAtMs = open.updatedAtMs + 1;
            const execution = { executedAtMs: decidedAtMs + 1, ok: true as const, result: { outcome: 'joined', teamId: 'team-1' } };
            const settled = ApprovalRequestV2Schema.parse({ ...settleApprovalRequestReplayInputs(open, execution),
                updatedAtMs: execution.executedAtMs, status: 'executed', execution,
                decision: { kind: 'approve', decidedAtMs, authority: 'present_user' } });
            expect(settled.preview).toBeUndefined();
            await act(async () => { publish(settled, 3); });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('approvals.status.executed'));
            expect(screen.findByTestId('approvals.secret-value')).toBeFalsy();
            stage = 'render Done after the private reply';
            await act(async () => { releaseReply?.(); await submission; });
            expect(screen.getTextContent(), 'private reply after durable Executed').toContain('approvals.confidential.inputsDone');
            stage = 'reopen the durable result';
            await screen.unmount();
            const reopened = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" serverId={connection!.home.id} />);
            await vi.waitFor(() => expect(reopened.getTextContent()).toContain('approvals.status.executed'));
            expect(reopened.findByTestId('approvals.secret-outcome')).toBeFalsy();
        } finally { releaseReply?.(); }
    });

    it('says what sending allows beside Send, and asks for nothing more than the entry', async () => {
        const { screen } = await renderSecretTray(applyCommandSecretRequest());
        await settleTray(screen);
        const send = () => screen.findByTestId('approvals.secret-continue')?.props;
        expect(send()?.disabled).toBe(true);
        await enterOnceValue(screen);

        const foot = screen.findByTestId('approval-prompt-decision');
        expect(foot?.findAllByProps({ testID: 'approvals.secret-continue' }).length).toBeGreaterThan(0);
        const consequence = foot?.parent?.findAllByProps({ testID: 'approvals.secret-command-consequence' }) ?? [];
        expect(consequence.length).toBeGreaterThan(0);
        expect(consequence[0]?.props.children).toBe('approvals.confidential.commandConsequence');
        expect(send()?.accessibilityHint).toContain('approvals.confidential.commandConsequence');
        expect(send()?.disabled).toBe(false);
        expect(deliveries).toEqual([]);
    });

    it.each([true, undefined] as const)('tells only a guest on a shared computer user who else can read the secret, before they send it (guest: %s)', async sharedComputerUser => {
        const request = applyCommandSecretRequest({ sharedComputerUser });
        const { screen } = await renderSecretTray(request);
        await settleTray(screen);
        const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
        const page = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" serverId={request.serverId} />);
        await vi.waitFor(() => expect(page.findByTestId('approvals.secret-value')).toBeTruthy());
        const expected = sharedComputerUser ? 'approvals.confidential.commandConsequenceSharedComputer' : 'approvals.confidential.commandConsequence';
        for (const shown of [screen, page]) {
            expect(shown.findByTestId('approvals.secret-command-consequence')?.props.children).toBe(expected);
            expect(shown.findByTestId('approvals.secret-continue')?.props.accessibilityHint).toBe(expected);
        }
        expect(deliveries).toEqual([]);
    });

    it.each([
        { computer: 'another person\u2019s', custodian: { accountId: 'avery', displayName: 'Avery' }, foreign: true, offersKims: false },
        { computer: 'a teammate\u2019s', custodian: { accountId: 'avery', displayName: 'Avery' }, foreign: true, ofTheirTeam: true, offersKims: true },
        { computer: 'the secret owner\u2019s', custodian: { accountId: 'kim', displayName: 'Kim' }, foreign: true, offersKims: true },
        { computer: 'this person\u2019s own', custodian: { accountId: 'account-a', displayName: 'Me' }, foreign: false, offersKims: true },
    ] as const)('on $computer computer, names whose computer gets the secret and offers only what may go there', async ({ custodian, foreign, offersKims, ...rest }) => {
        savedResourceForChoice = true;
        othersResourceForChoice = true;
        othersResourceIsOfTheirTeam = 'ofTheirTeam' in rest;
        const request = applyCommandSecretRequest();
        const machine = presentMachine(true);
        machineRow = foreign
            ? createPlainSharedMachineRowFixture({ id: machine.id, custodianAccountId: custodian.accountId, machine })
            : createPlainMachineRowFixture({ id: machine.id, accountId: custodian.accountId, machine });
        if (!machineRow.access) throw new Error('Expected machine access in the Home response');
        machineRow = { ...machineRow, access: { ...machineRow.access, custodian } };
        const { sync } = await import('@/sync/sync');
        await act(async () => { await sync.refreshMachines({ serverId: request.serverId, machineId: machine.id }); });
        const { screen } = await renderSecretTray(request);
        await settleTray(screen);
        const consequence = 'approvals.confidential.commandConsequence';
        const expected = joinHappierFacts(foreign ? `approvals.confidential.commandGoesTo:${custodian.displayName}` : null, consequence);
        expect(screen.findByTestId('approvals.secret-command-consequence')?.props.children).toBe(expected);
        expect(screen.findByTestId('approvals.secret-continue')?.props.accessibilityHint).toBe(expected);

        await screen.pressByTestIdAsync('approvals.secret-mode:saved');
        await vi.waitFor(() => expect(screen.findByTestId(`saved-secret:${savedResourceRef}`)).toBeTruthy());
        await vi.waitFor(() => expect(Boolean(screen.findByTestId(`saved-secret:${othersResourceRef}`))).toBe(offersKims));
        expect(deliveries).toEqual([]);
    });

    it('keeps the consequence in the card when a short room moves it into the scrolled facts', async () => {
        // The card compares web targets with this browser class, which the node test environment lacks.
        vi.stubGlobal('HTMLElement', class {});
        onTestFinished(() => { vi.unstubAllGlobals(); });
        const { screen, resize } = await renderSecretTray(applyCommandSecretRequest());
        await settleTray(screen);
        await enterOnceValue(screen);

        const lineId = 'approvals.secret-command-consequence';
        const lineInFacts = () => (screen.findByTestId('approval-prompt-facts')?.findAllByProps({ testID: lineId }).length ?? 0) > 0;
        // Moving the line changes what the facts scroll, and the browser reports that new height.
        const reportFactsHeight = (height: number) => act(async () => {
            screen.findByTestId('approval-prompt-facts')!.props.onContentSizeChange(390, height);
        });
        let wrapper = screen.findByTestId(lineId)?.parent;
        while (wrapper && !wrapper.props.onLayout) wrapper = wrapper.parent;
        await act(async () => {
            screen.findByTestId('approval-prompt-head')!.props.onLayout({ nativeEvent: { layout: { height: 75 } } });
            screen.findByTestId('approval-prompt-decision')!.props.onLayout({ nativeEvent: { layout: { height: 42 } } });
            wrapper!.props.onLayout({ nativeEvent: { layout: { height: 108 } } });
            screen.findByTestId('approval-prompt-facts')!.props.onContentSizeChange(390, 130);
        });
        expect(lineInFacts()).toBe(false);
        await resize(208);
        await reportFactsHeight(130 + 108);
        expect(lineInFacts()).toBe(true);
        expect(screen.findByTestId('approvals.secret-continue')?.props.disabled).toBe(false);
        await resize(480);
        await reportFactsHeight(130);
        expect(lineInFacts()).toBe(false);
        expect(deliveries).toEqual([]);
    });

    it('brings the name into view when the person asks to save the secret, although the card scrolls', async () => {
        vi.stubGlobal('HTMLElement', class {});
        onTestFinished(() => { vi.unstubAllGlobals(); });
        // The card shows 200 of its facts; the name opens below them.
        const name = { top: 240, height: 80 };
        const scrolls: number[] = [];
        const { screen } = await renderSecretTray(applyCommandSecretRequest(), false, { createNodeMock: ({ props }) => props.testID === 'approval-prompt-facts'
            ? { getInnerViewRef: () => ({}), scrollTo: ({ y }: { y: number }) => { scrolls.push(y); } }
            : { measureLayout: (_facts: unknown, onSuccess: (x: number, y: number, width: number, height: number) => void) => onSuccess(0, name.top, 390, name.height) } });
        await settleTray(screen);
        await enterOnceValue(screen);
        await act(async () => { screen.findByTestId('approval-prompt-facts')!.props.onLayout({ nativeEvent: { layout: { height: 200 } } }); });
        expect(scrolls).toEqual([]);

        await act(async () => { screen.findByTestId('approvals.secret-remember')?.props.onValueChange(true); });
        let opened = screen.findByTestId('approvals.secret-name')?.parent;
        while (opened && !opened.props.onLayout) opened = opened.parent;
        const layOut = () => act(async () => { opened!.props.onLayout({ nativeEvent: { layout: { height: name.height } } }); });
        await layOut();
        expect(scrolls).toHaveLength(1);
        expect(scrolls[0]! + 200).toBeGreaterThanOrEqual(name.top + name.height);
        expect(scrolls[0]!).toBeLessThanOrEqual(name.top);
        // A later change of its size leaves the person where they scrolled.
        await layOut();
        expect(scrolls).toHaveLength(1);
    });

    it.each(['machine offline', 'Session stopped'] as const)('answers the agent with a refusal while its %s', async state => {
        const request = applyCommandSecretRequest();
        home = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        home.replaceStoredRow(createPlainArtifactHttpFixture(request.artifact, 'account-a'));
        const stopped = state === 'Session stopped';
        if (!stopped) machineActive = false;
        const { screen } = await renderSecretTray(request, stopped);
        await settleTray(screen);
        if (!stopped) await moveMachinePresence(request.serverId, false);
        expect(screen.getTextContent()).toContain(
            stopped ? 'approvals.confidential.entryBlocked.sessionStopped' : 'approvals.confidential.entryBlocked.machineOffline');
        expect(screen.findByTestId('approvals.secret-value')).toBeFalsy();
        // Retry could not start a Session; the tray never offers a press that changes nothing.
        expect(Boolean(screen.findByTestId('approvals.secret-retry'))).toBe(!stopped);
        expect(screen.findByTestId('approvals.secret-dismiss')).toBeFalsy();
        await screen.pressByTestIdAsync('approvals.reject');
        await vi.waitFor(() => expect(JSON.parse(home!.readPlainBody('approval-1')!)).toMatchObject({ status: 'rejected', decision: { kind: 'reject' } }));
        expect(deliveries).toEqual([]);
    });

    it('prepares private entry again on Retry and returns the form once the Machine is back', async () => {
        const request = applyCommandSecretRequest();
        machineActive = false;
        const { screen } = await renderSecretTray(request);
        await settleTray(screen);
        await moveMachinePresence(request.serverId, false);
        expect(screen.findByTestId('approvals.secret-value')).toBeFalsy();
        // The Home now reads the Machine as back; Retry's fresh preparation is what reads it.
        machineActive = true;
        await screen.pressByTestIdAsync('approvals.secret-retry');
        await enterOnceValue(screen);
        expect(screen.findByTestId('approvals.secret-unavailable')).toBeFalsy();
        expect(screen.findByTestId('approvals.secret-continue')).toBeTruthy();
    });

    it('still holds the typed value when the Machine is away for a moment', async () => {
        const request = applyCommandSecretRequest();
        const { screen } = await renderSecretTray(request);
        await enterOnceValue(screen);
        await moveMachinePresence(request.serverId, false);
        expect(screen.getTextContent()).toContain('approvals.confidential.entryBlocked.machineOffline');
        await moveMachinePresence(request.serverId, true);
        expect(screen.findByTestId('approvals.secret-value')?.props).toMatchObject({ value: 'one-time-value', editable: true });
    });

    it('keeps the request and its answers when the Home cannot record the refusal, and releases the row once it does', async () => {
        const request = applyCommandSecretRequest();
        home = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        home.replaceStoredRow(createPlainArtifactHttpFixture(request.artifact, 'account-a'));
        machineActive = false;
        const { screen, phases } = await renderSecretTray(request);
        await settleTray(screen);
        await moveMachinePresence(request.serverId, false);
        expect(screen.getTextContent()).toContain('approvals.confidential.entryBlocked.machineOffline');
        homeWritesUnavailable = true;
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.alert).mockClear();
        await screen.pressByTestIdAsync('approvals.reject');
        // The refused write answers over the network; the person is told it failed.
        await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalled(), { timeout: 5_000 });
        // Once the failed answer settles, Deny can be pressed again.
        await vi.waitFor(() => expect(screen.findByTestId('approvals.reject')?.props.disabled).not.toBe(true), { timeout: 5_000 });
        // The agent is still waiting: the request, Deny and Retry stay, and the row is not released.
        expect(JSON.parse(home.readPlainBody('approval-1')!)).toMatchObject({ status: 'open' });
        expect(screen.findByTestId('approvals.secret-retry')).toBeTruthy();
        expect(phases).toEqual([]);
        homeWritesUnavailable = false;
        await screen.pressByTestIdAsync('approvals.reject');
        await flushHookEffects();
        expect(JSON.parse(home.readPlainBody('approval-1')!)).toMatchObject({ status: 'rejected' });
        expect(phases).toEqual(['dismissed']);
    });

    it('offers Retry and Deny when the Machine is locked before the send leaves, and answers the agent through the Home', async () => {
        const request = applyCommandSecretRequest();
        home = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        home.replaceStoredRow(createPlainArtifactHttpFixture(request.artifact, 'account-a'));
        storage.getState().applyMachines([presentMachine(true)], true, { sourceServerId: request.serverId });
        const { screen, phases } = await renderSecretTray(request);
        await enterOnceValue(screen);
        // Sync refuses this Machine's content after the entry was prepared, so the transport stops before it sends anything.
        await act(async () => { storage.getState().applyMachines([{ ...presentMachine(true),
            availability: { kind: 'locked', reason: 'encryption_material_unavailable' } }], true, { sourceServerId: request.serverId }); });
        await screen.pressByTestIdAsync('approvals.secret-continue');
        await flushHookEffects();
        expect(deliveries).toEqual([]);
        expect(screen.getTextContent()).toContain('approvals.confidential.entryBlocked.notDelivered');
        expect(screen.findByTestId('approvals.secret-retry')).toBeTruthy();
        expect(screen.findByTestId('approvals.reject')?.props.disabled).not.toBe(true);
        await screen.pressByTestIdAsync('approvals.reject');
        await flushHookEffects();
        expect(JSON.parse(home.readPlainBody('approval-1')!)).toMatchObject({ status: 'rejected' });
        expect(phases).toEqual(['sending', 'settled', 'dismissed']);
        expect(home.readPlainBody('approval-1')).not.toContain('one-time-value');
    });

    it('keeps the typed value when the locked Machine stopped the send, and sends it once the Machine is back', async () => {
        const request = applyCommandSecretRequest();
        storage.getState().applyMachines([presentMachine(true)], true, { sourceServerId: request.serverId });
        const { screen, phases } = await renderSecretTray(request);
        await enterOnceValue(screen);
        await act(async () => { storage.getState().applyMachines([{ ...presentMachine(true),
            availability: { kind: 'locked', reason: 'encryption_material_unavailable' } }], true, { sourceServerId: request.serverId }); });
        await screen.pressByTestIdAsync('approvals.secret-continue');
        await flushHookEffects();
        expect(screen.getTextContent()).toContain('approvals.confidential.entryBlocked.notDelivered');
        // Nothing left this device: the form stays with what the person typed, held until the Machine can take it.
        expect(screen.findByTestId('approvals.secret-value')?.props).toMatchObject({ value: 'one-time-value', editable: false });
        await act(async () => { storage.getState().applyMachines([presentMachine(true)], true, { sourceServerId: request.serverId }); });
        await screen.pressByTestIdAsync('approvals.secret-retry');
        await flushHookEffects();
        expect(deliveries).toEqual([]);
        expect(screen.getTextContent()).not.toContain('approvals.confidential.entryBlocked.notDelivered');
        expect(screen.findByTestId('approvals.secret-value')?.props).toMatchObject({ value: 'one-time-value', editable: true });
        expect(phases).not.toContain('dismissed');
        await screen.pressByTestIdAsync('approvals.secret-continue');
        await flushHookEffects();
        expect(deliveries).toEqual([expect.objectContaining({ choices: [{ path: 'value', choice: { kind: 'once', value: 'one-time-value' } }] })]);
    });

    it('forgets the kept value when the Session stops after a send that never left', async () => {
        const request = applyCommandSecretRequest();
        storage.getState().applyMachines([presentMachine(true)], true, { sourceServerId: request.serverId });
        const { screen, setSessionStopped } = await renderSecretTray(request);
        await enterOnceValue(screen);
        await act(async () => { storage.getState().applyMachines([{ ...presentMachine(true),
            availability: { kind: 'locked', reason: 'encryption_material_unavailable' } }], true, { sourceServerId: request.serverId }); });
        await screen.pressByTestIdAsync('approvals.secret-continue');
        await flushHookEffects();
        expect(screen.findByTestId('approvals.secret-value')?.props.value).toBe('one-time-value');
        await setSessionStopped(true);
        await flushHookEffects();
        expect(screen.findByTestId('approvals.secret-value')).toBeFalsy();
        // Even a Session that runs again starts from an empty field.
        await setSessionStopped(false);
        await flushHookEffects();
        expect(screen.findByTestId('approvals.secret-value')?.props.value ?? '').toBe('');
        expect(deliveries).toEqual([]);
    });

    it('leaves the composer once the secret is sent, and stays only to say that saving it failed', async () => {
        const request = applyCommandSecretRequest();
        const sent = await renderSecretTray(request);
        await enterOnceValue(sent.screen);
        await sent.screen.pressByTestIdAsync('approvals.secret-continue');
        await flushHookEffects();
        expect(deliveries).toHaveLength(1);
        expect(sent.phases).toEqual(['sending', 'dismissed']);
        await sent.screen.unmount();

        const unsaved = await renderSecretTray(request);
        await enterOnceValue(unsaved.screen);
        await act(async () => { unsaved.screen.findByTestId('approvals.secret-remember')?.props.onValueChange(true); });
        await unsaved.screen.pressByTestIdAsync('approvals.secret-continue');
        await vi.waitFor(() => expect(unsaved.screen.getTextContent()).toContain('approvals.confidential.inputsRememberFailed'));
        expect(unsaved.phases).toEqual(['sending', 'settled']);
        expect(unsaved.screen.findByTestId('approvals.secret-dismiss')).toBeTruthy();
        expect(unsaved.screen.findByTestId('approvals.secret-value')).toBeFalsy();
    });

    it('never offers the secret or a refusal again once the Machine answered, even with the same code', async () => {
        const request = applyCommandSecretRequest();
        // The Machine records its claim before it delivers, so this answer can follow a secret the agent already has.
        commandRefusal = 'target_unavailable';
        const { screen } = await renderSecretTray(request);
        await enterOnceValue(screen);
        await screen.pressByTestIdAsync('approvals.secret-continue');
        const expectOutcome = () => {
            expect(screen.getTextContent()).toContain('approvals.confidential.inputsFailed');
            expect(screen.getTextContent()).not.toContain('approvals.confidential.entryBlocked');
            expect(screen.findByTestId('approvals.secret-retry')).toBeFalsy();
            expect(screen.findByTestId('approvals.reject')).toBeFalsy();
            expect(screen.findByTestId('approvals.secret-dismiss')).toBeTruthy();
        };
        await flushHookEffects();
        expectOutcome();
        expect(deliveries).toHaveLength(1);
        const claimed = ApprovalRequestV2Schema.parse({ ...request.approval, status: 'approved', decision: { kind: 'approve', decidedAtMs: 3, authority: 'present_user' }, updatedAtMs: 3 });
        await act(async () => { storage.getState().applyArtifacts([{ ...request.artifact, header: buildApprovalRequestArtifactHeaderV1(claimed),
            body: JSON.stringify(claimed), headerVersion: 3, bodyVersion: 3, updatedAt: 3 }]); });
        expectOutcome();
    });

    it('offers sign-in, never a retry that cannot work, when the Home is signed out', async () => {
        const request = applyCommandSecretRequest();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { screen } = await renderSecretTray(request);
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-value')).toBeTruthy(), { timeout: 5_000 });
        await act(async () => { await TokenStorage.removeCredentialsForServerUrl('https://confidential-approval.example.test'); });
        // Every tree withdraws the form once the Home's sign-in is gone; what it offers instead is asserted synchronously.
        await vi.waitFor(() => expect(screen.findByTestId('approvals.secret-value')).toBeFalsy(), { timeout: 5_000 });
        await flushHookEffects();
        expect(screen.getTextContent()).toContain('approvals.confidential.entryBlocked.homeSignedOut');
        expect(screen.findByTestId('approvals.secret-sign-in')).toBeTruthy();
        expect(screen.findByTestId('approvals.secret-retry')).toBeFalsy();
        expect(screen.findByTestId('approvals.reject')).toBeFalsy();
        await screen.pressByTestIdAsync('approvals.secret-dismiss');
        expect(screen.findByTestId('approvals.secret-unavailable')).toBeFalsy();
    });
});
