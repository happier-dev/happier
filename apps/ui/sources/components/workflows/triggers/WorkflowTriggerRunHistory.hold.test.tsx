import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationEventSourceStatusV1Schema } from '@happier-dev/protocol/automations/automationEventV1';
import * as React from 'react';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { WORKFLOW_RUN_MACHINE_ENDED_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { afterEach, beforeAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { act, createDeferred, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { buildAutomationTriggerDispositionChangeEntityIdV1 } from '@happier-dev/protocol/changes';
import type { AutomationTriggerDispositionEntryV1 } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import {
  createWorkflowDefinitionFixture,
  createWorkflowInvocationIndexFixture,
  createWorkflowRunListStorageFixture,
  createWorkflowRunSummaryFixture,
} from '@/dev/testkit/fixtures/workflowRunFixtures';
import {
  sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { bindAutomationV3MissedIssueEvidencePath } from '@happier-dev/protocol/automations/automationApiV3';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import type { TriageGetInputV1 } from '@happier-dev/triage-protocol/v1';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../../../../../../packages/plugins/triage/src/corpus/collections/ids';
import { toCorpusStoredValue } from '../../../../../../packages/plugins/triage/src/corpus/collections/rowCodec';
import { createTestkitCorpusCollections } from '../../../../../../packages/plugins/triage/src/corpus/testkit/corpusCollections.test-support';
import { registeredTriageActionHandler } from '../../../../../../packages/plugins/triage/src/sessions/testkit/entrySessionTestkit.test-support';
import { PluginSurfaceDestinationNavigationBindingProvider, type PluginSurfaceDestinationNavigationBinding } from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';

// Only Home HTTP/credentials and navigation leave the real path.
const routerPush = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock({
    pathname: () => '/workflows',
    params: () => ({}),
    router: { push: routerPush },
  }).module;
});
// The computer that runs PRs & Issues' Actions; Triage's own handlers answer below it. Every other Action stays real.
const runTriageAction = vi.hoisted(() => vi.fn());
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
  return { ...original, createFrontDoorActionExecute: (...args: Parameters<typeof original.createFrontDoorActionExecute>) => {
    const execute = original.createFrontDoorActionExecute(...args);
    return Object.assign((async (actionId, input, context) => actionId === ACTION_INVOKE_ACTION_ID_V1
      ? await runTriageAction(input) : await execute(actionId, input, context)) as typeof execute, execute);
  } };
});
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } =
  await import('@/sync/domains/server/serverRuntime');
const {
  getAppliedActiveServerSnapshot,
  isAppliedActiveServerRuntimeAvailable,
  publishAppliedActiveServerSnapshot,
} = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { retireActiveServerAccountScopeLifetime } =
  await import('@/sync/domains/scope/activeServerAccountScope');
const { disconnectActiveServerConnection } =
  await import('@/sync/runtime/orchestration/connectionManager');
const { apiSocket } = await import('@/sync/api/session/apiSocket');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { resetWorkflowLibraryReadsForTests } =
  await import('../library/workflowLibraryReads');
const { createWorkflowRunRoute } =
  await import('@/sync/domains/workflows/workflowRunRoute');
const { WorkflowTriggerRunHistory } =
  await import('./WorkflowTriggerRunHistory');

const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const route = '/v3/automations/runs/workflow-storage';
const triggerId = AutomationTriggerIdSchema.parse('hourly-trigger');
let serverId: string;
let previous = storage.getState();
let applied = getAppliedActiveServerSnapshot();
let available = isAppliedActiveServerRuntimeAvailable();

function automationRunDetailReads(pathname: string) {
  return home.requests.filter(request => request.method === 'GET'
    && new URL(request.path, request.serverUrl).pathname === pathname);
}

function runDetailBody(
  run: ReturnType<typeof createWorkflowRunSummaryFixture>,
  stored: Awaited<ReturnType<typeof createWorkflowRunListStorageFixture>>,
) {
  return { run, acceptedEnvelope: stored.acceptedEnvelopesByRunId[run.id],
    keyCensus: stored.keyCensusByRunId[run.id], checkpointEnvelope: null, resultEnvelope: null };
}

function answerDispositions(
  triggerDispositions: readonly AutomationTriggerDispositionEntryV1[],
  runs: readonly ReturnType<typeof createWorkflowRunSummaryFixture>[] = [],
  access: 'owner' | 'view' = 'owner',
  definitionRevision?: number,
) {
  home.answer(serverId, route, { select: async input => {
    const direct = input as Record<string, unknown>;
    const request = (direct.request as Record<string, unknown> | undefined) ?? direct;
    if (request.operation === 'get') {
      const run = runs.find(run => run.id === request.runId);
      if (run) {
        const definition = createWorkflowDefinitionFixture({ blocks: [{
          kind: 'wait', id: 'confirm', document: { text: 'Confirm the result', references: [], attachments: [] },
        }] });
        const stored = await createWorkflowRunListStorageFixture({ runs: [run], definition });
        const detail = runDetailBody(run, stored);
        const checkpointEnvelope = definitionRevision === undefined ? null
          : serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId: run.ownerAccountId, runId: run.id },
            checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: 'root', nextSequence: '1',
              frontier: { nextBlockOrdinal: 1, paused: false }, definitionRevision },
          }));
        return { body: { ...detail, checkpointEnvelope, keyCensus: { ...detail.keyCensus, access } } };
      }
    }
    if (request.operation === 'invocations.list') {
      return { body: { invocations: [], parentRevision: runs.find(run => run.id === request.runId)?.revision ?? 1 } };
    }
    return { body: { runs, acceptedEnvelopesByRunId: {}, keyCensusByRunId: {},
      ...(request?.triggerId === triggerId && request.includeTriggerDispositions === true ? { triggerDispositions } : {}) } };
  } });
}

beforeEach(async () => {
  previous = storage.getState();
  applied = getAppliedActiveServerSnapshot();
  available = isAppliedActiveServerRuntimeAvailable();
  await home.reset();
  await disconnectActiveServerConnection();
  apiSocket.disconnect();
  serverId = await home.addHome({
    name: 'Hold Home',
    serverUrl: 'https://trigger-hold.test',
    accountId: 'account-a',
  });
  const target = getActiveServerSnapshot();
  const credentials = await TokenStorage.getCredentialsForServerUrl(
    target.serverUrl,
    { serverId: target.serverId },
  );
  if (!credentials)
    throw new Error(
      'Trigger hold fixture requires its captured Home credentials',
    );
  apiSocket.initialize(
    {
      endpoint: target.serverUrl,
      serverId: target.serverId,
      generation: target.generation,
      token: credentials.token,
      credentials,
    },
    null,
  );
  publishAppliedActiveServerSnapshot(target);
  storage.setState({
    profileScope: { serverId, accountId: 'account-a' },
    workflowRunsById: {},
    workflowRunDetailsById: {},
    workflowRunListWindows: {},
    workflowRunInvocationsByRunId: {},
  });
  home.answer(serverId, '/v3/automations', {
    body: { automations: [], nextCursor: null },
  });
  home.answer(serverId, '/v1/account/encryption/currentness', {
    body: createPlainAccountEncryptionCurrentnessFixture(),
  });
  home.answer(serverId, route, {
    body: { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} },
  });
  routerPush.mockReset();
});
afterEach(async () => {
  await standardCleanup();
  resetWorkflowLibraryReadsForTests();
  retireActiveServerAccountScopeLifetime();
  await disconnectActiveServerConnection();
  apiSocket.disconnect();
  await home.reset();
  storage.setState(previous);
  publishAppliedActiveServerSnapshot(applied, available);
});

it('says a schedule whose next time is due waits for its previous run and opens that run', async () => {
  const hold = {
    triggerId,
    reason: 'open_occurrence' as const,
    runId: 'run-held',
    runState: 'running' as const,
  };
  const screen = await renderScreen(
    <WorkflowTriggerRunHistory
      automationId="hourly"
      triggerId={triggerId}
      nextRunAt={Date.now() - 60_000}
      hold={hold}
    />,
  );
  await waitForHomeGovernance(() =>
    expect(screen.getTextContent()).toContain(t('workflows.empty.runsTitle')),
  );
  expect(screen.getTextContent()).toContain(
    t('workflows.triggers.row.heldByRun'),
  );
  expect(screen.getTextContent()).not.toContain(
    t('automations.list.nextRunPending'),
  );
  // R11 M8: the reason is never clamped, and Open run may move beneath it on a narrow row.
  const reason = screen.findAll((node) => typeof node.type === 'string'
    && node.props.children === t('workflows.triggers.row.heldByRun'));
  expect(reason.length).toBeGreaterThan(0);
  expect(reason.every((node) => !node.props.numberOfLines)).toBe(true);
  await screen.pressByTestIdAsync(
    'session-work-trigger-history:hourly-open-run',
  );
  expect(routerPush).toHaveBeenCalledWith(
    createWorkflowRunRoute(
      { kind: 'occurrence', automationId: 'hourly', runId: 'run-held' },
      serverId,
    ),
  );
});

it('drops the hold once the same Run was interrupted, as History read after the trigger snapshot', async () => {
  home.answer(serverId, route, {
    body: { runs: [createWorkflowRunSummaryFixture({
      id: 'run-held', ownerAccountId: 'account-a', state: 'interrupted',
      revision: 2, origin: { kind: 'automation', automationId: 'hourly' },
    })], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} },
  });
  const screen = await renderScreen(
    <WorkflowTriggerRunHistory
      automationId="hourly"
      triggerId={triggerId}
      nextRunAt={Date.now() - 60_000}
      hold={{ triggerId, reason: 'open_occurrence', runId: 'run-held', runState: 'running' }}
    />,
  );
  await waitForHomeGovernance(() =>
    expect(screen.findByTestId('session-work-trigger-history-row:run-held')).not.toBeNull(),
  );
  expect(screen.getTextContent()).not.toContain(t('workflows.triggers.row.heldByRun'));
});

it('says why a schedule can no longer run on a computer nobody shares any more, with no Run to open', async () => {
  const screen = await renderScreen(
    <WorkflowTriggerRunHistory
      automationId="hourly"
      triggerId={triggerId}
      nextRunAt={Date.now() + 60_000}
      hold={{ triggerId, reason: 'machine_access_ended' }}
    />,
  );
  await waitForHomeGovernance(() =>
    expect(screen.getTextContent()).toContain(t('workflows.empty.runsTitle')),
  );
  expect(screen.getTextContent()).toContain(t('workflows.triggers.row.heldByEndedAccess'));
  expect(screen.findByTestId('session-work-trigger-history:hourly-open-run')).toBeNull();
});

it('keeps in the History when Restricted access stopped the schedule', async () => {
  answerDispositions([{ v: 1, id: 'restricted', automationId: 'hourly', triggerId, disposition: 'source_unavailable',
    reasonCode: 'machine_restricted', observedAt: Date.now() - 60_000, contentLocked: false }]);
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  await waitForHomeGovernance(() =>
    expect(screen.getTextContent()).toContain(t('workflows.triggers.activity.history.accessRestricted')));
});

it('explains a recorded watcher failure after the source has recovered', async () => {
  answerDispositions([{ v: 1, id: 'watcher-failed', automationId: 'hourly', triggerId, disposition: 'source_unavailable',
    reasonCode: 'watcher_error', observedAt: Date.now() - 60_000, contentLocked: false }]);
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  const row = 'session-work-trigger-history:hourly-disposition:watcher-failed';
  await waitForHomeGovernance(() => expect(screen.findByTestId(`${row}-toggle`)).not.toBeNull());
  expect(screen.getTextContent()).toContain(t('workflows.triggers.activity.history.watcherError'));
  await screen.pressByTestIdAsync(`${row}-toggle`);
  expect(screen.getTextContent()).toContain(t('workflows.triggers.activity.history.watcherErrorReason'));
});

it('says that the shared key can no longer be used and who can set the trigger up again', async () => {
  answerDispositions([{ v: 1, id: 'key-lost', automationId: 'hourly', triggerId, disposition: 'source_unavailable',
    reasonCode: 'broker_credential_withdrawn', observedAt: Date.now() - 60_000, contentLocked: false }]);
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  const row = 'session-work-trigger-history:hourly-disposition:key-lost';
  await waitForHomeGovernance(() => expect(screen.findByTestId(`${row}-toggle`)).not.toBeNull());
  expect(screen.getTextContent()).toContain(t('workflows.triggers.activity.history.sharedKeyLost'));
  await screen.pressByTestIdAsync(`${row}-toggle`);
  expect(screen.getTextContent()).toContain(t('workflows.triggers.activity.history.sharedKeyLostReason'));
  expect(screen.getTextContent()).not.toContain(t('workflows.triggers.activity.history.unavailable'));
});

it('explains why Deploy on push was turned off after the person lost deploy access', async () => {
  answerDispositions([{ v: 1, id: 'deploy-access-lost', automationId: 'hourly', triggerId, disposition: 'source_unavailable',
    reasonCode: 'deployment_access_denied', observedAt: Date.now() - 60_000, contentLocked: false }]);
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  const row = 'session-work-trigger-history:hourly-disposition:deploy-access-lost';
  await waitForHomeGovernance(() => expect(screen.findByTestId(`${row}-toggle`)).not.toBeNull());
  expect(screen.getTextContent()).toContain('No access to deploy');
  await screen.pressByTestIdAsync(`${row}-toggle`);
  expect(screen.getTextContent()).toContain('The person who set this up can no longer deploy here, so the trigger was turned off. Someone who can deploy here can set up Deploy on push again.');
});

