/** @moduleRealm daemon */
import { createHash } from 'node:crypto';
import { EXTERNAL_AGENT_OBSERVATION_KEY_MAX_CODE_UNITS_V1 } from '@happier-dev/protocol/sessions/external/externalAgentObservationV1';

import type {
    AgentExternalSessionObservationContribution,
    AgentExternalSessionObservationDescribeResourceRequest,
    AgentExternalSessionObservationLinkEvidenceBatchV1,
    AgentExternalSessionObservationResourceGroupingV1,
    AgentExternalSessionObservationWatchFileChangesV1,
} from '../../externalSessionObservation.js';
import { deriveExternalSessionActivity } from '../external.js';

type ObservationFact = AgentExternalSessionObservationLinkEvidenceBatchV1['items'][number]['facts'][number];
const FILE_OBSERVATION_AXES = ['liveness', 'turn_phase', 'boundary'] as const;
const FILE_TURN_AXIS = ['turn_phase'] as const;
// Keep the existing Claude/Codex reconciliation lifetime for shared observations.
const RECONCILIATION_FACT_TTL_MS = 15_000;

/** Hash the adapter's existing identity serialization without changing opaque keys. */
export function createExternalSessionObservationKey(prefix: string, identity: string): string {
    const key = prefix + createHash('sha256').update(identity, 'utf8').digest('base64url');
    if (key.length > EXTERNAL_AGENT_OBSERVATION_KEY_MAX_CODE_UNITS_V1) {
        throw new Error('External session observation exceeds the opaque key limit');
    }
    return key;
}

export function externalSessionObservationExpiresAt(observedAtMs: number): number {
    return Math.min(Number.MAX_SAFE_INTEGER, observedAtMs + RECONCILIATION_FACT_TTL_MS);
}

export function createExternalSessionObservationFailureFacts(observedAtMs: number, allAxes = true): ObservationFact[] {
    return (allAxes ? FILE_OBSERVATION_AXES : FILE_TURN_AXIS).map((axis) => ({
        kind: 'retrieval_failed', axis, evidenceClass: 'reconciliation', observedAtMs,
    }));
}

/** File modification time supplies activity evidence without inferring native turn phase. */
export function createExternalSessionFileActivityFacts(
    params: Readonly<{ updatedAtMs: number; nowMs: number; env?: NodeJS.ProcessEnv }>,
    allAxes = true,
): ObservationFact[] {
    const activity = deriveExternalSessionActivity(params);
    const observedAtMs = params.nowMs;
    const times = { observedAtMs, expiresAtMs: externalSessionObservationExpiresAt(observedAtMs) };
    const evidenceClass = 'reconciliation' as const;
    const fact: ObservationFact = activity === 'active_recently'
        ? { kind: 'recent_activity', evidenceClass, ...times }
        : activity === 'idle'
            ? { kind: 'successful_empty', emptyTurnPhase: 'unsupported', evidenceClass, ...times }
            : { kind: 'retrieval_failed', axis: 'turn_phase', evidenceClass, observedAtMs };
    return allAxes
        ? [fact, { kind: 'unsupported', axis: 'liveness', evidenceClass, observedAtMs },
            { kind: 'unsupported', axis: 'boundary', evidenceClass, observedAtMs }]
        : [fact];
}

type FileInventory = Readonly<{
    mtimeMs: number;
    watchFileChanges?: AgentExternalSessionObservationWatchFileChangesV1;
}>;

