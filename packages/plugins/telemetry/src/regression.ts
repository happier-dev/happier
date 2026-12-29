import { computeCanonicalDomainSeparatedDigest, PluginError, type PluginInvocationContext, type ProtocolActionSchemaInput } from '@happier-dev/plugin-sdk';
import { isPluginError, withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import { deploymentSettledReceiptStateV1, projectNativeJsonValueForTransport, type ProtocolSchemaOutput } from '@happier-dev/plugin-sdk/protocol';
import { TELEMETRY_KEY_FLOW_HEALTH_KIND_V1, TELEMETRY_REGRESSIONS_COMPARE_COLLECTOR_ACTION_ID_V1, TELEMETRY_REGRESSIONS_SCHEDULE_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { databaseActionLocalIdV1, databaseActionMetadata, isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { resolveDeploymentTelemetryFunnelsV1 } from '@happier-dev/plugin-sdk/database';
import {
    buildTriageEntryRouteSegmentV1, isTriageSourceConnectedAccountInstanceV1,
    type TriageEntryRefV1, triageSourceBindingComponentsV1, TriageListInstancesResultV1Schema,
    TriageTaskWriteResultV1Schema, type TriageSourceConnectedAccountBindingV1,
} from '@happier-dev/triage-protocol/v1';
import { selectFunnel } from './analytics/funnels.js';
import { telemetryPartition } from './telemetry/assignments.js';
import { localCaptureBackground } from './background.js';
import { evaluateKeyFlowWindow, keyFlowCapabilityDisabledReason, readKeyFlowWindows } from './health.js';
import { keyFlowConfigSchema } from './healthSchemas.js';
import { regressionCompareInputSchema, regressionCompareResultSchema, regressionScheduleInputSchema,
    regressionScheduleResultSchema, publishComparisonInputSchema, publishComparisonResultSchema, settleIncidentsInputSchema, settleIncidentsResultSchema } from './regressionSchemas.js';
import { compareProductRegression, compareWindows, inconclusiveRegression, productAnalyticsBreakdownLimit, resolveDeploymentRegression } from './regressionComparison.js';
import { PUBLISH_COMPARISON_LOCAL_ID, SENTRY_ISSUE_STATUS_ACTION, SENTRY_LIST_INSTANCES_ACTION, SETTLE_INCIDENTS_LOCAL_ID } from './regressionActionIds.js';
import { deploymentRegressionHistory } from './deploymentRegressionHistory.js';

function metadata(id: typeof TELEMETRY_REGRESSIONS_COMPARE_COLLECTOR_ACTION_ID_V1 | typeof TELEMETRY_REGRESSIONS_SCHEDULE_ACTION_ID_V1) {
    const declaration = databaseActionMetadata[id];
    return { ...declaration, scopes: ['global', 'machine'] as const, surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'] as const,
        execution: { target: 'daemon' as const } };
}

type ComparisonInput = ProtocolSchemaOutput<typeof regressionCompareInputSchema>;
type NamedComparison = Extract<ComparisonInput, { measure: object }>;
type AnalyticsMeasure = 'events' | 'funnelConversion' | 'product';
/** What to compare: what the caller names, what the saved Key flow check it chose measures, or else the product events. */
async function namedComparison(input: ComparisonInput, context: PluginInvocationContext): Promise<NamedComparison> {
    if ('measure' in input) return input;
    const { healthCheck, ...address } = input;
    if (healthCheck === undefined) return { ...address, measure: { kind: 'events' } };
    const source = await context.services.healthChecks.readSource({ sourceInstanceId: healthCheck }, { signal: context.signal });
    const check = source.checks.find(({ kind }) => kind.pluginId === TELEMETRY_KEY_FLOW_HEALTH_KIND_V1.pluginId
        && kind.localId === TELEMETRY_KEY_FLOW_HEALTH_KIND_V1.localId);
    if (!check) throw new PluginError({ code: 'health_check_kind_unavailable' });
    const { environmentId, serviceName, measure } = keyFlowConfigSchema.parse(check.config);
    if (environmentId !== address.environmentId) throw new PluginError({ code: 'health_check_subject_mismatch' });
    return { ...address, serviceName, measure };
}
function isAnalyticsComparison(input: NamedComparison): input is Extract<NamedComparison, { measure: { kind: AnalyticsMeasure } }> {
    return input.measure.kind === 'events' || input.measure.kind === 'funnelConversion' || input.measure.kind === 'product';
}

async function discoverSentrySettlementBinding(context: PluginInvocationContext, options: { signal: AbortSignal }) {
    const result = await context.services.actions.execute(SENTRY_LIST_INSTANCES_ACTION, { v: 1 }, options);
    if (isPluginActionApprovalRequestCreated(result)) return result;

    const listing = TriageListInstancesResultV1Schema.parse(result);
    if (listing.kind === 'failed') return listing;
    if (listing.kind === 'incomplete') {
        const failure = listing.failure ?? listing.failures[0]?.failure;
        return { kind: 'uncertain' as const, ...(failure ? { failure } : {}) };
    }
    const firstFailure = listing.failures[0]?.failure;
    if (firstFailure) return { kind: 'failed' as const, failure: firstFailure };
    if (!listing.candidates.length) return;

    // Keep the discovery fallback's existing requirement for one account covering the listing.
    const organizations = new Set(listing.candidates.map(candidate => candidate.localInstanceKey));
    const accounts = new Map<string, { binding: TriageSourceConnectedAccountBindingV1; organizations: Set<string> }>();
    for (const candidate of listing.candidates) {
        if (!isTriageSourceConnectedAccountInstanceV1(candidate)) continue;
        const key = JSON.stringify(triageSourceBindingComponentsV1(candidate.binding));
        let account = accounts.get(key);
        if (!account) {
            account = { binding: candidate.binding, organizations: new Set() };
            accounts.set(key, account);
        }
        account.organizations.add(candidate.localInstanceKey);
    }
    for (const account of accounts.values()) {
        if (account.organizations.size === organizations.size) return { kind: 'selected' as const, binding: account.binding };
    }
    return { kind: 'uncertain' as const };
}

/** What a person reads in the alert's title. */
const measureWords: Readonly<Record<string, string>> = { errorRate: 'error rate', funnelConversion: 'funnel conversion' };

export const telemetryRegressionActions = {
    [PUBLISH_COMPARISON_LOCAL_ID]: {
        title: { key: 'plugins.telemetry.actions.capture.regressions.publish', fallback: 'Report a deployment comparison' },
        description: 'Report what the check after a deployment found, through the alert settings saved for its Environment.',
        scopes: ['global', 'machine'] as const, surfaces: ['plugin', 'cli', 'agent'] as const,
        execution: { target: 'daemon' as const }, dangerLevel: 'safe' as const, readOnly: false,
        inputSchema: publishComparisonInputSchema, resultSchema: publishComparisonResultSchema,
        async run(input: ProtocolActionSchemaInput<typeof publishComparisonInputSchema>, context: PluginInvocationContext) {
            const { serverId, environmentId, serviceName, measure, deploymentId, comparison, change, worseEvent } = input;
            const changePercent = worseEvent?.changePercent ?? input.changePercent;
            const publish = context.services.deploymentDatabases?.publishDeploymentComparison;
            if (!publish) throw new PluginError({ code: 'deployment_target_role_unavailable' });
            const measured = measure.kind === 'route' ? `${measure.routes.map(route => `${route.method} ${route.route}`).join(', ')} ${measureWords[measure.statistic] ?? measure.statistic}`
                : worseEvent ? worseEvent.name : measure.kind === 'runtime' ? `${measure.metricName} ${measure.statistic}` : measureWords[measure.kind] ?? measure.kind;
            await publish({ serverId, environmentId, deploymentId, outcome: comparison,
                ...(changePercent !== null ? { changePercent } : change === undefined ? {} : { percentFromZero: change * 100 }),
                checkId: computeCanonicalDomainSeparatedDigest('happier.telemetry.deployment-comparison.v1',
                    [serviceName ?? '', JSON.stringify(measure)]),
                label: serviceName ? `${serviceName} ${measured}` : measured });
            return { published: true as const };
        },
    },
    [SETTLE_INCIDENTS_LOCAL_ID]: {
        title: { key: 'plugins.telemetry.actions.capture.regressions.settle-incidents', fallback: 'Settle incidents after a deployment' },
        description: 'Settle linked incident Tasks using the deployment comparison and their verified pull requests.',
        scopes: ['global', 'machine'] as const, surfaces: ['plugin', 'cli', 'agent'] as const,
        execution: { target: 'daemon' as const }, dangerLevel: 'writesLocal' as const, readOnly: false, changesAccount: true,
        confirmation: { title: { key: 'plugins.telemetry.text.settleIncidentsAfterThisDeploymentQuestion', fallback: 'Settle incidents after this deployment?' },
            body: { key: 'plugins.telemetry.text.completesLinkedTasksWhenTelemetryIsClean', fallback: 'Completes linked Tasks when telemetry is clean and reopens them when it regresses.' }, confirmLabel: { key: 'plugins.telemetry.text.settleIncidents', fallback: 'Settle incidents' } },
        inputSchema: settleIncidentsInputSchema, resultSchema: settleIncidentsResultSchema,
        async run(input: ProtocolActionSchemaInput<typeof settleIncidentsInputSchema>, context: PluginInvocationContext) {
            const { environmentId, projectSourceId, deploymentId, comparison } = input;
            const options = { signal: context.signal };
            async function listTasks(state: 'ready_for_review' | 'completed' | 'unstarted') {
                const tasks = await context.services.actions.execute('tasks.internal.list', { state }, options);
                if (isPluginActionApprovalRequestCreated(tasks)) throw new PluginError({ code: 'approval_required' });
                if (tasks.status !== 'ok') throw new PluginError({ code: 'reason' in tasks ? tasks.reason : 'task_storage_unavailable' });
                return tasks.todos;
            }
            const tasks = await listTasks('ready_for_review');
            const completed = await listTasks('completed');
            tasks.push(...completed.filter(({ handoff }) => handoff?.mergeCommitSha && !handoff.deploymentId));

            const targetState = comparison === 'clean' ? 'completed' : 'unstarted';
            const movedTasks = targetState === 'completed' ? completed : await listTasks(targetState);
            const claim = { kind: 'deployment' as const, deploymentId, comparison };
            function linkedIncident(task: (typeof tasks)[number]) {
                const handoff = task.handoff;
                if (!handoff?.sentryIssueRef || handoff.deployTo?.environmentId !== environmentId
                    || handoff.deployTo.projectSourceId !== projectSourceId) return undefined;
                return { taskId: task.id, sentryIssueRef: handoff.sentryIssueRef, prRef: handoff.prRef };
            }
            // The Task owner records this deployment with the transition. A retry can
            // finish Sentry for the same Task without changing its state again.
            const incidents = movedTasks.flatMap(task => {
                if (task.handoff?.deploymentId !== deploymentId) return [];
                const incident = linkedIncident(task);
                return incident ? [incident] : [];
            });
            const transitions = tasks.flatMap(task => {
                const incident = linkedIncident(task);
                if (!incident || task.version === undefined) return [];
                return [{
                    incident,
                    result: context.services.actions.execute('tasks.internal.transition', {
                        taskId: task.id, ownerAccountId: task.ownerAccountId, expectedVersion: task.version,
                        state: targetState, claim,
                    }, options),
                }];
            });
            const settled = await Promise.allSettled(transitions.map(transition => transition.result));
            const unsettled: { taskId: string; reason: string }[] = [];
            for (const [index, outcome] of settled.entries()) {
                const incident = transitions[index]!.incident;
                if (outcome.status === 'rejected') {
                    if (context.signal.aborted || !isPluginError(outcome.reason)) throw outcome.reason;
                    unsettled.push({ taskId: incident.taskId, reason: outcome.reason.code });
                    continue;
                }
                const result = outcome.value;
                if (isPluginActionApprovalRequestCreated(result)) {
                    unsettled.push({ taskId: incident.taskId, reason: 'approval_required' });
                } else if (result.status === 'applied') {
                    incidents.push(incident);
                } else if (result.status !== 'refused' || result.reason !== 'task_pr_not_merged') {
                    unsettled.push({ taskId: incident.taskId, reason: 'reason' in result ? result.reason : 'task_storage_unavailable' });
                }
            }
            const updatedIncidents: Array<ProtocolSchemaOutput<typeof settleIncidentsResultSchema>['incidents'][number]> = [];
            let retryCode: string | undefined;
            function sentryActionFailure(error: unknown) {
                if (context.signal.aborted || !isPluginError(error)) throw error;
                if (error.code === 'plugin_disabled' || error.code === 'plugin_action_unavailable'
                    || error.code === 'contributed_action_unavailable') {
                    return;
                }
                retryCode ??= error.code;
                return { kind: 'failed' as const, failure: { code: error.code } };
            }
            const discover = () => discoverSentrySettlementBinding(context, options).catch(sentryActionFailure);
            let discovery: ReturnType<typeof discover> | undefined;
            const issueResults = new Map<string, unknown>();
            async function settleIssue(issueRef: TriageEntryRefV1) {
                const input = {
                    v: 1, issueRef, status: comparison === 'clean' ? 'resolved' : 'unresolved',
                };
                try {
                    const sentry = await context.services.actions.execute(SENTRY_ISSUE_STATUS_ACTION, input, options);
                    if (sentry && typeof sentry === 'object' && 'kind' in sentry && sentry.kind === 'not_connected') {
                        discovery ??= discover();
                        const fallback = await discovery;
                        if (fallback?.kind === 'selected') {
                            return await context.services.actions.execute(SENTRY_ISSUE_STATUS_ACTION, {
                                ...input, instance: { binding: fallback.binding },
                            }, options);
                        }
                        return fallback ?? sentry;
                    }
                    return sentry;
                } catch (error) {
                    return sentryActionFailure(error) ?? {
                        kind: 'not_connected', summary: 'Sentry is not connected because the Sentry Action is unavailable.',
                    };
                }
            }
            for (const incident of incidents) {
                const key = buildTriageEntryRouteSegmentV1(incident.sentryIssueRef);
                if (!issueResults.has(key)) issueResults.set(key, await settleIssue(incident.sentryIssueRef));
                const sentry = issueResults.get(key);
                if (isPluginActionApprovalRequestCreated(sentry)) {
                    retryCode ??= 'approval_required';
                } else {
                    const write = TriageTaskWriteResultV1Schema.safeParse(sentry);
                    if (write.success) {
                        if (write.data.kind === 'refused') retryCode ??= write.data.reason;
                        if (write.data.kind === 'failed') retryCode ??= write.data.failure.code;
                        if (write.data.kind === 'uncertain') retryCode ??= write.data.failure?.code ?? 'outcome_uncertain';
                    }
                }
                updatedIncidents.push({ ...incident, sentry: projectNativeJsonValueForTransport(sentry) });
            }
            const result = { incidents: updatedIncidents, ...(unsettled.length ? { unsettled } : {}) };
            retryCode ??= unsettled.find(({ reason }) => reason !== 'task_deployment_mismatch')?.reason;
            if (retryCode) {
                throw new PluginError({ code: retryCode, retryable: true, details: projectNativeJsonValueForTransport(result) });
            }
            return result;
        },
    },
    [databaseActionLocalIdV1(TELEMETRY_REGRESSIONS_COMPARE_COLLECTOR_ACTION_ID_V1)]: {
        ...metadata(TELEMETRY_REGRESSIONS_COMPARE_COLLECTOR_ACTION_ID_V1), surfaces: ['plugin'] as const,
        inputSchema: regressionCompareInputSchema,
        resultSchema: regressionCompareResultSchema,
        async run(request: ProtocolActionSchemaInput<typeof regressionCompareInputSchema>, context: PluginInvocationContext) {
            const admit = context.services.deploymentDatabases?.admitTelemetryRead;
            if (!admit) throw new PluginError({ code: 'deployment_target_role_unavailable' });
            const admitted = await admit({ serverId: request.serverId, environmentId: request.environmentId });
            const input = await namedComparison(request, context);
            const product = isAnalyticsComparison(input);
            const analytics = product && input.measure.kind !== 'events' ? await admitted.readProductAnalytics?.() : undefined;
            const disabled = product ? (analytics?.eventsEnabled ?? admitted.capabilities.events) === true ? undefined : 'events_disabled'
                : keyFlowCapabilityDisabledReason(input.measure, admitted.capabilities);
            if (disabled) return inconclusiveRegression(disabled);
            const runtime = localCaptureBackground.readRuntime();
            if (!product && !runtime) return inconclusiveRegression('collector_unavailable');
            const address = { serverId: input.serverId, environmentId: input.environmentId };
            const resolved = await resolveDeploymentRegression({
                ...deploymentRegressionHistory(context, address),
                invokedAtMs: context.invokedAtMs,
                windowMs: input.windowMs,
                servingDeploymentId: admitted.servingDeploymentId,
            });
            if ('status' in resolved) return resolved;
            const { basis, windows } = resolved;
            let result: ProtocolSchemaOutput<typeof regressionCompareResultSchema>;
            if (product) {
                if (input.measure.kind !== 'events' && !analytics) {
                    throw new PluginError({ code: 'deployment_target_role_unavailable' });
                }
                const store = localCaptureBackground.analyticsStore(context);
                const funnelId = 'funnelId' in input ? input.funnelId : undefined;
                const funnel = input.measure.kind === 'events'
                    ? undefined
                    : selectFunnel(resolveDeploymentTelemetryFunnelsV1(analytics?.funnel), funnelId);
                const partition = telemetryPartition(input.environmentId);
                const serviceName = input.serviceName;
                result = await compareProductRegression({
                    resolved, kind: input.measure.kind, invokedAtMs: context.invokedAtMs, serviceName, signal: context.signal,
                    funnelRequested: funnelId !== undefined,
                    readTrend: window => store.queryTrend({ ...window, partition, serviceName }),
                    readEventBreakdown: window => store.queryBreakdown({ limit: productAnalyticsBreakdownLimit, ...window, partition, serviceName,
                        signal: context.signal, dimension: { kind: 'event' } }),
                    readProductWindow: async window => {
                        const selection = { ...window, partition, serviceName, signal: context.signal };
                        const breakdown = (kind: 'path' | 'referrer' | 'event' | 'browser' | 'device') =>
                            store.queryBreakdown({ ...selection, limit: productAnalyticsBreakdownLimit, dimension: { kind } });
                        const [trend, path, referrer, event, browser, device] = await Promise.all([
                            store.queryTrend(selection), breakdown('path'), breakdown('referrer'), breakdown('event'),
                            breakdown('browser'), breakdown('device'),
                        ]);
                        return { trend, breakdowns: { path, referrer, event, browser, device } };
                    },
                    readFunnel: funnel && (window => store.queryFunnel({ ...window, partition, serviceName, steps: funnel.steps })),
                });
            } else {
                const read = await readKeyFlowWindows(runtime!, windows.map(window => ({
                    ...window, environmentId: input.environmentId, serviceName: input.serviceName, measure: input.measure,
                })), context);
                const retainedExposure = input.measure.kind === 'runtime' && input.measure.statistic === 'sum'
                    ? { previousMs: read[0]?.intervalDurationMs, currentMs: read[1]?.intervalDurationMs } : undefined;
                result = compareWindows(basis, read.map(window => ({
                    measurements: window.measurements,
                    evidence: evaluateKeyFlowWindow(window, undefined, context.invokedAtMs, admitted.collectorMachineId),
                })), retainedExposure);
            }
            // The JSON projection only omits undefined optional members from the typed result.
            return projectNativeJsonValueForTransport(result.status === 'comparable'
                ? { ...result, serviceName: input.serviceName, measure: input.measure, projectSourceId: resolved.projectSourceId } : result) as typeof result;
        },
    },
    [databaseActionLocalIdV1(TELEMETRY_REGRESSIONS_SCHEDULE_ACTION_ID_V1)]: {
        ...metadata(TELEMETRY_REGRESSIONS_SCHEDULE_ACTION_ID_V1), inputSchema: regressionScheduleInputSchema,
        resultSchema: regressionScheduleResultSchema,
        async run(input: ProtocolActionSchemaInput<typeof regressionScheduleInputSchema>, context: PluginInvocationContext): Promise<ProtocolSchemaOutput<typeof regressionScheduleResultSchema>> {
            const receipt = await context.services.actions.execute('deployments.receipts.get', {
                serverId: input.serverId, deploymentId: input.deploymentId,
            }, { signal: context.signal });
            if (!('ok' in receipt) || !receipt.ok) throw withActionFailureDiagnostic(new PluginError({
                code: 'ok' in receipt ? receipt.error : 'approval_required',
            }), { phase: 'telemetry.regressions.receipt', causeKind: 'native_failure', error: receipt });
            const deployment = receipt.deployment;
            if (deployment.environmentId !== input.environmentId || deploymentSettledReceiptStateV1(deployment.state) !== 'succeeded' || deployment.settledAtMs === undefined) {
                throw new PluginError({ code: 'deployment_unavailable', message: 'A successful finished deployment is required.' });
            }
            return { kind: 'schedule', enabled: true,
                schedule: { kind: 'once', scheduledAt: deployment.settledAtMs + input.observationDelayMs } };
        },
    },
};
