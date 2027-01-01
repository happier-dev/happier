import * as React from 'react';
import type { OpenProjectResultV1 } from '@happier-dev/protocol/projects/openProjectV1';
import type { OpenProjectDraftSelectionV1 } from '@happier-dev/protocol/projects/openProjectDraftV1';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { useOpenProject } from '../useOpenProject';
import { createProjectOpenController, type ProjectOpenController } from './projectOpenController';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveServerScopedMachine, subscribeServerScopedMachineReadableTransitions } from '@/sync/domains/machines/resolveServerScopedMachine';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { storage } from '@/sync/domains/state/storage';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import type { ProjectAttachedDashboardSelection } from '../detail/projectRouteState';
import { getSessionDraftSnapshot, subscribeSessionDraft, writeProjectOpenDraft, flushSessionDraftLocally, flushProjectOpenDraftForAdmission,
    captureSessionDraftCurrentness } from '@/sync/ops/sessionDrafts/sessionDraftRepository';

export type UseProjectOpenOptions = Readonly<{
    scope: ServerAccountScope;
    captureLifetime: () => ServerAccountScopeLifetime | null;
    checkouts: readonly WorkspaceRefV1[];
    draftId: string;
    initialDraft?: OpenProjectDraftSelectionV1;
    seedIfMissing?: boolean;
    attachedDashboard?: ProjectAttachedDashboardSelection;
    /** "Use for this project": the opened checkout's Scripts page reviews this Source's shared setup. */
    sharedSetupSourceId?: string | null;
    onOpened?: (result: Extract<OpenProjectResultV1, { kind: 'opened' }>) => void;
    /** Return the admitted checkout to a containing chooser instead of focusing its Project. */
    onSelected?: (result: Extract<OpenProjectResultV1, { kind: 'opened' }>) => void;
}>;

/** A mounted client may focus an accepted leaf; the Action itself never focuses one. */
export function useProjectOpen(options: UseProjectOpenOptions) {
    const openExistingProject = useOpenProject();
    const checkoutsRef = React.useRef(options.checkouts);
    checkoutsRef.current = options.checkouts;
    const [focusUnavailable, setFocusUnavailable] = React.useState(false);
    const onOpenedRef = React.useRef(options.onOpened);
    const onSelectedRef = React.useRef(options.onSelected);
    const attachedDashboardRef = React.useRef(options.attachedDashboard);
    const sharedSetupRef = React.useRef(options.sharedSetupSourceId);
    const openExistingRef = React.useRef(openExistingProject);
    onOpenedRef.current = options.onOpened;
    onSelectedRef.current = options.onSelected;
    attachedDashboardRef.current = options.attachedDashboard;
    sharedSetupRef.current = options.sharedSetupSourceId;
    openExistingRef.current = openExistingProject;
    const controller = React.useMemo<ProjectOpenController>(() => createProjectOpenController({
            initialDraft: options.initialDraft, seedIfMissing: options.seedIfMissing, scope: options.scope, draftId: options.draftId,
            repository: { getSessionDraftSnapshot, subscribeSessionDraft, writeProjectOpenDraft, flushSessionDraftLocally, flushProjectOpenDraftForAdmission,
                captureSessionDraftCurrentness },
            executor: createDefaultActionExecutor(), captureLifetime: options.captureLifetime,
            getCheckouts: () => checkoutsRef.current,
            getMachineHomeDir: machineId => resolveServerScopedMachine(storage.getState(), options.scope.serverId, machineId)?.metadata?.homeDir,
            onOpened: async (result, isCurrent, lifetime) => {
                if (onSelectedRef.current) {
                    if (isCurrent()) onSelectedRef.current(result);
                    return;
                }
                // The accepting host Open already listed the Project for its requester (owner 11-08).
                if (!isCurrent()) return;
                const attachedDashboard = attachedDashboardRef.current;
                // The person picked this checkout for the setup, whatever Source or folder Open admitted it from.
                const sharedSetupSourceId = sharedSetupRef.current;
                const focused = await openExistingRef.current(result.workspace.workspaceId, {
                    serverId: result.workspace.serverId, workspaceAddress: result.workspace, activeRootPath: result.directory,
                    accepted: { lifetime, isCurrent },
                    // The chooser can change Sources; carry this intent only for the Source actually accepted by Open.
                    ...(attachedDashboard && result.facts?.source?.sourceId === attachedDashboard.sourceId ? { attachedDashboard } : {}),
                    ...(sharedSetupSourceId ? { sharedSetupSourceId } : {}),
                });
                if (!isCurrent()) return;
                setFocusUnavailable(!focused);
                if (focused) onOpenedRef.current?.(result);
            },
        }), [options.scope.serverId, options.scope.accountId, options.draftId, options.captureLifetime]);
    const snapshot = React.useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
    React.useEffect(() => () => controller.cancel(), [controller]);
    const { result } = snapshot;
    const waitingMachineId = result && 'ok' in result && result.errorCode === 'recipient_key_pending'
        && result.effectAttempted === false ? snapshot.draft?.machineId : undefined;
    const { serverId } = options.scope;
    React.useEffect(() => {
        if (!waitingMachineId) return;
        return subscribeServerScopedMachineReadableTransitions(storage.getState, [{ serverId, machineId: waitingMachineId }], () => {
            if (controller.getSnapshot().result === result) {
                fireAndForget(controller.submit(), { tag: 'projects.open' });
            }
        });
    }, [controller, result, serverId, waitingMachineId]);
    return { ...snapshot, focusUnavailable, waitingForMachineKey: Boolean(waitingMachineId),
        setDraft: controller.setDraft, submit: controller.submit, check: controller.check, cancel: controller.cancel };
}
