import 'fake-indexeddb/auto';
import * as React from 'react';
import { Text, View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionListSourceFixture, createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { getServerProfileById, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { storage } from '@/sync/domains/state/storage';
import type { InputFieldOptionsState } from './inputFieldOptionsStore';
import { recordMachineRequestFailed } from '@/sync/domains/machines/reachability/machineReachability';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { readBuiltinWidgetDescriptorV1 } from '@happier-dev/protocol/widgets/builtinWidgetDescriptorV1';
import { V2SessionRecordSchema } from '@happier-dev/protocol/sessions/control/contract';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionAccessFixture, createSessionFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { InputOptionSchema } from '@happier-dev/protocol/inputs';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import { workflowInputToFieldHint } from '@happier-dev/protocol/workflows/workflowV1';
import { captureWorkflowDiscussionV1 } from '@happier-dev/protocol/workflows/workflowDiscussionCaptureV1';
import { DiscussionOpenedMessageV1Schema } from '@happier-dev/protocol/discussions/actions';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { SESSION_CONSUMPTION_REPLACE_EVENT, SessionConsumptionReplaceV1Schema } from '@happier-dev/protocol/sessions';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { useActionFieldOptionsForMachine } from './useSessionActionFieldOptions';
import { ReviewEngineListItemSchema } from '@happier-dev/protocol/reviews/reviewEngines';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { InputFieldHintSchema } from '@happier-dev/protocol/inputs/inputFields';
import { normalizePluginActionInputHintsV2, PluginActionContributionV2Schema } from '@happier-dev/protocol/plugins/actions/v2';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';

// Hoist the physical transport before cross-package imports can capture Socket.IO.
vi.mock('socket.io-client', async importOriginal => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
installApprovalCommonModuleMocks({ text: async () => vi.importActual<typeof import('@/text')>('@/text') });
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const rpc = vi.hoisted(() => ({ read: vi.fn() }));
const optionsBoundaries = new Map<string, Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>>>();
async function requestOptions(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = new URL(String(input));
    return await optionsBoundaries.get(url.origin)?.handle(url, init) ?? harness.request(input, init);
}
installDisconnectedServerSocketBoundary(socket => {
    vi.mocked(socket.connect).mockImplementation(() => {
        socket.connected = true;
        for (const listener of socket.listeners('connect')) listener();
        return socket;
    });
    vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, payload) => {
        if (event === SESSION_CONSUMPTION_REPLACE_EVENT) return { ok: true, ...SessionConsumptionReplaceV1Schema.parse(payload) };
        if (event !== 'rpc-call') throw new Error(`Unexpected options transport event: ${event}`);
        throw new Error('Native contributed options must use the private Account HTTP carrier');
    });
});
const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { useInputFieldOptions } = await import('./useInputFieldOptions');
const { scopedHomeActionExecutor, resetScopedHomeActionExecutorsForTests } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
const { repositoryInputTypeRef } = await import('../../../../../../packages/plugin-sdk/examples/public-authoring/inputTypes');
let disposeModuleLoader: (() => void) | undefined;
beforeEach(async () => { await harness.reset(); rpc.read.mockReset(); optionsBoundaries.clear(); resetScopedHomeActionExecutorsForTests();
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    // The scoped socket's authenticated readiness probe uses the raw network boundary,
    // distinct from the Home harness's scoped Action/row request adapters.
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        const home = harness.findByServerUrl(url.origin);
        if (url.pathname !== '/v1/auth/ping' || !home) return requestOptions(input, init);
        return Response.json(new Headers(init?.headers).get('Authorization') === `Bearer ${home.token}` ? { ok: true } : { error: 'unauthorized' },
            { status: new Headers(init?.headers).get('Authorization') === `Bearer ${home.token}` ? 200 : 401 });
    });
    disposeModuleLoader = await installRealActionExecutorModuleLoader();
});
afterEach(async () => {
    standardCleanup(); disposeModuleLoader?.(); disposeModuleLoader = undefined;
    const { resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    resetRuntimeFetch();
});
const field = { path: 'repository', inputType: repositoryInputTypeRef };
const periodField = { path: 'period', inputType: { hostType: 'usageQuery', field: 'period' } } as const;

function captureParticipantDraft(serverId: string) {
    const discussion = { serverId, discussionId: 'captured-discussion' };
    return captureWorkflowDiscussionV1({ discussion, messageIds: ['answer'], choices: [{ messageId: 'answer', role: 'step' }] }, [DiscussionOpenedMessageV1Schema.parse({
        id: 'answer', seq: 1, discussionId: discussion.discussionId, localId: null, authorAccountId: null, accountActor: null,
        producerV1: { v: 1, kind: 'agent', sessionId: 'source-agent' },
        content: { v: 1, parts: [{ t: 'text', text: 'Captured answer' }] }, mentionedAccountIds: [], createdAt: 1,
        messageRef: { kind: 'discussion', discussion, messageId: 'answer' },
    })]);
}
const participantField = workflowInputToFieldHint(captureParticipantDraft('capture-home').definition!.inputs[0]!);
function DraftParticipantOptionsProbe(props: Readonly<{ serverId: string; machineId: string | null }>) {
    const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
    const options = useInputFieldOptions({ serverId: props.serverId, machineId: props.machineId,
        enabled: !!binding, accountLifetime: binding, requests: [{ field: participantField, draftInput: {} }] });
    const state = options.state(participantField);
    return <View testID="draft-participant.options" accessibilityLabel={state.status} accessibilityHint={state.errorCode} />;
}

function MixedOptionsProbe(props: Readonly<{ serverId: string; workflow: string; observePeriod(state: InputFieldOptionsState): void }>) {
    const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
    const consumer = { kind: 'workflow' as const, workflow: props.workflow };
    const options = useInputFieldOptions({ serverId: props.serverId, enabled: !!binding, accountLifetime: binding,
        requests: [field, periodField].map(field => ({ field, consumer, draftInput: { period: {} } })) });
    const period = options.state(periodField);
    props.observePeriod(period);
    return <View testID="mixed.options" accessibilityLabel={options.state(field).status} accessibilityHint={options.resolveOptions.pickerContext?.machineId ?? undefined}>
        {period.options.map(option => <Text key={option.label}>{option.label}</Text>)}
        {options.state(field).options.map(option => <Text key={option.label}>{option.label}</Text>)}
    </View>;
}

function OptionsProbe(props: Readonly<{ serverId: string; workflow: string; restricted?: boolean;
    visible?: boolean; query?: string; cursor?: string;
    requestField?: typeof field;
    observe?: (options: ReturnType<typeof useInputFieldOptions>) => void }>) {
    const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
    const selectedField = props.restricted ? { ...field, options: [
        { value: { repositoryId: 'example/review-assistant' }, label: 'Authored repository' },
        { value: { repositoryId: 'outside-resource' }, label: 'Outside Resource' },
    ] } : field;
    const options = useInputFieldOptions({ serverId: props.serverId, machineId: 'controller-a', enabled: !!binding && props.visible !== false, accountLifetime: binding,
        requests: [{ field: props.requestField ?? selectedField, consumer: { kind: 'workflow', workflow: props.workflow }, draftInput: {},
            ...(props.query === undefined ? {} : { query: props.query }), ...(props.cursor === undefined ? {} : { cursor: props.cursor }) }] });
    const state = options.state(selectedField);
    props.observe?.(options);
    return <View testID="native-field.options" accessibilityLabel={state.status} accessibilityHint={state.errorCode}>
        {state.options.map(option => <Text key={option.label}>{option.label}</Text>)}
    </View>;
}

const platformActionId = 'happier.deploy.vercel/actions/targets-inspect-v1';
const platformField = { path: 'providerEnvironment', optionsDraftDependencies: ['projectId'],
    inputType: { pluginId: 'happier.deploy.vercel', localId: 'provider-environment' } };
function PlatformOptionsProbe(props: Readonly<{ serverId: string; draftInput: Record<string, unknown>; cursor?: string;
    hostedDeploymentTarget?: Parameters<typeof useInputFieldOptions>[0]['hostedDeploymentTarget'];
}>) {
    const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
    const options = useInputFieldOptions({ serverId: props.serverId,
        ...(props.hostedDeploymentTarget ? { hostedDeploymentTarget: props.hostedDeploymentTarget } : { machineId: 'controller-a' }),
        enabled: !!binding, accountLifetime: binding,
        requests: [{ actionId: platformActionId, field: platformField, draftInput: props.draftInput,
            ...(props.cursor ? { query: 'selected', cursor: props.cursor } : {}) }] });
    return <View testID="platform.options" accessibilityLabel={options.state(platformField).status}
        accessibilityHint={options.state(platformField).errorCode}>
        {options.state(platformField).options.map(option => <Text key={option.label}>{option.label}</Text>)}
    </View>;
}

function NativeSessionOptionsProbe(props: Readonly<{ serverId: string }>) {
    const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
    const definition = { kind: 'builtin' as const, id: 'local_services' };
    const field = readBuiltinWidgetDescriptorV1(definition)!.inputs!.fields[0]!;
    const consumer = { kind: 'widget' as const, surface: { serverId: props.serverId, accountId: 'viewer',
        owner: { kind: 'project' as const, projectId: 'project' } }, definition };
    const options = useInputFieldOptions({ serverId: props.serverId, enabled: !!binding, accountLifetime: binding,
        requests: [{ field, consumer, draftInput: {} }] });
    const state = options.state(field);
    return <View testID="native-session.options" accessibilityLabel={state.status} accessibilityHint={state.errorCode}>
        {state.options.map(option => <Text key={option.label}>{option.label}</Text>)}
    </View>;
}

function SavedSessionOptionsProbe(props: Readonly<{ serverId: string; sessionId: string; asksOnlyForSaved: boolean }>) {
    const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
    const definition = { kind: 'builtin' as const, id: 'session_summary' };
    const field = readBuiltinWidgetDescriptorV1(definition)!.inputs!.fields[0]!;
    const saved = { serverId: props.serverId, sessionId: props.sessionId };
    const consumer = { kind: 'widget' as const, surface: { serverId: props.serverId, accountId: 'viewer', owner: { kind: 'home' as const } }, definition };
    const options = useInputFieldOptions({ serverId: props.serverId, enabled: !!binding, accountLifetime: binding,
        requests: [{ field, consumer, draftInput: { session: saved }, ...(props.asksOnlyForSaved ? { values: [saved] } : {}) }] });
    const state = options.state(field, props.asksOnlyForSaved ? { consumer, draftInput: { session: saved }, values: [saved] } : undefined);
    return <View testID="saved-session.options" accessibilityLabel={state.status} accessibilityHint={state.errorCode}>
        {state.options.map(option => <Text key={option.label}>{option.label}</Text>)}
    </View>;
}

function NativePeriodOptionsProbe(props: Readonly<{ serverId: string; observe(state: InputFieldOptionsState): void }>) {
    const definition = { kind: 'builtin' as const, id: 'usage_flow' };
    const options = useInputFieldOptions({ serverId: props.serverId, enabled: true,
        requests: [{ field: periodField, consumer: { kind: 'widget', surface: { serverId: props.serverId,
            accountId: 'viewer', owner: { kind: 'home' } }, definition }, draftInput: { period: { relative: '30days' } } }] });
    const state = options.state(periodField);
    props.observe(state);
    return null;
}

async function createTypedWorkflow(serverId: string, accountId: string, definitionId = '00000000-0000-4000-8000-000000000051', mixed = false) {
    const home = getServerProfileById(serverId);
    if (!home?.serverIdentityId) throw new Error('Expected the options Home identity');
    // Exercise the current private Account HTTP carrier, including its real crypto.
    optionsBoundaries.set(new URL(home.serverUrl).origin, await createExternalActionAccountHttpBoundary({
        serverUrl: home.serverUrl, serverIdentityId: home.serverIdentityId, accountId,
        machineId: 'controller-a', actionId: 'action.options.resolve', tokenEpoch: 0,
        execute: (input, context) => {
            expect(context.invocation).toEqual({ caller: { kind: 'host' }, surface: 'ui', authority: 'present_user' });
            return rpc.read({ serverUrl: home.serverUrl, accountId, input, ...context });
        },
    }));
    const machine = createPlainMachineRowFixture({ id: 'controller-a', accountId });
    harness.answer(serverId, 'GET /v1/machines/controller-a', { body: { machine } });
    harness.answer(serverId, 'GET /v1/machines', { body: [machine] });
    const result = await scopedHomeActionExecutor({ serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId })('workflow.definition.create', {
        definitionId, definition: { version: 1, inputs: [{ name: 'repository', valueType: 'json', required: true, inputType: repositoryInputTypeRef },
            ...(mixed ? [{ name: 'period', valueType: 'json' as const, required: true, inputType: periodField.inputType }] : [])],
            defaults: {}, blocks: [{ kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] }, result: { kind: 'text' } }] },
        metadata: { title: 'Input fixture' },
    }, { surface: 'ui', authority: 'present_user', serverId, runtimeAccountId: accountId });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(harness.artifacts(serverId).list()).toHaveLength(1);
    return definitionId;
}
function reply(label: string) {
    return { actionId: 'workflow.run.start', fieldPath: field.path,
        optionsSourceId: `plugin-input:${repositoryInputTypeRef.pluginId}/${repositoryInputTypeRef.localId}`,
        options: [{ value: { repositoryId: 'example/review-assistant' }, label }] };
}

