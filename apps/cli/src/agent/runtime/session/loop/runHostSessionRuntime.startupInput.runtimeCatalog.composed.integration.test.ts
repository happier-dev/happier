import axios from 'axios';
import { afterAll, afterEach, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';
import { createModelIntentMetadataCasCandidate } from '@happier-dev/agents/session/state/metadataWriters';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { ProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { teamCredentialRefusalCodeV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { withSessionMessageModelSelectionV1 } from '@happier-dev/protocol/providers/model-selection';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { SESSION_MESSAGE_MOVED_TO_NEW_SESSION_REASON_V1 } from '@happier-dev/protocol/sessions/messages/sessionMessageDeliveryResolutionV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT, SessionRuntimeActivitySnapshotAckSchema } from '@happier-dev/protocol/sessions/runtime/activity/transport';
import { PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';

import { ApiClient } from '@/api/api';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';
import { createDeferred } from '@/testkit/async/deferred';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { createNativeAgentRuntimeSessionPlan } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { createExternalContributionFixtures, createLease, createSessionHostServiceOwners } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { prepareSessionRunnerRestartAdmission } from '@/agent/runtime/session/input/sessionProviderInputAdmissionRpc';
import type { SessionModelTransitionProviderTargetAuthorizer } from '@/providers/sessions/authorizeSessionModelTransitionTarget';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { providerBrokerApplicationFailureBody } from '@/providers/broker/providerBrokerApplicationFailure';
import { SessionTeamCredentialLaunchUnavailableError } from '@/session/services/sessionTeamCredentialLaunchError';
import { runHostSessionRuntime } from './runHostSessionRuntime';

let home: Awaited<ReturnType<typeof createProtectedFirstInputHomeHarness>>;
beforeAll(async () => { home = await createProtectedFirstInputHomeHarness(); }, 120_000);
afterAll(async () => { await home?.close(); });
afterEach(() => { resetActiveAccountSettingsSnapshotForTests(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const sharedReconnect = CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired;

it.each([
    { attached: false, blank: false },
    { attached: true, blank: false },
    { attached: false, blank: true },
    { attached: true, blank: true },
    // The person has to change something first, so the message is refused for that reason.
    { attached: true, blank: false, code: 'agent_tool_list_unsupported' },
    { attached: true, blank: false, code: sharedReconnect },
    { attached: true, blank: false, code: 'provider_endpoint_unreachable', observeFreshOpen: 'retry' },
    { attached: true, blank: false, code: 'provider_endpoint_unreachable', observeFreshOpen: 'dismiss' },
    { attached: true, blank: false, code: 'codex_continuation_unreachable', openCode: 'first-send' },
    { attached: true, blank: false, code: 'codex_continuation_unreachable', openCode: 'already-pending' },
])('preserves custody after native-open failure (attached=$attached, blank=$blank, code=$code, openCode=$openCode, observeFreshOpen=$observeFreshOpen)', async ({ attached, blank, code = 'agent_startup_rpc_rejected', openCode, observeFreshOpen }) => {
    const text = 'Retain the original first request\nincluding SECOND LINE';
    const fixture = await home.createSession(text, { enqueueImmediately: false, metadata: {
        mcpSelectionV1: { v: 1, managedServersEnabled: false, forceIncludeServerIds: [], forceExcludeServerIds: [] },
    } });
    const credentials = { token: fixture.token, encryption: null };
    const failureTranscriptMessage = expect.objectContaining({ content: expect.objectContaining({ t: 'plain',
        v: expect.objectContaining({ meta: expect.objectContaining({ runtimeIssueCode: code }) }) }) });
    const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {},
        scopeKey: resolveAccountSettingsScopeKey(credentials), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
        promptLibraryCatalog: { status: 'ready' as const, rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ revision: 1,
            record: emptyPromptLibraryRecordV1(key) })), tombstones: [], diagnostics: [] } };
    setActiveAccountSettingsSnapshot(snapshot);
    const openEntered = createDeferred<void>();
    const rejectOpen = createDeferred<void>();
    const failure = Object.assign(new Error('The native Agent could not start'), { diagnostic: {
        code, severity: 'error', message: 'The native Agent could not start',
    } });
    const agentId = 'acme-startup-original';
    const backendTarget = { kind: 'backend', backendId: agentId } as const;
    const model = { agentTargetKey: `backend:${agentId}`, modelId: 'shared-model' } as const;
    const modelSelection = { v: 1, updatedAt: 1, ref: { ...model, providerConnectionId: null } } as const;
    const binding = { v: 1, slot: { kind: 'provider_model' }, teamId: 'lender-team', resourceId: 'borrowed-model-resource',
        expectedResourceRevision: 7, deliveryMode: 'brokered', providerModelSelection: model } as const;
    const shared = code === sharedReconnect;
    const providerSessionId = 'missing-opencode-session';
    const providerRequests: string[] = [];
    const pendingAtRefusal: Awaited<ReturnType<typeof fixture.readPending>> = [];
    if (openCode === 'already-pending') await fixture.enqueueFirstInput();
    const plan = await createNativeAgentRuntimeSessionPlan({
        ...createExternalContributionFixtures(agentId), lease: createLease(agentId), createSessionHostServiceOwners,
        sessionInput: buildPluginSessionBindingInput({ credentials, directory: fixture.metadata.path,
            ...(openCode ? { resume: providerSessionId } : {}),
            ...(shared ? { backendTarget, modelSelection, teamCredentialBindings: [binding] } : {}) }),
        ...(shared ? { prepareTeamCredentialProviderBinding: async ({ resourceId }) => {
            // Supply the runner's trusted daemon API refusal. The runtime and Home own the startup and Pending writes.
            expect(resourceId).toBe(binding.resourceId);
            openEntered.resolve();
            await rejectOpen.promise;
            const refusal = new SessionTeamCredentialLaunchUnavailableError(sharedReconnect, 'binding');
            throw Object.assign(refusal, createProviderErrorV1(sharedReconnect, { connectionId: resourceId }), {
                details: { ...refusal.details, ...providerBrokerApplicationFailureBody({ ok: false, reasonCode: sharedReconnect }, resourceId) },
            });
        } } : {}),
        ...(openCode || observeFreshOpen ? { attestSessionOpen: async ({ phase }) => {
            if (phase === 'refused') pendingAtRefusal.push(...await fixture.readPending());
        } } : {}),
        runtime: { sessions: { open: async (request, context) => {
            if (shared) throw new Error('The model refused before native open');
            if (!openCode) {
                openEntered.resolve();
                await rejectOpen.promise;
                throw failure;
            }
            const [{ createOpenCodeServerRuntimeAssembly }, { createContextFixture }] = await Promise.all([
                import('../../../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly'),
                import('../../../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly.managedServices.testkit'),
            ]);
            const ctx = createContextFixture({ managedServerBaseUrl: 'http://127.0.0.1:49213',
                managedServerRequest: async input => {
                    const path = input.pathAndQuery.split('?')[0];
                    providerRequests.push(path);
                    if (path === `/session/${providerSessionId}`) {
                        openEntered.resolve();
                        await rejectOpen.promise;
                        return { ok: false, status: 404, statusText: 'Not Found', headers: { 'content-type': 'application/json' },
                            body: new Response(JSON.stringify({ name: 'NotFoundError',
                                data: { message: `Session not found: ${providerSessionId}` } })).body };
                    }
                    return { ok: true, status: 200, headers: { 'content-type': 'application/json' },
                        body: new Response(JSON.stringify(path === '/agent' ? [{ name: 'build', mode: 'primary' }] : {})).body };
                } });
            return (await createOpenCodeServerRuntimeAssembly({ ctx, directory: request.cwd, happierSessionId: request.sessionId,
                request, endpoint: { mode: 'managed-spawn' }, modes: context.session.services.modes,
                models: context.session.services.models })).runtime;
        } } },
    });
    const api = await ApiClient.create(credentials);
    let stop: (() => Promise<void>) | undefined;
    const running = runHostSessionRuntime({ credentials, directory: fixture.metadata.path,
        startedBy: 'daemon', existingSessionId: fixture.sessionId,
        ...(shared ? { backendTarget, modelSelection } : {}),
        accountSettingsContext: { ...snapshot, whenRefreshed: null } }, {
        ...plan.config, flavor: 'qwen', policyAgentId: 'qwen', backendDisplayName: 'Test Agent',
        providerName: 'Test Agent', uiLogPrefix: '[startup first input]', waitingForCommandLabel: 'Test Agent', agentMessageType: 'qwen',
        runtimeActivityApplicability: 'not_applicable', processLifecycleOwnership: 'caller',
        machineMetadata: { host: 'test', platform: process.platform, happyCliVersion: 'test', homeDir: fixture.metadata.path,
            happyHomeDir: fixture.metadata.path, happyLibDir: fixture.metadata.path },
        loadTerminalDisplay: async () => () => null, shouldRenderTerminalDisplay: () => false,
        formatPromptErrorMessage: String, onRuntimeStopReady: value => { stop = value; },
    }, {
        initializeBackendApiContextFn: async () => ({ api, machineId: fixture.machineId }),
        initializeBackendRunSessionFn: async () => ({ session: fixture.client, reconnectionHandle: null,
            reportedSessionId: fixture.sessionId, attachedToExistingSession: attached }),
    });
    let finished = false;
    let runtimeError: unknown;
    const outcome = running.then(() => { finished = true; return null; }, error => { finished = true; runtimeError = error; return error; });
    try {
        await Promise.race([openEntered.promise, outcome.then(error => { throw error ?? new Error('Host ended before native open'); })]);
        // A failed runner serves input already in Home custody. An empty queue
        // lets it retire, so enqueue before releasing the native open boundary.
        if (!blank && openCode !== 'already-pending') await fixture.enqueueFirstInput();
        rejectOpen.resolve();
        if (openCode) {
            expect(await outcome).toMatchObject({ code });
            expect(pendingAtRefusal).toMatchObject([{ localId: fixture.localId, deliveryState: 'blocked',
                deliveryBlockedReason: 'provider_rejected_before_acceptance' }]);
            expect(providerRequests.filter(path => path.startsWith(`/session/${providerSessionId}`))).toEqual([`/session/${providerSessionId}`]);
            expect(await fixture.withdrawFirstInput(SESSION_MESSAGE_MOVED_TO_NEW_SESSION_REASON_V1)).toMatchObject({ ok: true, outcome: 'removed' });
            expect(await fixture.readPending()).toEqual([]);
            expect(await fixture.readTranscript()).toEqual(expect.arrayContaining([
                expect.objectContaining({ localId: fixture.localId,
                    deliveryResolution: { notDelivered: { reason: SESSION_MESSAGE_MOVED_TO_NEW_SESSION_REASON_V1 } } }),
            ]));
            return;
        }
        if (shared) {
            expect(await outcome).toMatchObject({ code: sharedReconnect });
            const pending = await fixture.readPending();
            expect(pending).toMatchObject([{ localId: fixture.localId, deliveryState: 'blocked',
                deliveryBlockedReason: 'provider_rejected_before_acceptance',
                deliveryFailure: { code: teamCredentialRefusalCodeV1(sharedReconnect) },
            }]);
            expect(pending[0]?.deliveryFailure).not.toHaveProperty('teamCredential');
            expect(JSON.stringify(pending[0]?.deliveryFailure)).not.toContain(binding.resourceId);
            return;
        }
        expect(await outcome).toMatchObject({ diagnostic: { code, severity: 'error' } });
        if (observeFreshOpen) {
            expect(pendingAtRefusal).toMatchObject([{ localId: fixture.localId, deliveryState: 'blocked',
                deliveryBlockedReason: 'provider_unavailable_before_acceptance',
                content: { t: 'plain', v: { content: { type: 'text', text } } } }]);
        }
        if (blank) {
            const transcript = await fixture.readTranscript();
            expect(transcript).toEqual(expect.arrayContaining([failureTranscriptMessage]));
            expect(transcript).not.toEqual(expect.arrayContaining([expect.objectContaining({ messageRole: 'user' })]));
            expect(await fixture.readPending()).toEqual([]);
            return;
        }
        await vi.waitFor(async () => {
            const transcript = await fixture.readTranscript();
            const inputIndex = transcript.findIndex(row => row.localId === fixture.localId);
            const diagnostic = JSON.stringify({ finished, error: runtimeError instanceof Error ? runtimeError.message : runtimeError,
                pending: (await fixture.readPending()).map(row => ({ localId: row.localId, deliveryState: row.deliveryState,
                    deliveryBlockedReason: row.deliveryBlockedReason })), events: fixture.packets.slice(-5).map(packet => packet.event) });
            expect(inputIndex, diagnostic).toBeGreaterThanOrEqual(0);
            expect(transcript[inputIndex]).toMatchObject({ localId: fixture.localId, messageRole: 'user',
                content: { t: 'plain', v: { content: { type: 'text', text } } } });
            expect(transcript.slice(0, inputIndex)).not.toEqual(expect.arrayContaining([failureTranscriptMessage]));
            expect(transcript.slice(inputIndex + 1), diagnostic).toEqual(expect.arrayContaining([failureTranscriptMessage]));
            expect(await fixture.readPending()).toMatchObject([{ localId: fixture.localId, deliveryState: 'blocked',
                deliveryBlockedReason: code === 'agent_tool_list_unsupported' ? 'provider_rejected_before_acceptance' : 'provider_unavailable_before_acceptance',
                content: { t: 'plain', v: { content: { type: 'text', text } } } }]);
        }, { timeout: 10_000 });
        if (observeFreshOpen) {
            const second = await fixture.enqueueOwnerInput('B');
            const third = await fixture.enqueueOwnerInput('C');
            await fixture.restartPublisher({ retireBeforeDispatch: true });
            expect(await fixture.client.materializeNextPendingMessageSafely()).toMatchObject({ type: 'no_pending' });
            expect((await fixture.readPending()).find(row => row.localId === fixture.localId))
                .toMatchObject({ deliveryState: 'blocked', deliveryFailure: { code } });
            const dispatched: string[] = [];
            const replacement = await startAnsweringRunner(fixture, { onInput: ids => dispatched.push(...ids) });
            try {
                await Promise.race([
                    replacement.opened,
                    replacement.outcome.then(error => { throw error ?? new Error('Replacement exited before opening'); }),
                ]);
                expect(dispatched).toEqual([]);
                if (observeFreshOpen === 'dismiss') {
                    // A definite refusal uses the existing Remove action.
                    expect(await fixture.withdrawFirstInput()).toMatchObject({ ok: true, outcome: 'removed' });
                } else await fixture.retryFirstInput();
                const expected = observeFreshOpen === 'dismiss' ? [second, third] : [fixture.localId, second, third];
                await vi.waitFor(async () => {
                    expect(dispatched).toEqual(expected);
                    expect(await fixture.readPending()).toEqual([]);
                }, { timeout: 5000 });
            } finally {
                await replacement.stop();
                await replacement.outcome;
            }
            return;
        }
        await fixture.retryFirstInput();
        expect(await fixture.readPending()).toMatchObject([{ localId: fixture.localId, status: 'queued',
            requestedAction: { v: 1, kind: 'enqueue' }, deliveryState: null, deliveryBlockedReason: null,
            content: { t: 'plain', v: { content: { type: 'text', text } } } }]);
    } finally {
        rejectOpen.resolve();
        if (!finished) await stop?.();
        await outcome;
        await fixture.close();
    }
});

it('delivers the first Pending input on the newer native choice in order after the managed gateway startup is replaced', async () => {
    const agentId = 'acme-gateway-while-starting';
    const agentTargetKey = `backend:${agentId}`;
    const purpose = { consumer: { pluginId: 'example.accounts', localId: 'gateway' }, purpose: 'inference' };
    const gateway = { v: 2, updatedAt: 1, ref: {
        source: 'connected_account', agentTargetKey, modelId: 'gateway-model', endpointTemplateId: 'responses', purpose,
    } } as const;
    const native = { v: 1, updatedAt: 2, ref: { agentTargetKey, providerConnectionId: null, modelId: 'chat-model' } } as const;
    const fixture = await home.createSession('unused', { enqueueImmediately: false, metadata: {
        modelSelectionIntentV2: gateway,
        mcpSelectionV1: { v: 1, managedServersEnabled: false, forceIncludeServerIds: [], forceExcludeServerIds: [] },
    } });
    const first = await fixture.enqueueOwnerInput('first', undefined, withSessionMessageModelSelectionV1({}, gateway));
    const credentials = { token: fixture.token, encryption: null };
    const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {},
        scopeKey: resolveAccountSettingsScopeKey(credentials), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
        promptLibraryCatalog: { status: 'ready' as const, rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ revision: 1,
            record: emptyPromptLibraryRecordV1(key) })), tombstones: [], diagnostics: [] } };
    setActiveAccountSettingsSnapshot(snapshot);
    const pluginRuntime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
        contributes: createResolvedContributionRegistry({}),
        pluginIds: [],
        scopedActionRuntime: { credentials: null, actionsSettingsProvider: createActionSettingsProvider() },
    } });
    onTestFinished(() => pluginRuntime.dispose());
    const materialization = { v: 1, kind: 'spawnEnv' } as const;
    const binding = {
        source: { kind: 'connected_account', purpose,
            account: { service: { pluginId: 'example.accounts', localId: 'gateway-key' }, accountId: 'gateway-profile' } },
        model: { id: gateway.ref.modelId, name: 'Gateway model' }, materialization,
        upstream: { protocol: 'openai-responses', normalizedUrl: 'http://127.0.0.1:8000/v1', credential: 'apiKey' },
    } as const;
    const dispatched: Array<{ inputId: string; modelId: string }> = [];
    const openModels: string[] = [];
    let stop: (() => Promise<void>) | undefined;
    let running: Promise<unknown> | undefined;
    const plannedRestart: { release: Awaited<ReturnType<typeof prepareSessionRunnerRestartAdmission>> } = { release: null };
    const refresh = vi.fn<NonNullable<SessionModelTransitionProviderTargetAuthorizer['refresh']>>(async (_selection, signal) => {
        if (!signal) throw new Error('Expected the Provider refresh lifetime');
        plannedRestart.release = await prepareSessionRunnerRestartAdmission({
            expectedPid: process.pid,
            signal,
            callRpc: (request, requestSignal) => fixture.client.rpcHandlerManager.invokeLocal(
                SESSION_RPC_METHODS.SESSION_PROVIDER_INPUT_ADMISSION, request, { signal: requestSignal },
            ),
        });
        expect(plannedRestart.release).not.toBeNull();
        // Substitute delivery of the process signal. The daemon acknowledges
        // after sending it, before the retiring process necessarily observes it.
        return 'accepted';
    });
    const daemonModelTransitionAuthorizer: SessionModelTransitionProviderTargetAuthorizer = Object.assign(
        async () => { throw new Error('Expected the existing managed Provider restart path'); }, { refresh },
    );
    const run = async (choice: typeof gateway | typeof native) => {
        const plan = await createNativeAgentRuntimeSessionPlan({
            ...createExternalContributionFixtures(agentId), lease: createLease(agentId), createSessionHostServiceOwners,
            sessionInput: buildPluginSessionBindingInput({ credentials, directory: fixture.metadata.path, startedBy: 'daemon',
                backendTarget: { kind: 'backend', backendId: agentId }, existingSessionId: fixture.sessionId, modelSelection: choice }),
            prepareManagedProviderBinding: async () => ({
                handoff: { v: 1, materialization, providerBinding: binding, selection: gateway.ref },
                environmentOverlay: [], additionalRedactionValues: [],
                transformAgentChildLaunchEnvironment: environment => environment, cleanup: () => undefined,
            }),
            runtime: { sessions: { async open(request) {
                const model = request.configuration.model.value;
                if (!model) throw new Error('Expected an admitted model');
                openModels.push(model);
                let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
                let sequence = 0;
                const emit = (event: Record<string, unknown>) => listener?.({
                    sessionId: request.sessionId, sequence: ++sequence, emittedAtMs: sequence, ...event,
                } as AgentSessionRuntimeEvent);
                return {
                    async send(input) {
                        if (input.delivery.kind !== 'newTurn') throw new Error('Expected a new native turn');
                        dispatched.push(...input.inputIds.map(inputId => ({ inputId, modelId: model })));
                        const { turnId } = input.delivery;
                        emit({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
                        emit({ kind: 'turn-start', turnId, startedBy: 'host' });
                        queueMicrotask(() => emit({ kind: 'turn-complete', turnId }));
                        return { status: 'admitted' };
                    },
                    watch(value) { listener = value; return { dispose() { listener = undefined; } }; },
                    dispose() {},
                };
            } } },
        });
        return await runHostSessionRuntime({ credentials, directory: fixture.metadata.path,
            startedBy: 'daemon', backendTarget: { kind: 'backend', backendId: agentId },
            existingSessionId: fixture.sessionId, modelSelection: choice,
            accountSettingsContext: { ...snapshot, whenRefreshed: null } }, {
            ...plan.config, pluginRuntimeRegistryLease: pluginRuntime.lease,
            runtimeActivityApplicability: 'not_applicable', processLifecycleOwnership: 'caller',
            machineMetadata: { host: 'test', platform: process.platform, happyCliVersion: 'test', homeDir: fixture.metadata.path,
                happyHomeDir: fixture.metadata.path, happyLibDir: fixture.metadata.path },
            loadTerminalDisplay: async () => () => null, shouldRenderTerminalDisplay: () => false,
            onRuntimeStopReady: value => { stop = value; },
        }, {
            initializeBackendApiContextFn: async () => ({ api: await ApiClient.create(credentials), machineId: fixture.machineId }),
            initializeBackendRunSessionFn: async () => {
                if (choice === gateway) {
                    // The initial launch input already holds the Gateway admission. The owner picks native while it starts.
                    const chooseNative = createModelIntentMetadataCasCandidate({ selection: native.ref, nowMs: () => native.updatedAt });
                    await fixture.client.updateMetadataAsCurrentPublisher(chooseNative.update);
                    expect(chooseNative.readState()).toMatchObject({ accepted: true, updatedAt: native.updatedAt });
                }
                return { session: fixture.client, reconnectionHandle: null,
                    reportedSessionId: fixture.sessionId, attachedToExistingSession: true };
            },
            daemonModelTransitionAuthorizer,
        });
    };
    try {
        running = run(gateway).catch(error => error);
        await Promise.race([
            running.then(error => { if (error) throw error; }),
            vi.waitFor(() => {
                expect(refresh).toHaveBeenCalledExactlyOnceWith({
                    selection: native.ref,
                }, expect.any(AbortSignal));
            }, { timeout: 5000 }),
        ]);
        expect(await running).toBeUndefined();
        expect(refresh).toHaveBeenCalledExactlyOnceWith({
            selection: native.ref,
        }, expect.any(AbortSignal));
        expect(await fixture.readPending()).toMatchObject([{ localId: first, status: 'queued', deliveryState: null }]);
        expect(dispatched).toEqual([]);

        await plannedRestart.release?.();
        await fixture.restartPublisher({ retireBeforeDispatch: true });
        const second = await fixture.enqueueOwnerInput('second', undefined, withSessionMessageModelSelectionV1({}, native));
        const third = await fixture.enqueueOwnerInput('third', undefined, withSessionMessageModelSelectionV1({}, native));
        stop = undefined;
        const delivered = run(native);
        running = delivered.catch(error => error);
        await Promise.race([
            delivered.then(() => { throw new Error('Replacement runner exited before delivering Pending'); }),
            vi.waitFor(async () => {
                expect(dispatched).toEqual([first, second, third].map(inputId => ({ inputId, modelId: native.ref.modelId })));
                expect(await fixture.readPending()).toEqual([]);
                const transcript = await fixture.readTranscript();
                expect(transcript.filter(row => row.messageRole === 'user').map(row => row.localId)).toEqual([first, second, third]);
            }, { timeout: 5000 }),
        ]);
        expect(openModels).toEqual([gateway.ref.modelId, native.ref.modelId]);
    } finally {
        await stop?.();
        await running;
        await plannedRestart.release?.();
        await fixture.close();
    }
}, 30_000);

