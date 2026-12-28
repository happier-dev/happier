import type { AutocompleteSuggestion } from '@/components/autocomplete/autocompleteTypes';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderScreen } from '@/dev/testkit';
import type {
  PluginContributedActionController,
  PluginContributedActionDescriptor,
  PluginContributedActionOpenOutcome,
} from '@/components/plugins/actions/pluginContributedActionController';
import {
  TEXT_INPUT_LARGE_TEXT_VALUE_LENGTH_LIMIT,
} from '@/components/ui/forms/largeTextInputPolicy';
import { installAgentInputCommonModuleMocks } from './agentInputTestHelpers';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  historyMoveUp: vi.fn(),
  historyMoveDown: vi.fn(),
  historyReset: vi.fn(),
  historyWarmup: vi.fn(),
  historyIsBrowsing: vi.fn(),
  historyHasRetainedSession: vi.fn(),
  historyPause: vi.fn(),
  historyHookArgs: [] as Array<Readonly<{ scope: string; sessionId: string | null }>>,

  suggestionMoveUp: vi.fn(),
  suggestionMoveDown: vi.fn(),
  suggestions: [] as AutocompleteSuggestion[],
  selectedSuggestionIndex: -1,

  onChangeText: vi.fn(),
  onSend: vi.fn(),
  recordLargeTextInputDiagnostic: vi.fn(),
}));

const localSettingState = vi.hoisted(() => ({
  values: {
    uiBackdropBlurEnabled: 1,
    keyboardShortcutsV2Enabled: true,
    keyboardSingleKeyShortcutsEnabled: true,
    keyboardShortcutOverridesV1: {},
    keyboardShortcutDisabledCommandIdsV1: [] as readonly string[],
  },
}));

installAgentInputCommonModuleMocks({
  reactNative: async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
      View: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('View', props, props.children),
      Text: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('Text', props, props.children),
      Pressable: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('Pressable', props, props.children),
      ScrollView: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('ScrollView', props, props.children),
      ActivityIndicator: (props: Record<string, unknown>) => React.createElement('ActivityIndicator', props, null),
      Platform: {
        OS: 'web',
        select: (v: any) => v.web ?? v.default ?? null,
      },
      useWindowDimensions: () => ({ width: 900, height: 600 }),
      Dimensions: {
        get: () => ({ width: 900, height: 600, scale: 1, fontScale: 1 }),
      },
    });
  },
  icons: () => ({
    Ionicons: (props: Record<string, unknown>) => React.createElement('Ionicons', props, null),
    Octicons: (props: Record<string, unknown>) => React.createElement('Octicons', props, null),
  }),
  text: async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
  },
  storage: async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
      useSetting: (key: string) => {
        if (key in localSettingState.values) return localSettingState.values[key as keyof typeof localSettingState.values];
        if (key === 'profiles') return [];
        if (key === 'agentInputEnterToSend') return true;
        if (key === 'agentInputActionBarLayout') return 'wrap';
        if (key === 'agentInputChipDensity') return 'labels';
        if (key === 'sessionPermissionModeApplyTiming') return 'immediate';
        if (key === 'agentInputHistoryScope') return 'perSession';
        return null;
      },
      useSettings: () => ({
        profiles: [],
        keyboardShortcutsV2Enabled: localSettingState.values.keyboardShortcutsV2Enabled,
        keyboardSingleKeyShortcutsEnabled: localSettingState.values.keyboardSingleKeyShortcutsEnabled,
        keyboardShortcutOverridesV1: localSettingState.values.keyboardShortcutOverridesV1,
        keyboardShortcutDisabledCommandIdsV1: localSettingState.values.keyboardShortcutDisabledCommandIdsV1,
        agentInputEnterToSend: true,
        agentInputActionBarLayout: 'wrap',
        agentInputChipDensity: 'labels',
        sessionPermissionModeApplyTiming: 'immediate',
        agentInputHistoryScope: 'perSession',
      }),
      useSessionMessages: () => ({ messages: [], isLoaded: true }),
      useSessionTranscriptIds: () => ({ ids: [], isLoaded: true }),
      useSessionMessagesById: () => ({}),
      useSessionMessagesVersion: () => 0,
      useSessionMessagesReducerState: () => null,
    });
  },
});

vi.mock('@/utils/system/userInteractionDiagnostics', () => ({
  recordLargeTextInputDiagnostic: (...args: unknown[]) => mocks.recordLargeTextInputDiagnostic(...args),
}));

vi.mock('expo-image', () => ({
    Image: (props: Record<string, unknown>) => React.createElement('Image', props, null),
}));

vi.mock('@/components/tools/shell/permissions/PermissionFooter', () => ({
    PermissionFooter: () => null,
}));

vi.mock('@/hooks/session/useUserMessageHistory', () => ({
  useUserMessageHistory: (opts: Readonly<{ scope: string; sessionId: string | null }>) => {
    mocks.historyHookArgs.push({ scope: opts.scope, sessionId: opts.sessionId });
    return {
      moveUp: (...args: any[]) => mocks.historyMoveUp(...args),
      moveDown: (...args: any[]) => mocks.historyMoveDown(...args),
      reset: (...args: any[]) => mocks.historyReset(...args),
      warmup: (...args: any[]) => mocks.historyWarmup(...args),
      isBrowsing: (...args: any[]) => mocks.historyIsBrowsing(...args),
      hasRetainedSession: (...args: any[]) => mocks.historyHasRetainedSession(...args),
      readPosition: () => null,
      pause: (...args: any[]) => mocks.historyPause(...args),
    };
  },
}));

vi.mock('@/agents/catalog/catalog', () => ({
    getAgentIconSvgXml: () => null,
    getAgentIconSource: () => null,
    getAgentIconTintColor: () => undefined,
  AGENT_IDS: ['codex', 'claude', 'opencode', 'gemini'],
  DEFAULT_AGENT_ID: 'codex',
  resolveAgentIdFromFlavor: () => null,
  getAgentCore: () => ({ displayNameKey: 'agents.codex', toolRendering: { hideUnknownToolsByDefault: false } }),
}));

vi.mock('@/sync/domains/models/modelOptions', () => ({
    findModelOptionForEffectiveModelId: (options: any, effectiveModelId: any) =>
        options?.find?.((option: any) => option.value === effectiveModelId)
            ?? options?.find?.((option: any) => option.value === String(effectiveModelId ?? '').replace(/\[[^\]]*\]$/u, ''))
            ?? null,
  getModelOptionsForSession: () => [{ value: 'default', label: 'Default' }],
  resolveSessionModelLabel: (_agentType: unknown, _metadata: unknown, modelId: unknown) => (modelId === 'default' ? 'Default' : null),
  supportsFreeformModelSelectionForSession: () => false,
}));

vi.mock('@/sync/domains/models/describeEffectiveModelMode', () => ({
  describeEffectiveModelMode: () => ({ selectedModelId: 'default', appliedModelId: null, effectiveModelId: 'default' }),
}));

vi.mock('@/sync/domains/permissions/describeEffectivePermissionMode', () => ({
  describeEffectivePermissionMode: () => ({ effectiveMode: 'default', notes: [] }),
}));

type MockMultiTextInputSelection = Readonly<{ start: number; end: number }>;
type MockMultiTextInputProps = Record<string, unknown> & Readonly<{
  onChangeText?: (text: string) => void;
  onStateChange?: (state: Readonly<{ text: string; selection: MockMultiTextInputSelection }>) => void;
  onSelectionChange?: (selection: MockMultiTextInputSelection) => void;
}>;

