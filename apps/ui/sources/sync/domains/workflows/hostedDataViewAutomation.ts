import {
    AnalyticsViewHostedConsentResultV1Schema,
    AnalyticsViewHostedDatabaseSourceV1Schema,
    AnalyticsViewUpdateResultV1Schema,
    SAVED_DATABASE_QUERY_READ_ACTION_V1,
    SavedDatabaseQueryReadResultV1Schema,
    openAnalyticsViewArtifact,
    AnalyticsViewReadAdmissionV1Schema, resolveAnalyticsViewAlertSeriesV1,
    resolveAnalyticsViewHostedSourceV1,
    type AnalyticsViewHostedConsentInputV1,
    type AnalyticsViewUpdateInputV1,
    type SavedAnalyticsViewV1,
} from '@happier-dev/database-protocol/v1';
import type { ConversationNotificationDestinationV1 } from '@happier-dev/channels-protocol/v1';
import { ACTION_INVOKE_ACTION_ID_V1, WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { finishBrokerScheduleReplacement } from '@happier-dev/protocol/actions/executor/workflowTriggerActions';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEWS_PLUGIN_ID } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import type { AutomationCloudDataViewTarget } from '@happier-dev/protocol/automations/automationApiV3';
import type { AutomationCheckChartRefV1, AutomationTriggerDefinitionInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import type { AutomationObservationOnlyDefinitionV1 } from '@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2';
import { HOSTED_DATA_VIEW_PUBLISH_PATH_V1, HostedDataViewPrepareDeliveryResultV1Schema, HostedDataViewPublishFailureV1Schema,
    HostedDataViewPublishSuccessV1Schema, type HostedDataViewDeliverySelectionV1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import { HOSTED_DATA_VIEW_PREPARE_DELIVERY_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import type { BrokerDataViewDeliveryPinV1 } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryPinV1';
import type { HostedWorkerSecretPinV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { PrivateBrokerDataViewEnrollmentPackageV1Schema, type PrivateBrokerDataViewEnrollmentPackageV1,
    type SignedPrivateBrokerDataViewArmV1 } from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { deriveWorkflowObservationTriggerIdentityV1, deriveWorkflowReplacementId } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import type { WorkflowSeriesCondition } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { deriveMetricSeriesRange } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { workflowSeriesConditionBacktestPolicy } from '@happier-dev/protocol/workflows/workflowAnomalyBacktestV1';

import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';
import { acquireCurrentContributedAction, resolveCurrentContributedAction } from '@/components/appShell/currentUiContext/contributedActionInvocation';
import { readCommittedAppShellClientActionAdmission, readCurrentAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { formatNextScheduledRunAccessibilityLabel, formatTriggerSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import { metricSeriesSeasonalityLabels } from '@/components/workflows/presentation/workflowValuePresentation';
import { log } from '@/log';
import { Modal } from '@/modal';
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
import { setClipboardStringSafe } from '@/utils/ui/clipboard';

import { callWorkflowAction } from './callWorkflowAction';
import { assertHostedDataViewBrokerAccount, bindHostedDataViewBrokerSource, brokerRefusal, readHostedDataViewBrokerArm, requiresHostedDataViewDeliveryArm,
    requireInstalledDataViewBrokerClient, resolvePlainHostedDataViewBrokerPublicKey, retainHostedDataViewBrokerEnrollment,
    writeHostedDataViewBroker } from './hostedDataViewBroker';
import { addWorkflowTrigger, reviewHostedDataViewTriggerSet, updateWorkflowTrigger, type WorkflowTriggerWriteResult } from './workflowTriggerActions';
import { WorkflowActionError } from './workflowActionError';
import { readHostedDataViewBrokerSource } from './hostedDataViewBrokerSource';
import {
    HOSTED_DATA_VIEW_TELEGRAM_CONSENT, enrollHostedDataViewBrokerDelivery, openSavedHostedDataViewBrokerReview,
    prepareHostedDataViewBrokerDelivery, readHostedDataViewBrokerReviewForRearm,
    readHostedDataViewTelegramDestination, withdrawHostedDataViewBrokerDelivery, type HostedDataViewAutomationDelivery,
} from './hostedDataViewDeliveryBroker';

type ViewOperation = Readonly<{ accountLifetime: ServerAccountScopeLifetime; signal: AbortSignal }>;
type ScheduleTrigger = Extract<AutomationTriggerDefinitionInput, { kind: 'schedule' }>;
type Enrollment = PrivateBrokerDataViewEnrollmentPackageV1;
type ArmIntent = Extract<Parameters<typeof writeHostedDataViewBroker>[1], { operation: 'dataView.arm' }>;
type TriggerIdentity = ReturnType<typeof deriveWorkflowObservationTriggerIdentityV1>;
type Publication = Readonly<{ target: AutomationCloudDataViewTarget; chartRef: AutomationCheckChartRefV1; source: ArmIntent['source']; series?: ArmIntent['series'] }>;
type HostedScheduleResume = Readonly<{ confirmAbandoned: (triggerRevision: number) => Promise<boolean> }>;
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

async function prepareHostedDataViewDelivery(destination: ConversationNotificationDestinationV1,
    credential: HostedWorkerSecretPinV1, accountLifetime: ServerAccountScopeLifetime) {
    const result = await callWorkflowAction({
        actionId: HOSTED_DATA_VIEW_PREPARE_DELIVERY_ACTION_ID_V1,
        input: { destination, credentialResourceId: credential.resourceId },
        accountLifetime, parseResult: HostedDataViewPrepareDeliveryResultV1Schema.parse,
    });
    if (!result.ok) brokerRefusal(result.code);
    if (result.binding.credentialRevision !== credential.resourceRevision) brokerRefusal('offline_delivery_requires_home_custody');
    const { binding, connectionContract, providerPluginId } = result;
    return { binding, connectionContract, providerPluginId };
}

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
    return { viewRef: { artifactId, revision: view.revision }, granularity: series.granularity, sourceKind: view.source.kind };
}

export async function readHostedDataViewBacktestInput(artifactId: string, condition: WorkflowSeriesCondition,
    operation: ViewOperation) {
    const { viewRef, granularity, sourceKind } = await readDataViewSeriesSource(artifactId, operation);
    const machineId = await readDataViewSeriesMachine(sourceKind, operation);
    return { ...workflowSeriesConditionBacktestPolicy(condition), granularity, viewRef, ...(machineId ? { machineId } : {}) };
}

async function readDataViewSeriesMachine(sourceKind: SavedAnalyticsViewV1['source']['kind'], operation: ViewOperation) {
    const { accountLifetime, signal } = operation;
    const { scope } = accountLifetime;
    let machineId: string | null | undefined;
    if (sourceKind === 'database-query') {
        // The Account Action needs the View preview's Machine to read the saved query.
        const readProjection = () => readCurrentAppShellPluginUiProjection({ scope, declarationsOnly: true });
        const identity = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.read };
        const preview = resolveCurrentContributedAction(readProjection, identity);
        machineId = preview?.kind === 'machine' ? preview.origin.machineId : resolveUiAccountActionFallbackMachineId(scope);
        if (!machineId) {
            const settled = await acquireCurrentContributedAction({
                readProjection, identity, scope, signal,
                admission: readCommittedAppShellClientActionAdmission(), callerLifetime: accountLifetime, isCurrent: accountLifetime.isCurrent,
            });
            machineId = settled?.kind === 'machine' ? settled.origin.machineId : resolveUiAccountActionFallbackMachineId(scope);
        }
    } else {
        machineId = viewAuthoringContext(operation.accountLifetime, WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1).externalActionTarget?.machineId;
    }
    return machineId;
}

export async function readDataViewCheckAdmission(chartRef: AutomationCheckChartRefV1, operation: ViewOperation, chosenMachineId?: string) {
    const source = await readDataViewSeriesSource(chartRef.artifactId, operation);
    if (source.viewRef.revision.headerVersion !== chartRef.revision.headerVersion
        || source.viewRef.revision.bodyVersion !== chartRef.revision.bodyVersion) {
        brokerRefusal('analytics_view_revision_conflict');
    }
    const machineId = chosenMachineId ?? await readDataViewSeriesMachine(source.sourceKind, operation);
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
    series?: ArmIntent['series'],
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

async function publishConsentedView(
    view: SavedAnalyticsViewV1,
    viewRef: AnalyticsViewHostedConsentInputV1['viewRef'],
    consent: AnalyticsViewHostedConsentInputV1['consent'],
    enrollment: Enrollment,
    proposedViewId: string,
    operation: ViewOperation,
    context: ReturnType<typeof viewAuthoringContext>,
    series?: ArmIntent['series'],
): Promise<Publication> {
    const dataViewId = view.hostedDataViewId ?? proposedViewId;
    const database = enrollment.target.kind === 'database_query';
    const nativeSource = database ? null : bindHostedDataViewBrokerSource(view, enrollment, { series });
    const termsAcceptance = { version: HAPPIER_CLOUD_TERMS_VERSION };
    const { publication } = await callWorkflowAction({
        actionId: ACTION_INVOKE_ACTION_ID_V1, ...operation, confirmed: true, parseResult: AnalyticsViewHostedConsentResultV1Schema.parse,
        context,
        input: {
            action: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.hostedConsent },
            input: {
                viewRef,
                consent,
                ...(series === undefined ? {} : { deliveryIntent: series.kind }),
                termsAcceptance,
                brokerPublication: { id: dataViewId, ...(database ? { credential: {
                    resourceId: enrollment.binding.resourceId, revision: enrollment.binding.resourceRevision,
                } } : {}) },
            } satisfies AnalyticsViewHostedConsentInputV1,
        },
    });
    const revision = viewRef.revision.bodyVersion + (view.hostedDataViewId === undefined ? 1 : 0);
    if (publication.id !== dataViewId || publication.viewArtifactId !== viewRef.artifactId || publication.viewRevision !== revision) {
        brokerRefusal('data_view_revision_conflict');
    }
    if (publication.expectedRevision !== undefined || publication.visibleTeamId !== undefined || publication.deliveryIntent !== series?.kind
        || publication.termsAcceptance?.version !== termsAcceptance.version
        || createCanonicalJsonSigningInput(publication.consent) !== createCanonicalJsonSigningInput(consent)) {
        brokerRefusal('data_view_invalid_request');
    }
    let source = nativeSource;
    if (source === null) {
        let brokerSource: unknown;
        try { brokerSource = JSON.parse(publication.sourceJson); }
        catch { brokerRefusal('data_view_invalid_request'); }
        const receipt = AnalyticsViewHostedDatabaseSourceV1Schema.safeParse(brokerSource);
        if (!receipt.success) brokerRefusal('data_view_invalid_request');
        source = bindHostedDataViewBrokerSource(view, enrollment, { receipt: receipt.data, series });
    }

    const account = await captureLazyActionAccountContext(operation.accountLifetime.scope.serverId, operation.signal,
        undefined, operation.accountLifetime.scope);
    try {
        await writeHostedDataViewPublication(account, operation, publication, { dataViewId, revision });
        const publishedRef = revision === viewRef.revision.bodyVersion ? viewRef
            : { artifactId: viewRef.artifactId, revision: openAnalyticsViewArtifact(await readViewArtifact(viewRef.artifactId, operation)).revision };
        if (publishedRef.revision.bodyVersion !== revision) brokerRefusal('data_view_revision_conflict');
        return { target: { dataViewId, revision }, chartRef: publishedRef, source, series };
    } finally {
        account.dispose();
    }
}

async function writeHostedDataViewPublication(account: LazyActionAccountContext, { accountLifetime, signal }: ViewOperation,
    input: unknown, target: AutomationCloudDataViewTarget) {
    const result = await requestHomeDomain({ scope: accountLifetime.scope, requestAuthority: {
        ...account, requestWithResponse: account.requestHomeAction, isAccountCurrent: account.accountOnlyLifetime.isCurrent,
    }, path: HOSTED_DATA_VIEW_PUBLISH_PATH_V1, method: 'POST', effect: 'write', signal,
    schema: HostedDataViewPublishSuccessV1Schema, errorSchema: HostedDataViewPublishFailureV1Schema.shape.code, input });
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
        proposedViewId: randomUUID(),
        enrollment: null as Enrollment | null,
        publication: null as Publication | null,
        reviewedSchedule: null as ReviewedSchedule | null,
        brokerAttempt: null as BrokerAttempt | null,
        arm: null as ArmIntent | null,
        pending: {} as { signed?: SignedPrivateBrokerDataViewArmV1 },
        enrollmentPending: {} as { signed?: SignedPrivateBrokerDataViewArmV1 },
    };
}
type HostedDataViewAutomationDraft = ReturnType<typeof newHostedDataViewAutomationDraft>;

export function readCommittedHostedDataViewSchedule(draft: HostedDataViewAutomationDraft | null): ReviewedSchedule | null {
    const arm = draft?.arm;
    return arm ? { schedule: arm.schedule, startsAt: arm.startsAt } : null;
}

async function requestViewEnrollment(draft: HostedDataViewAutomationDraft, view: SavedAnalyticsViewV1, automationId: string,
    operation: ViewOperation, reviewReplacement = false): Promise<Enrollment | null> {
    let enrollment = draft.enrollment ?? readHostedDataViewBrokerArm(operation.accountLifetime, automationId)?.enrollment;
    if (!enrollment || (reviewReplacement && !draft.enrollment)) {
        const publicKey = await resolvePlainHostedDataViewBrokerPublicKey(operation);
        if (publicKey && publicKey !== enrollment?.accountSigningPublicKey) {
            const copyKey = await Modal.confirm(t('workflows.bi.hostedBrokerSigningKey'), t('workflows.bi.hostedBrokerSigningKeyBody'), {
                confirmText: t('workflows.bi.hostedBrokerCopyPublicKey'),
                cancelText: t('workflows.bi.hostedBrokerUsePackage'), signal: operation.signal,
            });
            requireInstalledDataViewBrokerClient(operation);
            if (copyKey) {
                if (!await setClipboardStringSafe(publicKey)) brokerRefusal('broker_signer_unavailable');
                return null;
            }
        }
        const copy = 'projects.deployments.platformLink.brokerPilot';
        const raw = await Modal.prompt(t(`${copy}.package`),
            enrollment ? t('workflows.bi.hostedBrokerReplacePackage') : t(`${copy}.packageBody`), {
            inputType: 'secure-text', confirmText: t(`${copy}.usePackage`),
        });
        if (raw === null) return null;
        if (!raw.trim() && enrollment) {
            await assertHostedDataViewBrokerAccount(enrollment, operation);
            draft.enrollment = enrollment;
            return enrollment;
        }
        try {
            enrollment = PrivateBrokerDataViewEnrollmentPackageV1Schema.parse(JSON.parse(raw));
        } catch {
            brokerRefusal('broker_enrollment_invalid');
        }
        await assertHostedDataViewBrokerAccount(enrollment, operation);
        if (enrollment.target.kind === 'database_query') {
            if (view.source.kind !== 'database-query' || view.access !== 'owner' || view.ownerAccountId !== enrollment.binding.accountId
                || createCanonicalJsonSigningInput(view.source.savedQuery) !== createCanonicalJsonSigningInput(enrollment.target.savedQuery)) {
                brokerRefusal('broker_scope_mismatch');
            }
            const connectionString = await Modal.prompt(t('workflows.bi.hostedBrokerDatabaseLogin'),
                t('workflows.bi.hostedBrokerDatabaseLoginBody'), { inputType: 'secure-text', confirmText: t('common.continue') });
            if (connectionString === null) return null;
            if (connectionString.trim() || draft.enrollmentPending.signed) {
                await writeHostedDataViewBroker(enrollment, { operation: 'dataView.enroll', connectionString }, operation, draft.enrollmentPending);
            }
        } else {
            bindHostedDataViewBrokerSource(view, enrollment);
        }
    } else {
        await assertHostedDataViewBrokerAccount(enrollment, operation);
    }
    draft.enrollment = enrollment;
    return enrollment;
}

async function prepareHostedDataViewPublication(draft: HostedDataViewAutomationDraft, automationId: string,
    operation: ViewOperation, reviewed: ReviewedSchedule, renew = false, selection?: HostedDataViewDeliverySelectionV1) {
    if (draft.publication && draft.enrollment && draft.reviewedSchedule?.startsAt === reviewed.startsAt
        && createCanonicalJsonSigningInput(draft.reviewedSchedule.schedule) === createCanonicalJsonSigningInput(reviewed.schedule)) return true;
    const { accountLifetime, signal } = operation;
    requireInstalledDataViewBrokerClient(operation);
    const delivery = draft.delivery;
    const view = openAnalyticsViewArtifact(await readViewArtifact(draft.artifactId, operation));
    const series: ArmIntent['series'] = delivery?.kind === 'alert' ? { kind: 'alert', seasonality: delivery.condition.seasonality }
        : delivery?.kind === 'digest' ? { kind: 'digest' } : undefined;
    const consent = await requestViewConsent(view, signal, reviewed, series, delivery?.destination);
    if (!consent) return false;
    const enrollment = await requestViewEnrollment(draft, view, automationId, operation);
    if (!enrollment) return false;

    const context = viewAuthoringContext(accountLifetime);
    const { artifactId, revision, title, source, presentation, parameters } = view;
    const publish = (viewRef: AnalyticsViewHostedConsentInputV1['viewRef']) => publishConsentedView(view, viewRef,
        selection ? { ...consent, deliveryBinding: selection.binding } : consent,
        enrollment, draft.proposedViewId, operation, context, series);
    try {
        // Every schedule of a View runs its one active version, so join that version instead of replacing it.
        draft.publication = await publish({ artifactId, revision });
        draft.reviewedSchedule = reviewed;
        return true;
    } catch (error) {
        // A stopped version can't come back: only a new one can be accepted.
        if (!renew || !(error instanceof WorkflowActionError) || error.rawCode !== 'data_view_revision_conflict') throw error;
    }
    const updated = await callWorkflowAction({
        actionId: ACTION_INVOKE_ACTION_ID_V1, ...operation, confirmed: true, parseResult: AnalyticsViewUpdateResultV1Schema.parse,
        context,
        input: {
            action: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.update },
            input: {
                artifactId, expectedRevision: revision, title, source, presentation,
                ...(parameters === undefined ? {} : { parameters }),
            } satisfies AnalyticsViewUpdateInputV1,
        },
    });
    if (updated.artifactId !== artifactId || updated.revision.bodyVersion !== revision.bodyVersion + 1) {
        brokerRefusal('data_view_revision_conflict');
    }
    draft.publication = await publish({ artifactId, revision: updated.revision });
    draft.reviewedSchedule = reviewed;
    return true;
}

async function armCommittedHostedSchedule(draft: HostedDataViewAutomationDraft, operation: ViewOperation, arm: ArmIntent, enrollment: Enrollment) {
    retainHostedDataViewBrokerEnrollment(operation.accountLifetime, draft.artifactId, arm, enrollment);
    await writeHostedDataViewBroker(enrollment, arm, operation, draft.pending);
    return true;
}

async function writeHostedSchedule(draft: HostedDataViewAutomationDraft, operation: ViewOperation, identity: TriggerIdentity,
    { schedule, startsAt }: ReviewedSchedule, expectedTriggerRevision: number, resolveTriggerSet: () => Promise<WorkflowTriggerWriteResult['set']>,
    resume?: HostedScheduleResume) {
    const { enrollment, publication } = draft;
    if (!enrollment || !publication) brokerRefusal('data_view_rearm_required');
    if (draft.arm && createCanonicalJsonSigningInput(draft.arm.schedule) !== createCanonicalJsonSigningInput(schedule)) {
        brokerRefusal('data_view_rearm_required');
    }
    if (!draft.arm) {
        if (schedule.kind !== 'once' && startsAt < Date.now()) brokerRefusal('hosted_data_view_schedule_start_past');
        const arm: ArmIntent = {
            operation: 'dataView.arm', ...identity, triggerRevision: expectedTriggerRevision, schedule, startsAt,
            dataViewId: publication.target.dataViewId, dataViewRevision: publication.target.revision, source: publication.source,
            ...(publication.series === undefined ? {} : { series: publication.series }),
        };
        const earlyArm = resume ? arm : null;
        if (resume && earlyArm) {
            await writeHostedDataViewBroker(enrollment, earlyArm, operation);
            retainHostedDataViewBrokerEnrollment(operation.accountLifetime, draft.artifactId, earlyArm, enrollment);
        }
        const set = await resolveTriggerSet().catch(async (error: unknown) => {
            if (resume && earlyArm && error instanceof WorkflowActionError && !error.approval
                && !isActionOutcomeUnknownErrorCodeV1(error.rawCode) && !operation.signal.aborted
                && operation.accountLifetime.isCurrent()) {
                try {
                    if (await resume.confirmAbandoned(earlyArm.triggerRevision)) {
                        await writeHostedDataViewBroker(enrollment, { ...identity, operation: 'dataView.disarm',
                            triggerRevision: earlyArm.triggerRevision }, operation);
                    }
                } catch {
                    log.log('[Workflows] Failed to release the broker arm after a rejected schedule enable');
                }
            }
            throw error;
        });
        const trigger = set.triggers.find(item => item.id === identity.triggerId);
        if (set.automationId !== identity.automationId || !set.observationOnly || trigger?.kind !== 'schedule'
            || !set.enabled || !trigger.enabled || trigger.revision !== expectedTriggerRevision || set.hostedDataViewArtifactId !== draft.artifactId
            || createCanonicalJsonSigningInput(trigger.schedule) !== createCanonicalJsonSigningInput(schedule)) {
            brokerRefusal('data_view_rearm_required');
        }
        if (earlyArm) return true;
        if (schedule.kind !== 'once' && trigger.nextRunAt !== startsAt) brokerRefusal('data_view_rearm_required');
        draft.arm = arm;
    }
    return await armCommittedHostedSchedule(draft, operation, draft.arm, enrollment);
}

function reviewSeries(delivery: HostedDataViewAutomationDelivery): NonNullable<ArmIntent['series']> {
    return delivery.kind === 'alert' ? { kind: 'alert', seasonality: delivery.condition.seasonality } : { kind: 'digest' };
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
        ref => viewAuthoringContext(accountLifetime, ref));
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
        ...identity, artifactId, target, triggerRevision, ...reviewed, source: resolved.source,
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
    trigger: ScheduleTrigger | 'retry_committed',
    accountLifetime: ServerAccountScopeLifetime,
    name?: string,
): Promise<boolean> {
    const operation = new AbortController();
    const retirement = accountLifetime.onRetire(() => operation.abort());
    const signal = operation.signal;
    try {
        const scope = { accountLifetime, signal };
        if (trigger === 'retry_committed') {
            const { arm, enrollment } = draft;
            if (!arm || !enrollment) brokerRefusal('data_view_rearm_required');
            return await armCommittedHostedSchedule(draft, scope, arm, enrollment);
        }
        const identity = deriveWorkflowObservationTriggerIdentityV1(accountLifetime.scope.accountId, draft.actionRequestId);
        const { delivery } = draft;
        if (delivery) {
            const account = await captureLazyActionAccountContext(accountLifetime.scope.serverId, signal, undefined, accountLifetime.scope);
            try {
                const custody = bindUiBrokerAccount(account, signal);
                if (custody.kind === 'bound') {
                    if (!delivery.destination) requireInstalledDataViewBrokerClient(scope);
                    return await saveNewBrokerReport(draft, identity, trigger, delivery, account, custody.broker, scope, name?.trim() || undefined);
                }
                if (custody.kind === 'unbound') {
                    brokerRefusal(custody.matchesInstalledPin ? 'broker_scope_mismatch' : 'broker_operation_unavailable');
                }
            } finally {
                account.dispose();
            }
        }
        if (delivery && !delivery.destination) brokerRefusal('broker_operation_unavailable');
        const requiresArm = delivery && await requiresHostedDataViewDeliveryArm(scope);
        const selection = delivery && await prepareHostedDataViewDelivery(delivery.destination, delivery.credential, accountLifetime);
        const { schedule } = trigger;
        const retained = draft.reviewedSchedule;
        const startsAt = schedule.kind === 'once' ? schedule.scheduledAt : draft.arm?.startsAt
            ?? (retained && retained.startsAt > Date.now()
                && createCanonicalJsonSigningInput(retained.schedule) === createCanonicalJsonSigningInput(schedule)
                ? retained.startsAt : await previewRecurringStart(schedule, scope));
        const reviewed = { schedule, startsAt };
        if (!await prepareHostedDataViewPublication(draft, identity.automationId, scope, reviewed, false, selection)) return false;
        const observationOnly = { kind: 'observationOnly' as const,
            ...(delivery?.kind === 'alert' ? { hostedDataViewAlert: { destination: delivery.destination, condition: delivery.condition } }
                : delivery?.kind === 'digest' ? { hostedDataViewDigest: { destination: delivery.destination } } : {}),
        };
        return await writeHostedSchedule(draft, scope, identity, reviewed, 0, async () => (await addWorkflowTrigger({
            cloudDataView: draft.publication?.target, observationOnly,
            trigger: delivery?.kind === 'alert' && draft.publication ? { ...trigger, chartRef: draft.publication.chartRef } : trigger,
            ...(schedule.kind === 'once' ? {} : { intervalStartsAt: startsAt }),
            ...(requiresArm && selection ? { hostedDeliverySelection: selection, armingCustody: 'hosted',
                termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } : {}),
        }, { ...scope, context: { actionRequestId: draft.actionRequestId } })).set);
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
    if (draft.arm && draft.enrollment) {
        return await armCommittedHostedSchedule(draft, operation, draft.arm, draft.enrollment);
    }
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
            const selection = brokerReview && await readHostedDataViewBrokerReviewForRearm(broker,
                brokerReview.brokerDelivery, brokerReview.brokerDeliveryReview, { ...identity, artifactId: target.artifactId, target: brokerReview.target });
            const nextSchedule = edit?.schedule ?? schedule;
            const nextDelivery = edit ? draft.delivery : selection?.delivery;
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
            if (edit && selection?.delivery && !cadenceChanged && nextOverlap === overlapPolicy && name === selection.name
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
                    keepSelectedCredential: edit !== undefined,
                } : historicalReview ? {
                    target: historicalReview.target, readingGrants: historicalReview.readingGrants, keepSelectedCredential: true,
                } : undefined, name);
            if (!attempt) return false;
            const { prepared } = attempt;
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
    if (!delivery || edit) brokerRefusal('data_view_rearm_required');
    const startsAt = schedule.kind === 'once' ? schedule.scheduledAt : activate
        ? await previewRecurringStart(schedule, operation) : scheduleTrigger.nextRunAt;
    if (startsAt == null) brokerRefusal('data_view_rearm_required');
    const reviewed = { schedule, startsAt };
    if (delivery.kind === 'delivery') {
        const { accountLifetime, signal } = operation;
        const account = await captureLazyActionAccountContext(accountLifetime.scope.serverId, signal, undefined, accountLifetime.scope);
        try {
            const custody = bindUiBrokerAccount(account, signal);
            if (custody.kind === 'bound') brokerRefusal('data_view_rearm_required');
            if (custody.kind === 'unbound') {
                brokerRefusal(custody.matchesInstalledPin ? 'broker_scope_mismatch' : 'broker_operation_unavailable');
            }
        } finally {
            account.dispose();
        }
        const view = openAnalyticsViewArtifact(await readViewArtifact(draft.artifactId, operation));
        if (view.revision.bodyVersion !== delivery.target.revision
            || (view.hostedDataViewId !== undefined && view.hostedDataViewId !== delivery.target.dataViewId)) {
            brokerRefusal('data_view_rearm_required');
        }
        if (!await requestViewConsent(view, operation.signal, reviewed, delivery.series)) return false;
        const enrollment = await requestViewEnrollment(draft, view, target.automationId, operation, true);
        if (!enrollment) return false;
        const savedQuery = view.source.kind === 'database-query' ? await callWorkflowAction({
            actionId: ACTION_INVOKE_ACTION_ID_V1, ...operation, confirmed: true, parseResult: SavedDatabaseQueryReadResultV1Schema.parse,
            context: viewAuthoringContext(operation.accountLifetime, SAVED_DATABASE_QUERY_READ_ACTION_V1),
            input: { action: SAVED_DATABASE_QUERY_READ_ACTION_V1, input: view.source.savedQuery },
        }) : undefined;
        const { series, target: publicTarget } = delivery;
        const source = bindHostedDataViewBrokerSource(view, enrollment, { savedQuery, series });
        draft.publication = { target: publicTarget, chartRef: { artifactId: view.artifactId, revision: view.revision }, source, series };
    } else if (!await prepareHostedDataViewPublication(draft, target.automationId, operation, reviewed, true)) {
        return false;
    }
    // The broker only replaces an incumbent with different signed inputs at a later revision.
    const trigger = { kind, schedule, overlapPolicy, advanceRevision: true } as const;
    const reconcile = async (expectedRevision: number, activate: boolean, intervalStartsAt?: number) => (await updateWorkflowTrigger({
        ...identity, expectedRevision,
        patch: {
            cloudDataView: draft.publication?.target,
            trigger,
            ...(intervalStartsAt === undefined ? {} : { intervalStartsAt }),
            ...(activate ? { enabled: true } : {}),
        },
    }, operation)).set;
    if (!activate) {
        return writeHostedSchedule(draft, operation, identity, reviewed, scheduleTrigger.revision + 1,
            () => reconcile(definition.revision, enable));
    }
    // Reserve a new revision while the schedule is still paused so even an unreleased
    // broker arm from an interrupted attempt cannot block a different enrollment.
    const reserved = await reconcile(definition.revision, false);
    const reservedTrigger = reserved.triggers.find(item => item.id === identity.triggerId);
    if (reservedTrigger?.kind !== 'schedule' || (reserved.enabled && reservedTrigger.enabled)) {
        brokerRefusal('data_view_rearm_required');
    }
    return writeHostedSchedule(draft, operation, identity, reviewed, reservedTrigger.revision + 1,
        () => reconcile(reserved.revision, true, schedule.kind === 'once' ? undefined : startsAt), {
            async confirmAbandoned(armedRevision) {
                const current = await reviewHostedDataViewTriggerSet(identity.automationId, operation);
                const incumbent = current.triggers.find(item => item.id === identity.triggerId);
                if (!incumbent || incumbent.revision > armedRevision) return true;
                if (current.enabled && incumbent.enabled) return false;
                // Consume the armed revision while it is still paused before leaving
                // its broker tombstone, fencing any enable based on the old revision.
                if (incumbent.revision < armedRevision) {
                    const delivery = current.hostedDataViewDeliveryReview;
                    if (incumbent.revision !== reservedTrigger.revision || (current.revision !== reserved.revision
                        && (delivery?.kind !== 'delivery' || delivery.target.dataViewId !== draft.publication?.target.dataViewId
                            || delivery.target.revision !== draft.publication?.target.revision))) return false;
                    await reconcile(current.revision, false);
                }
                return true;
            },
        });
}
