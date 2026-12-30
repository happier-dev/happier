/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { LayoutChangeEvent } from 'react-native';
import { ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { formatExecutionRunTranscriptCallId, SIDE_QUESTION_TRANSCRIPT_META_KEY } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';
import type { SessionSideQuestionPresentation } from '@/sync/domains/session/subagents/sideQuestions/sessionSideQuestionUiState';
import type { SessionSideQuestionAdmissionRefusal, SessionSideQuestionRun } from './useSessionSideQuestion';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const platform = vi.hoisted(() => ({ os: 'web' as 'web' | 'ios' }));
const push = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push } }).module);
const clipboard = vi.hoisted(() => ({ write: vi.fn(async () => true) }));
// The Expo clipboard module owns the native write boundary.
vi.mock('expo-clipboard', () => ({ setStringAsync: clipboard.write }));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
installPopoverCommonModuleMocks({
  reactNative: async () => {
    const native = await vi.importActual<typeof import('react-native')>('react-native-web');
    return { ...native, Platform: { ...native.Platform, get OS() { return platform.os; } } };
  },
});
const { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } =
  await import('@/dev/testkit/harness/homeGovernanceHarness');
const { configureConnectedServerSocketBoundary, restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

vi.mock('@legendapp/list/react-native', async () => {
  // jsdom has no measured viewport. Exercise the real list owner with rendered recycler cells.
  const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
  return createLegendListModuleMock({ renderItems: true });
});

await import('@/sync/syncEngine');
const { sync } = await import('@/sync/sync');
const { View, Text } = await import('react-native');
const { SideQuestionAddToMessage, useSideQuestionTranscriptClearance } =
  await import('./SideQuestionSurfaceParts');
const { SideQuestionSurface } = await import('./SideQuestionSurface');
const { buildSideQuestionStatusBadge, useSessionSideQuestion } = await import('./useSessionSideQuestion');
const { resolveSideQuestionStatus } = await import('@/sync/domains/session/subagents/sideQuestions/sideQuestionStatus');
const { SessionInstrumentStrip } = await import('../agentInput/instrumentStrip/SessionInstrumentStrip');
const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { storage } = await import('@/sync/domains/state/storage');
const {
  SessionCockpitChromeRegistryProvider,
  useSessionCockpitTranscriptBottomClearance,
} =
  await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.getSelection()?.removeAllRanges();
});

