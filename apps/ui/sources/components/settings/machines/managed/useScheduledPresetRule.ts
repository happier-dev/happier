import type { WorkflowPresetPlacement } from '@/sync/domains/workflows/workflowProjectTarget';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { hasOpenedManagedMachinePresetCreationV1 } from '@/sync/ops/machines/machinePresetCollectionClient';

import { describeScheduledPresetRule } from './managedRetentionPresentation';
import { useMachinePreset } from './useMachinePresets';
import { useManagedProvisionerPresentation } from './useManagedProvisionerPresentation';

/**
 * What a schedule's new computers follow, where the schedule is saved on a preset. Nothing until the preset and its
 * provider's retention are known, or while the provider only makes computers with a fixed end.
 */
export function useScheduledPresetRule(placement: WorkflowPresetPlacement): string | null {
    const serverId = resolveServerProfileScopeIdForIdentifier(placement.homeId);
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const { state: { value } } = useMachinePreset(serverId, placement.presetId);
    const preset = hasOpenedManagedMachinePresetCreationV1(value) ? value : null;
    const { descriptor } = useManagedProvisionerPresentation({ serverId, accountScope: binding?.scope, purpose: 'mark',
        controller: preset && !preset.teamAcquireDelegated ? preset.controller : undefined,
        provider: preset?.launch.provider, schemaVersion: preset?.launch.schemaVersion });
    // A Run's own computer follows the Run's end instead.
    return preset && !preset.workflowRunEndEffect && descriptor && !descriptor.retention.finiteOnly
        ? describeScheduledPresetRule(preset, descriptor.retention.supportedIntents) : null;
}