/** Describe linked files for the host's watcher and optionally reconcile their activity. */
export function createExternalSessionFileObservation<Identity>(options: Readonly<{
    resourceIdentity(source: AgentExternalSessionObservationDescribeResourceRequest): readonly string[];
    resolveFiles(
        source: AgentExternalSessionObservationDescribeResourceRequest,
        signal: AbortSignal,
    ): Promise<AgentExternalSessionObservationWatchFileChangesV1 | null>;
}> | Readonly<{
    resolveIdentity(source: AgentExternalSessionObservationDescribeResourceRequest): Identity;
    describeIdentity(identity: Identity): AgentExternalSessionObservationResourceGroupingV1;
    inspectFile(identity: Identity, signal: AbortSignal): Promise<FileInventory | null>;
    changeObservation: 'watch_file_changes' | 'reconcile_only';
    env?: NodeJS.ProcessEnv;
    now?: () => number;
    allAxes?: boolean;
}>): AgentExternalSessionObservationContribution {
    function describeResource(source: AgentExternalSessionObservationDescribeResourceRequest) {
        if ('describeIdentity' in options) return options.describeIdentity(options.resolveIdentity(source));
        const resourceKey = createExternalSessionObservationKey('', JSON.stringify(options.resourceIdentity(source)));
        return { resourceKey, linkKey: createExternalSessionObservationKey('', JSON.stringify([resourceKey, source.remoteSessionId])) };
    }

    return {
        describeResource,
        observeResource({ signal }) {
            signal.throwIfAborted();
            return { dispose() {} };
        },
        async reconcileResource({ purpose, resourceKey, links, signal }) {
            signal.throwIfAborted();
            const fileObservation = 'inspectFile' in options ? options : undefined;
            let fileInventory: Promise<FileInventory | null> | undefined;
            function inspect(identity: Identity, linkKey: string) {
                if (!fileObservation) return null;
                const grouping = fileObservation.describeIdentity(identity);
                if (grouping.resourceKey !== resourceKey || grouping.linkKey !== linkKey) return null;
                return fileInventory ??= fileObservation.inspectFile(identity, signal);
            }
            if (purpose === 'observation_evidence') {
                if (fileObservation) {
                    const time = (fileObservation.now ?? Date.now)();
                    const observedAtMs = Number.isFinite(time) ? Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(time))) : 0;
                    const outcomes = await Promise.all(links.map(async ({ linkedSource, linkKey }) => {
                        try {
                            const file = await inspect(fileObservation.resolveIdentity(linkedSource), linkKey);
                            signal.throwIfAborted();
                            if (file) return { linkKey, facts: createExternalSessionFileActivityFacts({
                                updatedAtMs: file.mtimeMs, nowMs: observedAtMs, env: fileObservation.env,
                            }, fileObservation.allAxes) };
                        } catch {
                            signal.throwIfAborted();
                        }
                        return { linkKey, facts: createExternalSessionObservationFailureFacts(observedAtMs, fileObservation.allAxes) };
                    }));
                    return { purpose, outcomes };
                }
                const observedAtMs = Date.now();
                return {
                    purpose,
                    outcomes: links.map(({ linkKey }) => ({
                        linkKey,
                        facts: [{ kind: 'unsupported', axis: 'turn_phase', evidenceClass: 'reconciliation', observedAtMs }],
                    })),
                };
            }
            const prepared = fileObservation?.changeObservation === 'reconcile_only'
                ? links.map(({ linkedSource }) => fileObservation.resolveIdentity(linkedSource))
                : undefined;
            const outcomes = await Promise.all(links.map(async ({ linkedSource, linkKey }, index) => {
                const unavailable = { kind: 'unavailable' as const, linkKey };
                try {
                    if (fileObservation) {
                        const identity = prepared ? prepared[index]! : fileObservation.resolveIdentity(linkedSource);
                        const file = await inspect(identity, linkKey);
                        signal.throwIfAborted();
                        if (!file) return unavailable;
                        const grouping = { resourceKey, linkKey };
                        return {
                            kind: 'described' as const,
                            descriptor: file.watchFileChanges
                                ? { ...grouping, changeObservation: 'watch_file_changes' as const, watchFileChanges: file.watchFileChanges }
                                : { ...grouping, changeObservation: 'reconcile_only' as const },
                        };
                    }
                    const grouping = describeResource(linkedSource);
                    if (grouping.resourceKey !== resourceKey || grouping.linkKey !== linkKey) return unavailable;
                    const watchFileChanges = 'resolveFiles' in options ? await options.resolveFiles(linkedSource, signal) : null;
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
