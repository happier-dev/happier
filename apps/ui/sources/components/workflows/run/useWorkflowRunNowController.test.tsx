import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { deriveWorkflowReplacementId } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { bindManagedRunStartV1, ManagedAcquireRunStartV1Schema } from '@happier-dev/protocol/machines/managed/agentStartV1';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ExternalActionRequestEnvelopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1, WorkflowRunsOnTargetV1Schema } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createRenderCommitCounter, useRenderCommitCounter } from '@/dev/testkit/performance/counts';
import { renderHook as renderHostHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
  createAccountTokenForTests,
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import {
  installDisconnectedServerSocketBoundary,
  restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createWorkflowDefinitionFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';

import type { WorkflowRunNowPreparationRequest, WorkflowRunNowRequest } from './useWorkflowRunNowController';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

const push = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock({ router: { push } }).module;
});

const executeMock = vi.hoisted(() =>
  vi.fn<
    (
      request: Readonly<{
        actionId: 'workflow.run.start';
        input: unknown;
        target: NonNullable<ExternalActionRequestEnvelopeV1['target']>;
        confirmed: boolean;
      }>,
    ) => Promise<unknown>
  >(),
);
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
// Keep admission-error presentation real below the Radix DOM boundary.
vi.mock('@/utils/web/radixCjs', async () =>
  (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock(),
);
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({ translate: (key, params) =>
    key === 'workflows.issue.fieldInvalid' ? `${key}:${params?.field}` : key });
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { ModalProvider, useModal } = await import('@/modal/ModalProvider');
const { Modal } = await import('@/modal');
let modals: ReturnType<typeof useModal>['state']['modals'] = [];
function ObserveModals() {
  modals = useModal().state.modals;
  return null;
}
function ModalHost({ children }: React.PropsWithChildren) {
  return (
    <ModalProvider>
      <ObserveModals />
      {children}
    </ModalProvider>
  );
}
function renderHook<Value>(useValue: () => Value) {
  return renderHostHook(useValue, { wrapper: ModalHost });
}
const { storage } = await import('@/sync/domains/state/storageStore');
const { retireActiveServerAccountScopeLifetime } =
  await import('@/sync/domains/scope/activeServerAccountScope');
const { publishAppliedActiveServerSnapshot } =
  await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { getActiveServerSnapshot } =
  await import('@/sync/domains/server/serverRuntime');
const { setActiveServerId } =
  await import('@/sync/domains/server/serverProfiles');
let homeA: string;
let homeB: string;
let savedDefinitions: ReturnType<typeof createArtifactStoreBoundary> | null = null;
let connection:
  | Awaited<ReturnType<typeof restoreServerAccountForTest>>
  | undefined;

function serveWorkflowStart(machineId: string) {
  return createExternalActionAccountHttpBoundary({
    serverUrl: 'https://workflow-a.test',
    serverIdentityId: 'srv_workflow_a',
    accountId: 'account-a',
    machineId,
    actionId: 'workflow.run.start',
    tokenEpoch: 0,
    execute: (input, { target, invocation }) =>
      executeMock({ actionId: 'workflow.run.start', input, target, confirmed: invocation?.presentUserConfirmation !== undefined }),
    failure: (result) => {
      const parsed = ActionExecuteFailureSchema.safeParse(result);
      return parsed.success ? parsed.data : null;
    },
  });
}
let workflowStartActions: Awaited<ReturnType<typeof serveWorkflowStart>>;

function startInput(index = 0) {
  return WorkflowRunStartRequestV1Schema.parse(
    executeMock.mock.calls[index]?.[0].input,
  );
}

function setAccountScope(
  scope: { serverId: string; accountId: string } | null,
): void {
  // Model the host reset using the real lifetime owner, not a fake generation.
  retireActiveServerAccountScopeLifetime();
  const serverId = scope?.serverId === 'server-b' ? homeB : homeA;
  if (scope) setActiveServerId(serverId);
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), scope !== null);
  storage.setState({ profileScope: scope ? { ...scope, serverId } : null });
}

/** The one Run UUID the caller allocates for an explicit admission attempt. */
const RUN_ID = '00000000-0000-4000-8000-000000000001';

// Not `as const`: the canonical ingress request takes mutable arrays, and a
// readonly literal would only be assignable through a cast.
const source: WorkflowRunNowRequest['source'] = {
  kind: 'inline',
  definition: { blocks: ['Do the thing'] },
};

function admitted(admission: 'created' | 'existing') {
  return {
    run: createWorkflowRunSummaryFixture({
      id: RUN_ID,
      ownerAccountId: 'account-a',
      origin: { kind: 'direct' },
    }),
    admission,
  };
}

