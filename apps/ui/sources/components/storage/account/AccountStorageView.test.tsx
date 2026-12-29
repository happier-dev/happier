import * as React from 'react';
import { Dimensions } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactTestInstance } from 'react-test-renderer';
import { formatHappierDataBytes } from '@happier-dev/plugin-ui/presentation';
import { ArtifactReadBatchHttpInputV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { STORAGE_INVENTORY_PAGE_ACCEPT_V1, type StorageInventoryItemV1, type StorageInventoryV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import {
  PluginAccountAvailabilityMaterializationsReadResponseV1Schema,
  PluginAvailabilityActionHttpPathsV1,
  PluginPortableReleaseManifestV1Schema,
  type PluginAccountAvailabilityMaterializationsReadResponseV1,
} from '@happier-dev/protocol/plugins/availability';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibrarySchemasV1';
import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  encodePlainArtifactStoredContent,
} from '@happier-dev/protocol/storage/artifactStoredContent';

import { createDeferred, invokeTestInstanceHandler, renderScreen } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import { ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS, createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { refreshStoredCredentialsForServer } from '@/auth/storage/refreshStoredCredentials';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createArtifactListHttpResponse, createArtifactReadBatchHttpResponse } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { getActiveServerAccountScope, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { clearPluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { renderMountedCurrentUiContext } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { usePublishCurrentUiContext } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { Modal } from '@/modal';

// Navigation is the platform boundary: the route's params and pathname are the router's, and a press is a push.
const routerMock = vi.hoisted(() => ({
  spies: null as unknown as { push: ReturnType<typeof vi.fn> },
  state: {
    pathname: '/settings/storage',
    params: {} as Record<string, string>,
  },
}));
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit');
  const mock = createExpoRouterMock({
    pathname: () => routerMock.state.pathname,
    params: () => routerMock.state.params,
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

import { WorkspaceRouteBody as StorageSettingsRoute } from '@/app/(app)/settings/storage';
import { ArtifactsBrowserScreen } from '@/components/artifacts/ArtifactsBrowserScreen';
import { StorageSpecimen } from '@/components/dev/storage/StorageSpecimen';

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
  routerMock.state = { pathname: '/settings/storage', params: {} };
  vi.restoreAllMocks();
});

const ACCOUNT = 'owner';
const STORAGE_HOME_URL = 'https://account-storage-view.test';
const STORAGE_HOME_IDENTITY = 'srv_storage_plugins';
const AVAILABILITY_READ_PATH = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'];
const LARGE = '22222222-2222-4222-8222-00000000000a';
const SMALL = '22222222-2222-4222-8222-00000000000b';
const UNKNOWN = '22222222-2222-4222-8222-00000000000c';
const SHARED = '22222222-2222-4222-8222-00000000000d';
const ABSENT = '22222222-2222-4222-8222-00000000000e';
const storage = (bytes: number) =>
  formatHappierDataBytes(bytes, { kind: 'storage' });

function inventory(artifactLimitBytes: number | null): StorageInventoryV1 {
  return {
    totalBytes: 265_000_000,
    artifactLimitBytes,
    unmeasuredKinds: ['profilePictures'],
    byKind: {
      artifacts: 200_000_000,
      pluginArtifacts: 0,
      discussionAttachments: 50_000_000,
      accountPets: 10_000_000,
      pluginCollections: 5_000_000,
    },
  };
}

function artifactRow(
  id: string,
  title: string,
  updatedAt: number,
  storedSizeBytes?: number,
  access: 'owner' | 'view' = 'owner',
) {
  return {
    id,
    ownerAccountId: access === 'owner' ? ACCOUNT : 'someone-else',
    access,
    kind: 'other' as const,
    kindHint: 'markdown',
    encryptionMode: 'plain' as const,
    publicAudience: 'none' as const,
    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
    header: encodePlainArtifactStoredContent({ kind: 'markdown', title }),
    headerVersion: 1,
    bodyVersion: 1,
    seq: updatedAt,
    createdAt: updatedAt,
    updatedAt,
    ...(storedSizeBytes === undefined ? {} : { storedSizeBytes }),
  };
}

const ROWS = [
  artifactRow(UNKNOWN, 'Pricing page copy', 4),
  artifactRow(SMALL, 'Staging release checklist', 3, 96_000),
  artifactRow(LARGE, 'Q4 launch plan', 2, 192_000_000),
  // Shared with this Account: its bytes count toward its owner, so the view does not list it.
  artifactRow(SHARED, 'Partner deck', 1, 500_000_000, 'view'),
];

function textOf(node: ReactTestInstance | null): string {
  if (node === null) return '';
  return node.children
    .map((child) => (typeof child === 'string' ? child : textOf(child)))
    .join('');
}

function itemOrder(screen: Awaited<ReturnType<typeof renderScreen>>): string[] {
  const ids = screen
    .findAll(
      (node) =>
        typeof node.type === 'string' &&
        typeof node.props.testID === 'string' &&
        /^storage:item:[^:]+$/.test(node.props.testID),
    )
    .map((node) => String(node.props.testID).slice('storage:item:'.length));
  return [...new Set(ids)];
}

/** The kind filter's chips as the view hands them to the shared tab bar. */
function filterBar(screen: Awaited<ReturnType<typeof renderScreen>>): ReactTestInstance {
  const bar = screen.findAll((node) => node.props.testIDPrefix === 'storage:filter' && Array.isArray(node.props.tabs)).at(0);
  if (!bar) throw new Error('No kind filter');
  return bar;
}
function filterTabs(screen: Awaited<ReturnType<typeof renderScreen>>): Array<Readonly<{ id: string; count?: string }>> {
  return filterBar(screen).props.tabs as Array<Readonly<{ id: string; count?: string }>>;
}

/** Every storage inventory read the view made, in order (the count contract: one read per page). */
let inventoryReads: URL[] = [];
let artifactListReads = 0;
let folderReads: string[] = [];
let inventoryAccepts: (string | null)[] = [];
let headerReads: string[][] = [];
/** The view's own gestures reach the Home only through their Actions' requests. */
let mutations: Array<Readonly<{ method: string; path: string }>> = [];
const BLOB = '33333333-3333-4333-8333-000000000001';
/** Someone else's file in a Discussion this Account can see: the server does not admit its removal. */
const OTHER_BLOB = '33333333-3333-4333-8333-000000000002';
/** 30 more small Artifacts the Account owns: the view's reads must not grow with them. */
const MANY = Array.from({ length: 30 }, (_, index) =>
  artifactRow(`22222222-2222-4222-8222-1000000000${String(index).padStart(2, '0')}`, `Note ${index}`, 10 + index, 1_000));
// Each row carries the server's own admission (`viewerMayRemove`, `viewerMayTrim`); a false or absent fact offers nothing.
const PAGE_1 = [
  { id: LARGE, kind: 'artifacts' as const, storedSizeBytes: 192_000_000, createdAt: 2, location: { kind: 'artifact' as const, artifactId: LARGE } },
  { id: BLOB, kind: 'discussionAttachments' as const, storedSizeBytes: 50_000_000, createdAt: 3, viewerMayRemove: true,
    location: { kind: 'discussion' as const, discussionId: 'discussion-1', messageId: 'message-1', attachmentId: BLOB } },
  { id: SMALL, kind: 'artifactOldVersions' as const, storedSizeBytes: 8_000_000, trimPreviewBytes: 5_000_000, createdAt: 3, viewerMayTrim: true,
    location: { kind: 'artifact' as const, artifactId: SMALL } },
  { id: OTHER_BLOB, kind: 'discussionAttachments' as const, storedSizeBytes: 6_000_000, createdAt: 3, viewerMayRemove: false,
    location: { kind: 'discussion' as const, discussionId: 'discussion-1', messageId: 'message-2', attachmentId: OTHER_BLOB } },
  { id: LARGE, kind: 'artifactOldVersions' as const, storedSizeBytes: 4_000_000, createdAt: 2,
    location: { kind: 'artifact' as const, artifactId: LARGE } },
];
const PAGE_2 = [
  { id: UNKNOWN, kind: 'artifacts' as const, storedSizeBytes: null, createdAt: 4, location: { kind: 'artifact' as const, artifactId: UNKNOWN } },
];

/** Every exact Discussion message read the view made (`POST /v1/discussions/messages/read`), with its request body. */
let exactReads: Array<ReadonlyArray<Readonly<{ discussionId: string; messageId: string }>>> = [];
const actor = (accountId: string, name: string) => ({ v: 1 as const, accountId,
  profile: { name, firstName: null, lastName: null, username: null, avatarUrl: null } });
const MIKA = actor('mika', 'Mika Tanaka');
const SELF = actor(ACCOUNT, 'Leeroy');
/** One message carrying files, as the Home stores it in a plain Discussion. */
function wireMessage(discussionId: string, id: string, seq: number, author: ReturnType<typeof actor>, files: ReadonlyArray<readonly [string, string, number?]>) {
  return { id, discussionId, localId: null, seq, authorAccountId: author.accountId, accountActor: author, producerV1: null,
    content: { t: 'plain', v: { v: 1, parts: files.map(([blobId, name, sizeBytes = 1_000]) => ({ t: 'attachment', attachment: { kind: 'file', id: blobId, name,
      file: { blobId, mime: 'application/octet-stream', sizeBytes, sha256: 'a'.repeat(64) } } })) } },
    mentionedAccountIds: [], createdAt: 1 };
}
const BLOB3 = '33333333-3333-4333-8333-000000000003';
const BLOB4 = '33333333-3333-4333-8333-000000000004';
const BLOB5 = '33333333-3333-4333-8333-000000000005';
const BLOB6 = '33333333-3333-4333-8333-000000000006';
/** The Discussions the Home holds; `message-2` is not readable by this viewer, so the Home leaves it out. */
const DISCUSSIONS = [
  { id: 'discussion-1', title: 'Checkout bug triage', messages: [wireMessage('discussion-1', 'message-1', 1, MIKA, [[BLOB, 'checkout-bug-repro.mov', 50_000_000]])] },
  { id: 'discussion-2', title: 'Release planning', messages: [wireMessage('discussion-2', 'message-3', 1, SELF,
    [[BLOB3, 'api-trace-export.har'], [BLOB5, 'release-notes.md']])] },
  { id: 'discussion-3', title: 'Pricing page copy', messages: [wireMessage('discussion-3', 'message-4', 1, MIKA, [[BLOB4, 'pricing-draft.pdf']])] },
  { id: 'discussion-4', title: 'Onboarding video', messages: [wireMessage('discussion-4', 'message-5', 1, MIKA, [[BLOB6, 'final-cut.mov']])] },
];
const file = (id: string, discussionId: string, messageId: string, bytes: number) => ({ id, kind: 'discussionAttachments' as const,
  storedSizeBytes: bytes, createdAt: 3, location: { kind: 'discussion' as const, discussionId, messageId, attachmentId: id } });
/** Files from three Discussions on one page (two of them in one message), and one more Discussion on the next page. */
const NAMED_PAGE_1 = [
  file(BLOB, 'discussion-1', 'message-1', 64_200_000), file(BLOB3, 'discussion-2', 'message-3', 18_600_000),
  file(BLOB4, 'discussion-3', 'message-4', 12_000_000), file(OTHER_BLOB, 'discussion-1', 'message-2', 6_000_000),
  file(BLOB5, 'discussion-2', 'message-3', 2_000_000),
];
const NAMED_PAGE_2 = [file(BLOB6, 'discussion-4', 'message-5', 1_000_000)];
/** Per-kind counts for the full inventory scope (unmeasured items included), as a carrying Home reports them. */
const COUNTED_KINDS: NonNullable<StorageInventoryV1['kinds']> = {
  artifacts: { storedSizeBytes: 192_000_000, itemCount: 214 },
  artifactOldVersions: { storedSizeBytes: 8_000_000, itemCount: 61 },
  discussionAttachments: { storedSizeBytes: 50_000_000, itemCount: 342 },
  accountPets: { storedSizeBytes: 10_000_000, itemCount: 6 },
  pluginCollections: { storedSizeBytes: 5_000_000, itemCount: 4 },
  pluginArtifacts: { storedSizeBytes: 0, itemCount: 0 },
  profilePictures: { storedSizeBytes: null, itemCount: 1 },
};

/** Only images stored, each measured (the server's total sums them like any other kind). */
const IMAGE_ONLY: StorageInventoryV1 = {
  totalBytes: 3_500_000, artifactLimitBytes: null, unmeasuredKinds: [],
  byKind: { artifacts: 0, pluginArtifacts: 0, discussionAttachments: 0, accountPets: 0, pluginCollections: 0 },
  kinds: {
    profilePictures: { storedSizeBytes: 1_500_000, itemCount: 1 },
    avatars: { storedSizeBytes: 1_200_000, itemCount: 3 },
    teamLogos: { storedSizeBytes: 800_000, itemCount: 1 },
  },
};
/** Artifacts and two measured image kinds, and Avatars whose size the Home did not record. */
const MIXED_IMAGES: StorageInventoryV1 = {
  totalBytes: 2_600_000, artifactLimitBytes: null, unmeasuredKinds: ['avatars'],
  byKind: { artifacts: 2_000_000, pluginArtifacts: 0, discussionAttachments: 0, accountPets: 0, pluginCollections: 0 },
  kinds: {
    artifacts: { storedSizeBytes: 2_000_000, itemCount: 2 },
    profilePictures: { storedSizeBytes: 400_000, itemCount: 1 },
    avatars: { storedSizeBytes: null, itemCount: 2 },
    teamLogos: { storedSizeBytes: 200_000, itemCount: 1 },
  },
};

function createStorageRenewalFixture(options: Readonly<{
  challengeHeaderRetry?: boolean;
  refuseRenewedHeaderBatchOnce?: boolean;
}> = {}) {
  const signInId = 'storage-sign-in';
  const bearer = (expiresAtSeconds: number) => createAccountTokenForTests(ACCOUNT, {
    currentAccount: true, signInId, expiresAtSeconds,
  });
  return {
    ...options,
    initial: { token: bearer(ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS - 1), refreshCredential: `hpr1.${signInId}.${'a'.repeat(43)}` },
    renewed: { token: bearer(ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS), refreshCredential: `hpr1.${signInId}.${'b'.repeat(43)}` },
    headerAuthorizations: [] as Array<'initial' | 'renewed' | 'unexpected'>,
    refreshRequests: 0,
  };
}

async function serve(limit: number | null, options: Readonly<{
  counts?: boolean;
  artifactBilledBytes?: number;
  refuseArtifactRead?: string;
  lockedArtifacts?: readonly string[];
  pages?: readonly [readonly unknown[], readonly unknown[]];
  /** The read's summary in place of the default Account's. */
  summary?: StorageInventoryV1;
  refuseRemovalBlob?: string;
  refuseFirstOnce?: boolean;
  refuseFilterOnce?: boolean;
  refuseNamesOnce?: boolean;
  /** The Home refuses the first ask for the next page with its typed cursor refusal. */
  refuseNextOnce?: boolean;
  continuation?: Promise<Response>;
  totalAfterMutation?: number;
  refuseRefreshOnce?: boolean;
  refuseHeadersOnce?: boolean;
  refuseHeaderBatchOnceFor?: string;
  headerRetry?: Promise<void>;
  renewal?: ReturnType<typeof createStorageRenewalFixture>;
  trimLastHistory?: boolean;
  trimHistoryOwner?: 'account' | 'team' | 'missing';
  deleteSettlement?: Promise<void>;
  pluginAvailability?: Readonly<{
    response: PluginAccountAvailabilityMaterializationsReadResponseV1;
    requests: URL[];
  }>;
}> = {}) {
  let refuseFirst = options.refuseFirstOnce === true;
  let refuseFilter = options.refuseFilterOnce === true;
  let refuseNext = options.refuseNextOnce === true;
  let refuseNames = options.refuseNamesOnce === true;
  let refuseRefresh = options.refuseRefreshOnce === true;
  let refuseHeaders = options.refuseHeadersOnce === true;
  let refuseHeaderBatchFor = options.refuseHeaderBatchOnceFor;
  let refuseRenewedHeaders = options.renewal?.refuseRenewedHeaderBatchOnce === true;
  inventoryReads = [];
  inventoryAccepts = [];
  headerReads = [];
  folderReads = [];
  artifactListReads = 0;
  mutations = [];
  exactReads = [];
  const [initial, second] = options.pages ?? [PAGE_1, PAGE_2];
  let first = initial;
  let rows = [...ROWS, ...MANY];
  let summary = options.summary ?? { ...inventory(limit), ...(options.counts ? { kinds: COUNTED_KINDS } : {}) };
  const publishArtifactMutation = (artifactId: string) => publishHomeAccountChange(served.homes.owner.id,
    [artifactId], { changeKinds: ['artifact'], feedPageConsumed: true });
  const served = await serveActionHomes({
    homes: [
      {
        key: 'owner',
        serverUrl: STORAGE_HOME_URL,
        accountId: ACCOUNT,
        credentials: options.renewal?.initial,
        ...(options.pluginAvailability ? { serverIdentityId: STORAGE_HOME_IDENTITY } : {}),
      },
    ],
    route: (request) => {
      const renewal = options.renewal;
      if (renewal && request.method === 'POST' && request.path === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1) {
        expect(request.body).toEqual({ refreshCredential: renewal.initial.refreshCredential });
        renewal.refreshRequests++;
        return Response.json(renewal.renewed);
      }
      // The Home offers Discussions, so their Actions (a file's removal) are admitted to run.
      if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
        const features = createRootLayoutFeaturesResponse();
        for (const id of ['sharing.session', 'sharing.public', 'sessions.conversations', 'teams'] as const) tryWriteServerEnabledBitInPlace(features, id, true);
        return Response.json(features);
      }
      if (request.path === PROMPT_LIBRARY_ROWS_ROUTE_V1 || request.path.startsWith(`${PROMPT_LIBRARY_ROWS_ROUTE_V1}/`)) {
        folderReads.push(request.path);
        if (request.path === `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/folders`) return Response.json({ status: 'deleted', revision: 1 });
      }
      if (options.pluginAvailability && request.method === 'POST' && request.path === AVAILABILITY_READ_PATH) {
        expect(request.accountId).toBe(ACCOUNT);
        options.pluginAvailability.requests.push(request.url);
        return Response.json(options.pluginAvailability.response);
      }
      if (request.path === '/v1/artifacts/storage/usage') {
        inventoryReads.push(request.url);
        inventoryAccepts.push(request.headers.get('accept'));
        const next = request.url.searchParams.get('cursor') === 'page-2';
        if (!next && refuseFirst) {
          refuseFirst = false;
          return Response.json({ error: 'storage_size_out_of_range' }, { status: 503 });
        }
        if (!next && refuseRefresh && mutations.length > 0) {
          refuseRefresh = false;
          return Response.json({ error: 'storage_size_out_of_range' }, { status: 503 });
        }
        if (next && options.continuation) return options.continuation;
        if (next && refuseNext) {
          refuseNext = false;
          return Response.json({ error: 'invalid_storage_inventory_cursor' }, { status: 400 });
        }
        const kinds = request.url.searchParams.get('kinds');
        if (kinds && refuseFilter) {
          refuseFilter = false;
          return Response.json({ error: 'storage_size_out_of_range' }, { status: 503 });
        }
        const items = next ? second : options.trimLastHistory && kinds
          ? first.filter(row => (row as { kind: string }).kind === kinds) : first;
        const page = next || options.trimLastHistory ? { items } : { items, nextCursor: 'page-2' };
        if (request.headers.get('accept') === STORAGE_INVENTORY_PAGE_ACCEPT_V1) return Response.json({ page });
        return Response.json({ ...summary,
          ...(options.artifactBilledBytes === undefined ? {} : { artifactBilledBytes: options.artifactBilledBytes }),
          ...(mutations.length > 0 && options.totalAfterMutation !== undefined ? { totalBytes: options.totalAfterMutation } : {}),
          page });
      }
      if (request.path === '/v1/discussions/messages/read' && request.method === 'POST') {
        const asked = (request.body as { messages: Array<{ discussionId: string; messageId: string }> }).messages;
        exactReads.push(asked);
        if (refuseNames) {
          refuseNames = false;
          return Response.json({ error: 'discussion_content_unavailable' }, { status: 503 });
        }
        // Grouped by Discussion with its title and key context; a message the viewer cannot read is left out.
        return Response.json({ discussions: DISCUSSIONS.flatMap((discussion) => {
          const messages = discussion.messages.filter((message) => asked.some((pair) =>
            pair.discussionId === discussion.id && pair.messageId === message.id));
          return messages.length === 0 ? [] : [{ discussionId: discussion.id, titleContent: { t: 'plain', v: { v: 1, title: discussion.title } },
            keyContext: { encryptionMode: 'plain', keyReadiness: true, dataEncryptionKey: null }, messages }];
        }) });
      }
      if (request.path === '/v1/artifacts/read' && request.method === 'POST') {
        const input = ArtifactReadBatchHttpInputV1Schema.parse(request.body);
        if ('projection' in input) {
          headerReads.push(input.artifactIds);
          const bearer = request.headers.get('authorization');
          const initialBearer = renewal !== undefined && bearer === `Bearer ${renewal.initial.token}`;
          const renewedBearer = renewal !== undefined && bearer === `Bearer ${renewal.renewed.token}`;
          renewal?.headerAuthorizations.push(renewedBearer ? 'renewed' : initialBearer ? 'initial' : 'unexpected');
          if (refuseHeaders || (refuseHeaderBatchFor && input.artifactIds.includes(refuseHeaderBatchFor))) {
            refuseHeaders = false;
            refuseHeaderBatchFor = undefined;
            return Response.json({ error: 'database_connection_unavailable' }, { status: 503 });
          }
          if (initialBearer && renewal?.challengeHeaderRetry) {
            return Response.json({ error: 'invalid_token' }, { status: 401 });
          }
          if (renewedBearer && refuseRenewedHeaders) {
            refuseRenewedHeaders = false;
            return Response.json({ error: 'database_connection_unavailable' }, { status: 503 });
          }
        }
        const response = createArtifactReadBatchHttpResponse(request.body, (artifactId) => {
          const row = rows.find((candidate) => candidate.id === artifactId);
          // The read batch carries the header row only; sizes come from the storage read.
          if (!row || (artifactId === SMALL && options.trimHistoryOwner === 'missing')) {
            return { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false };
          }
          if (options.lockedArtifacts?.includes(artifactId)) {
            const { header: _header, dataEncryptionKey: _key, ...facts } = row;
            return (request.body as { projection?: string }).projection === 'headers'
              ? { artifactId, ok: true, artifact: { ...facts, encryptionMode: 'e2ee', availability: { kind: 'locked', reason: 'encryption_material_unavailable' } } }
              : { artifactId, ok: false, error: 'artifact_content_unavailable', status: 409, retryable: false };
          }
          const { storedSizeBytes: _size, ownerAccountId, ...header } = row;
          const ownerFacts = artifactId === SMALL && options.trimHistoryOwner === 'team'
            ? { owner: { kind: 'team' as const, teamId: 'staging-team' } }
            : { ownerAccountId };
          return { artifactId, ok: true, artifact: { ...header, ...ownerFacts, ...((request.body as { projection?: string }).projection === 'headers' ? {} : { body: encodePlainArtifactStoredContent({ body: 'Plan' }) }) }, recipientCensus: null };
        });
        return 'projection' in input && options.headerRetry ? options.headerRetry.then(() => response) : response;
      }
      if (request.method === 'GET' && [LARGE, UNKNOWN].some(id => request.path === `/v1/artifacts/${id}`)) {
        if (options.lockedArtifacts?.some(id => request.path === `/v1/artifacts/${id}`)) {
          return Response.json({ error: 'artifact_content_unavailable' }, { status: 409 });
        }
        if (request.path.endsWith(options.refuseArtifactRead ?? 'no-refusal')) return Response.json({ error: 'forbidden' }, { status: 403 });
        return Response.json({ ...rows.find(row => request.path.endsWith(row.id)), body: encodePlainArtifactStoredContent({ body: 'Plan' }) });
      }
      if (request.method === 'DELETE' && [LARGE, UNKNOWN].some(id => request.path.startsWith(`/v1/artifacts/${id}/revision/`))) {
        mutations.push({ method: request.method, path: request.path });
        if (options.refuseRefreshOnce && request.path.startsWith(`/v1/artifacts/${LARGE}/revision/`)) {
          first = first.filter(row => (row as { id: string }).id !== LARGE);
          rows = rows.filter(row => row.id !== LARGE);
        }
        const settle = () => {
          publishArtifactMutation(request.path.split('/')[3]!);
          return Response.json({ success: true });
        };
        return options.deleteSettlement?.then(settle) ?? settle();
      }
      if (request.method === 'GET' && request.path === `/v1/artifacts/${SMALL}/revisions`)
        return Response.json({ revisions: [1, 2, 3].map((bodyVersion) => ({ bodyVersion, createdAt: bodyVersion, sizeBytes: 4_000_000 })),
          retentionCount: 10 });
      if (request.method === 'DELETE' && request.path === `/v1/artifacts/${SMALL}/revisions`) {
        mutations.push({ method: request.method, path: request.path });
        if (options.trimLastHistory) {
          first = first.filter(row => (row as { kind: string }).kind !== 'artifactOldVersions');
          summary = { ...summary, totalBytes: summary.totalBytes - 8_000_000,
            kinds: { ...summary.kinds, artifactOldVersions: { storedSizeBytes: 0, itemCount: 0 } } };
        }
        publishArtifactMutation(SMALL);
        return Response.json({ artifactId: SMALL, freedBytes: 8_000_000,
          storageUsage: { usedBytes: 192_000_000, limitBytes: limit, documentLimitBytes: null, revisionRetentionCount: 10 } });
      }
      if (request.method === 'DELETE' && request.path.includes('/attachments/')) {
        mutations.push({ method: request.method, path: request.path });
        if (options.refuseRemovalBlob && request.path.includes(options.refuseRemovalBlob)) return Response.json({ error: 'discussion_manage_denied' }, { status: 403 });
        return Response.json({ blobId: request.path.includes(BLOB3) ? BLOB3 : BLOB, removedByAccountId: ACCOUNT });
      }
      if (request.path === '/v1/artifacts' && request.method === 'GET') {
        // A read of the whole library; a read of exact ids (the page's names) is bounded by the page.
        if (!request.url.searchParams.has('artifactIds')) artifactListReads += 1;
        return createArtifactListHttpResponse(request.url, rows);
      }
      return undefined;
    },
  });
  disposeHome = served.dispose;
  const disconnect = await served.restoreActiveConnection();
  if (!options.renewal) return disconnect;
  const { initial: initialCredentials, renewed } = options.renewal;
  return async () => {
    try {
      await TokenStorage.setCredentialsForServerUrl(STORAGE_HOME_URL,
        { serverId: served.homes.owner.id, expectedCredentials: renewed }, initialCredentials);
    } finally {
      await disconnect();
    }
  };
}

async function layOut(
  screen: Awaited<ReturnType<typeof renderScreen>>,
  stageTestId: string,
) {
  await act(async () => {
    invokeTestInstanceHandler(
      screen.findHostByTestId(stageTestId),
      'onLayout',
      {
        nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 800 } },
      },
    );
  });
}

