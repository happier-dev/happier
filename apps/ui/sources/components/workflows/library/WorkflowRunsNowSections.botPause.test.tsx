import * as React from 'react';
import { act } from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { BotSetInputSchema } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { WorkflowRunListRequestV1Schema, WorkflowRunListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerListRequestV1Schema, WorkflowTriggerListResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { INTERNAL_TASK_SOURCE_V1 } from '@happier-dev/triage-protocol/v1';
import { PluginContributesV2Schema } from '@happier-dev/protocol/plugins/contributions/v2';

import { AppShellPluginUiProjectionValueProvider } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { createPluginReactNativeBundleCache } from '@/components/plugins/reactNative/bundleCache';
import { getInstalledPluginUiClientExecutableComposition } from '@/components/plugins/reactNative/clientExecutableContributions';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createExternalWorkItemsPluginFixture } from '@/dev/testkit/fixtures/workItemsPlugin';
import { confirmBotPauseBatch, type BotPauseGroup } from '@/components/sessions/work/useBotPause';
import { ModalProvider } from '@/modal/ModalProvider';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { listWorkflowRuns } from '@/sync/domains/workflows/workflowRunListActions';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import {
  createPlainSessionByIdResponseFixture,
  createSessionFixture,
  createSessionListRenderableSessionFixture,
  createSessionOwnerViewerFixture,
} from '@/dev/testkit/fixtures/sessionFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import {
  installDisconnectedServerSocketBoundary,
  restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { encodeV2SessionListCursorV1 } from '@happier-dev/protocol/sessions/control/contract';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storageStore';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { t } from '@/text';

import { projectWorkflowRunsBotPause } from './workflowRunsBotPause';
import type { WorkflowRunsNow } from './workflowRunsNow';
import { WorkflowRunsNowSections } from './WorkflowRunsNowSections';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
      pathname: '/workflows/runs',
    }).module,
);

vi.mock('socket.io-client', async (importOriginal) =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal),
);
installDisconnectedServerSocketBoundary(socket => {
  socket.connect = vi.fn(() => {
    socket.connected = true;
    for (const listener of socket.listeners('connect')) listener();
    return socket;
  });
});

beforeAll(loadSyncSingletonForTests);

vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());

const run = createWorkflowRunSummaryFixture({ id: 'ongoing-run', ownerAccountId: 'account-runs' });

/** The Action front door is the transport boundary: each request must be one the Protocol owner admits. */
const sent = vi.hoisted(
  () =>
    [] as Array<
      Readonly<{ actionId: string; input: unknown; serverId: unknown }>
    >,
);
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>()),
  createFrontDoorActionExecute:
    () =>
    async (
      actionId: string,
      input: unknown,
      options: { serverId?: unknown },
    ) => {
      sent.push({ actionId, input, serverId: options.serverId });
      if (actionId === 'workflow.trigger.list') {
        const { lifetimeSession } = WorkflowTriggerListRequestV1Schema.parse(input);
        const sessionId = lifetimeSession?.sessionId;
        if (sessionId !== 'older' && sessionId !== 'recent') return { ok: true, result: { sets: [] } };
        return { ok: true, result: WorkflowTriggerListResultV1Schema.parse({ sets: [{
          automationId: `${sessionId}-schedule`, scopeSessionId: sessionId, revision: 1, enabled: true, health: 'available',
          name: sessionId === 'older' ? 'Weekly report' : 'Morning review',
          triggers: [{
            id: `${sessionId}-trigger`, revision: 1, createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: null,
            kind: 'schedule', enabled: true, schedule: { kind: 'cron', scheduleExpr: sessionId === 'older' ? '0 9 * * 1' : '0 8 * * *',
              everyMs: null, timezone: 'Europe/Berlin' }, nextRunAt: 1_800_000_000_000,
          }],
        }] }) };
      }
      if (actionId === 'workflow.run.list') {
        const { workSessionId } = WorkflowRunListRequestV1Schema.parse(input);
        return { ok: true, result: WorkflowRunListResultV1Schema.parse(workSessionId === 'recent'
          ? { runs: [run], metadataByRunId: { [run.id]: { kind: 'available', value: { title: 'Review in progress' } } } }
          : { runs: [], metadataByRunId: {} }) };
      }
      if (actionId !== 'session.bot.set') throw new Error(`Unexpected Action: ${actionId}`);
      const parsed = BotSetInputSchema.parse(input);
      return { ok: true, bot: parsed.bot };
    },
}));

