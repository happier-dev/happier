import React from 'react';
import { act } from 'react-test-renderer';
import { ApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { OpenApprovalArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';
import { createReducer, reducer } from '@happier-dev/session-core';
import { HappierUiPlatformProvider } from '@happier-dev/plugin-ui/environment';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { normalizeRawMessage, type NormalizedMessage } from '@happier-dev/session-core/raw';
import type {
  Message,
  ToolCall,
  ToolCallMessage,
} from '@happier-dev/session-core/messages';
import { describe, expect, it, vi } from 'vitest';

import {
  createCodexAppServerToolEventProjector,
} from '../../../../../../../packages/plugins/codex/src/agent/runtime/appServer/projection/toolEvents';

import {
  createTestSessionTranscriptSource,
  createSessionFixture,
  pressTestInstanceAsync,
  renderScreen,
  renderWithSessionTranscriptSource,
} from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// The real shells and the real Script renderer: the detail defaults and the header count are decided by
// their owners (detail-default policy, header text presentation), so nothing here is mocked.
await initializeRealAppRuntimeForTests();
const { ToolView } = await import('./ToolView');
const { ToolTimelineRow } = await import('./ToolTimelineRow');
const { ToolFullView } = await import('./ToolFullView');
const { ToolDetailsPageHeader } = await import('../presentation/ToolDetailsPageHeader');
const { PendingPromptPointer } = await import('../permissions/PendingPromptPointer');
const { ApprovalPromptCard } = await import('../approvals/ApprovalPromptCard');
const { PermissionPromptCard } = await import('../permissions/PermissionPromptCard');
const { PermissionFooter } = await import('../permissions/PermissionFooter');
const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
const { useSessionTranscriptSource } = await import('@/components/sessions/transcript/source/SessionTranscriptSourceContext');
const { storage } = await import('@/sync/domains/state/storage');
const { settingsDefaults } = await import('@/sync/domains/settings/settings');
const { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings, t } = await import('@/text');

function scriptTool(state: ToolCall['state']): ToolCall {
  return {
    id: 'toolu_script',
    name: 'Script',
    state,
    input: {
      code: 'for (const pr of prs) await mcp.github.list_check_runs({ ref: pr.sha });',
      title: 'Check CI on checkout PRs',
    },
    ...(state === 'completed'
      ? {
          result: {
            output: [{ pr: 2481 }],
            stdout: 'Checked 6 pull requests\n',
          },
        }
      : {}),
    createdAt: 10,
    startedAt: 10,
    completedAt: state === 'completed' ? 6_410 : null,
    description: null,
  };
}

// Native Code Mode reports inner calls as correlated transcript children, not as runner records.
const children = (count: number): Message[] =>
  Array.from({ length: count }, (_, index): ToolCallMessage => ({
    kind: 'tool-call',
    id: `child-${index}`,
    localId: null,
    createdAt: 11 + index,
    children: [],
    tool: {
      id: `toolu_child_${index}`,
      name: 'Read',
      state: 'completed',
      input: { file_path: `/repo/pr-${index}.ts` },
      createdAt: 11 + index,
      startedAt: 11 + index,
      completedAt: 12 + index,
      description: null,
    },
  }));

async function renderCard(tool: ToolCall, messages: Message[], displaySettings = settingsDefaults) {
  return renderWithSessionTranscriptSource(
    <ToolView
      tool={tool}
      metadata={null}
      messages={messages}
      sessionId="s1"
      messageId="m1"
      displaySettings={displaySettings}
    />,
    createTestSessionTranscriptSource(),
  );
}

function ScriptPermissionRow({ sessionId, serverId }: { sessionId: string; serverId: string }) {
  const source = useSessionTranscriptSource();
  const messages = source.useMessagesById();
  const message = Object.values(messages).find(message => message.kind === 'tool-call' && message.tool.name === 'Script');
  if (message?.kind !== 'tool-call') return null;
  return <ToolView tool={message.tool} metadata={null} messages={message.children}
    sessionId={sessionId} serverId={serverId} messageId={message.id}
    displaySettings={{ ...settingsDefaults, permissionPromptSurface: 'transcript', toolViewTapAction: 'expand' }} />;
}

describe('Script in the transcript shells', () => {
  it.each([
    { title: 'projected content', stored: false, output: [
      { type: 'input_text', text: 'Script completed\nWall time 0.1 seconds\nOutput:\n' },
      { type: 'input_text', text: 'First returned line' },
      { type: 'input_text', text: 'Second returned line' },
      { type: 'input_image', image_url: 'data:image/png;base64,AA==' },
    ], text: 'Script completed\nFirst returned line\nSecond returned line',
      media: '"image_url": "data:image/png;base64,AA=="' },
    { title: 'stored content from a yielded cell', stored: true, output: [
      [
        { type: 'input_text', text: 'Script running with cell ID 42' },
        { type: 'input_text', text: 'Returned before waiting' },
      ],
      [
        { type: 'input_text', text: 'Script completed' },
        { type: 'input_text', text: 'Returned after waiting' },
      ],
    ], text: 'Script running with cell ID 42\nReturned before waiting\nScript completed\nReturned after waiting' },
    { title: 'ordinary object', stored: false, output: { status: 42 }, text: '{\n  "status": 42\n}' },
    { title: 'ordinary list of records', stored: false, output: [
      { type: 'text', text: 'This is data' },
    ], text: '[\n  {\n    "type": "text",\n    "text": "This is data"\n  }\n]' },
  ])('shows $title in the Script summary and phone details', async ({ stored, output, text, media }) => {
    const callId = 'returned-output';
    const code = 'text("First returned line");';
    const project = createCodexAppServerToolEventProjector().project;
    const raw = (item: Record<string, unknown>) => project({
      method: 'rawResponseItem/completed', scopeId: 'turn', notificationParams: { item },
    });
    const data = stored ? [
      { type: 'tool-call', callId, name: 'Script', input: { code, origin: 'native', cellId: '42' } },
      { type: 'tool-result', callId, output: { output }, isError: false },
    ] : [
      ...raw({ type: 'custom_tool_call', call_id: callId, name: 'exec', input: code }),
      ...raw({ type: 'custom_tool_call_output', call_id: callId, output }),
    ].map(({ sidechainId, ...event }) => sidechainId === null ? event : { ...event, sidechainId });
    const rows = data.map((event, index) => {
      const row = normalizeRawMessage(`returned-${index}`, null, 10 + index, {
        role: 'agent', content: { type: 'acp', agentId: 'codex', data: event },
      }, { seq: index + 1 });
      if (!row) throw new Error('Expected the projected event to be a transcript row');
      return row;
    });
    const { messages } = reducer(createReducer(), rows);
    const message = messages.find(message => message.kind === 'tool-call' && message.tool.id === callId);
    if (message?.kind !== 'tool-call') throw new Error('Expected a Script row');

    const card = await renderCard(message.tool, message.children, {
      ...settingsDefaults, toolViewDetailLevelByToolName: { Script: 'summary' },
    });
    const phone = await renderWithSessionTranscriptSource(
      <HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}>
        <ToolFullView tool={message.tool} messages={message.children} owningMessageId={message.id} metadata={null} />
      </HappierUiPlatformProvider>,
      createTestSessionTranscriptSource(),
    );
    try {
      for (const screen of [card, phone]) {
        const returned = screen.getTextContent(screen.findByTestId('script-view-returned')!);
        expect(returned).toContain(text);
        if (media) expect(returned).toContain(media);
      }
    } finally {
      await card.unmount();
      await phone.unmount();
    }
  });

  it('keeps one parent permission before hydration, after child arrival and while expanded', async () => {
    const previous = storage.getState();
    const serverId = 'script-permission-home';
    const session = createSessionFixture({ id: 'script-permission-session', serverId, active: true,
      agentState: AgentStateSchema.parse({ requests: {
        'child-permission': { tool: 'Bash', arguments: { command: 'pwd' }, createdAt: 1, sidechainId: 'script-call' },
        'unrelated-permission': { tool: 'Bash', arguments: { command: 'ls' }, createdAt: 2, sidechainId: 'another-call' },
      } }),
    });
    const call: NormalizedMessage = {
      id: 'script-message', localId: null, seq: 1, createdAt: 10, role: 'agent', isSidechain: false,
      content: [{ type: 'tool-call', id: 'script-call', name: 'Script', input: { code: 'await tools.bash({ command: "pwd" });' },
        description: null, uuid: 'script-message', parentUUID: null }],
    };
    storage.getState().applySessions([session]);
    storage.getState().applyMessages(session.id, [call]);
    storage.getState().applyMessagesLoaded(session.id);
    const screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId={session.id} serverId={serverId}>
      <ScriptPermissionRow sessionId={session.id} serverId={serverId} />
    </AppSessionTranscriptSourceProvider>);
    const assertSingleParentPrompt = () => {
      const prompts = screen.findAllByType(PermissionPromptCard);
      expect(prompts).toHaveLength(1);
      expect(prompts[0]!.props.request.id).toBe('child-permission');
      expect(screen.findAllByType(PermissionFooter).map(node => node.props.permission.id)).toEqual(['child-permission']);
      return prompts[0];
    };
    try {
      const prompt = assertSingleParentPrompt();
      expect(screen.findAllByTestId('script-view')).toHaveLength(0);
      const child: NormalizedMessage = {
        id: 'child-message', localId: null, seq: 2, createdAt: 11, role: 'agent', isSidechain: true, sidechainId: 'script-call',
        content: [{ type: 'tool-call', id: 'child-permission', name: 'Bash', input: { command: 'pwd' },
          description: null, uuid: 'child-message', parentUUID: null }],
      };
      await act(async () => { storage.getState().applyMessages(session.id, [child]); });
      expect(assertSingleParentPrompt()).toBe(prompt);
      expect(screen.getTextContent()).toContain(t('tools.script.toolCallsCount', { count: 1 }));
      const header = screen.findAll(node => node.props.testID === 'tool-view-header-primary'
        && typeof node.props.onPress === 'function')[0];
      await pressTestInstanceAsync(header!);
      expect(screen.findAllByTestId('script-view').length).toBeGreaterThan(0);
      expect(screen.findByTestId('script-view-calls')).toBeTruthy();
      expect(assertSingleParentPrompt()).toBe(prompt);
    } finally {
      await screen.unmount();
      storage.setState(previous, true);
    }
  });

  it.each([['card', ToolView], ['timeline', ToolTimelineRow]] as const)(
    'shows only the composer pointer for an open child approval or permission in the %s',
    async (_placement, Shell) => {
      const sessionId = 'script-prompts-session';
      const source = createTestSessionTranscriptSource({ sessionId, agentState: AgentStateSchema.parse({
        requests: { 'script-child-permission': { tool: 'Bash', arguments: { command: 'pwd' }, createdAt: 1, sidechainId: 'toolu_script' } },
      }) });
      const request: OpenApprovalArtifactForSession = {
        artifact: { id: 'script-child-approval', header: null },
        approval: ApprovalRequestV1Schema.parse({ v: 1, status: 'open', createdAtMs: 1, updatedAtMs: 1,
          createdBy: { surface: 'agent', sessionId }, actionId: 'session.list', actionArgs: {}, summary: 'List sessions',
          origin: { kind: 'transcript_tool_call', sessionId, parentMessageId: 'script-message', toolCallId: 'script-child-call' },
        }),
      };
      const render = (approvalRequests: OpenApprovalArtifactForSession[]) => (
        <Shell tool={scriptTool('running')} metadata={null} sessionId={sessionId} messageId="script-message"
          approvalRequests={approvalRequests} displaySettings={{ ...settingsDefaults, permissionPromptSurface: 'composer' }} />
      );
      const screen = await renderWithSessionTranscriptSource(render([request]), source);
      try {
        const pointers = () => screen.findAllByType(PendingPromptPointer).map(node => node.props.testID);
        expect(pointers()).toEqual(['approval-pending-pointer']);
        expect(screen.findAllByType(ApprovalPromptCard)).toHaveLength(0);
        await screen.update(render([]));
        expect(pointers()).toEqual(['permission-pending-pointer']);
        expect(screen.findAllByType(PermissionPromptCard)).toHaveLength(0);
      } finally {
        await screen.unmount();
      }
    },
  );

  it.each(['running', 'completed'] as const)(
    'counts native child calls in the collapsed header (%s)',
    async (state) => {
      const screen = await renderCard(scriptTool(state), children(6));
      expect(screen.getTextContent()).toContain(
        t('tools.script.toolCallsCount', { count: 6 }),
      );
      // Collapsed is one line: the body is not mounted.
      expect(screen.findAllByTestId('script-view')).toHaveLength(0);
    },
  );

  it.each(['card', 'timeline', 'details', 'empty', 'cli empty'] as const)(
    'reads Script side-chain rows on demand (%s)', async (placement) => {
      const previous = storage.getState();
      const sessionId = `script-demand-${placement.replaceAll(' ', '-')}`;
      const callId = 'script-demand-call';
      const command = 'git status --short';
      const cli = placement === 'cli empty';
      const empty = placement === 'empty' || cli;
      const response = createDeferred<Response>();
      const requests: string[] = [];
      const connection = await restoreServerAccountForTest({
        serverUrl: 'https://script-demand.example.test',
        request: async (input) => {
          const url = new URL(String(input));
          if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
          if (url.pathname === '/v1/account/encryption/currentness') {
            return Response.json(createPlainAccountEncryptionCurrentnessFixture());
          }
          if (url.pathname === `/v1/sessions/${sessionId}/messages` && url.searchParams.get('scope') === 'sidechain') {
            requests.push(url.searchParams.get('sidechainId') ?? '');
            return response.promise;
          }
          return null;
        },
      });
      const { serverId } = connection;
      const agent = (data: object) => ({ role: 'agent', content: { type: 'acp', agentId: 'codex', data } });
      const parent = [
        normalizeRawMessage('script-call-row', null, 10, agent({
          type: 'tool-call', callId, name: cli ? 'Bash' : 'Script',
          input: cli ? { command: `happier tools run --agent-bridge --code 'return 1;'` } : { code: 'return 1;', origin: 'native' },
        }), { seq: 1 }),
        normalizeRawMessage('script-result-row', null, 6410, agent(cli
          ? { type: 'tool-result', callId, output: { stdout: JSON.stringify({ ok: true, result: [], calls: [] }) }, isError: false }
          : { type: 'tool-result', callId, output: { output: 1 }, isError: false }
        ), { seq: 2 }),
      ];
      // These are stored wire rows. The side-chain rows only enter the App through its HTTP reader.
      const sidechain = [
        { type: 'tool-call', callId: 'inner-command', name: 'Bash', input: { command } },
        { type: 'tool-result', callId: 'inner-command', output: { stdout: 'clean' }, isError: false },
      ].map((data, index) => ({
        id: `script-inner-row-${index}`, seq: index + 3, localId: null, sidechainId: callId,
        content: { t: 'plain', v: agent(data) }, createdAt: 6420 + index, updatedAt: 6420 + index,
      }));
      function StoredScript({ id }: { id: string }) {
        const message = useSessionTranscriptSource().useMessage(id);
        if (message?.kind !== 'tool-call') return null;
        const { tool, children: messages } = message;
        if (placement === 'details') {
          return <ToolFullView tool={tool} messages={messages} owningMessageId={id} metadata={null}
            sessionId={sessionId} serverId={serverId}
            header={(projectedTool) => <ToolDetailsPageHeader tool={projectedTool} metadata={null} />} />;
        }
        const Shell = placement === 'timeline' ? ToolTimelineRow : ToolView;
        return <Shell tool={tool} messages={messages} metadata={null} sessionId={sessionId}
          serverId={serverId} messageId={id} displaySettings={{ ...settingsDefaults, toolViewTapAction: 'expand' }} />;
      }

      let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
      try {
        expect(parent.every(message => message !== null)).toBe(true);
        storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId, encryptionMode: 'plain', active: true })]);
        storage.getState().applyMessages(sessionId, parent.filter(message => message !== null));
        storage.getState().applyMessagesLoaded(sessionId);
        const messageId = Object.values(storage.getState().sessionMessages[sessionId]!.messagesById)
          .find(message => message.kind === 'tool-call' && message.tool.id === callId)?.id;
        expect(messageId).toBeTruthy();
        const mounted = await renderScreen(<AppSessionTranscriptSourceProvider sessionId={sessionId} serverId={serverId}>
          <StoredScript id={messageId!} />
        </AppSessionTranscriptSourceProvider>);
        screen = mounted;
        const headerId = placement === 'timeline' ? 'tool-timeline-row'
          : placement === 'details' ? 'tool-details-header' : 'tool-view-header-primary';
        const headerText = () => mounted.getTextContent(mounted.findByTestId(headerId)!);
        if (placement !== 'details') {
          expect(requests).toEqual([]);
          expect(headerText()).toContain(t('tools.script.title'));
          expect(headerText()).toContain(t('tools.common.elapsedSeconds', { seconds: '6.4' }));
          const pressable = mounted.findAll(node => node.props.testID === headerId && typeof node.props.onPress === 'function')[0];
          await pressTestInstanceAsync(pressable!);
        }
        if (!cli) await vi.waitFor(() => expect(requests).toEqual([callId]));
        expect(mounted.getTextContent()).not.toContain(command);
        if (placement === 'empty') expect(mounted.getTextContent()).toContain(t('common.loading'));
        await act(async () => { response.resolve(Response.json({
          messages: empty ? [] : sidechain, hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
        })); });
        if (empty) {
          await vi.waitFor(() => expect(mounted.getTextContent()).not.toContain(t('common.loading')));
          expect(mounted.getTextContent()).not.toContain(t('session.subagents.details.empty'));
          expect(requests).toEqual(cli ? [] : [callId]);
        } else {
          await vi.waitFor(() => expect(mounted.findByTestId('script-view-calls')).toBeTruthy());
          expect(mounted.getTextContent(mounted.findByTestId('script-view-calls')!)).toContain(command);
          expect(requests).toEqual([callId]);
        }
      } finally {
        if (screen) await screen.unmount();
        response.resolve(Response.json({ messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null }));
        await connection.dispose();
        storage.setState(previous, true);
      }
    },
  );

  const LONG_COMMAND = 'corepack pnpm --filter @happier-dev/app typecheck';
  const withCommand = (): Message[] => children(1).map((message) => message.kind === 'tool-call'
    ? { ...message, tool: { ...message.tool, name: 'Bash', input: { command: LONG_COMMAND } } }
    : message);

  it.each([
    ['compact', 'default'],
    ['full', 'title'],
  ] as const)('names each command on the details page (%s density, %s rows), not in the conversation', async (transcriptDensity, toolViewDetailLevelDefault) => {
    const previous = storage.getState();
    const callsText = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
      screen.getTextContent(screen.findByTestId('script-view-calls')!);
    try {
      await act(async () => {
        storage.setState({ settings: { ...storage.getState().settings, toolViewDetailLevelDefault } });
        storage.getState().applyLocalSettings({ transcriptDensity });
      });
      const page = await renderWithSessionTranscriptSource(
        <ToolFullView tool={scriptTool('completed')} messages={withCommand()} owningMessageId="m1" metadata={null} />,
        createTestSessionTranscriptSource(),
      );
      expect(callsText(page)).toContain(LONG_COMMAND);
      await page.unmount();

      // Opened in full inside the conversation, the same list keeps the conversation's density.
      const card = await renderWithSessionTranscriptSource(
        <ToolView tool={scriptTool('completed')} metadata={null} messages={withCommand()} sessionId="s1" messageId="m1"
          displaySettings={{ ...settingsDefaults, toolViewTapAction: 'expand', toolViewExpandedDetailLevelByToolName: { Script: 'full' } }} />,
        createTestSessionTranscriptSource(),
      );
      const header = card.findAll((node) => node.props.testID === 'tool-view-header-primary'
        && typeof node.props.onPress === 'function')[0];
      await pressTestInstanceAsync(header!);
      expect(callsText(card)).not.toContain(LONG_COMMAND);
      await card.unmount();
    } finally {
      await act(async () => { storage.setState(previous, true); });
    }
  });

  it("writes how long a Script took with the App language's decimal sign", async () => {
    const before = getPreferredLanguage();
    await preloadTranslations('de');
    try {
      await act(async () => { setPreferredLanguageFromSettings('de'); });
      const page = await renderWithSessionTranscriptSource(
        <ToolFullView tool={scriptTool('completed')} owningMessageId="m1" metadata={null}
          header={(tool) => <ToolDetailsPageHeader tool={tool} metadata={null} />} />,
        createTestSessionTranscriptSource(),
      );
      expect(page.getTextContent(page.findByTestId('tool-details-header')!))
        .toContain(t('tools.common.elapsedSeconds', { seconds: '6,4' }));
      await page.unmount();
    } finally {
      await act(async () => { setPreferredLanguageFromSettings(before); });
    }
  });

  it('opens to the summary body in card chrome, never the full source dump', async () => {
    const screen = await renderCard(scriptTool('completed'), children(6));
    const header = screen.findAll(
      (node) =>
        node.props.testID === 'tool-view-header-primary' &&
        typeof node.props.onPress === 'function',
    )[0];
    await pressTestInstanceAsync(header!);

    expect(screen.findAllByTestId('script-view').length).toBeGreaterThan(0);
    expect(
      screen.findAllByTestId('transcript-tool-calls-preview-more').length,
    ).toBeGreaterThan(0);
    expect(
      screen.findAllByTestId('script-view-code-toggle').length,
    ).toBeGreaterThan(0);
    expect(screen.findAllByTestId('script-view-code')).toHaveLength(0);
  });

  it('opens to the same summary body in the activity feed', async () => {
    const screen = await renderWithSessionTranscriptSource(
      <ToolTimelineRow
        tool={scriptTool('completed')}
        metadata={null}
        messages={children(6)}
        sessionId="s1"
        messageId="m1"
        displaySettings={{
          ...settingsDefaults,
          toolViewTimelineFeedDefaultExpanded: true,
        }}
      />,
      createTestSessionTranscriptSource(),
    );
    expect(screen.findAllByTestId('script-view').length).toBeGreaterThan(0);
    expect(
      screen.findAllByTestId('transcript-tool-calls-preview-more').length,
    ).toBeGreaterThan(0);
    expect(screen.findAllByTestId('script-view-code')).toHaveLength(0);
  });

  it('honours a per-tool override to open Script in full', async () => {
    const screen = await renderWithSessionTranscriptSource(
      <ToolView
        tool={scriptTool('completed')}
        metadata={null}
        messages={children(6)}
        sessionId="s1"
        messageId="m1"
        displaySettings={{
          ...settingsDefaults,
          toolViewExpandedDetailLevelByToolName: { Script: 'full' },
        }}
      />,
      createTestSessionTranscriptSource(),
    );
    const header = screen.findAll(
      (node) =>
        node.props.testID === 'tool-view-header-primary' &&
        typeof node.props.onPress === 'function',
    )[0];
    await pressTestInstanceAsync(header!);
    expect(
      screen.findAllByTestId('transcript-tool-calls-preview-more'),
    ).toHaveLength(0);
    expect(screen.findAllByTestId('script-view-code-toggle')).toHaveLength(0);
  });
});
