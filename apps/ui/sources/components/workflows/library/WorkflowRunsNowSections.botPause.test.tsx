import * as React from 'react';
import { act } from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { BotSetInputSchema } from '@happier-dev/protocol/sessions/identity/sessionBotV1';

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
      const parsed = BotSetInputSchema.parse(input);
      sent.push({ actionId, input: parsed, serverId: options.serverId });
      return { ok: true, bot: parsed.bot };
    },
}));

afterEach(async () => {
  sent.length = 0;
  await standardCleanup();
});

const SERVER = 'home-runs';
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
    metadata: { path: '/repo', host: 'dev', bot: { kind: 'bot' } },
  });
  const older = createSessionFixture({
    id: 'older',
    active: false,
    metadata: { path: '/repo', host: 'dev', bot: { kind: 'bot' } },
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

it('resumes the same bulk pause after reopening Runs without Machine slots', async () => {
  const { connection, queryCursors, serverId, lifetime, pausedAt } = await openPagedBotsHome();
  const openRuns = (now: WorkflowRunsNow) => renderScreen(
    <ListPresentationProvider value="page">
      <WorkflowRunsNowSections now={now} serverId={serverId} accountLifetime={lifetime} />
    </ListPresentationProvider>,
  );
  try {
    const screen = await openRuns(NOW);
    await vi.waitFor(() => expect(screen.findByTestId('workflow-runs:now:bots-pause-all')).not.toBeNull());
    await screen.pressByTestIdAsync('workflow-runs:now:bots-pause-all');
    const requests = sent.map(request => BotSetInputSchema.parse(request.input));
    expect(requests).toEqual(['older', 'recent'].map(sessionId => ({
      sessionId, bot: { kind: 'bot' }, expectedBot: { kind: 'bot' }, pausedAt: expect.any(Number),
    })));
    expect(requests[0]?.pausedAt).toEqual(requests[1]?.pausedAt);
    expect(sent.every(request => request.actionId === 'session.bot.set' && request.serverId === serverId)).toBe(true);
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
    sent.length = 0;
    await reopened.pressByTestIdAsync('workflow-runs:now:bots-resume');
    expect(sent.map(request => BotSetInputSchema.parse(request.input))).toEqual(['older', 'recent'].map(sessionId => ({
      sessionId, bot: { kind: 'bot' }, expectedBot: { kind: 'bot' }, pausedAt: null,
    })));
    await reopened.unmount();
  } finally {
    await standardCleanup();
    await connection.dispose();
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