afterEach(async () => {
  sent.length = 0;
  await standardCleanup();
});

const SERVER = 'home-runs';
const writes = () => sent.filter(item => item.actionId === 'session.bot.set');
const NOW: WorkflowRunsNow = {
  needsYou: [],
  machines: [{ machineId: 'machine-1', working: 1, parked: 0 }],
  workingCount: 1,
  counted: { kind: 'all' },
};

function bot(
  id: string,
  extra: Parameters<typeof createSessionListRenderableSessionFixture>[0] = {},
) {
  return createSessionListRenderableSessionFixture({
    id,
    serverId: SERVER,
    metadata: { path: '/repo', bot: { kind: 'bot' } },
    ...extra,
  });
}

it('prefers the latest shared pause among own roster Bots, then falls back to the last single pause', () => {
  const rows = {
    mine: bot('mine'),
    oldFirst: bot('oldFirst', { botPausedAt: 3 }),
    oldSecond: bot('oldSecond', { botPausedAt: 3 }),
    latestFirst: bot('latestFirst', { botPausedAt: 5 }),
    latestSecond: bot('latestSecond', { botPausedAt: 5 }),
    single: bot('single', { botPausedAt: 7 }),
    shared: bot('shared', { botPausedAt: 7, accessLevel: 'edit' }),
    outside: bot('outside', { botPausedAt: 7 }),
  };
  const addresses = ['mine', 'latestFirst', 'oldSecond', 'single', 'oldFirst', 'shared', 'latestSecond']
    .map(sessionId => ({ sessionId }));
  const first = projectWorkflowRunsBotPause(rows, addresses);
  expect(first).toEqual({ ownCount: 6, pauseIds: ['mine'], resumeIds: ['latestFirst', 'latestSecond'] });
  expect(projectWorkflowRunsBotPause({ ...rows, mine: bot('mine', { seq: 9 }) }, addresses, first)).toBe(first);
  expect(projectWorkflowRunsBotPause(rows, ['mine', 'single', 'oldFirst', 'shared'].map(sessionId => ({ sessionId }))))
    .toEqual({ ownCount: 3, pauseIds: ['mine'], resumeIds: ['single'] });
});

const LIST_FEATURES = createRootLayoutFeaturesResponse({
  features: { sessions: { enabled: true, filteredListing: { enabled: true } } },
});
const OLDER_BOTS_CURSOR = encodeV2SessionListCursorV1('older-bots');

