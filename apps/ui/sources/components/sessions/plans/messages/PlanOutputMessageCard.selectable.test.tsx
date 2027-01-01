import renderer from 'react-test-renderer';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { collectHostText, createDeferred, createSessionFixture, findTestInstanceByTypeContainingText, pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { SessionReadBatchResponseV1Schema, SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { SESSION_CONSUMPTION_REPLACE_EVENT, SessionConsumptionReplaceV1Schema } from '@happier-dev/protocol/sessions';
import { createTestSessionTranscriptSource, renderWithSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';
import { loadPreparedSyncSingletonForTests, loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import type { KvItem } from '@/sync/api/account/apiKv';
import { installSessionMessageCardCommonModuleMocks } from '@/components/sessions/sessionMessageCardTestHelpers';
import type { PlanOutputV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';
import { TODO_LABEL_CATALOG_KEY_V1 } from '@happier-dev/protocol/todos/todoLabelColoursV1';
import type { WorkflowGoalConditionV1 } from '@happier-dev/protocol/workflows/workflowGoalConditionsV1';
import { buildSessionApprovalConsentsHeaderV1, serializeSessionApprovalConsentsBodyV1 } from '@happier-dev/protocol/actions/sessionApprovalConsentsV1';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const readRun = vi.fn<() => unknown>(() => newestPlan(0));
/** What the Session's process answers about the Run. */
const newestPlan = (generatedAtMs: number, runId = 'run_1') => ({
    run: { runId, callId: 'call_1', sidechainId: 'call_1', intent: 'plan',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only', retentionPolicy: 'resumable',
        runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: generatedAtMs },
    structuredMeta: { kind: 'plan_output.v1', payload: { runRef: { runId, callId: 'call_1', backendId: 'codex' },
        generatedAtMs, summary: 'Updated plan', sections: [] } },
});
installDisconnectedServerSocketBoundary(socket => {
    configureConnectedServerSocketBoundary(socket);
    socket.timeout = vi.fn<typeof socket.timeout>(() => socket);
    socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event, payload: unknown) => {
        if (event === SESSION_CONSUMPTION_REPLACE_EVENT) {
            return { ok: true, ...SessionConsumptionReplaceV1Schema.parse(payload) };
        }
        if (event === SOCKET_RPC_EVENTS.CALL && payload && typeof payload === 'object'
            && 'method' in payload && typeof payload.method === 'string'
            && payload.method.endsWith(':execution.run.get')) {
            return { ok: true, result: await readRun() };
        }
        return { v: 1, ok: true, admittedSessionIds: [] };
    });
});

installSessionMessageCardCommonModuleMocks({
    storage: importOriginal => importOriginal(),
    uiText: async () => (await import('@/dev/testkit/mocks/uiText')).createUiTextModuleMock(),
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({
            translate: (key: string, _vars?: any) => {
                if (key === 'session.planOutput.title') return 'Plan';
                if (key === 'stepIn.flow.waitsFor') return `After ${_vars?.name}`;
                if (key === 'session.planOutput.howTested') return 'How it is tested';
                if (key === 'session.planOutput.startWork') return 'Start work';
                if (key === 'session.planOutput.sending') return 'Sending';
                if (key === 'session.planOutput.recommendedBackend') return 'Recommended backend';
                if (key === 'session.planOutput.risks') return 'Risks';
                if (key === 'session.planOutput.milestones') return 'Milestones';
                return String(key);
            },
        });
    },
});

vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
  const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
  const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
  return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});

vi.mock('@/components/ui/popover/Popover', async importOriginal => {
  const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
  return createInlinePopoverModuleMock(importOriginal);
});

const { PlanOutputMessageCard, projectPlanOutputFindText } = await import('./PlanOutputMessageCard');

afterEach(async () => { readRun.mockReset().mockReturnValue(newestPlan(0)); await standardCleanup(); vi.restoreAllMocks(); await homes.reset(); });

async function captureLeadMessage() {
  const { sync } = await import('@/sync/sync');
  return vi.spyOn(sync, 'submitMessage').mockResolvedValue({
    type: 'success', persistence: 'pending', wake: { attempted: false, state: 'not_needed' },
  });
}