function PublishStorageCommands() {
  const commands = useCurrentUiContextComposedCommands();
  usePublishCurrentUiContext(React.useMemo(() => ({ commands }), [commands]));
  return null;
}

function renderStorageWithCommands() {
  return renderMountedCurrentUiContext(
    <CurrentUiContextCommandsProvider authority={captureActiveServerAccountScopeLifetime()}>
      <PublishStorageCommands />
      <StorageSettingsRoute />
    </CurrentUiContextCommandsProvider>,
  );
}

async function invokeStorageCommand(title: string) {
  const authority = captureActiveServerAccountScopeLifetime();
  expect(authority).not.toBeNull();
  const caller = {
    serverId: authority!.scope.serverId,
    surface: 'agent' as const,
    authority: 'account_automation' as const,
  };
  const executor = createDefaultActionExecutor();
  const current = await executor.execute('ui.current_context.read', {}, caller);
  expect(current.ok).toBe(true);
  if (!current.ok) throw new Error(current.errorCode);
  const commands = (current.result as { commands: readonly { id: string; title: string }[] }).commands;
  const command = commands.find((row) => row.title === title);
  expect(command, title).toBeDefined();
  await act(async () => {
    expect(await executor.execute('ui.current_context.command.invoke', { commandId: command!.id }, caller)).toMatchObject({ ok: true });
  });
}

