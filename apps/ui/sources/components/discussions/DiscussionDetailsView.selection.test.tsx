import * as React from 'react';
import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { Modal } from '@/modal';
import {
  SessionMessageAccountActorV1Schema,
  type SessionMessageAccountActorV1,
} from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { createDiscussionMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import { captureDocPassageV1 } from '@happier-dev/protocol/artifacts/artifactPassageV1';
import type { DocPassageRefV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationV1';
import { DocEditDecisionResultV1Schema } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { DiscussionMessageContentV1Schema } from '@happier-dev/protocol/discussions/content';
import { DiscussionParticipantsListResponseV1Schema } from '@happier-dev/protocol/discussions/participants';
import { UserProfileSchema } from '@happier-dev/protocol/social/friends';
import type { DiscussionRepositoryMutationOutcome } from '@/sync/ops/discussions/discussionRepository';
import type {
  DiscussionAnchorV1,
  DiscussionReplyTargetV1,
} from '@happier-dev/protocol/discussions/replyTargets';
import type { DiscussionMessageContentV1 } from '@happier-dev/protocol/discussions/content';
import {
  prepareDiscussionContentForPassage,
  prepareDiscussionContentForRecipients,
} from './discussionComposerDocument';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-triage/manifest';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability/v1';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarationProjection';
import { AppShellPluginUiProjectionValueProvider } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { normalizePluginInstalledUiDeclarations } from '@/sync/domains/plugins/ui/projection';
import type { SessionDiscussionDraftMutationAttempt } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { SessionDraftMutateRequestV2Schema, SessionDraftMutateResponseV2Schema, type SessionDraftRecordV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';

import {
  createSessionFixture,
  createRootLayoutFeaturesResponse,
  installBrowserClipboardBoundary,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createExistingSessionComposerDocumentOwner } from '@/components/sessions/composer/existingSessionComposerDocumentOwner';
import { registerSessionComposerPresentationTarget } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { getSessionDraftSnapshot, readSessionDiscussionSelectionSourceFromDraft, writeExistingSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { projectComposerDocumentSnapshot } from '@/components/sessions/composer/composerSnapshotProjection';
import {
  createArtifactStoreBoundary,
  createPlainArtifactHttpFixture,
} from '@/dev/testkit/harness/artifactStoreBoundary';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { getStorage } from '@/sync/domains/state/storageStore';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { resolveCompactAppDestinations } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { createWorkspaceNavigationAdapter } from '@/components/appShell/workspace/workspaceNavigationAdapter';
import {
  createWorkspaceState,
  reduceWorkspaceState,
} from '@/components/appShell/workspace/workspaceState';

const pane = vi.hoisted(() => ({
  openDetailsTab: vi.fn(),
  closeDetails: vi.fn(),
  closeDetailsTab: vi.fn(),
}));
const clipboard = vi.hoisted(() =>
  vi.fn<(value: string) => Promise<boolean>>(async () => true),
);
const focusComposer = vi.hoisted(() => vi.fn(() => true));
const routerPush = vi.hoisted(() => vi.fn());
const routerReplace = vi.hoisted(() => vi.fn());
const deviceType = vi.hoisted(() => ({
  current: 'tablet' as 'tablet' | 'phone',
}));
const repositoryRetry = vi.hoisted(() => vi.fn());
const repositoryAdoptPendingIntent = vi.hoisted(() => vi.fn());
const repositoryRefreshDiscussion = vi.hoisted(() => vi.fn());
const repositoryCreate = vi.hoisted(() =>
  vi.fn(async () => ({ kind: 'failed', errorCode: 'test-stop' })),
);
const repositoryPost = vi.hoisted(() =>
  vi.fn(async () => ({ kind: 'failed', errorCode: 'test-stop' })),
);
const repositoryReply = vi.hoisted(() =>
  vi.fn(async (): Promise<{ kind: string; errorCode?: string }> => ({ kind: 'failed', errorCode: 'discussion_read_denied' })),
);
const repositoryDismiss = vi.hoisted(() => vi.fn(() => true));
const repositoryInviteMissing = vi.hoisted(() => vi.fn(async () => ({ kind: 'succeeded' })));
const launchability = vi.hoisted(() => ({ current: true }));
const shellSession = vi.hoisted(() => ({
  current: null as null | ReturnType<typeof createSessionFixture>,
}));
const repositoryRename = vi.hoisted(() =>
  vi.fn<() => Promise<DiscussionRepositoryMutationOutcome<unknown>>>(
    async () => ({ kind: 'succeeded', value: {} }),
  ),
);
const repositoryArchive = vi.hoisted(() =>
  vi.fn(async () => ({ kind: 'succeeded', value: {} })),
);
const repositoryRestore = vi.hoisted(() =>
  vi.fn(async () => ({ kind: 'succeeded', value: {} })),
);
const dropdownProps = vi.hoisted(() => ({
  current: null as null | Record<string, unknown>,
  /** Every mounted menu by its testID (a message's ⋯) or, untitled, by its item ids (the selection bar's ⋯). */
  byKey: new Map<string, Record<string, unknown>>(),
}));
const composerProps = vi.hoisted(() => ({
  current: null as null | Record<string, unknown>,
}));
const repositoryOptions = vi.hoisted(() => ({
  current: null as null | Record<string, unknown>,
}));
const readParticipants = vi.hoisted(() => vi.fn());
const transcriptProps = vi.hoisted(() => ({
  current: null as null | Record<string, unknown>,
}));
const repositoryLoadOlder = vi.hoisted(() => vi.fn());
const observeVisibleMessageSeqs = vi.hoisted(() => vi.fn());
const updateVisibleReadEligibility = vi.hoisted(() => vi.fn());
const draftState = vi.hoisted(() => ({
  title: '',
  text: '',
  mentions: [] as readonly unknown[],
  passage: null as DocPassageRefV1 | null,
  itemEncryptionMode: undefined as 'plain' | 'e2ee' | undefined,
  pendingMutationAttempt: null as SessionDiscussionDraftMutationAttempt | null,
  status: 'clean' as
    | 'clean'
    | 'pending'
    | 'offline'
    | 'conflict'
    | 'error'
    | 'unsupported',
  conflict: null as null | { fields: readonly unknown[] },
  setComposer: vi.fn(),
  setTitle: vi.fn(),
  setPassage: vi.fn(),
  recipients: [] as readonly never[],
  setRecipients: vi.fn(),
  participants: [] as readonly never[],
  setParticipants: vi.fn(),
  // Keep the existing screen fixture on the real draft content binding, including inherited passage context.
  prepareContent: (
    content: DiscussionMessageContentV1,
    options?: Readonly<{
      replyTarget?: DiscussionReplyTargetV1;
      passage?: DocPassageRefV1 | null;
    }>,
  ): DiscussionMessageContentV1 =>
    prepareDiscussionContentForPassage({
      content: prepareDiscussionContentForRecipients({
        content,
        recipients: [],
        replyTarget: options?.replyTarget,
      }),
      passage: draftState.passage ?? options?.passage,
    }),
  captureSubmittedCurrentness: vi.fn(() => ({
    scope: { serverId: 'srv_discussion_selection_a', accountId: 'viewer' },
    address: { kind: 'newDiscussion' },
    currentness: { address: { kind: 'newDiscussion' }, mutationIds: {} },
  })),
  clearAfterObservedSuccess: vi.fn(),
  releaseSubmittedAttempt: vi.fn(),
  purgePresentation: vi.fn(async () => undefined),
  purgeSourcePresentation: vi.fn(async () => undefined),
}));
const activity = vi.hoisted(() => ({
  subagents: [] as unknown[],
  readExecutionRunEntry: vi.fn((_runId: string) => null as unknown),
}));
function openedMessage(
  message: Omit<DiscussionOpenedMessageV1, 'messageRef'>,
  serverId = 'srv_discussion_selection_a',
): DiscussionOpenedMessageV1 {
  if (message.content === null)
    throw new Error('The committed fixture requires opened content');
  const { reactions: _openedReactions, ...committed } = message;
  return {
    ...message,
    messageRef: createDiscussionMessageRefV1(
      { serverId, discussionId: message.discussionId },
      { ...committed, content: { t: 'plain', v: message.content } },
    ),
  };
}

const snapshot = {
  mutations: {},
  lists: { active: { items: [] }, archived: { items: [] } },
  threads: {
    'discussion-a': {
      status: 'ready' as
        | 'idle'
        | 'loading'
        | 'ready'
        | 'offline'
        | 'locked'
        | 'error'
        | 'revoked',
      errorCode: null as string | null,
      hadContent: true,
      hasMoreOlder: false,
      summary: {
        id: 'discussion-a',
        ownerAccountId: 'viewer',
        encryptionMode: 'plain',
        anchor: {
          kind: 'session',
          sessionId: 'session-a',
        } as DiscussionAnchorV1 | null,
        access: 'owner',
        keyReadiness: true,
        dataEncryptionKey: null,
        creationLocalId: null,
        title: 'Design',
        messageSeq: 1,
        latestMessage: {
          id: 'message-a',
          seq: 1,
          authorAccountId: 'account-private-123',
          accountActor: SessionMessageAccountActorV1Schema.parse({
            v: 1,
            accountId: 'account-private-123',
            profile: {
              firstName: 'Alice',
              lastName: null,
              username: null,
              avatarUrl: null,
            },
          }),
          producerV1: null,
          createdAt: 1,
        },
        lastReadSeq: null as number | null,
        unreadCount: 1,
        unreadMentionCount: 0,
        recentAuthorAccountIds: ['alice'],
        // The Home names the people of a Discussion in its summary; the roster is read only on demand.
        participantAccounts: [SessionMessageAccountActorV1Schema.parse({
          v: 1,
          accountId: 'mention-private-456',
          profile: { name: 'Bob', firstName: 'Bob', lastName: null, username: null, avatarUrl: null },
          accessibility: 'current',
        })],
        archivedAt: null as number | null,
        capabilities: {
          postMessages: true,
          rename: true,
          archive: true,
          restore: false,
          askAgent: true,
          sendToSession: true,
          manageAccess: true,
          leave: false,
        },
      },
      messages: [
        openedMessage({
          id: 'message-a',
          discussionId: 'discussion-a',
          localId: null,
          seq: 1,
          authorAccountId: 'account-private-123',
          producerV1: null,
          accountActor: SessionMessageAccountActorV1Schema.parse({
            v: 1,
            accountId: 'account-private-123',
            profile: {
              firstName: 'Alice',
              lastName: null,
              username: null,
              avatarUrl: null,
            },
          }),
          content: {
            v: 1,
            parts: [
              { t: 'text', text: 'Check this' },
              {
                t: 'mention',
                participant: {
                  kind: 'account',
                  accountId: 'mention-private-456',
                },
              },
            ],
          },
          mentionedAccountIds: ['mention-private-456'],
          createdAt: 1,
        }),
        openedMessage({
          id: 'message-agent',
          discussionId: 'discussion-a',
          localId: null,
          seq: 2,
          authorAccountId: 'account-private-123',
          accountActor: SessionMessageAccountActorV1Schema.parse({
            v: 1,
            accountId: 'account-private-123',
            profile: {
              firstName: 'Alice',
              lastName: null,
              username: null,
              avatarUrl: null,
            },
          }),
          producerV1: {
            v: 1,
            kind: 'agent',
            sessionId: 'session-a',
            runId: 'run-a',
          },
          content: { v: 1, parts: [{ t: 'text', text: 'Agent result' }] },
          mentionedAccountIds: [],
          createdAt: 2,
        }),
      ],
    },
  },
};

vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock({
    router: { push: routerPush, replace: routerReplace },
  }).module;
});
vi.mock('@/sync/api/discussions/discussionActions', () => ({
  createDiscussionClient: () => ({ participants: readParticipants }),
}));
vi.mock('@/components/appShell/panes/hooks/useAppPaneScope', () => ({
  useAppPaneScope: () => pane,
}));
vi.mock('@/hooks/server/useFeatureEnabled', () => ({
  useFeatureEnabled: () => true,
}));
vi.mock('@/hooks/session/useSessionCollaborationAvailability', () => ({
  useSessionCollaborationAvailabilityState: () => 'available',
}));
vi.mock('@/hooks/session/useSessionAgentActivity', () => ({
  useSessionAgentActivityRoster: () => activity,
}));
vi.mock('@/sync/ops/discussions/discussionRepositoryRegistry', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/sync/ops/discussions/discussionRepositoryRegistry')>(),
  getDiscussionRepository: (options: Parameters<typeof actualDiscussionRepositoryRegistry.getDiscussionRepository>[0]) => {
    repositoryOptions.current = options;
    return {
      // Keep new repository decisions real instead of hand-copying internal predicates.
      ...actualDiscussionRepositoryRegistry.getDiscussionRepository(options),
      scope: options.scope,
      mount: () => () => undefined,
      subscribe: () => () => undefined,
      getSnapshot: () => snapshot,
      // The Discussion menu's pause setting reads through the repository; this screen does not exercise it.
      getSettings: vi.fn(async () => ({
        kind: 'failed',
        errorCode: 'unavailable',
      })),
      setSettings: vi.fn(async () => ({
        kind: 'failed',
        errorCode: 'unavailable',
      })),
      refreshDiscussion: repositoryRefreshDiscussion,
      participants: readParticipants,
      setReadState: vi.fn(async () => ({
        kind: 'succeeded',
        value: { cursor: { lastReadSeq: 1 } },
      })),
      create: repositoryCreate,
      post: repositoryPost,
      reply: repositoryReply,
      adoptPendingIntent: repositoryAdoptPendingIntent,
      dismissFailure: repositoryDismiss,
      inviteMissingAndRetry: repositoryInviteMissing,
      rename: repositoryRename,
      archive: repositoryArchive,
      restore: repositoryRestore,
      retry: repositoryRetry,
      acknowledgeObservedSuccess: vi.fn(),
      loadOlderMessages: repositoryLoadOlder,
    };
  },
}));
vi.mock('@/sync/domains/discussions/discussionVisibleReadController', () => ({
  createDiscussionVisibleReadController: () => ({
    updateEligibility: updateVisibleReadEligibility,
    observeVisibleMessageSeqs,
  }),
}));
vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    Dimensions: {
      get: () => ({
        width: deviceType.current === 'phone' ? 390 : 1440,
        height: 900,
        scale: 1,
        fontScale: 1,
      }),
    },
  });
});
vi.mock('expo-clipboard', () => ({ setStringAsync: clipboard }));
vi.mock('socket.io-client', async (importOriginal) =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal),
);
// The real provider module (the Run… start modal reads its context snapshot); only handler registration is stubbed.
vi.mock('@/keyboard/KeyboardShortcutProvider', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/keyboard/KeyboardShortcutProvider')
  >()),
  useKeyboardShortcutHandlers: () => true,
}));
vi.mock(
  '@/components/sessions/transcript/viewport/shell/TranscriptListShell',
  () => ({
    TranscriptListShell: (props: {
      data: readonly unknown[];
      renderItem: (input: { item: unknown }) => React.ReactNode;
      footer?: React.ReactNode;
    }) => {
      transcriptProps.current = props;
      return (
        <>
          {props.data.map((item, index) => (
            <React.Fragment key={index}>
              {props.renderItem({ item })}
            </React.Fragment>
          ))}
          {props.footer}
        </>
      );
    },
  }),
);
vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
  DropdownMenu: (
    props: Record<string, unknown> & {
      trigger: (input: Record<string, unknown>) => React.ReactNode;
    },
  ) => {
    const itemIds = ((props.items ?? []) as ReadonlyArray<{ id: string }>).map((item) => item.id);
    const key = typeof props.testID === 'string' ? props.testID : itemIds.join('|');
    dropdownProps.byKey.set(key, props);
    // `current` stays the page's own menu (header ⋯), never a message's or the selection bar's.
    if (!key.startsWith('session-discussion-message-menu-') && !itemIds.includes('send')) dropdownProps.current = props;
    return (
      <>
        {props.trigger({
          open: false,
          toggle: vi.fn(),
          openMenu: vi.fn(),
          closeMenu: vi.fn(),
          selectedItem: null,
        })}
      </>
    );
  },
}));
// The popover's portal and window measurement are the platform boundary; the sheet inside stays real.
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(
    importOriginal,
  ),
);
function readComposerBadge(testID: string): Readonly<{ label: string; onPress?: () => void; onRemove?: () => void }> {
  const items = (composerProps.current?.contextItems ?? []) as ReadonlyArray<Readonly<{ testID?: string; label: string; onPress?: () => void; onRemove?: () => void }>>;
  const badge = items.find((item) => item.testID === testID);
  if (!badge) throw new Error(`no composer badge ${testID}`);
  return badge;
}
vi.mock('@/components/discussions/DiscussionComposer', () => ({
  DiscussionComposer: (props: Record<string, unknown>) => {
    composerProps.current = props;
    return null;
  },
}));
vi.mock('@/components/discussions/useDiscussionDraft', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/discussions/useDiscussionDraft')>()),
  useDiscussionGuestPassOnDraft: () => ({ selection: null, flush: async () => {}, clear: () => {} }),
  // As the owner: a page that leaves the text to its composer reads none here.
  useDiscussionDraft: ({ composer }: { composer?: boolean }) => composer === false
    ? Object.create(draftState, { text: { value: '' }, mentions: { value: [] } })
    : draftState,
  useDiscussionDraftComposerValue: () => draftState,
  useDiscussionDraftHasText: () => draftState.text.trim() !== '',
}));
vi.mock('@/components/sessions/shell/sessionViewStableSession', () => ({
  useSessionViewShellSession: () => shellSession.current,
}));
vi.mock('@/hooks/session/useSessionExecutionRunLaunchability', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/session/useSessionExecutionRunLaunchability')>()),
  useSessionExecutionRunLaunchability: () => ({
    canLaunchExecutionRuns: launchability.current,
    canShowExecutionRunLauncher: launchability.current,
    launchUnavailableReason: launchability.current ? null : 'notEnabled',
    executionRunsBackends: {},
    executionRunsSupported: launchability.current,
    sessionServerId: 'srv_discussion_selection_a',
  }),
}));

