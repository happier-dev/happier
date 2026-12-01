import { computeCanonicalDomainSeparatedDigest, createCanonicalJsonSigningInput, type DeploymentTelemetryServiceV1 } from '@happier-dev/plugin-sdk';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import type { RepeatedQueryEvidence } from '../analysis/requests.js';
import { automationSubjectKeyV1, type AutomationDatabaseFindingSubjectV1 } from '@happier-dev/plugin-sdk/events';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import { CAPTURED_DATABASE_FINDING_EVENT_REF_V1, databaseEndpointKey, type CapturedDatabaseFindingV1,
    type DatabaseCaptureSourceV1 } from '@happier-dev/database-protocol';
import { projectCaptureFindings } from '../analysis/findings.js';
import { analyzeCaptureQueryRepetitions, analyzeCaptureWorktreeRepetitions, type createCaptureReader } from '../read.js';
import type { CaptureRuntime } from '../runtime.js';
import { telemetryPartition, TELEMETRY_PARTITION_PREFIX } from './assignments.js';

type BindingSource = NonNullable<DeploymentTelemetryServiceV1['databaseBindings']>;
type EndpointMatches = ReadonlyMap<string, AutomationDatabaseFindingSubjectV1>;
type BindingSnapshot = {
    matches?: EndpointMatches | Promise<EndpointMatches>;
};

type FindingTrace = Awaited<ReturnType<ReturnType<typeof createCaptureReader>['trace']>>;
type FindingEvidence = Pick<FindingTrace, 'summaries' | 'repeatedQueries'> & Partial<Pick<FindingTrace, 'worktreeRepetitions'>>;
export type WorktreeFindingSubjects = ReadonlyMap<string, AutomationDatabaseFindingSubjectV1>;

export function createDatabaseFindingPublisher(runtime: CaptureRuntime, context: Pick<BackgroundServiceContext, 'signal'> & {
    services: { events: Pick<BackgroundServiceContext['services']['events'], 'plugin'> };
}) {
    return async (input: Readonly<{
        source: DatabaseCaptureSourceV1;
        sourceScope: CapturedDatabaseFindingV1['observation']['sourceScope'];
        partition: string;
        traceIds: readonly string[];
        isCurrent?: () => boolean;
        selectSubjects(trace: FindingEvidence, endpointKeys?: ReadonlyMap<string, string>): ReadonlyMap<RepeatedQueryEvidence, AutomationDatabaseFindingSubjectV1>
            | Promise<ReadonlyMap<RepeatedQueryEvidence, AutomationDatabaseFindingSubjectV1>>;
    }>): Promise<void> => {
        const { source, sourceScope, partition, isCurrent } = input;
        const observationReceivedAt = Date.now();
        const stillActive = () => !context.signal.aborted && isCurrent?.() !== false;
        const pageSize = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows;
        async function project(trace: FindingEvidence, endpointKeys?: ReadonlyMap<string, string>) {
            const result: { finding: CapturedDatabaseFindingV1; evidenceIds: readonly string[] }[] = [];
            if (!stillActive()) return result;
            const selected = await input.selectSubjects(trace, endpointKeys);
            if (!selected.size) return result;
            projectCaptureFindings({ source, sourceScope, pageSize, coverage: runtime.ingest.coverage(partition) },
                trace.summaries, [...selected.keys()], (finding, repetition) => {
                    const subject = selected.get(repetition);
                    if (!subject) return;
                    const { v, sourceRef, observedWindow, coverage, summary } = finding;
                    const evidenceIdentity = computeCanonicalDomainSeparatedDigest('happier.database.capture-binding-shape.v1', [
                        automationSubjectKeyV1(subject), repetition.shape,
                    ]);
                    result.push({ evidenceIds: repetition.observationIds,
                        finding: { subject, observationReceivedAt, observedDelta: 1,
                            observation: { v, sourceRef, sourceScope, evidenceIdentity, kind: repetition.kind, observedWindow, coverage, summary } } });
                });
            return result;
        }
        async function retain(projected: Awaited<ReturnType<typeof project>>, retained?: ReadonlyMap<string, string>) {
            if (!stillActive()) return;
            for (const { finding, evidenceIds } of projected) {
                if (retained && !evidenceIds.every(id => retained.has(id))) continue;
                const { evidenceIdentity, observedWindow } = finding.observation;
                // The ingest writer serializes first observation with both replay and Clear.
                // Workbench forwards the stable identity to Home for Event and Run dedupe.
                if (!await runtime.store.hasDatabaseFinding(partition, evidenceIdentity)) {
                    await context.services.events.plugin.emit(CAPTURED_DATABASE_FINDING_EVENT_REF_V1.localId, finding);
                }
                await runtime.store.retainDatabaseFinding(partition, evidenceIdentity, observedWindow.toMs);
            }
        }
        // A newly arrived parent can complete a trace whose query spans were committed earlier.
        const querySource = source.kind === 'environment' ? 'otlp' : 'wire';
        if (!stillActive()) return;
        for await (const trace of runtime.store.databaseFindingEvidence(partition, input.traceIds, querySource)) {
            if (!stillActive()) return;
            const evidence = querySource === 'wire'
                ? { repeatedQueries: [], worktreeRepetitions: analyzeCaptureWorktreeRepetitions(trace.summaries, trace.endpointKeys) }
                : { repeatedQueries: analyzeCaptureQueryRepetitions(trace.summaries) };
            const projected = await project({ summaries: trace.summaries, ...evidence }, trace.endpointKeys);
            if (!projected.length) continue;
            await runtime.ingest.exclusive(async () => {
                if (!stillActive()) return;
                // Clear can run while collecting evidence or resolving its bindings.
                await retain(projected, await runtime.store.traceDatabaseMemberKeys(partition, trace.traceId, querySource));
            });
        }
    };
}

