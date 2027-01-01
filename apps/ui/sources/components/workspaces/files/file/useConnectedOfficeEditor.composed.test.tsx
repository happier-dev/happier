import { afterEach, expect, it, vi } from 'vitest';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { ACTION_OPERATION_RPC_METHODS_V1, ActionOperationSnapshotV1Schema, type ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { OFFICE_EDITOR_AWAITING_READ_PHASE, OFFICE_EDITOR_HOLDER_READ_PHASE, OFFICE_EDITOR_OPEN } from '@happier-dev/plugins-office-editor';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { MACHINE_RPC_UNREACHABLE_ERROR_CODE } from '@happier-dev/protocol/rpc/errors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance as waitFor } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

import { setRuntimeFetch } from '@/utils/system/runtimeFetch';

import { useConnectedOfficeEditor } from './useConnectedOfficeEditor';
import { resolveConnectedEditorView } from './connectedEditor/connectedEditorView';

const daemonRpc = vi.hoisted(() => vi.fn());
const platform = vi.hoisted(() => ({ os: 'web' }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(daemonRpc));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Platform: { get OS() { return platform.os; } },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const action = OFFICE_EDITOR_OPEN;
const actionId = buildQualifiedPluginContributionKey(action);
const review = { title: 'Board notes.docx', destination: 'https://office.example' };
const recordedReview = { ...review, destination: new URL(review.destination).href };
const connection = { ...review, selection: { service: { pluginId: action.pluginId, localId: 'collabora' }, accountId: 'work-editor' } };
const launch = { editorUrl: 'https://office.example/editor', form: { access_token: 'private-frame-token', access_token_ttl: '300', ui_defaults: 'TextSidebar=false' } };
const openedEdition = { revision: 'file-original', sha256: 'a'.repeat(64) };
const savedEdition = { revision: 'file-saved', sha256: 'b'.repeat(64) };
const serverIdentityId = 'srv_office_editor';
const accountId = 'office-requester';
const machineId = 'office-machine';

afterEach(async () => {
    standardCleanup();
    platform.os = 'web';
    actionOperationStore.reset();
    daemonRpc.mockReset();
    await homes.reset();
});

type GuestOperation = {
    snapshot: ActionOperationSnapshotV1 | null;
    terminal: Promise<ActionOperationSnapshotV1 | null>;
    unavailable?: true;
    refusedRead?: string;
    accessClass?: 'restricted';
};

function operationSnapshot(
    requestId: string,
    override: Partial<ActionOperationSnapshotV1> = {},
    operationId = 'document-operation',
    observedAccountId = accountId,
) {
    return ActionOperationSnapshotV1Schema.parse({
        version: 1, operationId, revision: 2, actionId, state: 'succeeded',
        scope: { accountId: observedAccountId, machineId }, requestId,
        title: 'Open editor', createdAt: 1, startedAt: 2, settledAt: 3, cancellation: 'supported',
        result: { kind: 'saved', edition: savedEdition, review: recordedReview },
        ...override,
    });
}

async function arrange(value: unknown, guest?: GuestOperation) {
    const serverId = resolveServerProfileScopeIdForIdentifier(await homes.addHome({
        name: 'Office Home', serverUrl: 'https://office-home.test', serverIdentityId, accountId,
        currentAccount: true, accountEncryptionMode: 'plain',
    }));
    homes.answer(serverId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']}`, {
        body: { availabilityCursor: 1, snapshots: [], inventoryComplete: true, releases: [] },
    });
    homes.answer(serverId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']}`, {
        body: { availabilityCursor: 1, pluginIds: [], failedPluginIds: [], intentReads: [{
            pluginId: action.pluginId,
            response: { availabilityCursor: 1, hostingCapability: { enabled: false },
                intent: null, release: null, uiArtifacts: [], packageAssets: [] },
        }] },
    });
    const admitted = createDeferred<string>();
    const joining = createDeferred<void>();
    const custodian = guest ? { accountId: 'computer-owner', displayName: 'Computer owner' } : undefined;
    const access = custodian ? { custodian, accessClass: guest?.accessClass ?? 'full' as const } : {};
    const requests: unknown[] = [];
    let launched: ActionOperationSnapshotV1 | null = null;
    await answerExternalActionAccountForHome(homes, serverId, { actionId: 'action.invoke', tokenEpoch: 0, machineId, ...access,
        installationId: 'office-machine-installation',
        failure: result => guest?.unavailable
            ? { errorCode: MACHINE_RPC_UNREACHABLE_ERROR_CODE, error: 'Machine unreachable', effectAttempted: false }
            : result && typeof result === 'object' && 'errorCode' in result
                ? { errorCode: String(result.errorCode), error: 'Refused', effectAttempted: false } : null,
        async execute(input, context) {
            requests.push(input);
            if (!context.requestId) throw new Error('The original request must have an identity');
            admitted.resolve(context.requestId);
            const answer = await value;
            // The computer keeps the operation's record before it answers with an editor.
            if (answer === launch) launched = operationSnapshot(context.requestId, {
                state: 'running', revision: 1, settledAt: undefined, result: undefined,
            });
            return answer;
        },
    });
    await answerExternalActionAccountForHome(homes, serverId, { actionId: 'action.operations.list', tokenEpoch: 0,
        machineId, ...access, installationId: 'office-machine-installation', requesterInvocation: 'optional',
        execute: () => ({ items: [guest ? guest.snapshot : launched].filter(item => item !== null), nextCursor: null }) });
    const stopped = createDeferred<unknown>();
    await answerExternalActionAccountForHome(homes, serverId, { actionId: 'action.operations.cancel', tokenEpoch: 0,
        machineId, ...access, installationId: 'office-machine-installation', requesterInvocation: 'optional',
        execute(input) { stopped.resolve(input); return { kind: 'requested' }; } });
    await answerExternalActionAccountForHome(homes, serverId, { actionId: 'action.operations.get', tokenEpoch: 0,
        machineId, ...access, installationId: 'office-machine-installation', requesterInvocation: 'optional',
        failure: () => guest?.refusedRead ? { errorCode: guest.refusedRead, error: 'Refused', effectAttempted: false } : null,
        async execute() {
            if (guest?.refusedRead) { joining.resolve(); return null; }
            if (!guest) return await new Promise(() => {});
            joining.resolve();
            const operation = await guest.terminal;
            return operation ? { kind: 'found', operation } : { kind: 'not_found' };
        } });
    await publishMachineInventoryForTest({ serverId, accountId }, [
        createHydratedPlainMachineFixture({ id: machineId, accountId, machine: {
            active: true, activeAt: Date.now(),
            ...(custodian ? { accessClass: guest?.accessClass ?? 'full', access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready' } } : {}),
        } }),
    ]);
    // The test Home supplies HTTP answers; publish the applied App runtime the opening view belongs to.
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    expect(getActiveServerAccountScope()).toEqual({ serverId, accountId });
    const declaration = PluginProjectedActionV2Schema.parse({ id: action.localId, pluginId: action.pluginId,
        title: 'Open editor', scopes: ['global', 'machine'], surfaces: ['ui'], execution: { target: 'daemon' },
        confirmation: { title: { key: 'plugins.officeEditor.open', fallback: 'Open this file in the connected editor?' }, mountedReview: 'exact_input' },
        dangerLevel: 'writesLocal', readOnly: false, occurrenceId: 'office:current', available: true, operation: { version: 1, visibility: 'activity', progress: 'reported', cancellation: 'supported',
            presentation: { onStart: 'current' } } });
    daemonRpc.mockImplementation(async (request: { method: string; machineId: string; payload?: unknown }) => {
        expect(request.machineId).toBe(machineId);
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { protocolVersion: 1, projection: { v: 2, generation: 1, actionsById: {
                [actionId]: { ...declaration, executionOrigin: { serverIdentityId,
                    materializationRef: { machineId, pluginId: action.pluginId, materializationId: 'current' } } },
            } } };
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
            return { ok: true, inputSchema: { type: 'object' }, outputSchema: { type: 'object' } };
        }
        if (request.method === ACTION_OPERATION_RPC_METHODS_V1.cancel) {
            stopped.resolve(request.payload);
            return { kind: 'requested' };
        }
        throw new Error(`Unanswered Machine request: ${request.method}`);
    });
    const withdraw = publishCommittedAppShellPluginUiProjection(() => EMPTY_PLUGIN_UI_PROJECTION);
    const input = {
        serverId, accountId, machineId, parentOrigin: 'https://app.example', edition: openedEdition, authorName: 'Alice Kiln', canDownload: true,
        source: { kind: 'workspaceFile', workspaceId: 'workspace', machineId, path: 'Board notes.docx' } as const,
    };
    const publish = (requestId: string, operationId: string, observedAccountId = accountId,
        override?: Partial<ActionOperationSnapshotV1>) => actionOperationStore.mergeSnapshots({
        serverId, snapshotComplete: true,
        snapshots: [operationSnapshot(requestId, override, operationId, observedAccountId)],
    });
    return { admitted, joining, requests, input, publish, stopped, withdraw };
}

it('keeps acceptance in the opening view and follows only its original requester operation after closing the frame', async () => {
    const fixture = await arrange(launch);
    const caller = await renderHook(useConnectedOfficeEditor, { initialProps: fixture.input });
    const secondView = await renderHook(useConnectedOfficeEditor, { initialProps: fixture.input });
    try {
        await act(async () => { await caller.getCurrent().open(connection); });
        expect(caller.getCurrent().state).toEqual({ kind: 'open', launch });
        expect(secondView.getCurrent().state).toEqual({ kind: 'idle' });
        const requestId = await fixture.admitted.promise;
        expect(fixture.requests).toMatchObject([{ action, input: { ...connection, source: fixture.input.source,
            edition: openedEdition, parentOrigin: fixture.input.parentOrigin, authorName: 'Alice Kiln', canDownload: true } }]);

        await act(async () => { caller.getCurrent().reportFrameEvent({ kind: 'failed', origin: 'https://other.example' }); });
        expect(caller.getCurrent().state).toEqual({ kind: 'open', launch });
        await act(async () => { caller.getCurrent().reportFrameEvent({ kind: 'loaded', origin: 'https://office.example' }); });
        await act(async () => { caller.getCurrent().close(); });
        expect(caller.getCurrent().state).toEqual({ kind: 'closing', review });
        await act(async () => { fixture.publish(requestId, 'other-account-operation', 'different-requester'); });
        expect(caller.getCurrent().state).toEqual({ kind: 'closing', review });
        // Workspace watch can publish the saved edition before the holder's final UNLOCK.
        await caller.rerender({ ...fixture.input, edition: savedEdition });
        expect(caller.getCurrent().state).toEqual({ kind: 'closing', review });
        await act(async () => { fixture.publish(requestId, 'document-operation'); });

        expect(caller.getCurrent().state).toEqual({ kind: 'ended', review: recordedReview, outcome: { kind: 'saved', edition: savedEdition } });
        expect(secondView.getCurrent().state).toEqual({ kind: 'idle' });
        expect(homes.requestsFor('/v1/actions/action.operations.cancel')).toHaveLength(0);
    } finally { fixture.withdraw(); }
});

it.each([
    ['the computer refuses the call', { errorCode: 'action_failed' }, 'cannotLoad'],
    ['the document is refused', { kind: 'refused', code: 'workspace_target_unavailable', edition: openedEdition, review: recordedReview }, 'cannotLoad'],
    ['the computer has no private address to give', { errorCode: 'office_editor_document_route_unavailable' }, 'unreachable'],
])('says the document did not open there when %s before the editor opened', async (_name, answer, why) => {
    const fixture = await arrange(answer);
    const hook = await renderHook(useConnectedOfficeEditor, { initialProps: fixture.input });
    try {
        await act(async () => { await hook.getCurrent().open(connection); });
        expect(resolveConnectedEditorView(hook.getCurrent().state)).toMatchObject({ kind: 'viewer', news: { kind: 'notOpened', why } });
    } finally { fixture.withdraw(); }
});

it("names the computer owner's permission when the Home refuses a guest before the computer is asked", async () => {
    const fixture = await arrange(launch, { snapshot: null, terminal: Promise.resolve(null) });
    homes.answer(fixture.input.serverId, `POST ${bindExternalActionExecutionAuthorizationHttpPathV1('action.invoke')}`, { status: 403, body: {
        error: 'credential_scope_denied',
        failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: 'machine_manage_required', httpStatus: null },
    } });
    const hook = await renderHook(useConnectedOfficeEditor, { initialProps: fixture.input });
    try {
        await act(async () => { await hook.getCurrent().open(connection); });
        expect(resolveConnectedEditorView(hook.getCurrent().state)).toEqual({ kind: 'viewer', news: { kind: 'notOpened', why: 'needsManage' } });
        expect(fixture.requests).toEqual([]);
    } finally { fixture.withdraw(); }
});

