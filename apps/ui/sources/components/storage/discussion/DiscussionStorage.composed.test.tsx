import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import * as React from 'react';
import { Dimensions } from 'react-native';
import { act } from 'react-test-renderer';
import type { ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatHappierDataBytes } from '@happier-dev/plugin-ui/presentation';
import { STORAGE_INVENTORY_PAGE_ACCEPT_V1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type {
  StorageInventoryItemV1,
  StorageInventoryV1,
} from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { DiscussionAttachmentRemovedV1 } from '@happier-dev/protocol/discussions/attachments';
import { DISCUSSION_CHANGE_HINT_V1, DISCUSSION_READ_STATE_CHANGE_HINT_V1 } from '@happier-dev/protocol/discussions';
import { publishMountedDiscussionChanges } from '@/sync/domains/discussions/discussionChangeWatch';
import { readDiscussionAttachmentPayloadsV1 } from '@happier-dev/protocol/discussions/content';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';

import { invokeTestInstanceHandler, renderScreen } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { createDiscussionClient } from '@/sync/api/discussions/discussionActions';
import {
  captureActiveServerAccountScopeLifetime,
  getActiveServerAccountScope,
  retireActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { createDiscussionRepository } from '@/sync/ops/discussions/discussionRepository';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import {
  PaneHeaderSlotProvider,
  PaneHeaderSlotScope,
  usePublishedPaneHeaderContent,
} from '@/components/appShell/panes/paneHeaderSlot';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { getVitestNodeBuiltin } from '@/dev/vitestNodeBuiltins';
import { saveFileBytes } from '@/sync/runtime/files/saveFileBytes';

// Navigation is the platform boundary: the route's params are the router's, and a press is a push.
const routerMock = vi.hoisted(() => ({
  spies: null as unknown as { push: ReturnType<typeof vi.fn>; replace: ReturnType<typeof vi.fn> },
  state: {
    pathname: '/discussions/discussion-1',
    params: {} as Record<string, string>,
  },
}));
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit');
  const mock = createExpoRouterMock({
    pathname: () => routerMock.state.pathname,
    params: () => routerMock.state.params,
    router: { canGoBack: () => false },
  });
  routerMock.spies = mock.spies;
  return mock.module;
});
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit');
  return createModalModuleMock({ confirmResult: true }).module;
});
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock();
});
// The file handoff crosses into the browser download or the OS share sheet.
vi.mock('@/sync/runtime/files/saveFileBytes', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/sync/runtime/files/saveFileBytes')>(),
  saveFileBytes: vi.fn(async () => 'saved'),
}));

import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { DiscussionDetailsPanel } from '@/components/discussions/DiscussionDetailsPanel';
import { DiscussionMessageAttachments } from '@/components/discussions/DiscussionMessageAttachments';
import { buildDiscussionRouteHref, buildDiscussionStorageRouteHref } from '@/components/discussions/discussionRoutes';
import { AccountStorageView } from '@/components/storage/account/AccountStorageView';
import { WorkspaceRouteBody as DiscussionStorageRoute } from '@/app/(app)/discussions/storage';
import type { DiscussionStorageSource } from './DiscussionStorage';

// Keep the lazy executable graph's first load outside the operation's behavior deadline.
await import('@/sync/ops/actions/defaultActionExecutor');

const initialState = getStorage().getState();
let disposeHome: (() => Promise<void>) | undefined;
afterEach(async () => {
  await act(async () => {
    await disposeHome?.();
    disposeHome = undefined;
    retireActiveServerAccountScopeLifetime();
    invalidateAccountEncryptionModeCache();
    getStorage().setState(initialState, true);
  });
  routerMock.state = { pathname: '/discussions/discussion-1', params: {} };
  vi.restoreAllMocks();
});

const ACCOUNT = 'viewer';
const DISCUSSION = 'discussion-1';
const VIDEO = '44444444-4444-4444-8444-000000000001';
const TRACE = '44444444-4444-4444-8444-000000000002';
const ORPHAN = '44444444-4444-4444-8444-000000000003';
const MB = 1_000_000;
const TRACE_BYTES = Buffer.from('network trace file\n');
const TRACE_FILE_BYTES = TRACE_BYTES.length;
const { createHash } = getVitestNodeBuiltin<typeof import('node:crypto')>('node:crypto');
const TRACE_DIGEST = createHash('sha256').update(TRACE_BYTES).digest('hex');
const storage = (bytes: number) =>
  formatHappierDataBytes(bytes, { kind: 'storage' });
const footprint = (bytes: number) => `artifacts.browser.storageView.footprint.size(size=${storage(bytes)})`;

/** The Discussion's files as the storage read owner reports them, with its own admission per row. */
const PAGE_1: StorageInventoryItemV1[] = [
  {
    id: VIDEO,
    kind: 'discussionAttachments',
    storedSizeBytes: 64.2 * MB,
    createdAt: 1,
    viewerMayRemove: false,
    location: {
      kind: 'discussion',
      discussionId: DISCUSSION,
      messageId: 'message-1',
      attachmentId: VIDEO,
    },
  },
  {
    id: TRACE,
    kind: 'discussionAttachments',
    storedSizeBytes: 9.8 * MB,
    createdAt: 2,
    viewerMayRemove: true,
    location: {
      kind: 'discussion',
      discussionId: DISCUSSION,
      messageId: 'message-2',
      attachmentId: TRACE,
    },
  },
];
// A file whose message this device has not loaded, and whose admission the server left out.
const PAGE_2: StorageInventoryItemV1[] = [
  {
    id: ORPHAN,
    kind: 'discussionAttachments',
    storedSizeBytes: 3.6 * MB,
    createdAt: 3,
    location: {
      kind: 'discussion',
      discussionId: DISCUSSION,
      messageId: 'message-9',
      attachmentId: ORPHAN,
    },
  },
];

function summary(totalBytes: number): StorageInventoryV1 {
  return {
    totalBytes,
    artifactLimitBytes: null,
    unmeasuredKinds: [],
    byKind: {
      artifacts: 0,
      pluginArtifacts: 0,
      discussionAttachments: totalBytes,
      accountPets: 0,
      pluginCollections: 0,
    },
  };
}

const fileMessage = (
  id: string,
  authorAccountId: string,
  blobId: string,
  name: string,
  sizeBytes: number,
) => ({
  id,
  authorAccountId,
  accountActor: null,
  createdAt: 1,
  content: {
    v: 1 as const,
    parts: [
      {
        t: 'attachment' as const,
        attachment: {
          kind: 'file' as const,
          id: blobId,
          name,
          file: {
            blobId,
            mime: 'application/octet-stream',
            sizeBytes,
            sha256: blobId === TRACE ? TRACE_DIGEST : 'a'.repeat(64),
          },
        },
      },
    ],
  },
});

const MESSAGES = [
  fileMessage('message-1', 'mika', VIDEO, 'checkout-bug-repro.mov', 64.2 * MB),
  fileMessage('message-2', ACCOUNT, TRACE, 'network-trace.har', TRACE_FILE_BYTES),
];

