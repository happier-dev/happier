import {
    readAutomationArmingKindV1,
    type AutomationArmingPlacementV1,
} from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import type { ManagedMachinePresetV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import type { WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { createMachinePresetCollectionClient } from '@/sync/ops/machines/machinePresetCollectionClient';
import type { PrepareHostedWorkflowAutomationArmV1Input } from '@/sync/ops/machines/managedMachinePresetCustody';

import { WorkflowActionError } from './workflowActionError';

export type TriggerArmingPreset = Pick<ManagedMachinePresetV1, 'owner' | 'controller' | 'controllerPoolId' | 'contentEncryptionMode'>;

/** The sealed projection from one save's admitted preset read, bound to the reading Account. */
type ObservedTriggerArmingPreset = Readonly<{
    accountId: string;
    custody: 'hosted' | 'device';
    preset: PrepareHostedWorkflowAutomationArmV1Input['preset'];
}>;

/** How a save seals its start: with the preset it has just read, or as a renewal this device does by itself. */
export type WorkflowTriggerArmingPreset = ObservedTriggerArmingPreset | Readonly<{ renewal: true }>;

/** A preset with a controller, before the save: the captured Account decides own or Team when it verifies that controller. */
export type PendingDeviceArmingPlacement = Readonly<{ kind: 'device' }>;

/**
 * Projects a trigger set's preset into Home's shared arm placement. Only an end-to-end encrypted preset
 * needs an arm: a plain one is already readable by the Home that runs it. A preset with a controller is a
 * device arm, pending until the save's Account verifies that controller. A Pool-bound preset has no arm kind.
 */
export function projectPresetArmingPlacement(preset: TriggerArmingPreset, accountId: string):
    AutomationArmingPlacementV1 | PendingDeviceArmingPlacement | null {
    if (preset.contentEncryptionMode !== 'e2ee') return null;
    if (preset.controllerPoolId) return { kind: 'controller-pool' };
    if (preset.controller) return { kind: 'device' };
    if (preset.owner.kind !== 'account') return null;
    return { kind: 'preset', accountId, presetOwnerAccountId: preset.owner.accountId };
}

/**
 * Read the preset that supplies both the custody in a save's consent and the projection for signing.
 * The collection read opens the preset and completes any recipient repair before returning.
 */
export async function readWorkflowTriggerArmingPreset(
    project: WorkflowRunsOnTargetV1 | undefined,
    scope: ServerAccountScope | null,
    signal?: AbortSignal,
): Promise<ObservedTriggerArmingPreset | undefined> {
    const placement = project?.sessionPlacement;
    // A preset on another Home has no arm here; the arm adapter signs only for the saving Home.
    if (placement?.kind !== 'preset' || !scope
        || placement.homeId !== getServerProfileById(scope.serverId)?.serverIdentityId) return undefined;
    const result = await createMachinePresetCollectionClient(scope, placement.homeId)
        .read('machines.presets.get', { homeId: placement.homeId, id: placement.presetId }, signal ? { signal } : undefined);
    if (result.kind !== 'succeeded') {
        const code = result.kind === 'failed' ? result.code : 'approval_required';
        throw new WorkflowActionError({ message: code, rawCode: code });
    }
    if (result.value.kind !== 'found') throw new WorkflowActionError({ message: result.value.code, rawCode: result.value.code });
    const { id, homeId, revision, setupRevision, archivedAt, owner, controller, controllerPoolId,
        contentEncryptionMode, recipientProjection } = result.value.preset;
    const preset = { id, homeId, revision, setupRevision, archivedAt, owner, controller, controllerPoolId,
        contentEncryptionMode, recipientProjection };
    const armPlacement = projectPresetArmingPlacement(preset, scope.accountId);
    if (armPlacement?.kind === 'device') return { accountId: scope.accountId, custody: 'device', preset };
    if (armPlacement && readAutomationArmingKindV1(armPlacement) === 'hosted-workflow') {
        return { accountId: scope.accountId, custody: 'hosted', preset };
    }
}
