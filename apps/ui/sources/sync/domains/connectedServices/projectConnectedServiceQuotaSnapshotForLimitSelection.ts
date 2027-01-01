import { isConnectedServiceQuotaMeterApplicableToModel, selectConnectedServiceQuotaMetersForLimitSelection } from '@happier-dev/protocol/connect/connectedServiceQuotaLimitSelection';
import type { ConnectedServiceQuotaLimitSelectionV1, ConnectedServiceQuotaSnapshotV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';

import { resolveConnectedServiceUsageModelFamily } from './connectedServiceRegistry';

type QuotaSnapshot = Pick<ConnectedServiceQuotaSnapshotV1, 'meters'>;

/**
 * The limits of an account that count for one model. Account windows always do; a model's own window only for that
 * exact model, a model family's window only for its families.
 */
export function selectQuotaMetersForModel(
    meters: QuotaSnapshot['meters'],
    service: PluginContributionIdentityV1 | string | null | undefined,
    modelId: string | null,
): QuotaSnapshot['meters'] {
    const model = { modelId: modelId?.trim() || null, modelFamily: resolveConnectedServiceUsageModelFamily(service, modelId?.trim()) };
    return meters.filter(meter => isConnectedServiceQuotaMeterApplicableToModel(meter, model));
}

/**
 * Projects quota meters through a Pool policy while preserving subscription,
 * account, reset-credit, freshness, and identity facts from the source snapshot.
 */
export function projectConnectedServiceQuotaSnapshotForLimitSelection<T extends QuotaSnapshot>(
    snapshot: T | null,
    selection?: ConnectedServiceQuotaLimitSelectionV1,
): T | null {
    if (!snapshot || !selection || selection.mode === 'all') return snapshot;
    return {
        ...snapshot,
        meters: [...selectConnectedServiceQuotaMetersForLimitSelection(snapshot.meters, selection)],
    };
}
