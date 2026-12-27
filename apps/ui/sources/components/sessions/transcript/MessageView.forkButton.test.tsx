import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestSessionTranscriptSource, renderScreen as renderBaseScreen, wrapWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { makeExternalSessionHistoricalImportLocalId } from '@happier-dev/protocol/sessions/external/historicalImportIdentity';
import type { UserTextMessage } from '@happier-dev/session-core/messages';
import { installMessageViewCommonModuleMocks } from './messageViewTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const routerPushSpy = vi.fn();
const forkSessionSpy = vi.fn();
const openSessionForkStrategyFlowSpy = vi.fn();
const ensureSessionVisibleSpy = vi.fn();
const patchSessionMetadataWithRetrySpy = vi.fn();
const modalAlertSpy = vi.fn();
const resolvePreferredServerIdForSessionIdSpy = vi.fn<(sessionId: string) => string | undefined>();
const storageStoreRef = vi.hoisted(() => ({ current: null as any }));

let replayEnabled = true;
let initialUserMessage: UserTextMessage | null = null;
let committedActionsEnabled = true;
let copyButtonsVisible = true;
let nativeForkServerId: string | null = null;
let sessionMetadata: any = { machineId: 'm1' };
let sessionForkSupportSource: any = { metadata: sessionMetadata };
let projectForSession: any = null;
let machinesState: Record<string, any> = {};

function wrapMessage(element: React.ReactElement) {
  const interaction = { canSendMessages: true, canApprovePermissions: true, canFork: true, canOpenFiles: true, canPreviewMedia: true };
  const authenticated = <InjectedAuthProvider credentials={null}>{element}</InjectedAuthProvider>;
  if (nativeForkServerId) {
    return <AppSessionTranscriptSourceProvider sessionId="s1" serverId={nativeForkServerId} interaction={interaction}>
      {authenticated}
    </AppSessionTranscriptSourceProvider>;
  }
  const source = createTestSessionTranscriptSource({
    sessionId: 's1', serverId: 'server-a', metadata: sessionMetadata,
    forkSupportSource: sessionForkSupportSource,
    workspacePath: projectForSession?.key?.path ?? sessionMetadata?.path ?? null,
    interaction,
    navigate: routerPushSpy,
  });
  return wrapWithSessionTranscriptSource(authenticated, { ...source,
    useInitialUserMessage: enabled => enabled ? initialUserMessage : null,
  });
}

async function renderScreen(element: React.ReactElement) {
  const screen = await renderBaseScreen(wrapMessage(element));
  return { ...screen, update: (next: React.ReactElement) => screen.update(wrapMessage(next)) };
}

function flattenStyleProp(style: any): any {
  if (!style) return style;
  if (Array.isArray(style)) {
    return Object.assign({}, ...style.filter(Boolean).map(flattenStyleProp));
  }
  if (typeof style === 'object') return style;
  return {};
}

function getActionContainer(screen: any, messageId: string) {
  // The slot exists whether or not the row is revealed (a closed web row mounts no controls).
  const actionSlot = screen.findByTestId(`transcript-message-actions:${messageId}`);
  expect(actionSlot).toBeTruthy();
  const actionContainer = findAncestor(actionSlot, (node: any) => {
    const style = flattenStyleProp(node.props?.style);
    return (
      style?.position === 'absolute' &&
      style?.flexDirection === 'row' &&
      style?.justifyContent === 'flex-end'
    );
  });
  expect(actionContainer).toBeTruthy();
  return actionContainer!;
}

function getActionSlot(screen: any, messageId: string) {
  const actionSlot = screen.findByTestId(`transcript-message-actions:${messageId}`);
  expect(actionSlot).toBeTruthy();
  return actionSlot!;
}

function findForkMenu(root: renderer.ReactTestInstance, messageId: string) {
  return root.findAll((node) => node.props.testID === 'plugin-message-actions-overflow-menu' && Array.isArray(node.props.items))
    .find((menu) => menu.props.items.some((item: { testID?: string }) => item.testID === `transcript-message-fork:${messageId}`));
}

