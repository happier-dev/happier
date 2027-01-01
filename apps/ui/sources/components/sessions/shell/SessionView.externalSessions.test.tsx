import { installationXWingPublicKeyAnswer } from '@/dev/testkit/fixtures/machineFixtures';
import 'fake-indexeddb/auto';
import * as React from 'react';
import { installationRecipientAnswerFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createReactNavigationNativeMock } from '@/dev/testkit/mocks/reactNavigation';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  ApprovalRequestV1Schema} from '@happier-dev/protocol/approvals/approvalRequestV1';
import {
  buildApprovalRequestArtifactHeaderV1} from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import {
  buildProviderAccountUsageRecordId,
  ProviderAccountUsageSnapshotV1Schema} from '@happier-dev/protocol/connect/account-usage-primitives';
import { getActionSpec, type PublicActionInputById } from '@happier-dev/protocol/actions/actionSpecs';
import {
  bindExternalActionExecutionAuthorizationHttpPathV1,
  EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1,
  ExternalActionExecutionAuthorizationRequestV1Schema,
  ExternalActionExecutionAuthorizationV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import {
  buildSystemSessionMetadataV1} from '@happier-dev/protocol/sessions/control/contract';
import {
  ExternalSessionOperationSharedPresentationV1Schema} from '@happier-dev/protocol/sessions/external/operationV1';
import {
  HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1} from '@happier-dev/protocol/runtime/input/structuredInputV1';
import {
  DaemonContributionRegistryProjectionDescribeRequestSchema,
  PluginProjectionV2Schema,
  type PluginProjectionV2,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import {
  ParticipantRecipientV1Schema} from '@happier-dev/protocol/messages/structured/participantMessageV1';
import {
  StrictJsonValueSchema} from '@happier-dev/protocol/json/strictJsonValue';
import {
  SessionDraftDocumentV1Schema} from '@happier-dev/protocol/drafts/sessionDrafts';
import {
  SessionCurrentProjectionRecordV1Schema} from '@happier-dev/protocol/sessions/listing/response';
import {
  SessionMetadataTuplePatchV1Schema,
  SessionMetadataTuplePatchSuccessV1Schema} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import {
  SessionRuntimeIssueV1Schema} from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import {
  MACHINE_PLAIN_DATA_KEY_MARKER,
  encodePlainMachineStoredContent} from '@happier-dev/protocol/machines/machineStoredContent';
import {
  ExternalSessionStatusGetRequestSchema,
  ExternalSessionStatusGetResponseSchema,
  ExternalSessionAttachRequestSchema,
  ExternalSessionAttachResponseSchema,
  ExternalSessionDetachRequestSchema,
  ExternalSessionDetachResponseSchema,
  ExternalSessionTranscriptPageRequestSchema,
  ExternalSessionTranscriptPageResponseSchema,
  ExternalSessionTranscriptReadAfterRequestSchema,
  ExternalSessionTranscriptReadAfterResponseSchema} from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import {
  ExternalSessionTranscriptRefreshReadAfterRequestV1Schema,
  ExternalSessionTranscriptRefreshReadAfterResponseV1Schema} from '@happier-dev/protocol/sessions/external/secureRefreshV1';
import {
  WorkspaceAnchorsResolveRequestV1Schema,
  WorkspaceAnchorsResolveResponseV1Schema,
} from '@happier-dev/protocol/workspace/anchors/v1';
import { ExternalSessionTakeoverStartInputV1Schema, ExternalSessionOperationActionResponseV1Schema,
  ExternalSessionOperationProgressV1Schema, EXTERNAL_SESSION_OPERATION_TIMELINES_V1 } from '@happier-dev/protocol/sessions';
import {
  SessionUsageLimitCheckNowRequestV1Schema,
  SessionUsageLimitCheckNowResponseV1Schema,
  type SessionUsageLimitCheckNowResponseV1,
} from '@happier-dev/protocol/sessions/work-state';
import { buildUsageLimitIssueFingerprint } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ExecutionRunStartRequestSchema, ExecutionRunEnsureOrStartRequestSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/index';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import type { FetchedMachineRow } from '@/sync/engine/machines/syncMachines';

import {
  computeExistingSessionComposerInputMaxHeight,
  computeExistingSessionComposerPanelMaxHeight,
} from '@/components/sessions/agentInput/inputMaxHeight';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionMessagesFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { saveWorkspaceReviewCommentsDrafts } from '@/sync/domains/state/sessionPersistence';
import { buildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { SessionHeaderExternalAgentStatus } from './view/SessionHeaderExternalAgentStatus';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import { MINIMUM_CLI_PENDING_QUEUE_V2_VERSION } from '@/utils/system/versionUtils';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import type { StorageState } from '@/sync/store/types';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import type { StoreApi, UseBoundStore } from 'zustand';
import {
  deleteSessionDraft,
  getSessionDraftSnapshot,
  resetSessionDraftRepositoryForTests,
  writeExistingSessionDraft,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readComposerText } from '@/dev/testkit/readComposerText';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as any).__DEV__ = false;

vi.mock('socket.io-client', async (importOriginal) =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

vi.mock('@/agents/backendCatalog/getResolvedBackendCatalogEntries', () => ({
  getResolvedBackendCatalogEntries: () => [],
}));
const daemonMergedProjectionState = vi.hoisted(() => ({
  useTransport: false,
  current: { phase: 'idle', inputs: null as any },
}));
vi.mock('@/agents/backendCatalog/useDaemonMergedProjectionInputs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/agents/backendCatalog/useDaemonMergedProjectionInputs')>();
  return {
    ...actual,
    // The routing cases exercise the real hook; older scenarios still supply their own catalog fixtures.
    useDaemonMergedProjectionInputs: (params: Parameters<typeof actual.useDaemonMergedProjectionInputs>[0]) => {
      if (daemonMergedProjectionState.useTransport) return actual.useDaemonMergedProjectionInputs(params);
      const state = daemonMergedProjectionState.current;
      return state.inputs
        ? { ...state, inputs: { mergedProviderProjectionById: {}, mergedBackendProjectionById: {}, connectedAccountProjection: null, ...state.inputs } }
        : state;
    },
  };
});

const machineProjectionReplies = new Map<string, PluginProjectionV2>();

function externalSessionAgentProjection(
  agentId: string,
  sourceKind: string,
): PluginProjectionV2 {
  const identity = { pluginId: `happier.agent.${agentId}`, localId: agentId };
  return PluginProjectionV2Schema.parse({
    v: 2,
    generation: 42,
    familiesById: {},
    agentsById: { [agentId]: { id: agentId, identity, externalSessions: {
      agent: identity,
      generation: 42,
      operations: { listCandidates: true, resolveLinkIdentity: true, pageTranscript: true, readAfterTranscript: true },
      sources: [{
        sourceKind,
        schema: { fields: [{ kind: 'literal', name: 'kind', value: sourceKind }] },
        key: { segments: [{ kind: 'literal', value: sourceKind }] },
      }],
    } } },
  });
}

const machineExternalSessionStatusGetSpy = vi.hoisted(() => vi.fn());
const machineExternalSessionAttachSpy = vi.hoisted(() => vi.fn<
  (input: ReturnType<typeof ExternalSessionAttachRequestSchema.parse>) => Promise<ReturnType<typeof ExternalSessionAttachResponseSchema.parse>>
>(async () => ({ ok: true, leaseId: 'lease-1', expiresAtMs: Date.now() + 60_000 })));
const machineExternalSessionDetachSpy = vi.hoisted(() => vi.fn<
  (input: ReturnType<typeof ExternalSessionDetachRequestSchema.parse>) => Promise<ReturnType<typeof ExternalSessionDetachResponseSchema.parse>>
>(async () => ({ ok: true, detached: true })));
const machineExternalSessionTakeoverSpy = vi.hoisted(() => vi.fn<
  (input: ReturnType<typeof ExternalSessionTakeoverStartInputV1Schema.parse>) => Promise<ReturnType<typeof ExternalSessionOperationActionResponseV1Schema.parse>>
>());
const machineExternalSessionTakeoverPersistSpy = vi.hoisted(() => vi.fn<
  (input: ReturnType<typeof ExternalSessionTakeoverStartInputV1Schema.parse>) => Promise<ReturnType<typeof ExternalSessionOperationActionResponseV1Schema.parse>>
>());
const createDefaultActionExecutorMock = vi.hoisted(() => vi.fn());
const executionRunStartReply = vi.hoisted(() => vi.fn<(input: unknown) => Promise<unknown>>());
const outboundMessageAckSpy = vi.hoisted(() => vi.fn<(event: string, payload: unknown) => Promise<unknown>>());
const pendingHttpSpy = vi.hoisted(() => vi.fn<(path: string, body: unknown) => Promise<Response>>());
const transcriptPageReply = vi.hoisted(() => vi.fn());
const transcriptReadAfterReply = vi.hoisted(() => vi.fn());
const modalAlertSpy = vi.hoisted(() => vi.fn());
const modalConfirmSpy = vi.hoisted(() => vi.fn(async () => false));
const chatListPropsSpy = vi.hoisted(() => vi.fn());
const sessionChatFooterPropsSpy = vi.hoisted(() => vi.fn());
const chatHeaderPropsSpy = vi.hoisted(() => vi.fn());
const voiceSurfacePropsSpy = vi.hoisted(() => vi.fn());
const warningActionBannerPropsSpy = vi.hoisted(() => vi.fn());
const showExternalSessionTakeoverDialogSpy = vi.hoisted(() =>
  vi.fn<() => Promise<{
    action: 'direct' | 'persisted' | 'recheck' | null;
    targetDirectory?: string;
  }>>(async () => ({ action: null })),
);
const resolveSessionViewRuntimeDisplayStateSpy = vi.hoisted(() =>
  vi.fn((_input: any) => ({
    localControlState: { canAttach: false },
    transcriptInteraction: { canApprovePermissions: true, permissionDisabledReason: null },
    inactiveUi: { noticeKind: 'none', inactiveStatusTextKey: null, shouldShowInput: true },
    bottomNotice: null,
  })),
);
const preferredServerIdState = vi.hoisted(() => ({
  current: 'server-canonical' as string | null,
}));
const activeServerAccountScopeState = vi.hoisted(() => ({
  current: null as { serverId: string; accountId: string } | null,
}));
const resolvePreferredServerIdForSessionIdSpy = vi.hoisted(() => vi.fn((sessionId: string) => preferredServerIdState.current));
const sendVoiceSessionComposerTextSpy = vi.hoisted(() =>
  vi.fn<
    (params: unknown) => Promise<
      { ok: true }
      | { ok: false; reason: 'not_voice_session' | 'adapter_unavailable' | 'send_failed'; message?: string }
    >
  >(async (_params: unknown) => ({ ok: false as const, reason: 'not_voice_session' as const })),
);
const resolveVoiceSessionComposerRoutingSpy = vi.hoisted(() => vi.fn((_params: any): any => null));
const designReply = vi.hoisted(() => ({ visible: false }));
const featureEnabledState = vi.hoisted(() => ({
  'sessions.board': false,
  voice: false,
  'execution.runs': false,
  'files.reviewComments': false,
}));
const sessionExecutionRunsSupportedState = vi.hoisted(() => ({ current: false }));
const settingsState = vi.hoisted(() => ({ current: {} as any }));
const settingByKeyState = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const connectedServiceQuotaSnapshotsState = vi.hoisted(() => ({
  current: {} as Record<string, unknown>,
}));
const useConnectedServiceQuotaSnapshotsSpy = vi.hoisted(() => vi.fn());
const providerAccountUsageSnapshotsState = vi.hoisted(() => ({
  current: {} as Record<string, unknown>,
}));
const useProviderAccountUsageSnapshotsSpy = vi.hoisted(() => vi.fn());
const sessionUsageLimitConsumeResetCreditSpy = vi.hoisted(() => vi.fn(async () => ({
  ok: true,
  status: 'ready',
})));
vi.mock('./view/WarningActionBanner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./view/WarningActionBanner')>();
  return {
    ...actual,
    WarningActionBanner: (props: React.ComponentProps<typeof actual.WarningActionBanner>) => {
      warningActionBannerPropsSpy(props);
      return props.testID === 'session-usageLimit-recovery'
        ? <actual.WarningActionBanner {...props} />
        : React.createElement('WarningActionBanner', props);
    },
  };
});
const usageLimitCheckReply = vi.fn<() => Promise<SessionUsageLimitCheckNowResponseV1>>();
const participantTargetsState = vi.hoisted(() => ({ current: [] as any[] }));
const reviewCommentDraftsState = vi.hoisted(() => ({ current: [] as any[] }));
const sessionMessagesState = vi.hoisted(() => ({ current: [] as any[] }));
const sessionTranscriptRenderState = vi.hoisted(() => ({
  current: { ids: ['m1'] as string[], isLoaded: true },
}));
const focusState = vi.hoisted(() => ({ current: true }));
const machineReachabilityState = vi.hoisted(() => ({
  current: {
    machineReachable: true,
    machineOnline: true,
    machineRpcTargetAvailable: true,
    machineReachability: 'reachable' as 'reachable' | 'unreachable' | 'unknown',
  },
}));
const pathnameState = vi.hoisted(() => ({ current: '/session/s1' }));
const windowDimensionsState = vi.hoisted(() => ({ current: { width: 1200, height: 800 } }));
const composerKeyboardState = vi.hoisted(() => ({
  availablePanelHeight: undefined as number | undefined,
  keyboardHeight: 0,
}));
const storageState = vi.hoisted(() => ({
  isDataReady: true,
  machines: {} as Record<string, Partial<ReturnType<typeof createMachineFixture>>>,
  sessions: {
    s1: {
      id: 's1',
      serverId: 'server-canonical',
      seq: 1,
      encryptionMode: 'plain',
      presence: 'offline',
      active: true,
      accessLevel: 'edit',
      canApprovePermissions: false,
      metadata: {
        machineId: 'machine-1',
        host: 'happy-host',
        flavor: 'codex',
        version: '0.0.0',
        path: '/tmp',
        homeDir: '/tmp',
        externalSessionV1: {
          v: 1,
          agentId: 'codex',
          machineId: 'machine-1',
          remoteSessionId: 'vendor-session-1',
          source: { kind: 'codexHome', home: 'user' },
        },
      },
      agentState: {},
    } as any,
  },
  sessionMessages: {} as Record<string, unknown>,
  sessionPending: {} as Record<string, unknown>,
  sessionListRowsByServerId: {} as Record<string, Record<string, unknown>>,
  ordinarySessionListMembershipByServerId: {} as Record<string, readonly string[]>,
  sessionTailContiguousBoundary: {} as Record<string, unknown>,
  sessionTranscriptLoadIssues: {} as StorageState['sessionTranscriptLoadIssues'],
  artifacts: {} as Record<string, any>,
  profile: {
    connectedServicesV2: [],
    connectedServiceCredentialRevisionsV1: [],
  } as any,
  settings: {} as Record<string, unknown>,
  concurrentSessionListCacheByServerId: {} as Record<string, unknown>,
}));
const shellStorageStoreState = vi.hoisted(() => ({
  current: null as UseBoundStore<StoreApi<StorageState>> | null,
}));
const pendingMessagesState = vi.hoisted(() => ({ current: [] as PendingMessage[] }));
const recipientStateState = vi.hoisted(() => ({
  current: {
    recipient: null as any,
    setManualRecipient: vi.fn(),
    clearPersistedManualRecipient: vi.fn(),
    executionRunRequestedAction: { v: 1, kind: 'steer_if_active' },
    setExecutionRunRequestedAction: vi.fn(),
  },
}));

vi.mock('expo-linear-gradient', () => ({
  LinearGradient: 'LinearGradient',
}));
vi.mock('@expo/vector-icons', () => ({
  Ionicons: 'Ionicons',
  Octicons: 'Octicons',
}));
vi.mock('react-native-safe-area-context', () => {
  const insets = { top: 0, bottom: 0, left: 0, right: 0 };
  return {
    initialWindowMetrics: {
      frame: { x: 0, y: 0, width: 0, height: 0 },
      insets,
    },
    SafeAreaInsetsContext: React.createContext(null),
    SafeAreaProvider: ({ children }: React.PropsWithChildren) => React.createElement(React.Fragment, null, children),
    useSafeAreaInsets: () => insets,
  };
});

const themeColors = vi.hoisted(() => ({
  text: '#000',
  textSecondary: '#666',
  textLink: '#00f',
  surface: '#fff',
  surfaceHigh: '#f5f5f5',
  surfacePressed: '#efefef',
  divider: '#ddd',
  border: '#ddd',
  radio: { active: '#007AFF' },
  button: {
    primary: { background: '#111', tint: '#fff' },
  },
  indigo: '#5856D6',
  accent: {
    blue: '#007AFF',
    green: '#34C759',
    orange: '#FF9500',
    yellow: '#FFCC00',
    red: '#FF3B30',
    indigo: '#5856D6',
    purple: '#AF52DE',
  },
  modal: { border: '#ddd' },
  input: { background: '#f5f5f5', placeholder: '#999' },
  header: { tint: '#000' },
  status: { error: '#f00' },
  shadow: { color: '#000', opacity: 0.2 },
  groupped: { background: '#F5F5F5', chevron: '#C7C7CC', sectionTitle: '#8E8E93' },
  box: {
    warning: { background: '#fff4cc', border: '#f0d98a', text: '#000' },
  },
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
      View: 'View',
      Text: 'Text',
      Pressable: 'Pressable',
      ActivityIndicator: 'ActivityIndicator',
      useWindowDimensions: () => windowDimensionsState.current,
    });
  });
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({
      theme: themeColors,
    });
  });
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
      translate: (key: string) => key === 'agentInput.agent.codex' ? 'Codex' : key,
    });
  });
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    const modalMock = createModalModuleMock();
    modalMock.spies.alert.mockImplementation((...args) => modalAlertSpy(...args));
    modalMock.spies.confirm.mockImplementation(() => modalConfirmSpy());
    return modalMock.module;
  });
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
      pathname: () => pathnameState.current,
    }).module;
  });

vi.mock('expo-router/build/react-navigation/native/index', () => ({
    ...createReactNavigationNativeMock(),
  useFocusEffect: () => {},
  useIsFocused: () => focusState.current,
}));

vi.mock('@/components/sessions/transcript/AgentContentView', () => ({
  // Test boundary: the real view is a keyboard/scroll scaffold. It renders three
  // slots, and `placeholder` is the one the transcript recovery states live in, so
  // dropping it here would make every placeholder assertion unfalsifiable.
  AgentContentView: (props: any) =>
    React.createElement(
      'AgentContentView',
      props,
      React.createElement(
        React.Fragment,
        null,
        props.content ?? null,
        props.placeholder ?? null,
        props.input ?? null,
      ),
    ),
}));
vi.mock('@/components/appShell/panes/AppPaneScopeHost', () => ({
  AppPaneScopeHost: (props: any) => React.createElement(
    'AppPaneScopeHost', props, designReply.visible ? props.wrapScopeContent(props.main) : props.main ?? null,
  ),
}));
vi.mock('@/components/sessions/panes/useRegisterSessionPaneDriver', () => ({
  useRegisterSessionPaneDriver: () => 'session:s1',
}));
vi.mock('@/components/sessions/panes/url/useSessionPaneUrlSync', () => ({
  useSessionPaneUrlSync: () => {},
}));
vi.mock('@/components/sessions/shell/view/SessionPaneHeader', () => ({
  SessionPaneHeader: (props: any) => {
    chatHeaderPropsSpy(props);
    return null;
  },
}));
vi.mock('@/components/sessions/transcript/ChatList', async () => {
  const { DesignPanelActionResultReference } = await import('@/components/sessions/transcript/references/DesignPanelActionResultReference');
  const { makeToolCall } = await import('@/dev/testkit');
  return {
    ChatList: (props: any) => {
      chatListPropsSpy(props);
      return React.createElement('ChatList', props, designReply.visible ? (
        <DesignPanelActionResultReference serverId="server-canonical" sessionId="s1" tool={makeToolCall({
          name: 'mcp__happier__action_execute', state: 'completed',
          result: JSON.stringify({ ok: true, result: { run: { id: 'stored-panel' } } }),
        })} />
      ) : null);
    },
  };
});
vi.mock('@/components/sessions/transcript/ChatFooter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/sessions/transcript/ChatFooter')>();
  const React = await import('react');
  return {
    ...actual,
    SessionChatFooter: (props: React.ComponentProps<typeof actual.SessionChatFooter>) => {
      sessionChatFooterPropsSpy(props);
      return React.createElement(actual.SessionChatFooter, props);
    },
  };
});
vi.mock('@/components/ui/empty/EmptyMessages', () => ({
  EmptyMessages: () => React.createElement('EmptyMessages'),
}));
vi.mock('@/components/ui/forms/Deferred', () => ({
  Deferred: (props: any) => React.createElement(React.Fragment, null, props.children),
}));
vi.mock('@/components/sessions/actions/SessionHeaderActionMenu', () => ({
  SessionHeaderActionMenu: () => null,
}));