const agentId = 'acme-startup-detail';
const answer = 'Answered once';
const modelSelection = { v: 2, updatedAt: 1, ref: {
    source: 'native', agentTargetKey: `backend:${agentId}`, modelId: 'native',
} } as const;

/** A Session with a Role asks its Agent to take the Role's file access, so that Agent has to offer it. */
function createAnsweringAgent(agentId: string, takesRole: boolean): ReturnType<typeof createExternalContributionFixtures> {
    const contributions = createExternalContributionFixtures(agentId);
    if (takesRole) Object.assign(contributions.agent.richDefinition.definition.capabilities.sessions, { configuration: true, workspaceWrites: 'deny' });
    return contributions;
}

async function startAnsweringRunner(
    fixture: Awaited<ReturnType<typeof home.createSession>>,
    { onInput, onOpen, beforeStart, readsCatalogs = false, startedBy = 'daemon' }: { onInput: (ids: readonly string[]) => void; onOpen?: () => void;
        beforeStart?: () => void;
        /** The Account's Prompt library is still to be read from the Home, as in a Session that just started. */
        readsCatalogs?: boolean; startedBy?: 'daemon' | 'terminal' },
) {
    const opened = createDeferred<void>();
    let stop: (() => Promise<void>) | undefined;
    const credentials = { token: fixture.token, encryption: null };
    const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {},
        scopeKey: resolveAccountSettingsScopeKey(credentials), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
        ...(readsCatalogs ? {} : { promptLibraryCatalog: { status: 'ready' as const, rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ revision: 1,
            record: emptyPromptLibraryRecordV1(key) })), tombstones: [], diagnostics: [] } }) };
    setActiveAccountSettingsSnapshot(snapshot);
    const pluginRuntime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
        contributes: createResolvedContributionRegistry({}), pluginIds: [],
        scopedActionRuntime: { credentials: null, actionsSettingsProvider: createActionSettingsProvider() },
    } });
    onTestFinished(() => pluginRuntime.dispose());
    const plan = await createNativeAgentRuntimeSessionPlan({
        ...createAnsweringAgent(agentId, readsCatalogs), lease: createLease(agentId), createSessionHostServiceOwners,
        sessionInput: buildPluginSessionBindingInput({ credentials, directory: fixture.metadata.path, startedBy,
            backendTarget: { kind: 'backend', backendId: agentId }, existingSessionId: fixture.sessionId, modelSelection }),
        runtime: { sessions: { async open(request, context) {
            const models = context.session.services.models.bind({
                read: () => ({ currentModelId: 'native', models: [{ id: 'native', name: 'Native' }] }),
                subscribe: () => ({ dispose() {} }),
            });
            let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
            let sequence = 0;
            const emit = (event: Record<string, unknown>) => listener?.({
                sessionId: request.sessionId, sequence: ++sequence, emittedAtMs: sequence, ...event,
            } as AgentSessionRuntimeEvent);
            onOpen?.();
            opened.resolve();
            return {
                async send(message) {
                    if (message.delivery.kind !== 'newTurn') throw new Error('Expected the first native turn');
                    onInput(message.inputIds);
                    const { turnId } = message.delivery;
                    emit({ kind: 'input-accepted', inputIds: message.inputIds, delivery: message.delivery });
                    emit({ kind: 'turn-start', turnId, startedBy: 'host' });
                    emit({ kind: 'transcript-message-committed', turnId, messageId: turnId, role: 'assistant', text: answer });
                    queueMicrotask(() => emit({ kind: 'turn-complete', turnId }));
                    return { status: 'admitted' };
                },
                ...(readsCatalogs ? { updateConfiguration: async () => ({ status: 'applied' as const, changed: ['workspaceWrites' as const] }) } : {}),
                watch(value) { listener = value; return { dispose() { listener = undefined; } }; },
                dispose() { models.dispose(); },
            };
        } } },
    });
    beforeStart?.();
    const delivered = runHostSessionRuntime({ credentials, directory: fixture.metadata.path,
        startedBy, backendTarget: { kind: 'backend', backendId: agentId }, existingSessionId: fixture.sessionId, modelSelection,
        accountSettingsContext: { ...snapshot, whenRefreshed: null } }, {
        ...plan.config, pluginRuntimeRegistryLease: pluginRuntime.lease, runtimeActivityApplicability: 'not_applicable', processLifecycleOwnership: 'caller',
        machineMetadata: { host: 'test', platform: process.platform, happyCliVersion: 'test', homeDir: fixture.metadata.path,
            happyHomeDir: fixture.metadata.path, happyLibDir: fixture.metadata.path },
        loadTerminalDisplay: async () => () => null, shouldRenderTerminalDisplay: () => false,
        formatPromptErrorMessage: String, onRuntimeStopReady: value => { stop = value; },
    }, {
        initializeBackendApiContextFn: async () => ({ api: await ApiClient.create(credentials), machineId: fixture.machineId }),
        initializeBackendRunSessionFn: async () => ({ session: fixture.client, reconnectionHandle: null,
            reportedSessionId: fixture.sessionId, attachedToExistingSession: true }),
    });
    const outcome = delivered.then(() => null, (error: unknown) => error);
    return { opened: opened.promise, delivered, outcome, stop: () => stop?.() };
}