it('opens the missed issue for a reader whose connection can read it, and keeps only the reason for one whose can’t', async () => {
  const fixture = createTriageSourceV1Fixture();
  const { entryRef } = fixture.detailInput.observation;
  const { collections, control } = createTestkitCorpusCollections();
  control.sourceInstances.seed(toCorpusStoredValue({
    instanceTag: `a${'0'.repeat(42)}`, sourceQualifiedId: `${entryRef.source.pluginId}/${entryRef.source.localId}`,
    lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1, configured: fixture.configuredInstance,
  }));
  let readable = true;
  const context = { surface: 'ui', signal: new AbortController().signal, services: {
    storage: { account: { collection: () => collections.sourceInstances } },
    targetedContributions: { observeForSelf: () => ({
      readCurrent: async () => ({ contributions: [{
        contributor: { pluginId: entryRef.source.pluginId, contributionId: entryRef.source.localId },
        descriptor: fixture.descriptor, operations: { get: {} },
      }] }),
      dispose() {},
    }) },
    actions: { executeAdmittedTargetedOperation: async (_handle: unknown, input: TriageGetInputV1) =>
      readable ? fixture.getResult : { kind: 'absent', localRef: input.localRef } },
  } } as unknown as PluginInvocationContext;
  runTriageAction.mockImplementation(async ({ action, input }) => ({
    ok: true, result: await registeredTriageActionHandler(action.localId)(input, context) }));
  home.answer(serverId, bindAutomationV3MissedIssueEvidencePath('hourly', 'no-computer'), { body: {
    envelope: { t: 'plain', v: { entryRef, sourceInstanceId: 'automation-webhook-binding' } } } });
  answerDispositions([{ v: 1, id: 'no-computer', automationId: 'hourly', triggerId, disposition: 'source_unavailable',
    reasonCode: 'noEnabledAssignment', observedAt: Date.now() - 60_000, contentLocked: false }]);
  const openSurface = vi.fn(async (_request: unknown, _account: unknown) => ({ ok: true as const }));
  const screen = await renderScreen(<PluginSurfaceDestinationNavigationBindingProvider
    binding={{ targetKind: 'app', openSurface, registerOwner: () => () => {} } as unknown as PluginSurfaceDestinationNavigationBinding}>
    <WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />
  </PluginSurfaceDestinationNavigationBindingProvider>);
  const row = 'session-work-trigger-history:hourly-disposition:no-computer';
  await waitForHomeGovernance(() => expect(screen.findByTestId(`${row}-toggle`)).not.toBeNull());
  await screen.pressByTestIdAsync(`${row}-toggle`);
  await waitForHomeGovernance(() => expect(screen.findByTestId(`${row}-issue-open`)).not.toBeNull());
  expect(screen.getTextContent()).toContain('Replace the duplicated normalizer');
  expect(screen.getTextContent()).toContain(t('workflows.triggers.activity.history.noComputerReason'));

  await screen.pressByTestIdAsync(`${row}-issue-open`);
  await waitForHomeGovernance(() => expect(openSurface).toHaveBeenCalled());
  expect(openSurface.mock.calls[0]![0]).toMatchObject({ input: { entryRef,
    sourceInstance: { sourceInstanceId: fixture.configuredInstance.instance.sourceInstanceId } } });
  expect(openSurface.mock.calls[0]![1]).toEqual({ serverId, accountId: 'account-a' });

  await screen.pressByTestIdAsync(`${row}-toggle`);
  readable = false;
  runTriageAction.mockClear();
  await screen.pressByTestIdAsync(`${row}-toggle`);
  await waitForHomeGovernance(() => expect(runTriageAction).toHaveBeenCalled());
  await flushHookEffects();
  expect(screen.findByTestId(`${row}-issue-open`)).toBeNull();
  expect(screen.getTextContent()).not.toContain('Replace the duplicated normalizer');
  expect(screen.getTextContent()).toContain(t('workflows.triggers.activity.history.noComputerReason'));
});

it('says that no computer was set when the event arrived, at the step where it stopped', async () => {
  answerDispositions([{ v: 1, id: 'no-computer', automationId: 'hourly', triggerId, disposition: 'source_unavailable',
    reasonCode: 'noEnabledAssignment', observedAt: Date.now() - 60_000, contentLocked: false }]);
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  const row = 'session-work-trigger-history:hourly-disposition:no-computer';
  await waitForHomeGovernance(() => expect(screen.findByTestId(`${row}-toggle`)).not.toBeNull());
  expect(screen.getTextContent()).toContain(t('workflows.triggers.activity.history.noComputer'));
  await screen.pressByTestIdAsync(`${row}-toggle`);
  const chain = screen.getTextContent();
  for (const note of ['observed', 'matched', 'noComputerReason', 'notReached'] as const) {
    expect(chain).toContain(t(`workflows.triggers.activity.history.${note}`));
  }
  expect(chain).not.toContain(t('workflows.triggers.activity.history.unavailable'));
});

it.each([
  { disposition: 'source_unavailable', reasonCode: 'concurrentRunLimitReached', note: 'workflows.triggers.activity.history.runLimit' },
  { disposition: 'no_matching_event', reasonCode: 'observationOnly', note: 'workflows.triggers.activity.history.observed' },
] as const)('shows the decision from Home for a retained $reasonCode event', async ({ disposition, reasonCode, note }) => {
  answerDispositions([{ v: 1, id: reasonCode, automationId: 'hourly', triggerId, disposition,
    reasonCode, observedAt: Date.now() - 60_000, contentLocked: false }]);
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  const row = `session-work-trigger-history:hourly-disposition:${reasonCode}`;
  await waitForHomeGovernance(() => expect(screen.findByTestId(`${row}-toggle`)).not.toBeNull());
  await screen.pressByTestIdAsync(`${row}-toggle`);
  const content = screen.getTextContent();
  if (note === 'workflows.triggers.activity.history.runLimit') {
    expect(content).toContain(t(note, { retry: false }));
    expect(content).not.toContain(t(note, { retry: true }));
  } else {
    expect(content).toContain(t(note));
  }
  expect(content).toContain(t('workflows.triggers.activity.history.matched'));
  expect(screen.getTextContent()).toContain(t('workflows.triggers.activity.history.notReached'));
});

it('shows a pending occurrence when no Run holds the schedule', async () => {
  const plain = await renderScreen(
    <WorkflowTriggerRunHistory
      automationId="hourly"
      triggerId={triggerId}
      nextRunAt={Date.now() - 60_000}
    />,
  );
  await waitForHomeGovernance(() =>
    expect(plain.getTextContent()).toContain(
      t('automations.list.nextRunPending'),
    ),
  );
  expect(plain.getTextContent()).not.toContain(
    t('workflows.triggers.row.heldByRun'),
  );
  expect(
    plain.findByTestId('session-work-trigger-history:hourly-held'),
  ).toBeNull();
});

// R12 M12: a spent one-time schedule heads its History in the past tense, from the Run History already read.
const onceAt = Date.UTC(2026, 10, 24, 15, 0);
const spentOnce = { kind: 'schedule', schedule: { kind: 'once', scheduledAt: onceAt }, remainingOccurrences: 0, nextRunAt: null } as const;
it.each([
  ['succeeded', 'workflows.triggers.once.ranOn'],
  ['missed', 'workflows.triggers.once.missedOn'],
  ['cancelled', 'workflows.triggers.once.stoppedOn'],
] as const)('says a spent one-time schedule whose Run %s ended in the past tense', async (state, key) => {
  home.answer(serverId, route, {
    body: { runs: [createWorkflowRunSummaryFixture({
      id: 'run-once', ownerAccountId: 'account-a', state,
      revision: 2, origin: { kind: 'automation', automationId: 'once' },
    })], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} },
  });
  const { formatOnceScheduleInstant } = await import('./triggerSchedule');
  const screen = await renderScreen(
    <WorkflowTriggerRunHistory automationId="once" triggerId={triggerId} nextRunAt={null} trigger={spentOnce} />,
  );
  await waitForHomeGovernance(() =>
    expect(screen.findByTestId('session-work-trigger-history-row:run-once')).not.toBeNull(),
  );
  expect(screen.getTextContent()).toContain(t(key, { time: formatOnceScheduleInstant(onceAt) }));
  expect(screen.getTextContent()).not.toContain(t('workflows.triggers.once.noMoreOccurrences'));
});

it('states a missed one-time schedule once, then the one instruction, with no outcome sentence on its Run row (R12 M12)', async () => {
  const run = createWorkflowRunSummaryFixture({
    id: 'run-once', ownerAccountId: 'account-a', state: 'missed', errorCode: 'machine_offline',
    revision: 2, origin: { kind: 'automation', automationId: 'once' },
  });
  home.answer(serverId, route, { body: { runs: [run], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} } });
  const { formatOnceScheduleInstant } = await import('./triggerSchedule');
  const { resolveWorkflowRunProblemPresentation } = await import('../presentation/workflowProblemPresentation');
  const screen = await renderScreen(
    <WorkflowTriggerRunHistory automationId="once" triggerId={triggerId} nextRunAt={null} trigger={spentOnce} />,
  );
  await waitForHomeGovernance(() =>
    expect(screen.findByTestId('session-work-trigger-history-row:run-once')).not.toBeNull(),
  );
  const text = screen.getTextContent();
  const heading = t('workflows.triggers.once.missedOn', { time: formatOnceScheduleInstant(onceAt) });
  const instruction = t('workflows.triggers.once.runAgain');
  expect(text).toContain(heading);
  const cause = t('workflows.triggers.once.missedCauseOffline');
  expect(text.indexOf(cause)).toBeGreaterThan(text.indexOf(heading));
  expect(text.indexOf(instruction)).toBeGreaterThan(text.indexOf(cause));
  expect(text).not.toContain(resolveWorkflowRunProblemPresentation(run)!.message);
  expect(text).not.toContain(t('workflows.readState.historyTitle'));
});

it('keeps the recorded machine-end reason on a stopped one-time Run row', async () => {
  const run = createWorkflowRunSummaryFixture({
    id: 'run-once', ownerAccountId: 'account-a', state: 'cancelled', errorCode: WORKFLOW_RUN_MACHINE_ENDED_V1,
    revision: 2, origin: { kind: 'automation', automationId: 'once' },
  });
  home.answer(serverId, route, { body: { runs: [run], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} } });
  const { formatOnceScheduleInstant } = await import('./triggerSchedule');
  const { resolveWorkflowRunProblemPresentation } = await import('../presentation/workflowProblemPresentation');
  const trigger = { ...spentOnce, spentOnceRun: { runState: 'cancelled' as const, startedAt: onceAt } };
  const screen = await renderScreen(
    <WorkflowTriggerRunHistory automationId="once" triggerId={triggerId} nextRunAt={null} trigger={trigger} />,
  );
  await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(
    resolveWorkflowRunProblemPresentation(run)!.message,
  ));
  expect(screen.getTextContent()).toContain(t('workflows.triggers.once.stoppedOn', { time: formatOnceScheduleInstant(onceAt) }));
});

it.each([
  { state: 'interrupted', errorCode: 'provider_unavailable' },
  { state: 'failed', errorCode: 'provider_unavailable' },
  { state: 'failed', errorCode: 'resource_absent_under_current_key' },
  { state: 'failed', errorCode: 'credential_unavailable' },
] as const)('keeps why a started one-time Run ended on its row ($state, $errorCode)', async ({ state, errorCode }) => {
  const run = createWorkflowRunSummaryFixture({
    id: 'run-once', ownerAccountId: 'account-a', state, errorCode,
    revision: 2, origin: { kind: 'automation', automationId: 'once' },
  });
  // The list is readable; the Run's exact content can't be opened.
  home.answer(serverId, route, { select: (input) => (input as { operation?: string }).operation === 'get'
    ? { status: 503, body: { error: 'content_unavailable' } }
    : { body: { runs: [run], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} } } });
  const { formatOnceScheduleInstant } = await import('./triggerSchedule');
  const { resolveWorkflowRunProblemPresentation } = await import('../presentation/workflowProblemPresentation');
  const trigger = state === 'interrupted'
    ? spentOnce
    : { ...spentOnce, spentOnceRun: { runState: state, startedAt: onceAt } };
  const screen = await renderScreen(
    <WorkflowTriggerRunHistory automationId="once" triggerId={triggerId} nextRunAt={null} trigger={trigger} />,
  );
  await waitForHomeGovernance(() =>
    expect(screen.getTextContent()).toContain(resolveWorkflowRunProblemPresentation(run)!.message),
  );
  expect(screen.getTextContent()).toContain(state === 'interrupted'
    ? t('workflows.triggers.once.noMoreOccurrences')
    : t('workflows.triggers.once.ranOn', { time: formatOnceScheduleInstant(onceAt) }));
});

