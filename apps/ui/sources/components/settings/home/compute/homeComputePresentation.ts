import type { HomeComputeReadV1 } from '@happier-dev/protocol/home/governance';
import type { HomeComputeProviderV1, HomeComputeSizeV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { HOSTED_COMPUTE_SIZES } from '@happier-dev/protocol/plans/hostedComputeSizes';

import { describeManagedCreationFailureCode } from '@/components/settings/machines/managed/managedCreationPresentation';
import { managedSizeDimensions } from '@/components/settings/machines/managed/managedConfigurationPresentation';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { formatUsageCost } from '@/utils/format/usageNumbers';

export type HomeComputeProviderRow = HomeComputeReadV1['providers'][number];
type ProviderState = HomeComputeProviderV1['state'];

export const HOME_COMPUTE_STATES: readonly ProviderState[] = ['active', 'draining', 'paused'];

export function homeComputeStateLabel(state: ProviderState): string {
  return state === 'active' ? t('homeGovernance.compute.stateActive')
    : state === 'draining' ? t('homeGovernance.compute.stateDraining') : t('homeGovernance.compute.statePaused');
}

export function homeComputeStateDescription(state: ProviderState): string {
  return state === 'active' ? t('homeGovernance.compute.stateActiveBody')
    : state === 'draining' ? t('homeGovernance.compute.stateDrainingBody') : t('homeGovernance.compute.statePausedBody');
}

/** Two accounts of one provider carry the start of their id, so a name stays the same in any order. */
export function homeComputeProviderName(read: HomeComputeReadV1, providerId: string): string {
  const row = read.providers.find(({ entry }) => entry.id === providerId);
  if (!row) return t('homeGovernance.compute.unknownProvider');
  const { pluginId, localId } = row.entry.provider;
  const name = row.name ?? localId;
  const isShared = read.providers.filter(({ entry }) => entry.provider.pluginId === pluginId && entry.provider.localId === localId).length > 1;
  return isShared ? `${name} · ${row.entry.id.slice(0, 4)}` : name;
}

export function formatHomeComputeUsd(usd: number): string {
  return formatUsageCost(usd, 'USD');
}

export function formatHomeComputeHours(hours: number): string {
  return formatWithCachedNumberFormatter(Math.round(hours * 10) / 10, undefined);
}

/** What the month cost here, from the entry's rate; null without one. */
export function homeComputeSpend(row: HomeComputeProviderRow): number | null {
  const { standardHourUsd } = row.entry;
  return standardHourUsd === undefined ? null : row.standardHoursThisMonth * standardHourUsd;
}

export function homeComputeTotals(read: HomeComputeReadV1) {
  const spends = read.providers.map(homeComputeSpend);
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
export function homeComputeStartRefusal(row: HomeComputeProviderRow): string | null {
  switch (row.lastStart?.code) {
    case 'native_billing_required': return t('homeGovernance.compute.billUnpaid');
    case 'native_authorization_failed': return t('homeGovernance.compute.refusedKey');
    default: return row.lastStart?.code ? describeManagedCreationFailureCode({ code: row.lastStart.code }) ?? null : null;
  }
}

/** Why no computer can start here although the operator wants it to; null when nothing needs them. */
export function homeComputeProviderProblem(row: HomeComputeProviderRow): string | null {
  if (!row.name) return t('homeGovernance.compute.unknownProvider');
  if (!row.hasKey) return t('homeGovernance.compute.keyMissing');
  return row.lastStart?.result === 'failed' ? homeComputeStartRefusal(row) ?? t('homeGovernance.compute.startFailed') : null;
}

export function homeComputeSizeText(size: HomeComputeSizeV1): string {
  const { cpuCores, memoryGb } = HOSTED_COMPUTE_SIZES[size];
  return managedSizeDimensions({ cpuCores, memoryBytes: memoryGb * 1024 ** 3 }).join(' · ');
}
