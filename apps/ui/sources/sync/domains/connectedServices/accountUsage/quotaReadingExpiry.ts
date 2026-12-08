/**
 * A reading keeps its value and reset when its producer's freshness window ends.
 * This deadline only decides when its presentation must say that it is old.
 */
export {
    hasConnectedServiceQuotaFreshnessExpired as isQuotaReadingExpired,
    resolveConnectedServiceQuotaFreshUntilMs as resolveQuotaReadingExpiry,
} from '@happier-dev/protocol/connect/quotaObservationTime';
