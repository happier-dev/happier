import React from 'react';
import { StyleSheet } from 'react-native';
import claudeToolFailures from './claudeToolFailureFixtures.json';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDeferred,
  createTestSessionTranscriptSource,
  renderWithSessionTranscriptSource as renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import { createUseSettingMock } from '@/dev/testkit/mocks/storage';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { ApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { formatApprovalStatusLabel } from '@/components/approvals/approvalStatusLabel';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import {
  collectHostText,
  findPressableByText,
  installToolShellCommonModuleMocks,
  makeToolCall,
} from './ToolView.testHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/sync/sync', () => ({
  sync: { ensureSidechainMessagesLoaded: vi.fn() },
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));

const operationRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>(),
  machineRpcWithServerScope: operationRpc,
}));

const approvalNavigation = vi.hoisted(() => ({ push: vi.fn() }));

installToolShellCommonModuleMocks({
  expoRouter: async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: approvalNavigation.push } }).module;
  },
  storage: async (importOriginal) => {
    const { createStorageModuleMock } =
      await import('@/dev/testkit/mocks/storage');
    return createStorageModuleMock({
      importOriginal,
      overrides: {
        useSetting: createUseSettingMock({
          fallback: (key) =>
            key === 'toolViewShowDebugByDefault' ? false : key === 'toolViewTapAction' ? 'expand' : null,
        }),
      },
    });
  },
});

const { getStorage } = await import('@/sync/domains/state/storage');
const {
  getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot,
} = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
const { ToolFullView } = await import('./ToolFullView');
const { ToolTimelineRow } = await import('./ToolTimelineRow');
const { ToolView } = await import('./ToolView');
const { settingsDefaults } = await import('@/sync/domains/settings/settings');
const { SessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/SessionTranscriptSourceContext');

const { ToolInlineBody } = await import('./ToolInlineBody');
const { readDecodedToolResult, resolveToolCallOutcome } = await import('../presentation/resolveToolCallOutcome');
const { resolveToolErrorSummary } = await import('../presentation/resolveToolErrorSummary');
const { ToolDetailsPageHeader } = await import('../presentation/ToolDetailsPageHeader');
const { projectToolFindText } = await import('../../renderers/core/toolDisplayText');

function headerOutcome(screen: Awaited<ReturnType<typeof renderScreen>>): string | undefined {
  return screen.tree.root.findAll((node) => node.props.testID === 'tool-details-outcome'
    && typeof node.props.accessibilityLabel === 'string')[0]?.props.accessibilityLabel;
}

// The recorded shape of a Codex `action_execute` call (QA Bot, session.archive): operands at the top
// level, the transport envelope beside them, and an MCP text result holding the Action's JSON.
const archiveCall = makeToolCall({
  name: 'mcp__happier__action_execute',
  state: 'completed',
  input: {
    actionId: 'session.archive',
    input: { sessionId: 'session-archived-1' },
    _mcp: {
      serverId: 'happier',
      toolId: 'action_execute',
      display: { title: 'MCP: happier action execute' },
    },
    _happier: {
      v: 2,
      protocol: 'acp',
      provider: 'codex',
      rawToolName: 'mcp__happier__action_execute',
      canonicalToolName: 'mcp__happier__action_execute',
    },
    _raw: {
      actionId: 'session.archive',
      input: { sessionId: 'session-archived-1' },
    },
    _acp: {},
    locations: [],
  },
  result: {
    content: [
      {
        type: 'text',
        text: '{"success":true,"sessionId":"session-archived-1","archivedAt":1792557232467}',
      },
    ],
    structuredContent: null,
    _mcp: { serverId: 'happier', toolId: 'action_execute' },
    _happier: {
      v: 2,
      protocol: 'acp',
      provider: 'codex',
      rawToolName: 'mcp__happier__action_execute',
    },
  },
});

// The same call when the Action asked for approval first: the result is the request, not the effect.
const archiveAskedCall = makeToolCall({
  ...archiveCall,
  result: {
    content: [
      {
        type: 'text',
        text: '{"kind":"approval_request_created","artifactId":"approval-1","actionId":"session.archive"}',
      },
    ],
  },
});

// A Create session call the daemon accepted but had not settled when it returned (`type: 'pending'`).
const createSessionPendingCall = makeToolCall({
  name: 'mcp__happier__action_execute',
  state: 'completed',
  input: {
    actionId: 'session.spawn_new',
    input: {
      creationKey: 'fix-r45-auth-helper-20261021-1',
      executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
      directory: { kind: 'path', path: '/home/happier' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      modelSelection: { v: 1, ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-6-luna' }, updatedAt: 0 },
      title: 'Authorization check helper',
      configuration: { permissionIntent: { value: 'default', updatedAtMs: 0 }, mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 }, options: {} },
    },
  },
  result: {
    content: [
      {
        type: 'text',
        text: JSON.stringify(SessionSpawnNewResultV1Schema.parse({ type: 'pending', retryWithSameCreationKey: true,
          outcome: 'accepted', operation: { serverId: 'server-1', machineId: 'machine-1', operationId: 'operation-1' } })),
      },
    ],
  },
});

// WALK19 Claude screenshot payload. The earlier engine replay covers the text-block-only envelope.
const walk19McpFailure = makeToolCall({
  name: claudeToolFailures.mcp.name,
  input: claudeToolFailures.mcp.input,
  state: 'error',
  result: {
    content: claudeToolFailures.mcp.reason,
    tool_use_result: {
      content: `Error: ${claudeToolFailures.mcp.reason}`,
      _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'files' } },
    },
    _happier: claudeToolFailures.mcp.result._happier,
  },
});

