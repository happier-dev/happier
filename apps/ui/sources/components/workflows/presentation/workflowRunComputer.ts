import type { ManagedCost } from '@happier-dev/protocol/machines/managed/configurationPresentation';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { readSessionPlacementProjectFilesV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import type { WorkflowAcceptedWorkspaceTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import type { WorkflowRunEndEffect } from '@/components/settings/machines/managed/managedRetentionPresentation';
import { presentManagedCost } from '@/components/ui/presentation/providerCostPresentation';
import { workflowCloudProject, type WorkflowAuthoringTarget, type WorkflowPoolProject, type WorkflowPresetPlacement } from '@/sync/domains/workflows/workflowProjectTarget';
import { t } from '@/text';

/** The saved computer a Run placed here is made from; a Pool, a sandbox or a computer already there makes none for it. */
export function readWorkflowRunPresetPlacement(target: WorkflowAuthoringTarget | WorkflowPoolProject | null | undefined): WorkflowPresetPlacement | null {
  return target && 'sessionPlacement' in target && target.sessionPlacement?.kind === 'preset' ? target.sessionPlacement : null;
}

/**
 * Where running again goes once the Run's computer is gone: the saved computer it was made from, with the same files.
 * An accepted Run names only the computer it got, so the computer's own record says what made it.
 */
export function readWorkflowRunAgainOnNewComputer(machine: Pick<ManagedMachineV1, 'allocation' | 'homeId' | 'preset'> | undefined,
  accepted: Pick<WorkflowAcceptedWorkspaceTargetV1, 'sessionPlacement' | 'projectFiles'> | null | undefined): ReturnType<typeof workflowCloudProject> | null {
  if (machine?.allocation !== 'confirmed-absent' || !machine.preset || !accepted) return null;
  const { projectFiles, projectFilesSource } = readSessionPlacementProjectFilesV1(accepted.sessionPlacement, accepted.projectFiles);
  return workflowCloudProject({ kind: 'preset', homeId: machine.homeId, presetId: machine.preset.id,
    ...(projectFiles ? { projectFiles } : {}), ...(projectFilesSource ? { projectFilesSource } : {}) });
}

/**
 * What one Run costs where every Run makes its own computer: how much, how big, who pays, and that a kept one goes on.
 * What isn't known is left out: the price while it is read (`cost: null`), never a guess in its place.
 */
export function describeWorkflowRunComputer(input: Readonly<{
  effect: WorkflowRunEndEffect;
  size: readonly string[];
  /** Who pays at the provider, or `home`: whose hours, and how many are left. */
  payer: Readonly<{ kind: 'provider'; provider: string | null; cost: ManagedCost | null }>
    | Readonly<{ kind: 'home'; facts: readonly string[] }>;
}>): string {
  const { payer } = input;
  const price = payer.kind === 'provider' && payer.cost?.kind === 'price' ? presentManagedCost(payer.cost) : null;
  const paid = payer.kind === 'home' ? payer.facts
    // Without a price the cost's own words already say who bills.
    : payer.cost && !price ? [presentManagedCost(payer.cost).value]
      : payer.provider ? [t('cloudComputers.billedBy', { provider: payer.provider })] : [];
  return [price ? t('cloudComputers.eachRunMakesPriced', { price: `${price.value} ${price.unit}` }) : t('cloudComputers.eachRunMakes'),
    ...input.size, ...paid, ...(input.effect === 'keep' ? [t('cloudComputers.staysAfterRun')] : [])].join(' · ');
}
