import type { DaemonPublicVoiceModelPackEntry, DaemonPublicVoiceModelPackRuntime } from '@/daemon/voiceInference/publicModelPacks/runtime';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { BrowserRecordingDaemonService, BrowserRecordingStorageRecord } from '../../daemon/recording/service';
import type { createManagedSessionDirectories, ManagedSessionDirectoryEntry, ManagedSessionDirectoryPayloadPlacement } from '@/session/creation/managedSessionDirectories';
import type { HappierStorageCategoryIdV1, StorageItemV1, StorageReasonV1, StorageCategoryGroupV1, MachineStoragePolicyV1, StorageReadIssueV1 } from '@happier-dev/protocol/storage/storageV1';
import type { ScmWorktreeEnrichmentEntry } from '@happier-dev/protocol/scm';
import type { SessionDraftPresence } from '@/session/drafts/readSessionDraftPresence';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import type { createStorageWorktreeOperations, StorageWorktreeRemovalContext } from '../worktrees/storageWorktreeOperations';
import type { SkillCachePaths } from '@/prompts/skills/store/skillStore';
import type { createProjectWorkspaceRetirement } from '@/workspaces/projectWorkspaceRetirement';
import type { ScmBackendRegistry } from '@/scm/registry';
import type { indexStoragePathUse } from './filesystem';
import type { AgentSessionsInventory } from '../agentSessions/inventory';

export type StorageCleanupItem = Omit<StorageItemV1, 'size'> & Readonly<{
    /** A disk-index item has no invented Happier category. */
    categoryId?: HappierStorageCategoryIdV1;
    /** Additional physical members retired with this item's primary path. */
    additionalPaths?: readonly string[];
    /** Exact indexed aliases retain the canonical catalog owner's identity. */
    canonicalItemId?: string;
    /** Private owner binding for recipient filtering; never projected into the public item. */
    sessionId?: string;
    requesterAccountId?: string;
    /** Protected allocation placement, used only by the explicit Storage presentation. */
    allocationPlacement?: ManagedSessionDirectoryPayloadPlacement;
    /** Accepted current Project anchors, scoped by the catalog's admitted Home and machine. */
    projectIds?: readonly string[];
    /** Canonical SCM common-directory authority; never an outward storage field. */
    repositoryRoot?: string;
    fingerprint?: string;
    ownFingerprint?: string;
    /** Intrinsic facts before descendant presentation is folded into a container. */
    ownVerdict?: Readonly<Pick<StorageItemV1, 'verdict' | 'reason' | 'collectable' | 'loses'>>;
    fingerprintRequired?: boolean;
    /** The owner's own size for the pile before Review measures it; never projected into the public item. */
    indexedSize?: StorageItemV1['size'];
    /** The category owner can permanently delete this item but cannot restore it. */
    trashAvailable?: false;
    nestedWorktreePaths?: readonly string[];
    /** A main checkout/common directory is moved whole, retaining its contained SCM bytes. */
    retirementKind?: 'main' | 'common' | 'orphan';
    referenceOwnerData?: JsonValue;
}>;
export type StorageCategoryItem = StorageCleanupItem & Readonly<{ categoryId: HappierStorageCategoryIdV1;
    /** Private running Session attribution for the viewer-specific Worktrees row. */
    runningWorktreeSessions?: readonly Readonly<{ requesterAccountId: string; sessionId: string; agentId: string }>[];
    /** Category lifecycle presentation, stripped from the public item DTO. */
    categoryGroup?: Omit<StorageCategoryGroupV1, 'itemIds'>;
}>;
export type SizedStorageCategoryItem = StorageCategoryItem & Pick<StorageItemV1, 'size'>;
export type StorageTrackedSession = Readonly<{ sessionId: string; cwd: string; running: boolean; stoppedAt?: number; archived?: boolean;
    agentId?: string; nativeSessionId?: string; requesterAccountId?: string }>;