describe('WALK19 failed tools', () => {
  it.each(['feed', 'card'] as const)('shows the Claude MCP failure once in the open %s', async (surface) => {
    const props = {
      tool: walk19McpFailure,
      metadata: null,
      displaySettings: { ...settingsDefaults, toolViewTapAction: 'expand' as const, toolViewDetailLevelDefault: 'summary' as const },
    };
    const screen = await renderScreen(surface === 'feed' ? <ToolTimelineRow {...props} /> : <ToolView {...props} />);
    const reason = claudeToolFailures.mcp.reason;
    expect(screen.getTextContent().split(reason)).toHaveLength(2);
    expect(screen.findByTestId('tool-error-body')).toBeNull();

    await screen.pressByTestIdAsync(surface === 'feed' ? 'tool-timeline-row' : 'tool-view-header-primary');
    expect(screen.findByTestId('tool-error-body')).toBeTruthy();
    expect(screen.getTextContent().split(reason)).toHaveLength(2);
    expect(screen.getTextContent()).not.toContain('tool_use_result');
  });

  it('uses the same copyable reason for Find and details and keeps the raw record in Debug', async () => {
    const reason = claudeToolFailures.mcp.reason;
    expect.soft(projectToolFindText(walk19McpFailure).filter(({ text }) => text.includes(reason)).map(({ text }) => text)).toEqual([reason]);

    const screen = await renderScreen(<ToolFullView tool={walk19McpFailure} owningMessageId="failed-tool" />);
    expect.soft(screen.getTextContent().split(reason)).toHaveLength(2);
    expect.soft(screen.getTextContent()).not.toContain('tool_use_result');
    expect.soft(screen.tree.root.findAll((node) => typeof node.type === 'string'
      && node.props.selectable === true && node.props.children === reason)).not.toHaveLength(0);

    await screen.pressByTestIdAsync('tool-details-debug-toggle');
    expect(screen.getTextContent()).toContain('"tool_use_result"');
    expect(screen.getTextContent()).toContain('"io.modelcontextprotocol/serverInfo"');
  });

  it.each([
    { preview: claudeToolFailures.mcp.reason },
    { preview: claudeToolFailures.mcp.reason + 'No rows were returned.' },
    { preview: '' },
  ])('shows the ordered MCP text or the generic error for preview $preview', async ({ preview }) => {
    const parts = preview ? [claudeToolFailures.mcp.reason, 'No rows were returned.'] : [];
    const content = parts.map((text) => ({ type: 'text', text }));
    const tool = makeToolCall({
      ...walk19McpFailure,
      result: { content: preview, tool_use_result: { content, isError: true, _meta: {} } },
    });
    const screen = await renderScreen(<ToolFullView tool={tool} owningMessageId="failed-tool" />);
    expect(screen.getTextContent()).toContain(parts.length ? parts.join('\n') : 'common.error');
    expect(screen.getTextContent()).not.toContain('tool_use_result');
  });

  it.each([
    { surface: 'feed', prefix: '' },
    { surface: 'card', prefix: '' },
    { surface: 'feed', prefix: 'diagnostic\n'.repeat(600) },
  ] as const)('shows one Bash exit reason beside stderr in the open $surface', async ({ surface, prefix }) => {
    const stderr = 'sample command could not read its input';
    const reason = 'Exit code 2';
    const output = `Error: ${reason}\n${prefix}${stderr}`;
    const tool = makeToolCall({
      name: 'Bash',
      state: 'error',
      input: { command: 'sh sample.sh' },
      result: { output, errorMessage: reason },
    });
    const props = {
      tool,
      metadata: null,
      displaySettings: { ...settingsDefaults, toolViewTapAction: 'expand' as const, toolViewDetailLevelDefault: 'title' as const },
    };
    const screen = await renderScreen(surface === 'feed' ? <ToolTimelineRow {...props} /> : <ToolView {...props} />);
    expect(screen.getTextContent().split(reason)).toHaveLength(2);
    await screen.pressByTestIdAsync(surface === 'feed' ? 'tool-timeline-row' : 'tool-view-header-primary');
    expect(screen.getTextContent()).toContain(stderr);
    expect(screen.getTextContent().split(reason)).toHaveLength(2);
    expect(projectToolFindText(tool).filter(({ text }) => text.includes(reason)).map(({ text }) => text))
      .toEqual([output]);
  });
});