it('paints visible Side Question deltas and reopens once while the Run header is pending', async () => {
  const previous = storage.getState();
  const serverId = getActiveServerSnapshot().serverId;
  const session = createSessionFixture({
    id: 'side-question-commit-session', serverId, composerOptionsInput: null,
    active: true,
    currentStorageState: 'machine_only',
    metadata: {
      path: '/repo', host: 'test-host', machineId: 'machine-1',
      externalSessionV1: {
        v: 1, agentId: 'codex', machineId: 'machine-1', remoteSessionId: 'test-codex-session',
        source: { kind: 'codexHome', home: 'user' }, linkedAtMs: 1,
        qualifiedIdentity: {
          v: 1, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
          source: { kind: 'codexHome', contractVersion: 1 },
        },
      },
    },
  });
  const run = { runId: 'run_counted', sidechainId: 'subagent_run_counted', question: 'Where is the draft?' };
  const presentation: SessionSideQuestionRun = {
    kind: 'run', run, runState: null, privateAnswer: null, open: true, openOrigin: 'chip', controlFailure: null,
    status: { phase: 'running', mark: 'spinner', dismissStops: true, failure: null },
    setOpen() {}, async dismiss() {}, registerCollapseMotion: () => () => {},
    stop() {}, async askAgain() {}, addToMessage() {}, async promote() { return null; },
  };
  const commits = { strip: 0, surface: 0, surfaceMounts: 0 };
  const badge = buildSideQuestionStatusBadge(presentation, ({ rowRef, anchorRef, onRequestClose }) => (
    <React.Profiler id="side-question" onRender={(_id, phase) => {
      commits.surface++;
      if (phase === 'mount') commits.surfaceMounts++;
    }}>
      <SideQuestionSurface sideQuestion={presentation} sessionId={session.id} serverId={serverId}
        canWrite refusalMachineId={null} anchorRef={rowRef ?? anchorRef} chipRef={anchorRef} onRequestClose={onRequestClose} />
    </React.Profiler>
  ));
  const chip = () => container.querySelector<HTMLElement>('[data-testid="session-side-question-chip:toggle"]')!;
  const body = () => document.querySelector('[data-testid="session-side-question-body"]');
  const applyText = (seq: number, text: string, sidechainId: string | null) => {
    const message: NormalizedMessage = {
      id: `message-${seq}`, seq, createdAt: seq, localId: null, role: 'agent',
      isSidechain: sidechainId !== null, ...(sidechainId === null ? {} : { sidechainId }),
      content: [{ type: 'text', text, uuid: `text-${seq}`, parentUUID: null }],
    };
    storage.getState().applyMessages(session.id, [message]);
  };
  const measure = async (update: () => unknown) => {
    const baseline = { ...commits };
    await act(async () => { update(); });
    return {
      surface: commits.surface - baseline.surface,
      strip: commits.strip - baseline.strip,
      surfaceMounts: commits.surfaceMounts - baseline.surfaceMounts,
    };
  };

  try {
    await act(async () => {
      storage.setState(state => ({ settings: {
        ...state.settings,
        transcriptToolCalls: 'shown',
        transcriptGroupingMode: 'linear',
        transcriptGroupToolCalls: false,
        toolViewTimelineChromeMode: 'activity_feed',
      } }));
      storage.getState().applySessions([session]);
      storage.getState().applyMessagesLoaded(session.id);
      applyText(1, 'The draft is in the', run.sidechainId);
      root.render(
        <React.Profiler id="instrument-strip" onRender={() => { commits.strip++; }}>
          <SessionInstrumentStrip statusBadges={[badge]} />
        </React.Profiler>,
      );
    });
    // The live Agent page already supplied the child rows. Measuring starts with settled history.
    expect(await sync.ensureSidechainMessagesLoaded(session.id, run.sidechainId)).toBe('loaded');
    await act(async () => chip().click());
    await vi.waitFor(() => expect(body()).not.toBeNull());
    expect(body()?.textContent).toContain('The draft is in the');

    const metadata = await measure(() => storage.getState().applySessions([{
      ...session, metadataVersion: 2, metadata: { ...session.metadata!, summary: { text: 'Main turn progressed', updatedAt: 2 } },
    }]));
    const main = await measure(() => applyText(2, 'Unrelated main answer', null));
    const delta = await measure(() => applyText(3, 'shared checkout.', run.sidechainId));
    expect(body()?.textContent).toContain('shared checkout.');
    const collapse = await measure(() => chip().click());
    expect(body()).toBeNull();
    const reopen = await measure(() => chip().click());
    expect(body()?.textContent).toContain('shared checkout.');

    // Store arrivals only commit in the surface subtree. The strip owns the chip transition.
    const renderCounts = { metadata, main, delta, collapse, reopen };
    expect(metadata.strip, JSON.stringify(renderCounts)).toBe(metadata.surface);
    expect(main.strip, JSON.stringify(renderCounts)).toBe(main.surface);
    expect(delta.surface).toBeGreaterThan(0);
    expect(delta.strip).toBe(delta.surface);
    expect(collapse).toEqual({ surface: 0, strip: 1, surfaceMounts: 0 });
    expect(reopen.surfaceMounts).toBe(1);
    expect(reopen.strip).toBe(reopen.surface);

    const toolMessage: NormalizedMessage = {
      id: 'side-question-read', seq: 4, createdAt: 4, role: 'agent', localId: null,
      isSidechain: true, sidechainId: run.sidechainId,
      content: [{ type: 'tool-call', id: 'side-question-read', name: 'Read', input: { file_path: '/repo/draft.md' },
        description: null, uuid: 'side-question-read', parentUUID: null }],
    };
    await act(async () => storage.getState().applyMessages(session.id, [toolMessage]));
    const toolRow = () => body()?.querySelector('[data-testid="tool-timeline-row"]');
    expect(toolRow()).toBeTruthy();

    await act(async () => storage.getState().applySessions([{
      ...session, metadataVersion: 3,
      metadata: { ...session.metadata!, work: { viewPreferences: { toolCalls: 'hidden' } } },
    }]));
    expect(body()?.textContent).toContain('shared checkout.');
    expect(toolRow()).toBeNull();
    await act(async () => chip().click());
    await act(async () => chip().click());
    expect(body()?.textContent).toContain('shared checkout.');
    expect(toolRow()).toBeNull();
  } finally {
    await act(async () => root.unmount());
    root = createRoot(container);
    storage.setState(previous);
  }
});

