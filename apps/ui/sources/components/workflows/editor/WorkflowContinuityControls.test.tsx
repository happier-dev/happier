import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';
import { createMachineFixture, createSessionFixture, renderHook } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { WorkflowAccountLifetimeProvider } from '../workflowAccountScope';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  renderScreen,
  standardCleanup,
  withPopoverWebGlobals,
} from '@/dev/testkit';

import type { WorkflowConversationSelection } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import {
  formatWorkflowConversationLabel,
  useWorkflowContinuedSessionLabel,
  WorkflowContinuityControls,
} from './WorkflowContinuityControls';

/**
 * A from-step conversation continues the producer's conversation, so this
 * branch waits for that block to finish before it takes its turn. The
 * disclosure must name the block the selection actually records — never the
 * first offered producer — and must stay silent for non-continuing choices.
 */

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({
    translate: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  });
});

afterEach(async () => {
  await standardCleanup();
});

function stepBlock(id: string, prompt: string) {
  return {
    kind: 'step' as const,
    id,
    document: { text: prompt, references: [], attachments: [] },
    input: [],
    result: { kind: 'text' as const },
  };
}

it('keeps the named Workflow input visible in a conversation summary', async () => {
  const label = formatWorkflowConversationLabel({
    draft: createWorkflowEditorDraft({
      draftId: 'continuity-input',
      name: 'Review',
      blocks: [],
    }),
    conversation: { kind: 'input', name: 'reviewSession' },
  });
  expect(label).toEqual(expect.any(String));
  expect(label).toContain('reviewSession');
});

async function renderControls(conversation: WorkflowConversationSelection) {
  const draft = createWorkflowEditorDraft({
    draftId: 'draft-1',
    name: 'Review',
    blocks: [
      stepBlock('producer-a', 'Check the build'),
      stepBlock('consumer-b', 'Report the result'),
    ],
  });
  return renderScreen(
    <WorkflowContinuityControls
      draft={draft}
      consumerBlockId="consumer-b"
      conversation={conversation}
      workspace={{ kind: 'inherit' }}
      onChangeConversation={() => {}}
      testIDPrefix="editor"
    />,
  );
}