async function openPagedBotsHome(readOlderPage = () => true) {
  const accountId = 'account-runs';
  const recent = createSessionFixture({
    id: 'recent',
    active: true,
    metadata: { path: '/repo', name: 'Recent Bot', host: 'dev', bot: { kind: 'bot' } },
  });
  const older = createSessionFixture({
    id: 'older',
    active: false,
    metadata: { path: '/repo', name: 'Older Bot', host: 'dev', bot: { kind: 'bot' } },
  });
  const prior = createSessionFixture({
    id: 'prior',
    active: false,
    metadata: { path: '/repo', host: 'dev', bot: { kind: 'bot' } },
  });
  const queryCursors: Array<string | null> = [];
  const pausedAt = new Map<string, number | null>([['prior', 5]]);
  const connection = await restoreServerAccountForTest({
    serverUrl: 'https://runs-bots.example.test',
    serverIdentityId: 'srv_runs-bots',
    accountId,
    request: async (url, init) => {
      const path = new URL(String(url)).pathname;
      switch (path) {
        case '/health': return Response.json({ status: 'ok' });
        case '/v1/features': return Response.json(LIST_FEATURES);
        case '/v1/account/profile': return Response.json({ id: accountId });
        case '/v1/account/encryption': return Response.json({ mode: 'plain', updatedAt: 1 });
        case '/v1/account/encryption/currentness':
          return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        case '/v2/account/settings': return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
        case '/v2/cursor': return Response.json({ cursor: 0, changesFloor: 0 });
        case '/v2/sessions/query': {
          const cursor: string | null = JSON.parse(String(init?.body)).cursor ?? null;
          queryCursors.push(cursor);
          const lastPage = cursor === OLDER_BOTS_CURSOR;
          if (lastPage && !readOlderPage()) return Response.json({}, { status: 503 });
          return Response.json({
            sessions: (lastPage ? [older, prior] : [recent]).map(session => ({
              ...createPlainSessionByIdResponseFixture(session).session,
              botPausedAt: pausedAt.get(session.id) ?? null,
              meaningfulActivityAt: session.activeAt,
              viewer: createSessionOwnerViewerFixture(session),
            })),
            nextCursor: lastPage ? null : OLDER_BOTS_CURSOR,
            hasNext: !lastPage,
            attentionNextCursor: null,
            attentionHasNext: false,
          });
        }
        case '/v2/sessions':
        case '/v2/sessions/active':
          return Response.json({
            sessions: [createPlainSessionByIdResponseFixture(recent).session],
            nextCursor: null,
            hasNext: false,
          });
        case '/v2/sessions/read-batch': return null;
        default: return new Response('{}', { status: 404 });
      }
    },
  });
  const serverId = resolveServerProfileScopeIdForIdentifier(connection.serverId);
  primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: LIST_FEATURES } });
  const lifetime = captureActiveServerAccountScopeLifetime();
  if (!lifetime) throw new Error('Expected the Runs Account');
  return { connection, queryCursors, serverId, lifetime, pausedAt };
}

async function prepareHeldTask(serverId: string, lifetime: NonNullable<ReturnType<typeof captureActiveServerAccountScopeLifetime>>) {
  const { pluginId } = INTERNAL_TASK_SOURCE_V1;
  const taskId = 'held-job';
  const address = { ownerAccountId: lifetime.scope.accountId, taskId };
  const hold = { at: 1, by: { kind: 'person' as const, accountId: address.ownerAccountId } };
  const fixture = createExternalWorkItemsPluginFixture({
    [taskId]: { title: 'Held separately', category: null, linkedSessions: [{ serverId, sessionId: 'older' }],
      task: { address, state: 'unstarted', savedTaskHandover: { leadSessionId: 'older', expectedVersion: 1 },
        hold, readiness: { ready: false, reason: 'on_hold', taskId, hold } },
    },
  });
  const contributes = PluginContributesV2Schema.parse(fixture.plugin.manifest.contributes);
  const target = { ...fixture.client, platform: 'web' as const };
  const cache = createPluginReactNativeBundleCache();
  const identity = { pluginId, contributionId: 'work-items', platform: target.platform, artifactId: target.artifactId,
    artifactDigest: `sha256:${'a'.repeat(64)}` as const };
  cache.putInstalledArtifact({ identity, format: 'plainJs', bytes: new Uint8Array([0]) });
  const executionOrigin = { serverIdentityId: 'srv_runs-bots',
    materializationRef: { pluginId, machineId: 'machine', materializationId: 'current' } };
  const pluginVersion = fixture.plugin.manifest.version;
  const taskSource = { id: `${pluginId}/work-items`, pluginId, pluginVersion, occurrenceId: 'current',
    definition: contributes.workItems[0]!, executionOrigin };
  const composition = getInstalledPluginUiClientExecutableComposition();
  await composition.reconcile([{ pluginId, pluginVersion, contributes, target, executionOrigin, occurrenceId: taskSource.occurrenceId,
    hostUiApiRange: '^1.0.0', authority: { serverId, machineId: 'machine' }, cache, identity,
    moduleReference: { exportName: target.exportName }, accountLifetime: lifetime, isCurrent: lifetime.isCurrent,
    backend: { backendId: 'commonJs', available: true, async loadInstalledBundle() { return fixture.activateClient; } },
  }]);
  return { projection: { ...EMPTY_PLUGIN_UI_PROJECTION, workItemsById: { [taskSource.id]: taskSource } },
    read: () => fixture.runtime.resolve({ serverId, itemIds: [taskId] }),
    stop: () => composition.reconcile([]), taskId };
}