it.each([
    { count: 1, allowance: 1 },
    { count: 1, allowance: 0 },
    { count: 20, allowance: 20 },
])('delivers one first input for each of $count starts with a Home allowance of $allowance', async ({ count, allowance }) => {
    const input = 'Answer this once';
    const fixtures: Array<Awaited<ReturnType<typeof home.createSession>>> = [];
    for (let index = 0; index < count; index++) {
        const fixture = await home.createSession(input, { enqueueImmediately: false, samePlainHome: fixtures[0],
            ...(count === 20 ? { detailRateLimit: { max: allowance, window: '1 second' } } : {}), metadata: {
            modelSelectionIntentV2: modelSelection,
            mcpSelectionV1: { v: 1, managedServersEnabled: false, forceIncludeServerIds: [], forceExcludeServerIds: [] },
        } });
        fixtures.push(fixture);
    }
    const sessions = new Map(fixtures.map(fixture => [`/v2/sessions/${fixture.sessionId}`, {
        reads: [] as Array<{ purpose: unknown; at: number; callers: string[] }>,
        observedBeforeAnswer: 0,
        retryPurpose: undefined as unknown,
        refusalAt: undefined as number | undefined,
        lastRefusedAt: new Map<unknown, number>(),
    }]));
    const get = vi.mocked(axios.get);
    const priorGet = get.getMockImplementation()!;
    const retryAfterMs = 100;
    const limited: Array<{ at: number; retryAfter: string; purpose: unknown; sincePriorRefusalMs?: number }> = [];
    const started = performance.now();
    let answered = 0;
    get.mockImplementation(async (url, config) => {
        const state = sessions.get(new URL(String(url)).pathname);
        if (!state) return priorGet(url, config);
        const purpose = config?.headers?.['X-Happier-Request-Purpose'];
        const at = performance.now();
        state.reads.push({ purpose, at, callers: count === 1 ? (new Error().stack ?? '').split('\n')
            .filter(frame => /sessionClient\.ts|snapshotSync\.ts|runHostSessionRuntime\.ts|lifecycle\.ts/.test(frame)) : [] });
        if (count === 1 && purpose === 'session-detail:metadata-wait-catchup') {
            if (state.refusalAt === undefined) {
                if (state.reads.filter(read => read.purpose === purpose).length === 1 && allowance === 0) {
                    state.refusalAt = at;
                    state.retryPurpose = purpose;
                    return { status: 429, data: { error: 'rate_limited' }, headers: { 'retry-after': String(retryAfterMs / 1000) } };
                }
            } else {
                expect(at - state.refusalAt).toBeGreaterThanOrEqual(retryAfterMs - 5);
            }
        }
        const response = await priorGet(url, config);
        if (response.status === 429) {
            const prior = state.lastRefusedAt.get(purpose);
            limited.push({ at: Math.round(at - started), retryAfter: String(response.headers['retry-after']), purpose,
                ...(prior === undefined ? {} : { sincePriorRefusalMs: Math.round(at - prior) }) });
            state.lastRefusedAt.set(purpose, at);
        } else state.lastRefusedAt.delete(purpose);
        return response;
    });

    const run = async (fixture: typeof fixtures[number]) => {
        const state = sessions.get(`/v2/sessions/${fixture.sessionId}`)!;
        const dispatched: string[] = [];
        const localId = await fixture.enqueueOwnerInput(input, undefined, withSessionMessageModelSelectionV1({}, modelSelection));
        const runner = await startAnsweringRunner(fixture, { onInput: ids => {
            dispatched.push(...ids);
            state.observedBeforeAnswer = state.reads.length;
        } });
        const delivered = runner.delivered;
        try {
            await Promise.race([
                delivered.then(() => { throw new Error('Session host ended before answering'); }),
                vi.waitFor(async () => {
                    const transcript = await fixture.readTranscript();
                    expect(transcript.filter(row => row.messageRole === 'user').map(row => row.localId)).toEqual([localId]);
                    expect(transcript.filter(row => row.messageRole === 'agent').map(row => row.content)).toEqual([
                        expect.objectContaining({ t: 'plain', v: expect.objectContaining({ content: expect.objectContaining({
                            type: 'acp', data: { type: 'message', message: answer },
                        }) }) }),
                    ]);
                    expect(dispatched).toEqual([localId]);
                    expect(await fixture.readPending()).toEqual([]);
                }, { timeout: count === 1 ? 8000 : 35_000 }),
            ]);
            answered++;
        } finally {
            await runner.stop();
            await runner.outcome;
        }
    };
    try {
        const results = await Promise.allSettled(fixtures.map(run));
        for (const result of results) if (result.status === 'rejected') throw result.reason;
        const refused = [...sessions.values()].filter(state => state.refusalAt !== undefined);
        if (count === 20) expect(limited.length).toBeGreaterThan(0);
        else expect(refused).toHaveLength(count - allowance);
        for (const state of refused) {
            const retry = state.reads.find(read => read.purpose === state.retryPurpose && read.at > state.refusalAt!);
            expect(retry).toBeDefined();
            expect(retry!.at - state.refusalAt!).toBeGreaterThanOrEqual(retryAfterMs - 5);
        }
    } finally {
        if (count === 20) console.info('Home account limiter result', JSON.stringify({
            answered, refusals: limited.length, elapsedMs: Math.round(performance.now() - started), limited,
        }));
        if (count === 1) {
            const state = sessions.values().next().value!;
            console.info('Session detail reads through first answer', JSON.stringify({
                count, allowance, ...state, reads: state.reads.slice(0, state.observedBeforeAnswer || undefined),
            }));
        }
        for (const fixture of fixtures.reverse()) await fixture.close();
    }
}, 90_000);