it('shows the offline line and keeps the question and retry after an offline admission refusal', async () => {
  const serverId = getActiveServerSnapshot().serverId;
  const machine = createMachineFixture({ active: false, metadata: createMachineMetadataFixture({ displayName: 'MacBook Pro' }) });
  const { machines, machineListByServerId, machineListStatusByServerId } = storage.getState();
  const retry = vi.fn(async () => {});
  const sideQuestion: SessionSideQuestionAdmissionRefusal = {
    kind: 'refused',
    open: true,
    openOrigin: 'field',
    setOpen: () => {},
    dismiss: async () => {},
    registerCollapseMotion: () => () => {},
    retry,
    status: { phase: 'offline', mark: 'warning', dismissStops: false, failure: null },
    refusal: { question: 'What follows?', failure: { ok: false, error: 'target_unavailable', errorCode: 'target_unavailable' } },
  };
  function Harness() {
    const anchorRef = React.useRef<React.ComponentRef<typeof View>>(null);
    return (
      <>
        <View ref={anchorRef} />
        <SideQuestionSurface
          sideQuestion={sideQuestion}
          sessionId="session-1"
          serverId={serverId}
          refusalMachineId={machine.id}
          canWrite
          anchorRef={anchorRef}
          onRequestClose={() => {}}
        />
      </>
    );
  }

  try {
    await act(async () => {
      storage.setState({
        machines: { ...machines, [machine.id]: machine },
        machineListByServerId: { ...machineListByServerId, [serverId]: [machine] },
        machineListStatusByServerId: { ...machineListStatusByServerId, [serverId]: 'idle' },
      });
      root.render(<Harness />);
    });
    const failure = () => document.querySelector('[data-testid="session-side-question-failure"]')?.textContent;
    await vi.waitFor(() => expect(failure()).toBeDefined());
    expect(failure()).toBe('MacBook Pro is offline. This question can’t start until it’s back.');
    expect(document.querySelector('[data-testid="session-side-question-title"]')?.textContent).toBe('What follows?');
    const tryAgain = document.querySelector<HTMLButtonElement>('[data-testid="session-side-question-fix-try_again"]');
    expect(tryAgain).not.toBeNull();
    await act(async () => tryAgain?.click());
    expect(retry).toHaveBeenCalledOnce();
  } finally {
    await act(async () => storage.setState({ machines, machineListByServerId, machineListStatusByServerId }));
  }
});

it.each([
  { person: 'a reader', canWrite: false },
  { person: 'somebody who may write', canWrite: true },
])('shows $person the private answer about another person’s Session', async ({ canWrite }) => {
  const previous = storage.getState();
  const serverId = getActiveServerSnapshot().serverId;
  const session = createSessionFixture({ id: `side-question-private-${canWrite}`, serverId });
  const sideQuestion: SessionSideQuestionRun = {
    kind: 'run',
    run: { runId: 'run_private', sidechainId: 'subagent_run_private', question: 'Where is the draft?', machineId: 'my-machine' },
    runState: null, privateAnswer: { runId: 'run_private', text: 'The draft is in the shared checkout.' },
    open: true, openOrigin: 'chip', controlFailure: null,
    status: { phase: 'answered', mark: 'question', dismissStops: false, failure: null },
    setOpen() {}, async dismiss() {}, registerCollapseMotion: () => () => {},
    stop() {}, async askAgain() {}, addToMessage() {}, async promote() { return null; },
  };
  function Harness() {
    const anchorRef = React.useRef<React.ComponentRef<typeof View>>(null);
    return <><View ref={anchorRef} /><SideQuestionSurface sideQuestion={sideQuestion} sessionId={session.id}
      serverId={serverId} canWrite={canWrite} refusalMachineId={null} anchorRef={anchorRef} onRequestClose={() => {}} /></>;
  }
  const has = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) !== null;
  try {
    await act(async () => {
      storage.getState().applySessions([session]);
      storage.getState().applyMessagesLoaded(session.id);
      root.render(<Harness />);
    });
    await vi.waitFor(() => expect(document.querySelector('[data-testid="session-side-question-body"]')?.textContent)
      .toContain('The draft is in the shared checkout.'));
    expect(has('session-side-question-copy')).toBe(true);
    // A Run outside the Session has no side chat to continue in, and only a writer can put its words in the Session.
    expect(has('session-side-question-continue')).toBe(false);
    expect(has('session-side-question-add')).toBe(canWrite);
  } finally {
    await act(async () => root.unmount());
    root = createRoot(container);
    storage.setState(previous);
  }
});

