import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { DatabaseTargetsListInputV1 } from '@happier-dev/plugin-sdk/database';
import { usePluginHostReadiness, usePluginSurfaceActivity } from '@happier-dev/plugin-ui/hostApi';
import type { DatabaseTargets, WorkbenchStatus } from './models.js';
import type { WorkbenchResource } from './resource.js';

export function useResource<T>(resource: WorkbenchResource<T>, canDemand = true, readmissionRevision = 0) {
    const subscribe = useCallback((listener: () => void) =>
        canDemand ? resource.subscribe(listener) : () => {}, [canDemand, resource]);
    const snapshot = useSyncExternalStore(subscribe, resource.get, resource.get);
    useEffect(() => {
        if (!canDemand) return;
        if (readmissionRevision > 0 && resource.get().status === 'failed') resource.invalidate();
        else void resource.demand();
    }, [resource, canDemand, readmissionRevision]);
    return snapshot;
}
export function projectWorkbenchStatus<T>(snapshot: ReturnType<WorkbenchResource<T>['get']>, empty = false): WorkbenchStatus {
    if (snapshot.status === 'loading') return 'loading';
    if (snapshot.status === 'failed') {
        if (snapshot.data !== undefined) return 'stale';
        return 'unavailable';
    }
    return empty ? 'empty' : 'ready';
}
const emptyTargets = Object.freeze([]);
export function useTargetCatalogue(resource: WorkbenchResource<DatabaseTargets>, scope: DatabaseTargetsListInputV1['scope']) {
    const { active } = usePluginSurfaceActivity();
    const readiness = usePluginHostReadiness(scope.kind === 'worktree');
    // A retained rail can render while the host has withdrawn its Machine.
    // Wait for the presented mount and drop a cached refusal on readmission.
    const snapshot = useResource(resource, active && !readiness.pending, readiness.revision);
    return useMemo(() => ({ targets: snapshot.data?.targets ?? emptyTargets, looked: snapshot.data?.looked ?? emptyTargets,
        completeness: snapshot.data?.completeness,
        status: projectWorkbenchStatus(snapshot, snapshot.data?.targets.length === 0), error: snapshot.error,
        refresh: () => resource.invalidate() }), [snapshot, resource]);
}
