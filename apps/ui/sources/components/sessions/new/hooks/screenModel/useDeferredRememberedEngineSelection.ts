import * as React from 'react';
import type {
    AcpConfigOptionOverridesV1} from '@happier-dev/protocol/sessions/metadata/overrides';
import type {
    PersistedBackendTargetRefV2} from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type {
    SessionModelSelection,
} from '@happier-dev/protocol/providers/selection/v2';

import {
    areRememberedEngineSelectionsEquivalent,
    buildRememberedEngineSelectionScopeKey,
    readRememberedEngineSelection,
    upsertRememberedEngineSelection,
    type RememberedEngineSelectionsByScopeV1,
} from '@/sync/domains/session/authoring/rememberedEngineSelections';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import {
    areAccountSettingsScopesEqual,
    type AccountSettingsScope,
} from '@/sync/domains/settings/scope/accountSettingsScope';

export const REMEMBERED_ENGINE_SELECTION_WRITE_DELAY_MS = 3000;

type RememberedEngineSelectionInput = Readonly<{
    modelSelection: SessionModelSelection | null;
    acpSessionModeId: string | null;
    sessionConfigOptionOverrides: AcpConfigOptionOverridesV1 | null;
}>;

type DeferredRememberedEngineSelectionParams = Readonly<{
    enabled: boolean;
    selectionsByScope: RememberedEngineSelectionsByScopeV1 | null | undefined;
    serverId: string | null | undefined;
    /** Exact Account scope and incumbent lifetime generation for this editor. */
    accountSettingsScope: AccountSettingsScope | null;
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    commit: (nextSelectionsByScope: RememberedEngineSelectionsByScopeV1) => void;
    delayMs?: number;
}>;

type DeferredRememberedEngineSelectionRequest = Readonly<{
    backendTarget: PersistedBackendTargetRefV2;
    selection: RememberedEngineSelectionInput;
}>;

type DeferredRememberedEngineSelectionSnapshot =
    & DeferredRememberedEngineSelectionParams
    & DeferredRememberedEngineSelectionRequest;

function isAccountScopeLifetimeCurrent(
    params: Pick<DeferredRememberedEngineSelectionParams, 'accountLifetime' | 'accountSettingsScope'>,
): boolean {
    return params.accountLifetime !== null
        && params.accountSettingsScope !== null
        && areAccountSettingsScopesEqual(params.accountLifetime.scope, params.accountSettingsScope)
        && params.accountLifetime.isCurrent();
}

function isSnapshotCurrent(
    snapshot: DeferredRememberedEngineSelectionSnapshot,
    current: DeferredRememberedEngineSelectionParams,
): boolean {
    return snapshot.accountLifetime === current.accountLifetime
        && areAccountSettingsScopesEqual(snapshot.accountSettingsScope, current.accountSettingsScope)
        && isAccountScopeLifetimeCurrent(snapshot)
        && isAccountScopeLifetimeCurrent(current);
}

function updateRememberedEngineSelection(params: DeferredRememberedEngineSelectionSnapshot): RememberedEngineSelectionsByScopeV1 | null {
    if (!params.enabled) return null;

    const nextSelectionsByScope = upsertRememberedEngineSelection({
        selectionsByScope: params.selectionsByScope,
        serverId: params.serverId,
        backendTarget: params.backendTarget,
        selection: params.selection,
        updatedAt: Date.now(),
    });
    const nextSelection = readRememberedEngineSelection({
        enabled: true,
        selectionsByScope: nextSelectionsByScope,
        serverId: params.serverId,
        backendTarget: params.backendTarget,
    });
    const currentSelection = readRememberedEngineSelection({
        enabled: true,
        selectionsByScope: params.selectionsByScope,
        serverId: params.serverId,
        backendTarget: params.backendTarget,
    });

    return areRememberedEngineSelectionsEquivalent(currentSelection, nextSelection) ? null : nextSelectionsByScope;
}

export function useDeferredRememberedEngineSelection(
    params: DeferredRememberedEngineSelectionParams,
): (backendTarget: PersistedBackendTargetRefV2, selection: RememberedEngineSelectionInput) => void {
    const latestParamsRef = React.useRef(params);
    latestParamsRef.current = params;
    const pendingSnapshotsRef = React.useRef(new Map<string, DeferredRememberedEngineSelectionSnapshot>());
    const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

    const clearPendingCommit = React.useCallback(() => {
        if (timerRef.current) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
        }
        pendingSnapshotsRef.current.clear();
    }, []);

    const flushPendingCommit = React.useCallback(() => {
        if (timerRef.current) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
        }
        const latest = latestParamsRef.current;
        let next: RememberedEngineSelectionsByScopeV1 | null = null;
        for (const snapshot of pendingSnapshotsRef.current.values()) {
            if (!isSnapshotCurrent(snapshot, latest)) continue;
            next = updateRememberedEngineSelection({
                ...snapshot,
                enabled: latest.enabled,
                selectionsByScope: next ?? latest.selectionsByScope,
            }) ?? next;
        }
        pendingSnapshotsRef.current.clear();
        if (next !== null) latest.commit(next);
    }, []);

    const rememberEngineSelection = React.useCallback((
        backendTarget: PersistedBackendTargetRefV2,
        selection: RememberedEngineSelectionInput,
    ) => {
        const latest = latestParamsRef.current;
        const snapshot = {
            ...latest,
            backendTarget,
            selection,
        };
        if (!isAccountScopeLifetimeCurrent(snapshot) || !snapshot.enabled) {
            clearPendingCommit();
            return;
        }

        const key = buildRememberedEngineSelectionScopeKey(snapshot);
        const pending = pendingSnapshotsRef.current;
        if (!updateRememberedEngineSelection(snapshot)) {
            pending.delete(key);
            if (pending.size === 0) clearPendingCommit();
            return;
        }

        if (timerRef.current) clearTimeout(timerRef.current);
        pending.set(key, snapshot);
        timerRef.current = setTimeout(
            flushPendingCommit,
            latest.delayMs ?? REMEMBERED_ENGINE_SELECTION_WRITE_DELAY_MS,
        );
    }, [clearPendingCommit, flushPendingCommit]);

    React.useEffect(() => {
        for (const [key, snapshot] of pendingSnapshotsRef.current) {
            if (!isSnapshotCurrent(snapshot, params)) pendingSnapshotsRef.current.delete(key);
        }
        if (pendingSnapshotsRef.current.size === 0) clearPendingCommit();
        const retirement = params.accountLifetime?.onRetire(clearPendingCommit);
        return () => retirement?.dispose();
    }, [clearPendingCommit, params.accountLifetime, params.accountSettingsScope]);

    React.useEffect(() => {
        return () => {
            flushPendingCommit();
        };
    }, [flushPendingCommit]);

    return rememberEngineSelection;
}
