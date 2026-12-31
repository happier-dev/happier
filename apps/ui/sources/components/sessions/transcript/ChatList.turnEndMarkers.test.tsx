import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  createPlainSessionOwnerMetadataEnvelopeV1,
  projectSessionSharedMetadataV1,
  SessionOwnerMetadataV1Schema,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { projectLegacySessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { runtimeFailureDiagnosticLocalId, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { CONTINUATION_LOCAL_ID_PREFIX } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import type { SessionMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import type { V2SessionRecord } from '@happier-dev/protocol/sessions/control/contract';
import {
  buildSessionTurnsProjectionV1,
  SessionTurnsProjectionV1Schema,
} from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { SessionOrganizationSnapshotResponseSchema } from '@happier-dev/protocol/sessions/organization/snapshot';
import { SESSION_ORGANIZATION_SNAPSHOT_VERSION } from '@happier-dev/protocol/sessions/organization/constants';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import {
  chatListHarnessState,
  resetChatListHarness,
} from '@/dev/testkit/harness/chatListHarness';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import {
  installDisconnectedServerSocketBoundary,
  restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installTranscriptCommonModuleMocks } from './transcriptTestHelpers';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';

installTranscriptCommonModuleMocks({
  text: async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    const { en } = await import('@/text/translations/en');
    return createTextModuleMock({ translate: (key, params) => {
      const agent = typeof params?.agent === 'string' ? params.agent : undefined;
      if (key === 'session.transcriptTurnEnd.cloudDisconnected') return en.session.transcriptTurnEnd.cloudDisconnected({ agent });
      if (key === 'session.transcriptTurnEnd.cloudAnswerSaveFailed') {
        return en.session.transcriptTurnEnd.cloudAnswerSaveFailed({ agent });
      }
      return key;
    } });
  },
  reactNative: async () =>
    (
      await import('@/dev/testkit/harness/chatListHarness')
    ).createChatListHarnessReactNativeMock({ platformOs: 'web' }),
});
installDisconnectedServerSocketBoundary();
vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);
vi.mock('@legendapp/list/react-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@legendapp/list/react-native')>()),
  ...(
    await import('@/dev/testkit/harness/chatListHarness')
  ).createLegendChatListModuleMock(),
}));
vi.mock('react-native-safe-area-context', async () =>
  (await import('@/dev/testkit/mocks/safeAreaContext')).createSafeAreaContextMock({ top: 0, bottom: 0, left: 0, right: 0 }),
);

await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { sync } = await import('@/sync/sync');
const { useHydrateSessionForRoute } =
  await import('@/hooks/session/useHydrateSessionForRoute');
const { useSessionViewShellSession } =
  await import('../shell/sessionViewStableSession');
const { ChatList } = await import('./ChatList');
const { PresentedSessionTaskItemsContext } = await import('@/components/sessions/work/sessionWorkTaskItems');
const { registerSessionComposerPresentationTarget } = await import('../presentation/sessionComposerPresentationTargets');
const { AppSessionTranscriptSourceProvider } =
  await import('./source/appSessionTranscriptSource');

const sessionId = 'turn-end-session';
const { SESSION_CLOUD_ANSWER_SAVE_FAILED_TURN_ISSUE_CODE, SESSION_CLOUD_DISCONNECTED_TURN_ISSUE_CODE, SESSION_HOST_LOST_TURN_ISSUE_CODE } =
  await import('@happier-dev/protocol/sessions/turns/sessionTurnMutationV1');
