import React from 'react';
import { act } from 'react-test-renderer';
import { ApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { OpenApprovalArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';
import type {
  Message,
  ToolCall,
  ToolCallMessage,
} from '@happier-dev/session-core/messages';
import { describe, expect, it } from 'vitest';

import {
  createTestSessionTranscriptSource,
  createSessionFixture,
  pressTestInstanceAsync,
  renderScreen,
  renderWithSessionTranscriptSource,
} from '@/dev/testkit';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// The real shells and the real Script renderer: the detail defaults and the header count are decided by
// their owners (detail-default policy, header text presentation), so nothing here is mocked.
await initializeRealAppRuntimeForTests();
const { ToolView } = await import('./ToolView');
const { ToolTimelineRow } = await import('./ToolTimelineRow');
const { PendingPromptPointer } = await import('../permissions/PendingPromptPointer');
const { ApprovalPromptCard } = await import('../approvals/ApprovalPromptCard');
const { PermissionPromptCard } = await import('../permissions/PermissionPromptCard');
const { PermissionFooter } = await import('../permissions/PermissionFooter');
const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
const { useSessionTranscriptSource } = await import('@/components/sessions/transcript/source/SessionTranscriptSourceContext');
const { storage } = await import('@/sync/domains/state/storage');
const { settingsDefaults } = await import('@/sync/domains/settings/settings');
const { t } = await import('@/text');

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

async function renderCard(tool: ToolCall, messages: Message[]) {
  return renderWithSessionTranscriptSource(
    <ToolView
      tool={tool}
      metadata={null}
      messages={messages}
      sessionId="s1"
      messageId="m1"
      displaySettings={settingsDefaults}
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
