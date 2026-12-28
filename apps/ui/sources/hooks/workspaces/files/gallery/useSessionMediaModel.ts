import * as React from 'react';
import {
    buildSessionMediaCategoryDirectory,
    buildSessionMediaSessionDirectory,
    normalizeSessionMediaPathId,
    SESSION_MEDIA_WORKSPACE_UPLOAD_ROOT,
    readSessionMediaMessageDirectoryId, readSessionMediaDisplayName } from '@happier-dev/protocol/sessions/messages/sessionMediaV1';
import { normalizeAttachmentRelativePathV1 } from '@happier-dev/protocol/transfers/attachments/attachmentPathV1';
import { useAttachmentsUploadConfig } from '@/components/sessions/attachments/useAttachmentsUploadConfig';
import { readStoredSessionMessagesForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { resolvePathRelativeToRoot } from '@/utils/path/resolvePathRelativeToRoot';
import { readTranscriptAttachmentsMeta, readTranscriptSessionMediaMeta } from '@/components/sessions/transcript/structured/happierMetaEnvelope';
import { workspaceGetDirectoryTree, workspaceListDirectory, type WorkspaceTreeNode } from '@/sync/ops/workspaceFileSystem/directoryBrowsing';
import { workspaceFileSystemTargetFromScope } from '@/sync/ops/workspaceFileSystem/workspaceTarget';
import { areServerAccountScopesEqual, readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { tryBuildWorkspaceCacheKey, type WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { isSafeWorkspaceRelativePath } from '@/utils/path/isSafeWorkspaceRelativePath';
import { subscribeSessionMessageChanges } from '@/sync/store/sessionMessageChanges';
import { classifyGalleryFile, groupGalleryMedia, type GalleryMediaItem } from './galleryModel';

type Store = 'messages' | 'generated' | 'artifacts' | 'captures';
type Failure = Readonly<{ error: string; errorCode?: string }>;
type StoreSnapshot = Readonly<{ items: readonly GalleryMediaItem[]; truncated: boolean }>;
type PendingFolder = Readonly<{ id: string; name: string; path: string; modifiedMs?: number; store: Store }>;
type Recovery = Readonly<{
    pending: readonly PendingFolder[];
    loaded: ReadonlyMap<string, readonly GalleryMediaItem[]>;
    truncated: boolean;
    failure?: Failure;
}>;
type View = Readonly<{
    cache: Map<string, StoreSnapshot>;
    key: string;
    signal: AbortSignal;
    snapshot?: StoreSnapshot;
    failure?: Failure;
    recovery?: Recovery;
    loading: boolean;
}>;
const listingsByAccount = new WeakMap<ServerAccountScopeLifetime, Map<string, StoreSnapshot>>();

function readListingCache(lifetime: ServerAccountScopeLifetime): Map<string, StoreSnapshot> {
    const owner = readServerAccountScopeOwnerLifetime(lifetime);
    let cache = listingsByAccount.get(owner);
    if (!cache) {
        cache = new Map();
        listingsByAccount.set(owner, cache);
    }
    return cache;
}

function isPathSegment(name: string): boolean {
    return !name.includes('/') && isSafeWorkspaceRelativePath(name);
}

function filesInFolder(
    scope: WorkspaceScopeBase,
    store: Store,
    path: string,
    folder: string,
    files: readonly Readonly<{ name: string; type: string; size?: number; modified?: number }>[],
): GalleryMediaItem[] {
    const messageLocalId = store === 'captures' ? undefined : readSessionMediaMessageDirectoryId(folder) ?? undefined;
    return files.flatMap(file => {
        if (file.type !== 'file' || !isPathSegment(file.name)) return [];
        // The tile and stage show the person's name, never the store's unique prefix.
        const item = classifyGalleryFile({ name: readSessionMediaDisplayName(file.name), path: `${path}/${folder}/${file.name}`,
            sizeBytes: file.size, modifiedMs: file.modified }, scope, store, messageLocalId);
        return item ? [item] : [];
    });
}

function projectTree(scope: WorkspaceScopeBase, store: Store, path: string, tree: WorkspaceTreeNode, truncated: boolean): StoreSnapshot {
    return {
        items: (tree.children ?? []).flatMap(node => node.type === 'directory' && isPathSegment(node.name)
            ? filesInFolder(scope, store, path, node.name, node.children ?? []) : []),
        truncated,
    };
}

function useStore(
    scope: WorkspaceScopeBase | null,
    store: Store,
    sessionId: string,
    lifetime: ServerAccountScopeLifetime | null,
    enabled: boolean,
    revision: number,
    uploadRoot?: string | null,
) {
    const cache = lifetime?.isCurrent() && scope && areServerProfileIdentifiersEquivalent(scope.serverId, lifetime.scope.serverId)
        ? readListingCache(lifetime) : null;
    const scopeKey = scope && tryBuildWorkspaceCacheKey(scope);
    const path = sessionId && uploadRoot !== null
        ? buildSessionMediaSessionDirectory(buildSessionMediaCategoryDirectory(store === 'captures' ? 'artifacts' : store, uploadRoot), sessionId)
        : null;
    const key = scopeKey && path ? JSON.stringify([scopeKey, path, store]) : null;
    const target = React.useMemo(() => scope ? workspaceFileSystemTargetFromScope(scope) : null,
        [scope?.serverId, scope?.machineId, scope?.rootPath, scope?.workspace]);
    const [view, setView] = React.useState<View | null>(null);
    const active = cache && view?.cache === cache && view.key === key ? view : null;
    const snapshot = active?.snapshot ?? (cache && key ? cache.get(key) : undefined);
    const busyRecovery = React.useRef<AbortSignal | null>(null);
    React.useEffect(() => {
        if (!enabled || !cache || !key || !path || !target || !scope || !lifetime) return;
        const controller = new AbortController();
        const signal = controller.signal;
        const retirement = lifetime.onRetire(() => controller.abort());
        const last = cache.get(key);
        setView({ cache, key, signal, snapshot: last, loading: true });
        void workspaceGetDirectoryTree(target, path, 2, { signal: controller.signal, accountId: lifetime.scope.accountId }).then(result => {
            if (controller.signal.aborted) return;
            if (result.success || result.errorCode === 'ENOENT') {
                const next = result.success ? projectTree(scope, store, path, result.tree, result.truncated === true)
                    : { items: [], truncated: false };
                cache.set(key, next);
                setView({ cache, key, signal, snapshot: next, loading: false });
            } else {
                setView({ cache, key, signal, snapshot: last, failure: result, loading: false });
            }
        });
        return () => { controller.abort(); retirement.dispose(); };
    }, [enabled, cache, key, target, path, store, revision, lifetime]);

    const recovery = active?.recovery;
    const runRecovery = async (folder?: PendingFolder) => {
        const signal = active?.signal;
        if (!enabled || !active || !snapshot || !signal || signal.aborted || !target || !scope || !path || busyRecovery.current === signal) return;
        busyRecovery.current = signal;
        const result = await workspaceListDirectory(target, folder ? folder.path : path, { signal, accountId: lifetime?.scope.accountId });
        if (busyRecovery.current === signal) busyRecovery.current = null;
        if (signal.aborted) return;
        const update = (apply: (current: View) => View) =>
            setView(current => current?.signal === signal && !signal.aborted ? apply(current) : current);
        if (!result.success && result.errorCode !== 'ENOENT') {
            // Discovery failures leave Load more available. Child failures leave that child pending.
            update(current => current.recovery
                ? { ...current, recovery: { ...current.recovery, failure: result } }
                : { ...current, failure: result });
            return;
        }
        if (!folder && !result.success) {
            const empty = { items: EMPTY_ITEMS, truncated: false };
            cache?.set(active.key, empty);
            update(current => ({ ...current, snapshot: empty, failure: undefined }));
            return;
        }
        const entries = result.success ? result.entries : [];
        const truncated = result.success && result.truncated === true;
        if (!folder) {
            const pending = entries.filter(entry => entry.type === 'directory' && isPathSegment(entry.name)).map(entry => ({
                id: JSON.stringify([store, path, entry.name]), path: `${path}/${entry.name}`, name: entry.name, modifiedMs: entry.modified, store,
            }));
            update(current => ({ ...current, recovery: { pending, loaded: new Map(), truncated }, failure: undefined }));
            return;
        }
        const items = filesInFolder(scope, store, path, folder.name, entries);
        update(current => {
            const recovery = current.recovery;
            if (!recovery) return current;
            const loaded = new Map(recovery.loaded);
            if (truncated) {
                // A one-level result can itself hit its cap. Keep every known file from that folder.
                const known = new Map(snapshot.items.filter(item => item.path.startsWith(`${folder.path}/`)).map(item => [item.id, item]));
                for (const item of items) known.set(item.id, item);
                loaded.set(folder.path, [...known.values()]);
            } else loaded.set(folder.path, items);
            return { ...current, failure: undefined, recovery: {
                pending: recovery.pending.filter(candidate => candidate.id !== folder.id), loaded,
                truncated: recovery.truncated || truncated,
            } };
        });
    };

    const items = React.useMemo(() => {
        if (!snapshot || !recovery?.loaded.size) return snapshot?.items ?? EMPTY_ITEMS;
        const retained = snapshot.items.filter(item => !recovery.loaded.has(item.path.slice(0, item.path.lastIndexOf('/'))));
        return retained.concat(...recovery.loaded.values());
    }, [snapshot, recovery?.loaded]);
    const pending = recovery?.pending ?? EMPTY_FOLDERS;
    return {
        items, pending,
        incomplete: recovery ? recovery.truncated || pending.length > 0 : snapshot?.truncated === true,
        hasSnapshot: snapshot !== undefined,
        loading: Boolean(enabled && cache && key && (!active || active.loading)),
        failure: active?.failure ?? recovery?.failure,
        loadMore: enabled && active && !active.loading && snapshot?.truncated && !recovery ? () => runRecovery() : null,
        loadFolder: (id: string) => {
            const folder = pending.find(candidate => candidate.id === id);
            return folder ? runRecovery(folder) : undefined;
        },
    };
}

const EMPTY_ITEMS: readonly GalleryMediaItem[] = [];
const EMPTY_FOLDERS: readonly PendingFolder[] = [];

export function useSessionMediaModel(input: Readonly<{
    /** Exact session workspace and the optional daemon root from resolveStoredImageReadScope. */
    scope: WorkspaceScopeBase | null;
    captureScope: WorkspaceScopeBase | null;
    sessionId: string;
    enabled: boolean;
    online: boolean;
    lifetime: ServerAccountScopeLifetime | null;
}>) {
    const { scope, captureScope, enabled, online, lifetime } = input;
    const sessionId = normalizeSessionMediaPathId(input.sessionId) ?? '';
    const active = Boolean(enabled && online && sessionId);
    const owner = lifetime && readServerAccountScopeOwnerLifetime(lifetime);
    const [revision, refresh] = React.useReducer(value => value + 1, 0);
    React.useEffect(() => {
        if (!active || !owner || !scope || !areServerProfileIdentifiersEquivalent(scope.serverId, owner.scope.serverId)) return;
        // The existing transcript publisher supplies a delta. Ordinary text changes require no listing.
        return subscribeSessionMessageChanges(sessionId, event => {
            if (event.kind === 'updated' && event.changes.some(({ previous, next }) =>
                next.meta !== previous?.meta && (readTranscriptAttachmentsMeta(next.meta)
                    || readTranscriptSessionMediaMeta(next.meta)?.inlineMedia.length))) refresh();
        });
    }, [active, owner, sessionId, scope?.serverId]);
    const uploadConfig = useAttachmentsUploadConfig(lifetime?.scope ?? null);
    const uploadRoot = uploadConfig.uploadLocation === 'workspace'
        ? normalizeAttachmentRelativePathV1(uploadConfig.workspaceRelativeDir)
        : SESSION_MEDIA_WORKSPACE_UPLOAD_ROOT;
    const messages = useStore(scope, 'messages', sessionId, lifetime, active, revision, uploadRoot);
    const generated = useStore(scope, 'generated', sessionId, lifetime, active, revision);
    const artifacts = useStore(scope, 'artifacts', sessionId, lifetime, active, revision);
    const captures = useStore(captureScope, 'captures', sessionId, lifetime, active, revision);
    const issued = React.useMemo(() => {
        if (!enabled || !scope || !sessionId || !lifetime?.isCurrent()
            || !areServerProfileIdentifiersEquivalent(scope.serverId, lifetime.scope.serverId)
            || !areServerAccountScopesEqual(getActiveServerAccountScope(), lifetime.scope)) return EMPTY_ITEMS;
        const attachments = new Map<string, GalleryMediaItem>();
        const address = { serverId: resolveServerProfileScopeIdForIdentifier(scope.serverId), sessionId };
        for (const message of readStoredSessionMessagesForAddress(storage.getState(), address)) {
            for (const attachment of readTranscriptAttachmentsMeta(message.meta)?.attachments ?? []) {
                const handle = attachment.attachmentHandle;
                if (!handle || handle.sessionId !== sessionId) continue;
                const workspacePath = resolvePathRelativeToRoot({ path: attachment.path, root: scope.rootPath, preservePathSpelling: true })
                    ?? normalizeAttachmentRelativePathV1(attachment.path);
                const item = classifyGalleryFile({ name: attachment.name, path: workspacePath ?? handle.id,
                    modifiedMs: message.createdAt, sizeBytes: attachment.sizeBytes }, scope, 'messages', message.localId ?? undefined);
                if (item) attachments.set(handle.id, {
                    ...item, id: workspacePath ? item.id : JSON.stringify(['attachment', handle.id]), attachment: { handle, lifetime },
                });
            }
        }
        return [...attachments.values()];
        // The transcript's attachment delta advances revision. Unrelated message edits don't rebuild the gallery.
    }, [enabled, scope, sessionId, lifetime, revision]);
    const gallery = React.useMemo(() => {
        const listed = new Set(messages.items.map(item => item.id));
        return groupGalleryMedia([...messages.items, ...issued.filter(item => !listed.has(item.id)),
            ...generated.items, ...artifacts.items, ...captures.items]);
    }, [messages.items, issued, generated.items, artifacts.items, captures.items]);
    const stores = { messages, generated, artifacts, captures };
    const results = Object.values(stores);
    const pendingFolders = React.useMemo(() => [...messages.pending, ...generated.pending, ...artifacts.pending, ...captures.pending]
        .sort((a, b) => (b.modifiedMs ?? -Infinity) - (a.modifiedMs ?? -Infinity) || a.name.localeCompare(b.name)),
    [messages.pending, generated.pending, artifacts.pending, captures.pending]);
    const expand = results.flatMap(result => result.loadMore ? [result.loadMore] : []);
    return {
        ...gallery, pendingFolders, refresh,
        incomplete: results.some(result => result.incomplete),
        loading: results.some(result => result.loading),
        stale: !online && results.some(result => result.hasSnapshot),
        failures: (Object.keys(stores) as Store[]).flatMap(store => {
            const failure = stores[store].failure;
            return failure ? [{ store, ...failure }] : [];
        }),
        captureScopeAvailable: captureScope !== null,
        loadMore: active && expand.length ? async () => { await Promise.all(expand.map(load => load())); } : null,
        loadFolder: (folderId: string) => {
            const folder = pendingFolders.find(candidate => candidate.id === folderId);
            return folder ? stores[folder.store].loadFolder(folderId) : undefined;
        },
    };
}
