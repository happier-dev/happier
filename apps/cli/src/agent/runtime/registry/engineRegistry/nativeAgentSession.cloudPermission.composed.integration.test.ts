import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { delimiter } from 'node:path';
import type { ExecService, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import { accountSettingsParse, ingestPluginManifestV2 } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ConnectedPurposeCatalogV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import { readSessionInputPromptTitleTextV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptFramesV1';
import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { projectSessionSpawnNewActionAuthoringInputV2, SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { ApiClient } from '@/api/api';
import { ApiMachineClient } from '@/api/apiMachine';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import type { SessionCreateOrLoadResult } from '@/api/types';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { createRuntimeOverrideSynchronizers, createRuntimeOverrideTarget } from '@/agent/runtime/createRuntimeOverrideSynchronizers';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { registerPermissionModeMessageQueueBinding } from '@/agent/runtime/permissions/bindModeQueue';
import { combinePermissionModeQueuedPrompts, type PermissionModeQueuedPrompt, type PermissionModeQueuedPromptMode } from '@/agent/runtime/permissions/queuedPrompt';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { bindSessionProviderInputOutcome, createSessionProviderInputOutcomeBinding } from '@happier-dev/agent-session-host/providerInputOutcome';
import { createRuntimeTranscriptProjector } from '@/agent/runtime/session/transcripts/projectRuntimeTranscriptEvent';
import { createKeyedStreamedTranscriptBridge } from '@/api/session/createKeyedStreamedTranscriptBridge';
import { createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { prepareInstalledRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { commitDaemonLaunchSession } from '@/daemon/spawn/commitDaemonLaunchSession';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { projectAgentRuntimeDaemonSessionOpenAttestationRequestV1 } from '@/agent/runtime/session/process/agentRuntimeRunnerProtocol';
import { createKiloAgentRuntime } from '../../../../../../../packages/plugins/kilo/src/agent/runtime/factory';
import { PLUGIN_MANIFEST } from '../../../../../../../packages/plugins/kilo/src/manifest';
import { createExternalContributionFixtures, createLease, createNativeAgentRuntimeSessionPlanFixture, createSessionHostServiceOwners } from './nativeAgentSession.composed.testkit';

let home: Awaited<ReturnType<typeof createProtectedFirstInputHomeHarness>>;
// Migrating the Home template took over 120 s on a loaded Linux worker.
beforeAll(async () => { home = await createProtectedFirstInputHomeHarness(); }, 480_000);
afterAll(async () => { await home?.close(); });

const KILO_TEST_ENVIRONMENT = { repository: { repo: 'test/fixture', branch: 'main' } } as const;

type StartHomeSession = NonNullable<NonNullable<Parameters<typeof home.createSession>[1]>['start']>;

function startCloudSession(permissionMode: 'default' | 'yolo', text: string,
    caseName?: 'retry before input' | 'wrong Pending target' | 'own CLI' | 'no permission named',
): StartHomeSession {
    return async ({ accountId, machineId, serverIdentityId, serverHttpBaseUrl, otherMachineId, credentials, machineCredentials,
        bindMachineSocket, registerStartedPublisher, invokeSignedStart }) => {
        return await withConfiguredDaemonTestHome({ prefix: 'kilo-cloud-start-', machineId,
            env: { HAPPIER_SERVER_URL: serverHttpBaseUrl, PATH: process.env.PATH } }, async ({ homeDir }) => {
            // The readiness probe reaches the native executable boundary. Vendor input
            // and output are supplied separately by the hosted process fixture below.
            const cloudStartHelp = '--repo --branch --prompt-stdin --stream';
            writeExecutableShimSync({
                dir: homeDir,
                fileName: process.platform === 'win32' ? 'kilo.cmd' : 'kilo',
                contents: process.platform === 'win32'
                    ? ['@echo off', 'if "%*"=="--version" (echo 7.8.40 & exit /b 0)',
                        'if "%*"=="--pure profile --json" (echo {"organizationId":null} & exit /b 0)',
                        `if "%*"=="--pure cloud start --help" (echo ${cloudStartHelp} & exit /b 0)`,
                        'exit /b 1', ''].join('\r\n')
                    : ['#!/bin/sh', 'case "$*" in', '  --version) echo 7.8.40 ;;',
                        `  '--pure profile --json') echo '{"organizationId":null}' ;;`,
                        `  '--pure cloud start --help') echo '${cloudStartHelp}' ;;`,
                        '  *) exit 1 ;;', 'esac', ''].join('\n'),
            });
            process.env.PATH = [homeDir, process.env.PATH].join(delimiter);
            const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, happyHomeDir: homeDir,
                runtimeOptions: { pluginIds: ['happier.agent.kilo'] } });
            const encryption = machineCredentials.encryption;
            if (encryption && encryption.type !== 'legacy') throw new Error('Unexpected fixture Account credential');
            const machine = new ApiMachineClient(machineCredentials.token, {
                ...(encryption
                    ? { encryptionMode: 'e2ee', encryptionKey: encryption.secret, encryptionVariant: 'legacy' } as const
                    : { encryptionMode: 'plain' } as const),
                id: machineId, metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
            }, undefined,
                { resolveCurrentServerIdentityId: () => serverIdentityId });
            try {
                const installation = await readOrCreateInstallationIdentity();
                Reflect.set(machine, 'socket', await bindMachineSocket(installation));
                const presentToken = credentials.token;
                const settings = accountSettingsParse({ memoryUpkeepInNewBots: false });
                const directory = tmpdir();
                const api = await ApiClient.create(machineCredentials);
                api.setLocalMachineId(machineId);
                const birth: { response?: SessionCreateOrLoadResult } = {};
                let rejectFirstAdmission = caseName === 'retry before input';
                let checkedPendingTargets = false;
                const depsParams = {
                    token: presentToken, credentials, serverId: serverIdentityId, serverIdentityId,
                    serverHttpBaseUrl, sessionId: '',
                    externalActionMachineInstallationId: installation.installationId,
                    externalActionMachineRequestPrivateKey: installation.privateKey,
                    machineAdmissionTransport: async (request, options) => {
                        if (rejectFirstAdmission) {
                            // Fail delivery at the Machine transport after Home committed the birth.
                            return { status: 'rejected', code: 'session_input_cancelled' };
                        }
                        if (caseName === 'wrong Pending target' && !checkedPendingTargets) {
                            expect(request.v).toBe(1);
                            expect(options?.callerInputAuthorization?.binding).toMatchObject({
                                accountId, machineId, target: { kind: 'machine', machineId },
                                verifiedPresentSessionSpawnCreationTag: firstInputCreationTag,
                            });
                            if (!otherMachineId) throw new Error('Expected a separate eligible target Machine');
                            const otherTag = deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: randomUUID() });
                            const otherSession = await api.getOrCreateSession({ tag: otherTag,
                                metadata: createTestMetadata({ machineId, path: directory }), state: null });
                            if (!otherSession || otherSession.id === request.sessionId) throw new Error('Expected a distinct committed Session');
                            const otherFirst = buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: otherTag });
                            const laterInput = { ...request, localId: randomUUID() };
                            const otherInput = { ...request, sessionId: otherSession.id, localId: otherFirst };
                            const wrongTarget = { ...request, targetMachineId: otherMachineId };
                            for (const displaced of [laterInput, otherInput, wrongTarget]) {
                                await expect(machine.enqueueSessionPendingByMachine(displaced, options)).resolves
                                    .toMatchObject({ status: 'rejected', code: 'session_input_unauthorized' });
                            }
                            checkedPendingTargets = true;
                        }
                        return await machine.enqueueSessionPendingByMachine(request, options);
                    },
                    actionsSettingsProvider: createActionSettingsProvider({ accountSettings: settings }),
                    savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl,
                        isCurrent: async () => true,
                        snapshot: { settings, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], source: 'network',
                            scopeKey: resolveAccountSettingsScopeKeyForToken(presentToken), connectedPurposeCatalog: {
                                status: 'ready', revision: 1, record: { key: 'purposes',
                                    value: ConnectedPurposeCatalogV1Schema.parse({ v: 1, bindings: [] }) },
                            } } }),
                    machineActionDirectTargetTransport: { machineId, invoke: machine.invokeLocalMachineAction.bind(machine) },
                    sessionSpawnDirectTargetTransport: {
                        machineId, readMachineMetadataSnapshot: () => ({ status: 'ready', metadata: {} }),
                        prepare: async ({ directory: intent }) => {
                            expect(intent).toEqual({ kind: 'managed' });
                            return { ok: true, directory, directoryKind: 'managed', directoryCreationRequired: false, checkout: null };
                        },
                        spawnedSession: {
                            // The process transport hands the real Start request to the normal
                            // runner birth owner. The new recipe comes back from Home's write.
                            async spawn(request) {
                                const committed = await commitDaemonLaunchSession({ credentials: machineCredentials,
                                    options: request, directory: request.directory, accountSettings: settings,
                                    api: { async getOrCreateSession(options) {
                                        const response = await api.getOrCreateSession(options);
                                        if (response) birth.response = response;
                                        return response;
                                    } } });
                                if (!committed.ok) return committed.result;
                                // A spawned process becomes reachable through the Home publisher owner.
                                await registerStartedPublisher(committed.session.sessionId);
                                return { type: 'success', sessionId: committed.session.sessionId,
                                    sessionCreationOutcome: committed.session.sessionCreationOutcome };
                            },
                            resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }),
                        },
                    },
                } satisfies Parameters<typeof createCliActionDeps>[0];
                const creationKey = `kilo-cloud-permission-${permissionMode}`;
                const firstInputCreationTag = deriveSessionCreationTagV1({
                    callerCreationNamespace: 'user', creationKey,
                });
                const executionTarget = { serverId: serverIdentityId, machineId };
                const input = SessionSpawnNewInputV2Schema.parse({ creationKey, executionTarget,
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.kilo', localId: 'kilo' } },
                    directory: { kind: 'managed' }, memoryEnabled: false, initialInput: { text },
                    sessionPlacement: { kind: 'machine', target: executionTarget, projectFiles: { kind: 'none' } },
                    configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
                        permissionIntent: { value: caseName === 'no permission named' ? null : permissionMode, updatedAtMs: 1 }, options: {},
                        providerEnvironment: { selection: KILO_TEST_ENVIRONMENT } },
                });
                const executor = createActionExecutor(createCliActionDeps(depsParams));
                const authoring = projectSessionSpawnNewActionAuthoringInputV2(input);
                let terminalFirstInputTag: string | undefined;
                const invoke = () => invokeSignedStart(authoring, (request, relay) => {
                    if (caseName === 'own CLI') terminalFirstInputTag = request.executionAuthorization?.binding.verifiedPresentSessionSpawnCreationTag;
                    expect(request.executionAuthorization?.binding).toMatchObject({ accountId, machineId,
                        installationId: installation.installationId, target: { kind: 'machine', machineId },
                        ...(caseName === 'wrong Pending target' ? { verifiedPresentSessionSpawnCreationTag: firstInputCreationTag } : {}) });
                    if (caseName === 'wrong Pending target' && request.envelope.v === 2) {
                        expect(request.envelope.sessionSpawnFirstInputCreationTag).toBe(firstInputCreationTag);
                    }
                    return executeExternalAction({ actionId: request.actionId, envelope: request.envelope,
                        principal: request.principal, executionAuthorization: request.executionAuthorization,
                        observeSessionBirth: request.observeSessionBirth, currentMachineId: machineId, currentAccountId: accountId,
                        currentServerId: serverIdentityId, currentServerHttpBaseUrl: serverHttpBaseUrl,
                        currentInstallationId: installation.installationId, externalActionMachineRequestPrivateKey: installation.privateKey,
                        verifyExecutionAuthorization: authorization => verifyExternalActionExecutionAuthorizationCurrent({
                            ...authorization, installationId: installation.installationId, privateKey: installation.privateKey, serverHttpBaseUrl,
                        }), resolveTarget: createDaemonExternalActionTargetResolver({ credentials: machineCredentials, serverApiUrl: serverHttpBaseUrl }),
                        prepareRequesterAccountContext: request => prepareInstalledRequesterAccountActionContext({
                            ...request, purpose: request.purpose ?? { kind: 'external_action' },
                            machineId, serverId: serverIdentityId, serverHttpBaseUrl, ownCredentials: machineCredentials,
                            resolveAuthenticatedOwnAccountId: async () => accountId,
                            resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId }),
                            createExecutor: context => createActionExecutor(createCliActionDeps({
                                ...depsParams, token: context.credentials.token, credentials: context.credentials,
                            })),
                        }),
                        executor, machineAdmission: relay.machineAdmission, signal: relay.cancellation?.signal,
                    });
                });
                const attempt = await invoke();
                if (caseName === 'own CLI') {
                    expect(terminalFirstInputTag, 'Home-verified terminal Start purpose').toBe(firstInputCreationTag);
                }
                let execution = attempt;
                if (caseName === 'retry before input') {
                    const initialSessionId = birth.response?.id;
                    expect(initialSessionId).toBeTypeOf('string');
                    if (!attempt.ok) throw new Error(`The first Start was refused: ${attempt.errorCode}`);
                    expect(SessionSpawnNewActionResultV1Schema.parse(attempt.result)).toMatchObject({ type: 'success',
                        sessionId: initialSessionId, initialInput: { status: 'rejected', code: 'session_input_cancelled' } });
                    rejectFirstAdmission = false;
                    execution = await invoke();
                    if (execution.ok) expect(execution.result).toMatchObject({ sessionId: initialSessionId,
                        initialInput: { status: 'accepted' } });
                }
                if (caseName === 'wrong Pending target') expect(checkedPendingTargets).toBe(true);
                if (!execution.ok) {
                    const cause = execution.failureCause;
                    throw new Error(`The signed Start was refused: ${execution.errorCode}${execution.error} ${JSON.stringify(cause ?? null)}`);
                }
                const result = SessionSpawnNewActionResultV1Schema.parse(execution.result);
                expect(result).toMatchObject({ type: 'success', sessionId: birth.response?.id, initialInput: { status: 'accepted' } });
                if (!('type' in result) || result.type !== 'success' || result.initialInput.status !== 'accepted' || !birth.response?.metadata) {
                    throw new Error('Expected the committed Cloud Start metadata and first input');
                }
                expect(readSessionCreationCorrespondence(birth.response.metadata)?.recipe.requestedPermissionMode).toBe(permissionMode);
                expect(birth.response.metadata.permissionMode).toBe(permissionMode);
                expect(birth.response.metadata.runtimeDescriptorV1?.agent.source).toBe('cloud');
                return { session: birth.response, initialInputLocalId: result.initialInput.localId };
            } finally {
                try { await machine.shutdown(); } finally { await runtime.dispose(); }
            }
        });
    };
}

