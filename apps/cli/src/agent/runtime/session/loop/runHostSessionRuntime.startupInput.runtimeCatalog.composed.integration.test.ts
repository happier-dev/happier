import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';
import { SESSION_MESSAGE_MOVED_TO_NEW_SESSION_REASON_V1 } from '@happier-dev/protocol/sessions/messages/sessionMessageDeliveryResolutionV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';

import { ApiClient } from '@/api/api';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';
import { createDeferred } from '@/testkit/async/deferred';
import { createNativeAgentRuntimeSessionPlan } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { createExternalContributionFixtures, createLease, createSessionHostServiceOwners } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { runHostSessionRuntime } from './runHostSessionRuntime';

let home: Awaited<ReturnType<typeof createProtectedFirstInputHomeHarness>>;
beforeAll(async () => { home = await createProtectedFirstInputHomeHarness(); }, 120_000);
afterAll(async () => { await home?.close(); });
afterEach(() => { resetActiveAccountSettingsSnapshotForTests(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([
    { attached: false, blank: false },
    { attached: true, blank: false },
    { attached: false, blank: true },
    { attached: true, blank: true },
    // The person has to change something first, so the message is refused for that reason.
    { attached: true, blank: false, code: 'agent_tool_list_unsupported' },
    { attached: true, blank: false, code: 'provider_endpoint_unreachable', observeFreshOpen: true },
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
    const providerSessionId = 'missing-opencode-session';
    const providerRequests: string[] = [];
    const pendingAtRefusal: Awaited<ReturnType<typeof fixture.readPending>> = [];
    if (openCode === 'already-pending') await fixture.enqueueFirstInput();
    const plan = await createNativeAgentRuntimeSessionPlan({
        ...createExternalContributionFixtures(agentId), lease: createLease(agentId), createSessionHostServiceOwners,
        sessionInput: buildPluginSessionBindingInput({ credentials, directory: fixture.metadata.path,
            ...(openCode ? { resume: providerSessionId } : {}) }),
        ...(openCode || observeFreshOpen ? { attestSessionOpen: async ({ phase }) => {
            if (phase === 'refused') pendingAtRefusal.push(...await fixture.readPending());
        } } : {}),
        runtime: { sessions: { open: async (request, context) => {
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