vi.mock('@/components/sessions/attachments/AttachmentFilePicker', () => ({
  AttachmentFilePicker: () => null,
}));
vi.mock('@/hooks/server/useFeatureEnabled', () => ({
  useFeatureEnabled: (featureId: string) => featureEnabledState[featureId as keyof typeof featureEnabledState] ?? false,
}));
vi.mock('@/hooks/server/useSessionExecutionRunsSupported', () => ({
  useSessionExecutionRunsSupported: () => sessionExecutionRunsSupportedState.current,
}));
vi.mock('@/hooks/server/connectedServices/useConnectedServiceQuotaSnapshots', async () => {
  // The polling transport is the boundary; the normalized `profiles`
  // projection stays real because the shell reads its canonical keys.
  const { normalizeConnectedServiceQuotaProfileRefs } = await import(
    '@/sync/domains/connectedServices/connectedServiceQuotaProfileRefs'
  );
  return {
    useConnectedServiceQuotaSnapshots: (profiles: unknown) => {
      useConnectedServiceQuotaSnapshotsSpy(profiles);
      return {
        profiles: normalizeConnectedServiceQuotaProfileRefs((profiles ?? []) as any),
        snapshotsByKey: connectedServiceQuotaSnapshotsState.current,
        loadingByKey: {},
        errorsByKey: {},
      };
    },
  };
});
vi.mock('@/hooks/server/connectedServices/useProviderAccountUsageSnapshots', async () => {
  const { resolveProviderAccountUsageSnapshotState } = await import('@/sync/domains/connectedServices/accountUsage/providerAccountUsageSelectors');
  return {
  useProviderAccountUsageSnapshots: (recordIds: readonly string[]) => {
    useProviderAccountUsageSnapshotsSpy(recordIds);
    return {
      snapshotsByRecordId: providerAccountUsageSnapshotsState.current,
      sourcesByRecordId: Object.fromEntries(recordIds.map(recordId => [recordId, []])),
      loadingByRecordId: {},
      stateByRecordId: Object.fromEntries(Object.entries(providerAccountUsageSnapshotsState.current).map(([id, value]) => [
        id, resolveProviderAccountUsageSnapshotState({ snapshot: ProviderAccountUsageSnapshotV1Schema.parse(value), loading: false, hadError: false, nowMs: Date.now() }),
      ])),
    };
  },
  };
});
vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/utils/platform/responsive')>(),
  getDeviceType: () => 'tablet',
  useDeviceType: () => 'tablet',
  useHeaderHeight: () => 0,
  useIsLandscape: () => false,
  useIsTablet: () => true,
}));
vi.mock('@/components/sessions/model/inactiveSessionUi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/sessions/model/inactiveSessionUi')>();
  return {
    ...actual,
    getInactiveSessionUiState: (...args: Parameters<typeof actual.getInactiveSessionUiState>) => designReply.visible
      ? actual.getInactiveSessionUiState(...args)
      : { noticeKind: 'none', inactiveStatusTextKey: null, shouldShowInput: true },
  };
});
vi.mock('@/components/sessions/shell/view/resolveSessionViewRuntimeDisplayState', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/sessions/shell/view/resolveSessionViewRuntimeDisplayState')>();
  return {
    ...actual,
    resolveSessionViewRuntimeDisplayState: (input: Parameters<typeof actual.resolveSessionViewRuntimeDisplayState>[0]) => designReply.visible
      ? actual.resolveSessionViewRuntimeDisplayState(input)
      : resolveSessionViewRuntimeDisplayStateSpy(input),
  };
});
vi.mock('@/components/sessions/model/resolveSessionMachineReachability', () => ({
  resolveSessionMachineReachability: () => true,
}));
vi.mock('@/components/sessions/model/useSessionMachineReachability', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/sessions/model/useSessionMachineReachability')>();

  return {
    ...actual,
    useSessionMachineReachability: () => machineReachabilityState.current,
    useSessionReachableMachineTarget: () => null,
  };
});
vi.mock('@/sync/ops/sessionUsageLimitRecovery', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/sync/ops/sessionUsageLimitRecovery')>(),
  sessionUsageLimitConsumeResetCredit: sessionUsageLimitConsumeResetCreditSpy,
  sessionUsageLimitSwitchAccountNow: vi.fn(async () => ({ ok: true, status: 'ready' })),
  sessionUsageLimitWaitResumeCancel: vi.fn(async () => ({ ok: true, status: 'cancelled' })),
  sessionUsageLimitWaitResumeEnable: vi.fn(async () => ({ ok: true, status: 'waiting' })),
}));
vi.mock('@/voice/session/voiceSession', () => ({
  useVoiceSessionSnapshot: () => ({ status: 'disconnected' }),
  voiceSessionManager: {},
}));

vi.mock('@/sync/ops', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    sessionAbort: vi.fn(),
    resumeSession: vi.fn(),
    sessionAttachmentsUploadFile: vi.fn(),
    sessionSwitch: vi.fn(async () => true),
  };
});
vi.mock('@/sync/ops/actions/defaultActionExecutor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/sync/ops/actions/defaultActionExecutor')>();
  return { ...actual, createDefaultActionExecutor: (...args: Parameters<typeof actual.createDefaultActionExecutor>) => {
    createDefaultActionExecutorMock(...args);
    return actual.createDefaultActionExecutor(...args);
  } };
});
vi.mock('@/components/sessions/agentInput', () => ({
  AgentInput: (props: any) => React.createElement('AgentInput', { testID: 'session-agent-input', ...props }),
}));
vi.mock('@/components/sessions/external/takeover/showExternalSessionTakeoverDialog', () => ({
  showExternalSessionTakeoverDialog: showExternalSessionTakeoverDialogSpy,
}));
vi.mock('@/voice/binding/sendVoiceSessionComposerText', () => ({
  sendVoiceSessionComposerText: (params: any) => sendVoiceSessionComposerTextSpy(params),
}));
vi.mock('@/voice/binding/voiceSessionComposerRouting', () => ({
  resolveVoiceSessionComposerRouting: (params: any) => resolveVoiceSessionComposerRoutingSpy(params),
}));
vi.mock('@/components/sessions/model/resolveSessionTargetServerId', () => ({
  resolveSessionTargetServerId: () => {
    throw new Error('legacy session target resolver should not be used in SessionView');
  },
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId', () => ({
  resolvePreferredServerIdForSessionId: (sessionId: string) => resolvePreferredServerIdForSessionIdSpy(sessionId),
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession', () => ({
  usePreferredServerIdForSession: () => preferredServerIdState.current,
}));
vi.mock('@/hooks/session/useSessionSubagents', () => ({
  useSessionSubagents: () => ({ subagents: [], participantTargets: participantTargetsState.current, sidechainIds: [] }),
}));
vi.mock('@/sync/domains/session/control/localControlSwitch', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
  };
});
vi.mock('@/sync/domains/session/resolveWorkspaceScopeForSession', () => ({
  resolveWorkspaceScopeForSession: () => ({ serverId: 'server-canonical', machineId: 'machine-1', rootPath: '/tmp' }),
  useWorkspaceScopeForSession: () => ({ serverId: 'server-canonical', machineId: 'machine-1', rootPath: '/tmp' }),
}));