it.each([
  { serverIdentityId: 'srv_side_question_sign_in', fix: 'sign_in' },
  { serverIdentityId: undefined, fix: 'change_runner' },
])('offers $fix after a private Run fails Agent sign-in', async ({ serverIdentityId, fix }) => {
  const previous = storage.getState();
  try {
    await homes.reset();
    push.mockClear();
    const serverId = await homes.addHome({
      name: 'Team Home',
      serverUrl: 'https://side-question-sign-in.test',
      serverIdentityId,
    });
    const session = createSessionFixture({
      id: 'shared-side-question-sign-in', serverId, accessLevel: 'view',
      metadata: { path: '/repo', host: 'session-host', machineId: 'session-owner-machine' },
    });
    const run = { runId: 'run_private_auth', sidechainId: 'subagent_run_private_auth',
      question: 'Where is the draft?', machineId: 'reader-machine' };
    const message = 'Sign in to Codex or choose a Codex account.';
    const runState = ExecutionRunPublicStateSchema.parse({
      runId: run.runId, sidechainId: run.sidechainId, callId: 'call_private_auth',
      intent: 'side_question', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming',
      status: 'failed', startedAtMs: 1, finishedAtMs: 2,
      error: {
        code: SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT,
        message,
        runtimeIssueV1: {
          v: 1, scope: 'primary_session', status: 'failed', occurredAt: 2, agentId: 'codex',
          code: 'provider_endpoint_auth_required', source: 'auth_error', sanitizedPreview: message,
          failureCause: { code: 'provider_endpoint_auth_required', failureReason: 'authentication_required',
            phase: 'thread_open', httpStatus: 401 },
        },
      },
    });
    const sideQuestion: SessionSideQuestionRun = {
      kind: 'run', run, runState, privateAnswer: null, open: true, openOrigin: 'chip', controlFailure: null,
      status: resolveSideQuestionStatus({ unread: false }, { run: runState }),
      setOpen() {}, async dismiss() {}, registerCollapseMotion: () => () => {},
      stop() {}, async askAgain() {}, addToMessage() {}, async promote() { return null; },
    };
    function Harness() {
      const anchorRef = React.useRef<React.ComponentRef<typeof View>>(null);
      return <><View ref={anchorRef} /><SideQuestionSurface sideQuestion={sideQuestion} sessionId={session.id}
        serverId={serverId} canWrite={false} refusalMachineId={null} anchorRef={anchorRef} onRequestClose={() => {}} /></>;
    }

    await act(async () => {
      storage.getState().applySessions([session]);
      root.render(<Harness />);
    });
    await vi.waitFor(() => expect(document.querySelector('[data-testid="session-side-question-failure"]')).toBeTruthy());
    const recovery = document.querySelector<HTMLElement>('[data-testid="session-side-question-fix-' + fix + '"]');
    expect(recovery).toBeTruthy();
    await act(async () => recovery?.click());
    if (serverIdentityId) {
      expect(push).toHaveBeenCalledWith(
        '/(app)/settings/agents/codex?machineId=reader-machine&serverIdentityId=' + serverIdentityId,
      );
    } else {
      expect(push).toHaveBeenCalledWith(expect.stringContaining('/settings/session/resume'));
    }
  } finally {
    await act(async () => root.unmount());
    root = createRoot(container);
    await homes.reset();
    storage.setState(previous);
  }
});

