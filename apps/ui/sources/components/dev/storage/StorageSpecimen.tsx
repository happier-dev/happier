import * as React from 'react';
import type { StorageInventoryItemV1, StorageInventoryV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';

import { AccountStorageBody } from '@/components/storage/account/AccountStorageView';
import {
  projectAccountStorageItems,
  type AccountStorageItemFilter,
} from '@/components/storage/account/accountStorageModel';
import { View } from 'react-native';

import { PaneHeaderSlotProvider, PaneHeaderSlotScope, usePaneHeaderSlotContent } from '@/components/appShell/panes/paneHeaderSlot';
import { RightSidebarPaneHeader } from '@/components/appShell/rightSidebar/RightSidebarPaneHeader';
import { useDetailNavigationItems } from '@/components/appShell/rightSidebar/useDetailNavigationItems';
import { DiscussionStorageView, type DiscussionStorageFile } from '@/components/storage/discussion/DiscussionStorageView';
import { SidePaneBodyProvider } from '@/components/ui/lists/listPresentation';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { useStorageCollect } from '@/components/machines/storage/StorageCollectToggle';
import { repositoryOf, WorktreeGroup } from '@/components/machines/storage/StorageWorktreesPage';
import { AGENT_SESSIONS_SPECIMEN_STATES, AgentSessionsSpecimen } from './AgentSessionsSpecimen';
import type { StorageItemV1 } from '@happier-dev/protocol/storage/storageV1';
import { ItemList } from '@/components/ui/lists/ItemList';
import { useDeviceType } from '@/utils/platform/responsive';
import { t } from '@/text';
import { confirmRemoveDiscussionFile, confirmTrimOldVersions } from '@/components/storage/storageConfirmations';
import {
  discussionStorageMessageKey,
  type DiscussionStorageExactMessage,
  type DiscussionStorageMessage,
} from '@/components/storage/discussion/discussionStorageMessages';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { fireAndForget } from '@/utils/system/fireAndForget';

/**
 * Dev-only specimen of the Account's Storage view (lab `storage-view-1119`) drawn through the real `AccountStorageBody`
 * with the lab's Account (1.84 GB stored), so lab and app compare side by side. States: `settings` (scene 1 A, a 5 GB
 * Artifact limit), `map` (scene 1 Map), `art` (scene 1 opened from Artifacts), `nolimit`, `near`, `over`, `loading`,
 * `empty`, `unknown` (the inventory loaded, with one Artifact name this device cannot read) — scene 2. `discussionPane` and
 * `discussionPage`: the view scoped to one Discussion (scene 5 A, the Details pane at its width, and the phone's pushed
 * page). `recovery` and `discussionRecovery`: a refused next page and a failed name read, each with its Retry, beside a
 * file whose message the Home left out. `deleteVersions` and `deleteAttachment`: the scene 3 confirmations over the view. Rows carry the server's
 * admission facts (`viewerMayTrim`, `viewerMayRemove`) as the storage read owner reports them.
 */
export const STORAGE_SPECIMEN_STATES = [
  'settings',
  'map',
  'art',
  'nolimit',
  'near',
  'over',
  'loading',
  'empty',
  'unknown',
  'discussionPane',
  'discussionPage',
  'recovery',
  'discussionRecovery',
  'deleteVersions',
  'deleteAttachment',
  'worktrees',
  ...AGENT_SESSIONS_SPECIMEN_STATES,
] as const;
export type StorageSpecimenState = (typeof STORAGE_SPECIMEN_STATES)[number];

const DAY = 86_400_000;
const MB = 1_000_000;

const LAB: StorageInventoryV1 = {
  totalBytes: 1_839_800_000,
  artifactLimitBytes: 5_000_000_000,
  unmeasuredKinds: ['profilePictures'],
  byKind: {
    artifacts: 1_622_000_000,
    pluginArtifacts: 0,
    discussionAttachments: 168_000_000,
    accountPets: 31_600_000,
    pluginCollections: 18_200_000,
  },
  // The lab's per-kind sizes and counts for the whole Account ("Artifacts 214", "History kept in 61 Artifacts").
  kinds: {
    artifacts: { storedSizeBytes: 1_210_000_000, itemCount: 214 },
    artifactOldVersions: { storedSizeBytes: 412_000_000, itemCount: 61 },
    discussionAttachments: { storedSizeBytes: 168_000_000, itemCount: 342 },
    accountPets: { storedSizeBytes: 31_600_000, itemCount: 6 },
    pluginCollections: { storedSizeBytes: 18_200_000, itemCount: 4 },
    pluginArtifacts: { storedSizeBytes: 0, itemCount: 0 },
    profilePictures: { storedSizeBytes: null, itemCount: 1 },
  },
};
const EMPTY: StorageInventoryV1 = {
  totalBytes: 0,
  artifactLimitBytes: null,
  unmeasuredKinds: [],
  byKind: {
    artifacts: 0,
    pluginArtifacts: 0,
    discussionAttachments: 0,
    accountPets: 0,
    pluginCollections: 0,
  },
};
const NOOP = () => {};
/** The Details pane's width in the lab's discussion scene (a specimen harness, not a layout). */
const PANE_WIDTH = 372;

/** A Discussion file's message as the page's exact read opens it (the lab's "Checkout bug triage · from Mika Tanaka"). */
function specimenFileMessage(id: string, blobId: string, name: string, author: Readonly<{ accountId: string; name: string }>,
  discussionTitle: string, now: number): DiscussionStorageExactMessage {
  const message: DiscussionStorageMessage = {
    id, authorAccountId: author.accountId, createdAt: now - 8 * DAY,
    accountActor: { v: 1, accountId: author.accountId, profile: { name: author.name, firstName: null, lastName: null, username: null, avatarUrl: null } },
    content: { v: 1, parts: [{ t: 'attachment', attachment: { kind: 'file', id: blobId, name,
      file: { blobId, mime: 'application/octet-stream', sizeBytes: 1, sha256: 'a'.repeat(64) } } }] },
  };
  return { message, discussionTitle };
}

/**
 * The Discussion page after its reads went partly wrong (`discussionRecovery`): one file's message the Home left out
 * for this viewer, two whose name read failed (they keep the kind's label), and a refused next page.
 */
function discussionRecoveryFiles(now: number): readonly DiscussionStorageFile[] {
  return discussionFiles(now).map((file) => file.key === 'f3' ? { ...file, name: t('artifacts.browser.storageView.items.titles.discussionAttachments'), author: null, unavailable: true }
    : file.key === 'f6' || file.key === 'f7' ? { ...file, name: t('artifacts.browser.storageView.items.titles.discussionAttachments'), author: null }
      : file);
}

/** The refusals the recovery states show, as the storage and Discussions owners type them. */
const SPECIMEN_MORE_FAILURE = { code: 'invalid_storage_inventory_cursor' } as const;
const SPECIMEN_NAMES_FAILURE = { code: 'discussion_content_unavailable' } as const;

function discussionFiles(now: number): readonly DiscussionStorageFile[] {
  const file = (key: string, name: string, author: string, ageDays: number, bytes: number, canRemove: boolean) =>
    ({ key, name, author, at: now - ageDays * DAY, bytes, canRemove });
  return [
    file('f1', 'checkout-bug-repro.mov', 'Mika Tanaka', 8, 64.2 * MB, false),
    file('f2', 'network-trace.har', 'You', 8, 9.8 * MB, true),
    file('f3', 'stripe-webhook-payloads.json', 'Sam Okafor', 7, 3.6 * MB, false),
    file('f4', 'cart-empty.png', 'Mika Tanaka', 8, 2.4 * MB, false),
    file('f5', 'payment-error.png', 'You', 7, 2.1 * MB, true),
    file('f6', 'perf-profile.json', 'Ari Novak', 6, 1.9 * MB, false),
    file('f7', 'safari-console.txt', 'Ari Novak', 6, 1.3 * MB, false),
    file('f8', 'repro-steps.md', 'You', 5, 1.1 * MB, true),
  ];
}

/**
 * The Discussion's Details pane with Storage open in it (scene 5 A): the real pane band reads what the tab publishes
 * through the pane header slot ("‹ Details", "Storage"), as `DiscussionDetailsPanel` publishes it in a live pane.
 */
function DiscussionPaneSpecimen(props: Readonly<{ now: number }>) {
  const items = useDetailNavigationItems({ scope: 'discussion' });
  const tabs = React.useMemo(() => items.filter((item) => item.navigation.kind !== 'page'), [items]);
  return (
    <View style={{ width: PANE_WIDTH, alignSelf: 'flex-end', flex: 1 }}>
      <PaneHeaderSlotProvider>
        <RightSidebarPaneHeader testID="storage-specimen.pane-header" tabs={tabs} activeTabId="discussionDetails" onClose={NOOP} />
        <SurfaceStateSizeProvider size="pane"><SidePaneBodyProvider>
          <PaneHeaderSlotScope slotKey="discussionDetails"><DiscussionPaneStorage now={props.now} /></PaneHeaderSlotScope>
        </SidePaneBodyProvider></SurfaceStateSizeProvider>
      </PaneHeaderSlotProvider>
    </View>
  );
}

function DiscussionPaneStorage(props: Readonly<{ now: number }>) {
  const header = React.useMemo(() => ({ subpage: { title: t('artifacts.browser.storageView.title'), onBack: NOOP } }), []);
  usePaneHeaderSlotContent(header);
  return <DiscussionStorageView totalBytes={86.4 * MB} accountTotalBytes={LAB.totalBytes} fileCount={8} files={discussionFiles(props.now)}
    presentation="pane" onShowInMessage={NOOP} onRemove={NOOP} />;
}

/** Opens a scene 3 confirmation over the view once, as a row's "…" would. */
function ConfirmOnMount(props: Readonly<{ open: () => Promise<boolean> }>) {
  const open = props.open;
  React.useEffect(() => { fireAndForget(open()); }, [open]);
  return null;
}

function fixture(id: string, title: string, header: Record<string, unknown>, ageDays: number, bytes: number, now: number,
  decrypted = true): DecryptedArtifact {
  const base = {
    id, headerVersion: 1, bodyVersion: 3, seq: 1, createdAt: now - ageDays * DAY, updatedAt: now - ageDays * DAY,
    access: 'owner' as const, ownerAccountId: 'specimen-owner', storedSizeBytes: bytes, kindHint: 'markdown',
  };
  // A row this device cannot open: the server's size, kind hint and date, and no readable header (lab scene 2).
  return decrypted
    ? { ...base, title, header: { title, ...header }, isDecrypted: true }
    : { ...base, title: null, isDecrypted: false, storageMode: 'e2ee', availability: { kind: 'locked', reason: 'encryption_material_unavailable' } };
}

function labArtifacts(
  now: number,
  unreadable: boolean,
): readonly DecryptedArtifact[] {
  return [
    fixture(
      's1',
      'Onboarding walkthrough.mp4',
      { mime: 'video/mp4' },
      6,
      286 * MB,
      now,
    ),
    fixture('s2', 'Q4 launch plan', {}, 2, 192 * MB, now),
    fixture(
      's3',
      'eval-dataset-november.parquet',
      { mime: 'application/octet-stream' },
      17,
      142 * MB,
      now,
      !unreadable,
    ),
    fixture(
      's4',
      'Design tokens board',
      { kind: 'work-board.v1' },
      22,
      41.2 * MB,
      now,
    ),
    fixture('s5', 'Release 0.3 retrospective', {}, 3, 33.8 * MB, now),
    fixture(
      's6',
      'Checkout flow diagram',
      { mime: 'image/png' },
      9,
      12.4 * MB,
      now,
    ),
    fixture('s7', 'Pricing page copy', {}, 4, 4.2 * MB, now),
    fixture('s8', 'Staging release checklist', {}, 0, 96_000, now),
  ];
}

/** The body with the filter a route would own (the specimen keeps the list as given). */
function SpecimenBody(props: Omit<React.ComponentProps<typeof AccountStorageBody>, 'filter' | 'onFilter' | 'onMore'>
  & Readonly<{ initialFilter: AccountStorageItemFilter; onMore?: (() => void) | null }>) {
  const { initialFilter, onMore, ...rest } = props;
  const [filter, setFilter] = React.useState<AccountStorageItemFilter>(initialFilter);
  return <AccountStorageBody {...rest} filter={filter} onFilter={setFilter} onMore={onMore ?? null} />;
}

/** A computer's Worktrees (lab `rs` W): [folder, branch, gigabytes, gigabytes freed when that is less (else 0), days unused, reason, its count or pull request]. */
const WORKTREES: readonly (readonly [string, string, number, number, number, StorageItemV1['reason']['code'], number?])[] = [
  ['', 'v0.3', 21.6, 0, 0, 'main_checkout'], ['issues-282-309-pi-contract', 'issues/282-pi-contract', 2.9, 2.4, 21, 'merged_clean', 309],
  ['pr-115-refactor-qa', 'pr-115-refactor', 2.4, 0, 0, 'in_use'], ['dev-post-snapshot', 'happier-bot/dev-post-snapshot', 2.1, 1.9, 35, 'merged_clean'],
  ['materialized-corrected', 'happier-bot/materialized-corrected', 1.6, 0, 1, 'changed_files', 3], ['tidy-fixtures', 'tidy-fixtures', 1.4, 1.1, 42, 'branch_gone'],
  ['pr-212-sync-watermarks', 'pr-212-sync', 1.2, 0, 4, 'unpushed_commits', 2], ['channel-bridges', 'pr-331-channel-bridges', 1, 0, 2, 'open_pr', 331],
  ['glass-tokens-v2', 'glass-tokens-v2', 0.94, 0, 0, 'unsaved_edits'], ['relay-retry-spike', 'spike/relay-retry', 0.51, 0.41, 60, 'clean_pushed'],
];
const CAN_GO: ReadonlySet<string> = new Set(['merged_clean', 'branch_gone', 'clean_pushed']);

function WorktreesSpecimen(props: Readonly<{ now: number }>) {
  const collect = useStorageCollect({ serverId: 'specimen', machineId: 'specimen-machine' });
  const rows = WORKTREES.map(([folder, branch, size, frees, days, code, count]): StorageItemV1 => ({ itemId: branch, kind: 'worktree', categoryId: 'worktrees',
    title: folder || 'dev', evidence: ['scm_registered_worktree'], path: `/Users/sam/dev/happier${folder && `/.dev/worktree/${folder}`}`, worktreeBranch: branch,
    size: { allocatedBytes: size * 1000 * MB, freesBytes: (frees || size) * 1000 * MB, sharedBytes: 0, sharedExtentsUnmeasured: false, atLeast: false },
    lastUsedAt: props.now - days * DAY, verdict: CAN_GO.has(code) ? 'safe' : 'keep', reason: { code, ...(count ? { detail: code === 'open_pr' || code === 'merged_clean' ? { number: count } : { count } } : {}),
      ...(code === 'in_use' ? { runningAgentIds: ['claude'] } : {}) },
    collectable: CAN_GO.has(code) }));
  return <ItemList><WorktreeGroup repo={repositoryOf(rows[0]!.path)} rows={rows} bytes={44.1 * 1000 * MB} largest={rows[0]!.size.allocatedBytes} collect={collect}
    compact={useDeviceType() === 'phone'} expanded onExpand={NOOP} onCheckNow={async () => undefined} serverId="specimen" machineName="studio-laptop" homeDir="/Users/sam" /></ItemList>;
}

export function StorageSpecimen(
  props: Readonly<{ state: StorageSpecimenState }>,
): React.ReactElement {
  const [now] = React.useState(() => Date.now());
  const items = React.useMemo(() => {
    const artifacts = labArtifacts(now, props.state === 'unknown');
    // The lab's page as the storage read owner reports it: largest first, an Artifact's old versions and a Discussion file among them.
    const entries: StorageInventoryItemV1[] = [
      ...artifacts.map((artifact): StorageInventoryItemV1 => ({ id: artifact.id, kind: 'artifacts', storedSizeBytes: artifact.storedSizeBytes ?? null,
        createdAt: artifact.updatedAt, location: { kind: 'artifact', artifactId: artifact.id } })),
      { id: 's2', kind: 'artifactOldVersions', storedSizeBytes: 186 * MB, createdAt: now - 2 * DAY, viewerMayTrim: true,
        trimPreviewBytes: 186 * MB,
        location: { kind: 'artifact', artifactId: 's2' } },
      { id: 'blob-repro', kind: 'discussionAttachments', storedSizeBytes: 64.2 * MB, createdAt: now - 8 * DAY, viewerMayRemove: true,
        location: { kind: 'discussion', discussionId: 'specimen-discussion', messageId: 'specimen-message', attachmentId: 'blob-repro' } },
      { id: 'blob-trace', kind: 'discussionAttachments', storedSizeBytes: 18.6 * MB, createdAt: now - 13 * DAY, viewerMayRemove: true,
        location: { kind: 'discussion', discussionId: 'specimen-planning', messageId: 'specimen-trace', attachmentId: 'blob-trace' } },
    ];
    const page = entries.sort((left, right) => (right.storedSizeBytes ?? -1) - (left.storedSizeBytes ?? -1));
    // The page's one exact message read, as the binding's would settle it.
    const exact = new Map([
      [discussionStorageMessageKey('specimen-discussion', 'specimen-message'),
        specimenFileMessage('specimen-message', 'blob-repro', 'checkout-bug-repro.mov', { accountId: 'mika', name: 'Mika Tanaka' }, 'Checkout bug triage', now)],
      [discussionStorageMessageKey('specimen-planning', 'specimen-trace'),
        // `recovery`: the Home leaves this message out for the viewer.
        props.state === 'recovery' ? null
          : specimenFileMessage('specimen-trace', 'blob-trace', 'api-trace-export.har', { accountId: 'specimen-owner', name: 'You' }, 'Release planning', now)],
    ]);
    return projectAccountStorageItems(page, new Map(artifacts.map((artifact) => [artifact.id, artifact])), null, {
      exact: { messages: exact, reading: false, failed: new Set(), failure: null, retry: null }, accountId: 'specimen-owner',
      from: (message, own) => own ? t('artifacts.browser.storageView.items.fromYou')
        : t('artifacts.browser.storageView.items.fromAuthor', { author: message.accountActor?.profile?.name ?? '' }),
    });
  }, [now, props.state]);
  const body = (
    inventory: StorageInventoryV1,
    options: Readonly<{
      filter?: AccountStorageItemFilter;
      shape?: 'map';
      loading?: boolean;
      empty?: boolean;
      /** A refused next page and a failed name read, each with its Retry. */
      recovery?: boolean;
    }> = {},
  ) => (
    <SpecimenBody
      initialFilter={options.filter ?? 'all'}
      inventory={inventory}
      status={options.loading ? 'loading' : 'ready'}
      onRetry={NOOP}
      items={options.loading || options.empty ? [] : items}
      {...(options.shape ? { initialShape: options.shape } : {})}
      {...(options.recovery ? { onMore: NOOP, moreFailure: SPECIMEN_MORE_FAILURE, namesFailure: SPECIMEN_NAMES_FAILURE,
        onRetryNames: NOOP } : {})}
    />
  );
  switch (props.state) {
    case 'settings':
      return body(LAB);
    case 'map':
      return body(LAB, { shape: 'map' });
    case 'art':
      return body(LAB, { filter: 'artifacts' });
    case 'nolimit':
      return body({ ...LAB, artifactLimitBytes: null });
    case 'near':
      return body({ ...LAB, artifactLimitBytes: 1_800_000_000 });
    case 'over':
      return body({ ...LAB, artifactLimitBytes: 1_600_000_000 });
    case 'loading':
      return body(LAB, { loading: true });
    case 'empty':
      return body(EMPTY, { empty: true });
    case 'unknown':
      return body(LAB);
    case 'discussionPane':
      return <DiscussionPaneSpecimen now={now} />;
    case 'discussionPage':
      return <DiscussionStorageView totalBytes={86.4 * MB} accountTotalBytes={LAB.totalBytes} fileCount={8} files={discussionFiles(now)}
        presentation="page" onShowInMessage={NOOP} onRemove={NOOP} />;
    case 'recovery':
      return body(LAB, { recovery: true });
    case 'discussionRecovery':
      return <DiscussionStorageView totalBytes={86.4 * MB} accountTotalBytes={LAB.totalBytes} fileCount={12} files={discussionRecoveryFiles(now)}
        presentation="page" discussionTitle="Checkout bug triage" onShowInMessage={NOOP} onRemove={NOOP} onMore={NOOP}
        moreFailure={SPECIMEN_MORE_FAILURE} namesFailure={SPECIMEN_NAMES_FAILURE} onRetryNames={NOOP} />;
    case 'deleteVersions':
      return <>{body(LAB)}<ConfirmOnMount open={OPEN_TRIM} /></>;
    case 'agentSessions':
    case 'letGoKept':
    case 'letGoReview':
    case 'letGoRefused':
      return <AgentSessionsSpecimen state={props.state} now={now} />;
    case 'worktrees':
      return <WorktreesSpecimen now={now} />;
    case 'deleteAttachment':
      return <>{body(LAB)}<ConfirmOnMount open={OPEN_REMOVE} /></>;
  }
}

// The lab's scene 3 numbers, as the trim and removal owners would report them.
const OPEN_TRIM = () => confirmTrimOldVersions({ title: 'Q4 launch plan', freesBytes: 186 * MB,
  limitAfter: { leftBytes: 3_570_000_000, limitBytes: 5_000_000_000 } });
const OPEN_REMOVE = () => confirmRemoveDiscussionFile({ name: 'api-trace-export.har', discussionTitle: 'Release planning', own: true,
  freesBytes: 18.6 * MB });