installDisconnectedServerSocketBoundary((socket) => {
  vi.mocked(socket.connect).mockImplementation(() => {
    socket.connected = true;
    for (const listener of socket.listeners('connect')) listener();
    return socket;
  });
  vi.spyOn(socket, 'emit').mockReturnValue(socket);
  vi.spyOn(socket, 'disconnect').mockImplementation(() => {
    socket.connected = false;
    for (const listener of socket.listeners('disconnect')) listener('io client disconnect');
    return socket;
  });
  // Layout-0 metadata writes use the published Socket.IO acknowledgement seam.
  vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, payload) => {
    if (event === 'rpc-call') {
      // Socket.IO's generic wire payload is narrowed by each published request codec.
      const request = payload as SocketRpcRequestPayload;
      const carrier = socket as unknown as { io: { uri: string }; auth: { token?: string } };
      expect(new URL(carrier.io.uri).origin).toBe('https://server-canonical');
      expect(carrier.auth.token).toBe(shellCredentials?.token);
      let result: unknown;
      switch (request.method) {
        case `machine-1:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`:
        case `linked-machine:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`: {
          const { machineId } = DaemonContributionRegistryProjectionDescribeRequestSchema.parse(request.params);
          expect(request.method).toBe(`${machineId}:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`);
          const projection = machineProjectionReplies.get(machineId);
          if (!projection) throw new Error(`No catalog fixture for Machine ${machineId}`);
          result = { protocolVersion: 1, projection };
          break;
        }
        case `s1:${SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CHECK_NOW}`:
          expect(SessionUsageLimitCheckNowRequestV1Schema.parse(request.params).sessionId).toBe('s1');
          result = SessionUsageLimitCheckNowResponseV1Schema.parse(await usageLimitCheckReply());
          break;
        case `s1:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`:
          result = ExecutionRunStartResponseSchema.parse(await executionRunStartReply(ExecutionRunStartRequestSchema.parse(request.params)));
          break;
        case `s1:${SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1}`:
          result = ExecutionRunStartResponseSchema.parse(await executionRunStartReply(ExecutionRunEnsureOrStartRequestSchema.parse(request.params).start));
          break;
        case `machine-1:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_STATUS_GET}`:
        case `linked-machine:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_STATUS_GET}`:
          result = ExternalSessionStatusGetResponseSchema.parse(await machineExternalSessionStatusGetSpy(ExternalSessionStatusGetRequestSchema.parse(request.params)));
          break;
        case `machine-1:${RPC_METHODS.DAEMON_SESSION_CONFIG_OPTION_SET}`: {
          const { SessionConfigOptionRequestSchema, SessionConfigOptionWriteReceiptSchema } = await import(
            '@happier-dev/protocol/sessions/control/sessionConfigOptionV1'
          );
          const input = SessionConfigOptionRequestSchema.parse(request.params);
          // The receiving daemon publishes the chosen value into the Session's metadata before it acknowledges.
          const { sync } = await import('@/sync/sync');
          await sync.patchSessionMetadataWithRetry(input.sessionId, metadata => ({ ...metadata, acpConfigOptionOverridesV1: {
            v: 1, updatedAt: Date.now(), overrides: { ...metadata.acpConfigOptionOverridesV1?.overrides,
              [input.configId]: { updatedAt: Date.now(), value: input.valueId } },
          } }));
          result = SessionConfigOptionWriteReceiptSchema.parse({ ...input, metadataVersion: 2 });
          break;
        }
        case `machine-1:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_ATTACH}`:
          result = ExternalSessionAttachResponseSchema.parse(await machineExternalSessionAttachSpy(ExternalSessionAttachRequestSchema.parse(request.params)));
          break;
        case `machine-1:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_DETACH}`:
          result = ExternalSessionDetachResponseSchema.parse(await machineExternalSessionDetachSpy(ExternalSessionDetachRequestSchema.parse(request.params)));
          break;
        case `machine-1:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_TAKEOVER_START}`: {
          const input = ExternalSessionTakeoverStartInputV1Schema.parse(request.params);
          const remote = input.request.targetStorageMode === 'persisted' ? machineExternalSessionTakeoverPersistSpy : machineExternalSessionTakeoverSpy;
          result = ExternalSessionOperationActionResponseV1Schema.parse(await remote(input));
          break;
        }
        case `machine-1:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_PAGE}`:
          result = ExternalSessionTranscriptPageResponseSchema.parse(await transcriptPageReply(ExternalSessionTranscriptPageRequestSchema.parse(request.params)));
          break;
        case `machine-1:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER}`: {
          // The initial window and secure refresh owners share the RPC id, not a payload schema.
          const refresh = ExternalSessionTranscriptRefreshReadAfterRequestV1Schema.safeParse(request.params);
          result = refresh.success
            ? ExternalSessionTranscriptRefreshReadAfterResponseV1Schema.parse(await transcriptReadAfterReply(refresh.data))
            : ExternalSessionTranscriptReadAfterResponseSchema.parse(await transcriptReadAfterReply(ExternalSessionTranscriptReadAfterRequestSchema.parse(request.params)));
          break;
        }
        case `machine-1:${RPC_METHODS.WORKSPACE_ANCHORS_RESOLVE}`: {
          const input = WorkspaceAnchorsResolveRequestV1Schema.parse(request.params);
          result = WorkspaceAnchorsResolveResponseV1Schema.parse({ success: true,
            resolutions: input.comments.map((comment) => ({
              id: comment.id, filePath: comment.filePath, originalAnchor: comment.anchor,
              resolvedAnchor: comment.anchor, status: 'exact', confidence: 1, preview: comment.snapshot,
            })),
          });
          break;
        }
        default: throw new Error(`Unexpected external Session RPC: ${request.method}`);
      }
      return { ok: true, result };
    }
    if (event !== 'update-metadata' || !wireSession) throw new Error(`Unexpected shell socket event: ${event}`);
    const request = payload as { sid: string; expectedVersion: number; metadata: string };
    expect(request.sid).toBe('s1');
    expect(request.expectedVersion).toBe(wireSession.metadataVersion);
    wireSession = SessionCurrentProjectionRecordV1Schema.parse({
      ...wireSession, metadata: request.metadata, metadataVersion: request.expectedVersion + 1,
    });
    return { result: 'success', version: wireSession.metadataVersion, metadata: wireSession.metadata };
  });
});
vi.doUnmock('@/hooks/session/useDraft');
vi.doUnmock('@/agents/registry/registryUiBehavior');
vi.doUnmock('@/sync/domains/state/storage');
vi.mock('@/sync/domains/state/browserRecordStorage', async () =>
  (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock());

const { storage: canonicalStorage } = await import('@/sync/domains/state/storage');
shellStorageStoreState.current = canonicalStorage;
const { readComposerPresentationSnapshot } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
const { SessionView } = await import('./SessionView');
const { ComposerKeyboardProvider } = await import('@/components/sessions/keyboardAvoidance/ComposerKeyboardContext');
const { makeMutable } = await import('react-native-reanimated');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
let shellCredentials: import('@/auth/storage/tokenStorage').AuthCredentials | null = null;
let wireSession: ReturnType<typeof SessionCurrentProjectionRecordV1Schema.parse> | null = null;
const wireMachines = new Map<string, FetchedMachineRow>();
const resetActionId = CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1;
const resetInstallationKeys = installationKeyPairFixture(new Uint8Array(32).fill(7));
const resetHomeIdentity = 'srv_external_session_home';
const resetMintPath = bindExternalActionExecutionAuthorizationHttpPathV1(resetActionId);
const resetDispatchPath = `${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${resetActionId}`;
let resetAuthorization: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse> | undefined;
const resetDispatches: PublicActionInputById[typeof resetActionId][] = [];
const { composerStructuredMentionsFromReferences, placePositionlessComposerReferences } = await import('@/components/sessions/composer/composerScopeAdapters');

/** The Session header composes its own controls around the resolved right element, so search the whole tree. */
/** The header's rendered external-Agent status: its shared pill element rendered to host nodes. */
async function renderHeaderExternalStatus(rightElement: unknown): Promise<any> {
  const pill = findHeaderRightElementChild(rightElement, (child: any) => child?.type === SessionHeaderExternalAgentStatus);
  if (!pill) return undefined;
  const screen = await renderScreen(pill);
  return screen.findAll((node: any) => typeof node.type === 'string'
    && typeof node.props.testID === 'string' && node.props.testID.startsWith('session-header-external-agent-status-'))[0];
}

function findHeaderRightElementChild(element: unknown, matches: (child: any) => boolean): any {
  for (const child of React.Children.toArray((element as any)?.props?.children)) {
    if (matches(child)) return child;
    const nested = findHeaderRightElementChild(child, matches);
    if (nested) return nested;
  }
  return undefined;
}

function syncShellStorageStore() {
  const shellStorageStore = shellStorageStoreState.current;
  if (!shellStorageStore) return;
  storageState.sessions.s1 = createSessionFixture(storageState.sessions.s1);
  const machines = Object.entries({ 'machine-1': {}, ...storageState.machines }).map(([id, overrides]) =>
    createMachineFixture({ id, storageMode: 'plain', active: true, activeAt: Date.now(), ...overrides }));
  for (const machine of machines) {
    wireMachines.set(machine.id, {
      ...createPlainMachineRowFixture({ id: machine.id, accountId: 'account-canonical' }),
      ...(machine.installationMlDsa65PublicKey ? { installationMlDsa65PublicKey: machine.installationMlDsa65PublicKey,
        ...installationXWingPublicKeyAnswer(machine.installationMlDsa65PublicKey) } : {}),
      seq: machine.seq, createdAt: machine.createdAt, updatedAt: machine.updatedAt,
      active: machine.active, activeAt: machine.activeAt,
      metadata: encodePlainMachineStoredContent(machine.metadata), metadataVersion: machine.metadataVersion,
      daemonState: machine.daemonState === null ? null : encodePlainMachineStoredContent(machine.daemonState),
      daemonStateVersion: machine.daemonStateVersion,
      dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
    });
  }
  const reviewDrafts = reviewCommentDraftsState.current.length === 0 ? {} : {
    [buildWorkspaceCacheKey({ serverId: 'server-canonical', machineId: 'machine-1', rootPath: '/tmp' })]: reviewCommentDraftsState.current,
  };
  saveWorkspaceReviewCommentsDrafts(reviewDrafts, shellStorageStore.getState().sessionLocalStateScope);
  shellStorageStore.setState({
    sessions: { ...storageState.sessions },
    isDataReady: storageState.isDataReady,
    profile: { ...shellStorageStore.getState().profile, ...storageState.profile },
    sessionTranscriptLoadIssues: storageState.sessionTranscriptLoadIssues,
    sessionListRowsByServerId: {},
    ordinarySessionListMembershipByServerId: {},
    reviewCommentsDraftsByWorkspaceCacheKey: reviewDrafts,
    machines: Object.fromEntries(machines.map(machine => [machine.id, machine])),
    sessionMessages: {
      s1: createSessionMessagesFixture({
        messageIdsOldestFirst: sessionMessagesState.current.length
          ? sessionMessagesState.current.map((message) => message.id)
          : sessionTranscriptRenderState.current.ids,
        messagesById: Object.fromEntries(sessionMessagesState.current.map((message) => [message.id, message])),
        isLoaded: sessionTranscriptRenderState.current.isLoaded,
      }),
    },
    settings: { ...settingsDefaults, experiments: true, codexBackendMode: 'acp', ...settingsState.current, ...settingByKeyState.current },
    localSettings: { ...localSettingsDefaults, uiMultiPanePanelsEnabled: true },
  });
  shellStorageStore.getState().applyArtifacts(Object.values(storageState.artifacts), shellStorageStore.getState().artifacts);
  // The settled Home inventory, not the legacy active-map fallback, owns
  // whether an owner's Session still has access to its Machine.
  shellStorageStore.getState().applyMachines(machines, true, {
    sourceServerId: storageState.sessions.s1.serverId,
  });
}

const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { useAppPaneContext } = await import('@/components/appShell/panes/AppPaneContext');
const { readDetailsWorkspaceActiveTabKey } = await import('@/components/appShell/panes/details/workspace/detailsWorkspaceSelectors');
const { NavigationContext, useNavigation } = await import('expo-router/build/react-navigation/native/index');

describe('SessionView (direct sessions)', () => {
  const SessionNavigationBoundary = ({ children }: { children?: React.ReactNode }) => {
    const navigation = useNavigation<NonNullable<React.ContextType<typeof NavigationContext>>>();
    return <NavigationContext.Provider value={navigation}>
      <AppPaneProvider>{children}</AppPaneProvider>
    </NavigationContext.Provider>;
  };
  const canonicalDraftScope: ServerAccountScope = {
    serverId: 'server-canonical',
    accountId: 'account-canonical',
  };

  function installConnectedQuotaResetFixture() {
    (featureEnabledState as Record<string, boolean>)['connectedServices.quotas'] = true;
    const pluginId = 'happier.agent.codex';
    const service = { pluginId, localId: 'openai-codex' };
    storageState.sessions.s1.metadata = {
      ...storageState.sessions.s1.metadata,
      connectedServices: {
        v: 2,
        bindingsByServiceId: {
          [`${service.pluginId}/${service.localId}`]: { source: 'connected', selection: 'profile', profileId: 'work' },
        },
      },
    };
    publishUsageRecoveryAgentFixture('codex', pluginId);
    const projection = daemonMergedProjectionState.current.inputs.pluginProjectionV2 as PluginProjectionV2;
    daemonMergedProjectionState.current.inputs.pluginProjectionV2 = PluginProjectionV2Schema.parse({
      ...projection,
      agentsById: {
        ...projection.agentsById,
        codex: { ...projection.agentsById.codex, connectedAccounts: [{ purpose: 'primary', service }] },
      },
    });
    const machine = createPlainMachineRowFixture({ id: 'machine-1', accountId: canonicalDraftScope.accountId });
    storageState.machines[machine.id] = createMachineFixture({
      id: machine.id, storageMode: 'plain', activeAt: Date.now(), access: machine.access, installationId: machine.installationId,
      installationMlDsa65PublicKey: encodeBase64(resetInstallationKeys.publicKey, 'base64url'),
    });
  }

  function answerConnectedQuotaReset(path: string, init: RequestInit) {
    const { envelope, machineId, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init.body)));
    if (envelope.v !== 1) throw new Error('Expected the plain quota reset envelope');
    const actionInput = getActionSpec(resetActionId).inputSchema.parse(envelope.input);
    const machine = wireMachines.get(machineId);
    if (!machine?.installationId || !machine.access) throw new Error('Missing quota reset Machine');
    if (path === resetMintPath) {
      resetAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1, token: 'external-session-quota-reset-fixture',
        binding: {
          accountId: canonicalDraftScope.accountId, authentication: { kind: 'account', tokenEpoch: 0 },
          serverIdentityId: resetHomeIdentity, machineId, installationId: machine.installationId,
          custodianAccountId: machine.access.custodian.accountId, accountEncryptionMode: 'plain', actionId: resetActionId,
          requestId: envelope.requestId, target: envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        },
      });
      return Response.json({ ...resetAuthorization,
        installationRecipient: installationRecipientAnswerFixture(resetInstallationKeys, machine.installationId) });
    }
    if (!resetAuthorization) throw new Error('The reset must be admitted by its Home before dispatch');
    expect(executionAuthorization).toMatchObject(resetAuthorization);
    resetDispatches.push(actionInput);
    return Response.json({ v: 1, actionId: resetActionId, requestId: envelope.requestId, execution: { ok: true, result: {
      ok: true, receipt: { idempotencyKey: 'test-reset-credit', status: 'consumed', providerCreditId: actionInput.providerCreditId },
      snapshot: {
        v: 1, serviceId: 'openai-codex', profileId: actionInput.profileId, fetchedAt: 3_000, staleAfterMs: 60_000,
        planLabel: null, accountLabel: null, recoveryCredits: { availableCount: 0, credits: [] },
        meters: [{ meterId: 'weekly', label: 'Weekly', used: 20, limit: 100, unit: 'count', utilizationPct: null,
          resetsAt: null, status: 'ok', details: {} }],
      },
    } } });
  }

  function expectDispatchedQuotaReset(sourceSnapshotFetchedAtMs: number) {
    expect(resetDispatches, JSON.stringify(modalAlertSpy.mock.calls)).toEqual([expect.objectContaining({
      machineId: 'machine-1', sessionId: 's1', serviceId: 'openai-codex', profileId: 'work',
      providerCreditId: 'reset-credit-1', sourceSnapshotFetchedAtMs,
    })]);
  }

  function useCanonicalDraftScope() {
    activeServerAccountScopeState.current = canonicalDraftScope;
  }

  function publishUsageRecoveryAgentFixture(agentId: string, pluginId: string) {
    daemonMergedProjectionState.current = {
      phase: 'ready',
      inputs: {
        pluginProjectionById: {},
        pluginProjectionV2: PluginProjectionV2Schema.parse({
          v: 2,
          generation: 42,
          familiesById: {},
          agentsById: {
            [agentId]: {
              id: agentId,
              identity: { pluginId, localId: agentId },
              capabilities: {
                sessions: {
                  open: ['resume'],
                  delivery: ['newTurn'],
                  cancel: true,
                  usageLimitRecovery: { active: ['checkNow'] },
                },
              },
            },
          },
        }),
      },
    };
  }

  function writeCanonicalSessionDraft(input: Readonly<{
    text?: string;
    recipient?: unknown;
    executionRunRequestedAction?: unknown;
    mentions?: readonly unknown[];
  }>) {
    writeExistingSessionDraft({
      scope: canonicalDraftScope,
      sessionId: 's1',
      patch: {
        ...(input.text === undefined ? {} : { text: input.text }),
        ...(input.mentions === undefined
          ? {}
          : { mentions: input.mentions.map((mention) => StrictJsonValueSchema.parse(mention)) }),
        routing: {
          ...(input.recipient === undefined
            ? {}
            : { recipient: StrictJsonValueSchema.parse({ mode: 'manual', recipient: input.recipient }) }),
          ...(input.executionRunRequestedAction === undefined
            ? {}
            : { executionRunRequestedAction: StrictJsonValueSchema.parse(input.executionRunRequestedAction) }),
        },
      },
    });
  }

  function readCanonicalSessionDraft() {
    const document = SessionDraftDocumentV1Schema.parse(getSessionDraftSnapshot(canonicalDraftScope, { kind: 'session', sessionId: 's1' })?.document);
    return document?.target.kind === 'session' ? document : null;
  }

  function readCanonicalDraftRecipient(): unknown {
    const document = readCanonicalSessionDraft();
    if (!document || document.target.kind !== 'session') return undefined;
    const value = document.target.routing.recipient.value;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const candidate = value as Readonly<Record<string, unknown>>;
    return candidate.mode === 'manual' ? candidate.recipient : undefined;
  }

  function readCanonicalDraftRequestedAction(): unknown {
    const document = readCanonicalSessionDraft();
    return document?.target.kind === 'session'
      ? document.target.routing.executionRunDelivery.value
      : undefined;
  }

  function readCanonicalDraftMentions(): unknown {
    return readCanonicalSessionDraft()?.composer.mentions.value;
  }

  function clearCanonicalSessionDraft() {
    return deleteSessionDraft({
      scope: canonicalDraftScope,
      address: { kind: 'session', sessionId: 's1' },
    });
  }

  function publishTakeoverResult(
    kind: 'takeover_external_linked' | 'takeover_persisted',
    status: 'completed' | 'failed' | 'cancelled',
  ) {
    const current = canonicalStorage.getState().sessions.s1;
    if (!current?.metadata) throw new Error('Expected session metadata');
    canonicalStorage.getState().applySessions([{
      ...current,
      metadata: {
        ...current.metadata,
        ...(status === 'completed' ? { startedBy: 'terminal' as const } : {}),
        externalSessionOperationPresentationV1: ExternalSessionOperationSharedPresentationV1Schema.parse({
          v: 1, operationId: 'operation-1', revision: 2, kind, status, phase: 'finalizing',
        }),
      },
    }]);
  }

  async function renderSessionView(
    wrapSession: (session: React.ReactElement) => React.ReactNode = session => session,
    presentation?: React.ComponentProps<typeof SessionView>['presentation'],
    surfaceVisibleOverride?: boolean,
  ) {
    if (recipientStateState.current.recipient) {
      writeCanonicalSessionDraft({ recipient: recipientStateState.current.recipient,
        executionRunRequestedAction: recipientStateState.current.executionRunRequestedAction });
    }
    syncShellStorageStore();
    publishWireSession();
    return renderScreen(
      <InjectedAuthProvider credentials={shellCredentials}>
        <AppPaneProvider>
          {wrapSession(<SessionView id="s1" routeServerId="server-canonical" surfaceFocusedOverride={focusState.current} surfaceVisibleOverride={surfaceVisibleOverride} presentation={presentation} />)}
        </AppPaneProvider>
      </InjectedAuthProvider>,
    );
  }

  /** The Home answers Session reads with the state the App is given, so a fresh read never takes it back. */
  function publishWireSession() {
    const session = storageState.sessions.s1;
    wireSession = SessionCurrentProjectionRecordV1Schema.parse({
      ...session, metadataLayoutVersion: 0, metadata: JSON.stringify(session.metadata),
      ...(session.lastRuntimeIssue ? { lastRuntimeIssue: SessionRuntimeIssueV1Schema.parse(session.lastRuntimeIssue) } : {}),
      effectiveAccess: { v: 1, level: session.access.level, sources: [{ kind: 'owner' }], capabilities: session.access.capabilities },
      responsibleAccountId: null, responsibleAccount: null, share: null,
      archivedAt: null, agentState: null, dataEncryptionKey: null, pendingCount: 0, pendingVersion: session.pendingVersion ?? 0,
    });
  }

  // Reanimated values are the scaffold's native boundary; the caps read its real context and hooks.
  function KeyboardScaffoldFixture({ children }: React.PropsWithChildren) {
    const [layout] = React.useState(() => {
      const height = composerKeyboardState.keyboardHeight;
      return {
        availablePanelHeight: makeMutable(composerKeyboardState.availablePanelHeight ?? 0),
        bottomInset: makeMutable(0), composerHeight: makeMutable(0),
        isKeyboardLiftSuppressed: makeMutable(false),
        keyboardHeightForInset: makeMutable(height), keyboardHeightLive: makeMutable(height),
        keyboardProgress: makeMutable(height > 0 ? 1 : 0), listBottomInset: makeMutable(0),
        getKeyboardHeight: () => height,
        setComposerMeasuredHeight: () => {},
      };
    });
    return <ComposerKeyboardProvider layout={layout}>{children}</ComposerKeyboardProvider>;
  }

  async function renderSessionViewAndSettle() {
    const screen = await renderSessionView();
    await settleExternalSessionView();
    return screen;
  }

  async function settleExternalSessionView() {
    await flushHookEffects({ cycles: 1, turns: 2 });
  }

  function sleep(ms: number) {
    return new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    });
  }

  function findAgentInput(screen: Awaited<ReturnType<typeof renderSessionView>>) {
    return screen.findByTestId('session-agent-input') as any;
  }

  function findWarningActionBannerProps(testID: string) {
    return warningActionBannerPropsSpy.mock.calls
      .map(([props]) => props)
      .reverse()
      .find((props) => props?.testID === testID);
  }

  beforeEach(async ({ task }) => {
    const signedResetHome = task.name.startsWith('applies connected-service reset credits');
    wireSession = null;
    wireMachines.clear();
    resetAuthorization = undefined;
    resetDispatches.length = 0;
    machineProjectionReplies.clear();
    daemonMergedProjectionState.useTransport = false;
    storageState.profile = {
      connectedServicesV2: [],
      connectedServiceCredentialRevisionsV1: [],
    };
    await loadSyncSingletonForTests();
    const features = createRootLayoutFeaturesResponse();
    features.capabilities.session.pendingInput = { protocolVersion: 3 };
    const accountHttp = createHomeHubArtifactHttpBoundary('account-canonical', () => AccountProfileSchema.parse({
      ...profileDefaults, id: 'account-canonical', ...storageState.profile,
    }));
    pendingHttpSpy.mockReset();
    pendingHttpSpy.mockResolvedValue(Response.json({ error: 'Session input refused', code: 'session_input_target_unavailable' }, { status: 409 }));
    const connection = await restoreServerAccountForTest({
      serverUrl: 'https://server-canonical', accountId: 'account-canonical',
      ...(signedResetHome ? {
        serverIdentityId: resetHomeIdentity,
        credentials: { token: createAccountTokenForTests('account-canonical', { currentAccount: true }) },
      } : {}),
      request: createSessionReadBatchFetchBoundary(async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (init?.method === 'POST' && (path === resetMintPath || path === resetDispatchPath)) return answerConnectedQuotaReset(path, init);
        if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
        if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
        if (path === '/v1/machines') return Response.json([...wireMachines.values()]);
        if (path === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
          id => wireMachines.get(id) ?? null);
        const machine = wireMachines.get(path.slice('/v1/machines/'.length));
        if (path.startsWith('/v1/machines/') && machine) return Response.json({ machine });
        if (path.endsWith('/pending') && init?.method === 'POST') return pendingHttpSpy(path, JSON.parse(String(init.body)));
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v2/sessions/s1' && wireSession) {
          if (init?.method === 'PATCH') {
            const patch = SessionMetadataTuplePatchV1Schema.parse(JSON.parse(String(init.body)));
            if (patch.mode === 'shared_editor') throw new Error('This Account fixture owns the Session metadata');
            const target = patch.mode === 'owner_migration' ? patch.target : patch;
            wireSession = SessionCurrentProjectionRecordV1Schema.parse({
              ...wireSession, metadataLayoutVersion: 1, metadata: target.sharedMetadata.ciphertext,
              ownerMetadata: target.ownerMetadata, agentState: target.agentState.ciphertext,
              metadataVersion: wireSession.metadataVersion + 1, agentStateVersion: (wireSession.agentStateVersion ?? 0) + 1,
            });
            return Response.json(SessionMetadataTuplePatchSuccessV1Schema.parse({
              success: true, metadataLayoutVersion: 1, sharedMetadata: { version: wireSession.metadataVersion },
              agentState: { version: wireSession.agentStateVersion },
            }));
          }
          return Response.json({ session: wireSession });
        }
        if (path === '/v1/sessions/s1/turns' && wireSession) return Response.json({
          v: 1, sessionId: wireSession.id, updatedAt: wireSession.updatedAt, turns: [],
        });
        if (path.endsWith('/messages')) return Response.json({ messages: [], hasMore: false });
        return createEmptyAccountBootstrapHttpResponse(path, init) ?? await accountHttp.request(url, init);
      }),
    });
    shellCredentials = connection.credentials;
    onTestFinished(() => connection.dispose());
    expect(connection.home.id).toBe('server-canonical');
    await waitForHomeGovernance(() => expect(canonicalStorage.getState().endpointStatus).toBe('online'));
    await waitForHomeGovernance(() => expect(canonicalStorage.getState()).toMatchObject({
      isDataReady: true, profile: { id: 'account-canonical' },
    }));
    const { sync } = await import('@/sync/sync');
    outboundMessageAckSpy.mockReset();
    outboundMessageAckSpy.mockResolvedValue({ ok: true, id: 'committed-user-message', seq: 2, localId: null, didWrite: true });
    sync.setMessageTransport({
      // A remote transport reply is generic until Sync validates the owning response schema.
      emitWithAck: async <T,>(event: string, payload: unknown) => await outboundMessageAckSpy(event, payload) as T,
      send: vi.fn(),
    });
    onTestFinished(() => sync.resetMessageTransport());
    activeServerAccountScopeState.current = canonicalDraftScope;
    createDefaultActionExecutorMock.mockReset();
    chatListPropsSpy.mockReset();
    sessionChatFooterPropsSpy.mockReset();
    chatHeaderPropsSpy.mockReset();
    voiceSurfacePropsSpy.mockReset();
    warningActionBannerPropsSpy.mockClear();
    usageLimitCheckReply.mockReset();
    featureEnabledState.voice = false;
    featureEnabledState['execution.runs'] = false;
    featureEnabledState['files.reviewComments'] = false;
    delete (featureEnabledState as Record<string, boolean>)['sessions.usageLimitRecovery'];
    sessionExecutionRunsSupportedState.current = false;
    daemonMergedProjectionState.current = { phase: 'idle', inputs: null };
    delete (featureEnabledState as Record<string, boolean>)['connectedServices.quotas'];
    settingsState.current = {};
    settingByKeyState.current = {};
    connectedServiceQuotaSnapshotsState.current = {};
    providerAccountUsageSnapshotsState.current = {};
    composerKeyboardState.availablePanelHeight = undefined;
    composerKeyboardState.keyboardHeight = 0;
    useConnectedServiceQuotaSnapshotsSpy.mockReset();
    useProviderAccountUsageSnapshotsSpy.mockReset();
    sessionUsageLimitConsumeResetCreditSpy.mockClear();
    sessionUsageLimitConsumeResetCreditSpy.mockResolvedValue({ ok: true, status: 'ready' });
    modalAlertSpy.mockReset();
    modalConfirmSpy.mockReset();
    modalConfirmSpy.mockResolvedValue(false);
    machineExternalSessionTakeoverSpy.mockReset();
    machineExternalSessionTakeoverPersistSpy.mockReset();
    const acceptedTakeover = async (input: ReturnType<typeof ExternalSessionTakeoverStartInputV1Schema.parse>): Promise<ReturnType<typeof ExternalSessionOperationActionResponseV1Schema.parse>> => {
      const request = input.request;
      return {
      ok: true,
      progress: ExternalSessionOperationProgressV1Schema.parse({
        v: 1, operationId: 'operation-1', revision: 1,
        request: { plan: request.plan, targetStorageMode: request.targetStorageMode,
          targetRuntimeMode: request.targetRuntimeMode, targetDirectory: request.targetDirectory },
        status: 'running', phase: 'validating', timeline: request.targetStorageMode === 'persisted'
          ? EXTERNAL_SESSION_OPERATION_TIMELINES_V1.takeover_persisted : EXTERNAL_SESSION_OPERATION_TIMELINES_V1.takeover_external_linked, updatedAtMs: Date.now(),
        priorStableStorage: { state: 'machine_only' }, currentStorageState: 'machine_only',
        checkpoint: { sourcePagesRead: 0, stagedItemCount: 0, importedItemCount: 0,
          requiredItemFailures: { total: 0, record: 0, media: 0, conversion: 0, diagnosticsTruncated: false } },
        fence: { kind: 'none' },
      }),
      };
    };
    machineExternalSessionTakeoverSpy.mockImplementation(acceptedTakeover);
    machineExternalSessionTakeoverPersistSpy.mockImplementation(acceptedTakeover);
    transcriptPageReply.mockReset();
    transcriptPageReply.mockResolvedValue({ ok: true, items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false });
    transcriptReadAfterReply.mockReset();
    transcriptReadAfterReply.mockImplementation(async (request:
      ReturnType<typeof ExternalSessionTranscriptRefreshReadAfterRequestV1Schema.parse>
      | ReturnType<typeof ExternalSessionTranscriptReadAfterRequestSchema.parse>) => (
      'v' in request
        ? { v: 1, binding: request.binding, result: { outcome: 'already_current' } }
        : { ok: true, items: [], nextCursor: null, truncated: false, hasMore: false }
    ));
    machineExternalSessionStatusGetSpy.mockReset();
    machineExternalSessionAttachSpy.mockClear();
    machineExternalSessionDetachSpy.mockClear();
    showExternalSessionTakeoverDialogSpy.mockReset();
    sendVoiceSessionComposerTextSpy.mockReset();
    sendVoiceSessionComposerTextSpy.mockResolvedValue({ ok: false, reason: 'not_voice_session' });
    resolveVoiceSessionComposerRoutingSpy.mockReset();
    resolveVoiceSessionComposerRoutingSpy.mockReturnValue(null);
    resolvePreferredServerIdForSessionIdSpy.mockReset();
    resolveSessionViewRuntimeDisplayStateSpy.mockReset();
    participantTargetsState.current = [];
    sessionMessagesState.current = [];
    pendingMessagesState.current = [];
    sessionTranscriptRenderState.current = { ids: ['m1'], isLoaded: true };
    storageState.sessionTranscriptLoadIssues = {};
    windowDimensionsState.current = { width: 1200, height: 800 };
    reviewCommentDraftsState.current = [];
    focusState.current = true;
    machineReachabilityState.current = {
      machineReachable: true,
      machineOnline: true,
      machineRpcTargetAvailable: true,
      machineReachability: 'reachable',
    };
    pathnameState.current = '/session/s1';
    preferredServerIdState.current = 'server-canonical';
    storageState.sessions.s1 = {
      id: 's1',
      serverId: 'server-canonical',
      seq: 1,
      encryptionMode: 'plain',
      presence: 'offline',
      active: true,
      currentStorageState: 'machine_only',
      accessLevel: 'edit',
      canApprovePermissions: false,
      access: createSessionAccessFixture('edit', { approveRuntimePermissions: false }),
      metadata: {
        machineId: 'machine-1',
        host: 'happy-host',
        flavor: 'codex',
        version: '0.0.0',
        path: '/tmp',
        homeDir: '/tmp',
        externalSessionV1: {
          v: 1,
          agentId: 'codex',
          machineId: 'machine-1',
          remoteSessionId: 'vendor-session-1',
          source: { kind: 'codexHome', home: 'user' },
        },
      },
      agentState: {},
    };
    storageState.settings = settingsState.current;
    storageState.artifacts = {};
    storageState.isDataReady = true;
    storageState.concurrentSessionListCacheByServerId = {};
    storageState.sessionListRowsByServerId = {};
    storageState.ordinarySessionListMembershipByServerId = {};
    storageState.machines = {};
    syncShellStorageStore();
    recipientStateState.current = {
      recipient: null,
      setManualRecipient: vi.fn(),
      clearPersistedManualRecipient: vi.fn(),
      executionRunRequestedAction: { v: 1, kind: 'steer_if_active' },
      setExecutionRunRequestedAction: vi.fn(),
    };
    await clearCanonicalSessionDraft();
    resetSessionDraftRepositoryForTests();
    showExternalSessionTakeoverDialogSpy.mockResolvedValue({ action: null });
    machineExternalSessionStatusGetSpy.mockResolvedValue({
      ok: true,
      machineOnline: true,
      runnerActive: false,
      activity: 'running',
      canTakeOverDirect: true,
      canTakeOverPersist: true,
      canForceStop: false,
    });
    executionRunStartReply.mockReset();
    executionRunStartReply.mockResolvedValue(ExecutionRunStartResponseSchema.parse({ runId: 'run-1', callId: 'call-1', sidechainId: 'sidechain-1' }));
  });

  afterEach(async () => {
    await standardCleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
    await clearCanonicalSessionDraft();
    vi.clearAllMocks();
  });

  beforeEach(async () => {
    const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
    await prepareSessionDraftPersistenceStorage();
  });

  it('reads the linked Machine once for the external control footer and exposes one explicit takeover preflight', async () => {
    daemonMergedProjectionState.current = {
      phase: 'ready',
      inputs: { pluginProjectionById: {}, pluginProjectionV2: externalSessionAgentProjection('codex', 'codexHome') },
    };
    await renderSessionView();

    const footer = sessionChatFooterPropsSpy.mock.calls.at(-1)?.[0]?.externalControl;
    expect(footer).toMatchObject({
      externalAgentPresentation: {
        state: 'unknown',
        labelKey: 'status.externalStatusUnknown',
        needsAttention: false,
        agentLabel: 'Codex',
        machineLabel: 'happy-host',
      },
      statusKnown: true,
      machineOnline: true,
      runnerActive: false,
      trustedPid: null,
      activity: 'running',
      canTakeOverDirect: true,
      canTakeOverPersist: true,
      takeoverPreflightInFlight: false,
      takeoverInFlight: null,
      onRequestTakeoverPreflight: expect.any(Function),
      materialize: {
        requestEnabled: false,
        inFlight: false,
        onRequest: expect.any(Function),
      },
      continueInNewSession: null,
    });
    expect(machineExternalSessionStatusGetSpy).toHaveBeenCalledTimes(1);
    expect(machineExternalSessionTakeoverSpy).not.toHaveBeenCalled();

    await act(async () => {
      await footer?.onRequestTakeoverPreflight?.();
    });

    expect(machineExternalSessionStatusGetSpy).toHaveBeenCalledTimes(2);
    expect(showExternalSessionTakeoverDialogSpy).toHaveBeenCalledWith(expect.objectContaining({
      canTakeOverDirect: true,
      canTakeOverPersist: true,
      target: expect.objectContaining({
        machineId: 'machine-1',
        machineHomeDir: '/tmp',
        initialDirectory: '/tmp',
      }),
    }));
    expect(machineExternalSessionTakeoverSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['codex', { kind: 'codexHome', home: 'user' }, true],
    ['muse', { kind: 'museNative', museHome: null }, false],
  ] as const)('reads the linked Machine catalog for a completed %s import with the routed Account', async (agentId, source, offered) => {
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { SessionViewerDestinationScope, useSessionDestinationAccountBinding } = await import('@/components/sessions/viewer/SessionViewerDestinationScope');
    const { clearDaemonMergedProjectionCacheForTests, readDaemonMergedProjectionSummary } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
    clearDaemonMergedProjectionCacheForTests();
    onTestFinished(clearDaemonMergedProjectionCacheForTests);
    daemonMergedProjectionState.useTransport = true;

    const linkedMachineId = 'linked-machine';
    // Only the row's own Machine answers.
    machineExternalSessionStatusGetSpy.mockResolvedValue({ ok: true, machineOnline: true, runnerActive: false,
      activity: 'idle', canTakeOverDirect: offered, canTakeOverPersist: offered, canForceStop: false });
    const serverId = canonicalDraftScope.serverId;
    storageState.machines[linkedMachineId] = {};
    const session = storageState.sessions.s1;
    session.currentStorageState = 'snapshot_complete';
    session.publishedThroughServerSeq = 1;
    session.materializedThroughSourceAt = Date.now();
    session.transcriptShareable = true;
    session.metadata.flavor = agentId;
    session.metadata.externalSessionV1 = { ...session.metadata.externalSessionV1, machineId: linkedMachineId, agentId, source };
    machineProjectionReplies.set(linkedMachineId, externalSessionAgentProjection(agentId, source.kind));
    machineProjectionReplies.set('machine-1', externalSessionAgentProjection(agentId, source.kind));

    // The route has already bound its Account when the shell mounts. A new credential
    // resolution never answers, so only a read on the admitted Account can fill the footer.
    let routeBound = false;
    const readCredentials = TokenStorage.getCredentialsForServerUrl.bind(TokenStorage);
    const credentials = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementation(async (url, options) => {
      if (routeBound && url === 'https://server-canonical' && options?.storageReadFailure === 'surface') {
        return await new Promise<never>(() => {});
      }
      return await readCredentials(url, options);
    });
    onTestFinished(() => credentials.mockRestore());
    function RoutedShell({ children }: React.PropsWithChildren) {
      const binding = useSessionDestinationAccountBinding('s1', serverId);
      React.useLayoutEffect(() => {
        routeBound = binding?.isCurrent() === true;
      }, [binding]);
      return binding ? children : null;
    }

    await renderSessionView(shell => (
      <SessionViewerDestinationScope sessionId="s1" serverId={serverId}>
        <RoutedShell>{shell}</RoutedShell>
      </SessionViewerDestinationScope>
    ));

    await waitForHomeGovernance(() => {
      const footer = findWarningActionBannerProps('session-chatFooter-externalControl');
      // Without a takeover the row leads to a new Session instead.
      expect(footer).toBeDefined();
      expect(footer?.actionTestID === 'session-chatFooter-takeOverDirect').toBe(offered);
      expect(readDaemonMergedProjectionSummary({ machineId: linkedMachineId, serverId }).current).toBe(true);
    });
    expect(machineExternalSessionStatusGetSpy).toHaveBeenCalledWith(expect.objectContaining({ machineId: linkedMachineId }));
  });

  it('keeps the external control footer reference stable across unrelated shell renders', async () => {
    daemonMergedProjectionState.current = {
      phase: 'ready',
      inputs: { pluginProjectionById: {}, pluginProjectionV2: externalSessionAgentProjection('codex', 'codexHome') },
    };
    let forceShellRender: (() => void) | null = null;
    function ShellRenderHarness() {
      const [renderSequence, setRenderSequence] = React.useState(0);
      forceShellRender = () => setRenderSequence((current) => current + 1);
      return (
        <InjectedAuthProvider credentials={shellCredentials}><AppPaneProvider>
          {React.createElement('View', { testID: 'shell-render-marker', accessibilityLabel: String(renderSequence) })}
          <SessionView
            id="s1"
            routeServerId="server-canonical"
          />
        </AppPaneProvider></InjectedAuthProvider>
      );
    }
    const screen = await renderScreen(<ShellRenderHarness />);
    await settleExternalSessionView();
    const initialFooter = sessionChatFooterPropsSpy.mock.calls.at(-1)?.[0]?.externalControl;
    expect(initialFooter).toBeTruthy();
    expect(screen.findByTestId('shell-render-marker')?.props.accessibilityLabel).toBe('0');

    await act(async () => {
      forceShellRender?.();
    });
    await settleExternalSessionView();

    expect(screen.findByTestId('shell-render-marker')?.props.accessibilityLabel).toBe('1');
    expect(sessionChatFooterPropsSpy.mock.calls.at(-1)?.[0]?.externalControl).toBe(initialFooter);
    await act(async () => { await initialFooter.onRequestTakeoverPreflight(); });
    await settleExternalSessionView();
    expect(machineExternalSessionStatusGetSpy).toHaveBeenCalledTimes(2);
    expect(sessionChatFooterPropsSpy.mock.calls.at(-1)?.[0]?.externalControl).toMatchObject({
      statusKnown: true, canTakeOverDirect: true, canTakeOverPersist: true,
    });
  });

  it('passes only generic progress presentation to the mounted transcript owner', async () => {
    const session = storageState.sessions.s1 as any;
    session.metadata = {
      ...session.metadata,
      externalSessionOperationPresentationV1:
        ExternalSessionOperationSharedPresentationV1Schema.parse({
        v: 1,
        operationId: 'operation-1',
        revision: 4,
        kind: 'materialize',
        status: 'awaiting_user_resume',
        phase: 'importing',
      }),
    };

    await renderSessionView();

    const latestChatListProps = chatListPropsSpy.mock.calls.at(-1)?.[0];
    expect(latestChatListProps?.session.metadata.externalSessionOperationPresentationV1)
      .toMatchObject({
        operationId: 'operation-1',
        revision: 4,
        status: 'awaiting_user_resume',
      });
    expect(latestChatListProps?.session.metadata.externalSessionOperationV1)
      .toBeUndefined();
    // The awaiting operation's card is the one way forward; the control row offers nothing beside it.
    expect(sessionChatFooterPropsSpy.mock.calls.at(-1)?.[0]?.externalControl).toBeNull();
    expect(machineExternalSessionStatusGetSpy).toHaveBeenCalledTimes(1);
    expect(machineExternalSessionTakeoverSpy).not.toHaveBeenCalled();
  });

  it('gives a recoverable external operation exclusive composer admission', async () => {
    const session = storageState.sessions.s1 as any;
    session.metadata = {
      ...session.metadata,
      externalSessionOperationPresentationV1:
        ExternalSessionOperationSharedPresentationV1Schema.parse({
          v: 1,
          operationId: 'operation-1',
          revision: 4,
          kind: 'materialize',
          status: 'awaiting_user_resume',
          phase: 'importing',
        }),
    };

    const screen = await renderSessionViewAndSettle();
    const agentInput = findAgentInput(screen);
    expect(agentInput.props.isSendDisabled).toBe(true);
    expect(agentInput.props.disabled).toBe(true);
    expect(readComposerPresentationSnapshot({ kind: 'session', sessionId: 's1' })?.state)
      .toMatchObject({ editable: false, submittable: false });

    machineExternalSessionStatusGetSpy.mockClear();
    machineExternalSessionTakeoverSpy.mockClear();
    showExternalSessionTakeoverDialogSpy.mockResolvedValue({ action: 'direct' });
    await act(async () => {
      agentInput.props.onSend({ inputTextOverride: 'do not start another operation' });
      await Promise.resolve();
    });
    expect(machineExternalSessionStatusGetSpy).not.toHaveBeenCalled();
    expect(machineExternalSessionTakeoverSpy).not.toHaveBeenCalled();
    expect(outboundMessageAckSpy).not.toHaveBeenCalled();

    const chatListProps = chatListPropsSpy.mock.calls.at(-1)?.[0];
    const previousDraft = readComposerText(findAgentInput(screen));
    await act(async () => {
      chatListProps?.onEditPendingMessage?.({
        id: 'pending-1',
        text: 'queued text',
        displayText: 'queued text',
        message: { id: 'pending-1', localId: 'pending-1' },
      });
    });
    expect(readComposerText(findAgentInput(screen))).toBe(previousDraft);
  });

  it('opens the stored Design card from a presented Chat with its Machine offline', async () => {
    designReply.visible = true;
    featureEnabledState['sessions.board'] = true;
    onTestFinished(() => { designReply.visible = false; featureEnabledState['sessions.board'] = false; });
    focusState.current = false;
    const session = storageState.sessions.s1;
    storageState.sessions.s1 = { ...session, active: false, currentStorageState: 'snapshot_complete' };
    machineReachabilityState.current = {
      machineReachable: false, machineOnline: false, machineRpcTargetAvailable: false, machineReachability: 'unreachable',
    };
    function BoardPaneProbe() {
      const activeTab = useAppPaneContext(state => {
        const details = state.getReadState().scopes['session:s1']?.details;
        return details ? readDetailsWorkspaceActiveTabKey(details) : null;
      });
      return React.createElement('BoardPaneProbe', { testID: 'active-pane-tab', activeTab });
    }
    const screen = await renderSessionView(shell => <>{shell}<BoardPaneProbe /></>, undefined, true);
    await settleExternalSessionView();

    await act(async () => { screen.pressByTestId('transcript-design-panel'); });
    await settleExternalSessionView();

    expect(modalAlertSpy).not.toHaveBeenCalled();
    expect(screen.findByTestId('active-pane-tab')?.props.activeTab).toBe('board:stored-panel');
  });

  it('places pending-message references into the editable composer document', async () => {
    expect(composerStructuredMentionsFromReferences({
      existing: [],
      references: placePositionlessComposerReferences({
        text: 'inspect @src/a.ts',
        references: [{ kind: 'file', ref: 'src/a.ts', token: '@src/a.ts' }],
      }),
    })).toEqual([{
      kind: 'file',
      ref: 'src/a.ts',
      tokenText: '@src/a.ts',
      start: 8,
      end: 17,
    }]);
  });

  it.each(['with composer', 'without composer'] as const)(
    'renders the persistent published-snapshot banner while a linked Agent is offline %s',
    async (surface) => {
      const session = storageState.sessions.s1 as any;
      session.currentStorageState = 'snapshot_complete';
      session.publishedThroughServerSeq = 12;
      session.materializedThroughSourceAt = Date.now() - 60_000;
      machineReachabilityState.current = {
        machineReachable: false,
        machineOnline: false,
        machineRpcTargetAvailable: false,
        machineReachability: 'unreachable',
      };

      const presentation = surface === 'without composer'
        ? { kind: 'embedded', composer: 'none', composerControls: 'session', modelPicker: false } as const
        : undefined;
      await renderSessionView(undefined, presentation);
      await settleExternalSessionView();

      const banner = findWarningActionBannerProps('session.externalTranscript.snapshot');
      expect(banner).toBeDefined();
      expect(banner).toMatchObject({ tone: 'neutral' });
      expect(banner).not.toHaveProperty('body');
      expect(banner).not.toHaveProperty('actionLabel');
      expect(banner).not.toHaveProperty('actionTestID');
      expect(banner).not.toHaveProperty('onActionPress');
    },
  );

  it('says the visible transcript is the last known one when a refresh fails over retained rows', async () => {
    const screen = await renderSessionViewAndSettle();

    const shellStorageStore = shellStorageStoreState.current;
    if (!shellStorageStore) throw new Error('Expected SessionView test storage to be mounted');
    await act(async () => {
      shellStorageStore.setState((state) => ({
        ...state,
        sessionTranscriptLoadIssues: {
          ...state.sessionTranscriptLoadIssues,
          s1: { kind: 'source_discontinuity' },
        },
      }));
    });
    await settleExternalSessionView();

    const banners = warningActionBannerPropsSpy.mock.calls
      .map(([props]) => props)
      .filter((props) => props?.testID === 'session.externalTranscript.loadIssue');
    expect(banners.length).toBeGreaterThan(0);
    expect(banners.at(-1)).toMatchObject({
      title: 'externalSessions.transcriptRetainedRefreshFailedTitle',
      body: 'externalSessions.transcriptLoadFailed',
      actionLabel: 'common.retry',
    });
    // It is a Session notice in the composer's banner stack, not a band across the top of the transcript (owner 2026-11-11).
    const placed = screen.findAllByType('WarningActionBanner')
      .filter((node) => node.props.testID === 'session.externalTranscript.loadIssue');
    expect(placed).toHaveLength(1);
    let ancestor = placed[0]!.parent;
    while (ancestor && ancestor.props?.testID !== 'session-composer-cards') ancestor = ancestor.parent;
    expect(ancestor?.props?.testID).toBe('session-composer-cards');
  });

  it('renders a retryable typed transcript-load issue instead of an authoritative empty state', async () => {
    const session = storageState.sessions.s1 as any;
    session.seq = 0;
    // A refresh needs a generation-qualified live source; a legacy viewer lease is not read authority.
    session.metadata.externalSessionV1.linkedAtMs = 1;
    sessionTranscriptRenderState.current = { ids: [], isLoaded: false };

    const screen = await renderSessionViewAndSettle();

    const shellStorageStore = shellStorageStoreState.current;
    if (!shellStorageStore) throw new Error('Expected SessionView test storage to be mounted');
    await act(async () => {
      shellStorageStore.setState((state) => ({
        ...state,
        sessionTranscriptLoadIssues: {
          ...state.sessionTranscriptLoadIssues,
          s1: { kind: 'read_failed', errorCode: 'agent_unavailable' },
        },
      }));
    });
    await settleExternalSessionView();

    const banners = screen.findAllByType('WarningActionBanner').filter((node) => node.props.testID === 'session.externalTranscript.loadIssue');
    expect(banners).toHaveLength(1);
    const banner = banners[0].props;
    expect(banner).toMatchObject({
      // The Machine that holds this external transcript is named, as the Files pane does.
      title: 'externalSessions.transcriptLoadFailedFrom',
      body: 'externalSessions.browseAgentUnavailable',
      actionLabel: 'common.retry',
      actionTestID: 'session.externalTranscript.loadIssue.retry',
    });

    const refresh = createDeferred<ReturnType<typeof ExternalSessionTranscriptPageResponseSchema.parse>>();
    onTestFinished(() => refresh.resolve(ExternalSessionTranscriptPageResponseSchema.parse({
      ok: false, errorCode: 'agent_unavailable', error: 'Agent unavailable',
    })));
    transcriptPageReply.mockClear();
    transcriptPageReply.mockReturnValueOnce(refresh.promise);
    await act(async () => {
      void banner.onActionPress();
      void banner.onActionPress();
      await Promise.resolve();
    });
    await waitForHomeGovernance(() => expect(transcriptPageReply).toHaveBeenCalledTimes(1));
    expect(transcriptPageReply).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'machine-1', remoteSessionId: 'vendor-session-1', direction: 'older',
    }));
    refresh.resolve(ExternalSessionTranscriptPageResponseSchema.parse({ ok: false, errorCode: 'agent_unavailable', error: 'Agent unavailable' }));
    await act(async () => {
      await refresh.promise;
    });
    await waitForHomeGovernance(() => expect(shellStorageStore.getState().sessionTranscriptLoadIssues.s1)
      .toMatchObject({ kind: 'read_failed', errorCode: 'agent_unavailable' }));
  });

  it('tells a transcript read that timed out apart from an unavailable Agent', async () => {
    const session = storageState.sessions.s1 as any;
    session.seq = 0;
    sessionTranscriptRenderState.current = { ids: [], isLoaded: false };

    await renderSessionViewAndSettle();

    const shellStorageStore = shellStorageStoreState.current;
    if (!shellStorageStore) throw new Error('Expected SessionView test storage to be mounted');
    await act(async () => {
      shellStorageStore.setState((state) => ({
        ...state,
        sessionTranscriptLoadIssues: {
          ...state.sessionTranscriptLoadIssues,
          s1: { kind: 'read_failed', errorCode: 'agent_timeout' },
        },
      }));
    });
    await settleExternalSessionView();

    const banners = warningActionBannerPropsSpy.mock.calls
      .map(([props]) => props)
      .filter((props) => props?.testID === 'session.externalTranscript.loadIssue');
    expect(banners.at(-1)).toMatchObject({
      body: 'externalSessions.browseAgentTimedOut',
      actionLabel: 'common.retry',
    });
  });

  it('updates the published-snapshot banner when the mounted session gains server authority', async () => {
    await renderSessionViewAndSettle();

    expect(findWarningActionBannerProps('session.externalTranscript.snapshot')).toBeUndefined();

    machineReachabilityState.current = {
      machineReachable: false,
      machineOnline: false,
      machineRpcTargetAvailable: false,
      machineReachability: 'unreachable',
    };

    await act(async () => {
      storageState.sessions.s1 = {
        ...storageState.sessions.s1,
        currentStorageState: 'snapshot_complete',
        acceptedThroughServerSeq: 12,
        publishedThroughServerSeq: 12,
        materializedThroughSourceAt: Date.now() - 60_000,
        transcriptShareable: true,
      };
      syncShellStorageStore();
      publishWireSession();
    });
    await settleExternalSessionView();

    const banner = findWarningActionBannerProps('session.externalTranscript.snapshot');
    expect(banner).toBeDefined();
    expect(banner).toMatchObject({ tone: 'neutral' });
    expect(banner).not.toHaveProperty('body');
    expect(banner).not.toHaveProperty('actionLabel');
    expect(banner).not.toHaveProperty('actionTestID');
    expect(banner).not.toHaveProperty('onActionPress');
  });

  it('does not reinterpret unknown machine reachability as published-snapshot authority', async () => {
    const session = storageState.sessions.s1 as any;
    session.currentStorageState = 'snapshot_complete';
    session.publishedThroughServerSeq = 12;
    session.materializedThroughSourceAt = Date.now() - 60_000;
    machineReachabilityState.current = {
      machineReachable: true,
      machineOnline: false,
      machineRpcTargetAvailable: false,
      machineReachability: 'unknown',
    };

    await renderSessionViewAndSettle();

    expect(findWarningActionBannerProps('session.externalTranscript.snapshot')).toBeUndefined();
  });

  it('uses the existing-session panel-height contract for tall viewports', async () => {
    windowDimensionsState.current = { width: 1200, height: 900 };

    const screen = await renderSessionViewAndSettle();

    expect(findAgentInput(screen).props.maxPanelHeight).toBe(computeExistingSessionComposerPanelMaxHeight({
      availablePanelHeight: 900,
      viewportHeight: 900,
    }));
  });

  it('uses the existing-session panel-height contract for compact viewports', async () => {
    windowDimensionsState.current = { width: 390, height: 384 };

    const screen = await renderSessionViewAndSettle();

    expect(findAgentInput(screen).props.maxPanelHeight).toBe(computeExistingSessionComposerPanelMaxHeight({
      availablePanelHeight: 384,
      viewportHeight: 384,
    }));
  });

  it('uses the composer keyboard scaffold budget for existing-session composer caps', async () => {
    windowDimensionsState.current = { width: 390, height: 900 };
    composerKeyboardState.availablePanelHeight = 500;
    composerKeyboardState.keyboardHeight = 320;

    const screen = await renderSessionView(shell => <KeyboardScaffoldFixture>{shell}</KeyboardScaffoldFixture>);
    await settleExternalSessionView();

    expect(findAgentInput(screen).props.maxPanelHeight).toBe(computeExistingSessionComposerPanelMaxHeight({
      availablePanelHeight: 500,
      viewportHeight: 900,
    }));
    expect(findAgentInput(screen).props.inputMaxHeight).toBe(computeExistingSessionComposerInputMaxHeight({
      availablePanelHeight: 500,
      keyboardHeight: 320,
      viewportHeight: 900,
    }));
  });

  it('does not attach a direct-session lease while the session screen is unfocused', async () => {
    focusState.current = false;

    await renderSessionView();

    expect(machineExternalSessionAttachSpy).not.toHaveBeenCalled();
    expect(machineExternalSessionStatusGetSpy).not.toHaveBeenCalled();
  });

  it('detaches the direct-session lease when the session screen loses focus after mounting', async () => {
    const screen = await renderSessionView();
    await settleExternalSessionView();

    expect(machineExternalSessionAttachSpy).toHaveBeenCalledTimes(1);
    machineExternalSessionDetachSpy.mockClear();

    focusState.current = false;
    act(() => {
      screen.tree.update(
        <InjectedAuthProvider credentials={shellCredentials}><AppPaneProvider>
          <SessionView id="s1" routeServerId="server-canonical" surfaceFocusedOverride={false} />
        </AppPaneProvider></InjectedAuthProvider>,
      );
    });
    await settleExternalSessionView();

    expect(machineExternalSessionDetachSpy).toHaveBeenCalledWith({
      machineId: 'machine-1',
      sessionId: 's1',
      leaseId: 'lease-1',
    });
  });

  it('builds the default action executor from the local session target helper', async () => {
    await renderSessionView();

    expect(createDefaultActionExecutorMock).toHaveBeenCalledWith(
      expect.objectContaining({
        resolveServerIdForSessionId: expect.any(Function),
      }),
    );
    const resolveServerIdForSessionId = createDefaultActionExecutorMock.mock.calls[0]?.[0]?.resolveServerIdForSessionId;
    expect(resolveServerIdForSessionId?.('s1')).toBe('server-canonical');
    expect(resolveServerIdForSessionId?.('unknown-session')).toBeNull();
  });

  it('does not pass pending user action requests to AgentInput', async () => {
    const { storage } = await import('@/sync/domains/state/storage');
    storage.getState().sessions.s1.agentState = {
      requests: {
        req_question_1: {
          tool: 'AskUserQuestion',
          kind: 'user_action',
          arguments: {
            questions: [
              {
                header: 'Mode',
                question: 'Should I create files or only inspect files?',
                options: [
                  { label: 'Create', description: 'Create the requested file(s)' },
                  { label: 'Inspect only', description: 'Only inspect/read files' },
                ],
                multiSelect: false,
              },
            ],
          },
          createdAt: 1,
        },
      },
      completedRequests: {},
    } as any;

    const screen = await renderSessionViewAndSettle();

    const agentInput = findAgentInput(screen);
    expect(agentInput.props.userActionRequests).toBeUndefined();
  });

  it('passes pending transcript-backed permission requests to AgentInput', async () => {
    storageState.sessions.s1.agentState = null;
    sessionMessagesState.current = [
      {
        kind: 'tool-call',
        id: 'm-tool-1',
        localId: null,
        createdAt: 2,
        children: [],
        tool: {
          id: 'tool-permission-1',
          name: 'Bash',
          state: 'running',
          input: { command: 'rm -rf /tmp/session-permission-fixture' },
          createdAt: 2,
          startedAt: 2,
          completedAt: null,
          description: 'Remove temporary directory',
          permission: {
            id: 'tool-permission-1',
            status: 'pending',
            kind: 'permission',
          },
        },
      },
    ];

    const screen = await renderSessionViewAndSettle();

    const agentInput = findAgentInput(screen);
    expect(agentInput.props.sessionId).toBe('s1');
    expect(agentInput.props.permissionRequests).toEqual([
      expect.objectContaining({
        id: 'tool-permission-1',
        tool: 'Bash',
        kind: 'permission',
        arguments: { command: 'rm -rf /tmp/session-permission-fixture' },
      }),
    ]);
  });

  it('passes session-scoped open approval artifacts to AgentInput', async () => {
    const matchingApproval = ApprovalRequestV1Schema.parse({
      v: 1, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'agent', sessionId: 's1' },
      requestedSurface: 'agent', actionId: 'session.list', actionArgs: {}, summary: 'List sessions',
    });
    const otherApproval = ApprovalRequestV1Schema.parse({
      v: 1, status: 'open', createdAtMs: 2, updatedAtMs: 2,
      createdBy: { surface: 'agent', sessionId: 's2' },
      requestedSurface: 'agent', actionId: 'session.status.get', actionArgs: {}, summary: 'Read status',
    });
    storageState.artifacts = {
      'approval-1': {
        id: 'approval-1',
        header: buildApprovalRequestArtifactHeaderV1(matchingApproval, { legacyServerId: 'server-canonical' }),
        title: 'List sessions',
        body: JSON.stringify(matchingApproval),
        bodyVersion: 1,
        headerVersion: 1,
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        isDecrypted: true,
      },
      'approval-other': {
        id: 'approval-other',
        header: buildApprovalRequestArtifactHeaderV1(otherApproval, { legacyServerId: 'server-canonical' }),
        title: 'Read status',
        body: JSON.stringify(otherApproval),
        bodyVersion: 1,
        headerVersion: 1,
        seq: 2,
        createdAt: 2,
        updatedAt: 2,
        isDecrypted: true,
      },
    };

    const screen = await renderSessionViewAndSettle();
    // The mounted Account inventory settles first; the requests then arrive as a change does.
    await act(async () => { syncShellStorageStore(); });
    await settleExternalSessionView();

    const agentInput = findAgentInput(screen);
    expect(agentInput.props.approvalRequests).toEqual([
      expect.objectContaining({
        artifact: expect.objectContaining({ id: 'approval-1' }),
        approval: expect.objectContaining({ actionId: 'session.list' }),
      }),
    ]);
  });

  it('passes live engine control props directly to AgentInput instead of custom agent picker options', async () => {
    const session = storageState.sessions.s1;
    session.access = createSessionAccessFixture('owner');
    session.accessLevel = 'owner';
    session.metadata = {
      ...session.metadata,
      sessionModesV1: {
        v: 1,
        agentId: 'codex',
        updatedAt: 1,
        currentModeId: 'default',
        availableModes: [
          { id: 'default', name: 'Default' },
          { id: 'plan', name: 'Plan', description: 'Think first' },
        ],
      },
      sessionConfigOptionsV1: {
        v: 1,
        agentId: 'codex',
        updatedAt: 1,
        configOptions: [
          {
            id: 'thinking',
            name: 'Thinking',
            type: 'select',
            currentValue: 'medium',
            options: [
              { value: 'low', name: 'Low' },
              { value: 'medium', name: 'Medium' },
              { value: 'high', name: 'High' },
            ],
          },
        ],
      },
    };

    const screen = await renderSessionViewAndSettle();

    const agentInput = findAgentInput(screen);
    expect(agentInput.props.agentType).toBe('codex');
    expect(agentInput.props.agentPickerOptions).toBeUndefined();
    expect(agentInput.props.agentPickerSelectedOptionId).toBeNull();
    expect(agentInput.props.agentPickerApplyLabel).toBeUndefined();
    expect(agentInput.props.metadata).toEqual(session.metadata);
    expect(typeof agentInput.props.onModelModeChange).toBe('function');
    expect(typeof agentInput.props.onAcpSessionModeChange).toBe('function');
    expect(typeof agentInput.props.onAcpConfigOptionChange).toBe('function');

    await act(async () => {
      agentInput.props.onAcpSessionModeChange('plan');
    });
    const { storage } = await import('@/sync/domains/state/storage');
    await waitForHomeGovernance(() => expect(readSessionOwnerMetadataView(storage.getState().sessions.s1)?.sessionModeOverrideV1)
      .toMatchObject({ modeId: 'plan' }));
    await act(async () => { findAgentInput(screen).props.onAcpConfigOptionChange('thinking', 'high'); });
    await waitForHomeGovernance(() => expect(readSessionOwnerMetadataView(storage.getState().sessions.s1)?.acpConfigOptionOverridesV1)
      .toMatchObject({ overrides: { thinking: { value: 'high' } } }));
  });

  it('projects the external-session Agent id into the Agent input when no canonical Agent signal exists', async () => {
    const session = (await import('@/sync/domains/state/storage')).storage.getState().sessions.s1 as any;
    session.metadata = {
      machineId: 'machine-1',
      host: 'happy-host',
      version: '0.0.0',
      path: '/tmp',
      homeDir: '/tmp',
      externalSessionV1: {
        v: 1,
        agentId: 'codex',
        machineId: 'machine-1',
        remoteSessionId: 'vendor-session-1',
        source: { kind: 'codexHome', home: 'user' },
      },
    };

    const screen = await renderSessionViewAndSettle();

    const agentInput = findAgentInput(screen);
    expect(agentInput.props.agentType).toBe('codex');
  });

  it('surfaces configured ACP backend titles on the live session agent chip', async () => {
    settingsState.current = {
      acpCatalogSettingsV1: {
        v: 2,
        backends: [{
          id: 'review-bot',
          name: 'review-bot',
          title: 'Review Bot',
          launch: { kind: 'command' as const, command: 'node', args: ['/tmp/review-bot.mjs'] },
          env: {},
          auth: { support: 'unsupported' },
          transportProfile: 'generic',
          capabilities: {
            supportsLoadSession: false,
            supportsModes: 'unknown',
            supportsModels: 'unknown',
            supportsConfigOptions: 'unknown',
            promptImageSupport: 'unknown',
          },
          createdAt: 1,
          updatedAt: 1,
        }],
      },
      backendEnabledByTargetKey: {
        'acpBackend:review-bot': false,
      },
    };
    storageState.settings = settingsState.current;
    storageState.sessions.s1.metadata = {
      ...storageState.sessions.s1.metadata,
      flavor: 'customAcp',
      agent: 'customAcp',
      acpConfiguredBackendV1: {
        v: 1,
        updatedAt: 1,
        backendId: 'review-bot',
        title: 'Review Bot',
      },
      externalSessionV1: {
        v: 1,
        agentId: 'customAcp',
        machineId: 'machine-1',
        remoteSessionId: 'vendor-session-1',
        source: { kind: 'customAcpRuntime', cwd: '/tmp' },
      },
    };

    const screen = await renderSessionViewAndSettle();

    const agentInput = findAgentInput(screen);
    expect(agentInput.props.agentType).toBe('customAcp');
    expect(agentInput.props.agentLabel).toBe('Review Bot');
    expect(resolveSessionViewRuntimeDisplayStateSpy).toHaveBeenCalledWith(expect.objectContaining({
      providerName: 'Review Bot',
    }));
  });

  it('passes connected-service quota snapshots through to AgentInput provider usage gauge', async () => {
    (featureEnabledState as Record<string, boolean>)['connectedServices.quotas'] = true;
    storageState.sessions.s1.metadata = {
      ...storageState.sessions.s1.metadata,
      connectedServices: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': { source: 'connected', profileId: 'work' },
        },
      },
    };
    connectedServiceQuotaSnapshotsState.current = {
      'openai-codex/work': {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'work',
        fetchedAt: 1,
        staleAfterMs: 60_000,
        planLabel: null,
        accountLabel: null,
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: 88,
          limit: 100,
          unit: 'count',
          utilizationPct: null,
          resetsAt: null,
          status: 'ok',
          details: {},
        }],
      },
    };

    const screen = await renderSessionViewAndSettle();

    expect(useConnectedServiceQuotaSnapshotsSpy).toHaveBeenCalledWith([
      { serviceId: 'openai-codex', profileId: 'work' },
    ]);
    expect(findAgentInput(screen).props.instrumentQuota?.viewModel).toEqual(expect.objectContaining({
      remainingPct: 12,
      ringValueLabel: '12',
    }));
  });

  it('applies connected-service reset credits from the AgentInput provider usage gauge', async () => {
    modalConfirmSpy.mockResolvedValueOnce(true);
    installConnectedQuotaResetFixture();
    connectedServiceQuotaSnapshotsState.current = {
      'openai-codex/work': {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'work',
        fetchedAt: 1,
        staleAfterMs: 60_000,
        planLabel: null,
        accountLabel: null,
        recoveryCredits: {
          availableCount: 1,
          credits: [{
            id: 'reset-credit-1',
            kind: 'usage_limit_reset',
            status: 'available',
            expiresAtMs: 9_999_999_999_999,
          }],
        },
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: 88,
          limit: 100,
          unit: 'count',
          utilizationPct: null,
          resetsAt: null,
          status: 'ok',
          details: {},
        }],
      },
    };

    const screen = await renderSessionViewAndSettle();
    const agentInput = findAgentInput(screen);

    expect(agentInput.props.instrumentQuota?.viewModel.recoveryCreditSummary).toEqual({
      availableCount: 1,
      nextExpiresAtMs: 9_999_999_999_999,
      providerCreditId: 'reset-credit-1',
    });
    expect(agentInput.props.instrumentQuota?.onRecoveryCreditPress).toEqual(expect.any(Function));

    await act(async () => {
      await agentInput.props.instrumentQuota.onRecoveryCreditPress();
    });

    expectDispatchedQuotaReset(1);
    expect(findAgentInput(screen).props.instrumentQuota?.viewModel.recoveryCreditSummary).toBeNull();
    expect(findAgentInput(screen).props.instrumentQuota?.onRecoveryCreditPress).toBeUndefined();
  });

  it('applies connected-service reset credits from the usage-limit recovery banner', async () => {
    modalConfirmSpy.mockResolvedValueOnce(true);
    installConnectedQuotaResetFixture();
    (featureEnabledState as Record<string, boolean>)['sessions.usageLimitRecovery'] = true;
    storageState.sessions.s1.lastRuntimeIssue = {
      v: 1,
      scope: 'primary_session',
      status: 'failed',
      code: 'usage_limit',
      source: 'usage_limit',
      occurredAt: 2_000,
      agentId: 'codex',
      usageLimit: {
        v: 1,
        resetAtMs: 9_999_999_999_999,
        retryAfterMs: null,
        quotaScope: 'account',
        recoverability: 'manual',
        limitCategory: 'usage_limit',
        quotaSnapshotRef: {
          serviceId: 'openai-codex',
          profileId: 'work',
          fetchedAtMs: 2_000,
        },
        effectiveMeterId: 'weekly',
        effectiveRemainingPct: 5,
      },
    };
    connectedServiceQuotaSnapshotsState.current = {
      'openai-codex/work': {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'work',
        fetchedAt: 1_000,
        staleAfterMs: 60_000,
        planLabel: null,
        accountLabel: null,
        recoveryCredits: {
          availableCount: 1,
          credits: [{
            id: 'reset-credit-1',
            kind: 'usage_limit_reset',
            status: 'available',
            expiresAtMs: 9_999_999_999_999,
          }],
        },
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: 88,
          limit: 100,
          unit: 'count',
          utilizationPct: null,
          resetsAt: null,
          status: 'ok',
          details: {},
        }],
      },
    };

    const screen = await renderSessionViewAndSettle();
    const banner = findWarningActionBannerProps('session-usageLimit-recovery');
    const consumeResetCreditAction = banner?.secondaryActions?.find((action: { testID?: string }) =>
      action.testID === 'session-usageLimit-recovery-consumeResetCredit');
    expect(consumeResetCreditAction).toEqual(expect.objectContaining({
      testID: 'session-usageLimit-recovery-consumeResetCredit',
    }));

    await act(async () => {
      await consumeResetCreditAction?.onPress?.();
    });
    await settleExternalSessionView();

    expectDispatchedQuotaReset(1_000);
    expect(sessionUsageLimitConsumeResetCreditSpy).not.toHaveBeenCalled();
    expect(findAgentInput(screen).props.instrumentQuota?.viewModel.recoveryCreditSummary).toBeNull();
    expect(findAgentInput(screen).props.instrumentQuota?.onRecoveryCreditPress).toBeUndefined();
  });

  it('shows a pending manual check on the waiting pool card and restores the wait after the reply', async () => {
    (featureEnabledState as Record<string, boolean>)['sessions.usageLimitRecovery'] = true;
    const issue = SessionRuntimeIssueV1Schema.parse({
      v: 1,
      scope: 'primary_session',
      status: 'failed',
      code: 'usage_limit',
      source: 'usage_limit',
      occurredAt: Date.now(),
      agentId: 'acme-lifecycle',
      usageLimit: {
        v: 1,
        resetAtMs: null,
        retryAfterMs: null,
        quotaScope: 'account',
        recoverability: 'switch_account',
        connectedService: { serviceId: 'openai-codex', profileId: 'first', groupId: 'pool' },
      },
    });
    storageState.sessions.s1 = {
      ...storageState.sessions.s1,
      active: true,
      metadata: {
        machineId: 'machine-1',
        host: 'happy-host',
        path: '/tmp',
        homeDir: '/tmp',
        runtimeDescriptorV1: {
          v: 1,
          agentId: 'acme-lifecycle',
          agent: { providerSessionId: 'acme-session-1' },
        },
        sessionUsageLimitRecoveryV1: {
          v: 1,
          status: 'waiting',
          issueFingerprint: buildUsageLimitIssueFingerprint(issue),
          armedAtMs: issue.occurredAt,
          runtimeAuthRecoveryAttemptId: 'pool-wait',
          resetAtMs: null,
          nextCheckAtMs: issue.occurredAt + 60_000,
          attemptCount: 1,
          maxAttempts: 3,
          lastProbeError: 'no_eligible_member',
          selectedAuth: { kind: 'group', serviceId: 'openai-codex', profileId: 'first', groupId: 'pool' },
        },
      },
      lastRuntimeIssue: issue,
    };
    publishUsageRecoveryAgentFixture('acme-lifecycle', 'acme.lifecycle');

    const reply = createDeferred<SessionUsageLimitCheckNowResponseV1>();
    const stillWaiting = SessionUsageLimitCheckNowResponseV1Schema.parse({ ok: true, status: 'waiting', sessionId: 's1' });
    usageLimitCheckReply.mockReturnValue(reply.promise);
    onTestFinished(() => reply.resolve(stillWaiting));

    const screen = await renderSessionViewAndSettle();
    const cardId = 'session-usageLimit-recovery';
    const checkId = `${cardId}-checkNow`;
    const stopId = `${cardId}-cancel`;
    const checkingLabel = 'session.usageLimitRecovery.status.checking';
    function cardText() {
      const card = screen.findByTestId(cardId);
      if (!card) throw new Error('Expected the usage limit card');
      return screen.getTextContent(card);
    }
    function actionDisabled(id: string) {
      const action = screen.findHostByTestId(id);
      if (!action) throw new Error(`Expected the usage limit action ${id}`);
      return action.props.accessibilityState?.disabled;
    }

    expect(cardText()).toContain('multiProviderPools.exhausted');
    expect(cardText()).toContain('session.usageLimitRecovery.banner.retryAt');
    expect(actionDisabled(checkId)).toBe(false);
    await act(async () => { screen.pressByTestId(checkId); });
    await settleExternalSessionView();

    expect(usageLimitCheckReply).toHaveBeenCalledOnce();
    expect(cardText()).toContain(checkingLabel);
    expect(actionDisabled(checkId)).toBe(true);
    expect(actionDisabled(stopId)).toBe(true);

    await act(async () => { reply.resolve(stillWaiting); });
    await settleExternalSessionView();

    expect(cardText()).not.toContain(checkingLabel);
    expect(cardText()).toContain('multiProviderPools.exhausted');
    expect(cardText()).toContain('session.usageLimitRecovery.banner.retryAt');
    expect(actionDisabled(checkId)).toBe(false);
    expect(actionDisabled(stopId)).toBe(false);
  });

  it('applies connected-service reset credits when runtime usage evidence is selected for the same connected profile', async () => {
    modalConfirmSpy.mockResolvedValueOnce(true);
    installConnectedQuotaResetFixture();
    storageState.sessions.s1.lastRuntimeIssue = {
      v: 1,
      scope: 'primary_session',
      status: 'failed',
      code: 'usage_limit',
      source: 'usage_limit',
      occurredAt: 2_000,
      agentId: 'codex',
      usageLimit: {
        v: 1,
        resetAtMs: 8_200_000,
        retryAfterMs: null,
        quotaScope: 'account',
        recoverability: 'manual',
        limitCategory: 'usage_limit',
        quotaSnapshotRef: {
          serviceId: 'openai-codex',
          profileId: 'work',
          fetchedAtMs: 2_000,
        },
        effectiveMeterId: 'weekly',
        effectiveRemainingPct: 5,
      },
    };
    connectedServiceQuotaSnapshotsState.current = {
      'openai-codex/work': {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'work',
        fetchedAt: 1_000,
        staleAfterMs: 60_000,
        planLabel: null,
        accountLabel: null,
        recoveryCredits: {
          availableCount: 1,
          credits: [{
            id: 'reset-credit-1',
            kind: 'usage_limit_reset',
            status: 'available',
            expiresAtMs: 9_999_999_999_999,
          }],
        },
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: 88,
          limit: 100,
          unit: 'count',
          utilizationPct: null,
          resetsAt: null,
          status: 'ok',
          details: {},
        }],
      },
    };

    const screen = await renderSessionViewAndSettle();
    const agentInput = findAgentInput(screen);

    expect(agentInput.props.instrumentQuota?.viewModel.remainingPct).toBe(5);
    expect(agentInput.props.instrumentQuota?.viewModel.recoveryCreditSummary).toEqual({
      availableCount: 1,
      nextExpiresAtMs: 9_999_999_999_999,
      providerCreditId: 'reset-credit-1',
    });
    expect(agentInput.props.instrumentQuota?.onRecoveryCreditPress).toEqual(expect.any(Function));

    await act(async () => {
      await agentInput.props.instrumentQuota.onRecoveryCreditPress();
    });

    expectDispatchedQuotaReset(2_000);
    expect(findAgentInput(screen).props.instrumentQuota?.viewModel.recoveryCreditSummary).toBeNull();
    expect(findAgentInput(screen).props.instrumentQuota?.onRecoveryCreditPress).toBeUndefined();
  });

  it('suppresses stale provider-account reset credits when the same connected-service snapshot has none', async () => {
    (featureEnabledState as Record<string, boolean>)['connectedServices.quotas'] = true;
    (featureEnabledState as Record<string, boolean>)['sessions.usageLimitRecovery'] = true;
    const recordKey = {
      providerId: 'codex',
      accountSubjectId: 'acct_native',
      subjectKind: 'account',
      quotaScope: 'account',
    } as const;
    const recordId = buildProviderAccountUsageRecordId(recordKey);
    storageState.sessions.s1.metadata = {
      ...storageState.sessions.s1.metadata,
      connectedServices: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': { source: 'connected', profileId: 'work' },
        },
      },
      providerAccountUsageRefsV1: {
        v: 1,
        recordIds: [recordId],
        updatedAtMs: 2_000,
      },
    };
    storageState.sessions.s1.lastRuntimeIssue = {
      v: 1,
      scope: 'primary_session',
      status: 'failed',
      code: 'usage_limit',
      source: 'usage_limit',
      occurredAt: 1_000,
      agentId: 'codex',
      usageLimit: {
        v: 1,
        resetAtMs: 8_200_000,
        retryAfterMs: null,
        quotaScope: 'account',
        recoverability: 'manual',
        limitCategory: 'usage_limit',
        quotaSnapshotRef: {
          serviceId: 'openai-codex',
          profileId: 'work',
          fetchedAtMs: 2_000,
        },
        effectiveMeterId: 'weekly',
        effectiveRemainingPct: 7,
      },
    };
    connectedServiceQuotaSnapshotsState.current = {
      'openai-codex/work': {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'work',
        fetchedAt: 2_000,
        staleAfterMs: 60_000,
        planLabel: null,
        accountLabel: null,
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: 93,
          limit: 100,
          unit: 'count',
          utilizationPct: null,
          resetsAt: null,
          status: 'ok',
          details: {},
        }],
      },
    };
    providerAccountUsageSnapshotsState.current = {
      [recordId]: {
        v: 1,
        recordId,
        recordKey,
        providerId: 'codex',
        accountSubject: { kind: 'providerSubject', id: 'acct_native' },
        observedAtMs: 1_000,
        fetchedAtMs: 1_000,
        staleAfterMs: 60_000,
        source: 'runtimeSignal',
        confidence: 'confirmed',
        state: 'loaded_data',
        planLabel: null,
        accountLabel: null,
        recoveryCredits: {
          availableCount: 1,
          credits: [{
            id: 'stale-reset-credit',
            kind: 'usage_limit_reset',
            status: 'available',
            expiresAtMs: 9_999_999_999_999,
          }],
        },
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: 50,
          limit: 100,
          unit: 'count',
          utilizationPct: null,
          resetsAt: null,
          status: 'ok',
          details: {},
        }],
      },
    };

    const screen = await renderSessionViewAndSettle();
    const usageLimitBanner = findWarningActionBannerProps('session-usageLimit-recovery');

    expect(findAgentInput(screen).props.instrumentQuota?.viewModel.recoveryCreditSummary ?? null).toBeNull();
    expect(findAgentInput(screen).props.instrumentQuota?.onRecoveryCreditPress).toBeUndefined();
    expect(usageLimitBanner?.body).not.toContain('usage reset');
    expect(usageLimitBanner?.secondaryActions).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ testID: 'session-usageLimit-recovery-consumeResetCredit' }),
    ]));
  });

  it('does not surface provider-account reset credits for connected-service-bound sessions without a source-backed quota view', async () => {
    (featureEnabledState as Record<string, boolean>)['connectedServices.quotas'] = true;
    const recordKey = {
      providerId: 'codex',
      accountSubjectId: 'acct_connected',
      subjectKind: 'account',
      quotaScope: 'account',
    } as const;
    const recordId = buildProviderAccountUsageRecordId(recordKey);
    storageState.sessions.s1.metadata = {
      ...storageState.sessions.s1.metadata,
      connectedServices: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': { source: 'connected', profileId: 'work' },
        },
      },
      providerAccountUsageRefsV1: {
        v: 1,
        recordIds: [recordId],
        updatedAtMs: 2_000,
      },
    };
    connectedServiceQuotaSnapshotsState.current = {};
    providerAccountUsageSnapshotsState.current = {
      [recordId]: {
        v: 1,
        recordId,
        recordKey,
        providerId: 'codex',
        accountSubject: { kind: 'providerSubject', id: 'acct_connected' },
        observedAtMs: 2_000,
        fetchedAtMs: 2_000,
        staleAfterMs: 60_000,
        source: 'runtimeSignal',
        confidence: 'confirmed',
        state: 'loaded_data',
        planLabel: 'Plus',
        accountLabel: 'connected@example.com',
        recoveryCredits: {
          availableCount: 1,
          credits: [{
            id: 'reset-credit-1',
            kind: 'usage_limit_reset',
            status: 'available',
            expiresAtMs: 9_999_999_999_999,
          }],
        },
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: 41,
          limit: 100,
          unit: 'count',
          utilizationPct: null,
          resetsAt: null,
          status: 'ok',
          details: {},
        }],
      },
    };

    const screen = await renderSessionViewAndSettle();
    const agentInput = findAgentInput(screen);

    expect(useConnectedServiceQuotaSnapshotsSpy).toHaveBeenCalledWith([
      { serviceId: 'openai-codex', profileId: 'work' },
    ]);
    expect(agentInput.props.instrumentQuota).toBeNull();
  });

  it('does not take the Session’s usage account from a runtime issue when no binding names it', async () => {
    (featureEnabledState as Record<string, boolean>)['connectedServices.quotas'] = true;
    storageState.sessions.s1.lastRuntimeIssue = {
      v: 1,
      scope: 'primary_session',
      status: 'failed',
      code: 'usage_limit',
      source: 'usage_limit',
      occurredAt: 1_000,
      agentId: 'claude',
      usageLimit: {
        v: 1,
        resetAtMs: 3_000,
        retryAfterMs: null,
        quotaScope: 'account',
        recoverability: 'wait',
        limitCategory: 'usage_limit',
        effectiveMeterId: 'five_hour',
        effectiveRemainingPct: 12,
      },
    };

    const screen = await renderSessionViewAndSettle();

    expect(useConnectedServiceQuotaSnapshotsSpy).toHaveBeenCalledWith([]);
    expect(findAgentInput(screen).props.instrumentQuota?.viewModel).toBeUndefined();
  });

  it('passes canonical provider-account usage snapshots through to AgentInput without connected-service selection', async () => {
    (featureEnabledState as Record<string, boolean>)['connectedServices.quotas'] = true;
    const recordKey = {
      providerId: 'codex',
      accountSubjectId: 'acct_native',
      subjectKind: 'account',
      quotaScope: 'account',
    } as const;
    const recordId = buildProviderAccountUsageRecordId(recordKey);
    storageState.sessions.s1.metadata = {
      ...storageState.sessions.s1.metadata,
      connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'native' } } },
      providerAccountUsageRefsV1: {
        v: 1,
        recordIds: [recordId],
        updatedAtMs: 2_000,
      },
    };
    providerAccountUsageSnapshotsState.current = {
      [recordId]: {
        v: 1,
        recordId,
        recordKey,
        providerId: 'codex',
        accountSubject: { kind: 'providerSubject', id: 'acct_native' },
        observedAtMs: 2_000,
        fetchedAtMs: 2_000,
        staleAfterMs: 60_000,
        source: 'runtimeSignal',
        confidence: 'confirmed',
        state: 'loaded_data',
        planLabel: 'Plus',
        accountLabel: 'native@example.com',
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: 41,
          limit: 100,
          unit: 'count',
          utilizationPct: null,
          resetsAt: null,
          status: 'ok',
          details: {},
        }],
      },
    };

    const screen = await renderSessionViewAndSettle();

    expect(useConnectedServiceQuotaSnapshotsSpy).toHaveBeenCalledWith([]);
    expect(useProviderAccountUsageSnapshotsSpy).toHaveBeenCalledWith([recordId]);
    expect(findAgentInput(screen).props.instrumentQuota?.viewModel).toEqual(expect.objectContaining({
      remainingPct: 59,
      ringValueLabel: '59',
      activeAccountDisplayLabel: 'native@example.com',
    }));
  });

  it('ignores canonical provider-account usage snapshots from a different provider', async () => {
    (featureEnabledState as Record<string, boolean>)['connectedServices.quotas'] = true;
    const recordKey = {
      providerId: 'claude',
      accountSubjectId: 'acct_claude',
      subjectKind: 'account',
      quotaScope: 'account',
    } as const;
    const recordId = buildProviderAccountUsageRecordId(recordKey);
    storageState.sessions.s1.metadata = {
      ...storageState.sessions.s1.metadata,
      connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'native' } } },
      providerAccountUsageRefsV1: {
        v: 1,
        recordIds: [recordId],
        updatedAtMs: 2_000,
      },
    };
    providerAccountUsageSnapshotsState.current = {
      [recordId]: {
        v: 1,
        recordId,
        recordKey,
        providerId: 'claude',
        accountSubject: { kind: 'providerSubject', id: 'acct_claude' },
        observedAtMs: 2_000,
        fetchedAtMs: 2_000,
        staleAfterMs: 60_000,
        source: 'runtimeSignal',
        confidence: 'confirmed',
        state: 'loaded_data',
        planLabel: 'Max',
        accountLabel: 'claude@example.com',
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: 95,
          limit: 100,
          unit: 'count',
          utilizationPct: null,
          resetsAt: null,
          status: 'ok',
          details: {},
        }],
      },
    };

    const screen = await renderSessionViewAndSettle();

    expect(useProviderAccountUsageSnapshotsSpy).toHaveBeenCalledWith([recordId]);
    expect(findAgentInput(screen).props.instrumentQuota).toBeNull();
  });

  it('does not take a pool’s current member for the Session’s usage account', async () => {
    (featureEnabledState as Record<string, boolean>)['connectedServices.quotas'] = true;
    storageState.profile = {
      connectedServicesV2: [{
        serviceId: 'openai-codex',
        profiles: [
          { profileId: 'active-profile', status: 'connected' },
          { profileId: 'backup-profile', status: 'connected' },
        ],
        groups: [{
          groupId: 'happier',
          activeProfileId: 'active-profile',
          memberProfileIds: ['active-profile', 'backup-profile'],
        }],
      }],
      connectedAccountGroupsV4: [{
        v: 1,
        ref: {
          service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
          groupId: 'happier',
        },
        incarnation: 'happier:1',
        displayName: 'Happier pool',
        policy: {
          v: 1, strategy: 'least_limited', autoSwitch: true,
          quotaLimitSelection: { mode: 'all', providerLimitIds: [] },
          switchOn: { usageLimit: true, authExpired: true, accountChanged: false, refreshFailure: true },
        },
        activeConnectedAccountId: 'active-profile',
        generation: 7,
        runtimeStateRevision: 1,
        state: { status: 'ready' },
        createdAt: 0,
        updatedAt: 0,
        members: ['active-profile', 'backup-profile'].map((connectedAccountId) => ({
          v: 1, connectedAccountId, priority: 100, enabled: true, state: {}, createdAt: 0, updatedAt: 0,
        })),
      }],
    };
    storageState.sessions.s1.metadata = {
      ...storageState.sessions.s1.metadata,
      connectedServices: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': { source: 'connected', selection: 'group', groupId: 'happier' },
        },
      },
    };
    connectedServiceQuotaSnapshotsState.current = {
      'openai-codex/active-profile': {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'active-profile',
        fetchedAt: 1,
        staleAfterMs: 60_000,
        planLabel: null,
        accountLabel: null,
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: 35,
          limit: 100,
          unit: 'count',
          utilizationPct: null,
          resetsAt: null,
          status: 'ok',
          details: {},
        }],
      },
    };

    const screen = await renderSessionViewAndSettle();

    expect(useConnectedServiceQuotaSnapshotsSpy.mock.calls.every(([profiles]) => profiles.length === 0)).toBe(true);
    expect(findAgentInput(screen).props.instrumentQuota?.viewModel).toBeUndefined();
  });

  it('prefers the shared live authoring snapshot overrides for permission and model composer props', async () => {
    const session = (await import('@/sync/domains/state/storage')).storage.getState().sessions.s1 as any;
    session.permissionMode = 'acceptEdits';
    session.permissionModeUpdatedAt = 5;
    session.modelMode = 'gpt-4.1';
    session.modelModeUpdatedAt = 5;
    session.metadata = {
      ...session.metadata,
      permissionMode: 'default',
      permissionModeUpdatedAt: 10,
      modelOverrideV1: {
        v: 1,
        updatedAt: 10,
        modelId: 'claude-sonnet-4-5',
      },
      profileId: 'profile-metadata',
    };

    const screen = await renderSessionViewAndSettle();

    const agentInput = findAgentInput(screen);
    expect(agentInput.props.permissionMode).toBe('default');
    expect(agentInput.props.modelMode).toBe('claude-sonnet-4-5');
    expect(agentInput.props.profileId).toBe('profile-metadata');
  });

  it('passes recipient controls through canonical extra action chips', async () => {
    participantTargetsState.current = [
      {
        key: 'member-1',
        displayLabel: 'Worker',
        recipient: { kind: 'agent_team_member', teamId: 'team-1', memberId: 'member-1' },
      },
      {
        key: 'run-1',
        displayLabel: 'Run 1',
        recipient: { kind: 'execution_run', runId: 'run-1' },
      },
    ];
    recipientStateState.current = {
      recipient: { kind: 'execution_run', runId: 'run-1' },
      setManualRecipient: vi.fn(),
      clearPersistedManualRecipient: vi.fn(),
      executionRunRequestedAction: { v: 1, kind: 'send_now' },
      setExecutionRunRequestedAction: vi.fn(),
    };

    const screen = await renderSessionViewAndSettle();

    const agentInput = findAgentInput(screen);
    const recipientChip = (agentInput.props.extraActionChips ?? []).find((chip: { key: string }) => chip.key === 'participants-recipient');
    expect(recipientChip).toEqual(expect.objectContaining({ key: 'participants-recipient', controlId: 'recipient' }));
    const picker = recipientChip?.collapsedContentPopover?.renderContent({ requestClose: () => {}, maxHeight: 400 });
    if (!React.isValidElement<{ participants: { targets: ReadonlyArray<{ key: string }>; recipient: unknown } | null }>(picker)) {
      throw new Error('Expected the session talk picker');
    }
    expect(picker.props.participants?.targets.map((target) => target.key)).toEqual(['member-1', 'run-1']);
    expect(picker.props.participants?.recipient).toEqual({ kind: 'execution_run', runId: 'run-1' });
    expect((agentInput.props.extraActionChips ?? []).map((chip: { key: string }) => chip.key)).toContain('execution-run-requested-action');
  });

  it('promotes review comment drafts into canonical extra control metadata', async () => {
    featureEnabledState['files.reviewComments'] = true;
    reviewCommentDraftsState.current = [
      {
        id: 'draft-1',
        filePath: 'src/demo.ts',
        source: 'file',
        anchor: { kind: 'fileLine', startLine: 12 },
        snapshot: { selectedLines: ['const x = 1;'], beforeContext: [], afterContext: [] },
        body: 'Consider extracting this.',
        createdAt: 1,
      },
    ];

    const screen = await renderSessionViewAndSettle();

    const agentInput = findAgentInput(screen);
    const reviewCommentsChip = (agentInput.props.extraActionChips ?? []).find((chip: { key: string }) => chip.key === 'review-comments');

    expect(reviewCommentsChip).toEqual(expect.objectContaining({
      key: 'review-comments',
      controlId: 'reviewComments',
    }));
    expect(typeof reviewCommentsChip?.collapsedAction).toBe('function');
  });

  it('removes only sent workspace review comment drafts after submitting them', async () => {
    featureEnabledState['files.reviewComments'] = true;
    settingByKeyState.current.sessionMessageSendMode = 'agent_queue';
    (storageState.sessions.s1 as any).pendingVersion = 2;
    storageState.sessions.s1.metadata.version = MINIMUM_CLI_PENDING_QUEUE_V2_VERSION;
    storageState.sessions.s1.metadata.startedBy = 'terminal';
    reviewCommentDraftsState.current = [
      {
        id: 'included-draft',
        filePath: 'src/included.ts',
        source: 'file',
        anchor: { kind: 'fileLine', startLine: 12 },
        snapshot: { selectedLines: ['const included = true;'], beforeContext: [], afterContext: [] },
        body: 'Send this comment.',
        createdAt: 1,
      },
      {
        id: 'detached-draft',
        filePath: 'src/detached.ts',
        source: 'file',
        anchor: { kind: 'fileLine', startLine: 24 },
        snapshot: { selectedLines: ['const detached = true;'], beforeContext: [], afterContext: [] },
        body: 'Keep this comment for later.',
        includeInPrompt: false,
        createdAt: 2,
      },
    ];
    storageState.sessionListRowsByServerId = {
      'server-canonical': {
        s1: {
          id: 's1',
          metadata: {
            machineId: 'machine-1',
            path: '/tmp',
          },
        },
      },
    };
    storageState.ordinarySessionListMembershipByServerId = {
      'server-canonical': ['s1'],
    };
    (storageState as any).machines = {
      'machine-1': {
        id: 'machine-1',
        active: true,
        metadata: { host: 'happy-host' },
      },
    };
    pendingHttpSpy.mockImplementationOnce(async (_path, input) => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected Pending enqueue body');
      const body = input as Readonly<Record<string, unknown>>;
      return Response.json({ requestedAction: body.requestedAction, pending: { localId: body.localId } });
    });

    const screen = await renderSessionView();

    const agentInput = findAgentInput(screen);
    await act(async () => {
      await agentInput.props.onSend();
    });
    await settleExternalSessionView();

    await waitForHomeGovernance(() => expect(pendingHttpSpy).toHaveBeenCalled());
    expect(pendingHttpSpy).toHaveBeenCalledWith('/v2/sessions/s1/pending', expect.objectContaining({
      content: { t: 'plain', v: expect.objectContaining({
        content: expect.objectContaining({ text: expect.stringContaining('Send this comment.') }),
        meta: expect.objectContaining({ happier: expect.objectContaining({
          kind: 'review_comments.v1', payload: expect.objectContaining({ comments: [expect.objectContaining({ id: 'included-draft' })] }),
        }) }),
      }) },
    }));
    expect(JSON.stringify(pendingHttpSpy.mock.calls)).not.toContain('Keep this comment for later.');
    expect(outboundMessageAckSpy).not.toHaveBeenCalled();
    const { storage } = await import('@/sync/domains/state/storage');
    await waitForHomeGovernance(() => expect(storage.getState().reviewCommentsDraftsByWorkspaceCacheKey[buildWorkspaceCacheKey({
      serverId: 'server-canonical', machineId: 'machine-1', rootPath: '/tmp',
    })]?.map((draft) => draft.id)).toEqual(['detached-draft']));
  });

	  it('promotes project file link into canonical extra control metadata', async () => {
	    const screen = await renderSessionViewAndSettle();

	    const agentInput = findAgentInput(screen);
	    const linkFileChip = (agentInput.props.extraActionChips ?? []).find((chip: { key: string }) => chip.key === 'project-file-link');

	    expect(linkFileChip).toEqual(expect.objectContaining({
	      key: 'project-file-link',
	      controlId: 'linkedFiles',
	    }));
	    expect(linkFileChip?.collapsedContentPopover).toBeTruthy();
	  });

  it('offers only Lead recovery for a retained recipient while live participant routing data is absent', async () => {
    participantTargetsState.current = [];
    const emptyScreen = await renderSessionViewAndSettle();
    const emptyInput = findAgentInput(emptyScreen);
    // The To chip stays on a session's composer (other sessions, Post update) with no roster at all.
    expect((emptyInput.props.extraActionChips ?? []).map((chip: { key: string }) => chip.key)).toContain('participants-recipient');
    expect((emptyInput.props.extraActionChips ?? []).map((chip: { key: string }) => chip.key)).not.toContain('execution-run-requested-action');
    await act(async () => { emptyScreen.unmount(); });
    recipientStateState.current = {
      recipient: { kind: 'execution_run', runId: 'run-1' },
      setManualRecipient: vi.fn(),
      clearPersistedManualRecipient: vi.fn(),
      executionRunRequestedAction: { v: 1, kind: 'send_now' },
      setExecutionRunRequestedAction: vi.fn(),
    };

    const screen = await renderSessionViewAndSettle();

    const agentInput = findAgentInput(screen);
    const deliveryChip = (agentInput.props.extraActionChips ?? []).find((chip: { key: string }) => chip.key === 'execution-run-requested-action');
    expect(deliveryChip?.collapsedOptionsPopover?.selectedOptionId).toBe('send_now');
    const deliverySection = deliveryChip?.collapsedOptionsPopover?.rootStep?.sections[0];
    expect(deliverySection?.kind).toBe('static');
    expect(deliverySection?.options.map((option: { id: string }) => option.id)).toEqual([
      'enqueue', 'steer_if_active', 'steer_now', 'send_now',
    ]);
    const renderedDelivery = deliveryChip.render({
      chipStyle: () => null,
      showLabel: true,
      iconColor: 'chip-tint',
      textStyle: null,
      countTextStyle: null,
      popoverAnchorRef: React.createRef(),
    });
    if (!React.isValidElement<{ recipient: unknown; requestedAction: unknown }>(renderedDelivery)) {
      throw new Error('Expected the selected Run delivery control');
    }
    expect(renderedDelivery.props.recipient).toEqual({ kind: 'execution_run', runId: 'run-1' });
    expect(renderedDelivery.props.requestedAction).toEqual({ v: 1, kind: 'send_now' });
    const { resolveParticipantRoutingDescriptor } = await import('@/sync/domains/input/participants/resolveParticipantRoutedSend');
    expect(resolveParticipantRoutingDescriptor({
      targets: participantTargetsState.current,
      recipient: ParticipantRecipientV1Schema.parse(renderedDelivery.props.recipient),
    })).toEqual({ type: 'session_message', recipient: { kind: 'execution_run', runId: 'run-1' } });
    const recipientChip = (agentInput.props.extraActionChips ?? []).find((chip: { key: string }) => chip.key === 'participants-recipient');
    const picker = recipientChip?.collapsedContentPopover?.renderContent({ requestClose: () => {}, maxHeight: 400 });
    if (!React.isValidElement<{ participants: { targets: readonly unknown[]; recipient: unknown;
      onRecipientChange: (next: null) => void } | null }>(picker)) throw new Error('Expected the session talk picker');
    // Only the way back (This session) is offered for the retained Run recipient: no live roster rows.
    expect(picker.props.participants?.targets).toEqual([]);
    expect(readCanonicalDraftRecipient()).toEqual({ kind: 'execution_run', runId: 'run-1' });
    await act(async () => { picker.props.participants?.onRecipientChange(null); });
    expect(readCanonicalDraftRecipient()).toBeNull();
  });

  it('surfaces delivery controls when live participant routing data resolves to an execution run', async () => {
    participantTargetsState.current = [
      {
        key: 'run-1',
        displayLabel: 'Run 1',
        recipient: { kind: 'execution_run', runId: 'run-1' },
      },
    ];
    recipientStateState.current = {
      recipient: { kind: 'execution_run', runId: 'run-1' },
      setManualRecipient: vi.fn(),
      clearPersistedManualRecipient: vi.fn(),
      executionRunRequestedAction: { v: 1, kind: 'send_now' },
      setExecutionRunRequestedAction: vi.fn(),
    };

    const screen = await renderSessionViewAndSettle();

    const agentInput = findAgentInput(screen);
    const deliveryChip = (agentInput.props.extraActionChips ?? []).find((chip: {
      key: string;
      controlId?: string;
      collapsedOptionsPopover?: {
        label?: string | null;
        presentation?: 'picker' | 'list';
        rootStep?: { sections: ReadonlyArray<{ kind: 'static' | 'dynamic'; options?: ReadonlyArray<{ id: string }> }> };
        selectedOptionId?: string | null;
        onSelect?: (id: string) => void;
      };
    }) => chip.key === 'execution-run-requested-action');

    expect(deliveryChip).toEqual(expect.objectContaining({
      key: 'execution-run-requested-action',
      controlId: 'delivery',
    }));
    expect(deliveryChip?.collapsedOptionsPopover?.label).toBe('runs.delivery.cardDelivery');
    expect(deliveryChip?.collapsedOptionsPopover?.presentation).toBe('list');
    const deliveryFirstSection = deliveryChip?.collapsedOptionsPopover?.rootStep?.sections?.[0];
    const deliveryOptions = deliveryFirstSection?.kind === 'static'
      ? deliveryFirstSection.options ?? []
      : [];
    expect(deliveryOptions.map((option: { id: string }) => option.id)).toEqual([
      'enqueue',
      'steer_if_active',
      'steer_now',
      'send_now',
    ]);
    expect(deliveryChip?.collapsedOptionsPopover?.selectedOptionId).toBe('send_now');
    expect(typeof deliveryChip?.collapsedOptionsPopover?.onSelect).toBe('function');
  });

  it('passes storage and provider badges to the session header for direct sessions', async () => {
    await renderSessionViewAndSettle();

    expect(chatHeaderPropsSpy).toHaveBeenCalledWith(expect.objectContaining({
      badges: ['sessionsList.storageExternalFilter', 'Codex'],
    }));
  });

  it('consumes pushed external-Agent status without recurring status or transcript refreshes', async () => {
    (storageState.sessions.s1 as any).metadata.externalAgentObservationV1 = {
      v: 1,
      qualifiedLinkIdentity: {
        v: 1,
        agent: {
          pluginId: 'happier.codex',
          localId: 'codex',
        },
        source: {
          kind: 'codex.home',
          contractVersion: 1,
        },
      },
      linkGeneration: 'link-generation-1',
      status: 'working',
      observedAtMs: Date.now(),
      expiresAtMs: Date.now() + 60_000,
    };

    await renderSessionViewAndSettle();

    expect(chatHeaderPropsSpy).toHaveBeenCalledWith(expect.objectContaining({
      isConnected: false,
    }));
    const latestHeaderProps = chatHeaderPropsSpy.mock.calls.at(-1)?.[0];
    const externalStatus = await renderHeaderExternalStatus(latestHeaderProps?.rightElement);
    expect(externalStatus?.props?.testID).toBe('session-header-external-agent-status-working');
    expect(externalStatus?.props?.accessibilityLabel).toBe('status.workingExternally');
    expect(sessionChatFooterPropsSpy.mock.calls.at(-1)?.[0]?.externalControl)
      .toEqual(expect.objectContaining({
        statusKnown: true,
        externalAgentPresentation: {
          state: 'working',
          labelKey: 'status.workingExternally',
          needsAttention: false,
          agentLabel: 'Codex',
          machineLabel: 'happy-host',
        },
      }));
    expect(machineExternalSessionStatusGetSpy).toHaveBeenCalledTimes(1);
    expect(transcriptPageReply).not.toHaveBeenCalled();

    await act(async () => {
      await sleep(75);
    });
    await flushHookEffects({ cycles: 1, turns: 2 });

    expect(machineExternalSessionStatusGetSpy).toHaveBeenCalledTimes(1);
    expect(transcriptPageReply).not.toHaveBeenCalled();
  });

  it('locally expires pushed external-Agent footer status without another status RPC', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    (storageState.sessions.s1 as any).metadata.externalAgentObservationV1 = {
      v: 1,
      qualifiedLinkIdentity: {
        v: 1,
        agent: {
          pluginId: 'happier.codex',
          localId: 'codex',
        },
        source: {
          kind: 'codex.home',
          contractVersion: 1,
        },
      },
      linkGeneration: 'link-generation-1',
      status: 'waiting',
      observedAtMs: 1_000,
      expiresAtMs: 1_500,
    };

    await renderSessionViewAndSettle();

    expect(sessionChatFooterPropsSpy.mock.calls.at(-1)?.[0]?.externalControl)
      .toEqual(expect.objectContaining({
        externalAgentPresentation: expect.objectContaining({
          state: 'waiting',
          labelKey: 'status.needsInputExternally',
        }),
      }));
    expect(machineExternalSessionStatusGetSpy).toHaveBeenCalledTimes(1);

    await flushHookEffects({ advanceTimersMs: 500, cycles: 1, turns: 2 });

    expect(sessionChatFooterPropsSpy.mock.calls.at(-1)?.[0]?.externalControl)
      .toEqual(expect.objectContaining({
        externalAgentPresentation: expect.objectContaining({
          state: 'unknown',
          labelKey: 'status.externalStatusUnknown',
        }),
      }));
    expect(machineExternalSessionStatusGetSpy).toHaveBeenCalledTimes(1);
  });

  it('does not present managed-runtime status for malformed external-link metadata', async () => {
    (storageState.sessions.s1 as any).metadata.externalSessionV1 = { v: 1 };
    (storageState.sessions.s1 as any).metadata.externalAgentObservationV1 = {
      v: 1,
      qualifiedLinkIdentity: {
        v: 1,
        agent: { pluginId: 'happier.codex', localId: 'codex' },
        source: { kind: 'codex.home', contractVersion: 1 },
      },
      linkGeneration: 'link-generation-1',
      status: 'working',
      observedAtMs: Date.now(),
      expiresAtMs: Date.now() + 60_000,
    };

    await renderSessionViewAndSettle();

    const latestHeaderProps = chatHeaderPropsSpy.mock.calls.at(-1)?.[0];
    const externalStatus = await renderHeaderExternalStatus(latestHeaderProps?.rightElement);
    expect(externalStatus).toBeUndefined();
  });

  it('shows no external-Agent chip once a pushed observation expires', async () => {
    (storageState.sessions.s1 as any).metadata.externalAgentObservationV1 = {
      v: 1,
      qualifiedLinkIdentity: {
        v: 1,
        agent: {
          pluginId: 'happier.codex',
          localId: 'codex',
        },
        source: {
          kind: 'codex.home',
          contractVersion: 1,
        },
      },
      linkGeneration: 'link-generation-1',
      status: 'working',
      observedAtMs: Date.now() - 10_000,
      expiresAtMs: Date.now() - 1,
    };

    await renderSessionViewAndSettle();

    const latestHeaderProps = chatHeaderPropsSpy.mock.calls.at(-1)?.[0];
    // An expired observation is no current evidence: the header shows no chip rather than an "unknown" one.
    const externalStatus = await renderHeaderExternalStatus(latestHeaderProps?.rightElement);
    expect(externalStatus).toBeUndefined();
    expect(machineExternalSessionStatusGetSpy).toHaveBeenCalledTimes(1);
  });

  it('offers a Session of ours its own folder when its conversation had moved to the computer', async () => {
    const metadata = storageState.sessions.s1!.metadata! as Record<string, any>;
    storageState.sessions.s1 = { ...storageState.sessions.s1!, metadata: {
      ...metadata,
      path: '/local/project',
      homeDir: '/local/home',
      codexSessionId: 'vendor-session-1',
      // Only a run of ours records where the Agent keeps the conversation.
      runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: {}, nativeExternalTranscriptSource: {
        machineId: 'machine-1', remoteSessionId: 'vendor-session-1', source: metadata.externalSessionV1.source,
      } },
    } } as any;
    showExternalSessionTakeoverDialogSpy.mockResolvedValueOnce({ action: null });
    const screen = await renderSessionView();
    const agentInput = findAgentInput(screen);
    await act(async () => { agentInput.props.onChangeText('continue this session'); });
    await act(async () => { await agentInput.props.onSend(); });
    await settleExternalSessionView();

    expect(showExternalSessionTakeoverDialogSpy).toHaveBeenCalledWith(expect.objectContaining({
      target: expect.objectContaining({ machineHomeDir: '/local/home', initialDirectory: '/local/project' }),
    }));
  });

  it.each([
    { where: 'its own folder on its own computer', machineId: 'machine-1', suggested: '/repo/project' },
    { where: 'the home folder on another computer', machineId: 'machine-2', suggested: '/home/machine' },
    { where: 'the home folder when nobody knows the computer', machineId: undefined, suggested: '/home/machine' },
  ])('suggests a conversation linked in 0.2 $where', async ({ machineId, suggested }) => {
    const session = storageState.sessions.s1;
    if (!session?.metadata) throw new Error('Expected session metadata');
    // Released 0.2 links record the folder, never the home folder.
    const { homeDir: _homeDir, ...metadata } = session.metadata;
    storageState.sessions.s1 = { ...session, metadata: { ...metadata, path: '/repo/project', machineId } };
    storageState.machines['machine-1'] = createMachineFixture({
      id: 'machine-1', metadata: { ...createMachineFixture().metadata!, homeDir: '/home/machine' },
    });
    showExternalSessionTakeoverDialogSpy.mockResolvedValueOnce({ action: null });
    await renderSessionView();
    await act(async () => { await sessionChatFooterPropsSpy.mock.calls.at(-1)?.[0]?.externalControl?.onRequestTakeoverPreflight?.(); });

    expect(showExternalSessionTakeoverDialogSpy).toHaveBeenCalledWith(expect.objectContaining({
      target: expect.objectContaining({ machineId: 'machine-1', machineHomeDir: '/home/machine', initialDirectory: suggested }),
    }));
  });

  it('starts takeover on the selected fixed-machine path, never the remote source path', async () => {
    const remoteProviderDirectory = '/remote/provider/workspace';
    const localMachineHomeDirectory = '/local/linked-machine-home';
    const selectedLocalDirectory = '/local/selected/workspace';
    showExternalSessionTakeoverDialogSpy.mockResolvedValueOnce({
      action: 'direct',
      targetDirectory: selectedLocalDirectory,
    });
    storageState.sessions.s1.pendingVersion = 2;
    storageState.sessions.s1.metadata.version = MINIMUM_CLI_PENDING_QUEUE_V2_VERSION;
    storageState.sessions.s1.metadata.path = remoteProviderDirectory;
    storageState.sessions.s1.metadata.machineId = 'machine-remote';
    storageState.machines['machine-1'] = createMachineFixture({
      metadata: { ...createMachineFixture().metadata!, homeDir: localMachineHomeDirectory },
    });
    (storageState.sessions.s1 as any).metadata.externalSessionV1 = {
      ...(storageState.sessions.s1 as any).metadata.externalSessionV1,
      linkedAtMs: 1_000,
      qualifiedIdentity: {
        v: 1,
        agent: { pluginId: 'happier.codex', localId: 'codex' },
        source: { kind: 'codexHome', contractVersion: 1 },
      },
    };
    pendingHttpSpy.mockImplementationOnce(async (_path, input) => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected Pending enqueue body');
      const body = input as Readonly<Record<string, unknown>>;
      return Response.json({ requestedAction: body.requestedAction, pending: { localId: body.localId } });
    });
    const screen = await renderSessionView();
    expect(machineExternalSessionStatusGetSpy).toHaveBeenCalledTimes(1);

    const agentInput = findAgentInput(screen);
    await act(async () => { agentInput.props.onChangeText('continue this session'); });

    let sending: Promise<unknown> | undefined;
    await act(async () => { sending = agentInput.props.onSend(); });
    await vi.waitFor(() => expect(machineExternalSessionTakeoverSpy).toHaveBeenCalledTimes(1));

    expect(machineExternalSessionStatusGetSpy).toHaveBeenCalled();
    expect(showExternalSessionTakeoverDialogSpy).toHaveBeenCalledWith(expect.objectContaining({
      canTakeOverDirect: true,
      canTakeOverPersist: true,
      target: {
        machineId: 'machine-1',
        machineHomeDir: localMachineHomeDirectory,
        initialDirectory: localMachineHomeDirectory,
        serverId: 'server-canonical',
      },
    }));
    expect(machineExternalSessionTakeoverSpy).toHaveBeenCalledWith({
      request: {
        v: 1,
        idempotencyKey: expect.any(String),
        sessionId: 's1',
        source: {
          machineId: 'machine-1',
          remoteSessionId: 'vendor-session-1',
          qualifiedIdentity: {
            v: 1,
            agent: { pluginId: 'happier.codex', localId: 'codex' },
            source: { kind: 'codexHome', contractVersion: 1 },
          },
          linkGeneration: '1000',
        },
        plan: 'takeover',
        targetStorageMode: 'external-linked',
        targetDirectory: selectedLocalDirectory,
        targetRuntimeMode: 'terminal',
      },
    });
    expect(outboundMessageAckSpy).not.toHaveBeenCalled();
    expect(pendingHttpSpy).not.toHaveBeenCalled();

    await act(async () => { publishTakeoverResult('takeover_external_linked', 'completed'); });
    await act(async () => { await sending; });
    await waitForHomeGovernance(() => expect(pendingHttpSpy).toHaveBeenCalledExactlyOnceWith(
      '/v2/sessions/s1/pending',
      expect.objectContaining({
        content: { t: 'plain', v: expect.objectContaining({
          content: expect.objectContaining({ text: 'continue this session' }),
        }) },
      }),
    ));
    expect(outboundMessageAckSpy).not.toHaveBeenCalled();
    expect(readComposerText(findAgentInput(screen))).toBe('');
  });

  it('keeps the composer draft and emits no input when fresh external status is unavailable', async () => {
    machineExternalSessionStatusGetSpy.mockRejectedValue(new Error('Failed to fetch'));
    const screen = await renderSessionView();

    const agentInput = findAgentInput(screen);
    await act(async () => {
      agentInput.props.onChangeText('draft survives unavailable status');
    });

    await act(async () => {
      await agentInput.props.onSend();
    });
    await settleExternalSessionView();

    expect(machineExternalSessionStatusGetSpy).toHaveBeenCalledTimes(2);
    expect(showExternalSessionTakeoverDialogSpy).not.toHaveBeenCalled();
    expect(machineExternalSessionTakeoverSpy).not.toHaveBeenCalled();
    expect(machineExternalSessionTakeoverPersistSpy).not.toHaveBeenCalled();
    expect(outboundMessageAckSpy).not.toHaveBeenCalled();
    expect(readComposerText(findAgentInput(screen))).toBe('draft survives unavailable status');
    expect(modalAlertSpy).toHaveBeenCalledWith(
      'common.error',
      'chatFooter.externalSessionStatusUnavailable',
    );
  });

  it('does not submit a late send after SessionView unmounts during external-status admission', async () => {
    const statusRead = createDeferred<unknown>();
    machineExternalSessionStatusGetSpy.mockReturnValueOnce(statusRead.promise);
    const screen = await renderSessionView();

    const agentInput = findAgentInput(screen);
    await act(async () => {
      agentInput.props.onChangeText('do not send after unmount');
      agentInput.props.onSend();
      await Promise.resolve();
    });

    expect(machineExternalSessionStatusGetSpy).toHaveBeenCalledTimes(1);
    await act(async () => {
      await screen.unmount();
    });

    await act(async () => {
      statusRead.resolve({
        ok: true,
        machineOnline: true,
        runnerActive: true,
        activity: 'running',
        canTakeOverDirect: false,
        canTakeOverPersist: false,
        canForceStop: false,
      });
      await Promise.resolve();
    });
    await settleExternalSessionView();

    expect(showExternalSessionTakeoverDialogSpy).not.toHaveBeenCalled();
    expect(machineExternalSessionTakeoverSpy).not.toHaveBeenCalled();
    expect(machineExternalSessionTakeoverPersistSpy).not.toHaveBeenCalled();
    expect(sendVoiceSessionComposerTextSpy).not.toHaveBeenCalled();
    expect(outboundMessageAckSpy).not.toHaveBeenCalled();
    expect(modalAlertSpy).not.toHaveBeenCalled();
  });

  it('admits one pending execution action at a time and releases admission for retry', async () => {
    featureEnabledState['execution.runs'] = true;
    sessionExecutionRunsSupportedState.current = true;
    const actionExecution = createDeferred<ReturnType<typeof ExecutionRunStartResponseSchema.parse>>();
    executionRunStartReply.mockImplementationOnce(() => actionExecution.promise);
    const screen = await renderSessionView();
    const agentInput = findAgentInput(screen);
    // Planning exercises the shared execution admission contract without the
    // separate daemon-owned Review engine inventory prerequisite.
    const sendOptions = { inputTextOverride: '/h.plan plan changes for this external session' };

    await act(async () => {
      agentInput.props.onSend(sendOptions);
      agentInput.props.onSend(sendOptions);
      await Promise.resolve();
    });

    try {
      await vi.waitFor(() => expect(executionRunStartReply, JSON.stringify(modalAlertSpy.mock.calls)).toHaveBeenCalledTimes(1));
      expect(executionRunStartReply).toHaveBeenCalledWith(expect.objectContaining({ intent: 'plan' }));
    } finally {
      await act(async () => {
        actionExecution.resolve(ExecutionRunStartResponseSchema.parse({ runId: 'run-1', callId: 'call-1', sidechainId: 'sidechain-1' }));
        await actionExecution.promise;
      });
    }
    await settleExternalSessionView();

    await act(async () => {
      agentInput.props.onSend(sendOptions);
      await Promise.resolve();
    });

    await vi.waitFor(() => expect(executionRunStartReply, JSON.stringify(modalAlertSpy.mock.calls)).toHaveBeenCalledTimes(2));
  });

  it('keeps execution-run dispatch behind external takeover admission', async () => {
    recipientStateState.current = {
      recipient: { kind: 'execution_run', runId: 'run-1' },
      setManualRecipient: vi.fn(),
      clearPersistedManualRecipient: vi.fn(),
      executionRunRequestedAction: { v: 1, kind: 'send_now' },
      setExecutionRunRequestedAction: vi.fn(),
    };
    const screen = await renderSessionView();

    let agentInput = findAgentInput(screen);
    await act(async () => {
      agentInput.props.onChangeText('keep this execution draft');
    });

    await act(async () => {
      await agentInput.props.onSend();
    });
    await settleExternalSessionView();

    expect(machineExternalSessionStatusGetSpy).toHaveBeenCalledTimes(2);
    expect(showExternalSessionTakeoverDialogSpy).toHaveBeenCalledWith(expect.objectContaining({
      canTakeOverDirect: true,
      canTakeOverPersist: true,
      target: expect.objectContaining({
        machineId: 'machine-1',
        machineHomeDir: '/tmp',
        initialDirectory: '/tmp',
      }),
    }));
    expect(outboundMessageAckSpy).not.toHaveBeenCalled();
    agentInput = findAgentInput(screen);
    expect(readComposerText(agentInput)).toBe('keep this execution draft');
  });

  it('disables external Send and continues with only an unsent draft when takeover is unavailable', async () => {
    const { Modal } = await import('@/modal');
    const show = vi.mocked(Modal.show);
    show.mockClear();
    settingByKeyState.current.sessionReplayEnabled = true;
    const session = storageState.sessions.s1;
    session.currentStorageState = 'snapshot_complete';
    session.publishedThroughServerSeq = 1;
    session.materializedThroughSourceAt = Date.now();
    session.transcriptShareable = true;
    daemonMergedProjectionState.current = {
      phase: 'ready',
      inputs: { pluginProjectionById: {}, pluginProjectionV2: externalSessionAgentProjection('codex', 'codexHome') },
    };
    machineExternalSessionStatusGetSpy.mockResolvedValue({
      ok: true,
      machineOnline: true,
      runnerActive: false,
      activity: 'idle',
      canTakeOverDirect: false,
      canTakeOverPersist: false,
      canForceStop: false,
    });
    const screen = await renderSessionView();
    // The mounted footer reads the external status itself.
    await settleExternalSessionView();

    const continueAction = sessionChatFooterPropsSpy.mock.calls.at(-1)?.[0]?.externalControl?.continueInNewSession;
    expect(continueAction).toMatchObject({ requestEnabled: true });
    const input = findAgentInput(screen);
    const reason = 'externalSessions.operationContinueInNewSessionToSend';
    const draft = 'Keep this draft for my next Session';
    await act(async () => input.props.onChangeText(draft));
    const typedInput = findAgentInput(screen);
    expect.soft(typedInput.props.isSendDisabled).toBe(true);
    expect.soft(typedInput.props.submitAccessibilityLabel).toBe(reason);
    expect.soft(typedInput.props.placeholder).toBe(reason);
    // The alternate composer command uses this same send owner even when the button is disabled.
    await act(async () => findAgentInput(screen).props.onSend());
    expect.soft(readComposerText(findAgentInput(screen))).toBe(draft);
    expect.soft(showExternalSessionTakeoverDialogSpy).not.toHaveBeenCalled();
    expect.soft(outboundMessageAckSpy).not.toHaveBeenCalled();
    expect.soft(pendingHttpSpy).not.toHaveBeenCalled();

    await act(async () => { await continueAction.onRequest(); });
    const forkModal = show.mock.calls.map(([config]) => config).find(config => 'chrome' in config
      && config.chrome?.testID === 'session-fork-strategy-modal');
    expect(forkModal && 'props' in forkModal ? forkModal.props : null).toMatchObject({
      request: { parentSessionId: 's1', restoredDraftText: draft },
    });
    expect(outboundMessageAckSpy).not.toHaveBeenCalled();
    expect(pendingHttpSpy).not.toHaveBeenCalled();
  });

  it('keeps the composer text when direct takeover is cancelled from the send prompt', async () => {
    showExternalSessionTakeoverDialogSpy.mockResolvedValueOnce({ action: null });
    useCanonicalDraftScope();
    writeCanonicalSessionDraft({
      recipient: { kind: 'execution_run', runId: 'run-1' },
      executionRunRequestedAction: { v: 1, kind: 'send_now' },
    });
    const screen = await renderSessionView();

    let agentInput = findAgentInput(screen);
    await act(async () => {
      agentInput.props.onChangeText('draft stays here');
      agentInput.props.onStructuredInputMentionsChange?.([{
        kind: 'skill',
        tokenText: 'draft',
        start: 0,
        end: 5,
        name: 'draft',
      }]);
    });

    await act(async () => {
      await agentInput.props.onSend();
    });

    expect(machineExternalSessionTakeoverSpy).not.toHaveBeenCalled();
    expect(machineExternalSessionTakeoverPersistSpy).not.toHaveBeenCalled();
    expect(outboundMessageAckSpy).not.toHaveBeenCalled();

    agentInput = findAgentInput(screen);
    expect(readComposerText(agentInput)).toBe('draft stays here');
    expect(readCanonicalDraftRecipient()).toEqual({ kind: 'execution_run', runId: 'run-1' });
    expect(readCanonicalDraftRequestedAction()).toEqual({ v: 1, kind: 'send_now' });
    expect(readCanonicalDraftMentions()).toEqual([{
      kind: 'skill',
      tokenText: 'draft',
      start: 0,
      end: 5,
      name: 'draft',
    }]);

  });

  it('sends nothing while the takeover question is open, and brings the message back when it is dismissed', async () => {
    const question = createDeferred<{ action: null }>();
    showExternalSessionTakeoverDialogSpy.mockImplementationOnce(() => question.promise);
    const screen = await renderSessionView();

    let agentInput = findAgentInput(screen);
    await act(async () => {
      agentInput.props.onChangeText('keep this until I decide');
    });

    let sending: unknown;
    await act(async () => { sending = agentInput.props.onSend(); });
    await vi.waitFor(() => expect(showExternalSessionTakeoverDialogSpy).toHaveBeenCalledTimes(1));
    expect(outboundMessageAckSpy).not.toHaveBeenCalled();
    expect(pendingHttpSpy).not.toHaveBeenCalled();

    await act(async () => { question.resolve({ action: null }); await sending; });
    agentInput = findAgentInput(screen);
    expect(readComposerText(agentInput)).toBe('keep this until I decide');
    expect(outboundMessageAckSpy).not.toHaveBeenCalled();
    expect(pendingHttpSpy).not.toHaveBeenCalled();
  });

  it.each(['refused', 'failed', 'cancelled', 'abandoned'] as const)(
    'uses canonical public intent and restores the draft when persisted takeover is %s',
    async outcome => {
      showExternalSessionTakeoverDialogSpy.mockResolvedValueOnce({
        action: 'persisted',
        targetDirectory: '/tmp',
      });
      machineExternalSessionStatusGetSpy.mockResolvedValue({
        ok: true,
        machineOnline: true,
        runnerActive: false,
        activity: 'running',
        canTakeOverDirect: true,
        canTakeOverPersist: true,
        canForceStop: true,
        trustedPid: 123,
      });
      (storageState.sessions.s1 as any).metadata.externalSessionV1 = {
        ...(storageState.sessions.s1 as any).metadata.externalSessionV1,
        linkedAtMs: 1_000,
        qualifiedIdentity: {
          v: 1,
          agent: { pluginId: 'happier.codex', localId: 'codex' },
          source: { kind: 'codexHome', contractVersion: 1 },
        },
      };
      if (outcome === 'refused') {
        machineExternalSessionTakeoverPersistSpy.mockResolvedValueOnce(
          ExternalSessionOperationActionResponseV1Schema.parse({
            ok: false, error: { code: 'not_allowed', message: 'Takeover not allowed' },
          }),
        );
      }
      useCanonicalDraftScope();
      const recipient = { kind: 'execution_run', runId: 'run-1' } as const;
      const requestedAction = { v: 1, kind: 'send_now' } as const;
      const mentions = [{ kind: 'skill', tokenText: 'persist', start: 0, end: 7, name: 'persist' }] as const;
      writeCanonicalSessionDraft({ recipient, executionRunRequestedAction: requestedAction });
      let screen = await renderSessionView();

      const agentInput = findAgentInput(screen);
      await act(async () => {
        agentInput.props.onChangeText('persist this');
        agentInput.props.onStructuredInputMentionsChange?.([...mentions]);
      });

      let sending: Promise<unknown> | undefined;
      await act(async () => { sending = agentInput.props.onSend(); });
      await vi.waitFor(() => expect(machineExternalSessionTakeoverPersistSpy).toHaveBeenCalledTimes(1));

      expect(machineExternalSessionTakeoverPersistSpy).toHaveBeenCalledWith({
        request: {
          v: 1,
          idempotencyKey: expect.any(String),
          sessionId: 's1',
          source: {
            machineId: 'machine-1',
            remoteSessionId: 'vendor-session-1',
            qualifiedIdentity: {
              v: 1,
              agent: { pluginId: 'happier.codex', localId: 'codex' },
              source: { kind: 'codexHome', contractVersion: 1 },
            },
            linkGeneration: '1000',
          },
          plan: 'takeover',
          targetStorageMode: 'persisted',
          targetDirectory: '/tmp',
          targetRuntimeMode: 'terminal',
        },
      });
      if (outcome === 'failed' || outcome === 'cancelled') {
        await act(async () => { publishTakeoverResult('takeover_persisted', outcome); });
      } else if (outcome === 'abandoned') {
        await act(async () => { await screen.unmount(); });
        await act(async () => { await sending; });
        screen = await renderSessionView();
        await act(async () => { publishTakeoverResult('takeover_persisted', 'completed'); });
      }
      await act(async () => { await sending; });
      await waitForHomeGovernance(() => {
        expect(readComposerText(findAgentInput(screen))).toBe('persist this');
        expect(readCanonicalDraftMentions()).toEqual(mentions);
        expect(readCanonicalDraftRecipient()).toEqual(recipient);
        expect(readCanonicalDraftRequestedAction()).toEqual(requestedAction);
      });
      expect(outboundMessageAckSpy).not.toHaveBeenCalled();
      expect(pendingHttpSpy).not.toHaveBeenCalled();
    },
  );

  it('keeps an external-linked Voice composer draft while takeover admission is declined', async () => {
    sendVoiceSessionComposerTextSpy.mockResolvedValueOnce({ ok: true });
    resolveVoiceSessionComposerRoutingSpy.mockReturnValue({
      kind: 'adapter_text',
      binding: {
        adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
        controlSessionId: 'voice-global',
        conversationSessionId: 's1',
        transcriptMode: 'synthetic',
        targetSessionId: null,
        updatedAt: 1,
      },
    });
    const screen = await renderSessionView();

    let agentInput = findAgentInput(screen);
    await act(async () => {
      agentInput.props.onChangeText('keep this Voice draft');
    });

    await act(async () => {
      await agentInput.props.onSend();
    });
    await settleExternalSessionView();

    expect(machineExternalSessionStatusGetSpy).toHaveBeenCalledTimes(2);
    expect(showExternalSessionTakeoverDialogSpy).toHaveBeenCalledWith(expect.objectContaining({
      canTakeOverDirect: true,
      canTakeOverPersist: true,
      target: expect.objectContaining({
        machineId: 'machine-1',
        machineHomeDir: '/tmp',
        initialDirectory: '/tmp',
      }),
    }));
    expect(sendVoiceSessionComposerTextSpy).not.toHaveBeenCalled();
    expect(outboundMessageAckSpy).not.toHaveBeenCalled();
    agentInput = findAgentInput(screen);
    expect(readComposerText(agentInput)).toBe('keep this Voice draft');
  });

  it('routes hidden Voice conversation sends after external runner admission is verified', async () => {
    const metadata = storageState.sessions.s1.metadata;
    metadata.externalSessionV1 = {
      ...metadata.externalSessionV1,
      linkedAtMs: 1_000,
      qualifiedIdentity: {
        v: 1,
        agent: { pluginId: 'happier.codex', localId: 'codex' },
        source: { kind: 'codexHome', contractVersion: 1 },
      },
    };
    showExternalSessionTakeoverDialogSpy.mockResolvedValueOnce({ action: 'direct', targetDirectory: '/tmp' });
    sendVoiceSessionComposerTextSpy.mockResolvedValueOnce({ ok: true });
    resolveVoiceSessionComposerRoutingSpy.mockReturnValue({
      kind: 'adapter_text',
      binding: {
        adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
        controlSessionId: 'voice-global',
        conversationSessionId: 's1',
        transcriptMode: 'synthetic',
        targetSessionId: null,
        updatedAt: 1,
      },
    });
    const screen = await renderSessionView();

    const agentInput = findAgentInput(screen);
    await act(async () => {
      agentInput.props.onChangeText('continue the voice conversation');
    });

    let sending: Promise<unknown> | undefined;
    await act(async () => { sending = agentInput.props.onSend(); });
    await vi.waitFor(() => expect(machineExternalSessionTakeoverSpy).toHaveBeenCalledTimes(1));
    expect(showExternalSessionTakeoverDialogSpy).toHaveBeenCalledTimes(1);
    expect(sendVoiceSessionComposerTextSpy).not.toHaveBeenCalled();
    expect(outboundMessageAckSpy).not.toHaveBeenCalled();
    showExternalSessionTakeoverDialogSpy.mockClear();

    await act(async () => { publishTakeoverResult('takeover_external_linked', 'completed'); });
    await act(async () => { await sending; });

    expect(sendVoiceSessionComposerTextSpy).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        conversationSessionId: 's1',
        text: 'continue the voice conversation',
      }),
    );
    expect(showExternalSessionTakeoverDialogSpy).not.toHaveBeenCalled();
    expect(outboundMessageAckSpy).not.toHaveBeenCalled();

  });

  it('routes hidden Voice conversation sends without external admission', async () => {
    const session = (await import('@/sync/domains/state/storage')).storage.getState().sessions.s1 as any;
    const metadata = { ...session.metadata };
    delete metadata.externalSessionV1;
    session.metadata = metadata;
    sendVoiceSessionComposerTextSpy.mockImplementationOnce(() => new Promise(() => {}) as any);
    resolveVoiceSessionComposerRoutingSpy.mockReturnValue({
      kind: 'adapter_text',
      binding: {
        adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
        controlSessionId: 'voice-global',
        conversationSessionId: 's1',
        transcriptMode: 'synthetic',
        targetSessionId: null,
        updatedAt: 1,
      },
    });
    const screen = await renderSessionView();

    const agentInput = findAgentInput(screen);
    await act(async () => {
      agentInput.props.onChangeText('ordinary voice conversation');
    });

    await act(async () => {
      await agentInput.props.onSend();
    });

    expect(machineExternalSessionStatusGetSpy).not.toHaveBeenCalled();
    expect(sendVoiceSessionComposerTextSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationSessionId: 's1',
        text: 'ordinary voice conversation',
      }),
    );
    expect(showExternalSessionTakeoverDialogSpy).not.toHaveBeenCalled();
    expect(outboundMessageAckSpy).not.toHaveBeenCalled();
  });

  it('shows the adapter send error when a hidden voice conversation send fails', async () => {
    storageState.sessions.s1.metadata.startedBy = 'terminal';
    sendVoiceSessionComposerTextSpy.mockResolvedValueOnce({
      ok: false,
      reason: 'send_failed',
      message: 'voice_send_failed',
    });
    resolveVoiceSessionComposerRoutingSpy.mockReturnValue({
      kind: 'adapter_text',
      binding: {
        adapterId: 'local_conversation',
        controlSessionId: 'voice-global',
        conversationSessionId: 's1',
        transcriptMode: 'native_session',
        targetSessionId: 'target-s1',
        updatedAt: 1,
      },
    });
    const screen = await renderSessionView();

    const agentInput = findAgentInput(screen);
    await act(async () => {
      agentInput.props.onChangeText('continue the voice conversation');
    });

    await act(async () => {
      await agentInput.props.onSend();
    });

    expect(screen.findByTestId('session-voice-send-refusal')).not.toBeNull();
    expect(screen.getTextContent()).toContain('voicePresence.typedNotSent');
    expect(screen.getTextContent()).not.toContain('voice_send_failed');
    expect(modalAlertSpy).not.toHaveBeenCalled();
    expect(outboundMessageAckSpy).not.toHaveBeenCalled();

    await act(async () => {
      await screen.unmount();
    });
  });

  it('suppresses local and remote control footers for hidden voice conversation sessions', async () => {
    featureEnabledState.voice = true;
    settingsState.current = {
      voice: {
        providerId: 'local_conversation',
      },
    };
    settingByKeyState.current = {
      voice: {
        providerId: 'local_conversation',
      },
    };
    const session = (await import('@/sync/domains/state/storage')).storage.getState().sessions.s1 as any;
    session.metadata = {
      ...session.metadata,
      ...buildSystemSessionMetadataV1({ key: 'voice_conversation', hidden: true }),
    };
    session.agentState = {
      ...session.agentState,
      controlledByUser: true,
    };

    const screen = await renderSessionView();

    expect(chatListPropsSpy).toHaveBeenCalled();
    const lastChatListProps = chatListPropsSpy.mock.calls.at(-1)?.[0];
    expect(sessionChatFooterPropsSpy.mock.calls.at(-1)?.[0]?.externalControl ?? null).toBeNull();
    expect(lastChatListProps?.onRequestSwitchToRemote).toBeUndefined();
    expect(voiceSurfacePropsSpy).not.toHaveBeenCalled();

    await act(async () => {
      await screen.unmount();
    });
  });

  it('suppresses the voice surface for retired hidden voice conversation sessions', async () => {
    featureEnabledState.voice = true;
    settingsState.current = {
      voice: {
        providerId: 'local_conversation',
      },
    };
    settingByKeyState.current = {
      voice: {
        providerId: 'local_conversation',
      },
    };
    const session = (await import('@/sync/domains/state/storage')).storage.getState().sessions.s1 as any;
    session.metadata = {
      ...session.metadata,
      ...buildSystemSessionMetadataV1({ key: 'voice_conversation_retired', hidden: true }),
    };

    const screen = await renderSessionView();

    expect(voiceSurfacePropsSpy).not.toHaveBeenCalled();

    await act(async () => {
      await screen.unmount();
    });
  });
});
