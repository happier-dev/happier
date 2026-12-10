/** @moduleRealm daemon */
import { createHash } from 'node:crypto';

import type {
    AgentExternalSessionObservationContribution,
    AgentExternalSessionObservationDescribeResourceRequest,
    AgentExternalSessionObservationWatchFileChangesV1,
} from '../../externalSessionObservation.js';

/** Describe linked transcript files for the host's watcher. This adapter supplies no native turn-phase evidence. */
export function createExternalSessionFileObservation(options: Readonly<{
    resourceIdentity(source: AgentExternalSessionObservationDescribeResourceRequest): readonly string[];
    resolveFiles(
        source: AgentExternalSessionObservationDescribeResourceRequest,
        signal: AbortSignal,
    ): Promise<AgentExternalSessionObservationWatchFileChangesV1 | null>;
}>): AgentExternalSessionObservationContribution {
    function key(values: readonly string[]): string {
        return createHash('sha256').update(JSON.stringify(values)).digest('base64url');
    }

    function describeResource(source: AgentExternalSessionObservationDescribeResourceRequest) {
        const resourceKey = key(options.resourceIdentity(source));
        return { resourceKey, linkKey: key([resourceKey, source.remoteSessionId]) };
    }

    return {
        describeResource,
        observeResource({ signal }) {
            signal.throwIfAborted();
            return { dispose() {} };
        },
        async reconcileResource({ purpose, resourceKey, links, signal }) {
            signal.throwIfAborted();
            if (purpose === 'observation_evidence') {
                const observedAtMs = Date.now();
                return {
                    purpose,
                    outcomes: links.map(({ linkKey }) => ({
                        linkKey,
                        facts: [{ kind: 'unsupported', axis: 'turn_phase', evidenceClass: 'reconciliation', observedAtMs }],
                    })),
                };
            }
            const outcomes = await Promise.all(links.map(async ({ linkedSource, linkKey }) => {
                const unavailable = { kind: 'unavailable' as const, linkKey };
                try {
                    const grouping = describeResource(linkedSource);
                    if (grouping.resourceKey !== resourceKey || grouping.linkKey !== linkKey) return unavailable;
                    const watchFileChanges = await options.resolveFiles(linkedSource, signal);
                    signal.throwIfAborted();
                    if (!watchFileChanges) return unavailable;
                    return {
                        kind: 'described' as const,
                        descriptor: { ...grouping, changeObservation: 'watch_file_changes' as const, watchFileChanges },
                    };
                } catch {
                    signal.throwIfAborted();
                    return unavailable;
                }
            }));
            return { purpose, outcomes };
        },
    };
}