it('keeps the typed reason why a guest with Restricted access sends nothing to the computer', async () => {
    const fixture = await arrange(launch, { snapshot: null, terminal: Promise.resolve(null), accessClass: 'restricted' });
    const hook = await renderHook(useConnectedOfficeEditor, { initialProps: fixture.input });
    try {
        await act(async () => { await hook.getCurrent().open(connection); });
        expect(resolveConnectedEditorView(hook.getCurrent().state)).toMatchObject({ kind: 'viewer', news: { kind: 'notOpened',
            refusal: { code: 'requester_account_material_unavailable', cause: { nativeErrorReason: 'session_runs_without_requester_sign_in' } } } });
        expect(fixture.requests).toEqual([]);
    } finally { fixture.withdraw(); }
});

it('treats a replay receipt as an active editor elsewhere and binds settlement to the current source', async () => {
    const fixture = await arrange({ status: 'accepted', operationId: 'document-operation', machineId });
    const original = { ...fixture.input, source: { kind: 'artifact', artifactId: 'kept-result', revision: 5 } as const };
    const hook = await renderHook(useConnectedOfficeEditor, { initialProps: original });
    try {
        await act(async () => { await hook.getCurrent().open(connection); });
        expect(hook.getCurrent().state).toEqual({ kind: 'openElsewhere', review });
        expect(fixture.requests).toMatchObject([{ input: { source: original.source } }]);
        const oldRequestId = await fixture.admitted.promise;
        await hook.rerender({ ...fixture.input, source: { ...fixture.input.source, path: 'Next document.docx' } });
        expect(hook.getCurrent().state).toEqual({ kind: 'idle' });
        await act(async () => { fixture.publish(oldRequestId, 'document-operation'); });
        expect(hook.getCurrent().state).toEqual({ kind: 'idle' });
        await hook.rerender(original);
        expect(hook.getCurrent().state).toEqual({ kind: 'idle' });
        expect(homes.requestsFor('/v1/actions/action.operations.cancel')).toHaveLength(0);
    } finally { fixture.withdraw(); }
});