describe('WorkflowContinuityControls continuation disclosure', () => {
  /** The Conversation segmented choice (the SegmentedChoiceItem element) behind a test id prefix. */
  const conversationChoice = (
    screen: Awaited<ReturnType<typeof renderScreen>>,
    prefix: string,
  ) =>
    screen.findAll(
      (node) =>
        node.props.testIDPrefix === `${prefix}-conversation` &&
        Array.isArray(node.props.options),
    )[0]! as unknown as {
      props: {
        options: ReadonlyArray<{ id: string }>;
        value: string;
        onChange: (id: string) => void;
      };
    };

  it.each(['empty', 'error'] as const)(
    'keeps pending Session intent through loading and says what happened on %s',
    async (terminal) => {
      const restore = withPopoverWebGlobals();
      try {
        const demand = vi.fn();
        const retry = vi.fn();
        const props = {
          draft: createWorkflowEditorDraft({
            draftId: 'pending',
            name: 'Review',
            blocks: [stepBlock('step', 'Review')],
          }),
          conversation: { kind: 'shared_run' as const },
          workspace: { kind: 'inherit' as const },
          onSessionOptionsDemandChange: demand,
          onRetrySessionOptions: retry,
          onBindExistingSession: async () => ({ status: 'applied' as const }),
          onChangeConversation: () => {},
          testIDPrefix: 'pending',
        };
        const options = [
          { sessionId: 'session', machineId: 'machine', label: 'Review' },
        ];
        const screen = await renderScreen(
          <WorkflowContinuityControls
            {...props}
            existingSessions={[]}
            sessionOptionsStatus="loading"
          />,
        );
        await act(async () => {
          conversationChoice(screen, 'pending').props.onChange('continue');
        });
        expect(demand.mock.calls.map(([value]) => value)).toEqual([true]);
        expect(conversationChoice(screen, 'pending').props.value).toBe(
          'continue',
        );
        expect(screen.getTextContent()).toContain(
          'workflows.conversation.sessionsLoading',
        );
        await screen.update(
          <WorkflowContinuityControls
            {...props}
            existingSessions={terminal === 'empty' ? [] : options}
            sessionOptionsStatus={terminal === 'empty' ? 'ready' : 'error'}
          />,
        );
        // A settled read retires the chooser and its demand, and says what happened where the choice was made.
        expect(demand.mock.calls.map(([value]) => value)).toEqual([
          true,
          false,
        ]);
        expect(screen.getTextContent()).toContain(
          terminal === 'empty'
            ? 'workflows.conversation.noExistingSessions'
            : 'workflows.conversation.sessionsFailedRetry',
        );
        if (terminal === 'error') {
          // The failure is the retry: it reads again and reopens the chooser.
          await screen.pressByTestIdAsync(
            'pending-conversation-session-status',
          );
          expect(retry).toHaveBeenCalledTimes(1);
          expect(conversationChoice(screen, 'pending').props.value).toBe(
            'continue',
          );
          await act(async () => {
            conversationChoice(screen, 'pending').props.onChange('fresh');
          });
        }
        expect(demand.mock.calls.at(-1)?.[0]).toBe(false);
        await screen.update(
          <WorkflowContinuityControls
            {...props}
            existingSessions={options}
            sessionOptionsStatus="ready"
          />,
        );
        expect(
          screen.findByTestId('pending-conversation-session-picker'),
        ).toBeNull();
        await screen.unmount();
      } finally {
        await standardCleanup();
        restore();
      }
    },
  );
  it('does not offer Session binding without the mounted qualified binding owner', async () => {
    const changed = vi.fn();
    const screen = await renderScreen(
      <WorkflowContinuityControls
        draft={createWorkflowEditorDraft({
          draftId: 'draft',
          name: 'Review',
          blocks: [stepBlock('step', 'Review')],
        })}
        conversation={{ kind: 'shared_run' }}
        workspace={{ kind: 'inherit' }}
        existingSessions={[
          { sessionId: 'session', machineId: 'machine', label: 'Review' },
        ]}
        onChangeConversation={changed}
        testIDPrefix="binding"
      />,
    );
    expect(
      conversationChoice(screen, 'binding').props.options.map(
        (option) => option.id,
      ),
    ).not.toContain('continue');
    await screen.unmount();
    expect(changed).not.toHaveBeenCalled();
  });
  it('names the actually selected producer when the conversation continues a step', async () => {
    const screen = await renderControls({
      kind: 'from_step',
      producer: { blockId: 'producer-a', scope: { kind: 'current' } },
    });

    expect(
      screen.findByTestId('editor-conversation-waiting-note'),
    ).not.toBeNull();
    expect(screen.getTextContent()).toContain(
      'workflows.conversation.waitingForConversation:{"block":"workflows.editor.addStep"}',
    );
  });

  it('says nothing about waiting when the conversation is not a continuation', async () => {
    const screen = await renderControls({ kind: 'shared_run' });

    expect(screen.findByTestId('editor-conversation-waiting-note')).toBeNull();
  });

  it('pins the displayed inherited Session when Continue is pressed with an eligible step', async () => {
    const inherited: WorkflowConversationSelection = {
      kind: 'existing_session', sessionId: 'session-a', machineId: 'machine',
    };
    const draft = createWorkflowEditorDraft({
      draftId: 'continue-inherited',
      blocks: [stepBlock('producer-b', 'Check the build'), stepBlock('consumer', 'Review')],
    });
    let pinned: WorkflowConversationSelection | undefined;
    function Controls({ conversation }: { conversation: WorkflowConversationSelection }) {
      const [own, setOwn] = React.useState(pinned);
      return <WorkflowContinuityControls
        draft={draft} consumerBlockId="consumer" conversation={own} workspace={undefined}
        inherited={{ conversation, workspace: undefined }} layout="track" testIDPrefix="inherit"
        onChangeConversation={(value) => { pinned = value; setOwn(value); }}
      />;
    }
    const screen = await renderScreen(<Controls conversation={inherited} />);
    await screen.pressByTestIdAsync('inherit-conversation:continue');
    expect(pinned).toEqual(inherited);
    await screen.unmount();
    const reopened = await renderScreen(<Controls conversation={{ ...inherited, sessionId: 'session-c' }} />);
    expect(reopened.findHostByTestId('inherit-conversation:continue')?.props.accessibilityState?.checked).toBe(true);
    expect(pinned).toEqual(inherited);
    await reopened.unmount();
  });

  it('lets a recorded Session be replaced even when it is the only Continue target', async () => {
    const restore = withPopoverWebGlobals();
    try {
      const bind = vi.fn(async () => ({ status: 'applied' as const }));
      const screen = await renderScreen(
        <WorkflowContinuityControls
          draft={createWorkflowEditorDraft({
            draftId: 'change',
            name: 'Review',
            blocks: [stepBlock('step', 'Review')],
          })}
          conversation={{
            kind: 'existing_session',
            sessionId: 'first',
            machineId: 'machine',
          }}
          workspace={undefined}
          existingSessions={[
            { sessionId: 'first', machineId: 'machine', label: 'First' },
            { sessionId: 'second', machineId: 'machine', label: 'Second' },
          ]}
          sessionOptionsStatus="ready"
          onBindExistingSession={bind}
          onChangeConversation={() => {}}
          testIDPrefix="change"
        />,
      );
      const field = screen.findAll(
        (node) =>
          node.props.testID === 'change-conversation-continue-field' &&
          Array.isArray(node.props.items),
      )[0];
      expect(
        field,
        'The recorded Session must still expose its replacement field',
      ).toBeDefined();
      await act(async () => {
        field!.props.onSelect('existing_session');
      });
      expect(
        screen.findByTestId('change-conversation-session-picker'),
      ).not.toBeNull();
      await act(async () => {
        await screen.pressByTestIdAsync('change-conversation-session-second');
      });
      expect(bind).toHaveBeenCalledWith('second');
      await screen.unmount();
    } finally {
      restore();
    }
  });


  it('lets same-titled Sessions be told apart in the chooser by their Agent mark and Agent · Machine line', async () => {
    const restore = withPopoverWebGlobals();
    try {
      const screen = await renderScreen(
        <WorkflowContinuityControls
          draft={createWorkflowEditorDraft({
            draftId: 'change',
            name: 'Review',
            blocks: [stepBlock('step', 'Review')],
          })}
          conversation={{ kind: 'existing_session', sessionId: 'first', machineId: 'machine' }}
          workspace={undefined}
          existingSessions={[
            { sessionId: 'first', machineId: 'machine', label: 'tmp', agentId: 'claude', contextLabel: 'Claude · Studio' },
            { sessionId: 'second', machineId: 'machine', label: 'tmp', agentId: 'codex', contextLabel: 'Codex · Laptop' },
            { sessionId: 'third', machineId: 'machine', label: 'tmp' },
          ]}
          sessionOptionsStatus="ready"
          onBindExistingSession={async () => ({ status: 'applied' as const })}
          onChangeConversation={() => {}}
          testIDPrefix="identity"
        />,
      );
      const field = screen.findAll(
        (node) => node.props.testID === 'identity-conversation-continue-field' && Array.isArray(node.props.items),
      )[0];
      expect(field).toBeDefined();
      await act(async () => { field!.props.onSelect('existing_session'); });
      const list = screen.findAll((node) => node.props.rootStep?.id === 'identity-conversation-existing-session')[0];
      expect(list).toBeDefined();
      const options = list!.props.rootStep.sections[0].options as ReadonlyArray<{ id: string; subtitle?: string; icon?: unknown }>;
      expect(options.map((option) => option.subtitle)).toEqual(['Claude · Studio', 'Codex · Laptop', undefined]);
      expect(options.every((option) => option.icon !== undefined)).toBe(true);
      await screen.unmount();
    } finally {
      restore();
    }
  });
  it('shows no Continue field when its only target is a step that cannot be changed', async () => {
    // Mis-wiring guard: the field is for choosing among targets, so one fixed step target adds none.
    const screen = await renderControls({
      kind: 'from_step',
      producer: { blockId: 'producer-a', scope: { kind: 'current' } },
    });
    expect(
      screen.findAll(
        (node) => node.props.testID === 'editor-conversation-continue-field',
      ),
    ).toHaveLength(0);
  });

  it('offers only Agent steps to continue and tells this round from the previous one', async () => {
    const onChangeConversation = vi.fn();
    const draft = createWorkflowEditorDraft({ draftId: 'loop', name: 'Fix', blocks: [
      { kind: 'action', id: 'command', name: 'Run tests', actionId: 'machines.command.run', input: { command: { kind: 'literal', value: 'npm test' } } },
      { kind: 'loop', id: 'rounds', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [
        { ...stepBlock('fix', 'Fix it'), name: 'Fix' }, { ...stepBlock('check', 'Check it'), name: 'Check' },
      ] },
    ] });
    const controls = (conversation: WorkflowConversationSelection) => <WorkflowContinuityControls draft={draft} consumerBlockId="check"
      conversation={conversation} workspace={{ kind: 'inherit' }} onChangeConversation={onChangeConversation} testIDPrefix="loop" />;
    const screen = await renderScreen(controls({ kind: 'shared_run' }));
    await act(async () => { conversationChoice(screen, 'loop').props.onChange('continue'); });
    const chosen = onChangeConversation.mock.calls[0]![0];
    expect(chosen).toEqual({ kind: 'from_step', producer: { blockId: 'fix', scope: { kind: 'current' } } });
    await screen.update(controls(chosen));
    const field = screen.findAll(node => node.props.testID === 'loop-conversation-continue-field' && Array.isArray(node.props.items))[0]!;
    const titles = field.props.items.map((item: { title: string }) => item.title);
    expect(titles).toEqual([
      'workflows.conversation.fromStep:{"block":"Fix"}',
      'workflows.conversation.fromStep:{"block":"Fix · workflows.input.scopePreviousIteration"}',
    ]);
    await act(async () => { field.props.onSelect(field.props.items[1].id); });
    const previous = onChangeConversation.mock.calls[1]![0];
    await screen.update(controls(previous));
    expect(formatWorkflowConversationLabel({ draft, conversation: previous })).toBe(titles[1]);
  });
});