describe('qualified input field options scope', () => {
    it('opens a host form\'s contributed picker without asking for a list nobody can admit', async () => {
        const recipientField = { path: 'channel', inputType: { pluginId: 'happier.channels', localId: 'notification-destination' } };
        const serverId = await harness.addHome({ name: 'Recipient', serverUrl: 'https://recipient-options.test', accountId: 'viewer' });
        const readStates: InputFieldOptionsState[] = [];
        let target: unknown;
        function RecipientProbe() {
            const { binding } = useServerCredentialAccountScopeBinding(serverId);
            // The host's own form: neither an Action nor a consumer names this field.
            const options = useInputFieldOptions({ serverId, machineId: 'controller-a', enabled: !!binding, accountLifetime: binding,
                requests: [{ field: recipientField, draftInput: {} }] });
            if (binding) readStates.push(options.state(recipientField));
            target = options.resolveOptions.pickerContext?.fieldTargets?.channel;
            return null;
        }
        const screen = await renderScreen(<RecipientProbe />);
        try {
            await waitForHomeGovernance(() => expect(readStates.at(-1)).toMatchObject({ status: 'ready', options: [] }));
            expect(target).toMatchObject({ machineId: 'controller-a' });
        } finally { await screen.unmount(); }
    });
    it('offers the selected Home and its Machine IDs in a Machine-targeted event setup form', async () => {
        const serverId = 'srv_event_setup_options';
        const profileId = await harness.addHome({ name: 'Event setup Home', serverUrl: 'https://event-setup-options.example',
            serverIdentityId: serverId, accountId: 'viewer', currentAccount: true });
        const field = { path: 'serverId', inputType: { hostType: 'homeId' as const } };
        const machineField = { path: 'machineId', inputType: { hostType: 'machine', field: 'machineId' } } as const;
        const actionId = 'happier.machine.services/actions/machine-online/setup';
        const watched = createMachineFixture({ id: 'watched-machine', active: false });
        await act(async () => {
            storage.setState(state => ({
                machineListByServerId: { ...state.machineListByServerId, [profileId]: [watched] },
                machineListStatusByServerId: { ...state.machineListStatusByServerId, [profileId]: 'idle' },
            }));
        });
        let choices: InputFieldOptionsState['options'] | undefined;
        let machineChoices: InputFieldOptionsState['options'] | undefined;
        function HomeOptions() {
            const options = useActionFieldOptionsForMachine({ machineId: 'controller-a', serverId, enabled: true,
                requests: [field, machineField].map(field => ({ actionId, field, draftInput: { serverId: profileId } })) });
            choices = options(field);
            machineChoices = options(machineField);
            return <View testID="event-setup.home" accessibilityLabel={options.state?.(field).status}>
                {options(field).map(option => <Text key={String(option.value)}>{option.label}</Text>)}
            </View>;
        }
        const screen = await renderScreen(<HomeOptions />);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('event-setup.home')?.props.accessibilityLabel).not.toBe('loading'));
            expect(screen.getTextContent()).toContain('Event setup Home');
            expect(choices).toEqual([{ value: profileId, label: 'Event setup Home' }]);
            await waitForHomeGovernance(() => expect(machineChoices?.map(option => option.value)).toEqual(['watched-machine']));
        } finally { await screen.unmount(); }
    });

    it("lists the Home's folders for a form on a Machine that names no Action", async () => {
        const serverId = 'srv_machine_form_folders';
        const profileId = await harness.addHome({ name: 'Folder Home', serverUrl: 'https://machine-form-folders.example',
            serverIdentityId: serverId, accountId: 'viewer', currentAccount: true });
        harness.answer(profileId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: createPlainProjectAccountRowListFixture({ workspaceRefs: [
            { id: 'folder-1', serverId, projectKey: 'lumen-lamps', machineId: 'controller-a', rootPath: '/work/lumen-lamps', createdAtMs: 1 },
        ] }) });
        // A Workflow's own input: no Action and no consumer declares it.
        const field = { path: 'folder', inputType: { hostType: 'workspace' as const } };
        let state: InputFieldOptionsState | undefined;
        function FolderOptions() {
            const options = useInputFieldOptions({ machineId: 'controller-a', serverId, sessionId: null, enabled: true,
                requests: [{ field, draftInput: {} }] });
            state = options.state(field);
            return null;
        }
        const screen = await renderScreen(<FolderOptions />);
        try {
            await waitForHomeGovernance(() => expect(state?.status).not.toBe('loading'));
            expect(state).toMatchObject({ status: 'ready', options: [{ label: 'lumen-lamps' }] });
        } finally { await screen.unmount(); }
    });

    it('offers detached review engines from a Machine form through the real options owner', async () => {
        const origin = 'https://detached-review-options.example';
        const serverIdentityId = 'srv_detached_review_options';
        const serverId = await harness.addHome({ name: 'Review choices', serverUrl: origin,
            serverIdentityId, accountId: 'viewer', currentAccount: true });
        const engine = ReviewEngineListItemSchema.parse({ engineId: 'codex', value: 'codex', label: 'Detached reviewer',
            enabled: true, available: true, readiness: 'ready', reviewScopes: ['worktree', 'paths'],
            capabilities: { structuredNarration: true } });
        const setupEngine = ReviewEngineListItemSchema.parse({ engineId: 'claude', value: 'claude', label: 'Install reviewer',
            enabled: false, available: false, readiness: 'notInstalled', unavailableCode: 'notInstalled',
            reviewScopes: ['worktree'], capabilities: { structuredNarration: true } });
        // Review inventory crosses Machine HTTP; the UI's options owner and target selection stay real.
        optionsBoundaries.set(origin, await createExternalActionAccountHttpBoundary({ serverUrl: origin, serverIdentityId,
            accountId: 'viewer', machineId: 'controller-a', actionId: 'review.engines.list', tokenEpoch: 0, requesterInvocation: 'none',
            execute: input => typeof input === 'object' && input !== null && 'sessionId' in input && input.sessionId === null
                && 'machineId' in input && input.machineId === 'controller-a'
                ? { items: [engine, setupEngine] } : { items: [] } }));
        const machine = createPlainMachineRowFixture({ id: 'controller-a', accountId: 'viewer' });
        harness.answer(serverId, 'GET /v1/machines/controller-a', { body: { machine } });
        harness.answer(serverId, 'GET /v1/machines', { body: [machine] });
        const reviewField = InputFieldHintSchema.parse(
            getActionSpec('review.start').inputHints?.fields.find(field => field.path === 'reviewers'),
        );
        let observed: InputFieldOptionsState | undefined;
        function ReviewOptions() {
            const options = useActionFieldOptionsForMachine({ machineId: 'controller-a', serverId, enabled: true,
                requests: [{ actionId: 'review.start', field: reviewField, draftInput: {} }] });
            const state = options.state?.(reviewField);
            observed = state;
            return <View testID="review.options" accessibilityLabel={state?.status} accessibilityHint={state?.errorCode}>
                {options(reviewField).map(option => <Text key={option.label}>{option.label}</Text>)}
            </View>;
        }
        const screen = await renderScreen(<ReviewOptions />);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('review.options')?.props.accessibilityLabel).not.toBe('loading'));
            expect({ status: screen.findByTestId('review.options')?.props.accessibilityLabel,
                error: screen.findByTestId('review.options')?.props.accessibilityHint }).toEqual({ status: 'ready', error: undefined });
            expect(screen.getTextContent()).toContain('Detached reviewer');
            expect(observed?.options).toEqual([
                { value: 'codex', label: 'Detached reviewer' },
                { value: 'claude', label: 'Install reviewer', disabled: true },
            ]);
        } finally { await screen.unmount(); }
    });

    it('reads a walkthrough Narrator through the Session the person chose on a Home form with no ambient Session', async () => {
        const origin = 'https://chosen-session-narrator.example';
        const serverId = await harness.addHome({ name: 'Chosen Session', serverUrl: origin,
            serverIdentityId: 'srv_chosen_session_narrator', accountId: 'viewer', currentAccount: true });
        const narratorField = InputFieldHintSchema.parse(
            getActionSpec('review.walkthrough').inputHints?.fields.find(field => field.path === 'narrator.engineId'),
        );
        let observed: InputFieldOptionsState | undefined;
        function NarratorOptions() {
            const { binding } = useServerCredentialAccountScopeBinding(serverId);
            // The command palette on Home passes no ambient Session (null); the draft names the person's choice.
            const options = useInputFieldOptions({ serverId, sessionId: null, enabled: !!binding, accountLifetime: binding,
                requests: [{ actionId: 'review.walkthrough', field: narratorField, draftInput: { sessionId: 'chosen-session' } }] });
            observed = options.resolveOptions.state?.(narratorField);
            return <View testID="narrator.options" accessibilityLabel={observed?.status} accessibilityHint={observed?.errorCode} />;
        }
        const screen = await renderScreen(<NarratorOptions />);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('narrator.options')?.props.accessibilityLabel).not.toBe('loading'));
            // The chosen Session reaches the Narrator source: it is never refused as if no Session were chosen.
            expect(observed?.errorCode).not.toBe('session_not_selected');
        } finally { await screen.unmount(); }
    });

    it('says a typed Session id names no Session this Account can open, instead of a generic not found', async () => {
        const origin = 'https://typed-unknown-session.example';
        const serverId = await harness.addHome({ name: 'Typed Session', serverUrl: origin,
            serverIdentityId: 'srv_typed_unknown_session', accountId: 'viewer', currentAccount: true });
        // The Home answers the Session read for an id it does not know (or this Account cannot open).
        harness.answer(serverId, 'GET /v2/sessions/typed-unknown', { status: 404, body: { error: 'Session not found' } });
        const narratorField = InputFieldHintSchema.parse(
            getActionSpec('review.walkthrough').inputHints?.fields.find(field => field.path === 'narrator.engineId'),
        );
        let observed: InputFieldOptionsState | undefined;
        function NarratorOptions() {
            const { binding } = useServerCredentialAccountScopeBinding(serverId);
            const options = useInputFieldOptions({ serverId, sessionId: null, enabled: !!binding, accountLifetime: binding,
                requests: [{ actionId: 'review.walkthrough', field: narratorField, draftInput: { sessionId: 'typed-unknown' } }] });
            observed = options.resolveOptions.state?.(narratorField);
            return <View testID="narrator.options" accessibilityLabel={observed?.status} accessibilityHint={observed?.errorCode} />;
        }
        const screen = await renderScreen(<NarratorOptions />);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('narrator.options')?.props.accessibilityLabel).not.toBe('loading'));
            expect({ status: observed?.status, errorCode: observed?.errorCode }).toEqual({ status: 'failed', errorCode: 'session_not_found' });
        } finally { await screen.unmount(); }
    });

    it('selects a real capture participant in an unsaved composer and starts without inventing an inventory', async () => {
        const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
        await loadSyncSingletonForTests();
        const { WorkflowRunComposer } = await import('@/components/workflows/run/WorkflowRunComposer');
        const { WorkflowAccountLifetimeProvider } = await import('@/components/workflows/workflowAccountScope');
        const serverUrl = 'https://capture-start.example';
        const serverId = await harness.addHome({ name: 'Capture Start', serverUrl,
            serverIdentityId: 'srv_capture_start', accountId: 'viewer', currentAccount: true });
        const features = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, filteredListing: { enabled: true } } },
            capabilities: { serverIdentity: { serverIdentityId: 'srv_capture_start' } } });
        harness.answer(serverId, '/v1/features', { body: features });
        harness.answer(serverId, '/v1/features/authenticated', { body: features });
        const session = createSessionFixture({ id: 'capture-reviewer', serverId, encryptionMode: 'plain', active: true, activeAt: Date.now() });
        const sessionPage = createSessionListSourceFixture({
            sessions: [{ ...createPlainSessionCurrentProjectionRecordFixture({ id: session.id, active: true, activeAt: session.activeAt }),
                viewer: createSessionOwnerViewerFixture(session) }], nextCursor: null, hasNext: false,
            attentionNextCursor: null, attentionHasNext: false,
        });
        for (const route of ['POST /v2/sessions/query', 'GET /v2/sessions', 'GET /v2/sessions/active']) {
            harness.answer(serverId, route, { body: sessionPage });
        }
        harness.answer(serverId, 'GET /v1/machines', { body: [] });
        harness.answer(serverId, '/v1/teams/list', { body: { items: [], nextCursor: null } });
        const connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: 'srv_capture_start', accountId: 'viewer',
            request: (url, init) => harness.request(url, init) });
        installHomeGovernanceBoundaries(harness);
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        setRuntimeFetch(harness.request);
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        await getServerFeaturesSnapshot({ serverId, force: true });
        const captured = captureParticipantDraft(serverId);
        expect(captured.status).toBe('ready');
        if (!captured.definition) throw new Error('capture_draft_missing');
        const definition = captured.definition;
        const onRun = vi.fn();
        function Composer() {
            const { binding } = useServerCredentialAccountScopeBinding(serverId);
            const [values, onChangeValues] = React.useState<Readonly<Record<string, JsonValue | undefined>>>({});
            return <WorkflowAccountLifetimeProvider value={binding}><WorkflowRunComposer serverId={serverId}
                definition={definition} inputs={definition.inputs} values={values} onChangeValues={onChangeValues}
                onRun={onRun} onCancel={() => {}} /></WorkflowAccountLifetimeProvider>;
        }
        const restorePopoverGlobals = withPopoverWebGlobals();
        const screen = await renderScreen(<Composer />);
        try {
            expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(true);
            await screen.pressByTestIdAsync('workflow-run-inputs-participant_1-chip');
            await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-participant_1-picker')?.props.disabled).toBe(false));
            await screen.pressByTestIdAsync('workflow-run-inputs-participant_1-picker');
            await vi.waitFor(() => expect(screen.findByTestId('executable-participant-picker-back')).not.toBeNull());
            await screen.pressByTestIdAsync('executable-participant-picker-back');
            expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(true);
            expect(onRun).not.toHaveBeenCalled();
            await screen.pressByTestIdAsync('workflow-run-inputs-participant_1-picker');
            await vi.waitFor(() => expect(screen.findByTestId('second-opinion.reviewer:capture-reviewer'), screen.getTextContent()).not.toBeNull());
            await screen.pressByTestIdAsync('second-opinion.reviewer:capture-reviewer');
            await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled, screen.getTextContent()).toBe(false));
            await screen.pressByTestIdAsync('workflow-run-inputs-run');
            expect(onRun).toHaveBeenCalledWith({ participant_1: { kind: 'session',
                session: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), sessionId: session.id } } }, []);
            expect(harness.artifacts(serverId).list()).toEqual([]);
            expect(rpc.read).not.toHaveBeenCalled();
        } finally { await screen.unmount(); restorePopoverGlobals(); await connection.dispose(); }
    });
    it.each([null, 'controller-a'])('resolves an unsaved capture participant without a saved consumer on Machine %s', async machineId => {
        const serverId = await harness.addHome({ name: 'Draft capture', serverUrl: 'https://draft-capture.example',
            serverIdentityId: 'srv_draft_capture', accountId: 'viewer', currentAccount: true });
        const screen = await renderScreen(<DraftParticipantOptionsProbe serverId={serverId} machineId={machineId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('draft-participant.options')?.props.accessibilityLabel).not.toBe('loading'));
        expect({ status: screen.findByTestId('draft-participant.options')?.props.accessibilityLabel,
            code: screen.findByTestId('draft-participant.options')?.props.accessibilityHint }).toEqual({ status: 'ready', code: undefined });
        await screen.unmount();
    });
    it.each(['workspace', 'create environment'] as const)('keeps Railway %s options through unrelated keystrokes', async (scenario) => {
        const { manifest } = await import('../../../../../../packages/plugins/deploy-railway/src/manifest');
        const platformCreate = scenario === 'create environment';
        const action = PluginActionContributionV2Schema.parse(manifest.contributes.actions?.find(
            entry => entry.id === (platformCreate ? 'service-create' : 'project-create')));
        const field = normalizePluginActionInputHintsV2(action.inputHints, action.inputSchema)?.fields.find(entry => entry.path === (platformCreate ? 'providerEnvironment' : 'workspaceId'));
        if (!field) throw new Error('Expected the authored Railway picker field');
        const actionId = `${manifest.id}/actions/${action.id}`;
        const origin = 'https://railway-workspace-options.example';
        const serverIdentityId = 'srv_railway_workspace_options';
        const serverId = await harness.addHome({ name: 'Railway', serverUrl: origin,
            serverIdentityId, accountId: 'viewer', currentAccount: true });
        optionsBoundaries.set(origin, await createExternalActionAccountHttpBoundary({ serverUrl: origin, serverIdentityId,
            accountId: 'viewer', machineId: 'controller-a', actionId: 'action.options.resolve', tokenEpoch: 0,
            execute: input => rpc.read(input) }));
        const machine = createPlainMachineRowFixture({ id: 'controller-a', accountId: 'viewer' });
        harness.answer(serverId, 'GET /v1/machines/controller-a', { body: { machine } });
        harness.answer(serverId, 'GET /v1/machines', { body: [machine] });
        rpc.read.mockResolvedValue({ actionId, fieldPath: field.path, optionsSourceId: null,
            options: [{ value: 'workshop', label: 'Workshop' }] });

        const WorkspaceOptions = ({ name, project = 'orders' }: { name: string; project?: string }) => {
            const { binding } = useServerCredentialAccountScopeBinding(serverId);
            const options = useInputFieldOptions({ serverId, machineId: 'controller-a', enabled: !!binding, accountLifetime: binding,
                requests: [{ actionId, field, draftInput: platformCreate ? { resourceName: name, productionBranch: name, providerAccountId: project } : { name } }] });
            return <View>{options.state(field).options.map(option => <Text key={option.label}>{option.label}</Text>)}</View>;
        };
        const screen = await renderScreen(<WorkspaceOptions name="" />);
        try {
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Workshop'));
            expect(rpc.read).toHaveBeenCalledTimes(1);
            for (const name of ['C', 'Ce', 'Ced']) {
                await screen.update(<WorkspaceOptions name={name} />);
                await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Workshop'));
            }
            expect(rpc.read).toHaveBeenCalledTimes(1);
            if (platformCreate) {
                rpc.read.mockResolvedValue({ actionId, fieldPath: field.path, optionsSourceId: null,
                    options: [{ value: 'staging', label: 'Staging' }] });
                await screen.update(<WorkspaceOptions name="Ced" project="inventory" />);
                await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Staging'));
                expect(rpc.read).toHaveBeenCalledTimes(2);
            }
        } finally { await screen.unmount(); }
    });

    it('reads and refreshes Home deployment choices without a Machine', async () => {
        const serverIdentityId = 'srv_hosted_option_choices';
        const serverId = await harness.addHome({ name: 'Hosted choices', serverUrl: 'https://hosted-option-choices.example',
            serverIdentityId, accountId: 'viewer', currentAccount: true });
        const path = '/v1/deployments/targets/check';
        const hostedDeploymentTarget = {
            controllerMachineId: null, projectSourceId: 'source', environmentId: 'environment',
            target: { pluginId: platformField.inputType.pluginId, localId: 'runtime' },
            hostedCredential: { resourceId: 'host-token', resourceRevision: 1 },
        };
        const draftInput = { projectId: 'project', providerAccountId: 'team-a', unrelated: 'do not send' };
        let revision = 1;
        harness.answer(serverId, `POST ${path}`, { select: payload => {
            expect(payload).toEqual({ ...hostedDeploymentTarget,
                hostedCredential: { ...hostedDeploymentTarget.hostedCredential, resourceRevision: revision },
                serverId: serverIdentityId, fieldPath: platformField.path, fields: { projectId: 'project', providerAccountId: 'team-a' },
                query: 'selected', cursor: 'next',
            });
            return { body: { options: [{ label: revision === 1 ? 'Production' : 'Preview',
                value: { kind: 'native', selection: { kind: revision === 1 ? 'production' : 'preview' } } }] } };
        } });
        const screen = await renderScreen(<PlatformOptionsProbe serverId={serverId} draftInput={draftInput}
            hostedDeploymentTarget={hostedDeploymentTarget} cursor="next" />);
        try {
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Production'));
            revision += 1;
            await screen.update(<PlatformOptionsProbe serverId={serverId} draftInput={draftInput} cursor="next"
                hostedDeploymentTarget={{ ...hostedDeploymentTarget, hostedCredential: { resourceId: 'host-token', resourceRevision: revision } }} />);
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Preview'));
            expect(screen.getTextContent()).not.toContain('Production');
            expect(harness.requestsFor(path)).toHaveLength(2);
            expect(rpc.read).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
        }
    });

    it('carries the partial platform draft and paging through the UI Account HTTP executor', async () => {
        const origin = 'https://platform-options.example';
        const serverIdentityId = 'srv_platform_options';
        const serverId = await harness.addHome({ name: 'Platform choices', serverUrl: origin,
            serverIdentityId, accountId: 'viewer', currentAccount: true });
        optionsBoundaries.set(origin, await createExternalActionAccountHttpBoundary({ serverUrl: origin, serverIdentityId,
            accountId: 'viewer', machineId: 'controller-a', actionId: 'action.options.resolve', tokenEpoch: 0,
            execute: input => rpc.read(input), failure: result => result === 'resource-context-unavailable'
                ? { errorCode: 'plugin_resource_context_unavailable', error: 'Resource context is unavailable' } : null }));
        const machine = createPlainMachineRowFixture({ id: 'controller-a', accountId: 'viewer' });
        harness.answer(serverId, 'GET /v1/machines/controller-a', { body: { machine } });
        harness.answer(serverId, 'GET /v1/machines', { body: [machine] });
        const credentialRef = { service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }, accountId: 'selected' };
        const draftInput = { v: 1, serverId, environmentId: 'environment-options', expectedRevision: 1, credentialRef,
            providerAccountId: 'team-a', providerIdentity: { providerAccountId: 'team-a', providerResourceId: 'extra-id' }, projectId: 'project-a',
            credentialPrincipal: { kind: 'account', accountId: 'viewer', purpose: { consumer: {
                pluginId: 'happier.deploy.vercel', localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                target: { kind: 'account', account: credentialRef } } };
        const projected = { credentialRef, credentialPrincipal: draftInput.credentialPrincipal,
            providerAccountId: 'team-a', providerIdentity: { providerAccountId: 'team-a' }, projectId: 'project-a', machineId: 'controller-a' };
        rpc.read.mockImplementation(async input => ({ actionId: platformActionId, fieldPath: platformField.path,
            optionsSourceId: 'plugin-input:happier.deploy.vercel/provider-environment',
            options: [{ value: 'selection', label: input.cursor ? 'Selected next page'
                : `${input.draftInput.credentialRef.accountId}/${input.draftInput.providerAccountId}` }] }));
        const screen = await renderScreen(<PlatformOptionsProbe serverId={serverId} draftInput={draftInput} />);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('platform.options')?.props.accessibilityLabel).not.toBe('loading'));
            expect({ status: screen.findByTestId('platform.options')?.props.accessibilityLabel,
                error: screen.findByTestId('platform.options')?.props.accessibilityHint, requests: rpc.read.mock.calls.length })
                .toEqual({ status: 'ready', error: undefined, requests: 1 });
            expect(screen.getTextContent()).toContain('selected/team-a');
            expect(rpc.read).toHaveBeenLastCalledWith({ actionId: platformActionId, fieldPath: platformField.path,
                draftInput: projected });
            const renamed = { ...draftInput, resourceName: 'unrelated draft edit' };
            await screen.update(<PlatformOptionsProbe serverId={serverId} draftInput={renamed} />);
            expect(screen.getTextContent()).toContain('selected/team-a');
            expect(rpc.read).toHaveBeenCalledTimes(1);
            const otherTeam = { ...renamed, providerAccountId: 'team-b', providerIdentity: { providerAccountId: 'team-b' } };
            await screen.update(<PlatformOptionsProbe serverId={serverId} draftInput={otherTeam} />);
            expect(screen.getTextContent()).not.toContain('selected/team-a');
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('selected/team-b'));
            expect(rpc.read).toHaveBeenCalledTimes(2);
            const otherCredentialRef = { ...credentialRef, accountId: 'other' };
            const otherCredential = { ...otherTeam, credentialRef: otherCredentialRef,
                credentialPrincipal: { ...draftInput.credentialPrincipal, target: { kind: 'account', account: otherCredentialRef } } };
            await screen.update(<PlatformOptionsProbe serverId={serverId} draftInput={otherCredential} />);
            expect(screen.getTextContent()).not.toContain('selected/team-b');
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('other/team-b'));
            expect(rpc.read).toHaveBeenCalledTimes(3);
            await screen.update(<PlatformOptionsProbe serverId={serverId} draftInput={otherCredential} cursor="from:next-team" />);
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Selected next page'));
            expect(rpc.read).toHaveBeenLastCalledWith({ actionId: platformActionId, fieldPath: platformField.path,
                draftInput: { ...projected, credentialRef: otherCredentialRef, credentialPrincipal: otherCredential.credentialPrincipal,
                    providerAccountId: 'team-b', providerIdentity: { providerAccountId: 'team-b' } }, query: 'selected', cursor: 'from:next-team' });
            rpc.read.mockResolvedValue('resource-context-unavailable');
            await expect(callWorkflowAction({ actionId: 'action.options.resolve',
                input: { actionId: platformActionId, fieldPath: platformField.path, draftInput }, parseResult: value => value,
                context: { serverId, serverIdentityId, runtimeAccountId: 'viewer',
                    externalActionTarget: { kind: 'machine', machineId: 'controller-a' } } }))
                .rejects.toMatchObject({ code: 'plugin_resource_context_unavailable', rawCode: 'plugin_resource_context_unavailable',
                    failure: null, requestId: expect.any(String) });
        } finally { await screen.unmount(); }
    });
    it('demands a queried page only while visible, exposes its continuation, and aborts a pending page on close', async () => {
        const target = await harness.addHome({ name: 'Paged options', serverUrl: 'https://paged-options.example',
            serverIdentityId: 'srv_paged_options', accountId: 'viewer', currentAccount: true });
        const workflow = await createTypedWorkflow(target, 'viewer');
        let pendingSignal: AbortSignal | undefined;
        rpc.read.mockImplementation(async (request: Readonly<{ input: Record<string, unknown>; signal?: AbortSignal }>) => {
            if (request.input.query !== 'review') return reply('Unfiltered repository');
            if (request.input.cursor === 'pending') {
                pendingSignal = request.signal;
                await new Promise<void>(resolve => request.signal?.addEventListener('abort', () => resolve(), { once: true }));
                return reply('Closed page');
            }
            return request.input.cursor === 'second' ? { ...reply('Second repository'),
                options: [{ value: { repositoryId: 'example/second' }, label: 'Second repository' }] }
                : { ...reply('First repository'), nextCursor: 'second' };
        });
        let observed: ReturnType<typeof useInputFieldOptions> | undefined;
        let descriptorReads = 0;
        const requestField = { ...field, get optionsDraftDependencies() { descriptorReads += 1; return undefined; } };
        const body = (visible: boolean, cursor?: string) => <OptionsProbe serverId={target} workflow={workflow}
            visible={visible} query="review" cursor={cursor} requestField={requestField} observe={options => { observed = options; }} />;
        const screen = await renderScreen(body(false));
        try {
            await flushHookEffects({ cycles: 10 });
            expect(rpc.read).not.toHaveBeenCalled();
            expect.soft(descriptorReads).toBe(0);
            await screen.update(body(true));
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('First repository'));
            expect(observed!.state(field)).toMatchObject({ status: 'ready', nextCursor: 'second' });
            expect(descriptorReads).toBeGreaterThan(0);
            expect(rpc.read).toHaveBeenCalledTimes(1);
            await act(async () => observed!.loadMore(field));
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Second repository'));
            expect(screen.getTextContent()).toContain('First repository');
            expect(observed!.state(field).nextCursor).toBeUndefined();
            expect(rpc.read).toHaveBeenCalledTimes(2);
            await screen.update(body(true, 'pending'));
            await waitForHomeGovernance(() => expect(pendingSignal).toBeDefined());
            descriptorReads = 0;
            await screen.update(body(false, 'pending'));
            await flushHookEffects({ cycles: 10 });
            expect(pendingSignal!.aborted).toBe(true);
            expect(rpc.read).toHaveBeenCalledTimes(3);
            expect(screen.getTextContent()).not.toContain('Closed page');
            // Hidden demand must stay withdrawn even while other Sessions publish
            // and a caller requests an explicit refresh of the parked form.
            for (let index = 0; index < 1_000; index += 1) {
                await act(async () => storage.getState().applySessions([
                    createSessionFixture({ id: `hidden-option-${index}`, serverId: target }),
                ]));
            }
            await act(async () => observed!.retry());
            await flushHookEffects({ cycles: 10 });
            expect(rpc.read).toHaveBeenCalledTimes(3);
            expect.soft(descriptorReads).toBe(0);
            expect(pendingSignal!.aborted).toBe(true);
            rpc.read.mockResolvedValue(reply('Current repository after reopen'));
            await screen.update(body(true));
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Current repository after reopen'));
            expect(rpc.read).toHaveBeenCalledTimes(4);
        } finally { await screen.unmount(); }
    });
    it('keeps admitted native choices ready when responsive composition replaces the last reader, and withdraws them on Account retirement', async () => {
        const serverId = await harness.addHome({ name: 'Responsive Home', serverUrl: 'https://responsive-options.example',
            accountId: 'viewer', currentAccount: true });
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://responsive-options.example', accountId: 'viewer', request: harness.request });
        installHomeGovernanceBoundaries(harness);
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        setRuntimeFetch(harness.request);
        const states: InputFieldOptionsState[] = [];
        const body = (key: string) => <NativePeriodOptionsProbe key={key} serverId={serverId} observe={state => states.push(state)} />;
        const screen = await renderScreen(body('desktop'));
        try {
            await waitForHomeGovernance(() => expect(states.at(-1)?.status).toBe('ready'));
            const ready = states.at(-1)!;
            for (const size of ['phone', 'desktop']) {
                const before = states.length;
                await screen.update(body(size));
                await flushHookEffects({ cycles: 10 });
                expect(states.slice(before).map(state => state.status)).not.toContain('loading');
                expect(states.at(-1)?.options).toBe(ready.options);
            }
            await screen.update(<></>);
            await flushHookEffects({ cycles: 2 });
            const beforeRemount = states.length;
            await screen.update(body('later-navigation'));
            await waitForHomeGovernance(() => expect(states.at(-1)?.status).toBe('ready'));
            expect(states.slice(beforeRemount).map(state => state.status)).toContain('loading');
            const remounted = states.at(-1)!;
            await act(async () => { await connection.dispose(); });
            await screen.update(body('retired'));
            expect(states.at(-1)?.options).not.toBe(remounted.options);
        } finally { await screen.unmount(); await connection.dispose(); }
    });
    it('retains host choices when replacement receivers have no declared plugin options producer', async () => {
        const serverId = await harness.addHome({ name: 'Mixed inputs', serverUrl: 'https://mixed-options.example', serverIdentityId: 'srv_mixed_options', accountId: 'viewer', currentAccount: true });
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        setRuntimeFetch(harness.request);
        const workflow = await createTypedWorkflow(serverId, 'viewer', undefined, true);
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://mixed-options.example', accountId: 'viewer', request: harness.request });
        installHomeGovernanceBoundaries(harness);
        setRuntimeFetch(harness.request);
        const observations: InputFieldOptionsState[] = [];
        const body = () => <MixedOptionsProbe serverId={serverId} workflow={workflow} observePeriod={state => observations.push(state)} />;
        rpc.read.mockResolvedValue(reply('Serving repository'));
        await act(async () => { storage.getState().applyMachines([createMachineFixture({ id: 'controller-a', activeAt: Date.now(),
            access: createPlainMachineRowFixture({ id: 'controller-a', accountId: 'viewer' }).access })]); });
        const screen = await renderScreen(body());
        try {
            await vi.waitFor(() => {
                expect(screen.getTextContent()).toContain('Last 30 days');
                expect(screen.findByTestId('mixed.options')?.props.accessibilityLabel).toBe('failed');
            });
            const settled = observations.at(-1)!;
            const mark = observations.length;
            const replacement = createPlainMachineRowFixture({ id: 'controller-b', accountId: 'viewer' });
            harness.answer(serverId, 'GET /v1/machines/controller-b', { body: { machine: replacement } });
            await act(async () => {
                const machine = createMachineFixture({ id: 'controller-b', activeAt: Date.now(), access: replacement.access });
                storage.getState().applyMachines([machine]);
                storage.setState(state => ({ machineListByServerId: { ...state.machineListByServerId,
                    [resolveServerProfileScopeIdForIdentifier(serverId)]: [machine] } }));
                recordMachineRequestFailed({ serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'viewer', machineId: 'controller-a' });
            });
            await screen.update(body());
            expect(screen.findByTestId('mixed.options')?.props.accessibilityHint).toBeUndefined();
            expect(observations.slice(mark).every(state => state.status === 'ready' && state.options === settled.options)).toBe(true);
            expect(screen.getTextContent()).toContain('Last 30 days');
        } finally { await screen.unmount(); await connection.dispose(); }
    });
    it('offers an unopened Project session for Local services through the shared resolver and current Home HTTP reader', async () => {
        const serverId = await harness.addHome({ name: 'Project Home', serverUrl: 'https://native-session-options.example',
            accountId: 'viewer', currentAccount: true });
        const session = V2SessionRecordSchema.parse({ id: 'unopened', seq: 1, createdAt: 1, updatedAt: 1,
            active: true, activeAt: 1, encryptionMode: 'plain', metadataLayoutVersion: 0,
            metadata: JSON.stringify({ path: '/repo', host: 'machine', summary: { text: 'Project session', updatedAt: 1 }, machineId: 'machine', projectId: 'project' }),
            metadataVersion: 1, agentState: null, agentStateVersion: 0, dataEncryptionKey: null, share: null,
            effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: createSessionAccessFixture().capabilities },
            responsibleAccountId: null, responsibleAccount: null,
            viewer: { latestFailureSeq: null, readState: { state: 'not_started' }, relevance: { relevant: true, reasons: ['owned_by_me'] },
                attention: { needsAttention: false, reasons: [], primary: null, presentation: 'full' },
                follow: { follows: false, notificationLevel: null }, notification: { level: 'none', source: 'none' } },
        });
        harness.answer(serverId, 'POST /v2/sessions/query', { body: createSessionListSourceFixture({
            sessions: [session], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
        }) });
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://native-session-options.example', accountId: 'viewer',
            request: (url, init) => harness.request(url, init) });
        installHomeGovernanceBoundaries(harness);
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        setRuntimeFetch(harness.request);
        const screen = await renderScreen(<NativeSessionOptionsProbe serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('native-session.options')?.props.accessibilityLabel).not.toBe('loading'));
        expect({ status: screen.findByTestId('native-session.options')?.props.accessibilityLabel,
            code: screen.findByTestId('native-session.options')?.props.accessibilityHint }).toEqual({ status: 'ready', code: undefined });
        expect(screen.getTextContent()).toContain('Project session');
        expect(rpc.read).not.toHaveBeenCalled();
        await screen.unmount();
        await connection.dispose();
    });
    it('checks a saved Session through its own read instead of paging the Session list', async () => {
        const serverId = await harness.addHome({ name: 'Saved Home', serverUrl: 'https://saved-session-options.example',
            accountId: 'viewer', currentAccount: true });
        const viewer = { latestFailureSeq: null, readState: { state: 'not_started' }, relevance: { relevant: true, reasons: ['owned_by_me'] },
            attention: { needsAttention: false, reasons: [], primary: null, presentation: 'full' },
            follow: { follows: false, notificationLevel: null }, notification: { level: 'none', source: 'none' } };
        const record = (id: string, title: string) => V2SessionRecordSchema.parse({ id, seq: 1, createdAt: 1, updatedAt: 1,
            active: true, activeAt: 1, encryptionMode: 'plain', metadataLayoutVersion: 0,
            metadata: JSON.stringify({ path: '/repo', host: 'machine', summary: { text: title, updatedAt: 1 }, machineId: 'machine' }),
            metadataVersion: 1, agentState: null, agentStateVersion: 0, dataEncryptionKey: null, share: null,
            effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: createSessionAccessFixture().capabilities },
            responsibleAccountId: null, responsibleAccount: null, viewer });
        harness.answer(serverId, 'POST /v2/sessions/query', { body: createSessionListSourceFixture({
            sessions: [record('listed', 'Listed session')], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
        }) });
        harness.answer(serverId, 'GET /v2/sessions/saved', { body: { session: record('saved', 'Saved session') } });
        const readBatchRequest = createSessionReadBatchFetchBoundary(harness.request);
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://saved-session-options.example', accountId: 'viewer',
            request: readBatchRequest });
        installHomeGovernanceBoundaries(harness);
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        setRuntimeFetch(readBatchRequest);
        const listPages = () => harness.requests.filter(request => request.path.endsWith('/v2/sessions/query')).length;
        const screen = await renderScreen(<SavedSessionOptionsProbe serverId={serverId} sessionId="saved" asksOnlyForSaved />);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('saved-session.options')?.props.accessibilityLabel).not.toBe('loading'));
            expect(screen.findByTestId('saved-session.options')?.props.accessibilityLabel).toBe('ready');
            expect(screen.getTextContent()).toContain('Saved session');
            expect(listPages()).toBe(0);
        } finally { await screen.unmount(); await connection.dispose(); }
    });
    it('does not bypass serving type choices with authored static choices', async () => {
        const target = await harness.addHome({ name: 'Compute', serverUrl: 'https://restricted-options.example',
            serverIdentityId: 'srv_restricted_options', accountId: 'compute-owner', currentAccount: true });
        const workflow = await createTypedWorkflow(target, 'compute-owner');
        rpc.read.mockResolvedValue(reply('Serving repository'));
        const screen = await renderScreen(<OptionsProbe serverId={target} workflow={workflow} restricted />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('native-field.options')?.props.accessibilityLabel).not.toBe('loading'));
        expect(screen.getTextContent()).not.toContain('Outside Resource');
        expect(screen.getTextContent()).toContain('Serving repository');
        await screen.unmount();
    });
    it('withdraws a retired target Account response and resolves only the replacement binding', async () => {
        const target = await harness.addHome({ name: 'Compute', serverUrl: 'https://retired-options.example', serverIdentityId: 'srv_retired_options', accountId: 'original-owner', currentAccount: true });
        await harness.addHome({ name: 'Focused', serverUrl: 'https://other-options.example', serverIdentityId: 'srv_other_options', accountId: 'focused-owner', currentAccount: true });
        const workflow = await createTypedWorkflow(target, 'original-owner');
        let releaseOriginal: (() => void) | undefined;
        let first = true;
        rpc.read.mockImplementation(async () => {
            const original = first; first = false;
            if (original) await new Promise<void>(resolve => { releaseOriginal = resolve; });
            return reply(original ? 'Retired repository' : 'Replacement repository');
        });
        const screen = await renderScreen(<OptionsProbe serverId={target} workflow={workflow} />);
        await waitForHomeGovernance(() => expect(rpc.read.mock.calls.length > 0
            || screen.findByTestId('native-field.options')?.props.accessibilityLabel === 'failed').toBe(true));
        expect(rpc.read).toHaveBeenCalledTimes(1);
        await act(async () => harness.switchAccount(target, 'replacement-owner', { currentAccount: true }));
        // The replacement Account has its own authored definition, not the retired Account's content.
        harness.artifacts(target).clear();
        const replacement = await createTypedWorkflow(target, 'replacement-owner', '00000000-0000-4000-8000-000000000052');
        await screen.update(<OptionsProbe serverId={target} workflow={replacement} />);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Replacement repository'));
        await act(async () => { releaseOriginal?.(); await flushHookEffects(); });
        expect(screen.getTextContent()).not.toContain('Retired repository');
        expect(screen.getTextContent()).toContain('Replacement repository');
        await screen.unmount();
    });
    it('flows.F.G4 isolates unrelated publications, preserves equal options and consumes a relevant option change in the captured Home', async () => {
        const target = await harness.addHome({ name: 'Compute', serverUrl: 'https://compute-options.example', serverIdentityId: 'srv_compute_options', accountId: 'compute-owner', currentAccount: true });
        await harness.addHome({ name: 'Focused', serverUrl: 'https://focused-options.example', serverIdentityId: 'srv_focused_options', accountId: 'focused-owner', currentAccount: true });
        const workflow = await createTypedWorkflow(target, 'compute-owner');
        const option = InputOptionSchema.parse({ ...reply('Target repository').options[0], icon: 'terminal',
            brand: { state: 'available', resource: { pluginId: repositoryInputTypeRef.pluginId, localId: 'brand' },
                width: 128, height: 128, digest: `sha256:${'a'.repeat(64)}` },
            source: { kind: 'registry', locator: '@example/repository-input' }, version: '2.4.0' });
        const options = [option, ...Array.from({ length: 99 }, (_, index) => InputOptionSchema.parse({
            value: { repositoryId: `example/repository-${index}` }, label: `Repository ${index}`,
        }))];
        rpc.read.mockResolvedValue({ ...reply('Target repository'), options });
        let observed: ReturnType<typeof useInputFieldOptions> | undefined;
        let commits = 0;
        const screen = await renderScreen(<React.Profiler id="flows.F.G4.options" onRender={() => { commits += 1; }}>
            <OptionsProbe serverId={target} workflow={workflow} observe={options => { observed = options; }} />
        </React.Profiler>);
        await waitForHomeGovernance(() => expect(screen.findByTestId('native-field.options')?.props.accessibilityLabel).not.toBe('loading'));
        expect({ status: screen.findByTestId('native-field.options')?.props.accessibilityLabel,
            code: screen.findByTestId('native-field.options')?.props.accessibilityHint }).toEqual({ status: 'ready', code: undefined });
        expect(screen.getTextContent()).toContain('Target repository');
        const admitted = observed!.state(field);
        expect(admitted.options).toEqual(options);
        expect(observed!.resolveOptions(field)).toBe(admitted.options);
        const originalReads = rpc.read.mock.calls.length;
        const settledCommits = commits;
        const unrelated = Array.from({ length: 1_000 }, (_, index) => createSessionFixture({ id: `g4-unrelated-${index}`, serverId: target }));
        for (const session of unrelated) {
            await act(async () => { storage.getState().applySessions([session]); });
        }
        expect(rpc.read.mock.calls.length - originalReads).toBe(0);
        expect(commits - settledCommits).toBe(0);
        for (let refresh = 1; refresh <= 3; refresh += 1) {
            await act(async () => observed!.retry());
            await waitForHomeGovernance(() => expect(rpc.read.mock.calls.length).toBe(originalReads + refresh));
            await flushHookEffects({ cycles: 10 });
        }
        expect(observed!.state(field)).toBe(admitted);
        expect(commits - settledCommits).toBe(0);
        const changed = { ...option, version: '2.5.0', brand: { state: 'retired' as const } };
        rpc.read.mockResolvedValue({ ...reply('Target repository'), options: [changed, ...options.slice(1)] });
        await act(async () => observed!.retry());
        await waitForHomeGovernance(() => expect(observed!.state(field).options[0]).toEqual(changed));
        expect(observed!.state(field)).not.toBe(admitted);
        expect(commits - settledCommits).toBe(1);
        expect(rpc.read.mock.calls.length - originalReads).toBe(4);
        expect(observed!.state(field).options[0]).not.toBe(admitted.options[0]);
        for (let index = 1; index < options.length; index += 1) {
            expect(observed!.state(field).options[index]).toBe(admitted.options[index]);
        }
        expect(observed!.state(field).options[0]?.value).toEqual(admitted.options[0]?.value);
        expect(observed!.resolveOptions(field)).toBe(observed!.state(field).options);
        expect(rpc.read).toHaveBeenCalledWith(expect.objectContaining({ serverUrl: expect.stringContaining('compute-options.example'),
            accountId: 'compute-owner', target: { kind: 'machine', machineId: 'controller-a' },
                input: { consumer: { kind: 'workflow', workflow }, fieldPath: field.path, draftInput: { machineId: 'controller-a' } },
        }));
        await screen.unmount();
    });
});
