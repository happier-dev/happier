import * as React from 'react';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PROJECT_SOURCE_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import { ProjectSourcesUpdateOutputV1Schema, type ProjectSourceAttachmentIntentV1, type ProjectSourcesUpdateInputV1, type ProjectSourcesUpdateOutputV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { ProjectOrganizationUpdateOutputV1Schema } from '@happier-dev/protocol/projects/projectOrganizationV1';
import type { ProjectSessionDefaultsV1 } from '@happier-dev/protocol/projects/projectSessionDefaultsV1';
import type { ProjectSessionDefaultsContextSelectionV1, ProjectSessionDefaultsGetInputV1, ProjectSessionDefaultsRowV1 } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import type { PluginUiNewSessionSeedOriginV1 } from '@happier-dev/protocol/plugins/ui';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import {
    EMPTY_PROJECT_SESSION_DEFAULTS, findProjectSessionDefaultsObservation, observeProjectSessionDefaults,
    projectSessionDefaultsInputKey, selectProjectSessionDefaults, type ProjectSessionDefaultsSnapshot,
} from '@/sync/ops/actions/projectSessionDefaultsObservation';
import { executeProjectDefaultsAction, isProjectSessionDefaultsEditUnchanged } from '@/sync/ops/actions/projectSessionDefaultsActions';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { resolveWorkspaceRefByAddress } from '@/sync/domains/workspaces/workspaceRefs';
import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { t } from '@/text';

type ProjectSessionDefaultsRead = ProjectSessionDefaultsSnapshot & Readonly<{
    projectTeamId: string | null;
    input: ProjectSessionDefaultsGetInputV1;
    scope: ServerAccountScope | null;
    refresh: () => Promise<void>;
    applyPersonalDefaultsReceipt: (row: ProjectSessionDefaultsRowV1) => void;
    applySourceReceipt: (result: Extract<ProjectSourcesUpdateOutputV1, { ok: true }>) => void;
}>;

export function useProjectSessionDefaultsSelection(workspace: WorkspaceRefV1 | null,
    fallbackServerId?: string, fallbackProjectKey?: string | null) {
    const project = workspace ? projectWorkspaceRefV1(workspace) : null;
    const serverId = workspace ? project?.serverId : fallbackServerId;
    const projectKey = workspace ? project?.projectKey : fallbackProjectKey;
    const sourceId = workspace?.source?.sourceId;
    return React.useMemo(() => selectProjectSessionDefaults(serverId, projectKey, sourceId), [serverId, projectKey, sourceId]);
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
    const inputKey = projectSessionDefaultsInputKey(input);
    const selected = React.useMemo<ProjectSessionDefaultsGetInputV1>(() => ({
        ...(input.projectRef ? { projectRef: input.projectRef } : {}),
        ...(input.sourceRef ? { sourceRef: input.sourceRef } : {}),
        ...(input.primaryTeamId ? { primaryTeamId: input.primaryTeamId } : {}),
        ...(sharedTeamIds ? { sharedTeamIds } : {}),
    }), [inputKey]);
    const subscribe = React.useCallback((listener: () => void) => {
        if (!needsObservation || !scope) return () => {};
        return observeProjectSessionDefaults(scope, selected, listener).release;
    }, [needsObservation, scope, selected]);
    const readSnapshot = React.useCallback(() => needsObservation
        ? findProjectSessionDefaultsObservation(scope, inputKey)?.read() ?? EMPTY_PROJECT_SESSION_DEFAULTS
        : EMPTY_PROJECT_SESSION_DEFAULTS, [needsObservation, scope, inputKey]);
    const snapshot = React.useSyncExternalStore(subscribe, readSnapshot, readSnapshot);
    const refresh = React.useCallback(async () => {
        if (input.demanded) await findProjectSessionDefaultsObservation(scope, inputKey)?.refresh();
    }, [input.demanded, scope, inputKey]);
    const applyPersonalDefaultsReceipt = React.useCallback((row: ProjectSessionDefaultsRowV1) => {
        findProjectSessionDefaultsObservation(scope, inputKey)?.applyPersonalDefaultsReceipt(row);
    }, [scope, inputKey]);
    const applySourceReceipt = React.useCallback((result: Extract<ProjectSourcesUpdateOutputV1, { ok: true }>) => {
        findProjectSessionDefaultsObservation(scope, inputKey)?.applySourceReceipt(result);
    }, [scope, inputKey]);
    const visible: ProjectSessionDefaultsSnapshot = !input.demanded ? EMPTY_PROJECT_SESSION_DEFAULTS : resolution.kind !== 'bound'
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