async function selectFork(screen: Awaited<ReturnType<typeof renderScreen>>, messageId: string) {
  const menu = findForkMenu(screen.tree.root, messageId);
  if (!menu) throw new Error(`Missing Fork action for ${messageId}`);
  await act(async () => { await menu.props.onSelect('fork'); });
}

function findAncestor(instance: any, predicate: (node: any) => boolean) {
  let current = instance?.parent ?? null;
  while (current) {
    if (predicate(current)) return current;
    current = current.parent ?? null;
  }
  return null;
}

function setHydratedForkChildSession(
  childSessionId: string,
  parentSessionId: string = 's1',
  includeForkMetadata: boolean = true,
) {
  storageStoreRef.current.getState().sessions[childSessionId] = {
    id: childSessionId,
    seq: 1,
    createdAt: 0,
    activeAt: 0,
    metadata: {
      path: '/tmp/project',
      host: 'localhost',
      ...(includeForkMetadata
        ? {
            forkV1: {
              v: 1,
              parentSessionId,
              parentCutoffSeqInclusive: 5,
              createdAtMs: 1,
              strategy: 'message',
            },
          }
        : {}),
    },
    metadataVersion: 1,
    agentState: null,
    agentStateVersion: 1,
    updatedAt: 0,
    active: true,
    thinking: false,
    thinkingAt: 0,
    presence: 'online',
  };
}

installMessageViewCommonModuleMocks({
  reactNative: async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
      Dimensions: { get: () => ({ width: 1200, height: 800, scale: 1, fontScale: 1 }) },
      Platform: {
        OS: 'web',
        select: <T,>(options: { web?: T; default?: T; native?: T; ios?: T; android?: T }) =>
          options?.web ?? options?.default ?? options?.native ?? options?.ios ?? options?.android,
      },
      View: ({ children, style, ...props }: any) =>
        React.createElement('View', { ...props, style: flattenStyleProp(style) }, children),
      Text: 'Text',
      ActivityIndicator: 'ActivityIndicator',
      Pressable: 'Pressable',
    });
  },
  unistyles: async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
  },
  text: async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
      translate: (key: string) => key,
    });
  },
  modal: async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    const modalMock = createModalModuleMock();
    modalMock.spies.alert.mockImplementation((...args: any[]) => modalAlertSpy(...args));
    return modalMock.module;
  },
  router: async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const routerMock = createExpoRouterMock();
    routerMock.spies.push.mockImplementation((value: unknown) => routerPushSpy(value));
    return routerMock.module;
  },
  storage: async (importOriginal) => {
    const { createPartialStorageModuleMock, createStorageStoreMock } = await import('@/dev/testkit/mocks/storage');
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    const storageStore = createStorageStoreMock({
      sessions: {
        s1: {
          id: 's1',
          metadata: sessionMetadata,
          updatedAt: 0,
          active: true,
        },
      },
      sessionMessagesHistoryStartLoaded: {},
      machines: machinesState,
      getProjectForSession: (sessionId: string) => (sessionId === 's1' ? projectForSession : null),
    } as any);
    storageStoreRef.current = storageStore;
    return createPartialStorageModuleMock(importOriginal, {
      useSetting: (key: keyof typeof settingsDefaults) => {
        if (key === 'transcriptMessageForkActionEnabled' || key === 'transcriptMessageCopyActionEnabled') return committedActionsEnabled;
        if (key === 'sessionReplayEnabled') return replayEnabled;
        if (key === 'sessionThinkingDisplayMode') return 'inline';
        if (key === 'toolViewTimelineChromeMode') return 'cards';
        return settingsDefaults[key];
      },
      useSession: () => ({
        id: 's1',
        seq: 1,
        createdAt: 0,
        updatedAt: 0,
        active: true,
        activeAt: 0,
        metadata: sessionMetadata,
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
      }),
      useSessionInteractionSource: () => ({
        accessLevel: undefined,
        canApprovePermissions: undefined,
        active: true,
      }),
      useSessionForkSupportSource: () => sessionForkSupportSource,
      useSessionWorkspacePath: () => projectForSession?.key?.path ?? sessionMetadata?.path ?? null,
      useSessionMessagesById: () => ({}),
      useSessionMessagesReducerState: () => ({} as any),
      storage: storageStore,
    });
  },
});

