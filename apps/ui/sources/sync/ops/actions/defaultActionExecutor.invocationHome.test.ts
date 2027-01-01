import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { answerOtherComputerSignInForTests, createOtherComputerSignInTokenForTests } from '@/dev/testkit/fixtures/otherComputerSignIn';
import { createEmptyActionAutomationIndexHttpResponse } from '@/dev/testkit/fixtures/actionAutomationIndex';
import { dispatchPluginSurfaceAction } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema,
    computeExternalActionRequestEnvelopeDigestV1, ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { FeaturesResponseSchema} from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { createSessionFixture, createExistingSessionDirectoryPreflightResult } from '@/dev/testkit';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec, projectSessionSpawnNewApiRequest } from '@happier-dev/protocol/actions/actionSpecs';
import { bindApiSessionSpawnNewInput } from '@happier-dev/protocol/actions/specs/session/lifecycle';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { upsertServerProfile, setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { buildManualSessionCreationKey, executeSessionSpawnNewAction } from './sessionSpawnNewAction';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { captureLazyActionAccountContext } from './actionAccountContext';
import { resumeSession } from '../sessions';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { voiceSettingsParse, writeVoiceProviderSettingsConfig } from '@/sync/domains/settings/voiceSettings';
import { normalizeVoiceSettingsLocalDelta } from '@/sync/domains/settings/voiceSettingsPersistence';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

// The daemon RPC is the genuine process boundary; Account capture, grant read,
// policy, credential preparation and public Action parsing remain real.
const machineRpcBoundary = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpcBoundary,
}));
import { createDefaultActionExecutor, resolveDefaultActionInvocationServerId } from './defaultActionExecutor';

installApprovalCommonModuleMocks();
installDisconnectedServerSocketBoundary(socket => {
    configureConnectedServerSocketBoundary(socket);
    socket.emitWithAck = vi.fn(async () => ({ v: 1, ok: true, admittedSessionIds: [] }));
});
beforeAll(loadSyncSingletonForTests);
afterEach(() => { resetRuntimeFetch(); invalidateAccountEncryptionModeCache(); machineRpcBoundary.mockReset(); });