it('uses the exact scheduled occurrence when a newer Run belongs to another revision', async () => {
  const occurrence = (id: string, revision: number, state: 'missed' | 'succeeded') => createWorkflowRunSummaryFixture({
    id, ownerAccountId: 'account-a', state, origin: { kind: 'automation', automationId: 'once', cause: {
      kind: 'trigger', triggerId, triggerRevision: revision, triggerKind: 'schedule', occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor: onceAt } }),
      occurredAt: onceAt, evidence: { scheduledFor: onceAt },
    } },
  });
  home.answer(serverId, route, { body: {
    runs: [occurrence('run-other', 1, 'succeeded'), occurrence('run-once', 2, 'missed')],
    acceptedEnvelopesByRunId: {}, keyCensusByRunId: {},
  } });
  const { formatOnceScheduleInstant } = await import('./triggerSchedule');
  const trigger = { ...spentOnce, revision: 2 };
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="once" triggerId={triggerId} trigger={trigger} />);
  await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(
    t('workflows.triggers.once.missedOn', { time: formatOnceScheduleInstant(onceAt) }),
  ));
});

it('states consumption without claiming a start while the occurrence is unread', async () => {
  const screen = await renderScreen(
    <WorkflowTriggerRunHistory automationId="once" triggerId={triggerId} nextRunAt={null} trigger={spentOnce} />,
  );
  await waitForHomeGovernance(() =>
    expect(screen.getTextContent()).toContain(t('workflows.empty.runsTitle')),
  );
  expect(screen.getTextContent()).toContain(t('workflows.triggers.once.noMoreOccurrences'));
  expect(screen.getTextContent()).not.toContain(t('workflows.runState.succeeded'));
});

it('reopens Folder Watch history with the last Run and the offline watcher on its Home', async () => {
  const { createWorkflowAutomationDetailFixture, createWorkflowAutomationTriggerDetailFixture, selectWorkflowAutomationListFixture } =
    await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
  const { createAutomationDefinitionSummary } = await import('@/sync/domains/automations/automationDefinitionProjection');
  const { createAnsweredMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const { machinePageHref } = await import('@/components/machines/page/machinePageHref');
  const eventRef = { pluginId: 'happier.machine.services', localId: 'folder-file-arrived' };
  const watcher = { machineId: 'files-machine', pluginId: eventRef.pluginId, materializationId: 'folder-watcher' };
  const trigger = createWorkflowAutomationTriggerDetailFixture('hourly', { triggerId, trigger: {
    kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId: 'inbox', sourceContractVersion: 1,
    displayLabel: '/files/inbox', sourceConfig: { v: 1, directoryPath: '/files/inbox', machineId: watcher.machineId },
    filter: null, maximumObservationAgeMs: null,
    observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: watcher },
  } }, 1);
  if (trigger.kind !== 'pluginEvent') throw new Error('Expected the Folder Watch source');
  const fixture = { ...createWorkflowAutomationDetailFixture({ id: 'hourly', revision: 1 }), triggers: [{
    ...trigger, sourceStatus: AutomationEventSourceStatusV1Schema.parse({ automationId: 'hourly', triggerId, triggerRevision: trigger.revision, eventRef,
      sourceSelectorId: trigger.sourceSelectorId, reporterMaterializationRef: watcher,
      reporterSourceCustody: { kind: 'managed' as const, immutableGenerationId: 'folder-installation', installSource: 'archive' as const },
      state: 'backingOff' as const, code: 'watcher_error', lastObservedAt: null, lastDispositionAt: null,
      nextRetryAt: null, observedCount: 0, admittedCount: 0, skippedCount: 0, revision: 1 }),
  }] };
  const page = selectWorkflowAutomationListFixture([fixture], {});
  home.answer(serverId, '/v3/automations', { body: page });
  storage.getState().applyAutomations(page.automations.map(createAutomationDefinitionSummary), null);
  const machine = createAnsweredMachineFixture({ id: watcher.machineId, active: true, activeAt: Date.now(),
    metadata: createMachineMetadataFixture({ displayName: 'Files computer' }) });
  const machineScope = { sourceServerId: serverId, sourceAccountId: 'account-a' };
  storage.getState().applyMachines([machine], true, machineScope);
  const run = createWorkflowRunSummaryFixture({
    id: 'folder-run', ownerAccountId: 'account-a', state: 'succeeded',
    origin: { kind: 'automation', automationId: 'hourly' },
  });
  const lastRun = 'session-work-trigger-history:hourly-disposition:folder-arrival';
  answerDispositions([{
    v: 1, id: 'folder-arrival', triggerId, automationId: 'hourly', disposition: 'admitted_ran',
    observedAt: Date.now() - 60_000, runId: run.id, contentLocked: true,
  }], [run]);
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  const warningId = 'session-work-trigger-history:hourly-observation';
  await waitForHomeGovernance(() => expect(screen.findByTestId(lastRun)).not.toBeNull());
  expect(screen.getTextContent()).toContain(t('settingsPlugins.eventAutomationComposer.sourceStatusState.backingOff'));
  expect(screen.findByTestId(`${warningId}-action`)).not.toBeNull();
  await screen.unmount();

  storage.getState().applyMachineActivityUpdates([{ id: machine.id, active: false, activeAt: machine.activeAt }], machineScope);
  const reopened = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  await waitForHomeGovernance(() => expect(reopened.findByTestId(lastRun)).not.toBeNull());
  expect(reopened.getTextContent()).toContain(t('workflows.triggers.activity.history.mcpWatcherOffline', {
    machine: 'Files computer',
  }));
  expect(reopened.getTextContent()).toContain(t('settingsPlugins.eventAutomationComposer.sourceStatusState.backingOff'));
  await reopened.pressByTestIdAsync(`${warningId}-action`);
  expect(routerPush).toHaveBeenLastCalledWith(machinePageHref({ door: 'rail', target: { machineId: watcher.machineId, serverId } }));
});

it('explains that a Folder Watch event waiting for a Run place is retried', async () => {
  const { createWorkflowAutomationDetailFixture, createWorkflowAutomationTriggerDetailFixture, selectWorkflowAutomationListFixture } =
    await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
  const { createAutomationDefinitionSummary } = await import('@/sync/domains/automations/automationDefinitionProjection');
  const eventRef = { pluginId: 'happier.machine.services', localId: 'folder-file-arrived' };
  const watcher = { machineId: 'files-machine', pluginId: eventRef.pluginId, materializationId: 'folder-watcher' };
  const trigger = createWorkflowAutomationTriggerDetailFixture('hourly', { triggerId, trigger: {
    kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId: 'inbox', sourceContractVersion: 1,
    displayLabel: '/files/inbox', sourceConfig: { v: 1, directoryPath: '/files/inbox', machineId: watcher.machineId },
    filter: null, maximumObservationAgeMs: null,
    observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: watcher },
  } }, 1);
  const fixture = { ...createWorkflowAutomationDetailFixture({ id: 'hourly', revision: 1 }), triggers: [trigger] };
  const page = selectWorkflowAutomationListFixture([fixture], {});
  home.answer(serverId, '/v3/automations', { body: page });
  storage.getState().applyAutomations(page.automations.map(createAutomationDefinitionSummary), null);
  answerDispositions([{ v: 1, id: 'waiting-for-run', automationId: 'hourly', triggerId, disposition: 'source_unavailable',
    reasonCode: 'concurrentRunLimitReached', observedAt: Date.now() - 60_000, contentLocked: false }]);
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  const row = 'session-work-trigger-history:hourly-disposition:waiting-for-run';
  await waitForHomeGovernance(() => expect(screen.findByTestId(`${row}-toggle`)).not.toBeNull());
  await screen.pressByTestIdAsync(`${row}-toggle`);
  expect(screen.getTextContent()).toContain(t('workflows.triggers.activity.history.runLimit', { retry: true }));
});


it('uses the saved webhook Home declaration for both the trigger sentence and History', async () => {
  const { createWorkflowAutomationDetailFixture, createWorkflowAutomationTriggerDetailFixture, selectWorkflowAutomationListFixture } =
    await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
  const { createAutomationDefinitionSummary } = await import('@/sync/domains/automations/automationDefinitionProjection');
  const { buildMcpEventContributionLocalId, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } = await import('@happier-dev/protocol/mcp/protocol2026V1');
  const { WorkflowTriggerSetV1Schema } = await import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1');
  const { WorkflowTriggerSection } = await import('./WorkflowTriggerSection');
  const otherHomeId = await home.addHome({ name: 'Settings Home', serverUrl: 'https://settings-home.test', accountId: 'account-b', active: false });
  const settingsScope = { serverId: otherHomeId, accountId: 'account-b' };
  storage.setState({ settingsScope });
  const mcpServerId = 'account_reports_east';
  const eventRef = { pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1, localId: buildMcpEventContributionLocalId(mcpServerId, 'orders.created') };
  const trigger = createWorkflowAutomationTriggerDetailFixture('hourly', { triggerId, trigger: {
    kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId: 'orders', sourceContractVersion: 1, displayLabel: 'Orders',
    sourceConfig: { serverId: mcpServerId, eventName: 'orders.created' }, filter: null, maximumObservationAgeMs: null,
    observationTransport: { kind: 'durablePush', webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw', webhookRoutingSourceInstanceId: 'orders',
      endpointMaterializationRef: { pluginId: eventRef.pluginId, machineId: 'shop-machine', materializationId: 'mcp-watcher' } },
  } }, 1);
  const fixture = { ...createWorkflowAutomationDetailFixture({ id: 'hourly', revision: 1 }), triggers: [trigger] };
  const page = selectWorkflowAutomationListFixture([fixture], {});
  home.answer(serverId, '/v3/automations', { body: page });
  storage.getState().applyAutomations(page.automations.map(createAutomationDefinitionSummary), null);
  const catalogRead = createDeferred<{ body: unknown }>();
  home.answer(serverId, '/v1/account/entity-rows/mcp', { select: () => catalogRead.promise });
  const { McpServerCatalogV1Schema } = await import('@happier-dev/protocol/mcp/servers/serverRowsV1');
  const { applyAcknowledgedMcpServerCatalog } = await import('@/sync/store/settings/mcpServerCatalogSnapshot');
  // Settings has already loaded a similarly named server on another Home.
  applyAcknowledgedMcpServerCatalog(settingsScope, McpServerCatalogV1Schema.parse({ v: 1, servers: [{
    id: mcpServerId, name: 'reports', transport: 'http', remote: { url: 'https://shop.example.test/mcp', headers: {} },
    env: {}, createdAt: 1, updatedAt: 1, toolsSnapshot: { checkedAt: 1, machineId: 'shop-machine', tools: [],
      events: { v: 1, configUpdatedAt: 1, descriptors: [{ name: 'orders.created', delivery: ['push', 'webhook'] }] } },
  }], bindings: [{ id: 'reports-on', serverId: mcpServerId, target: { t: 'allMachines' }, enabled: true, createdAt: 1, updatedAt: 1 }] }), 1, true);
  const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
  const accountLifetime = captureActiveServerAccountScopeLifetime();
  expect(accountLifetime?.scope).toEqual({ serverId, accountId: 'account-a' });
  const set = WorkflowTriggerSetV1Schema.parse({ automationId: 'hourly', revision: 1, enabled: true, health: 'available',
    target: { kind: 'workflow', ref: '00000000-0000-4000-8000-000000000002' }, triggers: [trigger] });
  const screen = await renderScreen(<>
    <WorkflowTriggerSection testIDPrefix="saved-event" accountLifetime={accountLifetime} set={set} presentation="sentence" status="ready"
      draft={{ adds: [], updates: {}, removes: [] }} onChangeDraft={() => {}} onRetry={() => {}}
      whereTarget={null} whereSummary={null} inputs={[]} />
    <WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} accountLifetime={accountLifetime} />
  </>);
  const rowWarning = t('workflows.triggers.activity.history.sourceUnavailable');
  const historyWarningId = 'session-work-trigger-history:hourly-observation';
  await waitForHomeGovernance(() => expect(home.requestsFor('/v1/account/entity-rows/mcp')).toHaveLength(1));
  expect(screen.getTextContent()).not.toContain(rowWarning);
  expect(screen.findByTestId(historyWarningId)).toBeNull();
  catalogRead.resolve({ body: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, servers: [], bindings: [] } } } });
  await waitForHomeGovernance(() => expect(screen.findByTestId(historyWarningId)).not.toBeNull());
  expect(screen.getTextContent()).toContain(rowWarning);
});

