import type { HomeComputeConnectionInventoryV1, HomeComputeReadV1, TeamComputeMachinesListResultV1 } from '@happier-dev/protocol/home/governance';
import type { HomeComputeProviderV1, HomeComputeSizeV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';

import { describeManagedCreationFailureCode } from '@/components/settings/machines/managed/managedCreationPresentation';
import { describeRetentionConsequence, describeStoppedStorageRate } from '@/components/settings/machines/managed/managedRetentionPresentation';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { formatUsageCost } from '@/utils/format/usageNumbers';

/** What a Home and a Team read alike about their own compute providers. */
export type ComputeRead = Omit<HomeComputeReadV1, 'access' | 'plansDecide'>;
type TeamMachine = TeamComputeMachinesListResultV1['items'][number];
/** One computer on such a provider: a Home lists those that are on, a Team also the stopped ones and what each used. */
export type ComputeMachine = Omit<TeamMachine, 'standardHoursThisMonth'> & Readonly<{ standardHoursThisMonth?: number; teamName?: string }>;
/** What the last look at each provider found that Happier has no record of. */
export type ComputeInventory = readonly HomeComputeConnectionInventoryV1[];
export type ComputeLeftover = Readonly<{ providerId: string; nativeId: string; managedId: string }>;
export type ComputeProviderRow = ComputeRead['providers'][number];
type ProviderState = HomeComputeProviderV1['state'];

export const COMPUTE_STATES: readonly ProviderState[] = ['active', 'draining', 'paused'];

export function computeStateLabel(state: ProviderState): string {
  return state === 'active' ? t('homeGovernance.compute.stateActive')
    : state === 'draining' ? t('homeGovernance.compute.stateDraining') : t('homeGovernance.compute.statePaused');
}

export function computeStateDescription(state: ProviderState): string {
  return state === 'active' ? t('homeGovernance.compute.stateActiveBody')
    : state === 'draining' ? t('homeGovernance.compute.stateDrainingBody') : t('homeGovernance.compute.statePausedBody');
}

/** Two accounts of one provider carry the start of their id, so a name stays the same in any order. */
export function computeProviderName(read: ComputeRead, providerId: string): string {
  const row = read.providers.find(({ entry }) => entry.id === providerId);
  if (!row) return t('homeGovernance.compute.unknownProvider');
  const { pluginId, localId } = row.entry.provider;
  const name = row.name ?? localId;
  const isShared = read.providers.filter(({ entry }) => entry.provider.pluginId === pluginId && entry.provider.localId === localId).length > 1;
  return isShared ? `${name} · ${row.entry.id.slice(0, 4)}` : name;
}

export function formatComputeUsd(usd: number): string {
  return formatUsageCost(usd, 'USD');
}

export function formatComputeHours(hours: number): string {
  return formatWithCachedNumberFormatter(Math.round(hours * 10) / 10, undefined);
}

/** The sizes this row's provider offers; none when it names none, or on a Home from before sizes could be chosen. */
export function computeProviderSizes(read: ComputeRead, row: ComputeProviderRow): readonly HomeComputeSizeV1[] {
  const { pluginId, localId } = row.entry.provider;
  const choice = read.choices.find(({ provider }) => provider.pluginId === pluginId && provider.localId === localId);
  return choice?.sizes ?? [];
}

/** What a change asks for so that its answer holds as much as the read it was made on. An older Home refuses the question. */
export function asksComputePolicy(read: ComputeRead): Readonly<{ includeProviderPolicy?: true; includeOperatorDetails?: true; includePayerSpendLimits?: true }> {
  return {
    ...(read.choices.some(({ sizes }) => sizes !== undefined) ? { includeProviderPolicy: true as const } : {}),
    ...(read.payerSpendLimits === undefined ? {} : { includePayerSpendLimits: true as const }),
    ...(read.operatorDetails === undefined ? {} : { includeOperatorDetails: true as const }),
  };
}

type OperatorDetails = NonNullable<ComputeRead['operatorDetails']>[string];

/** What one hour of this size costs at this provider, from the operator's own price; null while that is not known. */
export function computeHourRate(read: ComputeRead, providerId: string, size: HomeComputeSizeV1): string | null {
  const rate = read.operatorDetails?.[providerId]?.sizeRates.find((entry) => entry.size === size);
  return rate ? t('homeGovernance.compute.anHour', { amount: formatComputeUsd(rate.estimatedHourUsd) }) : null;
}

/** What the provider says a stopped computer costs; null where it says nothing. The whole amount is never known. */
export function computeStoppedCost(billing: OperatorDetails['billing'], provider: string): string | null {
  if (!billing) return null;
  const { stoppedBilling, storageCharges } = billing;
  // The sentence for one that bills only storage already names the rate.
  const rate = stoppedBilling === 'not-billed' ? null : describeStoppedStorageRate(storageCharges);
  const compute = stoppedBilling === 'unknown' ? null : describeRetentionConsequence({ kind: 'unused', afterMs: 0, effect: 'stop' },
    { location: 'cloud', stoppedBilling, provider, ...(storageCharges ? { storageCharges } : {}) });
  return [compute, rate === null ? null : t('homeGovernance.compute.storageRate', { rate })].filter(Boolean).join(' ') || null;
}

/** What the month cost here, from the entry's rate; null without one. */
export function computeSpend(row: ComputeProviderRow): number | null {
  const { standardHourUsd } = row.entry;
  return standardHourUsd === undefined ? null : row.standardHoursThisMonth * standardHourUsd;
}

export function computeTotals(read: ComputeRead) {
  const spends = read.providers.map(computeSpend);
  const tracked = spends.filter((spend): spend is number => spend !== null);
  const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
  return {
    running: sum(read.providers.map((row) => row.running)),
    stopped: sum(read.providers.map((row) => row.stopped)),
    hours: sum(read.providers.map((row) => row.standardHoursThisMonth)),
    spend: tracked.length > 0 ? sum(tracked) : null,
    isSpendPartial: tracked.length > 0 && tracked.length < spends.length,
  };
}

/** The last unsuccessful Start's reason in the operator's provider row. */
export function computeStartRefusal(row: ComputeProviderRow): string | null {
  return row.lastStart?.code ? operatorReason(row.lastStart.code) : null;
}

/** A provider's reason as its operator reads it; null for one Happier has no words for. */
function operatorReason(code: string): string | null {
  switch (code) {
    case 'native_billing_required': return t('homeGovernance.compute.billUnpaid');
    case 'native_authorization_failed': return t('homeGovernance.compute.refusedKey');
    default: return describeManagedCreationFailureCode({ code }) ?? null;
  }
}

/** What stands in the row of a recorded computer the provider hasn't confirmed, and why where that is known. */
export function computeExistenceUnsure(machine: ComputeMachine, provider: string): string | null {
  if (!machine.recovery) return null;
  const { reason } = machine.recovery;
  if (reason === 'provider_unavailable') return t('homeGovernance.compute.existenceUnanswered', { provider });
  const why = operatorReason(reason);
  return [t('homeGovernance.compute.existenceUnsure', { provider }), ...(why === null ? [] : [why])].join(' ');
}

/** Why a computer without a Happier record was not deleted; null leaves it to the owner's own words. */
export function computeLeftoverRefusal(code: string | null, provider: string): string | null {
  switch (code) {
    case 'inventory_connection_unavailable': return t('homeGovernance.compute.leftoverNotConnected');
    case 'inventory_resource_missing': return t('homeGovernance.compute.leftoverMissing');
    case 'inventory_ownership_mismatch': return t('homeGovernance.compute.leftoverNotOurs', { provider });
    case 'inventory_resource_recorded': return t('homeGovernance.compute.leftoverRecorded');
    case 'native_delete_blocked': return t('homeGovernance.compute.leftoverDeleteBlocked', { provider });
    case 'provider_unavailable': return t('homeGovernance.compute.refusedUnavailable');
    case 'permission_denied': return t('errors.permissionDenied');
    default: return null;
  }
}

/** Why no computer can start here although the operator wants it to; null when nothing needs them. */
export function computeProviderProblem(row: ComputeProviderRow): string | null {
  if (!row.name) return t('homeGovernance.compute.unknownProvider');
  if (!row.hasKey) return t('homeGovernance.compute.keyMissing');
  return row.lastStart?.result === 'failed' ? computeStartRefusal(row) ?? t('homeGovernance.compute.startFailed') : null;
}
