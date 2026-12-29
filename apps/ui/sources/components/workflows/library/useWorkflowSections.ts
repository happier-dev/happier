import { registerWorkflowSectionsResetForTests } from './workflowLibraryReads';
import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS } from '@happier-dev/protocol/sessions/organization/constants';
import { Modal } from '@/modal';
import { SessionSectionResultV1Schema } from '@happier-dev/protocol/actions/sessionFolders';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { createSessionFolderWithPrompt } from '@/components/sessions/organization/sessionSectionEditing';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { projectSessionOrganizationFolders } from '@/sync/domains/session/organization/projection';
import { projectSessionOrganizationSections } from '@/sync/domains/session/organization/sections';
import { getStorage, useStorage } from '@/sync/domains/state/storageStore';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { fetchAndApplySessionOrganizationSnapshot } from '@/sync/ops/sessionOrganization/fetchSessionOrganizationSnapshot';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { t } from '@/text';

async function readWorkflowSections(
    lifetime: ServerAccountScopeLifetime,
    assignmentIds?: readonly string[],
    signal?: AbortSignal,
) {
    const account = await captureLazyActionAccountContext(lifetime.scope.serverId, signal, undefined, lifetime.scope);
    try {
        await fetchAndApplySessionOrganizationSnapshot({
            credentials: account.credentials, serverId: account.serverId, requestAtEndpoint: account.request,
            request: assignmentIds === undefined ? { entityKind: 'workflow', includeAllFolderAssignments: true, includeFolders: true }
                : { entityKind: 'workflow', assignmentEntityIds: [...assignmentIds], includeFolders: false },
            shouldContinue: () => lifetime.isCurrent() && !signal?.aborted,
        });
    } finally {
        account.dispose();
    }
}

type WorkflowSectionsTracker = {
    lifetime: ServerAccountScopeLifetime;
    status: 'loading' | 'settled' | 'failed';
    stale: false | 'all' | Set<string>;
    readerCount: number;
    pending: { controller: AbortController; ids?: readonly string[] } | undefined;
    unsubscribe: (() => void) | null;
    retirement: Readonly<{ dispose(): void }> | null;
};

const workflowSectionsByServerId = new Map<string, WorkflowSectionsTracker>();

function disposeSectionsTracker(serverId: string, entry: WorkflowSectionsTracker): void {
    entry.retirement?.dispose();
    entry.retirement = null;
    entry.pending?.controller.abort();
    entry.pending = undefined;
    entry.unsubscribe?.();
    entry.unsubscribe = null;
    if (workflowSectionsByServerId.get(serverId) === entry) {
        workflowSectionsByServerId.delete(serverId);
    }
}

export function resetWorkflowSectionsForTests(): void {
    for (const [serverId, entry] of [...workflowSectionsByServerId.entries()]) {
        disposeSectionsTracker(serverId, entry);
    }
    workflowSectionsByServerId.clear();
}
registerWorkflowSectionsResetForTests(resetWorkflowSectionsForTests);

/** Shared demand and retained Account assignments for saved workflows. */
export function useWorkflowFolderAssignments(lifetime: ServerAccountScopeLifetime | null, demanded: boolean) {
    const serverId = lifetime?.scope.serverId ?? null;
    const store = getStorage();
    const assignmentsScope = React.useMemo(
        () => ({ organizationWorkflowFolderAssignmentsByServerId: serverId === null ? ([] as readonly string[]) : ([serverId] as const) }),
        [serverId],
    );
    const assignments = useStorage(state => serverId === null ? undefined : state.organizationWorkflowFolderAssignmentsByServerId[serverId], assignmentsScope);
    React.useEffect(() => {
        if (!demanded || !lifetime) return;
        const activeServerId = lifetime.scope.serverId;
        const existing = workflowSectionsByServerId.get(activeServerId);
        if (existing && existing.lifetime !== lifetime) {
            disposeSectionsTracker(activeServerId, existing);
        }
        let entry = workflowSectionsByServerId.get(activeServerId);
        if (!entry) {
            entry = {
                lifetime,
                status: 'loading',
                stale: 'all',
                readerCount: 0,
                pending: undefined,
                unsubscribe: null,
                retirement: null,
            };
            workflowSectionsByServerId.set(activeServerId, entry);
        }
        const tracker = entry;
        const refresh = (changedIds?: readonly string[]) => {
            if (!lifetime.isCurrent()) return;
            const haveAssignments = store.getState().organizationWorkflowFolderAssignmentsByServerId[activeServerId] !== undefined;
            let changed: readonly string[] | undefined;
            if (changedIds && haveAssignments && tracker.stale !== 'all' && (!tracker.pending || tracker.pending.ids)) {
                const combined = [...new Set([...(tracker.pending?.ids ?? []), ...changedIds])];
                if (combined.length <= SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS) changed = combined;
            }
            tracker.pending?.controller.abort();
            const attempt = { controller: new AbortController(), ids: changed };
            tracker.pending = attempt;
            tracker.stale = false;
            void readWorkflowSections(lifetime, changed, attempt.controller.signal).then(() => {
                if (tracker.pending === attempt && !attempt.controller.signal.aborted && lifetime.isCurrent()) {
                    tracker.status = 'settled';
                }
            }).catch(() => {
                // Keep admitted memberships. Move offers retry if no snapshot has settled.
                if (tracker.pending === attempt && !attempt.controller.signal.aborted) {
                    tracker.status = 'failed';
                    tracker.stale = 'all';
                }
            }).finally(() => {
                if (tracker.pending === attempt) tracker.pending = undefined;
            });
        };
        if (tracker.unsubscribe === null) {
            tracker.unsubscribe = subscribeHomeAccountChange(event => {
                const changes = event.workflowSectionChanges;
                const full = event.entityIds === undefined || event.source === 'connected' || event.source === 'snapshot'
                    || changes === 'all' || (changes === undefined && event.entityIds.includes('session-organization'));
                const changedIds = full || changes === 'none' ? undefined : changes;
                if (!full && !changedIds) return;
                if (tracker.readerCount > 0) {
                    refresh(changedIds);
                } else if (!changedIds || tracker.stale === 'all') {
                    tracker.stale = 'all';
                } else {
                    const nextStale = tracker.stale === false ? new Set<string>() : new Set(tracker.stale);
                    for (const id of changedIds) nextStale.add(id);
                    tracker.stale = nextStale;
                }
            }, { serverIds: [activeServerId], reconnect: 'refresh', includeCatchUpPending: 'recovery' });
            tracker.retirement = lifetime.onRetire(() => disposeSectionsTracker(activeServerId, tracker));
        }
        tracker.readerCount += 1;
        const haveAssignments = store.getState().organizationWorkflowFolderAssignmentsByServerId[activeServerId] !== undefined;
        const pendingStale = tracker.stale;
        if (!haveAssignments || (tracker.status !== 'settled' && !tracker.pending) || pendingStale === 'all') {
            refresh();
        } else if (pendingStale instanceof Set && pendingStale.size > 0) {
            refresh([...pendingStale]);
        }
        return () => {
            tracker.readerCount = Math.max(0, tracker.readerCount - 1);
            if (tracker.readerCount === 0 && tracker.pending) {
                tracker.stale = 'all';
                tracker.pending.controller.abort();
                tracker.pending = undefined;
            }
        };
    }, [demanded, lifetime, store]);

    return assignments;
}

