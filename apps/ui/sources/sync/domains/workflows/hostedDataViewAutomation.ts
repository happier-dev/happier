import {
    bindProductAnalyticsReadingV1, isDatabaseQueryAnalyticsViewV1, openAnalyticsViewArtifact, AnalyticsViewReadAdmissionV1Schema, resolveAnalyticsViewAlertSeriesV1,
    resolveAnalyticsViewHostedSourceV1, type AnalyticsViewHostedConsentInputV1, type SavedAnalyticsViewV1,
} from '@happier-dev/database-protocol/v1';
import type { ConversationNotificationDestinationV1 } from '@happier-dev/channels-protocol/v1';
import { resolveProductAnalyticsPlacement } from '@happier-dev/plugin-sdk/database';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { finishBrokerScheduleReplacement } from '@happier-dev/protocol/actions/executor/workflowTriggerActions';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEWS_PLUGIN_ID } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import type { AutomationCloudDataViewTarget } from '@happier-dev/protocol/automations/automationApiV3';
import type { AutomationCheckChartRefV1, AutomationTriggerDefinitionInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import type { AutomationObservationOnlyDefinitionV1 } from '@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2';
import { HOSTED_DATA_VIEW_PUBLISH_PATH_V1, HostedDataViewPublishFailureV1Schema, HostedDataViewPublishSuccessV1AnswerSchema } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import type { BrokerDataViewDeliveryPinV1 } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryPinV1';
import type { HostedWorkerSecretPinV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { deriveWorkflowObservationTriggerIdentityV1, deriveWorkflowReplacementId } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import type { WorkflowSeriesCondition } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { deriveLatestCompleteMetricPeriod, deriveMetricSeriesRange, readCompleteWorkflowMetricWindowV1 } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { prepareWorkflowReadingInvocationV1, resolveWorkflowReadingV1, WorkflowReadingV1Schema, type WorkflowReadingBindingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { workflowSeriesConditionBacktestPolicy } from '@happier-dev/protocol/workflows/workflowAnomalyBacktestV1';

import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';
import { acquireCurrentContributedAction, resolveCurrentContributedAction } from '@/components/appShell/currentUiContext/contributedActionInvocation';
import { readCommittedAppShellClientActionAdmission, readCurrentAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { formatNextScheduledRunAccessibilityLabel, formatTriggerSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import { metricSeriesSeasonalityLabels } from '@/components/workflows/presentation/workflowValuePresentation';
import { log } from '@/log';
import { randomUUID } from '@/platform/randomUUID';
import { previewAutomationSchedule } from '@/sync/api/automations/apiAutomations';
import { homeDomainActionFailureFromDomainFailure } from '@/sync/api/home/homeDomainActions';
import { requestHomeDomain } from '@/sync/api/home/homeServerActionTransport';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveUiAccountActionFallbackMachineId } from '@/sync/ops/actions/accountActionDeps';
import { captureActionAccountTransport, captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { sameInstalledBrokerSchedulePermission } from '@/sync/ops/actions/installedBrokerSchedule';
import { bindUiBrokerAccount } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { createUiConnectedAccountContent } from '@/sync/ops/connectedAccounts/connectedAccountContent';
import { readCurrentOwnedDeploymentSavedSecretBrokerEntry, readOwnedDeploymentSavedSecretBrokerEntry } from '@/sync/ops/settings/deploymentSavedSecretBroker';
import { t } from '@/text';

import { callWorkflowAction } from './callWorkflowAction';
import { addWorkflowTrigger, reviewHostedDataViewTriggerSet, updateWorkflowTrigger } from './workflowTriggerActions';
import { WorkflowActionError } from './workflowActionError';
import { readHostedDataViewBrokerSource, type ScheduleCredentialDraft } from './hostedDataViewBrokerSource';
import {
    HOSTED_DATA_VIEW_TELEGRAM_CONSENT, brokerRefusal, requireInstalledDataViewBrokerClient, enrollHostedDataViewBrokerDelivery, openSavedHostedDataViewBrokerReview,
    prepareHostedDataViewBrokerDelivery, readHostedDataViewBrokerReviewForRearm,
    readHostedDataViewTelegramDestination, withdrawHostedDataViewBrokerDelivery, type HostedDataViewAutomationDelivery,
} from './hostedDataViewDeliveryBroker';

type ViewOperation = Readonly<{ accountLifetime: ServerAccountScopeLifetime; signal: AbortSignal }>;
type ScheduleTrigger = Extract<AutomationTriggerDefinitionInput, { kind: 'schedule' }>;
type TriggerIdentity = ReturnType<typeof deriveWorkflowObservationTriggerIdentityV1>;
type ScheduleSeries = { kind: 'alert'; seasonality: WorkflowSeriesCondition['seasonality'] } | { kind: 'digest' };
type ReviewedSchedule = Readonly<{ schedule: ScheduleTrigger['schedule']; startsAt: number }>;
type BrokerReportPermission = Readonly<{ brokerDelivery: BrokerDataViewDeliveryPinV1; brokerDeliveryReview: string }>;
type BrokerAttempt = Readonly<{
    reviewed: ReviewedSchedule;
    target: AutomationCloudDataViewTarget;
    prepared: Awaited<ReturnType<typeof prepareHostedDataViewBrokerDelivery>>;
    chartRef?: AutomationCheckChartRefV1;
    predecessor?: BrokerReportPermission;
    rearmReceipt?: true | BrokerReportRearmReceipt;
}>;
type BoundBroker = Parameters<typeof prepareHostedDataViewBrokerDelivery>[0];

async function previewRecurringStart(schedule: Exclude<ScheduleTrigger['schedule'], { kind: 'once' }>, operation: ViewOperation) {
    const { accountLifetime, signal } = operation;
    const account = await captureActionAccountTransport(accountLifetime.scope, signal);
    try {
        const preview = await previewAutomationSchedule(account.credentials, schedule,
            { ...account, serverId: accountLifetime.scope.serverId }, signal);
        if (preview.status !== 'ready') brokerRefusal('invalid_data_view_schedule');
        return preview.nextRunAt;
    } finally {
        account.dispose();
    }
}

async function readViewArtifact(artifactId: string, operation: ViewOperation) {
    const { artifact } = await callWorkflowAction({
        actionId: 'artifact.get', input: { artifactId },
        parseResult: ArtifactActionOutputSchemasV1['artifact.get'].parse, ...operation,
    });
    if (!artifact) brokerRefusal('source_unavailable');
    return artifact;
}

/** The exact View version and period length an alert reads its numbers from; refuses a View without numbers over time. */
export async function readDataViewSeriesSource(artifactId: string, operation: ViewOperation) {
    const view = openAnalyticsViewArtifact(await readViewArtifact(artifactId, operation));
    const series = resolveAnalyticsViewAlertSeriesV1(view);
    if (!series.ok) brokerRefusal(series.code);
    return { viewRef: { artifactId, revision: view.revision }, granularity: series.granularity, source: view.source,
        unit: isDatabaseQueryAnalyticsViewV1(view)
            ? undefined : bindProductAnalyticsReadingV1({ source: view.source, presentation: view.presentation })?.unit };
}

export async function readHostedDataViewBacktestSetup(artifactId: string, condition: WorkflowSeriesCondition,
    operation: ViewOperation) {
    const { viewRef, granularity, source, unit } = await readDataViewSeriesSource(artifactId, operation);
    const machineId = await readDataViewSeriesMachine(source, operation);
    return { unit, input: { ...workflowSeriesConditionBacktestPolicy(condition), granularity, viewRef, ...(machineId ? { machineId } : {}) } };
}

export async function readHostedDataViewBacktestInput(artifactId: string, condition: WorkflowSeriesCondition, operation: ViewOperation) {
    return (await readHostedDataViewBacktestSetup(artifactId, condition, operation)).input;
}

async function readDataViewSeriesMachine(source: SavedAnalyticsViewV1['source'], operation: ViewOperation) {
    if (source.kind === 'product-analytics') {
        const placement = resolveProductAnalyticsPlacement({ telemetryMachineId: source.collectorMachineId, telemetryPlacement: 'hosted' });
        return placement.kind === 'collector' ? placement.machineId : undefined;
    }

    // The Account Action needs the View preview's Machine to read the saved query.
    const { accountLifetime, signal } = operation;
    const { scope } = accountLifetime;
    const readProjection = () => readCurrentAppShellPluginUiProjection({ scope, declarationsOnly: true });
    const identity = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.read };
    const preview = resolveCurrentContributedAction(readProjection, identity);
    const machineId = preview?.kind === 'machine' ? preview.origin.machineId : resolveUiAccountActionFallbackMachineId(scope);
    if (machineId) return machineId;
    const settled = await acquireCurrentContributedAction({
        readProjection, identity, scope, signal,
        admission: readCommittedAppShellClientActionAdmission(), callerLifetime: accountLifetime, isCurrent: accountLifetime.isCurrent,
    });
    return settled?.kind === 'machine' ? settled.origin.machineId : resolveUiAccountActionFallbackMachineId(scope);
}

type RangedReadingBinding = Extract<WorkflowReadingBindingV1, { rangeInput: string }>;

/** How a View's number is read for any period, or null for a View whose number can't be. Reads the definition, never the number. */
export async function readDataViewReading(artifactId: string, operation: ViewOperation): Promise<RangedReadingBinding | null> {
    const artifact = await readViewArtifact(artifactId, operation);
    let view: SavedAnalyticsViewV1;
    // A View this App can't open isn't offered; the others still are.
    try { view = openAnalyticsViewArtifact(artifact); } catch { return null; }
    if (isDatabaseQueryAnalyticsViewV1(view)) return null;
    const binding = bindProductAnalyticsReadingV1({ source: view.source, presentation: view.presentation });
    return binding && 'rangeInput' in binding ? binding : null;
}

/** One read of the latest complete period, by the same call a Goal's check makes. */
export async function readLatestCompleteReading(binding: RangedReadingBinding, operation: ViewOperation) {
    const period = deriveLatestCompleteMetricPeriod(Date.now(), binding.granularity);
    const reading = resolveWorkflowReadingV1(await callWorkflowAction({
        actionId: ACTION_INVOKE_ACTION_ID_V1, input: prepareWorkflowReadingInvocationV1(binding, period), ...operation,
        context: viewAuthoringContext(operation.accountLifetime, binding.action), parseResult: WorkflowReadingV1Schema.parse,
    }), binding, period);
    if (reading.kind === 'unavailable') return reading;
    if (reading.kind === 'value') return reading.coverage === 'complete' ? { kind: 'read', value: reading.value, period } as const
        : { kind: 'unavailable', reason: 'reading_partial' } as const;
    const window = readCompleteWorkflowMetricWindowV1(reading.series, period);
    return window.kind === 'complete' ? { kind: 'read', value: window.latest.value, period } as const
        : { kind: 'unavailable', reason: window.kind === 'truncated' ? 'reading_truncated' : 'reading_partial' } as const;
}

export async function readDataViewCheckAdmission(chartRef: AutomationCheckChartRefV1, operation: ViewOperation, chosenMachineId?: string) {
    const source = await readDataViewSeriesSource(chartRef.artifactId, operation);
    if (source.viewRef.revision.headerVersion !== chartRef.revision.headerVersion
        || source.viewRef.revision.bodyVersion !== chartRef.revision.bodyVersion) {
        brokerRefusal('analytics_view_revision_conflict');
    }
    const machineId = chosenMachineId ?? await readDataViewSeriesMachine(source.source, operation);
    const action = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.readAdmission };
    const readAccess = await callWorkflowAction({
        actionId: ACTION_INVOKE_ACTION_ID_V1, ...operation,
        context: { ...viewAuthoringContext(operation.accountLifetime, action),
            ...(machineId ? { externalActionTarget: { kind: 'machine', machineId } } : {}) },
        input: { action, input: { viewRef: chartRef, range: deriveMetricSeriesRange(Date.now(), source.granularity, 'none') } },
        parseResult: AnalyticsViewReadAdmissionV1Schema.parse,
    });
    if (readAccess.kind === 'view-only') return readAccess;
    if (readAccess.requesterAccountId !== operation.accountLifetime.scope.accountId) brokerRefusal('action_account_scope_changed');
    return { ...readAccess, source, machineId: machineId ?? null };
}

/** Whether this App can have the Home read the View by itself: the same reads its save makes, without asking or writing anything. */
export async function canHomeCheckDataView(artifactId: string, operation: ViewOperation): Promise<boolean> {
    const { accountLifetime, signal } = operation;
    let account: LazyActionAccountContext | undefined;
    try {
        requireInstalledDataViewBrokerClient(operation);
        account = await captureLazyActionAccountContext(accountLifetime.scope.serverId, signal, undefined, accountLifetime.scope);
        const custody = bindUiBrokerAccount(account, signal);
        if (custody.kind !== 'bound') return false;
        await readHostedDataViewBrokerSource(openAnalyticsViewArtifact(await readViewArtifact(artifactId, operation)), 'alert',
            custody.broker.pin.homeId, account, operation, ref => viewAuthoringContext(accountLifetime, ref));
        return true;
    } catch {
        return false;
    } finally {
        account?.dispose();
    }
}

async function requestViewConsent(
    { source, title }: SavedAnalyticsViewV1,
    signal: AbortSignal,
    { schedule, startsAt }: ReviewedSchedule,
    series?: ScheduleSeries,
    destination?: ConversationNotificationDestinationV1,
): Promise<AnalyticsViewHostedConsentInputV1['consent'] | null> {
    const hosted = resolveAnalyticsViewHostedSourceV1(source);
    if (hosted.kind === 'machine_only') brokerRefusal(hosted.code);
    const needsDatabaseLogin = hosted.kind === 'database_query';
    const sourceLabel = needsDatabaseLogin ? t('workflows.triggers.hosted.consent', { title })
        : t('workflows.triggers.hosted.sourceConsent', { title });
    const label = [sourceLabel];
    label.push(formatTriggerSummary({ kind: 'schedule', schedule }));
    if (schedule.kind === 'cron' && schedule.timezone) label.push(schedule.timezone);
    if (schedule.kind !== 'once') {
        if (startsAt <= Date.now()) brokerRefusal('hosted_data_view_schedule_start_past');
        label.push(formatNextScheduledRunAccessibilityLabel(startsAt));
    }
    if (series?.kind === 'alert') label.push(t('workflows.bi.hostedAlertRearmReview', { seasonality: t(metricSeriesSeasonalityLabels[series.seasonality]) }));
    if (series?.kind === 'digest') label.push(t('workflows.bi.hostedDigestRearmReview'));
    if (destination) label.push(destination.endpoint.label ?? destination.endpoint.id);
    if (!await requestHostedTermsAcceptance(signal, label.join('\n'))) return null;
    return { cloudMayReadSource: true, ...(needsDatabaseLogin ? { cloudMayReadDatabaseLogin: true } : {}) };
}

function viewAuthoringContext({ scope }: ServerAccountScopeLifetime, identity: PluginContributionIdentityV1 = {
    pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.hostedConsent,
}) {
    const authoringAction = resolveCurrentContributedAction(
        () => readCurrentAppShellPluginUiProjection({ scope, declarationsOnly: true }),
        identity,
    );
    const machineId = authoringAction ? null : resolveUiAccountActionFallbackMachineId(scope);
    return {
        surface: 'ui', authority: 'present_user', expectedAccountId: scope.accountId,
        ...(machineId ? { externalActionTarget: { kind: 'machine' as const, machineId } } : {}),
    } as const;
}

async function writeHostedDataViewPublication(account: LazyActionAccountContext, { accountLifetime, signal }: ViewOperation,
    input: unknown, target: AutomationCloudDataViewTarget) {
    const result = await requestHomeDomain({ scope: accountLifetime.scope, requestAuthority: {
        ...account, requestWithResponse: account.requestHomeAction, isAccountCurrent: account.accountOnlyLifetime.isCurrent,
    }, path: HOSTED_DATA_VIEW_PUBLISH_PATH_V1, method: 'POST', effect: 'write', signal,
    schema: HostedDataViewPublishSuccessV1AnswerSchema, errorSchema: HostedDataViewPublishFailureV1Schema.shape.code, input });
    if (!result.ok) {
        const failure = homeDomainActionFailureFromDomainFailure(HOSTED_DATA_VIEW_PUBLISH_PATH_V1, result.failure);
        throw new WorkflowActionError({ rawCode: failure.errorCode, message: failure.error,
            rawDetails: failure.details, actionFailure: failure });
    }
    signal.throwIfAborted();
    account.assertCurrent();
    if (result.value.id !== target.dataViewId || result.value.revision !== target.revision) brokerRefusal('data_view_revision_conflict');
}

export function newHostedDataViewAutomationDraft(artifactId: string, delivery?: HostedDataViewAutomationDelivery) {
    return {
        artifactId,
        delivery,
        actionRequestId: randomUUID(),
        brokerAttempt: null as BrokerAttempt | null,
        scheduleCredential: {} as ScheduleCredentialDraft,
    };
}
type HostedDataViewAutomationDraft = ReturnType<typeof newHostedDataViewAutomationDraft>;

function reviewSeries(delivery: HostedDataViewAutomationDelivery): ScheduleSeries | undefined {
    if (delivery.kind === 'alert') return { kind: 'alert', seasonality: delivery.condition.seasonality };
    if (delivery.kind === 'digest') return { kind: 'digest' };
}

type SavedBrokerReportPin = AutomationObservationOnlyDefinitionV1['brokerDelivery'];

function readWithdrawnBrokerReportPin(pin: SavedBrokerReportPin) {
    return pin && pin.input === undefined ? pin : undefined;
}

function matchesBrokerReportPermission(pin: SavedBrokerReportPin, candidate: BrokerDataViewDeliveryPinV1) {
    return pin?.input !== undefined && pin.brokerId === candidate.brokerId
        && sameInstalledBrokerSchedulePermission(pin.permission, candidate.permission);
}

function reportBrokerCleanupFailure() {
    log.log('[Workflows] Failed to withdraw a report Broker permission after replacing its schedule');
}

async function prepareBrokerReportAttempt(draft: HostedDataViewAutomationDraft, identity: TriggerIdentity, triggerRevision: number,
    delivery: HostedDataViewAutomationDelivery, reviewed: ReviewedSchedule, account: LazyActionAccountContext,
    broker: BoundBroker, operation: ViewOperation, previous?: Readonly<{
        target?: AutomationCloudDataViewTarget;
        stop?: Parameters<typeof prepareHostedDataViewBrokerDelivery>[1]['predecessor'];
        readingGrants?: Parameters<typeof prepareHostedDataViewBrokerDelivery>[1]['readingGrants'];
        keepSelectedCredential?: boolean;
        scheduleCredential?: HostedWorkerSecretPinV1;
    }>, name?: string) {
    if (draft.brokerAttempt) {
        const signed = draft.brokerAttempt.prepared.enrollment.permission;
        if (signed.subject.kind !== 'schedule' || signed.subject.triggerRevision !== triggerRevision
            || createCanonicalJsonSigningInput(draft.brokerAttempt.reviewed) !== createCanonicalJsonSigningInput(reviewed)) {
            brokerRefusal('data_view_rearm_required');
        }
        return draft.brokerAttempt;
    }
    const { signal, accountLifetime } = operation;
    const { artifactId } = draft;
    const view = openAnalyticsViewArtifact(await readViewArtifact(artifactId, operation));
    const revision = view.revision.bodyVersion;
    if (previous?.target && previous.target.revision !== revision) brokerRefusal(HOSTED_DATA_VIEW_CREATE_AGAIN);
    const target = previous?.target ?? {
        dataViewId: deriveWorkflowReplacementId(['hosted-data-view/broker-delivery', account.accountId, artifactId, revision]), revision,
    };
    if (!await requestViewConsent(view, signal, reviewed, reviewSeries(delivery), delivery.destination)) return null;

    const resolved = await readHostedDataViewBrokerSource(view, delivery.kind, broker.pin.homeId, account, operation,
        ref => viewAuthoringContext(accountLifetime, ref), draft.scheduleCredential, previous?.scheduleCredential, previous?.keepSelectedCredential);
    if (!resolved) return null;
    const { destination, credential } = delivery;
    const deliveryInput = await (async () => {
        if (!destination || !credential) return { delivery, entries: resolved.entries };
        const [endpoint, telegram] = await Promise.all([
            readHostedDataViewTelegramDestination(account, destination, signal),
            previous && !previous.keepSelectedCredential
                ? readCurrentOwnedDeploymentSavedSecretBrokerEntry(account, credential.resourceId, signal, HOSTED_DATA_VIEW_TELEGRAM_CONSENT)
                : readOwnedDeploymentSavedSecretBrokerEntry(account, { ...credential, consent: HOSTED_DATA_VIEW_TELEGRAM_CONSENT }, signal)
                    .then(entry => entry && ({ entry, resourceRevision: credential.resourceRevision })),
        ]);
        if (!telegram) brokerRefusal('offline_delivery_requires_home_custody');
        return {
            delivery: { ...delivery, destination, credential: { ...credential, resourceRevision: telegram.resourceRevision } },
            telegram: { destination: endpoint, entryDigest: telegram.entry.entryDigest },
            entries: [...resolved.entries, telegram.entry],
        };
    })();
    const prepared = await prepareHostedDataViewBrokerDelivery(broker, {
        ...identity, artifactId, target, triggerRevision, ...reviewed, source: resolved.source, scheduleCredential: resolved.scheduleCredential,
        ...deliveryInput, predecessor: previous?.stop, readingGrants: previous?.readingGrants, name,
    });
    draft.brokerAttempt = { reviewed, target, prepared, chartRef: { artifactId, revision: view.revision } };
    return draft.brokerAttempt;
}

async function saveNewBrokerReport(draft: HostedDataViewAutomationDraft, identity: TriggerIdentity, trigger: ScheduleTrigger,
    delivery: HostedDataViewAutomationDelivery, account: LazyActionAccountContext, broker: BoundBroker, operation: ViewOperation, name?: string) {
    const { schedule } = trigger;
    const startsAt = schedule.kind === 'once' ? schedule.scheduledAt
        : draft.brokerAttempt?.reviewed.startsAt ?? await previewRecurringStart(schedule, operation);
    const attempt = await prepareBrokerReportAttempt(draft, identity, 0, delivery, { schedule, startsAt }, account, broker, operation, undefined, name);
    if (!attempt) return false;
    const { target, prepared } = attempt;
    await writeHostedDataViewPublication(account, operation, {
        id: target.dataViewId, viewArtifactId: draft.artifactId, viewRevision: target.revision, source: { kind: 'broker_delivery' },
    }, target);
    await enrollHostedDataViewBrokerDelivery(broker, prepared);
    await addWorkflowTrigger({
        cloudDataView: target,
        trigger: delivery.kind === 'alert' && attempt.chartRef ? { ...trigger, chartRef: attempt.chartRef } : trigger,
        ...(prepared.displayName === undefined ? {} : { name: prepared.displayName }),
        observationOnly: { kind: 'observationOnly', brokerDelivery: prepared.brokerDelivery,
            brokerDeliveryReview: prepared.brokerDeliveryReview },
        ...(schedule.kind === 'once' ? {} : { intervalStartsAt: startsAt }),
    }, { ...operation, confirmed: true, context: { actionRequestId: draft.actionRequestId } });
    return true;
}

export async function saveHostedDataViewAutomation(
    draft: HostedDataViewAutomationDraft,
    trigger: ScheduleTrigger,
    accountLifetime: ServerAccountScopeLifetime,
    name?: string,
): Promise<boolean> {
    const operation = new AbortController();
    const retirement = accountLifetime.onRetire(() => operation.abort());
    const signal = operation.signal;
    try {
        const scope = { accountLifetime, signal };
        const delivery: HostedDataViewAutomationDelivery = draft.delivery ?? { kind: 'read' };
        if (delivery.kind === 'read') requireInstalledDataViewBrokerClient(scope);
        const identity = deriveWorkflowObservationTriggerIdentityV1(accountLifetime.scope.accountId, draft.actionRequestId);
        const account = await captureLazyActionAccountContext(accountLifetime.scope.serverId, signal, undefined, accountLifetime.scope);
        try {
            const custody = bindUiBrokerAccount(account, signal);
            if (custody.kind !== 'bound') {
                brokerRefusal(custody.kind === 'unbound' && custody.matchesInstalledPin
                    ? 'broker_scope_mismatch' : 'broker_operation_unavailable');
            }
            if (delivery.kind === 'alert' && !delivery.destination) requireInstalledDataViewBrokerClient(scope);
            return await saveNewBrokerReport(draft, identity, trigger, delivery, account, custody.broker, scope, name?.trim() || undefined);
        } finally {
            account.dispose();
        }
    } finally {
        retirement.dispose();
    }
}

const HOSTED_DATA_VIEW_CREATE_AGAIN = 'data_view_create_again';

/** After its View changed, an alert or digest, or a schedule sharing its View, can't be renewed: that Cloud access is bound to one version. */
export async function mustCreateHostedDataViewAutomationAgain(automationId: string, operation: ViewOperation) {
    return (await reviewHostedDataViewTriggerSet(automationId, operation)).hostedDataViewDeliveryReview?.kind === 'view_changed';
}

type HostedDataViewAutomationTarget = Readonly<{ automationId: string; artifactId: string; triggerId?: string }>;

function readHostedScheduleTrigger(definition: Awaited<ReturnType<typeof reviewHostedDataViewTriggerSet>>, target: HostedDataViewAutomationTarget) {
    const trigger = target.triggerId === undefined && definition.triggers.length === 1 ? definition.triggers[0]
        : definition.triggers.find(item => item.id === target.triggerId);
    if (trigger?.kind !== 'schedule' || !definition.observationOnly || definition.hostedDataViewArtifactId !== target.artifactId) {
        brokerRefusal('data_view_rearm_required');
    }
    return trigger;
}

async function withBrokerReportAccount<T>(operation: ViewOperation,
    use: (account: LazyActionAccountContext, broker: BoundBroker) => Promise<T>,
) {
    const { accountLifetime, signal } = operation;
    const account = await captureLazyActionAccountContext(accountLifetime.scope.serverId, signal, undefined, accountLifetime.scope);
    try {
        const custody = bindUiBrokerAccount(account, signal);
        if (custody.kind !== 'bound') brokerRefusal('broker_scope_mismatch');
        return await use(account, custody.broker);
    } finally {
        account.dispose();
    }
}

export async function readHostedDataViewScheduleEdit(target: HostedDataViewAutomationTarget, operation: ViewOperation) {
    const definition = await reviewHostedDataViewTriggerSet(target.automationId, operation);
    const trigger = readHostedScheduleTrigger(definition, target);
    const delivery = definition.hostedDataViewDeliveryReview;
    if (delivery?.kind === 'view_changed') brokerRefusal(HOSTED_DATA_VIEW_CREATE_AGAIN);
    if (delivery?.kind === 'unavailable') brokerRefusal('data_view_needs_new_view');
    const schedule = { revision: definition.revision, enabled: definition.enabled && trigger.enabled, trigger };
    const observation = definition.observationOnly;
    const withdrawnPin = readWithdrawnBrokerReportPin(observation?.brokerDelivery);
    if (withdrawnPin) {
        const review = observation?.brokerDeliveryReview;
        let history: Awaited<ReturnType<typeof openSavedHostedDataViewBrokerReview>> = null;
        if (review !== undefined) {
            const { accountLifetime, signal } = operation;
            const account = await captureLazyActionAccountContext(accountLifetime.scope.serverId, signal, undefined, accountLifetime.scope);
            try {
                const storage = await createUiConnectedAccountContent(account, signal).readStorage('identity').catch(() => null);
                if (storage) {
                    const custody = storage.mode === 'plain' ? bindUiBrokerAccount(account, signal) : undefined;
                    const readAuthority = custody?.kind === 'bound' && custody.broker.pin.brokerId === withdrawnPin.brokerId
                        ? custody.broker.authority : undefined;
                    const address = { automationId: target.automationId, triggerId: trigger.id, artifactId: target.artifactId };
                    history = await openSavedHostedDataViewBrokerReview(withdrawnPin, review, async () => storage, address, readAuthority).catch(() => null);
                }
                signal.throwIfAborted();
                account.assertCurrent();
            } finally {
                account.dispose();
            }
        }
        return { ...schedule, kind: 'rearm_required' as const, delivery: history?.delivery, name: history?.name };
    }
    if (!delivery && observation?.brokerDelivery && !observation.brokerDeliveryReview) {
        return { ...schedule, kind: 'rearm_required' as const, delivery: undefined, name: undefined };
    }
    if (delivery?.kind !== 'broker_delivery') brokerRefusal('data_view_rearm_required');
    return withBrokerReportAccount(operation, async (_account, broker) => {
        const selection = await readHostedDataViewBrokerReviewForRearm(broker, delivery.brokerDelivery, delivery.brokerDeliveryReview,
            { automationId: target.automationId, triggerId: trigger.id, artifactId: target.artifactId, target: delivery.target });
        return selection.delivery ? { ...schedule, kind: 'ready' as const, delivery: selection.delivery }
            : { ...schedule, kind: 'rearm_required' as const, delivery: undefined, name: undefined };
    });
}

type BrokerReportRearmReceipt = Readonly<{ saved: true; brokerPermissionWithdrawal: 'not_withdrawn' }>;

export async function renewHostedDataViewAutomation(
    target: HostedDataViewAutomationTarget,
    draft: HostedDataViewAutomationDraft,
    operation: ViewOperation,
    enable = false,
    edit?: Readonly<{
        expectedRevision: number;
        schedule: ScheduleTrigger['schedule'];
        overlapPolicy?: ScheduleTrigger['overlapPolicy'];
        name?: string;
    }>,
): Promise<boolean | BrokerReportRearmReceipt> {
    requireInstalledDataViewBrokerClient(operation);
    const definition = await reviewHostedDataViewTriggerSet(target.automationId, operation);
    const scheduleTrigger = readHostedScheduleTrigger(definition, { ...target, artifactId: draft.artifactId });
    const observation = definition.observationOnly;
    const withdrawnPin = readWithdrawnBrokerReportPin(observation?.brokerDelivery);
    if (!enable && (!definition.enabled || !scheduleTrigger.enabled)) {
        if (edit && definition.revision !== edit.expectedRevision) brokerRefusal('currentness_conflict');
        brokerRefusal('data_view_rearm_required');
    }
    const { kind, schedule, overlapPolicy } = scheduleTrigger;
    const identity = { automationId: target.automationId, triggerId: scheduleTrigger.id };
    const delivery = definition.hostedDataViewDeliveryReview;
    const pinnedForRearm = withdrawnPin ?? (!delivery && !observation?.brokerDeliveryReview ? observation?.brokerDelivery : undefined);
    if (pinnedForRearm ? !edit : !delivery) brokerRefusal('data_view_rearm_required');
    if (delivery?.kind === 'view_changed') brokerRefusal(HOSTED_DATA_VIEW_CREATE_AGAIN);
    if (delivery?.kind === 'unavailable') brokerRefusal('data_view_needs_new_view');
    const activate = enable && (!definition.enabled || !scheduleTrigger.enabled);
    const brokerReview = delivery?.kind === 'broker_delivery' ? delivery : undefined;
    const currentBrokerPin = brokerReview?.brokerDelivery ?? pinnedForRearm;
    if (currentBrokerPin) {
        const { accountLifetime, signal } = operation;
        return withBrokerReportAccount(operation, async (account, broker) => {
            if (currentBrokerPin.brokerId !== broker.pin.brokerId) brokerRefusal('broker_scope_mismatch');
            const withdraw = ({ brokerDelivery, brokerDeliveryReview }: BrokerReportPermission,
                withdrawalTarget?: Parameters<typeof withdrawHostedDataViewBrokerDelivery>[5]) =>
                withdrawHostedDataViewBrokerDelivery(broker, account.accountId, brokerDelivery, brokerDeliveryReview, identity, withdrawalTarget);
            const staged = draft.brokerAttempt;
            if (staged) {
                const subject = staged.prepared.enrollment.permission.subject;
                if (subject.kind !== 'schedule') brokerRefusal('data_view_rearm_required');
                if (matchesBrokerReportPermission(currentBrokerPin, staged.prepared.brokerDelivery)) {
                    if (scheduleTrigger.revision !== subject.triggerRevision) brokerRefusal('workflow_outcome_unresolved');
                    if (staged.predecessor) await withdraw(staged.predecessor).catch(reportBrokerCleanupFailure);
                    if (definition.enabled && scheduleTrigger.enabled) return staged.rearmReceipt ?? true;
                    draft.brokerAttempt = null;
                } else if ((staged.predecessor || staged.rearmReceipt) && scheduleTrigger.revision >= subject.triggerRevision) {
                    draft.brokerAttempt = null;
                    await withdraw(staged.prepared, 'candidate').catch(reportBrokerCleanupFailure);
                }
            }

            if (edit && definition.revision !== edit.expectedRevision) brokerRefusal('currentness_conflict');
            if (activate && !edit && !staged && brokerReview) {
                const { readReusableScheduledBrokerPermission } = await import('@/sync/ops/account/brokerSignerChange');
                const permission = await readReusableScheduledBrokerPermission(
                    account, brokerReview.brokerDelivery.permission.permissionDigest, signal,
                );
                if (permission?.subject.kind === 'schedule' && permission.subject.automationId === identity.automationId
                    && permission.subject.triggerId === identity.triggerId
                    && sameStrictJsonValue(permission.subject.schedule, schedule)) {
                    await updateWorkflowTrigger({ ...identity, expectedRevision: definition.revision,
                        patch: { enabled: true, cloudDataView: brokerReview.target,
                            ...(schedule.kind === 'interval' ? { intervalStartsAt: permission.startsAt } : {}) },
                    }, operation);
                    return true;
                }
            }
            const selection = brokerReview && await readHostedDataViewBrokerReviewForRearm(broker,
                brokerReview.brokerDelivery, brokerReview.brokerDeliveryReview, { ...identity, artifactId: target.artifactId, target: brokerReview.target });
            const nextSchedule = edit?.schedule ?? schedule;
            const nextDelivery = edit ? draft.delivery ?? { kind: 'read' as const } : selection?.delivery;
            const privateCheck = nextDelivery?.kind === 'alert' && !nextDelivery.destination;
            if (!nextDelivery || (selection?.delivery && nextDelivery.kind !== selection.delivery.kind)
                || (edit && !privateCheck && (schedule.kind === 'once' || nextSchedule.kind === 'once'))) {
                brokerRefusal('data_view_rearm_required');
            }
            const cadenceChanged = !sameStrictJsonValue(nextSchedule, schedule);
            const nextOverlap = edit?.overlapPolicy ?? overlapPolicy;
            const historicalReview = withdrawnPin && observation?.brokerDeliveryReview
                ? await openSavedHostedDataViewBrokerReview(withdrawnPin, observation.brokerDeliveryReview,
                    () => broker.persistence.content.readStorage('identity'), { ...identity, artifactId: target.artifactId }, broker.authority).catch(() => null)
                : null;
            const name = privateCheck ? edit?.name?.trim() || selection?.name || historicalReview?.name : undefined;
            if (edit && !activate && selection?.delivery && !selection.scheduleCredential && !cadenceChanged && nextOverlap === overlapPolicy && name === selection.name
                && sameStrictJsonValue(nextDelivery, selection.delivery)) return true;
            const restart = activate || cadenceChanged || withdrawnPin !== undefined;
            const startsAt = nextSchedule.kind === 'once' ? nextSchedule.scheduledAt
                : draft.brokerAttempt?.reviewed.startsAt
                    ?? (restart ? await previewRecurringStart(nextSchedule, operation) : scheduleTrigger.nextRunAt);
            if (startsAt == null) brokerRefusal('data_view_rearm_required');
            const triggerRevision = scheduleTrigger.revision + 1;
            const attempt = await prepareBrokerReportAttempt(draft, identity, triggerRevision,
                nextDelivery, { schedule: nextSchedule, startsAt }, account, broker, operation,
                brokerReview && selection ? {
                    target: brokerReview.target, stop: selection.stop, readingGrants: selection.readingGrants,
                    keepSelectedCredential: edit !== undefined, scheduleCredential: selection.scheduleCredential,
                } : historicalReview ? {
                    target: historicalReview.target, readingGrants: historicalReview.readingGrants, keepSelectedCredential: true,
                    scheduleCredential: historicalReview.scheduleCredential,
                } : undefined, name);
            if (!attempt) return false;
            const { target: approvedTarget, prepared } = attempt;
            if (withdrawnPin) {
                await writeHostedDataViewPublication(account, operation, {
                    id: approvedTarget.dataViewId, viewArtifactId: draft.artifactId,
                    viewRevision: approvedTarget.revision, source: { kind: 'broker_delivery' },
                }, approvedTarget);
            }
            const predecessor = brokerReview && selection?.stop && { brokerDelivery: brokerReview.brokerDelivery, brokerDeliveryReview: brokerReview.brokerDeliveryReview };
            const rearmReceipt = withdrawnPin ? true
                : !predecessor ? { saved: true, brokerPermissionWithdrawal: 'not_withdrawn' } as const : undefined;
            draft.brokerAttempt = { ...attempt, predecessor, rearmReceipt };
            try {
                await enrollHostedDataViewBrokerDelivery(broker, prepared);
            } catch (cause) {
                draft.brokerAttempt = null;
                throw cause;
            }
            const result = await finishBrokerScheduleReplacement({
                async write() {
                    const { set, triggerRevision: committedRevision } = await updateWorkflowTrigger({
                        ...identity, expectedRevision: edit?.expectedRevision ?? definition.revision,
                        patch: {
                            cloudDataView: attempt.target, brokerDelivery: prepared.brokerDelivery, brokerDeliveryReview: prepared.brokerDeliveryReview,
                            trigger: { kind, schedule: nextSchedule, overlapPolicy: nextOverlap, advanceRevision: true },
                            enabled: true,
                            ...(restart && nextSchedule.kind !== 'once' ? { intervalStartsAt: startsAt } : {}),
                            ...(prepared.displayName === undefined ? {} : { name: prepared.displayName }),
                        },
                    }, { ...operation, confirmed: true });
                    if (committedRevision !== triggerRevision
                        || !matchesBrokerReportPermission(set.observationOnly?.brokerDelivery, prepared.brokerDelivery)) {
                        brokerRefusal('workflow_outcome_unresolved');
                    }
                    return set;
                },
                async recover(error) {
                    if (signal.aborted || !accountLifetime.isCurrent()) return { kind: 'unknown' };
                    const code = error instanceof WorkflowActionError && !error.approval ? error.rawCode : null;
                    const refused = code !== null && !isActionOutcomeUnknownErrorCodeV1(code);
                    if (refused && code !== 'currentness_conflict') return { kind: 'abandoned' };

                    const current = await reviewHostedDataViewTriggerSet(identity.automationId, operation);
                    const pin = current.observationOnly?.brokerDelivery;
                    if (matchesBrokerReportPermission(pin, prepared.brokerDelivery)) {
                        const currentTrigger = current.triggers.find(item => item.id === identity.triggerId);
                        return currentTrigger?.revision === triggerRevision ? { kind: 'committed', value: current } : { kind: 'unknown' };
                    }
                    // A newer Home revision fences the attempted write even if the answer was lost.
                    if (pin && (refused || current.revision > definition.revision)) return { kind: 'abandoned' };
                    return { kind: 'unknown' };
                },
                async withdrawCandidate() {
                    draft.brokerAttempt = null;
                    await withdraw(prepared, 'candidate');
                },
                withdrawPredecessor: predecessor ? () => withdraw(predecessor) : undefined,
                onCleanupFailure: reportBrokerCleanupFailure,
            });
            if (result.cleanupFailure) reportBrokerCleanupFailure();
            return rearmReceipt ?? true;
        });
    }
    brokerRefusal('data_view_rearm_required');
}