function completedProcess(stdout: string): PluginProcessResult {
    return {
        stdout: new TextEncoder().encode(stdout), stderr: new Uint8Array(),
        stdoutTruncated: false, stderrTruncated: false,
        termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
    };
}

it.each([
    { permissionMode: 'default', sender: 'owner' },
    { permissionMode: 'default', sender: 'owner with sealed Start' },
    { permissionMode: 'default', sender: 'owner with sealed Start retry' },
    { permissionMode: 'default', sender: 'owner with sealed Start from CLI' },
    { permissionMode: 'default', sender: 'owner with sealed Start target controls' },
    { permissionMode: 'default', sender: 'owner naming no permission at Start' },
    { permissionMode: 'default', sender: 'owner with publisher restart' },
    { permissionMode: 'default', sender: 'owner with lost claim acknowledgement' },
    { permissionMode: 'default', sender: 'owner with lost publisher' },
    { permissionMode: 'yolo', sender: 'owner' },
    { permissionMode: 'read-only', sender: 'owner' },
    { permissionMode: 'default', sender: 'shared editor' },
    { permissionMode: 'default', sender: 'owner automation' },
    { permissionMode: 'default', sender: 'narrower ceiling' },
    { permissionMode: 'default', sender: 'owner without persisted Start choice' },
] as const)('dispatches Cloud input for $sender with $permissionMode Session permission', async ({ permissionMode, sender }) => {
    const text = 'Reply with a short acknowledgement.';
    const usesComposedStart = permissionMode !== 'read-only' && sender !== 'owner without persisted Start choice';
    const sealedStart = sender === 'owner with sealed Start from CLI' ? 'terminal' : sender.startsWith('owner with sealed Start');
    const startCase = sender === 'owner with sealed Start retry' ? 'retry before input'
        : sender === 'owner with sealed Start target controls' ? 'wrong Pending target'
        : sender === 'owner with sealed Start from CLI' ? 'own CLI'
        : sender === 'owner naming no permission at Start' ? 'no permission named' : undefined;
    const fixture = await home.createSession(text, {
        ...(sealedStart ? { sealedStart } : {}),
        ...(usesComposedStart ? { start: startCloudSession(permissionMode, text, startCase) } : { metadata: { permissionMode } }),
        enqueueViaAccountHttp: true, pairedTerminal: true,
        enqueueImmediately: sender.startsWith('owner') && sender !== 'owner automation' });
    onTestFinished(() => fixture.close());
    function bindQueue() {
        const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
            mode => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
        registerPermissionModeMessageQueueBinding({ session: fixture.client, queue,
            getCurrentPermissionMode: () => permissionMode, setCurrentPermissionMode() {} });
        return queue;
    }
    let queue = bindQueue();

    const unavailable = createUnavailablePluginServices();
    // Kilo is signed in on the computer itself; no Connected Account is chosen.
    const services = { ...unavailable, connectedAccounts: { ...unavailable.connectedAccounts,
        resolveSelection: async () => ({ credentialSource: 'machineLogin' as const }) } };
    // What the person wrote, without the delivery context Happier puts in front of it.
    const vendorInputs: string[] = [];
    const taskId = 'workspace_b2c0f838-68cf-4e31-b89c-38ad469e8201';
    const messageId = 'msg_000000000001abcdefghijklmn';
    let receipt = { cloudAgentSessionId: taskId, messageId };
    // The vendor CLI is outside the runtime. In particular it never supplies an input authority.
    const exec: ExecService = {
        ...services.exec,
        systemTools: { async resolve() {
            return { executable: { kind: 'systemTool', id: { pluginId: 'happier.agent.kilo', localId: 'kilo-cli' } }, executablePath: '/fixture/kilo' };
        } },
        async spawn(spec) {
            vendorInputs.push(readSessionInputPromptTitleTextV1(new TextDecoder().decode(spec.stdin)));
            const result = completedProcess('');
            return {
                async write() {}, async closeStdin() {}, async dispose() {},
                async wait() { return result; },
                async waitForExit() { return result.termination; },
                onOutput(listener) {
                    listener({ sequence: 1, stream: 'stdout', data: new TextEncoder().encode(
                        `${JSON.stringify(receipt)}\n${JSON.stringify({ streamEventType: 'complete' })}\n`) });
                    return { dispose() {} };
                },
            };
        },
        async run(spec) {
            if (spec.args[2] === 'send') {
                vendorInputs.push(readSessionInputPromptTitleTextV1(new TextDecoder().decode(spec.stdin)));
                receipt = { ...receipt, messageId: `msg_${String(vendorInputs.length).padStart(12, '0')}abcdefghijklmn` };
                return completedProcess(JSON.stringify({ ...receipt, status: 'started' }));
            }
            expect(spec.args[2]).toBe('result');
            return completedProcess(JSON.stringify({ ...receipt, status: 'completed',
                assistant: {
                    messageId: `msg_${String(vendorInputs.length + 10).padStart(12, '0')}abcdefghijklmn`,
                    text: `Acknowledgement ${vendorInputs.length}.`,
                } }));
        },
    };
    const signal = new AbortController().signal;
    const agentId = 'kilo';
    const admittedManifest = ingestPluginManifestV2(PLUGIN_MANIFEST);
    if (!admittedManifest.ok) throw new Error('Expected the shipped Kilo manifest to be admitted');
    const { id: pluginId, version: pluginVersion } = admittedManifest.manifest;
    const definition = admittedManifest.manifest.contributes.agents?.find(agent => agent.id === agentId);
    if (!definition) throw new Error('Expected the published Kilo Agent declaration');
    const runtime = await createKiloAgentRuntime({ plugin: { id: pluginId, version: pluginVersion }, agent: { id: agentId }, signal });
    const { agent, backend } = createExternalContributionFixtures(agentId);
    const refusedAttestations: string[] = [];
    async function open(providerSessionId?: string) {
        const permissionHandler = new ProviderEnforcedPermissionHandler(fixture.client, { logPrefix: '[Kilo Cloud fixture]' });
        const runtimeDescriptorV1 = usesComposedStart && !providerSessionId
            ? fixture.metadata.runtimeDescriptorV1
            : runtime.sessions?.resolveCloudSourceDescriptor?.(providerSessionId
            ? { kind: 'resume', providerSessionId }
            : { kind: 'environment', selection: KILO_TEST_ENVIRONMENT });
        if (!runtimeDescriptorV1) throw new Error('Expected the Cloud target descriptor');
        const binding = buildPluginSessionBindingInput({ credentials: fixture.credentials,
            directory: fixture.metadata.path, permissionMode, resume: providerSessionId });
        const plan = await createNativeAgentRuntimeSessionPlanFixture({
            agent: { ...agent, provenance: 'first_party', source: { kind: 'bundled' }, pluginId,
                richDefinition: { provenance: 'first_party', definition } },
            backend: { ...backend, provenance: 'first_party', source: { kind: 'bundled' }, pluginId },
            lease: { ...createLease(agentId), pluginId, pluginVersion }, createSessionHostServiceOwners, runtime,
            createInvocationServices: async () => ({ ...services, exec }),
            // The runner sends every open to the daemon's strict open attestation.
            attestSessionOpen: async ({ request }) => {
                try { projectAgentRuntimeDaemonSessionOpenAttestationRequestV1(request); } catch (error) {
                    refusedAttestations.push(error instanceof Error ? error.message : String(error));
                }
            },
            sessionInput: { ...binding, bootstrap: { ...binding.bootstrap, runtimeDescriptorV1 } },
        });
        return await plan.config.createSessionRuntime({
            directory: fixture.metadata.path, metadata: { ...fixture.client.getMetadataSnapshot(), runtimeDescriptorV1 }, machineId: fixture.machineId,
            session: fixture.client, transcriptSession: fixture.client, messageBuffer: new MessageBuffer(), mcpServers: {}, permissionHandler,
            getPermissionMode: () => permissionMode, setThinking() {}, memoryRecallGuidanceEnabled: false,
        } as never);
    }
    if (permissionMode === 'read-only') {
        await expect(open()).rejects.toMatchObject({ code: 'cloud_permission_policy_unsupported', retryable: false });
        expect(vendorInputs).toEqual([]);
        return;
    }
    let active = await open();
    expect(refusedAttestations).toEqual([]);
    const outcomes = createSessionProviderInputOutcomeBinding({ getTarget: () => fixture.client });
    const observe = vi.fn(outcomes.observeProviderInputOutcome);
    const projectTranscript = createRuntimeTranscriptProjector();
    const transcriptBridge = createKeyedStreamedTranscriptBridge({ provider: 'kilo', createSessionForStream: () => fixture.client });
    let transcriptProjection = Promise.resolve();
    const bindOutcomes = () => {
        const unbindInput = bindSessionProviderInputOutcome({ runtime: active.operations,
            observe, wakePendingMaterialization: () => fixture.client.wakePendingMaterialization() });
        const unbindTranscript = active.operations.subscribeRuntimeEvents(event => {
            transcriptProjection = projectTranscript({ session: fixture.client, provider: 'kilo', event,
                runtimeMessageDeltaBridge: transcriptBridge, priorProjection: transcriptProjection }).then(() => undefined);
            void transcriptProjection.catch(() => undefined);
        });
        // Home retires an accepted message once the runner publishes the Turn it started.
        const lifecycle = createSessionTurnLifecycle({ session: fixture.client, agentId });
        const unbindTurns = active.operations.subscribeRuntimeEvents(event => lifecycle.observeRuntimeEvent(event));
        return () => {
            unbindInput();
            unbindTranscript();
            unbindTurns();
            lifecycle.dispose();
        };
    };
    let unbindOutcomes = bindOutcomes();
    onTestFinished(async () => {
        unbindOutcomes();
        try {
            await transcriptProjection;
        } finally {
            transcriptBridge.clear();
            await active.operations.resetOrDisposeRuntime('runtime_recovery');
        }
    });

    async function runAdmittedInput(localId: string, retained = false) {
        const queueBeforeClaim = fixture.client.getPendingQueueState();
        const phases: string[] = [];
        const packetStart = fixture.packets.length;
        const materialized = await fixture.client.materializeNextPendingMessageSafely({
            onDiagnosticPhase: phase => phases.push(phase),
        });
        if (materialized.type !== 'materialized') {
            const row = (await fixture.readPending()).find(pending => pending.localId === localId);
            const packets = fixture.packets.slice(packetStart).map(({ event, request, response }) => {
                const details = response && typeof response === 'object' ? response : {};
                return { event, ok: 'ok' in details ? details.ok : undefined,
                    error: 'error' in details ? details.error : undefined,
                    didMaterialize: 'didMaterialize' in details ? details.didMaterialize : undefined,
                    deferredReason: 'deferredReason' in details ? details.deferredReason : undefined,
                    status: 'status' in details ? details.status : undefined,
                    pendingCount: 'pendingCount' in details ? details.pendingCount : undefined,
                    foregroundState: request && typeof request === 'object' && 'foregroundState' in request
                        ? request.foregroundState : undefined };
            });
            throw new Error(JSON.stringify({ result: materialized.type, phases, queueBeforeClaim,
                queueAfterClaim: fixture.client.getPendingQueueState(), packets,
                row: row && { status: row.status, deliveryState: row.deliveryState,
                    deliveryBlockedReason: row.deliveryBlockedReason, providerAction: row.providerAction,
                    targetExecutionRunId: row.targetExecutionRunId } }));
        }
        expect(materialized.localId).toBe(localId);
        const abort = new AbortController();
        const onPromptFailure = vi.fn((_error: unknown) => { abort.abort(); });
        let observation: Promise<void> | undefined;
        const unbindRetained = retained ? active.operations.subscribeRuntimeEvents(event => {
            if (event.kind !== 'turn-start') return;
            // A retained Kilo task supplies its completion on transcript demand. Yield
            // until the retained vendor Send has returned its acceptance to the host.
            observation = new Promise<void>(resolve => setImmediate(resolve)).then(async () => {
                await expect(active.nativeRuntime?.observeCloudTranscript?.()).resolves.toMatchObject({ status: 'observed' });
            });
            void observation.catch(() => abort.abort());
        }) : undefined;
        try {
            await runPermissionModePromptLoop({
                providerName: 'Kilo Cloud', agentMessageType: 'kilo', explicitPermissionMode: undefined,
                session: fixture.client, messageQueue: queue,
                permissionHandler: new ProviderEnforcedPermissionHandler(fixture.client, { logPrefix: '[Kilo Cloud fixture]' }),
                runtime: active.operations,
                createOverrideSynchronizer: isStarted => createRuntimeOverrideSynchronizers({
                    agentTargetKey: 'backend:kilo', session: fixture.client, isStarted,
                    runtime: createRuntimeOverrideTarget({ runtime: active.operations,
                        transitionModelSelection: async () => { throw new Error('No model change is authored by this fixture'); },
                    }),
                }),
                messageBuffer: new MessageBuffer(), shouldExit: () => abort.signal.aborted,
                getAbortSignal: () => abort.signal, keepAlive() {}, setThinking() {}, sendReady() { abort.abort(); },
                currentPermissionModeUpdatedAt: 0, getCurrentPermissionMode: () => permissionMode,
                setCurrentPermissionMode() {}, setCurrentPermissionModeUpdatedAt() {}, formatPromptErrorMessage: String,
                registerProviderAcceptedEffect: outcomes.registerProviderAcceptedEffect, onPromptFailure,
            });
            await observation;
            // A refusal the Agent reported itself stands on the message; the loop doesn't report it a second time.
            const refused = observe.mock.calls.some(([outcome]) => outcome.type === 'input-rejected'
                && 'localId' in outcome && outcome.localId === localId);
            const failure = onPromptFailure.mock.calls.at(0)?.[0] ?? (refused ? new Error('refused') : undefined);
            // Home must retire an accepted message, or the next turn would deliver it again.
            if (failure === undefined) await vi.waitFor(async () => {
                expect((await fixture.readPending()).filter(row => row.localId === localId)
                    .map(({ deliveryState, deliveryBlockedReason }) => ({ deliveryState, deliveryBlockedReason }))).toEqual([]);
            }, { timeout: 60_000 });
            return failure;
        } finally {
            unbindRetained?.();
        }
    }

    async function sendAdmittedInput(localId: string, ceiling: typeof permissionMode | 'read-only' = permissionMode) {
        await expect(fixture.client.materializeNextPendingMessageSafely()).resolves.toMatchObject({ type: 'materialized', localId });
        const queued = await queue.waitForMessagesAndGetAsString(AbortSignal.timeout(60_000));
        if (!queued) throw new Error('The receiver did not materialize the admitted input');
        expect(queued.mode.causalPermissionAuthority?.admittedPermissionCeiling).toBe(ceiling);
        const { message } = queued;
        await active.operations.sendTurnPrompt(message.text, {
            turnId: localId, localId: message.localId, userMessageSeq: message.userMessageSeq,
            causalPermissionAuthority: message.causalPermissionAuthority,
        });
    }

    async function expectPersistedReply(replyNumber: number) {
        await transcriptProjection;
        await vi.waitFor(async () => {
            const agentMessages = (await fixture.readTranscript()).filter(row => row.messageRole === 'agent');
            expect(agentMessages.map(row => JSON.stringify(fixture.openTranscriptContent(row.content))).join('\n'))
                .toContain(`Acknowledgement ${replyNumber}.`);
        }, { timeout: 60_000 });
    }

    if (sender === 'owner with publisher restart') {
        await expect(fixture.client.materializeNextPendingMessageSafely()).resolves.toMatchObject({
            type: 'materialized', localId: fixture.localId,
        });
        expect(await fixture.readPending()).toEqual([expect.objectContaining({ localId: fixture.localId, deliveryState: 'delivering' })]);
        expect(vendorInputs).toEqual([]);

        unbindOutcomes();
        await active.operations.resetOrDisposeRuntime('runtime_recovery');
        await fixture.restartPublisher({ retireBeforeDispatch: true });
        queue = bindQueue();
        active = await open();
        unbindOutcomes = bindOutcomes();

        expect(await runAdmittedInput(fixture.localId)).toBeUndefined();
        await expectPersistedReply(1);
        expect(vendorInputs).toEqual([text]);
        expect((await fixture.readTranscript()).filter(row => row.localId === fixture.localId)).toHaveLength(1);
        return;
    }

    if (sender === 'owner with lost claim acknowledgement' || sender === 'owner with lost publisher') {
        // Home holds the exact claim, but this client has seen neither its receipt nor its input.
        await expect(fixture.materializeWithoutLocalDelivery()).resolves.toMatchObject({
            localId: fixture.localId,
            message: { inputAdmissionReceipt: { verifiedPresentUser: true, sessionRelationship: 'owner' } },
        });
        if (sender === 'owner with lost publisher') {
            unbindOutcomes();
            await active.operations.resetOrDisposeRuntime('runtime_recovery');
            await fixture.restartPublisher({ retireBeforeDispatch: false });
            queue = bindQueue();
            active = await open();
            unbindOutcomes = bindOutcomes();

            await expect(fixture.client.materializeNextPendingMessageSafely()).resolves.toMatchObject({ type: 'no_pending' });
            expect(await fixture.readPending()).toEqual([expect.objectContaining({ localId: fixture.localId,
                deliveryState: 'blocked', deliveryBlockedReason: 'delivery_outcome_uncertain' })]);
            expect(vendorInputs).toEqual([]);
            return;
        }
        expect(await runAdmittedInput(fixture.localId)).toBeUndefined();
        expect(fixture.packets).toContainEqual(expect.objectContaining({ response: expect.objectContaining({
            didWrite: false, message: expect.objectContaining({ localId: fixture.localId,
                inputAdmissionReceipt: expect.objectContaining({ verifiedPresentUser: true, sessionRelationship: 'owner' }) }),
        }) }));
        await expectPersistedReply(1);
        expect(vendorInputs).toEqual([text]);
        return;
    }

    if (sender === 'owner without persisted Start choice') {
        expect(await runAdmittedInput(fixture.localId)).toBeInstanceOf(Error);
        const outcome = observe.mock.calls.at(-1)?.[0];
        expect(outcome).toMatchObject({ type: 'input-rejected', localId: fixture.localId,
            diagnostic: expect.objectContaining({ code: 'cloud_permission_policy_unsupported' }) });
        expect(vendorInputs).toEqual([]);
        return;
    }

    if (sealedStart) {
        expect(await runAdmittedInput(fixture.localId)).toBeUndefined();
        expect(fixture.packets).toContainEqual(expect.objectContaining({ response: expect.objectContaining({
            message: expect.objectContaining({ localId: fixture.localId, inputAdmissionReceipt: expect.objectContaining({
                issuer: 'authenticatedMachine', actorAccountId: fixture.accountId,
                verifiedPresentUser: true, sessionRelationship: 'owner',
            }) }),
        }) }));
        expect(vendorInputs).toEqual([text]);
        await expectPersistedReply(1);
        return;
    }

    if (sender !== 'owner') {
        expect(await runAdmittedInput(fixture.localId)).toBeUndefined();
        await expectPersistedReply(1);
        const narrower = sender === 'narrower ceiling';
        const localId = narrower ? await fixture.enqueueOwnerInput(text, 'read-only')
            : sender === 'owner automation' ? await fixture.enqueueOwnerAutomationInput(text)
            : await fixture.enqueueSharedInput(text);
        if (sender === 'shared editor') {
            expect(await runAdmittedInput(localId)).toBeInstanceOf(Error);
            expect(fixture.packets).toContainEqual(expect.objectContaining({ response: expect.objectContaining({
                message: expect.objectContaining({ localId, inputAdmissionReceipt: expect.objectContaining({
                    verifiedPresentUser: true, sessionRelationship: 'sharedEditor',
                }) }),
            }) }));
        } else {
            await expect(sendAdmittedInput(localId, narrower ? 'read-only' : permissionMode))
                .rejects.toThrow();
        }
        expect(observe).toHaveBeenCalledWith(expect.objectContaining({ type: 'input-rejected', localId,
            diagnostic: expect.objectContaining({ code: 'cloud_permission_policy_unsupported' }) }));
        expect(vendorInputs).toEqual([text]);
        return;
    }

    expect(await runAdmittedInput(fixture.localId)).toBeUndefined();
    expect(vendorInputs).toEqual([text]);
    await expectPersistedReply(1);

    const retainedProviderSessionId = active.operations.readSessionIdentity().sessionId;
    expect(retainedProviderSessionId).toBe(taskId);
    if (!retainedProviderSessionId) throw new Error('The opened Cloud Session did not publish its provider identity');
    unbindOutcomes();
    await active.operations.resetOrDisposeRuntime('runtime_recovery');
    await fixture.restartPublisher({ retireBeforeDispatch: true });
    queue = bindQueue();
    active = await open(retainedProviderSessionId);
    unbindOutcomes = bindOutcomes();
    await expectPersistedReply(1);
    const reopened = 'Acknowledge after reopening.';
    expect(await runAdmittedInput(await fixture.enqueueOwnerInput(reopened), true)).toBeUndefined();
    await expectPersistedReply(2);
    expect(vendorInputs).toEqual([text, reopened]);

    if (permissionMode === 'default') {
        const automationId = await fixture.enqueueOwnerAutomationInput('An automation should not reach the Cloud task.');
        expect(await runAdmittedInput(automationId, true)).toBeInstanceOf(Error);
        expect(observe).toHaveBeenCalledWith(expect.objectContaining({ type: 'input-rejected', localId: automationId,
            diagnostic: expect.objectContaining({ code: 'cloud_permission_policy_unsupported' }) }));
        expect(vendorInputs).toEqual([text, reopened]);
    }
});
