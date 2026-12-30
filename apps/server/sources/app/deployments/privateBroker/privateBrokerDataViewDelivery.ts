import { ConversationProviderConnectionInputV1Schema, ConversationResolvedEndpointV1Schema } from '@happier-dev/channels-protocol/v1';
import type { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import { readBrokerSavedSecretConsentV1, type BrokerHostedSavedSecretConsentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { BrokerPressV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import type { BrokerDataViewDeliveryOperandV1, BrokerDataViewDeliveryResultV1 } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { decideWorkflowMetricAlertObservation, evaluateWorkflowMetricSeries } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { WorkflowMetricSeriesUnavailableV1Schema, WorkflowMetricSeriesV1Schema } from '@happier-dev/protocol/workflows/workflowMetricSeriesV1';
import type { WorkflowAlertConditionStateV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { z } from 'zod/mini';

import { runHostedAnalyticsViewEffect } from '@/app/dataViews/hostedAnalyticsViewEffect';
import { runHostedDatabaseViewEffect } from '@/app/dataViews/hostedDatabaseViewEffect';
import { HostedDatabaseViewDefinitionSchema } from '@/app/dataViews/hostedDatabaseViewDefinition';
import { fitHostedTable, HOSTED_DATA_VIEW_LIMITS, type HostedDataViewEffectResult } from '@/app/dataViews/hostedDataViewEffect';
import {
    formatHostedDataViewAlert, hostedDataViewDigestText, projectHostedDataViewReport, renderHostedDataViewAttachment,
    selectHostedDatabaseReportDisplay, type HostedReportDisplay,
} from '@/app/dataViews/hostedDataViewReport';
import { sendHostedDataViewTelegram } from '@/app/dataViews/hostedDataViewTelegramDelivery';
import { hostedAnalyticsPartition } from '@/app/deployments/hostedAnalyticsPartitionReads';
import { readHostedDatabaseNetworkPolicy } from '@/app/home/settings/hostedDatabaseNetworkPolicy';
import { brokerSavedSecretValue, openBrokerStoredEntrySecret, type BrokerEntryKeyring } from './privateBrokerEntrySecret';
import type { BrokerPinnedEntryRow } from './privateBrokerStore';
import { brokerFailure, brokerUncertain, brokerUnavailable } from './runPrivateBrokerOperation';

const destinationSchema = z.strictObject({ connection: z.unknown(), endpoint: z.unknown() });

type Result = BrokerDataViewDeliveryResultV1;

function refuse(code: string, cleanupCode?: string) {
    return { ...brokerFailure(code), ...(cleanupCode ? { details: { cleanupCode } } : {}) };
}
type Input = Readonly<{
    operand: BrokerDataViewDeliveryOperandV1;
    previousObservation?: WorkflowAlertConditionStateV1;
    entries: readonly BrokerPinnedEntryRow[];
    settings: BrokerEntryKeyring & { databaseEnv?: NodeJS.ProcessEnv; analyticsEnv?: NodeJS.ProcessEnv };
    requester: BrokerPressV1['requester'];
    operationId: string;
    scheduledFor: number;
    http: ReturnType<typeof createFetchPluginHttpRuntime>;
    signal: AbortSignal;
}>;

export async function runPrivateBrokerDataViewDelivery(input: Input): Promise<
    { ok: true; result: Result } | ActionExecuteFailure
> {
    const { operand, requester, entries, settings, scheduledFor, signal } = input;
    const { source, delivery } = operand;
    const destination = destinationSchema.safeParse(operand.telegram.destination);
    if (!destination.success) return brokerFailure('data_view_rearm_required');
    const connection = ConversationProviderConnectionInputV1Schema.safeParse(destination.data.connection);
    const endpoint = ConversationResolvedEndpointV1Schema.safeParse(destination.data.endpoint);
    if (!connection.success || !endpoint.success) return brokerFailure('data_view_rearm_required');

    const open = (pin: string, purpose: BrokerHostedSavedSecretConsentV1['purpose']) => {
        const entry = entries.find(row => row.pinned_digest === pin && 'savedSecret' in row.scope.ref
            && row.scope.accountId === requester.accountId && readBrokerSavedSecretConsentV1(row.scope.ref).purpose === purpose);
        return entry ? openBrokerStoredEntrySecret(settings, entry.scope, entry.envelope, brokerSavedSecretValue).catch(() => null) : null;
    };
    const [credential, databaseSecret] = await Promise.all([
        open(operand.telegram.entryDigest, 'telegram_automation_result'),
        source.kind === 'database_query' ? open(source.entryDigest, 'data_view_query') : null,
    ]);
    if (!credential) return brokerUnavailable();

    const { queryTimeoutMs, ...limits } = HOSTED_DATA_VIEW_LIMITS;
    const view = { ...operand.view, ...limits };
    const query = {
        view,
        queryExpiresAt: new Date(Date.now() + queryTimeoutMs),
        signal,
        ...(delivery.kind === 'alert' ? { alertSeries: { scheduledFor, seasonality: delivery.condition.seasonality } } : {}),
    };
    const retainProjection = (effect: HostedDataViewEffectResult<unknown>['body'] & { ok: true }, value: unknown, display?: HostedReportDisplay) => {
        const projection = projectNativeJsonValueForTransport(value);
        const retained = { sourceKind: source.kind, projection,
            ...(effect.sourceRevision === undefined ? {} : { sourceRevision: effect.sourceRevision }) };
        const reportSnapshot = display ? projectHostedDataViewReport(view, scheduledFor, retained, display) : undefined;
        if (display && !reportSnapshot) return null;
        return { ...retained, ...(reportSnapshot ? { reportSnapshot } : {}) };
    };
    let queryResult: Extract<HostedDataViewEffectResult<unknown>['body'], { ok: true }>;
    let retained: Result['projection'] | null;
    let rowCount: number;
    if (source.kind === 'database_query') {
        if (!databaseSecret) return brokerUnavailable();
        const definition = HostedDatabaseViewDefinitionSchema.safeParse(source.definition);
        if (!definition.success || definition.data.connectionRef.ownerAccountId !== requester.accountId) {
            return brokerFailure('data_view_rearm_required');
        }
        const display = delivery.kind === 'digest' ? selectHostedDatabaseReportDisplay(definition.data) : undefined;
        if (delivery.kind === 'digest' && !display) return brokerFailure('data_view_rearm_required');
        const effect = await runHostedDatabaseViewEffect({
            ...query, view: { ...view, engine: source.engine }, source: definition.data,
            queryRef: source.savedQuery, secretValue: databaseSecret,
            networkPolicy: readHostedDatabaseNetworkPolicy(settings.databaseEnv ?? {}, source.engine),
        });
        const body = effect.body;
        if (!body.ok) return refuse(body.code, body.cleanupCode);
        queryResult = body;
        if (display?.kind === 'table') {
            const kept = fitHostedTable(body.projection, value => {
                const projection = retainProjection(body, value, display);
                return projection && { projection, rowCount: value.rows.length };
            });
            retained = kept?.projection ?? null;
            rowCount = kept?.rowCount ?? 0;
        } else {
            retained = retainProjection(body, body.projection, display);
            rowCount = body.rowCount;
        }
    } else {
        const effect = await runHostedAnalyticsViewEffect({
            ...query, source: source.definition, env: settings.analyticsEnv ?? {},
            partition: hostedAnalyticsPartition(source.projectId, source.environmentId),
            ...(delivery.kind === 'digest' ? { digestScheduledFor: scheduledFor } : {}),
        });
        const body = effect.body;
        if (!body.ok) return refuse(body.code, body.cleanupCode);
        queryResult = body;
        retained = retainProjection(body, body.projection,
            delivery.kind === 'digest' ? { kind: 'analytics', definition: source.definition } : undefined);
        rowCount = body.rowCount;
    }
    const { cleanupCode, metricSeries } = queryResult;
    if (!retained) return refuse('data_view_result_unavailable', cleanupCode);
    const result: Result = { projection: retained, rowCount, ...(cleanupCode ? { cleanupCode } : {}) };

    let text: string;
    let observation: WorkflowAlertConditionStateV1 | undefined;
    let report: Awaited<ReturnType<typeof renderHostedDataViewAttachment>> | undefined;
    if (delivery.kind === 'digest') {
        if (!retained.reportSnapshot) return refuse('data_view_result_unavailable', cleanupCode);
        const { snapshot } = retained.reportSnapshot;
        text = hostedDataViewDigestText(snapshot);
        try {
            report = await renderHostedDataViewAttachment(snapshot);
        } catch {
            return refuse('hosted_data_view_digest_not_delivered', cleanupCode);
        }
    } else {
        const series = WorkflowMetricSeriesV1Schema.safeParse(metricSeries);
        if (!series.success) {
            const unavailable = WorkflowMetricSeriesUnavailableV1Schema.safeParse(metricSeries);
            return refuse(unavailable.success ? unavailable.data.unavailable : 'series_unavailable', cleanupCode);
        }
        const { condition } = delivery;
        const { evaluation, periodTo } = evaluateWorkflowMetricSeries(series.data, condition);
        const decision = decideWorkflowMetricAlertObservation({
            condition, evaluation, periodTo, prior: input.previousObservation ?? null, now: Date.now(),
        });
        if (decision.kind === 'skip') return { ok: true, result };
        observation = decision.state;
        if (decision.kind === 'recovery') return { ok: true, result: { ...result, observation } };
        if (decision.kind === 'cooldown') return { ok: true, result: { ...result, observation, deliveryOutcome: 'cooldown' } };
        text = formatHostedDataViewAlert(decision.kind, observation.lastObservedPeriodTo, series.data.periods.at(-1)!.value);
    }
    if (signal.aborted) return refuse(brokerUnavailable().errorCode, cleanupCode);
    const receipt = await sendHostedDataViewTelegram({
        ...connection.data, endpoint: endpoint.data, content: { text },
        deliveryKey: input.operationId, linkPreviewPolicy: 'suppress',
    }, { http: input.http, signal, credential, report });
    switch (receipt.kind) {
        case 'delivered':
            return { ok: true, result: { ...result, deliveryOutcome: 'delivered', ...(observation ? {
                observation: observation.signal === 'recovered' ? observation : { ...observation, lastDeliveredAt: Date.now() },
            } : {}) } };
        case 'partial':
        case 'outcomeUnknown':
            return refuse(brokerUncertain().errorCode, cleanupCode);
        case 'notReady':
            return refuse(receipt.reason, cleanupCode);
        case 'endpointArchived':
        case 'notDelivered':
            return {
                ...brokerFailure(`hosted_data_view_${delivery.kind}_not_delivered`),
                details: { delivery: receipt, ...(cleanupCode ? { cleanupCode } : {}) },
            };
    }
}
