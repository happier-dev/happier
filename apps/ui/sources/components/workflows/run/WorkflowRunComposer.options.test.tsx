// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { HappierInputField, type HappierInputPickerPort } from '@happier-dev/plugin-ui/presentation';
import type { WorkflowActionLeafV1, WorkflowInputDefinition } from '@happier-dev/protocol/workflows/workflowV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import {
    bindExternalActionExecutionAuthorizationHttpPathV1,
    ExternalActionExecutionAuthorizationRequestV1Schema,
    ExternalActionRequestEnvelopeSchema,
} from '@happier-dev/protocol/actions/externalActionApi';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { renderScreen, findAllHostTestInstances, pressTestInstanceAsync } from '@/dev/testkit/render/renderScreen';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture, createPlainSessionByIdResponseFixture, createPlainSessionCurrentProjectionRecordFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';
import { createExternalActionAccountHttpBoundary, type ExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createPluginArtifactTransferBoundary, pluginArtifactTransferDaemonState } from '@/dev/testkit/harness/pluginArtifactTransferBoundary';
import { readWorkflowActionFieldRequests } from '../presentation/workflowActionFieldRequests';
import type { WorkflowActionSpec } from '../presentation/workflowActionCatalog';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';

const rpc = vi.hoisted(() => ({ machine: vi.fn(), action: vi.fn(),
    failure: vi.fn<() => { errorCode: string; error: string } | null>(), actionSignals: [] as Array<AbortSignal | null | undefined> }));
const navigation = vi.hoisted(() => ({ push: vi.fn() }));
const nativeBoundary = vi.hoisted(() => ({ context: undefined as RenderContext | undefined }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: navigation.push } }).module);
// Radix supplies the DOM portal primitives; modal custody and native plugin mounting stay real.
vi.mock('@/utils/web/radixCjs', async () => {
    return (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock();
});
vi.mock('@/utils/web/reactDomCjs', async () => (await import('@/dev/testkit/mocks/reactDomCjs')).createReactDomCjsRendererMock());
// The platform executable-loader boundary supplies the real public author module.
// Projection admission, the modal, native mount and Host API settlement remain real.
vi.mock('@/components/plugins/reactNative/resolveDefaultReactNativeLoaderBackend', () => {
    const backend = { backendId: 'commonJs', available: true,
        loadInstalledBundle: async () => (context: RenderContext) => {
            nativeBoundary.context = context;
            return renderPublicPicker(context);
        } };
    return { resolveDefaultReactNativeLoaderBackend: () => backend };
});
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key: string) => key }));
// The native Markdown package's unpublished web entry is unavailable on this host; this test never renders Markdown.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => [] }));

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
// Leave scoped RPC, Account admission and codecs real; replace Socket.IO's remote ACK only.
installDisconnectedServerSocketBoundary((socket) => {
    vi.mocked(socket.connect).mockImplementation(() => {
        socket.connected = true;
        for (const listener of socket.listeners('connect')) listener();
        return socket;
    });
    vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, payload) => {
        if (event !== 'rpc-call') throw new Error(`Unexpected workflow socket event: ${event}`);
        // Manager URI and auth are Socket.IO's external transport configuration.
        const carrier = socket as unknown as { io: { uri: string }; auth: { token?: string } };
        expect(new URL(carrier.io.uri).origin).toBe('https://inputs.example');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        expect(carrier.auth.token).toBe((await TokenStorage.getCredentialsForServerUrl('https://inputs.example'))?.token);
        // Socket.IO has a generic payload; immediately narrow to its published wire request.
        const request = payload as SocketRpcRequestPayload;
        return { ok: true, result: await rpc.machine(request) };
    });
    vi.spyOn(socket, 'emit').mockImplementation(() => {
        // Non-ACK presence/subscription packets also stop at this network boundary.
        return socket;
    });
    vi.spyOn(socket, 'disconnect').mockImplementation(() => {
        socket.connected = false;
        for (const listener of socket.listeners('disconnect')) listener('io client disconnect');
        return socket;
    });
});
// Compile the real native owner and public author at collection, not while an interaction is pending.
const { renderSurface: renderPublicPicker } = await import('../../../../../../packages/plugin-sdk/examples/public-authoring/ui/reviewPanelPortable');
const { PluginSurfaceHost } = await import('@/components/plugins/surfaces/PluginSurfaceHost');
const { storage } = await import('@/sync/domains/state/storage');
const { WorkflowRunComposer, WorkflowRunInputs } = await import('./WorkflowRunComposer');
const { AgentInput } = await import('@/components/sessions/agentInput');
const { useInputFieldOptions } = await import('@/components/sessions/actions/useInputFieldOptions');

const inputs: readonly WorkflowInputDefinition[] = [
    { name: 'channels', valueType: 'json', required: true, optionsSourceId: 'notifications.channels.available' },
    { name: 'channel', valueType: 'string', required: true, optionsSourceId: 'notifications.channels.available' },
];
const reply = { actionId: null, fieldPath: null, optionsSourceId: 'notifications.channels.available',
    options: [{ value: 'push', label: 'Phone' }] };

// The compact choice field names its reading and opens its rows in place.
type RenderedScreen = Awaited<ReturnType<typeof renderScreen>>;
const choiceTriggers = (screen: RenderedScreen) => screen.findAllByType('Pressable')
    .filter(node => (node.props.accessibilityRole ?? node.props.role) === 'button' && /^[^:]+: /.test(String(node.props.accessibilityLabel ?? '')));
const choiceRowLabels = (screen: RenderedScreen) => screen.findAllByType('Pressable')
    .filter(node => ['checkbox', 'radio'].includes(node.props.accessibilityRole ?? node.props.role))
    .map(node => String(node.props.accessibilityLabel));

function publishMachine(serverId: string, machine: ReturnType<typeof createMachineFixture>): void {
    const row = createPlainMachineRowFixture({ id: machine.id, accountId: 'account-a', machine });
    harness.answer(serverId, `GET /v1/machines/${machine.id}`, { body: { machine: row } });
    harness.answer(serverId, 'GET /v1/machines', { body: [row] });
}