it('drops an admitted launch reply when the active Account changes before it arrives', async () => {
    const reply = createDeferred<typeof launch>();
    const fixture = await arrange(reply.promise);
    const hook = await renderHook(useConnectedOfficeEditor, { initialProps: fixture.input });
    let launched: Promise<void> | undefined;
    try {
        await act(async () => {
            launched = hook.getCurrent().open(connection);
            await Promise.race([fixture.admitted.promise, launched]);
        });
        expect(hook.getCurrent().state).toEqual({ kind: 'opening' });
        await act(async () => { await homes.switchAccount(fixture.input.serverId, 'next-account'); });
        expect(hook.getCurrent().state).toEqual({ kind: 'idle' });
        await act(async () => {
            reply.resolve(launch);
            await launched;
        });
        expect(hook.getCurrent().state).toEqual({ kind: 'idle' });
        expect(homes.requestsFor('/v1/actions/action.operations.cancel')).toHaveLength(0);
    } finally { fixture.withdraw(); }
});


it('goes on with the open editor when its suspended App tab is shown again', async () => {
    const fixture = await arrange(launch);
    let shown = true;
    const hook = await renderHook(useConnectedOfficeEditor, { initialProps: fixture.input,
        wrapper: ({ children }) => <RetainedPanelSurface isActive={shown} suspendWhenHidden>{children}</RetainedPanelSurface> });
    try {
        await act(async () => { await hook.getCurrent().open(connection); });
        await act(async () => { hook.getCurrent().reportFrameEvent({ kind: 'loaded', origin: 'https://office.example' }); });
        const requestId = await fixture.admitted.promise;
        shown = false;
        await hook.rerender();
        shown = true;
        await hook.rerender();
        expect(hook.getCurrent().state).toEqual({ kind: 'open', launch });
        await act(async () => { hook.getCurrent().close(); });
        expect(hook.getCurrent().state).toEqual({ kind: 'closing', review });
        await act(async () => { fixture.publish(requestId, 'document-operation'); });
        expect(hook.getCurrent().state).toMatchObject({ kind: 'ended', outcome: { kind: 'saved', edition: savedEdition } });
    } finally { fixture.withdraw(); }
});

