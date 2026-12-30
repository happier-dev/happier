import type { ManagedCost } from '@happier-dev/protocol/machines/managed/configurationPresentation';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { SANDBOX_MILLICREDITS_PER_STANDARD_HOUR } from '@happier-dev/protocol/plans/accountPlanV1';
import { HOSTED_COMPUTE_SIZES } from '@happier-dev/protocol/plans/hostedComputeSizes';
import { readSessionPlacementProjectFilesV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import type { WorkflowAcceptedWorkspaceTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { cloudComputerFromTeamProvider, findCloudComputerSource, formatCloudComputerHours, type CloudComputerFunding } from '@/components/settings/machines/managed/cloudComputerPresentation';
import { formatRetentionDuration, type WorkflowRunEndEffect } from '@/components/settings/machines/managed/managedRetentionPresentation';
import { presentManagedCost } from '@/components/ui/presentation/providerCostPresentation';
import type { CloudComputerOffer } from '@/sync/api/machines/cloudComputerOfferApi';
import { readBrokerRentalRunTerms } from '@/sync/domains/machines/brokerRentalRunTerms';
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

const HOUR_MS = 3_600_000;

/**
 * How long the computer of a scheduled Run is kept and the hours it uses, both at most: the terms its save signs. The
 * Home's own providers make it, whatever hours pay for it. Null where a value isn't known, and where the payer is named
 * as the Team's own provider.
 */
export function describeScheduledRunComputerLimit(offer: CloudComputerOffer | null, funding: CloudComputerFunding): string | null {
  if (!offer?.encrypted || offer.encryptedStartReady === false) return null;
  const source = findCloudComputerSource(offer, funding);
  if (!source || cloudComputerFromTeamProvider(source)) return null;
  const terms = readBrokerRentalRunTerms((offer.providers ?? []).filter(provider => provider.sizes?.includes(funding.size)));
  if (!terms?.entries.length) return null;
  // Up to the next tenth shown, past the noise of the multiplication: never fewer than it can use.
  const tenths = Math.ceil(Number((terms.durationMs / HOUR_MS * HOSTED_COMPUTE_SIZES[funding.size].multiplier * 10).toFixed(6)));
  return t('cloudComputers.runComputerKeptFor', { duration: formatRetentionDuration(terms.durationMs),
    hours: formatCloudComputerHours(tenths * SANDBOX_MILLICREDITS_PER_STANDARD_HOUR / 10) });
}
