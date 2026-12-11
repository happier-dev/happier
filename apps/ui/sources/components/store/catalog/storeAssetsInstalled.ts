import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { RegistryAssetPackPayloadV1 } from '@happier-dev/protocol/registries';

import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import { isArtifactInventoryLoaded, isArtifactInventoryReady } from '@/sync/domains/artifacts/artifactInventory';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import { getStorage, useStorage } from '@/sync/domains/state/storageStore';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';

import { useInstalledScope, type InstalledScopeAdmission, type StoreScopeFailure } from './storeAccountAdmission';
import type { InstalledFamilyResult, StoreDemand, StoreInstalledInput } from './storeKinds';
import {
    parseInstalledAssetPackArtifact,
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
): readonly InstalledAssetRow[] {
    return artifacts.map((artifact) => {
        const parsed = parseInstalledAssetPackArtifact(artifact);
        const headerTitle = typeof artifact.rawHeader?.title === 'string' ? artifact.rawHeader.title.trim() : '';
        const title = parsed?.title ?? (artifact.title?.trim() || headerTitle || artifact.id);
        return {
            kind: 'asset',
            key: serverAccountScopedResourceKey(scope, 'asset', artifact.id),
            scope,
            packId: artifact.id,
            title,
            artifact,
            pack: parsed?.pack ?? null,
            ...(parsed?.publishedPackId ? { publishedPackId: parsed.publishedPackId } : {}),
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
): InstalledAssetsResult {
    const currentScope = useAccountSettingsScope();
    const matchesScope = admitted.scope !== null && areAccountSettingsScopesEqual(admitted.scope, currentScope);
    const appliesToScope = !input.machine && !input.projectKey;
    const presented = demand.presented && appliesToScope && matchesScope;
    const native = useAssetPackArtifactInventory(presented);
    const rows = React.useMemo(
        () => (presented && admitted.scope ? projectInstalledAssetRows(native.artifacts, admitted.scope) : EMPTY_ROWS),
        [presented, admitted.scope, native.artifacts],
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

/** Synchronous snapshot of already-loaded installed asset packs for zero-latency `:shortcode:` search. */
export function readInstalledAssetPacksSnapshot(): readonly InstalledAssetPackEntry[] {
    return readInstalledAssetPacksFromArtifacts(getStorage().getState().artifacts);
}

/**
 * Consumes the canonical Account Store installed asset packs for expression surfaces,
 * loading missing `asset_pack.v1` bodies on demand only while `enabled` is true.
 */
export function useInstalledAssetPacks(enabled: boolean): readonly InstalledAssetPackEntry[] {
    const scope = useAccountSettingsScope();
    const input = React.useMemo<StoreInstalledInput>(() => ({ scope, machine: null, projectKey: null }), [scope]);
    const admitted = useInstalledScope(input);
    const demand = React.useMemo<StoreDemand>(() => ({ presented: enabled }), [enabled]);
    const installed = useInstalledAssets(input, demand, admitted);
    const [requestedBodies] = React.useState<{ current: Map<string, number | undefined> }>(() => ({ current: new Map() }));

    React.useEffect(() => {
        if (!enabled) return;
        const missing = installed.rows.filter(
            (row) => row.pack === null && row.artifact.isDecrypted !== false && row.artifact.body === undefined
                && (!requestedBodies.current.has(row.packId) || requestedBodies.current.get(row.packId) !== row.artifact.bodyVersion),
        );
        if (missing.length === 0) return;
        const controller = new AbortController();
        for (const row of missing) {
            requestedBodies.current.set(row.packId, row.artifact.bodyVersion);
            void import('@/sync/sync').then(({ sync }) => sync.fetchArtifactForView(row.packId, { signal: controller.signal })).then((full) => {
                if (controller.signal.aborted || !full) return;
                getStorage().getState().updateArtifact(full.artifact);
            }, () => {
                if (requestedBodies.current.get(row.packId) === row.artifact.bodyVersion) {
                    requestedBodies.current.delete(row.packId);
                }
            });
        }
        return () => controller.abort();
    }, [enabled, installed.rows]);

    return React.useMemo<readonly InstalledAssetPackEntry[]>(() => {
        if (!enabled || installed.rows.length === 0) return EMPTY_PACKS;
        const packs: InstalledAssetPackEntry[] = [];
        for (const row of installed.rows) {
            if (row.pack) packs.push({ packId: row.packId, title: row.title, pack: row.pack,
                ...(row.publishedPackId ? { publishedPackId: row.publishedPackId } : {}) });
        }
        return packs.length > 0 ? packs : EMPTY_PACKS;
    }, [enabled, installed.rows]);
}