it.each(['opening', 'open'] as const)('closes before loading while %s through the original operation', async stage => {
    const reply = createDeferred<typeof launch>();
    const fixture = await arrange(stage === 'open' ? launch : reply.promise);
    const hook = await renderHook(useConnectedOfficeEditor, { initialProps: fixture.input });
    let opened: Promise<void> | undefined;
    try {
        await act(async () => {
            opened = hook.getCurrent().open(connection);
            await fixture.admitted.promise;
            if (stage === 'open') await opened;
        });
        expect(hook.getCurrent().state.kind).toBe(stage);
        await act(async () => { hook.getCurrent().close(); });
        expect(resolveConnectedEditorView(hook.getCurrent().state)).toEqual({ kind: 'viewer', news: null });
        const requestId = await fixture.admitted.promise;
        await act(async () => {
            fixture.publish(requestId, 'document-operation', accountId, {
                revision: 1, state: 'running', settledAt: undefined, result: undefined,
            });
        });
        await act(async () => {
            reply.resolve(launch);
            await opened;
        });
        await expect(fixture.stopped.promise).resolves.toMatchObject({ operationId: 'document-operation' });
        expect(resolveConnectedEditorView(hook.getCurrent().state)).toEqual({ kind: 'viewer', news: null });
        await act(async () => {
            fixture.publish(requestId, 'document-operation', accountId, stage === 'opening'
                ? { state: 'cancelled', result: undefined }
                : { result: { kind: 'stopped', lastSave: 'none', edition: openedEdition, review: recordedReview } });
        });
        expect(hook.getCurrent().state).toMatchObject({ kind: 'ended', outcome: { kind: 'unchanged', edition: openedEdition } });
    } finally { reply.resolve(launch); fixture.withdraw(); }
});