it('stops the startup detail wait before Home permits the next read', async () => {
    const fixture = await home.createSession('Keep this input', { metadata: { modelSelectionIntentV2: modelSelection } });
    const refused = createDeferred<void>();
    const get = vi.mocked(axios.get);
    const priorGet = get.getMockImplementation()!;
    get.mockImplementation(async (url, config) => {
        if (new URL(String(url)).pathname === `/v2/sessions/${fixture.sessionId}`
            && config?.headers?.['X-Happier-Request-Purpose'] === 'session-detail:startup-drain') {
            refused.resolve();
            return { status: 429, data: { error: 'rate_limited' }, headers: { 'retry-after': '5' } };
        }
        return priorGet(url, config);
    });
    const runner = await startAnsweringRunner(fixture, { onInput: () => { throw new Error('Stopped input reached the Agent'); } });
    try {
        await Promise.race([refused.promise, runner.outcome.then(error => { throw error ?? new Error('Startup ended before the refusal'); })]);
        await runner.stop();
        expect(await runner.outcome).toBeNull();
        expect(await fixture.readPending()).toMatchObject([{ localId: fixture.localId, deliveryState: null }]);
    } finally {
        get.mockImplementation(priorGet);
        await fixture.close();
        await runner.outcome;
    }
}, 4000);