it('asks what each Bot pauses, leaves a held Task and an admitted Run alone, and resumes the same batch after reopening', async () => {
  const { connection, queryCursors, serverId, lifetime, pausedAt } = await openPagedBotsHome();
  const task = await prepareHeldTask(serverId, lifetime);
  const before = await task.read();
  const openRuns = (now: WorkflowRunsNow) => renderScreen(
    <AppShellPluginUiProjectionValueProvider value={{ pluginUiProjection: task.projection, accountLifetime: lifetime,
      interactionEnabled: true, pluginBrowserProjection: null, phase: 'current', machineId: 'machine', serverId,
      platform: 'web', clientExecutableActivation: { status: 'ready' },
      reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {},
    }}>
      <ModalProvider>
        <ListPresentationProvider value="page">
          <WorkflowRunsNowSections now={now} serverId={serverId} accountLifetime={lifetime} />
        </ListPresentationProvider>
      </ModalProvider>
    </AppShellPluginUiProjectionValueProvider>,
  );
  try {
    const screen = await openRuns(NOW);
    await vi.waitFor(() => expect(screen.findByTestId('workflow-runs:now:bots-pause-all')).not.toBeNull());
    const openQuestion = async () => {
      await screen.pressByTestIdAsync('workflow-runs:now:bots-pause-all');
      await vi.waitFor(() => expect(screen.findByTestId('web-modal-confirm')).not.toBeNull());
    };
    await openQuestion();
    expect(writes()).toHaveLength(0);
    const question = screen.getTextContent();
    expect(question).toMatch(/Older Bot[\s\S]*Weekly report[\s\S]*Held separately[\s\S]*Recent Bot[\s\S]*Morning review[\s\S]*Review in progress/);
    await screen.pressByTestIdAsync('web-modal-cancel');
    expect(writes()).toHaveLength(0);
    await vi.waitFor(() => expect(screen.findByTestId('web-modal-confirm')).toBeNull());
    await openQuestion();
    await screen.pressByTestIdAsync('web-modal-confirm');
    await vi.waitFor(() => expect(writes()).toHaveLength(2));
    const requests = writes().map(request => BotSetInputSchema.parse(request.input));
    expect(requests).toEqual(['older', 'recent'].map(sessionId => ({
      sessionId, bot: { kind: 'bot' }, expectedBot: { kind: 'bot' }, pausedAt: expect.any(Number),
    })));
    expect(requests[0]?.pausedAt).toEqual(requests[1]?.pausedAt);
    expect(writes().every(request => request.serverId === serverId)).toBe(true);
    expect(queryCursors).toContain(OLDER_BOTS_CURSOR);

    // The Home saves the Action result and publishes the committed Session row facts.
    for (const request of requests) pausedAt.set(request.sessionId, request.pausedAt ?? null);
    await act(async () => {
      storage.getState().applyServerScopedSessionListRowPatches(serverId, requests.map(request => ({
        sessionId: request.sessionId, patch: { botPausedAt: request.pausedAt },
      })));
    });
    const batchCount = t('workflows.destination.now.botsPausedTitle', { count: 2, total: 3 });
    expect(screen.getTextContent()).toContain(batchCount);
    expect(screen.findByTestId('workflow-runs:now:bots-pause-all')).toBeNull();
    await screen.unmount();

    const reopened = await openRuns({ ...NOW, machines: [], workingCount: 0 });
    await vi.waitFor(() => expect(reopened.getTextContent()).toContain(batchCount));
    expect(reopened.findByTestId('workflow-runs:now:bots-pause-all')).toBeNull();
    expect(await task.read()).toEqual(before);
    expect(sent.every(request => ['workflow.trigger.list', 'workflow.run.list', 'session.bot.set'].includes(request.actionId))).toBe(true);
    const continuing = await listWorkflowRuns({ filter: { workSessionId: 'recent' }, accountLifetime: lifetime });
    expect(continuing.runs).toEqual([expect.objectContaining({ id: run.id, state: 'running' })]);
    sent.length = 0;
    await reopened.pressByTestIdAsync('workflow-runs:now:bots-resume');
    expect(sent.map(request => BotSetInputSchema.parse(request.input))).toEqual(['older', 'recent'].map(sessionId => ({
      sessionId, bot: { kind: 'bot' }, expectedBot: { kind: 'bot' }, pausedAt: null,
    })));
    await reopened.unmount();
  } finally {
    await task.stop();
    await standardCleanup();
    await connection.dispose();
  }
});