describe('ToolFullView as the tool-details page', () => {
  it('explains an unconfirmed helper Stop in the header without displaying the raw result', async () => {
    const code = 'native_helper_stop_unconfirmed';
    const tool = makeToolCall({ name: 'SubAgent', state: 'completed', result: { status: 'unknown', code } });
    const screen = await renderScreen(<ToolFullView tool={tool} owningMessageId="helper"
      header={<ToolDetailsPageHeader tool={tool} metadata={null} />} />);
    expect(headerOutcome(screen)).toBe('toolView.outcome.nativeHelperStopUnconfirmed');
    expect(screen.getTextContent()).not.toContain(code);
  });

  // Failure text substituted in the Claude engine host's recorded MCP and Read frames.
  // Stored results were projected by the SDK extractor, CLI outbound normalizer and App reducer.
  it.each(['mcp', 'read', 'multiline'] as const)('shows the full Claude %s reason once in the open transcript body', async (kind) => {
    const { reason, ...call } = claudeToolFailures[kind];
    const tool = makeToolCall({ ...call, state: 'error' });
    const screen = await renderScreen(<ToolInlineBody mode="timeline" tool={tool}
      normalizedToolName={tool.name} metadata={null} messages={[]} detailLevel="full" setHeaderActions={() => {}} />);
    const body = screen.findByTestId('tool-error-body');
    expect(screen.getTextContent()).toContain(reason);
    expect(screen.getTextContent().split(reason)).toHaveLength(2);
    expect(screen.getTextContent()).not.toContain('"_happier"');
    expect(StyleSheet.flatten(body?.props.style).maxHeight).toBeUndefined();
    expect(resolveToolErrorSummary(tool)).toBe(reason.split('\n')[0]);
  });

  it('moves the MCP reason from the timeline header to the opened body', async () => {
    const { reason, ...call } = claudeToolFailures.mcp;
    const tool = makeToolCall({ ...call, state: 'error' });
    const screen = await renderScreen(<ToolTimelineRow tool={tool} metadata={null} />,
      createTestSessionTranscriptSource());
    expect(screen.getTextContent()).toContain(reason);
    expect(screen.findByTestId('tool-error-body')).toBeNull();

    await screen.pressByTestIdAsync('tool-timeline-row');
    expect(screen.findByTestId('tool-error-body')).toBeTruthy();
    expect(screen.getTextContent().split(reason)).toHaveLength(2);
  });

  it.each(['mcp', 'read'] as const)('shows the Claude %s reason in Open details and retains the record in Debug', async (kind) => {
    const { reason, ...call } = claudeToolFailures[kind];
    const tool = makeToolCall({ ...call, state: 'error' });
    const screen = await renderScreen(<ToolFullView tool={tool} owningMessageId="failed-tool" />);
    expect(screen.getTextContent().split(reason)).toHaveLength(2);
    expect(screen.findByTestId('tool-details-debug-body')).toBeNull();
    expect(screen.getTextContent()).not.toContain('"_happier"');
    await screen.pressByTestIdAsync('tool-details-debug-toggle');
    expect(screen.findByTestId('tool-details-debug-body')).toBeTruthy();
    expect(screen.getTextContent()).toContain('"_happier"');
    expect(screen.getTextContent()).toContain(kind === 'mcp' ? '"_mcp"' : '"tool_use_result"');
  });

  it('keeps structured MCP failure facts in the transcript body and Open details', async () => {
    const tool = makeToolCall({ ...claudeToolFailures.structured, state: 'error' });
    const screen = await renderScreen(<ToolInlineBody mode="timeline" tool={tool}
      normalizedToolName={tool.name} metadata={null} messages={[]} detailLevel="full" setHeaderActions={() => {}} />);
    expect(screen.getTextContent()).toContain('"retryable": false');
    const details = await renderScreen(<ToolFullView tool={tool} owningMessageId="failed-tool" />);
    expect(details.getTextContent()).toContain('"retryable": false');
  });

  it('shows completed ACP text in Open details and retains the record in Debug', async () => {
    const text = '3 rows';
    const tool = makeToolCall({ name: 'other', state: 'completed', result: {
      output: [{ type: 'content', content: { type: 'text', text } }], _acp: { kind: 'other' },
    } });
    const screen = await renderScreen(<ToolFullView tool={tool} owningMessageId="completed-tool" />);
    expect(screen.getTextContent()).toContain(text);
    expect(screen.getTextContent()).not.toContain('_acp');
    expect(screen.getTextContent()).not.toContain('"content"');
    await screen.pressByTestIdAsync('tool-details-debug-toggle');
    expect(screen.getTextContent()).toContain('"_acp"');
  });

  it('shows literal OpenCode output in Open details and keeps the stored result in Debug', async () => {
    const value = '{"text":"3 rows","diagnostic":"schema drift"}';
    const tool = makeToolCall({ name: 'db_query', state: 'completed', result: {
      value,
      _happier: { v: 2, protocol: 'acp', provider: 'opencode', rawToolName: 'db_query', canonicalToolName: 'db_query' },
      _raw: value,
    } });
    const screen = await renderScreen(<ToolFullView tool={tool} owningMessageId="completed-tool" />);
    expect.soft(screen.tree.root.findAll((node) => node.props.code === value)).not.toHaveLength(0);
    expect(screen.getTextContent()).not.toContain('"_raw"');
    await screen.pressByTestIdAsync('tool-details-debug-toggle');
    expect(screen.getTextContent()).toContain('"_raw"');
    expect(screen.getTextContent()).toContain('"_happier"');
  });

  it.each([
    { surface: 'card', level: 'title', openAtMount: false },
    { surface: 'card', level: 'compact', openAtMount: false },
    { surface: 'feed', level: 'default', openAtMount: false },
    { surface: 'feed', level: 'default', openAtMount: true },
    { surface: 'card', level: 'summary', openAtMount: true },
    { surface: 'card', level: 'full', openAtMount: true },
  ] as const)('reads one visible command in $surface at $level (open at mount: $openAtMount)', async ({ surface, level, openAtMount }) => {
    let finishRead: (value: { status: 'available'; result: { stdout: string } }) => void = () => {
      throw new Error('Expected the exact output reader to start');
    };
    const loadToolOutput = vi.fn(() => new Promise<{ status: 'available'; result: { stdout: string } }>(resolve => { finishRead = resolve; }));
    const source = {
      ...createTestSessionTranscriptSource({ sessionId: 's1',
        authorship: { viewerScope: { serverId: 'home-1', accountId: 'viewer' }, hasOtherNamedCollaborator: false } }),
      loadToolOutput,
      useConnectionState: () => 'live' as const,
    };
    const tool = makeToolCall({ id: 'shell-read', name: 'Bash', state: 'error', input: { command: 'echo click-command-row' },
      result: { exitCode: 2, errorMessage: 'retained failure reason' }, toolOutputMessageId: 'shell-read-result',
      toolOutputAvailability: { status: 'available' } });
    const detailsSource = { ...source, loadToolOutput: () => loadToolOutput() };
    function row(current: typeof tool) {
      const displaySettings = { ...settingsDefaults, toolViewTapAction: 'expand',
        toolViewDetailLevelDefault: level, toolViewTimelineFeedDefaultExpanded: surface === 'feed' && openAtMount } as const;
      const props = { tool: current, metadata: null, displaySettings, messageId: 'call-row', sessionId: source.sessionId };
      return surface === 'card' ? <ToolView {...props} /> : <ToolTimelineRow {...props} />;
    }
    const neighbor = { ...tool, id: 'shell-neighbor', toolOutputMessageId: 'shell-neighbor-result' };
    const screen = await renderScreen(<>{row(tool)}{openAtMount ? null : row(neighbor)}</>, source);
    expect(screen.getTextContent()).toContain('retained failure reason');
    if (!openAtMount) {
      expect(loadToolOutput).not.toHaveBeenCalled();
      await screen.update(<>{row(tool)}{null}</>);
      await screen.pressByTestIdAsync(surface === 'card' ? 'tool-view-header-primary' : 'tool-timeline-row');
    }
    expect(loadToolOutput).toHaveBeenCalledTimes(1);
    expect(screen.getTextContent()).toContain('common.loading');
    await screen.update(<>{row(tool)}<SessionTranscriptSourceProvider source={detailsSource}>
      <ToolFullView tool={tool} owningMessageId="call-row" />
    </SessionTranscriptSourceProvider></>);
    expect(loadToolOutput).toHaveBeenCalledTimes(1);

    await act(async () => finishRead({ status: 'available', result: { stdout: 'one detached command output' } }));
    expect(screen.getTextContent()).toContain('one detached command output');
    const expiredTool = { ...tool, toolOutputAvailability: { status: 'expired', days: 30 } as const };
    await screen.update(<>{row(expiredTool)}{null}</>);
    expect(screen.getTextContent()).toContain('retained failure reason');
    expect(screen.getTextContent()).toContain('tools.fullView.outputExpired(days=30)');
    expect(screen.getTextContent()).not.toContain('one detached command output');
    await screen.update(<ToolFullView tool={expiredTool} owningMessageId="call-row" />);
    expect(screen.getTextContent()).toContain('retained failure reason');
    expect(screen.findByTestId('tool-details-result-expired')).toBeTruthy();
    expect(loadToolOutput).toHaveBeenCalledTimes(1);
  });

  it('reopens the exact Shell result on reconnect and drops expired output behind the cursor', async () => {
    let connection: 'live' | 'offline' = 'live';
    let expired = false;
    const loadToolOutput = vi.fn(async ({ messageId }: { messageId: string }) => {
      expect(messageId).toBe('shell-result-row');
      return expired ? { status: 'expired', days: 7 } as const
        : { status: 'available', result: { exitCode: 0, stdout: 'detached fixture stdout' } } as const;
    });
    const source = {
      ...createTestSessionTranscriptSource({ sessionId: 's1',
        authorship: { viewerScope: { serverId: 'home-1', accountId: 'viewer' }, hasOtherNamedCollaborator: false } }),
      loadToolOutput,
      useConnectionState: () => connection,
    };
    const tool = makeToolCall({ id: 'shell-use', name: 'Bash', state: 'completed', input: { command: 'echo fixture' },
      result: { exitCode: 0 }, toolOutputMessageId: 'shell-result-row', toolOutputAvailability: { status: 'available' } });
    const screen = await renderScreen(<ToolFullView tool={tool} owningMessageId="shell-call-row" />, source);
    await act(async () => {});
    expect(loadToolOutput).toHaveBeenCalledTimes(1);
    expect(screen.getTextContent()).toContain('detached fixture stdout');
    connection = 'offline';
    await screen.update(<ToolFullView tool={tool} owningMessageId="shell-call-row" />);
    expect(screen.getTextContent()).not.toContain('detached fixture stdout');
    expect(loadToolOutput).toHaveBeenCalledTimes(1);
    expired = true;
    connection = 'live';
    await screen.update(<ToolFullView tool={tool} owningMessageId="shell-call-row" />);
    await act(async () => {});
    expect(screen.getTextContent()).not.toContain('detached fixture stdout');
    expect(screen.findByTestId('tool-details-result-expired')).toBeTruthy();
    expect(loadToolOutput).toHaveBeenCalledTimes(2);
    await screen.update(<ToolFullView tool={{ ...tool, toolOutputAvailability: { status: 'expired', days: 7 } }}
      owningMessageId="shell-call-row" />);
    expect(loadToolOutput).toHaveBeenCalledTimes(2);
  });

  it('replaces expired Shell output in the details page and in Debug', async () => {
    const tool = makeToolCall({
      name: 'Bash', state: 'completed', input: { command: 'echo retained-command' },
      result: { stdout: 'stale-output-sentinel', exitCode: 0 },
      toolOutputAvailability: { status: 'expired', days: 30 },
    });
    const screen = await renderScreen(<ToolFullView tool={tool} owningMessageId="shell-expired" />);
    expect(screen.findByTestId('tool-details-result-expired')).toBeTruthy();
    expect(screen.getTextContent()).toContain('retained-command');
    await screen.pressByTestIdAsync('tool-details-debug-toggle');
    expect(screen.getTextContent()).not.toContain('stale-output-sentinel');
  });

  it.each(['denied', 'canceled'] as const)('keeps the Shell %s decision quiet in details and its header', async (status) => {
    const tool = makeToolCall({ name: 'Bash', state: 'error', result: { error: 'Terminal permission outcome' },
      permission: { id: 'shell-permission', status, decision: status === 'denied' ? 'denied' : 'abort',
        ...(status === 'denied' ? { decisionActor: { kind: 'accountUser', accountId: 'owner', relationship: 'owner' } as const } : {}) },
    });
    const screen = await renderScreen(<ToolFullView tool={tool} owningMessageId="shell-decision" sessionId="s1"
      header={<ToolDetailsPageHeader tool={tool} metadata={null} />} />);
    const label = formatApprovalStatusLabel(status === 'denied' ? 'rejected' : 'canceled');
    expect(headerOutcome(screen)).toBe(label);
    expect(collectHostText(screen.tree).join('\n')).toContain(label);
    expect(screen.findByTestId('tool-error-body')).toBeNull();
  });

  it('presents contextual Session operands without inventing a value for malformed input', async () => {
    for (const [input, sessionId, expectedSession] of [
      [{}, 'originating-session', 'originating-session'],
      [{ sessionId: 'explicit-other-session' }, 'originating-session', 'explicit-other-session'],
      [{ sessionId: null }, 'originating-session', null],
      [{}, undefined, null],
    ] as const) {
      const tool = makeToolCall({
        name: 'mcp__happier__action_execute', state: 'completed', result: null,
        input: { actionId: 'session.capabilities.set', input: { kind: 'native_skill', id: 'pdf', state: 'on', ...input } },
      });
      const screen = await renderScreen(<ToolFullView tool={tool} owningMessageId="contextual-call" sessionId={sessionId} />);
      const warnings = screen.tree.root.findAllByProps({ testID: 'approvals.unrepresentable-details' });
      if (expectedSession) {
        expect(warnings).toHaveLength(0);
        await screen.pressByTestIdAsync('approvals.technical-details.header');
        expect(collectHostText(screen.tree).join('\n')).toContain(expectedSession);
      } else {
        // A completed call is history: no approval advice, and no Session value invented for it.
        expect(warnings).toHaveLength(0);
        expect(collectHostText(screen.tree).join('\n')).not.toContain('originating-session');
      }
      await screen.unmount();
    }
  });

  it('updates the approval link from pending to the matched rejected or canceled outcome', async () => {
    const page = (declinedApproval: 'rejected' | 'canceled' | null) => (
      <ToolFullView tool={archiveAskedCall} owningMessageId="tool-message-2" sessionId="s1" serverId="home-1"
        declinedApproval={declinedApproval}
        header={<ToolDetailsPageHeader tool={archiveAskedCall} metadata={null} declinedApproval={declinedApproval} />} />
    );
    const screen = await renderScreen(page(null));
    expect(collectHostText(screen.tree).join('\n')).toContain('toolView.approvalRequested.title');
    for (const disposition of ['rejected', 'canceled'] as const) {
      await screen.update(page(disposition));
      expect(headerOutcome(screen)).toBe(formatApprovalStatusLabel(disposition));
      const visible = collectHostText(screen.tree).join('\n');
      expect(visible).toContain(formatApprovalStatusLabel(disposition));
      // A person's rejection or a cancel is not Happier refusing the call: the row says only the request's outcome.
      expect(visible).not.toContain('toolView.actionOutcome.refusedReason');
      expect(visible).not.toContain('toolView.approvalRequested.title');
      expect(visible).not.toContain('toolView.approvalRequested.description');
      const link = screen.tree.root.findAll((node) => node.props.testID === 'tool-details-approval-request'
        && typeof node.props.onPress === 'function')[0];
      expect(link).toBeDefined();
      await act(async () => { link!.props.onPress(); });
      expect(approvalNavigation.push).toHaveBeenLastCalledWith(buildApprovalHref('approval-1', 'home-1', undefined, 's1'));
    }
  });

  it('updates the Result link from the exact approval receipt as its terminal status becomes known', async () => {
    const artifactId = 'approval-1';
    const serverId = 'home-1';
    const store = getStorage();
    const previousArtifacts = store.getState().artifacts;
    const screen = await renderScreen(<ToolFullView tool={archiveAskedCall} owningMessageId="tool-message-2"
      sessionId="s1" serverId={serverId} />);
    const resultText = () => collectHostText(screen.tree).join('\n');
    try {
      expect(resultText()).toContain('toolView.approvalRequested.description');
      for (const [status, artifactHome, hasBody] of [
        ['executed', 'another-home', true], ['executed', serverId, false], ['executed', serverId, true], ['failed', serverId, true],
        ['rejected', serverId, true], ['canceled', serverId, true],
      ] as const) {
        const approval = ApprovalRequestV1Schema.parse({
          v: 1, status, createdAtMs: 1, updatedAtMs: 2, createdBy: { surface: 'agent', sessionId: 's1' },
          summary: 'Archive session', actionId: 'session.archive', actionArgs: null,
          ...(status === 'rejected' ? { decision: { kind: 'reject', decidedAtMs: 2 } } : {}),
          ...(status === 'executed' || status === 'failed' ? { decision: { kind: 'approve', decidedAtMs: 2 },
            execution: { executedAtMs: 2, ok: status === 'executed' } } : {}),
        });
        await act(async () => store.setState({ artifacts: { ...previousArtifacts, [artifactId]: {
          id: artifactId, title: approval.summary, header: buildApprovalRequestArtifactHeaderV1(approval, { legacyServerId: artifactHome }),
          ...(hasBody ? { body: JSON.stringify(approval) } : {}),
          sourceServerId: artifactHome, seq: 1, createdAt: 1, updatedAt: 2, headerVersion: 1, bodyVersion: 1, isDecrypted: true,
        } } }));
        if (artifactHome !== serverId || !hasBody) {
          expect(resultText()).toContain('toolView.approvalRequested.description');
          continue;
        }
        expect.soft(resultText(), status).toContain(formatApprovalStatusLabel(status));
        expect.soft(resultText(), status).not.toContain('toolView.approvalRequested.description');
        const link = screen.tree.root.findAll(node => node.props.testID === 'tool-details-approval-request'
          && typeof node.props.onPress === 'function')[0];
        expect(link).toBeDefined();
        await act(async () => { link!.props.onPress(); });
        expect(approvalNavigation.push).toHaveBeenLastCalledWith(buildApprovalHref(artifactId, serverId, undefined, 's1'));
      }
    } finally {
      await act(async () => store.setState({ artifacts: previousArtifacts }));
    }
  });

  it.each(['bare', 'wrapped'] as const)('shows the receipt and opens its Artifact alongside an automation notice (%s)', async (shape) => {
    const content = [
      { type: 'text', text: JSON.stringify({ kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'session.archive' }) },
      { type: 'text', text: JSON.stringify({ automationNotices: [{ code: 'action_automations_not_checked', reason: 'matching_unavailable' }] }) },
    ];
    const tool = makeToolCall({ ...archiveAskedCall, result: shape === 'bare' ? content : { content, structuredContent: null } });
    const screen = await renderScreen(<ToolFullView tool={tool} owningMessageId="tool-message-2" sessionId="s1"
      serverId="home-1" header={<ToolDetailsPageHeader tool={tool} metadata={null} />} />);
    expect(headerOutcome(screen)).toBe('toolView.approvalRequested.title');
    const link = screen.tree.root.findAll((node) => node.props.testID === 'tool-details-approval-request'
      && typeof node.props.onPress === 'function')[0];
    expect(link).toBeDefined();
    await act(async () => { link.props.onPress(); });
    expect(approvalNavigation.push).toHaveBeenLastCalledWith(buildApprovalHref('approval-1', 'home-1', undefined, 's1'));
  });

  it.each([
    { content: [{ type: 'text', text: 'First item\n' }, { type: 'text', text: 'Second item' }], expected: 'First item\nSecond item' },
    { content: [{ type: 'text', text: 'Only item' }], expected: 'Only item' },
    { content: [{ type: 'text', text: 'Supplement' }], structuredContent: { answer: 'Structured item' }, expected: 'Structured item' },
  ])('shows the complete MCP result in order (%#)', async ({ expected, ...result }) => {
    const tool = makeToolCall({ name: 'mcp__external__lookup', input: {}, state: 'completed', result });
    const screen = await renderScreen(<ToolFullView tool={tool} owningMessageId="tool-message-data" sessionId="s1"
      header={<ToolDetailsPageHeader tool={tool} metadata={null} />} />);
    expect(collectHostText(screen.tree).join('\n')).toContain(expected);
  });

  it('uses structured approval output alongside explanatory MCP text in both header and Result', async () => {
    const approval = { kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'session.archive' };
    const tool = makeToolCall({ ...archiveAskedCall, result: {
      structuredContent: approval,
      content: [{ type: 'text', text: 'Approval requested.' }],
    } });
    expect(readDecodedToolResult(tool)).toEqual(approval);
    const screen = await renderScreen(<ToolFullView tool={tool} owningMessageId="tool-message-2" sessionId="s1"
      metadata={null} messages={[]} header={<ToolDetailsPageHeader tool={tool} metadata={null} />} />);
    expect(headerOutcome(screen)).toBe('toolView.approvalRequested.title');
    expect(screen.tree.root.findAllByProps({ testID: 'tool-details-approval-request' }).length).toBeGreaterThan(0);
  });

  it.each([
    { name: 'mcp__external__lookup', input: {}, result: { type: 'pending', task: 'domain-specific data' } },
    { name: 'mcp__external__lookup', input: {}, result: { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' } },
    { ...createSessionPendingCall, result: { type: 'pending', outcome: 'accepted' } },
    { ...createSessionPendingCall, result: { type: 'pending', retryWithSameCreationKey: true } },
    { ...createSessionPendingCall, result: { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted', task: 'extra' } },
    { ...createSessionPendingCall, result: { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted', operation: { machineId: 'machine-1', operationId: 'operation-1' } } },
    { ...archiveAskedCall, result: { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' } },
    { name: 'mcp__external__lookup', input: {}, result: archiveAskedCall.result },
  ])('keeps completed non-settlement data as an ordinary result: %#', async (input) => {
    const tool = makeToolCall({ ...input, state: 'completed' });
    expect(resolveToolCallOutcome(tool)).toEqual({ kind: 'status', indicator: 'completed' });
    const screen = await renderScreen(<ToolFullView tool={tool} owningMessageId="tool-message-data" sessionId="s1"
      metadata={null} messages={[]} header={<ToolDetailsPageHeader tool={tool} metadata={null} />} />);
    expect(headerOutcome(screen)).toBe('toolView.outcome.completed');
    expect(screen.tree.root.findAllByProps({ testID: 'tool-details-pending' })).toHaveLength(0);
    expect(screen.tree.root.findAllByProps({ testID: 'tool-details-approval-request' })).toHaveLength(0);
  });

  it.each(['accepted', 'unknown'] as const)('reads schema-valid structured Create session settlement (%s)', (outcome) => {
    const operation = { serverId: 'server-1', machineId: 'machine-1', operationId: 'operation-1' };
    const tool = makeToolCall({ ...createSessionPendingCall, result: {
      structuredContent: SessionSpawnNewResultV1Schema.parse({ type: 'pending', retryWithSameCreationKey: true, outcome, operation }),
      content: [{ type: 'text', text: 'Session creation has not settled.' }],
    } });
    expect(resolveToolCallOutcome(tool)).toEqual({ kind: 'pending', confirmed: outcome === 'accepted', details: { operation } });
  });

  it.each([
    { result: { content: [{ type: 'text', text: '{"value":1}' }] }, expected: { value: 1 } },
    { result: { structuredContent: { value: 2 }, content: [] }, expected: { value: 2 } },
    { result: { structuredContent: null, content: [{ type: 'text', text: '{"value":3}' }] }, expected: { value: 3 } },
    { result: { structuredContent: { value: 4 }, content: [{ type: 'image', data: 'image', mimeType: 'image/png' }, { type: 'text', text: 'Image attached.' }] }, expected: { value: 4 } },
    { result: { content: [{ type: 'image', data: 'image', mimeType: 'image/png' }, { type: 'text', text: 'Image attached.' }] }, expected: { content: [{ type: 'image', data: 'image', mimeType: 'image/png' }, { type: 'text', text: 'Image attached.' }] } },
  ])('preserves neighboring MCP decoded results: %#', ({ result, expected }) => {
    expect(readDecodedToolResult(makeToolCall({ ...archiveCall, result }))).toEqual(expected);
  });

  it('retains first-party JSON shell-bridge decoding and Action identity', () => {
    const approval = { kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'session.archive' };
    const tool = makeToolCall({ name: 'Bash', state: 'completed', input: {
      actionId: 'session.archive', input: { sessionId: 'session-archived-1' },
      _happier: { v: 2, protocol: 'claude', provider: 'claude', rawToolName: 'Bash', canonicalToolName: 'action_execute' },
      happierToolsShellBridge: { kind: 'call', source: 'happier', rawCommand: 'happier tools call action_execute --json',
        tool: 'action_execute', json: true, sessionId: null, directory: null, argsJson: null, args: {} },
    }, result: { stdout: JSON.stringify({ v: 1, ok: true, kind: 'tools_call', data: {
      source: 'happier', tool: 'action_execute', isError: false, output: approval,
    } }) } });
    expect(readDecodedToolResult(tool)).toEqual(approval);
    expect(resolveToolCallOutcome(tool)).toEqual({ kind: 'approval_requested', artifactId: 'approval-1' });
  });

  it('retains typed Action failures even when structured output accompanies explanatory text', () => {
    const tool = makeToolCall({ ...archiveCall, result: {
      structuredContent: { errorCode: 'target_unavailable', error: 'target_unavailable' },
      content: [{ type: 'text', text: 'The target is unavailable.' }],
    } });
    expect(resolveToolCallOutcome(tool)).toMatchObject({ kind: 'failure', failure: { code: 'target_unavailable' } });
  });

  it('says a call that asked for approval was sent for approval, in its header too', async () => {
    const screen = await renderScreen(
      React.createElement(ToolFullView, {
        tool: archiveAskedCall,
        owningMessageId: 'tool-message-2',
        sessionId: 's1',
        metadata: null,
        messages: [],
        header: React.createElement(ToolDetailsPageHeader, { tool: archiveAskedCall, metadata: null }),
      }),
    );
    expect(headerOutcome(screen)).toBe('toolView.approvalRequested.title');
  });

  it('retains a completed call’s declined or canceled approval decision in its header', async () => {
    const call = makeToolCall({ name: 'writeTextFile', state: 'completed', input: { path: './notes.txt', content: 'x' }, result: null });
    const header = async (declinedApproval: 'rejected' | 'canceled' | null) =>
      headerOutcome(await renderScreen(React.createElement(ToolDetailsPageHeader, { tool: call, metadata: null, declinedApproval })));

    expect(await header(null)).toBe('toolView.outcome.completed');
    expect(await header('rejected')).toBe(formatApprovalStatusLabel('rejected'));
    expect(await header('canceled')).toBe(formatApprovalStatusLabel('canceled'));
  });

  it('names the Agent that asked a question in the page header, and nothing when no asker is given', async () => {
    const question = makeToolCall({
      name: 'AskUserQuestion',
      state: 'running',
      input: { questions: [{ question: 'Record manager attribution?', header: 'Attribution', options: [{ label: 'Yes' }, { label: 'No' }], multiSelect: false }] },
    });
    const header = async (askedBy: string | null) =>
      collectHostText((await renderScreen(React.createElement(ToolDetailsPageHeader, { tool: question, metadata: null, askedBy }))).tree).join('\n');

    expect(await header('Worker that asks')).toContain('requester=Worker that asks');
    expect(await header(null)).not.toContain('askedBy');
  });

  it.each(['declined', 'succeeded'] as const)('shows a %s Run SQL after admission, while open and when reopened', async (outcome) => {
    const actionId = 'happier.database/actions/statement/run';
    const operationId = 'run-sql-' + outcome;
    const serverId = 'run-sql-home';
    const machineId = 'run-sql-machine';
    const sessionId = 'run-sql-session';
    const decline = 'The person declined. Nothing changed.';
    const tool = makeToolCall({
      ...archiveCall,
      input: { actionId, input: { sql: 'UPDATE tasks SET done = 1' } },
      result: { content: [{ type: 'text', text: JSON.stringify({ status: 'accepted', operationId, machineId }) }] },
    });
    const open = () => renderScreen(
      <ToolFullView tool={tool} owningMessageId="sql-call" sessionId={sessionId} serverId={serverId}
        header={(resolved) => <ToolDetailsPageHeader tool={resolved} metadata={null} />} />,
      createTestSessionTranscriptSource({ sessionId, serverId }),
    );

    const accountId = 'run-sql-account';
    const snapshot = ActionOperationSnapshotV1Schema.parse({
      version: 1, operationId, actionId, state: outcome === 'declined' ? 'failed' : 'succeeded',
      revision: 2, title: 'Run SQL', createdAt: 1, startedAt: 2, settledAt: 3, cancellation: 'unsupported',
      scope: { accountId, sessionId, machineId },
      ...(outcome === 'declined' ? { error: { errorCode: 'approval_rejected', error: decline } }
        : { result: { ok: true, results: [{ affectedRows: '3', rows: [], columns: [] }] } }),
    });
    const previousHome = getAppliedActiveServerSnapshot();
    const previousAvailability = isAppliedActiveServerRuntimeAvailable();
    const previousScope = getStorage().getState().profileScope;
    const pending = createDeferred<unknown>();
    operationRpc.mockReturnValue(pending.promise);
    getStorage().getState().activateProfileScope({ serverId, accountId });
    publishAppliedActiveServerSnapshot({ serverId, serverUrl: 'https://run-sql.test', generation: previousHome.generation + 1 });

    const verify = (details: Awaited<ReturnType<typeof open>>) => {
      expect(headerOutcome(details)).toBe(outcome === 'declined'
        ? formatApprovalStatusLabel('rejected') : 'toolView.outcome.completed');
      if (outcome === 'declined') expect(details.getTextContent()).toContain(decline);
      else expect(details.getTextContent()).toMatch(/"affectedRows"\s*:\s*"3"/);
      expect(details.getTextContent()).not.toContain(operationId);
    };

    try {
      const screen = await open();
      expect(headerOutcome(screen)).toBe('toolView.outcome.pending');
      await act(async () => {
        actionOperationStore.mergeSnapshots({ serverId, snapshots: [snapshot], snapshotComplete: true });
      });
      verify(screen);
      await screen.unmount();

      actionOperationStore.reset();
      operationRpc.mockReset().mockResolvedValue({ kind: 'found', operation: snapshot });
      const reopened = await open();
      await vi.waitFor(() => verify(reopened));
      expect(operationRpc).toHaveBeenCalledWith(expect.objectContaining({ serverId, accountId, machineId,
        payload: { operationId, waitForTerminal: true } }));
      await reopened.unmount();
    } finally {
      operationRpc.mockReset();
      actionOperationStore.reset();
      if (previousScope) getStorage().getState().activateProfileScope(previousScope);
      else getStorage().getState().clearProfileScope();
      publishAppliedActiveServerSnapshot(previousHome, previousAvailability);
    }
  });

  it('reads an accepted, unsettled Create session as in progress, by meaning, never as Completed', async () => {
    const screen = await renderScreen(
      React.createElement(ToolFullView, {
        tool: createSessionPendingCall,
        owningMessageId: 'tool-message-3',
        sessionId: 's1',
        metadata: null,
        messages: [],
        header: React.createElement(ToolDetailsPageHeader, { tool: createSessionPendingCall, metadata: null }),
      }),
    );
    expect(headerOutcome(screen)).toBe('toolView.outcome.pending');
    expect(screen.tree.root.findAll((node) => node.props.testID === 'tool-details-pending').length).toBeGreaterThan(0);
    const visible = collectHostText(screen.tree).join('\n');
    // On web a path has break chances after its separators, so its one line is several text children.
    expect(screen.tree.root.findAll(node => typeof node.type === 'string'
      && node.children.filter(child => typeof child === 'string').join('') === '/home/happier')).not.toHaveLength(0);
    for (const mechanism of ['Creation key', 'fix-r45-auth-helper', 'Plugin id', 'Retry with same creation key', 'Updated at', 'null', 'toolView.outcome.completed']) {
      expect(visible).not.toContain(mechanism);
    }
  });

  it('reads an Action that asked for approval as that request, never its envelope', async () => {
    const screen = await renderScreen(
      React.createElement(ToolFullView, {
        tool: archiveAskedCall,
        owningMessageId: 'tool-message-2',
        sessionId: 's1',
        metadata: null,
        messages: [],
      }),
    );
    expect(
      screen.tree.root.findAll((node) => node.props.testID === 'tool-details-approval-request').length,
    ).toBeGreaterThan(0);
    const visible = collectHostText(screen.tree).join('\n');
    expect(visible).not.toContain('approval_request_created');
    expect(visible).not.toContain('approval-1');
  });

  afterEach(() => {
    standardCleanup();
  });

  it('leads an Action call with its header, arguments and result, and keeps the transport envelope behind Debug', async () => {
    const screen = await renderScreen(
      React.createElement(ToolFullView, {
        tool: archiveCall,
        owningMessageId: 'tool-message-1',
        sessionId: 's1',
        metadata: null,
        messages: [],
        header: React.createElement('PageHeaderProbe', {
          testID: 'page-header-probe',
        }),
      }),
    );

    expect(
      screen.tree.root.findAllByProps({ testID: 'page-header-probe' }).length,
    ).toBeGreaterThan(0);
    const visible = collectHostText(screen.tree).join('\n');
    // The result reads by meaning: the moment as a time under its readable name, without the success
    // flag the header's Completed already says or the Session id Details already names.
    expect(visible).toContain('Archived at');
    expect(visible).not.toContain('archivedAt');
    expect(visible).not.toContain('1792557232467');
    expect(visible).not.toMatch(/\bsuccess\b/);
    expect(visible).not.toContain('rawToolName');
    expect(visible).not.toContain('_mcp');

    const debugToggle = screen.tree.root.findAll((node) => node.props.testID === 'tool-details-debug-toggle' && typeof node.props.onPress === 'function')[0];
    await act(async () => {
      debugToggle?.props.onPress();
    });
    expect(collectHostText(screen.tree).join('\n')).toContain('rawToolName');
  });
});