it.each([
    [OFFICE_EDITOR_AWAITING_READ_PHASE, 'unreachable'],
    [OFFICE_EDITOR_HOLDER_READ_PHASE, 'cannotLoad'],
    [undefined, 'cannotLoad'],
] as const)('maps vendor failure to holder evidence from progress %s', async (phase, why) => {
    const fixture = await arrange(launch);
    const hook = await renderHook(useConnectedOfficeEditor, { initialProps: fixture.input });
    try {
        await act(async () => { await hook.getCurrent().open(connection); });
        const requestId = await fixture.admitted.promise;
        await act(async () => { hook.getCurrent().reportFrameEvent({ kind: 'failed', origin: 'https://office.example' }); });
        await act(async () => {
            fixture.publish(requestId, 'document-operation', accountId, {
                progress: phase ? { kind: 'phase', phase, label: 'Office editor', review: recordedReview } : undefined,
                result: { kind: 'stopped', lastSave: 'none', edition: openedEdition, review: recordedReview },
            });
        });
        expect(resolveConnectedEditorView(hook.getCurrent().state)).toEqual({ kind: 'viewer', news: { kind: 'notOpened', why } });
    } finally { fixture.withdraw(); }
});

it.each([
    { os: 'web', terminalAnswer: 'saved' },
    { os: 'ios', terminalAnswer: 'saved' },
    { os: 'web', terminalAnswer: 'empty List' },
    { os: 'web', terminalAnswer: 'lost reply during closing' },
    { os: 'web', terminalAnswer: 'terminal push after two lost replies' },
    { os: 'web', terminalAnswer: 'computer removed during closing' },
] as const)('keeps the $os editor open after a lost read and handles a $terminalAnswer close', async ({ os, terminalAnswer }) => {
    platform.os = os;
    const reply = createDeferred<typeof launch>();
    const terminal = createDeferred<ActionOperationSnapshotV1 | null>();
    const guest: GuestOperation = { snapshot: null, terminal: terminal.promise };
    const fixture = await arrange(reply.promise, guest);
    const hook = await renderHook(useConnectedOfficeEditor, { initialProps: fixture.input });
    const disconnect = createDeferred<void>();
    const afterClose = terminalAnswer !== 'saved' && terminalAnswer !== 'empty List';
    const lostReplies = terminalAnswer === 'terminal push after two lost replies' ? 2 : 1;
    const secondLost = createDeferred<void>();
    const get = vi.fn(async (input: Parameters<typeof homes.request>[0], init: Parameters<typeof homes.request>[1]) => {
        if (get.mock.calls.length > lostReplies) return homes.request(input, init);
        if (get.mock.calls.length === 2) await secondLost.promise;
        else await disconnect.promise;
        return afterClose ? Response.json({
            error: 'invalid_request',
            code: 'action_outcome_unknown',
            diagnostic: { reason: 'daemon_acknowledgement_lost' },
        }, { status: 502 }) : new Response(null, { status: 502 });
    });
    setRuntimeFetch((input, init) => new URL(String(input)).pathname === '/v1/actions/action.operations.get'
        ? get(input, init) : homes.request(input, init));
    try {
        await act(async () => {
            const opening = hook.getCurrent().open(connection);
            const requestId = await fixture.admitted.promise;
            guest.snapshot = operationSnapshot(requestId, {
                state: 'running', revision: 1, settledAt: undefined, result: undefined,
                progress: { kind: 'phase', phase: OFFICE_EDITOR_HOLDER_READ_PHASE, label: 'Office editor', review: recordedReview },
            });
            reply.resolve(launch);
            await opening;
        });
        const open = hook.getCurrent().state;
        expect(open.kind).toBe('open');
        await waitFor(() => expect(get).toHaveBeenCalledOnce());
        const deliverLostReply = async () => {
            disconnect.resolve();
            await get.mock.results[0]?.value;
        };
        if (!afterClose) {
            await act(deliverLostReply);
            expect(hook.getCurrent().state).toBe(open);
        }
        if (terminalAnswer === 'empty List') guest.snapshot = null;

        await act(async () => {
            hook.getCurrent().reportFrameEvent({ kind: 'loaded', origin: 'https://office.example' });
            await hook.getCurrent().close();
        });
        if (terminalAnswer !== 'empty List') {
            const closing = { kind: 'closing', review: recordedReview };
            expect(hook.getCurrent().state).toEqual(closing);
            const requestId = await fixture.admitted.promise;
            if (afterClose) {
                if (terminalAnswer === 'computer removed during closing') {
                    await act(async () => { await publishMachineInventoryForTest(fixture.input, []); });
                }
                await act(deliverLostReply);
                expect(hook.getCurrent().state).toEqual(closing);
            }
            if (terminalAnswer === 'terminal push after two lost replies') {
                await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
                await act(async () => {
                    secondLost.resolve();
                    await get.mock.results[1]?.value;
                });
                expect(hook.getCurrent().state).toEqual(closing);
                expect(get).toHaveBeenCalledTimes(2);
                await act(async () => { fixture.publish(requestId, 'document-operation'); });
                expect(get).toHaveBeenCalledTimes(2);
            } else {
                await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
                await act(async () => {
                    terminal.resolve(terminalAnswer === 'computer removed during closing' ? null : operationSnapshot(requestId));
                });
            }
        }
        const unconfirmed = terminalAnswer === 'empty List' || terminalAnswer === 'computer removed during closing';
        await waitFor(() => expect(hook.getCurrent().state).toEqual(unconfirmed
            ? { kind: 'unreachable', wasOpen: true }
            : { kind: 'ended', review: recordedReview, outcome: { kind: 'saved', edition: savedEdition } }));
        if (unconfirmed) expect(resolveConnectedEditorView(hook.getCurrent().state)).toEqual(
            { kind: 'viewer', news: { kind: 'unconfirmed' } });
        expect(homes.requestsFor('/v1/actions/action.operations.cancel')).toHaveLength(0);
    } finally {
        disconnect.resolve();
        secondLost.resolve();
        setRuntimeFetch((input, init) => homes.request(input, init));
        fixture.withdraw();
    }
});