// Credential authority stays real; these fixtures replace Home HTTP, native storage and sockets.
const selectionHomes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(selectionHomes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const actualDiscussionRepositoryRegistry = await vi.importActual<typeof import('@/sync/ops/discussions/discussionRepositoryRegistry')>('@/sync/ops/discussions/discussionRepositoryRegistry');
const { DiscussionDetailsView } = await import('@/components/discussions/DiscussionDetailsView');
let activeScope: Awaited<
  ReturnType<typeof activateStorageAccountScope>
> | null = null;
const draftHomeCleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  setScreenSharingPrivacyActive(false);
  await standardCleanup();
  actualDiscussionRepositoryRegistry.clearDiscussionRepositoryRegistryForTests();
  for (const dispose of draftHomeCleanup.splice(0).reverse()) await dispose();
  (await import('@/sync/api/capabilities/serverFeaturesClient')).resetServerFeaturesClientForTests();
  activeScope?.dispose();
  activeScope = null;
  await selectionHomes.reset();
});


async function press(
  screen: Awaited<ReturnType<typeof renderScreen>>,
  testID: string,
) {
  const node = screen.find(
    (item) =>
      item.props?.testID === testID && typeof item.props.onPress === 'function',
  );
  await act(async () => {
    await node.props.onPress();
  });
}

/** Chooses one item of a mounted menu: a message's ⋯ by its id, or else the newest menu offering that item. */
async function chooseMenuItem(itemId: string, menuTestID?: string) {
  const menu = menuTestID
    ? dropdownProps.byKey.get(menuTestID)
    : [...dropdownProps.byKey.values()].reverse().find((candidate) =>
      ((candidate.items ?? []) as ReadonlyArray<{ id: string }>).some((item) => item.id === itemId));
  const item = ((menu?.items ?? []) as ReadonlyArray<{ id: string; disabled?: boolean }>).find((candidate) => candidate.id === itemId);
  if (!menu || !item) throw new Error(`no menu item ${itemId}${menuTestID ? ` in ${menuTestID}` : ''}`);
  await act(async () => {
    await (menu.onSelect as (id: string) => unknown)(itemId);
  });
}

/** Selects a message: its ⋯ Select starts selecting; once selecting, each row's own mark toggles it. */
async function selectMessage(
  screen: Awaited<ReturnType<typeof renderScreen>>,
  messageId: string,
) {
  const marks = screen.findAll((item) => item.props?.testID === `session-discussion-select-${messageId}` && typeof item.props.onPress === 'function');
  if (marks.length > 0) {
    await press(screen, `session-discussion-select-${messageId}`);
    return;
  }
  await chooseMenuItem('select', `session-discussion-message-menu-${messageId}`);
}

/** Real Action/Account/draft owners; only the Home HTTP and input focus are external doubles. */
async function prepareSelectionDraftHome(serverUrl = 'https://discussion-draft.test', sessionId = 'session-a', draftAppendEnabled = true) {
  activeScope?.dispose();
  activeScope = null;
  await (await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage')).prepareSessionDraftPersistenceStorage();
  let remoteDraft: SessionDraftRecordV2 | null = null;
  let session: ReturnType<typeof createSessionFixture> | undefined;
  const served = await serveActionHomes({
    homes: [{ key: 'discussion', serverUrl, accountId: 'viewer', currentAccount: true,
      settings: { actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {
        'session.draft.append': { enabled: draftAppendEnabled },
      } }) } }],
    route: request => {
      if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
        return Response.json(createRootLayoutFeaturesResponse({ features: {
          workflows: { enabled: false }, sessions: { drafts: { enabled: true } },
        } }));
      }
      if (request.path === '/v2/account/session-drafts/read') {
        return Response.json(remoteDraft ? { status: 'present', record: remoteDraft } : { status: 'absent' });
      }
      if (request.path === '/v2/account/session-drafts/list') return Response.json({ items: remoteDraft ? [remoteDraft] : [] });
      if (/^\/v[12]\/account\/session-drafts\/mutate$/.test(request.path)) {
        const input = SessionDraftMutateRequestV2Schema.parse(request.body);
        remoteDraft = { address: input.address, content: input.content, revision: (remoteDraft?.revision ?? 0) + 1,
          createdAt: 1, updatedAt: 2 };
        return Response.json(SessionDraftMutateResponseV2Schema.parse({ status: 'updated', record: remoteDraft }));
      }
      if (session && request.path === `/v2/sessions/${encodeURIComponent(sessionId)}`) {
        return Response.json(createPlainSessionByIdResponseFixture(session));
      }
      if (session && request.path === `/v1/sessions/${encodeURIComponent(sessionId)}/turns`) {
        return Response.json({ v: 1, sessionId, updatedAt: session.updatedAt, turns: [] });
      }
      return undefined;
    },
  });
  draftHomeCleanup.push(served.dispose);
  const serverId = served.homes.discussion!.id;
  const scope = { serverId, accountId: 'viewer' };
  const storage = getStorage();
  storage.getState().activateProfileScope(scope);
  await storage.getState().activateSettingsScope(scope);
  storage.getState().clearSessionLocalStateScope();
  storage.getState().activateSessionLocalStateScope(scope);
  session = createSessionFixture({ id: sessionId, serverId });
  shellSession.current = session;
  storage.setState({ sessions: { [sessionId]: session }, sessionListRowsByServerId: { [serverId]: { [sessionId]: session } } });
  storage.getState().applySettingsLocal({ transcriptBulkCopyFormat: 'markdown_labeled', transcriptMessageSendToSessionTemplate: '{{MESSAGES}}' });
  writeExistingSessionDraft({ scope, sessionId, patch: { text: 'Existing draft' } });
  const owner = createExistingSessionComposerDocumentOwner({ scope, ref: { kind: 'session', sessionId } });
  const originalMessages = snapshot.threads['discussion-a'].messages;
  snapshot.threads['discussion-a'].messages = originalMessages.map(({ messageRef: _messageRef, ...message }) => openedMessage(message, serverId));
  draftHomeCleanup.push(() => { snapshot.threads['discussion-a'].messages = originalMessages; });
  const mountComposer = (targetServerId = serverId) => {
    const unregister = registerSessionComposerPresentationTarget({ serverId: targetServerId, sessionId }, {
      readRevision: () => owner.read().revision,
      replace: (text, revision) => {
        const result = owner.apply(revision, { text, references: [], attachments: [] });
        return result.status === 'applied' ? result.revision : owner.read().revision;
      },
      readScope: () => scope,
      readSnapshot: () => projectComposerDocumentSnapshot({ owner, attachmentCatalog: { entriesById: null },
        presentation: { layout: 'wrap', focused: false, editable: true, submittable: true, submitting: false, running: false } }),
      commitDocument: ({ expectedRevision, mutation }) => owner.apply(expectedRevision, mutation),
      commitDocumentEmitsChange: true,
      focusComposer,
    });
    draftHomeCleanup.push(unregister);
  };
  return { serverId, scope, served, owner, mountComposer };
}