describe('PlanOutputMessageCard (selection)', () => {
  it.each(['cold', 'warm'] as const)('uses the active Home Session list across picker opens (%s)', async (start) => {
    await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
    const { sync, syncSwitchServer } = await import('@/sync/sync');
    await syncSwitchServer(null);
    const serverUrl = `https://plan-ordinary-bots-${start}.test`;
    const serverId = await homes.addHome({ name: 'Plan Home', serverUrl, accountId: 'owner', currentAccount: true });
    const { installBrowserRuntimeForTests } = await import('@/dev/testkit/harness/browserRuntimeHarness');
    const { resetLaunchCurtainForTests, finishLaunchCurtain } = await import('@/boot/launchCurtain');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    const { clearRouteAnchorSessionId, setRouteAnchorSessionId } = await import('@/sync/domains/session/sessionSurfaceVisibility');
    const { createPlainSessionByIdResponseFixture, createPlainSessionCurrentProjectionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { storage } = await import('@/sync/domains/state/storage');
    const browser = await installBrowserRuntimeForTests({ url: `${serverUrl}/session/lead?serverId=${serverId}` });
    resetLaunchCurtainForTests();
    browser.document.documentElement.classList.add('launch-planet');
    setRouteAnchorSessionId('lead', serverId);
    try {
      homes.answer(serverId, 'GET /v2/sessions/lead', {
        body: createPlainSessionByIdResponseFixture(createSessionFixture({ id: 'lead' })),
      });
      const bot = createPlainSessionCurrentProjectionRecordFixture({
        id: 'shop-bot', metadata: { path: '/shop', host: 'fixture', name: 'Shop Bot', bot: { kind: 'bot' } },
      });
      homes.answer(serverId, 'GET /v2/sessions', { body: { sessions: [bot], nextCursor: null, hasNext: false } });
      homes.answer(serverId, 'GET /v2/sessions/active', { body: { sessions: [], nextCursor: null, hasNext: false } });
      homes.answer(serverId, 'GET /v1/sessions/lead/messages', {
        body: { messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null },
      });
      const listReads = () => homes.requests.filter(({ method, path, serverId: requestHome }) =>
        method === 'GET' && requestHome === serverId && path.split('?')[0] === '/v2/sessions').length;
      expect(storage.getState().sessions).toEqual({});
      expect(storage.getState().sessionListBotRowsByServerId[serverId]).toBeUndefined();
      const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
      if (!credentials) throw new Error('Home credentials unavailable');
      await restoreConnectionToActiveServer(credentials);

      if (start === 'warm') {
        const release = sync.acquireAccountInventories(['sessions']);
        try {
          await waitForHomeGovernance(() => expect(storage.getState().sessionListBotRowsByServerId[serverId]?.['shop-bot']).toBeTruthy());
        } finally {
          release();
        }
      }

      const screen = await renderScreen(<PlanOutputMessageCard sessionId="lead" serverId={serverId} canSendMessages payload={{
        runRef: { runId: 'run_1', callId: 'call_1', backendId: 'backend_x' },
        generatedAtMs: 10,
        summary: 'Plan with a Bot', sections: [], tasks: [{ id: 'build', title: 'Build' }],
      }} />);
      const picker = 'plan-step-agent:build';
      const botOption = 'plan-step-agent-option:bot:shop-bot';
      await waitForHomeGovernance(() => expect(screen.findByTestId(picker)).toBeTruthy());
      expect(listReads()).toBe(start === 'warm' ? 1 : 0);
      await screen.pressByTestIdAsync(picker);
      await waitForHomeGovernance(() => expect(screen.findByTestId(botOption)).toBeTruthy());
      expect(listReads()).toBe(1);

      await screen.pressByTestIdAsync(botOption);
      await waitForHomeGovernance(() => expect(screen.findByTestId(botOption)).toBeNull());
      await screen.pressByTestIdAsync(picker);
      await waitForHomeGovernance(() => expect(screen.findByTestId(botOption)).toBeTruthy());
      expect(listReads()).toBe(1);
    } finally {
      clearRouteAnchorSessionId('lead');
      finishLaunchCurtain();
      browser.restore();
      resetLaunchCurtainForTests();
    }
  });

  it('decorates the actual summary while leaving the host action label outside Find', async () => {
    const { StructuredFindMessageProvider } = await import('@/components/sessions/transcript/structured/structuredFindText');
    const { TranscriptFindProvider } = await import('@/components/sessions/transcript/find/TranscriptFindContext');
    const { createTranscriptFindRowStore } = await import('@/components/sessions/transcript/find/transcriptFindRowStore');
    const store = createTranscriptFindRowStore();
    const payload: PlanOutputV1 = {
      runRef: { runId: 'run1', callId: 'call1', backendId: 'engine1' },
      generatedAtMs: 123, summary: 'needle summary', sections: [],
    };
    const screen = await renderScreen(
      <TranscriptFindProvider store={store}>
        <StructuredFindMessageProvider messageId="plan-message">
          <PlanOutputMessageCard payload={payload} sessionId="s1" canSendMessages />
        </StructuredFindMessageProvider>
      </TranscriptFindProvider>,
    );
    await act(() => store.publish(new Map([['plan-message', { blocks: [
      { id: 'structured-plan-summary', sourceRanges: [{ start: 0, end: 6, current: true }] },
    ] }]])));
    expect(screen.findAllHostsByTestId('find-match-current').map((node) => node.children.join(''))).toEqual(['needle']);
    expect(screen.findAllHostsByTestId('find-match-all')).toHaveLength(0);
    expect(screen.getTextContent()).toContain('Start work');
    await act(() => store.clear());
    expect(screen.findAllHostsByTestId('find-match-current')).toHaveLength(0);
    expect(screen.getTextContent()).toContain('needle summary');
  });

  it('reopens the Session Goal and its previous assessment in the Plan card', async () => {
    await loadSyncSingletonForTests();
    const serverUrl = 'https://plan-goal.test';
    const serverId = await homes.addHome({ name: 'Goal Home', serverUrl, accountId: 'owner', currentAccount: true });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
    if (!credentials) throw new Error('Home credentials unavailable');
    await restoreConnectionToActiveServer(credentials);
    const { storage } = await import('@/sync/domains/state/storage');
    const { mergeSessionWorkStateMetadataV1, withCheckedCondition, writeSessionGoalCheckAnswersV1,
      writeSessionGoalConditionFieldsV1 } = await import('@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge');
    const condition = { id: 'health', name: 'Current service suite', kind: 'qualitative', words: 'Every service responds',
      caseIds: ['alpha', 'beta'], mustStay: false, proof: 'self' } satisfies WorkflowGoalConditionV1;
    const metadata = mergeSessionWorkStateMetadataV1({
      metadata: createSessionFixture().metadata,
      nextOwned: { v: 1, backendId: 'native', updatedAt: 1, items: [
        { id: 'goal:health', kind: 'goal', origin: 'happier', title: 'Restore service', status: 'active', updatedAt: 1, conditions: [condition] },
      ] },
    });
    const { readSessionWorkStateV1FromMetadata } = await import('@happier-dev/protocol/sessions/work/state/sessionWorkStateV1');
    const revision = readSessionWorkStateV1FromMetadata(metadata)?.items[0]?.revision;
    if (typeof revision !== 'string') throw new Error('Goal without a revision');
    const checked = writeSessionGoalCheckAnswersV1(metadata, { goalId: 'goal:health', revision, answers: [withCheckedCondition({
      conditionId: condition.id, revision, invocation: { runId: 'old-run', invocationRecordId: 'check', invocationAttempt: '1' },
      verdict: 'not_known', coverage: { passed: 1, checked: 1, total: 2 },
    }, condition)] }, 2);
    if (!checked.ok) throw new Error(checked.errorCode);
    const changed = writeSessionGoalConditionFieldsV1(checked.metadata, {
      conditions: [{ ...condition, caseIds: ['alpha'] }], expectedRevision: revision, conditionChangeReason: 'Beta was retired.',
    }, 3);
    if (!changed.ok) throw new Error(changed.errorCode);
    storage.getState().applySessions([createSessionFixture({
      id: 'session-with-goal', serverId, metadata: { ...createSessionFixture().metadata!, ...changed.metadata },
    })]);
    const payload: PlanOutputV1 = {
      runRef: { runId: 'plan-run', callId: 'plan-call', backendId: 'opencode' }, generatedAtMs: 4,
      summary: 'Service plan', sections: [], checks: [{ name: 'Competing plan-only check' }],
    };
    const screen = await renderScreen(<PlanOutputMessageCard payload={payload} sessionId="session-with-goal" serverId={serverId} presentation="page" canSendMessages />);
    expect(screen.getTextContent()).toContain('Current service suite');
    expect(screen.getTextContent()).not.toContain('Competing plan-only check');
    expect(screen.getTextContent()).not.toContain('Beta was retired.');
    await pressTestInstanceAsync(screen.findByTestId('plan-goal-conditions-past')!);
    expect(screen.getTextContent()).toContain('Beta was retired.');

    // A Goal of only a sentence has nothing to check: the plan says how we'll know.
    const sentence = mergeSessionWorkStateMetadataV1({ metadata: createSessionFixture().metadata, nextOwned: { v: 1, backendId: 'native', updatedAt: 1, items: [
      { id: 'goal:only', kind: 'goal', origin: 'happier', title: 'Restore service', status: 'active', updatedAt: 1 },
    ] } });
    storage.getState().applySessions([createSessionFixture({ id: 'session-with-sentence', serverId, metadata: { ...createSessionFixture().metadata!, ...sentence } })]);
    const plain = await renderScreen(<PlanOutputMessageCard payload={payload} sessionId="session-with-sentence" serverId={serverId} presentation="page" canSendMessages />);
    expect(plain.getTextContent()).toContain('Competing plan-only check');

    const shared = await renderWithSessionTranscriptSource(
      <PlanOutputMessageCard payload={payload} sessionId="session-with-goal" serverId={serverId} canSendMessages={false} />,
      createTestSessionTranscriptSource({ sessionId: 'session-with-goal', serverId }),
    );
    expect(shared.getTextContent()).toContain('Competing plan-only check');
    expect(shared.getTextContent()).not.toContain('Current service suite');
    expect(shared.getTextContent()).not.toContain('Beta was retired.');
  });

  it('reads the plan\'s sentences as Markdown', async () => {
    const payload: PlanOutputV1 = {
      runRef: { runId: 'run1', callId: 'call1', backendId: 'engine1' }, generatedAtMs: 123, summary: 'Key it by **route**.',
      sections: [{ title: 'Change', items: ['**Modal:** use `useRouteKey`'] }], risks: ['Needs `RouteKind`'],
      milestones: [{ title: 'First', details: '- **one**\n- two' }], tasks: [{ id: 't1', title: 'Task', details: 'Run `resize`',
        howTested: 'Open the **resulting** file.' }],
    };
    const screen = await renderScreen(<PlanOutputMessageCard payload={payload} sessionId="s1" canSendMessages />);
    const { MarkdownView } = await import('@/components/markdown/MarkdownView');
    expect(screen.findAllByType(MarkdownView).map((node) => node.props.markdown))
      .toEqual(['Key it by **route**.', 'Run `resize`', '**Modal:** use `useRouteKey`', '- **one**\n- two', 'Needs `RouteKind`']);
    expect(screen.getTextContent()).toContain('How it is tested: Open the **resulting** file.');
    expect(projectPlanOutputFindText(payload).filter((block) => block.format === 'markdown')).toHaveLength(5);
  });

  it('projects displayed semantic fields while excluding host action labels from Find', async () => {
    const payload: PlanOutputV1 = {
      runRef: { runId: 'hidden-run', callId: 'hidden-call', backendId: 'hidden-backend' },
      generatedAtMs: 123,
      summary: 'Visible summary',
      sections: Array.from({ length: 11 }, (_, section) => ({
        title: `Section ${section}`,
        items: Array.from({ length: 13 }, (_, item) => `Step ${section}/${item}`),
      })),
      risks: Array.from({ length: 13 }, (_, index) => `Risk ${index}`),
      milestones: Array.from({ length: 13 }, (_, index) => ({ title: `Milestone ${index}`, details: `Details ${index}` })),
      recommendedBackendId: 'happier-session-xgbh192',
      privateMetadata: 'Hidden metadata',
    };
    const blocks = projectPlanOutputFindText(payload, { canSendMessages: true });
    const texts = blocks.map((block) => block.text);
    const screen = await renderScreen(<PlanOutputMessageCard payload={payload} sessionId="s1" canSendMessages />);
    for (const text of texts) expect(screen.getTextContent()).toContain(text);
    expect(texts).toContain('Visible summary');
    expect(texts).toContain('Step 9/11');
    expect(texts).toContain('Risk 11');
    expect(texts).toContain('Details 11');
    expect(texts).not.toContain('happier-session-xgbh192');
    expect(texts).not.toContain('Recommended backend');
    expect(screen.getTextContent()).not.toContain('happier-session-xgbh192');
    expect(screen.getTextContent()).not.toContain('Recommended backend');
    expect(texts).not.toContain('Adopt plan');
    expect(blocks.map((block) => block.id)).not.toContain('structured-plan-adopt');
    expect(projectPlanOutputFindText({ ...payload, summary: 'Adopt plan' })
      .find((block) => block.id === 'structured-plan-summary')?.text).toBe('Adopt plan');
    expect(texts).not.toContain('Section 10');
    expect(texts).not.toContain('Step 0/12');
    expect(texts).not.toContain('Risk 12');
    expect(texts).not.toContain('Details 12');
    expect(texts.join('\n')).not.toContain('hidden-');
    expect(texts).not.toContain('Hidden metadata');
    expect(new Set(blocks.map((block) => block.id)).size).toBe(blocks.length);
    expect(projectPlanOutputFindText(payload, { canSendMessages: false }).map((block) => block.text)).not.toContain('Adopt plan');
    expect(projectPlanOutputFindText(payload, { presentation: 'page' }).map((block) => block.text)).not.toContain('Plan');
  });

  it('shows the catalog name when the plan recommends a known Agent', async () => {
    const payload: PlanOutputV1 = {
      runRef: { runId: 'run1', callId: 'call1', backendId: 'opencode' },
      generatedAtMs: 123, summary: 'Plan summary', sections: [], recommendedBackendId: 'opencode',
    };
    const screen = await renderScreen(<PlanOutputMessageCard payload={payload} sessionId="s1" canSendMessages presentation="page" />);
    expect(screen.getTextContent()).toContain('Recommended backend');
    expect(screen.getTextContent()).toContain('OpenCode');
    expect(screen.getTextContent()).not.toContain('opencode');
  });

  it('finds a writable shared Bot on first open, then reuses the loaded Session list row', async () => {
    await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
    const serverUrl = 'https://plan-cold-bot.test';
    const serverId = await homes.addHome({ name: 'Plan Home', serverUrl, accountId: 'owner', currentAccount: true });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    const { storage } = await import('@/sync/domains/state/storage');
    const { installSessionActionFixture } = await import('@/dev/testkit/harness/sessionActionRpcBoundary');
    const { createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { createPlainSessionWithDisplayRecordFixture } = await import('@/dev/testkit/fixtures/sessionDisplayFixtures');
    const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
    if (!credentials) throw new Error('Home credentials unavailable');
    await restoreConnectionToActiveServer(credentials);
    installSessionActionFixture({ homes, storage, serverId, session: { id: 'lead' } });
    const shared = createSessionFixture({ id: 'shop-bot', serverId, ownerAccountId: 'bot-owner', accessLevel: 'edit' });
    const metadata = { ...shared.metadata!, name: 'Shop Bot', bot: { kind: 'bot' as const } };
    const detail = createPlainSessionByIdResponseFixture({ ...shared, metadata });
    const { displayProjectionV1 } = createPlainSessionWithDisplayRecordFixture({
      id: shared.id, metadata, metadataVersion: shared.metadataVersion,
    });
    if (!displayProjectionV1) throw new Error('Expected the Bot display fixture');
    const { owner: _owner, ...sharedDisplay } = displayProjectionV1;
    const body = { session: { ...detail.session, ownerAccountId: shared.ownerAccountId, displayProjectionV1: sharedDisplay }, observationCursor: 1 };
    SessionReadBatchResponseV1Schema.parse({ results: [{ sessionId: shared.id, detail: { status: 200, body } }] });
    const batchPath = '/v2/sessions/read-batch';
    homes.answer(serverId, `POST ${batchPath}`, { select: input => ({ body: {
      results: SessionReadBatchRequestV1Schema.parse(input).sessionIds.map(sessionId => ({
        sessionId, detail: sessionId === shared.id ? { status: 200, body } : { status: 404, body: { error: 'not_found' } },
      })),
    } }) });
    homes.answer(serverId, 'GET /v2/sessions/shop-bot', { body });
    const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
    const row = buildSessionListRenderableFromSession({ ...shared, metadata: null });
    await act(async () => { storage.getState().applyServerScopedSessionListRows(serverId, [row], { source: 'ordinary', mode: 'append' }); });
    expect(storage.getState().sessionListRowsByServerId[serverId]?.[shared.id]).toMatchObject({
      metadata: null, access: { role: 'recipient', capabilities: { submitAgentInput: true } },
    });
    const screen = await renderScreen(<PlanOutputMessageCard sessionId="lead" serverId={serverId} canSendMessages payload={{
      runRef: { runId: 'run_1', callId: 'call_1', backendId: 'backend_x' },
      generatedAtMs: 10,
      summary: 'Plan with a shared Bot', sections: [], tasks: [{ id: 'build', title: 'Build' }],
    }} />);
    const reads = () => homes.requests.filter(request => request.path === '/v2/sessions/shop-bot'
      || (request.path === batchPath && SessionReadBatchRequestV1Schema.safeParse(request.input).data?.sessionIds.includes(shared.id))).length;
    expect(reads()).toBe(0);
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-step-agent:build')).toBeTruthy());
    await screen.pressByTestIdAsync('plan-step-agent:build');
    await waitForHomeGovernance(() => expect(reads()).toBe(1));
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-step-agent-option:bot:shop-bot')).toBeTruthy());
    await screen.pressByTestIdAsync('plan-step-agent-option:bot:shop-bot');
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-step-agent-option:bot:shop-bot')).toBeNull());
    await screen.pressByTestIdAsync('plan-step-agent:build');
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-step-agent-option:bot:shop-bot')).toBeTruthy());
    expect(reads()).toBe(1);
  });

  it.each([
    { session: 'one’s own Session', accessLevel: undefined },
    { session: 'somebody else’s Session', accessLevel: 'edit' as const },
  ])('saves the Tasks and tells the agent their addresses only in one’s own Session, also after leaving the plan ($session)', async ({ accessLevel }) => {
    await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
    const serverUrl = 'https://plan-adopt-tasks.test';
    const serverId = await homes.addHome({ name: 'Plan Home', serverUrl, accountId: 'owner', currentAccount: true });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    const { storage } = await import('@/sync/domains/state/storage');
    const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
    if (!credentials) throw new Error('Home credentials unavailable');
    await restoreConnectionToActiveServer(credentials);
    const { installSessionActionFixture } = await import('@/dev/testkit/harness/sessionActionRpcBoundary');
    installSessionActionFixture({ homes, storage, serverId, session: {
      id: 's1', ...(accessLevel ? { accessLevel } : {}),
      metadata: { ...createSessionFixture().metadata!, approvalProfileId: 'lead-default' },
    } });
    const emptyQueue = { body: { pending: [], discarded: [], pendingVersion: 1, pendingCount: 0 } };
    homes.answer(serverId, 'GET /v2/sessions/s1/pending?includeDiscarded=1', emptyQueue);
    homes.answer(serverId, 'GET /v2/sessions/s1/pending?includeDiscarded=1&includeNativeAnswers=1', emptyQueue);
    const admission = createDeferred<unknown>();
    readRun.mockReturnValue(admission.promise);
    const leadConsent = serializeSessionApprovalConsentsBodyV1('s1', [
      { actionId: 'tasks.internal.delete', audience: 'agent', mode: 'allowed' },
    ]);
    homes.artifacts(serverId).replaceStoredRow(createPlainArtifactHttpFixture({
      id: 'lead-consent', title: 'Session consent', body: leadConsent,
      header: { title: 'Session consent', ...buildSessionApprovalConsentsHeaderV1('s1') },
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, isDecrypted: true,
    }, 'owner'));
    const readStarted = createDeferred<void>();
    const finishRead = createDeferred<void>();
    const rows = new Map<string, KvItem>();
    const kv = createAccountKvHttpFixture({ rows });
    const answerKv = async (_input: unknown, { url, init }: { url: string; init?: RequestInit }) => {
      const response = await kv.handleFetch(url, init);
      if (!response) throw new Error('Expected KV route');
      for (const key of rows.keys()) {
        if (key === 'todo.index') continue;
        const path = `/v1/tasks/owner/${encodeURIComponent(key.slice('todo.'.length))}`;
        homes.answer(serverId, `GET ${path}`, { status: 404,
          body: { statusCode: 404, error: 'Not Found', message: `Route GET:${path} not found` } });
      }
      return { status: response.status, body: await response.json() };
    };
    homes.answer(serverId, 'POST /v1/kv/bulk', { select: async (input, request) => {
      readStarted.resolve();
      await finishRead.promise;
      return answerKv(input, request);
    } });
    homes.answer(serverId, 'GET /v1/kv', { select: answerKv });
    homes.answer(serverId, `GET /v1/kv/${TODO_LABEL_CATALOG_KEY_V1}`, { select: answerKv });
    homes.answer(serverId, 'POST /v1/kv', { select: answerKv });
    // This Home stores Tasks in KV and has no Task Resource routes.
    homes.answer(serverId, 'GET /v1/tasks', { status: 404,
      body: { statusCode: 404, error: 'Not Found', message: 'Route GET:/v1/tasks not found' } });
    const submitMessageSpy = await captureLeadMessage();
    const tasks = [
      { id: 'implement', title: 'Implement' },
      { id: 'verify', title: 'Verify', blockedBy: ['implement'], baseFromTaskId: 'implement' },
    ];
    const payload = {
      runRef: { runId: 'run_1', callId: 'call_1', backendId: 'backend_x' },
      generatedAtMs: 10,
      summary: 'Do the thing',
      sections: [{ title: 'Steps', items: ['one'] }],
      tasks,
      risks: [],
      milestones: [],
      recommendedBackendId: 'backend_x',
    };
    const screen = await renderScreen(
      <PlanOutputMessageCard payload={payload} sessionId="s1" canSendMessages />,
    );

    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-step-agent:verify')).toBeTruthy());
    await screen.pressByTestIdAsync('plan-step-agent:verify');
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-step-agent-option:person:owner')).toBeTruthy());
    await screen.pressByTestIdAsync('plan-step-agent-option:person:owner');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('shareSheet.you'));
    await screen.pressByTestIdAsync('plan-step-agent:verify');
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-step-agent-option:lead')).toBeTruthy());
    await screen.pressByTestIdAsync('plan-step-agent-option:lead');
    expect(rows.size).toBe(0);
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('session.planOutput.thisChat'));

    await act(async () => {
      await pressTestInstanceAsync(screen.findByTestId('plan-card-start')!);
    });

    try {
      await waitForHomeGovernance(() => expect(readRun).toHaveBeenCalledTimes(1));
      await readStarted.promise;
      expect(rows.size).toBe(0);
      await screen.update(<></>);
    } finally {
      admission.resolve(newestPlan(10));
      finishRead.resolve();
    }
    await waitForHomeGovernance(() => expect(submitMessageSpy).toHaveBeenCalledTimes(1));
    expect(submitMessageSpy.mock.calls[0]?.[0]).toBe('s1');
    expect(submitMessageSpy.mock.calls[0]?.[4]).toMatchObject({ localId: 'plan-start:run_1:10' });
    const submitted = String(submitMessageSpy.mock.calls[0]?.[1] ?? '');
    const [command, body] = submitted.split('\n');
    expect(command).toBe('@happier/plan.adopt');
    const adopted = JSON.parse(body!);
    expect(adopted).toMatchObject({ generatedAtMs: 10, tasks });
    expect(adopted.tasks[1]?.agent).toBe(accessLevel ? undefined : 'lead');
    const writes = homes.requests.filter(request => request.method === 'POST' && request.path === '/v1/kv');
    expect(writes.map(write => write.serverId)).toEqual(accessLevel ? [serverId] : [serverId, serverId]);
    const { mutations } = writes[0]!.input as { mutations: { key: string; value: string }[] };
    const taskRows = mutations.filter(row => row.key !== 'todo.index')
      .map(row => JSON.parse(Buffer.from(row.value, 'base64').toString('utf8')).v);
    const [job, implementation, verification] = taskRows.map((row: { id: string }) => row.id);
    expect(taskRows).toMatchObject([
      { id: expect.stringMatching(/^plan-/), group: true },
      { title: 'Implement', parentId: job },
      { title: 'Verify', parentId: job, blockedBy: [implementation], planWorker: { baseFromTaskId: implementation, agent: 'lead' } },
    ]);
    if (accessLevel) {
      // The Tasks are in this person's list; the agent of somebody else's Session never hears of them.
      for (const id of [job, implementation, verification]) expect(submitted).not.toContain(id);
      expect(adopted).not.toHaveProperty('taskInstructions');
    } else {
      expect(adopted.taskInstructions).toContain('completed');
      expect(adopted).toMatchObject({ jobTaskId: job, taskIds: [
        { planTaskId: 'implement', taskId: implementation },
        { planTaskId: 'verify', taskId: verification },
      ] });
    }
    expect(JSON.stringify(taskRows)).not.toContain('tasks.internal.delete');
    expect(submitted).not.toContain('tasks.internal.delete');
  });

  it.each(['start', 'save'] as const)('says that the plan was replaced before %s can write Tasks or send', async (operation) => {
    await loadSyncSingletonForTests();
    const { installSessionActionFixture } = await import('@/dev/testkit/harness/sessionActionRpcBoundary');
    const { storage } = await import('@/sync/domains/state/storage');
    const serverId = await homes.addHome({ name: 'Plan Home', serverUrl: 'https://plan-refusal.test',
      accountId: 'owner', currentAccount: true });
    const sessionId = 'outdated-plan';
    installSessionActionFixture({ homes, storage, serverId, session: { id: sessionId } });
    readRun.mockReturnValue(newestPlan(20));
    const submit = await captureLeadMessage();
    const navigate = vi.fn<(href: string) => void>();
    const screen = await renderWithSessionTranscriptSource(
      <PlanOutputMessageCard sessionId={sessionId} serverId={serverId} canSendMessages payload={{
        runRef: { runId: 'run_1', callId: 'call_1', backendId: 'codex' },
        generatedAtMs: 10, summary: 'Earlier plan', sections: [], tasks: [{ id: 'check', title: 'Check the plan' }],
      }} />,
      { ...createTestSessionTranscriptSource({ sessionId, serverId, navigate }), kind: 'app' },
    );
    await screen.pressByTestIdAsync(`plan-card-${operation}`);
    await waitForHomeGovernance(() => {
      expect(screen.getTextContent()).toContain('session.planOutput.overtaken');
      expect(screen.findByTestId('plan-card-open-current')).toBeTruthy();
    });
    await screen.pressByTestIdAsync('plan-card-open-current');
    expect(navigate).toHaveBeenCalledWith(
      `/session/${sessionId}/runs/run_1?serverId=${encodeURIComponent(serverId)}`,
    );
    expect(readRun).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
    expect(homes.requests.filter(request => request.method !== 'GET' &&
      (request.path.startsWith('/v1/tasks') || request.path === '/v1/kv'))).toEqual([]);
  });

  it.each([
    { operation: 'start', name: 'the answer is refused', answer: { ok: false, errorCode: 'forbidden', error: 'forbidden' } },
    { operation: 'save', name: 'the answer is refused', answer: { ok: false, errorCode: 'forbidden', error: 'forbidden' } },
    { operation: 'start', name: 'the answer is about another Run', answer: newestPlan(20, 'run_2') },
  ])('saves and sends nothing on $operation when $name, and can be pressed again', async ({ operation, answer }) => {
    await loadSyncSingletonForTests();
    const { installSessionActionFixture } = await import('@/dev/testkit/harness/sessionActionRpcBoundary');
    const { storage } = await import('@/sync/domains/state/storage');
    const serverId = await homes.addHome({ name: 'Plan Home', serverUrl: 'https://plan-unchecked.test',
      accountId: 'owner', currentAccount: true });
    const sessionId = 'unchecked-plan';
    installSessionActionFixture({ homes, storage, serverId, session: { id: sessionId } });
    readRun.mockReturnValue(answer);
    const submit = await captureLeadMessage();
    const screen = await renderScreen(<PlanOutputMessageCard sessionId={sessionId} serverId={serverId} canSendMessages payload={{
      runRef: { runId: 'run_1', callId: 'call_1', backendId: 'codex' }, generatedAtMs: 10, summary: 'This plan', sections: [],
      tasks: [{ id: 'check', title: 'Check the plan' }],
    }} />);
    await screen.pressByTestIdAsync(`plan-card-${operation}`);
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-card-state')?.props.children)
      .toBe('session.planOutput.newestUnknown'));
    expect(submit).not.toHaveBeenCalled();
    expect(homes.requests.filter(request => request.method !== 'GET' &&
      (request.path.startsWith('/v1/tasks') || request.path === '/v1/kv'))).toEqual([]);

    // Once it can be read, the same press finds the plan that another device changed.
    readRun.mockReturnValue(newestPlan(20));
    await screen.pressByTestIdAsync(`plan-card-${operation}`);
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('session.planOutput.overtaken'));
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'this version is the newest', answer: () => newestPlan(10) },
  ])('sends the plan when $name', async ({ answer }) => {
    await loadSyncSingletonForTests();
    const { installSessionActionFixture } = await import('@/dev/testkit/harness/sessionActionRpcBoundary');
    const { storage } = await import('@/sync/domains/state/storage');
    const serverId = await homes.addHome({ name: 'Plan Home', serverUrl: 'https://plan-current.test',
      accountId: 'owner', currentAccount: true });
    const sessionId = 'current-plan';
    installSessionActionFixture({ homes, storage, serverId, session: { id: sessionId } });
    readRun.mockReturnValue(answer());
    const submit = await captureLeadMessage();
    const screen = await renderScreen(<PlanOutputMessageCard sessionId={sessionId} serverId={serverId} canSendMessages payload={{
      runRef: { runId: 'run_1', callId: 'call_1', backendId: 'codex' }, generatedAtMs: 10, summary: 'This plan', sections: [],
    }} />);
    await screen.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(readRun).toHaveBeenCalled();
    expect(screen.getTextContent()).not.toContain('session.planOutput.overtaken');
  });

  it.each([
    { operation: 'start', source: 'Run no longer exists', answer: { ok: false, errorCode: 'execution_run_not_found', error: 'Not found' } },
    { operation: 'start', source: 'Run holds no plan', answer: { run: newestPlan(10).run } },
    { operation: 'save', source: 'Run no longer exists', answer: { ok: false, errorCode: 'execution_run_not_found', error: 'Not found' } },
    { operation: 'save', source: 'Run holds no plan', answer: { run: newestPlan(10).run } },
  ])('keeps the plan readable and does nothing on $operation when the $source', async ({ operation, answer }) => {
    await loadSyncSingletonForTests();
    const { installSessionActionFixture } = await import('@/dev/testkit/harness/sessionActionRpcBoundary');
    const { storage } = await import('@/sync/domains/state/storage');
    const serverId = await homes.addHome({ name: 'Plan Home', serverUrl: 'https://plan-gone.test',
      accountId: 'owner', currentAccount: true });
    const sessionId = 'plan-gone';
    installSessionActionFixture({ homes, storage, serverId, session: { id: sessionId, metadata: null, accessLevel: 'edit', canApprovePermissions: false } });
    readRun.mockReturnValue(answer);
    const submit = await captureLeadMessage();
    const screen = await renderScreen(<PlanOutputMessageCard sessionId={sessionId} serverId={serverId} canSendMessages payload={{
      runRef: { runId: 'run_1', callId: 'call_1', backendId: 'codex' }, generatedAtMs: 10, summary: 'Plan to keep',
      sections: [], tasks: [{ id: 'check', title: 'Check the plan' }],
    }} />);
    await screen.pressByTestIdAsync(`plan-card-${operation}`);
    await waitForHomeGovernance(() => {
      expect(screen.getTextContent()).toContain('session.planOutput.changed');
      expect(screen.getTextContent()).toContain('Plan to keep');
      expect(screen.findByTestId('plan-card-start')).toBeNull();
      expect(screen.findByTestId('plan-card-save')).toBeNull();
    });
    expect(submit).not.toHaveBeenCalled();
    expect(homes.requests.filter(request => request.method !== 'GET' &&
      (request.path.startsWith('/v1/tasks') || request.path === '/v1/kv'))).toEqual([]);
  });

  it.each([false, true])('projects a newer same-Run card and recognizes the prior input turn (%s)', async (started) => {
    const { installSessionActionFixture } = await import('@/dev/testkit/harness/sessionActionRpcBoundary');
    const { storage } = await import('@/sync/domains/state/storage');
    const serverId = await homes.addHome({ name: 'Plan Home', serverUrl: 'https://plan-versions.test',
      accountId: 'owner', currentAccount: true });
    const sessionId = 'plan-versions';
    const old: PlanOutputV1 = { runRef: { runId: 'run_1', callId: 'call_1', backendId: 'codex' },
      generatedAtMs: 10, summary: 'Earlier plan', sections: [] };
    const next = { ...old, generatedAtMs: 20, summary: 'Updated plan' };
    installSessionActionFixture({ homes, storage, serverId, session: {
      id: sessionId, ...(started ? {
        latestTurnAuthorityInput: { turnId: 'work', localId: 'plan-start:run_1:10', observedAt: 15 },
      } : {}),
    } });
    const navigate = vi.fn<(href: string) => void>();
    const screen = await renderWithSessionTranscriptSource(<>
      <PlanOutputMessageCard sessionId={sessionId} serverId={serverId} payload={old} canSendMessages />
      <PlanOutputMessageCard sessionId={sessionId} serverId={serverId} payload={next} canSendMessages />
      <PlanOutputMessageCard sessionId={sessionId} serverId={serverId} canSendMessages
        payload={{ ...old, runRef: { ...old.runRef, runId: 'separate-run' } }} />
    </>, { ...createTestSessionTranscriptSource({ sessionId, serverId, navigate }), kind: 'app' });
    await act(() => {
      storage.getState().applyMessages(sessionId, [{
        id: 'newer', localId: null, createdAt: 20, isSidechain: false, role: 'agent',
        content: [{ type: 'text', text: next.summary, uuid: 'newer', parentUUID: null }],
        meta: { happier: { kind: 'plan_output.v1', payload: next } },
      }]);
    });
    expect(screen.findAllHostsByTestId('plan-card-start')).toHaveLength(2);
    if (started) {
      expect(screen.getTextContent()).toContain('session.askRecord.sent');
      expect(screen.getTextContent()).not.toContain('session.planOutput.overtaken');
    } else {
      expect(screen.getTextContent()).toContain('session.planOutput.overtaken');
      await screen.pressByTestIdAsync('plan-card-open-current');
      expect(navigate).toHaveBeenCalledWith(
        `/session/${sessionId}/message/server%3Anewer?serverId=${encodeURIComponent(serverId)}`,
      );
    }
    expect(readRun).not.toHaveBeenCalled();
  });

  it('repair B names the refused Run offer and closes it on reopen', async () => {
    await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
    const submit = await captureLeadMessage();
    submit.mockResolvedValueOnce({ type: 'success', persistence: 'transcript_committed', wake: { attempted: false, state: 'not_needed' } });
    const { installSessionActionFixture } = await import('@/dev/testkit/harness/sessionActionRpcBoundary');
    const { storage } = await import('@/sync/domains/state/storage');
    const serverId = await homes.addHome({ name: 'Planning Home', serverUrl: 'https://plan-refusal.test',
      serverIdentityId: 'srv_plan_refusal', accountId: 'owner', currentAccount: true });
    const sessionId = 'refused-plan';
    installSessionActionFixture({ homes, storage, serverId, session: { id: sessionId } });
    const element = <PlanOutputMessageCard sessionId={sessionId} serverId={serverId} canSendMessages payload={{
      runRef: { runId: 'test-run', callId: 'call', backendId: 'codex' },
      generatedAtMs: 42, summary: 'The current plan', sections: [],
    }} />;
    readRun.mockReturnValue({ ok: false, errorCode: 'forbidden', error: 'forbidden' });
    const screen = await renderScreen(element);
    await screen.pressByTestIdAsync('plan-card-decline');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('session.planOutput.newestUnknown'));
    expect(submit).not.toHaveBeenCalled();
    readRun.mockReturnValue(newestPlan(42, 'test-run'));
    await screen.pressByTestIdAsync('plan-card-decline');
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0]?.[1]).toMatch(/don't start the work/);
    expect(submit.mock.calls[0]?.[1]).toContain('The current plan');
    expect(submit.mock.calls[0]?.[1]).toContain('plan-start:test-run:42');
    expect(screen.getTextContent()).toContain('session.planOutput.closed');
    const localId = submit.mock.calls[0]?.[4]?.localId ?? '';
    expect(localId).toBe('plan-start:test-run:42');
    await act(() => {
      installSessionActionFixture({ homes, storage, serverId, session: {
        id: sessionId, latestTurnAuthorityInput: { turnId: 'refusal-turn', localId, observedAt: 51 },
      } });
    });
    const { buildSessionMessageByLocalIdPath } = await import('@/sync/api/session/readSessionMessageByLocalId');
    homes.answer(serverId, `GET ${buildSessionMessageByLocalIdPath(sessionId, localId)}`, { body: { message: {
      id: 'refusal', localId, seq: 1, createdAt: 51, updatedAt: 51, messageRole: 'user',
      content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: submit.mock.calls[0]![1] } } },
    } } });

    for (const shown of [await renderScreen(element)]) {
      await waitForHomeGovernance(() => expect(shown.getTextContent()).toContain('session.planOutput.closed'));
      expect(shown.findByTestId('plan-card-start')).toBeNull();
      expect(shown.findByTestId('plan-card-decline')).toBeNull();
    }
  });

  it('repair A preserves an untouched check and accepts changes to the step words', async () => {
    const { projectPlanOutputContent } = await import('./PlanOutputMessageCard');
    const { reviseAuthoredPlan } = await import('./reviseAuthoredPlan');
    const task = { id: 'check', title: 'Verify', details: 'Exercise the result', howTested: 'Run the suite' };
    const plan = { ...newestPlan(10).structuredMeta.payload, tasks: [task] };
    const content = projectPlanOutputContent(plan, true);
    expect(reviseAuthoredPlan(plan, { ...content, text: 'New summary' }).tasks).toEqual([task]);
    expect(reviseAuthoredPlan(plan, { ...content, steps: [{ ...content.steps[0]!, howTested: 'Check the logs' }] }).tasks)
      .toEqual([{ ...task, howTested: 'Check the logs' }]);
  });

  it('repair C reads a queued refusal on reopen and keeps a stale Start from taking Tasks', async () => {
    await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
    const { installSessionActionFixture } = await import('@/dev/testkit/harness/sessionActionRpcBoundary');
    const { storage } = await import('@/sync/domains/state/storage');
    const serverId = await homes.addHome({ name: 'Planning Home', serverUrl: 'https://plan-queued-refusal.test',
      accountId: 'owner', currentAccount: true });
    const sessionId = 'queued-refusal';
    const localId = 'plan-start:run_1:10';
    let queued = false;
    installSessionActionFixture({ homes, storage, serverId, session: { id: sessionId, pendingVersion: 1 } });
    const { pendingQueuePath } = await import('@/sync/api/session/pendingQueuePath');
    const { declinedPlanAnswer } = await import('../offeredPlanAnswer');
    const content = { t: 'plain', v: { role: 'user', content: { type: 'text', text: declinedPlanAnswer() } } };
    const pending = { id: 'pending-refusal', localId, status: 'queued', position: 0, createdAt: 1, updatedAt: 1, content };
    const route = pendingQueuePath(sessionId);
    const answerQueue = { select: () => ({ body: { pending: queued ? [pending] : [], discarded: [],
      pendingVersion: queued ? 2 : 3, pendingCount: Number(queued) } }) };
    homes.answer(serverId, `GET ${route}`, answerQueue);
    homes.answer(serverId, `GET ${route}?includeDiscarded=1`, answerQueue);
    homes.answer(serverId, `GET ${route}?includeDiscarded=1&includeNativeAnswers=1`, answerQueue);
    homes.answer(serverId, `GET ${route}?includeDiscarded=1&includeNativeAnswers=1&reconcileAdmittedStart=1`, answerQueue);
    const submit = await captureLeadMessage();
    const element = <PlanOutputMessageCard sessionId={sessionId} serverId={serverId}
      payload={{ ...newestPlan(10).structuredMeta.payload, tasks: [{ id: 'work', title: 'Do work' }] }} canSendMessages />;
    const stale = await renderScreen(element);
    queued = true;
    await stale.pressByTestIdAsync('plan-card-start');
    const reopened = await renderScreen(element);
    for (const screen of [stale, reopened]) {
      await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('session.pendingActivation.queued.title'));
      expect(screen.findByTestId('plan-card-start')).toBeNull();
    }
    expect(submit).not.toHaveBeenCalled();
    expect(homes.requests.filter(request => request.method !== 'GET' &&
      (request.path.startsWith('/v1/tasks') || request.path === '/v1/kv'))).toEqual([]);
    queued = false;
    await act(() => { installSessionActionFixture({ homes, storage, serverId, session: { id: sessionId, pendingVersion: 3 } }); });
    await waitForHomeGovernance(() => expect(reopened.findByTestId('plan-card-start')).not.toBeNull());
  });

  it('repair D shows sent until it can read the turn, and retries when the observed turn changes', async () => {
    await loadSyncSingletonForTests();
    const { installSessionActionFixture } = await import('@/dev/testkit/harness/sessionActionRpcBoundary');
    const { storage } = await import('@/sync/domains/state/storage');
    const serverId = await homes.addHome({ name: 'Planning Home', serverUrl: 'https://plan-turn-refusal.test',
      accountId: 'owner', currentAccount: true });
    const sessionId = 'unread-refusal';
    const localId = 'plan-start:run_1:10';
    installSessionActionFixture({ homes, storage, serverId, session: { id: sessionId,
      latestTurnAuthorityInput: { turnId: 'first', localId, observedAt: 12 } } });
    const { buildSessionMessageByLocalIdPath } = await import('@/sync/api/session/readSessionMessageByLocalId');
    const path = buildSessionMessageByLocalIdPath(sessionId, localId);
    const failed = createDeferred<void>();
    let failedRead = false;
    homes.answer(serverId, `GET ${path}`, { select: async () => {
      await failed.promise;
      failedRead = true;
      return { status: 503 };
    } });
    const screen = await renderScreen(<PlanOutputMessageCard sessionId={sessionId} serverId={serverId}
      payload={newestPlan(10).structuredMeta.payload} canSendMessages />);
    try {
      expect(screen.getTextContent()).toContain('session.askRecord.sent');
      expect(screen.getTextContent()).not.toContain('session.planOutput.youStarted');
    } finally { failed.resolve(); }
    await waitForHomeGovernance(() => expect(failedRead).toBe(true));
    expect(screen.getTextContent()).toContain('session.askRecord.sent');
    const { declinedPlanAnswer } = await import('../offeredPlanAnswer');
    homes.answer(serverId, `GET ${path}`, { body: { message: { id: 'refusal', localId, seq: 1, createdAt: 15,
      updatedAt: 15, messageRole: 'user', content: { t: 'plain', v: {
        role: 'user', content: { type: 'text', text: declinedPlanAnswer() },
      } } } } });
    await act(() => {
      installSessionActionFixture({ homes, storage, serverId, session: { id: sessionId,
        latestTurnAuthorityInput: { turnId: 'second', localId, observedAt: 15 } } });
    });
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('session.planOutput.closed'));
  });

  it('repair E carries the authored agent, links and other step fields through editing', async () => {
    const { projectPlanOutputContent } = await import('./PlanOutputMessageCard');
    const { reviseAuthoredPlan } = await import('./reviseAuthoredPlan');
    const task = { id: 'verify', title: 'Verify', agent: 'lead' as const, future: 'keep',
      blockedBy: ['write'], baseFromTaskId: 'write', milestoneId: 'release' };
    const plan = { ...newestPlan(10).structuredMeta.payload, tasks: [{ id: 'write', title: 'Write' }, task],
      milestones: [{ id: 'release', title: 'Release' }] };
    const content = projectPlanOutputContent(plan, true);
    expect(reviseAuthoredPlan(plan, { ...content, text: 'Edited summary' }).tasks).toEqual(plan.tasks);
    expect(reviseAuthoredPlan(plan, { ...content, groups: [], steps: content.steps.slice(1) }).tasks)
      .toEqual([{ id: 'verify', title: 'Verify', agent: 'lead', future: 'keep', blockedBy: [] }]);
  });

  it('folds the parts of a step under it, in the list and in the Flow', async () => {
    const parts = ['Mug', 'Vase', 'Teapot', 'Planter', 'Bowl', 'Plate', 'Jug', 'Holder', 'Egg cup', 'Dish'];
    const screen = await renderScreen(<PlanOutputMessageCard sessionId="parts-plan" canSendMessages={false} payload={{
      ...newestPlan(10).structuredMeta.payload,
      tasks: [{ id: 'offer', title: 'Write the offer' }, { id: 'pictures', title: 'Make the pictures', parts, blockedBy: ['offer'] }],
    }} />);
    expect(screen.findByTestId('plan-step-parts:task:offer:title')).toBeNull();
    expect(screen.getTextContent()).not.toContain('Mug');
    await screen.pressByTestIdAsync('plan-step-parts:task:pictures:title');
    for (const part of parts) expect(screen.getTextContent()).toContain(part);
    await screen.pressByTestIdAsync('plan-step-parts:task:pictures:title');
    expect(screen.getTextContent()).not.toContain('Mug');

    await screen.pressByTestIdAsync('plan-card-view-flow');
    const flow = () => screen.getTextContent(screen.findHostByTestId('plan-card-steps:flow')!);
    expect(flow()).toContain('10');
    expect(flow()).not.toContain('Mug');
    await screen.pressByTestIdAsync('plan-card-steps:flow-node-task:pictures:title');
    expect(flow()).toContain('Holder');
    expect(flow()).not.toContain('Egg cup');
    await screen.pressByTestIdAsync('plan-step-parts-more:task:pictures:title');
    expect(flow()).toContain('Egg cup');
    await screen.pressByTestIdAsync('plan-card-steps:flow-node-task:pictures:title');
    expect(flow()).not.toContain('Mug');
  });

  it.each([
    { outside: true, save: true, title: 'session.planOutput.saveAndStart' },
    { outside: true, save: false, title: 'Start work' },
    { outside: false, save: true, title: 'Start work' },
  ])('names Start after what it does (from an outside issue: $outside, Tasks to save: $save)', async ({ outside, save, title }) => {
    const { PlanCard } = await import('../PlanCard');
    const screen = await renderScreen(<PlanCard model={{
      lead: null, options: [], state: { kind: 'waiting' }, primary: 'start',
      content: { text: 'A plan', steps: [], groups: [], watchOut: [], checks: [] },
      ...(outside ? { outsideEntry: { sourceKey: 'linear', entryKey: 'SHOP-42' } as never } : {}),
      onStart: () => {}, ...(save ? { onSave: () => {} } : {}),
    }} />);
    expect(screen.getTextContent(screen.findByTestId('plan-card-start')!)).toBe(title);
  });

  it.each(['closed', 'overtaken'] as const)('offers no Save on a plan that is %s', async kind => {
    const { PlanCard } = await import('../PlanCard');
    const screen = await renderScreen(<PlanCard model={{
      lead: null, options: [], state: { kind }, primary: 'save',
      content: { text: 'A plan', steps: [], groups: [], watchOut: [], checks: [] }, onSave: () => {}, onStart: () => {},
    }} />);
    expect(screen.findByTestId('plan-card-save')).toBeNull();
    expect(screen.findByTestId('plan-card-start')).toBeNull();
  });

  it('repair G leaves independent steps in the list without a Flow switch', async () => {
    const screen = await renderScreen(<PlanOutputMessageCard sessionId="independent-plan" canSendMessages={false}
      payload={{ ...newestPlan(10).structuredMeta.payload, tasks: [{ id: 'work', title: 'Do work' }] }} />);
    expect(screen.getTextContent()).toContain('Do work');
    expect(screen.findByTestId('plan-card-view-flow')).toBeNull();
  });

  it('shows the offered dependency in phone Flow and gives independent steps none', async () => {
    const { Dimensions } = await import('react-native');
    vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 360, height: 640, scale: 2, fontScale: 1 });
    const screen = await renderScreen(<PlanOutputMessageCard sessionId="flow-plan" canSendMessages={false} payload={{
      ...newestPlan(10).structuredMeta.payload,
      tasks: [
        { id: 'check', title: 'Check the result', blockedBy: ['write'], agent: 'lead' },
        { id: 'separate', title: 'Independent step' },
        { id: 'write', title: 'Write the fix' },
      ],
    }} />);
    await screen.pressByTestIdAsync('plan-card-view-flow');
    const flow = screen.findHostByTestId('plan-card-steps:flow')!;
    await act(async () => flow.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 420 } } }));
    const check = screen.findHostByTestId('plan-card-steps:flow-node-task:check:title');
    const independent = screen.findHostByTestId('plan-card-steps:flow-node-task:separate:title');
    expect(check?.props.accessibilityLabel ?? check?.props['aria-label']).toContain('After Write the fix');
    expect(independent?.props.accessibilityLabel ?? independent?.props['aria-label']).toContain('Independent step');
    expect(independent?.props.accessibilityLabel ?? independent?.props['aria-label']).not.toContain('After');
    expect(screen.getTextContent(check!)).toContain('session.planOutput.thisChat');
    await screen.pressByTestIdAsync('plan-card-steps:flow-node-task:check:title');
    expect(screen.getTextContent()).toContain('After Write the fix');
    await screen.pressByTestIdAsync('plan-card-view-list');
    expect(screen.findHostByTestId('plan-card-steps:flow')).toBeNull();
    expect(screen.getTextContent()).toContain('Check the result');
    expect(screen.getTextContent()).toContain('session.planOutput.thisChat');
  });

  it('renders Run checks in the shared PlanCard', async () => {
    const screen = await renderScreen(<PlanOutputMessageCard sessionId="s1" canSendMessages={false} payload={{
      kind: 'plan_output.v1',
      runRef: { runId: 'run_1', callId: 'call_1', backendId: 'claude' },
      generatedAtMs: 10,
      summary: 'Fix the failing check',
      sections: [{ title: 'Reproduce', items: ['Run the suite'] }],
      checks: [{ name: 'Regression suite', measure: 'All pass' }],
    }} />);
    expect(screen.findByTestId('plan-card')).toBeTruthy();
    expect(collectHostText(screen.tree)).toContain('Regression suite');
    expect(screen.findByTestId('plan-card-start')).toBeNull();
  });

  it('shows the observed turn only for this exact plan input, including on reopen', async () => {
    await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
    readRun.mockReturnValue(newestPlan(42, 'test-run'));
    const submit = await captureLeadMessage();
    const { installSessionActionFixture } = await import('@/dev/testkit/harness/sessionActionRpcBoundary');
    const { storage } = await import('@/sync/domains/state/storage');
    const serverId = await homes.addHome({ name: 'Planning Home', serverUrl: 'https://plan-turn.test',
      serverIdentityId: 'srv_plan_turn', accountId: 'owner', currentAccount: true });
    const sessionId = 'plan-turn';
    const element = <PlanOutputMessageCard sessionId={sessionId} serverId={serverId} canSendMessages payload={{
      runRef: { runId: 'test-run', callId: 'call', backendId: 'codex' },
      generatedAtMs: 42, summary: 'The current plan', sections: [],
    }} />;
    installSessionActionFixture({ homes, storage, serverId, session: { id: sessionId } });
    const screen = await renderScreen(element);
    await screen.pressByTestIdAsync('plan-card-start');
    const localId = submit.mock.calls[0]?.[4]?.localId ?? '';
    expect(localId).toBe('plan-start:test-run:42');
    await act(() => {
      installSessionActionFixture({ homes, storage, serverId, session: {
        id: sessionId, latestTurnAuthorityInput: { turnId: 'another-turn', localId: 'plan-start:test-run:41', observedAt: 50 },
      } });
    });
    expect(screen.getTextContent()).toContain('planOutput.startQueued');
    expect(screen.getTextContent()).not.toContain('askRecord.sent');
    await act(() => {
      installSessionActionFixture({ homes, storage, serverId, session: {
        id: sessionId, latestTurnAuthorityInput: { turnId: 'our-turn', localId, observedAt: 51 },
      } });
    });
    expect(screen.getTextContent()).toContain('askRecord.sent');
    expect(screen.findByTestId('plan-card-start')).toBeNull();
    const reopened = await renderScreen(element);
    expect(reopened.getTextContent()).toContain('askRecord.sent');
  });

  it('fails closed if a retained adopt callback is invoked after the transcript becomes read-only', async () => {
    const submitMessageSpy = await captureLeadMessage();
    const payload: any = {
      kind: 'plan_output.v1',
      runRef: { runId: 'run_1' },
      summary: 'Do the thing',
      sections: [{ title: 'Steps', items: ['one'] }],
      risks: [],
      milestones: [],
    };
    const screen = await renderScreen(
      <PlanOutputMessageCard payload={payload} sessionId="s1" canSendMessages />,
    );
    const retainedOnPress = screen.findByTestId('plan-card-start')!.props.onPress;

    await screen.update(
      <PlanOutputMessageCard payload={payload} sessionId="s1" canSendMessages={false} />,
    );
    await act(async () => {
      retainedOnPress();
      await Promise.resolve();
    });

    expect(submitMessageSpy).not.toHaveBeenCalled();
    expect(screen.findByTestId('plan-card-start')).toBeNull();
  });

  it.each([
    'transcript', 'run', 'archived', 'archived without its plan', 'archived partial', 'archived replaced',
    'archived declined', 'archived changed', 'archived unreadable', 'archived queued', 'archived while open',
  ] as const)('handles a plan from the %s on its original Home', async (surface) => {
    await import('fake-indexeddb/auto');
    await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
    const { installSessionActionFixture } = await import('@/dev/testkit/harness/sessionActionRpcBoundary');
    const { createSessionPendingHttpBoundary } = await import('@/dev/testkit/harness/sessionPendingHttpBoundary');
    const { deriveTranscriptInteractionFromSession } = await import('@/utils/sessions/deriveTranscriptInteraction');
    const { storage } = await import('@/sync/domains/state/storage');
    const { renderStructuredMessage } = await import('@/components/sessions/transcript/structured/StructuredMessageBlock');
    const { renderExecutionRunStructuredMeta } = await import('@/components/sessions/runs/renderExecutionRunStructuredMeta');

    const { PENDING_INPUT_PROTOCOL_VERSION_V5 } = await import('@happier-dev/protocol/clientCompatibility/primitives');
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');

    const sessionId = 'same-plan-session';
    const sourceHome = 'srv_plan_source';
    const focusedHome = 'srv_plan_focused';
    const serverId = await homes.addHome({ name: 'Plan Home', serverUrl: 'https://plan-source.test',
      serverIdentityId: sourceHome, accountId: 'plan-owner', currentAccount: true, active: false });
    const focusedId = await homes.addHome({ name: 'Focused Home', serverUrl: 'https://plan-focus.test',
      serverIdentityId: focusedHome, accountId: 'other-owner', currentAccount: true });
    const session = installSessionActionFixture({ homes, storage, serverId, session: {
      id: sessionId, metadata: null, accessLevel: 'edit', canApprovePermissions: false, pendingVersion: 2,
    } });
    installSessionActionFixture({ homes, storage, serverId: focusedId, session: {
      id: sessionId, metadata: null, accessLevel: 'edit', canApprovePermissions: false, pendingVersion: 2,
    } });
    for (const [id, serverIdentityId] of [[serverId, sourceHome], [focusedId, focusedHome]]) {
      const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } });
      features.capabilities.session.pendingInput = { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 };
      homes.answer(id, '/v1/features', { body: features });
      homes.answer(id, '/v1/features/authenticated', { body: features });
      primeServerFeaturesSnapshot({ serverId: id, snapshot: { status: 'ready', features } });
    }
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    const credentials = await TokenStorage.getCredentialsForServerUrl('https://plan-focus.test', { serverId: focusedId });
    if (!credentials) throw new Error('Focused Home credentials unavailable');
    await restoreConnectionToActiveServer(credentials);
    storage.setState(state => ({
      settings: { ...state.settings, sessionMessageSendMode: 'server_pending' },
    }));
    const pending = new Map([serverId, focusedId].map(id => [id, createSessionPendingHttpBoundary(sessionId)] as const));
    const pendingPath = `/v2/sessions/${sessionId}/pending`;
    for (const [id, boundary] of pending) {
      const kv = createAccountKvHttpFixture();
      const answerKv = async (_body: unknown, request: { url: string; init?: RequestInit }) => {
        const response = await kv.handleFetch(request.url, request.init);
        if (!response) throw new Error('Expected the Task KV endpoint');
        return { status: response.status, body: await response.json() };
      };
      homes.answer(id, 'GET /v1/tasks', { status: 404,
        body: { statusCode: 404, error: 'Not Found', message: 'Route GET:/v1/tasks not found' } });
      homes.answer(id, 'GET /v1/kv', { select: answerKv });
      homes.answer(id, 'POST /v1/kv/bulk', { select: answerKv });
      homes.answer(id, 'POST /v1/kv', { select: answerKv });
      homes.answer(id, `GET ${pendingPath}`, { body: { pending: [], discarded: [], pendingVersion: 2, pendingCount: 0 } });
      homes.answer(id, `POST ${pendingPath}`, { select: async (_body, request) => {
        const response = boundary.handle(request.url, request.init);
        if (!response) throw new Error('Expected plan adoption at the Pending endpoint');
        return { status: response.status, body: await response.json() };
      } });
    }

    const meta = { kind: 'plan_output.v1', payload: {
      runRef: { runId: 'run1', callId: 'call1', backendId: 'codex' },
      generatedAtMs: 123, summary: 'Adopt the captured plan',
      sections: [{ title: 'What to do', items: ['Work on the plan'] }],
      risks: Array.from({ length: 13 }, (_, index) => `Check risk ${index}`),
      milestones: [{ title: 'Verify the changed plan', details: 'With the original checklist' }],
      checks: [{ name: 'Exercise the whole plan', measure: 'Every step' }],
      recommendedBackendId: 'codex',
      tasks: [{ id: 'check', title: 'Check the plan' }],
    } satisfies PlanOutputV1 };
    const archived = surface.startsWith('archived');
    if (surface === 'archived partial') meta.payload.tasks = [];
    const runGone = { ok: false, errorCode: 'execution_run_not_found', error: 'Not found' };
    const { run } = newestPlan(123, 'run1');
    readRun.mockReturnValue(surface === 'archived without its plan' ? { run } : archived && surface !== 'archived while open' ? runGone : newestPlan(123, 'run1'));
    const interaction = deriveTranscriptInteractionFromSession(session);
    const card = surface !== 'run'
      ? renderStructuredMessage({ sessionId, serverId, interaction, onJumpToAnchor: () => {},
        message: { id: 'plan-output', kind: 'agent-text', localId: null, createdAt: 123,
          text: '', meta: { happier: meta } } })
      : renderExecutionRunStructuredMeta({ sessionId, serverId, interaction, meta, presentation: 'page' });
    if (surface === 'archived replaced') {
      // The local transcript contains the later result, even though its Run has been deleted.
      storage.setState({ sessions: { ...storage.getState().sessions, [sessionId]: session } });
      storage.getState().applyMessages(sessionId, [{
        id: 'newer', localId: null, createdAt: 124, isSidechain: false, role: 'agent',
        content: [{ type: 'text', text: 'Replacement plan', uuid: 'newer', parentUUID: null }],
        meta: { happier: { ...meta, payload: { ...meta.payload, generatedAtMs: 124, summary: 'Replacement plan' } } },
      }]);
    }
    const screen = await renderScreen(card!);
    if (surface === 'archived replaced') {
      await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('session.planOutput.overtaken'));
      expect(screen.findByTestId('plan-card-save')).toBeNull();
      return;
    }
    if (surface === 'archived while open') {
      await waitForHomeGovernance(() => expect(screen.findByTestId('plan-card-save')).not.toBeNull());
      readRun.mockReturnValue(runGone);
      await screen.pressByTestIdAsync('plan-card-save');
      expect(homes.requests.filter(request => request.method === 'POST' && request.path === '/v1/kv')).toHaveLength(0);
    }
    if (archived) {
      // Nobody changed it: the computer only lost the Run.
      await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('session.planOutput.closed'));
      expect(screen.getTextContent()).not.toContain('session.planOutput.changed');
      expect(screen.getTextContent()).toContain('Adopt the captured plan');
      expect(screen.findByTestId('plan-card-start')).toBeNull();
      if (surface === 'archived' || surface === 'archived without its plan' || surface === 'archived while open') {
        await waitForHomeGovernance(() => expect(screen.findByTestId('plan-card-save')).not.toBeNull());
        await screen.pressByTestIdAsync('plan-card-save');
        await waitForHomeGovernance(() => expect(homes.requests.some(request => request.method === 'POST' && request.path === '/v1/kv')).toBe(true));
      } else if (surface === 'archived partial') {
        expect(screen.findByTestId('plan-card-save')).toBeNull();
      } else {
        await waitForHomeGovernance(() => expect(screen.findByTestId('plan-card-save')).not.toBeNull());
        const { declinedPlanAnswer, changedPlanAnswer } = await import('../offeredPlanAnswer');
        const { buildSessionMessageByLocalIdPath } = await import('@/sync/api/session/readSessionMessageByLocalId');
        const localId = 'plan-start:run1:123';
        const committedPath = buildSessionMessageByLocalIdPath(sessionId, localId);
        const answer = surface === 'archived changed'
          ? changedPlanAnswer('ExitPlanMode', { plan: 'The changed words' })
          : declinedPlanAnswer();
        const content = { t: 'plain', v: { role: 'user', content: { type: 'text', text: answer } } };
        if (surface === 'archived unreadable') {
          homes.answer(serverId, `GET ${committedPath}`, { status: 503, body: {} });
        } else if (surface === 'archived queued') {
          const pendingAnswer = { localId, content, status: 'queued', position: 1, createdAt: 124, updatedAt: 124,
            discardedAt: null, discardedReason: null };
          homes.answer(serverId, `GET ${pendingPath}?includeDiscarded=1`,
            { body: { pending: [pendingAnswer], pendingVersion: 3, pendingCount: 1 } });
        } else {
          homes.answer(serverId, `GET ${committedPath}`, { body: { message: {
            id: 'answered-plan-input', localId, seq: 1, createdAt: 124, updatedAt: 124, messageRole: 'user', content,
          } } });
        }

        await screen.pressByTestIdAsync('plan-card-save');
        const saved = () => homes.requests.filter(request => request.method === 'POST' && request.path === '/v1/kv');
        expect(saved()).toHaveLength(0);
        if (surface === 'archived unreadable') {
          await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('session.planOutput.newestUnknown'));
        } else if (surface === 'archived queued') {
          expect(homes.requests).toContainEqual(expect.objectContaining({
            serverId, method: 'GET', path: `${pendingPath}?includeDiscarded=1`,
          }));
        } else {
          await waitForHomeGovernance(() => expect(screen.findByTestId('plan-card-save')).toBeNull());
          expect(screen.getTextContent()).toContain(surface === 'archived declined'
            ? 'session.planOutput.closed' : 'session.planOutput.changed');
        }
        expect(saved()).toHaveLength(0);
      }
      expect(homes.requests.filter(request => request.method === 'POST' && request.path === pendingPath)).toEqual([]);
      return;
    }
    const editedSummary = 'Start the edited plan';
    const editedTask = 'Check the edited plan';
    const second = surface === 'run' ? await renderScreen(card!) : null;
    if (surface === 'run') {
      await waitForHomeGovernance(() => expect(screen.findByTestId('plan-card-edit')).not.toBeNull());
      await screen.pressByTestIdAsync('plan-card-edit');
      await act(async () => {
        screen.changeTextByTestId('plan-card-edit-text', editedSummary);
        screen.changeTextByTestId('plan-card-edit-step-task:check:title', editedTask);
      });
      await screen.pressByTestIdAsync('plan-card-edit-done');
      await screen.update(<></>);
      await screen.update(card!);
      expect(screen.getTextContent()).toContain(editedSummary);
      expect(screen.getTextContent()).toContain(editedTask);
    }
    await screen.pressByTestIdAsync('plan-card-start');

    await waitForHomeGovernance(() => {
      const deliveries = [...pending].flatMap(([id, boundary]) => [...boundary.enqueued.values()]
        .map(row => ({ id, content: row.content })));
      expect(deliveries, JSON.stringify({
        text: screen.getTextContent(),
        requests: homes.requests.map(({ serverId: id, path, method }) => ({ id, path, method })),
      })).toEqual([{ id: serverId, content: expect.objectContaining({ t: 'plain',
        v: expect.objectContaining({ content: expect.objectContaining({
          text: expect.stringContaining(surface === 'run' ? editedSummary : meta.payload.summary),
        }) }),
      }) }]);
      const writes = homes.requests.filter(request => request.method === 'POST' && request.path === '/v1/kv');
      expect(writes.map(write => write.serverId)).toEqual([serverId]);
    });
    if (second) {
      await waitForHomeGovernance(() => expect(second.getTextContent()).toContain('session.planOutput.startQueued'));
      expect(second.findByTestId('plan-card-start')).toBeNull();
      const deliveryId = 'plan-start:run1:123';
      const source = pending.get(serverId)!;
      await waitForHomeGovernance(() => {
        expect(homes.requests.filter(request => request.method === 'POST' && request.path === pendingPath)).toHaveLength(1);
      });
      expect([...source.enqueued.keys()]).toEqual([deliveryId]);
      const row = source.enqueued.get(deliveryId)!;
      if (row.content.t !== 'plain') throw new Error('Expected the Home to retain a plain input');
      const { content: { text } } = z.object({
        role: z.literal('user'),
        content: z.object({ type: z.literal('text'), text: z.string() }),
      }).parse(row.content.v);
      expect(JSON.parse(text.slice(text.indexOf('\n') + 1))).toMatchObject({
        ...meta.payload, summary: editedSummary, tasks: [{ id: 'check', title: editedTask }],
      });
      const { buildSessionMessageByLocalIdPath } = await import('@/sync/api/session/readSessionMessageByLocalId');
      const committedPath = buildSessionMessageByLocalIdPath(sessionId, deliveryId);
      homes.answer(serverId, `GET ${committedPath}`, { body: { message: {
        id: 'started-plan-input', localId: deliveryId, seq: 1, createdAt: 124, updatedAt: 124,
        messageRole: 'user', content: row.content,
      } } });
      await screen.update(<></>);
      await second.update(<></>);
      const reopened = await renderScreen(card!);
      await waitForHomeGovernance(() => expect(reopened.getTextContent()).toContain('session.planOutput.youStarted'));
      expect(reopened.findByTestId('plan-card-start')).toBeNull();
      const disclosure = reopened.tree.root.findAll(node => node.props.expanded === false && typeof node.props.onPress === 'function')[0];
      await pressTestInstanceAsync(disclosure);
      expect(reopened.getTextContent()).toContain(editedSummary);
      expect(reopened.getTextContent()).toContain(editedTask);
    } else {
      await screen.update(<></>);
      await screen.update(card!);
      await waitForHomeGovernance(() => {
        expect(screen.getTextContent()).toContain('session.planOutput.startQueued');
        expect(screen.findByTestId('plan-card-start')).toBeNull();
        expect(screen.getTextContent()).not.toContain('session.planOutput.overtaken');
        const attempts = homes.requests.filter(request => request.method === 'POST' && request.path === pendingPath);
        expect(attempts.map(({ serverId: id, input }) => [id, input])).toEqual([
          [serverId, expect.objectContaining({ localId: 'plan-start:run1:123' })],
        ]);
        expect([...pending.get(serverId)!.enqueued.keys()]).toEqual(['plan-start:run1:123']);
      });
    }
  });

  it('renders plan content text as selectable (but keeps action label non-selectable)', async () => {
    const payload: any = {
      kind: 'plan_output.v1',
      runRef: null,
      summary: 'Do the thing',
      sections: [{ title: 'Steps', items: ['one', 'two'] }],
      risks: ['risk1'],
      milestones: [{ title: 'm1', details: 'd1' }],
      recommendedBackendId: 'backend_x',
    };

    let tree!: renderer.ReactTestRenderer;
    const screen = await renderScreen(
      <PlanOutputMessageCard payload={payload} sessionId="s1" canSendMessages />,
    );
    tree = screen.tree;

    const findTextNode = (text: string) => findTestInstanceByTypeContainingText(tree, 'Text', text)!;

    expect(findTextNode('Plan').props.selectable).toBe(true);
    const { MarkdownView } = await import('@/components/markdown/MarkdownView');
    const prose = screen.findAllByType(MarkdownView);
    expect(prose.map((node) => node.props.markdown)).toEqual(['Do the thing', 'one', 'two', 'd1', 'risk1']);
    expect(prose.every((node) => node.props.selectable !== false)).toBe(true);
    expect(findTextNode('Steps').props.selectable).toBe(true);

    // Action label: keep taps reliable; selection is not necessary here.
    expect(findTextNode('Start work').props.selectable).not.toBe(true);
  });
});