it.each(['refused', 'missing'] as const)('claims nothing about the file when the status of an opened editor is %s', async status => {
    const reply = createDeferred<typeof launch>();
    const guest: GuestOperation = { snapshot: null, terminal: new Promise(() => {}),
        ...(status === 'refused' && { refusedRead: 'machine_share_sync_pending' }) };
    const fixture = await arrange(reply.promise, guest);
    const hook = await renderHook(useConnectedOfficeEditor, { initialProps: fixture.input });
    try {
        await act(async () => {
            const opening = hook.getCurrent().open(connection);
            const requestId = await fixture.admitted.promise;
            if (status === 'refused') guest.snapshot = operationSnapshot(requestId, {
                state: 'running', revision: 1, settledAt: undefined, result: undefined,
            });
            reply.resolve(launch);
            await opening;
        });
        if (status === 'refused') {
            await act(async () => { await fixture.joining.promise; });
            await act(async () => { hook.getCurrent().reportFrameEvent({ kind: 'loaded', origin: 'https://office.example' }); });
        }
        expect(hook.getCurrent().state).toEqual({ kind: 'open', launch });
        // 'missing' closes before the frame said that it loaded.
        await act(async () => { await hook.getCurrent().close(); });
        await waitFor(() => expect(resolveConnectedEditorView(hook.getCurrent().state)).toEqual(
            { kind: 'viewer', news: { kind: 'unconfirmed' } }));
    } finally { fixture.withdraw(); }
});