it('re-registers the same runner and drains missed Pending after its own reconnect', async () => {
    const fixture = await home.createSession('unused', { enqueueImmediately: false, metadata: { modelSelectionIntentV2: modelSelection,
        mcpSelectionV1: { v: 1, managedServersEnabled: false, forceIncludeServerIds: [], forceExcludeServerIds: [] } } });
    const messageMeta = withSessionMessageModelSelectionV1({}, modelSelection);
    const first = await fixture.enqueueOwnerInput('First turn', undefined, messageMeta);
    const dispatched: string[] = [];
    let opens = 0;
    const runner = await startAnsweringRunner(fixture, { onOpen: () => { opens += 1; }, onInput: ids => dispatched.push(...ids) });
    try {
        await vi.waitFor(async () => {
            expect(dispatched).toEqual([first]);
            expect(await fixture.readPending()).toEqual([]);
            expect((await fixture.readTranscript()).some(row => row.messageRole === 'agent')).toBe(true);
        }, { timeout: 8_000 });
        const { localId: missed, replies: reconnect } = await fixture.reconnectPublisherWithMissedInput('Arrived without a push', messageMeta);
        await vi.waitFor(async () => {
            expect(fixture.client.homeReadConnection.read().phase).toBe('online');
            const publication = reconnect.findIndex(packet => packet.event === SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT
                && ['applied', 'unchanged'].includes(SessionRuntimeActivitySnapshotAckSchema.parse(packet.response).status));
            const claim = reconnect.findIndex((packet, index) => index > publication && packet.event === 'pending-materialize-next');
            expect(publication, JSON.stringify(reconnect.map(({ event, response }) => ({ event, response })))).toBeGreaterThanOrEqual(0);
            expect(claim).toBeGreaterThan(publication);
            expect(dispatched).toEqual([first, missed]);
            expect(await fixture.readPending()).toEqual([]);
            expect(opens).toBe(1);
        }, { timeout: 10_000 });
    } finally {
        await runner.stop();
        await fixture.close();
        await runner.outcome;
    }
}, 30_000);