it('replaces a configured continuation identity during privacy without changing its target', async () => {
  const previous = storage.getState();
  const session = createSessionFixture({ id: 'continued-private', serverId: 'continuity-home', metadata: { name: 'Secret launch', path: '/secret', host: 'test.local' } });
  const lifetime = { scope: { serverId: 'continuity-home', accountId: 'owner' }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };
  storage.setState({ sessions: { [session.id]: session } });
  const conversation = { kind: 'existing_session' as const, sessionId: session.id, machineId: 'runner' };
  const hook = await renderHook(() => useWorkflowContinuedSessionLabel(conversation), {
    wrapper: ({ children }) => <WorkflowAccountLifetimeProvider value={lifetime}>{children}</WorkflowAccountLifetimeProvider>,
  });
  try {
    expect(hook.getCurrent()).toBe('Secret launch');
    await act(async () => {
      storage.getState().applySettingsLocal({ sessionListHiddenTagIdsWhileRecording: { 'continuity-home': ['private'] } });
      storage.getState().setSessionTagAssignmentsOptimistic('continuity-home', session.id, ['private']);
      setScreenSharingPrivacyActive(true);
    });
    expect(hook.getCurrent()).toBe('workflows.conversation.savedSession');
    expect(conversation.sessionId).toBe(session.id);
    await act(async () => setScreenSharingPrivacyActive(false));
    expect(hook.getCurrent()).toBe('Secret launch');
  } finally { await hook.unmount(); setScreenSharingPrivacyActive(false); storage.setState(previous); }
});