describe('DiscussionDetailsView selection', () => {
  beforeEach(async () => {
    installBrowserClipboardBoundary(async value => { await clipboard(value); });
    installHomeGovernanceBoundaries(selectionHomes);
    // Saved Homes retain independent credential authority even when another Home is focused.
    await selectionHomes.addHome({ name: 'Other Discussion Home', serverUrl: 'https://discussion-selection-b.test',
      serverIdentityId: 'srv_discussion_selection_b', accountId: 'viewer-b', currentAccount: true, active: false });
    await selectionHomes.addHome({ name: 'Discussion Home', serverUrl: 'https://discussion-selection-a.test',
      serverIdentityId: 'srv_discussion_selection_a', accountId: 'viewer', currentAccount: true });
    activeScope = await activateStorageAccountScope(
      { serverId: 'srv_discussion_selection_a', accountId: 'viewer' },
      getStorage(),
    );
    const state = getStorage().getState();
    // Selection/attribution remains readable when Workflows is unavailable; this suite has no Run HTTP transport.
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    if (!state.profileScope) throw new Error('Missing fixture Account scope');
    primeServerFeaturesSnapshot({ serverId: state.profileScope.serverId, snapshot: { status: 'ready',
      features: createRootLayoutFeaturesResponse({ features: { workflows: { enabled: false } } }) } });
    getStorage().setState({
      sessions: {},
      sessionListRowsByServerId: {},
      settings: {
        ...state.settings,
        transcriptBulkCopyFormat: 'markdown_labeled',
        transcriptMessageSendToSessionTemplate: '{{MESSAGES}}',
      },
    });
    readParticipants.mockReset().mockResolvedValue({
      kind: 'succeeded',
      value: DiscussionParticipantsListResponseV1Schema.parse({
        discussionId: 'discussion-a',
        ownerAccountId: 'viewer',
        access: 'owner',
        grants: [
          {
            principal: { kind: 'account', accountId: 'mention-private-456' },
            accessLevel: 'view',
            createdByAccountId: 'viewer',
            createdAt: 0,
            display: { name: 'Bob' },
          },
        ],
        participants: [],
      }),
    });
    pane.openDetailsTab.mockClear();
    pane.closeDetails.mockReset();
    pane.closeDetailsTab.mockClear();
    clipboard.mockClear();
    focusComposer.mockReset().mockReturnValue(true);
    routerPush.mockClear();
    routerReplace.mockClear();
    deviceType.current = 'tablet';
    repositoryRetry.mockClear();
    repositoryAdoptPendingIntent.mockClear();
    repositoryCreate.mockClear();
    repositoryPost.mockClear();
    repositoryDismiss.mockClear();
    launchability.current = true;
    shellSession.current = createSessionFixture({
      id: 'session-a',
      serverId: 'srv_discussion_selection_a',
    });
    repositoryRename.mockClear();
    repositoryArchive.mockClear();
    repositoryRestore.mockClear();
    dropdownProps.current = null;
    dropdownProps.byKey.clear();
    composerProps.current = null;
    repositoryOptions.current = null;
    draftState.title = '';
    draftState.participants = [];
    draftState.recipients = [];
    draftState.text = '';
    draftState.mentions = [];
    draftState.passage = null;
    draftState.itemEncryptionMode = undefined;
    draftState.status = 'clean';
    draftState.conflict = null;
    draftState.pendingMutationAttempt = null;
    draftState.purgePresentation.mockClear();
    draftState.purgeSourcePresentation.mockClear();
    draftState.releaseSubmittedAttempt.mockClear();
    transcriptProps.current = null;
    observeVisibleMessageSeqs.mockClear();
    updateVisibleReadEligibility.mockClear();
    activity.subagents = [];
    activity.readExecutionRunEntry.mockReset().mockReturnValue(null);
    delete (snapshot.mutations as Record<string, unknown>)[
      'post-local-unknown'
    ];
    delete (snapshot.mutations as Record<string, unknown>)['post-local-failed'];
    delete (snapshot.mutations as Record<string, unknown>)[
      'create-local-failed'
    ];
    snapshot.threads['discussion-a'].status = 'ready';
    snapshot.threads['discussion-a'].errorCode = null;
    snapshot.threads['discussion-a'].summary.lastReadSeq = null;
    snapshot.threads['discussion-a'].summary.archivedAt = null;
    snapshot.threads['discussion-a'].summary.anchor = {
      kind: 'session',
      sessionId: 'session-a',
    };
    snapshot.threads['discussion-a'].summary.capabilities = {
      postMessages: true,
      rename: true,
      archive: true,
      restore: false,
      askAgent: true,
      sendToSession: true,
      manageAccess: true,
      leave: false,
    };
  });

  it.each(['tablet', 'phone'] as const)(
    'keeps a retained Session source unavailable, then opens its exact Home-qualified answer on %s',
    async (device) => {
      deviceType.current = device;
      const messages = snapshot.threads['discussion-a'].messages;
      snapshot.threads['discussion-a'].messages = [];
      try {
        snapshot.threads['discussion-a'].summary.anchor = {
          kind: 'session',
          sessionId: 'session-a',
          messageId: 'committed/answer',
        };
        const target = {
          kind: 'discussion' as const,
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        };
        let workspace = createWorkspaceState({
          id: 'discussion-tab',
          target: {
            kind: 'discussions',
            params: { discussionId: 'discussion-a', serverId: 'srv_discussion_selection_a' },
          },
          pinned: false,
          preview: false,
        });
        const catalog = resolveCompactAppDestinations({
          pages: [],
          builtins: {
            externalSessions: false,
            inbox: false,
            workflows: true,
            friends: false,
          },
        });
        const committedHrefs: string[] = [];
        const navigation = createWorkspaceNavigationAdapter({
          getState: () => workspace,
          getCatalog: () => catalog,
          getScope: () => ({ serverId: 'srv_discussion_selection_a', accountId: 'viewer' }),
          dispatch: (action) => {
            workspace = reduceWorkspaceState(workspace, action);
          },
          transport: {
            commit: (href) => {
              committedHrefs.push(href);
            },
          },
          createId: () => 'source-tab',
          onChange: () => undefined,
        });
        const screen = await renderScreen(
          <SurfaceStateSizeProvider
            size={device === 'phone' ? 'phone' : 'pane'}
          >
            <DestinationInstanceHost
              tabId="discussion-tab"
              ref={workspace.tabs['discussion-tab'].target}
              pathname="/discussions/discussion-a"
              focused
              visible
              navigation={{
                push: (href) => {
                  expect(typeof href).toBe('string');
                  expect(
                    navigation.openHref(String(href), {
                      tabId: 'discussion-tab',
                    }),
                  ).toBe(true);
                },
                replace: () => undefined,
                back: () => undefined,
              }}
            >
              <DiscussionDetailsView
                target={target}
                active
                standaloneSurface={device === 'phone'}
              />
            </DestinationInstanceHost>
          </SurfaceStateSizeProvider>,
        );
        const readOpen = (): (() => void) | undefined =>
          device === 'phone'
            ? screen
                .findAll(
                  (node) =>
                    node.props.triggerTestID ===
                      'session-discussion-actions-menu' &&
                    Array.isArray(node.props.actions),
                )[0]
                ?.props.actions.find(
                  (action: { id: string }) => action.id === 'open-anchor',
                )?.onSelect
            : screen.findAll(
                (node) =>
                  node.props.testID === 'session-discussion-anchor' &&
                  typeof node.props.onPress === 'function',
              )[0]?.props.onPress;
        expect(screen.getTextContent()).toContain('Source unavailable');
        expect(readOpen()).toBeUndefined();
        const source = createSessionFixture({
          id: 'session-a',
          serverId: 'srv_discussion_selection_a',
          metadata: { name: 'Release review', path: '/project', host: 'host' },
        });
        await act(async () => {
          getStorage().setState({
            sessionListRowsByServerId: {
              'srv_discussion_selection_a': {
                'session-a': buildSessionListRenderableFromSession(source),
              },
            },
          });
        });
        expect(getStorage().getState().sessions['session-a']).toBeUndefined();
        if (device === 'phone')
          await act(async () => {
            readOpen()!();
          });
        else await screen.pressByTestIdAsync('session-discussion-anchor');
        expect(committedHrefs).toHaveLength(1);
        const opened = new URL(committedHrefs[0]!, 'https://happier.invalid');
        expect(opened.pathname).toBe(
          '/session/session-a/message/server%3Acommitted%2Fanswer',
        );
        expect(opened.searchParams.get('serverId')).toBe('srv_discussion_selection_a');
        const activeTab =
          workspace.tabs[
            workspace.groups[workspace.focusedGroupId].activeTabId
          ];
        expect(activeTab.target.params).toMatchObject({
          id: 'session-a',
          serverId: 'srv_discussion_selection_a',
          messageId: 'server:committed/answer',
        });
        const retainedOpen = readOpen()!;
        committedHrefs.length = 0;
        await act(async () => {
          getStorage().setState({
            sessionListRowsByServerId: {
              'srv_discussion_selection_a': {
                'session-a': buildSessionListRenderableFromSession({
                  ...source,
                  metadata: null,
                  ownerMetadataView: null,
                  encryptionMode: 'e2ee',
                  encryptedContentAvailability: 'encrypted_content_unavailable',
                }),
              },
            },
          });
        });
        expect(screen.getTextContent()).toContain('Source unavailable');
        await act(async () => {
          retainedOpen();
        });
        expect(committedHrefs).toEqual([]);
        await act(async () => {
          getStorage().setState({
            sessionListRowsByServerId: {
              'srv_discussion_selection_b': {
                'session-a': buildSessionListRenderableFromSession(
                  createSessionFixture({
                    id: 'session-a',
                    serverId: 'srv_discussion_selection_b',
                    metadata: {
                      name: 'Other Home secret',
                      path: '/other',
                      host: 'host',
                    },
                  }),
                ),
              },
            },
          });
        });
        expect(screen.getTextContent()).toContain('Source unavailable');
        expect(screen.getTextContent()).not.toContain('Other Home secret');
        committedHrefs.length = 0;
        await act(async () => {
          retainedOpen();
        });
        expect(committedHrefs).toEqual([]);
        await act(async () => {
          getStorage().setState({
            sessionListRowsByServerId: {
              'srv_discussion_selection_a': {
                'session-a': buildSessionListRenderableFromSession(source),
              },
            },
          });
        });
        // Retire actual credential authority; changing the focused Home does not retire an exact Home binding.
        const openBeforeCredentialWithdrawal = readOpen()!;
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        await act(async () => {
          await TokenStorage.removeCredentialsForServerUrl('https://discussion-selection-a.test', {
            serverId: 'srv_discussion_selection_a',
          });
        });
        expect(readOpen()).toBeUndefined();
        await act(async () => {
          openBeforeCredentialWithdrawal();
        });
        expect(committedHrefs).toEqual([]);
      } finally {
        snapshot.threads['discussion-a'].messages = messages;
      }
    },
  );

  it.each(['doc', 'canvas'] as const)('opens a %s Discussion anchor on its Home', async (kind) => {
    deviceType.current = 'phone';
    const ref = { serverId: 'srv_discussion_selection_a', artifactId: 'design-work' };
    const revision = { headerVersion: 1, bodyVersion: 2 };
    snapshot.threads['discussion-a'].summary.anchor = kind === 'doc'
      ? { kind, doc: { ref: { kind: 'doc', ...ref }, revision } }
      : { kind, canvas: { ref, revision } };
    const screen = await renderScreen(
      <SurfaceStateSizeProvider size="phone">
        <DiscussionDetailsView
          target={{ kind: 'discussion', address: { serverId: 'srv_discussion_selection_a' }, discussionId: 'discussion-a' }}
          active
          standaloneSurface
        />
      </SurfaceStateSizeProvider>,
    );
    expect(screen.getTextContent()).toContain('Check this');
    const openAnchor: (() => void) | undefined = screen.findAll((node) =>
      node.props.triggerTestID === 'session-discussion-actions-menu' && Array.isArray(node.props.actions),
    )[0]?.props.actions.find((action: { id: string }) => action.id === 'open-anchor')?.onSelect;
    if (!openAnchor) throw new Error('Expected the mounted Discussion source action');
    await act(async () => { openAnchor(); });
    expect(routerPush).toHaveBeenCalledWith('/artifacts/design-work?serverId=srv_discussion_selection_a');
  });

  it('shows a private Task source and reply as unavailable without guessing a configured connection or exposing raw ids', async () => {
    const task = {
      kind: 'task' as const,
      entry: {
        source: { pluginId: 'tasks-source', localId: 'issues' },
        kindId: 'issue',
        collisionScope: 'private-scope',
        entryId: 'private-entry-id',
      },
    };
    snapshot.threads['discussion-a'].summary.anchor = task;
    const messages = snapshot.threads['discussion-a'].messages;
    const reply = messages[1]!;
    snapshot.threads['discussion-a'].messages = [
      { ...reply, replyTarget: task },
    ];
    try {
      const screen = await renderScreen(
        <DiscussionDetailsView
          target={{
            kind: 'discussion',
            address: { serverId: 'srv_discussion_selection_a' },
            discussionId: 'discussion-a',
          }}
          active
        />,
      );
      expect(
        screen.findByTestId(`discussion-reply-quote-${reply.id}.unavailable`),
      ).not.toBeNull();
      expect(screen.getTextContent()).toContain('Source unavailable');
      expect(screen.getTextContent()).not.toContain('private-entry-id');
      expect(
        screen.findAll(
          (node) =>
            node.props.testID === 'session-discussion-anchor' &&
            typeof node.props.onPress === 'function',
        ),
      ).toHaveLength(0);
    } finally {
      snapshot.threads['discussion-a'].messages = messages;
    }
  });

  it.each([
    [
      'a new conversation',
      { kind: 'new' as const, address: { serverId: 'srv_discussion_selection_a' } },
    ],
    [
      'an existing conversation',
      {
        kind: 'discussion' as const,
        address: { serverId: 'srv_discussion_selection_a' },
        discussionId: 'discussion-a',
      },
    ],
  ])(
    'keeps the empty editor available while Send alone remains unavailable for %s',
    async (_label, target) => {
      await renderScreen(<DiscussionDetailsView target={target} active />);

      expect(composerProps.current?.disabled).toBe(false);
      expect((composerProps.current?.value as { text: string }).text).toBe('');
    },
  );

  // F11 (owner 2026-11-12): the rail stands beside a draft too, so the first send does not move the layout.
  it('publishes People, Agents and Details panels in their draft state for a new Discussion beside its rail', async () => {
    const { createDiscussionRightSidebarPanelsStore, DiscussionRightSidebarPanelsContext } = await import('./discussionRightSidebarPanels');
    const store = createDiscussionRightSidebarPanelsStore();
    await renderScreen(
      <DiscussionRightSidebarPanelsContext.Provider value={store}>
        <DiscussionDetailsView target={{ kind: 'new', address: { serverId: 'srv_discussion_selection_a' } }} active />
      </DiscussionRightSidebarPanelsContext.Provider>,
    );
    const panels = store.read();
    expect(panels).not.toBeNull();
    expect(Object.keys(panels ?? {}).sort()).toEqual(['discussionAgents', 'discussionDetails', 'discussionParticipants']);
  });

  it('keeps a new Home Discussion usable when an optional source Session refuses input', async () => {
    draftState.text = 'Private draft I am still writing';
    const target = { kind: 'new' as const, address: { serverId: 'srv_discussion_selection_a' } };
    const screen = await renderScreen(
      <DiscussionDetailsView target={target} active />,
    );
    expect(composerProps.current?.disabled).toBe(false);

    // Known refusal from the exact Session's own access projection.
    shellSession.current = createSessionFixture({
      id: 'session-a',
      serverId: 'srv_discussion_selection_a',
      accessLevel: 'view',
    });
    await screen.update(<DiscussionDetailsView target={target} active />);

    expect(composerProps.current?.disabled).toBe(false);
    expect(screen.getTextContent()).not.toContain(
      'You can no longer post in this Session.',
    );
    // A write downgrade is not access loss: the private draft survives.
    expect(draftState.purgePresentation).not.toHaveBeenCalled();
    expect((composerProps.current?.value as { text: string }).text).toBe(
      'Private draft I am still writing',
    );

    shellSession.current = createSessionFixture({
      id: 'session-a',
      serverId: 'srv_discussion_selection_a',
      accessLevel: 'edit',
    });
    await screen.update(<DiscussionDetailsView target={target} active />);
    expect(composerProps.current?.disabled).toBe(false);
    expect((composerProps.current?.value as { text: string }).text).toBe(
      'Private draft I am still writing',
    );
  });

  it('keeps the new-conversation flow usable while the exact Session write capability is unknown', async () => {
    shellSession.current = null;
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{ kind: 'new', address: { serverId: 'srv_discussion_selection_a' } }}
        active
      />,
    );

    expect(composerProps.current?.disabled).toBe(false);
    expect(screen.getTextContent()).not.toContain(
      'You can no longer post in this Session.',
    );
  });

  it('shows the exact opened parent in a reply quote and withholds it when the source becomes unavailable', async () => {
    const messages = snapshot.threads['discussion-a'].messages;
    const parent = messages[0]!;
    const reply = messages[1]!;
    messages[1] = {
      ...reply,
      replyTarget: { kind: 'message', messageId: parent.id },
    };
    const target = {
      kind: 'discussion' as const,
      address: { serverId: 'srv_discussion_selection_a' },
      discussionId: 'discussion-a',
    };
    try {
      const screen = await renderScreen(
        <DiscussionDetailsView target={target} active />,
      );
      expect(
        screen.findByTestId(`discussion-reply-quote-${reply.id}.text`)?.props
          .children,
      ).toContain('Check this');
      await press(screen, `discussion-reply-quote-${reply.id}`);
      expect(routerPush).toHaveBeenCalledWith(
        expect.stringContaining('messageId=message-a'),
      );
      messages[0] = { ...parent, content: null };
      snapshot.threads['discussion-a'].messages = [...messages];
      await screen.update(<DiscussionDetailsView target={target} active />);
      expect(
        screen.findByTestId(`discussion-reply-quote-${reply.id}.text`),
      ).toBeNull();
      expect(
        screen.findByTestId(`discussion-reply-quote-${reply.id}.unavailable`),
      ).not.toBeNull();
    } finally {
      messages[0] = parent;
      messages[1] = reply;
      snapshot.threads['discussion-a'].messages = messages;
    }
  });

  it('points an answer that was given before to the earlier one, says what is newer and asks again once', async () => {
    const thread = snapshot.threads['discussion-a'];
    const original = thread.messages;
    const agent = original[1]!;
    const { messageRef: _ref, ...base } = agent;
    const row = (id: string, seq: number, text: string, answers: string | null, change: object = {}) => openedMessage({ ...base, id, seq, createdAt: seq,
      content: { v: 1, parts: [{ t: 'text', text }] }, ...(answers ? { replyTarget: { kind: 'message', messageId: answers } } : {}), ...change });
    const asked = (id: string, seq: number, text: string, answers: string | null = null) => row(id, seq, text, answers, { producerV1: null });
    const pointer = '[I answered that before](/discussions/discussion-a?messageId=q1)\n\nNothing newer has come in since then.';
    const messages = [asked('q1', 3, 'Why did orders fall?'),
      // Another Agent answered the same question later: its answer is not the one that is meant.
      row('a1', 4, 'As many visitors as before. **Fewer** of them bought.', 'q1'),
      row('a1-other', 5, 'I think it was the weather.', 'q1', { producerV1: { v: 1, kind: 'agent', sessionId: 'session-other' } }),
      asked('q2', 6, 'Did fewer people come?'), row('a2', 7, pointer, 'q2'),
      asked('q3', 8, 'And were there fewer visitors?'), row('a3', 9, pointer.replace('q1', 'q2'), 'q3'),
      asked('q4', 10, 'Something else'), row('a4', 11, pointer.replace('q1', 'gone'), 'q4')];
    thread.messages = [...original, ...messages] as typeof original;
    const view = <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId: 'srv_discussion_selection_a' }, discussionId: 'discussion-a' }} active />;
    readParticipants.mockResolvedValue({ kind: 'succeeded', value: DiscussionParticipantsListResponseV1Schema.parse({ discussionId: 'discussion-a',
      ownerAccountId: 'viewer', access: 'owner', grants: [],
      participants: [{ participant: { kind: 'session', sessionId: 'session-a' }, answerPolicy: 'when_addressed', createdAt: 1 }] }) });
    try {
      const screen = await renderScreen(view);
      for (const id of ['a2', 'a3']) {
        const quote = screen.findByTestId(`discussion-earlier-answer-${id}-quote.text`)?.props.children;
        expect(quote).toBe('As many visitors as before. Fewer of them bought.');
        expect(screen.findByTestId(`discussion-earlier-answer-${id}-newer`)?.props.children).toBe('Nothing newer has come in since then.');
      }
      // The earlier answer isn't here: the message stays readable as it was written.
      expect(screen.findByTestId('discussion-earlier-answer-a4')).toBeNull();
      await press(screen, 'discussion-earlier-answer-a2-quote');
      expect(routerPush).toHaveBeenCalledWith(expect.stringContaining('messageId=a1'));

      await press(screen, 'discussion-earlier-answer-a2-look-again');
      await press(screen, 'discussion-earlier-answer-a2-look-again');
      expect(screen.findByTestId('discussion-earlier-answer-a2-look-again-failure')).not.toBeNull();
      const sent = repositoryReply.mock.calls as unknown as Array<[Record<string, unknown>]>;
      expect(sent).toHaveLength(2);
      expect(sent[1]![0]).toEqual(sent[0]![0]);
      expect(sent[0]![0]).toMatchObject({ discussionId: 'discussion-a', replyTarget: { kind: 'message', messageId: 'a2' },
        content: { parts: [{ t: 'mention', participant: { kind: 'session', sessionId: 'session-a' } }, { t: 'text' }] } });

      thread.messages = [...thread.messages, asked('again', 12, 'Please look at this again.', 'a2')] as typeof original;
      await screen.update(<DiscussionDetailsView {...view.props} />);
      expect(screen.findByTestId('discussion-earlier-answer-a2-quote')).not.toBeNull();
      expect(screen.findByTestId('discussion-earlier-answer-a2-look-again')).toBeNull();
      // What was asked again quotes that answer by its words, never by its link.
      expect(screen.findByTestId('discussion-reply-quote-again.text')?.props.children).toMatch(/^I answered that before\s+Nothing newer has come in since then\.$/u);
      expect(screen.findByTestId('discussion-earlier-answer-a3-look-again')).not.toBeNull();
    } finally {
      thread.messages = original;
      repositoryReply.mockClear();
    }
  });

  it('keeps the message and shows the removed file as a tombstone beside an available attachment', async () => {
    const messages = snapshot.threads['discussion-a'].messages;
    const message = messages[0]!;
    const removedId = '762847e4-14cb-45c2-9e3a-06db902a417a';
    const liveId = '63d77628-40c9-48c5-93f6-d197c2783ad5';
    const file = (id: string, name: string) => ({
      t: 'attachment' as const,
      attachment: {
        kind: 'file' as const, id, name,
        file: { blobId: id, mime: 'text/plain', sizeBytes: 3, sha256: 'a'.repeat(64) },
      },
    });
    messages[0] = {
      ...message,
      content: { v: 1, parts: [{ t: 'text', text: 'The message stays' }, file(removedId, 'old.txt'), file(liveId, 'kept.txt')] },
      removedAttachments: [{ blobId: removedId, removedByAccountId: 'viewer' }],
    };
    try {
      const screen = await renderScreen(
        <DiscussionDetailsView target={{
          kind: 'discussion', address: { serverId: 'srv_discussion_selection_a' }, discussionId: 'discussion-a',
        }} active />,
      );
      try {
        const summary = screen.getTextContent();
        expect(summary).toContain('The message stays');
        expect(summary).toContain('old.txt');
        expect(summary).toContain('kept.txt');
        expect(summary).toContain('Attachment removed');
      } finally {
        await screen.unmount();
      }
    } finally {
      messages[0] = message;
    }
  });

  it('shows the captured Doc passage in the real Doc-origin new Discussion draft', async () => {
    draftState.passage = captureDocPassageV1({
      ref: { kind: 'doc', artifactId: 'runbook', serverId: 'srv_discussion_selection_a' },
      revision: { headerVersion: 2, bodyVersion: 4 },
      source: 'Repeated passage. Selected passage.',
      range: { start: 18, end: 35 },
    });
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{ kind: 'new', address: { serverId: 'srv_discussion_selection_a' } }}
        active
      />,
    );
    // The passage is a composer badge, as a Session's context items are: it opens its Doc and can be dropped.
    expect(screen.findByTestId('discussion-draft-passage-quote')).toBeNull();
    const badge = readComposerBadge('discussion-composer-passage');
    expect(badge.label).toBe(draftState.passage.quote);
    draftState.setPassage.mockClear();
    routerPush.mockClear();
    await act(async () => { badge.onPress?.(); });
    expect(routerPush).toHaveBeenCalledWith('/artifacts/runbook?serverId=srv_discussion_selection_a');
    await act(async () => { badge.onRemove?.(); });
    expect(draftState.setPassage).toHaveBeenCalledWith(null);
  });

  it('shows the passage a thread is being re-attached to above its composer and lets the person drop it', async () => {
    draftState.passage = captureDocPassageV1({
      ref: { kind: 'doc', artifactId: 'runbook', serverId: 'srv_discussion_selection_a' },
      revision: { headerVersion: 2, bodyVersion: 5 },
      source: 'A reworded passage.',
      range: { start: 0, end: 19 },
    });
    draftState.setPassage.mockClear();
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );
    expect(screen.findByTestId('discussion-draft-passage-quote')).toBeNull();
    const badge = readComposerBadge('discussion-composer-passage');
    expect(badge.label).toBe(draftState.passage.quote);
    await act(async () => { badge.onPress?.(); });
    expect(routerPush).toHaveBeenCalledWith('/artifacts/runbook?serverId=srv_discussion_selection_a');
    await act(async () => { badge.onRemove?.(); });
    expect(draftState.setPassage).toHaveBeenCalledWith(null);
  });

  it('quotes a passage once where its thread starts, not again on each reply about it', async () => {
    const messages = snapshot.threads['discussion-a'].messages;
    const [first, second] = [messages[0]!, messages[1]!];
    const ref = {
      kind: 'doc' as const,
      artifactId: 'runbook',
      serverId: 'srv_discussion_selection_a',
    };
    const passage = captureDocPassageV1({
      ref,
      revision: { headerVersion: 1, bodyVersion: 1 },
      source: 'The original passage.',
      range: { start: 0, end: 21 },
    });
    messages[0] = {
      ...first,
      content: DiscussionMessageContentV1Schema.parse({
        kind: 'doc_passage_comment',
        passage,
        content: { v: 1, parts: [{ t: 'text', text: 'Review this passage.' }] },
      }),
    };
    messages[1] = {
      ...second,
      content: DiscussionMessageContentV1Schema.parse({
        kind: 'doc_edit_proposal',
        proposal: {
          target: passage,
          baseRevision: passage.revision,
          before: passage.quote,
          after: 'A revised passage.',
          reason: 'Clarify.',
        },
      }),
    };
    const anchor = snapshot.threads['discussion-a'].summary.anchor;
    snapshot.threads['discussion-a'].summary.anchor = { kind: 'doc', doc: { ref, revision: passage.revision } };
    try {
      const screen = await renderScreen(
        <DiscussionDetailsView
          target={{
            kind: 'discussion',
            address: { serverId: 'srv_discussion_selection_a' },
            discussionId: 'discussion-a',
          }}
          active
        />,
      );
      expect(
        screen.findByTestId(`discussion-reply-quote-${first.id}.text`)?.props
          .children,
      ).toBe(passage.quote);
      await press(screen, `discussion-reply-quote-${first.id}`);
      expect(routerPush).toHaveBeenCalledWith('/artifacts/runbook?thread=discussion-a&serverId=srv_discussion_selection_a');
      expect(
        screen.findByTestId(`discussion-reply-quote-${second.id}`),
      ).toBeNull();
      expect(
        screen.findByTestId(`discussion-proposal-${second.id}`),
      ).not.toBeNull();
    } finally {
      snapshot.threads['discussion-a'].summary.anchor = anchor;
      messages[0] = first;
      messages[1] = second;
    }
  });

  it('cold-mounts an accepted receipt as moved on after the accepted Doc is edited again', async () => {
    activeScope?.dispose();
    activeScope = null;
    const artifacts = createArtifactStoreBoundary({
      ownerAccountId: () => 'viewer',
      encryptionMode: 'plain',
    });
    artifacts.replaceStoredRow(createPlainArtifactHttpFixture({
      id: 'runbook',
      title: 'Runbook',
      isDecrypted: true,
      header: { kind: 'markdown', title: 'Runbook' },
      rawHeader: { kind: 'markdown', title: 'Runbook' },
      body: 'A later normal edit.',
      headerVersion: 2,
      bodyVersion: 3,
      seq: 3,
      createdAt: 1,
      updatedAt: 3,
      access: 'owner',
      storageMode: 'plain',
    }, 'viewer'));
    const served = await serveActionHomes({
      homes: [{
        key: 'discussion',
        serverUrl: 'https://discussion-cold-accepted-receipt.test',
        accountId: 'viewer',
        currentAccount: true,
      }],
      route: async (request) => {
        if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
          return Response.json(createRootLayoutFeaturesResponse());
        }
        return await artifacts.handle(`${request.path}${request.url.search}`, {
          method: request.method,
          headers: request.headers,
          ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
          signal: request.signal,
        }) ?? undefined;
      },
    });
    const serverId = served.homes.discussion!.id;
    const messages = snapshot.threads['discussion-a'].messages;
    const originalMessages = [...messages];
    const original = messages[1]!;
    const acceptedRevision = { headerVersion: 1, bodyVersion: 2 };
    const baseRevision = { headerVersion: 1, bodyVersion: 1 };
    const acceptedDecision = DocEditDecisionResultV1Schema.parse({
      proposalRef: {
        kind: 'discussion',
        discussion: { serverId, discussionId: 'discussion-a' },
        messageId: original.id,
      },
      docEditProposalDispositionV1: {
        state: 'accepted',
        acceptedRevision,
        decidedBy: { accountId: 'viewer', atMs: 2 },
      },
    });
    const passage = captureDocPassageV1({
      ref: { kind: 'doc', artifactId: 'runbook', serverId },
      revision: baseRevision,
      source: 'Before accepted edit.',
      range: { start: 0, end: 21 },
    });
    const { messageRef: _messageRef, ...opened } = original;
    void _messageRef;
    const accepted = openedMessage({
      ...opened,
      content: DiscussionMessageContentV1Schema.parse({
        kind: 'doc_edit_proposal',
        proposal: {
          target: passage,
          baseRevision,
          before: passage.quote,
          after: 'After accepted edit.',
          reason: 'Clarify.',
        },
      }),
      docEditProposalDispositionV1: acceptedDecision.docEditProposalDispositionV1,
    }, serverId);
    snapshot.threads['discussion-a'].messages = [accepted];
    getStorage().getState().deleteArtifact('runbook');
    expect(getStorage().getState().artifacts.runbook).toBeUndefined();
    try {
      const screen = await renderScreen(
        <DiscussionDetailsView
          target={{
            kind: 'discussion',
            address: { serverId },
            discussionId: 'discussion-a',
          }}
          active
        />,
      );
      const firstMountUndo = screen.findByTestId(`discussion-proposal-${accepted.id}.undo`);
      const item = (transcriptProps.current?.data as readonly { kind: string; message?: { id: string } }[])
        .find((candidate) => candidate.kind === 'human_message' && candidate.message?.id === accepted.id);
      if (!item) throw new Error('Expected the accepted proposal row');
      await act(async () => {
        (transcriptProps.current?.onViewableItemsChanged as (input: unknown) => void)({
          viewableItems: [{ isViewable: true, item }],
        });
      });
      await vi.waitFor(() => expect(served.requests.some((request) =>
        request.method === 'GET' && request.path === '/v1/artifacts/runbook')).toBe(true));
      await vi.waitFor(() => expect(
        screen.findByTestId(`discussion-proposal-${accepted.id}.undoConflict`),
      ).not.toBeNull());
      expect(served.requests.filter((request) =>
        request.method === 'GET' && request.path === '/v1/artifacts/runbook')).toHaveLength(1);
      expect(firstMountUndo).toBeNull();
      expect(screen.findByTestId(`discussion-proposal-${accepted.id}.undo`)).toBeNull();
      expect(screen.findByTestId(`discussion-proposal-${accepted.id}.undoConflict.open`)).not.toBeNull();
    } finally {
      snapshot.threads['discussion-a'].messages = originalMessages;
      await served.dispose();
    }
  });

  it.each(['doc_passage_comment', 'doc_edit_proposal'] as const)(
    'keeps the original passage basis visible for opened %s content',
    async (kind) => {
      const messages = snapshot.threads['discussion-a'].messages;
      const original = messages[0]!;
      const passage = captureDocPassageV1({
        ref: { kind: 'doc', artifactId: 'runbook', serverId: 'srv_discussion_selection_a' },
        revision: { headerVersion: 2, bodyVersion: 4 },
        source: 'The original passage.',
        range: { start: 0, end: 21 },
      });
      const content = DiscussionMessageContentV1Schema.parse(
        kind === 'doc_passage_comment'
          ? {
              kind,
              passage,
              content: {
                v: 1,
                parts: [{ t: 'text', text: 'Review this passage.' }],
              },
            }
          : {
              kind,
              proposal: {
                target: passage,
                baseRevision: passage.revision,
                before: passage.quote,
                after: 'A revised passage.',
                reason: 'Clarify the text.',
              },
            },
      );
      messages[0] = { ...original, content };
      try {
        const screen = await renderScreen(
          <DiscussionDetailsView
            target={{
              kind: 'discussion',
              address: { serverId: 'srv_discussion_selection_a' },
              discussionId: 'discussion-a',
            }}
            active
          />,
        );
        expect(
          screen.findByTestId(`discussion-reply-quote-${original.id}.text`)
            ?.props.children,
        ).toBe(passage.quote);
      } finally {
        messages[0] = original;
      }
    },
  );

  it.each([false, true])('shows a quoted Session answer as that Session\'s words, not as the person who posted it (with a question: %s)', async (asks) => {
    const messages = snapshot.threads['discussion-a'].messages;
    const [first, reply] = [messages[0]!, messages[1]!];
    snapshot.threads['discussion-a'].summary.anchor = { kind: 'session', sessionId: 'session-a', messageId: 'answer' };
    messages[0] = { ...first, content: { v: 1, parts: [{ t: 'text', text: 'Worker one is done.' },
      ...(asks ? [{ t: 'text' as const, text: 'Is that enough?' }] : [])] } };
    messages[1] = { ...reply, replyTarget: { kind: 'message', messageId: first.id } };
    try {
      const screen = await renderScreen(<DiscussionDetailsView active target={{ kind: 'discussion',
        address: { serverId: 'srv_discussion_selection_a' }, discussionId: 'discussion-a' }} />);
      const texts = (testID: string) => screen.findByTestId(testID)?.findAll(node => typeof node.props?.children === 'string')
        .map(node => node.props.children).join(' | ') ?? null;
      const quoted = texts(`session-discussion-quoted-answer-${first.id}`);
      const session = t('session.collaboration.discussion.heldParticipant');
      expect(quoted).toContain(session);
      expect(quoted).not.toContain('Is that enough?');
      expect(screen.findByTestId(`session-discussion-message-content-${first.id}-remark`) !== null).toBe(asks);
      // A reply names the Session when it answers the quoted words alone, the person when they also asked something.
      const parent = texts(`discussion-reply-quote-${reply.id}`);
      expect(parent?.includes(session)).toBe(!asks);
    } finally {
      messages[0] = first;
      messages[1] = reply;
    }
  });

  it('retains selected messages when its optional Session anchor disappears', async () => {
    const target = {
      kind: 'discussion' as const,
      address: { serverId: 'srv_discussion_selection_a' },
      discussionId: 'discussion-a',
    };
    const screen = await renderScreen(
      <DiscussionDetailsView target={target} active />,
    );
    await selectMessage(screen, 'message-a');
    expect(screen.findByTestId('transcript-selection-toolbar')).not.toBeNull();

    snapshot.threads['discussion-a'].summary.anchor = null;
    await screen.update(<DiscussionDetailsView target={target} active />);
    expect(composerProps.current?.disabled).toBe(false);
    await press(screen, 'transcript-selection-copy');
    expect(clipboard).toHaveBeenCalledWith('**Alice:**\n\nCheck this@Bob');
    expect(pane.closeDetails).not.toHaveBeenCalled();
  });

  it('starts a thread with more history on the transcript\'s shared Load older continuation', async () => {
    const thread = snapshot.threads['discussion-a'] as { hasMoreOlder: boolean };
    thread.hasMoreOlder = true;
    try {
      await renderScreen(
        <DiscussionDetailsView
          target={{
            kind: 'discussion',
            address: { serverId: 'srv_discussion_selection_a' },
            discussionId: 'discussion-a',
          }}
          active
        />,
      );
      // The thread's visual top (the list header on the desktop's oldest-first list) is its first item.
      const top = await renderScreen(<>{transcriptProps.current?.header as React.ReactNode}</>);
      expect(top.findByTestId('transcript.olderLoad.continue')).toBeTruthy();
      await top.pressByTestIdAsync('transcript.olderLoad.continue.action');
      expect(repositoryLoadOlder).toHaveBeenCalledWith('discussion-a');
    } finally {
      thread.hasMoreOlder = false;
    }
  });

  it('exposes the conversation title as the details heading', async () => {
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );

    expect(
      screen.findByTestId('session-discussion-header.title')?.props
        .accessibilityRole,
    ).toBe('header');
  });

  it('presents recent authors, quiet lifecycle actions, producer-aware groups, and accessible timestamps', async () => {
    const { sessionListRuntimeClock } = await import('@/hooks/session/sessionListRuntimeClock');
    const messages = snapshot.threads['discussion-a']
      .messages as unknown as Array<
      (typeof snapshot.threads)['discussion-a']['messages'][number]
    >;
    const firstMessage = messages[0]!;
    messages[0] = { ...firstMessage, createdAt: sessionListRuntimeClock.getNowMs() - 270_000 };
    messages.push({
      ...messages[1]!,
      id: 'message-agent-followup',
      seq: 3,
      content: { v: 1, parts: [{ t: 'text', text: 'Agent follow-up' }] },
      createdAt: 3,
    });
    try {
      const screen = await renderScreen(
        <DiscussionDetailsView
          target={{
            kind: 'discussion',
            address: { serverId: 'srv_discussion_selection_a' },
            discussionId: 'discussion-a',
          }}
          active
        />,
      );

      expect(
        screen.findByTestId('session-discussion-message-group-start-message-a'),
      ).not.toBeNull();
      expect(
        screen.findByTestId(
          'session-discussion-message-group-start-message-agent',
        ),
      ).not.toBeNull();
      expect(
        screen.findByTestId(
          'session-discussion-message-group-continuation-message-agent-followup',
        ),
      ).not.toBeNull();
      // One header per author group: a continuation carries no second name or time.
      expect(
        screen.findByTestId(
          'session-discussion-message-actor-message-agent-followup',
        ),
      ).toBeNull();
      expect(
        screen.findByTestId(
          'session-discussion-message-timestamp-message-agent-followup',
        ),
      ).toBeNull();

      const timestamp = screen.findByTestId(
        'session-discussion-message-timestamp-message-a',
      );
      expect(timestamp?.props.accessibilityRole).toBe('text');
      expect(timestamp?.props.children).toBe('4m');
      expect(timestamp?.props.accessibilityLabel).toBe('4 minutes ago');

      expect(
        screen.findByTestId('session-discussion-actions-menu'),
      ).not.toBeNull();
      expect(dropdownProps.current?.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'rename',
            title: 'Rename Discussion',
          }),
          expect.objectContaining({
            id: 'archive',
            title: 'Archive Discussion',
          }),
        ]),
      );
      expect(
        screen.tree.findAll(
          (item) => item.props?.accessibilityLabel === 'Rename Discussion',
        ),
      ).toHaveLength(0);
      expect(
        screen.tree.findAll(
          (item) => item.props?.accessibilityLabel === 'Archive Discussion',
        ),
      ).toHaveLength(0);
      await act(async () => {
        (dropdownProps.current?.onSelect as (itemId: string) => void)(
          'archive',
        );
      });
      expect(repositoryArchive).toHaveBeenCalledWith('discussion-a');
    } finally {
      messages.pop();
      messages[0] = firstMessage;
    }
  });

  it('keeps rename text and presents typed unknown/refusal outcomes until the next lifecycle success', async () => {
    repositoryRename
      .mockResolvedValueOnce({ kind: 'failed', errorCode: 'outcome_unknown' })
      .mockResolvedValueOnce({
        kind: 'failed',
        errorCode: 'discussion_manage_denied',
      })
      .mockResolvedValueOnce({ kind: 'succeeded', value: {} });
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );

    act(() => {
      (dropdownProps.current?.onSelect as (itemId: string) => void)('rename');
    });
    const input = screen.findByTestId('session-discussion-rename-input');
    act(() => input?.props.onChangeText('Still editing'));
    const save = screen.find(
      (item) =>
        item.props?.accessibilityLabel === 'Save' &&
        typeof item.props.onPress === 'function',
    );
    await act(async () => {
      await save.props.onPress();
    });

    expect(
      screen.findByTestId('session-discussion-rename-input')?.props.value,
    ).toBe('Still editing');
    expect(screen.getTextContent()).toContain('Please try again');
    expect(screen.getTextContent()).not.toContain(
      'Conversations could not be loaded.',
    );

    await act(async () => {
      await save.props.onPress();
    });
    expect(
      screen.findByTestId('session-discussion-rename-input')?.props.value,
    ).toBe('Still editing');
    expect(screen.getTextContent()).toContain('Permission denied');
    expect(screen.getTextContent()).not.toContain(
      'Conversations could not be loaded.',
    );

    await act(async () => {
      await save.props.onPress();
    });
    expect(screen.getTextContent()).not.toContain('Permission denied');
    expect(screen.findByTestId('session-discussion-rename-input')).toBeNull();
  });

  it('binds details repository lifetime to the exact Session Home rather than the active Home', async () => {
    const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
    const exactHome = await resolveServerCredentialAccountScope('srv_discussion_selection_b');
    if (exactHome.kind !== 'bound') throw new Error('The saved Discussion Home must have real credentials');
    await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_b' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );

    expect(repositoryOptions.current).toEqual(
      expect.objectContaining({
        scope: { serverId: 'srv_discussion_selection_b', accountId: 'viewer-b' },
        address: { serverId: 'srv_discussion_selection_b' },
        accountLifetime: expect.objectContaining({
          scope: { serverId: 'srv_discussion_selection_b', accountId: 'viewer-b' },
          credentialKey: exactHome.credentialKey,
          isCurrent: expect.any(Function),
          onRetire: expect.any(Function),
        }),
      }),
    );
    expect((repositoryOptions.current?.accountLifetime as { isCurrent(): boolean }).isCurrent()).toBe(true);
  });

  it('creates with an optional title derived from the first nonempty message line', async () => {
    draftState.text = '\n  Release status  \nPlease review';
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{ kind: 'new', address: { serverId: 'srv_discussion_selection_a' } }}
        active
      />,
    );

    expect(composerProps.current?.disabled).toBe(false);
    await act(async () => {
      await (
        composerProps.current?.onSend as (content: unknown) => Promise<void>
      )({ v: 1, parts: [{ t: 'text', text: draftState.text }] });
    });
    expect(repositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Release status' }),
    );
    expect(screen.findByTestId('session-discussion-title')).not.toBeNull();
  });

  it('keeps a mention-only first message as a draft until the user supplies a title', async () => {
    draftState.text = '@Alex';
    draftState.mentions = [{ start: 0, end: 5, accountId: 'account-a' }];
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{ kind: 'new', address: { serverId: 'srv_discussion_selection_a' } }}
        active
      />,
    );

    await act(async () => {
      await (
        composerProps.current?.onSend as (content: unknown) => Promise<void>
      )({
        v: 1,
        parts: [
          {
            t: 'mention',
            participant: { kind: 'account', accountId: 'account-a' },
          },
        ],
      });
    });

    expect(repositoryCreate).not.toHaveBeenCalled();
    expect(
      screen.findByTestId('session-discussion-title-required')?.props.children,
    ).toBe('Add a title to start this Discussion.');
    expect((composerProps.current?.value as { text: string }).text).toBe(
      '@Alex',
    );
  });

  it('opens a linked execution Run through the canonical Run Details command', async () => {
    activity.subagents = [
      {
        id: 'execution_run:run-linked',
        kind: 'execution_run',
        status: 'running',
        display: { title: 'Linked run' },
        transcript: {},
        runRef: {
          runId: 'run-linked',
          launchOrigin: {
            kind: 'discussion',
            serverId: 'srv_discussion_selection_a',
            discussionId: 'discussion-a',
            messageIds: ['message-a'],
          },
        },
        recipient: null,
        capabilities: {
          canOpen: true,
          canSend: false,
          canStop: false,
          canLaunchChild: false,
          canDelete: false,
          canOpenAdvancedRun: true,
        },
        timestamps: {},
      },
    ];
    activity.readExecutionRunEntry.mockReturnValue({
      id: 'execution_run:run-linked',
      kind: 'execution_run',
      status: 'running',
      title: 'Linked run',
      metaDetail: null,
      startedAtMs: 1,
      endedAtMs: null,
      provenance: 'local',
      detailState: 'loaded',
      parentId: null,
      runId: 'run-linked',
      sidechainId: null,
      subagentId: 'execution_run:run-linked',
      attentionKinds: [],
    });
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );

    await press(screen, 'session-discussion-agent-activity:run-linked');
    expect(pane.openDetailsTab).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'executionRun',
        resource: { kind: 'executionRun', runId: 'run-linked', sessionId: 'session-a' },
      }),
      { intent: 'preview' },
    );
  });

  it('selects a trusted Agent-posted row with its Session label and Via Agent attribution, and keeps Run cards ineligible', async () => {
    activity.subagents = [
      {
        id: 'execution_run:run-linked',
        kind: 'execution_run',
        status: 'running',
        display: { title: 'Linked run' },
        transcript: {},
        runRef: {
          runId: 'run-linked',
          launchOrigin: {
            kind: 'discussion',
            serverId: 'srv_discussion_selection_a',
            discussionId: 'discussion-a',
            messageIds: ['message-a'],
          },
        },
        recipient: null,
        capabilities: {
          canOpen: true,
          canSend: false,
          canStop: false,
          canLaunchChild: false,
          canDelete: false,
          canOpenAdvancedRun: true,
        },
        timestamps: {},
      },
    ];
    activity.readExecutionRunEntry.mockReturnValue({
      id: 'execution_run:run-linked',
      kind: 'execution_run',
      status: 'running',
      title: 'Linked run',
      metaDetail: null,
      startedAtMs: 1,
      endedAtMs: null,
      provenance: 'local',
      detailState: 'loaded',
      parentId: null,
      runId: 'run-linked',
      sidechainId: null,
      subagentId: 'execution_run:run-linked',
      attentionKinds: [],
    });
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );

    // A Run activity card is a resource reference, never a selectable message.
    expect(
      screen.tree.findAll(
        (item) =>
          typeof item.props?.testID === 'string' &&
          item.props.testID.startsWith('session-discussion-select-run'),
      ),
    ).toHaveLength(0);

    await selectMessage(screen, 'message-agent');
    await press(screen, 'transcript-selection-copy');
    expect(clipboard).toHaveBeenCalledWith(
      '**Session participant · Via Agent:**\n\nAgent result',
    );
    expect(clipboard.mock.calls[0]?.[0]).not.toContain('Assistant');
    expect(clipboard.mock.calls[0]?.[0]).not.toContain('account-private-123');

    await press(screen, 'session-discussion-selection-ask-agent');
    expect(pane.openDetailsTab).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'executionRunLauncher',
        resource: expect.objectContaining({
          initialInstructions: '**Session participant · Via Agent:**\n\nAgent result',
          source: expect.objectContaining({
            kind: 'discussion',
            serverId: 'srv_discussion_selection_a',
            discussionId: 'discussion-a',
            messageIds: ['message-agent'],
          }),
        }),
      }),
      expect.objectContaining({ intent: 'preview' }),
    );
  });

  it('on a phone keeps no invisible action slot: the ⋯ ends the speaker line and holds Reply (UI refinements 21:36Z, F6)', async () => {
    deviceType.current = 'phone';
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );
    // The body takes the row's full width: nothing reserves the trailing column on a phone.
    expect(screen.findByTestId('session-discussion-select-slot-message-a')).toBeNull();
    expect(screen.findByTestId('session-discussion-reply-message-a')).toBeNull();
    const more = screen.findByTestId('session-discussion-message-more-message-a');
    expect(more).not.toBeNull();
    const menu = dropdownProps.byKey.get('session-discussion-message-menu-message-a') as { items: ReadonlyArray<{ id: string }> } | undefined;
    expect(menu?.items.map(item => item.id)).toContain('reply');
  });

  it('keeps the select mark out of the reading until a fine pointer hovers the row or selection mode starts', async () => {
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );
    const slotRevealed = (messageId: string) => {
      const slot = screen.findByTestId(
        `session-discussion-select-slot-${messageId}`,
      );
      const style = [slot?.props.style]
        .flat(Infinity)
        .reduce<Record<string, unknown>>(
          (all, part) => ({ ...all, ...(part ?? {}) }),
          {},
        );
      return style.pointerEvents !== 'none';
    };
    expect(slotRevealed('message-a')).toBe(false);
    expect(slotRevealed('message-agent')).toBe(false);

    const row = screen.findByTestId(
      'session-discussion-message-group-start-message-a',
    );
    await act(async () => {
      row?.props.onPointerEnter();
    });
    expect(slotRevealed('message-a')).toBe(true);
    expect(slotRevealed('message-agent')).toBe(false);
    await act(async () => {
      row?.props.onPointerLeave();
    });
    expect(slotRevealed('message-a')).toBe(false);

    // Once selecting, every eligible row carries its mark.
    await selectMessage(screen, 'message-a');
    expect(slotRevealed('message-agent')).toBe(true);
  });

  it('offers Save as decision on a committed message and opens the sheet for that exact message', async () => {
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );
    expect(screen.findByTestId('save-memory-decision')).toBeNull();
    // A message's actions are Reply plus one ⋯ (CR5): nothing else sits beside them on the row.
    expect(screen.findByTestId('session-discussion-reply-message-a')).not.toBeNull();
    expect(screen.findByTestId('session-discussion-save-decision-message-a')).toBeNull();
    expect(screen.findByTestId('session-discussion-select-message-a')).toBeNull();
    expect(((dropdownProps.byKey.get('session-discussion-message-menu-message-a')?.items ?? []) as ReadonlyArray<{ id: string }>)
      .map((item) => item.id)).toEqual(['saveDecision', 'select']);
    await chooseMenuItem('saveDecision', 'session-discussion-message-menu-message-a');
    expect(screen.findByTestId('save-memory-decision')).toBeTruthy();
    expect(
      screen.findByTestId('save-memory-decision.text')?.props.value,
    ).toContain('Check this');
  });

  it('mounts row selection, copies canonical labeled text, and opens the interactive Agent draft', async () => {
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );

    expect(
      screen.findAllByType('EnrichedMarkdownText')[0]?.props.markdown,
    ).toBe('Check this[Bob](happier-ref:account:mention-private-456)');
    expect(
      screen.findByTestId('session-discussion-message-actor-message-a')?.props
        .children,
    ).toBe('Alice');
    expect(
      screen.findByTestId('session-discussion-message-actor-message-agent')
        ?.props.children,
    ).toBe('Session participant');
    expect(
      screen.findByTestId('session-discussion-message-producer-message-agent')
        ?.props.children,
    ).toBe('Via Agent');

    await selectMessage(screen, 'message-a');
    await press(screen, 'transcript-selection-copy');
    expect(clipboard).toHaveBeenCalledWith('**Alice:**\n\nCheck this@Bob');
    expect(clipboard.mock.calls[0]?.[0]).not.toContain('account-private-123');

    // One primary (Ask an agent) beside Copy; Send to session waits under the bar's ⋯ (CR5).
    expect(screen.findByTestId('session-discussion-selection-ask-agent')).not.toBeNull();
    expect(screen.findByTestId('transcript-selection-send')).toBeNull();
    expect([...dropdownProps.byKey.values()].some((menu) => ((menu.items ?? []) as ReadonlyArray<{ id: string }>)
      .some((item) => item.id === 'send'))).toBe(true);

    await press(screen, 'session-discussion-selection-ask-agent');
    expect(pane.openDetailsTab).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'executionRunLauncher',
        resource: expect.objectContaining({
          kind: 'executionRunLauncher',
          mode: 'conversation',
          initialInstructions: '**Alice:**\n\nCheck this@Bob',
          source: expect.objectContaining({
            kind: 'discussion',
            serverId: 'srv_discussion_selection_a',
            discussionId: 'discussion-a',
            messageIds: ['message-a'],
            draftCorrelationId: expect.any(String),
          }),
        }),
      }),
      { intent: 'preview', start: true },
    );
  });

  it('signs every Agent answer as its own Session: the title when it has one, otherwise its Agent', async () => {
    // A Workflow-spawned reviewer answers with no person's request stamped on it; it is still not the
    // Account owner speaking.
    const titled = createSessionFixture({
      id: 'session-a',
      serverId: 'srv_discussion_selection_a',
    });
    getStorage().setState({
      sessions: {
        [titled.id]: {
          ...titled,
          metadata: { ...titled.metadata!, name: 'Fresh reviewer 1' },
        },
      },
    });
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );
    expect(
      screen.findByTestId('session-discussion-message-actor-message-agent')
        ?.props.children,
    ).toBe('Fresh reviewer 1');
    expect(
      screen.findByTestId('session-discussion-message-producer-message-agent')
        ?.props.children,
    ).toBe('Via Agent');

    await act(async () => {
      getStorage().getState().applySettingsLocal({ sessionListHiddenTagIdsWhileRecording: { 'srv_discussion_selection_a': ['private'] } });
      getStorage().getState().setSessionTagAssignmentsOptimistic('srv_discussion_selection_a', titled.id, ['private']);
      setScreenSharingPrivacyActive(true);
    });
    expect(screen.findByTestId('session-discussion-message-actor-message-agent')?.props.children).toBe('Session participant');
    await act(async () => setScreenSharingPrivacyActive(false));
    expect(screen.findByTestId('session-discussion-message-actor-message-agent')?.props.children).toBe('Fresh reviewer 1');

    // Untitled no-folder Session: its Agent names it, never the generic "New chat".
    await act(async () => {
      getStorage().setState({
        sessions: {
          [titled.id]: {
            ...titled,
            metadata: {
              ...titled.metadata!,
              flavor: 'codex',
              sessionDirectoryV1: { v: 1, kind: 'managed' },
            },
          },
        },
      });
    });
    expect(
      screen.findByTestId('session-discussion-message-actor-message-agent')
        ?.props.children,
    ).toBe('Codex');
  });

  it.each([
    { name: 'returned by Home', returned: true, asker: 'session-a' },
    { name: 'not returned by Home', returned: false, asker: 'session-a' },
    { name: 'followed, but asked by another Session', returned: true, asker: 'session-other' },
  ])('shows an answer Home gave back to the asking Session as sent and keeps the button for others ($name)', async ({ returned, asker }) => {
    const messages = snapshot.threads['discussion-a']
      .messages as unknown as Array<
      (typeof snapshot.threads)['discussion-a']['messages'][number]
    >;
    const agent = messages[1]!;
    const { messageRef: _agentRef, ...base } = agent;
    messages[1] = openedMessage({ ...base, producerV1: { v: 1, kind: 'agent', sessionId: asker } });
    messages.push(openedMessage({
      ...base,
      id: 'message-answer',
      seq: 3,
      createdAt: 3,
      replyTarget: { kind: 'message', messageId: 'message-agent' },
      producerV1: { v: 1, kind: 'agent', sessionId: 'session-reviewer',
        replyReturn: { serverId: 'srv_discussion_selection_a', requestLocalId: 'request-a', outcome: 'answer' },
        actionRequestAttributionV1: { requestRef: 'request-ref', requester: { serverId: 'srv_discussion_selection_a', accountId: 'viewer' },
          persona: { serverId: 'srv_discussion_selection_a', sessionId: 'session-reviewer' }, origin: null } },
      ...(returned ? { addressingV1: { throughSeq: 3, participantSessionIds: ['session-a'], watcherSessionIds: ['session-a'] } } : {}),
      content: { v: 1, parts: [{ t: 'text', text: 'Take the smaller change' }] },
    }));
    const settled = returned && asker === 'session-a';
    try {
      const screen = await renderScreen(
        <DiscussionDetailsView
          target={{
            kind: 'discussion',
            address: { serverId: 'srv_discussion_selection_a' },
            discussionId: 'discussion-a',
          }}
          active
        />,
      );
      expect(screen.findByTestId('discussion-reply-send:message-answer:receipt') !== null).toBe(settled);
      expect(screen.findByTestId('discussion-reply-send:message-answer:send') !== null).toBe(!settled);
      const menu = dropdownProps.byKey.get('session-discussion-message-menu-message-answer');
      expect(((menu?.items ?? []) as ReadonlyArray<{ id: string }>).some(({ id }) => id === 'send')).toBe(settled);
      // The Agent wrote the question; the person only approved it.
      expect(screen.findByTestId('session-discussion-message-attribution-message-answer')).toBeNull();
    } finally {
      messages.pop();
      messages[1] = agent;
    }
  });

  it('leaves Open run to the Run itself: neither a Session answer in a Workflow round nor the Workflow\'s own result repeats it', async () => {
    const messages = snapshot.threads['discussion-a']
      .messages as unknown as Array<
      (typeof snapshot.threads)['discussion-a']['messages'][number]
    >;
    const agent = messages[1]!;
    const { messageRef: _agentRef, ...base } = agent;
    const round = {
      runId: 'run-w',
      invocationRecordId: 'invocation-w',
      invocationAttempt: '0',
    };
    messages[1] = openedMessage({
      ...base,
      producerV1: {
        v: 1,
        kind: 'agent',
        sessionId: 'session-a',
        runId: 'run-w',
        replyReturn: {
          serverId: 'srv_discussion_selection_a',
          requestLocalId: 'request-w',
          outcome: 'answer',
          workflow: round,
        },
      },
    });
    messages.push(
      openedMessage({
        ...base,
        id: 'message-workflow',
        seq: 3,
        createdAt: 3,
        producerV1: {
          v: 1,
          kind: 'workflow',
          ...round,
          execution: {
            kind: 'action',
            actionId: 'workflow.discussion.round.project',
          },
          outcome: 'answer',
        },
        content: { v: 1, parts: [{ t: 'text', text: 'Workflow result' }] },
      }),
    );
    try {
      const screen = await renderScreen(
        <DiscussionDetailsView
          target={{
            kind: 'discussion',
            address: { serverId: 'srv_discussion_selection_a' },
            discussionId: 'discussion-a',
          }}
          active
        />,
      );
      // The run's header carries Open run; the result it published reads as the message it is.
      expect(
        screen.findByTestId(
          'session-discussion-workflow-open-message-workflow',
        ),
      ).toBeNull();
      expect(
        screen.findByTestId('session-discussion-workflow-open-message-agent'),
      ).toBeNull();
      // The Run stands for what its answers read; none of them repeats a line about it.
      expect(
        screen.findByTestId('session-discussion-message-cutoff-message-agent'),
      ).toBeNull();
    } finally {
      messages.pop();
      messages[1] = agent;
    }
  });

  it('gives each speaker its own face: a person their avatar, an Agent answer its Agent mark, a Workflow result the Run mark', async () => {
    const messages = snapshot.threads['discussion-a']
      .messages as unknown as Array<
      (typeof snapshot.threads)['discussion-a']['messages'][number]
    >;
    const agent = messages[1]!;
    const { messageRef: _agentRef, ...base } = agent;
    const round = {
      runId: 'run-w',
      invocationRecordId: 'invocation-w',
      invocationAttempt: '0',
    };
    messages.push(
      openedMessage({
        ...base,
        id: 'message-workflow',
        seq: 3,
        createdAt: 3,
        producerV1: {
          v: 1,
          kind: 'workflow',
          ...round,
          execution: {
            kind: 'action',
            actionId: 'workflow.discussion.round.project',
          },
          outcome: 'answer',
        },
        content: { v: 1, parts: [{ t: 'text', text: 'Workflow result' }] },
      }),
    );
    try {
      const screen = await renderScreen(
        <DiscussionDetailsView
          target={{
            kind: 'discussion',
            address: { serverId: 'srv_discussion_selection_a' },
            discussionId: 'discussion-a',
          }}
          active
        />,
      );
      // The Agent answer is stamped with the asking person's Account, but that person did not write it.
      expect(
        screen.findByTestId('session-discussion-message-face-person-message-a'),
      ).not.toBeNull();
      expect(
        screen.findByTestId(
          'session-discussion-message-face-agent-message-agent',
        ),
      ).not.toBeNull();
      expect(
        screen.findByTestId(
          'session-discussion-message-face-person-message-agent',
        ),
      ).toBeNull();
      expect(
        screen.findByTestId(
          'session-discussion-message-face-workflow-message-workflow',
        ),
      ).not.toBeNull();
      expect(
        screen.findByTestId(
          'session-discussion-message-face-person-message-workflow',
        ),
      ).toBeNull();
    } finally {
      messages.pop();
    }
  });

  it('names a typed Session mention only through its accessible exact-Home title and refuses unknown selection text', async () => {
    const messages = snapshot.threads['discussion-a'].messages;
    messages.push(
      openedMessage({
        id: 'message-session-mention',
        discussionId: 'discussion-a',
        localId: null,
        seq: 3,
        authorAccountId: 'account-private-123',
        accountActor: messages[0]!.accountActor,
        producerV1: null,
        createdAt: 3,
        content: {
          v: 1,
          parts: [
            { t: 'text', text: 'Ask ' },
            {
              t: 'mention',
              participant: {
                kind: 'session',
                sessionId: 'private-participant-session',
              },
            },
          ],
        },
        mentionedAccountIds: [],
      }),
    );
    const participant = createSessionFixture({
      id: 'private-participant-session',
      serverId: 'srv_discussion_selection_b',
    });
    const namedParticipant = {
      ...participant,
      metadata: { ...participant.metadata!, name: 'Review agent' },
    };
    getStorage().setState({ sessions: { [participant.id]: namedParticipant } });
    try {
      const screen = await renderScreen(
        <DiscussionDetailsView
          target={{
            kind: 'discussion',
            address: { serverId: 'srv_discussion_selection_a' },
            discussionId: 'discussion-a',
          }}
          active
        />,
      );
      expect(screen.getTextContent()).not.toContain('Review agent');
      const reference = screen
        .findAllByType(MarkdownView)
        .find(
          (node) =>
            node.props.testID ===
            'session-discussion-message-content-message-session-mention',
        )!;
      expect(
        reference.props.inlineReferences.resolve(
          'session:private-participant-session',
        ),
      ).toMatchObject({ label: 'Session participant' });
      const run = screen
        .findAllByType('EnrichedMarkdownText')
        .find((node) => node.props.markdown.startsWith('Ask '))!;
      await act(async () => {
        run.props.onLinkPress({
          url: 'happier-ref:session:private-participant-session',
        });
      });
      expect(routerPush).not.toHaveBeenCalled();
      await selectMessage(screen, 'message-session-mention');
      await press(screen, 'transcript-selection-copy');
      expect(clipboard).not.toHaveBeenCalled();

      await act(async () => {
        getStorage().setState({
          sessions: {
            [participant.id]: namedParticipant,
          },
          sessionListRowsByServerId: { 'srv_discussion_selection_a': {
            [participant.id]: buildSessionListRenderableFromSession({ ...namedParticipant, serverId: 'srv_discussion_selection_a',
              metadata: { ...namedParticipant.metadata!, name: undefined, path: '/same-folder',
                summary: { text: 'Review agent', updatedAt: 1 } } }),
          } },
        });
      });
      expect(
        screen
          .findAllByType('EnrichedMarkdownText')
          .some(
            (node) =>
              node.props.markdown ===
              'Ask [Review agent](happier-ref:session:private-participant-session)',
          ),
      ).toBe(true);
      await act(async () => {
        getStorage().getState().applySettingsLocal({ sessionListHiddenTagIdsWhileRecording: { 'srv_discussion_selection_a': ['private'] } });
        getStorage().getState().setSessionTagAssignmentsOptimistic('srv_discussion_selection_a', participant.id, ['private']);
        setScreenSharingPrivacyActive(true);
      });
      expect(screen.findAllByType(MarkdownView).find(node => node.props.testID === 'session-discussion-message-content-message-session-mention')!
        .props.inlineReferences.resolve('session:private-participant-session')).toMatchObject({ label: 'Session participant' });
      expect(screen.findAllByType('EnrichedMarkdownText').some(node => typeof node.props.markdown === 'string' && node.props.markdown.includes('Review agent'))).toBe(false);
      await act(async () => setScreenSharingPrivacyActive(false));
      await press(screen, 'transcript-selection-copy');
      expect(clipboard).toHaveBeenCalledWith('**Alice:**\n\nAsk @Review agent');
    } finally {
      messages.pop();
    }
  });

  it('preserves selection and composer handoff state when Send to Session fails, then retries once', async () => {
    const { serverId, owner, served, mountComposer } = await prepareSelectionDraftHome('https://discussion-draft.test', 'session-a', false);
    mountComposer();
    getStorage().getState().applySettingsLocal({ actionsSettingsV1: normalizeActionsSettingsV1({
      v: 1, actions: { 'session.draft.append': { enabled: false } },
    }) });
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );

    await selectMessage(screen, 'message-a');
    await chooseMenuItem('send');

    expect(owner.read().document.text).toBe('Existing draft');
    expect(pane.closeDetails).not.toHaveBeenCalled();
    expect(routerReplace).not.toHaveBeenCalled();
    expect(focusComposer).not.toHaveBeenCalled();
    expect(screen.getTextContent()).toContain('1 message selected');
    const announcements = screen.root.findAll(
      (node) =>
        typeof node.type === 'string' &&
        node.props.role === 'status' &&
        node.findAll(
          (child) =>
            child.props.testID === 'session-discussion-selection-handoff-error',
        ).length > 0,
    );
    expect(announcements).toHaveLength(1);
    expect(announcements[0]?.props.accessibilityLiveRegion).toBe('polite');
    expect(announcements[0]?.props['aria-live']).toBe('polite');
    expect(screen.getTextContent()).toContain(
      'The selected messages could not be added to the Session composer.',
    );

    served.replaceAccountSettings('discussion', { settings: {}, version: 2 });
    getStorage().getState().applySettingsLocal({ actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {} }) });
    await press(screen, 'session-discussion-selection-handoff-retry');

    expect(owner.read().document.text).toBe('Existing draft\n\n**Alice:**\n\nCheck this@Bob');
    expect(pane.closeDetails).toHaveBeenCalledTimes(1);
    expect(focusComposer).toHaveBeenCalledTimes(1);
    expect(routerReplace).not.toHaveBeenCalled();
    expect(
      screen.findByTestId('session-discussion-selection-handoff-error'),
    ).toBeNull();
  });

  it('uses the safe historical fallback without exposing a deleted Account id', async () => {
    type MutableActorMessage = Omit<
      (typeof snapshot.threads)['discussion-a']['messages'][number],
      'accountActor'
    > & { accountActor: SessionMessageAccountActorV1 };
    const message = snapshot.threads['discussion-a']
      .messages[0]! as MutableActorMessage;
    const agentMessage = snapshot.threads['discussion-a']
      .messages[1]! as MutableActorMessage;
    const originalActor = message.accountActor;
    const originalAgentActor = agentMessage.accountActor;
    message.accountActor = {
      v: 1,
      accountId: 'account-private-123',
      profile: null,
    };
    agentMessage.accountActor = {
      v: 1,
      accountId: 'account-private-123',
      profile: null,
    };
    try {
      const screen = await renderScreen(
        <DiscussionDetailsView
          target={{
            kind: 'discussion',
            address: { serverId: 'srv_discussion_selection_a' },
            discussionId: 'discussion-a',
          }}
          active
        />,
      );
      const label = screen.findByTestId(
        'session-discussion-message-actor-message-a',
      )?.props.children;
      expect(label).toBe('Former member');
      expect(JSON.stringify(screen.tree.toJSON())).not.toContain(
        'account-private-123',
      );
    } finally {
      message.accountActor = originalActor;
      agentMessage.accountActor = originalAgentActor;
    }
  });

  it('keeps the generic author label when authenticated historical actor evidence is absent', async () => {
    type MutableActorMessage = Omit<
      (typeof snapshot.threads)['discussion-a']['messages'][number],
      'accountActor'
    > & { accountActor: SessionMessageAccountActorV1 | null };
    const message = snapshot.threads['discussion-a']
      .messages[0]! as MutableActorMessage;
    const agentMessage = snapshot.threads['discussion-a']
      .messages[1]! as MutableActorMessage;
    const originalActor = message.accountActor;
    const originalAgentActor = agentMessage.accountActor;
    message.accountActor = null;
    agentMessage.accountActor = null;
    try {
      const screen = await renderScreen(
        <DiscussionDetailsView
          target={{
            kind: 'discussion',
            address: { serverId: 'srv_discussion_selection_a' },
            discussionId: 'discussion-a',
          }}
          active
        />,
      );
      expect(
        screen.findByTestId('session-discussion-message-actor-message-a')?.props
          .children,
      ).toBe('Collaborator');
      expect(
        screen.findByTestId('session-discussion-message-actor-message-a')?.props
          .children,
      ).not.toBe('Presence Alice');
    } finally {
      message.accountActor = originalActor;
      agentMessage.accountActor = originalAgentActor;
    }
  });

  it('ignores a mismatched safe profile while retaining the same author’s valid evidence', async () => {
    type MutableActorMessage = Omit<
      (typeof snapshot.threads)['discussion-a']['messages'][number],
      'accountActor'
    > & { accountActor: SessionMessageAccountActorV1 };
    const message = snapshot.threads['discussion-a']
      .messages[0]! as MutableActorMessage;
    const originalActor = message.accountActor;
    message.accountActor = {
      v: 1,
      accountId: 'different-private-account',
      profile: {
        name: 'Mallory',
        firstName: 'Mallory',
        lastName: null,
        username: null,
        avatarUrl: null,
      },
    };
    try {
      const screen = await renderScreen(
        <DiscussionDetailsView
          target={{
            kind: 'discussion',
            address: { serverId: 'srv_discussion_selection_a' },
            discussionId: 'discussion-a',
          }}
          active
        />,
      );
      // The same author's other authenticated row still supplies Alice's safe
      // profile; the mismatched actor cannot replace it with Mallory's profile.
      expect(
        screen.findByTestId('session-discussion-message-actor-message-a')?.props
          .children,
      ).toBe('Alice');
      expect(JSON.stringify(screen.tree.toJSON())).not.toContain('Mallory');
      expect(JSON.stringify(screen.tree.toJSON())).not.toContain(
        'different-private-account',
      );
    } finally {
      message.accountActor = originalActor;
    }
  });

  it('appends through the exact Home draft owner, then reveals and focuses the primary composer', async () => {
    const { serverId, scope, owner, served, mountComposer } = await prepareSelectionDraftHome();
    mountComposer();
    const expectCommittedDraft = () => {
      expect(owner.read().document.text).toBe('Existing draft\n\n**Alice:**\n\nCheck this@Bob');
      const draft = getSessionDraftSnapshot(scope, { kind: 'session', sessionId: 'session-a' });
      expect(readSessionDiscussionSelectionSourceFromDraft(draft?.document)).toEqual({
        kind: 'discussion', serverId, discussionId: 'discussion-a', messageIds: ['message-a'],
      });
    };
    pane.closeDetails.mockImplementationOnce(expectCommittedDraft);
    focusComposer.mockImplementationOnce(() => {
      expectCommittedDraft();
      return true;
    });
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );

    await selectMessage(screen, 'message-a');
    await chooseMenuItem('send');
    // The bar's ⋯ starts Send and returns; the append settles through the draft owner.
    await act(async () => { await vi.waitFor(expectCommittedDraft); });
    expect(served.httpRequests.filter(request => request.method === 'PATCH' && request.path.includes('/sessions/'))).toEqual([]);
    expect(served.httpRequests.some(request => request.method === 'POST' && request.path.includes('/messages'))).toBe(false);
    expect(pane.closeDetails).toHaveBeenCalledTimes(1);
    expect(focusComposer).toHaveBeenCalledTimes(1);
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it('returns from the phone discussion route to the exact Session and focuses after its composer registers', async () => {
    const { serverId, owner, mountComposer } = await prepareSelectionDraftHome('https://home.example.test:8443', 'session/a');
    deviceType.current = 'phone';
    snapshot.threads['discussion-a'].summary.anchor = {
      kind: 'session',
      sessionId: 'session/a',
    };
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );

    await selectMessage(screen, 'message-a');
    await chooseMenuItem('send');
    await act(async () => { await vi.waitFor(() => expect(owner.read().document.text).toBe('Existing draft\n\n**Alice:**\n\nCheck this@Bob')); });

    expect(owner.read().document.text).toBe('Existing draft\n\n**Alice:**\n\nCheck this@Bob');
    expect(routerReplace).toHaveBeenCalledWith(
      `/session/session%2Fa?serverId=${encodeURIComponent(serverId)}`,
    );
    expect(pane.closeDetails).not.toHaveBeenCalled();
    expect(focusComposer).not.toHaveBeenCalled();
    mountComposer('https://other-home.example.test');
    expect(focusComposer).not.toHaveBeenCalled();
    mountComposer();
    expect(focusComposer).toHaveBeenCalledTimes(1);
  });

  it("authors the viewer's own unacknowledged message with the canonical self label", async () => {
    // The viewer's own signed-in profile, scoped to the exact Home the conversation lives on.
    const current = getStorage().getState().profile;
    getStorage().setState({
      profileScope: { serverId: 'srv_discussion_selection_a', accountId: 'viewer' },
      profile: {
        ...current!,
        name: 'Maya Chen',
        firstName: 'Maya',
        lastName: 'Chen',
        username: 'maya',
      },
    });
    (snapshot.mutations as Record<string, unknown>)['post-local-unknown'] = {
      kind: 'post',
      localId: 'post-local-unknown',
      discussionId: 'discussion-a',
      status: 'outcome_unknown',
      errorCode: 'outcome_unknown',
      content: { v: 1, parts: [{ t: 'text', text: 'Checklist reviewed' }] },
      mentionedAccountIds: [],
      draftSubmission: {
        scope: { serverId: 'srv_discussion_selection_a', accountId: 'viewer' },
        address: { kind: 'discussion', discussionId: 'discussion-a' },
        currentness: { v: 1, fields: {} },
      },
    };
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );
    expect(
      screen.findByTestId('session-discussion-message-actor-post-local-unknown')
        ?.props.children,
    ).toBe('You');
  });

  it('presents a settled unknown outcome distinctly and retries the retained identity only on request', async () => {
    (snapshot.mutations as Record<string, unknown>)['post-local-unknown'] = {
      kind: 'post',
      localId: 'post-local-unknown',
      discussionId: 'discussion-a',
      status: 'outcome_unknown',
      errorCode: 'outcome_unknown',
      content: { v: 1, parts: [{ t: 'text', text: 'Uncertain message' }] },
      mentionedAccountIds: [],
      draftSubmission: {
        scope: { serverId: 'srv_discussion_selection_a', accountId: 'viewer' },
        address: { kind: 'discussion', discussionId: 'discussion-a' },
        currentness: { v: 1, fields: {} },
      },
    };
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );

    expect(
      screen.findByTestId(
        'session-discussion-message-status-post-local-unknown',
      )?.props.accessibilityLiveRegion,
    ).toBe('polite');
    expect(
      screen
        .findAllByType(MarkdownView)
        .find(
          (node) =>
            node.props.testID ===
            'session-discussion-message-content-post-local-unknown',
        )?.props.markdown,
    ).toBe('Uncertain message');
    expect(
      screen.findByTestId('session-discussion-mutation-retry')?.props,
    ).toEqual(
      expect.objectContaining({
        role: 'button',
        accessibilityLabel: 'Try again',
      }),
    );
    expect(repositoryRetry).not.toHaveBeenCalled();
    await press(screen, 'session-discussion-mutation-retry');
    expect(repositoryRetry).toHaveBeenCalledWith('post-local-unknown');
  });

  it('keeps messages visible and takes a reply offline while disabling rename and archive', async () => {
    snapshot.threads['discussion-a'].status = 'offline';
    snapshot.threads['discussion-a'].errorCode = 'offline';

    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );

    expect(
      screen.findByTestId('session-discussion-message-content-message-a'),
    ).not.toBeNull();
    expect(screen.getTextContent()).toContain(
      'You’re offline. Reconnect to continue.',
    );
    // A reply written now waits and is sent once the Home answers again.
    expect(composerProps.current?.disabled).toBe(false);
    expect(dropdownProps.current?.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'rename', disabled: true }),
        expect.objectContaining({ id: 'archive', disabled: true }),
      ]),
    );
  });

  it('names a mentioned person in the first message while it is still being sent', async () => {
    getStorage().setState({
      users: {
        ben: UserProfileSchema.parse({ id: 'ben', firstName: 'Ben', lastName: 'Freshwalk', name: 'Ben Freshwalk',
          username: 'ben', avatar: null, bio: null, status: 'none', publicKey: null }),
      },
    });
    draftState.participants = [{ kind: 'account', accountId: 'ben' }] as never;
    (snapshot.mutations as Record<string, unknown>)['create-local-sending'] = {
      kind: 'create',
      localId: 'create-local-sending',
      messageLocalId: 'create-message-sending',
      status: 'sending',
      content: { v: 1, parts: [
        { t: 'mention', participant: { kind: 'account', accountId: 'ben' } },
        { t: 'text', text: ' does it look right?' },
      ] },
      mentionedAccountIds: ['ben'],
      draftSubmission: {
        scope: { serverId: 'srv_discussion_selection_a', accountId: 'viewer' },
        address: { kind: 'newDiscussion' },
        currentness: { address: { kind: 'newDiscussion' }, mutationIds: {} },
      },
    };
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{ kind: 'new', address: { serverId: 'srv_discussion_selection_a' } }}
        active
      />,
    );
    expect(screen.findAllByType('EnrichedMarkdownText').map((node) => node.props.markdown))
      .toContain('[Ben Freshwalk](happier-ref:account:ben) does it look right?');
    delete (snapshot.mutations as Record<string, unknown>)['create-local-sending'];
  });

  it('names somebody who was mentioned and reads the Discussion only through a Team', async () => {
    const messages = snapshot.threads['discussion-a'].messages;
    const { messageRef: _messageRef, ...message } = messages[0]!;
    messages[0] = openedMessage({
      ...message,
      content: DiscussionMessageContentV1Schema.parse({
        v: 1,
        parts: [
          { t: 'text', text: 'Please look ' },
          { t: 'mention', participant: { kind: 'account', accountId: 'team-reader-789' } },
        ],
      }),
    });
    getStorage().setState({
      users: {
        'team-reader-789': UserProfileSchema.parse({ id: 'team-reader-789', firstName: 'Liam', lastName: 'Reed', name: 'Liam Reed',
          username: 'liam', avatar: null, bio: null, status: 'none', publicKey: null }),
      },
    });

    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId: 'srv_discussion_selection_a' }, discussionId: 'discussion-a' }}
        active
      />,
    );

    expect(screen.findAllByType('EnrichedMarkdownText').map((node) => node.props.markdown))
      .toContain('Please look [Liam Reed](happier-ref:account:team-reader-789)');
  });

  it('renders Account and Session mentions through the shared inline chips and opens the exact Home Session', async () => {
    const messages = snapshot.threads['discussion-a'].messages;
    const original = messages[0]!;
    const { messageRef: _messageRef, ...message } = original;
    messages[0] = openedMessage({
      ...message,
      content: DiscussionMessageContentV1Schema.parse({
        v: 1,
        parts: [
          { t: 'text', text: 'Ask ' },
          {
            t: 'mention',
            participant: { kind: 'account', accountId: 'mention-private-456' },
          },
          { t: 'text', text: ' about ' },
          {
            t: 'mention',
            participant: { kind: 'session', sessionId: 'review-session' },
          },
        ],
      }),
    });
    const session = createSessionFixture({
      id: 'review-session',
      serverId: 'srv_discussion_selection_a',
    });
    getStorage().setState({
      sessions: {
        [session.id]: {
          ...session,
          metadata: { ...session.metadata!, name: 'Auth fix' },
        },
      },
    });
    try {
      const screen = await renderScreen(
        <DiscussionDetailsView
          target={{
            kind: 'discussion',
            address: { serverId: 'srv_discussion_selection_a' },
            discussionId: 'discussion-a',
          }}
          active
        />,
      );

      const run = screen
        .findAllByType('EnrichedMarkdownText')
        .find((node) => node.props.markdown.includes('Ask [Bob]'));
      expect(run).toBeDefined();
      expect(run!.props.markdown).toBe(
        'Ask [Bob](happier-ref:account:mention-private-456) about [Auth fix](happier-ref:session:review-session)',
      );
      const markdown = screen
        .findAllByType(MarkdownView)
        .find(
          (node) =>
            node.props.testID ===
            'session-discussion-message-content-message-a',
        )!;
      expect(
        markdown.props.inlineReferences.resolve('account:mention-private-456'),
      ).toMatchObject({ label: 'Bob', glyph: 'assigned' });
      expect(
        markdown.props.inlineReferences.resolve('session:review-session'),
      ).toMatchObject({ label: 'Auth fix', glyph: 'conversations' });
      await act(async () => {
        run!.props.onLinkPress({ url: 'happier-ref:session:review-session' });
      });
      expect(routerPush).toHaveBeenCalledWith(
        '/session/review-session?serverId=srv_discussion_selection_a',
      );
      await selectMessage(screen, 'message-a');
      await press(screen, 'transcript-selection-copy');
      expect(clipboard).toHaveBeenCalledWith(
        '**Alice:**\n\nAsk @Bob about @Auth fix',
      );
    } finally {
      messages[0] = original;
    }
  });

  it('keeps retained messages under one freshness line whose Retry re-reads the conversation', async () => {
    snapshot.threads['discussion-a'].status = 'offline';
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );

    expect(screen.findByTestId('session-discussion-freshness')).not.toBeNull();
    expect(
      screen.findByTestId('session-discussion-message-content-message-a'),
    ).not.toBeNull();
    repositoryRefreshDiscussion.mockClear();
    await press(screen, 'session-discussion-freshness-action');
    expect(repositoryRefreshDiscussion).toHaveBeenCalledWith('discussion-a');
  });

  it('reads the people again with Try again when they could not be read either', async () => {
    snapshot.threads['discussion-a'].status = 'offline';
    draftState.recipients = [{ kind: 'account', accountId: 'mention-private-456' }] as never;
    readParticipants.mockReset().mockResolvedValue({ kind: 'failed', errorCode: 'offline' });
    const screen = await renderScreen(<DiscussionDetailsView active
      target={{ kind: 'discussion', address: { serverId: 'srv_discussion_selection_a' }, discussionId: 'discussion-a' }} />);
    const asked = readParticipants.mock.calls.length;
    expect(asked).toBeGreaterThan(0);
    await press(screen, 'session-discussion-freshness-action');
    expect(readParticipants.mock.calls.length).toBe(asked + 1);
  });

  it('says in the People panel that the people could not be read, and reads them with Try again', async () => {
    const { createDiscussionRightSidebarPanelsStore, DiscussionRightSidebarPanelsContext } = await import('./discussionRightSidebarPanels');
    const store = createDiscussionRightSidebarPanelsStore();
    function PublishedPeople() {
      return <>{React.useSyncExternalStore(store.subscribe, store.read, store.read)?.discussionParticipants ?? null}</>;
    }
    const answer = await readParticipants();
    readParticipants.mockReset().mockResolvedValue({ kind: 'failed', errorCode: 'server_error' });
    const screen = await renderScreen(<DiscussionRightSidebarPanelsContext.Provider value={store}>
      <DiscussionDetailsView active target={{ kind: 'discussion', address: { serverId: 'srv_discussion_selection_a' }, discussionId: 'discussion-a' }} />
      <PublishedPeople />
    </DiscussionRightSidebarPanelsContext.Provider>);
    await vi.waitFor(() => expect(screen.findByTestId('discussion-roster-failed')).not.toBeNull());
    readParticipants.mockReset().mockResolvedValue(answer);
    await press(screen, 'discussion-roster-retry');
    await vi.waitFor(() => expect(screen.findByTestId('discussion-participants-leave')).not.toBeNull());
    expect(screen.findByTestId('discussion-roster-failed')).toBeNull();
  });

  it('opens the Invite of the page from To, only for somebody who may invite', async () => {
    const capabilities = snapshot.threads['discussion-a'].summary.capabilities;
    const before = capabilities.manageAccess;
    const answer = await readParticipants();
    readParticipants.mockReset().mockResolvedValue({ ...answer, value: { ...answer.value, participants: [] } });
    draftState.recipients = [{ kind: 'account', accountId: 'mention-private-456' }] as never;
    const inviteFromTo = () => (composerProps.current?.recipients as { onInviteAgent?: () => void } | undefined)?.onInviteAgent;
    const render = () => renderScreen(<DiscussionDetailsView active
      target={{ kind: 'discussion', address: { serverId: 'srv_discussion_selection_a' }, discussionId: 'discussion-a' }} />);
    try {
      capabilities.manageAccess = true;
      const screen = await render();
      await vi.waitFor(() => expect(inviteFromTo()).toBeTypeOf('function'));
      expect(screen.findByTestId('discussion-invite-access')).toBeNull();
      await act(async () => inviteFromTo()!());
      expect(screen.findByTestId('discussion-invite-access')).not.toBeNull();
      await screen.unmount();
      capabilities.manageAccess = false;
      await render();
      await vi.waitFor(() => expect((composerProps.current?.recipients as { answers?: unknown } | undefined)?.answers).toBeTruthy());
      expect(inviteFromTo()).toBeUndefined();
    } finally {
      capabilities.manageAccess = before;
    }
  });

  it('offers Close tab when access to the conversation is removed', async () => {
    const thread = snapshot.threads['discussion-a'];
    const previousStatus = thread.status;
    thread.status = 'revoked';
    try {
      const screen = await renderScreen(
        <DiscussionDetailsView
          target={{
            kind: 'discussion',
            address: { serverId: 'srv_discussion_selection_a' },
            discussionId: 'discussion-a',
          }}
          active
        />,
      );

      expect(screen.getTextContent()).toContain(
        'You no longer have access to this conversation',
      );
      await press(screen, 'session-discussion-details-state-action');
      expect(pane.closeDetails).toHaveBeenCalled();
    } finally {
      thread.status = previousStatus;
    }
  });

  it.each([
    ['offline', 'This conversation isn’t available offline', true],
    ['locked', 'Can’t open this conversation on this device yet', true],
    ['error', 'Couldn’t open this conversation', true],
    ['revoked', 'You no longer have access to this conversation', false],
  ] as const)(
    'renders the distinct empty %s recovery state before any content is available',
    async (status, expected, retryable) => {
      const thread = snapshot.threads['discussion-a'];
      const previousStatus = thread.status;
      const previousSummary = thread.summary;
      const previousMessages = thread.messages;
      thread.status = status;
      thread.summary = null as never;
      thread.messages = [] as never;
      try {
        const screen = await renderScreen(
          <DiscussionDetailsView
            target={{
              kind: 'discussion',
              address: { serverId: 'srv_discussion_selection_a' },
              discussionId: 'discussion-a',
            }}
            active
          />,
        );

        expect(screen.getTextContent()).toContain(expected);
        expect(
          screen.findByTestId('session-discussion-details-state-action') !==
            null,
        ).toBe(true);
        // Recoverable states offer Try again; a removed access offers Close tab instead.
        expect(screen.getTextContent().includes('Try again')).toBe(retryable);
      } finally {
        thread.status = previousStatus;
        thread.summary = previousSummary;
        thread.messages = previousMessages;
      }
    },
  );

  it.each([
    ['offline', 'This conversation isn’t available offline'],
    ['locked', 'Can’t open this conversation on this device yet'],
    ['error', 'Couldn’t open this conversation'],
  ] as const)(
    'says a failed %s read in the thread\u2019s own words, never as the list\u2019s empty or load-error copy',
    async (status, expected) => {
      const thread = snapshot.threads['discussion-a'];
      const previousStatus = thread.status;
      const previousMessages = thread.messages;
      thread.status = status;
      thread.messages = [] as never;
      try {
        const screen = await renderScreen(
          <DiscussionDetailsView
            target={{ kind: 'discussion', address: { serverId: 'srv_discussion_selection_a' }, discussionId: 'discussion-a' }}
            active
          />,
        );

        const text = screen.getTextContent();
        expect(text).toContain(expected);
        expect(text).not.toContain('No active conversations yet.');
        expect(text).not.toContain('Conversations could not be loaded.');
        expect(text).not.toContain('Delivery unknown');
        expect(screen.findByTestId('session-discussion-empty')).toBeNull();
        expect(screen.findByTestId('session-discussion-freshness')).toBeNull();
        repositoryRefreshDiscussion.mockClear();
        await press(screen, 'session-discussion-thread-state-action');
        expect(repositoryRefreshDiscussion).toHaveBeenCalledWith('discussion-a');
      } finally {
        thread.status = previousStatus;
        thread.messages = previousMessages;
      }
    },
  );

  it('presents an archived conversation as readable and restorable without a composer', async () => {
    snapshot.threads['discussion-a'].summary.archivedAt = 10;
    snapshot.threads['discussion-a'].summary.capabilities = {
      postMessages: false,
      rename: false,
      archive: false,
      restore: true,
      askAgent: false,
      sendToSession: false,
      manageAccess: true,
      leave: false,
    };

    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );

    expect(
      screen.findByTestId('session-discussion-message-content-message-a'),
    ).not.toBeNull();
    expect(screen.getTextContent()).toContain('This Discussion is archived.');
    expect(dropdownProps.current?.items).toEqual([
      expect.objectContaining({
        id: 'save-as-pattern',
        testID: 'discussion-save-as-pattern',
      }),
      expect.objectContaining({ id: 'mentionInComposer', testID: 'discussion-mention-in-composer' }),
      expect.objectContaining({ id: 'restore', title: 'Restore Discussion' }),
      // An archived Discussion still says what its files hold (storage-view lab scene 5 A).
      expect.objectContaining({ id: 'storage', testID: 'discussion-storage' }),
    ]);
    expect(composerProps.current).toBeNull();
  });

  it('names the Home that cannot sync this draft and keeps the conversation usable', async () => {
    draftState.status = 'unsupported';

    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );

    // Not the generic load error, and not a dead composer: the draft is kept
    // on this device and the conversation still accepts messages.
    expect(screen.getTextContent()).toContain(
      'Not synced — this Home can’t sync this draft',
    );
    expect(screen.getTextContent()).not.toContain(
      'Conversations could not be loaded.',
    );
    expect(composerProps.current?.disabled).toBe(false);
  });

  it('renders the canonical V2 draft conflict resolution for a Discussion field', async () => {
    draftState.status = 'conflict';
    draftState.conflict = {
      fields: [
        {
          fieldId: 'composer.text',
          path: { kind: 'composer', field: 'text' },
          mine: 'My local reply',
          synced: 'Reply from another device',
        },
      ],
    };

    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );

    expect(
      screen.findByTestId('session-draft-conflict:composer.text'),
    ).not.toBeNull();
    expect(composerProps.current?.disabled).toBe(true);
  });

  it('never advances the private cursor from a locally optimistic message frontier', async () => {
    (snapshot.mutations as Record<string, unknown>)['post-local-optimistic'] = {
      kind: 'post',
      localId: 'post-local-optimistic',
      discussionId: 'discussion-a',
      status: 'sending',
      content: { v: 1, parts: [{ t: 'text', text: 'Optimistic' }] },
      mentionedAccountIds: [],
      draftSubmission: {
        scope: { serverId: 'srv_discussion_selection_a', accountId: 'viewer' },
        address: { kind: 'discussion', discussionId: 'discussion-a' },
        currentness: {
          address: { kind: 'discussion', discussionId: 'discussion-a' },
          mutationIds: {},
        },
      },
    };
    await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );
    const optimistic = (
      transcriptProps.current?.data as readonly {
        kind: string;
        message?: { id: string; seq: number };
      }[]
    ).find(
      (item) =>
        item.kind === 'human_message' &&
        item.message?.id === 'post-local-optimistic',
    );

    await act(async () => {
      (
        transcriptProps.current?.onViewableItemsChanged as (
          input: unknown,
        ) => void
      )({
        viewableItems: [{ isViewable: true, item: optimistic }],
      });
    });

    expect(observeVisibleMessageSeqs).toHaveBeenLastCalledWith([]);
    delete (snapshot.mutations as Record<string, unknown>)[
      'post-local-optimistic'
    ];
  });

  it('retries a pending visible-read frontier when the canonical repository refreshes after reconnect', async () => {
    snapshot.threads['discussion-a'].summary.lastReadSeq = 0;
    const target = {
      kind: 'discussion' as const,
      address: { serverId: 'srv_discussion_selection_a' },
      discussionId: 'discussion-a',
    };
    const screen = await renderScreen(
      <DiscussionDetailsView target={target} active />,
    );
    const callsBeforeRefresh = updateVisibleReadEligibility.mock.calls.length;

    snapshot.threads['discussion-a'].status = 'loading';
    await screen.update(<DiscussionDetailsView target={target} active />);

    expect(updateVisibleReadEligibility.mock.calls.length).toBeGreaterThan(
      callsBeforeRefresh,
    );
    expect(updateVisibleReadEligibility).toHaveBeenLastCalledWith({
      activeAndVisible: true,
      lastReadSeq: 0,
    });
  });

  it('shows selectable private draft text and hides decrypted rows when access is explicitly revoked', async () => {
    const thread = snapshot.threads['discussion-a'];
    const previousStatus = thread.status;
    const previousText = draftState.text;
    thread.status = 'revoked';
    draftState.text = 'My unsent reply';
    try {
      const screen = await renderScreen(
        <DiscussionDetailsView
          target={{
            kind: 'discussion',
            address: { serverId: 'srv_discussion_selection_a' },
            discussionId: 'discussion-a',
          }}
          active
        />,
      );
      await vi.waitFor(() =>
        expect(draftState.purgePresentation).toHaveBeenCalled(),
      );
      expect(
        screen.findByTestId('session-discussion-message-content-message-a'),
      ).toBeNull();
      const unsentText = screen.findByTestId('session-discussion-revoked-draft');
      expect(unsentText?.props.selectable).toBe(true);
      expect(unsentText?.props.children).toBe('My unsent reply');
      await press(screen, 'session-discussion-held-draft-copy');
      expect(clipboard).toHaveBeenLastCalledWith('My unsent reply');
    } finally {
      thread.status = previousStatus;
      draftState.text = previousText;
    }
  });

  it('keeps what somebody was writing when only their right to post ends, and Copy and close puts it away', async () => {
    const { capabilities } = snapshot.threads['discussion-a'].summary;
    const before = { postMessages: capabilities.postMessages, text: draftState.text };
    capabilities.postMessages = false;
    draftState.text = 'Free delivery from 50';
    try {
      const screen = await renderScreen(<DiscussionDetailsView active
        target={{ kind: 'discussion', address: { serverId: 'srv_discussion_selection_a' }, discussionId: 'discussion-a' }} />);
      expect(screen.findByTestId('session-discussion-read-only')).not.toBeNull();
      expect(screen.findByTestId('session-discussion-message-content-message-a')).not.toBeNull();
      expect(screen.findByTestId('session-discussion-revoked-draft')?.props.children).toBe('Free delivery from 50');
      await press(screen, 'session-discussion-held-draft-copy-close');
      expect(clipboard).toHaveBeenLastCalledWith('Free delivery from 50');
      expect(draftState.setComposer).toHaveBeenLastCalledWith({ text: '', mentions: [] });
      expect(repositoryPost).not.toHaveBeenCalled();
    } finally {
      capabilities.postMessages = before.postMessages;
      draftState.text = before.text;
    }
  });

  it('purges source material from the private draft when the Doc source becomes unavailable', async () => {
    const thread = snapshot.threads['discussion-a'];
    const previous = {
      status: thread.status,
      errorCode: thread.errorCode,
      messages: thread.messages,
    };
    thread.status = 'locked';
    thread.errorCode = 'discussion_content_unavailable';
    thread.messages = [];
    try {
      await renderScreen(
        <DiscussionDetailsView
          target={{
            kind: 'discussion',
            address: { serverId: 'srv_discussion_selection_a' },
            discussionId: 'discussion-a',
          }}
          active
        />,
      );
      await vi.waitFor(() =>
        expect(draftState.purgeSourcePresentation).toHaveBeenCalled(),
      );
      expect(draftState.purgePresentation).not.toHaveBeenCalled();
    } finally {
      Object.assign(thread, previous);
    }
  });

  it('offers Make a task for ordered nonadjacent quotes without Ask Agent and keeps them when opening fails', async () => {
    launchability.current = false;
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
    onTestFinished(() => { alert.mockRestore(); });
    const thread = snapshot.threads['discussion-a'];
    thread.messages.push(openedMessage({
      id: 'message-b', discussionId: 'discussion-a', localId: null, seq: 3,
      authorAccountId: 'mention-private-456', producerV1: null,
      accountActor: SessionMessageAccountActorV1Schema.parse({
        v: 1, accountId: 'mention-private-456',
        profile: { firstName: 'Bob', lastName: null, username: null, avatarUrl: null },
      }),
      content: { v: 1, parts: [{ t: 'text', text: 'Use the checklist' }] },
      mentionedAccountIds: [], createdAt: 3,
    }));
    const pluginUiProjection = normalizePluginInstalledUiDeclarations(projectPluginPortableUiDeclarationsV1(
      PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST)), 'web');
    const screen = await renderScreen(
      <AppShellPluginUiProjectionValueProvider value={{
        pluginUiProjection, pluginBrowserProjection: null, phase: 'current', interactionEnabled: true,
        machineId: null, serverId: 'srv_discussion_selection_a', platform: 'web',
        accountLifetime: captureActiveServerAccountScopeLifetime(),
        reloadConnectedAccountProjection() {}, clientExecutableActivation: { status: 'ready' }, reloadClientExecutables() {},
      }}>
        <DiscussionDetailsView
          target={{ kind: 'discussion', address: { serverId: 'srv_discussion_selection_a' }, discussionId: 'discussion-a' }}
          active
        />
      </AppShellPluginUiProjectionValueProvider>,
    );
    await selectMessage(screen, 'message-b');
    await selectMessage(screen, 'message-a');
    expect(screen.findByTestId('session-discussion-selection-ask-agent')).toBeNull();
    expect(screen.findByTestId('session-discussion-selection-make-task')).not.toBeNull();
    await press(screen, 'session-discussion-selection-make-task');
    expect(alert).toHaveBeenCalledWith(t('common.error'), t('session.collaboration.discussion.selection.makeTaskError'));
    await press(screen, 'transcript-selection-copy');
    expect(clipboard).toHaveBeenLastCalledWith(expect.stringMatching(/Alice[\s\S]*Please look @Liam Reed[\s\S]*Bob[\s\S]*Use the checklist/u));
    expect(clipboard.mock.lastCall?.[0]).not.toContain('Agent result');
    // The bar floats over the thread's end; what it covers is kept as end room, so the last message scrolls clear of it.
    expect(screen.findByTestId('session-discussion-selection-room')).toBeNull();
    act(() => { screen.findByTestId('session-discussion-selection-seat')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 600, height: 54 } } }); });
    expect(screen.findByTestId('session-discussion-selection-room')!.props.style).toMatchObject({ height: 78 });
  });

  it('offers Ask Agent only while the Session can launch an interactive run', async () => {
    launchability.current = false;
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );

    await selectMessage(screen, 'message-a');
    expect(
      screen.findByTestId('session-discussion-selection-ask-agent'),
    ).toBeNull();
    expect(screen.findByTestId('transcript-selection-send')).not.toBeNull();
  });

  function failedPost(errorCode: string, recovery: 'retry' | 'dismiss') {
    (snapshot.mutations as Record<string, unknown>)['post-local-failed'] = {
      kind: 'post',
      localId: 'post-local-failed',
      discussionId: 'discussion-a',
      status: 'failed',
      errorCode,
      recovery,
      content: { v: 1, parts: [{ t: 'text', text: 'Refused message' }] },
      mentionedAccountIds: [],
      draftSubmission: {
        scope: { serverId: 'srv_discussion_selection_a', accountId: 'viewer' },
        address: { kind: 'discussion', discussionId: 'discussion-a' },
        currentness: {
          address: { kind: 'discussion', discussionId: 'discussion-a' },
          mutationIds: {},
        },
      },
    };
  }

  it.each([
    { phase: 'discussion.post', httpStatus: 400 },
    { phase: 'discussion.prepare', httpStatus: 400 },
    { phase: 'discussion.post', httpStatus: null },
  ])('keeps a refused item reply (%s)', async ({ phase, httpStatus }) => {
    failedPost('discussion_encryption_mode_mismatch', 'dismiss');
    const mutation = snapshot.mutations as Record<string, Record<string, unknown>>;
    mutation['post-local-failed']!.failureCause = {
      phase, errorClass: 'Error', errorCode: 'discussion_encryption_mode_mismatch', httpStatus,
    };
    draftState.text = 'Refused message';
    const { summary } = snapshot.threads['discussion-a'];
    const before = summary.anchor;
    summary.anchor = {
      kind: 'doc',
      doc: { ref: { kind: 'doc', serverId: 'srv_discussion_selection_a', artifactId: 'runbook' },
        revision: { headerVersion: 1, bodyVersion: 1 } },
    };
    try {
      const screen = await renderScreen(<DiscussionDetailsView target={{
        kind: 'discussion', address: { serverId: 'srv_discussion_selection_a' }, discussionId: 'discussion-a',
      }} active />);
      const recovery = 'This item is encrypted now. Start a new comment here; your text is kept.';
      const label = screen.findByTestId('session-discussion-message-status-post-local-failed')?.props.children;
      if (phase === 'discussion.post' && httpStatus === 400) expect(label).toBe(recovery);
      else {
        expect(label).toEqual(expect.any(String));
        expect(label).not.toBe(recovery);
      }
      await press(screen, 'session-discussion-mutation-dismiss');
      expect(composerProps.current?.value).toMatchObject({ text: 'Refused message' });
    } finally {
      summary.anchor = before;
    }
  });

  const readers = (receipt: string, names: readonly string[]) => (_id: string, _signal?: AbortSignal, includeAudience?: true) => Promise.resolve({
    kind: 'succeeded',
    value: DiscussionParticipantsListResponseV1Schema.parse({
      discussionId: 'discussion-a', ownerAccountId: 'viewer', access: 'owner', grants: [], participants: [],
      ...(includeAudience ? { audiencePreview: { reviewedAudience: receipt, homeReadable: false, hasUnnamedReaders: false,
        includesFutureTeamMembers: names.length > 1,
        namedReaders: [{ accountId: 'viewer', name: 'Sarah' }, ...names.map(name => ({ accountId: name, name }))] } } : {}),
    }),
  });

  it('names who can read a draft with files, and sends what was reviewed', async () => {
    const target = { kind: 'discussion' as const, address: { serverId: 'srv_discussion_selection_a' }, discussionId: 'discussion-a' };
    const post = { v: 1, parts: [{ t: 'text', text: 'The price list' }] };
    readParticipants.mockReset().mockImplementation(readers('seen-once', ['Pasqual']));
    const screen = await renderScreen(<DiscussionDetailsView target={target} active />);

    // Ordinary text asks nothing about its readers.
    expect(readParticipants.mock.calls.some(call => call[2] === true)).toBe(false);
    expect(composerProps.current?.isSendDisabled).toBe(false);

    await act(async () => { (composerProps.current?.onCarriesMaterialChange as (carries: boolean) => void)(true); });
    expect(screen.findByTestId('session-discussion-visible-to')).not.toBeNull();
    expect(screen.getTextContent()).toContain('Visible to Pasqual');
    await act(async () => { (composerProps.current?.onSend as (content: unknown) => void)(post); });
    expect(repositoryPost).toHaveBeenLastCalledWith(expect.objectContaining({ reviewedAudience: 'seen-once' }));
  });

  it('names apart who cannot open an encrypted Discussion, and still sends', async () => {
    const summary = (readyCount: number, plain_account = 0, encryption_setup_required = 0) => ({ readyCount, pendingCount: 0,
      unavailableCounts: { plain_account, encryption_setup_required, encryption_inconsistent: 0 } });
    const grant = (principal: object, name: string, readiness?: object) => ({ principal, accessLevel: 'edit', createdByAccountId: 'viewer',
      createdAt: 1, display: { name }, ...(readiness ? { readiness } : {}) });
    const account = (id: string, readiness?: object) => grant({ kind: 'account', accountId: id }, id, readiness);
    const answer = (names: readonly string[], grants: readonly object[]) => async (id: string, signal?: AbortSignal, includeAudience?: true) => {
      const base = await readers('seen-once', names)(id, signal, includeAudience);
      return { ...base, value: DiscussionParticipantsListResponseV1Schema.parse({ ...base.value, grants }) };
    };
    const shows = async (names: readonly string[], grants: readonly object[]) => {
      readParticipants.mockReset().mockImplementation(answer(names, grants));
      const screen = await renderScreen(<DiscussionDetailsView active
        target={{ kind: 'discussion', address: { serverId: 'srv_discussion_selection_a' }, discussionId: 'discussion-a' }} />);
      await act(async () => { (composerProps.current?.onCarriesMaterialChange as (carries: boolean) => void)(true); });
      const text = screen.getTextContent();
      expect(composerProps.current?.isSendDisabled).toBe(false);
      await screen.unmount();
      return text;
    };

    const mixed = await shows(['Pasqual', 'nora_kiln'], [account('Pasqual', summary(1)), account('nora_kiln', summary(0, 1)),
      grant({ kind: 'team', teamId: 'crew' }, 'Shop crew', summary(2, 0, 1))]);
    expect(mixed).toContain('Visible to Pasqual and anyone who joins the Team later. nora_kiln can’t open this Discussion: their account isn’t encrypted. '
      + 'Some people in Shop crew can’t open this Discussion until they finish encryption setup');
    expect(mixed).not.toContain('Can’t open it');

    // Nobody but the writer can read it by now.
    expect(await shows(['nora_kiln'], [account('nora_kiln', summary(0, 1))]))
      .toContain('Visible to only you. nora_kiln can’t open this Discussion: their account isn’t encrypted');
    expect(await shows(['Pasqual'], [account('Pasqual', summary(1)), grant({ kind: 'team', teamId: 'crew' }, 'Shop crew', summary(2, 1))]))
      .toContain('Visible to Pasqual. Some people in Shop crew can’t open this Discussion: their accounts aren’t encrypted');
    // A key that is still on its way arrives by itself, and an older Home says nothing about it.
    const waiting = await shows(['Pasqual', 'Lena'], [account('Pasqual', { ...summary(0), pendingCount: 1 }), account('Lena')]);
    expect(waiting).toContain('Visible to Pasqual, Lena');
    expect(waiting).not.toContain('can’t open');
  });

  it('sends nothing to somebody added in between, and lets the same post go out once its readers were reviewed again', async () => {
    readParticipants.mockReset().mockImplementation(readers('seen-again', ['Pasqual', 'Lena']));
    failedPost('discussion_audience_changed', 'retry');
    const screen = await renderScreen(<DiscussionDetailsView active
      target={{ kind: 'discussion', address: { serverId: 'srv_discussion_selection_a' }, discussionId: 'discussion-a' }} />);
    expect(screen.findByTestId('session-discussion-mutation-retry')).toBeNull();
    expect(screen.getTextContent()).toContain('Not sent. More people can read this now.');
    expect(screen.getTextContent()).toContain('Visible to Pasqual, Lena, and anyone who joins the Team later');
    await press(screen, 'session-discussion-audience-review-send');
    expect(repositoryRetry).toHaveBeenLastCalledWith('post-local-failed', undefined, { reviewedAudience: 'seen-again' });
    await press(screen, 'session-discussion-audience-review-edit');
    expect(draftState.releaseSubmittedAttempt).toHaveBeenCalled();
    expect(repositoryDismiss).toHaveBeenCalledWith('post-local-failed');
  });

  it('holds a draft with files back while its readers cannot be checked, and asks again', async () => {
    readParticipants.mockReset().mockImplementation(async (_id: string, _signal?: AbortSignal, includeAudience?: true) => includeAudience
      ? { kind: 'failed', errorCode: 'offline' }
      : { kind: 'succeeded', value: DiscussionParticipantsListResponseV1Schema.parse({
        discussionId: 'discussion-a', ownerAccountId: 'viewer', access: 'owner', grants: [], participants: [] }) });
    const screen = await renderScreen(<DiscussionDetailsView active
      target={{ kind: 'discussion', address: { serverId: 'srv_discussion_selection_a' }, discussionId: 'discussion-a' }} />);
    await act(async () => { (composerProps.current?.onCarriesMaterialChange as (carries: boolean) => void)(true); });
    expect(composerProps.current?.isSendDisabled).toBe(true);
    const asked = readParticipants.mock.calls.filter(call => call[2] === true).length;
    await press(screen, 'session-discussion-visible-to-retry');
    expect(readParticipants.mock.calls.filter(call => call[2] === true).length).toBe(asked + 1);
    await act(async () => { (composerProps.current?.onCarriesMaterialChange as (carries: boolean) => void)(false); });
    expect(composerProps.current?.isSendDisabled).toBe(false);
  });

  it('re-enables the composer after a definitive refusal, names the reason, and dismisses it with the draft intact', async () => {
    failedPost('discussion_invalid_mention', 'dismiss');
    draftState.text = 'Refused message';
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );

    expect(composerProps.current?.disabled).toBe(false);
    expect(
      screen.findByTestId('session-discussion-message-status-post-local-failed')
        ?.props.children,
    ).toBe('Someone you mentioned doesn’t have access to this Discussion.');
    expect(screen.findByTestId('session-discussion-mutation-retry')).toBeNull();

    await press(screen, 'session-discussion-mutation-dismiss');
    expect(draftState.releaseSubmittedAttempt).toHaveBeenCalledTimes(1);
    expect(repositoryDismiss).toHaveBeenCalledWith('post-local-failed');
    expect((composerProps.current?.value as { text: string }).text).toBe(
      'Refused message',
    );
  });

  it.each([
    { manageAccess: true, sessionMention: false },
    { manageAccess: false, sessionMention: false },
    { manageAccess: true, sessionMention: true },
  ])('names who is missing and offers to invite them only to somebody who may (%s)', async ({ manageAccess, sessionMention }) => {
    failedPost(sessionMention ? 'discussion_access_forbidden' : 'discussion_invalid_mention', 'dismiss');
    const mutation = snapshot.mutations as Record<string, Record<string, unknown>>;
    const participant = sessionMention ? { kind: 'session', sessionId: 'review-session' } : { kind: 'account', accountId: 'cara' };
    mutation['post-local-failed'] = { ...mutation['post-local-failed'], missingAccountIds: ['cara'], mentionedAccountIds: sessionMention ? [] : ['cara'],
      content: { v: 1, parts: [{ t: 'mention', participant }, { t: 'text', text: ' look' }] } };
    const { capabilities } = snapshot.threads['discussion-a'].summary;
    const before = capabilities.manageAccess;
    capabilities.manageAccess = manageAccess;
    const users = getStorage().getState().users;
    getStorage().setState({ profileScope: { serverId: 'srv_discussion_selection_a', accountId: 'viewer' },
      users: { ...users, cara: UserProfileSchema.parse({ id: 'cara', firstName: 'Cara', lastName: null, name: 'Cara',
        username: 'cara', avatar: null, bio: null, status: 'none', publicKey: null }) } });
    try {
      const screen = await renderScreen(
        <DiscussionDetailsView
          target={{ kind: 'discussion', address: { serverId: 'srv_discussion_selection_a' }, discussionId: 'discussion-a' }}
          active
        />,
      );
      expect(screen.findByTestId('session-discussion-message-status-post-local-failed')?.props.children)
        .toBe('Cara isn’t in this Discussion.');
      if (!manageAccess) {
        expect(screen.findByTestId('session-discussion-mutation-invite')).toBeNull();
        expect(screen.findByTestId('session-discussion-mutation-dismiss')).not.toBeNull();
        return;
      }
      expect(screen.findByTestId('session-discussion-mutation-dismiss')).toBeNull();
      expect(screen.findByTestId('session-discussion-mutation-invite')?.props.accessibilityLabel)
        .toBe(sessionMention ? 'Share and ask' : 'Invite and send');
      await press(screen, 'session-discussion-mutation-invite');
      expect(repositoryInviteMissing).toHaveBeenCalledWith('post-local-failed');
    } finally {
      capabilities.manageAccess = before;
      getStorage().setState({ users });
    }
  });

  it('keeps a transient failure retryable under its own reason', async () => {
    failedPost('offline', 'retry');
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );

    // The next message can be written; it goes out once this one did.
    expect(composerProps.current?.disabled).not.toBe(true);
    expect(composerProps.current?.isSendDisabled).toBe(true);
    expect(
      screen.findByTestId('session-discussion-message-status-post-local-failed')
        ?.props.children,
    ).toBe('You’re offline. Reconnect to continue.');
    expect(
      screen.findByTestId('session-discussion-mutation-dismiss'),
    ).toBeNull();
    await press(screen, 'session-discussion-mutation-retry');
    expect(repositoryRetry).toHaveBeenCalledWith('post-local-failed');
  });

  it('replaces a dismissable refusal with a fresh attempt on the next send', async () => {
    failedPost('discussion_archived', 'dismiss');
    draftState.text = 'Second try';
    await renderScreen(
      <DiscussionDetailsView
        target={{
          kind: 'discussion',
          address: { serverId: 'srv_discussion_selection_a' },
          discussionId: 'discussion-a',
        }}
        active
      />,
    );

    await act(async () => {
      await (
        composerProps.current?.onSend as (content: unknown) => Promise<void>
      )({ v: 1, parts: [{ t: 'text', text: 'Second try' }] });
    });

    expect(repositoryDismiss).toHaveBeenCalledWith('post-local-failed');
    expect(repositoryPost).toHaveBeenCalledTimes(1);
    expect(
      (repositoryPost.mock.calls[0] as unknown as [{ localId: string }])[0]
        .localId,
    ).not.toBe('post-local-failed');
  });

  it.each([
    [undefined, false], [undefined, true], ['plain', false], ['e2ee', false],
  ] as const)('keeps refused creation drafts (%s, Session=%s)', async (mode, inSession) => {
    if (mode) {
      draftState.passage = captureDocPassageV1({
        ref: { kind: 'doc', artifactId: 'runbook', serverId: 'srv_discussion_selection_a' },
        revision: { headerVersion: 1, bodyVersion: 1 },
        source: 'Selected passage.',
        range: { start: 0, end: 17 },
      });
      draftState.itemEncryptionMode = mode;
    }
    (snapshot.mutations as Record<string, unknown>)['create-local-failed'] = {
      kind: 'create',
      localId: 'create-local-failed',
      messageLocalId: 'create-message-failed',
      status: 'failed',
      errorCode: mode ? 'discussion_encryption_mode_mismatch' : 'discussion_post_denied',
      ...(mode ? { expectedItemEncryptionMode: mode, failureCause: { phase: 'discussion.create', errorClass: 'Error',
        errorCode: 'discussion_encryption_mode_mismatch', httpStatus: 400 } } : {}),
      recovery: 'dismiss',
      content: {
        v: 1,
        parts: [
          { t: 'text', text: 'Refused opener ' },
          {
            t: 'mention',
            participant: { kind: 'account', accountId: 'mention-private-456' },
          },
        ],
      },
      mentionedAccountIds: [],
      draftSubmission: {
        scope: { serverId: 'srv_discussion_selection_a', accountId: 'viewer' },
        address: { kind: 'newDiscussion' },
        currentness: { address: { kind: 'newDiscussion' }, mutationIds: {} },
      },
    };
    draftState.text = 'Refused opener';
    const renderNewDiscussion = () => (
      <DiscussionDetailsView
        target={{ kind: 'new', address: { serverId: 'srv_discussion_selection_a' },
          ...(inSession ? { anchor: { kind: 'session', sessionId: 'session-a' } } : {}) }}
        active
      />
    );
    const screen = await renderScreen(renderNewDiscussion());

    expect(composerProps.current?.disabled).toBe(false);
    expect(
      screen
        .findAllByType('EnrichedMarkdownText')
        .some(
          (node) =>
            node.props.markdown ===
            'Refused opener [Collaborator](happier-ref:account:mention-private-456)',
        ),
    ).toBe(true);
    const failure = screen.findAllByType(SurfaceStateCard).find((node) => node.props.testID === 'session-discussion-create-failure');
    expect(failure?.props.title).toBe(mode
      ? 'This item’s encryption changed. Reopen it and start a new comment; your text is kept.'
      : inSession ? 'You can no longer post in this Session.' : 'Permission denied');
    expect(screen.findByTestId('session-discussion-mutation-retry')).toBeNull();

    repositoryDismiss.mockImplementationOnce(() => {
      snapshot.mutations = {};
      return true;
    });
    await press(screen, 'session-discussion-mutation-dismiss');
    await screen.update(renderNewDiscussion());

    expect(composerProps.current?.value).toMatchObject({ text: 'Refused opener' });
    expect(screen.findByTestId('session-discussion-create-failure')).toBeNull();
    const content = { v: 1, parts: [{ t: 'text', text: 'Refused opener' }] };
    await act(async () => {
      (composerProps.current?.onSend as (content: unknown) => void)(content);
    });
    expect(repositoryCreate).toHaveBeenCalledTimes(1);
    expect(repositoryCreate).toHaveBeenCalledWith(expect.objectContaining({
      creationLocalId: expect.not.stringMatching(/^create-local-failed$/),
      messageLocalId: expect.not.stringMatching(/^create-message-failed$/),
      content: mode ? { kind: 'doc_passage_comment', passage: draftState.passage, content } : content,
    }));
  });

  it.each([
    {
      status: 'failed',
      errorCode: 'offline',
      message: t('session.collaboration.discussion.offline'),
    },
    {
      status: 'outcome_unknown',
      errorCode: 'outcome_unknown',
      failureCause: { phase: 'discussion.create', errorClass: 'TypeError', errorCode: null, httpStatus: null },
      message: t('session.collaboration.discussion.deliveryUnknown'),
    },
  ])('shows a retryable $status creation once, beside the retained draft', async ({ status, errorCode, failureCause, message }) => {
    (snapshot.mutations as Record<string, unknown>)['create-local-retry'] = {
      kind: 'create',
      localId: 'create-local-retry',
      messageLocalId: 'create-message-retry',
      status,
      errorCode,
      failureCause,
      recovery: 'retry',
      content: { v: 1, parts: [{ t: 'text', text: 'Keep this opener' }] },
      mentionedAccountIds: [],
      draftSubmission: {
        scope: { serverId: 'srv_discussion_selection_a', accountId: 'viewer' },
        address: { kind: 'newDiscussion' },
        currentness: { address: { kind: 'newDiscussion' }, mutationIds: {} },
      },
    };
    draftState.text = 'Keep this opener';
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{ kind: 'new', address: { serverId: 'srv_discussion_selection_a' } }}
        active
      />,
    );

    const failure = screen.findAllByType(SurfaceStateCard).find((node) => node.props.testID === 'session-discussion-create-failure');
    expect(failure?.props.title).toBe(message);
    expect(failure?.props.diagnosticCode).toBe(errorCode);
    if (failureCause) expect(failure?.props.diagnosticDetail).toContain(failureCause.phase);
    expect(screen.findByTestId('session-discussion-message-status-create-message-retry')).toBeNull();
    expect(screen.findByTestId('session-discussion-create-retry')).not.toBeNull();
    expect((composerProps.current?.value as { text: string }).text).toBe('Keep this opener');
  });

  it('opens mobile Ask Agent in the same contextual Start with its source reference', async () => {
    deviceType.current = 'phone';
    const screen = await renderScreen(
      <DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId: 'srv_discussion_selection_a' }, discussionId: 'discussion-a' }}
        active
      />,
    );
    await selectMessage(screen, 'message-a');
    await press(screen, 'session-discussion-selection-ask-agent');
    expect(routerPush).not.toHaveBeenCalled();
    expect(pane.openDetailsTab).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'executionRunLauncher',
      resource: expect.objectContaining({ kind: 'executionRunLauncher', mode: 'conversation',
        source: { kind: 'discussion', serverId: 'srv_discussion_selection_a', discussionId: 'discussion-a',
          messageIds: ['message-a'], draftCorrelationId: expect.any(String) },
      }),
    }), { intent: 'preview', start: true });
  });
});