const T0 = 1_760_000_000_000;
// Two settled turns: the first finished after 1m 12s, the second was stopped after 40s. The person had read up
// to the first reply (seq 2) when they opened the Session.
const projection = SessionTurnsProjectionV1Schema.parse(
  buildSessionTurnsProjectionV1({
    sessionId,
    updatedAt: T0 + 200_000,
    latestTurnId: 'turn-b',
    turns: [
      {
        turnId: 'turn-a',
        initiator: 'user',
        status: 'completed',
        startedAt: T0,
        updatedAt: T0 + 72_000,
        terminalAt: T0 + 72_000,
        transcriptAnchors: {
          startSeqInclusive: 1,
          endSeqInclusive: 2,
          finalAssistantMessageSeq: 2,
        },
      },
      {
        turnId: 'turn-b',
        initiator: 'user',
        status: 'cancelled',
        startedAt: T0 + 100_000,
        updatedAt: T0 + 140_000,
        terminalAt: T0 + 140_000,
        transcriptAnchors: { startSeqInclusive: 3, endSeqInclusive: 4 },
      },
    ],
  }),
);

// The second turn's host died mid-answer: its Machine reported the end, and Home knows only the prompt it answered.
const withInterruptedTurn = (code: string) =>
  SessionTurnsProjectionV1Schema.parse({
  ...projection,
  turns: projection.turns.map((turn) => turn.turnId === 'turn-b' ? {
    ...turn,
    status: code === SESSION_CLOUD_DISCONNECTED_TURN_ISSUE_CODE ? 'cancelled' : 'failed',
    lastRuntimeIssue: {
      v: 1, scope: 'primary_session', status: 'failed', code,
      source: code === SESSION_CLOUD_ANSWER_SAVE_FAILED_TURN_ISSUE_CODE ? 'dependency_failure' : 'stream_error',
      occurredAt: T0 + 140_000, agentId: 'cursor',
    },
    ...(code === SESSION_CLOUD_ANSWER_SAVE_FAILED_TURN_ISSUE_CODE ? { agentTurnId: 'cursor-run-b' } : {}),
    transcriptAnchors: { startUserMessageSeq: 3, userMessageSeqs: [3] },
  } : turn),
});

function wireSession(id: string): V2SessionRecord {
  return SessionCurrentProjectionRecordV1Schema.parse({
    id,
    seq: 4,
    createdAt: T0,
    updatedAt: T0 + 200_000,
    active: false,
    activeAt: T0 + 200_000,
    archivedAt: null,
    latestTurnId: 'turn-b',
    latestTurnStatus: 'cancelled',
    latestTurnStatusObservedAt: T0 + 140_000,
    lastViewedSessionSeq: 2,
    encryptionMode: 'plain',
    dataEncryptionKey: null,
    metadataLayoutVersion: 1,
    metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata: {} })),
    ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(
      SessionOwnerMetadataV1Schema.parse({ v: 1 }),
    ),
    metadataVersion: 1,
    agentState: null,
    agentStateVersion: 0,
    share: null,
    responsibleAccountId: null,
    responsibleAccount: null,
    effectiveAccess: {
      v: 1,
      level: 'owner',
      sources: [{ kind: 'owner' }],
      audienceContext: null,
      capabilities: projectLegacySessionAccessCapabilitiesV1({
        level: 'owner',
        canApprovePermissions: true,
      }),
    },
  });
}
function wireMessage(
  seq: number,
  value: Extract<SessionMessageV1['content'], { t: 'plain' }>['v'],
): SessionMessageV1 {
  return {
    id: `m${seq}`,
    seq,
    localId: null,
    sidechainId: null,
    content: { t: 'plain', v: value },
    createdAt: T0 + seq,
    updatedAt: T0 + seq,
  };
}
const userText = (seq: number, text: string) =>
  wireMessage(seq, { role: 'user', content: { type: 'text', text } });
const agentText = (seq: number, text: string) =>
  wireMessage(seq, {
    role: 'agent',
    content: {
      type: 'output',
      data: {
        type: 'assistant',
        uuid: `reply-${seq}`,
        parentUuid: null,
        isSidechain: false,
        message: { role: 'assistant', content: [{ type: 'text', text }] },
      },
    },
  });