it('closes on a guest phone after a holder read without pushed progress and receives the save', async () => {
    platform.os = 'ios';
    const reply = createDeferred<typeof launch>();
    const terminal = createDeferred<ActionOperationSnapshotV1>();
    const guest: GuestOperation = { snapshot: null, terminal: terminal.promise };
    const fixture = await arrange(reply.promise, guest);
    const hook = await renderHook(useConnectedOfficeEditor, { initialProps: fixture.input });
    try {
        await act(async () => {
            const opening = hook.getCurrent().open(connection);
            const requestId = await fixture.admitted.promise;
            guest.snapshot = operationSnapshot(requestId, {
                state: 'running', revision: 1, settledAt: undefined, result: undefined,
                progress: { kind: 'phase', phase: OFFICE_EDITOR_AWAITING_READ_PHASE, label: 'Office editor', review: recordedReview },
            });
            reply.resolve(launch);
            await opening;
            await fixture.joining.promise;
        });
        expect(hook.getCurrent().state.kind).toBe('open');
        const requestId = await fixture.admitted.promise;
        guest.snapshot = operationSnapshot(requestId, {
            state: 'running', revision: 2, settledAt: undefined, result: undefined,
            progress: { kind: 'phase', phase: OFFICE_EDITOR_HOLDER_READ_PHASE, label: 'Office editor', review: recordedReview },
        });
        await act(async () => { await hook.getCurrent().close(); });
        expect(hook.getCurrent().state).toEqual({ kind: 'closing', review: recordedReview });
        await act(async () => { terminal.resolve(operationSnapshot(requestId, { revision: 3 })); });
        await waitFor(() => expect(hook.getCurrent().state).toMatchObject({ kind: 'ended', outcome: { kind: 'saved', edition: savedEdition } }));
        expect(homes.requestsFor('/v1/actions/action.operations.cancel')).toHaveLength(0);
    } finally { fixture.withdraw(); }
});

