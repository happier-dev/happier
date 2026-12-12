import { z } from 'zod/mini';
import { MachineSetupSshHostKeyEvidenceV1Schema, type MachineSetupNativeSshHostKeyV1 } from '@happier-dev/protocol/machines/setup/backupReceiverV1';
import type { MachineRepairBrokerPublicEnrollmentV1 } from '@happier-dev/protocol/machines/managed/repairBrokerV1';
import { REPAIR_ACCESS_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import type { MachineRecipeSelectionV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import type { MachineSetupPlanResultV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { MachineRepairSetupReceiptBodyV1 } from '@happier-dev/protocol/machines/managed/repairCredentialV1';
import type { MachineAdminAccessObservationV1 } from '@happier-dev/protocol';

const inputsSchema = z.strictObject({
    publicKey: z.string().check(z.minLength(1)),
    repairTarget: z.strictObject({
        address: z.string().check(z.minLength(1)),
        port: z.number().check(z.int(), z.minimum(1), z.maximum(65535)),
    }),
    administrator: z.unknown(), sshServiceUnit: z.string().check(z.minLength(1)),
    previousPublicKey: z.optional(z.string()),
});

/** One recipe identity owner for the pre-effect guard and post-effect receipt. */
export function isRepairAccessRecipeSelection(selection: MachineRecipeSelectionV1 | undefined): selection is MachineRecipeSelectionV1 {
    return selection?.ref.pluginId === REPAIR_ACCESS_RECIPE_REF_V1.pluginId
        && selection.ref.recipeId === REPAIR_ACCESS_RECIPE_REF_V1.recipeId
        && selection.ref.revision === REPAIR_ACCESS_RECIPE_REF_V1.revision;
}

function parseRepairAccessInputs(entry: NonNullable<MachineSetupPlanResultV1['recipePlans']>[number]) {
    const selection = entry.plan.basis.kind === 'setup' ? entry.plan.basis.selection : undefined;
    if (!isRepairAccessRecipeSelection(selection)) return undefined;
    const parsed = inputsSchema.safeParse(selection.inputs);
    return parsed.success ? parsed.data : null;
}

/** The reviewed native probe, rather than Home input, establishes the target's actual SSH host key. */
function readReviewedRepairHostKey(entry: NonNullable<MachineSetupPlanResultV1['recipePlans']>[number]): string | undefined {
    const indices = entry.plan.steps.flatMap((step, index) => step.kind === 'file' && step.probe?.kind === 'sshd'
        && step.probe.publicHostKeyEvidence === true ? [index] : []);
    if (indices.length !== 1) return undefined;
    const raw = entry.plan.nativeFacts[indices[0]!]?.facts.sshHostKeyEvidence;
    const evidence = MachineSetupSshHostKeyEvidenceV1Schema.safeParse(raw);
    return evidence.success && evidence.data.status === 'ready' ? evidence.data.publicKey : undefined;
}

/**
 * A Home-reviewed repair recipe can reach native Apply only with an
 * independently installed broker pin and an observed system service.
 */
export async function matchesPrivateRepairBrokerEnrollmentForRepairSetup(input: Readonly<{
    entries: NonNullable<MachineSetupPlanResultV1['recipePlans']>;
    readEnrollment(): Promise<Pick<MachineRepairBrokerPublicEnrollmentV1,
        'homeId' | 'accountId' | 'machineId' | 'installationId' | 'repairPublicKey' | 'repairTarget'> | null>;
    readDaemonService(): Promise<MachineAdminAccessObservationV1['daemonService']>;
    scope: Readonly<{ homeId: string; accountId: string; machineId: string; installationId: string }>;
}>): Promise<boolean> {
    const repairs = input.entries.flatMap(entry => {
        const parsed = parseRepairAccessInputs(entry);
        return parsed === undefined ? [] : [{ parsed, hostKey: readReviewedRepairHostKey(entry) }];
    });
    if (!repairs.length) return true;
    const [repair] = repairs;
    if (repairs.length !== 1 || repair === undefined || repair.parsed === null) return false;
    const enrollment = await input.readEnrollment();
    if (!enrollment) return false;
    const { scope } = input;
    if (enrollment.homeId !== scope.homeId || enrollment.accountId !== scope.accountId
        || enrollment.machineId !== scope.machineId || enrollment.installationId !== scope.installationId) return false;
    if (repair.parsed.publicKey !== enrollment.repairPublicKey
        || repair.parsed.repairTarget.address !== enrollment.repairTarget.address
        || repair.parsed.repairTarget.port !== enrollment.repairTarget.port
        || repair.hostKey !== enrollment.repairTarget.hostKey) return false;
    const daemonService = await input.readDaemonService();
    return daemonService?.mode === 'system' && daemonService.startsAtBoot === true;
}

/** Use the native witness from this Apply, never a Plan-time or remotely supplied host key. */
export function projectRepairSetupReceipts(input: Readonly<{
    machineId: string; installationId: string;
    entries: NonNullable<MachineSetupPlanResultV1['recipePlans']>;
    nativeHostKeys: readonly MachineSetupNativeSshHostKeyV1[];
    planIndexOffset: number;
    daemonObservation: NonNullable<MachineRepairSetupReceiptBodyV1['daemonObservation']>;
}>): MachineRepairSetupReceiptBodyV1[] {
    return input.entries.flatMap((entry, planIndex) => {
        const plan = entry.plan;
        const parsed = parseRepairAccessInputs(entry);
        if (!parsed) return [];
        const step = plan.steps.find(step => step.kind === 'file' && step.probe?.kind === 'sshd'
            && step.probe.publicHostKeyEvidence === true);
        const raw = input.nativeHostKeys.find(witness => witness.planIndex === input.planIndexOffset + planIndex
            && witness.stepId === step?.id)?.evidence;
        const evidence = MachineSetupSshHostKeyEvidenceV1Schema.safeParse(raw);
        if (!evidence.success || evidence.data.status !== 'ready') return [];
        return [{ machineId: input.machineId, installationId: input.installationId,
            publicKey: parsed.publicKey, address: parsed.repairTarget.address,
            port: parsed.repairTarget.port, hostKey: evidence.data.publicKey, daemonObservation: input.daemonObservation }];
    });
}