it('copies a Side Question answer only after the person confirms the clipboard Action', async () => {
  const previous = storage.getState();
  platform.os = 'ios';
  let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
  try {
    await homes.reset();
    clipboard.write.mockClear();
    const accountId = 'side-question-copy-owner';
    const serverId = await homes.addHome({ name: 'Clipboard Home', serverUrl: 'https://side-question-copy.test', accountId });
    await homes.selectHomes([serverId]);
    // A copy runs only for a sign-in the connection has admitted.
    connection = await restoreServerAccountForTest({ serverUrl: 'https://side-question-copy.test', accountId, request: homes.request });
    await homes.requireUiApproval(serverId, 'clipboard.write');
    const { ModalProvider } = await import('@/modal');
    const session = createSessionFixture({ id: 'side-question-copy-session', serverId });
    const run = { runId: 'run_copy', sidechainId: 'subagent_run_copy', question: 'Where is the draft?' };
    const answer = 'The draft is in the shared checkout.';
    const sideQuestion: SessionSideQuestionRun = {
      kind: 'run', run, runState: null, privateAnswer: null, open: true, openOrigin: 'chip', controlFailure: null,
      status: { phase: 'answered', mark: 'question', dismissStops: false, failure: null },
      setOpen() {}, async dismiss() {}, registerCollapseMotion: () => () => {},
      stop() {}, async askAgain() {}, addToMessage() {}, async promote() { return null; },
    };
    function Harness() {
      const anchorRef = React.useRef<React.ComponentRef<typeof View>>(null);
      return <><View ref={anchorRef} /><SideQuestionSurface sideQuestion={sideQuestion} sessionId={session.id}
        serverId={serverId} canWrite refusalMachineId={null} anchorRef={anchorRef} onRequestClose={() => {}} /></>;
    }
    await act(async () => {
      storage.getState().applySessions([session]);
      storage.getState().applyMessagesLoaded(session.id);
      storage.getState().applyMessages(session.id, [{
        id: 'side-question-copy-answer', seq: 1, createdAt: 1, localId: null, role: 'agent',
        isSidechain: true, sidechainId: run.sidechainId,
        content: [{ type: 'text', text: answer, uuid: 'side-question-copy-text', parentUUID: null }],
      }]);
      root.render(<ModalProvider><Harness /></ModalProvider>);
    });
    const copy = () => document.querySelector<HTMLButtonElement>('[data-testid="session-side-question-copy"]');
    const dismissReview = () => document.querySelector<HTMLButtonElement>('[data-testid="modal-card-close"]');
    const confirmCopy = () => document.querySelector<HTMLButtonElement>('[data-testid="actions.confirmation-review.decision-approve"]');
    await waitForHomeGovernance(() => expect(copy()?.disabled).toBe(false));
    await act(async () => copy()?.click());
    expect(clipboard.write).not.toHaveBeenCalled();
    await waitForHomeGovernance(() => {
      expect(confirmCopy()).not.toBeNull();
      expect(dismissReview()).not.toBeNull();
    });
    await act(async () => dismissReview()?.click());
    await waitForHomeGovernance(() => expect(confirmCopy()).toBeNull());
    expect(clipboard.write).not.toHaveBeenCalled();

    await act(async () => copy()?.click());
    await waitForHomeGovernance(() => expect(confirmCopy()).not.toBeNull());
    expect(clipboard.write).not.toHaveBeenCalled();
    await act(async () => confirmCopy()?.click());
    await waitForHomeGovernance(() => expect(clipboard.write.mock.calls).toEqual([[answer]]));
  } finally {
    await act(async () => root.unmount());
    root = createRoot(container);
    await connection?.dispose();
    await homes.reset();
    platform.os = 'web';
    storage.setState(previous);
  }
});