/** Workflow memberships in the same Account sections used by Sessions. */
export function useWorkflowSections(focused: boolean, lifetime: ServerAccountScopeLifetime | null, ids: readonly string[]) {
    const serverId = lifetime?.scope.serverId ?? null;
    const store = getStorage();
    const foldersById = useStorage(useShallow(state => serverId === null
        ? null
        : projectSessionOrganizationFolders(state.sessionOrganizationFoldersByFolderKey, serverId)));
    const assignments = useWorkflowFolderAssignments(lifetime, focused && ids.length > 0);
    const sections = React.useMemo(() => serverId === null || foldersById === null
        ? []
        : projectSessionOrganizationSections(serverId, { foldersById }), [serverId, foldersById]);
    const { executeForPresentation, executeValue } = useMountedActionExecution(lifetime?.scope);
    const assignmentFor = React.useCallback((id: string) => assignments === undefined ? undefined
        : Object.hasOwn(assignments, id) ? assignments[id] ?? null : null, [assignments]);
    const moveWorkflow = useEventCallback(async (id: string, sourceLabel: string) => {
        if (!serverId || !lifetime?.isCurrent()) return;
        let current = assignmentFor(id);
        if (current === undefined) {
            const retry = await Modal.confirm(t('sessionsList.moveToFolder'), t('common.unavailable'), { confirmText: t('common.retry') });
            if (!retry || !lifetime.isCurrent()) return;
            await readWorkflowSections(lifetime);
            if (!lifetime.isCurrent()) return;
            const refreshed = store.getState().organizationWorkflowFolderAssignmentsByServerId[serverId];
            if (refreshed === undefined) return;
            current = Object.hasOwn(refreshed, id) ? refreshed[id] ?? null : null;
        }
        const { openSessionFolderSelection } = await import('@/components/sessions/organization/SessionFolderSelection');
        const selected = await openSessionFolderSelection({
            sourceLabel, serverId, entityKind: 'workflow',
            sections: projectSessionOrganizationSections(serverId, {
                foldersById: projectSessionOrganizationFolders(store.getState().sessionOrganizationFoldersByFolderKey, serverId),
            }),
            value: current === null ? null : { serverId, sectionId: current },
            unassignedLabel: t('common.none'),
            onCreate: () => createSessionFolderWithPrompt(async (name) => {
                if (!lifetime.isCurrent()) return null;
                const created = SessionSectionResultV1Schema.parse(await executeValue('session.folders.create', { name }));
                return { serverId, sectionId: created.folder.folderId };
            }),
        });
        if (selected === undefined || !lifetime.isCurrent()) return;
        const outcome = await executeForPresentation('session.folder.set', {
            entityKind: 'workflow', entityId: id, folderId: selected?.sectionId ?? null,
        });
        if (outcome && !outcome.ok) {
            alertActionExecutionFailure(outcome, {
                closedCodesOnly: true,
                fallbackMessage: t(outcome.errorCode === 'invalid-request' ? 'entityDragDrop.reasons.gone' : 'common.requestFailed'),
            });
        }
    });
    const [, move] = useHappyAction(moveWorkflow);
    // "New section" from the View menu (scene 8): the same naming prompt and Action the move's own "New section" uses.
    const createSection = useEventCallback(async () => {
        if (!lifetime?.isCurrent()) return;
        await createSessionFolderWithPrompt(async (name) => {
            if (lifetime.isCurrent()) await executeValue('session.folders.create', { name });
        });
    });
    const [, create] = useHappyAction(createSection);
    return React.useMemo(() => ({ sections, assignmentFor, move, create }), [sections, assignmentFor, move, create]);
}
