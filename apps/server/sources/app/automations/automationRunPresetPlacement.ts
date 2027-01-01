import { BrokerRentalEventProofV1Schema, type BrokerRentalEventProofV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { SignedBrokerPressV1Schema, type SignedBrokerPressV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { PrivateProvisionBrokerPressV1Schema, type PrivateProvisionBrokerPressV1 } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { parseAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { canHomeCreateFromPresetContentV1 } from '@happier-dev/protocol/machines/managed/homeCreationV1';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import type { ManagedMachinePresetV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { z } from 'zod';
import { HomeComputerFundingV1Schema } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import type { AutomationRun, Prisma } from '@prisma/client';
import type { AdmittedManagedPresetTarget } from '@/app/machines/managed/managedWake';

const workflowPoolFunding = z.object({
    homeId: z.string(),
    poolId: z.string(),
    presets: z.array(z.object({
        presetId: z.string(),
        funding: HomeComputerFundingV1Schema,
        effect: z.enum(['keep', 'stop', 'delete']),
    })),
});
export type AdmittedWorkflowPoolFunding = z.infer<typeof workflowPoolFunding>;

export function readAdmittedWorkflowPoolFunding(document: unknown): AdmittedWorkflowPoolFunding | undefined {
    if (typeof document !== 'object' || document === null || !('workflowPoolFunding' in document)) return;
    return workflowPoolFunding.safeParse(document.workflowPoolFunding).data;
}

const presetPlacement = z.object({
    homeId: z.string(), presetId: z.string(), templateVersion: z.number().int().nonnegative().optional(),
    /** The Machine Pool this Run's computer is made for. */
    poolId: z.string().optional(),
});
const storedPlacement = z.discriminatedUnion('kind', [
    presetPlacement.extend({ kind: z.literal('hosted'), reportOnly: z.boolean().optional(), brokerRentalEndsAt: z.number().int().positive().optional() }),
    presetPlacement.extend({ kind: z.literal('controller'), controllerMachineId: z.string(), controllerInstallationId: z.string() }),
    z.object({ kind: z.literal('none') }),
]);
type PresetPlacement = z.infer<typeof presetPlacement> & {
    brokerRentalEndsAt?: number;
    controllerMachineId?: string;
    controllerInstallationId?: string;
};

// The Run's existing admission document can carry the trigger definition admitted
// alongside the frozen recipe. Placement readers still consume only their arm.
export function withAdmittedTriggerDefinition(
    document: Prisma.JsonObject | Prisma.InputJsonObject,
    triggerDefinitionEnvelope: string | null | undefined,
): Prisma.InputJsonObject {
    const { triggerDefinitionEnvelope: _previous, ...placement } = document;
    return triggerDefinitionEnvelope === null || triggerDefinitionEnvelope === undefined
        ? placement : { ...placement, triggerDefinitionEnvelope };
}

export function readAdmittedPrivateProvisionPress(document: unknown): PrivateProvisionBrokerPressV1 | undefined {
    if (typeof document !== 'object' || document === null || !('privateProvisionPress' in document)) return undefined;
    return PrivateProvisionBrokerPressV1Schema.safeParse(document.privateProvisionPress).data;
}

export function readAdmittedBrokerRentalEvent(document: unknown): BrokerRentalEventProofV1 | undefined {
    if (typeof document !== 'object' || document === null || !('brokerRentalEvent' in document)) return undefined;
    return BrokerRentalEventProofV1Schema.safeParse(document.brokerRentalEvent).data;
}

export function readAdmittedSocialBrokerPress(document: unknown): SignedBrokerPressV1 | undefined {
    if (typeof document !== 'object' || document === null || !('socialBrokerPress' in document)) return undefined;
    return SignedBrokerPressV1Schema.safeParse(document.socialBrokerPress).data;
}

export function readAdmittedSchedulePeriodMs(document: unknown): number | undefined {
    if (typeof document !== 'object' || document === null || !('schedulePeriodMs' in document)) return undefined;
    const period = document.schedulePeriodMs;
    return typeof period === 'number' && Number.isSafeInteger(period) && period > 0 ? period : undefined;
}

export function readAdmittedChartCheckArtifactId(document: unknown): string | undefined {
    if (typeof document !== 'object' || document === null || !('chartCheckArtifactId' in document)) return undefined;
    return typeof document.chartCheckArtifactId === 'string' ? document.chartCheckArtifactId : undefined;
}

export function readAdmittedSelectedSessionId(document: unknown): string | undefined {
    if (typeof document !== 'object' || document === null || !('selectedSessionId' in document)) return undefined;
    return typeof document.selectedSessionId === 'string' ? document.selectedSessionId : undefined;
}

export function readAdmittedTriggerDefinition(document: unknown): string | undefined {
    if (typeof document !== 'object' || document === null || !('triggerDefinitionEnvelope' in document)) return undefined;
    return typeof document.triggerDefinitionEnvelope === 'string' ? document.triggerDefinitionEnvelope : undefined;
}

export function updateAdmittedTriggerDefinition(
    document: AutomationRun['admittedPresetPlacement'],
    triggerDefinitionEnvelope: string | undefined,
): Prisma.InputJsonObject | undefined {
    if (triggerDefinitionEnvelope === undefined || document === null
        || typeof document !== 'object' || Array.isArray(document)) return undefined;
    // Prisma generates unknown for this column, whose persisted contents are JSON.
    return withAdmittedTriggerDefinition(document as Prisma.JsonObject, triggerDefinitionEnvelope);
}

export function projectAdmittedAutomationPresetPlacement(target: AdmittedManagedPresetTarget, templateVersion?: number, poolId?: string) {
    const placement = { homeId: target.homeId, presetId: target.presetId,
        ...(templateVersion === undefined ? {} : { templateVersion }), ...(poolId ? { poolId } : {}) };
    return 'hostedAccountId' in target ? { kind: 'hosted' as const, ...placement } : {
        kind: 'controller' as const, ...placement,
        controllerMachineId: target.controller.machineId,
        controllerInstallationId: target.controller.installationId,
    };
}

/** The origin address does not bind a Run to its chat's computer when admitted as a report-only schedule. */
export function allowsScheduledAutomationRunScopeMove(run: Readonly<{
    automationScopeCaptured: boolean;
    automationScopeSessionId: string | null;
    originSessionId: string | null;
    admittedPresetPlacement: unknown;
}>): boolean {
    if (!run.automationScopeCaptured) return false;
    if (run.automationScopeSessionId === null) return run.originSessionId === null;
    return (run.originSessionId === null || run.originSessionId === run.automationScopeSessionId)
        && hasAdmittedReportOnlyPlacement(run.admittedPresetPlacement);
}

export function hasAdmittedReportOnlyPlacement(document: unknown): boolean {
    return typeof document === 'object' && document !== null && 'reportOnly' in document && document.reportOnly === true;
}

export function allowsHostedAutomationReportPreset(params: Readonly<{
    accountId: string;
    preset: Pick<ManagedMachinePresetV1, 'owner' | 'controller' | 'content'>;
    definition: WorkflowDefinitionV1 | undefined;
}>): boolean {
    const { accountId, preset, definition } = params;
    const first = definition?.blocks[0];
    const content = ManagedMachinePresetStoredContentV1Schema.safeParse(preset.content).data;
    return !preset.controller && preset.owner.kind === 'account' && preset.owner.accountId === accountId
        && definition?.blocks.length === 1 && first?.kind === 'step' && first.reportFile !== undefined
        && content?.t === 'plain' && content.v.funding?.kind === 'home'
        && canHomeCreateFromPresetContentV1(content.v);
}

export function sameAdmittedHostedAutomationPreset(document: unknown, target: Readonly<{ homeId: string; presetId: string }>): boolean {
    const placement = storedPlacement.safeParse(document).data;
    return placement?.kind === 'hosted' && placement.homeId === target.homeId && placement.presetId === target.presetId;
}

export function replaceExplicitAutomationRunTargetWithHostedPreset(
    document: AutomationRun['admittedPresetPlacement'],
    target: Extract<AdmittedManagedPresetTarget, { hostedAccountId: string }>,
): Prisma.InputJsonObject | undefined {
    if (!hasExplicitAutomationRunTarget(document)) return undefined;
    // The parsed arm establishes this persisted JSON is an object. Retain the other admitted facts alongside its placement.
    return { ...(document as Prisma.JsonObject), ...projectAdmittedAutomationPresetPlacement(target) };
}

export function isHostedWorkflowReportPlacement(document: unknown): boolean {
    const placement = storedPlacement.safeParse(document);
    return placement.success && placement.data.kind === 'hosted' && placement.data.reportOnly === true;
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