/** How a Home that is away answers: not at all, with the page shown while it restarts, or not after it took the write. */
type HomeAway = 'cut' | 'restarting' | 'reply lost';

/** Every Home read and write over HTTP fails while the Home is away. */
function interruptHome(cutAt: string | null, kind: HomeAway, awayMs = 300) {
    const steps: string[] = [];
    const cuts: string[] = [];
    /** The new metadata of each write the Home took, without the versions it expected. */
    const saved: string[] = [];
    let metadataWrites = 0;
    let watching = false;
    let back: number | undefined;
    const pass = <T>(method: string, url: unknown, config: unknown, run: () => T) => {
        if (!watching) return run();
        const { pathname } = new URL(String(url));
        const purpose = config && typeof config === 'object' ? Reflect.get(Reflect.get(config, 'headers') ?? {}, 'X-Happier-Request-Purpose') : undefined;
        // Every metadata write uses the same path, so each has its number.
        if (method === 'PATCH') metadataWrites += 1;
        const step = `${method} ${pathname.replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27,}|c[a-z0-9]{20,}/g, ':id')}${purpose ? ` ${purpose}` : ''}${method === 'PATCH' ? ` #${metadataWrites}` : ''}`;
        steps.push(step);
        if (step === cutAt) back ??= performance.now() + awayMs;
        if (back === undefined || performance.now() >= back) return run();
        cuts.push(step);
        if (kind === 'reply lost' && step === cutAt) return Promise.resolve(run()).then(() => { throw new axios.AxiosError('read ECONNRESET', 'ECONNRESET'); });
        if (kind !== 'restarting') throw new axios.AxiosError('read ECONNRESET', 'ECONNRESET');
        const answer = { status: 503, statusText: '', data: 'The Home is restarting', config: { headers: new axios.AxiosHeaders() },
            headers: new axios.AxiosHeaders({ 'content-type': 'text/plain', 'x-happier-retry-reason': 'server_restarting' }) };
        const accepts = config && typeof config === 'object' ? Reflect.get(config, 'validateStatus') : undefined;
        if (typeof accepts === 'function' && accepts(503)) return answer;
        throw new axios.AxiosError('Request failed with status code 503', 'ERR_BAD_RESPONSE', answer.config, undefined, answer);
    };
    const get = vi.mocked(axios.get);
    const post = vi.mocked(axios.post);
    const patch = vi.mocked(axios.patch);
    const [priorGet, priorPost, priorPatch] = [get.getMockImplementation()!, post.getMockImplementation()!, patch.getMockImplementation()!];
    get.mockImplementation(async (url, config) => pass('GET', url, config, () => priorGet(url, config)));
    post.mockImplementation(async (url, body, config) => pass('POST', url, config, () => priorPost(url, body, config)));
    patch.mockImplementation(async (url, body, config) => pass('PATCH', url, config, async () => {
        const answer = await priorPatch(url, body, config) as { status: number };
        if (answer.status === 200 && watching) {
            const { sharedMetadata, ownerMetadata, agentState } = body as Record<'sharedMetadata' | 'ownerMetadata' | 'agentState', { ciphertext?: unknown } | undefined>;
            saved.push(JSON.stringify([sharedMetadata?.ciphertext, ownerMetadata, agentState?.ciphertext]));
        }
        return answer;
    }));
    return { steps, cuts, saved, start: () => { watching = true; }, end: () => { watching = false; },
        restore: () => { get.mockImplementation(priorGet); post.mockImplementation(priorPost); patch.mockImplementation(priorPatch); } };
}