/** The same messages as the Home stores them in a plain Discussion, for its exact message read. */
const toWire = (message: (typeof MESSAGES)[number], seq: number) => ({
  ...message,
  discussionId: DISCUSSION,
  localId: null,
  seq,
  accountActor: {
    v: 1 as const,
    accountId: message.authorAccountId,
    profile: { name: message.authorAccountId === ACCOUNT ? 'Leeroy' : 'Mika Tanaka', firstName: null, lastName: null, username: null, avatarUrl: null },
  },
  producerV1: null,
  content: { t: 'plain' as const, v: message.content },
  mentionedAccountIds: [],
});
// The open thread's window starts at seq 2; the older message below it is seq 1.
const WIRE_MESSAGES = MESSAGES.map((message, index) => toWire(message, index + 2));
/** An older message, outside the window the open thread has loaded, that carries the second page's file. */
const OFF_WINDOW_MESSAGE = toWire(fileMessage('message-9', 'mika', ORPHAN, 'load-test-results.csv', 3.6 * MB), 1);

let scopedReads: URL[] = [];
let scopedAccepts: Array<string | null> = [];
let accountReads: URL[] = [];
let removals: string[] = [];
/** Every exact message read (`POST /v1/discussions/messages/read`), with the pairs it asked for. */
let exactReads: Array<ReadonlyArray<Readonly<{ discussionId: string; messageId: string }>>> = [];

async function serve(options: Readonly<{
  accountFileRows?: boolean;
  offWindowReadable?: boolean;
  refuseFirstOnce?: boolean;
  /** The Home refuses the first ask for the next page with its typed cursor refusal. */
  refuseNextOnce?: boolean;
  rowsOnlyContinuation?: boolean;
  holdContinuation?: Promise<void>;
  /** The first exact message read fails with the Discussion owner's typed refusal. */
  failFirstExactRead?: boolean;
  refuseRefreshOnce?: 'discussion' | 'account';
  /** The Discussion holds no files. */
  empty?: boolean;
  removedElsewhere?: () => boolean;
}> = {}) {
  let refuseNext = options.refuseNextOnce === true;
  let failExact = options.failFirstExactRead === true;
  let refuseRefresh = options.refuseRefreshOnce;
  const readable = options.offWindowReadable ? [...WIRE_MESSAGES, OFF_WINDOW_MESSAGE] : WIRE_MESSAGES;
  scopedReads = [];
  scopedAccepts = [];
  accountReads = [];
  removals = [];
  exactReads = [];
  const served = await serveActionHomes({
    homes: [
      {
        key: 'owner',
        serverUrl: 'https://discussion-storage.test',
        accountId: ACCOUNT,
      },
    ],
    route: (request) => {
      if (
        request.path === '/v1/features' ||
        request.path === '/v1/features/authenticated'
      ) {
        const features = createRootLayoutFeaturesResponse();
        for (const id of [
          'sharing.session',
          'sharing.public',
          'sessions.conversations',
          'teams',
        ] as const)
          tryWriteServerEnabledBitInPlace(features, id, true);
        return Response.json(features);
      }
      if (request.path === '/v1/artifacts/storage/usage') {
        const afterRemoval = options.removedElsewhere?.() || options.refuseRefreshOnce !== undefined && removals.length > 0;
        if (request.url.searchParams.get('discussionId') !== DISCUSSION) {
          accountReads.push(request.url);
          if (afterRemoval && refuseRefresh === 'account') {
            refuseRefresh = undefined;
            return Response.json({ error: 'storage_size_out_of_range' }, { status: 503 });
          }
          const items = options.accountFileRows && request.url.searchParams.get('kinds') !== '' ? [...PAGE_1, ...PAGE_2] : [];
          const account = summary((afterRemoval ? 1_830.2 : 1_840) * MB);
          return Response.json({ ...account, page: { items },
            ...(options.accountFileRows ? {
              byKind: { ...account.byKind, artifacts: (1_840 - 77.6) * MB, discussionAttachments: 77.6 * MB },
              kinds: { discussionAttachments: { storedSizeBytes: 77.6 * MB, itemCount: 3 } },
            } : {}),
          });
        }
        scopedReads.push(request.url);
        scopedAccepts.push(request.headers.get('accept'));
        if (options.refuseFirstOnce && scopedReads.length === 1) {
          return Response.json({ error: 'storage_size_out_of_range' }, { status: 503 });
        }
        if (options.empty) {
          return Response.json({ ...summary(0), kinds: { discussionAttachments: { storedSizeBytes: 0, itemCount: 0 } }, page: { items: [] } });
        }
        const second = request.url.searchParams.get('cursor') === 'page-2';
        if (afterRemoval && !second && refuseRefresh === 'discussion') {
          refuseRefresh = undefined;
          return Response.json({ error: 'storage_size_out_of_range' }, { status: 503 });
        }
        if (second && refuseNext) {
          refuseNext = false;
          return Response.json({ error: 'invalid_storage_inventory_cursor' }, { status: 400 });
        }
        if (second && options.holdContinuation) {
          return options.holdContinuation.then(() => Response.json({ page: { items: PAGE_2 } }));
        }
        if (second && options.rowsOnlyContinuation && request.headers.get('accept') === STORAGE_INVENTORY_PAGE_ACCEPT_V1) {
          return Response.json({ page: { items: PAGE_2 } });
        }
        return Response.json({
          ...summary((afterRemoval ? 67.8 : 77.6) * MB),
          // The scope's whole count, across both pages.
          kinds: { discussionAttachments: { storedSizeBytes: (afterRemoval ? 67.8 : 77.6) * MB, itemCount: afterRemoval ? 2 : 3 } },
          page: request.url.searchParams.get('kinds') === ''
            ? { items: [] }
            : second ? { items: PAGE_2 } : { items: afterRemoval ? PAGE_1.filter(item => item.id !== TRACE) : PAGE_1, nextCursor: 'page-2' },
        });
      }
      if (request.path === '/v1/discussions/messages/read' && request.method === 'POST') {
        const asked = (request.body as { messages: Array<{ discussionId: string; messageId: string }> }).messages;
        exactReads.push(asked);
        if (failExact) {
          failExact = false;
          return Response.json({ error: 'discussion_content_unavailable' }, { status: 409 });
        }
        // Unless the case makes it readable, `message-9` is not readable by this viewer: the Home leaves it out.
        const messages = readable.filter((message) => asked.some((pair) => pair.discussionId === DISCUSSION && pair.messageId === message.id));
        return Response.json({ discussions: messages.length === 0 ? [] : [{ discussionId: DISCUSSION,
          titleContent: { t: 'plain', v: { v: 1, title: 'Checkout bug triage' } },
          keyContext: { encryptionMode: 'plain', keyReadiness: true, dataEncryptionKey: null }, messages }] });
      }
      if (request.method === 'GET' && request.path === `/v1/discussions/${DISCUSSION}`) {
        const { id, localId, seq, authorAccountId, accountActor, producerV1, createdAt, content } = WIRE_MESSAGES[1]!;
        return Response.json({ discussion: {
          id: DISCUSSION, ownerAccountId: ACCOUNT, encryptionMode: 'plain', access: 'owner', anchor: null,
          keyReadiness: true, dataEncryptionKey: null, creationLocalId: null,
          titleContent: { t: 'plain', v: { v: 1, title: 'Checkout bug triage' } },
          latestMessage: { id, localId, seq, authorAccountId, accountActor, producerV1, createdAt, content },
          messageSeq: seq, lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: [],
          archivedAt: null, capabilities: { postMessages: true, rename: true, archive: true, restore: false,
            askAgent: true, sendToSession: true, manageAccess: true, leave: false },
        } });
      }
      if (request.method === 'GET' && request.path === `/v1/discussions/${DISCUSSION}/messages`) {
        const message = WIRE_MESSAGES[1]!;
        return Response.json({ messages: [message], hasMoreOlder: false, messageSeq: message.seq });
      }
      if (request.method === 'GET' && request.path === `/v1/discussions/${DISCUSSION}/messages/message-2/attachments/${TRACE}`) {
        return Response.json({ blobId: TRACE, content: { t: 'plain', v: TRACE_BYTES.toString('base64') } });
      }
      if (
        request.method === 'DELETE' &&
        request.path.includes('/attachments/')
      ) {
        removals.push(request.path);
        return Response.json({
          blobId: TRACE,
          removedByAccountId: ACCOUNT,
        } satisfies DiscussionAttachmentRemovedV1);
      }
      return undefined;
    },
  });
  disposeHome = served.dispose;
  return served.restoreActiveConnection();
}

