import { randomBytes } from 'node:crypto';

import { ConversationProviderConnectionInputV1Schema, ConversationResolvedEndpointV1Schema } from '@happier-dev/channels-protocol/v1';
import type { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import { readBrokerSavedSecretConsentV1, type BrokerHostedSavedSecretConsentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { BrokerPressV1, BrokerSealedSecretV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { sealBrokerAnswerV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { BROKER_DATA_VIEW_DELIVERY_SCHEDULE_PRESS_ANSWER_KIND_V1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { deriveKey } from '@happier-dev/protocol/crypto/keyDerivation';
import {
    BROKER_DATA_VIEW_RUN_ANSWER_KIND_V1, BROKER_DATA_VIEW_DELIVERY_SCHEDULED_READING_ANSWER_KIND_V1, BrokerDataViewDeliveryOperandV1Schema, createBrokerDataViewDeliveryOperandContextV1, projectBrokerDataViewReadingV1,
    type BrokerDataViewDeliveryOperandV1, type BrokerDataViewDeliveryResultV1, type BrokerDataViewPrivateAlertResultV1,
} from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import { sealHomeViewCheckInvestigationV1, type BrokerHomeViewCheckInvestigationV1 } from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { buildWorkflowMetricNoticeCurveV1, foldWorkflowMetricAlertObservations, formatWorkflowMetricAlertPeriodLabel, observeWorkflowMetricAvailability, readWorkflowMetricAlertSeries, retainWorkflowMetricCrossingV1 } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { WorkflowMetricSeriesUnavailableV1Schema, WorkflowMetricSeriesV1Schema } from '@happier-dev/protocol/workflows/workflowMetricSeriesV1';
import type { WorkflowCheckReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import type { WorkflowAlertConditionStateV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { z } from 'zod/mini';

import { runHostedAnalyticsViewEffect } from '@/app/dataViews/hostedAnalyticsViewEffect';
import { runHostedDatabaseViewEffect } from '@/app/dataViews/hostedDatabaseViewEffect';
import { HostedDatabaseViewDefinitionSchema } from '@/app/dataViews/hostedDatabaseViewDefinition';
import { fitHostedTable, hostedDataViewProjectionBytes, HOSTED_DATA_VIEW_LIMITS, type HostedDataViewEffectResult } from '@/app/dataViews/hostedDataViewEffect';
import {
    hostedDataViewDigestText, projectHostedDataViewReport, renderHostedDataViewAttachment,
    selectHostedDatabaseReportDisplay, type HostedReportDisplay,
} from '@/app/dataViews/hostedDataViewReport';
import { formatHostedDataViewAlert, formatHostedDataViewAlertNotice } from '@/app/dataViews/hostedDataViewAlertNotice';
import { sendHostedDataViewTelegram } from '@/app/dataViews/hostedDataViewTelegramDelivery';
import { hostedAnalyticsPartition } from '@/app/deployments/hostedAnalyticsPartitionReads';
import { readHostedDatabaseNetworkPolicy } from '@/app/home/settings/hostedDatabaseNetworkPolicy';
import { brokerSavedSecretValue, openBrokerEntrySecret, openBrokerStoredEntrySecret, readBrokerEntryWrappingKey, type BrokerEntryKeyring } from './privateBrokerEntrySecret';
import type { BrokerPinnedEntryRow } from './privateBrokerStore';
import { brokerFailure, brokerUncertain, brokerUnavailable } from './runPrivateBrokerOperation';

const destinationSchema = z.strictObject({ connection: z.unknown(), endpoint: z.unknown() });

type Result = BrokerDataViewDeliveryResultV1;
type TelegramResult = Extract<Result, { projection: unknown }>;

function refuse(code: string, cleanupCode?: string) {
    return { ...brokerFailure(code), ...(cleanupCode ? { details: { cleanupCode } } : {}) };
}
export async function openPrivateBrokerDataViewDeliveryOperand(
    keys: BrokerEntryKeyring & Readonly<{ analyticsHomeId?: string }>,
    { homeId, permissionId }: Readonly<{ homeId: string; permissionId: string }>,
    sealedOperand: BrokerSealedSecretV1,
) {
    const key = readBrokerEntryWrappingKey(keys, sealedOperand.keyId);
    const operand = key && await openBrokerEntrySecret(key, createBrokerDataViewDeliveryOperandContextV1(permissionId, key.keyId),
        sealedOperand, BrokerDataViewDeliveryOperandV1Schema);
    // Unqualified Analytics partitions are usable only on a worker bound to one Home.
    if (operand?.source.kind === 'analytics_view' && homeId !== keys.analyticsHomeId) return null;
    return operand;
}

type Input = Readonly<{
    operand: BrokerDataViewDeliveryOperandV1;
    permissionId: string;
    scheduleScope: Readonly<{ homeId: string; automationId: string; triggerId: string }>;
    previousObservation?: WorkflowAlertConditionStateV1;
    entries: readonly BrokerPinnedEntryRow[];
    settings: BrokerEntryKeyring & { databaseEnv?: NodeJS.ProcessEnv; analyticsEnv?: NodeJS.ProcessEnv };
    requester: BrokerPressV1['requester'];
    operationId: string;
    readingOperation: Readonly<{ kind: 'manual' | 'scheduled'; operationId: string }>;
    scheduledFor: number;
    http: ReturnType<typeof createFetchPluginHttpRuntime>;
    signal: AbortSignal;
}>;

export async function runPrivateBrokerDataViewDelivery(input: Input): Promise<
    { ok: true; result: Result } | ActionExecuteFailure
> {
    const { operand, requester, entries, settings, scheduledFor, signal } = input;
    const { source, delivery, telegram } = operand;
    const mode = delivery.kind === 'alert' && delivery.includeFacts === true ? 'plain' : 'e2ee';
    const readingResult = (fullReading: WorkflowCheckReadingV1): Pick<BrokerDataViewPrivateAlertResultV1, 'reading' | 'sealedReading'> => {
        const reading = projectBrokerDataViewReadingV1(fullReading, mode);
        if (!operand.answerKey) return { reading };
        const key = decodeBase64(operand.answerKey, 'base64url');
        try {
            const { kind, operationId } = input.readingOperation;
            const answerKind = kind === 'manual' ? BROKER_DATA_VIEW_DELIVERY_SCHEDULE_PRESS_ANSWER_KIND_V1
                : BROKER_DATA_VIEW_DELIVERY_SCHEDULED_READING_ANSWER_KIND_V1;
            const sealedAnswer = sealBrokerAnswerV1(key, operationId, answerKind, { reading: fullReading }, randomBytes);
            const boundAnswer = { permissionId: input.permissionId, sealedAnswer };
            return { reading, sealedReading: kind === 'manual' ? { ...boundAnswer, kind, operationId }
                : { ...boundAnswer, kind, plannedAt: scheduledFor } };
        } finally {
            key.fill(0);
        }
    };
    const failLook = (code: string, cleanupCode?: string, alertAvailability?: BrokerDataViewPrivateAlertResultV1): ActionExecuteFailure => {
        if (delivery.kind !== 'alert') return refuse(code, cleanupCode);
        return { ...brokerFailure(code), details: {
            ...(cleanupCode ? { cleanupCode } : {}),
            ...readingResult({ at: scheduledFor, outcome: 'failed', reason: code }),
            ...(alertAvailability === undefined ? {} : { alertAvailability }),
        } };
    };
    function readComparison(condition: Extract<BrokerDataViewDeliveryOperandV1['delivery'], { kind: 'alert' }>['condition']) {
        // Compare the signed View input and condition inside the Broker. Credential pins and
        // approval/schedule revisions do not describe the measured series.
        const comparisonSource = source.kind === 'database_query'
            ? { kind: source.kind, engine: source.engine, definition: source.definition }
            : source;
        const { notifyOnMissingUpdates: _availabilityPreference, ...numericCondition } = condition;
        const comparison = createCanonicalJsonSigningInput({
            schedule: input.scheduleScope, requester, viewId: operand.view.id, source: comparisonSource, condition: numericCondition,
        });
        const fingerprint = ({ privateKey }: BrokerEntryKeyring['key']) =>
            encodeBase64(deriveKey(privateKey, 'happier:broker:data-view-comparison:v1', [comparison]), 'base64url');
        const conditionIdentity = fingerprint(settings.key);
        const previous = input.previousObservation;
        // A retained Broker key can continue the comparison through key rotation.
        const prior = previous && (previous.conditionFingerprint === conditionIdentity
            || settings.previousKeys?.some(key => fingerprint(key) === previous.conditionFingerprint))
            ? { ...previous, conditionFingerprint: conditionIdentity } : null;
        return { prior, approvedConditionIdentity: conditionIdentity };
    }

    function failSourceLook(code: string, cleanupCode?: string): ActionExecuteFailure {
        if (input.readingOperation.kind !== 'scheduled' || delivery.kind !== 'alert') return failLook(code, cleanupCode);
        const { condition } = delivery;
        const availability = observeWorkflowMetricAvailability({
            ...readComparison(condition), condition, series: null, now: scheduledFor, measured: undefined,
        });
        return failLook(code, cleanupCode, availability.state ? {
            decision: 'recordAvailability', observation: availability.state, ...(availability.notice && { missingUpdatesSince: availability.notice.since }),
        } : undefined);
    }

    const destination = telegram && destinationSchema.safeParse(telegram.destination);
    const connection = destination?.success && ConversationProviderConnectionInputV1Schema.safeParse(destination.data.connection);
    const endpoint = destination?.success && ConversationResolvedEndpointV1Schema.safeParse(destination.data.endpoint);
    if (telegram && (!connection || !connection.success || !endpoint || !endpoint.success)) {
        return failLook('data_view_rearm_required');
    }

    const open = (pin: string, purpose: BrokerHostedSavedSecretConsentV1['purpose']) => {
        const entry = entries.find(row => row.pinned_digest === pin && 'savedSecret' in row.scope.ref
            && row.scope.accountId === requester.accountId && readBrokerSavedSecretConsentV1(row.scope.ref).purpose === purpose);
        return entry ? openBrokerStoredEntrySecret(settings, entry.scope, entry.envelope, brokerSavedSecretValue).catch(() => null) : null;
    };
    const [credential, databaseSecret] = await Promise.all([
        telegram ? open(telegram.entryDigest, 'telegram_automation_result') : null,
        source.kind === 'database_query' ? open(source.entryDigest, 'data_view_query') : null,
    ]);
    if (delivery.kind === 'digest' && !credential) return brokerUnavailable();
    const retainAlertProjection = delivery.kind === 'alert' && delivery.includeFacts === true && credential !== null && !!telegram;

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
        if (display && !reportSnapshot && delivery.kind === 'digest') return null;
        if (!reportSnapshot) return retained;
        const withReport = { ...retained, reportSnapshot };
        if (source.kind === 'database_query' && delivery.kind === 'read'
            && hostedDataViewProjectionBytes(withReport) > view.outputBytesLimit) return retained;
        return withReport;
    };
    let queryResult: Extract<HostedDataViewEffectResult<unknown>['body'], { ok: true }>;
    let retained: TelegramResult['projection'] | null = null;
    let rowCount = 0;
    if (source.kind === 'database_query') {
        if (!databaseSecret) return failLook(brokerUnavailable().errorCode);
        const definition = HostedDatabaseViewDefinitionSchema.safeParse(source.definition);
        if (!definition.success || definition.data.connectionRef.ownerAccountId !== requester.accountId) {
            return failLook('data_view_rearm_required');
        }
        const reportDisplay = selectHostedDatabaseReportDisplay(definition.data);
        const display = delivery.kind === 'digest' || (delivery.kind === 'read' && reportDisplay?.kind === 'chart')
            ? reportDisplay : undefined;
        if (delivery.kind === 'digest' && !display) return brokerFailure('data_view_rearm_required');
        const effect = await runHostedDatabaseViewEffect({
            ...query, view: { ...view, engine: source.engine },
            // Kept reads retain the tabular query result even when a chart cannot use it.
            source: delivery.kind === 'read' ? { ...definition.data, series: undefined } : definition.data,
            queryRef: source.savedQuery, secretValue: databaseSecret,
            networkPolicy: readHostedDatabaseNetworkPolicy(settings.databaseEnv ?? {}, source.engine),
        });
        const body = effect.body;
        if (!body.ok) return failSourceLook(body.code, body.cleanupCode);
        queryResult = body;
        if (display?.kind === 'table') {
            const kept = fitHostedTable(body.projection, value => {
                const projection = retainProjection(body, value, display);
                return projection && { projection, rowCount: value.rows.length };
            });
            retained = kept?.projection ?? null;
            rowCount = kept?.rowCount ?? 0;
        } else if (display || retainAlertProjection || delivery.kind === 'read') {
            retained = retainProjection(body, body.projection, display);
            rowCount = body.rowCount;
        }
    } else {
        const scheduledReport = delivery.kind === 'digest' || delivery.kind === 'read';
        const effect = await runHostedAnalyticsViewEffect({
            ...query, source: source.definition, env: settings.analyticsEnv ?? {},
            partition: hostedAnalyticsPartition(source.projectId, source.environmentId),
            ...(scheduledReport ? { digestScheduledFor: scheduledFor } : {}),
        });
        const body = effect.body;
        if (!body.ok) return failSourceLook(body.code, body.cleanupCode);
        queryResult = body;
        if (scheduledReport || retainAlertProjection) {
            retained = retainProjection(body, body.projection,
                scheduledReport ? { kind: 'analytics', definition: source.definition } : undefined);
            rowCount = body.rowCount;
        }
    }
    const { cleanupCode, metricSeries } = queryResult;
    const cleanup = cleanupCode ? { cleanupCode } : {};

    async function sendChannel(text: string, report?: Awaited<ReturnType<typeof renderHostedDataViewAttachment>>) {
        if (signal.aborted || !credential || !connection || !connection.success || !endpoint || !endpoint.success) return null;
        return await sendHostedDataViewTelegram({
            ...connection.data, endpoint: endpoint.data, content: { text },
            deliveryKey: input.operationId, linkPreviewPolicy: 'suppress',
        }, { http: input.http, signal, credential, report });
    }

    function channelFailure(receipt: Exclude<Awaited<ReturnType<typeof sendChannel>>, { kind: 'delivered' }>) {
        switch (receipt?.kind) {
            case undefined:
                return refuse(brokerUnavailable().errorCode, cleanupCode);
            case 'partial':
            case 'outcomeUnknown':
                return refuse(brokerUncertain().errorCode, cleanupCode);
            case 'notReady':
                return refuse(receipt.reason, cleanupCode);
            case 'endpointArchived':
            case 'notDelivered':
                return {
                    ...brokerFailure(`hosted_data_view_${delivery.kind}_not_delivered`),
                    details: { delivery: receipt, ...cleanup },
                };
        }
    }

    if (delivery.kind === 'alert') {
        const series = WorkflowMetricSeriesV1Schema.safeParse(metricSeries);
        if (!series.success) {
            const unavailable = WorkflowMetricSeriesUnavailableV1Schema.safeParse(metricSeries);
            return failSourceLook(unavailable.success ? unavailable.data.unavailable : 'series_unavailable', cleanupCode);
        }
        const { condition, includeFacts } = delivery;
        const comparison = readComparison(condition);
        const observationInput = { ...comparison, series: series.data, condition, now: scheduledFor };
        const observations = readWorkflowMetricAlertSeries({
            ...observationInput, includeLimit: includeFacts === true || !!telegram || operand.answerKey !== undefined,
        });
        const latest = observations.at(-1);
        const latestKind = latest?.evaluation.kind;
        const measuredReading: WorkflowCheckReadingV1 = latest && (latestKind === 'anomaly' || latestKind === 'normal')
            ? { at: scheduledFor, period: latest.period, outcome: latestKind === 'anomaly' ? 'crossed' : 'good',
                ...(latest.evaluation.comparedLimits === undefined
                    ? {} : { value: latest.value, limits: latest.evaluation.comparedLimits }) }
            : { at: scheduledFor, outcome: 'failed', ...(latest ? { period: latest.period } : {}),
                reason: latestKind ?? 'incomplete' };
        if (input.readingOperation.kind === 'manual') {
            return { ok: true, result: { decision: 'skip', ...readingResult(measuredReading), ...cleanup } };
        }
        const decision = foldWorkflowMetricAlertObservations(observations, observationInput);
        const availability = decision.availability;
        const missingUpdates = availability?.notice ? { missingUpdatesSince: availability.notice.since } : {};
        const delivers = decision.kind === 'deliver' || decision.kind === 'deliverRecovery';
        const reading = readingResult(availability?.missedUpdate && !delivers
            ? { at: scheduledFor, outcome: 'failed', reason: 'missing_updates' } : measuredReading);
        const runProjection = retained && { projection: retained, rowCount };
        if (decision.kind === 'skip') {
            const result: BrokerDataViewPrivateAlertResultV1 = availability?.state
                ? { decision: 'recordAvailability', observation: availability.state, ...missingUpdates }
                : { decision: 'skip' };
            return { ok: true, result: { ...result, ...reading, ...cleanup, ...(runProjection ? { runProjection } : {}) } };
        }
        const { kind, state, readings, noticeReading, noticeCurvePeriodTo, earlierReadings, crossings } = decision;
        const includeHomeFacts = includeFacts === true;
        type Fact = NonNullable<BrokerDataViewPrivateAlertResultV1['facts']>[number];
        function toFact({ kind: readingKind, value, crossedLimit, periodTo, periodFrom }: NonNullable<typeof noticeReading>): Fact | undefined {
            const reading = { value, periodEnd: periodTo, periodStart: periodFrom };
            if (readingKind === 'recovery') return reading;
            if (condition.kind === 'threshold') return {
                ...reading, limit: condition.threshold, direction: condition.direction,
                ...(readingKind === 'severe' ? { secondLimit: condition.severeThreshold } : {}),
            };
            return crossedLimit !== undefined && Number.isFinite(crossedLimit) ? { ...reading, limit: crossedLimit } : undefined;
        }
        const noticeFact = delivers && (includeHomeFacts || telegram) && noticeReading ? toFact(noticeReading) : undefined;
        const facts = noticeFact && [
            ...earlierReadings.filter(reading => reading.periodTo < noticeFact.periodEnd).map(toFact).filter(fact => fact !== undefined),
            noticeFact,
        ];
        const metricCurve = includeHomeFacts && delivers && noticeCurvePeriodTo !== undefined
            ? buildWorkflowMetricNoticeCurveV1(series.data.periods, noticeCurvePeriodTo,
                condition.kind === 'threshold' ? { value: condition.threshold, side: condition.direction } : undefined)
            : undefined;
        const selected = decision.investigation.crossing;
        const crossing = selected && retainWorkflowMetricCrossingV1(selected, series.data.periods,
            condition.kind === 'threshold' ? { value: condition.threshold, side: condition.direction } : undefined);
        let investigation: BrokerHomeViewCheckInvestigationV1 | undefined;
        if (crossing && includeHomeFacts) {
            investigation = { at: crossing.period.to, evidence: { t: 'plain', v: crossing } };
        } else if (crossing && operand.answerKey) {
            const key = decodeBase64(operand.answerKey, 'base64url');
            try {
                investigation = sealHomeViewCheckInvestigationV1(crossing, input.permissionId, operand.view.revision, key, randomBytes);
            } finally {
                key.fill(0);
            }
        }
        const result: BrokerDataViewPrivateAlertResultV1 = {
            decision: kind, observation: availability?.state ?? state, ...reading, ...missingUpdates, ...cleanup,
            ...(crossings.length > 0 ? { crossings } : {}),
            ...(investigation === undefined ? {} : { investigation }),
            ...(facts && includeHomeFacts ? { facts } : {}), ...(metricCurve ? { metricCurve } : {}) };
        if (telegram && delivers) {
            if (signal.aborted) return { ...brokerUnavailable(), details: { ...cleanup, ...reading } };
            // The chat is authorized independently of whether the Home may receive the facts.
            const presentation = facts && formatHostedDataViewAlertNotice(facts);
            let text = presentation?.body;
            if (text !== undefined && source.kind === 'analytics_view' && noticeReading) {
                text = `${text} For the ${formatWorkflowMetricAlertPeriodLabel(noticeReading.periodTo, noticeReading.periodFrom)}.`;
            }
            if (text === undefined) {
                const periodStarts = new Map(series.data.periods.map(({ period }) => [period.to, period.from]));
                text = readings.map(reading => formatHostedDataViewAlert(
                    reading.kind === 'recovery' ? 'deliverRecovery' : 'deliver', reading.periodTo, reading.value, periodStarts.get(reading.periodTo),
                )).join('\n');
            }
            const receipt = await sendChannel(text);
            result.channel = receipt?.kind === 'delivered' ? { kind: 'delivered' }
                : { kind: 'failed', code: channelFailure(receipt).errorCode };
        }
        if (runProjection && result.channel?.kind !== 'failed') result.runProjection = runProjection;
        return { ok: true, result };
    }

    if (delivery.kind === 'read') {
        if (!retained) return refuse('data_view_result_unavailable', cleanupCode);
        if (!operand.answerKey) return { ok: true, result: { kind: 'read', projection: retained, rowCount, ...cleanup } };
        const key = decodeBase64(operand.answerKey, 'base64url');
        try {
            const sealedAnswer = sealBrokerAnswerV1(key, input.readingOperation.operationId, BROKER_DATA_VIEW_RUN_ANSWER_KIND_V1,
                { projection: retained, rowCount }, randomBytes);
            return { ok: true, result: { kind: 'read', ...cleanup, sealedProjection: {
                permissionId: input.permissionId, plannedAt: scheduledFor, sealedAnswer,
            } } };
        } finally {
            key.fill(0);
        }
    }

    if (!retained?.reportSnapshot) return refuse('data_view_result_unavailable', cleanupCode);
    const { snapshot } = retained.reportSnapshot;
    let report;
    try {
        report = await renderHostedDataViewAttachment(snapshot);
    } catch {
        return refuse('hosted_data_view_digest_not_delivered', cleanupCode);
    }
    const receipt = await sendChannel(hostedDataViewDigestText(snapshot), report);
    if (receipt?.kind !== 'delivered') return channelFailure(receipt);
    return { ok: true, result: { projection: retained, rowCount, ...cleanup, deliveryOutcome: 'delivered' } };
}