it('stops the guest operation whose launch arrives after Close during Opening without a push', async () => {
    const reply = createDeferred<typeof launch>();
    const terminal = createDeferred<ActionOperationSnapshotV1>();
    const guest: GuestOperation = { snapshot: null, terminal: terminal.promise };
    const fixture = await arrange(reply.promise, guest);
    const hook = await renderHook(useConnectedOfficeEditor, { initialProps: fixture.input });
    try {
        let opening: Promise<void> | undefined;
        await act(async () => {
            opening = hook.getCurrent().open(connection);
            await fixture.admitted.promise;
        });
        const requestId = await fixture.admitted.promise;
        await act(async () => { await hook.getCurrent().close(); });
        // The controller learns of the operation only as it accepts the original request.
        guest.snapshot = operationSnapshot(requestId, { state: 'running', revision: 1, settledAt: undefined, result: undefined });
        await act(async () => { reply.resolve(launch); await opening; });
        await waitFor(() => expect(homes.requestsFor('/v1/actions/action.operations.cancel')).toHaveLength(1));
        await expect(fixture.stopped.promise).resolves.toMatchObject({ operationId: 'document-operation' });
        await act(async () => { terminal.resolve(operationSnapshot(requestId, { state: 'cancelled', result: undefined })); });
        await waitFor(() => expect(hook.getCurrent().state).toMatchObject({ kind: 'ended', outcome: { kind: 'unchanged', edition: openedEdition } }));
    } finally { fixture.withdraw(); }
});

it('opens again on Retry after the computer went away, and a late first opening leaves the second alone', async () => {
    const fixture = await arrange(launch, { snapshot: null, terminal: new Promise(() => {}) });
    const hook = await renderHook(useConnectedOfficeEditor, { initialProps: fixture.input });
    let lost = false;
    setRuntimeFetch(async (input, init) => {
        const answer = await homes.request(input, init);
        if (new URL(String(input)).pathname !== '/v1/actions/action.invoke' || lost) return answer;
        lost = true;
        return Response.json({
            error: 'invalid_request',
            code: 'action_outcome_unknown',
            diagnostic: { reason: 'daemon_acknowledgement_lost' },
        }, { status: 502 });
    });
    try {
        await act(async () => { await hook.getCurrent().open(connection); });
        const firstRequestId = await fixture.admitted.promise;
        await waitFor(() => expect(homes.requestsFor('/v1/actions/action.operations.list')).toHaveLength(1));
        expect(resolveConnectedEditorView(hook.getCurrent().state)).toEqual(
            { kind: 'viewer', news: { kind: 'notOpened', why: 'cannotLoad' } });

        await act(async () => { await hook.getCurrent().open(connection); });
        expect(hook.getCurrent().state).toEqual({ kind: 'open', launch });
        for (const late of [{ state: 'running', revision: 1, settledAt: undefined, result: undefined } as const, {}]) {
            await act(async () => { fixture.publish(firstRequestId, 'late-operation', accountId, late); });
            expect(hook.getCurrent().state).toEqual({ kind: 'open', launch });
        }
        expect(homes.requestsFor('/v1/actions/action.operations.cancel')).toHaveLength(0);
    } finally {
        setRuntimeFetch((input, init) => homes.request(input, init));
        fixture.withdraw();
    }
});

it('ends as unchanged after a definite unreachable response to an opening the guest closed', async () => {
    const reply = createDeferred<typeof launch>();
    const fixture = await arrange(reply.promise, { snapshot: null, terminal: new Promise(() => {}), unavailable: true });
    const hook = await renderHook(useConnectedOfficeEditor, { initialProps: fixture.input });
    try {
        let opening: Promise<void> | undefined;
        await act(async () => {
            opening = hook.getCurrent().open(connection);
            await fixture.admitted.promise;
        });
        await act(async () => { await hook.getCurrent().close(); });
        await act(async () => { reply.resolve(launch); await opening; });
        expect(hook.getCurrent().state).toMatchObject({ kind: 'ended', outcome: { kind: 'unchanged', edition: openedEdition } });
    } finally { fixture.withdraw(); }
});
