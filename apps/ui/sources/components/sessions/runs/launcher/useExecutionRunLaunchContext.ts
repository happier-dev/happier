import * as React from 'react';
import { sessionExecutionRunStart, type SharedSessionRunDraftStart } from '@/sync/ops/sessionExecutionRuns';
import { readReviewLauncherReviewers, readReviewLauncherEngineIds } from './reviewLauncherSelection';
import { randomUUID } from '@/platform/randomUUID';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { ExecutionRunStartFailureDetailsV1Schema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { UiActionSentRequest } from '@/sync/api/externalActionAccountTransport';
import { isFailureToReachHome, readActionExecutionFailureRecord } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { wakeUiManagedMachineForRunLaunch } from '@/sync/ops/actions/managedMachineWakePreparation';
import { isActionOutcomeUnknownErrorCodeV1, parseActionExecuteFailure, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { buildBackendTargetKeyV2, readBackendTargetRefV2, PersistedBackendTargetRefV2Schema, type PersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { ExecutionRunLaunchOrigin } from '@happier-dev/protocol/execution/runs/startRequest';
import { resolveReviewEngineTarget } from '@/sync/domains/reviews/reviewEngineCatalog';
import { getEnabledAgentIds } from '@/agents/catalog/enabled';
import { useResumeCapabilityOptions } from '@/agents/hooks/useResumeCapabilityOptions';
import { useSessionMachineReachability } from '@/components/sessions/model/useSessionMachineReachability';
import { useMachinePresenceSummary } from '@/components/sessions/model/useMachinePresenceSummary';
import { useSessionStartMachineTarget } from '@/components/sessions/model/useSessionStartMachineTarget';
import { useSessionViewShellSession } from '@/components/sessions/shell/sessionViewStableSession';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { resolveSessionActionDefaultBackend, resolveSessionActionDefaultTarget } from '@/sync/domains/session/resolveSessionActionDefaultBackend';
import { storage } from '@/sync/domains/state/storage';
import { resolveMachineForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';
import { useScopedAccountSettingsValues } from '@/sync/store/settingsReadHooks';
import { readAccountSettingsForScope } from '@/sync/domains/state/accountSettingsPersistence';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { useProfileCatalog } from '@/sync/store/useProfileCatalog';
import { useAcpCatalog } from '@/sync/store/useAcpCatalog';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useDetachedExecutionRunProtocolSupport } from './useDetachedExecutionRunProtocolSupport';
import { admitExecutionRunLaunchTarget, isExecutionRunSessionProfileReady } from './executionRunLaunchAdmission';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readAppliedModelSelection } from '@/sync/domains/models/describeEffectiveModelMode';
import { resolveSessionModelSelectionDisposition } from '@/sync/domains/models/resolveSessionModelSelectionDisposition';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams';
import { sessionModelSelectionKey } from '@/components/sessions/modelPicker/sessionModelSelectionKey';
import { resolveSessionModelLabel } from '@/sync/domains/models/modelOptions';
import type { ProviderBoundModelRef } from '@happier-dev/protocol/providers/model-selection';
import { readSessionConnectedServiceBindings } from '@/sync/domains/connectedServices/readSessionConnectedServiceBindings';
import { readSessionProviderBindingMetadataV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { readProviderConnectionRouteSource, resolveSessionRoutePresentation } from '@/providers/session/resolveSessionRoutePresentation';
import { useProviderSettings } from '@/providers/hooks/useProviderSettings';
import { useExecutionRunSourceLabel } from '@/components/sessions/runs/useExecutionRunSourceLabel';
import { readSessionOptionValues } from '@/sync/domains/models/modelOptions';
import { projectExecutionRunResolvedSelection } from '@happier-dev/protocol/execution/runs/requestedConfiguration';
import { resolveConnectedServicesAuthLabel } from '@/components/settings/connectedServices/model/resolveConnectedServicesAuthLabel';
import { t } from '@/text';

import { isSessionAccessRecipient } from '@/sync/engine/sessions/normalizeSessionAccessProjection';

const LAUNCH_SETTINGS_KEYS = ['backendEnabledByTargetKey', 'secrets', 'executionRunsNotifyParentOnCompletionDefault'] as const;

/** Exact Account, Session and Machine admission shared by every Run launcher presentation. */
export function useExecutionRunLaunchContext(sessionId: string | null, serverId: string | null,
    workspace?: Readonly<{ machineId: string; cwd: string }>, detachedProtocolRequired = sessionId === null) {
    const storedSession = useSessionViewShellSession(sessionId ?? '', serverId);
    const session = sessionId ? storedSession : null;
    const recipient = session !== null && isSessionAccessRecipient(session.access, session.accessLevel);
    const machineSessionId = recipient ? '' : sessionId ?? '';
    const executorOptions = React.useMemo(() => ({ resolveServerIdForSessionId: () => serverId }), [serverId]);
    const executor = useMountedActionExecution(serverId, { executorOptions });
    const accountBinding = executor.binding;
    const settingsScope = accountBinding?.isCurrent() ? accountBinding.scope : null;
    const { settings: exactSettings } = useScopedAccountSettingsValues(settingsScope,
        LAUNCH_SETTINGS_KEYS, { requireAccepted: true });
    const profileCatalog = useProfileCatalog(accountBinding?.scope);
    const profileCatalogReady = isExecutionRunSessionProfileReady(session, profileCatalog?.catalog);
    const { snapshot: acpCatalog } = useAcpCatalog(accountBinding?.scope ?? null);
    const acpCatalogReady = acpCatalog?.catalog.status === 'ready' && !acpCatalog.stale;
    const acpCatalogSnapshot = acpCatalogReady ? acpCatalog.catalog : undefined;
    const readExactSettings = React.useCallback(() => {
        if (!accountBinding?.isCurrent()) return null;
        const current = storage.getState();
        return readAccountSettingsForScope({ scope: accountBinding.scope, focusedScope: current.settingsScope,
            focusedSettings: current.settings, focusedSettingsVersion: current.settingsVersion, requireAccepted: true });
    }, [accountBinding]);
    const settings = exactSettings ?? settingsDefaults;
    const enabledAgentIds = React.useMemo(() => getEnabledAgentIds({ backendEnabledByTargetKey: settings.backendEnabledByTargetKey }), [settings.backendEnabledByTargetKey]);
    const defaultBackend = React.useMemo(() => session ? resolveSessionActionDefaultBackend({ session, enabledAgentIds: recipient ? undefined : enabledAgentIds,
        fallbackAgentId: readSessionPresentationAgentId(session) }) : null, [enabledAgentIds, recipient, session]);
    const backendTarget = React.useMemo(() => resolveSessionActionDefaultTarget(defaultBackend), [defaultBackend]);
    const inheritedSelection = React.useMemo(() => {
        if (!session || !backendTarget || !defaultBackend?.defaultAgentId) return null;
        const metadata = readSessionOwnerMetadataView(session);
        const target = { agentId: defaultBackend.defaultAgentId, agentTargetKey: buildBackendTargetKeyV2(backendTarget), metadata };
        // This is presentation, not current-runner authority: the host still admits inheritance. It reads the
        // facts the Session's own model control reads, as they stand for the Session's next launch.
        const disposition = resolveSessionModelSelectionDisposition({ ...target, sessionActive: false, currentRunnerProcessIdentity: null });
        const { boundProviderModel, proposedSelectionV2, proposedIntent } = disposition;
        // Retained 0.2 metadata can carry only its legacy applied model; it cannot assert a Team source.
        const legacy = metadata?.sessionModelsV1?.activeSelectionV1 === undefined ? readAppliedModelSelection(target) : null;
        const applied = disposition.lastAppliedRouteSelection
            ? { model: disposition.lastAppliedSelection, route: disposition.lastAppliedRouteSelection }
            : legacy ? { model: legacy, route: legacy } : null;
        const chosen = proposedSelectionV2 || proposedIntent
            ? { model: disposition.proposedSelection, route: proposedIntent?.selection === null && !proposedSelectionV2 ? null : disposition.contextRouteSelection }
            : null;
        // A running Session stays on what its runner confirmed; waking a stopped one applies its own choice.
        const settled = (session.active === true ? applied ?? chosen : chosen ?? applied)
            ?? { model: disposition.reportedSelection, route: disposition.contextRouteSelection };
        return { ...settled, boundProviderModel };
    }, [session, backendTarget, defaultBackend?.defaultAgentId]);
    const inheritedModelSelection = inheritedSelection?.model ?? null;
    const inheritedRouteSelection = inheritedSelection?.route ?? null;
    const inheritedConnectedAccountModel = inheritedRouteSelection && 'source' in inheritedRouteSelection
        && inheritedRouteSelection.source === 'connected_account' ? inheritedRouteSelection : null;
    /** A Run on the Session's model also takes the options it was given, such as its thinking level. */
    const inheritedOptionValues = React.useMemo(() => session ? readSessionOptionValues(readSessionOwnerMetadataView(session)) : undefined, [session]);
    const inheritedTeamCredentialModel = React.useMemo<TeamCredentialProviderModelSelectionV1 | null>(() =>
        inheritedRouteSelection && 'source' in inheritedRouteSelection && inheritedRouteSelection.source === 'team_resource'
            ? { kind: 'team_credential_provider_model', teamId: inheritedRouteSelection.teamId,
                resourceId: inheritedRouteSelection.resourceId, expectedResourceRevision: inheritedRouteSelection.expectedResourceRevision,
                deliveryMode: inheritedRouteSelection.deliveryMode, agentTargetKey: inheritedRouteSelection.agentTargetKey,
                modelId: inheritedRouteSelection.modelId }
        : null, [inheritedRouteSelection]);
    const inheritedProviderModel = inheritedSelection?.boundProviderModel;
    /** The name the parent keeps for its Provider model, or its catalog title for one of its native models. */
    const resolveInheritedModelLabel = React.useCallback((selection: ProviderBoundModelRef | null) =>
        inheritedProviderModel && selection && sessionModelSelectionKey(inheritedProviderModel.ref) === sessionModelSelectionKey(selection)
            ? inheritedProviderModel.label
        : session && defaultBackend?.defaultAgentId && selection && selection.providerConnectionId === null && !inheritedTeamCredentialModel
            ? resolveSessionModelLabel(defaultBackend.defaultAgentId, readSessionOwnerMetadataView(session), selection.modelId)
            : null, [session, defaultBackend?.defaultAgentId, inheritedTeamCredentialModel, inheritedProviderModel]);
    const inheritedConnectedServicesSelection = React.useMemo(() => session && defaultBackend?.defaultAgentId
        ? readSessionConnectedServiceBindings({ agentId: defaultBackend.defaultAgentId, metadata: readSessionOwnerMetadataView(session) })
        : null, [session, defaultBackend?.defaultAgentId]);
    const inheritedDisplaySelection = React.useMemo(() => projectExecutionRunResolvedSelection({ source: 'inherited',
        ...(inheritedTeamCredentialModel ? { teamCredentialModel: inheritedTeamCredentialModel }
            : inheritedModelSelection ? { modelSelection: inheritedModelSelection } : {}),
        connectedServices: inheritedConnectedServicesSelection,
    }), [inheritedModelSelection, inheritedTeamCredentialModel, inheritedConnectedServicesSelection]);
    const inheritedSourceLabel = useExecutionRunSourceLabel(inheritedDisplaySelection, serverId);
    // A Session on another person's Machine never gets its runner's Provider facts; the person's own connection names it.
    const providerConnections = useProviderSettings(accountBinding?.scope ?? null).connections;
    const inheritedRoutePresentation = React.useMemo(() => {
        const bindingsByServiceId = inheritedConnectedServicesSelection?.bindingsByServiceId ?? {};
        const auth = resolveConnectedServicesAuthLabel({ supportedServiceIds: Object.keys(bindingsByServiceId), bindingsByServiceId,
            profileOptionsByServiceId: {}, bindingPresentation: 'requested', resolveServiceTitle: () => t('connectedServices.fallbackName'),
            nativeLabel: t('connectedServices.authChip.nativeLabel'),
            formatConnectedCountLabel: (count) => t('connectedServices.authChip.connectedCountLabel', { count }) });
        const provider = session ? readSessionProviderBindingMetadataV1(readSessionOwnerMetadataView(session)) : null;
        return resolveSessionRoutePresentation({ phase: 'running', selection: null, appliedSelection: inheritedRouteSelection,
            native: { label: inheritedSourceLabel ?? (auth.connectedCount > 0 ? t('common.unavailable') : auth.label), connectedCount: auth.connectedCount,
                authSource: inheritedConnectedServicesSelection === null ? 'unknown' : auth.connectedCount > 0 ? 'connected' : 'native' },
            ...(inheritedTeamCredentialModel && inheritedSourceLabel ? { teamSources: [{
                teamId: inheritedTeamCredentialModel.teamId, resourceId: inheritedTeamCredentialModel.resourceId,
                displayName: inheritedSourceLabel,
            }] } : {}),
            sources: providerConnections.map(connection => readProviderConnectionRouteSource(connection)),
            ...(provider ? { appliedProviderSource: { connectionId: provider.connectionId, ...provider.displaySnapshot } } : {}) });
    }, [session, inheritedRouteSelection, inheritedTeamCredentialModel, inheritedConnectedServicesSelection, inheritedSourceLabel, providerConnections]);
    const { target: sessionMachineTarget, startsAsleepMachine } = useSessionStartMachineTarget(machineSessionId, serverId);
    const workspaceMachine = useMachinePresenceSummary(serverId, sessionId ? null : workspace?.machineId);
    const startsDetachedMachine = sessionId === null
        && (workspaceMachine.nativeState === 'asleep' || workspaceMachine.nativeState === 'starting');
    const workspaceMachineKnown = workspaceMachine.reachability !== 'unknown' || startsDetachedMachine;
    const machineTarget = React.useMemo(() => sessionId ? sessionMachineTarget
        : workspace && workspaceMachineKnown ? { machineId: workspace.machineId, basePath: workspace.cwd } : null,
        [sessionId, sessionMachineTarget, workspace?.machineId, workspace?.cwd, workspaceMachineKnown]);
    const machineId = machineTarget?.machineId ?? null;
    /** Somebody else's Full computer gets this person's own Agent with the start, which still decides for itself. */
    const bringsOwnAgents = storage(state => {
        const machine = machineId ? resolveMachineForActiveServerFromState(state, machineId, { serverId }) : null;
        return machine?.isShared === true && machine.accessClass === 'full';
    });
    const { resumeCapabilityOptions } = useResumeCapabilityOptions({ agentId: defaultBackend?.defaultAgentId ?? null,
        machineId, serverId, accountScope: accountBinding?.scope ?? null, settings, enabled: !recipient && (session?.active === false || startsAsleepMachine) });
    const sessionReachability = useSessionMachineReachability(machineSessionId, serverId);
    const machineReachable = sessionId ? sessionReachability.machineReachable : workspaceMachine.reachability === 'reachable';
    /** The presence owner's answer. `unknown` is not yet observed, so callers never present it as offline. */
    const machineReachability = sessionId ? sessionReachability.machineReachability : workspaceMachine.reachability;
    const detachedWakeMachineName = startsDetachedMachine
        ? workspaceMachine.sentenceName ?? workspaceMachine.name ?? t('common.machine') : null;
    const executionRunsEnabled = useFeatureEnabled('execution.runs', { scopeKind: 'spawn', serverId });
    const detachedProtocol = useDetachedExecutionRunProtocolSupport(
        detachedProtocolRequired && executionRunsEnabled === true && machineReachable && !startsDetachedMachine ? machineId : null,
        accountBinding?.scope ?? null,
    );
    const accountLifetime = accountBinding;
    const admitExactTarget = React.useCallback(async (requires: Readonly<{
        secretReferenceOverlay: boolean; teamCredentialModel: boolean; roleBinding?: boolean;
    }>, readinessOperationId: string, runBackendTargets?: readonly PersistedBackendTargetRefV2[], usesSessionSelection?: boolean,
        explicitStart?: Readonly<{ actionId: ActionId; input: Record<string, unknown>; signal: AbortSignal }>, account: ServerAccountScopeLifetime | null = accountLifetime) => {
        const currentSettings = readExactSettings();
        const signal = explicitStart?.signal ?? executor.getSignal();
        const wakeDetachedMachine = explicitStart && startsDetachedMachine && accountLifetime && machineId
            ? () => wakeUiManagedMachineForRunLaunch({ scope: accountLifetime.scope, machineId, ...explicitStart,
                power: powerInput => executor.execute(MANAGED_POWER_SET_ACTION_ID_V1, powerInput, { confirmed: true, signal }),
            }) : undefined;
        // A pressed start is a user request; draft and target admission carry no press.
        await admitExecutionRunLaunchTarget({ sessionId, serverId, session, exactSettings: currentSettings, settings: currentSettings ?? settingsDefaults, accountLifetime: account,
            signal, wakeDetachedMachine,
            ...(workspace ? { cwd: workspace.cwd } : {}),
            machineId, ...(machineTarget ? { machineTarget } : {}), machineReachable, startsAsleepMachine, resumeCapabilityOptions,
            defaultBackend, runBackendTargets, requirements: requires, readinessOperationId, usesSessionSelection, detachedProtocolObservation: detachedProtocol },
        explicitStart ? 'present_user' : undefined);
    }, [session, readExactSettings, accountLifetime, sessionId, serverId, machineId, machineTarget, machineReachable, startsAsleepMachine, resumeCapabilityOptions, defaultBackend, workspace?.cwd, executor.execute, executor.getSignal, detachedProtocol, startsDetachedMachine]);
    // The start and unsaved authoring copy share the exact selected placement.
    const prepareStartInput = React.useCallback((actionId: ActionId, input: Record<string, unknown>) => ({
        ...input,
        ...(sessionId !== null || actionId === 'execution.run.start' ? { sessionId } : {}),
        ...(sessionId === null && actionId === 'review.start' ? { target: { kind: 'detached' } } : {}),
        ...(sessionId === null && workspace ? { cwd: workspace.cwd } : {}),
    }), [sessionId, workspace?.cwd]);
    const unconfirmedStart = React.useRef<Readonly<{
        owner: ServerAccountScopeLifetime;
        input: Readonly<{ actionId: ActionId; placedInput: Record<string, unknown>; machineId: string | null; launchOrigin?: ExecutionRunLaunchOrigin }>;
        request: Readonly<{ actionRequestId: string; executionRunSentRequest: UiActionSentRequest }>;
    }> | null>(null);
    const withAdmittedStart = React.useCallback(async <T>(actionId: ActionId, input: Record<string, unknown>, readinessOperationId: string,
        prepare: (start: (input: Record<string, unknown>, launchOrigin?: ExecutionRunLaunchOrigin) => Promise<ActionExecuteResult>, signal: AbortSignal) => Promise<T>,
        /** A pressed start goes on after its page is left, until this signal or the Account ends it. Waking a sleeping computer before it stays with the page. */
        continueUntil?: AbortSignal) => {
        // The page's own binding ends with the page.
        const owner = accountLifetime ? readServerAccountScopeOwnerLifetime(accountLifetime) : null;
        const account = continueUntil ? owner : null;
        const retirement = new AbortController();
        const subscription = account?.onRetire(() => retirement.abort());
        const continued = account ? mergeAbortSignals([retirement.signal, continueUntil]) : null;
        const signal = continued && !startsDetachedMachine && !startsAsleepMachine ? continued.signal : executor.getSignal();
        const execute = account ? (id: ActionId, value: unknown, operation?: Parameters<typeof executor.execute>[2]) =>
            executor.executeCaptured(account, id, value, { ...operation, signal: continued?.signal, retainEffectResult: true }) : executor.execute;
        try {
        const rawTargets = actionId === 'execution.run.start' ? [input.backendTarget]
            : actionId === 'review.start' ? readReviewLauncherEngineIds(input) : input.backendTargetKeys;
        const runBackendTargets = Array.isArray(rawTargets) ? rawTargets.flatMap((value) => {
            if (actionId === 'execution.run.start') {
                const target = PersistedBackendTargetRefV2Schema.safeParse(value);
                return target.success ? [target.data] : [];
            }
            if (typeof value !== 'string') return [];
            try {
                return [actionId === 'review.start' ? resolveReviewEngineTarget(value) : readBackendTargetRefV2(value)];
            } catch {
                // Invalid Action input is refused by the existing Action schema.
                return [];
            }
        }) : [];
        const reviewers = actionId === 'review.start' ? readReviewLauncherReviewers(input) : [];
        await admitExactTarget({ secretReferenceOverlay: input.secretReferenceOverlay !== undefined || reviewers.some(reviewer => reviewer.kind === 'engine' && reviewer.secretReferenceOverlay !== undefined),
            teamCredentialModel: input.teamCredentialModel !== undefined || reviewers.some(reviewer => reviewer.kind === 'engine' && reviewer.teamCredentialModel !== undefined),
            roleBinding: input.roleId !== undefined || reviewers.some(reviewer => reviewer.kind === 'engine' && reviewer.roleId !== undefined) }, readinessOperationId, runBackendTargets, actionId === 'execution.run.start' && input.intent === 'delegate', { actionId, input, signal }, account ?? undefined);
        signal.throwIfAborted();
        return await prepare(async (preparedInput, launchOrigin) => {
            const placedInput = prepareStartInput(actionId, preparedInput);
            const identity = { actionId, placedInput, machineId, launchOrigin };
            const canReplay = actionId === REVIEW_START_ACTION_ID_V1 || actionId === EXECUTION_RUN_START_ACTION_ID_V1 && sessionId === null;
            const previous = unconfirmedStart.current;
            const request = canReplay
                ? previous && previous.owner === owner && sameStrictJsonValue(previous.input, identity, { omitUndefinedObjectMembers: true })
                    ? previous.request : { actionRequestId: randomUUID(), executionRunSentRequest: {} }
                : undefined;
            const result = await execute(actionId, placedInput, {
                ...request, ...(sessionId ? { defaultSessionId: sessionId } : {}),
                ...(machineId ? { executionRunTargetMachineId: machineId } : {}),
                ...(launchOrigin ? { executionRunLaunchOrigin: launchOrigin } : {}),
                ...(!sessionId && workspace ? { externalActionTarget: { kind: 'machine' as const, machineId: workspace.machineId } } : {}),
            });
            if (request && owner?.isCurrent() && !signal.aborted) {
                const failure = readActionExecutionFailureRecord(result);
                if (failure?.effectAttempted === false) return result;
                const details = ExecutionRunStartFailureDetailsV1Schema.safeParse(failure?.details);
                const runCreation = details.success ? details.data.executionRunStart.runCreation : undefined;
                const unconfirmed = runCreation !== 'noRunCreated'
                    && (isActionOutcomeUnknownErrorCodeV1(failure?.errorCode) || runCreation === 'outcomeUnknown');
                if (unconfirmed) unconfirmedStart.current = { owner, input: identity, request };
                // Only the Home's own answer to this request settles it. A press that never got there, or one for another start, leaves it.
                else if (previous?.request === request && !isFailureToReachHome(parseActionExecuteFailure(failure))) unconfirmedStart.current = null;
            }
            return result;
        }, signal);
        } finally {
            subscription?.dispose();
            continued?.dispose();
        }
    }, [accountLifetime, admitExactTarget, executor.execute, executor.executeCaptured, executor.getSignal, startsAsleepMachine, startsDetachedMachine, machineId, prepareStartInput, sessionId, workspace?.machineId]);
    const startAction = React.useCallback((actionId: ActionId, input: Record<string, unknown>, readinessOperationId: string,
        launchOrigin?: ExecutionRunLaunchOrigin, continueUntil?: AbortSignal) => withAdmittedStart(actionId, input, readinessOperationId,
        start => start(input, launchOrigin), continueUntil), [withAdmittedStart]);
    const startSharedSessionDraft = React.useCallback(async (input: SharedSessionRunDraftStart, readinessOperationId: string, onIssued: () => void): Promise<ActionExecuteResult> => {
        if (!sessionId) throw new Error(t('common.unavailable'));
        await admitExactTarget({ secretReferenceOverlay: false, teamCredentialModel: false }, readinessOperationId, undefined, true);
        const result = await sessionExecutionRunStart(sessionId, input, {
            usesSessionSelection: true, serverId, scope: accountLifetime?.scope,
            signal: executor.getSignal(), onIssued,
        });
        return parseActionExecuteFailure('ok' in result ? { ...result, errorCode: result.errorCode ?? 'action_failed' } : null)
            ?? { ok: true, result };
    }, [accountLifetime, admitExactTarget, executor.getSignal, serverId, sessionId]);
    return { session, accountBinding, accountLifetime, exactSettings, settings, profileCatalogReady, acpCatalogReady, acpCatalogSnapshot, enabledAgentIds, defaultBackend, detachedProtocol,
        backendTarget, inheritedModelSelection, inheritedConnectedAccountModel, inheritedOptionValues, inheritedTeamCredentialModel, resolveInheritedModelLabel, inheritedConnectedServicesSelection, inheritedRoutePresentation, machineTarget, machineId, machineReachable, machineReachability, bringsOwnAgents, detachedWakeMachineName, admitExactTarget, prepareStartInput, startAction, withAdmittedStart, startSharedSessionDraft,
        executeAction: executor.execute,
        /** The last Start's outcome is unknown and its request is kept: the same Start finds what it made. */
        keepsUnconfirmedStart: () => unconfirmedStart.current !== null,
        isStartCurrent: executor.isCurrent, cancelStart: executor.cancel };
}
