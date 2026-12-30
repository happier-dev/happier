import * as React from 'react';
import { HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1, TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PROJECT_SOURCE_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import { PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1, ProjectSourcesUpdateOutputV1Schema, type ProjectSourceAttachmentIntentV1, type ProjectSourcesUpdateInputV1, type ProjectSourcesUpdateOutputV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { buildProjectAccountRowPhysicalKeyV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { ProjectOrganizationUpdateOutputV1Schema } from '@happier-dev/protocol/projects/projectOrganizationV1';
import type { ProjectSessionDefaultsV1 } from '@happier-dev/protocol/projects/projectSessionDefaultsV1';
import type { ProjectSessionDefaultsContextSelectionV1, ProjectSessionDefaultsGetInputV1, ProjectSessionDefaultsGetOutputV1, ProjectSessionDefaultsRowV1 } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import type { PluginUiNewSessionSeedOriginV1 } from '@happier-dev/protocol/plugins/ui';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { createScopedSnapshotLoader, type ScopedLoadTarget } from '@/sync/engine/scope/scopedSnapshotLoader';
import { getProjectSessionDefaults, executeProjectDefaultsAction, isProjectSessionDefaultsEditUnchanged } from '@/sync/ops/actions/projectSessionDefaultsActions';
import { retainDeep, retainShallow } from '@/sync/domains/state/structuralSharing';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { resolveWorkspaceRefByAddress } from '@/sync/domains/workspaces/workspaceRefs';
import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { t } from '@/text';

type Snapshot = Readonly<{ data: ProjectSessionDefaultsGetOutputV1 | null; status: 'idle' | 'loading' | 'ready' | 'refreshing' | 'error' | 'unavailable'; error: unknown }>;
const EMPTY: Snapshot = Object.freeze({ data: null, status: 'idle', error: null });
type ProjectSessionDefaultsRead = Snapshot & Readonly<{
    projectTeamId: string | null;
    input: ProjectSessionDefaultsGetInputV1;
    scope: ServerAccountScope | null;
    refresh: () => Promise<void>;
    applyPersonalDefaultsReceipt: (row: ProjectSessionDefaultsRowV1) => void;
    applySourceReceipt: (result: Extract<ProjectSourcesUpdateOutputV1, { ok: true }>) => void;
}>;

/** The editor and authoring use the same Project anchor and linked Source. */
export function useProjectSessionDefaultsSelection(workspace: WorkspaceRefV1 | null) {
    const project = workspace ? projectWorkspaceRefV1(workspace) : null;
    const serverId = project?.serverId;
    const projectKey = project?.projectKey;
    const sourceId = workspace?.source?.sourceId;
    return React.useMemo(() => serverId && projectKey ? {
        projectRef: { serverId, projectKey },
        ...(sourceId ? { sourceRef: { serverId, sourceId } } : {}),
    } satisfies ProjectSessionDefaultsContextSelectionV1 : undefined, [serverId, projectKey, sourceId]);
}

/** A Project's defaults belong to its own Home; a Session started on another Home has none. */
export function projectSessionDefaultsSelectionForHome<T extends ProjectSessionDefaultsContextSelectionV1 | null | undefined>(
    selection: T, serverId: string | null | undefined): T | undefined {
    const projectServerId = selection?.projectRef?.serverId ?? selection?.sourceRef?.serverId;
    return !projectServerId || !serverId || areServerProfileIdentifiersEquivalent(projectServerId, serverId) ? selection : undefined;
}

/** A Project draft identifies its checkout independently of its editable launch placement. */
export function useProjectSessionDefaultsSelectionForOrigin(origin: PluginUiNewSessionSeedOriginV1 | undefined,
    scope: ServerAccountScope | null) {
    const address = origin && scope && origin.accountId === scope.accountId
        && areServerProfileIdentifiersEquivalent(origin.workspace.serverId, scope.serverId)
        ? origin.workspace : null;
    const workspace = useProjectAccountRows(rows => {
        if (!address || !rows || !areServerAccountScopesEqual(rows.scope, scope)) return null;
        const checkout = resolveWorkspaceRefByAddress(rows.workspaceRefs, address);
        return checkout.kind === 'resolved' ? checkout.ref : null;
    }, address !== null);
    return useProjectSessionDefaultsSelection(workspace);
}

function createProjectSessionDefaultsObservation(key: string, scope: ServerAccountScope, selected: ProjectSessionDefaultsGetInputV1) {
    let snapshot = EMPTY;
    const listeners = new Set<() => void>();
    const publish = (update: (previous: Snapshot) => Snapshot) => {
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

/** Selected record demand only; the incumbent scoped lifecycle owns push and cancellation. */
export function useProjectSessionDefaults(input: ProjectSessionDefaultsGetInputV1 & Readonly<{
    demanded: boolean;
    reusePersonalProjectRead?: ProjectSessionDefaultsRead;
}>): ProjectSessionDefaultsRead {
    const serverId = input.projectRef?.serverId ?? input.sourceRef?.serverId ?? '';
    const resolution = useServerCredentialAccountScopeResolution(input.demanded ? serverId : null);
    const scope = resolution.kind === 'bound' ? resolution.scope : null;
    const candidate = input.reusePersonalProjectRead;
    // The full composer selection can supply this personal row even when it also reads a Team or Source.
    const reuse = input.demanded && candidate && scope && areServerAccountScopesEqual(scope, candidate.scope)
        && input.projectRef && candidate.input.projectRef?.projectKey === input.projectRef.projectKey
        && !input.sourceRef && input.primaryTeamId == null && !input.sharedTeamIds?.length
        ? candidate : null;
    const needsObservation = input.demanded && reuse === null;
    const sharedTeamIds = input.sharedTeamIds?.length ? input.sharedTeamIds : undefined;
    const inputKey = JSON.stringify([input.projectRef, input.sourceRef, input.primaryTeamId ?? null, sharedTeamIds]);
    const selected = React.useMemo<ProjectSessionDefaultsGetInputV1>(() => ({
        ...(input.projectRef ? { projectRef: input.projectRef } : {}),
        ...(input.sourceRef ? { sourceRef: input.sourceRef } : {}),
        ...(input.primaryTeamId ? { primaryTeamId: input.primaryTeamId } : {}),
        ...(sharedTeamIds ? { sharedTeamIds } : {}),
    }), [inputKey]);
    const key = JSON.stringify([scope?.serverId, scope?.accountId, inputKey]);
    const subscribe = React.useCallback((listener: () => void) => {
        if (!needsObservation || !scope) return () => {};
        let observation = projectDefaultsObservations.get(key);
        if (!observation) {
            observation = createProjectSessionDefaultsObservation(key, scope, selected);
            projectDefaultsObservations.set(key, observation);
        }
        return observation.subscribe(listener);
    }, [needsObservation, scope, key, selected]);
    const readSnapshot = React.useCallback(() => needsObservation
        ? projectDefaultsObservations.get(key)?.read() ?? EMPTY : EMPTY, [needsObservation, key]);
    const snapshot = React.useSyncExternalStore(subscribe, readSnapshot, readSnapshot);
    const refresh = React.useCallback(async () => {
        if (input.demanded) await projectDefaultsObservations.get(key)?.refresh();
    }, [input.demanded, key]);
    const applyPersonalDefaultsReceipt = React.useCallback((row: ProjectSessionDefaultsRowV1) => {
        projectDefaultsObservations.get(key)?.applyPersonalDefaultsReceipt(row);
    }, [key]);
    const applySourceReceipt = React.useCallback((result: Extract<ProjectSourcesUpdateOutputV1, { ok: true }>) => {
        projectDefaultsObservations.get(key)?.applySourceReceipt(result);
    }, [key]);
    const visible: Snapshot = !input.demanded ? EMPTY : resolution.kind !== 'bound'
        ? { data: null, status: resolution.kind === 'resolving' ? 'loading' : 'unavailable', error: resolution }
        : snapshot;
    const owner = visible.data?.source?.owner;
    const projectTeamId = owner?.kind === 'team' ? owner.teamId : null;
    return React.useMemo(() => reuse ?? { ...visible, projectTeamId, input: selected, scope, refresh, applyPersonalDefaultsReceipt, applySourceReceipt },
        [reuse, visible, projectTeamId, selected, scope, refresh, applyPersonalDefaultsReceipt, applySourceReceipt]);
}

const NO_DEFAULTS: ProjectSessionDefaultsV1 = Object.freeze({});

/** Existing defaults editor adapter; the Source owner's settings authority supplies write access. */
export function useProjectSessionDefaultsEditor(input: Readonly<{
    read: ReturnType<typeof useProjectSessionDefaults>; scope: 'personal-project' | 'project';
}>) {
    const { read, scope } = input;
    const [busy, setBusy] = React.useState(false);
    const editable = (read.status === 'ready' || read.status === 'refreshing') && read.scope !== null && (scope === 'personal-project'
        ? Boolean(read.input.projectRef) : Boolean(read.input.sourceRef && read.data?.canManageSource));
    const write = React.useCallback(async (operation: () => Promise<void>) => {
        setBusy(true);
        try { await operation(); }
        finally { setBusy(false); }
    }, []);
    const writeSource = React.useCallback(async (patch: ProjectSourcesUpdateInputV1['patch']) => {
        if (!editable || scope !== 'project' || busy || !read.scope || !read.input.sourceRef || !read.data?.source) return;
        const result = ProjectSourcesUpdateOutputV1Schema.parse(await executeProjectDefaultsAction(read.scope,
            PROJECT_SOURCE_UPDATE_ACTION_ID_V1, { ...read.input.sourceRef, expectedRevision: read.data.source.revision, patch }));
        if (!result.ok) throw createActionExecuteFailureError({ ok: false, errorCode: result.error, error: result.error,
            effectAttempted: result.effectAttempted });
        read.applySourceReceipt(result);
        announceAccessibilityMessage(t('projects.sessionDefaults.saved'));
    }, [read, scope, editable, busy]);
    const save = React.useCallback(async (next: ProjectSessionDefaultsV1 | null) => {
        const { scope: accountScope, data, input: { projectRef } } = read;
        if (!editable || !accountScope || !data || busy) return;
        const current = scope === 'personal-project' ? data.personalDefaultsRow?.defaults : data.sourceDefaultsRow?.defaults;
        if (isProjectSessionDefaultsEditUnchanged(current, next)) return;
        await write(async () => {
            if (scope === 'personal-project' && projectRef) {
                const result = ProjectOrganizationUpdateOutputV1Schema.parse(await executeProjectDefaultsAction(accountScope,
                    'projects.organization.update', { projectRef, expectedRevision: 'absent',
                        sessionDefaults: { expectedRevision: data.personalDefaultsRow?.revision ?? 'absent', defaults: next } }));
                if (!result.ok) throw createActionExecuteFailureError({ ok: false, errorCode: result.errorCode, error: result.errorCode });
                if ('sessionDefaults' in result && result.sessionDefaults) {
                    read.applyPersonalDefaultsReceipt(result.sessionDefaults);
                    announceAccessibilityMessage(t('projects.sessionDefaults.saved'));
                }
            } else {
                await writeSource({ sessionDefaults: { expectedRevision: data.sourceDefaultsRow?.revision ?? 'absent', defaults: next } });
            }
        });
    }, [read, scope, editable, busy, write, writeSource]);
    const saveCrewAttachment = React.useCallback((attachment: ProjectSourceAttachmentIntentV1) => write(async () => {
        await writeSource({ attachment });
        await read.refresh();
    }), [write, writeSource, read.refresh]);
    return { defaults: (scope === 'personal-project' ? read.data?.personalDefaultsRow?.defaults : read.data?.sourceDefaultsRow?.defaults) ?? NO_DEFAULTS,
        save, saveCrewAttachment, access: editable ? { editable: true as const } : { editable: false as const, reason: 'project' as const }, busy };
}
