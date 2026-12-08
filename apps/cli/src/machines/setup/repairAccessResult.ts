import { z } from 'zod/mini';
import { MachineSetupSshHostKeyEvidenceV1Schema, type MachineSetupNativeSshHostKeyV1 } from '@happier-dev/protocol/machines/setup/backupReceiverV1';
import { REPAIR_ACCESS_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import type { MachineSetupPlanResultV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { MachineRepairSetupReceiptBodyV1 } from '@happier-dev/protocol/machines/managed/repairCredentialV1';

const inputsSchema = z.strictObject({
    publicKey: z.string().check(z.minLength(1)),
    repairTarget: z.strictObject({
        address: z.string().check(z.minLength(1)),
        port: z.number().check(z.int(), z.minimum(1), z.maximum(65535)),
    }),
    administrator: z.unknown(), sshServiceUnit: z.string().check(z.minLength(1)),
    previousPublicKey: z.optional(z.string()),
});

/** Use the native witness from this Apply, never a Plan-time or remotely supplied host key. */
export function projectRepairSetupReceipts(input: Readonly<{
    machineId: string; installationId: string;
    entries: NonNullable<MachineSetupPlanResultV1['recipePlans']>;
    nativeHostKeys: readonly MachineSetupNativeSshHostKeyV1[];
    planIndexOffset: number;
}>): MachineRepairSetupReceiptBodyV1[] {
    return input.entries.flatMap((entry, planIndex) => {
        const plan = entry.plan;
        const selection = plan.basis.kind === 'setup' ? plan.basis.selection : undefined;
        if (!selection || selection.ref.pluginId !== REPAIR_ACCESS_RECIPE_REF_V1.pluginId
            || selection.ref.recipeId !== REPAIR_ACCESS_RECIPE_REF_V1.recipeId
            || selection.ref.revision !== REPAIR_ACCESS_RECIPE_REF_V1.revision) return [];
        const parsed = inputsSchema.safeParse(selection.inputs);
        if (!parsed.success) return [];
        const step = plan.steps.find(step => step.kind === 'file' && step.probe?.kind === 'sshd'
            && step.probe.publicHostKeyEvidence === true);
        const raw = input.nativeHostKeys.find(witness => witness.planIndex === input.planIndexOffset + planIndex
            && witness.stepId === step?.id)?.evidence;
        const evidence = MachineSetupSshHostKeyEvidenceV1Schema.safeParse(raw);
        if (!evidence.success || evidence.data.status !== 'ready') return [];
        return [{ machineId: input.machineId, installationId: input.installationId,
            publicKey: parsed.data.publicKey, address: parsed.data.repairTarget.address,
            port: parsed.data.repairTarget.port, hostKey: evidence.data.publicKey }];
    });
}
