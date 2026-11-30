import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginActionDefinition, PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import { areDeploymentSourceLabelsEqualV1, projectNativeJsonValueForTransport, type ProtocolSchemaOutput } from '@happier-dev/plugin-sdk/protocol';
import { TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1, TELEMETRY_REGRESSIONS_SCHEDULE_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { compareDatabaseEvidenceWindowsV1 } from '@happier-dev/databases/stats-comparisons';
import { databaseActionLocalIdV1, databaseActionMetadata } from '@happier-dev/plugin-sdk/actions';
import { localCaptureBackground } from './background.js';
import { evaluateKeyFlowWindow, keyFlowCapabilityDisabledReason, readKeyFlowWindows } from './health.js';
import { regressionCompareInputSchema, regressionCompareResultSchema, regressionScheduleInputSchema,
    regressionScheduleResultSchema } from './regressionSchemas.js';

type Receipt = Extract<PluginActionResultById['deployments.receipts.list'], { ok: true }>['items'][number];
type SettledReceipt = Receipt & { settledAtMs: number };
type EnvironmentAddress = { serverId: string; environmentId: string };

function metadata(id: typeof TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1 | typeof TELEMETRY_REGRESSIONS_SCHEDULE_ACTION_ID_V1) {
    const declaration = databaseActionMetadata[id];
    return { ...declaration, scopes: ['global', 'machine'] as const, surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'] as const,
        execution: { target: 'daemon' as const } };
}

/** History is read at firing. Receipt ids are display evidence, never metric cohort identities. */
async function successfulDeployments(context: PluginInvocationContext, input: EnvironmentAddress) {
    const receipts: SettledReceipt[] = [];
    let cursor: string | undefined;
    do {
        const result = await context.services.actions.execute('deployments.receipts.list', { ...input, state: 'succeeded',
            ...(cursor ? { cursor } : {}) }, { signal: context.signal });
        if (!('ok' in result) || !result.ok) throw withActionFailureDiagnostic(new PluginError({
            code: 'ok' in result ? result.error : 'approval_required',
        }), { phase: 'telemetry.regressions.history', causeKind: 'native_failure', error: result });
        receipts.push(...result.items.filter((item): item is SettledReceipt => item.operation !== 'teardown' && item.settledAtMs !== undefined));
        cursor = result.nextCursor ?? undefined;
    } while (cursor);
    return receipts.sort((a, b) => b.settledAtMs - a.settledAtMs);
}

async function readDeploymentSourceLabel(context: PluginInvocationContext, address: EnvironmentAddress, deploymentId: string) {
    const result = await context.services.actions.execute('deployments.receipts.get', { ...address, deploymentId,
        projection: 'investigation' }, { signal: context.signal });
    if (!('ok' in result) || !result.ok) throw withActionFailureDiagnostic(new PluginError({
        code: 'ok' in result ? result.error : 'approval_required',
    }), { phase: 'telemetry.regressions.receipt', causeKind: 'native_failure', error: result });
    return result.investigation?.sourceLabel;
}

export const telemetryRegressionActions = {
    [databaseActionLocalIdV1(TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1)]: {
        ...metadata(TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1), inputSchema: regressionCompareInputSchema,
        resultSchema: regressionCompareResultSchema,
        async run(value: unknown, context: PluginInvocationContext) {
            // The registered Action has already admitted the operand against inputSchema.
            const input = value as ProtocolSchemaOutput<typeof regressionCompareInputSchema>;
            const admit = context.services.deploymentDatabases?.admitTelemetryRead;
            if (!admit) throw new PluginError({ code: 'deployment_target_role_unavailable' });
            const admitted = await admit({ serverId: input.serverId, environmentId: input.environmentId });
            const inconclusive = (reason: string) => ({ status: 'inconclusive' as const, reasons: [reason] });
            const disabled = keyFlowCapabilityDisabledReason(input.measure, admitted.capabilities);
            if (disabled) return inconclusive(disabled);
            const runtime = localCaptureBackground.readRuntime();
            if (!runtime) return inconclusive('collector_unavailable');
            const address = { serverId: input.serverId, environmentId: input.environmentId };
            const history = await successfulDeployments(context, address);
            const live = history[0];
            if (!live) return inconclusive('previous_deployment_required');
            const older = history.filter(item => item.settledAtMs < live.settledAtMs);
            if (!older.length) return inconclusive('previous_deployment_required');
            const [liveSource, firstOlderSource] = await Promise.allSettled([
                readDeploymentSourceLabel(context, address, live.id),
                readDeploymentSourceLabel(context, address, older[0]!.id),
            ]);
            if (liveSource.status === 'rejected') throw liveSource.reason;
            const source = liveSource.value;
            if (!source) return inconclusive('deployment_source_unavailable');
            if (firstOlderSource.status === 'rejected') throw firstOlderSource.reason;
            let boundary = live.settledAtMs;
            let previous: SettledReceipt | undefined;
            // A repeat Receipt keeps the previous start of this release. Stop at the first different release.
            for (const receipt of older) {
                const label = receipt === older[0] ? firstOlderSource.value : await readDeploymentSourceLabel(context, address, receipt.id);
                const sameRelease = areDeploymentSourceLabelsEqualV1(source, label);
                if (sameRelease === null) return inconclusive('deployment_source_unavailable');
                if (!sameRelease) {
                    previous = receipt;
                    break;
                }
                boundary = receipt.settledAtMs;
            }
            if (!previous) return inconclusive('previous_deployment_required');
            const duration = Math.min(input.windowMs, context.invokedAtMs - boundary);
            const basis = { liveDeploymentId: live.id, previousDeploymentId: previous.id };
            if (duration <= 0) return { ...basis, ...inconclusive('observation_window_empty') };
            if (boundary - duration < previous.settledAtMs) return { ...basis, ...inconclusive('previous_window_incomplete') };
            const selected = { environmentId: input.environmentId, serviceName: input.serviceName, measure: input.measure };
            const [before, after] = await readKeyFlowWindows(runtime, [
                { ...selected, since: boundary - duration, until: boundary },
                { ...selected, since: context.invokedAtMs - duration, until: context.invokedAtMs },
            ], context);
            const comparison = compareDatabaseEvidenceWindowsV1(before.measurements, after.measurements);
            const evidence = { ...basis,
                before: evaluateKeyFlowWindow(before, undefined, context.invokedAtMs, admitted.collectorMachineId),
                after: evaluateKeyFlowWindow(after, undefined, context.invokedAtMs, admitted.collectorMachineId) };
            const result = (comparison.status === 'comparable'
                ? { ...evidence, status: comparison.status, change: comparison.change, changePercent: comparison.changePercent }
                : { ...evidence, ...comparison }) satisfies ProtocolSchemaOutput<typeof regressionCompareResultSchema>;
            return projectNativeJsonValueForTransport(result) as typeof result;
        },
    },
    [databaseActionLocalIdV1(TELEMETRY_REGRESSIONS_SCHEDULE_ACTION_ID_V1)]: {
        ...metadata(TELEMETRY_REGRESSIONS_SCHEDULE_ACTION_ID_V1), inputSchema: regressionScheduleInputSchema,
        resultSchema: regressionScheduleResultSchema,
        async run(value: unknown, context: PluginInvocationContext): Promise<ReturnType<typeof regressionScheduleResultSchema.parse>> {
            const input = regressionScheduleInputSchema.parse(value);
            const receipt = await context.services.actions.execute('deployments.receipts.get', {
                serverId: input.serverId, deploymentId: input.deploymentId,
            }, { signal: context.signal });
            if (!('ok' in receipt) || !receipt.ok) throw withActionFailureDiagnostic(new PluginError({
                code: 'ok' in receipt ? receipt.error : 'approval_required',
            }), { phase: 'telemetry.regressions.receipt', causeKind: 'native_failure', error: receipt });
            const deployment = receipt.deployment;
            if (deployment.environmentId !== input.environmentId || deployment.state !== 'succeeded' || deployment.settledAtMs === undefined) {
                throw new PluginError({ code: 'deployment_unavailable', message: 'A successful finished deployment is required.' });
            }
            return { kind: 'schedule', enabled: true,
                schedule: { kind: 'once', scheduledAt: deployment.settledAtMs + input.observationDelayMs } };
        },
    },
} satisfies Record<string, PluginActionDefinition>;
