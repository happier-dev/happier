import { createRelayUrlComparableKeySafe } from '@happier-dev/protocol/server/relayDrift';
import { createServerUrlComparableKey } from '@happier-dev/protocol/server/urls/serverUrlComparableKey';

export {
    classifyRelayDrift,
    createRelayUrlComparableKeySafe,
    isDaemonOfAnotherAccount,
    isDaemonOnActiveRelay,
    resolveKnownRelayEquivalentUrl,
    type RelayDriftClassification,
    type RelayDriftRepairAction,
    type RelayDriftStatus,
    resolveThisComputerServiceState,
    type ThisComputerServiceState,
} from '@happier-dev/protocol/server/relayDrift';
export function createRelayOriginComparableKey(rawUrl: string | null | undefined): string | null {
    if (!rawUrl?.trim()) return null;
    try {
        return createServerUrlComparableKey(rawUrl);
    } catch {
        return null;
    }
}

/** Older daemon status keys dropped the path. Do not treat that same-origin key as a second Home address. */
export function readDaemonStatusAlternateRelayUrl(status: Readonly<{
    daemonServerUrl?: string | null;
    daemonComparableKey?: string | null;
}>): string | null {
    const key = createRelayUrlComparableKeySafe(status.daemonComparableKey);
    if (!key || !status.daemonServerUrl) return key;
    const reportedAddress = createRelayUrlComparableKeySafe(status.daemonServerUrl);
    if (key === reportedAddress || key === createRelayOriginComparableKey(status.daemonServerUrl)) return null;
    return key;
}
