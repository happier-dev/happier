import { readAccountNoticeArtifactHeaderV1, type AccountNoticeArtifactHeaderV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { StorageInventoryKindV1Schema, type StorageInventoryItemV1, type StorageInventoryKindV1, type StorageInventoryV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import type { PromptFoldersV1 } from '@happier-dev/protocol/prompts/library/promptFoldersV1';

import { readAccountInstalledPluginDeclaration, resolvePluginSettingsTitle } from '@/components/settings/plugins/model/pluginMarketplaceModel';
import type { PluginAccountInstalledPluginsAdmission } from '@/sync/domains/plugins/availability/reader';

import { projectArtifactBrowserRow, type ArtifactBrowserRow } from '@/components/artifacts/artifactBrowserModel';
import {
    discussionStorageMessageKey,
    readDiscussionAttachmentDetails,
    type DiscussionStorageExactMessages,
    type DiscussionStorageMessage,
} from '@/components/storage/discussion/discussionStorageMessages';
import { projectArtifactLimit, type ArtifactLimitStanding } from '@/components/storage/storageQuotaState';
import { readArtifactOwnerKey } from '@/sync/domains/artifacts/artifactOwnerAccess';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

/**
 * The Account Storage view's projection of the storage read owner's result (`storage.inventory.read`). Every number
 * here is the server's own: the view draws ratios of those numbers to the server's total or limit, and never sums or
 * estimates a size itself.
 */
export type AccountStorageMeasuredKind = keyof StorageInventoryV1['byKind'];
export type AccountStorageKindId = StorageInventoryKindV1;

/** The lab's order: what the Artifact limit counts first (Artifacts, then their old versions), what a person adds, then plugins'. */
const KIND_ORDER: readonly StorageInventoryKindV1[] = [
    'artifacts', 'artifactOldVersions', 'discussionAttachments', 'accountPets', 'pluginCollections', 'pluginArtifacts',
];
const IMAGE_KINDS: readonly StorageInventoryKindV1[] = ['profilePictures', 'avatars', 'teamLogos'];

/** `count` is how many items the kind holds across the whole inventory (unmeasured ones included); `null` when the owner does not say. */
export type AccountStorageKind = Readonly<{ id: StorageInventoryKindV1; bytes: number | null; count: number | null }>;

/**
 * One row per kind. The ordinary kinds are known before the read lands (their names render while sizes load). With the
 * owner's per-kind sizes, Artifacts and their old versions are two rows and measured images join; an owner without them
 * reports Artifacts with their versions, and images it does not measure as unmeasured.
 */
export function projectAccountStorageKinds(inventory: StorageInventoryV1 | null): readonly AccountStorageKind[] {
    const sized = inventory?.kinds;
    if (inventory === null) return KIND_ORDER.map((id) => ({ id, bytes: null, count: null }));
    if (!sized) {
        return [
            ...KIND_ORDER.filter((id): id is AccountStorageMeasuredKind => id in inventory.byKind)
                .map((id) => ({ id, bytes: inventory.byKind[id], count: null })),
            ...inventory.unmeasuredKinds.map((id) => ({ id, bytes: null, count: null })),
        ];
    }
    // The owner counts the whole scope; its filters and cursors narrow only the page.
    return [
        ...KIND_ORDER.filter((id) => sized[id] !== undefined || id in inventory.byKind)
            .map((id) => ({ id, bytes: sized[id]?.storedSizeBytes ?? (id in inventory.byKind ? inventory.byKind[id as AccountStorageMeasuredKind] : null),
                count: sized[id]?.itemCount ?? null })),
        ...IMAGE_KINDS.filter((id) => sized[id] !== undefined || inventory.unmeasuredKinds.includes(id as StorageInventoryV1['unmeasuredKinds'][number]))
            .map((id) => ({ id, bytes: sized[id]?.storedSizeBytes ?? null, count: sized[id]?.itemCount ?? null })),
    ];
}

/**
 * The kinds the view shows (What's stored, the Account bar's legend): a kind that holds something, or whose size the
 * Home does not record ("— Size not recorded"); a kind holding 0 B says nothing. While the read is out every known
 * kind keeps its place. The sizes stay the owner's; this decides only what is drawn.
 */
export function projectShownAccountStorageKinds(inventory: StorageInventoryV1 | null): readonly AccountStorageKind[] {
    const kinds = projectAccountStorageKinds(inventory);
    return inventory === null ? kinds : kinds.filter((kind) => kind.bytes === null || kind.bytes > 0);
}

/** Nothing stored in any kind the server measures, and no kind it could not measure. */
export function isAccountStorageEmpty(inventory: StorageInventoryV1): boolean {
    return inventory.totalBytes === 0 && inventory.unmeasuredKinds.length === 0;
}

/**
 * What the view's sentence says: near the limit leads with it; over the limit says nothing (the shipped quota notice
 * says it once); a split across measured kinds describes the kind holding the most.
 */
export type AccountStorageSay =
    | Readonly<{ kind: 'near'; limit: ArtifactLimitStanding }>
    | Readonly<{ kind: 'stored'; totalBytes: number; atLeast: boolean; largest: AccountStorageMeasuredKind | null; mostly: boolean }>
    | Readonly<{ kind: 'none' }>;

const MEASURED_ORDER: readonly AccountStorageMeasuredKind[] = ['artifacts', 'discussionAttachments', 'accountPets', 'pluginCollections', 'pluginArtifacts'];

export function describeAccountStorage(inventory: StorageInventoryV1): AccountStorageSay {
    const limit = projectArtifactLimit(inventory);
    if (limit?.state === 'full' || isAccountStorageEmpty(inventory)) return { kind: 'none' };
    if (limit?.state === 'near') return { kind: 'near', limit };
    if (projectShownAccountStorageKinds(inventory).filter((kind) => kind.bytes !== null).length < 2) return { kind: 'none' };
    const largest = MEASURED_ORDER.reduce<AccountStorageMeasuredKind | null>((best, id) =>
        inventory.byKind[id] > 0 && (best === null || inventory.byKind[id] > inventory.byKind[best]) ? id : best, null);
    return {
        kind: 'stored',
        totalBytes: inventory.totalBytes,
        atLeast: inventory.unmeasuredKinds.length > 0,
        largest,
        mostly: largest !== null && inventory.totalBytes > 0 && inventory.byKind[largest] * 2 > inventory.totalBytes,
    };
}

/** What the items list shows: every kind, or one, as the storage read owner selects it. */
export type AccountStorageItemFilter = 'all' | StorageInventoryKindV1;

export function parseAccountStorageItemFilter(value: unknown): AccountStorageItemFilter {
    const parsed = StorageInventoryKindV1Schema.safeParse(value);
    return parsed.success ? parsed.data : 'all';
}

/** The kinds the list can be narrowed to (those the owner reports holding anything), each with its count for its chip. */
export function listAccountStorageItemKinds(inventory: StorageInventoryV1 | null): readonly AccountStorageKind[] {
    return projectAccountStorageKinds(inventory).filter((kind) => kind.bytes !== null && kind.bytes > 0);
}

/** One listed item: the owner's item, with its Artifact's opened row when it lives in an Artifact. */
export type AccountStorageItem = Readonly<{
    key: string;
    /** The owner's item id (an Artifact's id, a Discussion file's blob id). */
    id: string;
    kind: StorageInventoryKindV1;
    /** Stored bytes measured by the server, also used to estimate space freed. */
    bytes: number | undefined;
    /** Size shown in the list. Discussion files use their opened message's size. */
    listedBytes: number | undefined;
    createdAt: number | null;
    location: StorageInventoryItemV1['location'];
    /** The Artifact it lives in, once this device has its header; `null` for other kinds, or while it is read. */
    row: ArtifactBrowserRow<DecryptedArtifact> | null;
    /**
     * An Artifact the browser does not list (an Account notice, a layout) or whose header the read left out: its
     * header's title when readable, so the row names it and Kind says "Artifact". `null` while read or with a browser row.
     */
    artifactFallback: Readonly<{ title: string | null; readable: boolean; artifact?: DecryptedArtifact; notice?: AccountNoticeArtifactHeaderV1 | null }> | null;
    /** A Discussion file as its message names it (the page's exact read); `null` for other kinds, or where the Home left it out. */
    discussionFile: AccountStorageDiscussionFile | null;
    pluginCollectionName?: Readonly<{ title: string; qualifier?: string }>;
    /** An Artifact's header, or a Discussion file's message, this device has not read yet: its name shimmers. */
    pending: boolean;
    /** The Home left a Discussion file's message out for this viewer: where it lives says it is not available. */
    messageUnavailable: boolean;
    /** The personal folder its Artifact is filed in, for "where it lives" (Artifacts › Marketing). */
    folderName: string | null;
    /** The server admits this viewer removing the file (`viewerMayRemove`: the message's author or the Discussion's owner). */
    viewerMayRemove: boolean;
    /** The server admits this viewer clearing the Artifact's old versions (`viewerMayTrim`). */
    viewerMayTrim: boolean;
    trimPreviewBytes?: number;
    /** Trim bytes attributable to the displayed Artifact allowance. */
    billedTrimPreviewBytes?: number;
}>;

/** Where a Discussion file lives: its name in its message, its Discussion's title and who sent it ("from Mika Tanaka"). */
export type AccountStorageDiscussionFile = Readonly<{
    name: string | null;
    discussionTitle: string | null;
    from: string;
    /** The viewer sent its message. */
    own: boolean;
}>;

/** An exact header result: null when Home omitted the header, or failed when the read can be retried. */
export type AccountStorageArtifactHeader = DecryptedArtifact | null | 'failed';

/** The page's Discussion messages (one exact read per page) and how the view says who sent one. */
export type AccountStorageDiscussionFileSource = Readonly<{
    exact: DiscussionStorageExactMessages;
    accountId: string | null;
    from: (message: DiscussionStorageMessage, own: boolean) => string;
}>;

/** The Artifact ids a page names, once each (an Artifact and its old versions share one). */
export function readAccountStorageItemArtifactIds(items: readonly StorageInventoryItemV1[]): readonly string[] {
    return [...new Set(items.flatMap((item) => item.location.kind === 'artifact' ? [item.location.artifactId] : []))];
}

type InstalledPlugins = Extract<PluginAccountInstalledPluginsAdmission, { kind: 'available' }>['plugins'];
type PluginCollectionCatalog = Readonly<{ plugins: InstalledPlugins | undefined; complete: boolean }>;

function projectCollectionNames(items: readonly StorageInventoryItemV1[], catalog: PluginCollectionCatalog | null) {
    const installed = new Map(catalog?.plugins?.map(plugin => [plugin.pluginId, plugin] as const));
    const titlesByPlugin = new Map<string, string>();
    const localIdsByTitle = new Map<string, Map<string, number>>();
    for (const { location } of items) {
        if (location.kind !== 'pluginCollection') continue;
        const { pluginId, collectionId } = location;
        let title = titlesByPlugin.get(pluginId);
        if (title === undefined) {
            const declaration = readAccountInstalledPluginDeclaration(installed.get(pluginId));
            title = resolvePluginSettingsTitle(pluginId, declaration?.displayName, '');
            titlesByPlugin.set(pluginId, title);
        }
        if (!title) continue;
        let localIds = localIdsByTitle.get(title);
        if (localIds === undefined) {
            localIds = new Map();
            localIdsByTitle.set(title, localIds);
        }
        localIds.set(collectionId, (localIds.get(collectionId) ?? 0) + 1);
    }
    return { titlesByPlugin, localIdsByTitle };
}

/**
 * The owner's items in its order, each joined with the Artifact header this device read for the page (titles live in
 * the header, which can be end-to-end encrypted). The key keeps an Artifact's own id and names its old versions apart.
 */
export function projectAccountStorageItems(items: readonly StorageInventoryItemV1[], artifacts: ReadonlyMap<string, AccountStorageArtifactHeader>,
    folders?: PromptFoldersV1 | null, files?: AccountStorageDiscussionFileSource,
    pluginCatalog: PluginCollectionCatalog | null = null): readonly AccountStorageItem[] {
    const collectionNames = projectCollectionNames(items, pluginCatalog);
    const catalogComplete = pluginCatalog?.complete === true;
    const names = new Map((folders?.folders ?? []).map((folder) => [folder.id, folder.name]));
    return items.map((item) => {
        const artifactId = item.location.kind === 'artifact' ? item.location.artifactId : null;
        const artifact = artifactId === null ? undefined : artifacts.get(artifactId);
        const row = artifact && artifact !== 'failed' ? projectArtifactBrowserRow(artifact, folders) : null;
        const location = item.location;
        const messageKey = location.kind === 'discussion' ? discussionStorageMessageKey(location.discussionId, location.messageId) : null;
        const exact = messageKey === null ? undefined : files?.exact.messages.get(messageKey);
        const own = exact ? exact.message.authorAccountId !== null && exact.message.authorAccountId === files?.accountId : false;
        const attachment = exact && location.kind === 'discussion'
            ? readDiscussionAttachmentDetails(exact.message, location.attachmentId ?? item.id)
            : null;
        const bytes = item.storedSizeBytes ?? undefined;
        const rowId = location.kind === 'pluginCollection'
            ? buildQualifiedPluginContributionKey({ pluginId: location.pluginId, localId: location.collectionId })
            : item.id;
        let pluginCollectionName: AccountStorageItem['pluginCollectionName'];
        if (location.kind === 'pluginCollection') {
            const title = collectionNames.titlesByPlugin.get(location.pluginId);
            if (title) {
                const localIds = collectionNames.localIdsByTitle.get(title);
                const repeatedLocalId = (localIds?.get(location.collectionId) ?? 0) > 1;
                const qualifier = repeatedLocalId ? rowId : (localIds?.size ?? 0) > 1 ? location.collectionId : undefined;
                pluginCollectionName = { title, ...(qualifier === undefined ? {} : { qualifier }) };
            } else if (catalogComplete) {
                // A removed plugin, or one from a local folder: the Home's census carries no name for either.
                pluginCollectionName = { title: rowId };
            }
        }
        return {
            ...(pluginCollectionName ? { pluginCollectionName } : {}),
            key: item.kind === 'artifacts' ? rowId : `${item.kind}-${rowId}`,
            id: item.id,
            kind: item.kind,
            bytes,
            listedBytes: location.kind === 'discussion' ? attachment?.sizeBytes : bytes,
            createdAt: item.createdAt,
            location: item.location,
            row,
            artifactFallback: row !== null || artifact === undefined || artifact === 'failed' ? null
                : artifact === null ? { title: null, readable: true }
                    : { title: artifact.isDecrypted ? artifact.title || null : null, readable: artifact.isDecrypted !== false, artifact,
                        notice: artifact.isDecrypted ? readAccountNoticeArtifactHeaderV1(artifact.rawHeader) : null },
            discussionFile: exact && files && location.kind === 'discussion' ? {
                name: attachment?.name ?? null,
                discussionTitle: exact.discussionTitle,
                from: files.from(exact.message, own),
                own,
            } : null,
            pending: artifactId !== null ? artifact === undefined
                : messageKey !== null && exact === undefined && files?.exact.reading === true && !files.exact.failed.has(messageKey),
            messageUnavailable: messageKey !== null && exact === null,
            folderName: row?.folderId ? names.get(row.folderId) ?? null : null,
            // Absent on the wire means not admitted: the view offers only what the producer grants.
            viewerMayRemove: item.viewerMayRemove === true,
            viewerMayTrim: item.viewerMayTrim === true,
            trimPreviewBytes: item.trimPreviewBytes,
            // The Account's trim-eligible history counts toward its allowance. The inventory can
            // also show managed Teams without saying which Team, if any, the allowance covers.
            billedTrimPreviewBytes: item.trimPreviewBytes !== undefined && artifact && artifact !== 'failed'
                && readArtifactOwnerKey(artifact)?.startsWith('account:') ? item.trimPreviewBytes : undefined,
        };
    });
}
