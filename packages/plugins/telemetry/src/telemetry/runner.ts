import type { DeploymentTelemetryServiceV1 } from '@happier-dev/plugin-sdk';
import type { BackgroundServiceContext, BackgroundServiceRunner } from '@happier-dev/plugin-sdk/background-services';
import { isPluginError, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/plugin-sdk/errors';
import type { DaemonDatabaseService } from '@happier-dev/plugin-sdk/storage';
import { localCaptureBackground, type createCaptureBackgroundOwner } from '../background.js';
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
let activeCollector: { serverId: string; collector: TelemetryCollector } | undefined;

/** Reuse the production collector's push-reconciled assignments for checks on this daemon and Home. */
export function readLocalTelemetryCollector(serverId: string | undefined): Pick<TelemetryCollector, 'assignment'> | undefined {
    return activeCollector && activeCollector.serverId === serverId ? activeCollector.collector : undefined;
}

export async function runTelemetryCollector(context: TelemetryCollectorRunnerContext,
    owner: ReturnType<typeof createCaptureBackgroundOwner> = localCaptureBackground): Promise<void> {
    if (context.signal.aborted) return;
    const deployedAppPort = context.services.deploymentTelemetry.deployedAppPort;
    const serverId = context.services.deploymentTelemetry.serverId;
    const reportStartupFailure = context.services.deploymentTelemetry.reportReceiverStartupFailure;
    reportStartupFailure?.(null);
    const acquisition = await owner.acquireRuntime(context).catch((error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'daemon_database_quota_exceeded') {
            reportStartupFailure?.(error.code);
        }
        throw error;
    });
    let collector: TelemetryCollector | undefined;
    let withdrawEndpoint: (() => void) | undefined;
    let teams = new Map<string, string>();
    let findings: ReturnType<typeof startProductionFindingObserver> | undefined;
    let findingsRunning: Promise<void> | undefined;
    let databaseFindings: ReturnType<typeof startDatabaseFindingProjection> | undefined;
    const issues = startCollectorIssueProjection({ account: context.issues?.account, runtime: acquisition.runtime,
        publicationBatch: context.issues?.publicationBatch ?? (() => async () => {}), teamOf: environmentId => teams.get(environmentId) });
    try {
        const databaseBindings = context.services.deploymentTelemetry.databaseBindings;
        if (context.findings && databaseBindings) {
            databaseFindings = startDatabaseFindingProjection({ ...context.findings, runtime: acquisition.runtime,
                context: { ...context.findings.context, signal: context.signal }, source: databaseBindings });
        }
        collector = await startTelemetryCollector({ port: deployedAppPort ?? 0, signal: context.signal,
            host: deployedAppPort === undefined ? '127.0.0.1' : '0.0.0.0', runtime: acquisition.runtime,
            analytics: owner.analyticsStore(context),
            readAssignments: () => context.services.deploymentTelemetry.readAssignments({ signal: context.signal }),
            subscribeAssignmentsChanged: refresh => context.services.deploymentTelemetry.subscribeAssignmentsChanged(refresh),
            onAssignmentsReconciled(assignments) {
                teams = new Map(assignments.flatMap(assignment => assignment.teamId ? [[assignment.environmentId, assignment.teamId] as const] : []));
                const environmentIds = assignments.map(assignment => assignment.environmentId);
                databaseFindings?.assignmentsChanged(environmentIds);
                issues.reconcileEnvironments(environmentIds);
            },
            onExceptionsCommitted: (environment, fingerprints) => issues.observe(environment, fingerprints),
            onTraceBatchCommitted: (partition, traceIds) => {
                findings?.tracesCommitted(partition, traceIds);
                databaseFindings?.tracesCommitted(partition, traceIds);
            },
            onAnalyticsUnavailable() {
                if (!context.signal.aborted) context.services.logger?.warn('Product analytics storage reconciliation is unavailable');
            },
            onEndpointChanged(endpoint) {
                withdrawEndpoint?.();
                withdrawEndpoint = endpoint === null ? undefined
                    : context.services.deploymentTelemetry.exposeEndpoint(() => endpoint);
            },
        });
        if (serverId && owner === localCaptureBackground) activeCollector = { serverId, collector };
        if (context.findings) {
            const findingsContext = context.findings.context;
            findings = startProductionFindingObserver({ ...context.findings, runtime: acquisition.runtime,
                context: { ...findingsContext, signal: context.signal },
            });
            findingsRunning = findings.running.catch((error: unknown) => {
                findings = undefined;
                if (!context.signal.aborted) findingsContext.services.logger.warn('Production finding observation is unavailable', {
                    code: isPluginError(error) ? error.code : readUnexpectedActionErrorDiagnosticV1(error).errorCode ?? 'action_failed',
                });
            });
        }
        const shutdown = new Promise<void>(resolve => {
            if (context.signal.aborted) resolve();
            else context.signal.addEventListener('abort', () => resolve(), { once: true });
        });
        await shutdown;
    } catch (error) {
        if (!context.signal.aborted) throw error;
    } finally {
        if (activeCollector?.collector === collector) activeCollector = undefined;
        withdrawEndpoint?.();
        withdrawEndpoint = undefined;
        try { await collector?.stop(); }
        finally {
            try { await Promise.all([findingsRunning, databaseFindings?.stop()]); }
            finally { issues.stop(); await acquisition.release(); }
        }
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