describe('bare /btw in a hosted Session on a fresh device', () => {
  const asker = 'side-question-asker';
  const reader = 'side-question-reader';
  const question = 'Where are the draft notes?';
  const answer = 'The notes are in the shared folder.';
  const listTitle = 'A private list title';

  function runRow(runId: string, startedAtMs: number, title: string, promoted = false) {
    const sidechainId = formatExecutionRunTranscriptCallId('side_question', runId);
    const row = ExecutionRunPublicStateSchema.parse({
      runId, callId: sidechainId, sidechainId,
      intent: 'side_question', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming',
      status: 'succeeded', startedAtMs, finishedAtMs: startedAtMs + 1,
      display: { title }, ...(promoted ? { promoted } : {}),
    });
    return { ...row, sidechainId };
  }

  it.each([
    { scenario: 'recalls the newest question and answer', accountId: asker, outcome: 'reopen' },
    { scenario: 'keeps the saved answer and retries an unreadable Run header', accountId: asker, outcome: 'read-failed' },
    { scenario: 'keeps the field when the only Run was promoted', accountId: asker, outcome: 'promoted' },
    { scenario: 'refuses a different Account without looking for an older Run', accountId: reader, outcome: 'foreign' },
    { scenario: 'keeps the field if the Run list is unreachable', accountId: asker, outcome: 'offline' },
    { scenario: 'keeps text typed before the chain arrives', accountId: asker, outcome: 'edited' },
    { scenario: 'keeps the field after text was typed and erased', accountId: asker, outcome: 'erased' },
  ])('$scenario', async ({ accountId, outcome }) => {
    const { socketRpcCodec } = await import('@happier-dev/sync-client');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { executeSessionComposerResolution } = await import('@/sync/domains/input/slashCommands/executeSessionComposerResolution');
    const { resolveSessionComposerSend } = await import('@/sync/domains/input/slashCommands/resolveSessionComposerSend');
    const previous = storage.getState();
    const serverUrl = 'https://side-question-recall.test';
    const sessionId = 'side-question-recall-' + outcome;
    const latest = runRow('run_latest_' + outcome, 20, listTitle, outcome === 'promoted');
    const older = runRow('run_older_' + outcome, 10, 'The older title');
    const latestRef = { runId: latest.runId, startedAtMs: latest.startedAtMs, askerAccountId: asker, question };
    const olderRef = { runId: older.runId, startedAtMs: older.startedAtMs, askerAccountId: accountId,
      question: 'Should I archive the older draft?' };
    const olderAnswer = 'Keep the earlier draft in the archive.';
    const runs = outcome === 'promoted' ? [latest] : [older, latest];
    const chainRequests: string[] = [];
    const listRequested = vi.fn();
    let headerReadable = outcome !== 'read-failed';
    const alert = vi.fn();
    const execute = vi.fn();
    let releaseList!: () => void;
    let releaseChain!: () => void;
    const listReply = new Promise<void>(resolve => { releaseList = resolve; });
    const chainReply = new Promise<void>(resolve => { releaseChain = resolve; });
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const restoreActionLoader = await installRealActionExecutorModuleLoader();
    try {
      await homes.reset();
      const serverId = await homes.addHome({ name: 'Recall Home', serverUrl, accountId });
      await homes.selectHomes([serverId]);
      connection = await restoreServerAccountForTest({
        serverUrl, accountId,
        configureSocket(socket) {
          configureConnectedServerSocketBoundary(socket);
          socket.emitWithAck = async (event: string, payload: unknown) => {
            if (event !== SOCKET_RPC_EVENTS.CALL || !payload || typeof payload !== 'object'
                || !('method' in payload)
                || (payload.method !== sessionId + ':execution.run.list' && payload.method !== sessionId + ':execution.run.get')) {
              return { ok: false, errorCode: 'test_read_not_served', error: 'Test read unavailable' };
            }
            if (!('params' in payload)) throw new Error('Missing Run read parameters');
            if (payload.method === sessionId + ':execution.run.get') {
              if (!headerReadable) return { ok: false, errorCode: 'content_unavailable', error: 'content_unavailable' };
              const request = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, payload.params, payload.method);
              expect(request.params).toMatchObject({ runId: latest.runId });
              return { ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' }, { run: latest }, request.callId) };
            }
            listRequested();
            await listReply;
            if (outcome === 'offline') return { ok: false, errorCode: 'rpc_timeout', error: 'Session host did not answer' };
            const request = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, payload.params, payload.method);
            return { ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' }, { runs }, request.callId) };
          };
        },
        async request(url, init) {
          const path = new URL(String(url));
          if (path.pathname !== '/v1/sessions/' + sessionId + '/messages' || path.searchParams.get('scope') !== 'sidechain') {
            return homes.request(url, init);
          }
          const sidechainId = path.searchParams.get('sidechainId');
          if (!sidechainId) throw new Error('Expected a known chain');
          chainRequests.push(sidechainId);
          await chainReply;
          const row = sidechainId === latest.sidechainId ? latest : older;
          return Response.json({
            messages: [{
              id: 'hidden-' + row.runId, seq: 5, localId: null, sidechainId, createdAt: 20, updatedAt: 20,
              content: { t: 'plain', v: {
                role: 'agent', content: { type: 'acp', agentId: 'claude', data: {
                  type: 'message', message: row === latest ? answer : olderAnswer, sidechainId,
                } },
                meta: { [SIDE_QUESTION_TRANSCRIPT_META_KEY]: row === latest ? latestRef : olderRef },
              } },
            }],
            hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
          });
        },
      });
      const accountLifetime = captureActiveServerAccountScopeLifetime();
      expect(accountLifetime?.scope.accountId).toBe(accountId);
      const session = createSessionFixture({ id: sessionId, serverId: connection.serverId, active: true,
        ...(accountId === reader ? { accessLevel: 'edit' as const } : {}) });
      function Harness() {
        const anchorRef = React.useRef<React.ComponentRef<typeof View>>(null);
        const editedAsk = React.useRef<SessionSideQuestionPresentation | null>(null);
        const sideQuestion = useSessionSideQuestion({ sessionId, accountLifetime, actionExecutor: { execute }, editedAsk });
        const press = () => executeSessionComposerResolution({
          resolved: resolveSessionComposerSend({ input: '/btw', executionRunsEnabled: true, sessionId }),
          sessionId, accountLifetime, agentId: 'claude', permissionMode: 'default', actionExecutor: { execute },
          sideQuestionAskEdit: editedAsk,
          setMessage() {}, clearDraft() {}, trackMessageSent() {}, navigateToRuns() {}, modalAlert: alert,
        });
        return <><button onClick={press}>Send /btw</button><View ref={anchorRef} />
          {sideQuestion && <SideQuestionSurface sideQuestion={sideQuestion} sessionId={sessionId}
            serverId={session.serverId ?? null} canWrite refusalMachineId={null} anchorRef={anchorRef} onRequestClose={() => {}} />}
        </>;
      }
      const input = () => document.querySelector<HTMLInputElement>('[data-testid="session-side-question-ask-input"]');
      const body = () => document.querySelector('[data-testid="session-side-question-body"]');
      const press = () => act(async () => container.querySelector('button')!.click());
      const type = (value: string) => act(async () => {
        const field = input();
        if (!field) throw new Error('Expected the question field');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        storage.getState().applySessions([session]);
        storage.getState().applyMessagesLoaded(sessionId);
        root.render(<Harness />);
      });
      expect(input()).toBeNull();
      expect(storage.getState().sessionMessages[sessionId]?.reducerState.sidechains.size ?? 0).toBe(0);
      expect(listRequested).not.toHaveBeenCalled();
      expect(chainRequests).toEqual([]);

      await press();
      expect(input()?.value).toBe('');
      await vi.waitFor(() => expect(listRequested).toHaveBeenCalledTimes(1));
      await act(async () => releaseList());

      if (outcome === 'promoted' || outcome === 'offline') {
        expect(input()?.value).toBe('');
        expect(chainRequests).toEqual([]);
        if (outcome === 'offline') {
          await press();
          await vi.waitFor(() => expect(listRequested).toHaveBeenCalledTimes(2));
          expect(input()?.value).toBe('');
        }
      } else {
        await vi.waitFor(() => expect(chainRequests).toEqual([latest.sidechainId]));
        if (outcome === 'edited' || outcome === 'erased') {
          await type('My new question');
          expect(input()?.value).toBe('My new question');
          if (outcome === 'erased') await type('');
          expect(listRequested).toHaveBeenCalledTimes(1);
        }
        await act(async () => releaseChain());
        await vi.waitFor(() => expect(
          storage.getState().sessionMessages[sessionId]?.reducerState.sidechains.get(latest.sidechainId),
        ).toEqual([expect.objectContaining({ text: answer, meta: { [SIDE_QUESTION_TRANSCRIPT_META_KEY]: latestRef } })]));
        if (outcome === 'reopen' || outcome === 'read-failed') {
          await vi.waitFor(() => expect(body()?.textContent).toContain(answer));
          expect(body()?.textContent).toContain(question);
          expect(input()).toBeNull();
          if (outcome === 'read-failed') {
            const { t } = await import('@/text');
            await vi.waitFor(() => expect(body()?.textContent).toContain(t('workflows.readState.storageBody')));
            expect(body()?.textContent).not.toContain(t('runs.runDetails.failedWithoutCause'));
            headerReadable = true;
            const retry = body()?.querySelector<HTMLButtonElement>('[data-testid="session-side-question-fix-try_again"]');
            expect(retry).toBeTruthy();
            await act(async () => retry!.click());
          }
          await vi.waitFor(() => expect(body()?.querySelector('[data-testid="session-side-question-continue"]')).toBeTruthy());
          expect(body()?.textContent).toContain(answer);
        } else {
          expect(input()?.value).toBe(outcome === 'edited' ? 'My new question' : '');
          expect(document.body.textContent).not.toContain(question);
          expect(document.body.textContent).not.toContain(answer);
          expect(document.body.textContent).not.toContain(olderRef.question);
          expect(document.body.textContent).not.toContain(olderAnswer);
        }
        expect(chainRequests).toEqual([latest.sidechainId]);
      }
      expect(document.body.textContent).not.toContain(listTitle);
      expect(listRequested).toHaveBeenCalledTimes(outcome === 'offline' ? 2 : 1);
      expect(alert).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    } finally {
      releaseList();
      releaseChain();
      await act(async () => root.unmount());
      root = createRoot(container);
      await connection?.dispose();
      restoreActionLoader();
      await homes.reset();
      storage.setState(previous);
    }
  });
});

