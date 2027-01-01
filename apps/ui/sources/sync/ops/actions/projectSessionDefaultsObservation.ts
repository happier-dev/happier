import { HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1, TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { buildProjectAccountRowPhysicalKeyV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createScopedSnapshotLoader, type ScopedLoadTarget } from '@/sync/engine/scope/scopedSnapshotLoader';
import { retainDeep, retainShallow } from '@/sync/domains/state/structuralSharing';
import { PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1, type ProjectSourcesUpdateOutputV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import type { ProjectSessionDefaultsContextSelectionV1, ProjectSessionDefaultsGetInputV1, ProjectSessionDefaultsGetOutputV1, ProjectSessionDefaultsRowV1 } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getProjectSessionDefaults } from './projectSessionDefaultsActions';

export type ProjectSessionDefaultsSnapshot = Readonly<{ data: ProjectSessionDefaultsGetOutputV1 | null; status: 'idle' | 'loading' | 'ready' | 'refreshing' | 'error' | 'unavailable'; error: unknown }>;
export const EMPTY_PROJECT_SESSION_DEFAULTS: ProjectSessionDefaultsSnapshot = Object.freeze({ data: null, status: 'idle', error: null });

export function selectProjectSessionDefaults(serverId: string | undefined, projectKey: string | null | undefined, sourceId?: string) {
    return serverId && projectKey ? {
        projectRef: { serverId, projectKey },
        ...(sourceId ? { sourceRef: { serverId, sourceId } } : {}),
    } satisfies ProjectSessionDefaultsContextSelectionV1 : undefined;
}

export function projectSessionDefaultsInputKey(input: ProjectSessionDefaultsGetInputV1) {
    return JSON.stringify([input.projectRef, input.sourceRef, input.primaryTeamId ?? null,
        input.sharedTeamIds?.length ? input.sharedTeamIds : undefined]);
}

function createProjectSessionDefaultsObservation(key: string, scope: ServerAccountScope, selected: ProjectSessionDefaultsGetInputV1) {
    let snapshot = EMPTY_PROJECT_SESSION_DEFAULTS;
    const listeners = new Set<() => void>();
    const publish = (update: (previous: ProjectSessionDefaultsSnapshot) => ProjectSessionDefaultsSnapshot) => {
        const next = retainShallow(snapshot, update(snapshot));
        if (next === snapshot) return;
        snapshot = next;
        for (const listener of listeners) listener();
    };
    const rowKey = selected.projectRef && scope ? buildProjectAccountRowPhysicalKeyV1({
        kind: 'project-session-defaults', ...selected.projectRef, serverId: scope.serverId }) : null;
    const loader = createScopedSnapshotLoader<ScopedLoadTarget>({
        load: async (_target, context) => {
            publish(previous => ({ ...previous, status: previous.data ? 'refreshing' : 'loading', error: null }));
            try {
                const data = await getProjectSessionDefaults(scope, selected, context.signal);
                if (!context.signal.aborted) publish(previous => ({ data: retainDeep(previous.data ?? undefined, data),
                    status: context.isCurrent() ? 'ready' : 'refreshing', error: null }));
            } catch (error) {
                if (!context.signal.aborted) publish(previous => ({ ...previous, status: 'error', error }));
            }
        },
        shouldLoadOnObserve: () => true,
        invalidateServer: () => {},
        invalidateTarget: () => publish(previous => ({ ...previous, status: previous.data ? 'refreshing' : 'loading' })),
        projectAccountRows: true,
        matchesWake: event => !event.entityIds || event.entityIds.some(id => id === rowKey
            || id === HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1 || id === TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1
            || Boolean(selected.sourceRef && id === PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1)),
        prepareWake: () => true,
    });
    const target = { key, serverId: scope.serverId };
    let unsubscribe: (() => void) | undefined;
    return {
        read: () => snapshot,
        subscribe(listener: () => void) {
            listeners.add(listener);
            unsubscribe ??= loader.observe(target);
            return () => {
                listeners.delete(listener);
                if (listeners.size > 0) return;
                unsubscribe?.();
                projectDefaultsObservations.delete(key);
            };
        },
        load: (signal: AbortSignal) => loader.refresh(target, signal),
        refresh: () => loader.invalidate(target),
        applyPersonalDefaultsReceipt: (row: ProjectSessionDefaultsRowV1) => publish(previous => {
            const data = previous.data;
            if (!data || (data.personalDefaultsRow?.revision ?? -1) > row.revision) return previous;
            return { ...previous, data: { ...data, personalDefaultsRow: row,
                context: { ...data.context, personalProjectDefaults: row.defaults } } };
        }),
        applySourceReceipt: (result: Extract<ProjectSourcesUpdateOutputV1, { ok: true }>) => publish(previous => {
            const data = previous.data;
            if (!data?.source || result.source.revision < data.source.revision) return previous;
            const { id, revision, name, owner } = result.source;
            const row = result.sessionDefaults;
            return { ...previous, data: {
                ...data, source: { id, revision, name, owner },
                ...(row ? { sourceDefaultsRow: row, context: { ...data.context, projectDefaults: row.defaults } } : {}),
            } };
        }),
    };
}

const projectDefaultsObservations = new Map<string, ReturnType<typeof createProjectSessionDefaultsObservation>>();


export function findProjectSessionDefaultsObservation(scope: ServerAccountScope | null, inputKey: string) {
    return projectDefaultsObservations.get(JSON.stringify([scope?.serverId, scope?.accountId, inputKey]));
}

export function observeProjectSessionDefaults(scope: ServerAccountScope, selected: ProjectSessionDefaultsGetInputV1, listener: () => void) {
    const inputKey = projectSessionDefaultsInputKey(selected);
    let observation = findProjectSessionDefaultsObservation(scope, inputKey);
    if (!observation) {
        const key = JSON.stringify([scope.serverId, scope.accountId, inputKey]);
        observation = createProjectSessionDefaultsObservation(key, scope, selected);
        projectDefaultsObservations.set(key, observation);
    }
    const release = observation.subscribe(listener);
    return { observation, release };
}

/** A send can borrow the held answer or join the same selected read as the editor. */
export async function readProjectSessionDefaultsForSend(scope: ServerAccountScope, selected: ProjectSessionDefaultsGetInputV1,
    signal?: AbortSignal): Promise<ProjectSessionDefaultsSnapshot> {
    const held = findProjectSessionDefaultsObservation(scope, projectSessionDefaultsInputKey(selected))?.read();
    if (held?.data || held?.status === 'error' || !signal) return held ?? EMPTY_PROJECT_SESSION_DEFAULTS;

    const { observation, release } = observeProjectSessionDefaults(scope, selected, () => {});
    try {
        await observation.load(signal);
        return observation.read();
    } finally { release(); }
}
