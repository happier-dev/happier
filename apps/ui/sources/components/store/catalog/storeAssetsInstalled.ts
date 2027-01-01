import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { RegistryAssetPackPayloadV1, RegistryCopyLineageV1 } from '@happier-dev/protocol/registries';

import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import { isArtifactInventoryLoaded, isArtifactInventoryReady } from '@/sync/domains/artifacts/artifactInventory';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { serverAccountScopedResourceKey, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import { getStorage, useStorage } from '@/sync/domains/state/storageStore';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { sync } from '@/sync/sync';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

import { useInstalledScope, type InstalledScopeAdmission, type StoreScopeFailure } from './storeAccountAdmission';
import type { InstalledFamilyResult, StoreDemand, StoreInstalledInput } from './storeKinds';
import {
    parseInstalledAssetPackArtifact,
    projectInstalledAssetPackHeader,
    readInstalledAssetPacksFromArtifacts,
    type InstalledAssetPackEntry,
    type InstalledAssetPackArtifactLike,
} from './resolveAssetPackPickerData';

export const ASSET_PACK_ARTIFACT_KINDS: readonly string[] = Object.freeze([ASSET_PACK_ARTIFACT_KIND_V1]);
const NO_ARTIFACT_KINDS: readonly string[] = Object.freeze([]);
const EMPTY_ROWS: readonly InstalledAssetRow[] = Object.freeze([]);
const EMPTY_ARTIFACTS: readonly DecryptedArtifact[] = Object.freeze([]);
const EMPTY_PACKS: readonly InstalledAssetPackEntry[] = Object.freeze([]);
const NO_STATUS = Object.freeze({ loaded: false, complete: false });

const inventoryStatusScope = {
    settingsScope: true,
    artifactsLoaded: true,
    artifactInventoryKindsLoaded: true,
    artifactInventoryKindsPartial: true,
} satisfies StorageSubscriptionScope;
const inventoryScope = { settingsScope: true, artifacts: true } satisfies StorageSubscriptionScope;
const noSubscription = {} satisfies StorageSubscriptionScope;

export type InstalledAssetRow = Readonly<{
    kind: 'asset';
    key: string;
    scope: ServerAccountScope;
    packId: string;
    title: string;
    artifact: DecryptedArtifact;
    pack: RegistryAssetPackPayloadV1 | null;
    publishedPackId?: string;
    itemType: RegistryAssetPackPayloadV1['itemType'] | null;
    /** Header facts, present on a cold open before any body is read: the Store copy's lineage, or a pack made here. */
    publication: ReturnType<typeof projectInstalledAssetPackHeader>['publication'];
    madeHere: boolean;
}>;

type AssetInventoryState = Readonly<{ loaded: boolean; failed: boolean; retry(): void }>;
export type InstalledAssetsResult = InstalledFamilyResult<InstalledAssetRow, StoreScopeFailure | AssetInventoryState, () => void>
    & Readonly<{ appliesToScope: boolean }>;

function selectAssetPackArtifacts(artifacts: Readonly<Record<string, DecryptedArtifact>>): readonly DecryptedArtifact[] {
    const rows: DecryptedArtifact[] = [];
    for (const artifact of Object.values(artifacts)) {
        if (artifact.rawHeader?.kind === ASSET_PACK_ARTIFACT_KIND_V1) rows.push(artifact);
    }
    return rows;
}

export function projectInstalledAssetRows(
    artifacts: readonly DecryptedArtifact[],
    scope: ServerAccountScope,
    includePackBodies = true,
): readonly InstalledAssetRow[] {
    return artifacts.map((artifact) => {
        const header = projectInstalledAssetPackHeader(artifact);
        const parsed = includePackBodies ? parseInstalledAssetPackArtifact(artifact) : null;
        return {
            kind: 'asset',
            key: serverAccountScopedResourceKey(scope, 'asset', artifact.id),
            scope,
            packId: artifact.id,
            title: header.title,
            artifact,
            pack: parsed?.pack ?? null,
            itemType: parsed?.pack.itemType ?? header.itemType,
            ...(parsed?.publishedPackId ? { publishedPackId: parsed.publishedPackId } : {}),
            publication: header.publication,
            madeHere: header.madeHere,
        };
    });
}

function useAssetPackArtifactInventory(enabled: boolean) {
    const artifacts = useStorage(
        useShallow((state) => (enabled ? selectAssetPackArtifacts(state.artifacts) : EMPTY_ARTIFACTS)),
        enabled ? inventoryScope : noSubscription,
    );
    const status = useStorage(
        useShallow((state) => (enabled ? {
            loaded: isArtifactInventoryReady(state, ASSET_PACK_ARTIFACT_KINDS),
            complete: isArtifactInventoryLoaded(state, ASSET_PACK_ARTIFACT_KINDS),
        } : NO_STATUS)),
        enabled ? inventoryStatusScope : noSubscription,
    );
    const read = useArtifactInventoryRead(enabled && !status.loaded, enabled ? ASSET_PACK_ARTIFACT_KINDS : NO_ARTIFACT_KINDS);
    return {
        artifacts,
        loaded: status.loaded,
        failed: read.failed || (status.loaded && !status.complete),
        retry: read.retry,
    };
}

/** Installed Store asset packs come from the Account's `asset_pack.v1` Artifacts. */
export function useInstalledAssets(
    input: StoreInstalledInput,
    demand: StoreDemand,
    admitted: InstalledScopeAdmission,
    includePackBodies = true,
): InstalledAssetsResult {
    const currentScope = useAccountSettingsScope();
    const matchesScope = admitted.scope !== null && areAccountSettingsScopesEqual(admitted.scope, currentScope);
    const appliesToScope = !input.machine && !input.projectKey;
    const presented = demand.presented && appliesToScope && matchesScope;
    const native = useAssetPackArtifactInventory(presented);
    const rows = React.useMemo(
        () => (presented && admitted.scope ? projectInstalledAssetRows(native.artifacts, admitted.scope, includePackBodies) : EMPTY_ROWS),
        [presented, admitted.scope, native.artifacts, includePackBodies],
    );
    return React.useMemo(() => {
        if (!appliesToScope) return { appliesToScope, rows: EMPTY_ROWS, coverage: 'available' as const };
        if (!admitted.scope) return { appliesToScope, rows: EMPTY_ROWS, coverage: admitted.coverage };
        if (!matchesScope) return { appliesToScope, rows: EMPTY_ROWS, coverage: { unavailable: 'scope-retired' as const } };
        return {
            appliesToScope,
            rows,
            coverage: native.failed ? { partial: native } : native.loaded ? 'available' as const : 'loading' as const,
            ...(presented && native.failed ? { continuation: native.retry } : {}),
        };
    }, [admitted.scope, admitted.coverage, appliesToScope, matchesScope, rows, native.loaded, native.failed, native.retry, presented]);
}

function missingAssetPackBodies(
    artifacts: readonly DecryptedArtifact[],
    requested?: Map<string, number | undefined>,
): string[] {
    const ids: string[] = [];
    for (const artifact of artifacts) {
        if (artifact.isDecrypted === false || artifact.body !== undefined) continue;
        if (requested?.has(artifact.id) && requested.get(artifact.id) === artifact.bodyVersion) continue;
        requested?.set(artifact.id, artifact.bodyVersion);
        ids.push(artifact.id);
    }
    return ids;
}

/** Join the inventory owner's selected acquisition for the lifetime of a cold query. */
async function waitForAssetPackInventory(lifetime: ServerAccountScopeLifetime, signal?: AbortSignal): Promise<void> {
    let dispose: (() => void) | undefined;
    try {
        await new Promise<void>(resolve => {
            const finish = () => resolve();
            const retirement = lifetime.onRetire(finish);
            signal?.addEventListener('abort', finish, { once: true });
            const release = sync.observeArtifactInventory(lifetime.scope, ASSET_PACK_ARTIFACT_KINDS, { onSettled: finish });
            dispose = () => {
                signal?.removeEventListener('abort', finish);
                retirement.dispose();
                release();
            };
            if (signal?.aborted || !lifetime.isCurrent()) finish();
            else sync.requestArtifactInventoryRead(ASSET_PACK_ARTIFACT_KINDS);
        });
    } finally {
        dispose?.();
    }
}

/** The Account Artifact owner admits the exact Home/Account and opens only asset-pack headers. */
async function readInstalledAssetArtifactHeaders(account: LazyActionAccountContext, signal?: AbortSignal) {
    const page = await account.workflowArtifacts.list({ kinds: ASSET_PACK_ARTIFACT_KINDS, includeBody: false, signal });
    return page.items.map(item => ({
        id: item.artifactId,
        title: typeof item.header.title === 'string' ? item.header.title : '',
        rawHeader: item.header,
        body: undefined,
        owner: item.owner,
        access: item.access,
    } satisfies InstalledAssetPackArtifactLike));
}

/** The live foreground Account when `lifetime` names it: its inventory is already held, whoever captured the reader. */
function readForegroundLifetime(lifetime: ServerAccountScopeLifetime): ServerAccountScopeLifetime | null {
    const active = captureActiveServerAccountScopeLifetime();
    return active && areAccountSettingsScopesEqual(lifetime.scope, active.scope)
        && areAccountSettingsScopesEqual(active.scope, getStorage().getState().settingsScope) ? active : null;
}

async function readInstalledAssetPackArtifactHeaders(lifetime: ServerAccountScopeLifetime, signal?: AbortSignal) {
    if (signal?.aborted || !lifetime.isCurrent()) return [];
    const foreground = readForegroundLifetime(lifetime);
    if (foreground) {
        if (sync?.getCredentials() && !isArtifactInventoryReady(getStorage().getState(), ASSET_PACK_ARTIFACT_KINDS)) {
            await waitForAssetPackInventory(foreground, signal);
        }
        if (signal?.aborted || !lifetime.isCurrent()) return [];
        const state = getStorage().getState();
        if (foreground.isCurrent() && areAccountSettingsScopesEqual(foreground.scope, state.settingsScope)) {
            return selectAssetPackArtifacts(state.artifacts);
        }
    }
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(lifetime.scope.serverId, signal, undefined, lifetime.scope);
    try {
        const headers = await readInstalledAssetArtifactHeaders(account, signal);
        return signal?.aborted || !lifetime.isCurrent() ? [] : headers;
    } finally { account.dispose(); }
}

/** Discover this exact Account's installed packs without asking for their members. */
export async function readInstalledAssetPackHeaders(lifetime: ServerAccountScopeLifetime, signal?: AbortSignal) {
    return (await readInstalledAssetPackArtifactHeaders(lifetime, signal)).map(projectInstalledAssetPackHeader);
}

/** The foreground inventory is a held projection only of its own Account; another Home has no rows here. */
export function readLoadedInstalledAssetPacks(
    lifetime: ServerAccountScopeLifetime,
    publishedPackIds?: ReadonlySet<string>,
): readonly InstalledAssetPackEntry[] {
    const state = getStorage().getState();
    if (!lifetime.isCurrent() || !areAccountSettingsScopesEqual(lifetime.scope, state.settingsScope)) return EMPTY_PACKS;
    if (publishedPackIds === undefined) return readInstalledAssetPacksFromArtifacts(state.artifacts);
    if (publishedPackIds.size === 0) return EMPTY_PACKS;
    return selectAssetPackArtifacts(state.artifacts).flatMap(artifact => {
        const publication = projectInstalledAssetPackHeader(artifact).publication;
        if (!publication?.packId || !publishedPackIds.has(publication.packId)) return [];
        const entry = parseInstalledAssetPackArtifact(artifact);
        return entry ? [entry] : [];
    });
}

function selectsInstalledPack(packId: string, publishedPackId: string | null | undefined, ids?: ReadonlySet<string>) {
    return ids === undefined || ids.has(packId) || (publishedPackId != null && ids.has(publishedPackId));
}

type AssetPackItemType = RegistryAssetPackPayloadV1['itemType'];

export function matchesPackType(held: AssetPackItemType | null, requested?: AssetPackItemType): boolean {
    // Older packs can lack the header projection. Their body establishes the type.
    return requested === undefined || held === null || requested === held;
}

/** The shortcode search presents held packs while the selected inventory and missing bodies load. */
async function readForegroundInstalledAssetPacks(
    signal: AbortSignal | undefined,
    onLoading: ((held: readonly InstalledAssetPackEntry[]) => void) | undefined,
    packIds: ReadonlySet<string> | string | undefined,
    lifetime: ServerAccountScopeLifetime,
    itemType?: AssetPackItemType,
): Promise<readonly InstalledAssetPackEntry[]> {
    if (!lifetime?.isCurrent() || signal?.aborted) return EMPTY_PACKS;
    const state = getStorage().getState();
    const selected = (artifacts: Readonly<Record<string, DecryptedArtifact>>) => selectAssetPackArtifacts(artifacts).filter(artifact => {
        if (typeof packIds === 'string') return artifact.id === packIds;
        const header = projectInstalledAssetPackHeader(artifact);
        return matchesPackType(header.itemType, itemType) && selectsInstalledPack(header.packId, header.publication?.packId, packIds);
    });
    const read = (artifacts: Readonly<Record<string, DecryptedArtifact>>) => selected(artifacts).flatMap(artifact => {
        const parsed = parseInstalledAssetPackArtifact(artifact);
        return parsed && matchesPackType(parsed.pack.itemType, itemType) ? [parsed] : [];
    });
    const held = read(state.artifacts);
    if (!sync?.getCredentials()) return held;
    const ready = isArtifactInventoryReady(state, ASSET_PACK_ARTIFACT_KINDS);
    let missing = missingAssetPackBodies(selected(state.artifacts));
    if (ready && missing.length === 0) return held;

    onLoading?.(held);
    if (!ready) {
        await waitForAssetPackInventory(lifetime, signal);
        if (signal?.aborted || !lifetime.isCurrent()) return EMPTY_PACKS;
        missing = missingAssetPackBodies(selected(getStorage().getState().artifacts));
    }
    await sync.hydrateArtifactBodies(missing, lifetime, signal).catch(() => {
        // A failed pack read leaves the bundled and already-held choices available.
    });
    return signal?.aborted || !lifetime.isCurrent() ? EMPTY_PACKS : read(getStorage().getState().artifacts);
}

async function readInstalledAssetPackBodies(
    account: LazyActionAccountContext, lifetime: ServerAccountScopeLifetime, packIds: readonly string[],
    signal?: AbortSignal, itemType?: AssetPackItemType,
): Promise<readonly InstalledAssetPackEntry[]> {
    if (packIds.length === 0 || signal?.aborted || !lifetime.isCurrent()) return EMPTY_PACKS;
    const documents = await account.readArtifactContents(packIds, { signal });
    if (signal?.aborted || !lifetime.isCurrent()) return EMPTY_PACKS;
    const packs: InstalledAssetPackEntry[] = [];
    for (const document of documents) {
        if (document.status !== 'fulfilled' || !document.value) continue;
        const parsed = parseInstalledAssetPackArtifact(document.value.artifact);
        if (parsed && matchesPackType(parsed.pack.itemType, itemType)) packs.push(parsed);
    }
    return packs.length ? packs : EMPTY_PACKS;
}

/** Read the body of an exact installed pack already identified by its inventory header. */
export async function readInstalledAssetPackBody(lifetime: ServerAccountScopeLifetime, packId: string, signal?: AbortSignal) {
    if (signal?.aborted || !lifetime.isCurrent()) return undefined;
    const foreground = readForegroundLifetime(lifetime);
    if (foreground) {
        const [pack] = await readForegroundInstalledAssetPacks(signal, undefined, packId, foreground);
        return lifetime.isCurrent() ? pack : undefined;
    }
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(lifetime.scope.serverId, signal, undefined, lifetime.scope);
    try {
        const [pack] = await readInstalledAssetPackBodies(account, lifetime, [packId], signal);
        return pack;
    } finally { account.dispose(); }
}

/** Exact Account inventory membership selects bodies; remembered portable ids resolve through Store lineage. */
export async function readInstalledAssetPacks(
    signal?: AbortSignal,
    onLoading?: (held: readonly InstalledAssetPackEntry[]) => void,
    packId?: string | readonly string[],
    lifetime: ServerAccountScopeLifetime | null = captureActiveServerAccountScopeLifetime(),
    itemType?: AssetPackItemType,
): Promise<readonly InstalledAssetPackEntry[]> {
    if (!lifetime?.isCurrent() || signal?.aborted) return EMPTY_PACKS;
    const ids = packId === undefined ? undefined : new Set(typeof packId === 'string' ? [packId] : packId);
    if (ids?.size === 0) return EMPTY_PACKS;
    const foreground = readForegroundLifetime(lifetime);
    if (foreground) {
        return readForegroundInstalledAssetPacks(signal, onLoading, ids, foreground, itemType);
    }
    const held = readLoadedInstalledAssetPacks(lifetime).filter(entry =>
        matchesPackType(entry.pack.itemType, itemType) && selectsInstalledPack(entry.packId, entry.publishedPackId, ids));
    onLoading?.(held);
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(lifetime.scope.serverId, signal, undefined, lifetime.scope);
    try {
        const headers = await readInstalledAssetArtifactHeaders(account, signal);
        if (signal?.aborted || !lifetime.isCurrent()) return EMPTY_PACKS;
        const selected = headers.filter(artifact => {
            const header = projectInstalledAssetPackHeader(artifact);
            return matchesPackType(header.itemType, itemType) && selectsInstalledPack(header.packId, header.publication?.packId, ids);
        });
        return await readInstalledAssetPackBodies(account, lifetime, selected.map(header => header.id), signal, itemType);
    } finally { account.dispose(); }
}

/** The selected Account's installed asset rows while `enabled` is presented. */
function usePresentedInstalledAssetRows(enabled: boolean, includePackBodies: boolean, suppliedScope?: ServerAccountScope | null) {
    const activeScope = useAccountSettingsScope();
    const scope = suppliedScope === undefined ? activeScope : suppliedScope;
    const input = React.useMemo<StoreInstalledInput>(() => ({ scope, machine: null, projectKey: null }), [scope]);
    const admitted = useInstalledScope(input);
    const presented = useLayoutPresentationActive() && enabled;
    const demand = React.useMemo<StoreDemand>(() => ({ presented }), [presented]);
    return { installed: useInstalledAssets(input, demand, admitted, includePackBodies), presented, bodyScope: presented ? admitted.scope : null };
}

/**
 * The published packs the Account itself installed, read from headers: a Store listing never asks for pack bodies.
 * A copy someone shared with the Account, even with Admin access, stays in its inventory but is not one it installed
 * or can remove: only an Artifact's owner can delete it.
 */
export function useInstalledAssetCopies(enabled: boolean, scope?: ServerAccountScope | null) {
    const { installed, presented } = usePresentedInstalledAssetRows(enabled, false, scope);
    const copies = React.useMemo(() => installed.rows.filter(row => row.publication !== null
        && readArtifactAccessCapabilities(row.artifact).isOwner), [installed.rows]);
    return { copies, resolving: presented && installed.coverage === 'loading', retry: installed.continuation ?? null };
}

export type InstalledAssetCopySummary = Pick<InstalledAssetRow, 'publication' | 'itemType' | 'title'>;
type InstalledAssetSource = Pick<RegistryCopyLineageV1['source'], 'sourceId' | 'itemId'>;
type InstalledAssetCopyMatch<Copy = InstalledAssetRow> = Readonly<{ copy: Copy | null; exact: boolean }>;

/** An exact install requires a known version. Keep another held copy for the installed line and sticker callout. */
export function matchInstalledAssetCopy<Copy extends InstalledAssetCopySummary>(
    copies: readonly Copy[],
    source: InstalledAssetSource | null,
    version?: string,
): InstalledAssetCopyMatch<Copy> {
    if (!source) return { copy: null, exact: false };
    let copy: Copy | null = null;
    for (const row of copies) {
        const publication = row.publication;
        if (!publication || publication.sourceId !== source.sourceId || publication.itemId !== source.itemId) continue;
        if (version !== undefined && publication.version === version) return { copy: row, exact: true };
        copy ??= row;
    }
    return { copy, exact: false };
}

export function useInstalledAssetCopy(source: InstalledAssetSource | null, version?: string, scope?: ServerAccountScope | null) {
    const { copies, resolving, retry } = useInstalledAssetCopies(source !== null, scope);
    const sourceId = source?.sourceId;
    const itemId = source?.itemId;
    return React.useMemo(() => ({
        ...matchInstalledAssetCopy(copies, sourceId && itemId ? { sourceId, itemId } : null, version),
        resolving,
        retry,
    }), [copies, sourceId, itemId, version, resolving, retry]);
}

/** A hosted callout reads the viewer's installed copy even while another Home has the foreground inventory. */
export async function readInstalledAssetCopy(
    lifetime: ServerAccountScopeLifetime,
    source: InstalledAssetSource | null,
    version?: string,
    signal?: AbortSignal,
): Promise<InstalledAssetCopySummary | null> {
    if (source === null) return null;
    const artifacts = await readInstalledAssetPackArtifactHeaders(lifetime, signal);
    const copies = artifacts.filter(artifact => readArtifactAccessCapabilities(artifact).isOwner).map(projectInstalledAssetPackHeader);
    return matchInstalledAssetCopy(copies, source, version).copy;
}

/** Expression surfaces use one bound Account and open only demanded installed pack bodies. */
export function useInstalledAssetPacks(
    enabled: boolean,
    suppliedLifetime?: ServerAccountScopeLifetime | null,
    packIds?: readonly string[],
    itemType?: AssetPackItemType,
): readonly InstalledAssetPackEntry[] {
    const hasDemand = packIds === undefined || packIds.length > 0;
    const activeLifetime = useActiveServerAccountScopeLifetime(enabled && hasDemand);
    const lifetime = suppliedLifetime === undefined ? activeLifetime : suppliedLifetime;
    const foreground = Boolean(lifetime?.isCurrent() && activeLifetime?.isCurrent()
        && areAccountSettingsScopesEqual(lifetime.scope, activeLifetime.scope));
    const { installed, bodyScope } = usePresentedInstalledAssetRows(enabled && hasDemand && foreground, false);
    const selection = JSON.stringify([packIds ?? null, itemType ?? null]);
    const selectedIds = React.useMemo(() => packIds === undefined ? undefined : new Set(packIds), [selection]);
    const rows = React.useMemo(() => selectedIds === undefined && itemType === undefined ? installed.rows : installed.rows.filter(row =>
        matchesPackType(row.itemType, itemType) && selectsInstalledPack(row.packId, row.publication?.packId, selectedIds)),
    [installed.rows, itemType, selectedIds]);
    const bodyDemand = React.useRef<{
        lifetime: ServerAccountScopeLifetime;
        signal: AbortSignal;
        requested: Map<string, number | undefined>;
    } | null>(null);
    React.useEffect(() => {
        if (!bodyScope || !activeLifetime) return;
        const controller = new AbortController();
        bodyDemand.current = { lifetime: activeLifetime, signal: controller.signal, requested: new Map() };
        return () => { bodyDemand.current = null; controller.abort(); };
    }, [bodyScope, activeLifetime, selection]);
    React.useEffect(() => {
        const active = bodyDemand.current;
        if (!active || rows.length === 0) return;
        const missing = missingAssetPackBodies(rows.map(row => row.artifact), active.requested);
        if (missing.length > 0) void sync.hydrateArtifactBodies(missing, active.lifetime, active.signal).catch(() => {});
    }, [bodyScope, rows, activeLifetime, selection]);
    const foregroundPacks = React.useMemo<readonly InstalledAssetPackEntry[]>(() => {
        const packs: InstalledAssetPackEntry[] = [];
        for (const row of rows) {
            const entry = parseInstalledAssetPackArtifact(row.artifact);
            if (entry && matchesPackType(entry.pack.itemType, itemType)) packs.push(entry);
        }
        return packs.length ? packs : EMPTY_PACKS;
    }, [itemType, rows]);
    const presented = useLayoutPresentationActive() && enabled && hasDemand;
    const selectedIdsRef = React.useRef(packIds);
    selectedIdsRef.current = packIds;
    const [state, setState] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime | null | undefined;
        selection: string;
        packs: readonly InstalledAssetPackEntry[];
    }>>({ lifetime: null, selection, packs: EMPTY_PACKS });
    React.useEffect(() => {
        if (foreground || !presented || !lifetime?.isCurrent()) return;
        let controller: AbortController | undefined;
        const load = () => {
            controller?.abort();
            controller = new AbortController();
            const signal = controller.signal;
            void readInstalledAssetPacks(signal, undefined, selectedIdsRef.current, lifetime, itemType).then(packs => {
                if (signal.aborted || !lifetime.isCurrent()) return;
                setState(previous => {
                    const retained = retainDeep(previous.lifetime === lifetime && previous.selection === selection ? previous.packs : undefined, packs);
                    return previous.lifetime === lifetime && previous.selection === selection && previous.packs === retained
                        ? previous : { lifetime, selection, packs: retained };
                });
            }).catch(() => {
                // A failed read leaves the existing projection and bundled choices available.
            });
        };
        const retirement = lifetime.onRetire(() => {
            controller?.abort();
            setState({ lifetime, selection, packs: EMPTY_PACKS });
        });
        const unsubscribe = subscribeHomeAccountChange(() => {
            if (lifetime.isCurrent()) load();
        }, { serverIds: [lifetime.scope.serverId], artifactKinds: ASSET_PACK_ARTIFACT_KINDS,
            includeCatchUpPending: 'recovery', reconnect: 'refresh' });
        load();
        return () => { controller?.abort(); retirement.dispose(); unsubscribe(); };
    }, [foreground, itemType, lifetime, presented, selection]);
    if (!enabled || !lifetime?.isCurrent()) return EMPTY_PACKS;
    return foreground ? foregroundPacks
        : state.lifetime === lifetime && state.selection === selection ? state.packs : EMPTY_PACKS;
}