vi.mock('@/components/ui/forms/MultiTextInput', () => {
  const MultiTextInput = React.forwardRef((props: MockMultiTextInputProps, ref) => {
    React.useImperativeHandle(ref, () => ({
      setTextAndSelection: (text: string, selection: { start: number; end: number }) => {
        props.onChangeText?.(text);
        props.onStateChange?.({ text, selection });
        props.onStateChange?.({ text, selection });
        props.onSelectionChange?.(selection);
      },
      setSelection: (selection: MockMultiTextInputSelection) => {
        const text = typeof props.value === 'string' ? props.value : '';
        props.onStateChange?.({ text, selection });
        props.onSelectionChange?.(selection);
      },
      getText: () => (typeof props.value === 'string' ? props.value : ''),
      flushPendingTextChange: () => (typeof props.value === 'string' ? props.value : ''),
      focus: () => {},
      blur: () => {},
    }));

    return React.createElement('MultiTextInput', props, null);
  });
  MultiTextInput.displayName = 'MockMultiTextInput';

  return { MultiTextInput };
});

vi.mock('@/components/ui/forms/Switch', () => ({
  Switch: (props: Record<string, unknown>) => React.createElement('Switch', props, null),
}));

vi.mock('@/components/ui/theme/haptics', () => ({
  hapticsLight: () => {},
  hapticsError: () => {},
}));

vi.mock('@/components/ui/feedback/Shaker', () => ({
  Shaker: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
    React.createElement(React.Fragment, null, props.children),
}));

vi.mock('@/components/ui/status/StatusDot', () => ({
  StatusDot: () => null,
}));

vi.mock('@/components/plugins/actions/ActionInputFormModal', () => ({
  ActionInputFormModal: () => null,
}));

vi.mock('@/components/autocomplete/applySuggestion', () => ({
  applySuggestion: (text: string) => ({ text, cursorPosition: text.length }),
}));

vi.mock('@/components/ui/popover', () => ({
  MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS: {
    web: true,
    native: true,
    matchAnchorWidth: false,
    anchorAlign: 'start',
  },
  Popover: () => null,
  PopoverScope: ({ children }: any) => React.createElement(React.Fragment, null, children),
}));

vi.mock('@/components/ui/overlays/FloatingOverlay', () => ({
  FloatingOverlay: () => null,
}));

vi.mock('@/components/ui/scroll/useScrollEdgeFades', () => ({
  useScrollEdgeFades: () => ({
    canScrollX: false,
    visibility: { left: false, right: false },
    onViewportLayout: () => {},
    onContentSizeChange: () => {},
    onScroll: () => {},
    onMomentumScrollEnd: () => {},
  }),
}));

vi.mock('@/components/ui/scroll/ScrollEdgeFades', () => ({
  ScrollEdgeFades: () => null,
}));

vi.mock('@/components/ui/scroll/ScrollEdgeIndicators', () => ({
  ScrollEdgeIndicators: () => null,
}));

vi.mock('@/components/sessions/sourceControl/status', () => ({
  SourceControlStatusBadge: () => null,
  useHasMeaningfulScmStatus: () => false,
}));

function findMultiTextInput(screen: Awaited<ReturnType<typeof renderScreen>>) {
  const nodes = screen.findAll((node) => (node.type as any) === 'MultiTextInput');
  expect(nodes.length).toBe(1);
  return nodes[0]!;
}

function findAllByTestID(screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) {
  return screen.findAll((node) => String(node.type) === 'Pressable' && node.props?.testID === testID);
}

// Module loading is test setup, as in the structured-input suite; history assertions keep their own timeout.
await import('./AgentInput');