function selectText(node: Node, start: number, end: number) {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  document.dispatchEvent(new Event('selectionchange'));
}

describe('Add selection to message', () => {
  function Answer(
    props: Readonly<{ onAdd: (answer: string, selected?: string) => void }>,
  ) {
    const answerRef = React.useRef<React.ComponentRef<typeof View>>(null);
    return (
      <>
        <View ref={answerRef} testID="answer">
          <Text>Use a debounce of 300 ms on the search field.</Text>
        </View>
        <Text testID="outside">The main transcript</Text>
        <SideQuestionAddToMessage
          answerRef={answerRef}
          answer="Use a debounce of 300 ms on the search field."
          onAdd={props.onAdd}
        />
      </>
    );
  }
  const add = () =>
    container.querySelector<HTMLElement>(
      '[data-testid="session-side-question-add"]',
    )!;

  it('flips the label while text inside the answer is selected and adds only that selection', async () => {
    const onAdd = vi.fn();
    await act(async () => root.render(<Answer onAdd={onAdd} />));
    expect(add().textContent).toBe('Add to message');

    const answerText = container.querySelector('[data-testid="answer"]')!
      .firstChild!.firstChild!;
    await act(async () => selectText(answerText, 4, 24));
    expect(add().textContent).toBe('Add selection to message');

    await act(async () => {
      add().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      add().click();
    });
    expect(onAdd).toHaveBeenCalledWith(
      'Use a debounce of 300 ms on the search field.',
      'a debounce of 300 ms',
    );
  });

  it('ignores a selection outside the answer and adds the whole answer', async () => {
    const onAdd = vi.fn();
    await act(async () => root.render(<Answer onAdd={onAdd} />));
    await act(async () =>
      selectText(
        container.querySelector('[data-testid="outside"]')!.firstChild!,
        0,
        8,
      ),
    );
    expect(add().textContent).toBe('Add to message');
    await act(async () => add().click());
    expect(onAdd).toHaveBeenCalledWith(
      'Use a debounce of 300 ms on the search field.',
      undefined,
    );
  });
});

