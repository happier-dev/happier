import type { DeploymentTelemetryServiceV1 } from '@happier-dev/plugin-sdk';
import type { BackgroundServiceContext, BackgroundServiceRunner } from '@happier-dev/plugin-sdk/background-services';
import { isPluginError, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/plugin-sdk/errors';
import type { DaemonDatabaseService } from '@happier-dev/plugin-sdk/storage';
import { localCaptureBackground, type createCaptureBackgroundOwner } from '../background.js';
import { publishLocalTelemetryCollector } from './activeCollector.js';
import { startTelemetryCollector, type TelemetryCollector } from './collector.js';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { startCollectorIssueProjection } from '../exceptions/collectorIssues.js';
import type { ExceptionIssuePublicationBatch } from '../exceptions/issueWriter.js';
import { createExceptionIssuePublisher } from '../exceptions/publication.js';
import { startProductionFindingObserver } from './productionFindingObserver.js';
import { startDatabaseFindingProjection } from './databaseFindings.js';

export interface TelemetryCollectorRunnerContext {
    signal: AbortSignal;
    services: {
        storage: { daemon: DaemonDatabaseService };
        deploymentTelemetry: DeploymentTelemetryServiceV1;
        logger?: BackgroundServiceContext['services']['logger'];
    };
    /** The full background context; native exception issues use its Account storage and publication services. */
    findings?: Readonly<{ context: BackgroundServiceContext; serverId: string; machineId: string }>;
    issues?: Readonly<{ account: PluginAccountStorageScope | undefined; publicationBatch: ExceptionIssuePublicationBatch }>;
}

export async function runTelemetryCollector(context: TelemetryCollectorRunnerContext,
    owner: ReturnType<typeof createCaptureBackgroundOwner> = localCaptureBackground): Promise<void> {
    if (context.signal.aborted) return;
    const deployedAppPort = context.services.deploymentTelemetry.deployedAppPort;
    const serverId = context.services.deploymentTelemetry.serverId;
    const reportStartupFailure = context.services.deploymentTelemetry.reportReceiverStartupFailure;
    reportStartupFailure?.(null);
    let collector: TelemetryCollector | undefined;
    let withdrawCollector: (() => void) | undefined;
    let withdrawEndpoint: (() => void) | undefined;
    let teams = new Map<string, string>();
    let findings: ReturnType<typeof startProductionFindingObserver> | undefined;
    let databaseFindings: ReturnType<typeof startDatabaseFindingProjection> | undefined;
    let issues: ReturnType<typeof startCollectorIssueProjection> | undefined;

    const reportFindingsFailure = (error: unknown, signal: AbortSignal) => {
        if (!signal.aborted) context.findings?.context.services.logger.warn('Production finding observation is unavailable', {
            code: isPluginError(error) ? error.code : readUnexpectedActionErrorDiagnosticV1(error).errorCode ?? 'action_failed',
        });
    };
    try {
        collector = await startTelemetryCollector({ port: deployedAppPort ?? 0, signal: context.signal,
            host: deployedAppPort === undefined ? '127.0.0.1' : '0.0.0.0',
            async acquireRuntime(assignments) {
                const demand = assignments.length > 0;
                if (!demand && await context.services.storage.daemon.databaseExists?.('capture', { signal: context.signal }) === false) return;
                let acquisition: Awaited<ReturnType<typeof owner.acquireRuntime>> | undefined;
                try {
                    acquisition = await owner.acquireRuntime(context);
                    await acquisition.openStorage();
                } catch (error) {
                    if (error instanceof Error && 'code' in error && error.code === 'daemon_database_quota_exceeded') {
                        reportStartupFailure?.(error.code);
                    }
                    await acquisition?.release().catch((cleanupError: unknown) => {
                        context.services.logger?.warn('Telemetry storage cleanup failed', {
                            code: readUnexpectedActionErrorDiagnosticV1(cleanupError).errorCode ?? 'action_failed',
                        });
                    });
                    throw error;
                }
                if (!demand) return acquisition;

                const lifetime = new AbortController();
                const signal = AbortSignal.any([lifetime.signal, context.signal]);
                const lease = acquisition;
                const runtime = lease.runtime;
                let findingsRunning: Promise<void> | undefined;
                async function release() {
                    lifetime.abort();
                    try { await Promise.all([findingsRunning, databaseFindings?.stop()]); }
                    finally {
                        findings = undefined;
                        databaseFindings = undefined;
                        issues?.stop();
                        issues = undefined;
                        await lease.release();
                    }
                }
                try {
                    const databaseBindings = context.services.deploymentTelemetry.databaseBindings;
                    issues = startCollectorIssueProjection({ account: context.issues?.account, runtime,
                        publicationBatch: context.issues?.publicationBatch ?? (() => async () => {}),
                        teamOf: environmentId => teams.get(environmentId) });
                    if (context.findings && databaseBindings) {
                        databaseFindings = startDatabaseFindingProjection({ ...context.findings, runtime,
                            context: { ...context.findings.context, signal }, source: databaseBindings });
                    }
                    const environmentIds = assignments.map(assignment => assignment.environmentId);
                    databaseFindings?.assignmentsChanged(environmentIds);
                    issues.reconcileEnvironments(environmentIds);

                    if (context.findings) {
                        const findingsContext = context.findings.context;
                        findings = startProductionFindingObserver({ ...context.findings, runtime, context: { ...findingsContext, signal } });
                        findingsRunning = findings.running.catch((error: unknown) => {
                            findings = undefined;
                            reportFindingsFailure(error, signal);
                        });
                    }
                    return { runtime, release };
                } catch (error) {
                    await release();
                    throw error;
                }
            },
            async onRetainedStoreReconciled(runtime) {
                if (!context.findings) return;
                await startProductionFindingObserver({ ...context.findings, runtime, mode: 'once',
                    context: { ...context.findings.context, signal: context.signal } }).running
                    .catch(error => reportFindingsFailure(error, context.signal));
            },
            analytics: owner.analyticsStore(context),
            onAnalyticsReconciliationFailure(error) {
                context.services.logger?.warn('Analytics withdrawal cleanup is unavailable', {
                    code: readUnexpectedActionErrorDiagnosticV1(error).errorCode ?? 'action_failed',
                });
            },
            readAssignments: () => context.services.deploymentTelemetry.readAssignments({ signal: context.signal }),
            subscribeAssignmentsChanged: refresh => context.services.deploymentTelemetry.subscribeAssignmentsChanged(refresh),
            onAssignmentsReconciled(assignments) {
                teams = new Map(assignments.flatMap(assignment => assignment.teamId ? [[assignment.environmentId, assignment.teamId] as const] : []));
                const environmentIds = assignments.map(assignment => assignment.environmentId);
                databaseFindings?.assignmentsChanged(environmentIds);
                issues?.reconcileEnvironments(environmentIds);
            },
            onExceptionsCommitted: (environment, fingerprints) => issues?.observe(environment, fingerprints),
            onTraceBatchCommitted: (partition, traceIds) => {
                findings?.tracesCommitted(partition, traceIds);
                databaseFindings?.tracesCommitted(partition, traceIds);
            },
            onEndpointChanged(endpoint) {
                withdrawEndpoint?.();
                withdrawEndpoint = endpoint === null ? undefined
                    : context.services.deploymentTelemetry.exposeEndpoint(() => endpoint);
            },
        });
        if (serverId && owner === localCaptureBackground) withdrawCollector = publishLocalTelemetryCollector(serverId, collector);
        const shutdown = new Promise<void>(resolve => {
            if (context.signal.aborted) resolve();
            else context.signal.addEventListener('abort', () => resolve(), { once: true });
        });
        await shutdown;
    } catch (error) {
        if (!context.signal.aborted) throw error;
    } finally {
        withdrawCollector?.();
        withdrawEndpoint?.();
        withdrawEndpoint = undefined;
        await collector?.stop();
    }
}
export const telemetryCollectorRunner: BackgroundServiceRunner = context => {
    const serverId = context.services.deploymentTelemetry.serverId;
    const machineId = context.materialization?.machineId;
    return runTelemetryCollector({ ...context,
        ...(serverId && machineId ? { findings: { context, serverId, machineId } } : {}),
        issues: { account: context.services.storage.account, publicationBatch: createExceptionIssuePublisher(context) },
    });
};
