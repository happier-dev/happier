import {
    createMachineSetupNativeBackend,
    runMachineSetupNativeCommand,
    type MachineSetupNativeCommand,
    type MachineSetupNativeCommandResult,
} from '@happier-dev/cli-common/machineSetup';
import type { MachineRepairBrokerPublicEnrollmentV1 } from '@happier-dev/protocol/machines/managed/repairBrokerV1';
import { resolveMachineRecipeStepInputsV1, type MachineRecipeStepV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { REPAIR_ACCESS_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-machine-recipes/manifest';

import { terminateProcessTree } from '@/processes/terminate/terminateProcessTree';

type RepairKeyRemovalStep = Extract<MachineRecipeStepV1, { kind: 'file' }>;

export type PrivateRepairBrokerKeyRemovalObservationInput = Readonly<{
    enrollment: Pick<MachineRepairBrokerPublicEnrollmentV1, 'repairPublicKey'>;
    signal?: AbortSignal;
    /** Test/host process boundary. Production uses the canonical cancellable native runner. */
    runNative?: (command: MachineSetupNativeCommand) => Promise<MachineSetupNativeCommandResult>;
}>;

/**
 * The reviewed recipe owns the repair key's exact content digest and root
 * identity. Never reconstruct either from a broker or Home projection here.
 */
export function resolvePrivateRepairBrokerKeyRemovalStep(input: Pick<MachineRepairBrokerPublicEnrollmentV1, 'repairPublicKey'>): RepairKeyRemovalStep | null {
    const recipe = PLUGIN_MANIFEST.contributes.machineRecipes?.find(candidate =>
        candidate.id === REPAIR_ACCESS_RECIPE_REF_V1.recipeId && candidate.revision === REPAIR_ACCESS_RECIPE_REF_V1.revision,
    );
    const declaration = recipe?.removeSteps?.find(step => step.id === 'repair-key');
    if (!declaration) return null;
    const resolved = resolveMachineRecipeStepInputsV1(declaration, { publicKey: input.repairPublicKey });
    return resolved.kind === 'file' && resolved.state === 'absent' && typeof resolved.expectedContentDigest === 'string'
        ? resolved : null;
}

/**
 * Read-only native observation for a signed withdrawal. It reports success
 * only after the canonical removal declaration observes the exact key absent;
 * it never removes or changes guest state itself.
 */
export async function observePrivateRepairBrokerKeyRemoval(
    input: PrivateRepairBrokerKeyRemovalObservationInput,
): Promise<boolean> {
    return await runPrivateRepairBrokerKeyRemoval(input, 'observe');
}

export async function removePrivateRepairBrokerKey(
    input: PrivateRepairBrokerKeyRemovalObservationInput,
): Promise<boolean> {
    return await runPrivateRepairBrokerKeyRemoval(input, 'remove');
}

async function runPrivateRepairBrokerKeyRemoval(
    input: PrivateRepairBrokerKeyRemovalObservationInput,
    operation: 'observe' | 'remove',
): Promise<boolean> {
    const step = resolvePrivateRepairBrokerKeyRemovalStep(input.enrollment);
    if (!step || input.signal?.aborted) return false;
    const runNative = input.runNative ?? (command => runMachineSetupNativeCommand(command, {
        terminateOnAbort: terminateProcessTree,
    }));
    try {
        const backend = createMachineSetupNativeBackend({ signal: input.signal, run: runNative });
        if (operation === 'remove') await backend.apply(step);
        return !input.signal?.aborted && (await backend.observe(step)).status === 'satisfied';
    } catch {
        return false;
    }
}