describe('Settings › Storage (storage-view lab scenes 1–4)', () => {
  it('distinguishes Collections by their resolved plugin names in cold Storage List and Map', async () => {
    vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 1, fontScale: 1 });
    const alpha = 'com.example.alpha';
    const beta = 'com.example.beta';
    const gamma = 'com.example.gamma';
    const removed = 'com.example.removed';
    // Installed from a local folder: the Home's census reports it without its manifest.
    const localFolder = 'local.unnamed';
    const installed = [[alpha, 'Springboard Notes'], [beta, 'Springboard Notes'], [gamma, 'Field Notes'], [localFolder, null]] as const;
    const collection = (pluginId: string, collectionId: string, storedSizeBytes: number): StorageInventoryItemV1 => ({
      id: collectionId, kind: 'pluginCollections', storedSizeBytes, createdAt: null,
      location: { kind: 'pluginCollection', pluginId, collectionId },
    });
    const availabilityRequests: URL[] = [];
    const machineId = 'notes-machine';
    const disconnect = await serve(null, {
      pages: [[collection(alpha, 'notes', 20_000), collection(beta, 'notes', 18_000),
        collection(alpha, 'archive', 16_000), collection(gamma, 'notes', 14_000), collection(removed, 'notes', 12_000),
        collection(localFolder, 'notes', 10_000)], []],
      pluginAvailability: {
        requests: availabilityRequests,
        response: PluginAccountAvailabilityMaterializationsReadResponseV1Schema.parse({
          availabilityCursor: 1,
          inventoryComplete: true,
          intentCensus: {
            availabilityCursor: 1,
            pluginIds: installed.map(([pluginId]) => pluginId),
            intentReads: installed.map(([pluginId]) => ({ pluginId, response: {
              availabilityCursor: 1, hostingCapability: { enabled: false }, intent: null,
              release: null, uiArtifacts: [], packageAssets: [],
            } })),
            failedPluginIds: [],
          },
          snapshots: [{
            machineId,
            serverIdentityId: STORAGE_HOME_IDENTITY,
            materializations: installed.map(([pluginId, displayName]) => ({
              pluginId, machineId, serverIdentityId: STORAGE_HOME_IDENTITY, materializationId: pluginId,
              version: '1.0.0', enabled: true, trustState: 'trusted', sourceClass: 'localPath', portableRelease: false,
              observedAt: 1, uiArtifacts: [],
              ...(displayName === null ? {} : { declaredManifest: PluginPortableReleaseManifestV1Schema.parse({ schemaVersion: 2, id: pluginId,
                version: '1.0.0', engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, displayName, contributes: {} }) }),
            })),
          }],
        }),
      },
    });
    try {
      const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
      try {
        await layOut(screen, 'storage:collection:stage');
        const row = (key: string) => screen.findHostByTestId(`storage:item:pluginCollections-${key}`);
        const secondary = (key: string) => screen.findHostByTestId(`storage:item:pluginCollections-${key}:title-suffix`);
        await vi.waitFor(() => {
          expect(itemOrder(screen)).toHaveLength(6);
          expect(textOf(row(`${alpha}/notes`))).toContain('Springboard Notes');
          expect(textOf(row(`${beta}/notes`))).toContain('Springboard Notes');
          expect(textOf(row(`${gamma}/notes`))).toContain('Field Notes');
          expect(textOf(row(`${removed}/notes`))).toContain(`${removed}/notes`);
          expect(textOf(row(`${localFolder}/notes`))).toContain(`${localFolder}/notes`);
        });
        expect(textOf(row(`${alpha}/notes`))).toContain(storage(20_000));
        expect(textOf(row(`${beta}/notes`))).toContain(storage(18_000));
        expect(textOf(secondary(`${alpha}/notes`))).toBe(`${alpha}/notes`);
        expect(textOf(secondary(`${beta}/notes`))).toBe(`${beta}/notes`);
        expect(textOf(secondary(`${alpha}/archive`))).toBe('archive');
        expect(row(`${alpha}/notes`)?.props.accessibilityLabel).toContain(`${alpha}/notes`);
        expect(row(`${beta}/notes`)?.props.accessibilityLabel).toContain(`${beta}/notes`);
        expect(secondary(`${gamma}/notes`)).toBeNull();
        expect(secondary(`${removed}/notes`)).toBeNull();
        expect(availabilityRequests).toHaveLength(1);

        await screen.pressByTestIdAsync('storage:shape:map');
        const findMap = () => screen.findHostByTestId('storage:map');
        await vi.waitFor(() => expect(findMap()).not.toBeNull());
        const mapStage = findMap()!.findAll(node => typeof node.type === 'string' && typeof node.props.onLayout === 'function')[0];
        await act(async () => {
          invokeTestInstanceHandler(mapStage, 'onLayout', {
            nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 320 } },
          });
        });
        await vi.waitFor(() => {
          const mapText = textOf(findMap());
          expect(mapText.split('Springboard Notes')).toHaveLength(4);
          expect(mapText).toContain('Field Notes');
          expect(mapText).toContain(`${alpha}/notes`);
          expect(mapText).toContain(`${beta}/notes`);
          expect(mapText).toContain('archive');
        });
        expect(availabilityRequests).toHaveLength(1);
        expect(inventoryReads).toHaveLength(1);
      } finally {
        await screen.unmount();
      }
    } finally {
      clearPluginAccountAvailabilityProjection();
      await disconnect();
    }
  });

  it('offers one Export everything and one Local History entry on each Storage visit', async () => {
    const disconnect = await serve(null);
    try {
      for (const kind of [undefined, 'artifacts']) {
        routerMock.state.params = kind === undefined ? {} : { kind };
        const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
        try {
          expect(screen.findAll(node => typeof node.type === 'string' && node.props.testID === 'storage:view')).toHaveLength(1);
          expect(screen.findAll(node => typeof node.type === 'string' && node.props.testID === 'plan-export-everything')).toHaveLength(1);
          expect(screen.findAll(node => typeof node.type === 'string' && node.props.testID === 'plan-local-history')).toHaveLength(1);
          vi.mocked(Modal.show).mockClear();
          routerMock.spies.push.mockClear();
          await act(async () => {
            invokeTestInstanceHandler(screen.findHostByTestId('plan-export-everything'), 'onPress');
            invokeTestInstanceHandler(screen.findHostByTestId('plan-local-history'), 'onPress');
          });
          expect(Modal.show).toHaveBeenLastCalledWith(expect.objectContaining({
            props: expect.objectContaining({ initialScope: 'everything' }),
          }));
          expect(routerMock.spies.push).toHaveBeenLastCalledWith('/settings/machines');
        } finally {
          await screen.unmount();
        }
      }
    } finally {
      await disconnect();
    }
  });

  it('lists held storage size when the specimen device cannot read an Artifact name', async () => {
    const screen = await renderScreen(
      <AppPaneProvider>
        <StorageSpecimen state="unknown" />
      </AppPaneProvider>,
    );
    try {
      await vi.waitFor(() =>
        expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull(),
      );
      await layOut(screen, 'storage:collection:stage');
      const item = 'storage:item:s3';
      await vi.waitFor(() =>
        expect(textOf(screen.findHostByTestId(item))).toContain(
          'artifacts.browser.storageView.items.nameNotReadable',
        ),
      );
      expect(textOf(screen.findHostByTestId(`${item}:size`))).toBe(storage(142_000_000));
    } finally {
      await screen.unmount();
    }
  });

  it("shows the Account's numbers, the Artifact limit, each kind, and the Account's own Artifacts largest first", async () => {
    const disconnect = await serve(300_000_000);
    try {
      const screen = await renderScreen(
        <AppPaneProvider>
          <StorageSettingsRoute />
        </AppPaneProvider>,
      );
      try {
        // The sentence explains which kind dominates; the total and its measurement qualifier live on the Account row.
        await vi.waitFor(() =>
          expect(screen.findHostByTestId('storage:say')).not.toBeNull(),
        );
        expect(textOf(screen.findHostByTestId('storage:say'))).not.toContain(storage(265_000_000));
        expect(textOf(screen.findHostByTestId('storage:say'))).toContain(
          'artifacts.browser.storageView.say.mostly',
        );
        // Row 1 always; row 2 because a limit is set: what is left of it, from the server's own numbers.
        expect(
          textOf(screen.findHostByTestId('storage:account-figure')),
        ).toContain(storage(265_000_000));
        expect(
          textOf(screen.findHostByTestId('storage:limit-figure')),
        ).toContain(storage(100_000_000));
        expect(screen.findHostByTestId('storage:noLimit')).toBeNull();
        expect(
          textOf(screen.findHostByTestId('storage:kind:artifacts')),
        ).toContain(storage(200_000_000));
        expect(
          textOf(screen.findHostByTestId('storage:kind:profilePictures')),
        ).toContain('—');

        await vi.waitFor(() =>
          expect(
            screen.findHostByTestId('storage:collection:stage'),
          ).not.toBeNull(),
        );
        await layOut(screen, 'storage:collection:stage');
        // The list is the server's page, in the server's order: every kind it stores, not the browser's Artifacts.
        await vi.waitFor(() =>
          expect(itemOrder(screen)).toEqual([LARGE, `discussionAttachments-${BLOB}`, `artifactOldVersions-${SMALL}`,
            `discussionAttachments-${OTHER_BLOB}`, `artifactOldVersions-${LARGE}`]),
        );
        expect(textOf(screen.findHostByTestId(`storage:item:${LARGE}:size`))).toBe(storage(192_000_000));
        expect(textOf(screen.findHostByTestId(`storage:item:discussionAttachments-${BLOB}:size`))).toBe(storage(50_000_000));
        await vi.waitFor(() => expect(textOf(screen.findHostByTestId(`storage:item:${LARGE}`))).toContain('Q4 launch plan'));
        // An unfiled Artifact has no specific location to repeat after its name.
        expect(textOf(screen.findHostByTestId(`storage:item:${LARGE}`))).not.toContain('artifacts.browser.storageView.items.where');
        // One file is one Attachment: the Kind column names the item, not the kind's plural (nit 1).
        expect(textOf(screen.findHostByTestId(`storage:item:discussionAttachments-${BLOB}`)))
          .toContain('artifacts.browser.storageView.kinds.itemNames.discussionAttachments');
        // One inventory read per page, however many Artifacts the Account owns; no whole-library list read.
        expect(inventoryReads).toHaveLength(1);
        expect(artifactListReads).toBe(0);
        await vi.waitFor(() => expect(folderReads).toEqual([`${PROMPT_LIBRARY_ROWS_ROUTE_V1}/folders`]));
        await act(async () => {
          invokeTestInstanceHandler(screen.findHostByTestId('storage:items:more'), 'onPress');
        });
        await vi.waitFor(() => expect(itemOrder(screen)).toContain(UNKNOWN));
        expect(inventoryReads).toHaveLength(2);
        expect(inventoryReads[1]!.searchParams.get('cursor')).toBe('page-2');
        expect(inventoryAccepts[0]).not.toBe(STORAGE_INVENTORY_PAGE_ACCEPT_V1);
        expect(inventoryAccepts[1]).toBe(STORAGE_INVENTORY_PAGE_ACCEPT_V1);
        expect(textOf(screen.findHostByTestId('storage:account-figure'))).toContain(storage(265_000_000));
        expect(folderReads).toEqual([`${PROMPT_LIBRARY_ROWS_ROUTE_V1}/folders`]);
        expect(textOf(screen.findHostByTestId(`storage:item:${UNKNOWN}:size`))).toBe('—');
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it.each(['success', 'refusal'])('ignores a stale continuation %s after a mutation refresh', async (settlement) => {
    let finish!: (response: Response) => void;
    const continuation = new Promise<Response>(resolve => { finish = resolve; });
    const updatedTotal = 73_000_000;
    const disconnect = await serve(null, { continuation, totalAfterMutation: updatedTotal });
    const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
      await layOut(screen, 'storage:collection:stage');
      await vi.waitFor(() => expect(itemOrder(screen)).toContain(LARGE));
      await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('storage:items:more'), 'onPress'); });
      await vi.waitFor(() => expect(inventoryReads).toHaveLength(2));
      const collection = screen.findAll(node => node.props.testID === 'storage:collection' && node.props.model).at(0)!;
      await act(async () => { collection.props.selection.multiple.store.setSelectedKeys([LARGE]); });
      const bar = screen.findAll(node => node.props.testID === 'storage:selection' && node.props.actions).at(0)!;
      await act(async () => { bar.props.actions.find((action: { id: string }) => action.id === 'delete').onPress(); });
      await vi.waitFor(() => expect(textOf(screen.findHostByTestId('storage:account-figure'))).toContain(storage(updatedTotal)));
      expect(inventoryReads).toHaveLength(3);
      expect(inventoryAccepts[2]).not.toBe(STORAGE_INVENTORY_PAGE_ACCEPT_V1);
      await act(async () => { finish(settlement === 'success' ? Response.json({ page: { items: PAGE_2 } })
        : Response.json({ error: 'invalid_storage_inventory_cursor' }, { status: 400 })); });
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:items:more') ?? screen.findHostByTestId('storage:items:more-failed')
        ?? screen.findHostByTestId(`storage:item:${UNKNOWN}`)).not.toBeNull());
      expect(itemOrder(screen)).not.toContain(UNKNOWN);
      expect(screen.findHostByTestId('storage:items:more-failed')).toBeNull();
      expect(screen.findHostByTestId('storage:items:more')).not.toBeNull();
    } finally { await screen.unmount(); await disconnect(); }
  });

  it('marks only the deleting Storage row busy and lets another row delete alongside it', async () => {
    const deletion = createDeferred<void>();
    const disconnect = await serve(null, { pages: [[...PAGE_1, ...PAGE_2], []], deleteSettlement: deletion.promise });
    const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
    let removing: Promise<unknown> | undefined;
    let alsoRemoving: Promise<unknown> | undefined;
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
      await layOut(screen, 'storage:collection:stage');
      await vi.waitFor(() => expect(textOf(screen.findHostByTestId(`storage:item:${LARGE}`))).toContain('Q4 launch plan'));
      const row = (key: string) => screen.findAll(node => node.props.testID === `storage:item:${key}`
        && Array.isArray(node.props.secondaryActions)).at(0);
      await vi.waitFor(() => {
        expect(textOf(screen.findHostByTestId(`storage:item:${UNKNOWN}`))).toContain('Pricing page copy');
        expect(row(UNKNOWN)?.props.onSecondaryAction).toEqual(expect.any(Function));
      });
      const unrelatedCommand = row(UNKNOWN)!.props.onSecondaryAction;
      await act(async () => { removing = row(LARGE)!.props.onSecondaryAction('delete'); });
      await vi.waitFor(() => expect(mutations).toEqual([{ method: 'DELETE', path: `/v1/artifacts/${LARGE}/revision/1/1` }]));
      expect(row(LARGE)?.props.busy).toBe(true);
      expect([LARGE, SMALL, UNKNOWN].filter(key => row(key)?.props.busy === true)).toEqual([LARGE]);
      expect(row(UNKNOWN)?.props.onSecondaryAction, 'the unrelated mounted row retains its command during the pending delete').toBe(unrelatedCommand);

      await act(async () => { alsoRemoving = row(UNKNOWN)!.props.onSecondaryAction('delete'); });
      await vi.waitFor(() => expect(mutations.map(mutation => mutation.path), 'another row deletes while the first is still running')
        .toEqual([`/v1/artifacts/${LARGE}/revision/1/1`, expect.stringContaining(`/v1/artifacts/${UNKNOWN}/`)]));
      expect([LARGE, SMALL, UNKNOWN].filter(key => row(key)?.props.busy === true)).toEqual([LARGE, UNKNOWN]);
      await act(async () => { await row(LARGE)!.props.onSecondaryAction('delete'); });
      expect(mutations, 'a running row does not start twice').toHaveLength(2);
    } finally {
      await act(async () => { deletion.resolve(); await removing; await alsoRemoving; });
      await screen.unmount();
      await disconnect();
    }
  });

  it('keeps the successful delete when the Account inventory refresh fails and retries only the read', async () => {
    const updatedTotal = 73_000_000;
    const disconnect = await serve(null, { refuseRefreshOnce: true, totalAfterMutation: updatedTotal });
    const inventoryFetch = vi.spyOn(await import('@/sync/api/artifacts/apiArtifacts'), 'fetchStorageInventory');
    const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
      await layOut(screen, 'storage:collection:stage');
      await vi.waitFor(() => expect(textOf(screen.findHostByTestId(`storage:item:${LARGE}`))).toContain('Q4 launch plan'));
      const collection = screen.findAll(node => node.props.testID === 'storage:collection' && node.props.model).at(0)!;
      const store = collection.props.selection.multiple.store;
      await act(async () => { store.setSelectedKeys([LARGE]); });
      const bar = screen.findAll(node => node.props.testID === 'storage:selection' && node.props.actions).at(0)!;
      await act(async () => { bar.props.actions.find((action: { id: string }) => action.id === 'delete').onPress(); });

      const write = { method: 'DELETE', path: `/v1/artifacts/${LARGE}/revision/1/1` };
      await vi.waitFor(() => expect(inventoryReads).toHaveLength(2));
      expect(mutations).toEqual([write]);
      expect([...store.getSnapshot().selectedKeys]).not.toContain(LARGE);
      await act(async () => {
        await expect(inventoryFetch.mock.results[1]?.value).rejects.toMatchObject({ code: 'storage_size_out_of_range' });
      });
      await vi.waitFor(() => {
        expect(screen.findHostByTestId(`storage:item:${LARGE}:title-pending`), 'The held inventory row has no name after deletion').toBeNull();
        expect(textOf(screen.findHostByTestId(`storage:item:${LARGE}`))).toContain('artifacts.browser.storageView.kinds.itemNames.artifacts');
      });
      expect(itemOrder(screen)).toContain(LARGE);
      expect(screen.findHostByTestId('storage:items:names-failed:retry')).toBeNull();
      expect(itemOrder(screen)).toContain(`discussionAttachments-${BLOB}`);
      expect(textOf(screen.findHostByTestId('storage:account-figure'))).toContain(storage(265_000_000));
      expect(screen.findHostByTestId('storage:refresh-failed:retry'), 'Retry after the settled Account refresh refusal').not.toBeNull();
      expect(screen.findHostByTestId('storage:retry')).toBeNull();
      await screen.pressByTestIdAsync('storage:refresh-failed:details');
      expect(JSON.stringify(vi.mocked(Modal.alert).mock.calls.at(-1))).toContain('storage_size_out_of_range');
      await screen.pressByTestIdAsync('storage:refresh-failed:retry');
      await vi.waitFor(() => expect(textOf(screen.findHostByTestId('storage:account-figure'))).toContain(storage(updatedTotal)));
      expect(screen.findHostByTestId('storage:refresh-failed:retry')).toBeNull();
      expect(itemOrder(screen)).not.toContain(LARGE);
      expect(inventoryReads.map(url => url.searchParams.get('cursor'))).toEqual([null, null, null]);
      expect(headerReads).toEqual([[LARGE, SMALL]]);
      expect(mutations).toEqual([write]);
    } finally { retireActiveServerAccountScopeLifetime(); await screen.unmount(); await disconnect(); }
  });

  it('returns to All when trimming the last row of the selected history kind', async () => {
    const disconnect = await serve(500_000_000, {
      trimLastHistory: true,
      pages: [PAGE_1.filter(row => row.kind !== 'artifactOldVersions' || row.id === SMALL), []],
      summary: { ...inventory(500_000_000), kinds: { ...COUNTED_KINDS, artifactOldVersions: { storedSizeBytes: 8_000_000, itemCount: 1 } } },
    });
    const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
      await layOut(screen, 'storage:collection:stage');
      await act(async () => { filterBar(screen).props.onSelectTab('artifactOldVersions'); });
      const historyKey = `artifactOldVersions-${SMALL}`;
      const menu = () => screen.findAll(node => Array.isArray(node.props.items)
        && typeof node.props.onSelect === 'function' && node.props.triggerIcon === 'more'
        && (node.props.items as Array<{ id: string }>).some(item => item.id === 'trim')).at(0);
      await vi.waitFor(() => {
        expect(itemOrder(screen)).toEqual([historyKey]);
        expect(menu()).toBeDefined();
      });
      await act(async () => { await menu()!.props.onSelect('trim'); });
      await vi.waitFor(() => expect(filterTabs(screen).some(tab => tab.id === 'artifactOldVersions')).toBe(false));
      expect(filterBar(screen).props.activeTabId).toBe('all');
      await vi.waitFor(() => expect(itemOrder(screen)).toEqual([LARGE, `discussionAttachments-${BLOB}`, `discussionAttachments-${OTHER_BLOB}`]));
      expect(mutations).toEqual([{ method: 'DELETE', path: `/v1/artifacts/${SMALL}/revisions` }]);
      expect(inventoryReads.map(url => url.searchParams.get('kinds'))).toEqual([null, 'artifactOldVersions', 'artifactOldVersions', null]);
    } finally { retireActiveServerAccountScopeLifetime(); await screen.unmount(); await disconnect(); }
  });

  it('excludes a selected Artifact with an unavailable header from confirmation and dispatch', async () => {
    const missing = { ...PAGE_2[0]!, id: 'missing-header', location: { kind: 'artifact', artifactId: 'missing-header' } };
    const disconnect = await serve(null, { pages: [[...PAGE_1, missing], []] });
    const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
      await layOut(screen, 'storage:collection:stage');
      await vi.waitFor(() => expect(textOf(screen.findHostByTestId(`storage:item:${LARGE}`))).toContain('Q4 launch plan'));
      expect(itemOrder(screen)).toContain('missing-header');
      const collection = screen.findAll(node => node.props.testID === 'storage:collection' && node.props.model).at(0)!;
      const store = collection.props.selection.multiple.store;
      await act(async () => { store.setSelectedKeys([LARGE, 'missing-header']); });
      const bar = screen.findAll(node => node.props.testID === 'storage:selection' && node.props.actions).at(0)!;
      const { Modal } = await import('@/modal');
      const confirm = vi.mocked(Modal.confirm);
      confirm.mockClear();
      confirm.mockResolvedValueOnce(false);
      await act(async () => { bar.props.actions.find((action: { id: string }) => action.id === 'delete').onPress(); });
      expect(mutations).toEqual([]);
      expect(confirm.mock.calls[0]?.[0]).toBe('sessionsList.selectionSelectedCount(count=1)');
      expect(confirm.mock.calls[0]?.[2]?.messageParagraphs?.[0]?.text).toBe('Q4 launch plan');
      await act(async () => { bar.props.actions.find((action: { id: string }) => action.id === 'delete').onPress(); });
      await vi.waitFor(() => expect(mutations).toEqual([{ method: 'DELETE', path: `/v1/artifacts/${LARGE}/revision/1/1` }]));
      expect([...store.getSnapshot().selectedKeys]).toEqual(['missing-header']);
    } finally { await screen.unmount(); await disconnect(); }
  });

  it('shows the typed first-page storage refusal and retries that same page', async () => {
    const disconnect = await serve(null, { refuseFirstOnce: true });
    try {
      const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
      try {
        await vi.waitFor(() => expect(screen.findHostByTestId('storage:retry')).not.toBeNull());
        const details = screen.findHostByTestId('storage:first-failed:details');
        expect(details).not.toBeNull();
        // iOS exposes the sentence Text as one static element. Its recovery controls need their own targets.
        expect(screen.findHostByTestId('storage:say')?.findAll(node =>
          node.props.testID === 'storage:retry' || node.props.testID === 'storage:first-failed:details',
        )).toEqual([]);
        expect(screen.findHostByTestId('storage:collection:stage')).toBeNull();
        expect(screen.findHostByTestId('storage:items:none')).toBeNull();
        const { Modal } = await import('@/modal');
        await act(async () => { invokeTestInstanceHandler(details, 'onPress'); });
        expect(JSON.stringify(vi.mocked(Modal.alert).mock.calls.at(-1))).toContain('storage_size_out_of_range');
        await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('storage:retry'), 'onPress'); });
        await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
        await layOut(screen, 'storage:collection:stage');
        await vi.waitFor(() => expect(itemOrder(screen)).toContain(LARGE));
        expect(inventoryReads.map((url) => url.searchParams.get('cursor'))).toEqual([null, null]);
      } finally {
        retireActiveServerAccountScopeLifetime();
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it('keeps the summary and offers Retry where a refused kind would list its items', async () => {
    const disconnect = await serve(null, { counts: true, refuseFilterOnce: true });
    const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
      await layOut(screen, 'storage:collection:stage');
      await vi.waitFor(() => expect(itemOrder(screen)).toContain(LARGE));
      await act(async () => { filterBar(screen).props.onSelectTab('artifacts'); });
      await vi.waitFor(() => expect(
        screen.findHostByTestId('storage:items:read-failed:retry') ?? screen.findHostByTestId('storage:first-failed:details'),
      ).not.toBeNull());
      expect(screen.findHostByTestId('storage:items:read-failed:retry')).not.toBeNull();
      expect(screen.findHostByTestId('storage:first-failed:details')).toBeNull();
      expect(screen.findHostByTestId('storage:say')).not.toBeNull();
      expect(textOf(screen.findHostByTestId('storage:account-figure'))).toContain(storage(265_000_000));
      expect(textOf(screen.findHostByTestId('storage:kind:artifacts'))).toContain(storage(192_000_000));
      expect(filterTabs(screen)).toContainEqual(expect.objectContaining({ id: 'artifacts' }));
      expect(screen.findHostByTestId('storage:items:none')).toBeNull();
      await screen.pressByTestIdAsync('storage:items:read-failed:retry');
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
      await layOut(screen, 'storage:collection:stage');
      await vi.waitFor(() => expect(itemOrder(screen)).toContain(LARGE));
      expect(inventoryReads.map(url => url.searchParams.get('kinds'))).toEqual([null, 'artifacts', 'artifacts']);
    } finally { retireActiveServerAccountScopeLifetime(); await screen.unmount(); await disconnect(); }
  });

  it('keeps the listed items when the Home refuses the next page, says so with its typed cause, and Retry asks for that page again', async () => {
    const disconnect = await serve(null, { refuseNextOnce: true });
    try {
      const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
      try {
        await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
        await layOut(screen, 'storage:collection:stage');
        await vi.waitFor(() => expect(itemOrder(screen)).toContain(LARGE));
        await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('storage:items:more'), 'onPress'); });
        await vi.waitFor(() => expect(screen.findHostByTestId('storage:items:more-failed')).not.toBeNull());
        expect(itemOrder(screen)).toContain(LARGE);
        expect(screen.findHostByTestId('storage:items:more')).toBeNull();
        const { Modal } = await import('@/modal');
        await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('storage:items:more-failed:details'), 'onPress'); });
        expect(JSON.stringify(vi.mocked(Modal.alert).mock.calls.at(-1))).toContain('invalid_storage_inventory_cursor');
        await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('storage:items:more-failed:retry'), 'onPress'); });
        await vi.waitFor(() => expect(itemOrder(screen)).toContain(UNKNOWN));
        expect(inventoryReads.map((url) => url.searchParams.get('cursor'))).toEqual([null, 'page-2', 'page-2']);
        expect(screen.findHostByTestId('storage:items:more-failed')).toBeNull();
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it.each(['press', 'agent'] as const)('retries a first page through the mounted Storage view (%s)', async (via) => {
    const disconnect = await serve(null, { refuseFirstOnce: true });
    try {
      const screen = await renderStorageWithCommands();
      try {
        await vi.waitFor(() => expect(screen.findHostByTestId('storage:retry')).not.toBeNull());
        if (via === 'press') await screen.pressByTestIdAsync('storage:retry');
        else await invokeStorageCommand('common.retry');
        await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
        expect(inventoryReads.map((url) => url.searchParams.get('cursor'))).toEqual([null, null]);
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it.each(['press', 'agent'] as const)('continues and retries pages through the mounted Storage view (%s)', async (via) => {
    const disconnect = await serve(null, { refuseNextOnce: true });
    try {
      const screen = await renderStorageWithCommands();
      try {
        await vi.waitFor(() => expect(screen.findHostByTestId('storage:items:more')).not.toBeNull());
        if (via === 'press') await screen.pressByTestIdAsync('storage:items:more');
        else await invokeStorageCommand('artifacts.browser.storageView.items.showMore');
        await vi.waitFor(() => expect(screen.findHostByTestId('storage:items:more-failed:retry')).not.toBeNull());
        if (via === 'press') await screen.pressByTestIdAsync('storage:items:more-failed:retry');
        else await invokeStorageCommand('common.retry: artifacts.browser.storageView.items.moreFailed');
        await vi.waitFor(() => expect(screen.findHostByTestId('storage:items:more-failed:retry')).toBeNull());
        expect(inventoryReads.map((url) => url.searchParams.get('cursor'))).toEqual([null, 'page-2', 'page-2']);
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it('settles an omitted Artifact header once and retries only the refused next page batch', async () => {
    const absent = { ...PAGE_2[0]!, id: ABSENT, location: { kind: 'artifact' as const, artifactId: ABSENT } };
    const disconnect = await serve(null, { pages: [[...PAGE_1, absent], PAGE_2], refuseHeaderBatchOnceFor: UNKNOWN });
    const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
      await layOut(screen, 'storage:collection:stage');
      await vi.waitFor(() => {
        expect(textOf(screen.findHostByTestId(`storage:item:${LARGE}`))).toContain('Q4 launch plan');
        expect(screen.findHostByTestId(`storage:item:${ABSENT}`)).not.toBeNull();
        expect(screen.findHostByTestId(`storage:item:${ABSENT}:title-pending`)).toBeNull();
      });
      await screen.pressByTestIdAsync('storage:items:more');
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:items:names-failed:retry')).not.toBeNull());
      expect(screen.findHostByTestId(`storage:item:${ABSENT}:title-pending`)).toBeNull();
      await screen.pressByTestIdAsync('storage:items:names-failed:retry');
      await vi.waitFor(() => expect(textOf(screen.findHostByTestId(`storage:item:${UNKNOWN}`))).toContain('Pricing page copy'));
      expect(headerReads).toEqual([[LARGE, SMALL, ABSENT], [UNKNOWN], [UNKNOWN]]);
      expect(inventoryReads).toHaveLength(2);
    } finally { retireActiveServerAccountScopeLifetime(); await screen.unmount(); await disconnect(); }
  });

  it('hides failed Artifact names when their rows are outside the selected kind', async () => {
    const disconnect = await serve(null, { refuseHeadersOnce: true, trimLastHistory: true });
    const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
    const retry = 'storage:items:names-failed:retry';
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
      await layOut(screen, 'storage:collection:stage');
      await vi.waitFor(() => expect(screen.findHostByTestId(retry)).not.toBeNull());
      expect(headerReads).toEqual([[LARGE, SMALL]]);
      await act(async () => { filterBar(screen).props.onSelectTab('discussionAttachments'); });
      await vi.waitFor(() => {
        expect(screen.findHostByTestId(`storage:item:discussionAttachments-${BLOB}`)).not.toBeNull();
        expect(screen.findHostByTestId(`storage:item:${LARGE}`)).toBeNull();
      });
      expect(screen.findHostByTestId(retry)).toBeNull();
      expect(headerReads).toHaveLength(1);
      await act(async () => { filterBar(screen).props.onSelectTab('all'); });
      await vi.waitFor(() => expect(screen.findHostByTestId(retry)).not.toBeNull());
      await screen.pressByTestIdAsync(retry);
      await vi.waitFor(() => expect(textOf(screen.findHostByTestId(`storage:item:${LARGE}`))).toContain('Q4 launch plan'));
      expect(headerReads).toEqual([[LARGE, SMALL], [LARGE, SMALL]]);
    } finally { retireActiveServerAccountScopeLifetime(); await screen.unmount(); await disconnect(); }
  });

  it('settles both Artifact header batches when Show more is pressed during the first read', async () => {
    const headerRetry = createDeferred<void>();
    const absent = { ...PAGE_2[0]!, id: ABSENT, location: { kind: 'artifact' as const, artifactId: ABSENT } };
    const disconnect = await serve(null, { pages: [[...PAGE_1, absent], PAGE_2], headerRetry: headerRetry.promise });
    const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
      await layOut(screen, 'storage:collection:stage');
      await vi.waitFor(() => expect(headerReads).toEqual([[LARGE, SMALL, ABSENT]]));
      expect(screen.findHostByTestId(`storage:item:${LARGE}:title-pending`)).not.toBeNull();
      await screen.pressByTestIdAsync('storage:items:more');
      await vi.waitFor(() => expect(headerReads.some(ids => ids.includes(UNKNOWN))).toBe(true));
      headerRetry.resolve(undefined);
      await vi.waitFor(() => {
        expect(textOf(screen.findHostByTestId(`storage:item:${LARGE}`))).toContain('Q4 launch plan');
        expect(textOf(screen.findHostByTestId(`storage:item:artifactOldVersions-${SMALL}`))).toContain('Staging release checklist');
        expect(textOf(screen.findHostByTestId(`storage:item:${UNKNOWN}`))).toContain('Pricing page copy');
        expect(screen.findHostByTestId(`storage:item:${ABSENT}:title-pending`)).toBeNull();
      });
      expect(headerReads).toEqual([[LARGE, SMALL, ABSENT], [UNKNOWN]]);
      expect(inventoryReads).toHaveLength(2);
    } finally { headerRetry.resolve(undefined); retireActiveServerAccountScopeLifetime(); await screen.unmount(); await disconnect(); }
  });

  it('recovers exact Artifact names through Retry after the same sign-in renews its bearer', async () => {
    const renewal = createStorageRenewalFixture();
    const { initial, renewed, headerAuthorizations } = renewal;
    const disconnect = await serve(null, { refuseHeadersOnce: true, renewal });
    const scope = getActiveServerAccountScope();
    if (!scope) throw new Error('Storage test did not restore its Account');
    const { sync } = await import('@/sync/sync');
    const headerRefresh = vi.spyOn(sync, 'refreshArtifactsByIds');
    const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
      await layOut(screen, 'storage:collection:stage');
      await vi.waitFor(() => expect(headerReads).toHaveLength(1));
      expect(itemOrder(screen)).toContain(LARGE);
      await act(async () => {
        await expect(headerRefresh.mock.results[0]?.value).rejects.toMatchObject({ code: 'database_connection_unavailable' });
      });
      expect(screen.findHostByTestId('storage:items:names-failed:retry'), 'Retry after the settled exact-header refusal').not.toBeNull();
      const pendingTitle = `storage:item:${LARGE}:title-pending`;
      expect(screen.findHostByTestId(pendingTitle), 'A refused name is no longer loading').toBeNull();
      const refusedRow = textOf(screen.findHostByTestId(`storage:item:${LARGE}`));
      expect(refusedRow).toContain('artifacts.browser.storageView.kinds.itemNames.artifacts');
      expect(refusedRow).not.toContain('artifacts.untitled');
      await screen.pressByTestIdAsync('storage:items:names-failed:details');
      expect(JSON.stringify(vi.mocked(Modal.alert).mock.calls.at(-1))).toContain('database_connection_unavailable');
      expect(headerAuthorizations).toEqual(['initial']);
      await act(async () => {
        const refreshed = await refreshStoredCredentialsForServer({
          serverUrl: STORAGE_HOME_URL, serverId: scope.serverId, credentials: initial, force: true,
        });
        expect(refreshed?.token === renewed.token, 'the credential store accepted the renewed bearer').toBe(true);
      });
      const readsBeforeRetry = headerRefresh.mock.results.length;
      await screen.pressByTestIdAsync('storage:items:names-failed:retry');
      await vi.waitFor(() => expect(headerRefresh.mock.results.length).toBeGreaterThan(readsBeforeRetry));
      await act(async () => {
        // A local authority refusal settles the read without reaching HTTP.
        await headerRefresh.mock.results[readsBeforeRetry].value.catch(() => undefined);
      });
      expect(headerAuthorizations, 'the retried exact-header request carries the renewed bearer').toEqual(['initial', 'renewed']);
      await vi.waitFor(() => expect(textOf(screen.findHostByTestId(`storage:item:${LARGE}`))).toContain('Q4 launch plan'));
      expect(screen.findHostByTestId('storage:items:names-failed:retry')).toBeNull();
      expect(screen.findHostByTestId(pendingTitle)).toBeNull();
      expect(headerReads).toEqual([[LARGE, SMALL], [LARGE, SMALL]]);
      expect(inventoryReads).toHaveLength(1);
    } finally {
      headerRefresh.mockRestore();
      retireActiveServerAccountScopeLifetime();
      await screen.unmount();
      await disconnect();
    }
  });

  it.each([false, true])('replays the exact failed Artifact names batch after the Retry renews the same sign-in (replay refused: %s)', async refuseRenewedHeaderBatchOnce => {
    const renewal = createStorageRenewalFixture({ challengeHeaderRetry: true, refuseRenewedHeaderBatchOnce });
    const disconnect = await serve(null, { refuseHeadersOnce: true, renewal });
    const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
    const retry = 'storage:items:names-failed:retry';
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId(retry)).not.toBeNull());
      await layOut(screen, 'storage:collection:stage');
      expect(headerReads).toEqual([[LARGE, SMALL]]);
      act(() => { invokeTestInstanceHandler(screen.findHostByTestId(retry), 'onPress'); });
      await vi.waitFor(() => expect(renewal.refreshRequests).toBe(1), { timeout: 5000 });
      await vi.waitFor(() => expect(headerReads).toHaveLength(3), { timeout: 5000 });
      expect(headerReads).toEqual([[LARGE, SMALL], [LARGE, SMALL], [LARGE, SMALL]]);
      expect(renewal.headerAuthorizations).toEqual(['initial', 'initial', 'renewed']);
      if (refuseRenewedHeaderBatchOnce) {
        await vi.waitFor(() => expect(screen.findHostByTestId(retry)).not.toBeNull());
        act(() => { invokeTestInstanceHandler(screen.findHostByTestId(retry), 'onPress'); });
        await vi.waitFor(() => expect(headerReads).toHaveLength(4));
        expect(headerReads[3]).toEqual([LARGE, SMALL]);
        expect(renewal.refreshRequests).toBe(1);
      }
      await vi.waitFor(() => expect(textOf(screen.findHostByTestId(`storage:item:${LARGE}`))).toContain('Q4 launch plan'));
      expect(screen.findHostByTestId(retry)).toBeNull();
      expect(inventoryReads).toHaveLength(1);
    } finally { retireActiveServerAccountScopeLifetime(); await screen.unmount(); await disconnect(); }
  });

  it.each(['press', 'agent'] as const)('retries file names through the mounted Storage view (%s)', async (via) => {
    const disconnect = await serve(null, { pages: [NAMED_PAGE_1, NAMED_PAGE_2], refuseNamesOnce: true });
    try {
      const screen = await renderStorageWithCommands();
      try {
        await vi.waitFor(() => expect(screen.findHostByTestId('storage:items:names-failed:retry')).not.toBeNull());
        await layOut(screen, 'storage:collection:stage');
        if (via === 'press') await screen.pressByTestIdAsync('storage:items:names-failed:retry');
        else await invokeStorageCommand('common.retry: artifacts.browser.storageView.items.namesFailed');
        await vi.waitFor(() => expect(textOf(screen.findHostByTestId(`storage:item:discussionAttachments-${BLOB}`))).toContain('checkout-bug-repro.mov'));
        expect(exactReads).toEqual([exactReads[0], exactReads[0]]);
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it.each([
    ['trim', `artifactOldVersions-${SMALL}`, `/v1/artifacts/${SMALL}/revisions`],
    ['remove', `discussionAttachments-${BLOB}`, '/attachments/'],
    ['delete', LARGE, `/v1/artifacts/${LARGE}`],
  ])('runs selected %s through the existing storage operation', async (verb, key, path) => {
    const disconnect = await serve(null);
    const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
      await layOut(screen, 'storage:collection:stage');
      await vi.waitFor(() => expect(itemOrder(screen)).toContain(key));
      const collection = screen.findAll(node => node.props.testID === 'storage:collection' && node.props.model).at(0)!;
      expect(collection.props.selection?.multiple).toBeDefined();
      await act(async () => { collection.props.selection.multiple.store.setSelectedKeys([key]); });
      const bar = () => screen.findAll(node => node.props.testID === 'storage:selection' && node.props.actions).at(0);
      await vi.waitFor(() => expect(bar()?.props.actions.find((action: { id: string }) => action.id === verb)?.disabled).toBe(false));
      expect(mutations).toEqual([]);
      const { Modal } = await import('@/modal');
      const confirm = vi.mocked(Modal.confirm);
      confirm.mockClear();
      await act(async () => { await bar()!.props.actions.find((action: { id: string }) => action.id === verb).onPress(); });
      await vi.waitFor(() => expect(mutations.some(request => request.method === 'DELETE' && request.path.includes(path))).toBe(true));
      expect(confirm).toHaveBeenCalledTimes(1);
    } finally { await screen.unmount(); await disconnect(); }
  });

  // The Collection's touch control yields to the authored bar while any items are selected.
  it('offers the bar\'s dismiss as the one exit while rows are selected, and Done only while nothing is chosen', async () => {
    const disconnect = await serve(null);
    const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
      await layOut(screen, 'storage:collection:stage');
      await vi.waitFor(() => expect(itemOrder(screen)).toContain(LARGE));
      const collection = screen.findAll(node => node.props.testID === 'storage:collection' && node.props.model).at(0)!;
      const store = collection.props.selection.multiple.store;
      const modeControl = () => screen.findAll(node => node.props.testID === 'happier-list-selection-mode' && node.props.onPress).at(0);
      await vi.waitFor(() => expect(modeControl()).toBeDefined());
      await act(async () => { store.enter(); });
      expect(modeControl()).toBeDefined();
      await act(async () => { store.setSelectedKeys([LARGE]); });
      await vi.waitFor(() => expect(screen.findAll(node => node.props.testID === 'storage:selection' && node.props.dismiss).at(0)?.props.visible).toBe(true));
      expect(modeControl()).toBeUndefined();
      await screen.pressByTestIdAsync('storage:selection:dismiss');
      expect([...store.getSnapshot().selectedKeys]).toEqual([]);
      expect(modeControl()).toBeDefined();
    } finally { await screen.unmount(); await disconnect(); }
  });

  it('retains a refused selected file while removing its selected sibling, and dismissal clears the shared selection', async () => {
    const disconnect = await serve(null, { pages: [[...PAGE_1, { ...file(BLOB3, 'discussion-2', 'message-3', 1_000), viewerMayRemove: true }], []],
      refuseRemovalBlob: BLOB3 });
    const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
      await layOut(screen, 'storage:collection:stage');
      await vi.waitFor(() => expect(itemOrder(screen)).toContain(`discussionAttachments-${BLOB3}`));
      const collection = screen.findAll(node => node.props.testID === 'storage:collection' && node.props.model).at(0)!;
      const store = collection.props.selection.multiple.store;
      await act(async () => { store.setSelectedKeys([`discussionAttachments-${BLOB}`, `discussionAttachments-${BLOB3}`]); });
      const bar = screen.findAll(node => node.props.testID === 'storage:selection' && node.props.actions).at(0)!;
      await act(async () => { bar.props.actions.find((action: { id: string }) => action.id === 'remove').onPress(); });
      await vi.waitFor(() => expect(mutations.filter(request => request.path.includes('/attachments/'))).toHaveLength(2));
      await vi.waitFor(() => expect([...store.getSnapshot().selectedKeys]).toEqual([`discussionAttachments-${BLOB3}`]));
      const { Modal } = await import('@/modal');
      await vi.waitFor(() => expect(vi.mocked(Modal.alert).mock.calls.some(call => call[0] === 'api-trace-export.har')).toBe(true));
      const failure = vi.mocked(Modal.alert).mock.calls.find(call => call[0] === 'api-trace-export.har')!;
      const details = failure[2]?.find(button => button.text === 'approvals.technicalDetails');
      expect(details).toBeDefined();
      await act(async () => { details?.onPress?.(); });
      expect(Modal.alert).toHaveBeenLastCalledWith('approvals.technicalDetails', expect.stringContaining('discussion_manage_denied'));
      await act(async () => { store.exit(); });
      expect(store.getSnapshot().count).toBe(0);
    } finally { await screen.unmount(); await disconnect(); }
  });

  it.each(['row', 'selection'] as const)('deletes only permitted locked Artifacts from the %s after one warning', async method => {
    const shared = { ...PAGE_2[0]!, id: SHARED, location: { kind: 'artifact', artifactId: SHARED } };
    const disconnect = await serve(null, { pages: [[PAGE_1[0], PAGE_2[0], shared], []], lockedArtifacts: [LARGE, UNKNOWN, SHARED] });
    const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
      await layOut(screen, 'storage:collection:stage');
      await vi.waitFor(() => expect(textOf(screen.findHostByTestId(`storage:item:${LARGE}`))).toContain('artifacts.browser.storageView.items.nameNotReadable'));
      const menu = (key: string) => screen.findAll(node => node.props.testID === `storage:item:${key}`).at(0)
        ?.findAll(node => Array.isArray(node.props.items) && typeof node.props.onSelect === 'function' && node.props.triggerIcon === 'more').at(0);
      expect(menu(SHARED)?.props.items?.map((item: { id: string }) => item.id) ?? []).not.toContain('delete');
      const confirm = vi.mocked(Modal.confirm);
      const deleteLocked = async () => {
        if (method === 'row') {
          const actions = menu(LARGE)?.props.items.map((item: { id: string }) => item.id);
          expect(actions).toContain('delete');
          expect(actions).not.toContain('open');
          expect(actions).not.toContain('history');
          await act(async () => { await menu(LARGE)!.props.onSelect('delete'); });
        } else {
          const collection = screen.findAll(node => node.props.testID === 'storage:collection' && node.props.model).at(0)!;
          await act(async () => { collection.props.selection.multiple.store.setSelectedKeys([LARGE, UNKNOWN, SHARED]); });
          const action = screen.findAll(node => node.props.testID === 'storage:selection' && node.props.actions).at(0)!
            .props.actions.find((item: { id: string }) => item.id === 'delete');
          expect(action.disabled).toBe(false);
          await act(async () => { action.onPress(); });
        }
      };
      confirm.mockClear();
      confirm.mockResolvedValueOnce(false);
      await deleteLocked();
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(mutations).toEqual([]);
      confirm.mockClear();
      await deleteLocked();
      const ids = method === 'row' ? [LARGE] : [LARGE, UNKNOWN];
      await vi.waitFor(() => expect(mutations.map(mutation => mutation.path).sort()).toEqual(ids.map(id => `/v1/artifacts/${id}/revision/1/1`).sort()));
      expect(confirm).toHaveBeenCalledTimes(1);
      const [, body, options] = confirm.mock.calls[0]!;
      expect([body, ...(options?.messageParagraphs ?? []).map(paragraph => paragraph.text)].join('\n'))
        .toContain('artifacts.browser.locked.deleteBody');
    } finally { await screen.unmount(); await disconnect(); }
  });

  it('continues selected artifact deletion when a sibling cannot be prepared', async () => {
    const disconnect = await serve(null, { pages: [[PAGE_1[0], PAGE_2[0]], []], refuseArtifactRead: LARGE });
    const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
      await layOut(screen, 'storage:collection:stage');
      await vi.waitFor(() => expect(itemOrder(screen)).toEqual(expect.arrayContaining([LARGE, UNKNOWN])));
      const collection = screen.findAll(node => node.props.testID === 'storage:collection' && node.props.model).at(0)!;
      const store = collection.props.selection.multiple.store;
      await act(async () => { store.setSelectedKeys([LARGE, UNKNOWN]); });
      const bar = () => screen.findAll(node => node.props.testID === 'storage:selection' && node.props.actions).at(0);
      await vi.waitFor(() => expect(bar()?.props.actions.find((action: { id: string }) => action.id === 'delete')?.disabled).toBe(false));
      await act(async () => { bar()!.props.actions.find((action: { id: string }) => action.id === 'delete').onPress(); });
      await vi.waitFor(() => expect(mutations).toContainEqual(expect.objectContaining({ method: 'DELETE', path: expect.stringContaining(`/v1/artifacts/${UNKNOWN}/revision/`) })));
      await vi.waitFor(() => expect([...store.getSnapshot().selectedKeys]).toEqual([LARGE]));
    } finally { await screen.unmount(); await disconnect(); }
  });

  it("clears an Artifact's old versions and removes a Discussion file through their Actions, from each row's menu", async () => {
    const disconnect = await serve(null);
    try {
      const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
      try {
        await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
        await layOut(screen, 'storage:collection:stage');
        await vi.waitFor(() => expect(itemOrder(screen)).toContain(`artifactOldVersions-${SMALL}`));
        const menu = (id: string) => screen.findAll((node) => Array.isArray(node.props.items)
          && typeof node.props.onSelect === 'function' && node.props.triggerIcon === 'more'
          && (node.props.items as Array<{ id: string }>).some((item) => item.id === id)).at(0);
        // Each row offers only what the server admits on it: the facts true offer trim and remove, false or absent offer neither.
        const rowMenuIds = (key: string) => (screen.findAll((node) => node.props.testID === `storage:item:${key}`).at(0)
          ?.findAll((node) => Array.isArray(node.props.items) && typeof node.props.onSelect === 'function' && node.props.triggerIcon === 'more')
          .at(0)?.props.items as Array<{ id: string }> | undefined ?? []).map((item) => item.id);
        await vi.waitFor(() => expect(menu('trim')).toBeDefined());
        expect(menu('remove')).toBeDefined();
        expect(rowMenuIds(`artifactOldVersions-${SMALL}`)).toContain('trim');
        expect(rowMenuIds(`discussionAttachments-${BLOB}`)).toContain('remove');
        await vi.waitFor(() => expect(itemOrder(screen)).toContain(`artifactOldVersions-${LARGE}`));
        expect(rowMenuIds(`discussionAttachments-${OTHER_BLOB}`)).not.toContain('remove');
        expect(rowMenuIds(`artifactOldVersions-${LARGE}`)).not.toContain('trim');
        await act(async () => { await menu('trim')!.props.onSelect('trim'); });
        await vi.waitFor(() => expect(mutations).toContainEqual({ method: 'DELETE', path: `/v1/artifacts/${SMALL}/revisions` }));
        await act(async () => { await menu('remove')!.props.onSelect('remove'); });
        await vi.waitFor(() => expect(mutations.some((request) => request.path.includes('/attachments/'))).toBe(true));
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it.each([
    { limit: 500_000_000, billed: 205_000_000, expectedLeft: 300_000_000, owner: 'account' },
    { limit: 500_000_000, billed: 205_000_000, expectedLeft: null, owner: 'team' },
    { limit: 500_000_000, billed: 205_000_000, expectedLeft: null, owner: 'missing' },
    { limit: null, billed: undefined, expectedLeft: null, owner: 'account' },
  ] as const)('shows freed bytes and confirmed allowance for $owner history (limit $limit)', async ({ limit, billed, expectedLeft, owner }) => {
    const disconnect = await serve(limit, { artifactBilledBytes: billed, trimHistoryOwner: owner });
    const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
      await layOut(screen, 'storage:collection:stage');
      const menu = () => screen.findAll(node => Array.isArray(node.props.items)
        && typeof node.props.onSelect === 'function' && node.props.triggerIcon === 'more'
        && (node.props.items as Array<{ id: string }>).some(item => item.id === 'trim')).at(0);
      await vi.waitFor(() => expect(textOf(screen.findHostByTestId(`storage:item:artifactOldVersions-${SMALL}`))).toContain(
        owner === 'missing' ? 'artifacts.untitled' : 'Staging release checklist',
      ));
      const confirm = vi.mocked(Modal.confirm);
      confirm.mockClear();
      confirm.mockResolvedValueOnce(false);
      await act(async () => { await menu()!.props.onSelect('trim'); });
      const facts = confirm.mock.calls[0]?.[2]?.facts;
      expect(facts).toContainEqual({ label: 'artifacts.browser.storageView.confirm.freesLabel', value: storage(5_000_000) });
      const limitFact = facts?.find(fact => fact.label === 'artifacts.browser.storageView.confirm.limitAfterLabel');
      if (expectedLeft !== null && limit !== null) {
        expect(limitFact, 'Known billed usage and history should yield a quota allowance estimate').toBeDefined();
        expect(limitFact?.value).toContain(storage(expectedLeft));
        expect(limitFact?.value).toContain(storage(limit));
      } else {
        expect(limitFact).toBeUndefined();
      }
      expect(mutations).toEqual([]);
    } finally { retireActiveServerAccountScopeLifetime(); await screen.unmount(); await disconnect(); }
  });

  it('shows the Home refusal and its HTTP status when removing one Discussion file', async () => {
    const disconnect = await serve(null, { refuseRemovalBlob: BLOB });
    const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
      await layOut(screen, 'storage:collection:stage');
      const menu = () => screen.findAll((node) => Array.isArray(node.props.items)
        && typeof node.props.onSelect === 'function' && node.props.triggerIcon === 'more'
        && (node.props.items as Array<{ id: string }>).some((item) => item.id === 'remove')).at(0);
      await vi.waitFor(() => expect(menu()).toBeDefined());
      const { Modal } = await import('@/modal');
      vi.mocked(Modal.alert).mockClear();
      await act(async () => { await menu()!.props.onSelect('remove'); });
      const failure = vi.mocked(Modal.alert).mock.calls.at(-1);
      const details = failure?.[2]?.find(button => button.text === 'approvals.technicalDetails');
      expect(details).toBeDefined();
      await act(async () => { details?.onPress?.(); });
      const diagnostic = vi.mocked(Modal.alert).mock.calls.at(-1);
      expect(diagnostic?.[0]).toBe('approvals.technicalDetails');
      expect(diagnostic?.[1]).toContain('discussion_manage_denied');
      expect(diagnostic?.[1]).toContain('403');
    } finally { await screen.unmount(); await disconnect(); }
  });

  it("lists only the kinds that hold something or whose size is not recorded in What's stored", async () => {
    const disconnect = await serve(null);
    try {
      const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
      try {
        await vi.waitFor(() => expect(textOf(screen.findHostByTestId('storage:kind:artifacts'))).toContain(storage(200_000_000)));
        // Plugin Artifacts hold 0 B: no row. The Profile picture's size is not recorded: its row stays and says so.
        expect(screen.findHostByTestId('storage:kind:pluginArtifacts')).toBeNull();
        expect(textOf(screen.findHostByTestId('storage:kind:profilePictures'))).toContain('—');
        expect(screen.findHostByTestId('storage:kind:discussionAttachments')).not.toBeNull();
        // An older Home omits the counts: no chip and no kind row claims one.
        expect(filterTabs(screen).every((tab) => tab.count === undefined)).toBe(true);
        expect(textOf(screen.findHostByTestId('storage:kind:artifacts'))).toContain('artifacts.browser.storageView.kinds.facts.artifacts');
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  /** The Account row's bar and legend parts, by kind, as the row hands them to the shared composition strip. */
  async function accountParts(summary: StorageInventoryV1) {
    const disconnect = await serve(null, { summary, pages: [[], []] });
    try {
      const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
      try {
        await vi.waitFor(() => expect(textOf(screen.findHostByTestId('storage:account-figure'))).toContain(storage(summary.totalBytes)));
        const strip = (variant: 'bar' | 'legend') => {
          const row = screen.findAll((node) => node.props.testID === 'storage:account').at(0);
          const node = row?.findAll((candidate) => candidate.props.variant === variant && Array.isArray(candidate.props.segments)).at(0);
          if (!node) throw new Error(`No Account ${variant}`);
          return new Map((node.props.segments as Array<{ id: string; value: number | null; color: string }>)
            .map((segment) => [segment.id, segment] as const));
        };
        return { bar: strip('bar'), legend: strip('legend') };
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  }

  it('draws measured images on the Account bar: an Account holding only images shows its bytes as parts, never an empty bar', async () => {
    const { bar, legend } = await accountParts(IMAGE_ONLY);
    expect([...bar.keys()].sort()).toEqual(['avatars', 'profilePictures', 'teamLogos']);
    expect(bar.get('profilePictures')?.value).toBe(1_500_000);
    expect(bar.get('avatars')?.value).toBe(1_200_000);
    expect(bar.get('teamLogos')?.value).toBe(800_000);
    // Each part takes its kind's mark from the one storage owner, the same on the bar and in its legend.
    for (const [id, segment] of bar) expect(segment.color).toBe(legend.get(id)?.color);
  });

  it('keeps a kind whose size is not recorded off the Account bar, while the measured kinds beside it stay on', async () => {
    const { bar, legend } = await accountParts(MIXED_IMAGES);
    expect([...bar.keys()].sort()).toEqual(['artifacts', 'profilePictures', 'teamLogos']);
    expect(bar.get('profilePictures')?.value).toBe(400_000);
    // The legend still names the unmeasured kind, with no amount.
    expect(legend.get('avatars')?.value).toBeNull();
  });

  it("counts each kind's items for the whole inventory on its chip and in its row, whatever page or filter is shown", async () => {
    const disconnect = await serve(null, { counts: true });
    try {
      const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
      try {
        await vi.waitFor(() => expect(filterTabs(screen).find((tab) => tab.id === 'artifacts')?.count).toBe('214'));
        const counts = Object.fromEntries(filterTabs(screen).map((tab) => [tab.id, tab.count]));
        expect(counts).toEqual({ all: undefined, artifacts: '214', artifactOldVersions: '61', discussionAttachments: '342',
          accountPets: '6', pluginCollections: '4' });
        // The rows say them as the lab does ("214 Artifacts · documents, boards and files", "History kept in 61 Artifacts").
        expect(textOf(screen.findHostByTestId('storage:kind:artifacts'))).toContain('artifacts.browser.storageView.kinds.countedFacts.artifacts(count=214)');
        expect(textOf(screen.findHostByTestId('storage:kind:artifactOldVersions')))
          .toContain('artifacts.browser.storageView.kinds.countedFacts.artifactOldVersions(count=61)');
        expect(textOf(screen.findHostByTestId('storage:kind:discussionAttachments')))
          .toContain('artifacts.browser.storageView.kinds.countedFacts.discussionAttachments(count=342)');
        // Narrowing the list pages one kind; the counts stay the inventory's.
        await act(async () => { filterBar(screen).props.onSelectTab('accountPets'); });
        await vi.waitFor(() => expect(inventoryReads.at(-1)?.searchParams.get('kinds')).toBe('accountPets'));
        expect(inventoryAccepts.at(-1)).toBe(STORAGE_INVENTORY_PAGE_ACCEPT_V1);
        expect(filterTabs(screen).find((tab) => tab.id === 'artifacts')?.count).toBe('214');
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it('names every Discussion file on a page from one batched exact read, with no Discussion mounted', async () => {
    const disconnect = await serve(null, { pages: [NAMED_PAGE_1, NAMED_PAGE_2] });
    try {
      const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
      try {
        await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
        await layOut(screen, 'storage:collection:stage');
        const row = (id: string) => textOf(screen.findHostByTestId(`storage:item:discussionAttachments-${id}`));
        await vi.waitFor(() => expect(row(BLOB)).toContain('checkout-bug-repro.mov'));
        expect(folderReads).toHaveLength(0);
        // Where it lives reads after the name: its Discussion, then who sent it.
        expect(row(BLOB)).toContain('Checkout bug triage · artifacts.browser.storageView.items.fromAuthor(author=Mika Tanaka)');
        expect(row(BLOB3)).toContain('api-trace-export.har');
        expect(row(BLOB3)).toContain('Release planning · artifacts.browser.storageView.items.fromYou');
        expect(row(BLOB5)).toContain('release-notes.md');
        expect(row(BLOB4)).toContain('pricing-draft.pdf');
        expect(row(BLOB4)).toContain('Pricing page copy · artifacts.browser.storageView.items.fromAuthor(author=Mika Tanaka)');
        // The Home left out a message this viewer cannot read: that row keeps the kind's own name and no place.
        expect(row(OTHER_BLOB)).toContain('artifacts.browser.storageView.items.titles.discussionAttachments');
        expect(row(OTHER_BLOB)).not.toContain('fromAuthor');
        // The count contract: one inventory read and ONE message read for three Discussions, each message asked once.
        expect(inventoryReads).toHaveLength(1);
        expect(exactReads).toHaveLength(1);
        expect(new Set(exactReads[0]!.map((pair) => `${pair.discussionId}/${pair.messageId}`))).toEqual(new Set([
          'discussion-1/message-1', 'discussion-2/message-3', 'discussion-3/message-4', 'discussion-1/message-2']));
        expect(exactReads[0]).toHaveLength(4);

        // The next page: one more inventory read and one more message read, for its own new message only.
        await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('storage:items:more'), 'onPress'); });
        await vi.waitFor(() => expect(row(BLOB6)).toContain('final-cut.mov'));
        expect(inventoryReads).toHaveLength(2);
        expect(exactReads).toHaveLength(2);
        expect(exactReads[1]).toEqual([{ discussionId: 'discussion-4', messageId: 'message-5' }]);
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it("opens a Discussion file at its message from the row's menu, beside Remove where admitted", async () => {
    const disconnect = await serve(null);
    try {
      const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
      try {
        await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
        await layOut(screen, 'storage:collection:stage');
        const rowMenu = (key: string) => screen.findAll((node) => node.props.testID === `storage:item:${key}`).at(0)
          ?.findAll((node) => Array.isArray(node.props.items) && typeof node.props.onSelect === 'function' && node.props.triggerIcon === 'more')
          .at(0);
        await vi.waitFor(() => expect(rowMenu(`discussionAttachments-${BLOB}`)).toBeDefined());
        const ids = (key: string) => ((rowMenu(key)?.props.items ?? []) as Array<{ id: string }>).map((item) => item.id);
        expect(ids(`discussionAttachments-${BLOB}`)).toEqual(['show', 'remove', 'selection.select']);
        // Someone else's file the server does not let this viewer remove still opens where it lives.
        await vi.waitFor(() => expect(ids(`discussionAttachments-${OTHER_BLOB}`)).toEqual(['show', 'selection.select']));
        await act(async () => { await rowMenu(`discussionAttachments-${BLOB}`)!.props.onSelect('show'); });
        const pushed = String(routerMock.spies.push.mock.calls.at(-1)?.[0] ?? '');
        expect(pushed).toContain('discussion-1');
        expect(pushed).toContain('message-1');
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it('says the phone Kind and specific locations without a repeated generic location', async () => {
    vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 2, fontScale: 1 });
    const disconnect = await serve(null);
    try {
      const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
      try {
        await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
        await act(async () => {
          invokeTestInstanceHandler(screen.findHostByTestId('storage:collection:stage'), 'onLayout',
            { nativeEvent: { layout: { x: 0, y: 0, width: 358, height: 800 } } });
        });
        const line = (key: string) => textOf(screen.findHostByTestId(`storage:item:${key}:line`));
        await vi.waitFor(() => expect(line(`artifactOldVersions-${SMALL}`)).not.toBe(''));
        expect(line(`artifactOldVersions-${SMALL}`)).toBe(
          'artifacts.browser.storageView.kinds.itemNames.artifactOldVersions');
        // A Discussion file's line names its kind once, then its Discussion and who sent it (lab "Checkout bug triage · from Mika Tanaka").
        await vi.waitFor(() => expect(line(`discussionAttachments-${BLOB}`)).toBe(
          'artifacts.browser.storageView.kinds.itemNames.discussionAttachments · Checkout bug triage · '
          + 'artifacts.browser.storageView.items.fromAuthor(author=Mika Tanaka)'));
        // A file the Home does not let this viewer read says its kind and that it is not available to them, never why.
        expect(line(`discussionAttachments-${OTHER_BLOB}`)).toBe(
          'artifacts.browser.storageView.kinds.itemNames.discussionAttachments · artifacts.browser.storageView.items.messageUnavailable');
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it('omits the composition sentence for a single measured kind while keeping its total visible', async () => {
    const summary: StorageInventoryV1 = {
      ...inventory(null),
      totalBytes: 192_000_000,
      byKind: { artifacts: 192_000_000, discussionAttachments: 0, accountPets: 0, pluginCollections: 0, pluginArtifacts: 0 },
      unmeasuredKinds: ['profilePictures'],
    };
    const disconnect = await serve(null, { summary, pages: [[], []] });
    try {
      const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
      try {
        await vi.waitFor(() => expect(textOf(screen.findHostByTestId('storage:kind:artifacts'))).toContain(storage(summary.totalBytes)));
        expect(textOf(screen.findHostByTestId('storage:account-figure'))).toContain(storage(summary.totalBytes));
        expect(screen.findHostByTestId('storage:say')).toBeNull();
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it('over the limit, says the cause once with the shipped notice and no sentence; no limit set says so', async () => {
    const disconnect = await serve(150_000_000);
    try {
      const screen = await renderScreen(
        <AppPaneProvider>
          <StorageSettingsRoute />
        </AppPaneProvider>,
      );
      try {
        await vi.waitFor(() =>
          expect(screen.findHostByTestId('storage:quota')).not.toBeNull(),
        );
        expect(screen.findHostByTestId('storage:say')).toBeNull();
        expect(
          textOf(screen.findHostByTestId('storage:limit-figure')),
        ).toContain(storage(200_000_000));
        expect(textOf(screen.findHostByTestId('storage:quota'))).toContain(
          'artifacts.browser.storageView.showBiggest',
        );
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it('at 90% of the limit says it is nearly full, as the Artifacts header meter does (one storage quota owner)', async () => {
    const limit = 150_000_000;
    // Physical storage is over the limit. Billed Artifacts sit exactly at the near share.
    const disconnect = await serve(limit, { artifactBilledBytes: 135_000_000 });
    try {
      const screen = await renderScreen(
        <AppPaneProvider>
          <StorageSettingsRoute />
        </AppPaneProvider>,
      );
      try {
        await vi.waitFor(() =>
          expect(textOf(screen.findHostByTestId('storage:say'))).toContain(
            'artifacts.browser.storageView.say.nearlyFull',
          ),
        );
        expect(screen.findHostByTestId('storage:quota')).toBeNull();
        expect(textOf(screen.findHostByTestId('storage:limit-figure'))).toContain(storage(15_000_000));
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it('opens from the Artifacts header total and from the full-quota notice, filtered to Artifacts', async () => {
    routerMock.state = { pathname: '/artifacts', params: {} };
    const disconnect = await serve(null);
    getStorage().setState((state) => ({
      settings: {
        ...state.settings,
        collectionDisplayPreferencesV1: { ...state.settings.collectionDisplayPreferencesV1,
          artifact: { ...state.settings.collectionDisplayPreferencesV1.artifact, presentation: 'list' } },
      },
    }));
    try {
      const screen = await renderScreen(
        <AppPaneProvider>
          <ArtifactsBrowserScreen />
        </AppPaneProvider>,
      );
      try {
        await vi.waitFor(() =>
          expect(
            screen.findHostByTestId('artifacts:storageOpen'),
          ).not.toBeNull(),
        );
        await act(async () => {
          invokeTestInstanceHandler(
            screen.findHostByTestId('artifacts:storageOpen'),
            'onPress',
          );
        });
        expect(routerMock.spies.push).toHaveBeenCalledWith(
          '/settings/storage?kind=artifacts',
        );
      } finally {
        await screen.unmount();
      }
    } finally {
      await disconnect();
    }
  });

  it('hoists mounted action executors once per page and coalesces bulk cleanup inventory refreshes', async () => {
    const frontDoor = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
    const executorSpy = vi.spyOn(frontDoor, 'createFrontDoorActionExecute');
    const pageWithThreeRemovableFiles = [
      ...PAGE_1,
      { ...file(BLOB3, 'discussion-2', 'message-3', 18_600_000), viewerMayRemove: true },
      { ...file(BLOB4, 'discussion-3', 'message-4', 12_000_000), viewerMayRemove: true },
      { ...file(BLOB5, 'discussion-2', 'message-3', 2_000_000), viewerMayRemove: false },
    ];
    const disconnect = await serve(null, { pages: [pageWithThreeRemovableFiles, []] });
    const screen = await renderScreen(<AppPaneProvider><StorageSettingsRoute /></AppPaneProvider>);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
      await layOut(screen, 'storage:collection:stage');
      await vi.waitFor(() => expect(itemOrder(screen)).toContain(`discussionAttachments-${BLOB4}`));
      // Hoisted once per page (3 item-command hooks + page read hooks), O(1) independent of row count (was 69 before hoisting).
      expect(executorSpy.mock.calls.length).toBeLessThanOrEqual(25);

      const collection = screen.findAll(node => node.props.testID === 'storage:collection' && node.props.model).at(0)!;
      const store = collection.props.selection.multiple.store;
      await act(async () => {
        store.setSelectedKeys([
          `discussionAttachments-${BLOB}`,
          `discussionAttachments-${BLOB3}`,
          `discussionAttachments-${BLOB4}`,
        ]);
      });
      inventoryReads.length = 0;
      const bar = screen.findAll(node => node.props.testID === 'storage:selection' && node.props.actions).at(0)!;
      await act(async () => { bar.props.actions.find((action: { id: string }) => action.id === 'remove').onPress(); });
      await vi.waitFor(() => expect(mutations.filter(request => request.path.includes('/attachments/'))).toHaveLength(3));
      await vi.waitFor(() => expect(inventoryReads.length).toBeGreaterThanOrEqual(1));
      // Bulk cleanup coalesces K item removals into 1 storage.inventory.read refresh.
      expect(inventoryReads).toHaveLength(1);
    } finally {
      await screen.unmount();
      await disconnect();
    }
  });
});