describe('useWorkflowRunNowController', () => {
  it.each([
    undefined,
    { kind: 'failed_in_run' as const, runId: '00000000-0000-4000-8000-000000000077' },
    { kind: 'exact' as const, tests: [{ blockId: 'checkout' }, { blockId: 'pay', scope: [{ kind: 'iteration' as const, blockId: 'rows', index: 1 }] }] },
  ])('sends which tests of a suite were chosen, and nothing about tests otherwise (%o)', async (testSelection) => {
    executeMock.mockImplementation(async () => admitted('created'));
    const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    await act(async () => { await hook.getCurrent().runNow({ runId: RUN_ID, source, project: { machineId: 'machine-1', directory: '/repo' }, ...(testSelection ? { testSelection } : {}) }); });
    expect(startInput().testSelection).toEqual(testSelection);
    expect(Object.hasOwn(startInput(), 'testSelection')).toBe(testSelection !== undefined);
  });
  it('starts the exact saved recipe from palette and key with the invoking Session, and retires captured Account context', async () => {
    savedDefinitions = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
    const session = createSessionFixture({ id: 'invoking-session' });
    homes.answer(homeA, '/v2/sessions/invoking-session', { body: createPlainSessionByIdResponseFixture(session) });
    const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const definitionId = '00000000-0000-4000-8000-000000001128';
    const { buildReviewStartWorkflowDraftSeed } = await import('@/components/sessions/runs/launcher/reviewStartWorkflowDraft');
    const { validateWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowAuthoring');
    const seed = buildReviewStartWorkflowDraftSeed({ input: { sessionId: 'authoring-session',
      reviewers: [{ kind: 'engine', engineId: 'claude', includeSessionTranscript: true }] },
      name: 'Saved review recipe', instructions: 'Review the changes',
      sourceSession: { serverId: homeA, sessionId: 'authoring-session' }, project: undefined, executionTarget: 'session' });
    if (!seed.draft) throw new Error('Expected saved review draft');
    const definition = validateWorkflowEditorDraft(seed.draft).normalizedDefinition;
    if (!definition) throw new Error('Expected valid saved review definition');
    const saved = await createWorkflowDefinition({ definitionId, metadata: { title: seed.name }, definition });
    const { useSavedWorkflowCommands } = await import('./useSavedWorkflowCommands');
    const { executeCommandPaletteKeyboardCommand, registerCommandPaletteActionCatalog } = await import('@/components/appShell/commandPalette/commandPaletteActionRuntime');
    const ids = [`workflow:${definitionId}`];
    const hook = await renderHook(() => useSavedWorkflowCommands(false, ids));
    const commands = hook.getCurrent().build({ serverId: homeA, sessionId: session.id });
    executeMock.mockImplementation(async ({ input }) => ({ admission: 'created', run: createWorkflowRunSummaryFixture({
      id: WorkflowRunStartRequestV1Schema.parse(input).runId, ownerAccountId: 'account-a' }) }));
    await act(async () => { await commands[0]!.action(); });
    expect(startInput()).toMatchObject({ source: { kind: 'saved', definitionId, revision: saved.revision },
      inputs: { sourceSession: { serverId: homeA, sessionId: session.id } } });
    const release = registerCommandPaletteActionCatalog(() => hook.getCurrent().build({ serverId: homeA, sessionId: session.id }));
    try {
      await act(async () => { expect(executeCommandPaletteKeyboardCommand(`workflow:${definitionId}`)).toBe('handled'); });
      await waitForHomeGovernance(() => expect(executeMock.mock.calls).toHaveLength(2));
      expect(startInput(1)).toMatchObject({ source: startInput().source, inputs: startInput().inputs });
      const before = executeMock.mock.calls.length;
      await act(async () => { setAccountScope({ serverId: 'server-b', accountId: 'account-b' }); });
      await act(async () => { void commands[0]!.action(); });
      expect(executeMock.mock.calls).toHaveLength(before);
      expect(modals.length).toBeGreaterThan(0);
    } finally { release(); }
  });
  it('starts another saved Workflow while an earlier start is unconfirmed, and repeats the earlier one unchanged', async () => {
    savedDefinitions = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
    const session = createSessionFixture({ id: 'placement-session' });
    homes.answer(homeA, '/v2/sessions/placement-session', { body: createPlainSessionByIdResponseFixture(session) });
    const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const [first, second] = ['00000000-0000-4000-8000-000000001141', '00000000-0000-4000-8000-000000001142'] as const;
    for (const definitionId of [first, second]) await createWorkflowDefinition({ definitionId, metadata: { title: definitionId },
      definition: createWorkflowDefinitionFixture({ defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      } }) });
    const { useSavedWorkflowCommands } = await import('./useSavedWorkflowCommands');
    const hook = await renderHook(() => useSavedWorkflowCommands(false, [`workflow:${first}`, `workflow:${second}`]));
    const press = (index: number) => act(async () => {
      await hook.getCurrent().build({ serverId: homeA, sessionId: session.id })[index]!.action();
    });
    homes.answer(homeA, '/v3/automations/runs/workflow-storage', { status: 404, body: { error: 'run_not_found' } });
    executeMock.mockImplementation(async () => { throw new Error('Start response lost'); });
    await press(0);
    const unconfirmed = executeMock.mock.calls.length;
    expect(startInput().source).toMatchObject({ definitionId: first });

    executeMock.mockImplementation(async ({ input }) => ({ admission: 'created', run: createWorkflowRunSummaryFixture({
      id: WorkflowRunStartRequestV1Schema.parse(input).runId, ownerAccountId: 'account-a' }) }));
    await press(1);
    expect(startInput(unconfirmed).source).toMatchObject({ definitionId: second });
    expect(startInput(unconfirmed).runId).not.toBe(startInput().runId);
    await press(0);
    expect(startInput(unconfirmed + 1)).toEqual(startInput());
    await press(0);
    expect(startInput(unconfirmed + 2).runId).not.toBe(startInput().runId);
  });

  it('says why a saved Workflow was refused although another was started meanwhile', async () => {
    savedDefinitions = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
    const session = createSessionFixture({ id: 'placement-session' });
    homes.answer(homeA, '/v2/sessions/placement-session', { body: createPlainSessionByIdResponseFixture(session) });
    const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
    const ids = ['00000000-0000-4000-8000-000000001143', '00000000-0000-4000-8000-000000001144'] as const;
    for (const definitionId of ids) await createWorkflowDefinition({ definitionId, metadata: { title: definitionId },
      definition: createWorkflowDefinitionFixture({ defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      } }) });
    const { useSavedWorkflowCommands } = await import('./useSavedWorkflowCommands');
    const hook = await renderHook(() => useSavedWorkflowCommands(false, ids.map(id => `workflow:${id}`)));
    const command = (index: number) => hook.getCurrent().build({ serverId: homeA, sessionId: session.id })[index]!.action();
    const slow = createDeferred<never>();
    executeMock.mockImplementation(async ({ input }) => ({ admission: 'created', run: createWorkflowRunSummaryFixture({
      id: WorkflowRunStartRequestV1Schema.parse(input).runId, ownerAccountId: 'account-a' }) }));
    executeMock.mockImplementationOnce(() => slow.promise);
    let waiting: Promise<unknown> | undefined;
    await act(async () => { waiting = Promise.resolve(command(0)); });
    await waitForHomeGovernance(() => expect(executeMock).toHaveBeenCalledTimes(1));
    await act(async () => { await command(1); });
    expect(executeMock).toHaveBeenCalledTimes(2);
    expect(modals.some(entry => entry.type === 'alert')).toBe(false);
    await act(async () => {
      slow.reject(new WorkflowActionError({ message: 'Not allowed', rawCode: 'workflow_access_denied' }));
      await waiting;
    });
    expect(modals.some(entry => entry.type === 'alert')).toBe(true);
  });
  it('opens placement from the Home command and starts the same input-free Workflow from a Session folder', async () => {
    savedDefinitions = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
    const session = createSessionFixture({ id: 'placement-session' });
    homes.answer(homeA, '/v2/sessions/placement-session', { body: createPlainSessionByIdResponseFixture(session) });
    const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const definitionId = '00000000-0000-4000-8000-000000001131';
    const saved = await createWorkflowDefinition({ definitionId, metadata: { title: 'Release check' },
      definition: createWorkflowDefinitionFixture({ defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      } }) });
    const { useSavedWorkflowCommands } = await import('./useSavedWorkflowCommands');
    const { takeWorkflowRunPress } = await import('./workflowRunPress');
    const hook = await renderHook(() => useSavedWorkflowCommands(false, [`workflow:${definitionId}`]));
    const command = hook.getCurrent().build()[0]!;
    push.mockClear();
    const artifactReads = homes.requestsFor('/v1/artifacts/read').length;

    await act(async () => { await command.action(); });
    expect(push).toHaveBeenCalledWith({ pathname: '/workflows/[id]', params: { id: definitionId, intent: 'run' } });
    expect(takeWorkflowRunPress(definitionId)).toBe(true);
    expect(homes.requestsFor('/v1/artifacts/read')).toHaveLength(artifactReads);
    expect(executeMock).not.toHaveBeenCalled();

    executeMock.mockImplementation(async ({ input }) => ({ admission: 'created', run: createWorkflowRunSummaryFixture({
      id: WorkflowRunStartRequestV1Schema.parse(input).runId, ownerAccountId: 'account-a' }) }));
    await act(async () => { await hook.getCurrent().build({ serverId: homeA, sessionId: session.id })[0]!.action(); });
    expect(startInput()).toMatchObject({
      source: { kind: 'saved', definitionId, revision: saved.revision },
    });
    expect(executeMock.mock.calls[0]?.[0].target).toMatchObject({
      kind: 'machine', machineId: 'machine-1', project: { directory: '/Users/tester/project' },
    });

    await act(async () => { setAccountScope({ serverId: 'server-b', accountId: 'account-b' }); });
    push.mockClear();
    await act(async () => { await command.action(); });
    expect(push).not.toHaveBeenCalled();
  });

  it('prepares missing saved inputs, then refuses the deleted recipe visibly without a fallback', async () => {
    savedDefinitions = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
    const session = createSessionFixture({ id: 'invoking-session' });
    homes.answer(homeA, '/v2/sessions/invoking-session', { body: createPlainSessionByIdResponseFixture(session) });
    const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const definitionId = '00000000-0000-4000-8000-000000001129';
    await createWorkflowDefinition({ definitionId, metadata: { title: 'Needs instructions' },
      definition: createWorkflowDefinitionFixture({ defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      }, inputs: [{ name: 'instructions', valueType: 'string', required: true }] }) });
    const { useSavedWorkflowCommands } = await import('./useSavedWorkflowCommands');
    const ids = [`workflow:${definitionId}`];
    const hook = await renderHook(() => useSavedWorkflowCommands(false, ids));
    const origin = { serverId: homeA, sessionId: session.id };
    await act(async () => { await hook.getCurrent().build(origin)[0]!.action(); });
    expect(executeMock).not.toHaveBeenCalled();
    const preparation = modals.find(entry => entry.type === 'custom');
    if (preparation?.type !== 'custom') throw new Error('Expected the existing Workflow input composer');
    expect(preparation.props).toMatchObject({ sourceArtifactId: definitionId, originSession: origin,
      inputs: [{ name: 'instructions', valueType: 'string', required: true }] });
    const onRun: unknown = preparation.props?.onRun;
    if (typeof onRun !== 'function') throw new Error('Expected Start from the input composer');
    executeMock.mockImplementation(async ({ input }) => ({ admission: 'created', run: createWorkflowRunSummaryFixture({
      id: WorkflowRunStartRequestV1Schema.parse(input).runId, ownerAccountId: 'account-a' }) }));
    await act(async () => { onRun({ instructions: 'Use these instructions' }); });
    await waitForHomeGovernance(() => expect(executeMock).toHaveBeenCalledTimes(1));
    expect(startInput()).toMatchObject({ source: { kind: 'saved', definitionId }, inputs: { instructions: 'Use these instructions' } });
    // Another client deleted the recipe at the genuine Artifact persistence boundary.
    savedDefinitions.clear();
    expect(hook.getCurrent().build(origin).map(command => command.id)).toContain(ids[0]);
    await act(async () => { void hook.getCurrent().build(origin)[0]!.action(); });
    await waitForHomeGovernance(() => expect(modals.some(entry => entry.type === 'alert')).toBe(true));
    expect(executeMock).toHaveBeenCalledTimes(1);
  });
  it('shows the saved Workflow title in the sheet for its assigned key', async () => {
    savedDefinitions = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
    const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const { resetWorkflowLibraryReadsForTests } = await import('../library/workflowLibraryReads');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { ShortcutsSheet } = await import('@/keyboard/shortcutsSheet/ShortcutsSheet');
    const { renderScreen } = await import('@/dev/testkit');
    const definitionId = '00000000-0000-4000-8000-000000001131';
    const title = 'Review the staging rollout';
    await createWorkflowDefinition({ definitionId, metadata: { title },
      definition: createWorkflowDefinitionFixture({ defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      }, inputs: [] }) });
    resetWorkflowLibraryReadsForTests();
    const features = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } } });
    homes.answer(homeA, '/v1/features', { body: features });
    homes.answer(homeA, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId: homeA, snapshot: { status: 'ready', features } });
    const commandId = `workflow:${definitionId}`;
    const screen = await renderScreen(<ShortcutsSheet onClose={() => {}} platform="macos" host="browser"
      singleKeyShortcutsEnabled disabledCommandIds={[]} overrides={{ [commandId]: [{ binding: 'Ctrl+J' }] }} />);
    try {
      expect(screen.findByTestId(`shortcuts-sheet-row-${commandId}`)).not.toBeNull();
      await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(title));
      expect(screen.getTextContent()).not.toContain(definitionId);
    } finally { await screen.unmount(); }
  });

  it('defers workflow definition fetches when useSavedWorkflowCommands is enabled with demanded=false, then loads on demanded=true', async () => {
    savedDefinitions = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
    const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const { resetWorkflowLibraryReadsForTests } = await import('../library/workflowLibraryReads');
    const definitionId = '00000000-0000-4000-8000-000000001130';
    await createWorkflowDefinition({ definitionId, metadata: { title: 'Deploy staging' },
      definition: createWorkflowDefinitionFixture({ defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      }, inputs: [] }) });
    resetWorkflowLibraryReadsForTests();
    const listArtifactCalls: string[] = [];
    const baseBoundary = savedDefinitions;
    savedDefinitions = {
      ...baseBoundary,
      handle: (pathAndSearch, init) => {
        if ((init?.method ?? 'GET').toUpperCase() === 'GET' && pathAndSearch.startsWith('/v1/artifacts')) {
          listArtifactCalls.push(pathAndSearch);
        }
        return baseBoundary.handle(pathAndSearch, init);
      },
    };
    const { useSavedWorkflowCommands } = await import('./useSavedWorkflowCommands');
    const hook = await renderHostHook(
      (props: { demanded: boolean }) => useSavedWorkflowCommands(true, [], { demanded: props.demanded }),
      { initialProps: { demanded: false }, wrapper: ModalHost },
    );
    await act(async () => { await Promise.resolve(); });
    expect(listArtifactCalls).toHaveLength(0);
    expect(hook.getCurrent().build()).toEqual([]);

    await hook.rerender({ demanded: true });
    await waitForHomeGovernance(() => {
      expect(hook.getCurrent().build().map(command => command.title)).toContain('Deploy staging');
    });
    expect(listArtifactCalls.length).toBeGreaterThanOrEqual(1);
  });
  it.each([true, false])('settles the receiving Machine command review before Start (confirm: %s)', async confirmed => {
    const commandSource: WorkflowRunNowRequest['source'] = { kind: 'inline', definition: {
      version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'command',
        actionId: 'machines.command.run', input: { command: { kind: 'literal', value: 'printf QA_RUNS_A_229_UNCONFIRMED' } } }],
    } };
    // The actual READY229 HTTP refusal: the receiving Machine carries the
    // review back before admission. Keep Workflow dispatch and the UI presenter real.
    executeMock.mockImplementationOnce(async ({ input }) => ({ ok: false,
      errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
      details: { reviewDigest: 'MSCiAiJh1KrPkLmLYAEwdx9rcQxLEgmAQPyiZmgnvfU', review: {
        actionArgs: input, preview: { actionId: 'workflow.run.start', actionArgs: input,
          hostReviewedContent: { teamCredentialSources: [] },
          hostReviewedChildren: { children: [{ action: 'machines.command.run', role: 'command',
            input: { command: 'printf QA_RUNS_A_229_UNCONFIRMED' } }] }, summary: 'Start workflow Run.' },
      } },
    }));
    executeMock.mockResolvedValueOnce(admitted('created'));
    // The review says whose Machine this is, so the App reads the Machine's access before it asks.
    const { createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { access } = createPlainMachineRowFixture({ id: 'machine-1', accountId: 'account-a' });
    homes.answer(homeA, 'GET /v1/machines/machine-1/access', { body: { machineId: 'machine-1', custodian: access!.custodian, access,
      canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [] } });
    const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = hook.getCurrent().runNow({ runId: RUN_ID, source: commandSource, refusal: 'inline',
        project: { machineId: 'machine-1', directory: '/home/happier/happier-dev' } });
    });
    await vi.waitFor(() => expect(modals.some(entry => entry.type === 'custom')).toBe(true));
    const review = modals.find(entry => entry.type === 'custom');
    if (review?.type !== 'custom') throw new Error('Expected the receiving Machine review');
    expect(review.props).toMatchObject({ actionId: 'workflow.run.start', actionArgs: startInput(0) });
    const onAnswer: unknown = review.props?.onAnswer;
    if (typeof onAnswer !== 'function') throw new Error('Expected a review decision');
    await act(async () => { onAnswer(confirmed); await pending; });
    await act(async () => { Modal.hide(review.id); });
    expect(executeMock).toHaveBeenCalledTimes(confirmed ? 2 : 1);
    const run = storage.getState().workflowRunsById[workflowRunStoreKey(RUN_ID)];
    if (confirmed) {
      expect(run?.id).toBe(RUN_ID);
      expect(startInput(1)).toEqual(startInput(0));
    } else {
      // The person said No themselves: nothing failed, and Start can be pressed again.
      expect(run).toBeUndefined();
      expect(hook.getCurrent()).toMatchObject({ refusal: null, pendingRunId: null });
    }
  });
  it('starts at once when the sheet that pressed Start already showed what will happen', async () => {
    // The receiving Machine asks only while the press does not say that the person already confirmed.
    executeMock.mockImplementation(async ({ input, confirmed }) => confirmed ? admitted('created') : { ok: false,
      errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
      details: { reviewDigest: 'MSCiAiJh1KrPkLmLYAEwdx9rcQxLEgmAQPyiZmgnvfU', review: { actionArgs: input,
        preview: { actionId: 'workflow.run.start', actionArgs: input, summary: 'Start workflow Run.' } } } });
    const { createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { access } = createPlainMachineRowFixture({ id: 'machine-1', accountId: 'account-a' });
    homes.answer(homeA, 'GET /v1/machines/machine-1/access', { body: { machineId: 'machine-1', custodian: access!.custodian, access,
      canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [] } });
    const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    let settled = false;
    await act(async () => {
      void hook.getCurrent().runNow({ runId: RUN_ID, refusal: 'inline', prepareRequest: async () => ({ source, confirmed: true,
        project: { machineId: 'machine-1', directory: '/home/happier/happier-dev' } }) }).then(() => { settled = true; });
    });
    await vi.waitFor(() => expect(settled || modals.some(entry => entry.type === 'custom')).toBe(true));
    expect(modals.filter(entry => entry.type === 'custom')).toEqual([]);
    expect(executeMock).toHaveBeenCalledTimes(1);
    expect(storage.getState().workflowRunsById[workflowRunStoreKey(RUN_ID)]?.id).toBe(RUN_ID);
  });
  it('one Start only renders its own intent while preserving the admitted Run', async () => {
    const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
    const { useAutomationRunNowController } = await import('@/components/automations/list/useAutomationRunNowController');
    const ownCount = createRenderCommitCounter();
    const otherCount = createRenderCommitCounter();
    const automationCount = createRenderCommitCounter();
    const own = await renderHook(() => {
      useRenderCommitCounter(ownCount);
      return useWorkflowRunNowController(undefined, 'cost:selected-start');
    });
    const other = await renderHook(() => {
      useRenderCommitCounter(otherCount);
      return useWorkflowRunNowController(undefined, 'cost:unrelated-start');
    });
    const automation = await renderHook(() => {
      useRenderCommitCounter(automationCount);
      return useAutomationRunNowController();
    });
    const request = createDeferred<unknown>();
    executeMock.mockReturnValueOnce(request.promise);
    ownCount.reset();
    otherCount.reset();
    automationCount.reset();
    let started!: Promise<unknown>;
    await act(async () => {
      started = own.getCurrent().runNow({ runId: RUN_ID, source });
    });
    expect(own.getCurrent().pendingRunId).toBe(RUN_ID);
    expect(own.getCurrent().stateFor(RUN_ID)).toBe('submitting');
    await act(async () => {
      request.resolve(admitted('created'));
      await started;
    });
    expect(executeMock).toHaveBeenCalledTimes(1);
    expect(storage.getState().workflowRunsById[workflowRunStoreKey(RUN_ID)]?.id).toBe(RUN_ID);
    expect(ownCount.read().commits).toBeGreaterThan(0);
    expect(other.getCurrent().pendingRunId).toBeNull();
    expect(otherCount.read()).toEqual({ renders: 0, commits: 0 });
    expect(automation.getCurrent().stateFor('unrelated-trigger')).toBe('idle');
    expect(automationCount.read()).toEqual({ renders: 0, commits: 0 });
  });
  it('preserves the committed Discussion origin at the shared start boundary', async () => {
    executeMock.mockResolvedValueOnce(admitted('created'));
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    const origin = {
      kind: 'discussion' as const,
      discussion: { serverId: homeA, discussionId: 'discussion-1' },
      addressingMessageId: 'question-1',
    };
    await act(async () => {
      await hook.getCurrent().runNow({ runId: RUN_ID, source, origin });
    });
    expect(executeMock.mock.calls[0]?.[0].input).toMatchObject({ origin });
  });
  async function enableMachinePools() {
    const body = createRootLayoutFeaturesResponse({
      features: { workflows: { enabled: true }, machines: { pools: { enabled: true } } } });
    homes.answer(homeA, '/v1/features', { body });
    homes.answer(homeA, '/v1/features/authenticated', { body });
    const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    await getServerFeaturesSnapshot({ serverId: homeA, force: true });
  }
  it('starts the Run on the saved Session Machine before binding its project', async () => {
    executeMock.mockResolvedValueOnce(admitted('created'));
    const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    const sessionPlacement = { kind: 'machine' as const, target: { serverId: homeA, machineId: 'machine-1' } };
    await act(async () => {
      await hook.getCurrent().runNow({ runId: RUN_ID, source,
        project: { machineId: 'machine-2', directory: '/repo', workspaceRefId: 'old-machine-workspace', sessionPlacement } });
    });
    expect(executeMock.mock.calls[0]?.[0].target).toMatchObject({ kind: 'machine', machineId: 'machine-1',
      project: { machineId: 'machine-1', directory: '/repo', sessionPlacement } });
    expect(executeMock.mock.calls[0]?.[0].target).not.toHaveProperty('project.workspaceRefId');
  });

  it('explains why a Run cannot make a preset with setup from the App alone', async () => {
    const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
    const homeId = 'srv_workflow_a';
    const preset = createPlainManagedMachinePresetFixture({ id: 'app-setup', homeId, revision: 3, name: 'App setup',
      owner: { kind: 'account', accountId: 'account-a' },
      launch: { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, name: 'App setup', choices: {} },
      setup: { scripts: [{ body: 'echo ready', affects: 'none' }] } });
    homes.answer(homeA, '/v1/machines/presets/get', { body: { kind: 'found', preset } });
    homes.answer(homeA, '/v1/machines/managed/actions/get', { status: 404, body: { code: 'managed_not_found' } });
    const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    await act(async () => {
      await hook.getCurrent().runNow({ runId: RUN_ID, source, refusal: 'inline',
        project: { directory: '~', sessionPlacement: { kind: 'preset', homeId, presetId: preset.id } } });
    });
    expect(hook.getCurrent().refusal).toMatchObject({
      message: 'errors.presetSetupNeedsCreatingComputer',
    });
    expect(executeMock).not.toHaveBeenCalled();
    expect(homes.requestsFor('/v1/machines/managed/controller/admit')).toEqual([]);
  });

  it('starts a Run by hand on the asleep computer of its preset, whichever own computer is named beside it', async () => {
    const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
    const { ManagedMachineV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
    const homeId = 'srv_workflow_a';
    const launch = { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, name: 'Image hour', choices: {} };
    const preset = createPlainManagedMachinePresetFixture({ id: 'image-hour', homeId, revision: 3, name: 'Image hour', launch,
      owner: { kind: 'account', accountId: 'account-a' }, hostedProviderSecretRef: { resourceId: 'key', resourceRevision: 1 },
      simultaneousLimit: { maximum: 1 } });
    const asleep = ManagedMachineV1Schema.parse({ id: 'asleep', homeId, custodianAccountId: 'account-a', enrolledMachineId: 'machine-1',
      preset: { id: preset.id, revision: 3, contentEncryptionMode: 'plain' }, homePower: true, allocation: 'bound', creationState: 'active',
      desired: 'stop', desiredWhen: 'now', intentRevision: 4, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
      observation: { availability: 'present', power: 'stopped', storage: 'retained', observedAt: 1 } });
    homes.answer(homeA, '/v1/machines/presets/get', { body: { kind: 'found', preset } });
    const presses: unknown[] = [];
    homes.answer(homeA, '/v1/machines/managed/controller/admit', { select: (input) => {
      presses.push(input);
      return { body: { machine: asleep, presetContent: { content: preset.content, recipients: [] }, replayed: true } };
    } });
    homes.answer(homeA, '/v1/machines/managed/actions/get', { select: (input) => 'creationRequestId' in (input as object)
      ? { status: 404, body: { code: 'managed_not_found' } }
      : { body: { machine: asleep, presetContent: { content: preset.content, recipientEnvelope: null } } } });
    const started = createDeferred<unknown>();
    executeMock.mockReturnValueOnce(started.promise).mockResolvedValue(admitted('created'));
    const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    let pressing!: Promise<unknown>;
    await act(async () => {
      pressing = hook.getCurrent().runNow({ runId: RUN_ID, source, refusal: 'inline',
        project: { machineId: 'laptop', directory: '/Users/person/app', sessionPlacement: { kind: 'preset', homeId, presetId: preset.id } } });
      await vi.waitFor(() => { expect(executeMock).toHaveBeenCalled(); });
    });
    // The Home left the Run to this page, so the person hears that it has to stay open until the computer is on.
    expect(hook.getCurrent().pendingComputer).toMatchObject({ keepOpenFor: 'Image hour' });
    let result: unknown;
    await act(async () => { started.resolve(admitted('created')); result = await pressing; });
    expect(result, JSON.stringify(hook.getCurrent().refusal)).toEqual(admitted('created'));
    expect(executeMock.mock.calls.map(([call]) => call.target)).toEqual([
      { kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory: '~' } }]);
    // The Home picks the computer: this press never says which one, nor whether one has to be made.
    expect(presses).toMatchObject([{ input: { selection: { id: preset.id, revision: 3 }, reuse: true } }]);
    // A person without any computer names only the Preset.
    await act(async () => {
      await hook.getCurrent().runNow({ source, refusal: 'inline',
        project: { directory: '~', sessionPlacement: { kind: 'preset', homeId, presetId: preset.id } } });
    });
    expect(executeMock.mock.calls.at(-1)![0].target).toEqual(
      { kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory: '~' } });

    // A refused start leaves the computer it woke or made running, so the refusal leads to it.
    executeMock.mockResolvedValueOnce({ ok: false, errorCode: 'target_unavailable', error: 'refused' });
    await act(async () => {
      await hook.getCurrent().runNow({ source, refusal: 'inline',
        project: { directory: '~', sessionPlacement: { kind: 'preset', homeId, presetId: preset.id } } });
    });
    expect(hook.getCurrent().refusal?.machineLink).toEqual({
      label: 'runs.openMachine', target: { serverId: homeA, machineId: 'machine-1' } });
    // Another place gets a computer of its own, so the refusal says that this one stays on.
    expect(hook.getCurrent().refusal?.message).toContain('workflows.start.computerStaysOn');
    executeMock.mockResolvedValue(admitted('created'));
    const asked = presses.length;
    await act(async () => {
      result = await hook.getCurrent().runNow({ source, refusal: 'inline',
        project: { directory: '~', sessionPlacement: { kind: 'preset', homeId, presetId: preset.id } } });
    });
    // The same start goes on with that computer instead of asking for another one.
    expect(result).toEqual(admitted('created'));
    expect(presses).toHaveLength(asked);
    executeMock.mockClear();

    homes.answer(homeA, '/v1/machines/managed/controller/admit', { status: 409, body: { code: 'preset_limit_reached' } });
    await act(async () => {
      result = await hook.getCurrent().runNow({ source, refusal: 'inline',
        project: { machineId: 'laptop', directory: '/Users/person/app', sessionPlacement: { kind: 'preset', homeId, presetId: preset.id } } });
    });
    expect(result).toBeNull();
    expect(executeMock).not.toHaveBeenCalled();
    expect(hook.getCurrent().refusal?.message).not.toBe('workflows.problem.generic');
    homes.answer(homeA, '/v1/machines/managed/controller/admit', { status: 409, body: { code: 'plan_lapsed' } });
    await act(async () => {
      result = await hook.getCurrent().runNow({ source, refusal: 'inline',
        project: { machineId: 'laptop', directory: '/Users/person/app', sessionPlacement: { kind: 'preset', homeId, presetId: preset.id } } });
    });
    expect(hook.getCurrent().refusal?.message).toBe('session.startFailure.cause.plan_lapsed');
    await hook.unmount();
  });

  it('starts without a folder on a controller-backed preset even when the Project remembers a folder', async () => {
    const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
    const { ManagedMachineV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
    const homeId = 'srv_workflow_a';
    const controller = { machineId: 'managing-machine', installationId: 'managing-installation' };
    const preset = createPlainManagedMachinePresetFixture({ id: 'local-setup', homeId, revision: 1, name: 'Local',
      owner: { kind: 'account', accountId: 'account-a' }, controller,
      launch: { provider: { pluginId: 'happier.machine.docker-sandboxes', localId: 'docker-sandboxes' }, schemaVersion: 1, name: 'Local', choices: {} } });
    const machine = ManagedMachineV1Schema.parse({
      id: 'local-guest', homeId, custodianAccountId: 'account-a', controller, enrolledMachineId: 'machine-1',
      workflowRunId: RUN_ID, preset: { id: preset.id, revision: preset.revision, contentEncryptionMode: 'plain' },
      allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
      retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
      observation: { availability: 'present', power: 'running', storage: 'retained', observedAt: 1 },
    });
    homes.answer(homeA, '/v1/machines/managed/actions/get', { body: { machine, presetContent: { content: preset.content, recipientEnvelope: null } } });
    homes.answer(homeA, '/v1/machines/presets/get', { body: { kind: 'found', preset } });
    const { setWorkflowProjectSessionPlacement } = await import('@/sync/domains/workflows/workflowProjectTarget');
    const sessionPlacement = { kind: 'preset' as const, homeId, presetId: preset.id };
    const project = WorkflowRunsOnTargetV1Schema.parse(
      setWorkflowProjectSessionPlacement({ machineId: controller.machineId, directory: '/manager/project' }, sessionPlacement));
    executeMock.mockResolvedValueOnce(admitted('created'));
    const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
    const { useWorkflowPlace } = await import('../editor/WorkflowProjectTargetControl');
    const hook = await renderHook(() => ({
      start: useWorkflowRunNowController(),
      place: useWorkflowPlace({ target: project, machineName: 'Manager' }),
    }));
    expect(hook.getCurrent().place.summary).toContain('newSession.folder.noFolder');
    expect(project.directory).toBe('/manager/project');
    await act(async () => {
      await hook.getCurrent().start.runNow({ runId: RUN_ID, source, project, refusal: 'inline' });
    });
    expect(executeMock.mock.calls[0]?.[0].target, JSON.stringify(hook.getCurrent().start.refusal)).toMatchObject({
      machineId: 'machine-1', project: { machineId: 'machine-1', directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 },
    });
    await hook.unmount();
  });

  it('starts a pool-targeted Run on the Machine the pool placement owner resolves, once', async () => {
    const poolId = '00000000-0000-4000-8000-0000000000aa';
    await enableMachinePools();
    homes.answer(homeA, '/v1/machines/managed/actions/get', { status: 404, body: { code: 'managed_not_found' } });
    const resolves: unknown[] = [];
    homes.answer(homeA, 'POST /v1/machines/pools/resolve', { select: (input) => {
      resolves.push(input);
      return { body: { kind: 'resolved', poolId, machineId: 'machine-1', priorityTier: 0 } };
    } });
    executeMock.mockResolvedValueOnce(admitted('created'));
    const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    await act(async () => {
      await hook.getCurrent().runNow({ runId: RUN_ID, source,
        project: { directory: '~', sessionPlacement: { kind: 'pool', homeId: 'srv_workflow_a', poolId, projectFiles: { kind: 'none' } } } });
    });
    expect(startInput()).toMatchObject({ newSessionPlacement: { kind: 'pool', homeId: 'srv_workflow_a', poolId } });
    expect(resolves).toEqual([expect.objectContaining({ poolId, purpose: 'workflow' })]);
    expect(executeMock).toHaveBeenCalledTimes(1);
    expect(executeMock.mock.calls[0]?.[0].target).toEqual({ kind: 'machine', machineId: 'machine-1',
      project: { machineId: 'machine-1', directory: '~', sessionPlacement: { kind: 'machine',
        target: { serverId: homeA, machineId: 'machine-1' }, projectFiles: { kind: 'none' } } } });
  });
  it('starts a new computer from the setup the Pool names, and a retry of the same Run finds that computer again', async () => {
    const poolId = '00000000-0000-4000-8000-0000000000ac';
    const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
    const { ManagedMachineV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
    const homeId = 'srv_workflow_a';
    const preset = createPlainManagedMachinePresetFixture({ id: 'pool-setup', homeId, revision: 3, name: 'Pool setup',
      launch: { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, name: 'Pool setup', choices: {} },
      owner: { kind: 'account', accountId: 'account-a' }, hostedProviderSecretRef: { resourceId: 'key', resourceRevision: 1 } });
    const made = ManagedMachineV1Schema.parse({ id: 'made', homeId, custodianAccountId: 'account-a', enrolledMachineId: 'machine-1',
      preset: { id: preset.id, revision: 3, contentEncryptionMode: 'plain' }, homePower: true, homeCreation: {}, allocation: 'bound', creationState: 'active',
      desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
      observation: { availability: 'present', power: 'running', storage: 'retained', observedAt: 1 } });
    await enableMachinePools();
    const answers: object[] = [{ kind: 'start_preset', poolId, priorityTier: 0, preset: { homeId, id: preset.id, revision: 3 } }];
    homes.answer(homeA, 'POST /v1/machines/pools/resolve', { select: () => ({ body: answers[0] }) });
    homes.answer(homeA, '/v1/machines/presets/get', { body: { kind: 'found', preset } });
    const presses: unknown[] = [];
    homes.answer(homeA, '/v1/machines/managed/controller/admit', { select: (input) => {
      presses.push(input);
      return { body: { machine: made, presetContent: { content: preset.content, recipients: [] }, replayed: false } };
    } });
    homes.answer(homeA, '/v1/machines/managed/actions/get', { select: (input) => 'creationRequestId' in (input as object) && presses.length === 0
      ? { status: 404, body: { code: 'managed_not_found' } }
      : { body: { machine: made, presetContent: { content: preset.content, recipientEnvelope: null } } } });
    homes.answer(homeA, '/v1/machines/managed/actions/birth.get', { body: { source: null } });
    executeMock.mockResolvedValueOnce({ ok: false, errorCode: 'target_unavailable', error: 'refused' });
    const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    const press = async () => await act(async () => {
      await hook.getCurrent().runNow({ runId: RUN_ID, source, refusal: 'inline',
        project: { directory: '~', sessionPlacement: { kind: 'pool', homeId, poolId } } });
    });
    await press();
    expect(executeMock.mock.calls.map(([call]) => call.target), JSON.stringify(hook.getCurrent().refusal)).toEqual([
      { kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory: '~' } }]);
    // The Pool's own maximum counts this computer, so the start names the Pool and takes no other free one.
    expect(presses).toMatchObject([{ input: { selection: { id: preset.id, revision: 3, poolId } } }]);
    expect(presses[0]).not.toHaveProperty('input.reuse');

    // Its own computer now fills the Pool, which has no other place to offer.
    answers[0] = { kind: 'unavailable', poolId, reason: 'maximum_reached' };
    executeMock.mockResolvedValueOnce(admitted('created'));
    await press();
    expect(executeMock).toHaveBeenCalledTimes(2);
    expect(executeMock.mock.calls[1]![0].target).toEqual(executeMock.mock.calls[0]![0].target);
    expect(presses).toHaveLength(1);
    await hook.unmount();
  });
  /** A Home that makes one computer per request from the setups its Pools name. */
  async function openHomeThatMakesComputers(ownsRunComputer = false) {
    const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
    const { ManagedMachineV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
    const homeId = 'srv_workflow_a';
    const poolA = '00000000-0000-4000-8000-0000000000ad';
    const poolB = '00000000-0000-4000-8000-0000000000ae';
    const presets = ['setup-a', 'setup-b'].map(id => createPlainManagedMachinePresetFixture({ id, homeId, revision: 3, name: id,
      launch: { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, name: id, choices: {} },
      owner: { kind: 'account', accountId: 'account-a' }, hostedProviderSecretRef: { resourceId: 'key', resourceRevision: 1 } }));
    await enableMachinePools();
    homes.answer(homeA, 'POST /v1/machines/pools/resolve', { select: (input) => {
      const { poolId } = input as { poolId: string };
      return { body: { kind: 'start_preset', poolId, priorityTier: 0, preset: { homeId, id: poolId === poolA ? 'setup-a' : 'setup-b', revision: 3 } } };
    } });
    homes.answer(homeA, '/v1/machines/presets/get', { select: (input) => ({ body: {
      kind: 'found', preset: presets.find(preset => preset.id === (input as { id: string }).id) } }) });
    type Row = Record<string, unknown> & { id: string; preset: NonNullable<ManagedMachineV1['preset']> };
    const made: { requestId: string; agentStart?: unknown; row: Row; answer: () => ReturnType<typeof answer> }[] = [];
    const answer = (row: Row) => ({ body: { machine: ManagedMachineV1Schema.parse(row),
      presetContent: { content: presets.find(preset => preset.id === row.preset.id)!.content, recipientEnvelope: null } } });
    homes.answer(homeA, '/v1/machines/managed/controller/admit', { select: (value) => {
      const { requestId, input, originalActionEnvelope } = value as { requestId: string; input: { selection: { id: string }; workflowRunId?: string };
        originalActionEnvelope?: { input: { agentStart?: unknown; workflowRunId?: string } } };
      const workflowRunId = ownsRunComputer ? input.workflowRunId ?? originalActionEnvelope?.input.workflowRunId : undefined;
      if (ownsRunComputer && (!workflowRunId || requestId !== deriveWorkflowReplacementId([
        'workflow.run.computer', workflowRunId, JSON.stringify(['preset', homeId, input.selection.id]),
      ]))) return { status: 409, body: { code: 'request_conflict' } };
      let entry = made.find(item => item.requestId === requestId);
      if (!entry) {
        const id = `made-${made.length + 1}`;
        const row: Row = { id, homeId, custodianAccountId: 'account-a', enrolledMachineId: `machine-${made.length + 1}`,
          preset: { id: input.selection.id, revision: 3, contentEncryptionMode: 'plain' }, homePower: true, homeCreation: {}, allocation: 'bound',
          creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' },
          wakeOnAcceptedMessage: true, observation: { availability: 'present', power: 'running', storage: 'retained', observedAt: 1 },
          ...(workflowRunId ? { workflowRunId } : {}) };
        entry = { requestId, agentStart: originalActionEnvelope?.input.agentStart, row, answer: () => answer(row) };
        made.push(entry);
      }
      const { machine, presetContent } = answer(entry.row).body;
      return { body: { machine, presetContent: { content: presetContent.content, recipients: [] }, replayed: false } };
    } });
    homes.answer(homeA, '/v1/machines/managed/actions/get', { select: (value) => {
      const target = value as { creationRequestId?: string; managedId?: string };
      const entry = made.find(item => item.requestId === target.creationRequestId || item.row.id === target.managedId);
      return entry ? answer(entry.row) : { status: 404, body: { code: 'managed_not_found' } };
    } });
    homes.answer(homeA, '/v1/machines/managed/actions/birth.get', { body: { source: null } });
    const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
    const open = () => renderHook(() => useWorkflowRunNowController());
    let hook = await open();
    const poolPlace = (poolId: string) => ({ kind: 'pool' as const, homeId, poolId });
    return { made, get hook() { return hook; }, poolA: poolPlace(poolA), poolB: poolPlace(poolB), setup: { kind: 'preset' as const, homeId, presetId: 'setup-a' },
      async reopen() {
        await hook.unmount();
        await act(async () => retireActiveServerAccountScopeLifetime());
        hook = await open();
      },
      /** One press and the computer it went to: the one that took the Run, or the one its refusal leads to. */
      press: async (sessionPlacement: ReturnType<typeof poolPlace> | { kind: 'preset'; homeId: string; presetId: string }, ends: 'refused' | 'starts', runId?: string) => {
        executeMock.mockReset();
        executeMock.mockImplementationOnce(async ({ input, target }) => {
          if (ends === 'refused') return { ok: false, errorCode: 'target_unavailable', error: 'refused' };
          if (!ownsRunComputer) return admitted('created');
          const runId = WorkflowRunStartRequestV1Schema.parse(input).runId;
          return { ...admitted('created'), run: createWorkflowRunSummaryFixture({
            ...admitted('created').run, id: runId, machineId: target.kind === 'machine' ? target.machineId : undefined,
          }) };
        });
        const project = WorkflowRunsOnTargetV1Schema.parse({ directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1, sessionPlacement });
        await act(async () => { await hook.getCurrent().runNow({ ...(runId ? { runId } : {}), source, refusal: 'inline', project }); });
        const target = hook.getCurrent().refusal?.machineLink?.target;
        const link = target && 'machineId' in target ? target.machineId : undefined;
        const executionTarget = executeMock.mock.calls[0]?.[0].target;
        return link ?? (executionTarget?.kind === 'machine' ? executionTarget.machineId : null);
      } };
  }
  it.each([['of its own', undefined], ['that its screen keeps', RUN_ID]])('goes where the person chose last, and back to the computer it already had there, with a Run id %s', async (_, runId) => {
    const { press, made, poolA, poolB, setup, hook } = await openHomeThatMakesComputers();
    expect(await press(poolA, 'refused', runId), JSON.stringify(hook.getCurrent().refusal)).toBe('machine-1');
    expect(await press(poolB, 'refused', runId)).toBe('machine-2');
    expect(await press(setup, 'refused', runId)).toBe('machine-3');
    expect(await press(poolA, 'refused', runId)).toBe('machine-1');
    expect(await press(setup, 'refused', runId)).toBe('machine-3');
    expect(await press(poolB, 'refused', runId)).toBe('machine-2');
    expect(made).toHaveLength(3);
    await hook.unmount();
  });
  const gone = { creationState: 'canceled', desired: 'delete', allocation: 'confirmed-absent', homeCreation: {}, enrolledMachineId: undefined, observation: undefined };
  it.each([
    ['is gone', gone, 0],
    // What the Home could not finish goes first, so a new try never leaves two.
    ['was given up by the Home', { homeCreation: { errorCode: 'machine_registration_unconfirmed' }, enrolledMachineId: undefined }, 1],
    // It signed in, so somebody may use it from another device while this app's own list still shows it offline.
    ['signed in before the Home gave it up', { homeCreation: { errorCode: 'machine_registration_unconfirmed' } }, 0],
  ] as const)('gives the next try another computer once the earlier one %s', async (_, left, removals) => {
    const { press, made, poolA, hook } = await openHomeThatMakesComputers();
    homes.answer(homeA, '/v1/machines/managed/actions/references.get', { body: { homeId: 'srv_workflow_a', machineId: null, coverage: 'complete', references: [], unavailable: [] } });
    const removed: unknown[] = [];
    homes.answer(homeA, '/v1/machines/managed/controller/admit-control', { select: (input) => {
      removed.push(input);
      Object.assign(made[0]!.row, gone);
      const { body } = made[0]!.answer();
      return { body: { machine: body.machine, presetContent: { content: body.presetContent.content, recipients: [] }, replayed: false } };
    } });
    expect(await press(poolA, 'refused', RUN_ID)).toBe('machine-1');
    Object.assign(made[0]!.row, left);
    const unseen = createMachineFixture({ id: 'machine-1', active: false, daemonStateVersion: 0 });
    storage.setState({ machines: { [unseen.id]: unseen }, machineListByServerId: { [homeA]: [unseen] } });
    expect(await press(poolA, 'refused', RUN_ID), JSON.stringify(hook.getCurrent().refusal)).toBe('machine-2');
    expect(removed).toHaveLength(removals);
    await hook.unmount();
  });
  it.each([false, true])('reopens an unrecorded Start after a lost computer answer (computer deleted: %s)', async (deleted) => {
    const home = await openHomeThatMakesComputers(true);
    homes.answer(homeA, '/v1/machines/managed/actions/get', { select: value => 'creationRequestId' in (value as object)
      ? { status: 404, body: { code: 'managed_not_found' } } : { status: 503, body: { code: 'admission_unavailable' } } });
    expect(await home.press(home.setup, 'starts', RUN_ID)).toBeNull();
    expect(executeMock).not.toHaveBeenCalled();
    expect(home.made).toHaveLength(1);
    expect(home.made[0]!.row.workflowRunId).toBe(RUN_ID);
    if (deleted) {
      Object.assign(home.made[0]!.row, gone);
      workflowStartActions = await serveWorkflowStart('machine-2');
    }

    await home.reopen();
    homes.answer(homeA, '/v1/machines/managed/actions/get', { select: value => {
      const query = value as { managedId?: string; creationRequestId?: string };
      return home.made.find(item => item.row.id === query.managedId || item.requestId === query.creationRequestId)?.answer()
        ?? { status: 404, body: { code: 'managed_not_found' } };
    } });
    const machineId = await home.press(home.setup, 'starts', RUN_ID);
    expect(executeMock, JSON.stringify(home.hook.getCurrent().refusal)).toHaveBeenCalledTimes(1);
    expect(machineId).toBe(deleted ? 'machine-2' : 'machine-1');
    expect(home.made).toHaveLength(deleted ? 2 : 1);
    const latest = home.made.at(-1)!;
    const run = startInput();
    expect(run.runId).toBe(latest.row.workflowRunId);
    expect(run.managedCreation).toMatchObject({ managedId: latest.row.id });
    expect(storage.getState().workflowRunsById[workflowRunStoreKey(run.runId)]?.summary).toMatchObject({ id: run.runId, machineId });
    if (deleted) expect(run.runId).not.toBe(RUN_ID);
    else expect(run.runId).toBe(RUN_ID);
    await home.hook.unmount();
  });
  it('says that a computer is still being made, and goes on with it at the next press', async () => {
    const { press, made, poolA, hook } = await openHomeThatMakesComputers();
    expect(await press(poolA, 'refused')).toBe('machine-1');
    const { enrolledMachineId } = made[0]!.row;
    delete made[0]!.row.enrolledMachineId;
    expect(await press(poolA, 'starts')).toBeNull();
    expect(hook.getCurrent().refusal?.message).toBe('managedMachines.creation.stillBeingMade');
    Object.assign(made[0]!.row, { enrolledMachineId });
    expect(await press(poolA, 'starts')).toBe('machine-1');
    expect(made).toHaveLength(1);
    await hook.unmount();
  });
  it('starts nothing when the person stops the sleeping computer that the Home wakes for the Run', async () => {
    const { press, made, setup, hook } = await openHomeThatMakesComputers();
    expect(await press(setup, 'starts')).toBe('machine-1');
    Object.assign(made[0]!.row, { homeCreation: { errorCode: 'creation_canceled' }, desired: 'stop', observation: { availability: 'present', power: 'stopped', storage: 'retained', observedAt: 2 } });
    homes.answer(homeA, '/v1/machines/managed/controller/admit', { select: () => {
      const { machine, presetContent } = made[0]!.answer().body;
      return { body: { machine, presetContent: { content: presetContent.content, recipients: [] }, replayed: false } };
    } });
    expect(await press(setup, 'starts')).toBeNull();
    expect(executeMock).not.toHaveBeenCalled();
    expect(hook.getCurrent().refusal?.message).toBe('workflows.runState.cancelled');
    await hook.unmount();
  });
  it('leaves the Run with the computer the Home makes, and joins the one that computer started', async () => {
    const { press, made, setup, hook } = await openHomeThatMakesComputers();
    expect(await press(setup, 'starts')).toBe('machine-1');
    const handed = ManagedAcquireRunStartV1Schema.parse(made[0]!.agentStart);
    const bound = bindManagedRunStartV1(handed, { homeId: 'srv_workflow_a', managedId: 'made-1', machineId: 'machine-1' });
    // Both send one request, or the Home would refuse the second as another Run under the same id.
    expect(executeMock.mock.calls[0]![0]).toMatchObject({ input: bound.input, target: { project: bound.project } });
    expect(bound.input).toEqual({ runId: handed.workflowRun.runId, source });
    await hook.unmount();
  });
  it('joins the Run its earlier press left with the computer, and starts another one only for changed work', async () => {
    const { press, made, setup, hook } = await openHomeThatMakesComputers();
    homes.answer(homeA, '/v1/machines/managed/actions/get', { select: value => 'creationRequestId' in (value as object)
      ? { status: 404, body: { code: 'managed_not_found' } } : { status: 503, body: { code: 'admission_unavailable' } } });
    expect(await press(setup, 'starts')).toBeNull();
    const handed = ManagedAcquireRunStartV1Schema.parse(made[0]!.agentStart).workflowRun.runId;
    homes.answer(homeA, '/v1/machines/managed/actions/get', { select: () => made[0]!.answer() });
    expect(await press(setup, 'refused')).toBe('machine-1');
    expect(startInput().runId).toBe(handed);
    // That Run was refused, so this is a new one on the same computer.
    expect(await press(setup, 'starts')).toBe('machine-1');
    expect(startInput().runId).not.toBe(handed);
    expect(made).toHaveLength(1);
    await hook.unmount();
  });
  it('says that the computer is still being made when an earlier press takes the room of its setup', async () => {
    const { press, made, setup, hook } = await openHomeThatMakesComputers();
    expect(await press(setup, 'starts')).toBe('machine-1');
    homes.answer(homeA, '/v1/machines/managed/controller/admit', { status: 409, body: { code: 'preset_limit_reached' } });
    homes.answer(homeA, '/v1/machines/managed/actions/list', { select: () => ({ body: { machines: [made[0]!.answer().body] } }) });
    Object.assign(made[0]!.row, { homeCreation: { pending: true }, enrolledMachineId: undefined });
    expect(await press(setup, 'starts')).toBeNull();
    expect(hook.getCurrent().refusal?.message).toBe('managedMachines.creation.stillBeingMade');
    Object.assign(made[0]!.row, { homeCreation: {} });
    expect(await press(setup, 'starts')).toBeNull();
    expect(hook.getCurrent().refusal?.message).not.toBe('managedMachines.creation.stillBeingMade');
    await hook.unmount();
  });
  it('names the Run that the only computer of the setup works for, with a way to it, and never advises to delete the computer', async () => {
    const { press, made, setup, hook } = await openHomeThatMakesComputers();
    expect(await press(setup, 'starts')).toBe('machine-1');
    const busy = createWorkflowRunSummaryFixture({ id: '00000000-0000-4000-8000-0000000000b1', ownerAccountId: 'account-a', state: 'running', machineId: 'machine-1' });
    const list = (runs: unknown[]) => homes.answer(homeA, '/v3/automations/runs/workflow-storage', { select: value => {
      const { request } = value as { request?: { machineId?: string } };
      return { body: { runs: request?.machineId === 'machine-1' ? runs : [], acceptedEnvelopesByRunId: { [busy.id]: null }, keyCensusByRunId: {} } };
    } });
    homes.answer(homeA, '/v1/machines/managed/controller/admit', { status: 409, body: { code: 'preset_limit_reached' } });
    // A computer made without a setup is listed as the row itself.
    const { preset: _preset, ...other } = { ...made[0]!.row, id: 'made-by-hand', enrolledMachineId: 'machine-9',
      launch: { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, name: 'By hand', choices: {} },
      resource: { contributionRef: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, value: { id: 'by-hand' } } };
    homes.answer(homeA, '/v1/machines/managed/actions/list', { select: () => ({ body: { machines: [other, made[0]!.answer().body] } }) });
    list([busy]);
    await press(setup, 'starts');
    expect(hook.getCurrent().refusal).toMatchObject({ message: 'workflows.destination.now.presetBusy',
      machineLink: { label: 'workflows.destination.now.open', target: { serverId: homeA, runId: busy.id } } });
    // Something else goes on there, for example a Session: no Run is named.
    list([]);
    await press(setup, 'starts');
    expect(hook.getCurrent().refusal?.message).toBe('workflows.destination.now.presetFull');
    expect(hook.getCurrent().refusal?.machineLink).toBeUndefined();
    // Woken for another Run that hasn't started yet: that one is named.
    Object.assign(made[0]!.row, { homeCreation: { pending: true, run: { runId: busy.id, title: 'Weekly checks' } } });
    await press(setup, 'starts');
    expect(hook.getCurrent().refusal?.message).toBe('workflows.destination.now.presetBusy');
    expect(executeMock).not.toHaveBeenCalled();
    await hook.unmount();
  });
  it.each(['new computer', 'reused computer with foreign custody'] as const)(
    'checks the enrolled computer for an encrypted member’s Team Preset press (%s)', async scenario => {
    const foreign = scenario === 'reused computer with foreign custody';
    const runId = foreign ? '00000000-0000-4000-8000-000000000221' : RUN_ID;
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
    retireActiveServerAccountScopeLifetime();
    storage.setState({ profileScope: { serverId: resolveServerProfileScopeIdForIdentifier(homeA), accountId: 'account-a' } });
    const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
    const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const { MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1 } = await import('@happier-dev/protocol/machines/managed/managedMachinePresetV1');
    const { ManagedMachineV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
    const secret = new Uint8Array(32).fill(41);
    const { createSealingLegacyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
    const { encodeBase64 } = await import('@/encryption/base64');
    const { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } = await import('@happier-dev/protocol/account/encryptionMode');
    homes.answer(homeA, 'GET /v1/account/encryption', { body: { mode: 'e2ee', updatedAt: 1 } });
    const currentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId: 'account-a', homeId: 'srv_workflow_a', secret });
    homes.answer(homeA, '/v1/account/encryption/currentness', { body: currentness });
    homes.answer(homeA, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, { body: currentness });
    const credentials = { token: createAccountTokenForTests('account-a', { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
    await connection?.dispose();
    connection = await restoreServerAccountForTest({
      serverUrl: 'https://workflow-a.test', serverIdentityId: 'srv_workflow_a', accountId: 'account-a',
      credentials, request: (url, init) => homes.request(url, init),
    });
    setAccountScope({ serverId: 'server-a', accountId: 'account-a' });
    await homes.switchAccount(homeA, 'account-a', credentials);
    const { setup, hook: setupHook } = await openHomeThatMakesComputers();
    await setupHook.unmount();
    (await import('@/sync/api/account/apiAccountEncryptionMode')).invalidateAccountEncryptionModeCache();
    const controller = { machineId: 'team-controller', installationId: 'team-controller-installation' };
    const preset = createPlainManagedMachinePresetFixture({ id: setup.presetId, homeId: setup.homeId, revision: 3, name: 'Team setup',
      launch: { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, name: 'Team setup', choices: {} },
      owner: { kind: 'team', teamId: 'team-1' }, controller, teamAcquireDelegated: true });
    const reported = createDeferred<void>();
    let acceptedRequest: string | undefined;
    const { machine } = await answerExternalActionAccountForHome(homes, homeA, { actionId: 'machines.managed.acquire', tokenEpoch: 0,
      ...controller, custodian: { accountId: 'account-b', displayName: 'B' }, managedAcquireDelegation: true, requesterInvocation: 'optional',
      execute: async (input, opened) => {
        expect(input).toMatchObject({ selection: { id: preset.id }, reuse: true });
        expect(input).not.toHaveProperty('agentStart');
        acceptedRequest = opened.requestId;
        if (!foreign) await reported.promise;
        return { managedId: 'team-computer' };
      } });
    const installationMlDsa65PublicKey = machine.installationMlDsa65PublicKey!;
    homes.answer(homeA, '/v1/machines/presets/get', { body: { kind: 'found', preset } });
    homes.answer(homeA, MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1, { body: { kind: 'resolved', controller,
      controllerAccess: { custodian: { accountId: 'account-b' }, installationMlDsa65PublicKey } } });
    homes.answer(homeA, '/v1/machines/managed/actions/get', { select: input => 'creationRequestId' in (input as object)
      ? { status: 404, body: { code: 'managed_not_found' } }
      : { body: { machine: ManagedMachineV1Schema.parse({
        id: 'team-computer', homeId: setup.homeId, custodianAccountId: 'account-b', enrollmentAccountId: 'account-a',
        controller, creationRequestId: foreign ? 'previous-press' : acceptedRequest, enrolledMachineId: 'team-guest', allocation: 'bound', creationState: 'active',
        desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        preset: { id: preset.id, revision: 3, contentEncryptionMode: 'plain' },
        observation: { availability: 'present', power: 'running', storage: 'retained', observedAt: 1 },
      }), presetContent: { content: preset.content, recipientEnvelope: null } } } });
    const { default: nacl } = await import('tweetnacl');
    const { installationRecipientAnswerFixture, installationXWingFixture } =
      await import('../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit');
    const { getRandomBytes } = await import('@/platform/cryptoRandom');
    const { makeSignedAccountResourceRecipient } = await import('@/dev/testkit/harness/accountResourceRecipient');
    const { deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { deriveAccountMlDsa65PublicKey } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
    const { signMachineInstallationBindingV1 } = await import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1');
    const { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { PROMPT_LIBRARY_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
    const { WORKFLOW_RUN_START_ACTION_ID_V1: actionId } = await import('@happier-dev/protocol/actions/actionIds');
    const { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationRequestV1Schema,
      ExternalActionExecutionAuthorizationV1Schema } =
      await import('@happier-dev/protocol/actions/externalActionApi');
    const { projectExternalActionMachineRuntimeDemandV1 } = await import('@happier-dev/protocol/actions/actionSpecs');
    const { computeExternalActionRequestEnvelopeDigestV1 } = await import('@happier-dev/protocol/actions/externalActionExecutionAuthorization');
    const { projectExternalActionEncryptionBindingV2, openExternalActionRequestV2, prepareExternalActionResponseV2 } =
      await import('@happier-dev/protocol/actions/externalActionEncryption');
    const { openManagedControllerActionCodecV1 } = await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1');
    const machineId = 'team-guest';
    const installationId = 'team-guest-installation';
    const installedEd = installationKeyPairFixture(getRandomBytes(32));
    const installation = installationRecipientAnswerFixture(installedEd, installationId);
    const accountId = 'account-a';
    const signingSeed = deriveAccountSigningSeedV2(secret);
    const { projection: custodianRecipient } = await makeSignedAccountResourceRecipient({
      homeId: setup.homeId, accountId, recoverySecret: secret, incumbentSigningSeed: secret, pqSigningSeed: signingSeed,
    });
    const installationBinding = await signMachineInstallationBindingV1({
      recoverySecret: secret, randomBytes: getRandomBytes,
      accountMlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url'),
      payload: { v: 1, homeId: setup.homeId, accountId, machineId, installationId,
        installationMlDsa65Pk: installation.installationMlDsa65PublicKey, installationXWingPk: installation.installationXWingPublicKey },
    });
    expect(installationBinding).toBeTruthy();
    const admittedCustodian = foreign ? 'another-account' : accountId;
    const guest = { ...createPlainMachineRowFixture({ id: machineId, accountId: admittedCustodian }), accessClass: 'restricted',
      installationMlDsa65PublicKey: encodeBase64(installedEd.publicKey, 'base64url'), installationId,
      access: { custodian: { accountId: admittedCustodian, displayName: 'Guest custodian' }, role: 'use', resourceMode: 'e2ee',
        accessState: 'ready', sessionStart: 'scoped', effectiveAccessClass: 'restricted' } };
    homes.answer(homeA, 'POST /v1/machines/read-batch', { select: async input => ({
      body: await createMachineReadBatchResponseFixture(input, id => id === machineId ? guest : id === machine.id ? machine : null).json(),
    }) });
    homes.answer(homeA, `GET /v1/machines/${machineId}`, { body: { machine: guest } });
    homes.answer(homeA, `GET /v1/machines/${machineId}/access`, { body: { machineId, custodian: guest.access.custodian,
      access: guest.access, canManage: false, grants: [], ownDirectGrant: false, ownAccessSources: [] } });
    homes.answer(homeA, PROMPT_LIBRARY_ROWS_ROUTE_V1, { body: { status: 'listed', rows: [] } });
    homes.answer(homeA, '/v2/account/settings', { body: { content: null, version: 7 } });
    homes.answer(homeA, 'GET /v1/account/entity-rows/connected-accounts/purposes', { body: { status: 'absent' } });
    const workflowSource = { kind: 'inline', definition: { version: 1, inputs: [], defaults: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      teamCredentialBindings: [{
        v: 1, slot: { kind: 'provider_model' }, teamId: 'team-1', resourceId: 'team-resource',
        expectedResourceRevision: 4, deliveryMode: 'brokered',
        providerModelSelection: { agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'team-model' },
      }],
    }, blocks: [
      { kind: 'step', id: 'check', document: { text: 'Read the project', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
    ] } } satisfies WorkflowRunNowRequest['source'];
    let mintIssue: unknown;
    homes.answer(homeA, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: body => {
      const { envelope, workflowRequesterConfirmation } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      expect(envelope.target).toMatchObject({ kind: 'machine', machineId });
      const answer = { v: 1, token: 'home-restricted-workflow', installationRecipient: {
        ...installation, accessClass: 'restricted', installationBinding, custodianRecipient,
      }, binding: { serverIdentityId: setup.homeId, accountId, authentication: { kind: 'account', tokenEpoch: 0 }, actionId,
        requestId: envelope.requestId, target: envelope.target, machineId, installationId, admittedMachineRole: 'use',
        accountEncryptionMode: 'e2ee', custodianAccountId: accountId, restrictedTarget: true, restrictedWorkflowStart: true, workflowRequesterConfirmation,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
      };
      const verified = ExternalActionExecutionAuthorizationV1Schema.safeParse(answer);
      if (!verified.success) mintIssue = verified.error.issues;
      return { body: answer };
    } });
    const actionPath = `/v1/actions/${actionId}`;
    homes.answer(homeA, actionPath, { select: async body => {
      const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      if (envelope.v !== 2 || !executionAuthorization) throw new Error('Expected the authorized encrypted Workflow');
      const opened = await openManagedControllerActionCodecV1({ authorization: executionAuthorization, includeInvocation: true,
        installationXWing: installationXWingFixture(installedEd.secretKey), machineId, installationId, serverIdentityId: setup.homeId });
      expect(opened?.restrictedWorkflowBirth?.birth).toMatchObject({
        runDataKey: expect.any(String), dataEncryptionKey: expect.any(String), questionKey: expect.any(String),
      });
      if (!opened?.material) throw new Error('Expected the installed Workflow transport');
      const binding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
      expect(openExternalActionRequestV2({ envelope, binding, material: opened.material,
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 })).toMatchObject({
        input: { runId: RUN_ID, source: workflowSource },
      });
      const result = admitted('created');
      return { body: prepareExternalActionResponseV2({ request: envelope, binding, executedMachineId: machineId, material: opened.material,
        randomBytes: getRandomBytes, execution: { ok: true, result: { ...result, run: { ...result.run, machineId } } } }).response };
    } });
    const lifetime = captureActiveServerAccountScopeLifetime();
    expect(lifetime).toBeTruthy();
    if (!lifetime) throw new Error('Expected the requester’s Account scope');
    const mountPicker = () => renderHook(() => useWorkflowRunNowController(lifetime, `encrypted-team-preset:${scenario}`));
    const picker = await mountPicker();
    let reopened: Awaited<ReturnType<typeof mountPicker>> | undefined;
    let refusal: unknown;
    let pressed: ReturnType<ReturnType<typeof picker.getCurrent>['runNow']> | undefined;
    await act(async () => {
      pressed = picker.getCurrent().runNow({ runId, source: workflowSource, refusal: 'inline',
        project: { directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1, sessionPlacement: setup } });
    });
    if (foreign) {
      await waitForHomeGovernance(() => {
        const paths = homes.requests.map(request => request.path).join(', ');
        expect(acceptedRequest, paths).toBeDefined();
        expect(picker.getCurrent().refusal, paths).toMatchObject({ code: 'admission_unavailable' });
      });
      await expect(pressed).resolves.toBeNull();
      expect(homes.requestsFor(bindExternalActionExecutionAuthorizationHttpPathV1(actionId))).toHaveLength(0);
      expect(homes.requestsFor(actionPath)).toHaveLength(0);
      await picker.unmount();
      return;
    }
    // Always release the simulated computer, even if a pending assertion fails.
    try {
      await waitForHomeGovernance(() => expect(acceptedRequest, homes.requests.map(request => request.path).join(', ')).toBeDefined());
      await picker.unmount();
      reopened = await mountPicker();
      expect(reopened.getCurrent().pendingComputer).toMatchObject({ keepOpenFor: 'Team setup' });
      expect(homes.requestsFor(actionPath)).toHaveLength(0);
    } finally {
      await act(async () => { reported.resolve(); await pressed; });
      refusal = reopened?.getCurrent().refusal;
      await reopened?.unmount();
    }
    await expect(pressed, JSON.stringify({ refusal, mintIssue, paths: homes.requests.map(request => request.path) })).resolves.toMatchObject({
      admission: 'created', run: { id: RUN_ID, machineId },
    });
    expect(homes.requestsFor(actionPath)).toHaveLength(1);
  });
  it.each([['somebody else', 'e2ee'], ['somebody else', 'plain'], ['this person', 'e2ee']] as const)(
    'names the way on when a Pool\'s setup of %s makes a restricted computer (%s Account)', async (manager, mode) => {
    const byOthers = manager === 'somebody else';
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    retireActiveServerAccountScopeLifetime();
    storage.setState({ profileScope: { serverId: resolveServerProfileScopeIdForIdentifier(homeA), accountId: 'account-a' } });
    const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
    const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const { MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1 } = await import('@happier-dev/protocol/machines/managed/managedMachinePresetV1');
    const { press, made, poolA, hook } = await openHomeThatMakesComputers();
    homes.answer(homeA, 'GET /v1/account/encryption', { body: { mode, updatedAt: 1 } });
    (await import('@/sync/api/account/apiAccountEncryptionMode')).invalidateAccountEncryptionModeCache();
    if (byOthers) {
      const launch = { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1 as const, name: 'setup-a', choices: {} };
      const controller = { machineId: 'their-computer', installationId: 'their-installation' };
      // With the Preset's default policy, the controller opens the request and passes on the Home's admission refusal.
      const preset = createPlainManagedMachinePresetFixture({ id: 'setup-a', homeId: 'srv_workflow_a', revision: 3, name: 'setup-a', launch,
        owner: { kind: 'team', teamId: 'team-1' }, controller, teamAcquireDelegated: true });
      const { machine } = await answerExternalActionAccountForHome(homes, homeA, { actionId: 'machines.managed.acquire', tokenEpoch: 0,
        ...controller, custodian: { accountId: 'account-b', displayName: 'B' }, managedAcquireDelegation: true,
        requesterInvocation: 'optional', execute: () => null,
        failure: () => ({ errorCode: 'full_access_required', error: 'full_access_required' }) });
      const installationMlDsa65PublicKey = machine.installationMlDsa65PublicKey!;
      homes.answer(homeA, '/v1/machines/presets/get', { body: { kind: 'found', preset } });
      homes.answer(homeA, MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1, { body: { kind: 'resolved', controller,
        controllerAccess: { custodian: { accountId: 'account-b' }, installationMlDsa65PublicKey } } });
    }
    homes.answer(homeA, '/v1/machines/managed/controller/admit', { status: 409, body: { code: 'full_access_required' } });
    expect(await press(poolA, 'starts')).toBeNull();
    expect(hook.getCurrent().refusal?.message, JSON.stringify(hook.getCurrent().refusal))
      .toBe(byOthers && mode === 'e2ee' ? 'managedMachines.creation.fullAccessAfterCreation' : 'managedMachines.creation.fullAccessRequired');
    expect(made).toHaveLength(0);
    await hook.unmount();
  });
  it('sends a selected Copy once folder to the managing computer before starting a preset Run', async () => {
    const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
    const { MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1 } = await import('@happier-dev/protocol/machines/managed/managedMachinePresetV1');
    const homeId = 'srv_workflow_a';
    const controller = { machineId: 'machine-1', installationId: workflowStartActions.machine.installationId! };
    const preset = createPlainManagedMachinePresetFixture({ id: 'copy-setup', homeId, revision: 1, name: 'Local copy',
      owner: { kind: 'account', accountId: 'account-a' }, controller,
      launch: { provider: { pluginId: 'happier.machine.docker-sandboxes', localId: 'docker-sandboxes' }, schemaVersion: 1, name: 'Local copy', choices: {} } });
    homes.answer(homeA, '/v1/machines/presets/get', { body: { kind: 'found', preset } });
    homes.answer(homeA, '/v1/machines/managed/actions/get', { status: 404, body: { code: 'managed_not_found' } });
    const starts: ExternalActionRequestEnvelopeV1[] = [];
    workflowStartActions = await createExternalActionAccountHttpBoundary({
      serverUrl: 'https://workflow-a.test', serverIdentityId: homeId, accountId: 'account-a', ...controller,
      actionId: 'workflow.run.start', tokenEpoch: 0, requesterInvocation: 'optional',
      execute: (input, { envelope }) => {
        expect(WorkflowRunStartRequestV1Schema.parse(input).runId).toBe(RUN_ID);
        if (envelope.v === 1) starts.push(envelope);
        return admitted('created');
      },
    });
    const installationMlDsa65PublicKey = workflowStartActions.machine.installationMlDsa65PublicKey!;
    homes.answer(homeA, MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1, { body: { kind: 'resolved', controller,
      controllerAccess: { custodian: { accountId: 'account-a' }, installationMlDsa65PublicKey } } });
    const directory = '/manager/project/selected';
    const { setWorkflowProjectFilesSource } = await import('@/sync/domains/workflows/workflowProjectTarget');
    const project = WorkflowRunsOnTargetV1Schema.parse(setWorkflowProjectFilesSource({
      machineId: controller.machineId, directory: '/manager/project', sessionPlacement: { kind: 'preset', homeId, presetId: preset.id },
    }, { id: 'selected-workspace', machineId: controller.machineId, serverId: homeId, rootPath: directory }));
    const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    await act(async () => {
      await hook.getCurrent().runNow({ runId: RUN_ID, source, project, refusal: 'inline' });
    });
    expect(starts, JSON.stringify(hook.getCurrent().refusal)).toMatchObject([{
      target: { machineId: controller.machineId },
      workflowPreparation: { acquisition: { controller }, project: { sessionPlacement: {
        kind: 'preset', homeId, presetId: preset.id, projectFiles: { kind: 'copy_once' },
        projectFilesSource: { target: { machineId: controller.machineId, serverId: homeId }, directory },
      } } },
    }]);
    await hook.unmount();
  });

  it("says that a full Pool may start no more computers", async () => {
    const { press, made, poolA, hook } = await openHomeThatMakesComputers();
    homes.answer(homeA, 'POST /v1/machines/pools/resolve', { body: { kind: 'unavailable', poolId: poolA.poolId, reason: 'maximum_reached' } });
    expect(await press(poolA, 'starts')).toBeNull();
    expect(hook.getCurrent().refusal?.message, JSON.stringify(hook.getCurrent().refusal)).toBe('machinePools.resolveMaximumReached');
    expect(made).toHaveLength(0);
    await hook.unmount();
  });
  it('names the reason when the Pool itself is gone', async () => {
    const { press, made, poolA, hook } = await openHomeThatMakesComputers();
    homes.answer(homeA, 'POST /v1/machines/pools/resolve', { status: 404, body: { code: 'pool_not_found' } });
    expect(await press(poolA, 'starts')).toBeNull();
    expect(hook.getCurrent().refusal?.message).toBe('machinePools.poolNotFound');
    expect(made).toHaveLength(0);
    await hook.unmount();
  });
  it('refuses a pool-targeted Run without starting it when the pool has no available Machine', async () => {
    const poolId = '00000000-0000-4000-8000-0000000000ab';
    await enableMachinePools();
    homes.answer(homeA, '/v1/machines/managed/actions/get', { status: 404, body: { code: 'managed_not_found' } });
    homes.answer(homeA, 'POST /v1/machines/pools/resolve', {
      body: { kind: 'unavailable', poolId, reason: 'maximum_reached' } });
    const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    await act(async () => {
      await hook.getCurrent().runNow({ runId: RUN_ID, source, refusal: 'inline',
        project: { directory: '~', sessionPlacement: { kind: 'pool', homeId: 'srv_workflow_a', poolId } } });
    });
    expect(executeMock).not.toHaveBeenCalled();
    expect(hook.getCurrent().refusal?.message).toBe('machinePools.resolveMaximumReached');
  });
  it('admits the reviewed role overrides rather than silently using the Account roles', async () => {
    executeMock.mockResolvedValueOnce(admitted('created'));
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    const roleOverrides = [
      {
        roleId: 'builder',
        runsAs: {
          kind: 'background_run' as const,
          intent: 'delegate' as const,
        },
      },
    ];
    await act(async () => {
      await hook.getCurrent().runNow({ runId: RUN_ID, source, roleOverrides });
    });
    expect(executeMock.mock.calls[0]?.[0].input).toMatchObject({
      roleOverrides,
    });
  });
  beforeEach(async () => {
    modals = [];
    // Confirmation is the presentation boundary; admission and settlement stay real.
    vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
    homeA = await homes.addHome({
      name: 'A',
      serverUrl: 'https://workflow-a.test',
      serverIdentityId: 'srv_workflow_a',
      accountId: 'account-a',
      currentAccount: true,
    });
    homeB = await homes.addHome({
      name: 'B',
      serverUrl: 'https://workflow-b.test',
      accountId: 'account-b',
      currentAccount: true,
      active: false,
    });
    homes.answer(homeA, '/v1/features', {
      body: createRootLayoutFeaturesResponse({
        features: { workflows: { enabled: true } },
      }),
    });
    workflowStartActions = await serveWorkflowStart('machine-1');
    connection = await restoreServerAccountForTest({
      serverUrl: 'https://workflow-a.test',
      accountId: 'account-a',
      serverIdentityId: 'srv_workflow_a',
      credentials: {
        token: createAccountTokenForTests('account-a', {
          currentAccount: true,
        }),
      },
      request: async (url, init) =>
        (await savedDefinitions?.handle(new URL(String(url)).pathname + new URL(String(url)).search, init)) ??
        (await workflowStartActions.handle(new URL(String(url)), init)) ??
        homes.request(url, init),
    });
    setAccountScope({ serverId: 'server-a', accountId: 'account-a' });
    const machine = createMachineFixture({
      id: 'machine-1',
      activeAt: Date.now(),
    });
    storage.setState({
      workflowRunsById: {},
      machines: { [machine.id]: machine },
      machineListByServerId: { [homeA]: [machine] },
    });
  });

  afterEach(async () => {
    savedDefinitions = null;
    vi.useRealTimers();
    vi.mocked(Modal.confirm).mockRestore();
    await connection?.dispose();
    connection = undefined;
    executeMock.mockReset();
    setAccountScope(null);
    storage.setState({ workflowRunsById: {} });
    await standardCleanup();
    await homes.reset();
  });

  async function mountScheduledComposer() {
    const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
    const { writeNewSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { buildNewSessionAuthoringDraftFromTempData } = await import('@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters');
    const { createNewSessionPromptStore } = await import('@/components/sessions/new/hooks/screenModel/newSessionPromptStore');
    const { useNewSessionComposerDocument } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionComposerDocument');
    const { useNewSessionAutomationCreation } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionAutomationCreation');
    const { createWorkflowAutomationHttpBoundary } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
    const { createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const scope = { serverId: homeA, accountId: 'account-a' };
    await prepareSessionDraftPersistenceStorage();
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected the signed-in composer scope');
    const automationHome = createWorkflowAutomationHttpBoundary();
    savedDefinitions = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
    homes.answer(homeA, 'POST /v1/machines/read-batch', { body: { results: [{ machineId: 'machine-1', status: 'found',
      machine: createPlainMachineRowFixture({ id: 'machine-1', accountId: 'account-a' }) }] } });
    for (const endpoint of ['POST /v3/automations', 'POST /v3/automations/query', 'GET /v3/automations']) {
      homes.answer(homeA, endpoint, { select: async (_input, request) => {
        const response = await automationHome.handle(new URL(request.url), request.init);
        if (!response) throw new Error('Expected the Home Automation persistence boundary');
        return { status: response.status, body: await response.json() as unknown };
      } });
    }
    const definitionId = 'c0cc39e1-a511-4168-a533-ff1f4f28a473';
    const trigger = { kind: 'schedule', enabled: true,
      schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' } } as const;
    const initial = { pendingAutomationId: definitionId, creationMode: 'composer', name: '', description: '',
      enabled: true, triggers: [{ clientId: '7dc5735c-2924-4a63-ae9a-bd025ab40fdd', definition: trigger }] } as const;
    const draftId = 'new-scheduled-draft';
    const promptStore = createNewSessionPromptStore('Original review');
    writeNewSessionDraft({ scope, draftId, patch: { text: promptStore.getPrompt() }, materializationIntent: 'userEdit' });
    const authoring = buildNewSessionAuthoringDraftFromTempData({ prompt: promptStore.getPrompt(), directory: '/repo',
      executionTarget: { kind: 'machine', target: { machineId: 'machine-1', serverId: homeA } },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } });
    const router = { push: vi.fn() };
    const canSubmitRef = { current: true };
    const attachments = [] as const;
    const attachmentEntries = {};
    const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => {
      const [draft, setDraft] = React.useState<import('@/sync/domains/automations/automationDraft').NewSessionAutomationDraft>(initial);
      const composerDocument = useNewSessionComposerDocument({ draftId, draftScope: scope, scopeKey: scope.accountId, promptStore,
        persistedAttachments: attachments, composerAttachmentEntriesById: attachmentEntries, canSubmitRef, isSubmitting: false });
      const composer = useNewSessionAutomationCreation({ availability: 'available', draft, setDraft, accountLifetime,
        buildAuthoringDraft: () => authoring, readComposer: composerDocument.readCurrentDocumentSnapshot, composerDocument, router });
      const owner = useWorkflowRunNowController(accountLifetime, definitionId);
      return { ...composer, observedRun: owner.retainedRequest, observedRefusal: owner.refusal };
    });
    return { hook, definitionId, router };
  }

  it('re-enables composer Run now and rejoins the same admission after unresolved settlement', async () => {
    const composer = await mountScheduledComposer();
    try {
      await act(async () => { await composer.hook.getCurrent().automationSubmit?.submit(); });
      expect(composer.hook.getCurrent().status?.kind).toBe('created');
      homes.answer(homeA, '/v3/automations/runs/workflow-storage', { status: 404, body: { error: 'run_not_found' } });
      const accepted = new Map<string, ReturnType<typeof createWorkflowRunSummaryFixture>>();
      const rejoinReply = createDeferred<never>();
      let lostReplies = 0;
      executeMock.mockImplementation(async ({ input }) => {
        const { runId } = WorkflowRunStartRequestV1Schema.parse(input);
        if (!accepted.has(runId)) accepted.set(runId, createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: 'account-a' }));
        if (lostReplies++ === 0) throw new Error('Start response lost');
        if (lostReplies === 2) return rejoinReply.promise;
        return { admission: 'existing', run: accepted.get(runId) };
      });
      let pending: Promise<void> | undefined;
      await act(async () => { pending = composer.hook.getCurrent().runCreated(); });
      await waitForHomeGovernance(() => expect(executeMock).toHaveBeenCalledTimes(2));
      const original = startInput();
      expect(startInput(1)).toEqual(original);
      expect(composer.hook.getCurrent().runPending).toBe(true);
      await act(async () => {
        rejoinReply.reject(new Error('Rejoin response lost'));
        await pending;
      });
      expect(composer.hook.getCurrent().observedRun).toMatchObject({ input: original, unresolved: true });
      expect(composer.hook.getCurrent().observedRefusal?.code).toBe('workflow_outcome_unresolved');
      expect(composer.router.push).not.toHaveBeenCalled();
      expect(composer.hook.getCurrent()).toMatchObject({ runPending: false, runRejoin: true });
      await act(async () => { await composer.hook.getCurrent().runCreated(); });
      expect(startInput(executeMock.mock.calls.length - 1)).toEqual(original);
      expect(accepted.size).toBe(1);
      expect(composer.router.push.mock.lastCall?.[0]).toContain(`/workflows/runs/${original.runId}`);
    } finally {
      await composer.hook.unmount();
    }
  });

  it('returns the exact admitted handle and stores that Run by its own runId', async () => {
    vi.useFakeTimers();
    executeMock.mockResolvedValueOnce(admitted('created'));
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());

    let outcome: Awaited<
      ReturnType<ReturnType<typeof useWorkflowRunNowController>['runNow']>
    >;
    await act(async () => {
      outcome = await hook
        .getCurrent()
        .runNow({ runId: RUN_ID, source, metadata: { title: 'Frozen title' },
          settings: { coordinationHelperQuietReport: { afterMinutes: 2 } } });
    });

    expect(outcome!?.run.id).toBe(RUN_ID);
    expect(outcome!?.admission).toBe('created');
    expect(executeMock.mock.calls[0]?.[0].actionId).toBe('workflow.run.start');
    expect(startInput().runId).toBe(RUN_ID);
    expect(executeMock.mock.calls[0]?.[0].input).toMatchObject({
      metadata: { title: 'Frozen title' },
      settings: { coordinationHelperQuietReport: { afterMinutes: 2 } },
    });
    // The admitted Run reaches the one Account-scoped row map keyed by runId,
    // so the exact route can open it without any list being loaded.
    expect(
      storage.getState().workflowRunsById[workflowRunStoreKey(RUN_ID)]?.summary
        ?.id,
    ).toBe(RUN_ID);
    expect(
      storage.getState().workflowRunsById[workflowRunStoreKey(RUN_ID)]
        ?.metadata,
    ).toEqual({ kind: 'available', value: { title: 'Frozen title' } });
    // An acknowledgement is command state, not a Run state.
    expect(hook.getCurrent().stateFor(RUN_ID)).toBe('acknowledged');
    await act(async () => {
      vi.advanceTimersByTime(2_500);
    });
    expect(hook.getCurrent().stateFor(RUN_ID)).toBe('idle');
  });

  it.each(['account-a', 'another-account'])('uses only the pressing Account’s retained Preset name (catalog: %s)', async (catalogAccountId) => {
    const profileId = 'revoked-preset';
    const name = 'Previously visible Preset';
    const { applyProfileCatalogSnapshot, resetProfileCatalogSnapshotsForTests } = await import('@/sync/store/settings/profileCatalogSnapshot');
    const { ProfileRecordV1Schema } = await import('@happier-dev/protocol/profiles/profileRecordV1');
    const { SESSION_PRESET_BODY_VERSION } = await import('@happier-dev/protocol/profiles/v2/schema');
    const record = ProfileRecordV1Schema.parse({ v: 1, id: profileId, enabled: true, promptStack: [], secretBindings: {},
      definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: profileId, name, createdAt: 1, updatedAt: 1 } } });
    applyProfileCatalogSnapshot({ serverId: homeA, accountId: catalogAccountId }, {
      status: 'ready', authority: 'inactive', source: 'destination', control: null, controlRevision: 'absent',
      records: [{ record, revision: 1 }], diagnostics: [], referenceGuardRevision: 1,
    }, true);
    executeMock.mockResolvedValueOnce({
      ok: false,
      error: 'Preset unavailable',
      errorCode: 'profile_launch_unavailable',
      effectAttempted: false,
      details: { profileId, reason: 'forbidden', name: 'Owner’s private rename' },
    });
    const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    try {
      await act(async () => {
        expect(await hook.getCurrent().runNow({
          runId: RUN_ID, source, project: { machineId: 'machine-1', directory: '/repo' }, refusal: 'inline',
        })).toBeNull();
      });

      expect(startInput().runId).toBe(RUN_ID);
      const refusal = hook.getCurrent().refusal;
      expect(refusal?.technicalDetails).toContainEqual(expect.objectContaining({ value: 'profile_launch_unavailable' }));
      expect(refusal?.message).toContain('artifacts.notFoundReason');
      expect(refusal?.message?.includes(name)).toBe(catalogAccountId === 'account-a');
      expect(refusal?.message).not.toContain('Owner’s private rename');
      expect(refusal?.message).not.toContain(profileId);
      expect(storage.getState().workflowRunsById[workflowRunStoreKey(RUN_ID)]).toBeUndefined();
    } finally {
      await hook.unmount();
      resetProfileCatalogSnapshotsForTests();
    }
  });

  it('owns an ordinary start identity until admission settles, then permits a new explicit start', async () => {
    const reply = createDeferred<unknown>();
    executeMock.mockImplementation(async ({ input }) =>
      WorkflowRunStartRequestV1Schema.parse(input).runId === RUN_ID
        ? admitted('created')
        : reply.promise,
    );
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    let first!: Promise<unknown>;
    await act(async () => {
      first = hook.getCurrent().runNow({ source });
    });
    const firstId = startInput().runId;
    expect(firstId).toBeTypeOf('string');
    expect(hook.getCurrent().pendingRunId).toBe(firstId);
    await act(async () => {
      expect(await hook.getCurrent().runNow({ source })).toBeNull();
    });
    expect(executeMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      reply.resolve({
        admission: 'created',
        run: createWorkflowRunSummaryFixture({
          id: firstId,
          ownerAccountId: 'account-a',
          origin: { kind: 'direct' },
        }),
      });
      await first;
    });
    expect(hook.getCurrent().pendingRunId).toBeNull();
    executeMock.mockImplementation(async ({ input }) => ({
      admission: 'created',
      run: createWorkflowRunSummaryFixture({
        id: WorkflowRunStartRequestV1Schema.parse(input).runId,
        ownerAccountId: 'account-a',
        origin: { kind: 'direct' },
      }),
    }));
    await act(async () => {
      await hook.getCurrent().runNow({ source });
    });
    expect(startInput(1).runId).not.toBe(firstId);
  });

  it('releases its owned identity after a confirmed refusal without affecting explicit recovery IDs', async () => {
    executeMock.mockResolvedValue({
      ok: false,
      errorCode: 'target_unavailable',
      error: 'Confirmed not sent',
    });
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    await act(async () => {
      await hook.getCurrent().runNow({ source });
    });
    const refusedId = startInput().runId;
    expect(hook.getCurrent().pendingRunId).toBeNull();
    await act(async () => {
      await hook.getCurrent().runNow({ source });
    });
    expect(startInput(1).runId).not.toBe(refusedId);
    await act(async () => {
      await hook.getCurrent().runNow({ runId: RUN_ID, source });
    });
    expect(startInput(2).runId).toBe(RUN_ID);
  });

  it('names the input in a typed Start refusal', async () => {
    const { workflowInputErrorV1 } = await import('@happier-dev/protocol/workflows/workflowStartPreparationV1');
    const error = workflowInputErrorV1('participants', 'invalid_input');
    executeMock.mockResolvedValue({ ok: false, errorCode: error.code, error: error.message, details: error.details });
    const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    await act(async () => {
      await hook.getCurrent().runNow({ source, refusal: 'inline', project: { machineId: 'machine-1', directory: '/repo' } });
    });
    expect(executeMock).toHaveBeenCalledOnce();
    expect(hook.getCurrent().refusal).toMatchObject({ code: 'invalid_input', message: 'workflows.issue.fieldInvalid:Participants' });
  });

  it('names the selected project Machine in a refused Start', async () => {
    executeMock.mockResolvedValue({ ok: false, errorCode: 'target_unavailable', error: 'Confirmed not sent' });
    const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    await act(async () => {
      await hook.getCurrent().runNow({ source, refusal: 'inline', project: { machineId: 'machine-1', directory: '/repo' } });
    });
    expect(hook.getCurrent().refusal).toMatchObject({ code: 'target_unavailable', message: expect.stringContaining('tester.local') });
  });

  it('names the Agent a refused Start is missing and leads to where it can be set up', async () => {
    executeMock.mockResolvedValue({ ok: false, errorCode: 'target_unavailable', error: 'refused',
      details: { code: 'target_unavailable', reason: 'agent_not_installed', agentId: 'opencode' } });
    const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    const machine = storage.getState().machines['machine-1']!;
    const start = async (role: 'manage' | 'use') => {
      storage.getState().applyMachines([{ ...machine, access: { ...machine.access!, role } }], true, { sourceServerId: homeA });
      await act(async () => {
        await hook.getCurrent().runNow({ source, refusal: 'inline', project: { machineId: 'machine-1', directory: '/repo' } });
      });
      return hook.getCurrent().refusal;
    };
    expect(await start('manage')).toMatchObject({ message: 'machineAgents.blockNotInstalled',
      machineLink: { label: 'machineAgents.setUp', target: { serverId: homeA, machineId: 'machine-1' }, page: 'agents' } });
    const told = await start('use');
    expect(storage.getState().machines['machine-1']?.access?.role).toBe('use');
    // Someone who may only use the computer is told, and isn't sent to a page they can't change.
    expect(told?.message).toBe('machineAgents.blockNotInstalled');
    expect(told?.machineLink).toBeUndefined();
  });

  it('keeps a known refusal for the composer instead of interrupting with an alert', async () => {
    executeMock.mockResolvedValue({
      ok: false,
      errorCode: 'target_unavailable',
      error: 'Confirmed not sent',
    });
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    await act(async () => {
      await hook.getCurrent().runNow({ source, refusal: 'inline' });
    });
    expect(modals.filter((entry) => entry.type === 'alert')).toEqual([]);
    expect(hook.getCurrent().refusal?.message).toBe(
      'workflows.problem.targetUnavailable',
    );
    // A new press is a new attempt: the previous reason does not outlive it.
    executeMock.mockResolvedValue(admitted('created'));
    await act(async () => {
      await hook
        .getCurrent()
        .runNow({ runId: RUN_ID, source, refusal: 'inline' });
    });
    expect(hook.getCurrent().refusal).toBeNull();
  });

  it('settles a proved unsent setup failure as a typed refusal without waiting for a missing Run', async () => {
    executeMock.mockResolvedValueOnce({
      ok: false,
      errorCode: 'target_unavailable',
      error: 'Machine setup failed',
    });
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    await act(async () => {
      expect(
        await hook.getCurrent().runNow({ source, refusal: 'inline' }),
      ).toBeNull();
    });
    const runId = startInput().runId;
    expect(hook.getCurrent().pendingRunId).toBeNull();
    expect(hook.getCurrent().isPending(runId)).toBe(false);
    expect(hook.getCurrent().refusal?.code).toBe('target_unavailable');
    expect(
      homes.requests.filter(
        (request) => request.path === '/v3/automations/runs/workflow-storage',
      ),
    ).toHaveLength(0);
    expect(executeMock).toHaveBeenCalledTimes(1);
  });

  it('stamps the selected project into host context rather than Action input', async () => {
    executeMock.mockResolvedValueOnce(admitted('created'));
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    const project = {
      machineId: 'machine-1',
      directory: '/repo/project',
      workspaceRefId: 'workspace-1',
      // Run-again starts from an accepted descriptor. These historical
      // facts are not part of a new ExternalActionTarget.
      checkoutRootPath: '/repo',
      checkout: { kind: 'git_worktree' as const, branchName: 'old-run' },
    };

    await act(async () => {
      await hook.getCurrent().runNow({ runId: RUN_ID, source, project });
    });

    expect(executeMock.mock.calls[0]?.[0]).toEqual({
      confirmed: false,
      actionId: 'workflow.run.start',
      input: { runId: RUN_ID, source },
      target: {
        kind: 'machine',
        machineId: project.machineId,
        project: {
          machineId: project.machineId,
          directory: project.directory,
          workspaceRefId: project.workspaceRefId,
        },
      },
    });
  });

  it('rejoins an absent unknown managed admission with its exact original birth carrier', async () => {
    executeMock
      .mockRejectedValueOnce(new Error('response lost'))
      .mockResolvedValueOnce(admitted('existing'));
    homes.answer(homeA, '/v3/automations/runs/workflow-storage', {
      status: 404,
      body: { error: 'run_not_found' },
    });
    const observations = () =>
      homes.requests.filter(
        (request) => request.path === '/v3/automations/runs/workflow-storage',
      );
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    const managedCreation = { homeId: 'srv_workflow_a', managedId: 'task-guest',
      controller: { machineId: 'controller', installationId: 'installation' } };
    let pending!: ReturnType<
      ReturnType<typeof useWorkflowRunNowController>['runNow']
    >;
    await act(async () => {
      pending = hook.getCurrent().runNow({ runId: RUN_ID, source, managedCreation });
    });
    expect(executeMock).toHaveBeenCalledTimes(2);
    await expect(pending).resolves.toMatchObject({ admission: 'existing' });
    expect(startInput()).toMatchObject({ managedCreation });
    expect(startInput(1)).toEqual(startInput());
    expect(hook.getCurrent().isPending(RUN_ID)).toBe(false);
    expect(observations()).toHaveLength(1);
    expect(observations()[0]?.input).toMatchObject({ runId: RUN_ID });
    expect(
      storage.getState().workflowRunsById[workflowRunStoreKey(RUN_ID)]?.summary
        ?.id,
    ).toBe(RUN_ID);
  });

  it('retains unknown admission custody without publishing a dismissed invocation refusal', async () => {
    const rejoin = createDeferred<unknown>();
    executeMock
      .mockRejectedValueOnce(new Error('Start response lost'))
      .mockReturnValueOnce(rejoin.promise);
    homes.answer(homeA, '/v3/automations/runs/workflow-storage', {
      status: 404,
      body: { error: 'run_not_found' },
    });
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    let invocationCurrent = true;
    let pending!: ReturnType<ReturnType<typeof useWorkflowRunNowController>['runNow']>;
    await act(async () => {
      pending = hook.getCurrent().runNow({ runId: RUN_ID, source, refusal: 'inline',
        isInvocationCurrent: () => invocationCurrent });
    });
    await vi.waitFor(() => expect(executeMock).toHaveBeenCalledTimes(2));
    // Dismissing/reselecting keeps admitted custody, but retires this form's presentation.
    await act(async () => {
      invocationCurrent = false;
      hook.getCurrent().clearRefusal();
    });
    await act(async () => {
      rejoin.reject(new Error('Rejoin response lost'));
      expect(await pending).toBeNull();
    });
    expect(hook.getCurrent().hasUnsettledAdmission(RUN_ID)).toBe(true);
    expect(hook.getCurrent().refusal).toBeNull();
    expect(modals.filter((entry) => entry.type === 'alert')).toEqual([]);
  });

  it('surfaces a still-unknown rejoin and retains its immutable id and input for a later press', async () => {
    executeMock.mockRejectedValue(new Error('response lost'));
    homes.answer(homeA, '/v3/automations/runs/workflow-storage', {
      status: 404,
      body: { error: 'run_not_found' },
    });
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    let pending!: ReturnType<
      ReturnType<typeof useWorkflowRunNowController>['runNow']
    >;
    const originalSource = {
      kind: 'inline' as const,
      definition: { blocks: ['Original work'] },
    };
    await act(async () => {
      pending = hook
        .getCurrent()
        .runNow({
          source: originalSource,
          inputs: { branch: 'original' },
          refusal: 'inline',
        });
    });
    const originalInput = startInput();
    const retainedId = startInput().runId;
    expect(hook.getCurrent().pendingRunId).toBe(retainedId);
    expect(hook.getCurrent().isPending(retainedId)).toBe(false);
    await expect(pending).resolves.toBeNull();
    expect(hook.getCurrent().refusal?.code).toBe('workflow_outcome_unresolved');
    originalSource.definition.blocks[0] = 'Edited work';
    // A later unsent retry cannot prove that the original was never admitted.
    executeMock.mockResolvedValueOnce({
      ok: false,
      errorCode: 'target_unavailable',
      error: 'Retry was not sent',
    });
    await act(async () => {
      expect(
        await hook.getCurrent().runNow({ source, refusal: 'inline' }),
      ).toBeNull();
    });
    expect(hook.getCurrent().pendingRunId).toBe(retainedId);
    expect(hook.getCurrent().refusal?.code).toBe('workflow_outcome_unresolved');
    executeMock.mockResolvedValueOnce({
      ...admitted('existing'),
      run: createWorkflowRunSummaryFixture({
        id: retainedId,
        ownerAccountId: 'account-a',
      }),
    });
    await act(async () => {
      expect(
        (
          await hook
            .getCurrent()
            .runNow({
              source,
              inputs: { branch: 'changed' },
              refusal: 'inline',
            })
        )?.run.id,
      ).toBe(retainedId);
    });
    expect(startInput(2)).toEqual(originalInput);
    expect(startInput(3)).toEqual(originalInput);
    expect(hook.getCurrent().pendingRunId).toBeNull();
  });

  it('does not dispatch twice while one admission is still in flight', async () => {
    const request = createDeferred<unknown>();
    executeMock.mockReturnValueOnce(request.promise);
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());

    let first!: Promise<unknown>;
    await act(async () => {
      first = hook.getCurrent().runNow({ runId: RUN_ID, source });
    });
    expect(hook.getCurrent().stateFor(RUN_ID)).toBe('submitting');

    await act(async () => {
      expect(
        await hook.getCurrent().runNow({ runId: RUN_ID, source }),
      ).toBeNull();
    });
    expect(executeMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      request.resolve(admitted('created'));
      await first;
    });
  });

  it('retains the reviewed request when its surface unmounts during an unknown rejoin', async () => {
    const rejoin = createDeferred<unknown>();
    executeMock
      .mockRejectedValueOnce(new Error('Start response lost'))
      .mockReturnValueOnce(rejoin.promise);
    homes.answer(homeA, '/v3/automations/runs/workflow-storage', {
      status: 404,
      body: { error: 'run_not_found' },
    });
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const first = await renderHook(() => useWorkflowRunNowController());
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = first
        .getCurrent()
        .runNow({
          runId: RUN_ID,
          source,
          inputs: { branch: 'reviewed' },
          refusal: 'inline',
        });
    });
    const original = startInput();
    expect(executeMock).toHaveBeenCalledTimes(2);
    await first.unmount();
    const next = await renderHook(() => useWorkflowRunNowController());
    await act(async () => {
      rejoin.reject(new Error('Rejoin response lost'));
      expect(await pending).toBeNull();
    });
    expect(next.getCurrent().hasUnsettledAdmission(RUN_ID)).toBe(true);
    executeMock.mockResolvedValueOnce(admitted('existing'));
    await act(async () => {
      await next
        .getCurrent()
        .runNow({
          runId: RUN_ID,
          source,
          inputs: { branch: 'edited after leaving' },
          refusal: 'inline',
        });
    });
    expect(startInput(2)).toEqual(original);
  });

  it('retains an ordinary source intent across remount while permitting a different source', async () => {
    executeMock.mockRejectedValue(new Error('Start response lost'));
    homes.answer(homeA, '/v3/automations/runs/workflow-storage', {
      status: 404,
      body: { error: 'run_not_found' },
    });
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const first = await renderHook(() =>
      useWorkflowRunNowController(undefined, 'editor:source-a'),
    );
    await act(async () => {
      await first
        .getCurrent()
        .runNow({ source, inputs: { branch: 'reviewed' }, refusal: 'inline' });
    });
    const original = startInput();
    await first.unmount();
    const other = await renderHook(() =>
      useWorkflowRunNowController(undefined, 'editor:source-b'),
    );
    await act(async () => {
      await other
        .getCurrent()
        .runNow({ source, inputs: { branch: 'other' }, refusal: 'inline' });
    });
    expect(startInput(2).runId).not.toBe(original.runId);
    const returned = await renderHook(() =>
      useWorkflowRunNowController(undefined, 'editor:source-a'),
    );
    expect(returned.getCurrent().pendingRunId).toBe(original.runId);
    expect(returned.getCurrent().refusal?.code).toBe(
      'workflow_outcome_unresolved',
    );
    executeMock.mockImplementation(async ({ input }) => ({
      admission: 'existing',
      run: createWorkflowRunSummaryFixture({
        id: WorkflowRunStartRequestV1Schema.parse(input).runId,
        ownerAccountId: 'account-a',
      }),
    }));
    await act(async () => {
      await returned
        .getCurrent()
        .runNow({ source, inputs: { branch: 'edited' }, refusal: 'inline' });
    });
    expect(startInput(4)).toEqual(original);
    expect(returned.getCurrent().pendingRunId).toBeNull();
    // Only unresolved custody is retained; a later deliberate press is fresh.
    await act(async () => {
      await returned.getCurrent().runNow({ source, refusal: 'inline' });
    });
    expect(startInput(5).runId).not.toBe(original.runId);
  });

  it('exposes the retained request for review while an intent is unresolved, and nothing once it settles', async () => {
    executeMock.mockRejectedValue(new Error('Start response lost'));
    homes.answer(homeA, '/v3/automations/runs/workflow-storage', {
      status: 404,
      body: { error: 'run_not_found' },
    });
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const first = await renderHook(() =>
      useWorkflowRunNowController(undefined, 'editor:source-a'),
    );
    expect(first.getCurrent().retainedRequest).toBeNull();
    const project = { machineId: 'machine-1', directory: '/repo/original' };
    await act(async () => {
      await first
        .getCurrent()
        .runNow({
          source,
          inputs: { branch: 'reviewed' },
          project,
          refusal: 'inline',
        });
    });
    const original = startInput();
    expect(first.getCurrent().retainedRequest).toEqual({
      input: original,
      project,
      unresolved: true,
    });
    await first.unmount();
    // A different source is its own intent and sees nothing of A's request.
    const other = await renderHook(() =>
      useWorkflowRunNowController(undefined, 'editor:source-b'),
    );
    expect(other.getCurrent().retainedRequest).toBeNull();
    const returned = await renderHook(() =>
      useWorkflowRunNowController(undefined, 'editor:source-a'),
    );
    expect(returned.getCurrent().retainedRequest).toEqual({
      input: original,
      project,
      unresolved: true,
    });
    executeMock.mockImplementation(async ({ input }) => ({
      admission: 'existing',
      run: createWorkflowRunSummaryFixture({
        id: WorkflowRunStartRequestV1Schema.parse(input).runId,
        ownerAccountId: 'account-a',
      }),
    }));
    await act(async () => {
      await returned
        .getCurrent()
        .runNow({ source, inputs: { branch: 'edited' }, refusal: 'inline' });
    });
    expect(returned.getCurrent().retainedRequest).toBeNull();
  });

  it('retains saved Artifact, Team and edited Run-as across Start remount and submits those reviewed choices', async () => {
    executeMock.mockImplementation(async ({ input }) => ({ admission: 'created', run: createWorkflowRunSummaryFixture({
      id: WorkflowRunStartRequestV1Schema.parse(input).runId, ownerAccountId: 'account-a' }) }));
    const { useWorkflowComposerStart } = await import('./useWorkflowComposerStart');
    const workflow = { id: 'saved-workflow', name: 'Saved workflow', description: '',
      source: { kind: 'saved' as const, definitionId: 'saved-workflow', revision: { headerVersion: 2, bodyVersion: 3 } },
      definition: createWorkflowDefinitionFixture() };
    const renderStart = () => renderHook(() => useWorkflowComposerStart({ intentKey: 'session:saved-review',
      project: { machineId: 'machine-1', directory: '/repo' }, onStarted: vi.fn() }));
    const first = await renderStart();
    await act(async () => { first.getCurrent().start(workflow); });
    expect(first.getCurrent().composerProps?.sourceArtifactId).toBe('saved-workflow');
    const overrides = [{ roleId: 'builder', runsAs: { kind: 'background_run' as const, intent: 'task' as const } }];
    await act(async () => {
      first.getCurrent().composerProps!.onChangeRoleOverrides!(overrides);
      first.getCurrent().composerProps!.onChangeVisibleTeamId!('team-b');
    });
    await first.unmount();
    const reopened = await renderStart();
    await act(async () => { reopened.getCurrent().start(workflow); });
    expect(reopened.getCurrent().composerProps).toMatchObject({ sourceArtifactId: 'saved-workflow',
      roleOverrides: overrides, visibleTeamId: 'team-b' });
    await act(async () => {
      reopened.getCurrent().composerProps!.onRun(undefined, overrides, 'team-b');
      await vi.waitFor(() => expect(reopened.getCurrent().composerProps).toBeNull());
    });
    expect(executeMock).toHaveBeenCalledWith(expect.objectContaining({ input: expect.objectContaining({
      source: { ...workflow.source, visibleTeamId: 'team-b' }, roleOverrides: overrides,
    }) }));
  });

  it('rehydrates only the same Account and Start review, then clears authored setup after acceptance or credential retirement', async () => {
    executeMock.mockImplementation(async ({ input }) => ({ admission: 'created', run: createWorkflowRunSummaryFixture({
      id: WorkflowRunStartRequestV1Schema.parse(input).runId, ownerAccountId: 'account-a' }) }));
    const { useWorkflowComposerStart } = await import('./useWorkflowComposerStart');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const renderStart = (intentKey: string) => renderHook(() => useWorkflowComposerStart({
      intentKey, project: { machineId: 'machine-1', directory: '/repo' }, onStarted: vi.fn(),
    }));
    const workflow = 'builtin:plan-with-a-panel';
    const first = await renderStart('session:a');
    await act(async () => { first.getCurrent().start(workflow, { retainedDraft: 'Original' }); });
    await act(async () => {
      first.getCurrent().composerProps!.onChangeValues({ request: 'Reviewed' });
      first.getCurrent().composerProps!.onChangeRawTextValues({ request: 'Reviewed', previousRoundContext: '{ unfinished' });
    });
    await first.unmount();
    const other = await renderStart('session:b');
    await act(async () => { other.getCurrent().start(workflow, { retainedDraft: 'Original' }); });
    expect(other.getCurrent().composerProps!.values.request).toBe('Original');
    const returned = await renderStart('session:a');
    await act(async () => { returned.getCurrent().start(workflow, { retainedDraft: 'Original' }); });
    expect(returned.getCurrent().composerProps!.values.request).toBe('Reviewed');
    expect(returned.getCurrent().composerProps!.rawTextValues.previousRoundContext).toBe('{ unfinished');
    const otherStartUpdates = vi.fn();
    const stopObserving = other.subscribe(otherStartUpdates);
    await act(async () => {
      returned.getCurrent().composerProps!.onChangeValues({ request: 'Reviewed again' });
      returned.getCurrent().composerProps!.onChangeRawTextValues({ request: 'Reviewed again' });
    });
    expect(otherStartUpdates).not.toHaveBeenCalled();
    stopObserving();
    await act(async () => {
      returned.getCurrent().composerProps!.onRun({ request: 'Reviewed again' });
      await vi.waitFor(() => expect(returned.getCurrent().composerProps).toBeNull());
    });
    await returned.unmount();
    const accepted = await renderStart('session:a');
    await act(async () => { accepted.getCurrent().start(workflow, { retainedDraft: 'Original' }); });
    expect(accepted.getCurrent().composerProps!.values.request).toBe('Original');
    await act(async () => accepted.getCurrent().composerProps!.onChangeValues({ request: 'Private again' }));
    await accepted.unmount();
    await act(async () => {
      const write = await TokenStorage.setCredentialsForServerUrlWithRollback('https://workflow-a.test', { serverId: homeA },
        { token: createAccountTokenForTests('account-a', { currentAccount: true }) });
      expect(write).not.toBeNull();
    });
    const retired = await renderStart('session:a');
    await act(async () => { retired.getCurrent().start(workflow, { retainedDraft: 'Original' }); });
    expect(retired.getCurrent().composerProps!.values.request).toBe('Original');
    await act(async () => retired.getCurrent().composerProps!.onChangeValues({ request: 'Account A private' }));
    await retired.unmount();
    await act(async () => setAccountScope({ serverId: 'server-b', accountId: 'account-b' }));
    const nextAccount = await renderStart('session:a');
    await act(async () => { nextAccount.getCurrent().start(workflow, { retainedDraft: 'Original' }); });
    expect(nextAccount.getCurrent().composerProps!.values.request).toBe('Original');
  });

  it('adopts an in-flight Start after remount and clears setup when accepted after the form unmounts', async () => {
    const response = createDeferred<unknown>();
    executeMock.mockReturnValue(response.promise);
    const { useWorkflowComposerStart } = await import('./useWorkflowComposerStart');
    const renderStart = () => renderHook(() => useWorkflowComposerStart({ intentKey: 'session:in-flight',
      project: { machineId: 'machine-1', directory: '/repo' }, onStarted: vi.fn() }));
    const first = await renderStart();
    await act(async () => { first.getCurrent().start('builtin:plan-with-a-panel', { retainedDraft: 'Original' }); });
    await act(async () => {
      first.getCurrent().composerProps!.onChangeValues({ request: 'Reviewed' });
      first.getCurrent().composerProps!.onRun({ request: 'Reviewed' });
      await vi.waitFor(() => expect(executeMock).toHaveBeenCalledTimes(1));
    });
    const original = startInput();
    await first.unmount();
    const pending = await renderStart();
    await act(async () => { pending.getCurrent().start('builtin:plan-with-a-panel', { retainedDraft: 'Original', reuseInputs: true }); });
    expect(pending.getCurrent().composerProps!.pending).toBe(true);
    expect(pending.getCurrent().composerProps!.values.request).toBe('Reviewed');
    await act(async () => pending.getCurrent().composerProps!.onRun({ request: 'Duplicate' }));
    expect(executeMock).toHaveBeenCalledTimes(1);
    await pending.unmount();
    await act(async () => {
      response.resolve({ admission: 'created', run: createWorkflowRunSummaryFixture({ id: original.runId, ownerAccountId: 'account-a' }) });
      await vi.waitFor(() => expect(Object.values(storage.getState().workflowRunsById).some(row => row.id === original.runId)).toBe(true));
    });
    const accepted = await renderStart();
    await act(async () => { accepted.getCurrent().start('builtin:plan-with-a-panel', { retainedDraft: 'Original' }); });
    expect(accepted.getCurrent().composerProps!.pending).toBe(false);
    expect(accepted.getCurrent().composerProps!.retainedRequest).toBeNull();
    expect(accepted.getCurrent().composerProps!.values.request).toBe('Original');
    expect(executeMock).toHaveBeenCalledTimes(1);
  });

  it('reopens an unresolved composer on its original reviewed request and retries the same admission', async () => {
    executeMock.mockRejectedValue(new Error('Start response lost'));
    homes.answer(homeA, '/v3/automations/runs/workflow-storage', { status: 404, body: { error: 'run_not_found' } });
    const { useWorkflowComposerStart } = await import('./useWorkflowComposerStart');
    const renderStart = () => renderHook(() => useWorkflowComposerStart({ intentKey: 'session:unresolved',
      project: { machineId: 'machine-1', directory: '/repo' }, onStarted: vi.fn() }));
    const first = await renderStart();
    await act(async () => { first.getCurrent().start('builtin:plan-with-a-panel', { retainedDraft: 'Original' }); });
    await act(async () => {
      first.getCurrent().composerProps!.onChangeValues({ request: 'Reviewed' });
      first.getCurrent().composerProps!.onRun({ request: 'Reviewed' });
      await vi.waitFor(() => expect(first.getCurrent().composerProps!.retainedRequest?.unresolved).toBe(true));
    });
    const original = startInput();
    const reviewedDefinition = first.getCurrent().composerProps!.definition;
    await first.unmount();
    const reopened = await renderStart();
    await act(async () => { reopened.getCurrent().start('builtin:plan-with-a-panel', { retainedDraft: 'Changed origin draft', reuseInputs: true }); });
    expect(reopened.getCurrent().composerProps!.retainedRequest).toMatchObject({ input: original, unresolved: true, reviewedDefinition });
    executeMock.mockImplementation(async ({ input }) => ({ admission: 'existing', run: createWorkflowRunSummaryFixture({
      id: WorkflowRunStartRequestV1Schema.parse(input).runId, ownerAccountId: 'account-a' }) }));
    await act(async () => {
      reopened.getCurrent().composerProps!.onRun({ request: 'Changed after reopening' });
      await vi.waitFor(() => expect(reopened.getCurrent().composerProps).toBeNull());
    });
    expect(executeMock).toHaveBeenCalledTimes(3);
    expect(startInput(2)).toEqual(original);
  });

  it('keeps a caller-selected new intent distinct from an unresolved explicit recovery id', async () => {
    executeMock.mockRejectedValue(new Error('Start response lost'));
    homes.answer(homeA, '/v3/automations/runs/workflow-storage', {
      status: 404,
      body: { error: 'run_not_found' },
    });
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    await act(async () => {
      await hook
        .getCurrent()
        .runNow({
          runId: RUN_ID,
          source,
          inputs: { branch: 'old source' },
          refusal: 'inline',
        });
    });
    const newId = '00000000-0000-4000-8000-000000000002';
    await act(async () => {
      await hook
        .getCurrent()
        .runNow({
          runId: newId,
          source,
          inputs: { branch: 'new source' },
          refusal: 'inline',
        });
    });
    expect(startInput(2)).toMatchObject({
      runId: newId,
      inputs: { branch: 'new source' },
    });
    expect(hook.getCurrent().hasUnsettledAdmission(RUN_ID)).toBe(true);
    expect(hook.getCurrent().hasUnsettledAdmission(newId)).toBe(true);
  });

  it('retires an in-flight rejoin without publishing a result or retaining the old Account input', async () => {
    const rejoin = createDeferred<unknown>();
    executeMock
      .mockRejectedValueOnce(new Error('Start response lost'))
      .mockReturnValueOnce(rejoin.promise);
    homes.answer(homeA, '/v3/automations/runs/workflow-storage', {
      status: 404,
      body: { error: 'run_not_found' },
    });
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    let pending!: ReturnType<
      ReturnType<typeof useWorkflowRunNowController>['runNow']
    >;
    await act(async () => {
      pending = hook
        .getCurrent()
        .runNow({
          runId: RUN_ID,
          source,
          inputs: { branch: 'old' },
          refusal: 'inline',
        });
    });
    expect(hook.getCurrent().hasUnsettledAdmission(RUN_ID)).toBe(true);
    await act(async () => {
      setAccountScope({ serverId: 'server-b', accountId: 'account-b' });
    });
    await act(async () => {
      rejoin.resolve(admitted('existing'));
      expect(await pending).toBeNull();
    });
    expect(hook.getCurrent().hasUnsettledAdmission(RUN_ID)).toBe(false);
    expect(hook.getCurrent().refusal).toBeNull();
    expect(modals).toEqual([]);
    expect(
      storage.getState().workflowRunsById[workflowRunStoreKey(RUN_ID)],
    ).toBeUndefined();
    await act(async () => {
      setAccountScope({ serverId: 'server-a', accountId: 'account-a' });
      hook.rerender();
    });
    executeMock.mockResolvedValueOnce(admitted('created'));
    await act(async () => {
      await hook
        .getCurrent()
        .runNow({ runId: RUN_ID, source, inputs: { branch: 'new' } });
    });
    expect(startInput(2).inputs).toEqual({ branch: 'new' });
  });

  it('keeps Start actionable and keeps its question identity when the Discussion post is uncertain', async () => {
    const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
    const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController(undefined, 'discussion-question'));
    const questions: string[] = [];
    const prepareRequest: WorkflowRunNowPreparationRequest['prepareRequest'] = async (runId) => {
      questions.push(runId);
      if (questions.length === 1) {
        throw new WorkflowActionError({
          message: 'outcome_unknown',
          rawCode: 'outcome_unknown',
          rawDetails: { origin: 'discussion' },
        });
      }
      return { source, confirmed: true as const, project: { machineId: 'machine-1', directory: '/home/happier/happier-dev' } };
    };
    const { createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { access } = createPlainMachineRowFixture({ id: 'machine-1', accountId: 'account-a' });
    homes.answer(homeA, 'GET /v1/machines/machine-1/access', { body: { machineId: 'machine-1', custodian: access!.custodian, access,
      canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [] } });
    await act(async () => {
      await hook.getCurrent().runNow({ runId: RUN_ID, prepareRequest, refusal: 'inline' });
    });
    expect(hook.getCurrent().pendingRunId).toBe(RUN_ID);
    expect(hook.getCurrent().isPending(RUN_ID)).toBe(false);
    expect(hook.getCurrent().hasUnsettledAdmission(RUN_ID)).toBe(false);
    expect(executeMock).not.toHaveBeenCalled();

    executeMock.mockResolvedValueOnce(admitted('created'));
    await act(async () => {
      await hook.getCurrent().runNow({ prepareRequest, refusal: 'inline' });
    });
    expect(questions).toEqual([RUN_ID, RUN_ID]);
    expect(startInput().runId).toBe(RUN_ID);
  });

  it('owns asynchronous preparation once and refuses to dispatch after its captured Account retires', async () => {
    const prepared = createDeferred<{
      source: WorkflowRunNowRequest['source'];
    }>();
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());
    let pending!: Promise<unknown>;
    let preparations = 0;
    const request = {
      prepareRequest: async () => {
        preparations++;
        return prepared.promise;
      },
    };
    await act(async () => {
      pending = hook.getCurrent().runNow(request);
    });
    const id = hook.getCurrent().pendingRunId;
    expect(id).not.toBeNull();
    expect(hook.getCurrent().stateFor(id!)).toBe('submitting');
    await act(async () => {
      expect(await hook.getCurrent().runNow(request)).toBeNull();
    });
    expect(preparations).toBe(1);
    expect(executeMock).not.toHaveBeenCalled();
    await act(async () => {
      setAccountScope({ serverId: 'server-b', accountId: 'account-b' });
    });
    await act(async () => {
      prepared.resolve({ source });
      expect(await pending).toBeNull();
    });
    expect(executeMock).not.toHaveBeenCalled();
  });

  it('retires a result whose Account scope changed between dispatch and response', async () => {
    const request = createDeferred<unknown>();
    executeMock.mockReturnValueOnce(request.promise);
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());

    let invocation!: Promise<unknown>;
    await act(async () => {
      invocation = hook.getCurrent().runNow({ runId: RUN_ID, source });
    });
    expect(hook.getCurrent().stateFor(RUN_ID)).toBe('submitting');

    await act(async () => {
      setAccountScope({ serverId: 'server-b', accountId: 'account-b' });
    });
    let outcome: unknown;
    await act(async () => {
      request.resolve(admitted('created'));
      outcome = await invocation;
    });

    // No navigation handle and no row: another Account's session must not be
    // shown this Run, and no error is surfaced for a retired command.
    expect(outcome).toBeNull();
    expect(
      storage.getState().workflowRunsById[
        workflowRunStoreKey(RUN_ID, { serverId: homeA, accountId: 'account-a' })
      ],
    ).toBeUndefined();
    expect(modals.filter((entry) => entry.type === 'alert')).toEqual([]);
    await act(async () => {
      setAccountScope({ serverId: 'server-a', accountId: 'account-a' });
      hook.rerender();
    });
    expect(hook.getCurrent().stateFor(RUN_ID)).toBe('idle');
  });

  it('rejects a malformed admission response instead of navigating to it', async () => {
    // A partially migrated owner answering with a Run body but no admission.
    executeMock.mockResolvedValueOnce({
      run: createWorkflowRunSummaryFixture({
        id: RUN_ID,
        ownerAccountId: 'account-a',
      }),
    });
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());

    let outcome: unknown;
    await act(async () => {
      outcome = await hook.getCurrent().runNow({ runId: RUN_ID, source });
    });

    expect(outcome).toBeNull();
    expect(
      storage.getState().workflowRunsById[workflowRunStoreKey(RUN_ID)],
    ).toBeUndefined();
    expect(hook.getCurrent().stateFor(RUN_ID)).toBe('idle');
    expect(modals).toHaveLength(1);
    expect(modals[0]).toMatchObject({ type: 'alert', visible: true });
    expect(
      hook.tree.root.findAll(
        (node) => node.props.testID === 'web-modal-button-0',
      ),
    ).not.toHaveLength(0);
  });

  it('sends declared inputs and the originating-session completion choice with the admission', async () => {
    executeMock.mockResolvedValueOnce(admitted('created'));
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());

    await act(async () => {
      await hook.getCurrent().runNow({
        runId: RUN_ID,
        source,
        inputs: { branch: 'main' },
        onComplete: { kind: 'originating_session' },
      });
    });

    expect(executeMock.mock.calls[0]?.[0].input).toEqual({
      runId: RUN_ID,
      source,
      inputs: { branch: 'main' },
      onComplete: { kind: 'originating_session' },
    });
  });

  it('preserves an explicit Run execution target while omitting the default Session target', async () => {
    executeMock
      .mockResolvedValueOnce(admitted('created'))
      .mockResolvedValueOnce(admitted('created'));
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());

    await act(async () => {
      await hook.getCurrent().runNow({
        runId: RUN_ID,
        source,
        executionTarget: { kind: 'detached_run' },
      });
      await hook.getCurrent().runNow({
        runId: '00000000-0000-4000-8000-000000000002',
        source,
        executionTarget: { kind: 'session' },
      });
    });

    expect(executeMock.mock.calls[0]?.[0].input).toEqual({
      runId: RUN_ID,
      source,
      executionTarget: { kind: 'detached_run' },
    });
    expect(executeMock.mock.calls[1]?.[0].input).not.toHaveProperty(
      'executionTarget',
    );
  });

  it('does not dispatch without an active Account', async () => {
    setAccountScope(null);
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());

    await act(async () => {
      expect(
        await hook.getCurrent().runNow({ runId: RUN_ID, source }),
      ).toBeNull();
    });

    expect(executeMock).not.toHaveBeenCalled();
    expect(hook.getCurrent().stateFor(RUN_ID)).toBe('idle');
  });

  it('recovers the admitted Run receipt from Home when Start returns invalid_action_output after admitting the Run', async () => {
    const { WorkflowRunRecipientCensusResponseV1Schema } =
      await import('@happier-dev/protocol/workflows/workflowRunKeyV1');
    const {
      sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
      serializeWorkflowStoredContentEnvelopeV1,
    } = await import('@happier-dev/protocol/workflows/workflowStoredContentV1');
    const { materializeWorkflowAcceptedSnapshotV1 } =
      await import('@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1');
    const admittedRun = createWorkflowRunSummaryFixture({
      id: RUN_ID,
      ownerAccountId: 'account-a',
      machineId: 'machine-a',
      state: 'running',
      revision: 7,
      origin: { kind: 'direct' },
    });
    const definition = createWorkflowDefinitionFixture({
      defaults: {},
      blocks: [
        {
          kind: 'wait',
          id: 'wait-1',
          name: 'Wait 1',
          document: { text: 'Continue', references: [], attachments: [] },
        },
      ],
    });
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
      definition,
      admission: { kind: 'user' },
      effects: { resolveTargetAvailability: async () => true },
      context: {
        source: { kind: 'inline' },
        inputs: {},
        machineId: 'machine-a',
        executionTarget: { kind: 'detached_run' },
        workspaceTarget: {
          project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' },
        },
        origin: { kind: 'direct' },
        authorization: { principal: { kind: 'host' } },
      },
    });
    if (!accepted.ok) {
      throw new Error(`fixture_materialization_failed:${accepted.error.code}`);
    }
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(
      sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain',
        binding: {
          v: 1,
          purpose: 'accepted_snapshot',
          accountId: 'account-a',
          runId: RUN_ID,
        },
        acceptedSnapshot: accepted.snapshot,
      }),
    );
    const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({
      runId: RUN_ID,
      ownerAccountId: 'account-a',
      visibleTeamId: null,
      encryptionMode: 'plain',
      access: 'owner',
      ownerAccountCurrentness: {
        mode: 'plain',
        version: 1,
        contentKeyFingerprint: null,
      },
      dataEncryptionKey: null,
      callerDataEncryptionKey: null,
      recipients: [],
    });
    // Live Start returned HTTP 200 and Home holds the Run, but the output boundary returned invalid_action_output.
    executeMock.mockResolvedValueOnce({
      ok: false,
      errorCode: 'invalid_action_output',
      error: 'invalid_action_output',
    });
    homes.answer(homeA, '/v3/automations/runs/workflow-storage', {
      status: 200,
      body: {
        run: admittedRun,
        managedCreationId: null,
        acceptedEnvelope,
        checkpointEnvelope: null,
        resultEnvelope: null,
        keyCensus,
      },
    });
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());

    let outcome: unknown;
    await act(async () => {
      outcome = await hook
        .getCurrent()
        .runNow({ runId: RUN_ID, source, refusal: 'inline' });
    });

    expect(executeMock).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({
      admission: 'existing',
      run: { id: RUN_ID, state: 'running', revision: 7 },
    });
    expect(hook.getCurrent().refusal).toBeNull();
    expect(
      storage.getState().workflowRunsById[workflowRunStoreKey(RUN_ID)]?.summary
        ?.id,
    ).toBe(RUN_ID);
  });

  it('unwraps a valid enveloped workflow.run.start success response instead of falling back to a generic refusal', async () => {
    executeMock.mockResolvedValueOnce({
      ok: true,
      result: admitted('created'),
    });
    const { useWorkflowRunNowController } =
      await import('./useWorkflowRunNowController');
    const hook = await renderHook(() => useWorkflowRunNowController());

    let outcome: unknown;
    await act(async () => {
      outcome = await hook
        .getCurrent()
        .runNow({ runId: RUN_ID, source, refusal: 'inline' });
    });

    expect(outcome).toMatchObject({
      admission: 'created',
      run: { id: RUN_ID },
    });
    expect(hook.getCurrent().refusal).toBeNull();
  });
});