it('asks about several Bots by their number, and says once what could not be read for any of them', async () => {
  const unread = t('sessionWork.automationsPane.pausePreview.unread');
  const nothing = t('sessionWork.automationsPane.pausePreview.nothingStops');
  const screen = await renderScreen(<ModalProvider><></></ModalProvider>);
  const ask = async (groups: readonly BotPauseGroup[]) => {
    const controller = new AbortController();
    let answer!: Promise<boolean>;
    await act(async () => { answer = confirmBotPauseBatch({ groups, confirmText: 'Pause', signal: controller.signal }); });
    const words = screen.getTextContent();
    await screen.pressByTestIdAsync('web-modal-cancel');
    expect(await answer).toBe(false);
    await vi.waitFor(() => expect(screen.findByTestId('web-modal-cancel')).toBeNull());
    return words;
  };
  const group = (name: string, preview: Partial<BotPauseGroup['preview']>): BotPauseGroup => ({ sessionId: name, name,
    preview: { stops: [], goesOn: [], alreadyOff: [], alreadyHeld: [], ...preview } });
  try {
    const held = await ask([group('Captain', { stops: ['Weekly report'], alreadyHeld: null }), group('Reader', { alreadyHeld: null })]);
    expect(held).toContain(t('sessionWork.automationsPane.pausePreview.titleMany', { count: 2 }));
    expect(held.split(unread)).toHaveLength(2);
    expect(held).toMatch(new RegExp(`Weekly report[\\s\\S]*Reader[\\s\\S]*${nothing}`));
    const allUnread = { stops: null, goesOn: null, alreadyOff: null, alreadyHeld: null };
    const failed = await ask([group('Captain', allUnread), group('Reader', allUnread)]);
    // Three parts, each said once; no Bot is called empty.
    expect(failed.split(unread)).toHaveLength(4);
    expect(failed).not.toContain(nothing);
    expect(await ask([group('Captain', { stops: ['Weekly report'] })])).toContain(t('sessionWork.automationsPane.pausePreview.title', { name: 'Captain' }));
  } finally {
    await screen.unmount();
    await standardCleanup();
  }
});

it('reports a failed Bot page without offering Pause all and recovers when the person retries', async () => {
  let olderPageAvailable = false;
  const { connection, serverId, lifetime } = await openPagedBotsHome(() => olderPageAvailable);
  try {
    const screen = await renderScreen(
      <ListPresentationProvider value="page">
        <WorkflowRunsNowSections now={NOW} serverId={serverId} accountLifetime={lifetime} />
      </ListPresentationProvider>,
    );
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('bots.partial')));
    expect(screen.findByTestId('workflow-runs:now:bots-pause-all')).toBeNull();
    expect(sent).toHaveLength(0);

    olderPageAvailable = true;
    await screen.pressByTestIdAsync('workflow-runs:now:bots-retry');
    await vi.waitFor(() => expect(screen.findByTestId('workflow-runs:now:bots-pause-all')).not.toBeNull());
    expect(screen.getTextContent()).not.toContain(t('bots.partial'));
    await screen.unmount();
  } finally {
    await standardCleanup();
    await connection.dispose();
  }
});