const ownProfile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'own-profile', name: 'Own profile', extraEnvironmentVariables: [],
    defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {}, createdAt: 1, updatedAt: 1 });

/** The Account rows a start with a Profile and a Role asks its Home for. */
function serveAccountCatalogs() {
    const transfer = { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, phase: 'active', sourceSettingsVersion: 1,
        migratedLogicalRevision: 1, inventory: [{ kind: 'account_row', id: ownProfile.id, revision: 1 }] } } };
    const catalogs = new Map<string, unknown>([
        ['/v1/account/entity-rows/prompt-library', { status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
            content: { t: 'plain', v: emptyPromptLibraryRecordV1(key, 1) } })) }],
        ['/v1/account/entity-rows/profiles', { status: 'listed', rows: [{ id: ownProfile.id, revision: 1, content: { t: 'plain', v: ProfileRecordV1Schema.parse({
            v: 1, id: ownProfile.id, enabled: true, promptStack: [], secretBindings: {}, definition: { kind: 'inline', profile: ownProfile } }) } }],
            nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 1, transferControl: transfer }],
    ]);
    const get = vi.mocked(axios.get);
    const priorGet = get.getMockImplementation()!;
    get.mockImplementation(async (url, config) => {
        const { pathname } = new URL(String(url));
        const data = pathname === '/v1/artifacts' ? artifactListResponse(String(url), []) : catalogs.get(pathname);
        return data === undefined ? priorGet(url, config) : { status: 200, data };
    });
    return () => { get.mockImplementation(priorGet); };
}