function textOf(node: ReactTestInstance | null): string {
  if (node === null) return '';
  return node.children
    .map((child) => (typeof child === 'string' ? child : textOf(child)))
    .join('');
}

type Screen = Awaited<ReturnType<typeof renderScreen>>;

/** Each file row's "…" menu ids, by row key. */
function rowMenus(screen: Screen): Map<string, string[]> {
  const menus = new Map<string, string[]>();
  for (const key of [VIDEO, TRACE, ORPHAN]) {
    const row = screen
      .findAll((node) => node.props.testID === `storage:discussion:file:${key}`)
      .at(0);
    if (!row) continue;
    const menu = row
      .findAll(
        (node) =>
          Array.isArray(node.props.items) &&
          typeof node.props.onSelect === 'function' &&
          node.props.triggerIcon === 'more',
      )
      .at(0);
    menus.set(
      key,
      menu
        ? (menu.props.items as Array<{ id: string }>).map((item) => item.id)
        : [],
    );
  }
  return menus;
}

async function layOut(screen: Screen) {
  await vi.waitFor(() =>
    expect(
      screen.findHostByTestId('storage:discussion:files:stage'),
    ).not.toBeNull(),
  );
  await act(async () => {
    invokeTestInstanceHandler(
      screen.findHostByTestId('storage:discussion:files:stage'),
      'onLayout',
      { nativeEvent: { layout: { x: 0, y: 0, width: 340, height: 800 } } },
    );
  });
}

/** The pane's header band reads what the open tab publishes (the right sidebar's `RightSidebarPaneHeader`). */
function HeaderProbe(
  props: Readonly<{
    onRead: (content: ReturnType<typeof usePublishedPaneHeaderContent>) => void;
  }>,
) {
  props.onRead(usePublishedPaneHeaderContent('discussionDetails'));
  return null;
}

function source(ownerAccountId = ACCOUNT): DiscussionStorageSource {
  const scope = getActiveServerAccountScope();
  if (!scope) throw new Error('No active Account');
  return {
    scope,
    discussionId: DISCUSSION,
    ownerAccountId,
    title: 'Checkout bug triage',
    messages: MESSAGES,
    authorLabel: (message) =>
      message.authorAccountId === ACCOUNT ? 'You' : 'Mika Tanaka',
  };
}

async function renderDiscussionStorageWithCommands(children: React.ReactNode) {
  const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
  const { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } =
    await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
  const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
  function Publication() {
    const commands = useCurrentUiContextComposedCommands();
    usePublishCurrentUiContext(React.useMemo(() => ({ commands }), [commands]));
    return null;
  }
  return renderMountedCurrentUiContext(
    <CurrentUiContextCommandsProvider authority={captureActiveServerAccountScopeLifetime()}>
      <Publication />
      {children}
    </CurrentUiContextCommandsProvider>,
  );
}

async function invokeDiscussionStorageCommand(title: string) {
  const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
  const scope = getActiveServerAccountScope()!;
  const executor = createDefaultActionExecutor();
  const caller = { serverId: scope.serverId, surface: 'agent' as const, authority: 'account_automation' as const };
  const read = await executor.execute('ui.current_context.read', {}, caller);
  expect(read.ok).toBe(true);
  if (!read.ok) throw new Error(read.errorCode);
  const command = (read.result as { commands: readonly { id: string; title: string }[] }).commands.find((row) => row.title === title);
  expect(command, title).toBeDefined();
  await act(async () => {
    expect(await executor.execute('ui.current_context.command.invoke', { commandId: command!.id }, caller)).toMatchObject({ ok: true });
  });
}

