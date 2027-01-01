import type { ManagedCost } from '@happier-dev/protocol/machines/managed/configurationPresentation';
import { isHomeManagedPreset } from '@happier-dev/protocol/machines/managed/homeCreationV1';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { isMachinePoolPresetMemberV1, type MachinePoolViewV1 } from '@happier-dev/protocol/machines/pools/v1';
import { SANDBOX_MILLICREDITS_PER_STANDARD_HOUR } from '@happier-dev/protocol/plans/accountPlanV1';
import { HOSTED_COMPUTE_SIZES } from '@happier-dev/protocol/plans/hostedComputeSizes';
import { readSessionPlacementProjectFilesV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import type { WorkflowAcceptedWorkspaceTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { cloudComputerFromTeamProvider, describeCloudComputerHours, describeCloudComputerRate, describeCloudComputerSizeRefusal, findCloudComputerSource, formatCloudComputerHours, type CloudComputerFunding } from '@/components/settings/machines/managed/cloudComputerPresentation';
import { formatRetentionDuration, type WorkflowRunEndEffect } from '@/components/settings/machines/managed/managedRetentionPresentation';
import { cloudComputerSizeText } from '@/components/settings/machines/managed/managedSizePresentation';
import { presentManagedCost } from '@/components/ui/presentation/providerCostPresentation';
import type { CloudComputerOffer } from '@/sync/api/machines/cloudComputerOfferApi';
import { readBrokerRentalRunTerms } from '@/sync/domains/machines/brokerRentalRunTerms';
import { isWorkflowPoolProject, workflowCloudProject, type WorkflowAuthoringTarget, type WorkflowPoolProject, type WorkflowPresetPlacement } from '@/sync/domains/workflows/workflowProjectTarget';
import type { OpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClient';
import { t } from '@/text';

/** The saved computer a Run placed here is made from; a Pool, a sandbox or a computer already there makes none for it. */
export function readWorkflowRunPresetPlacement(target: WorkflowAuthoringTarget | WorkflowPoolProject | null | undefined): WorkflowPresetPlacement | null {
  return target && 'sessionPlacement' in target && target.sessionPlacement?.kind === 'preset' ? target.sessionPlacement : null;
}

/** The Pool a Run starts on: its steps may get new computers from the Pool's saved ones. */
export function readWorkflowRunPoolPlacement(target: WorkflowAuthoringTarget | WorkflowPoolProject | null | undefined): WorkflowPoolProject['sessionPlacement'] | null {
  return target && isWorkflowPoolProject(target) ? target.sessionPlacement : null;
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
  return t('cloudComputers.runComputerKeptFor', { duration: formatRetentionDuration(terms.durationMs),
    hours: formatMostCloudComputerHours(terms.durationMs / HOUR_MS * HOSTED_COMPUTE_SIZES[funding.size].multiplier * SANDBOX_MILLICREDITS_PER_STANDARD_HOUR) });
}

/** Up to the next tenth shown, past the noise of a multiplication: never fewer than can be used. */
function formatMostCloudComputerHours(millicredits: number): string {
  const tenths = Math.ceil(Number((millicredits / SANDBOX_MILLICREDITS_PER_STANDARD_HOUR * 10).toFixed(6)));
  return formatCloudComputerHours(tenths * SANDBOX_MILLICREDITS_PER_STANDARD_HOUR / 10);
}

/** Whether the Home may start this size for this payer without the person's signature, which a Run's step can't give. */
function canStartUnsigned(offer: CloudComputerOffer, funding: CloudComputerFunding): boolean {
  const source = findCloudComputerSource(offer, funding);
  if (!source || offer.encrypted || describeCloudComputerSizeRefusal(offer, funding) !== null) return false;
  if (source.directTeamProviderSizes?.includes(funding.size)) return true;
  if (source.availableMillicredits !== null && source.availableMillicredits <= 0) return false;
  return offer.providers ? offer.providers.some(provider => !provider.entryDigest && provider.sizes?.includes(funding.size))
    : offer.sizes.includes(funding.size);
}

/**
 * What the steps of a Run on a Pool may start besides the computers already there: how many at most, how big, who pays,
 * and at most how much. The Home decides the same at the start: only the person's own Pool, from their own saved
 * computers that Home hours pay for, all on the first one's payer. The only end their sum has is what this payer has
 * left this month; where that isn't counted, only the payer is named, as for a Run's own computer. Null where no step
 * gets a new one, also while that isn't known.
 */
export function describeWorkflowPoolNewComputers(input: Readonly<{
  view: MachinePoolViewV1 | null;
  presets: readonly OpenedManagedMachinePresetV1[] | null;
  accountId: string;
  offer: Readonly<{ offer: CloudComputerOffer | null; loading: boolean }>;
}>): string | null {
  const { view, presets, accountId, offer: read } = input;
  if (!view?.access?.canManage || !presets || read.loading) return null;
  const saved = view.pool.members.filter(isMachinePoolPresetMemberV1).filter(member => member.enabled)
    .sort((a, b) => a.priorityTier - b.priorityTier || (a.presetId < b.presetId ? -1 : 1))
    .flatMap(member => {
      const preset = presets.find(({ id }) => id === member.presetId);
      if (!preset || preset.archivedAt !== undefined || preset.funding?.kind !== 'home' || !isHomeManagedPreset(preset)
        || preset.owner.kind !== 'account' || preset.owner.accountId !== accountId) return [];
      const most = Math.min(member.maximumMachines, preset.simultaneousLimit?.maximum ?? member.maximumMachines);
      return [{ funding: preset.funding, count: Math.max(0, most - member.machines.length), effect: preset.workflowRunEndEffect ?? 'keep' }];
    });
  const payer = saved[0]?.funding;
  if (!payer) return null;
  const able = saved.filter(({ funding, count }) => count > 0 && funding.teamId === payer.teamId
    && (read.offer === null || canStartUnsigned(read.offer, funding)));
  const count = able.reduce((sum, entry) => sum + entry.count, 0);
  if (count === 0) return null;
  const size = new Set(able.map(({ funding }) => funding.size)).size === 1 ? able[0]!.funding.size : null;
  const rate = size ? describeCloudComputerRate(size) : null;
  const source = read.offer ? findCloudComputerSource(read.offer, payer) : null;
  const left = source && !cloudComputerFromTeamProvider(source) ? source.availableMillicredits : null;
  const paidBy = describeCloudComputerHours(payer, read, false).find(({ id }) => id === 'paid-by')?.value;
  return [t('cloudComputers.stepsMayGetNew', { count }), ...(size ? [cloudComputerSizeText(size)] : []), ...(rate ? [rate] : []),
    ...(paidBy ? [paidBy] : []), ...(left === null ? [] : [t('cloudComputers.togetherAtMostLeft', { hours: formatMostCloudComputerHours(left) })]),
    ...(able.some(({ effect }) => effect === 'keep') ? [t('cloudComputers.mayStayAfterRun')] : [])].join(' · ');
}