it('adds the cached removal fact to the continued Session label for its own Home', async () => {
  const previous = storage.getState();
  const serverId = 'continuity-home';
  const machineId = 'session-machine';
  const session = createSessionFixture({ id: 'continued-session', serverId, metadata: { name: 'Saved work', path: '/repo', host: 'test.local' } });
  const lifetime = { scope: { serverId, accountId: 'owner' }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };
  const removed = createMachineFixture({ id: machineId, revokedAt: 1 });
  const conversation = { kind: 'existing_session' as const, sessionId: session.id, machineId };
  storage.setState({ sessions: { [session.id]: session },
    machineListByServerId: { [serverId]: [], 'other-home': [removed] },
    machineListStatusByServerId: { [serverId]: 'idle', 'other-home': 'idle' },
  });
  const hook = await renderHook(() => formatWorkflowConversationLabel({ draft: null, conversation,
    sessionLabel: useWorkflowContinuedSessionLabel(conversation) }), {
    wrapper: ({ children }) => <WorkflowAccountLifetimeProvider value={lifetime}>{children}</WorkflowAccountLifetimeProvider>,
  });
  try {
    expect(hook.getCurrent()).toContain('Saved work');
    expect(hook.getCurrent()).not.toContain('session.collaboration.readiness.cause.machineRemoved');
    await act(async () => storage.setState({
      machineListByServerId: { [serverId]: [removed], 'other-home': [removed] },
      machineRecordsByServerId: { [serverId]: { [machineId]: removed }, 'other-home': { [machineId]: removed } },
    }));
    expect(hook.getCurrent()).toContain('Saved work');
    expect(hook.getCurrent()).toContain('session.collaboration.readiness.cause.machineRemoved');
  } finally { await hook.unmount(); storage.setState(previous); }
});