it.each([
  { state: 'turned off there', otherSettingsHome: false },
  { state: 'removed the event', otherSettingsHome: false },
  { state: 'deleted', otherSettingsHome: false },
  { state: 'turned off there', otherSettingsHome: true },
  { state: 'deleted', otherSettingsHome: true },
])('opens the right MCP recovery route when the source is $state (other Settings Home: $otherSettingsHome)', async ({ state, otherSettingsHome }) => {
  const { createWorkflowAutomationDetailFixture, createWorkflowAutomationTriggerDetailFixture, selectWorkflowAutomationListFixture } =
    await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
  const { createAutomationDefinitionSummary } = await import('@/sync/domains/automations/automationDefinitionProjection');
  const { buildMcpEventContributionLocalId, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } = await import('@happier-dev/protocol/mcp/protocol2026V1');
  const { MCP_COLLECTION_ROUTE, mcpServerRoute } = await import('@/components/settings/mcpServers/collection/mcpServerCollectionModel');
  const { machinePageHref } = await import('@/components/machines/page/machinePageHref');
  const settingsScope = otherSettingsHome
    ? { serverId: await home.addHome({ name: 'Settings Home', serverUrl: 'https://settings-home.test', accountId: 'account-b', active: false }),
        accountId: 'account-b' }
    : { serverId, accountId: 'account-a' };
  storage.setState({ settingsScope });
  const mcpServerId = 'account_reports_east';
  const eventRef = { pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1, localId: buildMcpEventContributionLocalId(mcpServerId, 'orders.created') };
  const watcher = { machineId: 'shop-machine', pluginId: eventRef.pluginId, materializationId: 'mcp-watcher' };
  const trigger = createWorkflowAutomationTriggerDetailFixture('hourly', { triggerId, trigger: {
    kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId: 'orders', sourceContractVersion: 1, displayLabel: 'Orders',
    sourceConfig: { serverId: mcpServerId, eventName: 'orders.created' }, filter: null, maximumObservationAgeMs: null,
    observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: watcher },
  } }, 1);
  if (trigger.kind !== 'pluginEvent') throw new Error('Expected the MCP event');
  const fixture = { ...createWorkflowAutomationDetailFixture({ id: 'hourly', revision: 1 }), triggers: [{ ...trigger,
    // The last word of a computer that has since stopped watching.
    sourceStatus: AutomationEventSourceStatusV1Schema.parse({ automationId: 'hourly', triggerId, triggerRevision: trigger.revision, eventRef,
      sourceSelectorId: trigger.sourceSelectorId, reporterMaterializationRef: watcher,
      reporterSourceCustody: { kind: 'managed' as const, immutableGenerationId: 'mcp-events', installSource: 'archive' as const },
      state: 'observing' as const, code: null, lastObservedAt: null, lastDispositionAt: null,
      nextRetryAt: null, observedCount: 0, admittedCount: 0, skippedCount: 0, revision: 1 }) }] };
  const page = selectWorkflowAutomationListFixture([fixture], {});
  home.answer(serverId, '/v3/automations', { body: page });
  const entry = (id: string, name: string, offersEvent: boolean) => ({
    id, name, transport: 'http', remote: { url: 'https://shop.example.test/mcp', headers: {} }, env: {}, createdAt: 1, updatedAt: 1,
    toolsSnapshot: { checkedAt: 1, machineId: watcher.machineId, tools: [],
      events: { v: 1, configUpdatedAt: 1, descriptors: offersEvent ? [{ name: 'orders.created', delivery: ['poll'] }] : [] } },
  });
  const neighbor = entry('account-reports-east', 'neighbor', true);
  const selected = entry(mcpServerId, 'selected', state !== 'removed the event');
  const rule = (id: string, targetServerId: string, target: object, enabled: boolean) =>
    ({ id, serverId: targetServerId, target, enabled, createdAt: 1, updatedAt: 1 });
  home.answer(serverId, '/v1/account/entity-rows/mcp', { body: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1,
    servers: state === 'deleted' ? [neighbor] : [neighbor, selected],
    bindings: [
      rule('neighbor-on', neighbor.id, { t: 'allMachines' }, true),
      ...(state === 'deleted' ? [] : [rule('selected-on', mcpServerId, { t: 'allMachines' }, true)]),
      ...(state === 'turned off there' ? [rule('selected-off', mcpServerId, { t: 'machine', machineId: watcher.machineId }, false)] : []),
    ],
  } } } });
  if (otherSettingsHome) {
    home.answer(settingsScope.serverId, '/v1/account/entity-rows/mcp', { body: { status: 'present', revision: 1,
      content: { t: 'plain', v: { v: 1, servers: [entry(mcpServerId, 'settings home server', true)],
        bindings: [rule('settings-on', mcpServerId, { t: 'allMachines' }, true)] } } } });
  }
  storage.getState().applyAutomations(page.automations.map(createAutomationDefinitionSummary), null);
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  const warningId = 'session-work-trigger-history:hourly-observation';
  await waitForHomeGovernance(() => expect(screen.findByTestId(warningId)).not.toBeNull());
  expect(screen.getTextContent()).toContain(t('settingsPlugins.eventAutomationComposer.sourceStatusCode.mcp_event_source_unavailable'));
  await screen.pressByTestIdAsync(`${warningId}-action`);
  const route = otherSettingsHome && state !== 'deleted' ? mcpServerRoute(mcpServerId, { homeId: serverId }) : otherSettingsHome
    ? machinePageHref({ door: 'rail', target: { machineId: watcher.machineId, serverId } })
    : state === 'turned off there' ? mcpServerRoute(mcpServerId) : MCP_COLLECTION_ROUTE;
  expect(routerPush).toHaveBeenCalledExactlyOnceWith(route);
  // Opening the link leaves Settings on the Home it was on.
  expect(storage.getState().settingsScope).toEqual(settingsScope);
});

it.each([
  { transport: 'checkpointedPull', delivery: ['poll'], webhook: false },
  { transport: 'socket', delivery: ['push', 'webhook'], webhook: true },
] as const)('explains that the offline MCP $transport watcher stopped watching for new events', async ({ transport, delivery, webhook }) => {
  const { createWorkflowAutomationDetailFixture, createWorkflowAutomationTriggerDetailFixture, selectWorkflowAutomationListFixture } =
    await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
  const { createAutomationDefinitionSummary } = await import('@/sync/domains/automations/automationDefinitionProjection');
  const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const { buildMcpEventContributionLocalId, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } = await import('@happier-dev/protocol/mcp/protocol2026V1');
  const mcpServerId = 'shop';
  const eventRef = { pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1, localId: buildMcpEventContributionLocalId(mcpServerId, 'orders.created') };
  const watcher = { machineId: 'shop-machine', pluginId: eventRef.pluginId, materializationId: 'mcp-watcher' };
  const trigger = createWorkflowAutomationTriggerDetailFixture('hourly', { triggerId, trigger: {
    kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId: 'orders', sourceContractVersion: 1, displayLabel: 'Orders',
    sourceConfig: { serverId: mcpServerId, eventName: 'orders.created' }, filter: null, maximumObservationAgeMs: null,
    observationTransport: { kind: transport, watcherMaterializationRef: watcher },
  } }, 1);
  const fixture = { ...createWorkflowAutomationDetailFixture({ id: 'hourly', revision: 1 }), triggers: [trigger] };
  const page = selectWorkflowAutomationListFixture([fixture], {});
  home.answer(serverId, '/v3/automations', { body: page });
  home.answer(serverId, '/v1/account/entity-rows/mcp', { body: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1,
    servers: [{ id: mcpServerId, name: 'shop', transport: 'http', remote: { url: 'https://shop.example.test/mcp', headers: {} },
      env: {}, createdAt: 1, updatedAt: 1, toolsSnapshot: { checkedAt: 1, machineId: watcher.machineId, tools: [], events: {
        v: 1, configUpdatedAt: 1, descriptors: [{ name: 'orders.created', delivery: [...delivery] }],
      } } }],
    bindings: [{ id: 'shop-on', serverId: mcpServerId, target: { t: 'allMachines' }, enabled: true, createdAt: 1, updatedAt: 1 }],
  } } } });
  const machine = createMachineFixture({ id: watcher.machineId, active: false, metadata: createMachineMetadataFixture({ displayName: 'Shop computer' }) });
  storage.getState().applyMachines([machine], true, { sourceServerId: serverId, sourceAccountId: 'account-a' });
  storage.getState().applyAutomations(page.automations.map(createAutomationDefinitionSummary), null);

  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  const observation = 'session-work-trigger-history:hourly-observation';
  await waitForHomeGovernance(() => {
    expect(screen.findByTestId(observation)).not.toBeNull();
    expect(screen.getTextContent()).toContain("Shop computer is offline. It isn't watching for new events.");
    if (webhook) expect(screen.getTextContent()).toContain('A webhook can receive events while it’s offline.');
  });
  if (!webhook) expect(screen.getTextContent()).not.toContain('A webhook can receive events while it’s offline.');
  storage.getState().applyMachines([{ ...machine, active: true, activeAt: Date.now() }], true,
    { sourceServerId: serverId, sourceAccountId: 'account-a' });
  await waitForHomeGovernance(() => expect(screen.findByTestId(observation)).toBeNull());
});

it('shows which Machine must return and opens it on the addressed Home', async () => {
  const { createWorkflowAutomationDetailFixture, createWorkflowAutomationTriggerDetailFixture } =
    await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const { machinePageHref } = await import('@/components/machines/page/machinePageHref');
  const watcherHomeId = await home.addHome({ name: 'Webhook Home', serverUrl: 'https://trigger-webhook.test',
    accountId: 'account-b', active: false, currentAccount: true });
  const account = await captureLazyActionAccountContext(watcherHomeId);
  onTestFinished(() => account.dispose());
  home.answer(watcherHomeId, '/v1/account/encryption/currentness', {
    body: createPlainAccountEncryptionCurrentnessFixture(),
  });
  home.answer(watcherHomeId, route, {
    body: { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {}, triggerDispositions: [] },
  });
  home.answer(watcherHomeId, '/v1/account/entity-rows/mcp', { body: { status: 'present', revision: 1,
    content: { t: 'plain', v: { v: 1, servers: [], bindings: [] } } } });
  const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const { buildMcpEventContributionLocalId, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } = await import('@happier-dev/protocol/mcp/protocol2026V1');
  const eventRef = { pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1, localId: buildMcpEventContributionLocalId('shop', 'orders.created') };
  const target = { machineId: 'shop-machine', pluginId: eventRef.pluginId, materializationId: 'shop-events' };
  const trigger = createWorkflowAutomationTriggerDetailFixture('hourly', { triggerId, trigger: {
    kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId: 'orders', sourceContractVersion: 1, displayLabel: 'Orders',
    sourceConfig: { serverId: 'shop', eventName: 'orders.created' }, filter: null, maximumObservationAgeMs: null,
    observationTransport: { kind: 'durablePush', webhookEndpointId: 'shop-webhook', endpointMaterializationRef: target,
      webhookRoutingSourceInstanceId: 'orders' },
  } }, 1);
  if (trigger.kind !== 'pluginEvent') throw new Error('Expected the MCP webhook');
  const expiry = new Date('2026-12-27T15:36:00Z').getTime();
  const fixture = { ...createWorkflowAutomationDetailFixture({ id: 'hourly', revision: 1 }), triggers: [{
    ...trigger,
    webhookRenewalWarning: 'mcp_webhook_subscription_expiring_machine_required' as const,
    webhookSubscriptionExpiresAt: expiry,
  }] };
  home.answer(watcherHomeId, '/v3/automations/hourly', { body: fixture });
  storage.getState().applyMachines([
    createMachineFixture({ id: target.machineId, active: false, metadata: createMachineMetadataFixture({ displayName: 'Shop computer' }) }),
    createMachineFixture({ id: 'other-machine', metadata: createMachineMetadataFixture({ displayName: 'Other computer' }) }),
  ], true, { sourceServerId: watcherHomeId, sourceAccountId: 'account-b' });

  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId}
    accountLifetime={account.accountLifetime} />);
  const warningId = 'session-work-trigger-history:hourly-observation';
  await waitForHomeGovernance(() => expect(screen.findByTestId(warningId)).not.toBeNull());
  const warning = screen.getTextContent();
  expect(warning).toContain(t('automations.detail.event.webhookRenewalMachineNeeded'));
  expect(warning).toContain(t('connect.expiresAtLabel'));
  expect(warning).toContain('Shop computer');
  expect(warning).not.toContain('Other computer');
  expect(getActiveServerSnapshot().serverId).toBe(serverId);
  await screen.pressByTestIdAsync(`${warningId}-action`);
  expect(routerPush).toHaveBeenCalledExactlyOnceWith(
    machinePageHref({ door: 'rail', target: { machineId: target.machineId, serverId: watcherHomeId } }));
});