export function selectWorktreeFindingSubjects(trace: FindingEvidence, members: WorktreeFindingSubjects) {
    const selected = new Map<RepeatedQueryEvidence, AutomationDatabaseFindingSubjectV1>();
    for (const repetition of trace.worktreeRepetitions ?? []) {
        const subject = members.get(createCanonicalJsonSigningInput(repetition.databaseTarget));
        if (subject) selected.set(repetition, subject);
    }
    return selected;
}

export function startDatabaseFindingProjection(input: Readonly<{
    context: BackgroundServiceContext;
    runtime: CaptureRuntime;
    source: BindingSource;
    serverId: string;
    machineId: string;
}>) {
    const { context, runtime, source, serverId, machineId } = input;
    const publish = createDatabaseFindingPublisher(runtime, context);
    const bindings = new Map<string, BindingSnapshot>();
    let retired = false;
    const pending = new Set<Promise<void>>();
    const report = () => {
        if (!context.signal.aborted) context.services.logger.warn('Database Capture finding delivery is unavailable');
    };
    function retain(operation: Promise<void>) {
        const tracked = operation.catch(report).finally(() => pending.delete(tracked));
        pending.add(tracked);
    }
    function readMatches(environmentId: string, snapshot: BindingSnapshot) {
        return snapshot.matches ??= source.read(environmentId, context.signal).then(rows =>
            snapshot.matches = new Map(rows.map(row => [databaseEndpointKey(row), row.subject])),
        ).catch(error => {
            snapshot.matches = undefined;
            throw error;
        });
    }
    const unsubscribe = source.subscribeChanged(change => {
        if (change.kind === 'retired') {
            retired = true;
            bindings.clear();
            return;
        }
        for (const id of change.kind === 'changes' ? change.environmentIds : bindings.keys()) {
            if (!bindings.has(id)) continue;
            bindings.set(id, {});
        }
    });
    return {
        assignmentsChanged(environmentIds: readonly string[]) {
            if (retired) return;
            const assigned = new Set(environmentIds);
            for (const id of bindings.keys()) if (!assigned.has(id)) bindings.delete(id);
            for (const id of assigned) if (!bindings.has(id)) bindings.set(id, {});
        },
        tracesCommitted(partition: string, traceIds: readonly string[]) {
            const environmentId = partition.slice(TELEMETRY_PARTITION_PREFIX.length);
            const snapshot = bindings.get(environmentId);
            if (!snapshot || partition !== telemetryPartition(environmentId)) return;
            if (snapshot.matches instanceof Map && snapshot.matches.size === 0) return;
            retain(publish({ source: { kind: 'environment', environmentId, serverId }, sourceScope: { serverId, machineId },
                partition, traceIds, isCurrent: () => bindings.get(environmentId) === snapshot,
                async selectSubjects(trace, endpointKeys) {
                    const selected = new Map<RepeatedQueryEvidence, AutomationDatabaseFindingSubjectV1>();
                    if (!endpointKeys || !trace.repeatedQueries.some(repetition => endpointKeys.has(repetition.observationIds[0]))) return selected;
                    const matches = await readMatches(environmentId, snapshot);
                    for (const repetition of trace.repeatedQueries) {
                        const key = endpointKeys.get(repetition.observationIds[0]);
                        const subject = key === undefined ? undefined : matches.get(key);
                        if (subject && repetition.observationIds.every(id => endpointKeys.get(id) === key)) {
                            selected.set(repetition, subject);
                        }
                    }
                    return selected;
                },
            }));
        },
        async stop() {
            unsubscribe();
            bindings.clear();
            await Promise.all(pending);
        },
    };
}