async function startWithHomeAwayAt(step: string | null, kind: HomeAway = 'cut', { readsCatalogs }: Readonly<{ readsCatalogs: boolean }>) {
    const fixture = await home.createSession('unused', { enqueueImmediately: false, metadata: { modelSelectionIntentV2: modelSelection,
        // A Profile and a Role that isn't inherited need the Account's Profiles, prompt library and Artifacts.
        ...(readsCatalogs ? { profileId: 'own-profile', work: { sessionRolesV1: { roleId: 'builder', overrides: {}, sessionRoles: {}, notes: '' } } } : {}),
        mcpSelectionV1: { v: 1, managedServersEnabled: readsCatalogs, forceIncludeServerIds: [], forceExcludeServerIds: [] } } });
    const localId = await fixture.enqueueOwnerInput('Answer this once', undefined, withSessionMessageModelSelectionV1({}, modelSelection));
    const stopServing = serveAccountCatalogs();
    const away = interruptHome(step, kind);
    const dispatched: string[] = [];
    let opens = 0;
    const runner = await startAnsweringRunner(fixture, { readsCatalogs, beforeStart: away.start, onOpen: () => { opens += 1; },
        onInput: ids => { away.end(); dispatched.push(...ids); } });
    let answered;
    try {
        const failure = await Promise.race([
            runner.outcome.then(error => error ?? new Error('Session host ended before answering')),
            vi.waitFor(async () => {
                expect(dispatched).toEqual([localId]);
                expect(await fixture.readPending()).toEqual([]);
                // The first message's own preparation tries again after 5 to 60 s, so one miss needs more than the first pause.
            }, { timeout: 45_000 }).then(() => null, (error: unknown) => error),
        ]);
        answered = { steps: away.steps, cuts: away.cuts, saved: away.saved, opens, dispatched: dispatched.length, failure: failure instanceof Error ? failure.message : failure };
    } finally {
        away.restore();
        stopServing();
    }
    // A start that failed must not hide its reason behind a runner that doesn't end.
    const ended = await Promise.race([
        (async () => { await runner.stop(); await runner.outcome; await fixture.close(); return true; })(),
        new Promise<false>(resolve => { setTimeout(resolve, 5_000, false); }),
    ]);
    return { ...answered, ended };
}

it.each(['cut', 'restarting'] as const)('gives the Agent its first input once when the Home goes away (%s) at any read of the start', async kind => {
    const uncut = await startWithHomeAwayAt(null, kind, { readsCatalogs: true });
    expect(uncut).toMatchObject({ opens: 1, dispatched: 1, failure: null, ended: true });
    const steps = [...new Set(uncut.steps)].filter(step => !step.startsWith('PATCH '));
    const results: Record<string, unknown> = {};
    for (const step of steps) {
        const { opens, dispatched, failure, ended, cuts } = await startWithHomeAwayAt(step, kind, { readsCatalogs: true });
        results[step] = cuts.length === 0 ? 'not cut' : { opens, dispatched, failure, ended };
    }
    console.info('Home reads of a start', kind, JSON.stringify(results, null, 1));
    expect(results).toEqual(Object.fromEntries(steps.map(step => [step, { opens: 1, dispatched: 1, failure: null, ended: true }])));
}, 600_000);

it.each(['cut', 'restarting', 'reply lost'] as const)('gives the Agent its first input once when the Home goes away (%s) at any write of the start', async kind => {
    const uncut = await startWithHomeAwayAt(null, kind, { readsCatalogs: false });
    expect(uncut).toMatchObject({ opens: 1, dispatched: 1, failure: null, ended: true });
    const steps = [...new Set(uncut.steps)].filter(step => step.startsWith('PATCH '));
    expect(steps.length).toBeGreaterThan(0);
    const results: Record<string, unknown> = {};
    for (const step of steps) {
        const { opens, dispatched, failure, ended, cuts, saved } = await startWithHomeAwayAt(step, kind, { readsCatalogs: false });
        results[step] = cuts.length === 0 ? 'not cut' : { opens, dispatched, failure, ended, savedTwice: saved.filter((metadata, index) => index > 0 && metadata === saved[index - 1]).length };
    }
    console.info('Home writes of a start', kind, JSON.stringify(results, null, 1));
    expect(results).toEqual(Object.fromEntries(steps.map(step => [step, { opens: 1, dispatched: 1, failure: null, ended: true, savedTwice: 0 }])));
}, 600_000);