vi.mock('@/components/markdown/MarkdownView', () => ({
  MarkdownView: (props: any) => React.createElement('MarkdownView', props),
}));

vi.mock('@/components/sessions/transcript/transcriptRowActionVisibility', () => ({
  shouldShowTranscriptRowActions: () => copyButtonsVisible,
  shouldShowTranscriptRowPinAction: () => copyButtonsVisible,
}));

vi.mock('@/sync/ops', () => ({
  forkSession: (...args: any[]) => forkSessionSpy(...args),
}));

vi.mock('@/components/sessions/fork/openSessionForkStrategyFlow', () => ({
  openSessionForkStrategyFlow: (...args: any[]) => openSessionForkStrategyFlowSpy(...args),
}));

vi.mock('@/sync/sync', () => ({
  sync: {
    submitMessage: vi.fn(),
    ensureSessionVisibleForMessageRoute: (
      sessionId: string,
      options?: { forceRefresh?: boolean; serverId?: string },
    ) =>
      ensureSessionVisibleSpy(sessionId, options),
    patchSessionMetadataWithRetry: (...args: any[]) => patchSessionMetadataWithRetrySpy(...args),
  },
}));

vi.mock('expo-clipboard', () => ({
  setStringAsync: vi.fn(),
}));

vi.mock('@expo/vector-icons', async () => {
  const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
  return createExpoVectorIconsMock();
});

vi.mock('@/components/sessions/transcript/structured/StructuredMessageBlock', () => ({
  StructuredMessageBlock: () => null,
  renderStructuredMessage: () => null,
}));

vi.mock('@/components/sessions/linkedFiles/extractWorkspaceFileMentions', () => ({
  extractWorkspaceFileMentions: () => [],
}));

vi.mock('@/components/sessions/transcript/references/StructuredReferencesRow', () => ({
  StructuredReferencesRow: () => null,
}));

vi.mock('@/components/tools/shell/views/ToolView', () => ({
  ToolView: () => null,
}));

vi.mock('@/components/tools/shell/views/ToolTimelineRow', () => ({
  ToolTimelineRow: () => null,
}));

vi.mock('@/components/sessions/transcript/thinking/ThinkingTimelineRow', () => ({
  ThinkingTimelineRow: ({ children }: any) => React.createElement(React.Fragment, null, children),
}));

vi.mock('@/components/sessions/attachments/messages/AttachmentsMessageRow', () => ({
  AttachmentsMessageRow: () => null,
}));

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
  useFeatureEnabled: () => false,
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId', () => ({
  resolvePreferredServerIdForSessionId: (sessionId: string) =>
    resolvePreferredServerIdForSessionIdSpy(sessionId),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async (importOriginal) => {
  const { answerMachineProjectionDescribeAtRpcBoundary } = await import('@/dev/testkit/mocks/machineProjectionRpc');
  const { PluginProjectionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
  return {
    ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>(),
    machineRpcWithServerScope: answerMachineProjectionDescribeAtRpcBoundary((machineId, { serverId }) => {
      if (!nativeForkServerId || machineId !== 'm1' || serverId !== nativeForkServerId) {
        return { supported: false, reason: 'not-supported' };
      }
      return {
        supported: true,
        projection: PluginProjectionV2Schema.parse({
          v: 2, generation: 1,
          agentsById: {
            opencode: {
              id: 'opencode', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
              capabilities: { sessions: { open: ['fork'], delivery: ['newTurn'], cancel: true } },
            },
          },
        }),
      };
    }),
  };
});

const { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } =
  await import('@/dev/testkit/harness/homeGovernanceHarness');
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

