import { parseAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { z } from 'zod';
import type { AdmittedManagedPresetTarget } from '@/app/machines/managed/managedWake';

const presetPlacement = z.object({
    homeId: z.string(), presetId: z.string(), templateVersion: z.number().int().nonnegative().optional(),
});
const storedPlacement = z.discriminatedUnion('kind', [
    presetPlacement.extend({ kind: z.literal('hosted') }),
    presetPlacement.extend({ kind: z.literal('controller'), controllerMachineId: z.string(), controllerInstallationId: z.string() }),
    z.object({ kind: z.literal('none') }),
]);
type PresetPlacement = z.infer<typeof presetPlacement> & {
    controllerMachineId?: string;
    controllerInstallationId?: string;
};

export function projectAdmittedAutomationPresetPlacement(target: AdmittedManagedPresetTarget, templateVersion: number) {
    const placement = { homeId: target.homeId, presetId: target.presetId, templateVersion };
    return 'hostedAccountId' in target ? { kind: 'hosted' as const, ...placement } : {
        kind: 'controller' as const, ...placement,
        controllerMachineId: target.controller.machineId,
        controllerInstallationId: target.controller.installationId,
    };
}

export function hasExplicitAutomationRunTarget(admittedPresetPlacement: unknown): boolean {
    const parsed = storedPlacement.safeParse(admittedPresetPlacement);
    return parsed.success && parsed.data.kind === 'none';
}

export function readAutomationRunPresetPlacement(run: Readonly<{
    admittedPresetPlacement: unknown;
    automation?: { templateCiphertext: string } | null;
}>): PresetPlacement | undefined {
    if (run.admittedPresetPlacement !== null) {
        const parsed = storedPlacement.safeParse(run.admittedPresetPlacement);
        return parsed.success && parsed.data.kind !== 'none' ? parsed.data : undefined;
    }
    // Runs created before the placement column retained only the rule's selector.
    if (!run.automation) return;
    const parsed = parseAutomationStoredWorkflowDefinitionRecipeV2(run.automation.templateCiphertext);
    return parsed.kind === 'available' ? parsed.recipe.presetTarget : undefined;
}