describe('Storage from a Discussion’s Details (storage-view lab scene 5 A)', () => {
  it('shows the same file size on the message chip and in both Storage views', async () => {
    vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 2, fontScale: 1 });
    const disconnect = await serve({ accountFileRows: true });
    try {
      const { scope } = source();
      const client = createDiscussionClient({ scope, availability: 'available' });
      const repository = createDiscussionRepository({ scope, address: { serverId: scope.serverId }, client });
      const message = MESSAGES[1]!;
      const expected = storage(TRACE_FILE_BYTES);
      const chip = await renderScreen(<DiscussionMessageAttachments
        reader={{ repository, client, discussionId: DISCUSSION }}
        messageId={message.id}
        attachments={readDiscussionAttachmentPayloadsV1(message.content)}
      />);
      try {
        expect(textOf(chip.findHostByTestId('message-attachments-row'))).toContain(expected);
      } finally {
        await chip.unmount();
      }

      const href = buildDiscussionStorageRouteHref({ serverId: scope.serverId, discussionId: DISCUSSION });
      const url = new URL(href, 'https://app.test');
      routerMock.state = { pathname: url.pathname, params: Object.fromEntries(url.searchParams) };
      const discussion = await renderScreen(<AppPaneProvider><DiscussionStorageRoute /></AppPaneProvider>);
      let discussionSize: string;
      try {
        await layOut(discussion);
        const row = `storage:discussion:file:${TRACE}`;
        await vi.waitFor(() => expect(textOf(discussion.findHostByTestId(row))).toContain('network-trace.har'));
        discussionSize = textOf(discussion.findHostByTestId(`${row}:size`));
        const summaryText = textOf(discussion.findHostByTestId('storage:discussion:say'));
        expect.soft(summaryText).toContain(footprint(77.6 * MB));
        expect.soft(summaryText).toContain('artifacts.browser.storageView.footprint.overhead');
      } finally {
        await discussion.unmount();
      }

      routerMock.state = { pathname: '/settings/storage', params: {} };
      const account = await renderScreen(<AppPaneProvider><AccountStorageView initialFilter="all" /></AppPaneProvider>);
      try {
        const stage = 'storage:collection:stage';
        await vi.waitFor(() => expect(account.findHostByTestId(stage)).not.toBeNull());
        await act(async () => {
          invokeTestInstanceHandler(account.findHostByTestId(stage), 'onLayout',
            { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 800 } } });
        });
        const row = `storage:item:discussionAttachments-${TRACE}`;
        await vi.waitFor(() => expect(textOf(account.findHostByTestId(row))).toContain('network-trace.har'));
        expect({ discussion: discussionSize, account: textOf(account.findHostByTestId(`${row}:size`)) })
          .toEqual({ discussion: expected, account: expected });
        const unreadableSize = account.findHostByTestId(`storage:item:discussionAttachments-${ORPHAN}:size`);
        expect(unreadableSize?.props.accessibilityLabel).toBe('artifacts.browser.storage.sizeUnknown');
        expect(textOf(account.findHostByTestId('storage:account-figure'))).toContain(storage(1_840 * MB));
        const category = textOf(account.findHostByTestId('storage:kind:discussionAttachments'));
        expect(category).toContain(storage(77.6 * MB));
        expect.soft(category).toContain('artifacts.browser.storageView.footprint.overhead');
      } finally {
        await account.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it('waits for the Discussion Storage page to be shown before reading names from an arriving continuation', async () => {
    const continuation = createDeferred<void>();
    const disconnect = await serve({ offWindowReadable: true, holdContinuation: continuation.promise });
    try {
      const href = buildDiscussionStorageRouteHref({ serverId: source().scope.serverId, discussionId: DISCUSSION });
      const url = new URL(href, 'https://app.test');
      routerMock.state = { pathname: url.pathname, params: Object.fromEntries(url.searchParams) };
      const view = (presented: boolean) => (
        <PluginSurfaceFocusEligibilityProvider active={false} presentationActive={presented}>
          <AppPaneProvider>
            <DiscussionStorageRoute />
          </AppPaneProvider>
        </PluginSurfaceFocusEligibilityProvider>
      );
      const page = await renderScreen(view(true));
      try {
        await layOut(page);
        await vi.waitFor(() => expect(textOf(page.findHostByTestId(`storage:discussion:file:${TRACE}`))).toContain('network-trace.har'));
        expect(exactReads).toHaveLength(1);
        await act(async () => { invokeTestInstanceHandler(page.findHostByTestId('storage:discussion:more'), 'onPress'); });
        await vi.waitFor(() => expect(scopedReads).toHaveLength(2));
        await page.update(view(false));
        await act(async () => { continuation.resolve(); });
        await vi.waitFor(() => expect(page.findHostByTestId(`storage:discussion:file:${ORPHAN}`)).not.toBeNull());
        const whileHidden = exactReads.length - 1;

        await page.update(view(true));
        await vi.waitFor(() => expect(textOf(page.findHostByTestId(`storage:discussion:file:${ORPHAN}`))).toContain('load-test-results.csv'));
        expect(exactReads[1]).toEqual([{ discussionId: DISCUSSION, messageId: 'message-9' }]);
        expect({ whileHidden, onReturn: exactReads.length - 1 - whileHidden, inventoryReads: scopedReads.length })
          .toEqual({ whileHidden: 0, onReturn: 1, inventoryReads: 2 });
      } finally {
        continuation.resolve();
        await page.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it.each(['pane', 'page'] as const)('updates open Discussion Storage after remote attachment removal (%s)', async (surface) => {
    let removed = false;
    const disconnect = await serve({ removedElsewhere: () => removed });
    const { scope } = source();
    const url = new URL(buildDiscussionStorageRouteHref({ serverId: scope.serverId, discussionId: DISCUSSION }), 'https://app.test');
    routerMock.state = { pathname: url.pathname, params: Object.fromEntries(url.searchParams) };
    const screen = await renderScreen(
      <AppPaneProvider>
        {surface === 'pane' ? (
          <SurfaceStateSizeProvider size="pane">
            <PaneHeaderSlotProvider>
              <PaneHeaderSlotScope slotKey="discussionDetails">
                <DiscussionDetailsPanel actions={[]} storage={source()} />
              </PaneHeaderSlotScope>
            </PaneHeaderSlotProvider>
          </SurfaceStateSizeProvider>
        ) : <DiscussionStorageRoute />}
      </AppPaneProvider>,
    );
    const signal = (discussionId: string, cursor: number, hint: typeof DISCUSSION_CHANGE_HINT_V1) => act(async () => {
      publishMountedDiscussionChanges({ ...scope, changes: [{ kind: 'discussion', entityId: discussionId, cursor, changedAt: cursor, hint }] });
    });
    try {
      if (surface === 'pane') {
        await vi.waitFor(() => expect(textOf(screen.findHostByTestId('discussion-details-storage'))).toContain(storage(77.6 * MB)));
        await act(async () => invokeTestInstanceHandler(screen.findHostByTestId('discussion-details-storage'), 'onPress'));
      }
      await layOut(screen);
      const file = () => screen.findHostByTestId(`storage:discussion:file:${TRACE}`);
      const total = () => textOf(screen.findHostByTestId('storage:discussion'));
      const accountTotal = () => textOf(screen.findHostByTestId('storage:discussion:share-figure'));
      await vi.waitFor(() => expect(file()).not.toBeNull());
      expect(total()).toContain(storage(77.6 * MB));
      if (surface === 'pane') await vi.waitFor(() => expect(accountTotal()).toContain(storage(1_840 * MB)));
      const before = scopedReads.length;
      const beforeAccount = accountReads.length;
      await signal(DISCUSSION, 1, DISCUSSION_READ_STATE_CHANGE_HINT_V1);
      expect(scopedReads).toHaveLength(before);
      expect(accountReads).toHaveLength(beforeAccount);
      await signal(DISCUSSION, 1, {
        ...DISCUSSION_CHANGE_HINT_V1, messageChanges: { latestSeq: 3, append: true, previousResourceCursor: 0, previous: [] },
      });
      expect(scopedReads).toHaveLength(before);
      expect(accountReads).toHaveLength(beforeAccount);
      await signal('another-thread', 2, DISCUSSION_CHANGE_HINT_V1);
      expect(scopedReads).toHaveLength(before);
      removed = true;
      await signal(DISCUSSION, 3, {
        ...DISCUSSION_CHANGE_HINT_V1, messageChanges: { latestSeq: 2, previousResourceCursor: 0, previous: [] },
      });
      await vi.waitFor(() => {
        expect(file()).toBeNull();
        expect(total()).toContain(storage(67.8 * MB));
        if (surface === 'pane') expect(accountTotal()).toContain(storage(1_830.2 * MB));
      });
      expect(removals).toEqual([]);
    } finally {
      await screen.unmount();
      await disconnect();
    }
  });

  it.each(['discussion', 'account'] as const)('retries only the failed %s inventory after a successful file removal', async (failedRead) => {
    const disconnect = await serve({ refuseRefreshOnce: failedRead });
    const inventoryFetch = vi.spyOn(await import('@/sync/api/artifacts/apiArtifacts'), 'fetchStorageInventory');
    const screen = await renderScreen(
      <AppPaneProvider>
        <SurfaceStateSizeProvider size="pane">
          <PaneHeaderSlotProvider>
            <PaneHeaderSlotScope slotKey="discussionDetails">
              <DiscussionDetailsPanel actions={[]} storage={source()} />
            </PaneHeaderSlotScope>
          </PaneHeaderSlotProvider>
        </SurfaceStateSizeProvider>
      </AppPaneProvider>,
    );
    try {
      await vi.waitFor(() => expect(textOf(screen.findHostByTestId('discussion-details-storage'))).toContain(storage(77.6 * MB)));
      await act(async () => {
        invokeTestInstanceHandler(screen.findHostByTestId('discussion-details-storage'), 'onPress');
      });
      const shareFigure = () => textOf(screen.findHostByTestId('storage:discussion:share-figure'));
      await vi.waitFor(() => expect(shareFigure()).toContain(storage(1_840 * MB)));
      await layOut(screen);
      const menu = screen.findAll(node => Array.isArray(node.props.items) && typeof node.props.onSelect === 'function'
        && (node.props.items as Array<{ id: string }>).some(item => item.id === 'remove')).at(0)!;
      const readBeforeRemoval = inventoryFetch.mock.calls.length;
      await act(async () => { await menu.props.onSelect('remove'); });
      const failedFetchIndex = () => inventoryFetch.mock.calls.findIndex(([, options], index) =>
        index >= readBeforeRemoval && (options?.input?.scope?.kind === 'discussion') === (failedRead === 'discussion'));
      await vi.waitFor(() => expect(failedFetchIndex(), 'The failed inventory read started after Remove').toBeGreaterThanOrEqual(0));
      expect(removals).toEqual([`/v1/discussions/${DISCUSSION}/messages/message-2/attachments/${TRACE}`]);
      await act(async () => {
        await expect(inventoryFetch.mock.results[failedFetchIndex()]?.value).rejects.toMatchObject({ code: 'storage_size_out_of_range' });
      });
      const prefix = 'storage:discussion:refresh-failed';
      expect(screen.findHostByTestId(`storage:discussion:file:${VIDEO}`)).not.toBeNull();
      if (failedRead === 'account') expect(shareFigure()).toContain(storage(1_840 * MB));
      expect(screen.findHostByTestId(`${prefix}:retry`), `Retry after the settled ${failedRead} refresh refusal`).not.toBeNull();
      expect(screen.findHostByTestId('storage:discussion:retry')).toBeNull();
      await vi.waitFor(() => {
        expect(scopedReads).toHaveLength(2);
        expect(accountReads).toHaveLength(2);
      });
      const { Modal } = await import('@/modal');
      await screen.pressByTestIdAsync(`${prefix}:details`);
      expect(JSON.stringify(vi.mocked(Modal.alert).mock.calls.at(-1))).toContain('storage_size_out_of_range');
      await screen.pressByTestIdAsync(`${prefix}:retry`);
      await vi.waitFor(() => {
        expect(screen.findHostByTestId(`storage:discussion:file:${TRACE}`)).toBeNull();
        expect(shareFigure()).toContain(storage(1_830.2 * MB));
        expect(screen.findHostByTestId(`${prefix}:retry`)).toBeNull();
      });
      expect(scopedReads).toHaveLength(failedRead === 'discussion' ? 3 : 2);
      expect(accountReads).toHaveLength(failedRead === 'account' ? 3 : 2);
      expect(removals).toHaveLength(1);
    } finally { retireActiveServerAccountScopeLifetime(); await screen.unmount(); await disconnect(); }
  });

  it('shows the Discussion’s stored size in Details and opens its files in the pane, one scoped read per page', async () => {
    const disconnect = await serve({ offWindowReadable: true });
    let header: ReturnType<typeof usePublishedPaneHeaderContent> = null;
    try {
      const screen = await renderScreen(
        <AppPaneProvider>
          <SurfaceStateSizeProvider size="pane">
            <PaneHeaderSlotProvider>
              <PaneHeaderSlotScope slotKey="discussionDetails">
                <HeaderProbe
                  onRead={(content) => {
                    header = content;
                  }}
                />
                <DiscussionDetailsPanel actions={[]} storage={source()} />
              </PaneHeaderSlotScope>
            </PaneHeaderSlotProvider>
          </SurfaceStateSizeProvider>
        </AppPaneProvider>,
      );
      try {
        // The row says the scoped read's own total; it never sums the files.
        await vi.waitFor(() =>
          expect(
            textOf(screen.findHostByTestId('discussion-details-storage')),
          ).toContain(storage(77.6 * MB)),
        );
        expect.soft(textOf(screen.findHostByTestId('discussion-details-storage'))).toContain(footprint(77.6 * MB));
        expect(scopedReads).toHaveLength(1);
        expect(accountReads).toHaveLength(0);

        await act(async () => {
          invokeTestInstanceHandler(
            screen.findHostByTestId('discussion-details-storage'),
            'onPress',
          );
        });
        // The same view, in the pane, under a band that names it and goes back to Details.
        await vi.waitFor(() =>
          expect(screen.findHostByTestId('storage:discussion')).not.toBeNull(),
        );
        expect(header?.subpage?.title).toBe(
          'artifacts.browser.storageView.title',
        );
        await vi.waitFor(() =>
          expect(
            textOf(screen.findHostByTestId('storage:discussion:share-figure')),
          ).toContain(storage(1_840 * MB)),
        );
        expect(scopedReads).toHaveLength(1);
        expect(accountReads.map(url => url.searchParams.get('kinds'))).toEqual(['']);
        expect.soft(textOf(screen.findHostByTestId('storage:discussion:share-figure'))).toContain(footprint(77.6 * MB));
        await layOut(screen);
        // Names come from the loaded messages by the item's triple.
        await vi.waitFor(() =>
          expect(
            textOf(screen.findHostByTestId(`storage:discussion:file:${VIDEO}`)),
          ).toContain('checkout-bug-repro.mov'),
        );
        expect(
          textOf(screen.findHostByTestId(`storage:discussion:file:${TRACE}`)),
        ).toContain('network-trace.har');
        // The sentence counts the scope's files from the read's own count (3), not the page's rows (2).
        expect(textOf(screen.findHostByTestId('storage:discussion:say'))).toContain(
          `artifacts.browser.storageView.discussion.say(size=${footprint(77.6 * MB)},count=3)`,
        );
        // The owner's share row says whose total it is; the sentence keeps its ordinary body.
        expect(textOf(screen.findHostByTestId('storage:discussion:say'))).not.toContain(
          'artifacts.browser.storageView.discussion.sayVisible',
        );
        // Remove is offered only where the server admits it.
        expect(rowMenus(screen).get(VIDEO)).not.toContain('remove');
        expect(rowMenus(screen).get(TRACE)).toEqual(['show', 'download', 'remove']);
        // Every message on this page is already in the open thread: no message read.
        expect(exactReads).toHaveLength(0);

        await act(async () => {
          invokeTestInstanceHandler(
            screen.findHostByTestId('storage:discussion:more'),
            'onPress',
          );
        });
        await vi.waitFor(() =>
          expect(
            screen.findHostByTestId(`storage:discussion:file:${ORPHAN}`),
          ).not.toBeNull(),
        );
        expect(scopedReads).toHaveLength(2);
        expect(scopedReads[1]!.searchParams.get('cursor')).toBe('page-2');
        // The next page's file lives in an older message the open thread has not loaded: one batched read asks for
        // only that message, and the row takes the file's real name and sender from it.
        await vi.waitFor(() =>
          expect(
            textOf(screen.findHostByTestId(`storage:discussion:file:${ORPHAN}`)),
          ).toContain('load-test-results.csv'),
        );
        expect(textOf(screen.findHostByTestId(`storage:discussion:file:${ORPHAN}`))).toContain('Mika Tanaka');
        expect(exactReads).toEqual([[{ discussionId: DISCUSSION, messageId: 'message-9' }]]);
        expect(scopedReads).toHaveLength(2);
        expect(rowMenus(screen).get(ORPHAN)).not.toContain('remove');

        const traceMenu = screen
          .findAll(
            (node) =>
              Array.isArray(node.props.items) &&
              typeof node.props.onSelect === 'function' &&
              (node.props.items as Array<{ id: string }>).some(
                (item) => item.id === 'remove',
              ),
          )
          .at(0)!;
        await act(async () => {
          await traceMenu.props.onSelect('remove');
        });
        await vi.waitFor(() =>
          expect(removals.some((path) => path.includes(TRACE))).toBe(true),
        );

        await act(async () => {
          header!.subpage!.onBack();
        });
        await vi.waitFor(() =>
          expect(
            screen.findHostByTestId('discussion-details-storage'),
          ).not.toBeNull(),
        );
        expect(screen.findHostByTestId('storage:discussion')).toBeNull();
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it('shows shared Discussion bytes without treating them as part of the participant’s Account', async () => {
    const disconnect = await serve();
    try {
      const shared = source('another-account');
      const screen = await renderScreen(
        <AppPaneProvider>
          <SurfaceStateSizeProvider size="pane">
            <DiscussionDetailsPanel actions={[]} storage={shared} />
          </SurfaceStateSizeProvider>
        </AppPaneProvider>,
      );
      try {
        await vi.waitFor(() => expect(screen.findHostByTestId('discussion-details-storage')).not.toBeNull());
        await act(async () => {
          invokeTestInstanceHandler(
            screen.findHostByTestId('discussion-details-storage'),
            'onPress',
          );
        });
        await vi.waitFor(() =>
          expect(textOf(screen.findHostByTestId('storage:discussion'))).toContain(storage(77.6 * MB)),
        );
        expect(screen.findHostByTestId('storage:discussion:share-figure')).toBeNull();
        // A participant's total counts only the files on messages they can read: the pane says whose total it is.
        expect(textOf(screen.findHostByTestId('storage:discussion:say'))).toContain(
          'artifacts.browser.storageView.discussion.sayVisible(title=Checkout bug triage)',
        );
        expect(textOf(screen.findHostByTestId('storage:discussion:say'))).not.toContain(
          'artifacts.browser.storageView.discussion.sayBody',
        );
        expect(accountReads).toHaveLength(0);
        expect(scopedReads).toHaveLength(1);
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it('leaves Storage out of the Details of a Discussion that holds no files', async () => {
    const disconnect = await serve({ empty: true });
    try {
      const screen = await renderScreen(
        <AppPaneProvider>
          <SurfaceStateSizeProvider size="pane">
            <DiscussionDetailsPanel actions={[]} storage={source()} />
          </SurfaceStateSizeProvider>
        </AppPaneProvider>,
      );
      try {
        await vi.waitFor(() => expect(scopedReads).toHaveLength(1));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
        expect(screen.findHostByTestId('discussion-details-storage')).toBeNull();
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it('settles an old Storage link to a forgotten Home without requesting inventory', async () => {
    const disconnect = await serve();
    try {
      const url = new URL(buildDiscussionStorageRouteHref({ serverId: 'forgotten-home', discussionId: DISCUSSION }), 'https://app.test');
      routerMock.state = { pathname: url.pathname, params: Object.fromEntries(url.searchParams) };
      const page = await renderDiscussionStorageWithCommands(<DiscussionStorageRoute />);
      await vi.waitFor(() => expect(page.findHostByTestId('discussion-storage-unavailable')).not.toBeNull());
      expect(scopedReads).toEqual([]);
      expect(accountReads).toEqual([]);
      await page.pressByTestIdAsync('unavailable-destination.back');
      expect(routerMock.spies.replace).toHaveBeenLastCalledWith('/discussions');
      await page.unmount();
    } finally {
      await disconnect();
    }
  });

  it('on a phone pushes the Storage page, which reads the Discussion’s scope once per page', async () => {
    const disconnect = await serve();
    try {
      const details = await renderScreen(
        <AppPaneProvider>
          <SurfaceStateSizeProvider size="phone">
            <DiscussionDetailsPanel actions={[]} storage={source()} />
          </SurfaceStateSizeProvider>
        </AppPaneProvider>,
      );
      let href = '';
      try {
        await vi.waitFor(() =>
          expect(
            textOf(details.findHostByTestId('discussion-details-storage')),
          ).toContain(storage(77.6 * MB)),
        );
        await act(async () => {
          invokeTestInstanceHandler(
            details.findHostByTestId('discussion-details-storage'),
            'onPress',
          );
        });
        expect(details.findHostByTestId('storage:discussion')).toBeNull();
        expect(scopedReads.map(url => url.searchParams.get('kinds'))).toEqual(['']);
        href = String(routerMock.spies.push.mock.calls.at(-1)?.[0] ?? '');
      } finally {
        await details.unmount();
      }
      const url = new URL(href, 'https://app.test');
      expect(url.pathname).toBe('/discussions/storage');
      expect(url.searchParams.get('discussionId')).toBe(DISCUSSION);

      scopedReads = [];
      routerMock.state = {
        pathname: url.pathname,
        params: Object.fromEntries(url.searchParams),
      };
      const page = await renderScreen(
        <AppPaneProvider>
          <DiscussionStorageRoute />
        </AppPaneProvider>,
      );
      try {
        await layOut(page);
        await vi.waitFor(() =>
          expect(
            page.findHostByTestId(`storage:discussion:file:${TRACE}`),
          ).not.toBeNull(),
        );
        expect(scopedReads).toHaveLength(1);
        expect(scopedReads[0]!.searchParams.has('kinds')).toBe(false);
        // This device holds no thread for it: one exact read names the page's files, their senders and the Discussion.
        await vi.waitFor(() => expect(textOf(page.findHostByTestId(`storage:discussion:file:${VIDEO}`))).toContain('checkout-bug-repro.mov'));
        expect(textOf(page.findHostByTestId(`storage:discussion:file:${VIDEO}`))).toContain('Mika Tanaka');
        expect(textOf(page.findHostByTestId(`storage:discussion:file:${TRACE}`))).toContain('network-trace.har');
        expect(textOf(page.findHostByTestId('storage:discussion'))).toContain(
          'artifacts.browser.storageView.discussion.descriptionNamed(title=Checkout bug triage)');
        expect(textOf(page.findHostByTestId('storage:discussion:say'))).toContain(
          'artifacts.browser.storageView.discussion.sayVisible');
        expect(exactReads).toEqual([[{ discussionId: DISCUSSION, messageId: 'message-1' }, { discussionId: DISCUSSION, messageId: 'message-2' }]]);
        const traceRow = page.findAll((node) => node.props.testID === `storage:discussion:file:${TRACE}`)[0]!;
        const menu = traceRow.findAll((node) => Array.isArray(node.props.items) && node.props.triggerIcon === 'more'
          && typeof node.props.onSelect === 'function')[0]!;
        expect(menu.props.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'download' })]));
        await act(async () => { menu.props.onSelect('download'); });
        await vi.waitFor(() => expect(saveFileBytes).toHaveBeenCalledWith(expect.objectContaining({
          bytes: new Uint8Array(TRACE_BYTES), fileName: 'network-trace.har', mimeType: 'application/octet-stream',
        })), { timeout: 5000 });
        // The next page asks only for its own message; the Home leaves it out, so that row keeps the kind's name.
        await act(async () => { invokeTestInstanceHandler(page.findHostByTestId('storage:discussion:more'), 'onPress'); });
        await vi.waitFor(() => expect(exactReads).toHaveLength(2));
        expect(exactReads[1]).toEqual([{ discussionId: DISCUSSION, messageId: 'message-9' }]);
        await vi.waitFor(() => expect(textOf(page.findHostByTestId(`storage:discussion:file:${ORPHAN}`))).toContain(
          'artifacts.browser.storageView.items.titles.discussionAttachments'));
        expect(scopedReads).toHaveLength(2);
        // The phone page has no share of the Account, so it reads nothing else.
        expect(page.findHostByTestId('storage:discussion:share')).toBeNull();
        expect(rowMenus(page).get(VIDEO)).not.toContain('remove');
        expect(rowMenus(page).get(TRACE)).toContain('remove');
      } finally {
        await page.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it.each([
    { entry: 'menu', history: true, label: 'Checkout bug triage' },
    { entry: 'details', history: true, label: 'common.details' },
    { entry: 'details', history: false, label: 'Checkout bug triage' },
  ])('labels phone Storage Back for its destination ($entry, history=$history)', async ({ entry, history, label }) => {
    // A phone window: the workspace hosts the pushed page under its own navigation bar.
    vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 2, fontScale: 1 });
    const disconnect = await serve();
    let headerText: string;
    try {
      const scope = getActiveServerAccountScope();
      if (!scope) throw new Error('No active Account');
      let href = buildDiscussionStorageRouteHref({ serverId: scope.serverId, discussionId: DISCUSSION });
      if (entry === 'details') {
        const details = await renderScreen(
          <AppPaneProvider>
            <SurfaceStateSizeProvider size="phone">
              <DiscussionDetailsPanel actions={[]} storage={source()} />
            </SurfaceStateSizeProvider>
          </AppPaneProvider>,
        );
        try {
          await act(async () => {
            invokeTestInstanceHandler(details.findHostByTestId('discussion-details-storage'), 'onPress');
          });
          href = String(routerMock.spies.push.mock.calls.at(-1)?.[0] ?? '');
        } finally {
          await details.unmount();
        }
      }
      const url = new URL(href, 'https://app.test');
      const params = Object.fromEntries(url.searchParams);
      routerMock.state = { pathname: url.pathname, params };
      const back = vi.fn();
      const replace = vi.fn();
      const page = await renderScreen(
        <AppPaneProvider>
          <DestinationInstanceHost tabId="discussion-storage" phone ref={{ kind: 'discussionStorage', params }}
            pathname={url.pathname} focused visible
            navigation={{ push: () => {}, replace, back, canGoBack: () => history }}>
            <DiscussionStorageRoute />
          </DestinationInstanceHost>
        </AppPaneProvider>,
      );
      try {
        await layOut(page);
        await vi.waitFor(() => expect(page.findHostByTestId(`storage:discussion:file:${TRACE}`)).not.toBeNull());
        const bar = page.findHostByTestId('workspace-destination-header');
        headerText = textOf(bar);
        const backButton = bar!.findAll((node) => node.props.accessibilityLabel === 'common.back'
          && typeof node.props.onPress === 'function').at(0);
        expect(backButton).toBeDefined();
        await act(async () => { invokeTestInstanceHandler(backButton!, 'onPress'); });
        // Entered inside the app, Back returns the way the person came; a direct link goes to the Discussion it names.
        expect(back).toHaveBeenCalledTimes(history ? 1 : 0);
        if (!history) expect(replace).toHaveBeenCalledWith(buildDiscussionRouteHref({ target: {
          kind: 'discussion', address: { serverId: scope.serverId }, discussionId: DISCUSSION } }));
        expect(rowMenus(page).get(VIDEO)).toEqual(expect.arrayContaining(['show']));
        expect(rowMenus(page).get(TRACE)).toContain('remove');
      } finally {
        await page.unmount();
      }
    } finally {
      await disconnect();
    }
    expect(headerText).toContain(label);
  });

  it('lets an agent open the same scoped Storage pane through the mounted command the press opens', async () => {
    const disconnect = await serve();
    let header: ReturnType<typeof usePublishedPaneHeaderContent> = null;
    try {
      const screen = await renderDiscussionStorageWithCommands(
        <SurfaceStateSizeProvider size="pane">
          <PaneHeaderSlotProvider>
            <PaneHeaderSlotScope slotKey="discussionDetails">
              <HeaderProbe onRead={(content) => { header = content; }} />
              <DiscussionDetailsPanel actions={[]} storage={source()} />
            </PaneHeaderSlotScope>
          </PaneHeaderSlotProvider>
        </SurfaceStateSizeProvider>,
      );
      try {
        await vi.waitFor(() =>
          expect(textOf(screen.findHostByTestId('discussion-details-storage'))).toContain(storage(77.6 * MB)),
        );
        await invokeDiscussionStorageCommand('artifacts.browser.storageView.title');
        // The same pane the row's press opens, under the band that names it, over the same scoped read.
        await vi.waitFor(() => expect(screen.findHostByTestId('storage:discussion')).not.toBeNull());
        expect(header?.subpage?.title).toBe('artifacts.browser.storageView.title');
        expect(scopedReads).toHaveLength(1);
        expect(scopedReads.every((url) => url.searchParams.get('discussionId') === DISCUSSION)).toBe(true);
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it.each(['press', 'agent'] as const)('shows the first inventory refusal and retries the first page (%s)', async (via) => {
    const disconnect = await serve({ refuseFirstOnce: true });
    try {
      const screen = await renderDiscussionStorageWithCommands(
        <SurfaceStateSizeProvider size="pane">
          <DiscussionDetailsPanel actions={[]} storage={source()} />
        </SurfaceStateSizeProvider>,
      );
      try {
        await vi.waitFor(() => expect(screen.findHostByTestId('discussion-details-storage')).not.toBeNull());
        await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('discussion-details-storage'), 'onPress'); });
        await layOut(screen);
        await vi.waitFor(() => expect(screen.findHostByTestId('storage:discussion:retry')).not.toBeNull());
        expect(screen.findHostByTestId(`storage:discussion:file:${VIDEO}`)).toBeNull();
        const { Modal } = await import('@/modal');
        const details = screen.findHostByTestId('storage:discussion:first-failed:details');
        expect(details).not.toBeNull();
        await act(async () => { invokeTestInstanceHandler(details, 'onPress'); });
        expect(JSON.stringify(vi.mocked(Modal.alert).mock.calls.at(-1))).toContain('storage_size_out_of_range');
        if (via === 'press') await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('storage:discussion:retry'), 'onPress'); });
        else await invokeDiscussionStorageCommand('common.retry');
        await vi.waitFor(() => expect(screen.findHostByTestId(`storage:discussion:file:${VIDEO}`)).not.toBeNull());
        expect(scopedReads.map((url) => url.searchParams.get('cursor'))).toEqual([null, null]);
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it.each([
    { via: 'press', rowsOnlyContinuation: true },
    { via: 'agent', rowsOnlyContinuation: false },
  ] as const)('keeps the files when the Home refuses the next page, says so with its typed cause, and Retry asks for that page again ($via)', async ({ via, rowsOnlyContinuation }) => {
    const disconnect = await serve({ refuseNextOnce: true, offWindowReadable: true, rowsOnlyContinuation });
    try {
      const screen = await renderDiscussionStorageWithCommands(
        <SurfaceStateSizeProvider size="pane">
          <DiscussionDetailsPanel actions={[]} storage={source()} />
        </SurfaceStateSizeProvider>,
      );
      try {
        await vi.waitFor(() => expect(screen.findHostByTestId('discussion-details-storage')).not.toBeNull());
        await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('discussion-details-storage'), 'onPress'); });
        await layOut(screen);
        await vi.waitFor(() => expect(screen.findHostByTestId('storage:discussion:more')).not.toBeNull());
        if (via === 'press') await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('storage:discussion:more'), 'onPress'); });
        else await invokeDiscussionStorageCommand('artifacts.browser.storageView.items.showMore');
        await vi.waitFor(() => expect(screen.findHostByTestId('storage:discussion:more-failed')).not.toBeNull());
        // The page already read stays; its More gives way to the line that says the rest could not be read.
        expect(screen.findHostByTestId(`storage:discussion:file:${VIDEO}`)).not.toBeNull();
        expect(screen.findHostByTestId('storage:discussion:more')).toBeNull();
        expect(textOf(screen.findHostByTestId('storage:discussion:more-failed'))).toContain('artifacts.browser.storageView.items.moreFailed');
        const { Modal } = await import('@/modal');
        await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('storage:discussion:more-failed:details'), 'onPress'); });
        expect(JSON.stringify(vi.mocked(Modal.alert).mock.calls.at(-1))).toContain('invalid_storage_inventory_cursor');
        if (via === 'press') await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('storage:discussion:more-failed:retry'), 'onPress'); });
        else await invokeDiscussionStorageCommand('common.retry: artifacts.browser.storageView.items.moreFailed');
        await vi.waitFor(() => expect(screen.findHostByTestId(`storage:discussion:file:${ORPHAN}`)).not.toBeNull());
        expect(scopedReads.map((url) => url.searchParams.get('cursor'))).toEqual([null, 'page-2', 'page-2']);
        expect(scopedAccepts[0]).not.toBe(STORAGE_INVENTORY_PAGE_ACCEPT_V1);
        expect(scopedAccepts.slice(1)).toEqual([STORAGE_INVENTORY_PAGE_ACCEPT_V1, STORAGE_INVENTORY_PAGE_ACCEPT_V1]);
        expect(screen.findHostByTestId('storage:discussion:more-failed')).toBeNull();
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it('retries names only for files still in the Discussion inventory', async () => {
    let removed = false;
    const disconnect = await serve({ failFirstExactRead: true, removedElsewhere: () => removed });
    try {
      const scope = getActiveServerAccountScope()!;
      const url = new URL(buildDiscussionStorageRouteHref({ serverId: scope.serverId, discussionId: DISCUSSION }), 'https://app.test');
      routerMock.state = { pathname: url.pathname, params: Object.fromEntries(url.searchParams) };
      const page = await renderDiscussionStorageWithCommands(<DiscussionStorageRoute />);
      await layOut(page);
      await vi.waitFor(() => expect(page.findHostByTestId('storage:discussion:names-failed')).not.toBeNull());
      expect(page.findHostByTestId(`storage:discussion:file:${TRACE}`)).not.toBeNull();
      removed = true;
      await act(async () => {
        publishMountedDiscussionChanges({ ...scope, changes: [{ kind: 'discussion', entityId: DISCUSSION, cursor: 3, changedAt: 3,
          hint: { ...DISCUSSION_CHANGE_HINT_V1, messageChanges: { latestSeq: 2, previousResourceCursor: 0, previous: [] } },
        }] });
      });
      await vi.waitFor(() => expect(page.findHostByTestId(`storage:discussion:file:${TRACE}`)).toBeNull());
      await page.pressByTestIdAsync('storage:discussion:names-failed:retry');
      await vi.waitFor(() => expect(textOf(page.findHostByTestId(`storage:discussion:file:${VIDEO}`))).toContain('checkout-bug-repro.mov'));
      expect(exactReads.at(-1)).toEqual([{ discussionId: DISCUSSION, messageId: 'message-1' }]);
      await page.unmount();
    } finally {
      await disconnect();
    }
  });

  it.each(['press', 'agent'] as const)('tells a failed name read, retried once for the same messages, apart from a message the Home leaves out (%s)', async (via) => {
    const disconnect = await serve({ failFirstExactRead: true });
    try {
      const scope = getActiveServerAccountScope()!;
      const url = new URL(buildDiscussionStorageRouteHref({ serverId: scope.serverId, discussionId: DISCUSSION }), 'https://app.test');
      routerMock.state = { pathname: url.pathname, params: Object.fromEntries(url.searchParams) };
      const page = await renderDiscussionStorageWithCommands(<DiscussionStorageRoute />);
      try {
        await layOut(page);
        await vi.waitFor(() => expect(page.findHostByTestId('storage:discussion:names-failed')).not.toBeNull());
        // The read failed: the rows keep the kind's name and stop waiting; one line says so and offers Retry.
        expect(textOf(page.findHostByTestId(`storage:discussion:file:${VIDEO}`))).toContain(
          'artifacts.browser.storageView.items.titles.discussionAttachments');
        expect(textOf(page.findHostByTestId(`storage:discussion:file:${VIDEO}`))).not.toContain(
          'artifacts.browser.storageView.items.messageUnavailable');
        const { Modal } = await import('@/modal');
        await act(async () => { invokeTestInstanceHandler(page.findHostByTestId('storage:discussion:names-failed:details'), 'onPress'); });
        expect(JSON.stringify(vi.mocked(Modal.alert).mock.calls.at(-1))).toContain('discussion_content_unavailable');
        if (via === 'press') await act(async () => {
          invokeTestInstanceHandler(page.findHostByTestId('storage:discussion:names-failed:retry'), 'onPress');
          invokeTestInstanceHandler(page.findHostByTestId('storage:discussion:names-failed:retry'), 'onPress');
        });
        else await invokeDiscussionStorageCommand('common.retry: artifacts.browser.storageView.items.namesFailed');
        await vi.waitFor(() => expect(textOf(page.findHostByTestId(`storage:discussion:file:${VIDEO}`))).toContain('checkout-bug-repro.mov'));
        expect(page.findHostByTestId('storage:discussion:names-failed')).toBeNull();
        // Retry asks for the same messages once, however often it is pressed.
        expect(exactReads).toHaveLength(2);
        expect(exactReads[1]).toEqual(exactReads[0]);

        // The next page's message is one the Home leaves out for this viewer: that row says it is not available.
        if (via === 'press') await act(async () => { invokeTestInstanceHandler(page.findHostByTestId('storage:discussion:more'), 'onPress'); });
        else await invokeDiscussionStorageCommand('artifacts.browser.storageView.items.showMore');
        await vi.waitFor(() => expect(textOf(page.findHostByTestId(`storage:discussion:file:${ORPHAN}`))).toContain(
          'artifacts.browser.storageView.items.messageUnavailable'));
        expect(page.findHostByTestId('storage:discussion:names-failed')).toBeNull();
        // The count contract: one inventory read per page and one batched read per page, plus the one Retry.
        expect(scopedReads).toHaveLength(2);
        expect(exactReads).toHaveLength(3);
        expect(exactReads[2]).toEqual([{ discussionId: DISCUSSION, messageId: 'message-9' }]);
      } finally {
        await page.unmount();
      }
    } finally {
      await disconnect();
    }
  });
});
