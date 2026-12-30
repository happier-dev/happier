import { EnvironmentSavedHealthReadActionMetadataV1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { DaemonPluginStructuredMessageActionExecuteRequestSchema, type DaemonPluginStructuredMessageActionExecuteRequest } from '@happier-dev/protocol/plugins/actions/daemonInvocationV1';
import { DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1, DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1,
    TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1, TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { databaseActionMetadata } from '@happier-dev/protocol/actions/databaseActionMetadata';
import { isEnvironmentIssuesReadAdmissionV1, isTerminalDeploymentTelemetryReadAdmissionV1, type DeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { PluginActionInvocationSurfaceV2 } from '@happier-dev/plugin-sdk/actions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

export type MachinePluginActionExecuteOptions = Readonly<Omit<DaemonPluginStructuredMessageActionExecuteRequest, 'machineId' | 'executionSurface' | 'expectedContributorOccurrenceId'> & {
    executionSurface: PluginActionInvocationSurfaceV2;
    /** A Home-admitted Environment carrier can resolve the receiver without a Machine projection. */
    expectedContributorOccurrenceId?: DaemonPluginStructuredMessageActionExecuteRequest['expectedContributorOccurrenceId'];
    serverId?: string | null;
    timeoutMs?: number | null;
    signal?: AbortSignal;
    accountLifetime?: ServerAccountScopeLifetime | null;
    isCurrent?: () => boolean;
}>;

/** Local routing for an Environment Action. Home admits the requester. */
export function readEnvironmentTelemetryActionCarrier(admission: DeploymentReadAdmissionV1 | undefined, input: unknown) {
    if (!admission) return undefined;
    if ('savedHealthWatcher' in admission) {
        const { environmentId, serverId } = admission.savedHealthWatcher;
        return { kind: 'nativeRead' as const, environmentId, serverId, metadata: EnvironmentSavedHealthReadActionMetadataV1 };
    }
    if (!('telemetryCollector' in admission)) return undefined;
    const [environmentId] = admission.telemetryCollector.environmentIds;
    const { serverId } = admission.telemetryCollector;
    if (isEnvironmentIssuesReadAdmissionV1(admission)) return { kind: 'environmentIssues' as const, environmentId, serverId };
    if (isTerminalDeploymentTelemetryReadAdmissionV1(admission)) return { kind: 'nativeRead' as const, environmentId, serverId };
    if (admission.telemetryCollector.environmentIds.length !== 1) return undefined;
    const actionId = formatQualifiedPluginActionId(admission.action);
    if (actionId === TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1) return { kind: 'issueStatus' as const, environmentId, serverId };
    const { memberCollectorId, ...actionInput } = readRecord(input);
    const { issueId, fingerprint, kind } = actionInput;
    const captureDetail = actionId === DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1 || actionId === DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1;
    const memberIssueRead = actionId === TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1
        && typeof issueId === 'string' && issueId.length > 0 && fingerprint === undefined;
    const requestDetail = actionId === DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1
        || actionId === DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1 && kind === 'log';
    // The source supplies the member's collector placement. Home authorizes the requester and the addressed collector.
    if ((memberIssueRead || requestDetail) && typeof memberCollectorId === 'string' && memberCollectorId.length > 0) {
        return { kind: 'environmentMemberRead' as const, environmentId, serverId, machineId: memberCollectorId, actionInput };
    }
    if (captureDetail) return { kind: 'nativeRead' as const, environmentId, serverId, metadata: databaseActionMetadata[actionId] };
    return undefined;
}

/** Execution and observation borrow the same captured Account/Home authority. */
export function isMachinePluginActionScopeCurrent(opts: MachinePluginActionExecuteOptions): boolean {
    return opts.accountLifetime === undefined || (opts.accountLifetime?.isCurrent() === true
        && (!opts.serverId || areServerProfileIdentifiersEquivalent(opts.serverId, opts.accountLifetime.scope.serverId)));
}

/** One strict wire projection for daemon Action execution and dependency observation. */
export function buildMachinePluginActionExecuteRequest(machineId: string, opts: MachinePluginActionExecuteOptions): DaemonPluginStructuredMessageActionExecuteRequest {
    return DaemonPluginStructuredMessageActionExecuteRequestSchema.parse({
        machineId,
        ...(opts.requestId ? { requestId: opts.requestId } : {}),
        expectedContributorOccurrenceId: opts.expectedContributorOccurrenceId,
        qualifiedActionId: opts.qualifiedActionId,
        ...(opts.requiredReadOnly ? { requiredReadOnly: true } : {}),
        ...(opts.input === undefined ? {} : { input: opts.input }),
        ...(opts.fileUploadSourceId === undefined ? {} : { fileUploadSourceId: opts.fileUploadSourceId }),
        ...(opts.selectedActionInputCarrier === undefined
            ? {}
            : { selectedActionInputCarrier: opts.selectedActionInputCarrier }),
        ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
        ...(opts.messageActionReference ? { messageActionReference: opts.messageActionReference } : {}),
        ...(opts.resolveClientMessageContext ? { resolveClientMessageContext: true } : {}),
        executionSurface: opts.executionSurface,
        ...(opts.invocation ? { invocation: opts.invocation } : {}),
        ...(opts.presentUserIntent ? { presentUserIntent: opts.presentUserIntent } : {}),
    });
}

