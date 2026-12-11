import {
    readAutomationArmingKindV1,
    type AutomationArmingPlacementV1,
} from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import type { ManagedMachinePresetV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { createMachinePresetCollectionClient } from '@/sync/ops/machines/machinePresetCollectionClient';

import { WorkflowActionError } from './workflowActionError';

export type TriggerArmingPreset = Pick<ManagedMachinePresetV1, 'owner' | 'controller' | 'controllerPoolId' | 'contentEncryptionMode'>;

/**
 * Projects a trigger set's preset into Home's shared arm placement. Only an end-to-end encrypted preset
 * needs an arm: a plain one is already readable by the Home that runs it. A preset with a controller is a
 * device arm, whose controller Account the device producer supplies; until it does, the preset has no
 * placement here and its saves carry no arm. A Pool-bound preset has no arm kind.
 */
export function projectPresetArmingPlacement(preset: TriggerArmingPreset, accountId: string): AutomationArmingPlacementV1 | null {
    if (preset.contentEncryptionMode !== 'e2ee') return null;
    if (preset.controllerPoolId) return { kind: 'controller-pool' };
    if (preset.controller || preset.owner.kind !== 'account') return null;
    return { kind: 'preset', accountId, presetOwnerAccountId: preset.owner.accountId };
}

/**
 * The custody one trigger save requests: `hosted` when its set runs on the person's own controller-less
 * preset, otherwise none. The arm itself is decided again by its custody adapter from the current row.
 */
export async function readTriggerArmingCustody(
    project: WorkflowProjectTargetV1 | undefined,
    scope: ServerAccountScope | null,
    signal?: AbortSignal,
): Promise<'hosted' | undefined> {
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
    const armPlacement = projectPresetArmingPlacement(result.value.preset, scope.accountId);
    return armPlacement && readAutomationArmingKindV1(armPlacement) === 'hosted-workflow' ? 'hosted' : undefined;
}