export type StoragePathUse = Readonly<{ reliable: boolean; paths: readonly string[];
    /** Cwd/workspace holds protect ordinary descendants; the worktree owner may exempt an exact child root. */
    cwdPaths?: readonly string[];
    /** tree:false identifies a cwd/workspace binding, preserving its narrow worktree exemption. */
    sessions?: readonly Readonly<{ path: string; sessionId: string; tree?: boolean }>[];
}>;
export type StorageTemporaryFact = Readonly<{ path: string; state: 'closed' | 'delivered' | 'ended' | 'in_use' | 'unknown' }>;
export type StorageIsolationFact = Readonly<{ path: string; state: 'finished' | 'running' | 'unknown_owner' | 'unknown' }>;
export type StorageRecording = BrowserRecordingStorageRecord;
export type StorageProject = Readonly<{ repositoryRoot: string; projectId?: string; title?: string }>;
export type StorageProjectFacts = Readonly<{ status: 'ready'; projects: readonly StorageProject[] }>
    | Readonly<{ status: 'unavailable'; projects?: readonly StorageProject[] }>;
export type StorageCategoryDiscoverySnapshot = Readonly<{
    items: readonly StorageCategoryItem[];
    incompleteCategoryIds: readonly HappierStorageCategoryIdV1[];
    incomplete?: readonly StorageReadIssueV1[];
}>;
export type StorageWorktree = Readonly<{ path: string; repositoryRoot: string; title?: string;
    isMain?: boolean; worktreeBranch?: StorageItemV1['worktreeBranch'];
    facts?: ScmWorktreeEnrichmentEntry; pullRequestState?: 'open' | 'closed' | 'merged' | null; pullRequestNumber?: number;
    retentionSupported?: boolean; fingerprint?: string; retentionKind?: 'main' | 'common' | 'orphan' }>;