it('keeps Test with sample through the first unmatched Folder arrival until a Run exists', async () => {
  const { createWorkflowAutomationDetailFixture, createWorkflowAutomationTriggerDetailFixture, selectWorkflowAutomationListFixture } =
    await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
  const { createAutomationDefinitionSummary } = await import('@/sync/domains/automations/automationDefinitionProjection');
  const eventRef = { pluginId: 'happier.machine.services', localId: 'folder-file-arrived' };
  const watcher = { machineId: 'files-machine', pluginId: eventRef.pluginId, materializationId: 'folder-watcher' };
  const trigger = createWorkflowAutomationTriggerDetailFixture('hourly', { triggerId, trigger: {
    kind: 'pluginEvent', enabled: false, eventRef, sourceInstanceId: 'inbox', sourceContractVersion: 1,
    displayLabel: '/files/inbox', sourceConfig: { v: 1, directoryPath: '/files/inbox', machineId: watcher.machineId },
    filter: { v: 1, all: [{ field: '/sizeBytes', op: 'eq', value: 100 }] }, maximumObservationAgeMs: null,
    observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: watcher },
  } }, 1);
  if (trigger.kind !== 'pluginEvent') throw new Error('Expected the Folder Watch source');
  const automation = createWorkflowAutomationDetailFixture({ id: 'hourly', revision: 1 });
  const page = selectWorkflowAutomationListFixture([{ ...automation, triggers: [trigger] }], {});
  home.answer(serverId, '/v3/automations', { body: page });
  const exactRoute = '/v3/automations/hourly';
  home.answer(serverId, exactRoute, { body: { ...automation, triggers: [{ ...trigger, payloadSchema: {
    type: 'object', additionalProperties: false, properties: {
      relativePath: { type: 'string', default: 'sample.txt' },
      sizeBytes: { type: 'integer', minimum: 0 },
    },
  } }] } });
  const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
  const target = getActiveServerSnapshot();
  const credentials = await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId });
  if (!credentials) throw new Error('Expected credentials for the saved Folder Watch Home');
  const connection = await restoreServerAccountForTest({ serverUrl: target.serverUrl, accountId: 'account-a', credentials, request: home.request });
  onTestFinished(() => connection.dispose());
  storage.getState().applyAutomations(page.automations.map(createAutomationDefinitionSummary), null);

  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  const sampleId = 'session-work-trigger-history:hourly-test-sample';
  const noMatchId = 'session-work-trigger-history:hourly-disposition:unmatched-file';
  await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('workflows.empty.runsTitle')));
  expect(home.requestsFor(exactRoute)).toHaveLength(0);
  const { Modal } = await import('@/modal');
  const alert = vi.spyOn(Modal, 'alert').mockResolvedValue(undefined);
  onTestFinished(() => { alert.mockRestore(); });

  const testSample = async (stage: string) => {
    const historyReads = home.requestsFor(route).length;
    const resultId = sampleId + '-result';
    expect(screen.findByTestId(sampleId), stage).not.toBeNull();
    act(() => screen.pressByTestId(sampleId));
    expect(screen.findByTestId(resultId)).toBeNull();
    await waitForHomeGovernance(() => {
      expect(alert).not.toHaveBeenCalled();
      expect(screen.findByTestId(resultId)?.props.children).toBe(t('workflows.triggers.activity.noMatch'));
    });
    expect(home.requestsFor(route)).toHaveLength(historyReads);
  };
  await testSample('empty History');
  expect(home.requestsFor(exactRoute)).toHaveLength(1);

  const unmatched: AutomationTriggerDispositionEntryV1 = {
    v: 1, id: 'unmatched-file', triggerId, automationId: 'hourly', disposition: 'no_matching_event',
    observedAt: 9_000, contentLocked: true,
  };
  const publishHistory = async () => {
    await act(async () => publishHomeAccountChange(serverId, [buildAutomationTriggerDispositionChangeEntityIdV1(triggerId)], { changeKinds: ['automation'] }));
  };
  answerDispositions([unmatched]);
  await publishHistory();
  await waitForHomeGovernance(() => expect(screen.findByTestId(noMatchId)).not.toBeNull());
  expect(screen.getTextContent()).not.toContain(t('workflows.empty.runsTitle'));
  await screen.pressByTestIdAsync(noMatchId + '-toggle');
  expect(screen.findByTestId(noMatchId + '-chain')).not.toBeNull();
  expect(screen.findByTestId(noMatchId + '-open-run')).toBeNull();
  await testSample('after the first unmatched arrival');

  const run = createWorkflowRunSummaryFixture({
    id: 'first-folder-run', ownerAccountId: 'account-a',
    state: 'succeeded', origin: { kind: 'automation', automationId: 'hourly' },
  });
  const firstRunId = 'session-work-trigger-history:hourly-disposition:first-matched-file';
  answerDispositions([{
    v: 1, id: 'first-matched-file', triggerId, automationId: 'hourly', disposition: 'admitted_ran',
    observedAt: 10_000, runId: run.id, contentLocked: true,
  }, unmatched], [run]);
  await publishHistory();
  await waitForHomeGovernance(() => expect(screen.findByTestId(firstRunId)).not.toBeNull());
  expect(screen.findByTestId(sampleId)).toBeNull();
  expect(screen.findByTestId(noMatchId + '-chain')).not.toBeNull();
  await screen.pressByTestIdAsync(firstRunId + '-toggle');
  await screen.pressByTestIdAsync(firstRunId + '-open-run');
  expect(routerPush).toHaveBeenCalledExactlyOnceWith(
    createWorkflowRunRoute({ kind: 'occurrence', automationId: 'hourly', runId: run.id }, serverId),
  );
  expect(home.requestsFor('/v3/automations/hourly/runs')).toHaveLength(0);
});

it('renders compact trigger disposition rows when present and omits them when empty', async () => {
  const emptyScreen = await renderScreen(
    <WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />,
  );
  await waitForHomeGovernance(() =>
    expect(emptyScreen.getTextContent()).toContain(t('workflows.empty.runsTitle')),
  );
  expect(emptyScreen.findByTestId(`session-work-trigger-history:hourly-disposition:d1`)).toBeNull();

  answerDispositions([
    {
      v: 1,
      id: 'd1',
      triggerId,
      automationId: 'hourly',
      disposition: 'admitted_ran',
      observedAt: 10_000,
      runId: 'run-1',
      reasonCode: 'admitted',
      contentLocked: false,
    },
    {
      v: 1,
      id: 'd2',
      triggerId,
      automationId: 'hourly',
      disposition: 'filter_rejected',
      observedAt: 9_000,
      reasonCode: 'filtered',
      contentLocked: true,
    },
    {
      v: 1,
      id: 'd3',
      triggerId,
      automationId: 'hourly',
      disposition: 'no_matching_event',
      observedAt: 8_500,
      reasonCode: 'observed',
      contentLocked: false,
    },
    {
      v: 1,
      id: 'd4',
      triggerId,
      automationId: 'hourly',
      disposition: 'failed',
      observedAt: 8_200,
      contentLocked: false,
    },
    {
      v: 1,
      id: 'd5',
      triggerId,
      automationId: 'hourly',
      disposition: 'source_unavailable',
      observedAt: 8_100,
      contentLocked: false,
    },
  ]);
  const readsBeforeWake = home.requestsFor(route).length;
  await act(async () => publishHomeAccountChange(serverId, [buildAutomationTriggerDispositionChangeEntityIdV1('sibling-trigger')], { changeKinds: ['automation'] }));
  await flushHookEffects({ cycles: 4 });
  expect(home.requestsFor(route)).toHaveLength(readsBeforeWake);
  await act(async () => publishHomeAccountChange(serverId, [buildAutomationTriggerDispositionChangeEntityIdV1(triggerId)], { changeKinds: ['automation'] }));
  const screen = emptyScreen;
  await waitForHomeGovernance(() =>
    expect(screen.findByTestId('session-work-trigger-history:hourly-disposition:d1')).not.toBeNull(),
  );
  expect(home.requestsFor(route)).toHaveLength(readsBeforeWake + 1);
  expect(screen.findByTestId('session-work-trigger-history:hourly-disposition:d2')).not.toBeNull();
  expect(screen.findByTestId('session-work-trigger-history:hourly-disposition:d3')).not.toBeNull();
  // The Home marks every row of an encrypted Account as locked; that says nothing about this device.
  expect(screen.getTextContent()).not.toContain(t('workflows.contentUnavailable'));
  // Empty-state card does not appear when disposition rows are present
  expect(screen.getTextContent()).not.toContain(t('workflows.empty.runsTitle'));
  expect(screen.getTextContent()).toContain(t('workflows.triggers.activity.history.admittedRan'));
  // Distinct, concise single-line outcome labels for filter_rejected vs no_matching_event
  const filterRejectedLabel = t('workflows.triggers.activity.history.filterRejected');
  const observedNoMatchLabel = t('workflows.triggers.activity.history.noMatch');
  expect(filterRejectedLabel).not.toBe(observedNoMatchLabel);
  expect(screen.findByTestId('session-work-trigger-history:hourly-disposition:d2')?.findAll(
    (node) => typeof node.type === 'string' && node.props.children === filterRejectedLabel,
  ).length).toBeGreaterThan(0);
  expect(screen.findByTestId('session-work-trigger-history:hourly-disposition:d3')?.findAll(
    (node) => typeof node.type === 'string' && node.props.children === observedNoMatchLabel,
  ).length).toBeGreaterThan(0);

  // Filter chips use localized labels and filter visible disposition rows by category
  const expectedChips = [
    ['all', 'workflows.triggers.activity.filters.all'],
    ['ran', 'workflows.triggers.activity.filters.ran'],
    ['skipped', 'workflows.triggers.activity.filters.skipped'],
    ['failed', 'workflows.triggers.activity.filters.failed'],
    ['gaps', 'workflows.triggers.activity.filters.gaps'],
  ] as const;
  for (const [chipKey, translationKey] of expectedChips) {
    const chip = screen.findByTestId(`session-work-trigger-history:hourly-disposition-filter:${chipKey}`);
    expect(chip).not.toBeNull();
    expect(chip!.findAll((node) => typeof node.type === 'string' && node.props.children === t(translationKey)).length).toBeGreaterThan(0);
  }
  await screen.pressByTestIdAsync('session-work-trigger-history:hourly-disposition-filter:skipped');
  expect(screen.findByTestId('session-work-trigger-history:hourly-disposition:d1')).toBeNull();
  expect(screen.findByTestId('session-work-trigger-history:hourly-disposition:d2')).not.toBeNull();
  expect(screen.findByTestId('session-work-trigger-history:hourly-disposition:d3')).not.toBeNull();

  answerDispositions([{
    v: 1, id: 'd1', triggerId, automationId: 'hourly',
    disposition: 'admitted_ran', observedAt: 10_000, contentLocked: true,
  }]);
  await act(async () => publishHomeAccountChange(serverId, [buildAutomationTriggerDispositionChangeEntityIdV1(triggerId)], { changeKinds: ['automation'] }));
  await waitForHomeGovernance(() => expect(screen.findByTestId('session-work-trigger-history:hourly-disposition:d2')).toBeNull());
  const selectedChip = screen.findByTestId('session-work-trigger-history:hourly-disposition-filter:skipped');
  expect(selectedChip?.props.accessibilityState).toMatchObject({ selected: true });
  await screen.pressByTestIdAsync('session-work-trigger-history:hourly-disposition-filter:all');
  expect(screen.findByTestId('session-work-trigger-history:hourly-disposition:d1')).not.toBeNull();
});

it.each(['available', 'retry'] as const)('reads exact Run outcomes only when a History row is opened (%s)', async mode => {
  const run = createWorkflowRunSummaryFixture({ id: 'release-workflow-run', ownerAccountId: 'account-a',
    state: 'succeeded', origin: { kind: 'automation', automationId: 'hourly' } });
  const disposition = (id: string, runId: string): AutomationTriggerDispositionEntryV1 => ({
    v: 1, id, runId, triggerId, automationId: 'hourly', disposition: 'admitted_ran', observedAt: 10_000, contentLocked: true,
  });
  const definition = createWorkflowDefinitionFixture({ blocks: [
    { kind: 'wait', id: 'confirm-release', name: 'Approve the announcement', document: { text: 'Confirm release', references: [], attachments: [] } },
  ] });
  const stored = await createWorkflowRunListStorageFixture({ runs: [run], definition });
  const root = createWorkflowInvocationIndexFixture({ runId: run.id, lifecycle: 'completed' });
  const step = createWorkflowInvocationIndexFixture({ id: 'release-approval', runId: run.id, sequence: '1',
    parentRecordId: root.id, lifecycle: 'completed' });
  const sealProgress = (index: typeof root, blockId: string, blockKind: 'root' | 'wait', result?: string) =>
    serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId: run.ownerAccountId, runId: run.id,
        recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
        memberOrdinal: index.memberOrdinal, attempt: index.attempt },
      progress: { kind: 'happier.workflow-progress.v1', blockKind, invocationPath: { blockId, scope: [] },
        attempt: index.attempt, logicalInvocationRecordId: index.id, ...(result === undefined ? {} : { result }) },
    }));
  let detailReads = 0;
  home.answer(serverId, route, { select: input => {
    const direct = input as Record<string, unknown>;
    const request = (direct.request as Record<string, unknown> | undefined) ?? direct;
    if (request.operation === 'get') {
      expect(request).toMatchObject({ runId: run.id });
      detailReads += 1;
      if (mode === 'retry' && detailReads === 1) return { status: 503, body: { error: 'unavailable' } };
      return { body: runDetailBody(run, stored) };
    }
    if (request.operation === 'invocations.list') {
      expect(request).toMatchObject({ runId: run.id, progressEnvelopes: true });
      return { body: { invocations: [root, step], parentRevision: run.revision, keyCensus: stored.keyCensusByRunId[run.id],
        progressEnvelopesByInvocationId: {
          [root.id]: sealProgress(root, '$root', 'root', 'Release notes published'),
          [step.id]: sealProgress(step, 'confirm-release', 'wait'),
        } } };
    }
    return { body: { ...stored, triggerDispositions: [
      disposition('release', run.id), disposition('another', 'another-run'),
    ] } };
  } });

  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  const row = 'session-work-trigger-history:hourly-disposition:release';
  await waitForHomeGovernance(() => expect(screen.findByTestId(`${row}-toggle`)).not.toBeNull());
  const requests = () => home.requestsFor(route).map(request => request.input);
  expect(requests()).toEqual([expect.objectContaining({ operation: 'list' })]);
  await screen.pressByTestIdAsync(`${row}-toggle`);
  if (mode === 'retry') {
    const retry = `${row}-outcomes-action`;
    await waitForHomeGovernance(() => expect(screen.findByTestId(retry)).not.toBeNull());
    expect(screen.getTextContent()).not.toContain('Release notes published');
    expect(screen.getTextContent()).not.toContain('Approve the announcement');
    await screen.pressByTestIdAsync(retry);
  }
  await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Release notes published'));
  expect(screen.getTextContent()).toContain('Approve the announcement');
  expect(screen.getTextContent()).not.toContain('confirm-release');
  const get = expect.objectContaining({ operation: 'get', runId: run.id });
  expect(requests()).toEqual([expect.objectContaining({ operation: 'list' }),
    get, expect.objectContaining({ operation: 'invocations.list', runId: run.id, progressEnvelopes: true }),
    ...(mode === 'retry' ? [get] : [])]);
  expect(screen.findByTestId(`${row}-outcomes-action`)).toBeNull();
});