describe('default Action original Home selection', () => {
    it('refuses Voice readiness when the captured Home cannot admit its connected-purpose catalog', async () => {
        const localStorage = installLocalStorageMock();
        const homes = createHomeGovernanceHarness();
        let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
        try {
            const profile = await upsertServerProfile({ serverUrl: 'https://voice-readiness-captured-home.test' });
            const homeId = 'srv_voice_readiness_captured_home';
            await setServerProfileIdentityForUrl(profile.serverUrl, homeId);
            const token = 'e30.eyJzdWIiOiJib2IiLCJwcm92ZW5hbmNlIjp7InYiOjEsImtpbmQiOiJhY2NvdW50IiwiYXV0aG9yaXR5IjoicHJlc2VudF91c2VyIn19.signature';
            expect(await TokenStorage.setCredentialsForServerUrl(profile.serverUrl, { serverId: homeId }, { token })).toBe(true);
            const machineId = 'voice-readiness-machine';
            const cloudProviderId = 'happier.voice.openai-compat/stt';
            const readinessSettings = (provider: string) => normalizeVoiceSettingsLocalDelta({
                // This fixture exercises readiness, not the approval Artifact
                // lifecycle. Use the real persisted Actions policy waiver;
                // no caller bypass or internal approval owner is replaced.
                actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.invoke': ['ui'] } },
                voice: writeVoiceProviderSettingsConfig(voiceSettingsParse({ providerId: 'local_conversation',
                    executionMachine: { mode: 'fixed', machineId },
                    dictation: { sttBinding: 'explicit', stt: { provider } },
                }), cloudProviderId, {
                    baseUrl: 'https://speech.example.test/v1', model: 'whisper-1', language: '',
                    insecureLocalOriginConsent: '', insecureLocalConsentMachineId: '',
                }),
            }, settingsDefaults);
            let accountSettings = readinessSettings('device');
            let settingsVersion = 1;
            installHomeGovernanceBoundaries(homes);
            const savedHomeId = await homes.addHome({ name: 'Voice readiness Home', serverUrl: profile.serverUrl,
                serverIdentityId: homeId, accountId: 'bob', credentials: { token }, currentAccount: true });
            homes.answer(savedHomeId, '/v2/account/settings', { select: () => ({
                body: { content: { t: 'plain', v: accountSettings }, version: settingsVersion },
            }) });
            homes.answer(savedHomeId, '/v1/features', { body: createRootLayoutFeaturesResponse({
                features: { voice: { enabled: true, happierVoice: { enabled: true } } },
            }) });
            homes.answer(savedHomeId, '/v1/machines', { body: [createPlainMachineRowFixture({ id: machineId, accountId: 'bob' })] });
            const purposesPath = '/v1/account/entity-rows/connected-accounts/purposes';
            homes.answer(savedHomeId, purposesPath, { status: 503, body: {} });
            connection = await restoreServerAccountForTest({ serverUrl: profile.serverUrl,
                serverIdentityId: homeId, accountId: 'bob', credentials: { token }, request: homes.request });
            const { sync } = await import('@/sync/sync');
            const { storage } = await import('@/sync/domains/state/storage');
            await sync.refreshProfile();
            await sync.refreshAccountSettingsFromServer(settingsVersion, storage.getState().settingsScope);
            await sync.refreshMachines();
            const { resolveVoiceExecutionMachineSelectionFromState } = await import('@/voice/settings/executionMachine');
            expect(resolveVoiceExecutionMachineSelectionFromState(storage.getState())).toEqual({ kind: 'resolved', machineId });
            const nativeOutcome = await createDefaultActionExecutor().execute('settings.invoke', {
                anchor: 'voiceDictation.readiness',
            }, { surface: 'ui', serverId: homeId, authority: 'present_user' });
            expect(nativeOutcome).toMatchObject({ ok: true, result: {
                anchor: 'voiceDictation.readiness', status: 'completed',
            } });
            accountSettings = readinessSettings(cloudProviderId);
            settingsVersion += 1;
            await sync.refreshAccountSettingsFromServer(settingsVersion, storage.getState().settingsScope);
            const { createDefaultVoiceProviderRegistry } = await import('@/voice/registry/defaultRegistry');
            const { projectVoiceProviderSettings } = await import('@/voice/registry/providerRegistry');
            const registry = createDefaultVoiceProviderRegistry();
            const entry = registry.get(cloudProviderId);
            if (!entry) throw new Error('Expected bundled OpenAI-compatible speech provider');
            expect(projectVoiceProviderSettings(entry, storage.getState().settings.voice.providers[cloudProviderId] ?? null))
                .toMatchObject({ status: 'ready' });
            expect(resolveVoiceExecutionMachineSelectionFromState(storage.getState())).toEqual({ kind: 'resolved', machineId });
            const { projectVoiceSpeechCredentialReadiness } = await import('@/voice/registry/speechCredentialReadiness');
            expect(projectVoiceSpeechCredentialReadiness({ registry, role: 'dictation_stt', providerId: cloudProviderId,
                settings: storage.getState().settings, connectedPurposes: null, executionMachineId: machineId,
                providerEnvelope: storage.getState().settings.voice.providers[cloudProviderId] ?? null,
            })).toBe('unknown');
            homes.requests.length = 0;
            const outcome = await createDefaultActionExecutor().execute('settings.invoke', {
                anchor: 'voiceDictation.readiness',
            }, { surface: 'ui', serverId: homeId, authority: 'present_user' });
            expect(homes.requestsFor(purposesPath).length).toBeGreaterThan(0);
            expect(homes.requestsFor(purposesPath).every(request => request.serverUrl === profile.serverUrl)).toBe(true);
            expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true, result: {
                anchor: 'voiceDictation.readiness', status: 'unavailable', reason: 'connected_purpose_catalog_unavailable',
            } });
            expect(machineRpcBoundary).not.toHaveBeenCalled();
        } finally {
            await connection?.dispose();
            await homes.reset();
            localStorage.restore();
        }
    });

    it('captures the explicit spawn Home even without a focused UI or caller Home', () => {
        const input = {
            executionTarget: { serverId: 'original-bob-home', machineId: 'alice-machine' },
            directory: { kind: 'path', path: '/workspace/project' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        } as const;
        expect(resolveDefaultActionInvocationServerId('session.spawn_new', input, { surface: 'voice' }))
            .toBe('original-bob-home');
        expect(resolveDefaultActionInvocationServerId('session.spawn_new', input, { surface: 'ui', serverId: 'captured-home' }))
            .toBe('captured-home');
    });

    it('captures the declared terminal Home for a Voice caller without a caller Home', () => {
        const input = { serverId: 'terminal-home', machineId: 'terminal-machine' };
        expect(resolveDefaultActionInvocationServerId('machines.terminal.list', input, { surface: 'voice' }))
            .toBe('terminal-home');
        expect(resolveDefaultActionInvocationServerId('machines.terminal.list', input, { surface: 'ui', serverId: 'captured-home' }))
            .toBe('captured-home');
    });

    it.each([
        { actionId: 'projects.prepare', input: { workspace: { serverId: 'operand-home', workspaceId: 'checkout', machineId: 'machine', rootPath: '/repo' }, phase: 'setup' } },
        { actionId: 'memory.read', input: { ref: { kind: 'doc', artifactId: 'memory', serverId: 'operand-home' } } },
        { actionId: 'memory.remember', input: { sessionRef: { serverId: 'operand-home', sessionId: 'session' }, expectedMetadataRevision: 1, text: 'Remember this' } },
        { actionId: 'memory.remember', input: { scope: 'project', projectRef: { serverId: 'operand-home', projectKey: 'project' }, text: 'Remember this' } },
        { actionId: 'memory.list', input: { serverId: 'operand-home' } },
        { actionId: 'projects.context.update', input: { target: { serverId: 'operand-home', projectKey: 'project' }, expectedRevision: 'absent',
            intent: { kind: 'attach', entry: { id: 'instructions', ref: { kind: 'doc', artifactId: 'doc' }, placement: 'system_append' } } } },
    ] as const)('preserves the domain Home operand for $actionId', ({ actionId, input }) => {
        expect(resolveDefaultActionInvocationServerId(actionId, input, { surface: 'voice' })).toBe('operand-home');
    });

    it.each([
        { kind: 'session', session: { sessionId: 'session', serverId: 'session-home' } },
        { kind: 'session', session: { sessionId: 'session', serverId: 'session-home' }, itemIds: ['item-1'], name: 'Captured Session' },
    ])('uses the exact Session capture Home without resolving a bare Session ID', input => {
        const resolveCachedHome = vi.fn(() => 'wrong-cached-home');
        expect(resolveDefaultActionInvocationServerId(WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1, input, { surface: 'ui' }, resolveCachedHome))
            .toBe('session-home');
        expect(resolveCachedHome).not.toHaveBeenCalled();
    });

    it('does not treat reviewed source evidence or malformed input as an invocation Home', () => {
        expect(resolveDefaultActionInvocationServerId('memory.remember', { scope: 'account', text: 'Remember this',
            reviewedTarget: { ref: { kind: 'doc', artifactId: 'memory', serverId: 'evidence-home' },
                expectedRevision: { headerVersion: 1, bodyVersion: 1 } },
        }, { surface: 'voice' })).toBeUndefined();
        expect(resolveDefaultActionInvocationServerId('memory.list', { serverId: 'malformed-home', unexpected: true },
            { surface: 'voice' })).toBeUndefined();
    });

    it.each(['resume', 'send'] as const)('restores a Home-hosted Session before asking Home to %s', async operation => {
        const localStorage = installLocalStorageMock();
        const homes = createHomeGovernanceHarness();
        let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
        try {
            const profile = await upsertServerProfile({ serverUrl: 'https://archived-cloud-session.test' });
            const homeId = 'srv_archived_cloud_session';
            const token = `e30.${Buffer.from(JSON.stringify({ sub: 'cloud-owner', tokenEpoch: 0,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const session = createSessionFixture({ id: 'cloud-session', serverId: homeId, active: false, encryptionMode: 'plain' });
            let archivedAt: number | null = 123;
            installHomeGovernanceBoundaries(homes);
            const savedHomeId = await homes.addHome({ name: 'Cloud Home', serverUrl: profile.serverUrl, serverIdentityId: homeId,
                accountId: 'cloud-owner', credentials: { token }, currentAccount: true });
            homes.answer(savedHomeId, '/v2/sessions/cloud-session', { select: () => ({ body: { session: SessionCurrentProjectionRecordV1Schema.parse({
                ...session, metadata: '{}', metadataLayoutVersion: 0, runtimePlacement: { kind: 'home' },
                effectiveAccess: { v: 1, level: session.access!.level, sources: [{ kind: 'owner' }], capabilities: session.access!.capabilities },
                responsibleAccountId: null, responsibleAccount: null, share: null, archivedAt,
                agentState: null, dataEncryptionKey: null, pendingCount: 0, pendingVersion: 0,
            }) } }) });
            homes.answer(savedHomeId, 'POST /v2/sessions/cloud-session/unarchive', { select: () => {
                archivedAt = null;
                return { body: { success: true, archivedAt } };
            } });
            const actionId = operation === 'resume' ? 'session.open' : 'session.message.send';
            const input = operation === 'resume' ? { sessionId: session.id, intent: 'resume' }
                : { sessionId: session.id, message: 'fresh prompt', localId: 'fresh-input' };
            const accepted = operation === 'resume'
                ? { ok: true, status: 'opened', sessionId: session.id, serverId: homeId }
                : { status: 'accepted', localId: 'fresh-input' };
            const request = vi.fn((body: unknown) => {
                const { requestId, input: wireInput } = ExternalActionRequestEnvelopeV1Schema.parse(body);
                expect(wireInput).toMatchObject(input);
                return { body: { v: 1, actionId, requestId, execution: archivedAt === null
                    ? { ok: true, result: accepted }
                    : { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' } } };
            });
            homes.answer(savedHomeId, `POST /v1/actions/${actionId}`, { select: request });
            connection = await restoreServerAccountForTest({ serverUrl: profile.serverUrl, serverIdentityId: homeId,
                accountId: 'cloud-owner', credentials: { token }, request: homes.request });

            const { createFrontDoorActionExecute } = await import('./frontDoorRuntimeActionExecutor');
            const send = { sessionId: session.id, message: 'fresh prompt', localId: 'fresh-input', reply: 'none' as const };
            const execute = createFrontDoorActionExecute(undefined, operation === 'send'
                ? { sessionMessageAuthoringInput: () => send }
                : undefined);
            const result = await execute(actionId, input, { surface: 'ui', authority: 'present_user', serverId: homeId });
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: accepted });
            expect(archivedAt).toBeNull();
            expect(request).toHaveBeenCalledTimes(1);
        } finally {
            await connection?.dispose();
            await homes.reset();
            localStorage.restore();
        }
    });

    it.each(['session.spawn_new', 'session.open', 'archived resume', 'archived restore refused', 'archived sandbox busy', 'rich-resume', 'spawn acknowledgement loss', 'spawn canonical uncertainty', 'spawn confirmation', 'spawn Voice', 'spawn plugin'] as const)('uses the authenticated Action relay for shared %s with the original Home intact', async (operation) => {
        const { SESSION_MANAGED_TARGET_BUSY_CODE } = await import('@happier-dev/protocol/spawnSession');
        const actionId = operation === 'rich-resume' || operation === 'archived resume' || operation === 'archived restore refused'
            || operation === 'archived sandbox busy' ? 'session.open'
            : operation === 'spawn acknowledgement loss' || operation === 'spawn canonical uncertainty' || operation === 'spawn confirmation' || operation === 'spawn Voice' || operation === 'spawn plugin' ? 'session.spawn_new' : operation;
        const localStorage = installLocalStorageMock();
        try {
            const profile = await upsertServerProfile({ serverUrl: 'https://requester-spawn-original-home.test' });
            const homeId = 'srv_requester_spawn_original_home';
            await setServerProfileIdentityForUrl(profile.serverUrl, homeId);
            const token = `e30.${Buffer.from(JSON.stringify({ sub: 'bob', tokenEpoch: 0,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            expect(await TokenStorage.setCredentialsForServerUrl(profile.serverUrl, { serverId: homeId }, { token })).toBe(true);
            const custodian = { accountId: 'alice', displayName: 'Alice' };
            const installation = installationKeyPairFixture();
            const session = createSessionFixture({ id: 'bob-session', serverId: homeId, active: false,
                metadata: { path: '/workspace/project', host: 'alice-host', machineId: 'alice-machine', flavor: 'codex', codexSessionId: 'native-session' } });
            const sessionWire = SessionCurrentProjectionRecordV1Schema.parse({ ...session,
                metadata: JSON.stringify(session.metadata), metadataLayoutVersion: 0,
                effectiveAccess: { v: 1, level: session.access!.level, sources: [{ kind: 'owner' }], capabilities: session.access!.capabilities },
                responsibleAccountId: null, responsibleAccount: null, share: null, archivedAt: operation.startsWith('archived') ? 123 : null,
                agentState: null, dataEncryptionKey: null, pendingCount: 0, pendingVersion: 0 });
            const httpPaths: string[] = [];
            let relayedInput: unknown;
            const confirm = vi.fn(async () => true);
            const confirmedSpawnRequests = new Set<string>();
            const machine = { ...createPlainMachineRowFixture({ id: 'alice-machine', accountId: 'alice' }),
                installationId: 'alice-installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
                // A foreign direct spawn is admitted only for a classified Machine; this guest uses a full-access one.
                accessClass: 'full' as const,
                access: { custodian, role: 'use' as const, resourceMode: 'plain' as const, accessState: 'ready' as const } };
            setRuntimeFetch(createSessionReadBatchFetchBoundary(async (rawUrl, init) => {
                const url = new URL(String(rawUrl));
                expect(url.origin).toBe(profile.serverUrl);
                httpPaths.push(url.pathname);
                if (url.pathname === '/v1/features') return Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {} }));
                if (url.pathname === '/health') return Response.json({ status: 'ok' });
                expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
                // The canonical reachability owner probes before scoped HTTP dispatch.
                if (url.pathname === '/v1/auth/ping') return Response.json({ ok: true });
                if (url.pathname === '/v1/features/authenticated') return Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {} }));
                if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (url.pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (url.pathname === '/v2/sessions/bob-session/unarchive') {
                    if (operation === 'archived sandbox busy') return Response.json({ error: SESSION_MANAGED_TARGET_BUSY_CODE }, { status: 409 });
                    return operation === 'archived restore refused'
                        ? Response.json({ error: 'forbidden' }, { status: 403 })
                        : Response.json({ success: true, archivedAt: null });
                }
                if (url.pathname === '/v2/sessions/bob-session') return Response.json({ session: sessionWire });
                if (url.pathname === '/v1/sessions/bob-session/turns') return Response.json({ error: 'not_found' }, { status: 404 });
                if (url.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
                const automationIndex = createEmptyActionAutomationIndexHttpResponse(url.pathname); if (automationIndex) return automationIndex;
                if (url.pathname === '/v1/machines') return Response.json([machine]);
                if (url.pathname === '/v1/machines/managed/actions/list') {
                    expect(JSON.parse(String(init?.body))).toEqual({ homeId, enrolledMachineId: 'alice-machine' });
                    return Response.json({ machines: [] });
                }
                if (url.pathname === '/v1/machines/read-batch' && init?.method === 'POST') {
                    return createMachineReadBatchResponseFixture(init.body, id => id === machine.id ? machine : null);
                }
                if (url.pathname === '/v1/machines/alice-machine/access') return Response.json({
                    machineId: 'alice-machine', custodian,
                    access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready' },
                    canManage: false, grants: [], ownDirectGrant: true, ownAccessSources: [],
                });
                if (url.pathname === `/v1/actions/${actionId}/execution-authorization`) {
                    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
                    return Response.json(ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-root', installationRecipient: installationRecipientAnswerFixture(installation, 'alice-installation'), binding: {
                        accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 0 }, custodianAccountId: 'alice',
                        serverIdentityId: homeId, machineId: 'alice-machine', installationId: 'alice-installation', accountEncryptionMode: 'plain',
                        actionId, requestId: request.envelope.requestId, target: request.envelope.target,
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
                    } }));
                }
                if (url.pathname === `/v1/actions/${actionId}`) {
                    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
                    expect(openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
                        purpose: { kind: 'external_action' }, machineId: 'alice-machine', installationId: 'alice-installation',
                        serverIdentityId: homeId, installationXWing: installationXWingFixture(installation.secretKey) }))
                        .toEqual({ token: createOtherComputerSignInTokenForTests('bob', 'alice-machine') });
                    expect(JSON.stringify(request)).not.toContain(token);
                    if (request.envelope.v !== 1) throw new Error('Expected Plain Account Action');
                    relayedInput = request.envelope.input;
                    if (actionId === 'session.spawn_new') {
                        // The remote ingress parses its public API input before admission.
                        const admitted = getActionSpec(actionId).surfaceBindings?.api?.inputSchema.safeParse(relayedInput);
                        if (!admitted?.success) return Response.json({ v: 1, actionId, requestId: request.envelope.requestId,
                            execution: { ok: false, errorCode: 'invalid_action_transport_input', error: 'invalid_action_transport_input' } });
                    }
                    if (operation === 'spawn plugin') expect(request.envelope.pluginInvocation).toEqual({
                        kind: 'mountedPluginSurface', mountedBinding: {
                            pluginId: 'com.acme.fixture', contributionLocalId: 'surface', occurrenceId: 'fixture-current',
                            sourceCustody: { kind: 'development', registeredRootId: 'fixture-root' },
                            materializationRef: { pluginId: 'com.acme.fixture', machineId: 'alice-machine', materializationId: 'fixture-materialization' },
                        },
                    });
                    if (operation === 'spawn Voice') {
                        const opened = openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
                            purpose: { kind: 'external_action' }, machineId: 'alice-machine', installationId: 'alice-installation',
                            serverIdentityId: homeId, installationXWing: installationXWingFixture(installation.secretKey), includeInvocation: true });
                        expect(opened?.invocation).toMatchObject({ surface: 'voice', caller: { kind: 'host' } });
                    }
                    if (operation === 'spawn confirmation') {
                        const opened = openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
                            purpose: { kind: 'external_action' }, machineId: 'alice-machine', installationId: 'alice-installation',
                            serverIdentityId: homeId, installationXWing: installationXWingFixture(installation.secretKey), includeInvocation: true });
                        if (!opened?.invocation?.presentUserConfirmation) return Response.json({ v: 1, actionId, requestId: request.envelope.requestId,
                            execution: { ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
                                details: { reviewDigest: 'a'.repeat(43), review: { actionArgs: bindApiSessionSpawnNewInput(request.envelope.input, {
                                    actionId, surface: 'api', caller: { kind: 'host' }, serverId: homeId, externalActionTarget: request.envelope.target }),
                                    preview: { kind: 'session_spawn', directory: '/workspace/project' } } } } });
                        expect(opened.invocation.presentUserConfirmation).toMatchObject({ reviewDigest: 'a'.repeat(43) });
                        if (request.envelope.requestId === undefined) throw new Error('Expected a confirmed spawn request ID');
                        confirmedSpawnRequests.add(request.envelope.requestId);
                    }
                    if (operation === 'spawn acknowledgement loss') return new Response(null, { status: 502 });
                    return Response.json({ v: 1, actionId, requestId: request.envelope.requestId,
                        execution: operation === 'spawn canonical uncertainty'
                            ? { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' }
                            : { ok: true, result: operation === 'rich-resume' ? { type: 'success', sessionId: 'bob-session' }
                            : request.envelope.requestId === 'voice-named-attempt' ? {
                                type: 'success', disposition: 'created', sessionId: 'bob-session',
                                executionTarget: { serverId: homeId, machineId: 'alice-machine' },
                                organizationPlacement: { sectionId: null, tagIds: [] },
                                initialInput: { status: 'notRequested' },
                            } : actionId === 'session.spawn_new'
                            ? { type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' }
                            : { ok: true, status: 'opened', sessionId: 'bob-session', serverId: homeId } } });
                }
                const otherComputerSignIn = answerOtherComputerSignInForTests(url, init, 'bob');
                if (otherComputerSignIn) return otherComputerSignIn;
                throw new Error(`Unexpected requester preparation HTTP effect: ${url.pathname}`);
            }));
            machineRpcBoundary.mockImplementation(async request => {
                if (request.method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) {
                    return createExistingSessionDirectoryPreflightResult(request.payload);
                }
                if (operation === 'spawn Voice' && request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                    return { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {
                        codex: { id: 'codex', title: 'Codex', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                    } } };
                }
                if (operation === 'spawn Voice' && request.method === RPC_METHODS.CAPABILITIES_INVOKE) {
                    return { ok: true, result: { source: 'dynamic', supportsFreeform: false,
                        availableModels: [{ id: 'catalog-model-id', name: 'Named Model' }] } };
                }
                throw new Error('Raw shared-Machine spawn is forbidden');
            });
            const input = {
                executionTarget: { serverId: homeId, machineId: 'alice-machine' },
                directory: { kind: 'path' as const, path: '/workspace/project' },
                agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                creationKey: buildManualSessionCreationKey('original-home-attempt'),
            };
            const resumeInput = { serverId: homeId, sessionId: 'bob-session', intent: 'resume' as const };
            const context = { surface: operation === 'spawn Voice' ? 'voice' as const : 'ui' as const, authority: 'present_user' as const, actionRequestId: 'original-home-attempt', serverId: homeId };
            const executor = createDefaultActionExecutor({ presentUserActionConfirmation: confirm });
            const account = operation === 'rich-resume' ? await captureLazyActionAccountContext(homeId) : null;
            const richOptions = { sessionId: 'bob-session', machineId: 'alice-machine', directory: '/workspace/project',
                backendTarget: { kind: 'backend' as const, backendId: 'codex', sourceKind: 'built_in' as const },
                resume: 'native-session', serverId: homeId, permissionMode: 'read-only' as const,
                permissionModeUpdatedAt: 9, initialTranscriptAfterSeq: 17, spawnNonce: 'rich-resume-attempt',
                initialGoal: { objective: 'Finish the task', tokenBudget: 100 }, environmentVariables: { WORKSPACE: 'project' } };
            const outcome = operation === 'spawn plugin'
                ? await dispatchPluginSurfaceAction({ action: 'session.spawn_new', input,
                    callerPluginId: 'com.acme.fixture', callerContributionLocalId: 'surface',
                    callerSourceCustody: { kind: 'development', registeredRootId: 'fixture-root' },
                    callerBinding: { pluginId: 'com.acme.fixture', contributionLocalId: 'surface', occurrenceId: 'fixture-current',
                        materializationRef: { pluginId: 'com.acme.fixture', machineId: 'alice-machine', materializationId: 'fixture-materialization' } },
                    hostAction: { execute: executor.execute, context: { serverId: homeId } },
                })
                : operation === 'rich-resume'
                ? await resumeSession({ ...richOptions, accountLifetime: account!.accountLifetime })
                : actionId === 'session.spawn_new'
                ? await executeSessionSpawnNewAction(input, context, executor)
                : await executor.execute(actionId, resumeInput, context);
            account?.dispose();
            if (operation === 'archived restore refused' || operation === 'archived sandbox busy') {
                expect(httpPaths).toContain('/v2/sessions/bob-session/unarchive');
                expect(httpPaths).not.toContain('/v1/actions/session.open');
                expect(machineRpcBoundary).not.toHaveBeenCalled();
                expect(outcome).toMatchObject(operation === 'archived sandbox busy' ? {
                    ok: false, errorCode: SESSION_MANAGED_TARGET_BUSY_CODE, error: 'The shared sandbox already has a Session',
                } : { ok: false });
                return;
            }
            if (operation === 'archived resume') {
                expect(httpPaths.indexOf('/v2/sessions/bob-session/unarchive')).toBeGreaterThan(-1);
                expect(httpPaths.indexOf('/v2/sessions/bob-session/unarchive'))
                    .toBeLessThan(httpPaths.indexOf('/v1/actions/session.open'));
            }
            expect(outcome).toEqual(operation === 'rich-resume' ? { type: 'success', sessionId: 'bob-session' } : { ok: true, result: actionId === 'session.spawn_new'
                ? { type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' }
                : { ok: true, status: 'opened', sessionId: 'bob-session', serverId: homeId } });
            if (operation === 'rich-resume') expect(relayedInput).toMatchObject({ ...resumeInput, resumeRequest: {
                type: 'resume-session', sessionId: richOptions.sessionId, directory: richOptions.directory,
                backendTarget: richOptions.backendTarget, resume: richOptions.resume, permissionMode: richOptions.permissionMode,
                permissionModeUpdatedAt: 9, initialTranscriptAfterSeq: 17, spawnNonce: richOptions.spawnNonce,
                initialGoal: richOptions.initialGoal, environmentVariables: richOptions.environmentVariables,
            } });
            else expect(relayedInput).toEqual(actionId === 'session.spawn_new' ? projectSessionSpawnNewApiRequest({
                ...input, sessionPlacement: { kind: 'machine', target: input.executionTarget },
            }).input : resumeInput);
            // One receiving Action per invocation; preparation must not admit locally.
            expect(httpPaths.filter(path => path === `/v1/actions/${actionId}`)).toHaveLength(operation === 'spawn confirmation' ? 2 : 1);
            if (operation === 'spawn confirmation') {
                expect(await executeSessionSpawnNewAction(input, context, executor)).toEqual(outcome);
                expect(confirm).toHaveBeenCalledTimes(2);
                expect([...confirmedSpawnRequests]).toEqual([context.actionRequestId]);
            }
            if (actionId === 'session.spawn_new' && operation !== 'spawn confirmation' && operation !== 'spawn plugin') {
                const prepared = await executor.prepare(actionId, input, context, { reviewOnly: true });
                expect(prepared.kind).toBe('ready');
                if (prepared.kind !== 'ready') throw new Error('Expected forwarded spawn');
                await prepared.invocation.run();
                expect(httpPaths.filter(path => path === `/v1/actions/${actionId}`)).toHaveLength(2);
            }
            // Only the receiving daemon prepares/adopts the spawn recipe. A carried review the person confirms is completed
            // with a read-only projection of the Machine's sign-in purposes; that read is not recipe preparation.
            expect(machineRpcBoundary.mock.calls.map(([request]) => request.method)
                .filter(method => method !== 'daemon.extensions.contributionRegistryProjection.describe')).toEqual([]);
            if (operation === 'spawn Voice') {
                const configuration = {
                    mode: { value: null, updatedAtMs: 0 },
                    model: { value: null, updatedAtMs: 1 },
                    permissionIntent: { value: null, updatedAtMs: 0 },
                    options: {},
                };
                const spawn = (spokenModelName: string, key: string) => executor.execute(actionId, {
                    ...input, configuration, spokenModelName, creationKey: buildManualSessionCreationKey(key),
                }, { ...context, actionRequestId: key });
                const named = await spawn('Named Model', 'voice-named-attempt');
                expect(named, JSON.stringify(named)).toMatchObject({ ok: true, result: { type: 'success', sessionId: 'bob-session' } });
                expect(relayedInput).toMatchObject({ modelSelection: { ref: { modelId: 'catalog-model-id' } } });
                expect(relayedInput).not.toHaveProperty('spokenModelName');
                const count = httpPaths.filter(path => path === '/v1/actions/session.spawn_new').length;
                const refused = await spawn('Banana Thunder', 'voice-unknown-attempt');
                expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'provider_model_not_found',
                    details: { candidates: [{ value: 'catalog-model-id', label: 'Named Model' }] } });
                expect(httpPaths.filter(path => path === '/v1/actions/session.spawn_new')).toHaveLength(count);
            }
            expect(JSON.stringify(input).includes(token)).toBe(false);
            expect(JSON.stringify(outcome).includes(token)).toBe(false);
            if (actionId === 'session.spawn_new') expect(httpPaths.includes('/v1/machines/alice-machine/access')).toBe(true);
        } finally {
            localStorage.restore();
        }
    });
});