export type StorageCategoryCatalogDeps = Readonly<{
    happyHomeDir: string;
    activeServerDir: string;
    installDir?: string;
    bootedAt?: number;
    tempRoot?: string;
    now?: () => number;
    readProjects?: () => StorageProjectFacts | Promise<StorageProjectFacts>;
    readWorktrees?: () => readonly StorageWorktree[] | Promise<readonly StorageWorktree[]>;
    scmRegistry?: ScmBackendRegistry;
    worktreeOperations?: ReturnType<typeof createStorageWorktreeOperations>;
    checkoutReferences?: ReturnType<typeof createProjectWorkspaceRetirement>;
    readSessionDraftPresence?: (sessionId: string) => Promise<SessionDraftPresence>;
    trashRoots?: () => readonly string[];
    readTrackedSessions?: () => readonly StorageTrackedSession[];
    readStoppedSessions?: (sessionIds: readonly string[]) => Promise<ReadonlyMap<string, StorageTrackedSession>>;
    agentSessions?: Pick<AgentSessionsInventory, 'roots' | 'find'> & Partial<Pick<AgentSessionsInventory, 'invalidate'>>;
    readAcpCatalog?: () => AcpCatalogSnapshotV1 | undefined;
    acpAccountId?: string;
    isAcpDefinitionInUse?: (definitionId: string) => boolean | Promise<boolean>;
    managedSessionDirectories?: Pick<ReturnType<typeof createManagedSessionDirectories>, 'listRecords'> & Partial<Pick<ReturnType<typeof createManagedSessionDirectories>, 'retireToTrash' | 'reinstateFromTrash' | 'discardFromTrash' | 'removeAllocation' | 'hasRecord'>>;
    modelPackRuntime?: Pick<DaemonPublicVoiceModelPackRuntime, 'list' | 'resolve' | 'remove' | 'adopt'>;
    recordingRuntime?: Pick<BrowserRecordingDaemonService, 'discardStorageRecording'>;
    readModelPackRuntime?: () => Promise<Pick<DaemonPublicVoiceModelPackRuntime, 'list' | 'resolve' | 'remove' | 'adopt'> | null>;
    readRecordingRuntime?: () => Pick<BrowserRecordingDaemonService, 'discardStorageRecording'> | null;
    readModelPacks?: () => Promise<readonly DaemonPublicVoiceModelPackEntry[]>;
    readRecordings?: () => Promise<readonly StorageRecording[]>;
    readLiveRunnerSnapshotPaths?: () => Readonly<{ reliable: boolean; paths: ReadonlySet<string> }>;
    readLiveSkillCachePaths?: () => SkillCachePaths | Promise<SkillCachePaths>;
    readInUsePaths?: () => StoragePathUse | Promise<StoragePathUse>;
    readPolicy?: () => Readonly<Pick<MachineStoragePolicyV1, 'suggestUnusedAfterDays' | 'logRetentionDays'>>;
    readTemporaryFacts?: () => Promise<readonly StorageTemporaryFact[]>;
    readIsolationFacts?: () => readonly StorageIsolationFact[] | Promise<readonly StorageIsolationFact[]>;
    currentLogPaths?: () => readonly string[] | Promise<readonly string[]>;
}>;
/** Private, machine-local owner data; it is never accepted as mutation authority from a caller. */
export type StorageCategoryAdapter = Readonly<{
    ownerData: JsonValue;
    /** Canonical private session binding used by recipient admission. */
    sessionId?: string;
    restorable: boolean;
    /** Existing source identity found beneath a grouped Trash payload. */
    payloadIdentityLeaf?: string;
    /** Git-touching maintenance waits for the daemon's existing idle boundary. */
    requiresIdle?: boolean;
    /** Targeted ownership check for an entry whose Trash payload disappeared. */
    hasOwnerRecord?: () => Promise<boolean>;
    /** Return payload already moved during an interrupted retirement. */
    rollbackPrepared?: import('../trash/trashStore').TrashRollbackPrepared;
    retire(input: Readonly<{ payloadPath: string; removalContext?: StorageWorktreeRemovalContext }>
        & import('../trash/trashStore').TrashRetirementGuard): Promise<void>;
    reinstate(input: Readonly<{ payloadPath: string; restorePath: string; beforeEffect?: () => Promise<void>;
        assertRestorePath?: (path: string) => Promise<void> }>): Promise<void>;
    discard(input: Readonly<{ payloadPath?: string; beforeEffect?: () => Promise<void>; removalContext?: StorageWorktreeRemovalContext }>): Promise<void>;
}>;
export class StorageCategoryAdapterError extends Error {
    constructor(readonly code: 'owner_unavailable' | 'owner_data_invalid' | 'restore_unsupported' | 'restore_path_unsupported') {
        super(code);
        this.name = 'StorageCategoryAdapterError';
    }
}
export type StorageCategoryVerdict = Readonly<{
    verdict: StorageItemV1['verdict']; reason: StorageReasonV1; collectable: boolean; loses?: StorageReasonV1[];
    categoryGroup?: StorageCategoryItem['categoryGroup'];
}>;
export type StorageCategoryContext = Readonly<{
    /** Physical page paths; absent for full category inventory. Never effect authority. */
    discoveryPaths?: readonly string[];
    requestedPaths?: readonly string[];
    agentSessionRoots?: readonly string[];
    findAgentSessions?: AgentSessionsInventory['find'];
    deps: StorageCategoryCatalogDeps;
    now: number;
    unusedBefore: number;
    logRetentionDays: number | null;
    sessions: readonly StorageTrackedSession[];
    projects: readonly StorageProject[];
    projectsAvailable: boolean;
    worktrees: readonly StorageWorktree[];
    allocations: readonly ManagedSessionDirectoryEntry[];
    modelPacks: readonly DaemonPublicVoiceModelPackEntry[];
    recordings: readonly StorageRecording[];
    temporaryFacts: readonly StorageTemporaryFact[];
    isolationFacts: readonly StorageIsolationFact[];
    inUse: StoragePathUse;
    inUseIndex: ReturnType<typeof indexStoragePathUse>;
    discoveryIssues: StorageCategoryItem[];
}>;
export type StorageCategoryDefinition = Readonly<{
    id: HappierStorageCategoryIdV1;
    /** These lifecycle owners retire/re-adopt a complete item, never arbitrary inner paths. */
    descendantCleanup?: 'whole-item-only';
    roots(context: StorageCategoryContext): readonly string[];
    items(context: StorageCategoryContext): Promise<readonly StorageCategoryItem[]>;
    bindAdapter?(item: StorageCategoryItem, context: StorageCategoryContext): Promise<StorageCategoryAdapter>;
    adapterForEntry?(ownerData: JsonValue, deps: StorageCategoryCatalogDeps): Promise<StorageCategoryAdapter>;
}>;