const messages = [
  userText(1, 'Make composer drafts persist per session.'),
  agentText(
    2,
    'Drafts now live under their session in the device-local store.',
  ),
  {
    ...userText(3, 'Also keep image attachments in the draft.'),
    accountActor: { v: 1, accountId: 'reader', profile: null },
  } satisfies SessionMessageV1,
  agentText(4, 'Starting on attachments.'),
];

const taskWorkedFor = (serverId: string) => ({
  sessionId, scope: { serverId, accountId: 'reader' }, items: null,
  links: [{ key: 'task', title: 'Keep every draft', href: '/task', works: true }],
}) as never;
/** Everything drawn, in order: the Task's line belongs to the first message's row, not to the list's header above the free room. */
function expectTaskRightAboveTheFirstMessage(screen: Awaited<ReturnType<typeof renderScreen>>) {
  const [line, ...doubled] = screen.findAllHostsByTestId('transcript-session-task');
  expect(doubled).toEqual([]);
  const row = screen.root.findAll((node) => typeof node.type === 'string' && String(node.props.testID ?? '').startsWith('transcript-item-'))[0]!;
  const hostParent = (node: typeof row): typeof row => typeof node.parent!.type === 'string' ? node.parent! : hostParent(node.parent!);
  expect(line && hostParent(line)).toBe(hostParent(row));
  expect(screen.getTextContent()).toMatch(/Keep every draft\W+Make composer drafts persist/);
}

type PoolScenario =
  | 'answered continuation' | 'reopened continuation' | 'older page' | 'successive moves'
  | 'waiting for the reset' | 'unfinished continuation' | 'completed without a reply' | 'unrelated answer' | 'intervening message' | 'intervening Stop';