it('opens a disposition row into its Source → Match → Decision → Effect chain, the failed row open by default', async () => {
  const entry = (id: string, disposition: 'admitted_ran' | 'filter_rejected' | 'failed', observedAt: number) => ({
    v: 1 as const, id, triggerId, automationId: 'hourly', disposition, observedAt, contentLocked: false,
    ...(disposition === 'filter_rejected' ? { filterRuleIndex: 1 } : {}),
  });
  answerDispositions([entry('ok', 'admitted_ran', 10_000), entry('filtered', 'filter_rejected', 9_000), entry('broke', 'failed', 8_000)]);
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  const rowId = (id: string) => `session-work-trigger-history:hourly-disposition:${id}`;
  await waitForHomeGovernance(() => expect(screen.findByTestId(rowId('broke'))).not.toBeNull());

  // A failed row opens by default; the others rest closed on one line.
  expect(screen.findByTestId(`${rowId('broke')}-chain`)).not.toBeNull();
  expect(screen.findByTestId(`${rowId('filtered')}-chain`)).toBeNull();
  const failedChain = screen.findByTestId(`${rowId('broke')}-chain`)!;
  const chainText = failedChain.findAll((node) => typeof node.type === 'string' && typeof node.props.children === 'string')
    .map((node) => node.props.children as string);
  for (const step of ['stepSource', 'stepMatch', 'stepDecision', 'stepEffect'] as const) {
    expect(chainText).toContain(t(`workflows.triggers.activity.history.${step}`));
  }

  // Pressing a row discloses its chain, and the stop is the step that rejected it.
  await screen.pressByTestIdAsync(`${rowId('filtered')}-toggle`);
  const filteredChain = screen.findByTestId(`${rowId('filtered')}-chain`);
  expect(filteredChain).not.toBeNull();
  expect(filteredChain!.findAll((node) => typeof node.type === 'string' && typeof node.props.children === 'string'
    && /rule 2/i.test(node.props.children)).length).toBeGreaterThan(0);
  expect(filteredChain!.findAll((node) => typeof node.type === 'string' && node.props.children === t('workflows.triggers.activity.history.notReached')).length).toBeGreaterThan(0);
  await screen.pressByTestIdAsync(`${rowId('filtered')}-toggle`);
  expect(screen.findByTestId(`${rowId('filtered')}-chain`)).toBeNull();
});

it.each([
  ['available', 'workflows.triggers.row.skippedNothingToDo'],
  ['unavailable', 'tools.workflowActivityView.unavailable'],
] as const)('shows a quiet check with %s details without opening the Run body', async (details, subtitle) => {
  const run = createWorkflowRunSummaryFixture({
    id: 'run-quiet', ownerAccountId: 'account-a', state: 'skipped', skippedReason: 'no_work',
    origin: { kind: 'automation', automationId: 'hourly' },
  });
  const body = details === 'available'
    ? await createWorkflowRunListStorageFixture({
      runs: [run], definition: createWorkflowDefinitionFixture({
        blocks: [{ kind: 'wait', id: 'check', document: { text: 'Read the check', references: [], attachments: [] } }],
      }),
    })
    : { runs: [run], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} };
  home.answer(serverId, route, { body });
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);

  await waitForHomeGovernance(() =>
    expect(screen.findByTestId('workflow-run-row:run-quiet')).not.toBeNull(),
  );
  await flushHookEffects({ cycles: 4 });
  expect(home.requestsFor(route).map(request => request.input)).toEqual([
    expect.objectContaining({ operation: 'list' }),
  ]);
  expect(screen.getTextContent()).toContain(t(subtitle));
  await screen.pressByTestIdAsync('workflow-run-row:run-quiet');
  expect(routerPush).toHaveBeenCalledWith(createWorkflowRunRoute({ kind: 'occurrence', automationId: 'hourly', runId: 'run-quiet' }, serverId));
});

it('dates an older arrival and never shows its machine reason code', async () => {
  const observedAt = Date.now() - 2 * 24 * 60 * 60 * 1000;
  answerDispositions([{
    v: 1, id: 'older', triggerId, automationId: 'hourly', disposition: 'filter_rejected',
    observedAt, reasonCode: 'overlap_coalesced', contentLocked: false,
  }]);
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  await waitForHomeGovernance(() =>
    expect(screen.findByTestId('session-work-trigger-history:hourly-disposition:older')).not.toBeNull());
  expect(screen.getTextContent()).toContain(formatMoment(observedAt, Date.now()));
  expect(screen.getTextContent()).not.toContain('overlap_coalesced');
});

it.each([['overlap_coalesced', 'workflows.triggers.row.skippedForOpenRun'], ['bot_paused', 'workflows.problem.botPaused']] as const)(
  'says why a matching event started nothing instead of claiming nothing matched (%s)', async (reasonCode, sentence) => {
  answerDispositions([{
    v: 1, id: 'overlap', triggerId, automationId: 'hourly', disposition: 'no_matching_event',
    observedAt: Date.now(), reasonCode, contentLocked: false,
  }]);
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  const id = 'session-work-trigger-history:hourly-disposition:overlap';
  await waitForHomeGovernance(() => expect(screen.findByTestId(id)).not.toBeNull());
  expect(screen.getTextContent()).toContain(t(sentence));
  expect(screen.getTextContent()).not.toContain(t('workflows.triggers.activity.history.noMatch'));
  await screen.pressByTestIdAsync(`${id}-toggle`);
  const chain = JSON.stringify(screen.findByTestId(`${id}-chain`)!.findAll(node => typeof node.type === 'string')
    .flatMap(node => typeof node.props.children === 'string' ? [node.props.children] : []));
  expect(chain).toContain(t('workflows.triggers.activity.history.matched'));
  expect(chain).toContain(t('workflows.triggers.activity.history.notReached'));
  expect(chain).not.toContain(t('workflows.triggers.activity.history.admitted'));
});

it('opens an exact admitted occurrence from its disclosure even outside the current Run page', async () => {
  const linkedId = 'session-work-trigger-history:hourly-disposition:out-of-page';
  const filteredId = 'session-work-trigger-history:hourly-disposition:filtered';
  answerDispositions([
    {
      v: 1, id: 'out-of-page', triggerId, automationId: 'hourly', disposition: 'admitted_ran',
      observedAt: 10_000, runId: 'run-out-of-page', contentLocked: true,
    },
    {
      v: 1, id: 'filtered', triggerId, automationId: 'hourly', disposition: 'filter_rejected',
      observedAt: 9_000, contentLocked: true,
    },
  ]);
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);

  await waitForHomeGovernance(() => expect(screen.findByTestId(linkedId)).not.toBeNull());
  await screen.pressByTestIdAsync(`${filteredId}-toggle`);
  expect(screen.findByTestId(`${filteredId}-open-run`)).toBeNull();
  await screen.pressByTestIdAsync(`${linkedId}-toggle`);
  await screen.pressByTestIdAsync(`${linkedId}-open-run`);
  expect(routerPush).toHaveBeenCalledExactlyOnceWith(
    createWorkflowRunRoute({ kind: 'occurrence', automationId: 'hourly', runId: 'run-out-of-page' }, serverId),
  );
});

it('shows a linked quiet occurrence once and keeps a quiet Run without a disposition', async () => {
  const linkedId = 'session-work-trigger-history:hourly-disposition:quiet';
  const linked = createWorkflowRunSummaryFixture({
    id: 'run-linked', ownerAccountId: 'account-a', state: 'skipped', skippedReason: 'no_work',
    origin: { kind: 'automation', automationId: 'hourly' },
  });
  const legacy = createWorkflowRunSummaryFixture({
    id: 'run-legacy', ownerAccountId: 'account-a', state: 'skipped', skippedReason: 'unchanged',
    origin: { kind: 'automation', automationId: 'hourly' },
  });
  const authoredSummary = 'No deployments need attention';
  const stored = await createWorkflowRunListStorageFixture({
    runs: [linked], definition: createWorkflowDefinitionFixture({
      blocks: [{ kind: 'wait', id: 'check', document: { text: 'Read the check', references: [], attachments: [] } }],
    }),
  });
  const index = createWorkflowInvocationIndexFixture({ runId: linked.id, lifecycle: 'skipped' });
  const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
    mode: 'plain',
    binding: { v: 1, purpose: 'invocation_progress', accountId: linked.ownerAccountId, runId: linked.id,
      recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
      memberOrdinal: index.memberOrdinal, attempt: index.attempt },
    progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', invocationPath: { blockId: '$root', scope: [] },
      attempt: index.attempt, logicalInvocationRecordId: index.id, reason: { code: 'no_work', message: authoredSummary } },
  }));
  home.answer(serverId, route, { select: input => {
    const request = input as Record<string, unknown>;
    if (request.operation === 'get') return { body: runDetailBody(linked, stored) };
    if (request.operation === 'invocations.list') {
      return { body: { invocations: [index], parentRevision: linked.revision,
        keyCensus: stored.keyCensusByRunId[linked.id],
        progressEnvelopesByInvocationId: { [index.id]: contentEnvelope } } };
    }
  }, body: {
    ...stored, runs: [linked, legacy],
    rootProgressByRunId: { [linked.id]: { index, contentEnvelope } },
    triggerDispositions: [{
      v: 1, id: 'quiet', triggerId, automationId: 'hourly', disposition: 'no_matching_event',
      observedAt: 10_000, runId: linked.id, contentLocked: true, reasonCode: 'no_work',
    }],
  } });
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);

  await waitForHomeGovernance(() => expect(screen.findByTestId(linkedId)).not.toBeNull());
  expect(screen.findByTestId('session-work-trigger-history-row:run-linked')).toBeNull();
  expect(screen.findByTestId('workflow-run-row:run-legacy')).not.toBeNull();
  expect(screen.getTextContent()).toContain(authoredSummary);
  expect(screen.getTextContent()).toContain(t('workflows.triggers.row.skippedUnchanged'));
  expect(screen.getTextContent()).toContain(t('workflows.contentUnavailable'));
  await screen.pressByTestIdAsync('session-work-trigger-history:hourly-disposition-filter:skipped');
  expect(screen.findByTestId(linkedId)).not.toBeNull();
  await screen.pressByTestIdAsync(`${linkedId}-toggle`);
  await screen.pressByTestIdAsync(`${linkedId}-open-run`);
  expect(routerPush).toHaveBeenCalledExactlyOnceWith(
    createWorkflowRunRoute({ kind: 'occurrence', automationId: 'hourly', runId: linked.id }, serverId),
  );
  expect(home.requestsFor(route).map(request => request.input)).toEqual([
    expect.objectContaining({ operation: 'list' }),
    expect.objectContaining({ operation: 'get', runId: linked.id }),
    expect.objectContaining({ operation: 'invocations.list', runId: linked.id }),
  ]);
});

it('says on the step that a late answer was skipped because its question was no longer open', async () => {
  const id = 'session-work-trigger-history:hourly-disposition:late';
  const run = createWorkflowRunSummaryFixture({
    id: 'run-late', ownerAccountId: 'account-a', state: 'skipped', skippedReason: 'stale',
    origin: { kind: 'automation', automationId: 'hourly' },
  });
  const stored = await createWorkflowRunListStorageFixture({
    runs: [run], definition: createWorkflowDefinitionFixture({
      blocks: [{ kind: 'wait', id: 'answer', document: { text: 'Answer', references: [], attachments: [] } }],
    }),
  });
  const recorded = 'Session attention request already resolved before automation ran';
  const index = createWorkflowInvocationIndexFixture({ runId: run.id, lifecycle: 'skipped' });
  const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
    mode: 'plain',
    binding: { v: 1, purpose: 'invocation_progress', accountId: run.ownerAccountId, runId: run.id,
      recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
      memberOrdinal: index.memberOrdinal, attempt: index.attempt },
    progress: { kind: 'happier.workflow-progress.v1', blockKind: 'action', invocationPath: { blockId: 'answer', scope: [] },
      attempt: index.attempt, logicalInvocationRecordId: index.id, reason: { code: 'stale', message: recorded },
      execution: { kind: 'action', actionId: 'session.user_action.answer', localInputId: 'answer-input', actionRequestId: 'answer-request', input: {} } },
  }));
  home.answer(serverId, route, { select: input => {
    const request = input as Record<string, unknown>;
    if (request.operation === 'get') return { body: runDetailBody(run, stored) };
    if (request.operation === 'invocations.list') {
      return { body: { invocations: [index], parentRevision: run.revision,
        keyCensus: stored.keyCensusByRunId[run.id],
        progressEnvelopesByInvocationId: { [index.id]: contentEnvelope } } };
    }
  }, body: {
    ...stored, runs: [run],
    triggerDispositions: [{
      v: 1, id: 'late', triggerId, automationId: 'hourly', disposition: 'no_matching_event',
      observedAt: 10_000, runId: run.id, contentLocked: true, reasonCode: 'stale',
    }],
  } });
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  await waitForHomeGovernance(() => expect(screen.findByTestId(id)).not.toBeNull());
  await screen.pressByTestIdAsync(`${id}-toggle`);
  await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('workflows.recovery.answerCameTooLate')));
  expect(screen.getTextContent()).not.toContain(recorded);
});