describe('AgentInput (history navigation)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    mocks.historyIsBrowsing.mockReturnValue(false);
    mocks.historyHasRetainedSession.mockReturnValue(false);
    mocks.suggestions = [];
    mocks.selectedSuggestionIndex = -1;
    localSettingState.values = {
      uiBackdropBlurEnabled: 1,
      keyboardShortcutsV2Enabled: true,
      keyboardSingleKeyShortcutsEnabled: true,
      keyboardShortcutOverridesV1: {},
      keyboardShortcutDisabledCommandIdsV1: [],
    };
  });

  it('recalls prompts across Sessions in a new-session composer, which has no Session of its own', async () => {
    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(
      React.createElement(AgentInput, {
        value: '',
        placeholder: 'p',
        onChangeText: mocks.onChangeText,
        onSend: mocks.onSend,
        autocompleteKinds: [],
        autocompleteSuggestions: async () => [],
      }),
    );

    expect(mocks.historyHookArgs.at(-1)).toEqual({ scope: 'global', sessionId: null });
    await screen.unmount();
  });

  it('sends the other way round on the new-session send key', async () => {
    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(
      React.createElement(AgentInput, {
        value: 'first prompt',
        placeholder: 'p',
        onChangeText: mocks.onChangeText,
        onSend: mocks.onSend,
        newSessionAfterSendMode: 'open',
        autocompleteKinds: [],
        autocompleteSuggestions: async () => [],
      }),
    );
    const input = screen.root.findByProps({ testID: 'new-session-composer-input' });

    await act(async () => {
      expect(input.props.onKeyPress({ key: 'Enter', metaKey: true, shiftKey: true, platformOS: 'web', webPlatform: 'MacIntel' })).toBe(true);
    });

    expect(mocks.onSend).toHaveBeenCalledWith(expect.objectContaining({ afterSend: 'startAnother' }));
    await screen.unmount();
  });

  it('sends on Enter when there are sendable attachments (web enter-to-send)', async () => {
    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(
      <AgentInput
        value=""
        onChangeText={mocks.onChangeText}
        placeholder="p"
        onSend={mocks.onSend}
        autocompleteKinds={[]}
        autocompleteSuggestions={async () => []}
        isSendDisabled={false}
        disabled={false}
        showAbortButton={false}
        hasSendableAttachments={true}
      />
    );

    const input = findMultiTextInput(screen);

    let handled: any = null;
    await act(async () => {
      handled = input.props.onKeyPress?.({ key: 'Enter', shiftKey: false });
    });

    expect(handled).toBe(true);
    expect(mocks.onSend).toHaveBeenCalledTimes(1);
    expect(mocks.historyReset).toHaveBeenCalledTimes(1);
  });

  it('keeps the next draft and acknowledges Enter while the previous send is in flight', async () => {
    const { AgentInput } = await import('./AgentInput');
    const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
    const sent: string[] = [];
    let finishAdmission: () => void = () => { throw new Error('No admission started'); };

    function Composer() {
      const [value, setValue] = React.useState('');
      const [isSending, setIsSending] = React.useState(false);
      return (
        <AgentInput
          value={value}
          placeholder="p"
          onChangeText={setValue}
          isSending={isSending}
          onSend={(options) => {
            sent.push(options?.inputTextOverride ?? value);
            setValue('');
            setIsSending(true);
            finishAdmission = () => setIsSending(false);
          }}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => []}
        />
      );
    }

    const screen = await renderScreen(<Composer />);
    try {
      const type = async (text: string) => {
        await act(async () => findMultiTextInput(screen).props.onChangeText(text));
      };
      const enter = async (text: string) => {
        let handled = false;
        await act(async () => {
          handled = findMultiTextInput(screen).props.onKeyPress({
            key: 'Enter',
            inputState: { text, selection: { start: text.length, end: text.length } },
          });
        });
        return handled;
      };

      await type('first message');
      expect(await enter('first message')).toBe(true);
      expect(sent).toEqual(['first message']);

      await type('next message');
      const handled = await enter('next message');
      expect(sent).toEqual(['first message']);
      expect(findMultiTextInput(screen).props.value).toBe('next message');
      expect(handled).toBe(true);
      expect(readPresentationNotice()).toMatchObject({ message: 'agentInput.sendAlreadyInProgress' });

      await act(async () => finishAdmission());
      expect(await enter('next message')).toBe(true);
      expect(sent).toEqual(['first message', 'next message']);
    } finally {
      retirePresentationNotice();
      await screen.unmount();
    }
  });

  it('routes direct and form contributed slash selections through the existing command-menu selection controller', async () => {
    const directAction = {
      identity: { pluginId: 'acme.alpha', localId: 'review' },
      qualifiedActionId: 'acme.alpha/review',
      title: 'Run Alpha review',
      description: null,
      icon: null,
      priority: 0,
      placement: 'primary' as const,
      scope: 'session' as const,
      scopes: ['session'] as const,
      slash: { tokens: ['/review'] },
      inputHints: null,
      kind: 'direct' as const,
    };
    const formAction = {
      identity: { pluginId: 'acme.beta', localId: 'review' },
      qualifiedActionId: 'acme.beta/review',
      title: 'Run Beta review',
      description: null,
      icon: null,
      priority: 0,
      placement: 'secondary' as const,
      scope: 'session' as const,
      scopes: ['session'] as const,
      slash: { tokens: ['/review'] },
      inputHints: {
        fields: [{ path: 'depth', title: 'Depth', widget: 'integer' as const }],
      },
      kind: 'form' as const,
    };
    const selectedActions: unknown[] = [];

    const select = async (action: typeof directAction | typeof formAction) => {
      mocks.suggestions = [{
        kind: 'slashCommand',
        key: `plugin-action:${action.qualifiedActionId}`,
        text: `/${action.identity.pluginId}/${action.identity.localId}`,
        label: `/${action.identity.pluginId}/${action.identity.localId}`,
        pluginContributedAction: action,
      }];
      mocks.selectedSuggestionIndex = 0;
      const onContributedActionSuggestionSelect = vi.fn(async (selectedAction: PluginContributedActionDescriptor) => {
        selectedActions.push(selectedAction);
        return {
          kind: 'direct' as const,
          action: selectedAction,
          outcome: { ok: true as const, result: null },
        };
      });
      const { AgentInput } = await import('./AgentInput');
      const screen = await renderScreen(
        <AgentInput
          value="/review"
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={['slashCommand']}
          autocompleteSuggestions={async () => mocks.suggestions}
          onContributedActionSuggestionSelect={onContributedActionSuggestionSelect}
        />,
      );
      const input = findMultiTextInput(screen);

      await act(async () => {
        input.props.onFocus?.();
      });
      await act(async () => {
        input.props.onKeyPress?.({ key: 'Enter', shiftKey: false });
      });

      expect(onContributedActionSuggestionSelect).toHaveBeenCalledWith(action);
    };

    await select(directAction);
    await select(formAction);

    expect(selectedActions).toEqual([directAction, formAction]);
    expect(mocks.onSend).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(mocks.onChangeText).toHaveBeenCalledWith(''));
  });

  it.each([
    ['stale', { kind: 'stale' as const, reason: 'action_retired' as const }],
    ['unavailable', { kind: 'unavailable' as const, reason: 'host_unavailable' as const }],
  ] as const)('preserves a contributed Action slash token when the mounted host reports it %s', async (_kind, outcome) => {
    const action = {
      identity: { pluginId: 'acme.alpha', localId: 'review' },
      qualifiedActionId: 'acme.alpha/review',
      title: 'Run Alpha review',
      description: null,
      icon: null,
      priority: 0,
      placement: 'primary' as const,
      scope: 'session' as const,
      scopes: ['session'] as const,
      slash: { tokens: ['/review'] },
      inputHints: null,
      kind: 'direct' as const,
    };
    mocks.suggestions = [{
      kind: 'slashCommand',
      key: 'plugin-action:acme.alpha/review',
      text: '/acme.alpha/review',
      label: '/acme.alpha/review',
      pluginContributedAction: action,
    }];
    mocks.selectedSuggestionIndex = 0;
    const onContributedActionSuggestionSelect = vi.fn(async () => outcome);
    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(
      <AgentInput
        value="/review"
        onChangeText={mocks.onChangeText}
        placeholder="p"
        onSend={mocks.onSend}
        autocompleteKinds={['slashCommand']}
        autocompleteSuggestions={async () => mocks.suggestions}
        onContributedActionSuggestionSelect={onContributedActionSuggestionSelect}
      />,
    );
    const input = findMultiTextInput(screen);

    await act(async () => {
      input.props.onFocus?.();
    });
    await act(async () => {
      input.props.onKeyPress?.({ key: 'Enter', shiftKey: false });
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(onContributedActionSuggestionSelect).toHaveBeenCalledWith(action));

    expect(mocks.onChangeText).not.toHaveBeenCalled();
    expect(mocks.onSend).not.toHaveBeenCalled();
  });

  it.each([
    ['success', { ok: true as const, result: { completed: true } }],
    ['failure', { ok: false as const, code: 'unavailable' as const, reason: 'known_failure' }],
    ['outcome unknown', { ok: false as const, code: 'timeout' as const, reason: 'plugin_ui_action_outcome_unknown' }],
  ] as const)('removes the contributed Action slash token after a settled direct %s even when the composer scope retires before presentation continues', async (_label, outcome) => {
    const action = {
      identity: { pluginId: 'acme.alpha', localId: 'review' },
      qualifiedActionId: 'acme.alpha/review',
      title: 'Run Alpha review',
      description: null,
      icon: null,
      priority: 0,
      placement: 'primary' as const,
      scope: 'session' as const,
      scopes: ['session'] as const,
      slash: { tokens: ['/review'] },
      inputHints: null,
      kind: 'direct' as const,
    };
    const expected = {
      kind: 'direct' as const,
      action,
      outcome,
    } satisfies PluginContributedActionOpenOutcome;
    const abortController = new AbortController();
    const controller = {
      list: () => [],
      listSlashCommands: () => [],
      open: vi.fn((_action: PluginContributedActionDescriptor) => new Promise<PluginContributedActionOpenOutcome>((resolve) => {
        queueMicrotask(() => {
          resolve(expected);
          abortController.abort();
        });
      })),
      isReferenceAvailable: () => false,
      isSessionReferenceAvailable: () => false,
      invokeReference: async () => ({ kind: 'stale' as const, reason: 'action_retired' as const }),
      openSessionReference: async () => ({ kind: 'stale' as const, reason: 'action_retired' as const }),
    } satisfies PluginContributedActionController;
    mocks.suggestions = [{
      kind: 'slashCommand',
      key: 'plugin-action:acme.alpha/review',
      text: '/acme.alpha/review',
      label: '/acme.alpha/review',
      pluginContributedAction: action,
    }];
    mocks.selectedSuggestionIndex = 0;
    const { openPluginContributedAction } = await import('@/components/plugins/actions/openPluginContributedAction');
    const onContributedActionSuggestionSelect = vi.fn((selectedAction: PluginContributedActionDescriptor) => (
      openPluginContributedAction({
        controller,
        action: selectedAction,
        signal: abortController.signal,
      })
    ));
    const { AgentInput } = await import('./AgentInput');
    const { Modal } = await import('@/modal');
    const screen = await renderScreen(
      <AgentInput
        value="/review"
        onChangeText={mocks.onChangeText}
        placeholder="p"
        onSend={mocks.onSend}
        autocompleteKinds={['slashCommand']}
        autocompleteSuggestions={async () => mocks.suggestions}
        onContributedActionSuggestionSelect={onContributedActionSuggestionSelect}
      />,
    );
    const input = findMultiTextInput(screen);

    await act(async () => {
      input.props.onFocus?.();
    });
    await act(async () => {
      input.props.onKeyPress?.({ key: 'Enter', shiftKey: false });
      await Promise.resolve();
    });

    await vi.waitFor(() => expect(onContributedActionSuggestionSelect).toHaveBeenCalledWith(action));
    await vi.waitFor(() => expect(mocks.onChangeText).toHaveBeenCalledWith(''));

    expect(abortController.signal.aborted).toBe(true);
    expect(controller.open.mock.calls.map(([opened]) => opened)).toEqual([action]);
    expect(Modal.show).not.toHaveBeenCalled();
    expect(Modal.alert).not.toHaveBeenCalled();
    expect(mocks.onSend).not.toHaveBeenCalled();
  });

  it('does not re-enter a deferred contributed Action selection from Enter, Tab, and pointer picker paths', async () => {
    let resolveSelection: (outcome: PluginContributedActionOpenOutcome) => void = () => {
      throw new Error('selection resolver was not initialized');
    };
    const pendingSelection = new Promise<PluginContributedActionOpenOutcome>((resolve) => {
      resolveSelection = resolve;
    });
    const action = {
      identity: { pluginId: 'acme.alpha', localId: 'review' },
      qualifiedActionId: 'acme.alpha/review',
      title: 'Run Alpha review',
      description: null,
      icon: null,
      priority: 0,
      placement: 'primary' as const,
      scope: 'session' as const,
      scopes: ['session'] as const,
      slash: { tokens: ['/review'] },
      inputHints: null,
      kind: 'direct' as const,
    };
    mocks.suggestions = [{
      kind: 'slashCommand',
      key: 'plugin-action:acme.alpha/review',
      text: '/acme.alpha/review',
      label: '/acme.alpha/review',
      pluginContributedAction: action,
    }];
    mocks.selectedSuggestionIndex = 0;
    const onContributedActionSuggestionSelect = vi.fn(() => pendingSelection);
    const [{ AgentInput }, { AgentInputCommandMenu }] = await Promise.all([
      import('./AgentInput'),
      import('./commandMenu/AgentInputCommandMenu'),
    ]);
    const screen = await renderScreen(
      <AgentInput
        value="/review"
        onChangeText={mocks.onChangeText}
        placeholder="p"
        onSend={mocks.onSend}
        autocompleteKinds={['slashCommand']}
        autocompleteSuggestions={async () => mocks.suggestions}
        onContributedActionSuggestionSelect={onContributedActionSuggestionSelect}
      />,
    );
    const input = findMultiTextInput(screen);

    await act(async () => {
      input.props.onFocus?.();
    });
    const menu = screen.findByType(AgentInputCommandMenu);
    await act(async () => {
      input.props.onKeyPress?.({ key: 'Enter', shiftKey: false });
      input.props.onKeyPress?.({ key: 'Tab', shiftKey: false });
      menu.props.onSelect?.({}, 0);
    });
    expect(onContributedActionSuggestionSelect).toHaveBeenCalledOnce();

    resolveSelection({
      kind: 'direct',
      action,
      outcome: { ok: true, result: null },
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.onSend).not.toHaveBeenCalled();
  });

  it('does not re-enter a form Action selection while Connected Account options resolve from Enter, Tab, and pointer picker paths', async () => {
    let resolveFormOpen: (outcome: PluginContributedActionOpenOutcome) => void = () => {
      throw new Error('form open resolver was not initialized');
    };
    // The canonical form controller remains pending while its host-owned Connected
    // Account options resolve.
    const pendingFormOpenAfterConnectedAccountOptions = new Promise<PluginContributedActionOpenOutcome>((resolve) => {
      resolveFormOpen = resolve;
    });
    const action: PluginContributedActionDescriptor = {
      identity: { pluginId: 'acme.channels', localId: 'configure-account' },
      qualifiedActionId: 'acme.channels/configure-account',
      title: 'Configure account',
      description: null,
      icon: null,
      priority: 0,
      placement: 'primary',
      scope: 'session',
      scopes: ['session'],
      slash: { tokens: ['/configure-account'] },
      inputHints: {
        fields: [{
          path: 'account',
          title: 'Account',
          widget: 'select',
          connectedAccountOptions: true,
        }],
      },
      kind: 'form',
    };
    mocks.suggestions = [{
      kind: 'slashCommand',
      key: 'plugin-action:acme.channels/configure-account',
      text: '/acme.channels/configure-account',
      label: '/acme.channels/configure-account',
      pluginContributedAction: action,
    }];
    mocks.selectedSuggestionIndex = 0;
    const onContributedActionSuggestionSelect = vi.fn(() => pendingFormOpenAfterConnectedAccountOptions);
    const [{ AgentInput }, { AgentInputCommandMenu }] = await Promise.all([
      import('./AgentInput'),
      import('./commandMenu/AgentInputCommandMenu'),
    ]);
    const screen = await renderScreen(
      <AgentInput
        value="/configure-account"
        onChangeText={mocks.onChangeText}
        placeholder="p"
        onSend={mocks.onSend}
        autocompleteKinds={['slashCommand']}
        autocompleteSuggestions={async () => mocks.suggestions}
        onContributedActionSuggestionSelect={onContributedActionSuggestionSelect}
      />,
    );
    const input = findMultiTextInput(screen);

    await act(async () => {
      input.props.onFocus?.();
    });
    const menu = screen.findByType(AgentInputCommandMenu);
    await act(async () => {
      input.props.onKeyPress?.({ key: 'Enter', shiftKey: false });
      input.props.onKeyPress?.({ key: 'Tab', shiftKey: false });
      menu.props.onSelect?.({}, 0);
    });
    expect(onContributedActionSuggestionSelect).toHaveBeenCalledOnce();
    expect(onContributedActionSuggestionSelect).toHaveBeenCalledWith(action);

    resolveFormOpen({
      kind: 'unavailable',
      reason: 'host_unavailable',
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.onSend).not.toHaveBeenCalled();
  });

  it('records large-text send flush metadata before sending', async () => {
    const { AgentInput } = await import('./AgentInput');
    const largePrompt = 'x'.repeat(TEXT_INPUT_LARGE_TEXT_VALUE_LENGTH_LIMIT + 1);
    const screen = await renderScreen(
      <AgentInput
        value={largePrompt}
        onChangeText={mocks.onChangeText}
        placeholder="p"
        onSend={mocks.onSend}
        autocompleteKinds={[]}
        autocompleteSuggestions={async () => mocks.suggestions}
        isSendDisabled={false}
        disabled={false}
        showAbortButton={false}
      />
    );

    const input = findMultiTextInput(screen);

    await act(async () => {
      input.props.onKeyPress?.({ key: 'Enter', shiftKey: false });
    });

    expect(mocks.recordLargeTextInputDiagnostic).toHaveBeenCalledWith({
      phase: 'send-flush',
      platform: 'web',
      surface: 'agentInput',
      textLength: largePrompt.length,
      selection: { start: largePrompt.length, end: largePrompt.length },
      valueLength: largePrompt.length,
      liveTextLength: largePrompt.length,
    });
  });

  it('does not send on Enter when sending is disabled', async () => {
    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(<AgentInput
          value="draft"
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => mocks.suggestions}
          isSendDisabled={true}
          disabled={false}
          showAbortButton={false}
        />);

    const input = findMultiTextInput(screen);

    let handled: any = null;
    await act(async () => {
      handled = input.props.onKeyPress?.({ key: 'Enter', shiftKey: false });
    });

    expect(handled).toBe(false);
    expect(mocks.onSend).not.toHaveBeenCalled();
    expect(mocks.historyReset).not.toHaveBeenCalled();
  });

  it.each(['MacIntel', 'Win32'])('only sends ordinary text and the next queued message when steering is unavailable on %s', async (webPlatform) => {
    const { AgentInput } = await import('./AgentInput');
    const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { decideSessionMessageDelivery, resolveSessionComposerSendActions } = await import('@/sync/domains/session/control/submitMode');
    const baseSession = createSessionFixture();
    const session = createSessionFixture({
      active: true, latestTurnStatus: 'in_progress', pendingVersion: 2,
      metadata: { ...baseSession.metadata!, version: '999.0.0' },
      agentState: { capabilities: { inFlightSteerSupported: false, inFlightSteerAvailable: false } },
    });
    const options = { session, configuredMode: 'agent_queue' as const };
    const composer = (value: string) => <AgentInput sessionId={session.id} value={value}
      placeholder="Type" onChangeText={mocks.onChangeText} onSend={mocks.onSend} canSendNextQueued
      alternateSendMode={resolveSessionComposerSendActions(options).alternateMode}
      autocompleteKinds={[]} autocompleteSuggestions={async () => []} />;
    const key = { key: 'Enter', platformOS: 'web', webPlatform,
      metaKey: webPlatform === 'MacIntel', ctrlKey: webPlatform === 'Win32' };
    const screen = await renderScreen(composer('Check the workspace'));
    try {
      await act(async () => { findMultiTextInput(screen).props.onKeyPress?.(key); });
      expect(mocks.onSend).toHaveBeenCalledExactlyOnceWith(undefined);

      mocks.onSend.mockClear();
      await act(async () => { screen.pressByTestId('session-composer-send'); });
      expect(mocks.onSend).toHaveBeenCalledExactlyOnceWith(undefined);
      expect(decideSessionMessageDelivery(options).requestedAction).toEqual({ v: 1, kind: 'enqueue' });
    } finally { await screen.unmount(); }

    mocks.onSend.mockClear();
    const empty = await renderScreen(composer(''));
    try {
      await act(async () => { findMultiTextInput(empty).props.onKeyPress?.(key); });
      expect(mocks.onSend).toHaveBeenCalledExactlyOnceWith({ deliveryIntent: 'agent_queue', sendNextQueued: true });
    } finally { await empty.unmount(); }
  });

  it.each(['agent_queue', 'server_pending'] as const)('uses the resolved %s alternative for a typed draft', async (alternateSendMode) => {
    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(<AgentInput sessionId="s1" value="draft" placeholder="p"
      onChangeText={mocks.onChangeText} onSend={mocks.onSend} alternateSendMode={alternateSendMode}
      autocompleteKinds={[]} autocompleteSuggestions={async () => []} />);
    await act(async () => { findMultiTextInput(screen).props.onKeyPress?.({ key: 'Enter', metaKey: true,
      platformOS: 'web', webPlatform: 'MacIntel' }); });
    expect(mocks.onSend).toHaveBeenCalledExactlyOnceWith({ deliveryIntent: alternateSendMode });
    await screen.unmount();
  });

  it.each([false, true])('sends the next queued message from an empty composer (interrupt=%s)', async (shiftKey) => {
    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(<AgentInput sessionId="s1" value="" placeholder="p"
      onChangeText={mocks.onChangeText} onSend={mocks.onSend} canSendNextQueued
      alternateSendMode="server_pending" autocompleteKinds={[]} autocompleteSuggestions={async () => []} />);
    await act(async () => { findMultiTextInput(screen).props.onKeyPress?.({ key: 'Enter', metaKey: true, shiftKey,
      platformOS: 'web', webPlatform: 'MacIntel' }); });
    expect(mocks.onSend).toHaveBeenCalledExactlyOnceWith({ deliveryIntent: shiftKey ? 'interrupt' : 'agent_queue', sendNextQueued: true });
    expect(mocks.onChangeText).not.toHaveBeenCalled();
    expect(mocks.historyReset).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('uses immediate-send bypass on Cmd+Enter (web)', async () => {
    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(
      <AgentInput
        sessionId="s1"
        value="draft"
        onChangeText={mocks.onChangeText}
        placeholder="p"
        onSend={mocks.onSend}
        autocompleteKinds={[]}
        autocompleteSuggestions={async () => []}
        isSendDisabled={false}
        disabled={false}
        showAbortButton={false}
      />
    );

    const input = findMultiTextInput(screen);

    let handled: any = null;
    await act(async () => {
      handled = input.props.onKeyPress?.({
        key: 'Enter',
        shiftKey: false,
        metaKey: true,
        platformOS: 'web',
        webPlatform: 'MacIntel',
      });
    });

    expect(handled).toBe(true);
    expect(mocks.onSend).toHaveBeenCalledTimes(1);
    expect(mocks.onSend).toHaveBeenCalledWith({ deliveryIntent: 'agent_queue' });
  });

  it('uses immediate-send bypass on Ctrl+Enter for non-Apple web platforms', async () => {
    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(
      <AgentInput
        sessionId="s1"
        value="draft"
        onChangeText={mocks.onChangeText}
        placeholder="p"
        onSend={mocks.onSend}
        autocompleteKinds={[]}
        autocompleteSuggestions={async () => []}
        isSendDisabled={false}
        disabled={false}
        showAbortButton={false}
      />
    );

    const input = findMultiTextInput(screen);

    let handled: any = null;
    await act(async () => {
      handled = input.props.onKeyPress?.({
        key: 'Enter',
        shiftKey: false,
        ctrlKey: true,
        platformOS: 'web',
        webPlatform: 'Win32',
      });
    });

    expect(handled).toBe(true);
    expect(mocks.onSend).toHaveBeenCalledTimes(1);
    expect(mocks.onSend).toHaveBeenCalledWith({ deliveryIntent: 'agent_queue' });
  });

  it('does not optimistically clear existing-session text before send acknowledgement', async () => {
    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(
      <AgentInput
        sessionId="s1"
        value="draft"
        onChangeText={mocks.onChangeText}
        placeholder="p"
        onSend={mocks.onSend}
        autocompleteKinds={[]}
        autocompleteSuggestions={async () => []}
        isSendDisabled={false}
        disabled={false}
        showAbortButton={false}
      />
    );

    const input = findMultiTextInput(screen);

    await act(async () => {
      input.props.onKeyPress?.({ key: 'Enter', shiftKey: false });
    });

    expect(mocks.onSend).toHaveBeenCalledTimes(1);
    expect(mocks.onChangeText).not.toHaveBeenCalledWith('');
  });

  it('preserves an explicitly rebound Mod queue command', async () => {
    localSettingState.values.keyboardShortcutOverridesV1 = { 'composer.sendPending': [{ binding: 'Mod+Alt+Enter' }] };
    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(<AgentInput sessionId="s1" value="draft" placeholder="p"
      onChangeText={mocks.onChangeText} onSend={mocks.onSend} autocompleteKinds={[]} autocompleteSuggestions={async () => []} />);
    await act(async () => { findMultiTextInput(screen).props.onKeyPress?.({ key: 'Enter', altKey: true,
      platformOS: 'web', webPlatform: 'MacIntel' }); });
    expect(mocks.onSend).not.toHaveBeenCalled();
    await act(async () => { findMultiTextInput(screen).props.onKeyPress?.({ key: 'Enter', altKey: true, metaKey: true,
      platformOS: 'web', webPlatform: 'MacIntel' }); });
    expect(mocks.onSend).toHaveBeenCalledExactlyOnceWith({ deliveryIntent: 'server_pending' });
    await screen.unmount();
  });

  it('interrupts with the Shift send shortcut', async () => {
    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(
      <AgentInput
        sessionId="s1"
        value="draft"
        onChangeText={mocks.onChangeText}
        placeholder="p"
        onSend={mocks.onSend}
        autocompleteKinds={[]}
        autocompleteSuggestions={async () => []}
        isSendDisabled={false}
        disabled={false}
        showAbortButton={false}
      />
    );

    const input = findMultiTextInput(screen);

    let handled: any = null;
    await act(async () => {
      handled = input.props.onKeyPress?.({
        key: 'Enter',
        code: 'Enter',
        shiftKey: true,
        metaKey: true,
        platformOS: 'web',
        webPlatform: 'MacIntel',
      });
    });

    expect(handled).toBe(true);
    expect(mocks.onSend).toHaveBeenCalledTimes(1);
    expect(mocks.onSend).toHaveBeenCalledWith({ deliveryIntent: 'interrupt' });
  });

  it('does not treat Ctrl+Enter as immediate-send on Apple web platforms', async () => {
    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(
      <AgentInput
        sessionId="s1"
        value="draft"
        onChangeText={mocks.onChangeText}
        placeholder="p"
        onSend={mocks.onSend}
        autocompleteKinds={[]}
        autocompleteSuggestions={async () => []}
        isSendDisabled={false}
        disabled={false}
        showAbortButton={false}
      />
    );

    const input = findMultiTextInput(screen);

    let handled: any = null;
    await act(async () => {
      handled = input.props.onKeyPress?.({
        key: 'Enter',
        shiftKey: false,
        ctrlKey: true,
        platformOS: 'web',
        webPlatform: 'MacIntel',
      });
    });

    expect(handled).toBe(false);
    expect(mocks.onSend).not.toHaveBeenCalled();
  });

  it('does not cycle permission mode when the mode cycle shortcut is disabled', async () => {
    localSettingState.values.keyboardShortcutDisabledCommandIdsV1 = ['mode.cycle'];
    const onPermissionModeChange = vi.fn();
    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(
      <AgentInput
        sessionId="s1"
        value="draft"
        onChangeText={mocks.onChangeText}
        placeholder="p"
        onSend={mocks.onSend}
        autocompleteKinds={[]}
        autocompleteSuggestions={async () => []}
        isSendDisabled={false}
        disabled={false}
        showAbortButton={false}
        onPermissionModeChange={onPermissionModeChange}
      />
    );

    const input = findMultiTextInput(screen);

    let handled: any = null;
    await act(async () => {
      handled = input.props.onKeyPress?.({ key: 'Tab', code: 'Tab', shiftKey: true });
    });

    expect(handled).toBe(false);
    expect(onPermissionModeChange).not.toHaveBeenCalled();
  });

  it('does not let history replace the text of a disabled composer', async () => {
    mocks.historyMoveUp.mockReturnValue('previous message');

    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(<AgentInput
          value="locked prompt"
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => []}
          sessionId="s1"
          metadata={null}
          disabled
          showAbortButton={false}
        />);

    const input = findMultiTextInput(screen);
    await act(async () => {
      input.props.onStateChange?.({ text: 'locked prompt', selection: { start: 0, end: 0 } });
    });

    await act(async () => {
      input.props.onKeyPress?.({ key: 'ArrowUp', shiftKey: false });
    });

    expect(mocks.onChangeText).not.toHaveBeenCalledWith('previous message');
  });

  it('intercepts ArrowUp at start-of-input on web and applies history text', async () => {
    mocks.historyMoveUp.mockReturnValue('previous message');

    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(<AgentInput
          value="draft"
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => []}
          sessionId="s1"
          metadata={null}
          disabled={false}
          showAbortButton={false}
        />);

    const input = findMultiTextInput(screen);
    // Ensure AgentInput has selection state set to start-of-input.
    await act(async () => {
      input.props.onStateChange?.({ text: 'draft', selection: { start: 0, end: 0 } });
    });

    let handled: any = null;
    await act(async () => {
      handled = input.props.onKeyPress?.({ key: 'ArrowUp', shiftKey: false });
    });

    expect(handled).toBe(true);
    expect(mocks.historyMoveUp).toHaveBeenCalledWith('draft');
    expect(mocks.onChangeText).toHaveBeenCalledWith('previous message');
  });

  it('leaves Mod+ArrowUp to the transcript message cursor instead of recalling history', async () => {
    mocks.historyMoveUp.mockReturnValue('previous message');

    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(<AgentInput
          value=""
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => []}
          sessionId="s1"
          metadata={null}
          disabled={false}
          showAbortButton={false}
        />);

    const input = findMultiTextInput(screen);
    let handled: any = null;
    await act(async () => {
      handled = input.props.onKeyPress?.({ key: 'ArrowUp', metaKey: true, inputState: { text: '', selection: { start: 0, end: 0 } } });
    });
    expect(handled).toBe(false);
    await act(async () => {
      handled = input.props.onKeyPress?.({ key: 'ArrowUp', ctrlKey: true, inputState: { text: '', selection: { start: 0, end: 0 } } });
    });
    expect(handled).toBe(false);
    expect(mocks.historyMoveUp).not.toHaveBeenCalled();
  });

  it('uses live key event selection so ArrowUp at the real input start enters history immediately', async () => {
    mocks.historyMoveUp.mockReturnValue('previous message');

    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(<AgentInput
          value="draft"
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => []}
          sessionId="s1"
          metadata={null}
          disabled={false}
          showAbortButton={false}
        />);

    const input = findMultiTextInput(screen);
    await act(async () => {
      input.props.onStateChange?.({ text: 'draft', selection: { start: 5, end: 5 } });
    });

    let handled: any = null;
    await act(async () => {
      handled = input.props.onKeyPress?.({
        key: 'ArrowUp',
        shiftKey: false,
        inputState: { text: 'draft', selection: { start: 0, end: 0 } },
      });
    });

    expect(handled).toBe(true);
    expect(mocks.historyMoveUp).toHaveBeenCalledWith('draft');
    expect(mocks.onChangeText).toHaveBeenCalledWith('previous message');
  });

  it('does not enter history when live key event selection is mid-text even if stale state says start', async () => {
    mocks.historyMoveUp.mockReturnValue('previous message');

    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(<AgentInput
          value="draft"
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => []}
          sessionId="s1"
          metadata={null}
          disabled={false}
          showAbortButton={false}
        />);

    const input = findMultiTextInput(screen);
    await act(async () => {
      input.props.onStateChange?.({ text: 'draft', selection: { start: 0, end: 0 } });
    });

    let handled: any = null;
    await act(async () => {
      handled = input.props.onKeyPress?.({
        key: 'ArrowUp',
        shiftKey: false,
        inputState: { text: 'draft', selection: { start: 2, end: 2 } },
      });
    });

    expect(handled).toBe(false);
    expect(mocks.historyMoveUp).not.toHaveBeenCalled();
    expect(mocks.onChangeText).not.toHaveBeenCalled();
  });

  it('uses the controlled value after the parent clears the composer before history navigation', async () => {
    mocks.historyMoveUp.mockReturnValue('previous message');

    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(<AgentInput
          value="draft"
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => []}
          sessionId="s1"
          metadata={null}
          disabled={false}
          showAbortButton={false}
        />);

    let input = findMultiTextInput(screen);
    await act(async () => {
      input.props.onStateChange?.({ text: 'draft', selection: { start: 5, end: 5 } });
    });

    await act(async () => {
      screen.tree.update(<AgentInput
          value=""
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => []}
          sessionId="s1"
          metadata={null}
          disabled={false}
          showAbortButton={false}
        />);
    });

    input = findMultiTextInput(screen);
    let handled: any = null;
    await act(async () => {
      handled = input.props.onKeyPress?.({ key: 'ArrowUp', shiftKey: false });
    });

    expect(handled).toBe(true);
    expect(mocks.historyMoveUp).toHaveBeenCalledWith('');
    expect(mocks.onChangeText).toHaveBeenCalledWith('previous message');
  });

  it('does not intercept ArrowUp when cursor is mid-text', async () => {
    mocks.historyMoveUp.mockReturnValue('previous message');

    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(<AgentInput
          value="draft"
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => []}
          sessionId="s1"
          metadata={null}
          disabled={false}
          showAbortButton={false}
        />);

    const input = findMultiTextInput(screen);
    await act(async () => {
      input.props.onStateChange?.({ text: 'draft', selection: { start: 2, end: 2 } });
    });

    let handled: any = null;
    await act(async () => {
      handled = input.props.onKeyPress?.({ key: 'ArrowUp', shiftKey: false });
    });

    expect(handled).toBe(false);
    expect(mocks.historyMoveUp).not.toHaveBeenCalled();
    expect(mocks.onChangeText).not.toHaveBeenCalled();
  });

  it('continues ArrowUp history navigation while browsing even when the cursor is at the end', async () => {
    mocks.historyIsBrowsing.mockReturnValue(true);
    mocks.historyMoveUp.mockReturnValue('older message');

    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(<AgentInput
          value="previous message"
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => []}
          sessionId="s1"
          metadata={null}
          disabled={false}
          showAbortButton={false}
        />);

    const input = findMultiTextInput(screen);
    await act(async () => {
      input.props.onStateChange?.({ text: 'previous message', selection: { start: 16, end: 16 } });
    });

    let handled: any = null;
    await act(async () => {
      handled = input.props.onKeyPress?.({ key: 'ArrowUp', shiftKey: false });
    });

    expect(handled).toBe(true);
    expect(mocks.historyMoveUp).toHaveBeenCalledWith('previous message');
    expect(mocks.onChangeText).toHaveBeenCalledWith('older message');
  });

  it('does not enter history browsing from idle ArrowDown at the end of the input', async () => {
    mocks.historyIsBrowsing.mockReturnValue(false);
    mocks.historyMoveDown.mockReturnValue('should not be used');

    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(<AgentInput
          value="draft"
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => []}
          sessionId="s1"
          metadata={null}
          disabled={false}
          showAbortButton={false}
        />);

    const input = findMultiTextInput(screen);
    await act(async () => {
      input.props.onStateChange?.({ text: 'draft', selection: { start: 5, end: 5 } });
    });

    let handled: any = null;
    await act(async () => {
      handled = input.props.onKeyPress?.({ key: 'ArrowDown', shiftKey: false });
    });

    expect(handled).toBe(false);
    expect(mocks.historyMoveDown).not.toHaveBeenCalled();
  });

  it('passes the current edited history text to ArrowDown while browsing', async () => {
    mocks.historyIsBrowsing.mockReturnValue(true);
    mocks.historyMoveDown.mockReturnValue('draft');

    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(<AgentInput
          value="previous message"
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => []}
          sessionId="s1"
          metadata={null}
          disabled={false}
          showAbortButton={false}
        />);

    const input = findMultiTextInput(screen);

    let handled: any = null;
    await act(async () => {
      handled = input.props.onKeyPress?.({
        key: 'ArrowDown',
        shiftKey: false,
        inputState: {
          text: 'edited recalled message',
          selection: { start: 23, end: 23 },
        },
      });
    });

    expect(handled).toBe(true);
    expect(mocks.historyMoveDown).toHaveBeenCalledWith('edited recalled message');
    expect(mocks.onChangeText).toHaveBeenCalledWith('draft');
  });

  it('resumes a paused retained history session from ArrowDown at the input end', async () => {
    mocks.historyIsBrowsing.mockReturnValue(false);
    mocks.historyHasRetainedSession.mockReturnValue(true);
    mocks.historyMoveDown.mockReturnValue('draft');

    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(<AgentInput
          value="edited recalled message"
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => []}
          sessionId="s1"
          metadata={null}
          disabled={false}
          showAbortButton={false}
        />);

    const input = findMultiTextInput(screen);
    let handled: any = null;
    await act(async () => {
      handled = input.props.onKeyPress?.({
        key: 'ArrowDown',
        shiftKey: false,
        inputState: {
          text: 'edited recalled message',
          selection: { start: 23, end: 23 },
        },
      });
    });

    expect(handled).toBe(true);
    expect(mocks.historyMoveDown).toHaveBeenCalledWith('edited recalled message');
    expect(mocks.onChangeText).toHaveBeenCalledWith('draft');
  });

  it('pauses retained history browsing when the user moves the cursor', async () => {
    mocks.historyIsBrowsing.mockReturnValue(true);
    mocks.historyHasRetainedSession.mockReturnValue(true);

    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(<AgentInput
          value="previous message"
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => []}
          sessionId="s1"
          metadata={null}
          disabled={false}
          showAbortButton={false}
        />);

    const input = findMultiTextInput(screen);
    await act(async () => {
      input.props.onStateChange?.({ text: 'previous message', selection: { start: 4, end: 4 } });
    });

    expect(mocks.historyPause).toHaveBeenCalledWith('previous message');
    expect(mocks.historyReset).not.toHaveBeenCalled();
  });

  it('does not exit history browsing for the state change caused by applying a history entry', async () => {
    mocks.historyIsBrowsing.mockReturnValue(true);
    mocks.historyMoveUp.mockReturnValue('older message');

    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(<AgentInput
          value="previous message"
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => []}
          sessionId="s1"
          metadata={null}
          disabled={false}
          showAbortButton={false}
        />);

    const input = findMultiTextInput(screen);
    await act(async () => {
      input.props.onStateChange?.({ text: 'previous message', selection: { start: 0, end: 0 } });
    });
    mocks.historyReset.mockClear();

    await act(async () => {
      input.props.onKeyPress?.({ key: 'ArrowUp', shiftKey: false });
    });

    expect(mocks.historyReset).not.toHaveBeenCalled();
  });

  it('warms session history when the composer receives focus', async () => {
    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(<AgentInput
          value=""
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => []}
          sessionId="s1"
          metadata={null}
          disabled={false}
          showAbortButton={false}
        />);

    const input = findMultiTextInput(screen);
    await act(async () => {
      input.props.onFocus?.();
    });

    expect(mocks.historyWarmup).toHaveBeenCalledTimes(1);
  });

  it('passes persisted input scroll and selection callbacks to the text input', async () => {
    const { AgentInput } = await import('./AgentInput');
    const onScrollYChange = vi.fn();
    const onSelectionChangePersist = vi.fn();
    const screen = await renderScreen(<AgentInput
          value="draft"
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => []}
          disabled={false}
          showAbortButton={false}
          inputPersistence={{
            initialScrollY: 44,
            initialSelection: { start: 1, end: 3 },
            restoreToken: 'session:s1:1',
            onScrollYChange,
            onSelectionChangePersist,
          }}
        />);

    const input = findMultiTextInput(screen);
    expect(input.props.initialScrollY).toBe(44);
    expect(input.props.scrollRestoreToken).toBe('session:s1:1');
    expect(input.props.onScrollYChange).toBe(onScrollYChange);

    await act(async () => {
      input.props.onStateChange?.({
        text: 'draft',
        selection: { start: 2, end: 4 },
      });
    });

    expect(onSelectionChangePersist).toHaveBeenCalledWith({ start: 2, end: 4 }, 5);
  });

  it('records large-text selection restore metadata without prompt contents', async () => {
    const { AgentInput } = await import('./AgentInput');
    const largePrompt = 'x'.repeat(TEXT_INPUT_LARGE_TEXT_VALUE_LENGTH_LIMIT + 1);
    await renderScreen(<AgentInput
          value={largePrompt}
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => []}
          disabled={false}
          showAbortButton={false}
          inputPersistence={{
            initialSelection: { start: 4, end: 4 },
            restoreToken: 'session:s1:restore',
            onScrollYChange: vi.fn(),
            onSelectionChangePersist: vi.fn(),
          }}
        />);

    expect(mocks.recordLargeTextInputDiagnostic).toHaveBeenCalledWith({
      phase: 'selection-restore',
      platform: 'web',
      surface: 'agentInput',
      textLength: largePrompt.length,
      selection: { start: 4, end: 4 },
      valueLength: largePrompt.length,
    });
    expect(JSON.stringify(mocks.recordLargeTextInputDiagnostic.mock.calls)).not.toContain(largePrompt);
  });

  it('publishes oversized edits synchronously so the controlled value cannot replay an older draft', async () => {
    const { AgentInput } = await import('./AgentInput');
    const largePrompt = 'x'.repeat(TEXT_INPUT_LARGE_TEXT_VALUE_LENGTH_LIMIT + 1);
    const editedPrompt = `${largePrompt}y`;
    const renderElement = (value: string, abortVisible: boolean) => (
      <AgentInput
        value={value}
        onChangeText={mocks.onChangeText}
        placeholder="p"
        onSend={mocks.onSend}
        autocompleteKinds={[]}
        autocompleteSuggestions={async () => []}
        isSendDisabled={false}
        disabled={false}
        showAbortButton={abortVisible}
      />
    );
    const screen = await renderScreen(renderElement(largePrompt, false));
    let input = findMultiTextInput(screen);

    await act(async () => {
      input.props.onStateChange?.({
        text: editedPrompt,
        selection: { start: editedPrompt.length, end: editedPrompt.length },
      });
      input.props.onChangeText?.(editedPrompt);
    });

    expect(mocks.onChangeText).toHaveBeenCalledTimes(1);
    expect(mocks.onChangeText).toHaveBeenCalledWith(editedPrompt);

    await act(async () => {
      screen.tree.update(renderElement(editedPrompt, true));
    });

    input = findMultiTextInput(screen);
    expect(input.props.value).toBe(editedPrompt);
  });

  it('shows an expansion toggle when persisted expansion is available and input content overflows', async () => {
    const { AgentInput } = await import('./AgentInput');
    const onToggle = vi.fn();
    const screen = await renderScreen(<AgentInput
          sessionId="s1"
          value="large draft"
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => []}
          disabled={false}
          showAbortButton={false}
          inputExpansion={{
            expanded: false,
            collapsedMaxHeight: 80,
            onToggle,
          }}
        />);

    const input = findMultiTextInput(screen);
    expect(findAllByTestID(screen, 'agent-input-expand-toggle')).toHaveLength(0);

    await act(async () => {
      input.props.onContentHeightChange?.(96);
    });

    const toggles = findAllByTestID(screen, 'agent-input-expand-toggle');
    expect(toggles).toHaveLength(1);

    await act(async () => {
      toggles[0]!.props.onPress();
    });

    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('does not pause history browsing for extra textarea events after applying a history entry', async () => {
    mocks.historyIsBrowsing.mockReturnValue(true);
    mocks.historyHasRetainedSession.mockReturnValue(true);
    mocks.historyMoveUp.mockReturnValue('older message');

    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(<AgentInput
          value="previous message"
          onChangeText={mocks.onChangeText}
          placeholder="p"
          onSend={mocks.onSend}
          autocompleteKinds={[]}
          autocompleteSuggestions={async () => []}
          sessionId="s1"
          metadata={null}
          disabled={false}
          showAbortButton={false}
        />);

    const input = findMultiTextInput(screen);
    await act(async () => {
      input.props.onStateChange?.({ text: 'previous message', selection: { start: 0, end: 0 } });
    });
    mocks.historyPause.mockClear();

    await act(async () => {
      input.props.onKeyPress?.({ key: 'ArrowUp', shiftKey: false });
      input.props.onStateChange?.({ text: 'older message', selection: { start: 13, end: 13 } });
    });

    expect(mocks.historyPause).not.toHaveBeenCalled();
  });

  it('projects scoped decorations into the input and makes an edit-and-submit lock non-editable', async () => {
    const { AgentInput } = await import('./AgentInput');
    const screen = await renderScreen(<AgentInput
      value="Review this draft"
      onChangeText={mocks.onChangeText}
      placeholder="p"
      onSend={mocks.onSend}
      autocompleteKinds={[]}
      autocompleteSuggestions={async () => []}
      disabled={false}
      showAbortButton={false}
      composerDecorations={[{
        id: 'acme.fixture:mounted-1:analysis',
        key: 'analysis',
        decorations: {
          revision: 1,
          ranges: [{
            range: { start: 0, end: 6 },
            treatment: 'warning',
            label: 'Review highlighted text',
          }],
        },
      }]}
      composerInputLock={{
        mode: 'editAndSubmit',
        reasons: ['Review required'],
      }}
    />);

    expect(findMultiTextInput(screen).props.editable).toBe(false);
    expect(screen.getTextContent()).toContain('Review required');
    expect(findMultiTextInput(screen).props.decorations).toEqual([{
      start: 0, end: 6, treatment: 'warning', label: 'Review highlighted text',
    }]);
    expect(screen.getTextContent()).not.toContain('Review highlighted text');
  });
});
