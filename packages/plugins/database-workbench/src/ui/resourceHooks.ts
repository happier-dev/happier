import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { DatabaseTargetsListInputV1 } from '@happier-dev/plugin-sdk/database';
import { usePluginHostReadiness, usePluginSurfaceActivity } from '@happier-dev/plugin-ui/hostApi';
import type { DatabaseTargets, WorkbenchStatus } from './models.js';
import type { ResourceSnapshot, WorkbenchResource } from './resource.js';

const undemanded: ResourceSnapshot<never> = { status: 'loading' };
const getUndemanded = () => undemanded;

export function useResource<T>(resource: WorkbenchResource<T> | null, options: Readonly<{
    demand?: boolean;
    observeWithoutDemand?: boolean;
    readmissionRevision?: number;
}> = {}) {
    const { demand = true, observeWithoutDemand = false, readmissionRevision } = options;
    const { active } = usePluginSurfaceActivity();
    const canDemand = active && demand;
    const observe = active && (canDemand || observeWithoutDemand);
    const subscribe = useCallback((listener: () => void) =>
        resource && observe ? resource.subscribe(listener, canDemand) : () => {}, [canDemand, observe, resource]);
    const getSnapshot = resource?.get ?? getUndemanded;
    const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    useEffect(() => {
        if (!resource || !canDemand) return;
        if (readmissionRevision !== undefined && resource.get().status === 'failed') resource.invalidate(true);
        else void resource.demand({ borrow: false });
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
    const readiness = usePluginHostReadiness(scope.kind === 'worktree');
    // A retained rail can render while the host has withdrawn its Machine.
    // Wait for the presented mount and drop a cached refusal on readmission.
    const snapshot = useResource(resource, { demand: !readiness.pending, readmissionRevision: readiness.revision });
    return useMemo(() => ({ targets: snapshot.data?.targets ?? emptyTargets, looked: snapshot.data?.looked ?? emptyTargets,
        dotenvUnavailable: snapshot.data?.dotenvUnavailable,
        status: snapshot.status === 'ready' && snapshot.data?.completeness.complete === false
            ? 'incomplete' as const
            : projectWorkbenchStatus(snapshot, snapshot.data?.targets.length === 0),
        error: snapshot.error,
        refresh: () => resource.invalidate() }), [snapshot, resource]);
}
