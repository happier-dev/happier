import type { ManagedControllerV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { ManagedPrerequisiteV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';

import { loadDaemonMergedProjectionCacheEntry } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import type { PluginSurfaceActionDispatchOutcome } from '@/components/plugins/surfaces/actionFailure';
import { launchPluginSurfaceAction } from '@/components/plugins/surfaces/launchPluginSurfaceAction';
import { createPluginUiProjectedActionResolver, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { t } from '@/text';

/** What a repair Action needs from its controller: its declaration, translations and connected accounts. */
export const MANAGED_PROVISIONER_REPAIR_SECTIONS = ['familiesById.pluginUi', 'familiesById.machineProvisioners',
    'familiesById.connectedAccounts', 'actionsById', 'resourcesById'] as const;

export function managedRepairProjectionFailure(reason = 'controller_unavailable'): Extract<PluginSurfaceActionDispatchOutcome, { ok: false }> {
    return { ok: false, code: 'unavailable', reason,
        ...(reason === 'machine-unavailable' ? { message: t('settingsProviders.detail.machineOffline') } : {}) };
}

/** Runs the repair a prerequisite declares, on the computer that declared it. */
export async function launchManagedProvisionerRepair(input: Readonly<{
    action: NonNullable<ManagedPrerequisiteV1['repairAction']>;
    controller: ManagedControllerV1;
    serverId: string;
    binding: ServerCredentialAccountScopeBinding;
    /** A surface that already shows the controller's Actions passes them; otherwise they are read here. */
    projection?: PluginUiProjectionModel;
    signal?: AbortSignal;
    isCurrent(): boolean;
    onApprovalPending?(registration: ActionApprovalRegistration): void;
}>): Promise<PluginSurfaceActionDispatchOutcome> {
    const { action, controller, serverId, binding, signal, isCurrent } = input;
    let projection = input.projection;
    if (!projection) {
        const loaded = await loadDaemonMergedProjectionCacheEntry({
            machineId: controller.machineId, serverId, accountLifetime: binding, signal,
            reuseFreshReady: true, sections: MANAGED_PROVISIONER_REPAIR_SECTIONS,
        });
        if (!isCurrent()) return managedRepairProjectionFailure();
        if (loaded?.kind !== 'ready') return managedRepairProjectionFailure(loaded?.kind === 'error' ? loaded.reason : undefined);
        projection = loaded.inputs.pluginUiProjection;
    }
    const result = await launchPluginSurfaceAction({ action: action.action, input: action.input,
        contributedAction: { machineId: controller.machineId, serverId, accountLifetime: binding,
            onApprovalPending: input.onApprovalPending },
        clientAction: {},
        hostAction: { execute: scopedHomeActionExecutor(binding.scope),
            context: { serverId: binding.scope.serverId, expectedAccountId: binding.scope.accountId } },
        pluginUiProjection: projection, resolveContributedAction: createPluginUiProjectedActionResolver(projection.actionsById),
        ...(signal ? { signal } : {}),
        isCurrent,
    });
    return result.outcome;
}