function spentKeyRecovery(scenario: PoolScenario) {
  const settled = scenario !== 'unfinished continuation';
  const answered = settled && scenario !== 'completed without a reply';
  const chained = scenario === 'successive moves';
  const issue = {
    v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit',
    code: 'usage_limit', occurredAt: T0 + 72_000,
    failureCause: { phase: 'turn', failureReason: 'usage_limit', providerErrorCode: 'billing_error' },
  } satisfies SessionRuntimeIssueV1;
  const diagnostic = (seq: number, turnId: string): SessionMessageV1 => ({
    ...wireMessage(seq, { role: 'agent', content: { type: 'acp', agentId: 'codex', data: {
      type: 'message', message: 'Usage limit reached.',
    } }, meta: { source: 'runtime', runtimeIssueV1: issue } }),
    localId: runtimeFailureDiagnosticLocalId(turnId),
  });
  const failureMarker = (seq: number, turnId: string): SessionMessageV1 => wireMessage(seq, {
    role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'turn_failed', id: turnId } },
  });
  const switchKey = (seq: number) => wireMessage(seq, {
    role: 'agent', content: { type: 'event', id: `key-switch-${seq}`, data: {
      type: 'connected-service-account-switch', serviceId: 'happier.voice.openai/openai', groupId: 'pool',
      fromProfileId: 'spent', toProfileId: 'backup', reason: 'usage_limit', mode: 'restart_resume',
    } },
  });
  const prompt = (seq: number): SessionMessageV1 => ({
    ...userText(seq, 'Continue where you left off'),
    localId: `${CONTINUATION_LOCAL_ID_PREFIX}pool-fixture-${seq}`,
  });
  const gap = scenario === 'intervening message' ? [userText(5, 'Wait, use a different file.')]
    : scenario === 'intervening Stop' ? [wireMessage(5, {
      role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'turn_cancelled', id: 'stopped', cause: 'user' } },
    })] : [];
  const start = 5 + gap.length;
  const answerStart = chained ? 9 : start;
  const recoveryMessages = [
    messages[0]!, diagnostic(2, 'turn-a'), failureMarker(3, 'turn-a'), switchKey(4), ...gap,
    scenario === 'unrelated answer' ? userText(start, 'A separate request') : prompt(start),
    ...(chained ? [diagnostic(6, 'turn-b'), failureMarker(7, 'turn-b'), switchKey(8), prompt(answerStart)] : []),
    ...(answered ? [agentText(answerStart + 1, 'The requested work is done.')] : []),
  ];
  const failed = (turnId: string, startSeq: number) => ({
    ...projection.turns[0]!, turnId, status: 'failed', lastRuntimeIssue: issue,
    startedAt: T0 + startSeq * 100_000,
    terminalAt: T0 + startSeq * 100_000 + 72_000,
    updatedAt: T0 + startSeq * 100_000 + 72_000,
    transcriptAnchors: { startSeqInclusive: startSeq, startUserMessageSeq: startSeq, userMessageSeqs: [startSeq], endSeqInclusive: startSeq + 2 },
  });
  if (scenario === 'waiting for the reset') {
    const wait = (seq: number, data: Record<string, unknown>) => wireMessage(seq, { role: 'agent', content: { type: 'event', id: `wait-${seq}`, data: {
      type: 'connected-service-runtime-auth-recovery', serviceId: 'happier.agent.claude/claude-subscription', profileId: 'work', ...data,
    } } });
    return {
      turns: SessionTurnsProjectionV1Schema.parse({ ...projection, latestTurnId: 'turn-a', turns: [failed('turn-a', 1)] }),
      recoveryMessages: [messages[0]!, diagnostic(2, 'turn-a'), failureMarker(3, 'turn-a'),
        wait(4, { status: 'retry_scheduled', diagnostic: { code: 'recovery_retry_scheduled', failurePhase: 'runtime_auth_recovery',
          source: 'runtime_auth_recovery', diagnostics: { runtimeFailureKind: 'usage_limit' }, suggestedActions: ['retry'] } }),
        wait(5, { status: 'cancelled', reason: 'usage_limit_recovery_cancelled' })],
    };
  }
  const latestTurnId = chained ? 'turn-c' : 'turn-b';
  const turns = SessionTurnsProjectionV1Schema.parse({
    ...projection, latestTurnId,
    // Home can deliver turns in an order other than transcript order.
    turns: [
      {
        ...projection.turns[1]!, turnId: latestTurnId, status: settled ? 'completed' : 'in_progress',
        startedAt: T0 + answerStart * 100_000,
        terminalAt: settled ? T0 + answerStart * 100_000 + 40_000 : undefined,
        updatedAt: T0 + answerStart * 100_000 + 40_000,
        transcriptAnchors: {
          startSeqInclusive: answerStart, startUserMessageSeq: answerStart, userMessageSeqs: [answerStart],
          endSeqInclusive: answered ? answerStart + 1 : null,
          finalAssistantMessageSeq: answered ? answerStart + 1 : null,
        },
      },
      failed('turn-a', 1),
      ...(chained ? [failed('turn-b', start)] : []),
    ],
  });
  return { turns, recoveryMessages };
}

type Row = Readonly<{
  kind: string;
  id: string;
  marker?: Readonly<{ type: string; outcome?: string; durationMs?: number; joinsChanges?: boolean }>;
}>;
function rowShape(data: readonly Row[] | undefined): string[] {
  return (data ?? []).map((row) =>
    row.kind === 'transcript-marker' ? `marker:${row.id}` : row.id,
  );
}

afterEach(standardCleanup);