/** Presses the picker control and lets the host's asynchronous settlement land. */
async function choose(control: Parameters<typeof pressTestInstanceAsync>[0]): Promise<void> {
    await pressTestInstanceAsync(control, 'picker');
    const { act } = await import('react-test-renderer');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

describe('Workflow inputs through real Action option resolution', () => {
    beforeEach(async () => {
        onTestFinished(installBrowserStorageLockBoundary());
        await loadSyncSingletonForTests();
        await harness.reset(); rpc.machine.mockReset(); rpc.action.mockReset(); rpc.failure.mockReset(); rpc.actionSignals.length = 0;
        // Account connection disposal restores its credential spy. Reinstall the
        // enclosing Home boundaries so the next case still has its own credentials.
        installHomeGovernanceBoundaries(harness);
        nativeBoundary.context = undefined;
        const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
        clearDaemonMergedProjectionCacheForTests();
    });
    afterEach(async () => { await standardCleanup(); });

    async function connectHome(
        machine?: ReturnType<typeof createMachineFixture>,
        homeResponse?: (target: URL, init: RequestInit | undefined, machine: ExternalActionAccountHttpBoundary['machine']) => Promise<Response | null>,
    ) {
        const homeFixtureId = await harness.addHome({ name: 'Input Home', serverUrl: 'https://inputs.example', serverIdentityId: 'srv_inputs', accountId: 'account-a', currentAccount: true });
        const actions = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://inputs.example', serverIdentityId: 'srv_inputs',
            accountId: 'account-a', machineId: 'input-relay', actionId: 'action.options.resolve', tokenEpoch: 0,
            execute: (input) => rpc.action(input), failure: () => rpc.failure() ?? null });
        // The Action boundary also serves Machine reads; keep its authoritative
        // wire row aligned with the daemon declaration used by the native picker.
        if (machine) Object.assign(actions.machine, createPlainMachineRowFixture({ id: machine.id, accountId: 'account-a', machine }));
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://inputs.example', accountId: 'account-a',
            serverIdentityId: 'srv_inputs',
            credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) },
            request: async (url, init) => {
                const target = new URL(String(url));
                const response = await homeResponse?.(target, init, actions.machine);
                if (response) return response;
                if (target.pathname === '/v1/actions/action.options.resolve') rpc.actionSignals.push(init?.signal);
                return await actions.handle(target, init) ?? harness.request(url, init);
            } });
        onTestFinished(() => connection.dispose());
        await waitForHomeGovernance(() => expect(storage.getState().endpointStatus).toBe('online'));
        return { serverId: connection.serverId, homeFixtureId };
    }

    it.each([false, true])('reads the pull request Session choices from its Home (checkout Session present: %s)', async present => {
        const { getBuiltinWorkflowCatalogV1 } = await import('@happier-dev/protocol/workflows/builtins/catalog');
        const { projectWorkflowRunInputFields } = await import('@/sync/domains/workflows/workflowAuthoring');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const machine = createMachineFixture({ id: 'input-relay', storageMode: 'plain', activeAt: Date.now() });
        const { serverId, homeFixtureId } = await connectHome(machine);
        const features = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, filteredListing: { enabled: true } } },
            capabilities: { serverIdentity: { serverIdentityId: 'srv_inputs' } } });
        harness.answer(homeFixtureId, '/v1/features', { body: features });
        harness.answer(homeFixtureId, '/v1/features/authenticated', { body: features });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        if (present) {
            publishMachine(homeFixtureId, machine);
            const { sync } = await import('@/sync/sync');
            await sync.refreshMachines();
        }
        const session = createSessionFixture({ id: 'checkout-session', serverId, encryptionMode: 'plain',
            metadataLayoutVersion: 1, metadataVersion: 2, seq: 2, ownerMetadataView: { machineId: machine.id, path: '/checkout', host: 'laptop' } });
        harness.answer(homeFixtureId, '/v2/sessions/query', { body: { sessions: present ? [{
            ...createPlainSessionCurrentProjectionRecordFixture({ id: session.id }), viewer: createSessionOwnerViewerFixture(session),
        }] : [], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false } });
        harness.answer(homeFixtureId, `/v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
        const workflow = 'builtin:review-pull-request';
        const definition = getBuiltinWorkflowCatalogV1().find(entry => entry.id === workflow)!.definition;
        const values = {};
        const fields = projectWorkflowRunInputFields({ definition, inputs: definition.inputs.filter(input => input.name === 'session'), values });
        const change = vi.fn();
        const screen = await renderScreen(<WorkflowRunInputs fields={fields} values={values} rawTextValues={{}}
            onChangeText={() => {}} onChangeValue={change} pending={false} machineId={null} serverId={serverId}
            prefix="pull-request" optionsConsumer={{ kind: 'workflow', workflow }} />);
        await waitForHomeGovernance(() => {
            if (present) expect(screen.root.findByType(HappierInputField).props.options).toEqual([
                expect.objectContaining({ value: expect.objectContaining({ sessionId: session.id }) }),
            ]);
            else expect(screen.getTextContent()).toContain('workflows.examples.noSessions');
        });
        if (present) {
            const trigger = choiceTriggers(screen)[0];
            expect(trigger).toBeDefined();
            await pressTestInstanceAsync(trigger!, 'Session field');
            const checkout = screen.findAllByType('Pressable').find(node => (node.props.accessibilityRole ?? node.props.role) === 'radio');
            expect(checkout).toBeDefined();
            await pressTestInstanceAsync(checkout!, 'checkout Session');
            expect(change).toHaveBeenCalledWith('session', { serverId: 'srv_inputs', sessionId: session.id });
            const { resolveWorkspaceTargetForSession } = await import('@/sync/domains/session/resolveWorkspaceTargetForSession');
            expect(resolveWorkspaceTargetForSession({ serverId, sessionId: session.id })).toBeNull();
            const { WorkflowBuiltinEditorHostScreen } = await import('../screens/WorkflowCatalogEditorHostScreen');
            const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
            const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
            const { ModalProvider } = await import('@/modal');
            const { act } = await import('react-test-renderer');
            const catalog = await renderScreen(<></>);
            try {
                await catalog.update(<InjectedAuthProvider credentials={{ token: createAccountTokenForTests('account-a', { currentAccount: true }) }}>
                    <ModalProvider><AppPaneProvider>
                        <WorkflowBuiltinEditorHostScreen workflow={workflow} intent="run" />
                    </AppPaneProvider></ModalProvider>
                </InjectedAuthProvider>);
                const picked = change.mock.calls[0]?.[1];
                await act(async () => catalog.root.findByType(WorkflowRunComposer).props.onChangeValues({
                    pullRequest: 'https://github.com/example/repository/pull/17', session: picked,
                }));
                await vi.waitFor(() => {
                    expect(catalog.root.findByType(WorkflowRunComposer).props).toMatchObject({
                        machineId: machine.id, directory: '/checkout', startDisabled: false,
                    });
                    expect(catalog.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false);
                });
            } finally {
                await catalog.unmount();
            }
        }
        await screen.unmount();
    });

    it('starts the Morning Digest from the ordinary Run card with two Sessions', async () => {
        const { getWorkflowStarterExamplesV1 } = await import('@happier-dev/protocol/workflows/builtins/catalog');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { serverId, homeFixtureId } = await connectHome();
        const homeIdentity = 'srv_inputs';
        const features = createRootLayoutFeaturesResponse({
            features: { sessions: { enabled: true, filteredListing: { enabled: true } } },
            capabilities: { serverIdentity: { serverIdentityId: homeIdentity } },
        });
        harness.answer(homeFixtureId, '/v1/features', { body: features });
        harness.answer(homeFixtureId, '/v1/features/authenticated', { body: features });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });

        const leads = [
            { id: 'release-lead', name: 'Release lead' },
            { id: 'quality-lead', name: 'Quality lead' },
        ].map(({ id, name }) => createSessionFixture({ id, serverId, encryptionMode: 'plain',
            metadataLayoutVersion: 1, metadataVersion: 2, seq: 2,
            ownerMetadataView: { name, machineId: 'input-relay', path: '/checkout', host: 'laptop' } }));
        harness.answer(homeFixtureId, '/v2/sessions/query', { body: {
            sessions: leads.map(session => ({
                ...createPlainSessionCurrentProjectionRecordFixture({ id: session.id, metadata: session.ownerMetadataView }),
                viewer: createSessionOwnerViewerFixture(session),
            })),
            nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
        } });
        for (const session of leads) {
            harness.answer(homeFixtureId, `/v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
        }

        const { definition } = getWorkflowStarterExamplesV1().find(example => example.key === 'morning-digest')!;
        const start = vi.fn<React.ComponentProps<typeof WorkflowRunComposer>['onRun']>();
        function RunCard() {
            const [values, setValues] = React.useState<Readonly<Record<string, JsonValue | undefined>>>({});
            return <WorkflowRunComposer definition={definition} inputs={definition.inputs} values={values}
                onChangeValues={setValues} onRun={start} onCancel={() => {}} serverId={serverId} />;
        }

        const screen = await renderScreen(<RunCard />);
        const fieldTriggerId = 'workflow-run-inputs-leads.trigger';
        try {
            expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(true);
            await screen.pressByTestIdAsync('workflow-run-inputs-inputs-chip');
            // A raw JSON field has no Session menu.
            expect(screen.findByTestId(fieldTriggerId), screen.getTextContent()).not.toBeNull();
            await waitForHomeGovernance(() => expect(
                screen.root.findByType(HappierInputField).props.options,
            ).toEqual(expect.arrayContaining(leads.map(session => expect.objectContaining({
                value: { serverId: homeIdentity, sessionId: session.id },
            })))));
            await screen.pressByTestIdAsync(fieldTriggerId);
            for (const name of ['Release lead', 'Quality lead']) {
                const row = screen.findAllByType('Pressable').find(node =>
                    (node.props.accessibilityRole ?? node.props.role) === 'checkbox'
                    && String(node.props.accessibilityLabel).startsWith(name));
                expect(row, screen.getTextContent()).toBeDefined();
                await pressTestInstanceAsync(row!, name);
            }
            await screen.pressByTestIdAsync(fieldTriggerId);
            await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
            await screen.pressByTestIdAsync('workflow-run-inputs-run');
            expect(start).toHaveBeenCalledTimes(1);
            expect(start.mock.calls[0]?.[0]).toEqual({
                leads: leads.map(session => ({ serverId: homeIdentity, sessionId: session.id })),
            });
        } finally {
            await screen.unmount();
        }
    });

    it('adds the first folder over the form, chooses it and keeps what was typed', async () => {
        const { serverId, homeFixtureId } = await connectHome();
        const { Modal } = await import('@/modal');
        const { act } = await import('react-test-renderer');
        const shown = vi.spyOn(Modal, 'show').mockReturnValue('dialog');
        onTestFinished(() => shown.mockRestore());
        navigation.push.mockClear();
        const typed: WorkflowInputDefinition[] = [{ name: 'note', valueType: 'string', required: true },
            { name: 'folder', valueType: 'json', required: true, inputType: { hostType: 'workspace' } }];
        let current: Readonly<Record<string, JsonValue | undefined>> = {};
        function RunCard() {
            const [values, setValues] = React.useState<Readonly<Record<string, JsonValue | undefined>>>({ note: 'Ship it' });
            current = values;
            return <WorkflowRunComposer inputs={typed} values={values} onChangeValues={setValues} onRun={() => {}} onCancel={() => {}}
                machineId="input-relay" serverId={serverId} />;
        }
        const screen = await renderScreen(<RunCard />);
        await screen.pressByTestIdAsync('workflow-run-inputs-inputs-chip');
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-run-inputs-folder-empty')).not.toBeNull());
        await screen.pressByTestIdAsync('workflow-run-inputs-folder-empty');
        expect(navigation.push).not.toHaveBeenCalled();
        await waitForHomeGovernance(() => expect(shown).toHaveBeenCalledTimes(1));
        // The two dialogs have their own tests; here the person picks a folder and then opens it.
        const dialog = (index: number) => shown.mock.calls[index]![0].props as Readonly<Record<string, (...args: unknown[]) => void>>;
        await act(async () => { dialog(0).onResolve!('/work/lumen-lamps', 'input-relay'); });
        await waitForHomeGovernance(() => expect(shown).toHaveBeenCalledTimes(2));
        const folder = { id: 'folder-1', serverId: 'srv_inputs', machineId: 'input-relay', rootPath: '/work/lumen-lamps', createdAtMs: 1 };
        harness.answer(homeFixtureId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: createPlainProjectAccountRowListFixture({ workspaceRefs: [folder] }) });
        await act(async () => { dialog(1).onSelected!({ kind: 'opened', directory: folder.rootPath, setup: 'notRequired',
            workspace: { serverId: folder.serverId, workspaceId: folder.id, machineId: folder.machineId, rootPath: folder.rootPath } }); });
        await waitForHomeGovernance(() => expect(current).toMatchObject({ note: 'Ship it', folder: { id: 'folder-1' } }));
        expect(navigation.push).not.toHaveBeenCalled();
        await screen.unmount();
    });

    async function mount() {
        const { serverId, homeFixtureId } = await connectHome();
        const { sync } = await import('@/sync/sync');
        await sync.refreshMachines();
        const composer = await renderScreen(<WorkflowRunComposer inputs={inputs} values={{}}
            serverId={serverId} onChangeValues={() => {}} onRun={() => {}} onCancel={() => {}} />);
        return { composer, serverId, homeFixtureId };
    }

    it.each([
        { kind: 'session', fieldName: 'answerer', workflow: 'builtin:answer-and-review', edit: false },
        { kind: 'model', fieldName: 'participants', workflow: 'builtin:debate', edit: false },
        { kind: 'own worktree', fieldName: 'first', workflow: 'builtin:parallel-implementations', edit: false },
        { kind: 'edit answerer', fieldName: 'answerer', workflow: 'builtin:answer-and-review', edit: true },
        { kind: 'edit reviewer', fieldName: 'reviewer', workflow: 'builtin:answer-and-review', edit: true },
        { kind: 'edit participants', fieldName: 'participants', workflow: 'builtin:debate', edit: true },
    ] as const)('asks who does the work in place, and commits the $kind input port result', async ({ kind, fieldName, workflow, edit }) => {
        const { getBuiltinWorkflowCatalogV1 } = await import('@happier-dev/protocol/workflows/builtins/catalog');
        const definition = getBuiltinWorkflowCatalogV1().find(entry => entry.id === workflow)!.definition;
        const { act } = await import('react-test-renderer');
        const { WorkflowAccountLifetimeProvider } = await import('@/components/workflows/workflowAccountScope');
        const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const { projectWorkflowRunInputFields } = await import('@/sync/domains/workflows/workflowAuthoring');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        rpc.action.mockResolvedValue({ actionId: 'workflow.run.start', fieldPath: fieldName, optionsSourceId: null, options: [] });
        const { PluginProjectionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        rpc.machine.mockResolvedValue({ protocolVersion: 1, projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            agentsById: { codex: { id: 'codex', identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
                title: 'Codex', capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } },
        }) });
        const machine = createMachineFixture({ id: 'input-relay', storageMode: 'plain', activeAt: Date.now() });
        const { serverId, homeFixtureId } = await connectHome(machine);
        const { sync } = await import('@/sync/sync');
        await sync.refreshMachines();
        const features = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, filteredListing: { enabled: true } } },
            capabilities: { serverIdentity: { serverIdentityId: 'srv_inputs' } } });
        harness.answer(homeFixtureId, '/v1/features', { body: features });
        harness.answer(homeFixtureId, '/v1/features/authenticated', { body: features });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const { parseDecryptedSessionMetadata } = await import('@/sync/engine/sessions/parsePlainSessionPayload');
        const session = createSessionFixture({ id: 'workflow-reviewer', serverId, encryptionMode: 'plain',
            metadataLayoutVersion: 1, metadataVersion: 2, seq: 2,
            metadata: parseDecryptedSessionMetadata({ v: 1, agentPresentation: { agentId: 'codex' } }, 1),
            ownerMetadataView: { machineId: machine.id, path: '/work', host: 'laptop' },
        });
        harness.answer(homeFixtureId, '/v2/sessions/query', { body: { sessions: [{
            ...createPlainSessionCurrentProjectionRecordFixture({ id: session.id }), viewer: createSessionOwnerViewerFixture(session),
        }], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false } });
        harness.answer(homeFixtureId, `/v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
        const lifetime = await renderHook(() => useServerCredentialAccountScopeBinding(serverId));
        await waitForHomeGovernance(() => expect(lifetime.getCurrent().binding?.isCurrent()).toBe(true));
        const { SessionServerStartSpawnDraftV1Schema } = await import('@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2');
        const { projectDiscussionModelParticipantLaunchV1 } = await import('@happier-dev/protocol/discussions/participants');
        const { buildBackendTargetKeyV2 } = await import('@happier-dev/protocol/backends');
        const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
        const recipe = (modelId: string) => SessionServerStartSpawnDraftV1Schema.parse({
            executionTarget: { serverId, machineId: machine.id }, directory: { kind: 'path', path: '/work' },
            agentTarget, modelSelection: { v: 2, updatedAt: 1, ref: { source: 'native', modelId,
                agentTargetKey: buildBackendTargetKeyV2(agentTarget) } },
        });
        const multiple = fieldName === 'participants';
        const beforeEdit = { kind: 'model', launch: projectDiscussionModelParticipantLaunchV1(recipe('gpt-5.4')) };
        const change = vi.fn();
        function Host() {
            const [values, setValues] = React.useState<Record<string, JsonValue | undefined>>(
                edit ? { [fieldName]: multiple ? [beforeEdit] : beforeEdit } : {},
            );
            const fields = projectWorkflowRunInputFields({ definition, inputs: definition.inputs!.filter(input => input.name === fieldName),
                values, rawTextValues: {} });
            return <WorkflowAccountLifetimeProvider value={lifetime.getCurrent().binding}>
                <WorkflowRunInputs fields={fields} values={values} rawTextValues={{}} onChangeText={() => undefined}
                    onChangeValue={(field, value) => { change(field, value); setValues(current => ({ ...current, [field]: value })); }}
                    pending={false} machineId={machine.id} serverId={serverId} prefix="workflow-participant"
                    optionsConsumer={{ kind: 'workflow', workflow }} />
            </WorkflowAccountLifetimeProvider>;
        }
        const screen = await renderScreen(<Host />);
        // An unanswered participant is its picker; Browse only changes a choice already made.
        if (!edit) {
            await vi.waitFor(() => expect(screen.findByTestId('executable-participant-picker'), screen.getTextContent()).not.toBeNull());
            expect(screen.findByTestId('executable-participant-picker-back')).toBeNull();
            expect(screen.findHostByTestId(`workflow-participant-${fieldName}-picker`)).toBeNull();
        } else await vi.waitFor(() => {
            const control = screen.findHostByTestId(`workflow-participant-${fieldName}-picker`);
            expect(control, screen.getTextContent()).not.toBeNull();
            expect(control?.props.accessibilityState?.disabled ?? control?.props.disabled ?? false,
                screen.getTextContent()).toBe(false);
        });
        if (edit) await act(async () => { screen.pressByTestId(`workflow-participant-${fieldName}-picker`); });
        if (kind === 'own worktree') {
            // Its step works in a new worktree, where the Workflow refuses an existing Session.
            await act(async () => storage.getState().applySessions([session]));
            await waitForHomeGovernance(() => expect(harness.requests.some(request => request.path.startsWith('/v2/sessions/query'))).toBe(true));
            await vi.waitFor(() => expect(screen.findByTestId('contextual-start-add-agent'), screen.getTextContent()).not.toBeNull());
            expect(screen.findByTestId('second-opinion.reviewer:workflow-reviewer')).toBeNull();
            const chosen = { kind: 'session' as const, session: { serverId, sessionId: session.id } };
            expect(projectWorkflowRunInputFields({ definition, inputs: definition.inputs!.filter(input => input.name === fieldName), values: { [fieldName]: chosen } }))
                .toMatchObject([{ blocking: true, errorCode: 'invalid_input' }]);
            await screen.unmount();
            return;
        }
        await waitForHomeGovernance(() => expect(screen.findByTestId('second-opinion.reviewer:workflow-reviewer')).not.toBeNull());
        if (edit) {
            await screen.pressByTestIdAsync('executable-participant-picker-back');
            expect(change).not.toHaveBeenCalled();
            await act(async () => { screen.pressByTestId(`workflow-participant-${fieldName}-picker`); });
            await waitForHomeGovernance(() => expect(screen.findByTestId('second-opinion.reviewer:workflow-reviewer')).not.toBeNull());
            const { SessionServerStartDraftRecipeEditor } = await import('@/components/sessions/new/SessionServerStartDraftRecipeEditor');
            const reopenRecipe = async () => {
                await screen.pressByTestIdAsync('second-opinion.change-model');
                return screen.findByType(SessionServerStartDraftRecipeEditor);
            };
            const editor = await reopenRecipe();
            expect(editor.props.seed.existingDraft.modelSelection.ref.modelId).toBe('gpt-5.4');
            const next = recipe('gpt-5.5');
            await act(async () => editor.props.onResolve(next));
            if (multiple) {
                expect(change).not.toHaveBeenCalled();
                expect(screen.findByTestId('executable-participant-picker')).not.toBeNull();
                await screen.pressByTestIdAsync('executable-participant-picker-done');
            }
            const expected = { kind: 'model', launch: projectDiscussionModelParticipantLaunchV1(next) };
            await waitForHomeGovernance(() => expect(change).toHaveBeenLastCalledWith(fieldName, multiple ? [expected] : expected));
            expect(screen.findByTestId('executable-participant-picker')).toBeNull();

            await screen.pressByTestIdAsync(`workflow-participant-${fieldName}-picker`);
            const reopened = await reopenRecipe();
            expect(reopened.props.seed.existingDraft.modelSelection.ref.modelId).toBe('gpt-5.5');
            await screen.pressByTestIdAsync('participant-recipe.cancel');
            await screen.pressByTestIdAsync('executable-participant-picker-back');
        } else if (kind === 'session') {
            await screen.pressByTestIdAsync('second-opinion.reviewer:workflow-reviewer');
            await waitForHomeGovernance(() => expect(change).toHaveBeenCalledWith(fieldName, {
                kind: 'session', session: { serverId, sessionId: session.id },
            }));
        } else {
            await act(async () => storage.getState().applySessions([session]));
            // Add an agent opens the shared authoring chips on the run's Machine (lab dpRev `add`).
            await vi.waitFor(() => expect(screen.findByTestId('contextual-start-add-agent'), screen.getTextContent()).not.toBeNull());
            await screen.pressByTestIdAsync('contextual-start-add-agent');
            await vi.waitFor(() => expect(screen.findByTestId('server-start-draft-control-agentTarget'), screen.getTextContent()).not.toBeNull());
            await screen.pressByTestIdAsync('server-start-draft-control-agentTarget');
            // Agent/model details expand the same Machine projection while the
            // participant field still owns an unfinished picker request.
            const { loadDaemonMergedProjectionCacheEntry } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
            await act(async () => {
                await loadDaemonMergedProjectionCacheEntry({ machineId: machine.id, serverId,
                    accountLifetime: lifetime.getCurrent().binding, sections: ['agentsById'], reuseFreshReady: false });
            });
            expect(screen.findByTestId('executable-participant-picker')).not.toBeNull();
            const { AgentInputChipPickerPopover } = await import('@/components/sessions/agentInput/components/AgentInputChipPickerPopover');
            const picker = screen.findAllByType(AgentInputChipPickerPopover).find(node => node.props.open);
            expect(picker).toBeDefined();
            // Press the rendered engine row so its real detail demand participates in the selection.
            await screen.pressByTestIdAsync(`agent-input-chip-picker.option:${picker!.props.options[0].id}`);
            expect(screen.findByTestId('executable-participant-picker')).not.toBeNull();
            await screen.pressByTestIdAsync('participant-recipe.use');
            await screen.pressByTestIdAsync('executable-participant-picker-done');
            await vi.waitFor(() => expect(change).toHaveBeenCalledWith(fieldName, [expect.objectContaining({ kind: 'model' })]));
        }
        expect(screen.findByTestId('executable-participant-picker')).toBeNull();
        expect(harness.requests.filter(request => /spawn|participants\/invite/.test(request.path))).toHaveLength(0);
        await screen.unmount();
    });

    it('admits both new agents for a grouped Review check using the Project folder', async () => {
        const { buildImplementReviewFindingsWorkflowV1 } = await import('@happier-dev/protocol/workflows/builtins/implementReviewFindings');
        const { materializeWorkflowAcceptedSnapshotV1 } = await import('@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1');
        const { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } = await import('@happier-dev/protocol/actions/actionCatalog');
        const { getActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
        const { ActionIdSchema } = await import('@happier-dev/protocol/actions/actionIds');
        const { PluginProjectionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        const { WorkflowAccountLifetimeProvider } = await import('@/components/workflows/workflowAccountScope');
        const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const { act } = await import('react-test-renderer');
        const { loadDaemonMergedProjectionCacheEntry } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
        const { AgentInputChipPickerPopover } = await import('@/components/sessions/agentInput/components/AgentInputChipPickerPopover');
        const machine = createMachineFixture({ id: 'input-relay', storageMode: 'plain', activeAt: Date.now() });
        const { serverId } = await connectHome(machine);
        const { sync } = await import('@/sync/sync');
        await sync.refreshMachines();
        const lifetime = await renderHook(() => useServerCredentialAccountScopeBinding(serverId));
        await waitForHomeGovernance(() => expect(lifetime.getCurrent().binding?.isCurrent()).toBe(true));
        rpc.machine.mockResolvedValue({ protocolVersion: 1, projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            agentsById: { codex: { id: 'codex', identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
                title: 'Codex', capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } },
        }) });
        const project = { machineId: machine.id, directory: '/review/project' };
        const definition = buildImplementReviewFindingsWorkflowV1({ reviewId: 'review', groups: [['alpha'], ['beta']], checkFix: true });
        const start = vi.fn<React.ComponentProps<typeof WorkflowRunComposer>['onRun']>();
        function Host() {
            const [values, setValues] = React.useState<Record<string, JsonValue | undefined>>({});
            return <WorkflowAccountLifetimeProvider value={lifetime.getCurrent().binding}>
                <WorkflowRunComposer definition={definition} inputs={definition.inputs} values={values} onChangeValues={setValues}
                    onRun={start} onCancel={() => {}} serverId={serverId} {...project} />
            </WorkflowAccountLifetimeProvider>;
        }
        const screen = await renderScreen(<Host />);
        try {
            for (const field of ['implementer', 'checker']) {
                await screen.pressByTestIdAsync(`workflow-run-inputs-${field}-chip`);
                await vi.waitFor(() => expect(screen.findByTestId('contextual-start-add-agent'), screen.getTextContent()).not.toBeNull());
                await screen.pressByTestIdAsync('contextual-start-add-agent');
                await screen.pressByTestIdAsync('server-start-draft-control-agentTarget');
                await act(async () => {
                    await loadDaemonMergedProjectionCacheEntry({ machineId: machine.id, serverId,
                        accountLifetime: lifetime.getCurrent().binding, sections: ['agentsById'], reuseFreshReady: false });
                });
                const picker = screen.findAllByType(AgentInputChipPickerPopover).find(node => node.props.open);
                expect(picker?.props.options[0]?.id, screen.getTextContent()).toBeDefined();
                await screen.pressByTestIdAsync(`agent-input-chip-picker.option:${picker!.props.options[0].id}`);
                await screen.pressByTestIdAsync('participant-recipe.use');
            }
            await screen.pressByTestIdAsync('workflow-run-inputs-run');
            expect(start).toHaveBeenCalledOnce();
            const submitted = start.mock.calls[0]?.[0];
            if (!submitted) throw new Error('Missing submitted participant inputs');
            const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, admission: { kind: 'user' },
                context: { source: { kind: 'inline' }, inputs: submitted, machineId: project.machineId,
                    executionTarget: { kind: 'session' }, workspaceTarget: { project: { ...project, checkoutRootPath: project.directory } },
                    origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
                effects: { resolveTargetAvailability: async () => true, readActionContract: async actionId =>
                    freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))) },
            });
            if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
            for (const blockId of ['fix', 'check']) {
                expect(accepted.snapshot.materializedLeaves.find(leaf => leaf.blockId === blockId)?.participantBindings?.selections)
                    .toMatchObject([{ participant: { kind: 'model', launch: { executionTarget: { machineId: project.machineId },
                        directory: { kind: 'path', path: project.directory } } } }]);
            }
        } finally {
            await screen.unmount();
        }
    });

    it('opens required Inputs with the current Home credentials', async () => {
        const { composer, homeFixtureId } = await mount();
        const token = createAccountTokenForTests('account-a', { currentAccount: true });
        expect(harness.requests).toContainEqual(expect.objectContaining({
            serverId: homeFixtureId, method: 'GET', path: '/v1/features/authenticated', token,
        }));
        expect(composer.findByTestId('workflow-run-inputs-run')!.props.disabled).toBe(true);
    });

    it('uses the current Action front door for the loaded input lifetime', async () => {
        rpc.action.mockResolvedValue(reply);
        const { serverId } = await mount();
        const { callWorkflowAction } = await import('@/sync/domains/workflows/callWorkflowAction');
        await expect(callWorkflowAction({ actionId: 'action.options.resolve',
            input: { optionsSourceId: 'notifications.channels.available' }, context: { serverId },
            parseResult: (value) => value })).resolves.toEqual(reply);
    });


    it('keeps every dynamic field in Inputs, reads only on opening, and requires explicit choices', async () => {
        rpc.action.mockResolvedValue(reply);
        const { composer, serverId } = await mount();
        expect(rpc.action).not.toHaveBeenCalled();
        expect(composer.findByTestId('workflow-run-inputs-run')!.props.disabled).toBe(true);
        const chip = composer.findByType(AgentInput).props.extraActionChips.find((entry: { controlId?: string }) => entry.controlId === 'workflowInputs');
        const panel = await renderScreen(chip.collapsedContentPopover.renderContent);
        expect(choiceTriggers(panel)).toHaveLength(2);
        for (const trigger of choiceTriggers(panel)) await pressTestInstanceAsync(trigger);
        await waitForHomeGovernance(() => expect(choiceRowLabels(panel)).toEqual(reply.options.concat(reply.options).map(option => option.label)));
        expect(rpc.action).toHaveBeenCalledWith({ optionsSourceId: 'notifications.channels.available' });
        // Discovery must not choose a channel or make a required/no-default Run runnable.
        expect(composer.findByTestId('workflow-run-inputs-run')!.props.disabled).toBe(true);
    });

    it('chooses reviewers by engine and keeps saved ones the engines cannot name', async () => {
        const { projectWorkflowRunInputFields } = await import('@/sync/domains/workflows/workflowAuthoring');
        const { getBuiltinWorkflowCatalogV1 } = await import('@happier-dev/protocol/workflows/builtins/catalog');
        const { ReviewReviewerSelectionV1Schema } = await import('@happier-dev/protocol/reviews/reviewStart');
        const definition = getBuiltinWorkflowCatalogV1().find(entry => entry.id === 'builtin:review-and-converge')!.definition;
        const { ReviewEngineListItemSchema } = await import('@happier-dev/protocol/reviews/reviewEngines');
        // The engine list crosses Machine HTTP, exactly as review.start reads it.
        const engines = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://inputs.example', serverIdentityId: 'srv_inputs',
            accountId: 'account-a', machineId: 'input-relay', actionId: 'review.engines.list', tokenEpoch: 0, requesterInvocation: 'none',
            execute: () => ({ items: [['codex', 'Codex'], ['claude', 'Claude']].map(([engineId, label]) => ReviewEngineListItemSchema.parse({
                engineId, value: engineId, label, enabled: true, available: true, readiness: 'ready', reviewScopes: ['worktree', 'paths'],
                capabilities: { structuredNarration: true } })) }) });
        const { serverId } = await connectHome(undefined, (target, init) => engines.handle(target, init));
        const { sync } = await import('@/sync/sync');
        await sync.refreshMachines();
        const preset = ReviewReviewerSelectionV1Schema.parse({ kind: 'agent', includeSessionTranscript: true,
            choice: { kind: 'preset', presetId: 'preset-1', presetName: 'Careful reviewer' },
            placement: { executionTarget: { serverId, machineId: 'input-relay' }, directory: { kind: 'path', path: '/repo' } } });
        const tuned = ReviewReviewerSelectionV1Schema.parse({ kind: 'engine', engineId: 'codex', modelId: 'fast', includeSessionTranscript: true });
        const changed = vi.fn();
        function Form({ initial }: { initial: Readonly<Record<string, JsonValue | undefined>> }) {
            const [values, setValues] = React.useState(initial);
            const fields = projectWorkflowRunInputFields({ inputs: definition.inputs, values, deferOriginSessionDefault: true });
            return <WorkflowRunInputs fields={fields} values={values} rawTextValues={{}} onChangeText={() => undefined}
                onChangeValue={(name, value) => { changed(name, value); setValues(current => ({ ...current, [name]: value })); }}
                pending={false} machineId="input-relay" serverId={serverId} prefix="habit"
                optionsConsumer={{ kind: 'workflow', workflow: 'builtin:review-and-converge' }} />;
        }
        const reviewerField = (screen: RenderedScreen) =>
            choiceTriggers(screen).find(node => /reviewers/i.test(String(node.props.accessibilityLabel)));
        const rows = (screen: RenderedScreen) => screen.findAllByType('Pressable')
            .filter(node => (node.props.accessibilityRole ?? node.props.role) === 'checkbox');
        const pick = async (screen: RenderedScreen, label: string) =>
            pressTestInstanceAsync(rows(screen).find(node => node.props.accessibilityLabel === label));

        const fresh = await renderScreen(<Form initial={{}} />);
        await waitForHomeGovernance(() => expect(reviewerField(fresh)?.props.disabled).toBe(false));
        // The Session is filled in by the start, so the form says so and never asks for one.
        expect(fresh.getTextContent()).toContain('workflows.page.inspector.originSession');
        await pressTestInstanceAsync(reviewerField(fresh));
        expect(rows(fresh).map(node => node.props.accessibilityLabel)).toEqual(['Codex', 'Claude']);
        await pick(fresh, 'Claude');
        expect(changed).toHaveBeenLastCalledWith('reviewers', [{ kind: 'engine', engineId: 'claude' }]);
        await fresh.unmount();

        const saved = await renderScreen(<Form initial={{ reviewers: [preset, tuned] }} />);
        await waitForHomeGovernance(() => expect(reviewerField(saved)?.props.disabled).toBe(false));
        await pressTestInstanceAsync(reviewerField(saved));
        expect(rows(saved).map(node => [node.props.accessibilityLabel, node.props.accessibilityState?.checked]))
            .toEqual([['Codex', true], ['Claude', false], ['Careful reviewer', true]]);
        await pick(saved, 'Claude');
        expect(changed).toHaveBeenLastCalledWith('reviewers', [preset, tuned, { kind: 'engine', engineId: 'claude' }]);
        await pick(saved, 'Codex');
        expect(changed).toHaveBeenLastCalledWith('reviewers', [preset, { kind: 'engine', engineId: 'claude' }]);
        await saved.unmount();

        // The same workflow as a step of another one: its inputs are chosen from the same lists, never typed as stored values.
        const { WorkflowNestedWorkflowBlockEditor } = await import('../editor/WorkflowNestedWorkflowBlockEditor');
        const { validateWorkflowDefinition } = await import('@happier-dev/protocol/workflows/workflowValidationV1');
        const { createWorkflowDefinitionFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { buildWorkflowEditorDraftFromDefinition } = await import('@/sync/domains/workflows/workflowAuthoring');
        type Block = React.ComponentProps<typeof WorkflowNestedWorkflowBlockEditor>['block'];
        const initialBlock: Block = { kind: 'workflow', id: 'review', workflowRef: 'builtin:review-and-converge', input: {} };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'parent', name: 'Parent',
            definition: createWorkflowDefinitionFixture({ blocks: [initialBlock] }) });
        let block = initialBlock;
        function Step({ selected }: { selected: boolean }) {
            const [current, setCurrent] = React.useState(block);
            block = current;
            return <WorkflowNestedWorkflowBlockEditor block={current} draft={draft} selected={selected} ordinal={1} total={1} actions={[]}
                composerScope={{ kind: 'machine', machineId: 'input-relay', serverId }} onSelect={() => undefined} onChangeBlock={setCurrent} testIDPrefix="editor" />;
        }
        const field = (name: string) => `editor-workflow-review-input-${name}`;
        const step = await renderScreen(<Step selected />);
        // The start names the Session, and what only a host stores is no field here.
        expect(step.getTextContent()).toContain('workflows.page.inspector.originSession');
        expect(step.findHostByTestId(field('steps'))).toBeNull();
        const saves = () => validateWorkflowDefinition(createWorkflowDefinitionFixture({ blocks: [block] })).valid;
        await pressTestInstanceAsync(step.findByTestId(`${field('reviewers')}-set`));
        // An opened list nobody chose from is no answer to a required input: such a Run could only fail.
        expect(saves()).toBe(false);
        await waitForHomeGovernance(() => expect(reviewerField(step)?.props.disabled).toBe(false));
        await pressTestInstanceAsync(reviewerField(step));
        await pick(step, 'Claude');
        expect(block.input).toEqual({ reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: 'claude' }] } });
        expect(saves()).toBe(true);
        await step.unmount();

        const resting = await renderScreen(<Step selected={false} />);
        expect(resting.getTextContent()).not.toContain('engineId');
        expect(resting.findHostByTestId(`${field('reviewers')}-value`)).not.toBeNull();
    });

    it('shows a refused source instead of empty ready choices and offers retry', async () => {
        rpc.action.mockResolvedValue(reply);
        rpc.failure.mockReturnValue({ errorCode: 'target_unavailable', error: 'target_unavailable' });
        const { composer } = await mount();
        const chip = composer.findByType(AgentInput).props.extraActionChips.find((entry: { controlId?: string }) => entry.controlId === 'workflowInputs');
        const panel = await renderScreen(chip.collapsedContentPopover.renderContent);
        const { SurfaceStateCard } = await import('@/components/ui/surfaces');
        expect(choiceTriggers(panel).every(trigger => trigger.props.disabled)).toBe(true);
        await waitForHomeGovernance(() => expect(panel.findAllByType(SurfaceStateCard)[0]?.props.diagnosticCode).toBe('target_unavailable'));
        const error = panel.findAllByType(SurfaceStateCard)[0]!;
        expect(error.props.diagnosticCode).toBe('target_unavailable');
        expect(error.props.reason).toBe('workflows.problem.targetUnavailable');
        rpc.failure.mockReturnValue(null);
        const { act } = await import('react-test-renderer');
        await act(async () => { error.props.action.onPress(); });
        await pressTestInstanceAsync(choiceTriggers(panel)[0]);
        await waitForHomeGovernance(() => expect(choiceRowLabels(panel)).toEqual(reply.options.map(option => option.label)));
    });

    it('reads Notify choices on the selected draft Machine after an offline default refused', async () => {
        const { WorkflowActionBlockEditor } = await import('../editor/WorkflowActionBlockEditor');
        const { WorkflowProjectTargetControl } = await import('../editor/WorkflowProjectTargetControl');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces');
        const { useWorkflowAuthoringHost } = await import('../screens/useWorkflowAuthoringHost');
        const { createWorkflowDefinitionFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { buildWorkflowEditorDraftFromDefinition } = await import('@/sync/domains/workflows/workflowAuthoring');
        const { PluginProjectionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        const offline = createMachineFixture({ id: 'offline-default', active: false, storageMode: 'plain' });
        const online = createMachineFixture({ id: 'input-relay', storageMode: 'plain', activeAt: Date.now() });
        const requestedMachines: string[] = [];
        rpc.machine.mockResolvedValue({ protocolVersion: 1, projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1 }) });
        const block: WorkflowActionLeafV1 = { id: 'notify', kind: 'action', actionId: 'notifications.notify_me',
            input: { message: { kind: 'literal', value: 'Ready' }, channels: { kind: 'literal', value: [] } } };
        const choices = { ...reply, actionId: block.actionId, fieldPath: 'channels' };
        rpc.action.mockResolvedValue(choices);
        const offlineAction = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://inputs.example', serverIdentityId: 'srv_inputs',
            accountId: 'account-a', machineId: offline.id, actionId: 'action.options.resolve', tokenEpoch: 0,
            execute: () => { throw new Error('The Home cannot relay to the offline Machine'); } });
        const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1('action.options.resolve');
        const offlineRow = { ...offlineAction.machine, active: false, activeAt: offline.activeAt };
        const { serverId } = await connectHome(online, async (url, init, onlineRow) => {
            if (url.pathname === '/v1/machines') return Response.json([offlineRow, onlineRow]);
            if (url.pathname === '/v1/machines/read-batch' && init?.method === 'POST') {
                return createMachineReadBatchResponseFixture(init.body, id =>
                    id === offlineRow.id ? offlineRow : id === onlineRow.id ? onlineRow : null);
            }
            if (url.pathname === `/v1/machines/${offline.id}`) return Response.json({ machine: offlineRow });
            if (url.pathname === mintPath) {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
                return request.machineId === offline.id ? offlineAction.handle(url, init) : null;
            }
            if (url.pathname !== '/v1/actions/action.options.resolve') return null;
            const raw = JSON.parse(String(init?.body));
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(raw);
            const envelope = request.success ? request.data.envelope : ExternalActionRequestEnvelopeSchema.parse(raw);
            if (envelope.target?.kind !== 'machine') throw new Error('Expected a Machine-addressed Notify choice request');
            const { machineId } = envelope.target;
            requestedMachines.push(machineId);
            return machineId === offline.id ? Response.json({ error: 'invalid_request', code: 'target_unavailable',
                requestId: envelope.requestId,
                diagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } }, { status: 409 }) : null;
        });
        storage.getState().applyMachines([offline, online], true, { sourceServerId: serverId });
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'notify', name: 'Notify',
            definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
        function Editor({ selected }: { selected: typeof online }) {
            const projectTarget = { machineId: selected.id, directory: '/work' };
            const { composerScope } = useWorkflowAuthoringHost({ serverId, projectTarget });
            return <>
                <WorkflowProjectTargetControl target={projectTarget} machineName={selected.id} testIDPrefix="where" />
                <WorkflowActionBlockEditor block={block} draft={draft} composerScope={composerScope} selected
                    ordinal={1} total={1} actions={[]} onSelect={() => {}} onChangeBlock={() => {}} testIDPrefix="editor" />
            </>;
        }
        const screen = await renderScreen(<Editor selected={offline} />);
        await waitForHomeGovernance(() => {
            expect(screen.getTextContent()).toContain(offline.id);
            expect(screen.findAllByType(SurfaceStateCard).map(card => card.props.diagnosticCode)).toContain('target_unavailable');
        });
        await screen.update(<Editor selected={online} />);
        const sendToChoice = () => choiceTriggers(screen).find(node => String(node.props.accessibilityLabel).startsWith('Send to:'));
        await waitForHomeGovernance(() => {
            expect(screen.getTextContent()).toContain(online.id);
            expect(sendToChoice()).toBeDefined();
            expect(sendToChoice()?.props.disabled).not.toBe(true);
        });
        await pressTestInstanceAsync(sendToChoice());
        await waitForHomeGovernance(() => expect(choiceRowLabels(screen)).toContain('Phone'));
        expect(requestedMachines).toEqual([offline.id, online.id]);
    });

    it.each([
        { consumer: 'workflow', outcome: 'selected', pickerOnly: false },
        { consumer: 'workflow', outcome: 'cancelled', pickerOnly: true },
        ...(['action', 'widget'] as const).flatMap(consumer =>
            (['selected', 'cancelled', 'invalid', 'retired'] as const).map(outcome => ({ consumer, outcome, pickerOnly: false }))),
        { consumer: 'setup', outcome: 'selected', pickerOnly: false },
    ])('offers a typed input’s declared picker through $consumer ($outcome, picker-only=$pickerOnly)', async ({ consumer, outcome, pickerOnly }) => {
        const { repositoryInputTypeRef, repositoryInputTypes, repositoryResources } = await import('../../../../../../packages/plugin-sdk/examples/public-authoring/inputTypes');
        const typed: readonly WorkflowInputDefinition[] = [{ name: 'repository', valueType: 'json', required: true, inputType: repositoryInputTypeRef }];
        const review = { repositoryId: 'example/review-assistant' };
        const workflow = `plugin:${repositoryInputTypeRef.pluginId}/review`;
        const workflowDefinition = { version: 1, inputs: typed, defaults: {}, blocks: [{ kind: 'wait', id: 'review',
            document: { text: 'Review', references: [], attachments: [] }, result: { kind: 'text' } }] };
        const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
        const { PluginProjectionV2Schema, DaemonPluginUiArtifactBytesReadResponseSchema} = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        const { computePluginUiArtifactSha256DigestV1, computePluginUiArtifactFileSetSha256DigestV1 } = await import('@happier-dev/protocol/plugins/ui');
        const { encodeBase64 } = await import('@/encryption/base64');
        const { derivePluginReactNativeBundleCacheKey } = await import('@/components/plugins/reactNative/bundleCache');
        const nativeBytes = new TextEncoder().encode('exports.renderSurface = function () { return null; };');
        const nativeEntry = 'react-native/review-picker/entry.cjs.bundle';
        const nativeIdentity = { pluginId: repositoryInputTypeRef.pluginId, contributionId: 'review-repository-picker',
            artifactId: 'review-picker', artifactDigest: computePluginUiArtifactFileSetSha256DigestV1([
                { relativePath: nativeEntry, bytes: nativeBytes },
            ]), platform: 'web' as const };
        const nativeGraph = { artifactId: nativeIdentity.artifactId, tier: 'reactNative',
            entry: nativeEntry, files: [{ relativePath: nativeEntry,
                digest: computePluginUiArtifactSha256DigestV1(nativeBytes), byteSize: nativeBytes.length }], digest: nativeIdentity.artifactDigest,
            builtWith: { bundler: 'esbuild', version: '0.27.2' }, executable: { exports: ['renderSurface'] }, hostUiApiRange: '^1.0.0' };
        const { options: _declaredChoices, ...pickerOnlyDefinition } = repositoryInputTypes.repository;
        const projectedType = { id: 'repository', ...(pickerOnly ? pickerOnlyDefinition : repositoryInputTypes.repository) };
        const optionsResourceId = repositoryInputTypes.repository.options.resource;
        const optionsResource = repositoryResources[optionsResourceId]!;
        if (optionsResource.source !== 'dynamic') throw new Error('The public repository options Resource must be dynamic');
        const nativeBundle = { id: `reactNativeBundle:${repositoryInputTypeRef.pluginId}:review-repository-picker`,
            pluginId: repositoryInputTypeRef.pluginId, occurrenceId: 'occurrence-1',
            contributionKind: 'reactNativeBundle', contributionId: 'review-repository-picker', generatedV2: true,
            artifactSelectionOwner: 'daemonProjection',
            pluginVersion: '1.0.0', artifactGraph: nativeGraph,
            hostApi: { minVersion: '1.0.0', methods: ['context', 'settleEphemeralInput'] },
            runtime: { decision: { state: 'load', reason: 'compatible', diagnostics: [] },
                loadPolicy: { source: 'installedArtifact' }, cacheKey: derivePluginReactNativeBundleCacheKey(nativeIdentity),
                cacheIdentity: { artifactDigest: nativeIdentity.artifactDigest } } };
        const executionOrigin = { serverIdentityId: 'srv_inputs', materializationRef: {
            machineId: 'input-relay', materializationId: 'review-current', pluginId: repositoryInputTypeRef.pluginId } };
        // The setup case adds the public example's own widget, exactly as its manifest declares it.
        const { publicAuthoringDefinition } = await import('../../../../../../packages/plugin-sdk/examples/public-authoring/definition');
        const { widgetProjectionEntry } = await import('@/dev/testkit/fixtures/pluginWidgetProjectionFixtures');
        const exampleWidget = publicAuthoringDefinition.ui?.views?.find(view => view.id === 'review-status-widget');
        if (exampleWidget?.container !== 'widget') throw new Error('The public example declares no review-status-widget');
        const widgetEntry = widgetProjectionEntry({ pluginId: repositoryInputTypeRef.pluginId, localId: exampleWidget.id, title: 'Review status',
            target: 'session', inputs: exampleWidget.inputs, inputSchema: exampleWidget.inputSchema, sessionInputPath: 'session',
            sizeDeclaration: exampleWidget.sizeDeclaration, rendererKind: 'reactNative', occurrenceId: 'occurrence-1', executionOrigin });
        const pickerProjection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
                resourcesById: { [`${repositoryInputTypeRef.pluginId}/${optionsResourceId}`]: {
                    id: optionsResourceId, pluginId: repositoryInputTypeRef.pluginId,
                    resourceKind: optionsResource.kind, scope: optionsResource.scope, contentType: optionsResource.contentType,
                } },
                installedPackagesById: { [repositoryInputTypeRef.pluginId]: {
                    id: repositoryInputTypeRef.pluginId, displayName: 'Review assistant', version: '1.0.0', enabled: true,
                    occurrenceId: 'occurrence-1', source: { kind: 'bundled', locator: repositoryInputTypeRef.pluginId },
                } }, familiesById: {
                // A computer declares the bundle among the plugin's UI entries, as well as beside the picker that uses it.
                pluginUi: { family: 'pluginUi', entriesById: { [nativeBundle.id]: nativeBundle,
                    ...(consumer === 'setup' ? { [widgetEntry.id]: widgetEntry } : {}) } },
                inputTypes: { family: 'inputTypes', entriesById: { [`${repositoryInputTypeRef.pluginId}/repository`]: {
                    id: `${repositoryInputTypeRef.pluginId}/repository`, pluginId: repositoryInputTypeRef.pluginId,
                    pluginVersion: '1.0.0', occurrenceId: 'occurrence-1', definition: projectedType,
                    pickerSurface: {
                        contribution: repositoryInputTypeRef, occurrenceId: 'occurrence-1', projectionGeneration: 1,
                        rendererChain: [{ pluginId: repositoryInputTypeRef.pluginId, localId: 'review-repository-picker' }],
                        selectedRenderer: { identity: { pluginId: repositoryInputTypeRef.pluginId, localId: 'review-repository-picker' },
                            renderer: { kind: 'reactNative', contributionId: 'review-repository-picker' },
                            artifactProjection: nativeBundle,
                            availability: { state: 'available', reason: 'available', diagnostics: [] } },
                        executionOrigin: { serverIdentityId: 'srv_inputs', materializationRef: {
                            machineId: 'input-relay', materializationId: 'review-current', pluginId: repositoryInputTypeRef.pluginId } },
                        resourceCapability: { readable: true, dynamic: true },
                        contributorTargetedContributions: { target: { pluginId: repositoryInputTypeRef.pluginId,
                            occurrenceId: 'occurrence-1', sourceCustody: { kind: 'development', registeredRootId: 'review-root' } }, points: [] },
                    },
                } } },
                workflows: { family: 'workflows', entriesById: { [`${repositoryInputTypeRef.pluginId}/review`]: {
                    id: `${repositoryInputTypeRef.pluginId}/review`, pluginId: repositoryInputTypeRef.pluginId, pluginVersion: '1.0.0',
                    definition: { id: 'review', title: 'Review', definition: workflowDefinition },
                } } },
            } });
        const nativeByteReply = DaemonPluginUiArtifactBytesReadResponseSchema.parse({
            ok: true, artifactFamily: 'reactNative', cacheIdentity: { artifactDigest: nativeIdentity.artifactDigest },
            artifact: { artifactKind: 'reactNativeBundle', digest: nativeIdentity.artifactDigest,
                format: 'plainJs', byteSize: nativeBytes.length },
            files: [{ ...nativeGraph.files[0]!, bytesBase64: encodeBase64(nativeBytes) }],
        });
        const artifactTransfers = createPluginArtifactTransferBoundary(() => nativeByteReply,
            { homeId: 'srv_inputs', accountId: 'account-a' });
        const computer = { away: false };
        rpc.machine.mockImplementation(async (request) => {
            if (request.method === `input-relay:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`) {
                if (computer.away) throw new Error('offline');
                return { protocolVersion: 1, projection: pickerProjection };
            }
            if (artifactTransfers.handles(request.method)) return artifactTransfers.request({ method: request.method, machineId: 'input-relay', payload: request.params });
            throw new Error(`Unexpected workflow Machine RPC: ${request.method}`);
        });
        rpc.action.mockResolvedValue({ actionId: 'workflow.run.start', fieldPath: 'repository',
                optionsSourceId: pickerOnly ? null : `plugin-input:${repositoryInputTypeRef.pluginId}/repository`,
                options: pickerOnly ? [] : [{ value: review, label: 'Review assistant' }] });
        const machine = createMachineFixture({ id: 'input-relay', storageMode: 'plain', activeAt: Date.now(), daemonState: pluginArtifactTransferDaemonState });
        const { serverId, homeFixtureId } = await connectHome(machine);
        publishMachine(homeFixtureId, machine);
        harness.answer(homeFixtureId, 'GET /v1/artifacts?limit=500&includeBody=true', { body: [] });
        // The Home's plugin-tier kill switches are real admission prerequisites.
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { tryWriteServerEnabledBitInPlace} = await import('@happier-dev/protocol/features/serverEnabledBit');
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const features = createRootLayoutFeaturesResponse();
        for (const feature of ['plugins', 'plugins.ui', 'plugins.ui.reactNativeBundles', 'machines.transfer'] as const) {
            if (!tryWriteServerEnabledBitInPlace(features, feature, true)) throw new Error(`Undeclared plugin feature: ${feature}`);
        }
        harness.answer(homeFixtureId, 'GET /v1/features', { body: features });
        harness.answer(homeFixtureId, 'GET /v1/features/authenticated', { body: features });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentsListActionOutputV1Schema } = await import('@happier-dev/protocol/plugins/availability');
        harness.answer(homeFixtureId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']}`,
            { body: { availabilityCursor: 1, snapshots: [] } });
        harness.answer(homeFixtureId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']}`,
            { body: PluginAvailabilityIntentsListActionOutputV1Schema.parse({ availabilityCursor: 1,
                pluginIds: [], intentReads: [], failedPluginIds: [] }) });
        // Load the Account projection through its real HTTP hydrator. The daemon's
        // admitted occurrence selects this local artifact, not a fabricated Account release.
        const { createActivePluginAccountAvailabilityProjectionHydrator } = await import('@/sync/api/plugins/availability/pluginAvailabilityProjection');
        const { applyPluginAccountAvailabilityProjectionRefresh } = await import('@/sync/domains/plugins/availability/projection');
        const availability = await createActivePluginAccountAvailabilityProjectionHydrator().refresh();
        expect(availability).not.toBeNull();
        applyPluginAccountAvailabilityProjectionRefresh(availability!);
        const { sync } = await import('@/sync/sync');
        await sync.refreshMachines();
        // The App shell reads every connected computer's plugins and keeps their bundles in use; this screen alone doesn't.
        const { usePluginUiProjectionCurrentness } = await import('@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness');
        if (consumer === 'setup') {
            const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
            const { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } = await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
            const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
            const { useAppShellPluginUiProjectionModel } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
            const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
            const { selectWidgetCandidates } = await import('@/components/widgets/widgetCatalog');
            const { buildWidgetCandidateSetup } = await import('@/components/widgets/surface/widgetSurfaceSetup');
            const { WidgetSetupStep } = await import('@/components/widgets/add/WidgetSetupStep');
            const { usePluginExecutionOriginProjectionDemand } = await import('@/sync/domains/machines/administration/usePluginExecutionOriginProjectionDemand');
            const { MOUNTED_PLUGIN_UI_SECTIONS } = await import('@/sync/domains/plugins/ui/projectionSections');
            const homeMachine = { serverIdentityId: 'srv_inputs', machineId: 'input-relay' };
            const authority = captureActiveServerAccountScopeLifetime();
            const submit = vi.fn(async () => ({ ok: true as const }));
            function Publication() {
                const commands = useCurrentUiContextComposedCommands();
                usePublishCurrentUiContext(React.useMemo(() => ({ commands }), [commands]));
                return null;
            }
            function Setup() {
                // An open gallery asks the computer for exactly these sections.
                usePluginExecutionOriginProjectionDemand(homeMachine, { sections: MOUNTED_PLUGIN_UI_SECTIONS, observe: false });
                const projection = useAppShellPluginUiProjectionModel();
                const candidate = selectWidgetCandidates(projection).find(entry => entry.key.includes('review-status-widget')) ?? null;
                const setup = React.useMemo(() => candidate && buildWidgetCandidateSetup({ candidate, context: {}, audience: 'personal',
                    scope: { serverId, accountId: 'account-a', owner: { kind: 'home' } }, mode: { kind: 'add', submitLabel: 'Add' }, submit }), [candidate]);
                return setup && <WidgetSetupStep setup={setup} phone={false} presentation="pane" serverId={serverId} onDone={() => {}} testID="setup" />;
            }
            const screen = await renderMountedCurrentUiContext(<CurrentUiContextCommandsProvider authority={authority}>
                <Publication /><Setup /></CurrentUiContextCommandsProvider>, { withModalProvider: true, withAppShellActions: true });
            const browse = () => findAllHostTestInstances(screen.tree.root, node =>
                (node.props.accessibilityLabel ?? node.props['aria-label']) === 'inputPicker.browseField').at(-1);
            await waitForHomeGovernance(() => expect(browse(), screen.getTextContent()).toBeDefined());
            await waitForHomeGovernance(() => expect(screen.findAllByType(HappierInputField).map(field => field.props.optionsStatus)).not.toContain('loading'));
            const { act } = await import('react-test-renderer');
            // The gallery keeps its last answer while the computer can't be asked. The press says so, and the next one works.
            const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');
            computer.away = true;
            await act(async () => { publishMachineContributionRegistryProjectionInvalidation({ machineId: 'input-relay', serverId }, 'refresh'); });
            await act(async () => { browse()!.props.onPress(); });
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('inputPicker.failed'));
            expect(nativeBoundary.context).toBeUndefined();
            computer.away = false;
            await act(async () => { browse()!.props.onPress(); });
            await waitForHomeGovernance(() => expect(nativeBoundary.context).toBeDefined());
            expect(screen.getTextContent()).not.toContain('inputPicker.failed');
            const choice = () => findAllHostTestInstances(screen.findByType(PluginSurfaceHost), node =>
                (node.props.accessibilityLabel ?? node.props['aria-label']) === 'Review assistant'
                    && (typeof node.props.onPress === 'function' || typeof node.props.onClick === 'function')).at(-1);
            await waitForHomeGovernance(() => expect(choice()).toBeDefined());
            await choose(choice());
            const field = (path: string) => screen.findAllByType(HappierInputField).find(node => node.props.field.path === path)!;
            await waitForHomeGovernance(() => expect(field('repository').props.value).toEqual(review));
            // The example's Session is chosen, never typed as text.
            expect(findAllHostTestInstances(field('session'), node => node.type === 'TextInput')).toHaveLength(0);
            await screen.unmount();
            return;
        }
        const shell = await renderHook(() => usePluginUiProjectionCurrentness({ machineId: 'input-relay', serverId }));
        await waitForHomeGovernance(() => expect(shell.getCurrent().phase).toBe('current'));
        const onChangeValues = vi.fn();
        const composer = await renderScreen(<WorkflowRunComposer inputs={typed} values={{}}
            optionsConsumer={{ kind: 'workflow', workflow }}
            serverId={serverId} onChangeValues={onChangeValues} onRun={() => {}} onCancel={() => {}} />);
        // A typed input is a choice, never the main free-text input.
        expect(composer.findByTestId('workflow-run-inputs-preview')).toBeTruthy();
        const chip = composer.findByType(AgentInput).props.extraActionChips.find((entry: { controlId?: string }) => entry.controlId === 'workflowInputs');
        const { ModalProvider } = await import('@/modal');
        const productionPanel = await renderScreen(<ModalProvider>{chip.collapsedContentPopover.renderContent}</ModalProvider>);
        await flushHookEffects();
        await waitForHomeGovernance(() => {
            expect(productionPanel.findByType(HappierInputField).props.optionsStatus).toBe('ready');
            expect(productionPanel.findHostByTestId('workflow-run-inputs-repository-picker')?.props.disabled).toBe(false);
        });
        let fieldScreen = productionPanel;
        const { HappierInputPickerProvider } = await import('@happier-dev/plugin-ui/presentation');
        const pickerPort: HappierInputPickerPort | null = productionPanel.findByType(HappierInputPickerProvider).props.port;
        if (!pickerPort) throw new Error('Expected the production input-picker port');
        // All three real field consumers use the demanded production port. The
        // real modal, publication, native loader and settlement stay composed.
        if (consumer === 'action') {
            const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');
            fieldScreen = await renderScreen(<HappierInputPickerProvider port={pickerPort}>
                <ActionInputFields fields={[{ path: 'repository', title: 'Repository', widget: 'select', inputType: repositoryInputTypeRef,
                    visible: true, required: true, disabled: false }]} input={{}} editable
                    resolveFieldOptions={() => [{ value: review, label: 'Review assistant' }]} onPatch={onChangeValues}
                    resolveFieldTestID={() => 'composed-repository'} />
            </HappierInputPickerProvider>);
        } else if (consumer === 'widget') {
            const { WidgetSetupFieldRow } = await import('@/components/widgets/add/WidgetSetupFieldRow');
            fieldScreen = await renderScreen(<HappierInputPickerProvider port={pickerPort}>
                <WidgetSetupFieldRow entry={{ field: { path: 'repository', title: 'Repository', widget: 'select', inputType: repositoryInputTypeRef } }}
                    row={{ kind: 'needed' }} options={[{ value: review, label: 'Review assistant' }]} optionsStatus="ready"
                    plainValue={undefined} phone={false} onChange={change => {
                        if (change.kind === 'pin') onChangeValues({ repository: change.value });
                    }} testID="composed-repository" />
            </HappierInputPickerProvider>);
        }
        const productionBrowse = consumer === 'action'
            ? findAllHostTestInstances(fieldScreen.tree.root, node =>
                (node.props.accessibilityLabel ?? node.props['aria-label']) === 'inputPicker.browseField').at(-1)
            : fieldScreen.findHostByTestId(consumer === 'workflow' ? 'workflow-run-inputs-repository-picker' : 'composed-repository.control-picker');
        const { act } = await import('react-test-renderer');
        // Opening returns the terminal settlement promise. Do not await that before
        // the person can interact with the mounted modal.
        await act(async () => {
            productionBrowse!.props.onPress();
        });
        await waitForHomeGovernance(() => expect(nativeBoundary.context).toBeDefined());
        expect(nativeBoundary.context?.launchInput).toEqual({ inputType: repositoryInputTypeRef, semantic: 'repository',
            ...(pickerOnly ? {} : { options: [{ value: review, label: 'Review assistant' }] }) });
        const pickerContext = nativeBoundary.context!;
        const nativeChoice = outcome === 'cancelled' ? 'Cancel' : 'Review assistant';
        const nativeControl = () => findAllHostTestInstances(productionPanel.findByType(PluginSurfaceHost), node =>
            (node.props.accessibilityLabel ?? node.props['aria-label']) === nativeChoice
                && (typeof node.props.onPress === 'function' || typeof node.props.onClick === 'function')).at(-1);
        await waitForHomeGovernance(() => expect(nativeControl()).toBeDefined());
        expect(nativeControl()?.props.disabled).not.toBe(true);
        expect(nativeBoundary.context?.signal.aborted).toBe(false);
        if (outcome === 'invalid') await act(async () => {
            await pickerContext.hostApi.settleEphemeralInput({ kind: 'completed', input: { repositoryId: 'someone/else' } });
        });
        else if (outcome === 'retired') await fieldScreen.unmount();
        else await choose(nativeControl());
        // Observe the field's public result; replacing its internal picking
        // callback with a spy would itself retire the active picking context.
        if (outcome === 'invalid') expect(fieldScreen.getTextContent()).toContain('inputPicker.invalid');
        // The real presenter retains the modal for its canonical exit animation.
        // Flush that clock boundary inside act before observing actual retirement.
        const { motionTokens } = await import('@/components/ui/motion/motionTokens');
        await act(async () => { await new Promise(resolve => setTimeout(resolve, motionTokens.overlay.modal.exitMs)); });
        expect(productionPanel.findAllByType(PluginSurfaceHost)).toHaveLength(0);
        if (outcome !== 'selected') expect(onChangeValues).not.toHaveBeenCalled();
        else await waitForHomeGovernance(() => expect(onChangeValues).toHaveBeenCalledWith({ repository: review }));
        // The retired native mount cannot replace the first selected/cancelled settlement.
        await expect(pickerContext.hostApi.settleEphemeralInput({ kind: 'completed', input: review }))
            .rejects.toMatchObject({ code: 'stale_surface' });
        expect(onChangeValues.mock.calls).toEqual(outcome === 'selected' ? [[{ repository: review }]] : []);
        expect(rpc.action).toHaveBeenCalledWith({ consumer: { kind: 'workflow', workflow }, fieldPath: 'repository',
            optionsSourceId: `plugin-input:${repositoryInputTypeRef.pluginId}/repository`, draftInput: { sessionId: null } });
    });

    it.each(['workflow', 'action', 'widget'] as const)('names the saved secret chosen in a %s field and never shows its reference', async consumer => {
        const { SavedSecretCatalogEntryV1Schema } = await import('@happier-dev/protocol/account/settings/savedSecretCatalogV1');
        const { projectWorkflowRunInputFields } = await import('@/sync/domains/workflows/workflowAuthoring');
        const ref = 'happier:shared-secret:v1:release-token';
        const entry = SavedSecretCatalogEntryV1Schema.parse({ ref, source: 'shared_resource', relationship: 'owner', name: 'Release token',
            kind: 'token', encryptionMode: 'plain', revision: 1, materialStatus: 'ready',
            capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } });
        const { serverId } = await connectHome(undefined, async target => target.pathname === '/v1/account/saved-secrets/resources'
            ? Response.json({ resources: [entry] }) : null);
        // An Action form and a widget read the signed-in Account's saved secrets.
        storage.setState({ settingsScope: { serverId, accountId: 'account-a' } });
        const inputType = { hostType: 'savedSecretReference' as const };
        const typed: WorkflowInputDefinition[] = [{ name: 'token', valueType: 'json', required: true, inputType }];
        rpc.action.mockResolvedValue({ actionId: 'workflow.run.start', fieldPath: 'token',
            optionsSourceId: 'host-input:savedSecretReference', options: [] });
        const { HappierInputPickerProvider } = await import('@happier-dev/plugin-ui/presentation');
        const { createInputTypePickerPort } = await import('@/components/sessions/actions/inputTypePickerPort');
        const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');
        const { WidgetSetupFieldRow } = await import('@/components/widgets/add/WidgetSetupFieldRow');
        const unopened = async () => { throw new Error('This case opens no picker'); };
        const port = createInputTypePickerPort({ resolveType: () => null, canOpenPicker: () => true, canOpenHostPicker: () => true,
            openPicker: unopened, openHostPicker: unopened });
        const render = (value: JsonValue | undefined) => consumer === 'workflow'
            ? <WorkflowRunInputs fields={projectWorkflowRunInputFields({
                definition: { defaults: {}, blocks: [] }, inputs: typed, values: value === undefined ? {} : { token: value } })}
                values={value === undefined ? {} : { token: value }} rawTextValues={{}} onChangeText={() => {}} onChangeValue={() => {}}
                pending={false} machineId={null} serverId={serverId} prefix="secret" />
            : <HappierInputPickerProvider port={port}>{consumer === 'action'
                ? <ActionInputFields fields={[{ path: 'token', title: 'Token', widget: 'select', inputType, visible: true, required: true, disabled: false }]}
                    input={value === undefined ? {} : { token: value }} editable resolveFieldOptions={() => []} onPatch={() => {}} />
                : <WidgetSetupFieldRow entry={{ field: { path: 'token', title: 'Token', widget: 'select', inputType } }}
                    row={value === undefined ? { kind: 'needed' } : { kind: 'pinned', value: null, label: '' }} options={[]} optionsStatus="ready"
                    plainValue={value} phone={false} onChange={() => {}} testID="secret" />}</HappierInputPickerProvider>;
        const screen = await renderScreen(render(undefined));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('inputPicker.browse'));
        await screen.update(render({ ref, resourceRevision: 1 }));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Release token'));
        expect(screen.getTextContent()).not.toContain('inputPicker.browse');
        expect(screen.getTextContent()).not.toContain('release-token');
        await screen.unmount();
    });

    it('says the chosen usage period in words', async () => {
        const { projectWorkflowRunInputFields } = await import('@/sync/domains/workflows/workflowAuthoring');
        const { serverId } = await connectHome();
        const typed: WorkflowInputDefinition[] = [{ name: 'usage', valueType: 'json', required: true, inputType: { hostType: 'usageQuery' } }];
        rpc.action.mockResolvedValue({ actionId: 'workflow.run.start', fieldPath: 'usage', optionsSourceId: 'host-input:usageQuery', options: [] });
        const values = { usage: { period: { relative: '7days' } } };
        const screen = await renderScreen(<WorkflowRunInputs values={values} rawTextValues={{}} prefix="period"
            fields={projectWorkflowRunInputFields({ definition: { defaults: {}, blocks: [] }, inputs: typed, values })}
            onChangeText={() => {}} onChangeValue={() => {}} pending={false} machineId={null} serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('usage.last7Days'));
        expect(screen.getTextContent()).not.toContain('inputPicker.browse');
        await screen.unmount();
    });

    it('reads Workflow Action block options once on open and again only when a declared operand changes', async () => {
        const { serverId } = await mount();
        const inputType = { pluginId: 'happier.deploy.fixture', localId: 'environment' };
        const actionId = formatQualifiedPluginActionId({ pluginId: inputType.pluginId, localId: 'inspect' });
        const catalog: readonly WorkflowActionSpec[] = [{
            id: actionId, title: 'Inspect',
            inputHints: { fields: [{ path: 'environment', title: 'Environment', widget: 'select', inputType,
                optionsDraftDependencies: ['project.id'] }] },
        }];
        const block = (projectId: string, description: string): WorkflowActionLeafV1 => ({
            id: 'inspect', kind: 'action', actionId,
            input: {
                project: { kind: 'literal', value: { id: projectId } },
                description: { kind: 'literal', value: description },
            },
        });
        const fieldPath = 'environment';
        const options = [{ value: 'production', label: 'Production' }];
        rpc.action.mockResolvedValue({ actionId, fieldPath, optionsSourceId: null, options });
        const hook = await renderHook(({ enabled, projectId, description }) => {
            const { requests } = readWorkflowActionFieldRequests({ blocks: [block(projectId, description)] }, catalog);
            return useInputFieldOptions({ requests, enabled, serverId, machineId: 'input-relay' });
        }, { initialProps: { enabled: false, projectId: 'one', description: 'initial' } });

        expect(rpc.action).not.toHaveBeenCalled();
        await hook.rerender({ enabled: true, projectId: 'one', description: 'initial' });
        await waitForHomeGovernance(() => expect(hook.getCurrent().snapshot[0]).toMatchObject({ status: 'ready', options }));
        expect(rpc.action).toHaveBeenCalledTimes(1);
        expect(rpc.action).toHaveBeenLastCalledWith(expect.objectContaining({
            actionId, fieldPath, draftInput: { machineId: 'input-relay', project: { id: 'one' } },
        }));

        await hook.rerender({ enabled: true, projectId: 'one', description: 'unrelated edit' });
        await flushHookEffects();
        expect(rpc.action).toHaveBeenCalledTimes(1);

        await hook.rerender({ enabled: true, projectId: 'two', description: 'unrelated edit' });
        await waitForHomeGovernance(() => expect(rpc.action).toHaveBeenCalledTimes(2));
        expect(rpc.action).toHaveBeenLastCalledWith(expect.objectContaining({
            actionId, fieldPath, draftInput: { machineId: 'input-relay', project: { id: 'two' } },
        }));
    });

    it('coalesces demanded reads, ignores free text, retains options during refresh, and cancels on last release', async () => {
        const { serverId } = await mount();
        rpc.action.mockResolvedValue(reply);
        const field = { path: 'channels', optionsSourceId: 'notifications.channels.available' };
        type Props = { enabled: boolean; instructions: string; revision: string };
        const hook = await renderHook((props: Props) => useInputFieldOptions({
            requests: [{ field, draftInput: { instructions: props.instructions } }],
            enabled: props.enabled, serverId, refreshKey: props.revision,
        }), { initialProps: { enabled: false, instructions: '', revision: 'one' } });
        expect(rpc.action).not.toHaveBeenCalled();
        await hook.rerender({ enabled: true, instructions: '', revision: 'one' });
        await waitForHomeGovernance(() => expect(hook.getCurrent().resolveOptions(field)).toEqual(reply.options));
        const options = hook.getCurrent().resolveOptions(field);
        await hook.rerender({ enabled: true, instructions: 'typing', revision: 'one' });
        expect(hook.getCurrent().resolveOptions(field)).toBe(options);
        expect(rpc.action).toHaveBeenCalledTimes(1);
        let settle: ((value: typeof reply) => void) | undefined;
        rpc.action.mockImplementation(() => new Promise<typeof reply>((resolve) => { settle = resolve; }));
        await hook.rerender({ enabled: true, instructions: 'typing', revision: 'two' });
        expect(hook.getCurrent().resolveOptions(field)).toBe(options);
        await waitForHomeGovernance(() => expect(rpc.action).toHaveBeenCalledTimes(2));
        const signal = rpc.actionSignals.at(-1);
        expect(signal?.aborted).toBe(false);
        await hook.unmount();
        expect(signal?.aborted).toBe(true);
        settle?.(reply);
    });
});