it('says that a step failed in a Run that found nothing to do', async () => {
  const run = createWorkflowRunSummaryFixture({ id: 'run-failed-step', ownerAccountId: 'account-a', state: 'skipped',
    skippedReason: 'no_work', hasFailedSteps: true, origin: { kind: 'automation', automationId: 'hourly' } });
  answerDispositions([{ v: 1, id: 'failed-step', triggerId, automationId: 'hourly', disposition: 'no_matching_event',
    observedAt: 10_000, runId: run.id, contentLocked: true, reasonCode: 'no_work' }], [run]);
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('workflows.runState.completed_with_failures')));
  expect(screen.getTextContent()).not.toContain(t('workflows.triggers.row.skippedNothingToDo'));
});

it.each([390, 1200])('says at width %s that a step failed in a Run that finished, without another read', async width => {
  const origin = { kind: 'automation' as const, automationId: 'hourly' };
  const mixed = createWorkflowRunSummaryFixture({ id: 'run-mixed', ownerAccountId: 'account-a', state: 'succeeded', hasFailedSteps: true, origin });
  const plain = createWorkflowRunSummaryFixture({ id: 'run-plain', ownerAccountId: 'account-a', state: 'succeeded', origin });
  // The third Run is outside the page that was read: nothing is known about its steps.
  answerDispositions(['mixed', 'plain', 'unavailable'].map((id, index) => ({
    v: 1, id, triggerId, automationId: 'hourly', disposition: 'admitted_ran',
    observedAt: 10_000 - index, runId: `run-${id}`, contentLocked: true,
  })), [mixed, plain]);
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  const texts = (testID: string) => screen.findByTestId(testID)!
    .findAll(node => typeof node.type === 'string' && typeof node.props.children === 'string')
    .map(node => node.props.children as string);
  const row = (id: string) => `session-work-trigger-history:hourly-disposition:${id}`;
  await waitForHomeGovernance(() => expect(screen.findByTestId(row('mixed'))).not.toBeNull());
  await act(async () => screen.findHostByTestId('session-work-trigger-history:hourly')!.props.onLayout({
    nativeEvent: { layout: { x: 0, y: 0, width, height: 600 } } }));

  const failedSteps = t('workflows.runState.completed_with_failures');
  const ran = t('workflows.triggers.activity.history.admittedRan');
  expect(texts(row('mixed')).filter(text => text === failedSteps)).toHaveLength(1);
  expect(texts(row('mixed'))).not.toContain(ran);
  for (const id of ['plain', 'unavailable']) {
    expect(texts(row(id))).toContain(ran);
    expect(texts(row(id))).not.toContain(failedSteps);
  }
  expect(home.requestsFor(route).map(request => request.input)).toEqual([expect.objectContaining({ operation: 'list' })]);

  // The event was admitted and its Run finished: it stays among the ones that ran, and the chain names the effect.
  await screen.pressByTestIdAsync('session-work-trigger-history:hourly-disposition-filter:ran');
  await screen.pressByTestIdAsync(`${row('mixed')}-toggle`);
  const chain = texts(`${row('mixed')}-chain`);
  expect(chain).toContain(t('workflows.triggers.activity.history.admitted'));
  expect(chain).toContain(failedSteps);
  expect(chain).not.toContain(t('workflows.triggers.activity.history.ran'));
});

it('presents quiet Run dispositions even when private event content is locked', async () => {
  const reasons = ['unchanged', 'stale', 'abstain'] as const;
  answerDispositions(reasons.map(reason => ({
    v: 1, id: reason, triggerId, automationId: 'hourly', disposition: 'no_matching_event',
    observedAt: 10_000, runId: `run-${reason}`, contentLocked: true, reasonCode: reason,
  })));
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  await waitForHomeGovernance(() => {
    expect(screen.getTextContent()).toContain('Unchanged since last run');
    expect(screen.getTextContent()).toContain('No longer waiting for an answer');
    expect(screen.getTextContent()).toContain('Abstained · left open for you');
    expect(screen.getTextContent()).not.toContain(t('workflows.triggers.activity.history.noMatch'));
  });
  const row = 'session-work-trigger-history:hourly-disposition:stale';
  await screen.pressByTestIdAsync(`${row}-toggle`);
  expect(screen.findByTestId(`${row}-chain`)?.findAll(
    node => typeof node.type === 'string' && node.props.children === t('workflows.triggers.activity.history.admitted'),
  ).length).toBeGreaterThan(0);
});

it('shows a stopped matched Run in History and opens the linked Run', async () => {
  const run = createWorkflowRunSummaryFixture({ id: 'run-stopped', ownerAccountId: 'account-a', state: 'cancelled',
    origin: { kind: 'automation', automationId: 'hourly' } });
  answerDispositions([{
    v: 1, id: 'stopped', triggerId, automationId: 'hourly', disposition: 'cancelled',
    observedAt: 10_000, runId: run.id, contentLocked: true, reasonCode: 'cancelled',
  }], [run]);
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);

  const row = 'session-work-trigger-history:hourly-disposition:stopped';
  const cancelledLabel = t('workflows.runState.cancelled');
  await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(cancelledLabel));
  await screen.pressByTestIdAsync(`${row}-toggle`);
  expect(screen.findByTestId(`${row}-chain`)?.findAll(
    node => typeof node.type === 'string' && node.props.children === cancelledLabel,
  ).length).toBeGreaterThan(0);
  await screen.pressByTestIdAsync(`${row}-open-run`);
  expect(routerPush).toHaveBeenCalledExactlyOnceWith(
    createWorkflowRunRoute({ kind: 'occurrence', automationId: 'hourly', runId: run.id }, serverId),
  );

  expect(screen.findByTestId('session-work-trigger-history:hourly-disposition-filter:failed')).toBeNull();
});

it('explains a typed Run failure while keeping the observed Event private', async () => {
  const run = createWorkflowRunSummaryFixture({ id: 'run-invalid-template', ownerAccountId: 'account-a',
    state: 'failed', origin: { kind: 'automation', automationId: 'hourly' } });
  answerDispositions([{
    v: 1, id: 'invalid-template', triggerId, automationId: 'hourly',
    disposition: 'failed', observedAt: 10_000, runId: run.id,
    reasonCode: 'invalid_template', contentLocked: true, payloadExcerpt: 'private event body',
  }], [run]);
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);

  await waitForHomeGovernance(() => {
    expect(screen.getTextContent()).toContain(t('automations.detail.runDetail.invalidTemplate'));
    expect(screen.getTextContent()).not.toContain(t('workflows.contentUnavailable'));
  });
  expect(screen.getTextContent()).not.toContain('private event body');
});

it('offers Edit step and Retry for the exact failed occurrence in History', async () => {
  const run = createWorkflowRunSummaryFixture({ id: 'run-edit-failed', ownerAccountId: 'account-a', state: 'failed',
    sourceArtifactId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', origin: { kind: 'automation', automationId: 'hourly' } });
  answerDispositions([{
    v: 1, id: 'edit-failed', triggerId, automationId: 'hourly', disposition: 'failed',
    observedAt: 10_000, runId: run.id, contentLocked: true,
  }], [run]);
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);

  const row = 'session-work-trigger-history:hourly-disposition:edit-failed';
  const editStep = `${row}-edit-step`;
  await waitForHomeGovernance(() => {
    expect(screen.findByTestId(editStep)).not.toBeNull();
    expect(screen.findByTestId(`${row}-retry`)).not.toBeNull();
  });
  await screen.pressByTestIdAsync(editStep);
  expect(routerPush).toHaveBeenCalledExactlyOnceWith(
    `/workflows/runs/${run.id}?target=occurrence&automationId=hourly&serverId=${encodeURIComponent(serverId)}&editFailedStep=1`,
  );
  expect(home.requestsFor(route).map(request => request.input)).toEqual([expect.objectContaining({ operation: 'list' }),
    expect.objectContaining({ operation: 'get', runId: run.id }),
    expect.objectContaining({ operation: 'invocations.list', runId: run.id })]);
});

it('keeps Open Run and hides Retry from a History reader without Run edit access', async () => {
  const run = createWorkflowRunSummaryFixture({ id: 'team-failed-run', ownerAccountId: 'account-b',
    state: 'failed', sourceArtifactId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    origin: { kind: 'automation', automationId: 'hourly' } });
  answerDispositions([{
    v: 1, id: 'team-failed', triggerId, automationId: 'hourly', disposition: 'failed',
    observedAt: 10_000, runId: run.id, contentLocked: true,
  }], [run], 'view');
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);

  const row = 'session-work-trigger-history:hourly-disposition:team-failed';
  await waitForHomeGovernance(() => {
    const key = workflowRunStoreKey(run.id, { serverId, accountId: 'account-a' });
    expect(storage.getState().workflowRunDetailsById[key]?.callerAccess.canEdit).toBe(false);
    expect(screen.findByTestId(`${row}-open-run`)).not.toBeNull();
    expect(screen.findByTestId(`${row}-retry`)).toBeNull();
    expect(screen.findByTestId(`${row}-edit-step`)).toBeNull();
  });
});

it.each([undefined, 2])('opens repeat review from History for a Run with definition revision %s', async definitionRevision => {
  const run = createWorkflowRunSummaryFixture({ id: 'failed-run', ownerAccountId: 'account-a', state: 'failed',
    origin: { kind: 'automation', automationId: 'hourly' } });
  answerDispositions([{
    v: 1, id: 'failed-retry', triggerId, automationId: 'hourly', disposition: 'failed',
    observedAt: 10_000, runId: run.id, contentLocked: true,
  }], [run], 'owner', definitionRevision);
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);

  const row = 'session-work-trigger-history:hourly-disposition:failed-retry';
  await waitForHomeGovernance(() => expect(screen.findByTestId(`${row}-retry`)).not.toBeNull());
  await screen.pressByTestIdAsync(`${row}-retry`);
  expect(routerPush).toHaveBeenLastCalledWith(`/workflows/runs/${run.id}?serverId=${encodeURIComponent(serverId)}&runAgain=1`);
  expect(home.requestsFor(route).map(request => request.input)).toEqual([expect.objectContaining({ operation: 'list' }),
    expect.objectContaining({ operation: 'get', runId: run.id }),
    expect.objectContaining({ operation: 'invocations.list', runId: run.id }),
    // Only a Run whose steps were changed while it ran has those changes to read.
    ...(definitionRevision === undefined ? [] : [expect.objectContaining({ operation: 'run-revisions.read', runId: run.id,
      selector: { afterRevision: 0, throughRevision: definitionRevision } })])]);
});

it('keeps the dated offline-files explanation in trigger History after an ordinary refresh', async () => {
  const entry: AutomationTriggerDispositionEntryV1 = { v: 1, id: 'offline-gap', automationId: 'hourly', triggerId,
    disposition: 'source_unavailable', reasonCode: 'observation_gap', observedAt: Date.now() - 2 * 24 * 60 * 60 * 1000, contentLocked: false };
  answerDispositions([entry]);
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  const sentence = "Files that arrived while this folder wasn't being watched didn't start this Workflow";
  await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(sentence));
  expect(screen.getTextContent()).toContain(formatMoment(entry.observedAt, Date.now()));
  answerDispositions([entry]);
  await act(async () => { publishHomeAccountChange(serverId, [buildAutomationTriggerDispositionChangeEntityIdV1(triggerId)], { changeKinds: ['automation'] }); });
  await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(sentence));
});

it('distinguishes locked, absent and readable generic Event content in expanded History', async () => {
  const { buildAutomationPluginEventOccurrenceEvidenceV1 } = await import('@happier-dev/protocol/automations/automationOccurrenceV1');
  const { AutomationRunCauseSchema, AutomationV3RunDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
  const { createAutomationRunFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
  const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
  const { GITHUB_EVENT_SETUP_ACTIONS_V1, GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 } =
    await import('@happier-dev/protocol/automations/automationEventSetupResultV1');
  const samples = ['locked', 'absent', 'readable', 'denied'] as const;
  const detailRoute = (kind: typeof samples[number]) => `/v3/automations/hourly/runs/event-${kind}`;
  const runs = samples.map((kind, index) => {
    const runId = `event-${kind}`;
    const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({
      eventRef: { pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, localId: GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 },
      sourceSelectorId: '11111111-1111-4111-8111-111111111111', occurredAt: 1_000 + index,
      occurrenceId: runId, payload: { repository: { nameWithOwner: 'team/private-repo' }, ref: 'refs/heads/main' },
    });
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent', triggerRevision: 1, triggerId,
      occurredAt: evidence.occurredAt, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
      evidence: { eventRef: evidence.eventRef, sourceSelectorId: evidence.sourceSelectorId } });
    if (kind === 'denied') {
      home.answer(serverId, detailRoute(kind), { status: 404, body: { error: 'run_not_found' } });
    } else home.answer(serverId, detailRoute(kind), { body: AutomationV3RunDetailSchema.parse({
      ...createAutomationRunFixture({ id: runId, automationId: 'hourly', cause, triggerId, state: 'succeeded' }),
      triggerEvidenceEnvelope: kind === 'absent' ? null : JSON.stringify(kind === 'locked'
        ? { t: 'encrypted', c: 'sealed-elsewhere' } : { t: 'plain', v: evidence }),
      executionInputEnvelope: null, resultEnvelope: null, errorDetailEnvelope: null, legacySummaryCiphertext: null,
      executionNativeRunId: null, executionNativeCallId: null, executionNativeSidechainId: null, events: [],
    }) });
    return createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: 'account-a', state: 'succeeded',
      origin: { kind: 'automation', automationId: 'hourly', cause } });
  });
  answerDispositions(samples.map((kind, index) => ({ v: 1, id: kind, triggerId, automationId: 'hourly',
    disposition: 'admitted_ran', observedAt: 10_000 - index, runId: `event-${kind}`, contentLocked: true })), runs);
  const target = getActiveServerSnapshot();
  const credentials = await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId });
  if (!credentials) throw new Error('Expected credentials for the Event Home');
  const connection = await restoreServerAccountForTest({ serverUrl: target.serverUrl, accountId: 'account-a', credentials, request: home.request });
  onTestFinished(() => connection.dispose());

  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  const row = (kind: typeof samples[number]) => `session-work-trigger-history:hourly-disposition:${kind}`;
  await waitForHomeGovernance(() => expect(screen.findByTestId(`${row('locked')}-toggle`)).not.toBeNull());
  expect(samples.flatMap(kind => automationRunDetailReads(detailRoute(kind)))).toEqual([]);
  for (const kind of samples) await screen.pressByTestIdAsync(`${row(kind)}-toggle`);
  await waitForHomeGovernance(() => {
    for (const kind of samples) expect(automationRunDetailReads(detailRoute(kind))).toMatchObject([{ serverId }]);
    const locksIn = (kind: typeof samples[number]) => screen.findByTestId(row(kind))?.findAll(
      node => typeof node.type === 'string' && node.props.children === t('workflows.events.contentLocked'));
    expect(locksIn('locked')?.length).toBeGreaterThan(0);
    expect(locksIn('absent')).toHaveLength(0);
    expect(locksIn('readable')).toHaveLength(0);
    expect(locksIn('denied')).toHaveLength(0);
    const privateFacts = (kind: typeof samples[number]) => screen.findByTestId(row(kind))?.findAll(
      node => typeof node.type === 'string' && Array.isArray(node.props.children) && node.props.children.includes('team/private-repo'));
    expect(privateFacts('readable')?.length).toBeGreaterThan(0);
    expect(privateFacts('locked')).toHaveLength(0);
    expect(privateFacts('absent')).toHaveLength(0);
    expect(privateFacts('denied')).toHaveLength(0);
  });
});

