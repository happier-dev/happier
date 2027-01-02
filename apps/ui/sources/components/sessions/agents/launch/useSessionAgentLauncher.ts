import { prepareExecutionRunLauncherDraft } from '@/components/sessions/runs/launcher/prepareExecutionRunLauncherDraft';
import * as React from 'react';
import type { WorkflowPluginSourceV1 } from '@happier-dev/protocol/workflows/workflowPluginSourceContractV1';

import { executionRunLauncherDraftKey } from './agentStartDrafts';
import { useSessionAgentStartOpener } from './useSessionAgentStartOpener';
import {
    createExecutionRunLauncherDetailsTab,
    createInteractiveExecutionRunDraftDetailsTab,
    type ExecutionRunStartPreset,
    resolveExecutionRunLauncherIntents,
    EXECUTION_RUN_LAUNCH_INTENTS,
    type ExecutionRunIntent,
} from '@/components/sessions/runs/launcher/executionRunLauncherModel';
import {
    createSessionSubagentLaunchDetailsTab,
    useSessionSubagentPluginTranslation,
} from '@/agents/registry/sessionSubagentUiBehavior';
import {
    useSessionExecutionRunLaunchability,
    type SessionExecutionRunLaunchUnavailableReason,
} from '@/hooks/session/useSessionExecutionRunLaunchability';
import { resolveExecutionRunAvailableBackends } from '@/sync/domains/executionRuns/resolveExecutionRunAvailableBackends';
import { isForeignMachineRestricted } from '@/sync/domains/machines/canManageMachine';
import { resolveMachineTerminalTargetForSessionFromState } from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { resolveSessionActionDefaultBackend, resolveSessionActionDefaultTargetKey } from '@/sync/domains/session/resolveSessionActionDefaultBackend';
import { getStorage } from '@/sync/domains/state/storage';
import { getSessionDraftSnapshot, readSessionLauncherDraftPreviewFromDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { resolveMachineForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';
import { inheritsSessionTeamSignIn } from '@/components/sessions/runs/launcher/inheritedRunSelection';
import { isSessionAccessRecipient } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import type { SessionSubagent } from '@/sync/domains/session/subagents/types';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useSessionViewerSourceAccountLifetime } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import type { DetailsTab } from '@/components/appShell/panes/model/appPaneReducer';
import type { WorkflowStartSource } from '@/components/workflows/run/workflowStartDetailsModel';
import type { WorkflowStartPlacement, WorkflowStartReference } from '@/components/workflows/run/WorkflowStartPicker';

import { useSessionBuiltinWorkflowStart } from './useSessionBuiltinWorkflowStart';

export type SessionAgentLauncher = Readonly<{
    workflowRepository?: Readonly<{ sessionId: string; lifetime: ServerAccountScopeLifetime }>;
    /** `null` when agents can start here; otherwise why they cannot (said, never silently hidden). */
    unavailableReason: SessionExecutionRunLaunchUnavailableReason | null;
    /** The asks this Session's backends can take (all three while they are still loading). */
    intents: readonly ExecutionRunIntent[];
    /** The Agents that can take work here, for their marks (empty while backends load). */
    agentIds: readonly string[];
    openConversation: () => void;
    /**
     * The composer-first start for an ask; no intent is "Advanced…" (a review with every choice). A
     * preset starts it with a role (Second opinion: a review run by `second_opinion`).
     */
    openRun: (intent?: ExecutionRunIntent, preset?: ExecutionRunStartPreset, seed?: Parameters<typeof prepareExecutionRunLauncherDraft>[0]) => void;
    /** Starts one of FIN's built-in workflows from this Session (its machine and folder). */
    startBuiltinWorkflow: (workflowId: string) => void;
    /** Starts a read-only plugin catalog source through that same Session start owner. */
    startPluginWorkflow: (source: WorkflowPluginSourceV1) => void;
    /** Opens the chosen saved or catalog reference in the shared contextual Start body, named after it. */
    startWorkflow: (reference: WorkflowStartReference | WorkflowStartSource, placement?: WorkflowStartPlacement) => void;
    /** Shows a Details tab where the person will see it (beside the Session, or the phone's Details). */
    openDetails: (tab: DetailsTab) => void;
    /** Brings an unsent start back in the same contextual Details destination. */
    openStartDraft: (tab: DetailsTab) => void;
    /** The Agent's own launch surface (a team, a teammate), when it contributes one. */
    providerLaunch: Readonly<{ title: string; subtitle: string | null; open: () => void }> | null;
}>;

/**
 * Somebody else's Restricted computer gets nothing of this person's Account through a Run inside their Session; a
 * background Run there, in the Session's folder, brings its own sign-in. A Run on the Session's Team sign-in needs none
 * of this, and text already written for the Session stays in its own draft.
 */
function readBackgroundRunWorkspace(session: Session | null, scope: ServerAccountScope | undefined,
    intent: ExecutionRunIntent | null): Readonly<{ machineId: string; cwd: string }> | null {
    if (!session || !scope || isSessionAccessRecipient(session.access, session.accessLevel)) return null;
    const state = getStorage().getState();
    const target = resolveMachineTerminalTargetForSessionFromState({ state, sessionId: session.id, serverId: scope.serverId });
    if (!target?.basePath || !isForeignMachineRestricted(resolveMachineForActiveServerFromState(state, target.machineId, scope), scope.accountId)
        || inheritsSessionTeamSignIn(session)) return null;
    const draft = getSessionDraftSnapshot(scope, { kind: 'session', sessionId: session.id })?.document;
    return readSessionLauncherDraftPreviewFromDraft(draft, executionRunLauncherDraftKey({ intent })) ? null
        : { machineId: target.machineId, cwd: target.basePath };
}

function readSessionAgentTargetKey(session: Session | null): string | null {
    return resolveSessionActionDefaultTargetKey(resolveSessionActionDefaultBackend({ session }));
}

/** One command for Agents starts; the Details owner chooses their responsive placement. */
export function useSessionAgentLauncher(params: Readonly<{
    sessionId: string;
    serverId?: string | null;
    scopeId: string;
    session: Session | null;
    subagents: readonly SessionSubagent[];
}>): SessionAgentLauncher {
    const openStart = useSessionAgentStartOpener();
    const { launchUnavailableReason, executionRunsBackends } = useSessionExecutionRunLaunchability(
        params.sessionId,
        params.session,
        params.serverId,
    );
    const { sessionId, serverId } = params;
    const lifetime = useSessionViewerSourceAccountLifetime();
    const resolvePluginTranslation = useSessionSubagentPluginTranslation(params.session, lifetime?.scope ?? null);

    const recipient = params.session !== null && isSessionAccessRecipient(params.session.access, params.session.accessLevel);
    const intents = React.useMemo(() => {
        // A colleague continues with the Session's own Agent; these asks choose one, which only the owner can.
        if (recipient) return [];
        // Before the Machine reports its backends, the launcher can still explain what's available.
        return executionRunsBackends == null
            ? EXECUTION_RUN_LAUNCH_INTENTS
            : resolveExecutionRunLauncherIntents(executionRunsBackends);
    }, [executionRunsBackends, recipient]);

    const agentIds = React.useMemo(
        () => resolveExecutionRunAvailableBackends(executionRunsBackends, ''),
        [executionRunsBackends],
    );

    const openDetails = React.useCallback((tab: DetailsTab) => {
        openStart(params.scopeId, tab);
    }, [openStart, params.scopeId]);

    const openConversation = React.useCallback(() => {
        const detachedWorkspace = readBackgroundRunWorkspace(params.session, lifetime?.scope, null);
        openDetails(createInteractiveExecutionRunDraftDetailsTab(detachedWorkspace
            ? { detachedWorkspace, preferredAgentTargetKey: readSessionAgentTargetKey(params.session) } : undefined));
    }, [lifetime?.scope, openDetails, params.session]);

    const openRun = React.useCallback<SessionAgentLauncher['openRun']>((intent, preset, seed) => {
        const detachedWorkspace = intent === 'delegate' && !preset && !seed
            ? readBackgroundRunWorkspace(params.session, lifetime?.scope, intent) : null;
        openDetails(detachedWorkspace ? createInteractiveExecutionRunDraftDetailsTab({ detachedWorkspace, task: true,
            preferredAgentTargetKey: readSessionAgentTargetKey(params.session) })
            : seed ? prepareExecutionRunLauncherDraft(seed) : createExecutionRunLauncherDetailsTab(intent, preset));
    }, [lifetime?.scope, openDetails, params.session]);

    const openStartDraft = openDetails;

    const startCatalogWorkflow = useSessionBuiltinWorkflowStart({ sessionId, serverId, scopeId: params.scopeId });

    const providerTab = React.useMemo(
        () => createSessionSubagentLaunchDetailsTab({
            session: params.session,
            subagents: params.subagents,
            accountScope: lifetime?.scope ?? null,
            resolvePluginTranslation,
        }),
        [lifetime?.scope, params.session, params.subagents, resolvePluginTranslation],
    );
    const providerLaunch = React.useMemo(() => (providerTab
        ? { title: providerTab.title, subtitle: providerTab.subtitle ?? null, open: () => openDetails(providerTab) }
        : null), [openDetails, providerTab]);

    return React.useMemo(() => ({
        ...(lifetime ? { workflowRepository: { sessionId, lifetime } } : {}),
        unavailableReason: launchUnavailableReason,
        intents,
        agentIds,
        openConversation,
        openRun,
        openDetails,
        openStartDraft,
        providerLaunch,
        startBuiltinWorkflow: startCatalogWorkflow,
        startPluginWorkflow: startCatalogWorkflow,
        startWorkflow: startCatalogWorkflow,
    }), [openDetails, openStartDraft, agentIds, intents, launchUnavailableReason, openConversation, openRun, providerLaunch, startCatalogWorkflow, lifetime, sessionId]);
}
