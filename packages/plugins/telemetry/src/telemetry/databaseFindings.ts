import { computeCanonicalDomainSeparatedDigest, createCanonicalJsonSigningInput,
    type DeploymentTelemetryServiceV1, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import type { RepeatedQueryEvidence } from '../analysis/requests.js';
import { automationSubjectKeyV1, type AutomationDatabaseFindingSubjectV1 } from '@happier-dev/plugin-sdk/events';
import { PluginError, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/plugin-sdk/errors';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import { CAPTURED_DATABASE_FINDING_EVENT_REF_V1, CAPTURED_DATABASE_FINDING_SUBSCRIPTION_LOCAL_ID_V1,
    DATABASE_PLUGIN_ID_V1, DatabaseFindingCheckpointInputV1Schema, DatabaseFindingCheckpointResultV1Schema,
    databaseEndpointKey, type CapturedDatabaseFindingV1,
    type DatabaseCaptureSourceV1 } from '@happier-dev/database-protocol';
import { projectCaptureFindings, readCaptureFindingEndpointKey } from '../analysis/findings.js';
import { analyzeCaptureQueryRepetitions, analyzeCaptureWorktreeRepetitions, type createCaptureReader } from '../read.js';
import type { CaptureRuntime } from '../runtime.js';
import type { createCaptureBackgroundOwner } from '../background.js';
import { telemetryPartition, TELEMETRY_PARTITION_PREFIX } from './assignments.js';

type BindingSource = NonNullable<DeploymentTelemetryServiceV1['databaseBindings']>;
type EndpointMatches = ReadonlyMap<string, AutomationDatabaseFindingSubjectV1>;
type BindingSnapshot = {
    matches?: EndpointMatches | Promise<EndpointMatches>;
};

type FindingTrace = Awaited<ReturnType<ReturnType<typeof createCaptureReader>['trace']>>;
type FindingEvidence = Pick<FindingTrace, 'summaries' | 'repeatedQueries'> & Partial<Pick<FindingTrace, 'worktreeRepetitions'>>;
type SelectedFindingSubject = Readonly<{
    subject: AutomationDatabaseFindingSubjectV1;
    report?: (finding: CapturedDatabaseFindingV1, normalizedShape: string) => Promise<void>;
}>;
export type AdmitWorktreeFindingSubject = () => Promise<SelectedFindingSubject | undefined>;
export type WorktreeFindingSubjects = ReadonlyMap<string, AdmitWorktreeFindingSubject>;

// Rows written by older collectors establish broker acceptance only.
export const terminalFindingKey = (findingId: string) => `terminal:${findingId}`;

export function createDatabaseFindingCheckpointAction(
    acquireRuntime: ReturnType<typeof createCaptureBackgroundOwner>['acquireRuntime'],
): PluginActionDefinition {
    return {
        title: 'Checkpoint a captured database finding', execution: { target: 'daemon' },
        scopes: ['global'], surfaces: ['plugin'], readOnly: false, dangerLevel: 'writesLocal',
        inputSchema: DatabaseFindingCheckpointInputV1Schema,
        resultSchema: DatabaseFindingCheckpointResultV1Schema,
        async run(rawInput: JsonValue, context: PluginInvocationContext) {
            const input = rawInput as ReturnType<typeof DatabaseFindingCheckpointInputV1Schema.parse>;
            const { caller } = context;
            if (caller?.kind !== 'plugin' || caller.pluginId !== DATABASE_PLUGIN_ID_V1
                || caller.contribution.qualifiedId !== `${DATABASE_PLUGIN_ID_V1}/events/${CAPTURED_DATABASE_FINDING_SUBSCRIPTION_LOCAL_ID_V1}`
                || caller.materialization?.machineId !== input.sourceScope.machineId) {
                throw new PluginError({ code: 'capture_source_unavailable' });
            }
            const { runtime, release } = await acquireRuntime(context);
            try {
                const partition = telemetryPartition(input.source.environmentId);
                const findingId = terminalFindingKey(input.findingId);
                const { at } = input;
                return await runtime.ingest.exclusive(async () => {
                    context.signal.throwIfAborted();
                    if (at === undefined) {
                        const seen = await runtime.store.existingDatabaseFindings(partition, [findingId]);
                        return { kind: seen.has(findingId) ? 'seen' : 'unseen' };
                    }
                    // Clear or collector withdrawal may have removed the captured evidence during Home admission.
                    if (!(await runtime.store.traceDatabaseMemberKeys(partition, input.source.traceId, 'otlp')).size) {
                        return { kind: 'unseen' };
                    }
                    context.signal.throwIfAborted();
                    await runtime.store.retainDatabaseFindings(partition, [{ findingId, at }]);
                    return { kind: 'seen' };
                });
            } finally {
                try { await release(); }
                catch (error) {
                    context.services.logger.warn('Database finding checkpoint cleanup failed', {
                        code: readUnexpectedActionErrorDiagnosticV1(error).errorCode,
                    });
                }
            }
        },
    };
}

export function createDatabaseFindingPublisher(runtime: CaptureRuntime, context: Pick<BackgroundServiceContext, 'signal'> & {
    services: {
        events: Pick<BackgroundServiceContext['services']['events'], 'plugin'>;
        logger: Pick<BackgroundServiceContext['services']['logger'], 'warn'>;
    };
}) {
    return async (input: Readonly<{
        source: DatabaseCaptureSourceV1;
        sourceScope: CapturedDatabaseFindingV1['observation']['sourceScope'];
        partition: string;
        traceIds: readonly string[];
        isCurrent?: () => boolean;
        selectSubjects(trace: FindingEvidence, endpointKeys?: ReadonlyMap<string, string>): ReadonlyMap<RepeatedQueryEvidence, SelectedFindingSubject>
            | Promise<ReadonlyMap<RepeatedQueryEvidence, SelectedFindingSubject>>;
    }>): Promise<void> => {
        const { source, sourceScope, partition, isCurrent } = input;
        const observationReceivedAt = Date.now();
        const stillActive = () => !context.signal.aborted && isCurrent?.() !== false;
        const pageSize = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows;
        async function project(trace: FindingEvidence, traceId: string, endpointKeys?: ReadonlyMap<string, string>) {
            const result: { finding: CapturedDatabaseFindingV1; normalizedShape: string; evidenceIds: readonly string[];
                report?: SelectedFindingSubject['report'] }[] = [];
            if (!stillActive()) return result;
            const selected = await input.selectSubjects(trace, endpointKeys);
            if (!selected.size) return result;
            projectCaptureFindings({ source, sourceScope, pageSize, coverage: await runtime.ingest.readCoverage(partition) },
                trace.summaries, [...selected.keys()], (finding, repetition) => {
                    const match = selected.get(repetition);
                    if (!match) return;
                    const { subject, report } = match;
                    const { v, sourceRef, observedWindow, coverage, summary } = finding;
                    const evidenceIdentity = source.kind === 'worktree'
                        ? finding.evidenceIdentity
                        : computeCanonicalDomainSeparatedDigest('happier.database.capture-binding-shape.v1', [
                            automationSubjectKeyV1(subject), repetition.shape,
                        ]);
                    result.push({ evidenceIds: repetition.observationIds, normalizedShape: repetition.shape, report,
                        finding: { subject, observationReceivedAt, observedDelta: 1,
                            ...(source.kind === 'environment' ? { checkpointSource: { environmentId: source.environmentId, traceId } } : {}),
                            observation: { v, sourceRef, sourceScope, evidenceIdentity, kind: repetition.kind, observedWindow, coverage, summary } } });
                });
            return result;
        }
        async function retain(projected: Awaited<ReturnType<typeof project>>, retained?: ReadonlyMap<string, string>) {
            if (!stillActive()) return;
            const eligible = retained
                ? projected.filter(({ evidenceIds }) => evidenceIds.every(id => retained.has(id)))
                : projected;
            if (eligible.length === 0) return;
            const seen = source.kind === 'worktree' ? undefined : await runtime.store.existingDatabaseFindings(
                partition,
                eligible.map(({ finding }) => terminalFindingKey(finding.observation.evidenceIdentity)),
            );
            const reports: { finding: CapturedDatabaseFindingV1; normalizedShape: string;
                report: NonNullable<SelectedFindingSubject['report']> }[] = [];
            for (const { finding, normalizedShape, report } of eligible) {
                if (report) {
                    reports.push({ finding, normalizedShape, report });
                    continue;
                }
                if (!seen?.has(terminalFindingKey(finding.observation.evidenceIdentity))) {
                    await context.services.events.plugin.emit(CAPTURED_DATABASE_FINDING_EVENT_REF_V1.localId, finding);
                }
            }
            return reports;
        }
        // A newly arrived parent can complete a trace whose query spans were committed earlier.
        const querySource = source.kind === 'environment' ? 'otlp' : 'wire';
        if (!stillActive()) return;
        for await (const trace of runtime.store.databaseFindingEvidence(partition, input.traceIds, querySource)) {
            if (!stillActive()) return;
            const evidence = querySource === 'wire'
                ? { repeatedQueries: [], worktreeRepetitions: analyzeCaptureWorktreeRepetitions(trace.summaries, trace.endpointKeys) }
                : { repeatedQueries: analyzeCaptureQueryRepetitions(trace.summaries) };
            const projected = await project({ summaries: trace.summaries, ...evidence }, trace.traceId, trace.endpointKeys);
            if (!projected.length) continue;
            const reports = await runtime.ingest.exclusive(async () => {
                if (!stillActive()) return;
                // Clear can run while collecting evidence or resolving its bindings.
                return retain(projected, await runtime.store.traceDatabaseMemberKeys(partition, trace.traceId, querySource));
            });
            for (const { finding, normalizedShape, report } of reports ?? []) {
                await report(finding, normalizedShape);
            }
        }
    };
}

export async function selectWorktreeFindingSubjects(trace: FindingEvidence, members: WorktreeFindingSubjects) {
    const candidates = await Promise.all((trace.worktreeRepetitions ?? []).map(async repetition => {
        const admit = members.get(createCanonicalJsonSigningInput(repetition.databaseTarget));
        return [repetition, await admit?.()] as const;
    }));
    const selected = new Map<RepeatedQueryEvidence, SelectedFindingSubject>();
    for (const [repetition, subject] of candidates) {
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
    let bindingsAvailable = true;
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
        bindingsAvailable = change.kind !== 'retired';
        for (const id of change.kind === 'changes' ? change.environmentIds : bindings.keys()) {
            if (!bindings.has(id)) continue;
            bindings.set(id, {});
        }
    });
    return {
        assignmentsChanged(environmentIds: readonly string[]) {
            const assigned = new Set(environmentIds);
            for (const id of bindings.keys()) if (!assigned.has(id)) bindings.delete(id);
            for (const id of assigned) if (!bindings.has(id)) bindings.set(id, {});
        },
        tracesCommitted(partition: string, traceIds: readonly string[]) {
            if (!bindingsAvailable) return;
            const environmentId = partition.slice(TELEMETRY_PARTITION_PREFIX.length);
            const snapshot = bindings.get(environmentId);
            if (!snapshot || partition !== telemetryPartition(environmentId)) return;
            // The binding owner answers an unarmed Account with no rows: no automation consumes evidence, so none is read.
            retain(Promise.resolve(readMatches(environmentId, snapshot)).then(matches => matches.size === 0 ? undefined : publish({
                source: { kind: 'environment', environmentId, serverId }, sourceScope: { serverId, machineId },
                partition, traceIds, isCurrent: () => bindings.get(environmentId) === snapshot,
                async selectSubjects(trace, endpointKeys) {
                    const selected = new Map<RepeatedQueryEvidence, SelectedFindingSubject>();
                    if (!endpointKeys) return selected;
                    for (const repetition of trace.repeatedQueries) {
                        const key = readCaptureFindingEndpointKey(repetition, endpointKeys);
                        const subject = key === undefined ? undefined : matches.get(key);
                        if (subject) selected.set(repetition, { subject });
                    }
                    return selected;
                },
            })));
        },
        async stop() {
            unsubscribe();
            bindings.clear();
            await Promise.all(pending);
        },
    };
}