describe('Session open → settled turns and read cursor → transcript markers', () => {
  const cases: Array<{
    showTurnDuration: boolean | undefined;
    turnsAtOpen: boolean;
    cutOff: boolean;
    disconnected?: boolean;
    answerSaveFailed?: boolean;
    answerRun?: 'same' | 'other';
    poolScenario?: PoolScenario;
  }> = [
    { showTurnDuration: true, turnsAtOpen: true, cutOff: false },
    // Never chosen: the Account default draws the lines.
    { showTurnDuration: undefined, turnsAtOpen: true, cutOff: false },
    { showTurnDuration: false, turnsAtOpen: true, cutOff: false },
    { showTurnDuration: true, turnsAtOpen: false, cutOff: false },
    // A cut-off answer is said whatever the duration preference, and even when turn facts arrive late.
    { showTurnDuration: true, turnsAtOpen: true, cutOff: true },
    { showTurnDuration: false, turnsAtOpen: true, cutOff: true },
    { showTurnDuration: true, turnsAtOpen: false, cutOff: true },
    { showTurnDuration: false, turnsAtOpen: true, cutOff: true, disconnected: true },
    { showTurnDuration: false, turnsAtOpen: true, cutOff: true, answerSaveFailed: true },
    { showTurnDuration: false, turnsAtOpen: true, cutOff: true, answerSaveFailed: true, answerRun: 'same' },
    { showTurnDuration: false, turnsAtOpen: true, cutOff: true, answerSaveFailed: true, answerRun: 'other' },
    ...([
      'answered continuation', 'reopened continuation', 'older page', 'successive moves',
      'waiting for the reset', 'unfinished continuation', 'completed without a reply', 'unrelated answer', 'intervening message', 'intervening Stop',
    ] satisfies PoolScenario[])
      .map(poolScenario => ({ showTurnDuration: true, turnsAtOpen: true, cutOff: false, disconnected: false, poolScenario })),
  ];
  it.each(cases)(
    'places New at the opened read cursor and each settled turn line (show duration: $showTurnDuration, turns at open: $turnsAtOpen, answer cut off: $cutOff, cloud disconnected: $disconnected, answer save failed: $answerSaveFailed, stored answer run: $answerRun, pool: $poolScenario)',
    async ({ showTurnDuration, turnsAtOpen, cutOff, disconnected, answerSaveFailed, answerRun, poolScenario }) => {
      const pool = poolScenario ? spentKeyRecovery(poolScenario) : null;
      const issue = answerSaveFailed ? SESSION_CLOUD_ANSWER_SAVE_FAILED_TURN_ISSUE_CODE
        : disconnected ? SESSION_CLOUD_DISCONNECTED_TURN_ISSUE_CODE : SESSION_HOST_LOST_TURN_ISSUE_CODE;
      const turns = pool?.turns ?? (cutOff ? withInterruptedTurn(issue) : projection);
      resetChatListHarness({ platformOs: 'web' });
      const locks = installWebLockManagerMock();
      let connection:
        | Awaited<ReturnType<typeof restoreServerAccountForTest>>
        | undefined;
      onTestFinished(async () => {
        standardCleanup();
        await connection?.dispose();
        storage.setState(storage.getInitialState(), true);
        locks.restore();
      });
      const http = createHomeHubArtifactHttpBoundary('reader');
      let turnReads = 0;
      const olderPage = poolScenario === 'older page';
      const allMessages = answerRun ? [...messages, {
        ...agentText(5, 'Image attachments now persist with the draft.'),
        localId: answerRun === 'same' ? 'cursor-run-b' : 'cursor-run-other',
        transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' },
      } satisfies SessionMessageV1] : pool?.recoveryMessages ?? messages;
      const sessionRecord = pool || answerRun ? {
        ...wireSession(sessionId),
        seq: allMessages.at(-1)!.seq,
        latestTurnId: turns.latestTurnId,
        latestTurnStatus: turns.turns.find(turn => turn.turnId === turns.latestTurnId)?.status,
      } : wireSession(sessionId);
      connection = await restoreServerAccountForTest({
        serverUrl: 'https://turn-end.test',
        accountId: 'reader',
        request: createSessionReadBatchFetchBoundary(async (input, init) => {
          const url = new URL(String(input));
          const path = url.pathname;
          if (path === '/v2/session-organization')
            return Response.json(
              SessionOrganizationSnapshotResponseSchema.parse({
                snapshot: {
                  schemaVersion: SESSION_ORGANIZATION_SNAPSHOT_VERSION,
                  version: 0,
                  pins: [],
                  folders: [],
                  folderAssignments: [],
                  tags: [],
                  tagAssignments: [],
                  orderEntries: [],
                  labels: [],
                },
              }),
            );
          if (path === '/v2/sessions' || path === '/v2/sessions/active')
            return Response.json({
              sessions: [sessionRecord],
              hasNext: false,
              nextCursor: null,
            });
          if (path === `/v2/sessions/${sessionId}`)
            return Response.json({ session: sessionRecord });
          if (path === '/v2/sessions/metadata-upgrades')
            return Response.json({ sessionIds: [] });
          if (path === `/v1/sessions/${sessionId}/turns`) {
            turnReads += 1;
            return Response.json(turns);
          }
          if (path === `/v1/sessions/${sessionId}/messages`) {
            const before = url.searchParams.get('beforeSeq');
            const after = url.searchParams.get('afterSeq');
            const nextBeforeSeq = !olderPage || after !== null ? null : before === null ? 6 : Number(before) === 6 ? 4 : null;
            const page = !olderPage ? allMessages : allMessages.filter(message =>
              (nextBeforeSeq === null || message.seq >= nextBeforeSeq)
              && (before === null || message.seq < Number(before))
              && (after === null || message.seq > Number(after)));
            return Response.json({
              messages: page,
              hasMore: nextBeforeSeq !== null,
              nextBeforeSeq,
              nextAfterSeq: null,
            });
          }
          return http.request(input, init);
        }),
      });
      await sync.refreshSessions({ awaitSessionListHydration: true });
      const serverId = connection.home.id;
      const submitted: string[] = [];
      // The mounted input is the UI boundary; the recovery's own submission path stays real.
      onTestFinished(registerSessionComposerPresentationTarget({ serverId, sessionId }, {
        readRevision: () => 0,
        replace: () => 1,
        submitDraft: async (options) => {
          submitted.push(options?.inputTextOverride ?? '');
          return { ok: true, result: {} };
        },
      }));
      function OpenTranscript() {
        useHydrateSessionForRoute(sessionId, 'UI-TRANSCRIPT.open', {
          serverId,
          includeTurnsProjection: turnsAtOpen,
        });
        const session = useSessionViewShellSession(sessionId, serverId);
        return session ? (
          <AppSessionTranscriptSourceProvider
            sessionId={sessionId}
            serverId={serverId}
          >
            <PresentedSessionTaskItemsContext.Provider value={taskWorkedFor(serverId)}>
              <ChatList
                session={session}
                sessionSurfaceKey={sessionAddressKey({ sessionId, serverId })}
              />
            </PresentedSessionTaskItemsContext.Provider>
          </AppSessionTranscriptSourceProvider>
        ) : null;
      }
      // The late-arrival case opens its rows before explicitly requesting turn facts.
      if (turnsAtOpen) await sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId, includeTurnsProjection: true });
      const screen = await renderScreen(<OpenTranscript />);
      await flushHookEffects({ cycles: 40 });
      await act(async () => {
        await sync.refreshSessionMessages(sessionId);
      });
      if (!turnsAtOpen) {
        const openingRows = rowShape(chatListHarnessState.legendListProps?.data as readonly Row[] | undefined);
        expect(openingRows.filter((row) => !row.startsWith('marker:'))).toHaveLength(4);
        expect(storage.getState().sessions[sessionId]?.sessionTurns).toBeUndefined();
      }
      await sync.ensureSessionVisibleForMessageRoute(sessionId, {
        serverId,
        includeTurnsProjection: true,
      });
      // The person's Account preference, written after Account settings have synced.
      await act(async () => {
        if (showTurnDuration !== undefined) storage.getState().applySettingsLocal({ transcriptShowTurnDuration: showTurnDuration });
      });
      await flushHookEffects({ cycles: 40 });
      expect(storage.getState().sessions[sessionId]?.sessionTurns).toEqual(turns);

      if (poolScenario) {
        let rendered = screen;
        if (poolScenario === 'reopened continuation' || poolScenario === 'waiting for the reset') {
          const readsAtFirstOpen = turnReads;
          await screen.unmount();
          await sync.ensureSessionVisibleForMessageRoute(sessionId, {
            serverId, includeTurnsProjection: true, forceRefresh: true,
          });
          rendered = await renderScreen(<OpenTranscript />);
          await flushHookEffects({ cycles: 40 });
          expect(turnReads).toBeGreaterThan(readsAtFirstOpen);
        }
        if (poolScenario === 'waiting for the reset') {
          // The reopened chat still tells what happened, once: the limit, how long it worked, and that the wait was ended.
          const told = rendered.getTextContent();
          expect(told.split('session.runtimeFailure.providerCreditExhausted')).toHaveLength(2);
          expect(told).toContain('session.transcriptTurnEnd.workedFor');
          expect(told).toContain('message.connectedServiceRuntimeAuthRecoveryUsageLimitWaitStopped');
          expect(told).not.toContain('session.transcriptTurnEnd.failedAfter');
          expect(told).not.toContain('connectedServices.diagnostics.status.recovery_retry_scheduled');
          return;
        }
        const stoppedTurn = () => rowShape(chatListHarnessState.legendListProps?.data as readonly Row[] | undefined)
          .includes('marker:transcript-marker:turn-end:turn-a');
        if (olderPage) {
          expect(rendered.getTextContent()).not.toContain('Continue where you left off');
          expect(rendered.findAllHostsByTestId('transcript-session-task')).toEqual([]);
          await act(async () => { await sync.loadOlderMessages(sessionId); });
          await flushHookEffects({ cycles: 40 });
          expect(rendered.getTextContent()).toContain('Continue where you left off');
          expect(rendered.getTextContent()).not.toContain('Make composer drafts persist per session.');
          expect(stoppedTurn()).toBe(false);
          expect(rendered.findAllHostsByTestId('transcript-session-task')).toEqual([]);
          await act(async () => { await sync.loadOlderMessages(sessionId); });
          await flushHookEffects({ cycles: 40 });
          expect(rendered.getTextContent()).toContain('Make composer drafts persist per session.');
          expectTaskRightAboveTheFirstMessage(rendered);
        }
        expect(rendered.findAllHostsByTestId('transcript-event-connected-service-account-switch'))
          .toHaveLength(poolScenario === 'successive moves' ? 2 : 1);
        const text = rendered.getTextContent();
        if (poolScenario !== 'unrelated answer') expect(text).toContain('Continue where you left off');
        if (poolScenario !== 'unfinished continuation' && poolScenario !== 'completed without a reply') {
          expect(text).toContain('The requested work is done.');
        }
        const recovered = poolScenario === 'answered continuation' || poolScenario === 'reopened continuation'
          || olderPage || poolScenario === 'successive moves';
        if (recovered) {
          expect(text).not.toContain('session.runtimeFailure.providerCreditExhausted');
          expect(stoppedTurn()).toBe(false);
          expect(rendered.findAllHostsByTestId('transcript-turn-failure-edit')).toHaveLength(0);
        } else {
          expect(text).toContain('session.runtimeFailure.providerCreditExhausted');
          expect(rendered.findAllHostsByTestId('transcript-turn-failure-edit')).toHaveLength(1);
        }
        return;
      }

      const rows = rowShape(
        chatListHarnessState.legendListProps?.data as
          | readonly Row[]
          | undefined,
      );
      const messageRows = rows.filter((row) => !row.startsWith('marker:'));
      expect(messageRows).toHaveLength(answerRun ? 5 : 4);
      expectTaskRightAboveTheFirstMessage(screen);
      // Message rows keep transcript order; seq N is the Nth message row.
      const at = (seq: number) => rows.indexOf(messageRows[seq - 1]!);
      const newIndex = rows.indexOf('marker:transcript-marker:new');
      // The viewer's own prompt (seq 3) precedes New, and the reply follows it.
      expect(newIndex, rows.join(',')).toBeGreaterThan(at(3));
      expect(newIndex).toBeLessThan(at(4));
      const turnA = rows.indexOf('marker:transcript-marker:turn-end:turn-a');
      const turnB = rows.indexOf('marker:transcript-marker:turn-end:turn-b');
      if (cutOff) {
        if (answerRun) {
          expect(screen.getTextContent()).toContain('Image attachments now persist with the draft.');
        }
        if (answerRun === 'same') {
          expect(screen.getTextContent()).not.toContain("Happier couldn't save this answer");
          expect(turnB).toBe(-1);
          expect(screen.findAllHostsByTestId('transcript-turn-failure-retry')).toHaveLength(0);
          return;
        }
        if (answerSaveFailed) {
          expect(screen.getTextContent()).toContain(
            "Happier couldn't save this answer when it arrived. Cursor still has it. After this Session stops, reopening it can load the answer if you haven't sent anything newer.",
          );
          expect(turnB).toBeGreaterThan(at(4));
          expect(screen.findAllHostsByTestId('transcript-turn-failure-retry')).toHaveLength(0);
          expect(screen.findAllHostsByTestId('transcript-turn-failure-edit')).toHaveLength(0);
          expect(submitted).toEqual([]);
          return;
        }
        // Under the half answer: why it ended, and the same way to send again as any failed turn.
        expect(turnB).toBeGreaterThan(at(4));
        expect(turnA > -1).toBe(showTurnDuration && turnsAtOpen);
        expect(screen.findAllHostsByTestId('transcript-turn-duration')).toHaveLength(showTurnDuration && turnsAtOpen ? 1 : 0);
        if (disconnected) {
          expect(screen.getTextContent()).toContain('may still be working');
          expect(screen.findAllHostsByTestId('transcript-turn-failure-retry')).toHaveLength(0);
          return;
        }
        expect(screen.getTextContent()).toContain('session.transcriptTurnEnd.cutOff');
        await screen.pressByTestIdAsync('transcript-turn-failure-retry');
        expect(submitted).toEqual(['Also keep image attachments in the draft.']);
        return;
      }
      if (showTurnDuration !== false && turnsAtOpen) {
        // Each line closes its own turn, ahead of the next turn's prompt.
        expect(turnA).toBeGreaterThan(at(2));
        expect(turnA).toBeLessThan(at(3));
        expect(turnB).toBeGreaterThan(at(4));
        // Each line's length comes from the turn's recorded start and end; a stopped turn says so.
        const markers = (chatListHarnessState.legendListProps?.data as readonly Row[] | undefined ?? [])
          .filter((row) => row.marker?.type === 'turn-end')
          .map((row) => row.marker);
        expect(markers).toEqual([
          { type: 'turn-end', outcome: 'worked', durationMs: 72_000, joinsChanges: false },
          { type: 'turn-end', outcome: 'stopped', durationMs: 40_000, joinsChanges: false },
        ]);
        const lines = screen
          .findAllHostsByTestId('transcript-turn-duration')
          .map((node) => [node.props.children].flat().join(''));
        expect(lines).toEqual(['session.transcriptTurnEnd.workedFor', 'session.transcriptTurnEnd.stoppedAfter']);
      } else {
        // Off, or turn facts that arrived after first paint for turns already settled: nothing moves in.
        expect([turnA, turnB]).toEqual([-1, -1]);
        expect(screen.findAllHostsByTestId('transcript-turn-duration')).toEqual(
          [],
        );
      }
      expect(screen.findHostByTestId('transcript-new-divider')).not.toBeNull();
    },
  );
});
