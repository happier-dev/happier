import * as React from 'react';

import type { WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';

import type { AuthoringComposerScope } from '@/components/sessions/authoring/ScopedAuthoringComposer';
import type { SessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { useSessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/useSessionAuthoringControlFacts';
import { useActiveServerAccountScope, useServerScopedMachine } from '@/sync/domains/state/storage';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';
import type { EntityDragScopeV1 } from '@happier-dev/protocol/plugins/ui';
import type { WorkflowExistingSessionOption } from '@/sync/domains/workflows/workflowAuthoring';
import { useModelCatalogMachineId } from '@/components/sessions/modelPicker/useModelCatalogMachineId';
import { useWorkflowExistingSessionOptions } from './useWorkflowExistingSessionOptions';
import { useEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropHooks';
import { entityDragScopesEqualV1 } from '@happier-dev/protocol/plugins/ui/entityDragDrop';

export type WorkflowAuthoringHostContext = Readonly<{
    /** Option sources for the shared Session-authoring controls. */
    authoringFacts: SessionAuthoringControlFacts;
    /** Where every step prompt resolves references, files and attachments. */
    composerScope: AuthoringComposerScope;
    /**
     * Existing Sessions a step may continue: the canonical Automation Session
     * candidacy, each with the exact Machine the canonical target owner reads
     * for it. Once this workflow's Machine is known, only Sessions on that
     * Machine are offered, because the coordinator refuses any other.
     */
    existingSessions: readonly WorkflowExistingSessionOption[];
    sessionOptionsStatus: ReturnType<typeof useWorkflowExistingSessionOptions>['sessionOptionsStatus'];
    retrySessionOptions: () => void;
    /** Every continuable Session on any Machine: what the Session drop target resolves against. */
    sessionDropCandidates: readonly WorkflowExistingSessionOption[];
    sessionBindingScope: EntityDragScopeV1 | null;
    /** Balanced mount/cleanup notifications from this editor's open continuation controls. */
    onSessionOptionsDemandChange: (demanded: boolean) => void;
}>;

/** The shared Agent picker reads its catalog from the place being edited or reviewed. */
export function useWorkflowAuthoringFacts(params: Readonly<{
    machineId: string | null;
    serverId: string | null;
    directory: string | null;
    presetId: string | null;
}>): SessionAuthoringControlFacts {
    const { machineId, serverId, directory, presetId } = params;
    const modelMachineId = useModelCatalogMachineId(serverId, machineId, presetId);
    return useSessionAuthoringControlFacts({ machineId, serverId, directory, forWorkflowStep: true,
        ...(presetId === null ? {} : { modelMachineId }) });
}

/**
 * The one adapter every Workflow editor host uses to supply the controlled
 * editor with its host-owned context.
 *
 * The editor body is deliberately controlled: it reads no store and resolves no
 * catalog, so a host that contributes nothing leaves the Agent picker with no
 * options while the strict Workflow schema still requires an effective Agent,
 * and leaves every step prompt without reference or attachment scope. Both
 * facts come from the same place — the exact Machine this workflow runs on —
 * so one adapter resolves them together and all three hosts consume it rather
 * than each assembling its own.
 *
 * A captured Session keeps its own exact Session scope: it is a genuine live
 * context, not a Machine substitute.
 */
export function useWorkflowAuthoringHost(params: Readonly<{
    /** Present only for a Session-origin draft that captured its Session. */
    capturedSession?: Readonly<{ sessionId: string; serverId?: string | null }> | undefined;
    projectTarget: WorkflowAuthoringTarget | null | undefined;
    serverId: string | null;
}>): WorkflowAuthoringHostContext {
    const { capturedSession, serverId } = params;
    const machineId = params.projectTarget?.machineId ?? null;
    const activeScope = useActiveServerAccountScope();
    const accountLifetime = useWorkflowAccountLifetime();
    const scope = accountLifetime === undefined ? activeScope : accountLifetime?.scope ?? null;
    const sessionBindingScope = scope?.serverId === serverId ? scope : null;
    const directory = typeof params.projectTarget?.directory === 'string' ? params.projectTarget.directory : null;
    const machine = useServerScopedMachine(serverId, machineId);
    const machineHomeDir = machine?.metadata?.homeDir ?? null;

    const placement = params.projectTarget && 'sessionPlacement' in params.projectTarget ? params.projectTarget.sessionPlacement : undefined;
    const presetId = placement?.kind === 'preset' ? placement.presetId : null;
    const authoringFacts = useWorkflowAuthoringFacts({ machineId, serverId, directory, presetId });

    const [sessionChooserCount, setSessionChooserCount] = React.useState(0);
    const onSessionOptionsDemandChange = React.useCallback((demanded: boolean) => {
        setSessionChooserCount(count => count + (demanded ? 1 : -1));
    }, []);
    const dragRuntime = useEntityDragDropRuntime();
    // Subscribe only to the semantic intent bit, never pointer frames or the full drag snapshot.
    const readSessionDragDemand = React.useCallback(() => {
        const snapshot = dragRuntime.getSnapshot();
        return snapshot.phase === 'carrying' && snapshot.item?.kind === 'session'
            && sessionBindingScope !== null && entityDragScopesEqualV1(snapshot.item.scope, sessionBindingScope);
    }, [dragRuntime, sessionBindingScope]);
    const sessionDragDemand = React.useSyncExternalStore(dragRuntime.subscribe, readSessionDragDemand, readSessionDragDemand);
    const { existingSessions, sessionDropCandidates, sessionOptionsStatus, retrySessionOptions } = useWorkflowExistingSessionOptions({
        serverId, machineId, enabled: sessionChooserCount > 0 || sessionDragDemand,
    });

    const capturedSessionId = capturedSession?.sessionId ?? null;
    const capturedServerId = capturedSession?.serverId ?? null;
    const runsOnPreset = presetId !== null;
    const composerScope = React.useMemo<AuthoringComposerScope>(() => ({
        ...(capturedSessionId === null
            ? { kind: 'machine', machineId, serverId, directory, machineHomeDir }
            : { kind: 'session', sessionId: capturedSessionId, serverId: capturedServerId }),
        ...(runsOnPreset ? { runsOnPreset } : {}),
    }), [capturedServerId, capturedSessionId, directory, machineHomeDir, machineId, runsOnPreset, serverId]);

    return React.useMemo(
        () => ({ authoringFacts, composerScope, existingSessions, sessionDropCandidates, sessionOptionsStatus, retrySessionOptions, sessionBindingScope, onSessionOptionsDemandChange }),
        [authoringFacts, composerScope, existingSessions, sessionDropCandidates, sessionOptionsStatus, retrySessionOptions, sessionBindingScope, onSessionOptionsDemandChange],
    );
}
