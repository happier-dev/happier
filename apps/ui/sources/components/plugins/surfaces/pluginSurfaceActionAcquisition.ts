import type { EnvironmentSavedHealthReadActionMetadataV1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { databaseActionMetadata } from '@happier-dev/protocol/actions/databaseActionMetadata';
import { isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';
import { daemonProjectionPluginSectionId } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { isEnvironmentDatabaseAdmissionV1, projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { loadDaemonMergedProjectionCacheEntry } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { readContributedActionMachineAccess } from '@/sync/domains/machines/readContributedActionMachineAccess';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { getStorage } from '@/sync/domains/state/storageStore';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { settlePluginAccountExecution, type PluginAccountExecutionAdmission } from '@/sync/domains/plugins/availability/reader';
import { withActionAccountRequestSignal } from '@/sync/ops/actions/actionAccountContext';
import { createPluginUiProjectedActionResolver, isPluginProjectedActionExecutable,
    type PluginUiActionProjection } from '@/sync/domains/plugins/ui/projection';
import { mergeInstalledPluginUiProjections, readCurrentDaemonPluginActivationFailureCode } from '@/sync/domains/plugins/ui/projectionUnion';
import { readEnvironmentTelemetryActionCarrier } from '@/sync/ops/machinePluginActionRequest';
import { isMachineAvailabilityProjectionFailure } from '@/sync/ops/machineContributionRegistryProjection';
import type { DispatchPluginSurfaceActionInput, PluginSurfaceContributedActionBinding } from './pluginSurfaceActionDispatch';
import { createPluginSurfaceActionPreInvocationFailure as preInvocationFailure } from './actionFailure';

export function isPresentedPluginSurfaceActionControl(input: DispatchPluginSurfaceActionInput): boolean {
    const context = input.hostAction?.context;
    return (input.originSurface ?? input.invocationSurface ?? 'ui') === 'ui' && Boolean(input.actionRequestId && context
        && context.presentedActionControlRequestId === input.actionRequestId && isPresentUserHostInvocation(context));
}

function acquireUnpinnedEnvironmentCarrierAction(
    input: DispatchPluginSurfaceActionInput,
    identity: PluginContributionIdentityV1,
    machine: PluginSurfaceContributedActionBinding,
    scope: 'database' | 'telemetry',
): DispatchPluginSurfaceActionInput | null {
    if (input.expectedContributorOccurrenceId !== undefined) return null;
    const admission = projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, {
        action: identity,
        ...(input.input === undefined ? {} : { input: input.input }),
    });
    const actionId = formatQualifiedPluginActionId(identity);
    const declaredDatabaseAction = Object.prototype.hasOwnProperty.call(databaseActionMetadata, actionId)
        ? databaseActionMetadata[actionId as keyof typeof databaseActionMetadata] : undefined;
    let metadata: typeof declaredDatabaseAction | typeof EnvironmentSavedHealthReadActionMetadataV1;
    if (scope === 'database') {
        if (!isEnvironmentDatabaseAdmissionV1(admission)) return null;
        metadata = declaredDatabaseAction;
    } else {
        const carrier = readEnvironmentTelemetryActionCarrier(admission, input.input);
        const context = input.hostAction?.context;
        const nativeRead = carrier?.kind === 'nativeRead' && context && (input.originSurface ?? input.invocationSurface) === 'ui'
            && !input.admissionOnly && !input.callerPluginId && !input.callerBinding && !input.invocation && !input.resourceCaller
            && isPresentUserHostInvocation(context);
        const memberRead = carrier?.kind === 'environmentMemberRead' && carrier.machineId === machine.machineId
            && (input.originSurface ?? input.invocationSurface) === 'ui';
        const pressedIssueAction = carrier?.kind === 'issueStatus'
            && isPresentedPluginSurfaceActionControl(input);
        if (!nativeRead && !memberRead && carrier?.kind !== 'environmentIssues' && !pressedIssueAction) return null;
        metadata = carrier && 'metadata' in carrier ? carrier.metadata : declaredDatabaseAction;
    }
    if (!metadata) return null;
    const action = {
        ...metadata,
        id: identity.localId,
        pluginId: identity.pluginId,
        occurrenceId: '',
        execution: { target: 'daemon' },
        available: true,
        unpinnedCarrier: true,
    } as unknown as PluginUiActionProjection;
    return { ...input, resolveContributedAction: candidate => candidate.pluginId === identity.pluginId
        && candidate.localId === identity.localId ? action : input.resolveContributedAction?.(candidate) ?? null };
}

/** Resolve only the addressed declaration under the caller's existing admission. */
export function resolveProjectedContributedAction(input: DispatchPluginSurfaceActionInput,
    identity: PluginContributionIdentityV1): PluginUiActionProjection | null {
    try {
        const action = input.resolveContributedAction?.(identity) ?? null;
        return isPluginProjectedActionExecutable(action) && action.pluginId === identity.pluginId
            && action.id === identity.localId && (input.expectedContributorOccurrenceId === undefined
                || action.occurrenceId === input.expectedContributorOccurrenceId) ? action : null;
    } catch { return null; }
}

/** An Account-selected daemon declaration carries admission policy, never execution placement. */
function resolveAccountDeclaredAdmissionAction(
    input: DispatchPluginSurfaceActionInput,
    identity: PluginContributionIdentityV1,
    accountExecution: PluginAccountExecutionAdmission,
): PluginUiActionProjection | null {
    if (!input.admissionOnly || accountExecution.kind !== 'available') return null;
    const declaration = accountExecution.manifest.contributes.actions.find(action => action.id === identity.localId);
    if (!declaration || declaration.execution.target !== 'daemon') return null;
    return {
        ...declaration,
        pluginId: identity.pluginId,
        occurrenceId: accountExecution.custodyId,
        available: true,
        accountActionDeclaration: declaration,
    } satisfies PluginUiActionProjection;
}

/** A targeted mount may omit a callee; its realm's owner supplies it. */
export async function acquirePluginSurfaceContributedAction(input: DispatchPluginSurfaceActionInput,
    identity: PluginContributionIdentityV1, machine?: PluginSurfaceContributedActionBinding,
    accountLifetime = input.actionAccountLifetime ?? machine?.accountLifetime,
    accountDeclaration?: PluginAccountExecutionAdmission,
): Promise<DispatchPluginSurfaceActionInput | ReturnType<typeof preInvocationFailure> | null> {
    // Explicitly addressed Environment reads use the admitted collector or watcher.
    if (machine) {
        const telemetry = acquireUnpinnedEnvironmentCarrierAction(input, identity, machine, 'telemetry');
        if (telemetry) return telemetry;
    }
    if (accountLifetime) {
        const availability = readPluginAccountAvailability(accountLifetime.scope);
        // A nested caller can supply the declaration it just read for placement.
        // The projection and its occurrence still come from the current owner.
        let accountExecution = accountDeclaration ?? await availability.ensureCurrentAccountExecution(identity.pluginId);
        const signal = input.signal;
        if (input.waitForAccountReadiness && signal && accountExecution.kind === 'unavailable'
            && accountExecution.code === 'account_availability_not_loaded') {
            const settled = await withActionAccountRequestSignal({ accountLifetime }, signal,
                requestSignal => settlePluginAccountExecution(availability, identity.pluginId, requestSignal ?? signal));
            if (!settled) return null;
            accountExecution = settled;
        }
        const account = availability.readAccountUiProjection();
        const resolveAccount = createPluginUiProjectedActionResolver(account?.actionsById);
        const accountAction = resolveAccount(identity);
        const action = accountAction?.hostAccountOrigin
            ? accountAction
            : resolveAccountDeclaredAdmissionAction(input, identity, accountExecution);
        if (action) {
            const acquired = { ...input,
                pluginUiProjection: mergeInstalledPluginUiProjections(account ? [account] : [], input.pluginUiProjection ?? null),
                resolveContributedAction: (candidate: PluginContributionIdentityV1) => candidate.pluginId === identity.pluginId
                    && candidate.localId === identity.localId ? action : input.resolveContributedAction?.(candidate) ?? null,
            };
            const acquiredAction = resolveProjectedContributedAction(acquired, identity);
            if (!acquiredAction) return preInvocationFailure('unavailable', 'plugin_surface_action_projection_unavailable', { retryable: false });
            if (input.settleAcquiredAccountClientAction && acquiredAction.execution.target === 'client') {
                await input.settleAcquiredAccountClientAction(acquiredAction);
            }
            return acquired;
        }
    }
    return machine ? acquireProjectedMachineAction(input, identity, machine, accountLifetime) : null;
}

/** Acquire the addressed contribution from the selected Machine's projection. */
export async function acquirePluginSurfaceMachineAction(input: DispatchPluginSurfaceActionInput,
    identity: PluginContributionIdentityV1, machine: PluginSurfaceContributedActionBinding,
    accountLifetime = input.actionAccountLifetime ?? machine.accountLifetime,
): Promise<DispatchPluginSurfaceActionInput | ReturnType<typeof preInvocationFailure> | null> {
    const telemetry = acquireUnpinnedEnvironmentCarrierAction(input, identity, machine, 'telemetry');
    return telemetry ?? acquireProjectedMachineAction(input, identity, machine, accountLifetime);
}

async function acquireProjectedMachineAction(input: DispatchPluginSurfaceActionInput,
    identity: PluginContributionIdentityV1, machine: PluginSurfaceContributedActionBinding,
    accountLifetime: PluginSurfaceContributedActionBinding['accountLifetime'],
): Promise<DispatchPluginSurfaceActionInput | ReturnType<typeof preInvocationFailure> | null> {
    const machineAccess = readContributedActionMachineAccess(identity,
        resolveServerScopedMachine(getStorage().getState(), machine.serverId ?? accountLifetime?.scope.serverId, machine.machineId),
        accountLifetime?.scope.accountId);
    if (typeof machineAccess === 'object') return preInvocationFailure(machineAccess.code, machineAccess.code, machineAccess);
    // Reuse this plugin's Actions at the current revision. The daemon still
    // checks the expected occurrence before execution.
    const loaded = await loadDaemonMergedProjectionCacheEntry({ machineId: machine.machineId, serverId: machine.serverId,
        accountLifetime, signal: input.signal,
        sections: [daemonProjectionPluginSectionId('actionsById', identity.pluginId)], reuseFreshReady: true });
    const unavailable = () => preInvocationFailure('unavailable', 'plugin_surface_action_projection_unavailable', { retryable: false });
    if (loaded?.kind === 'error' && loaded.reason === 'access-denied') {
        const database = acquireUnpinnedEnvironmentCarrierAction(input, identity, machine, 'database');
        if (database) return database;
    }
    // Machine admission's availability fact is the typed cause; it passes through.
    if (loaded?.kind === 'error' && isMachineAvailabilityProjectionFailure(loaded.reason)) return preInvocationFailure('unavailable', loaded.reason);
    if (loaded?.kind === 'unsupported' || (loaded?.kind === 'error' && loaded.retryAtMs === null)) return unavailable();
    if (loaded?.kind !== 'ready') return null;
    const machineProjection = loaded.inputs.pluginUiProjection;
    if (!machineProjection) return unavailable();
    const machineAction = createPluginUiProjectedActionResolver(machineProjection.actionsById)(identity);
    if (!isPluginProjectedActionExecutable(machineAction)) {
        const activationFailureCode = readCurrentDaemonPluginActivationFailureCode(machineProjection, identity.pluginId);
        return activationFailureCode ? preInvocationFailure('unavailable', activationFailureCode, { retryable: true }) : unavailable();
    }
    const projection = mergeInstalledPluginUiProjections(input.pluginUiProjection ? [input.pluginUiProjection] : [], machineProjection);
    if (!projection) return unavailable();
    const resolveMerged = createPluginUiProjectedActionResolver(projection.actionsById);
    const acquired = { ...input, pluginUiProjection: projection,
        resolveContributedAction: (candidate: PluginContributionIdentityV1) => candidate.pluginId === identity.pluginId
            && candidate.localId === identity.localId ? machineAction : resolveMerged(candidate) };
    return resolveProjectedContributedAction(acquired, identity) ? acquired : unavailable();
}
