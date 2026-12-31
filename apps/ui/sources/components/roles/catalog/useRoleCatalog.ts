import * as React from 'react';
import { renderSessionRoleBlockV1 } from '@happier-dev/protocol/prompts/roles/renderSessionRoleBlockV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ResolvedRoleV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import { roleArtifactSharingAdapterV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactSharingV1';

import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { getPromptLibraryCatalogValue, subscribePromptLibraryCatalogRow } from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { createScopedSnapshotLoader, type ScopedLoadTarget } from '@/sync/engine/scope/scopedSnapshotLoader';
import { subscribeAccountCatalogInvalidation } from '@/sync/engine/settings/accountCatalogInvalidation';
import { observePromptLibraryCatalog, refreshPromptLibraryCatalog } from '@/sync/engine/settings/promptLibraryCatalogEngine';
import { areServerAccountScopesEqual, readServerAccountScopeOwnerLifetime, serverAccountScopeKeySuffix,
    type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureActiveServerAccountScopeLifetime, getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { createRoleCatalogProjection, findRoleDisplayName, parseRolesListOutput, resolveRoleDisplayName, type RoleCatalogEntry, type RolesListItem } from '@/sync/domains/roles/roleCatalog';
import { homeAccountChangeAffectsArtifactKinds } from '@/sync/runtime/orchestration/changesPlanner';
import type { WorkflowRoleV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';

export type RoleCatalogState = Readonly<{
    status: 'loading' | 'ready' | 'failed';
    entries: ReadonlyArray<RoleCatalogEntry>;
    /** The latest read failed, even when the catalog still has usable entries. */
    readFailed: boolean;
    choicesComplete: boolean;
    /** Roles shared with this person whose key has not arrived. */
    lockedArtifactIds: readonly string[];
    refresh: () => void;
}>;

type ScopeSnapshot = Readonly<{ items: ReadonlyArray<RolesListItem> | null; lockedArtifactIds?: readonly string[]; choicesComplete?: boolean; failed: boolean }>;
type Target = ScopedLoadTarget & Readonly<{ scope: ServerAccountScope; lifetime?: ServerAccountScopeLifetime }>;

const EMPTY_ENTRIES: ReadonlyArray<RoleCatalogEntry> = Object.freeze([]);
const NO_LOCKED_ARTIFACTS: readonly string[] = [];
const roleArtifactKinds = [roleArtifactSharingAdapterV1.kind];
type ScopeCell = { scope: ServerAccountScope; snapshot: ScopeSnapshot; project: ReturnType<typeof createRoleCatalogProjection>; stale: boolean };
const lastKnownByScope = new Map<string, ScopeCell>();
const listeners = new Set<() => void>();
let execute: ReturnType<typeof createFrontDoorActionExecute> | null = null;

function publish(cell: ScopeCell, snapshot: ScopeSnapshot): void {
    if (sameStrictJsonValue(cell.snapshot, snapshot)) return;
    cell.snapshot = snapshot;
    for (const listener of listeners) listener();
}

function targetFor(scope: ServerAccountScope, lifetime?: ServerAccountScopeLifetime): Target {
    return { key: serverAccountScopeKeySuffix(scope), serverId: scope.serverId, scope, lifetime };
}

const loader = createScopedSnapshotLoader<Target>({
    subscribeRetainedInvalidation: subscribeAccountCatalogInvalidation,
    matchesWake: event => homeAccountChangeAffectsArtifactKinds(event, roleArtifactKinds),
    shouldLoadOnObserve: ({ key }) => lastKnownByScope.get(key)?.stale ?? true,
    invalidateTarget: ({ key }) => {
        const cell = lastKnownByScope.get(key);
        if (cell) cell.stale = true;
    },
    invalidateServer: serverId => {
        for (const cell of lastKnownByScope.values()) {
            if (areServerProfileIdentifiersEquivalent(cell.scope.serverId, serverId)) cell.stale = true;
        }
    },
    async load({ key, scope, lifetime: addressed }, { signal, isCurrent }) {
        const lifetime = addressed ?? captureActiveServerAccountScopeLifetime();
        if (!lifetime?.isCurrent() || !areServerAccountScopesEqual(lifetime.scope, scope)) return;
        let cell = lastKnownByScope.get(key);
        if (!cell) {
            cell = { scope, snapshot: { items: null, failed: false }, project: createRoleCatalogProjection(), stale: true };
            lastKnownByScope.set(key, cell);
            readServerAccountScopeOwnerLifetime(lifetime).onRetire(() => {
                if (lastKnownByScope.get(key) !== cell) return;
                lastKnownByScope.delete(key);
                for (const listener of listeners) listener();
            });
        }
        execute ??= createFrontDoorActionExecute();
        const result = await execute('roles.list', {}, {
            surface: 'ui', serverId: scope.serverId, expectedAccountId: scope.accountId, signal,
        }).catch(() => null);
        if (!lifetime.isCurrent() || !isCurrent()) return;
        const parsed = result?.ok ? parseRolesListOutput(result.result) : null;
        cell.stale = parsed === null;
        publish(cell, parsed === null ? { ...cell.snapshot, failed: true } : { ...parsed, failed: false });
    },
});

/** Re-reads the catalog after a role write, for every open surface of that scope. */
export function invalidateRoleCatalog(scopeKey?: string): void {
    const scope = getActiveServerAccountScope();
    if (!scope) return;
    const target = targetFor(scope);
    if (scopeKey === undefined || scopeKey === target.key) void loader.invalidate(target);
}

/** Roles this device just created join the last-read list at once, and the list is read again behind them. */
export function addCreatedRoles(scope: ServerAccountScope, roles: ReadonlyArray<Pick<RolesListItem, 'roleId' | 'role'>>): void {
    const target = targetFor(scope);
    const cell = lastKnownByScope.get(target.key);
    if (cell?.snapshot.items) {
        const known = new Set(cell.snapshot.items.map(item => item.roleId));
        publish(cell, { ...cell.snapshot, items: [...cell.snapshot.items, ...roles.filter(({ roleId }) => !known.has(roleId))
            .map(({ roleId, role }) => ({ roleId, role, shared: false, viewOnly: false, migratedFromV0_2: false }))] });
    }
    void loader.invalidate(target);
}

/**
 * Every role the reader can use: the documents `roles.list` returns (built-in, plugin, own and
 * shared), each resolved with the reader's current catalog override by the one resolver. Mount it only in
 * an open surface: the scoped loader reads on first demand and follows Home changes, keeping the
 * last known list for the active Account while it refreshes.
 */
function useRoleCatalogSubscription(scope: ServerAccountScope | null, active: boolean): (listener: () => void) => () => void {
    return React.useCallback((listener: () => void) => {
        if (!active || !scope) return () => {};
        listeners.add(listener);
        const unsubscribeOverrides = subscribePromptLibraryCatalogRow(scope, 'role-overrides', listener);
        return () => { listeners.delete(listener); unsubscribeOverrides(); };
    }, [active, scope]);
}
const selectEntries = (entries: ReadonlyArray<RoleCatalogEntry>) => entries;

export function useLockedRoleArtifactIds(scope: ServerAccountScope | null): readonly string[] {
    const subscribe = useRoleCatalogSubscription(scope, scope !== null);
    const read = () => (scope && lastKnownByScope.get(serverAccountScopeKeySuffix(scope))?.snapshot.lockedArtifactIds) || NO_LOCKED_ARTIFACTS;
    return React.useSyncExternalStore(subscribe, read, read);
}

function useRoleCatalogSelectionValue<T>(select: (entries: ReadonlyArray<RoleCatalogEntry>) => T, refreshOnMount = true,
    serverId?: string | null, active = true, addressed?: ServerAccountScopeLifetime) {
    const profileScope = useActiveServerAccountScope(undefined, active && !addressed);
    const activeScope = useActiveServerAccountScope(serverId === undefined ? profileScope?.serverId ?? null : serverId, active && !addressed);
    const scope = addressed?.scope ?? activeScope;
    const lifetime = addressed && readServerAccountScopeOwnerLifetime(addressed);
    const scopeKey = scope ? serverAccountScopeKeySuffix(scope) : 'local';
    const read = React.useCallback(() => {
        if (!active) return select(EMPTY_ENTRIES);
        const overrides = getPromptLibraryCatalogValue(scope, 'role-overrides').value?.overrides;
        const cell = lastKnownByScope.get(scopeKey);
        return select(cell?.snapshot.items && overrides ? cell.project({ items: cell.snapshot.items, overrides }) : EMPTY_ENTRIES);
    }, [active, scopeKey, scope, select]);
    const subscribeCatalog = useRoleCatalogSubscription(scope, active);
    const selection = React.useSyncExternalStore(subscribeCatalog, read, read);
    React.useEffect(() => active && scope ? observePromptLibraryCatalog(scope, 'role-overrides') : undefined, [active, scopeKey]);
    React.useEffect(() => active && scope && refreshOnMount ? loader.observe(targetFor(scope, lifetime)) : undefined,
        [active, scopeKey, refreshOnMount, lifetime]);
    const refresh = React.useCallback(() => {
        if (!scope) return;
        // The list also needs the reader's own Role changes; a retry after they couldn't be read asks for them again.
        if (getPromptLibraryCatalogValue(scope, 'role-overrides').status === 'unavailable') void refreshPromptLibraryCatalog(scope);
        void loader.refresh(targetFor(scope, lifetime));
    }, [scopeKey, lifetime]);
    return { selection, refresh, scopeKey, scope, subscribeCatalog };
}

function useRoleCatalogSelection<T>(select: (entries: ReadonlyArray<RoleCatalogEntry>) => T, refreshOnMount = true,
    serverId?: string | null, active = true, addressed?: ServerAccountScopeLifetime) {
    const { selection, refresh, scopeKey, scope, subscribeCatalog } = useRoleCatalogSelectionValue(select, refreshOnMount, serverId, active, addressed);
    const readStatus = React.useCallback((): RoleCatalogState['status'] => {
        if (!scope) return 'failed';
        const overrideCatalog = getPromptLibraryCatalogValue(scope, 'role-overrides');
        if (overrideCatalog.status === 'unavailable') return 'failed';
        if (!overrideCatalog.value?.overrides) return 'loading';
        const snapshot = lastKnownByScope.get(scopeKey)?.snapshot;
        return snapshot?.items ? 'ready' : snapshot?.failed ? 'failed' : 'loading';
    }, [scopeKey, scope]);
    const status = React.useSyncExternalStore(subscribeCatalog, readStatus, readStatus);
    return React.useMemo(() => ({
        status,
        selection,
        refresh,
        scopeKey,
        scope,
        subscribeCatalog,
    }), [selection, refresh, status, scopeKey, scope, subscribeCatalog]);
}

export function useRoleCatalog(serverId?: string | null, addressed?: ServerAccountScopeLifetime, active = true): RoleCatalogState {
    const { selection: entries, status, refresh, scopeKey, scope, subscribeCatalog } = useRoleCatalogSelection(selectEntries, true, serverId, active, addressed);
    const readOutcome = React.useCallback(() => {
        const snapshot = lastKnownByScope.get(scopeKey)?.snapshot;
        if (status === 'failed' || snapshot?.failed) return 'failed';
        return status === 'ready' && snapshot?.choicesComplete === true ? 'complete' : null;
    }, [scopeKey, status]);
    const outcome = React.useSyncExternalStore(subscribeCatalog, readOutcome, readOutcome);
    const lockedArtifactIds = useLockedRoleArtifactIds(active ? scope : null);
    return React.useMemo(() => ({ entries, status, refresh, readFailed: outcome === 'failed', choicesComplete: outcome === 'complete', lockedArtifactIds }),
        [entries, status, refresh, outcome, lockedArtifactIds]);
}

/** Detail reads subscribe to the exact Role; cross-Role consumers use the same projection separately. */
export function useRoleCatalogEntry(roleId: string | null, serverId?: string | null,
    addressed?: ServerAccountScopeLifetime): Readonly<Pick<RoleCatalogState, 'status' | 'refresh'> & { entry: RoleCatalogEntry | null }> {
    const select = React.useCallback((entries: ReadonlyArray<RoleCatalogEntry>) => entries.find((entry) => entry.roleId === roleId) ?? null, [roleId]);
    const { selection: entry, status, refresh } = useRoleCatalogSelection(select, true, serverId, roleId !== null, addressed);
    return React.useMemo(() => ({ entry, status, refresh }), [entry, status, refresh]);
}

/**
 * A role's name as people read it, never its id (`null` only without a role). Built-in and workflow
 * roles name themselves; only an Account Role reads the catalog, and says so while it loads.
 */
export function useRoleDisplayName(roleId: string | null, workflowRoles?: readonly WorkflowRoleV1[], serverId?: string | null,
    addressed?: ServerAccountScopeLifetime): string | null {
    const inlineName = roleId === null ? null : findRoleDisplayName(roleId, workflowRoles);
    const select = React.useCallback((entries: ReadonlyArray<RoleCatalogEntry>) => entries.find((entry) => entry.roleId === roleId) ?? null, [roleId]);
    const active = roleId !== null && inlineName === null;
    const { selection: entry, status, scope } = useRoleCatalogSelection(select, true, serverId, active, addressed);
    const lockedArtifactIds = useLockedRoleArtifactIds(active ? scope : null);
    if (roleId === null) return null;
    return inlineName ?? resolveRoleDisplayName(roleId, workflowRoles, { entry, status, lockedArtifactIds });
}

/** The scope's last-read catalog entry, for a non-rendering caller naming a role it opens; never reads. */
export function readKnownRoleCatalogEntry(scope: ServerAccountScope, roleId: string): RoleCatalogEntry | null {
    const overrides = getPromptLibraryCatalogValue(scope, 'role-overrides').value?.overrides;
    const cell = lastKnownByScope.get(serverAccountScopeKeySuffix(scope));
    if (!cell?.snapshot.items || !overrides) return null;
    return cell.project({ items: cell.snapshot.items, overrides }).find((entry) => entry.roleId === roleId) ?? null;
}

/** Summary readers observe the selected value, not unrelated catalog loading/status changes. */
export function useRoleCatalogEntryValue(roleId: string | null, serverId?: string | null, refreshOnMount = true,
    addressed?: ServerAccountScopeLifetime): RoleCatalogEntry | null {
    const select = React.useCallback((entries: ReadonlyArray<RoleCatalogEntry>) => entries.find((entry) => entry.roleId === roleId) ?? null, [roleId]);
    return useRoleCatalogSelectionValue(select, refreshOnMount, serverId, true, addressed).selection;
}

/** Delegating role previews consume the callable-role list through the canonical renderer. */
export function useRoleCatalogPromptPreview(role: ResolvedRoleV1): string {
    const select = React.useCallback((entries: ReadonlyArray<RoleCatalogEntry>) => renderSessionRoleBlockV1({
        role, source: 'dispatch', availableRoles: entries.map((entry) => entry.role),
    }), [role]);
    return useRoleCatalogSelectionValue(select, false, undefined, role.canDelegateToOtherRoles === true).selection;
}