it.each([true, false])('adds an admitted event to open History without a summary hint (materialized: %s)', async materialized => {
  const { buildAutomationPluginEventOccurrenceEvidenceV1 } = await import('@happier-dev/protocol/automations/automationOccurrenceV1');
  const { AutomationRunCauseSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
  const { FOLDER_FILE_ARRIVED_EVENT_REF_V1 } = await import('@happier-dev/protocol/plugins/events/machineServiceObservationV1');
  const { refreshWorkflowRunsByIds } = await import('@/sync/engine/workflows/refreshWorkflowRun');
  const makeArrival = (id: string, savedTriggerId: typeof triggerId, observedAt: number) => {
    const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({ eventRef: FOLDER_FILE_ARRIVED_EVENT_REF_V1,
      sourceSelectorId: '11111111-1111-4111-8111-111111111111', occurredAt: observedAt, occurrenceId: id,
      payload: { relativePath: `${id}.pdf`, sizeBytes: 42 } });
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent', triggerRevision: 1,
      triggerId: savedTriggerId, occurredAt: evidence.occurredAt,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: savedTriggerId, evidence }),
      evidence: { eventRef: evidence.eventRef, sourceSelectorId: evidence.sourceSelectorId } });
    const run = createWorkflowRunSummaryFixture({ id: `run-${id}`, ownerAccountId: 'account-a', state: 'succeeded',
      origin: { kind: 'automation', automationId: 'hourly', cause } });
    const disposition: AutomationTriggerDispositionEntryV1 = { v: 1, id, triggerId: savedTriggerId, automationId: 'hourly',
      disposition: 'admitted_ran', observedAt, runId: run.id, contentLocked: true };
    return { run, disposition };
  };
  const first = makeArrival('first', triggerId, 1_000);
  const next = makeArrival('next', triggerId, 2_000);
  const unrelated = makeArrival('unrelated', AutomationTriggerIdSchema.parse('other-trigger'), 3_000);
  let arrivals = [first];
  const readListRequest = (input: unknown) => {
    const direct = input as { request?: unknown };
    return (direct.request ?? direct) as { triggerId?: string; runIds?: string[]; includeTriggerDispositions?: boolean };
  };
  home.answer(serverId, route, { select: input => {
    const request = readListRequest(input);
    const matching = arrivals.filter(({ run, disposition }) => (!request.triggerId || request.triggerId === disposition.triggerId)
      && (!request.runIds || request.runIds.includes(run.id)));
    return { body: { runs: matching.map(({ run }) => run), acceptedEnvelopesByRunId: {}, keyCensusByRunId: {},
      ...(request.includeTriggerDispositions ? { triggerDispositions: matching.map(({ disposition }) => disposition) } : {}) } };
  } });
  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  const row = (id: string) => screen.findByTestId(`session-work-trigger-history:hourly-disposition:${id}`);
  await waitForHomeGovernance(() => expect(row('first')).not.toBeNull());
  expect(row('next')).toBeNull();
  arrivals = [unrelated, next, first];
  const wake = async (id: string) => {
    if (materialized) {
      await act(async () => refreshWorkflowRunsByIds([id]));
      expect(storage.getState().workflowRunsById[workflowRunStoreKey(id, { serverId, accountId: 'account-a' })]?.summary?.state)
        .toBe('succeeded');
    }
    await act(async () => publishHomeAccountChange(serverId, [`workflow-run:${id}`],
      materialized ? { workflowRunsMaterialized: true } : {}));
  };
  const triggerReads = () => home.requestsFor(route).filter(({ input }) => readListRequest(input).triggerId === triggerId);
  const beforeNext = triggerReads().length;
  await wake(next.run.id);
  await waitForHomeGovernance(() => expect(row('next')).not.toBeNull());
  expect(row('first')).not.toBeNull();
  expect(triggerReads()).toHaveLength(beforeNext + (materialized ? 1 : 2));
  const beforeUnrelated = triggerReads().length;
  await wake(unrelated.run.id);
  expect(row('unrelated')).toBeNull();
  expect(triggerReads()).toHaveLength(beforeUnrelated + (materialized ? 0 : 1));
});

it('previews the Workflow edited while the retained event read is pending', async () => {
  const { buildAutomationPluginEventOccurrenceEvidenceV1 } = await import('@happier-dev/protocol/automations/automationOccurrenceV1');
  const { AutomationRunCauseSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
  const { FOLDER_FILE_ARRIVED_EVENT_REF_V1: eventRef } = await import('@happier-dev/protocol/plugins/events/machineServiceObservationV1');
  const { createAutomationRunFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
  const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
  const { TriggerEventDiagnostic } = await import('./TriggerEventDiagnostic');
  const automationId = 'hourly';
  const runId = 'run-diagnostic';
  const sourceInstanceId = '11111111-1111-4111-8111-111111111111';
  const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({ eventRef, sourceSelectorId: sourceInstanceId,
    occurredAt: 1_000, occurrenceId: 'invoice', payload: { relativePath: 'invoice.pdf', sizeBytes: 42 } });
  const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId, evidence });
  const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent', triggerRevision: 1, triggerId,
    occurredAt: evidence.occurredAt, occurrenceKey, evidence: { eventRef, sourceSelectorId: evidence.sourceSelectorId } });
  const requestStarted = createDeferred<void>();
  const releaseRequest = createDeferred<void>();
  onTestFinished(() => releaseRequest.resolve());
  home.answer(serverId, `/v3/automations/${automationId}/runs/${runId}`, {
    select: async () => {
      requestStarted.resolve();
      await releaseRequest.promise;
      return { body: { ...createAutomationRunFixture({ id: runId, automationId, cause, triggerId, state: 'succeeded' }),
        triggerEvidenceEnvelope: JSON.stringify({ t: 'plain', v: evidence }),
        executionInputEnvelope: null, resultEnvelope: null, errorDetailEnvelope: null, legacySummaryCiphertext: null,
        executionNativeRunId: null, executionNativeCallId: null, executionNativeSidechainId: null, events: [] } };
    },
  });
  const target = getActiveServerSnapshot();
  const credentials = await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId });
  if (!credentials) throw new Error('Expected credentials for the retained event Home');
  const connection = await restoreServerAccountForTest({ serverUrl: target.serverUrl, accountId: 'account-a',
    credentials, request: home.request });
  onTestFinished(() => connection.dispose());

  const workflow = (name: string) => createWorkflowDefinitionFixture({ blocks: [
    { kind: 'wait', id: 'check', name, document: { text: 'Confirm the result', references: [], attachments: [] } },
  ] });
  let definition = workflow('Confirm old invoice');
  const source = { eventRef, sourceInstanceId, sourceContractVersion: 1 };
  const screen = await renderScreen(<TriggerEventDiagnostic testID="retained-preview" kind="retained" serverId={serverId}
    retainedEvent={{ ...source, automationId, runId, occurrenceKey }}
    trigger={{ ...source, filter: null, maximumObservationAgeMs: null }} readPreviewDefinition={() => definition} />);
  const press = screen.pressByTestIdAsync('retained-preview');
  await requestStarted.promise;
  definition = workflow('Confirm edited invoice');
  releaseRequest.resolve();
  await press;

  const preview = screen.getTextContent().toLowerCase();
  expect(preview).toContain('invoice.pdf');
  expect(preview).toContain('confirm edited invoice');
  expect(preview).not.toContain('confirm old invoice');
});

it('says which file each arrival brought and opens it once across refreshes', async () => {
  const { buildAutomationPluginEventOccurrenceEvidenceV1 } = await import('@happier-dev/protocol/automations/automationOccurrenceV1');
  const { AutomationRunCauseSchema, AutomationV3RunDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
  const { FOLDER_FILE_ARRIVED_EVENT_REF_V1 } = await import('@happier-dev/protocol/plugins/events/machineServiceObservationV1');
  const { createAutomationRunFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
  const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
  const files = [{ runId: 'run-a', relativePath: 'invoice-0415.pdf' }, { runId: 'run-b', relativePath: 'brochure-spring.pdf' },
    { runId: 'run-c', relativePath: 'sealed.pdf', locked: true }];
  const detailRoute = (runId: string) => `/v3/automations/hourly/runs/${runId}`;
  const runs = files.map(({ runId, relativePath, locked }, index) => {
    const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({ eventRef: FOLDER_FILE_ARRIVED_EVENT_REF_V1,
      sourceSelectorId: '11111111-1111-4111-8111-111111111111', occurredAt: 1_000 + index, occurrenceId: runId,
      payload: { relativePath, sizeBytes: 42 } });
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent', triggerRevision: 1, triggerId,
      occurredAt: evidence.occurredAt, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
      evidence: { eventRef: evidence.eventRef, sourceSelectorId: evidence.sourceSelectorId } });
    home.answer(serverId, detailRoute(runId), { body: AutomationV3RunDetailSchema.parse({
      ...createAutomationRunFixture({ id: runId, automationId: 'hourly', cause, triggerId, state: 'succeeded' }),
      triggerEvidenceEnvelope: JSON.stringify(locked ? { t: 'encrypted', c: 'sealed-elsewhere' } : { t: 'plain', v: evidence }),
      executionInputEnvelope: null, resultEnvelope: null, errorDetailEnvelope: null, legacySummaryCiphertext: null,
      executionNativeRunId: null, executionNativeCallId: null, executionNativeSidechainId: null, events: [] }) });
    return createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: 'account-a', state: 'succeeded',
      origin: { kind: 'automation', automationId: 'hourly', cause } });
  });
  answerDispositions(files.map(({ runId }, index) => ({ v: 1, id: `arrival-${runId}`, triggerId, automationId: 'hourly',
    disposition: 'admitted_ran', observedAt: 10_000 - index, runId, contentLocked: true })), runs);
  const target = getActiveServerSnapshot();
  const credentials = await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId });
  if (!credentials) throw new Error('Expected credentials for the watched folder Home');
  const connection = await restoreServerAccountForTest({ serverUrl: target.serverUrl, accountId: 'account-a', credentials, request: home.request });
  onTestFinished(() => connection.dispose());

  const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="hourly" triggerId={triggerId} />);
  await waitForHomeGovernance(() => {
    for (const { runId } of files) {
      expect(screen.findByTestId(`session-work-trigger-history:hourly-disposition:arrival-${runId}-toggle`)).toBeTruthy();
    }
  });
  await flushHookEffects({ cycles: 4 });
  for (const { runId } of files) expect(automationRunDetailReads(detailRoute(runId))).toHaveLength(0);
  for (const { runId } of files) {
    await act(async () => screen.findByTestId(`session-work-trigger-history:hourly-disposition:arrival-${runId}-toggle`)!.props.onPress());
  }
  await waitForHomeGovernance(() => {
    expect(screen.getTextContent()).toContain('invoice-0415.pdf');
    expect(screen.getTextContent()).toContain('brochure-spring.pdf');
    expect(screen.getTextContent()).toContain(t('workflows.events.contentLocked'));
  });
  expect(screen.getTextContent()).not.toContain('sealed.pdf');
  await act(async () => { publishHomeAccountChange(serverId, [buildAutomationTriggerDispositionChangeEntityIdV1(triggerId)], { changeKinds: ['automation'] }); });
  await flushHookEffects({ cycles: 4 });
  for (const { runId } of files) expect(automationRunDetailReads(detailRoute(runId))).toMatchObject([{ serverId }]);
});