describe('transcript clearance while the desktop surface is open', () => {
  const layout = (height: number) =>
    ({
      nativeEvent: { layout: { x: 0, y: 0, width: 640, height } },
    }) as LayoutChangeEvent;
  let readClearance = () => -1;
  let onLayout: (event: LayoutChangeEvent) => void = () => {};

  function Probe(props: Readonly<{ enabled: boolean }>) {
    onLayout = useSideQuestionTranscriptClearance(props.enabled);
    return null;
  }
  function Reader() {
    const clearance = useSessionCockpitTranscriptBottomClearance();
    readClearance = () => clearance;
    return null;
  }
  const render = (probe: React.ReactNode) =>
    root.render(
      <SessionCockpitChromeRegistryProvider>
        {probe}
        <Reader />
      </SessionCockpitChromeRegistryProvider>,
    );

  it('reserves the surface height plus its gap after the last row, and withdraws it when the surface leaves', async () => {
    await act(async () => render(<Probe enabled />));
    expect(readClearance()).toBe(0);
    await act(async () => onLayout(layout(240)));
    // The surface's own height plus the popover gap to its status row; the composer band itself is unchanged.
    expect(readClearance()).toBe(248);
    await act(async () => onLayout(layout(312)));
    expect(readClearance()).toBe(320);
    await act(async () => render(null));
    expect(readClearance()).toBe(0);
  });

  it('reserves nothing for the phone sheet, which overlays', async () => {
    await act(async () => render(<Probe enabled={false} />));
    await act(async () => onLayout(layout(420)));
    expect(readClearance()).toBe(0);
  });
});