async function setNativeForkSource() {
  nativeForkServerId = await homes.addHome({ name: 'Fork test Home', serverUrl: 'https://fork-menu.test', accountId: 'fork-owner' });
  replayEnabled = false;
  sessionMetadata = { machineId: 'm1', flavor: 'opencode', opencodeBackendMode: 'server',
    agentRuntimeCapabilitiesV1: { sessionCapabilities: { sessionListing: 'supported',
      sessionFork: { conversation: 'supported', fromMessage: 'supported' }, sessionRollback: { conversation: 'unsupported' } } } };
  sessionForkSupportSource = { serverId: nativeForkServerId, metadata: sessionMetadata };
}

// Compile the real message graph during collection, after installing its boundaries.
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { AppSessionTranscriptSourceProvider } = await import('./source/appSessionTranscriptSource');
await import('./MessageView');

describe('MessageView historical fork', () => {
  beforeEach(() => {
    committedActionsEnabled = true;
    routerPushSpy.mockReset();
    forkSessionSpy.mockReset();
    openSessionForkStrategyFlowSpy.mockReset();
    ensureSessionVisibleSpy.mockReset();
    patchSessionMetadataWithRetrySpy.mockReset();
    modalAlertSpy.mockReset();
    resolvePreferredServerIdForSessionIdSpy.mockReset();
    resolvePreferredServerIdForSessionIdSpy.mockReturnValue('server-a');
    ensureSessionVisibleSpy.mockImplementation(async (sessionId: string) => {
      setHydratedForkChildSession(sessionId);
      return { kind: 'available', sessionId, serverId: 'server-a' };
    });
    replayEnabled = true;
    initialUserMessage = null;
    copyButtonsVisible = true;
    nativeForkServerId = null;
    sessionMetadata = { machineId: 'm1' };
    sessionForkSupportSource = { metadata: sessionMetadata };
    projectForSession = null;
    machinesState = {};
  });

  afterEach(async () => {
    await standardCleanup();
    if (nativeForkServerId) await homes.reset();
  });

  it.each(['user-text', 'agent-text'] as const)('removes disabled fork and copy actions from mounted and recycled %s rows', async (kind) => {
    const { MessageView } = await import('./MessageView');
    const message = { kind, id: 'off', localId: 'off-local', createdAt: 1, text: 'hello', seq: 5 };
    const element = <MessageView sessionId="s1" metadata={sessionMetadata} message={message} />;
    const screen = await renderScreen(element);
    expect(screen.findHostByTestId('transcript-message-copy:off')).not.toBeNull();
    expect(findForkMenu(screen.tree.root, 'off')).toBeDefined();
    committedActionsEnabled = false;
    await screen.update(element);
    expect(screen.findHostByTestId('transcript-message-copy:off')).toBeNull();
    expect(findForkMenu(screen.tree.root, 'off')).toBeUndefined();
    await screen.update(<MessageView sessionId="s1" metadata={sessionMetadata} message={{ ...message, id: 'recycled' }} />);
    expect(screen.findHostByTestId('transcript-message-copy:recycled')).toBeNull();
    expect(findForkMenu(screen.tree.root, 'recycled')).toBeUndefined();
  });

  it('does not use pointerEvents prop on web when actions are hidden (prevents click interception)', async () => {
    copyButtonsVisible = false;
    const { MessageView } = await import('./MessageView');

    const message: any = { kind: 'agent-text', id: 'm1', createdAt: 1, text: 'hi', isThinking: false, seq: 5 };

    const screen = await renderScreen(<MessageView message={message} metadata={null} sessionId="s1" />);

    const actionContainer = getActionContainer(screen, 'm1');
    expect(actionContainer.props.pointerEvents).toBeUndefined();

    const style = actionContainer.props.style;
    const flattened = flattenStyleProp(style);
    expect(flattened.pointerEvents).toBe('box-none');
    expect(flattenStyleProp(getActionSlot(screen, 'm1').props.style).pointerEvents).toBe('none');
  });

  it('does not pass pointerEvents prop on web transcript row containers', async () => {
    const { MessageView } = await import('./MessageView');
    const message: any = { kind: 'agent-text', id: 'm2', createdAt: 2, text: 'hello', isThinking: false, seq: 6 };

    const screen = await renderScreen(<MessageView message={message} metadata={null} sessionId="s1" />);

    const actionContainer = getActionContainer(screen, 'm2');
    const rowContainer = findAncestor(actionContainer, (node: any) => typeof node.props?.onPointerEnter === 'function' && typeof node.props?.onPointerLeave === 'function');
    expect(rowContainer).toBeTruthy();
    expect(rowContainer?.props.pointerEvents).toBeUndefined();
  });

  it('keeps visible action controls interactive without forcing global overlay priority', async () => {
    copyButtonsVisible = true;
    const { MessageView } = await import('./MessageView');

    const message: any = { kind: 'agent-text', id: 'm1', createdAt: 1, text: 'hi', isThinking: false, seq: 5 };

    const screen = await renderScreen(<MessageView message={message} metadata={null} sessionId="s1" />);

    const actionContainer = getActionContainer(screen, 'm1');
    expect(actionContainer.props.pointerEvents).toBeUndefined();

    const style = actionContainer.props.style;
    const flattened = flattenStyleProp(style);
    expect(flattened.pointerEvents).toBe('box-none');
    expect(flattened.zIndex).toBeUndefined();
    expect(flattenStyleProp(getActionSlot(screen, 'm1').props.style).pointerEvents).toBe('auto');
  });

  it.each(['user-text', 'agent-text'] as const)('offers a replay fork from a committed %s row', async (kind) => {
    const { MessageView } = await import('./MessageView');
    const message = { kind, id: 'm1', createdAt: 1, text: 'hi', seq: 5, localId: null, isThinking: false };
    const screen = await renderScreen(<MessageView message={message} metadata={null} sessionId="s1" />);
    expect(findForkMenu(screen.tree.root, 'm1')).toBeDefined();
  });

  it.each([1, 3])('offers Fork for the first user prompt at seq %s with Replay off', async (firstSeq) => {
    replayEnabled = false;
    const { MessageView } = await import('./MessageView');
    const first = { kind: 'user-text', id: 'first', createdAt: 1, text: '  Draft this  ', seq: firstSeq, localId: null } as const;
    if (firstSeq > 1) initialUserMessage = first;
    const later = { ...first, seq: 7, id: 'later' } as const;
    const screen = await renderScreen(<>
      <MessageView message={first} metadata={null} sessionId="s1" />
      <MessageView message={later} metadata={null} sessionId="s1" />
    </>);

    await selectFork(screen, first.id);
    expect(openSessionForkStrategyFlowSpy).toHaveBeenCalledWith(expect.objectContaining({
      forkPoint: { type: 'seq', upToSeqInclusive: firstSeq }, restoredDraftText: '  Draft this  ',
      firstUserSequence: firstSeq > 1 ? firstSeq : undefined,
    }));
    expect(findForkMenu(screen.tree.root, later.id)).toBeUndefined();
  });

  it.each([
    ['user', { kind: 'user-text', id: 'm1', createdAt: 1, text: 'hi', seq: 5 }],
    ['agent', { kind: 'agent-text', id: 'm1', createdAt: 1, text: 'hi', isThinking: false, seq: 5 }],
  ])('does not expose %s fork actions when the surface grant denies fork', async (_kind, message) => {
    const { MessageView } = await import('./MessageView');

    const screen = await renderScreen(
      <MessageView
        message={message as any}
        metadata={null}
        sessionId="s1"
        interaction={{
          canSendMessages: false,
          canApprovePermissions: false,
          permissionDisabledReason: 'public',
          canFork: false,
        }}
      />,
    );

    expect(findForkMenu(screen.tree.root, 'm1')).toBeUndefined();
    expect(forkSessionSpy).not.toHaveBeenCalled();
  });

  it('rechecks the current surface grant before a stale mounted fork handler can open the strategy modal', async () => {
    const { MessageView } = await import('./MessageView');
    const message: any = { kind: 'agent-text', id: 'm1', createdAt: 1, text: 'hi', isThinking: false, seq: 5 };
    const allowedInteraction = {
      canSendMessages: true,
      canApprovePermissions: true,
      canFork: true,
    } as const;
    const deniedInteraction = {
      canSendMessages: false,
      canApprovePermissions: false,
      canFork: false,
      permissionDisabledReason: 'public',
    } as const;

    const screen = await renderScreen(
      <MessageView message={message} metadata={null} sessionId="s1" interaction={allowedInteraction} />,
    );
    const stalePress = findForkMenu(screen.tree.root, 'm1')?.props.onSelect;
    expect(typeof stalePress).toBe('function');

    act(() => {
      screen.update(
        <MessageView message={message} metadata={null} sessionId="s1" interaction={deniedInteraction} />,
      );
    });
    expect(findForkMenu(screen.tree.root, 'm1')).toBeUndefined();

    await act(async () => {
      await stalePress('fork');
    });
    expect(openSessionForkStrategyFlowSpy).not.toHaveBeenCalled();
    expect(forkSessionSpy).not.toHaveBeenCalled();
  });

  it('renders the newly granted fork action in the first committed same-session render', async () => {
    const { MessageView } = await import('./MessageView');
    const message: any = { kind: 'agent-text', id: 'm1', createdAt: 1, text: 'hi', isThinking: false, seq: 5 };
    const deniedInteraction = {
      canSendMessages: false,
      canApprovePermissions: false,
      canFork: false,
      permissionDisabledReason: 'public',
    } as const;
    const allowedInteraction = {
      canSendMessages: true,
      canApprovePermissions: true,
      canFork: true,
    } as const;
    const screen = await renderScreen(
      <MessageView message={message} metadata={null} sessionId="s1" interaction={deniedInteraction} />,
    );
    expect(findForkMenu(screen.tree.root, 'm1')).toBeUndefined();

    await act(async () => {
      screen.update(
        <MessageView message={message} metadata={null} sessionId="s1" interaction={allowedInteraction} />,
      );
    });
    expect(findForkMenu(screen.tree.root, 'm1')).toBeDefined();
  });

  it('keeps the committed fork grant authoritative through an abandoned same-session denied render', async () => {
    const { MessageView } = await import('./MessageView');
    const message: any = { kind: 'agent-text', id: 'm1', createdAt: 1, text: 'hi', isThinking: false, seq: 5 };
    const allowedInteraction = {
      canSendMessages: true,
      canApprovePermissions: true,
      canFork: true,
    } as const;
    const deniedInteraction = {
      canSendMessages: false,
      canApprovePermissions: false,
      canFork: false,
      permissionDisabledReason: 'public',
    } as const;
    const neverSettles = new Promise<never>(() => {});
    const SuspendAfterRow = (props: Readonly<{ shouldSuspend: boolean }>) => {
      if (props.shouldSuspend) throw neverSettles;
      return null;
    };
    const renderMessage = (interaction: typeof allowedInteraction | typeof deniedInteraction, shouldSuspend = false) => (
      <React.Suspense fallback={null}>
        <MessageView message={message} metadata={null} sessionId="s1" interaction={interaction} />
        <SuspendAfterRow shouldSuspend={shouldSuspend} />
      </React.Suspense>
    );
    let tree!: renderer.ReactTestRenderer;

    await act(async () => {
      tree = renderer.create(wrapMessage(renderMessage(allowedInteraction)), {
        unstable_isConcurrent: true,
      } as unknown as renderer.TestRendererOptions);
    });
    const stalePress = findForkMenu(tree.root, 'm1')?.props.onSelect;
    expect(typeof stalePress).toBe('function');

    await act(async () => {
      React.startTransition(() => {
        tree.update(wrapMessage(renderMessage(deniedInteraction, true)));
      });
      await Promise.resolve();
    });

    await act(async () => {
      await stalePress('fork');
    });
    expect(openSessionForkStrategyFlowSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      tree.update(wrapMessage(renderMessage(deniedInteraction)));
    });
    expect(findForkMenu(tree.root, 'm1')).toBeUndefined();

    await act(async () => {
      tree.unmount();
    });
  });

  it('does not render fork button when message seq is 0 (uncommitted)', async () => {
    const { MessageView } = await import('./MessageView');

    const message: any = { kind: 'agent-text', id: 'm1', createdAt: 1, text: 'hi', isThinking: false, seq: 0 };

    const screen = await renderScreen(<MessageView message={message} metadata={null} sessionId="s1" />);

    expect(findForkMenu(screen.tree.root, 'm1')).toBeUndefined();
  });

  it('opens the strategy modal for a committed user message with its exact cutoff and restored draft', async () => {
    sessionMetadata = { machineId: 'm-stale', path: '/workspace/repo', homeDir: '/workspace' };
    projectForSession = {
      key: {
        machineId: 'm-target',
        path: '/workspace/repo',
      },
    };
    machinesState = {
      'm-target': {
        id: 'm-target',
        active: true,
        activeAt: 10,
        metadata: { host: 'workstation.local' },
      },
    };
    const { MessageView } = await import('./MessageView');

    const message: any = { kind: 'user-text', id: 'm1', createdAt: 1, text: 'hi', seq: 5 };

    const screen = await renderScreen(<MessageView message={message} metadata={null} sessionId="s1" />);

    await selectFork(screen, 'm1');

    // No fork effect is issued before the user has chosen a strategy.
    expect(forkSessionSpy).not.toHaveBeenCalled();
    expect(routerPushSpy).not.toHaveBeenCalled();
    expect(openSessionForkStrategyFlowSpy).toHaveBeenCalledTimes(1);
    expect(openSessionForkStrategyFlowSpy).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 's1',
      forkPoint: { type: 'seq', upToSeqInclusive: 5 },
      serverId: 'server-a',
      restoredDraftText: 'hi',
      sourcePreview: 'hi',
      sourceMessageId: 'm1',
    }));
  });

  it('navigates to the fork child through the scoped session href once the modal opens it', async () => {
    const { MessageView } = await import('./MessageView');
    const message: any = { kind: 'user-text', id: 'm1', createdAt: 1, text: 'hi', seq: 5 };

    const screen = await renderScreen(<MessageView message={message} metadata={null} sessionId="s1" />);
    await selectFork(screen, 'm1');

    const flowArgs = openSessionForkStrategyFlowSpy.mock.calls[0]?.[0] as any;
    await act(async () => { await flowArgs.navigateToSession('child-1'); });
    expect(routerPushSpy).toHaveBeenCalledWith('/session/child-1?serverId=server-a');
  });

  it('carries the replay seed budget and summary runner the account settings resolve', async () => {
    const { MessageView } = await import('./MessageView');
    const message: any = { kind: 'agent-text', id: 'm1', createdAt: 1, text: 'hi', isThinking: false, seq: 5 };

    const screen = await renderScreen(<MessageView message={message} metadata={null} sessionId="s1" />);
    await selectFork(screen, 'm1');

    const flowArgs = openSessionForkStrategyFlowSpy.mock.calls[0]?.[0] as any;
    expect(flowArgs.replayEnabled).toBe(true);
    expect(flowArgs.settings).toEqual(expect.objectContaining({ sessionReplayEnabled: true }));
  });

  it('opens the historical fork flow when only native fork is available', async () => {
    await setNativeForkSource();

    const { MessageView } = await import('./MessageView');
    const message: any = { kind: 'agent-text', id: 'm1', createdAt: 1, text: 'hi', isThinking: false, seq: 5 };

    const screen = await renderScreen(<MessageView message={message} metadata={null} sessionId="s1" />);
    await waitForHomeGovernance(() => expect(findForkMenu(screen.tree.root, 'm1')).toBeDefined());
    await selectFork(screen, 'm1');

    expect(openSessionForkStrategyFlowSpy).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 's1',
      replayEnabled: false,
      forkPoint: { type: 'seq', upToSeqInclusive: 5 },
      sourceMessageId: 'm1',
    }));
  });

  it.each(['user-text', 'agent-text'] as const)('offers a native-only fork on a later %s row in an imported conversation', async (kind) => {
    await setNativeForkSource();

    const { MessageView } = await import('./MessageView');
    const imported = {
      kind, id: 'imported', createdAt: 1, text: 'History from the provider', seq: 5,
      localId: makeExternalSessionHistoricalImportLocalId({
        agentId: 'opencode', remoteSessionId: 'source', directItemId: 'historical-entry',
      }),
    };
    const later = { ...imported, id: 'later', localId: 'live-message', text: 'A new turn after takeover', seq: 6 };

    const screen = await renderScreen(<>
      <MessageView message={imported} metadata={null} sessionId="s1" />
      <MessageView message={later} metadata={null} sessionId="s1" />
    </>);
    await waitForHomeGovernance(() => expect(findForkMenu(screen.tree.root, 'later')).toBeDefined());
    expect(findForkMenu(screen.tree.root, 'imported')).toBeUndefined();
  });

  it('selects the same historical cutoff from the Android message context menu', async () => {
    const { Platform } = await import('react-native');
    const previousPlatform = Platform.OS;
    (Platform as { OS: string }).OS = 'android';
    try {
      await setNativeForkSource();

      const { MessageView } = await import('./MessageView');
      const message: any = { kind: 'agent-text', id: 'm1', createdAt: 1, text: 'hi', isThinking: false, seq: 5 };
      const { HappierUiPlatformProvider } = await import('@happier-dev/plugin-ui/environment');
      const screen = await renderScreen(<HappierUiPlatformProvider platform={{ platform: 'android', colorScheme: 'light' }}>
        <MessageView message={message} metadata={null} sessionId="s1" />
      </HappierUiPlatformProvider>);

      const { ContextMenu } = await import('@/components/ui/forms/dropdown/ContextMenu');
      const menu = await waitForHomeGovernance(() => {
        const found = screen.tree.root.findAllByType(ContextMenu)
          .find((node) => node.props.items?.some((item: { testID?: string }) => item.testID === 'transcript-message-fork:m1'));
        if (!found) throw new Error('Missing Fork action for m1');
        return found;
      });
      await act(async () => { await menu.props.onSelect('fork'); });
      expect(openSessionForkStrategyFlowSpy).toHaveBeenCalledWith(expect.objectContaining({
        replayEnabled: false,
        forkPoint: { type: 'seq', upToSeqInclusive: 5 },
        sourceMessageId: 'm1',
      }));
      await screen.unmount();
    } finally {
      (Platform as { OS: string }).OS = previousPlatform;
    }
  });

  it('still opens the strategy modal when session metadata machineId is missing', async () => {
    sessionMetadata = {};
    sessionForkSupportSource = { metadata: sessionMetadata };
    const { MessageView } = await import('./MessageView');
    const message: any = { kind: 'agent-text', id: 'm1', createdAt: 1, text: 'hi', isThinking: false, seq: 5 };

    const screen = await renderScreen(<MessageView message={message} metadata={null} sessionId="s1" />);

    await selectFork(screen, 'm1');

    expect(modalAlertSpy).not.toHaveBeenCalled();
    expect(openSessionForkStrategyFlowSpy).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 's1',
      forkPoint: { type: 'seq', upToSeqInclusive: 5 },
      machineId: null,
      serverId: 'server-a',
    }));
  });

  it('uses the layout1 owner metadata view for the fork machine fallback', async () => {
    sessionMetadata = {};
    sessionForkSupportSource = {
      metadataLayoutVersion: 1,
      metadata: { machineId: 'shared-decoy-machine' },
      ownerMetadataView: { machineId: 'owner-machine' },
      serverId: 'server-a',
    };
    const { MessageView } = await import('./MessageView');
    const message: any = { kind: 'agent-text', id: 'm1', createdAt: 1, text: 'hi', isThinking: false, seq: 5 };

    const screen = await renderScreen(<MessageView message={message} metadata={null} sessionId="s1" />);
    await selectFork(screen, 'm1');

    expect(openSessionForkStrategyFlowSpy).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'owner-machine',
      serverId: 'server-a',
    }));
  });

});
