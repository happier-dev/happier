import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { RegistryAssetPackPayloadV1 } from '@happier-dev/protocol/registries';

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

import { useInstalledScope, type InstalledScopeAdmission, type StoreScopeFailure } from './storeAccountAdmission';
import type { InstalledFamilyResult, StoreDemand, StoreInstalledInput } from './storeKinds';
import {
    parseInstalledAssetPackArtifact,
    projectInstalledAssetPackHeader,
    readInstalledAssetPacksFromArtifacts,
    type InstalledAssetPackEntry,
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

function selectAssetPackArtifacts(artifacts: Readonly<Record<string, DecryptedArtifact>>, packId?: string): readonly DecryptedArtifact[] {
    if (packId !== undefined) {
        const artifact = Object.hasOwn(artifacts, packId) ? artifacts[packId] : undefined;
        return artifact?.rawHeader?.kind === ASSET_PACK_ARTIFACT_KIND_V1 ? [artifact] : EMPTY_ARTIFACTS;
    }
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

/** Discover installed packs through the selected Account inventory without asking for their members. */
export async function readInstalledAssetPackHeaders(lifetime: ServerAccountScopeLifetime, signal?: AbortSignal) {
    if (signal?.aborted || !lifetime.isCurrent()) return [];
    if (sync?.getCredentials() && !isArtifactInventoryReady(getStorage().getState(), ASSET_PACK_ARTIFACT_KINDS)) {
        await waitForAssetPackInventory(lifetime, signal);
    }
    if (signal?.aborted || !lifetime.isCurrent()) return [];
    return selectAssetPackArtifacts(getStorage().getState().artifacts).map(projectInstalledAssetPackHeader);
}

/** Read only bodies the inventory already holds; collection choices must not acquire members. */
export function readLoadedInstalledAssetPacks(lifetime: ServerAccountScopeLifetime): readonly InstalledAssetPackEntry[] {
    return lifetime.isCurrent() ? readInstalledAssetPacksFromArtifacts(getStorage().getState().artifacts) : EMPTY_PACKS;
}

/** The shortcode search presents held packs while the selected inventory and missing bodies load. */
export async function readInstalledAssetPacks(
    signal?: AbortSignal,
    onLoading?: (held: readonly InstalledAssetPackEntry[]) => void,
    packId?: string,
    lifetime = captureActiveServerAccountScopeLifetime(),
): Promise<readonly InstalledAssetPackEntry[]> {
    if (!lifetime?.isCurrent() || signal?.aborted) return EMPTY_PACKS;
    const state = getStorage().getState();
    const read = (artifacts: Readonly<Record<string, DecryptedArtifact>>) => {
        if (packId === undefined) return readInstalledAssetPacksFromArtifacts(artifacts);
        const [artifact] = selectAssetPackArtifacts(artifacts, packId);
        const entry = artifact && parseInstalledAssetPackArtifact(artifact);
        return entry ? [entry] : EMPTY_PACKS;
    };
    const held = read(state.artifacts);
    if (!sync?.getCredentials()) return held;
    const ready = isArtifactInventoryReady(state, ASSET_PACK_ARTIFACT_KINDS);
    let missing = missingAssetPackBodies(selectAssetPackArtifacts(state.artifacts, packId));
    if (ready && missing.length === 0) return held;

    onLoading?.(held);
    if (!ready) {
        await waitForAssetPackInventory(lifetime, signal);
        if (signal?.aborted || !lifetime.isCurrent()) return EMPTY_PACKS;
        missing = missingAssetPackBodies(selectAssetPackArtifacts(getStorage().getState().artifacts, packId));
    }
    await sync.hydrateArtifactBodies(missing, lifetime, signal).catch(() => {
        // A failed pack read leaves the bundled and already-held choices available.
    });
    return signal?.aborted || !lifetime.isCurrent() ? EMPTY_PACKS : read(getStorage().getState().artifacts);
}

/** The selected Account's installed asset rows while `enabled` is presented. */
function usePresentedInstalledAssetRows(enabled: boolean, includePackBodies: boolean) {
    const scope = useAccountSettingsScope();
    const input = React.useMemo<StoreInstalledInput>(() => ({ scope, machine: null, projectKey: null }), [scope]);
    const admitted = useInstalledScope(input);
    const presented = useLayoutPresentationActive() && enabled;
    const demand = React.useMemo<StoreDemand>(() => ({ presented }), [presented]);
    return { installed: useInstalledAssets(input, demand, admitted, includePackBodies), bodyScope: presented ? admitted.scope : null };
}

/**
 * The published packs the Account itself installed, read from headers: a Store listing never asks for pack bodies.
 * A copy someone shared with the Account, even with Admin access, stays in its inventory but is not one it installed
 * or can remove: only an Artifact's owner can delete it.
 */
export function useInstalledAssetCopies(presented: boolean): readonly InstalledAssetRow[] {
    const { installed } = usePresentedInstalledAssetRows(presented, false);
    return React.useMemo(() => installed.rows.filter(row => row.publication !== null
        && readArtifactAccessCapabilities(row.artifact.access).isOwner), [installed.rows]);
}

type InstalledAssetCopyMatch = Readonly<{ copy: InstalledAssetRow | null; exact: boolean }>;

/** An exact install requires a known version. Keep another held copy for the installed line and sticker callout. */
export function matchInstalledAssetCopy(
    copies: readonly InstalledAssetRow[],
    publishedPackId: string | null,
    version?: string,
): InstalledAssetCopyMatch {
    let copy: InstalledAssetRow | null = null;
    for (const row of copies) {
        if (row.publication?.packId !== publishedPackId) continue;
        if (version !== undefined && row.publication.version === version) return { copy: row, exact: true };
        copy ??= row;
    }
    return { copy, exact: false };
}

export function useInstalledAssetCopy(publishedPackId: string | null, version?: string): InstalledAssetCopyMatch {
    const copies = useInstalledAssetCopies(publishedPackId !== null);
    return React.useMemo(() => matchInstalledAssetCopy(copies, publishedPackId, version), [copies, publishedPackId, version]);
}

/**
 * Consumes the canonical Account Store installed asset packs for expression surfaces,
 * loading missing `asset_pack.v1` bodies on demand only while `enabled` is true.
 */
export function useInstalledAssetPacks(enabled: boolean): readonly InstalledAssetPackEntry[] {
    const { installed, bodyScope } = usePresentedInstalledAssetRows(enabled, true);
    const bodyDemand = React.useRef<{
        lifetime: ServerAccountScopeLifetime;
        signal: AbortSignal;
        requested: Map<string, number | undefined>;
    } | null>(null);

    React.useEffect(() => {
        if (!bodyScope) return;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime || !areAccountSettingsScopesEqual(bodyScope, lifetime.scope)) return;
        const controller = new AbortController();
        bodyDemand.current = { lifetime, signal: controller.signal, requested: new Map() };
        return () => {
            bodyDemand.current = null;
            controller.abort();
        };
    }, [bodyScope]);

    React.useEffect(() => {
        const active = bodyDemand.current;
        if (!active || installed.rows.length === 0) return;
        const missing = missingAssetPackBodies(installed.rows.map(row => row.artifact), active.requested);
        if (missing.length > 0) void sync.hydrateArtifactBodies(missing, active.lifetime, active.signal).catch(() => {});
    }, [bodyScope, installed.rows]);

    return React.useMemo<readonly InstalledAssetPackEntry[]>(() => {
        if (installed.rows.length === 0) return EMPTY_PACKS;
        const packs: InstalledAssetPackEntry[] = [];
        for (const row of installed.rows) {
            if (row.pack) packs.push({ packId: row.packId, title: row.title, pack: row.pack,
                ...(row.publishedPackId ? { publishedPackId: row.publishedPackId } : {}) });
        }
        return packs.length > 0 ? packs : EMPTY_PACKS;
    }, [installed.rows]);
}
