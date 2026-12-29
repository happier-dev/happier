import type { DeploymentTargetHostedOptionsInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentTargetFindPreviewResultV1Schema, type DeploymentTargetFindPreviewInputV1,
    type DeploymentTargetFindPreviewResultV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import type { ConversationNotificationDestinationV1 } from '@happier-dev/channels-protocol/v1';
import { decideHostedDataViewAlertObservation, retainHostedDataViewDeliveryInput, type ArmedHostedDataViewAlert, type ArmedHostedDataViewDigest,
    type CloudAutomationRunOutcome, type CloudDataViewClaim } from '@/app/automations/automationCloudClaimService';
import { evaluateWorkflowMetricSeries, formatWorkflowMetricAlertPeriod } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { WorkflowMetricSeriesV1Schema, WorkflowMetricSeriesUnavailableV1Schema } from '@happier-dev/protocol/workflows/workflowMetricSeriesV1';
import type { HostedDeploymentExecution } from '@/app/deployments/deploymentService';
import { bindPlatformDeploymentReceipt } from '@happier-dev/deployments/platform';
import { platformTargetSupportsRole, readPlatformDeploymentTarget, runPlatformTargetRole, type PlatformDeploymentTargetKey } from './platformTargetRole';
import {
    readHostedDeploymentOperationSecretInTx,
    readHostedWorkerSavedSecretInTx,
    readTelegramStatusNoticeSetupSecretInTx,
    type HostedWorkerSavedSecretResult,
} from "@/app/account/savedSecrets/savedSecretResourceService";
import {
    acquireHostedChannelsDelivery,
    mintPluginWebhookSecretUseInTx,
    type AdmittedSecretUse,
    type AdmittedDeploymentTargetCheckSecretUse,
} from "@/app/account/savedSecrets/admittedSecretUse";
import { isPluginError, PluginError } from "@happier-dev/cli-common/plugins/errors";
import { createFetchPluginHttpRuntime } from "@happier-dev/cli-common/plugins/http";
import { createHostedDeploymentHttp, prepareHostedDeploymentTargetRead } from "./hostedDeploymentTargetRead";
import type { TelegramHostedStatusNotice } from "@happier-dev/plugins-channel-telegram/hosted";
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import type { PluginWebhookTelegramStatusNoticeBindingV1 } from "@happier-dev/protocol/plugins/webhooks/endpointV1";
import { inTx, type Tx } from "@/storage/inTx";
import { warn } from '@/utils/logging/log';
import type { HostedDataViewReportSnapshotV1 } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { renderReportSnapshotHtml } from '@/app/reports/reportHtmlRenderer';

type ConnectionWorkerSecretPurpose = "webhook_ingress" | "channel_status_notice";
type AlwaysOnSecretResult = HostedWorkerSavedSecretResult
    | Readonly<{ ok: false; error: "worker_class_purpose_forbidden" }>;

/** runtime_worker opens the cloud wake credential of an admitted Managed Machine. */
export async function readRuntimeWorkerWakeSecretInTx(
    tx: Tx,
    admitted: AdmittedSecretUse<"always_on", "cloud_machine_wake">,
): Promise<AlwaysOnSecretResult> {
    if (admitted.domainOwner !== "managed_machine"
        || admitted.service !== "always_on" || admitted.purpose !== "cloud_machine_wake") {
        return { ok: false, error: "worker_class_purpose_forbidden" };
    }
    return await readHostedWorkerSavedSecretInTx(tx, admitted);
}

/** connection_worker opens credentials admitted by the webhook endpoint owner. */
export async function readConnectionWorkerSecretInTx(
    tx: Tx,
    admitted: AdmittedSecretUse<"always_on", ConnectionWorkerSecretPurpose>,
): Promise<AlwaysOnSecretResult> {
    if (admitted.domainOwner !== "plugin_webhook_endpoint" || admitted.service !== "always_on"
        || (admitted.purpose !== "webhook_ingress" && admitted.purpose !== "channel_status_notice")) {
        return { ok: false, error: "worker_class_purpose_forbidden" };
    }
    return await readHostedWorkerSavedSecretInTx(tx, admitted);
}

/** monitor_worker probes public targets and consumes heartbeat observations without Saved Secrets. */
export async function runHostedMonitorProbe(...args: Parameters<typeof import('./homeMonitorProbe').probeHomeMonitor>) {
    const { probeHomeMonitor } = await import('./homeMonitorProbe');
    return probeHomeMonitor(...args);
}

type HostedTelegramStatusNoticeGrant = Readonly<{
    requesterAccountId: string;
    jobId: string;
    bindingId: string;
    binding: PluginWebhookTelegramStatusNoticeBindingV1;
    expiresAt: Date;
    signal?: AbortSignal;
}>;

async function readHostedTelegramStatusNoticeGrant(input: HostedTelegramStatusNoticeGrant) {
    const { resourceId, resourceRevision } = input.binding;
    const now = new Date();
    return await inTx(async (tx) => {
        const minted = await mintPluginWebhookSecretUseInTx(tx, {
            endpointId: input.bindingId,
            requesterAccountId: input.requesterAccountId,
            jobId: input.jobId,
            purpose: "channel_status_notice",
            workerIdentity: "connection_worker",
            expiresAt: input.expiresAt,
            now,
            resourceId,
            expectedRevision: resourceRevision,
        });
        if (!minted.ok) return minted;
        return await readConnectionWorkerSecretInTx(tx, minted.value);
    });
}

/** Prove the consented Saved Secret authenticates the same bot as connection setup. */
export async function validateHostedTelegramStatusNoticeBinding(input: Readonly<{
    requesterAccountId: string;
    binding: PluginWebhookTelegramStatusNoticeBindingV1;
    signal?: AbortSignal;
}>) {
    const grant = await inTx(tx => readTelegramStatusNoticeSetupSecretInTx(tx, {
        requesterAccountId: input.requesterAccountId,
        resourceId: input.binding.resourceId,
        expectedRevision: input.binding.resourceRevision,
    }));
    if (!grant.ok) return grant;
    const { createTelegramBotApi } = await import('@happier-dev/plugins-channel-telegram/hosted');
    const bot = await createTelegramBotApi({
        token: grant.value.secretValue, http: createFetchPluginHttpRuntime(globalThis.fetch),
    }).getMe({ signal: input.signal });
    if (!('id' in bot)) return { ok: false as const, error: 'bot_unavailable' as const };
    if (bot.id !== input.binding.botId) return { ok: false as const, error: 'bot_mismatch' as const };
    return { ok: true as const };
}

/** The Home worker can send just the enumerated notice using the setup-pinned bot grant. */
export async function runHostedTelegramStatusNotice(
    input: HostedTelegramStatusNoticeGrant & Readonly<{
        chatId: string;
        messageThreadId?: string;
        status?: TelegramHostedStatusNotice;
    }>,
    fetchProvider: typeof fetch = globalThis.fetch,
) {
    const grant = await readHostedTelegramStatusNoticeGrant(input);
    if (!grant.ok) return { kind: 'refused' as const, error: grant.error };
    const { sendTelegramHostedStatusNotice } = await import('@happier-dev/plugins-channel-telegram/hosted');
    const result = await sendTelegramHostedStatusNotice({
        ...(input.status ?? { notice: 'wakingMachine' }), chatId: input.chatId, messageThreadId: input.messageThreadId,
        signal: input.signal ?? new AbortController().signal,
        token: grant.value.secretValue, http: createFetchPluginHttpRuntime(fetchProvider),
    });
    return { kind: result.kind };
}

class HostedDeliveryNotStarted extends Error {
    constructor(readonly delivery:
        | Readonly<{ kind: 'suppressedBeforeProviderEffect'; reason: 'cancelled' | 'currentnessUnavailable' }>
        | Readonly<{ kind: 'notDelivered'; retry: 'safe' | 'never' }>,
    ) {
        super('The scheduled message was not handed to Telegram');
    }
}

type HostedDataViewDeliveryResult =
    | Awaited<ReturnType<typeof import('@happier-dev/plugins-channels').deliverHostedScheduledAutomationResult>>
    | Awaited<ReturnType<typeof import('@happier-dev/plugins-channels').reconcileConversationOutwardDeliveryAttempt>>
    | Extract<Awaited<ReturnType<typeof acquireHostedChannelsDelivery>>, { kind: 'refused' }>
    | Readonly<{ kind: 'noRetainedDelivery' }>;

const hostedDeliveryCustodyRequired = { kind: 'refused', code: 'offline_delivery_requires_home_custody' } as const;

/** Deliver an admitted result for the original leased View Run, through Channels outward custody. */
export async function runHostedDataViewDelivery(input: Readonly<{
    claim: CloudDataViewClaim;
    workerId: string;
    templateVersion?: number;
    destination: ConversationNotificationDestinationV1;
    resultId: string;
    signal: AbortSignal;
}> & (Readonly<{ text: string }> | Readonly<{ replay: true }>) & Readonly<{
    report?: HostedDataViewReportSnapshotV1;
    recoverRetained?: boolean;
}>,
fetchProvider: typeof fetch = globalThis.fetch): Promise<HostedDataViewDeliveryResult> {
    const { claim, signal, resultId } = input;
    const grant = await acquireHostedChannelsDelivery(input, input);
    if (grant.kind === 'refused') return grant;
    const [{ deliverHostedScheduledAutomationResult, reconcileConversationOutwardDeliveryAttempt, redriveConversationOutwardDelivery }, telegram] = await Promise.all([
        import('@happier-dev/plugins-channels'),
        import('@happier-dev/plugins-channel-telegram/hosted'),
    ]);
    const { runId, automationId } = claim;
    const { connection, destination, openCredential } = grant;
    const http = createFetchPluginHttpRuntime(fetchProvider);
    const custodyRequired = hostedDeliveryCustodyRequired;
    const delivery: Parameters<typeof deliverHostedScheduledAutomationResult>[0]['delivery'] = {
        store: grant.store, authority: grant.authority, outboundTextLimit: grant.outboundTextLimit,
        attemptId: `${runId}:${claim.attempt}`, now: Date.now, signal,
        async deliver({ obligation, signal: effectSignal }) {
            const currentnessUnavailable = {
                kind: 'suppressedBeforeProviderEffect', reason: 'currentnessUnavailable',
            } as const;
            async function readCredential() {
                let credential: string | null;
                try {
                    credential = await openCredential();
                } catch (error) {
                    if (effectSignal.aborted) {
                        throw new HostedDeliveryNotStarted({ kind: 'suppressedBeforeProviderEffect', reason: 'cancelled' });
                    }
                    if (isPluginError(error) && (error.code === custodyRequired.code
                        || error.code === 'offline_delivery_destination_mismatch')) {
                        throw new HostedDeliveryNotStarted(currentnessUnavailable);
                    }
                    warn({ module: 'hosted-data-view-alert', runId }, 'Could not open the scoped Telegram credential');
                    throw new HostedDeliveryNotStarted({ kind: 'notDelivered', retry: 'safe' });
                }
                if (!credential) throw new HostedDeliveryNotStarted(currentnessUnavailable);
                return credential;
            }
            async function drawReport(report: HostedDataViewReportSnapshotV1) {
                try {
                    return await renderHostedDataViewAttachment(report);
                } catch (error) {
                    // Nothing was sent. The next scheduled time draws a new report.
                    warn({ module: 'hosted-data-view-digest', runId, error }, 'Could not draw the scheduled report');
                    throw new HostedDeliveryNotStarted({ kind: 'notDelivered', retry: 'never' });
                }
            }
            try {
                const [report, credential] = await Promise.all([
                    input.report ? drawReport(input.report) : undefined,
                    readCredential(),
                ]);
                return await telegram.deliverLeasedTelegramMessage({
                    ...connection, endpoint: obligation.endpoint, content: obligation.content,
                    deliveryKey: obligation.deliveryKey, linkPreviewPolicy: obligation.linkPreviewPolicy,
                }, {
                    signal: effectSignal,
                    ...(report ? { report } : {}),
                    services: {
                        http,
                        logger: { warn(message, details) { warn({ module: 'hosted-data-view-alert', ...details }, message); } },
                        connectedAccounts: { async materialize(purpose, request, options) {
                            if (purpose !== telegram.TELEGRAM_BOT_CREDENTIAL_PURPOSE || request.kind !== 'environment'
                                || request.keys.length !== 1 || request.keys[0] !== telegram.TELEGRAM_BOT_TOKEN_ENVIRONMENT_KEY
                                || !connection.credentialRef || !options?.expectedAccount
                                || !sameQualifiedConnectedAccountRef(connection.credentialRef, options.expectedAccount)) {
                                throw new PluginError({ code: custodyRequired.code, retryable: false });
                            }
                            return { kind: 'environment', env: { [telegram.TELEGRAM_BOT_TOKEN_ENVIRONMENT_KEY]: credential } };
                        } },
                    },
                });
            } catch (error) {
                if (error instanceof HostedDeliveryNotStarted) return error.delivery;
                throw error;
            }
        },
    };
    let result: HostedDataViewDeliveryResult;
    const retained = input.recoverRetained || 'replay' in input ? await grant.readRetained() : undefined;
    if (retained?.kind === 'rejoined') {
        const { record } = retained;
        if (input.recoverRetained && record.custody.state === 'attempting') {
            result = await reconcileConversationOutwardDeliveryAttempt({ ...delivery, record });
        } else {
            result = await redriveConversationOutwardDelivery({ ...delivery, record });
            if (input.recoverRetained && result.kind === 'notAttempted' && result.reason === 'notDue') {
                return { kind: 'settled', custody: record.custody };
            }
        }
    } else {
        if ('replay' in input && input.recoverRetained && retained?.kind === 'absent') {
            return { kind: 'noRetainedDelivery' };
        }
        if ('replay' in input || (retained && retained.kind !== 'absent')) return custodyRequired;
        result = await deliverHostedScheduledAutomationResult({
            caller: { kind: 'automationRun', runId, automationId, cause: { kind: 'trigger', triggerKind: 'schedule' } },
            input: {
                v: 1, handoffId: resultId, runId, automationId,
                source: { kind: 'automationResult', resultDelivery: 'finalResult', automationRunId: runId, automationId, resultId },
                result: { v: 1, kind: 'text', text: input.text },
                opaqueContext: {
                    v: 1, kind: 'scheduledHostedAutomationResultDelivery', connectionId: destination.connectionId,
                    endpoint: destination.endpoint, linkPreviewPolicy: 'suppress',
                },
            },
            delivery,
        });
    }
    if ((result.kind === 'suppressed' && result.reason === 'currentnessUnavailable')
        || (result.kind === 'settlementPending' && result.suppressionReason === 'currentnessUnavailable')) return custodyRequired;
    if (result.kind === 'notAttempted' && 'failureCause' in result && (result.failureCause?.code === custodyRequired.code
        || result.failureCause?.code === 'offline_delivery_destination_mismatch')) {
        return { kind: 'refused' as const, code: result.failureCause.code };
    }
    return result;
}

/** Older workers could leave custody before retaining the alert or report inputs. */
export async function recoverUnpreparedHostedDataViewDelivery(input: Readonly<{
    claim: CloudDataViewClaim; workerId: string; signal: AbortSignal;
    delivery: ArmedHostedDataViewAlert | ArmedHostedDataViewDigest;
}>): Promise<CloudAutomationRunOutcome | null> {
    const { claim, workerId, signal, delivery } = input;
    const result = await runHostedDataViewDelivery({
        claim, workerId, signal, templateVersion: delivery.templateVersion, destination: delivery.destination,
        resultId: claim.runId, replay: true, recoverRetained: true,
    });
    return result.kind === 'noRetainedDelivery' ? null : settleHostedDataViewDelivery(result, delivery.intent);
}

/** Evaluate the armed View series and settle only a current, independently confirmed delivery. */
export async function runArmedHostedDataViewAlert(input: Readonly<{
    claim: CloudDataViewClaim;
    workerId: string;
    alert: ArmedHostedDataViewAlert;
    series?: unknown;
    signal: AbortSignal;
}>, fetchProvider?: typeof fetch): Promise<CloudAutomationRunOutcome> {
    const { claim, workerId, alert, signal } = input;
    let [observation, text] = alert.retry ?? [];
    if (!observation) {
        const series = WorkflowMetricSeriesV1Schema.safeParse(input.series);
        if (!series.success) {
            const unavailable = WorkflowMetricSeriesUnavailableV1Schema.safeParse(input.series);
            return { kind: 'failed', errorCode: unavailable.success ? unavailable.data.unavailable : 'series_unavailable' };
        }
        const { evaluation, periodTo } = evaluateWorkflowMetricSeries(series.data, alert.condition);
        const decision = await decideHostedDataViewAlertObservation({ claim, condition: alert.condition, evaluation, periodTo });
        if (decision.kind === 'skip') return { kind: 'succeeded' };
        if (decision.kind === 'recovery') return { kind: 'succeeded', alertObservation: decision.state };
        if (decision.kind === 'cooldown') return { kind: 'succeeded', deliveryOutcome: 'cooldown', alertObservation: decision.state };
        const latest = series.data.periods.at(-1)!;
        const title = decision.kind === 'deliverRecovery' ? 'Back to normal' : 'Data View alert';
        text = `${title} for ${formatWorkflowMetricAlertPeriod(decision.state.lastObservedPeriodTo, latest.value)}`;
        observation = decision.state;
        if (alert.recoverCustody && !await retainHostedDataViewDeliveryInput({
            claim, workerId, templateVersion: alert.templateVersion, signal, alert: [observation, text],
        })) return settleHostedDataViewDelivery(hostedDeliveryCustodyRequired, 'alert');
    }
    signal.throwIfAborted();
    const result = await runHostedDataViewDelivery({
        claim, workerId, templateVersion: alert.templateVersion,
        destination: alert.destination, resultId: claim.runId, signal,
        recoverRetained: alert.recoverCustody && claim.attempt > 1,
        ...(text === undefined ? { replay: true } : { text }),
    }, fetchProvider);
    const outcome = settleHostedDataViewDelivery(result, 'alert');
    if (outcome.kind === 'succeeded') {
        return { ...outcome, alertObservation: observation.signal === 'recovered'
            ? observation : { ...observation, lastDeliveredAt: Date.now() } };
    }
    if (outcome.kind === 'retry' && observation.signal === 'recovered') {
        return { kind: 'failed', errorCode: 'hosted_data_view_alert_not_delivered' };
    }
    return outcome.kind === 'retry' && !alert.retry && !alert.recoverCustody
        ? { ...outcome, alertObservation: observation } : outcome;
}

async function renderHostedDataViewAttachment(snapshot: HostedDataViewReportSnapshotV1) {
    const rendered = await renderReportSnapshotHtml(snapshot);
    let html = rendered.html;
    // The existing renderer returns mail CIDs. Telegram downloads one standalone document.
    for (const attachment of rendered.attachments) {
        html = html.replace(`src="cid:${attachment.cid}"`,
            `src="data:${attachment.mime};base64,${Buffer.from(attachment.bytes).toString('base64')}"`);
    }
    return { filename: 'data-view-digest.html', mime: 'text/html', bytes: new TextEncoder().encode(html) };
}

export async function runArmedHostedDataViewDigest(input: Readonly<{
    claim: CloudDataViewClaim; workerId: string; digest: ArmedHostedDataViewDigest;
    report: HostedDataViewReportSnapshotV1; signal: AbortSignal;
    projection?: Readonly<{ ciphertext: Uint8Array; rowCount: number }>;
}>): Promise<CloudAutomationRunOutcome> {
    const { claim, workerId, digest, report, signal, projection } = input;
    if (digest.recoverCustody && !digest.retry && (!projection || !await retainHostedDataViewDeliveryInput({
        claim, workerId, templateVersion: digest.templateVersion, signal, projection,
    }))) return settleHostedDataViewDelivery(hostedDeliveryCustodyRequired, 'digest');
    const { hostedDataViewDigestText } = await import('@/app/dataViews/hostedDataViewReport');
    const outcome = await runHostedDataViewDelivery({
        claim, workerId, templateVersion: digest.templateVersion, destination: digest.destination,
        signal, report, resultId: claim.runId,
        recoverRetained: digest.recoverCustody && claim.attempt > 1,
        ...(digest.retry && !digest.recoverCustody ? { replay: true } : { text: hostedDataViewDigestText(report) }),
    });
    return settleHostedDataViewDelivery(outcome, 'digest');
}

function settleHostedDataViewDelivery(result: HostedDataViewDeliveryResult, intent: 'alert' | 'digest'): CloudAutomationRunOutcome {
    if (result.kind === 'refused') return { kind: 'failed', errorCode: result.code };
    if (result.kind === 'settled' && result.custody.state === 'delivered') return { kind: 'succeeded', deliveryOutcome: 'delivered' };
    if (result.kind === 'settled' && result.custody.state === 'retryDue' && result.custody.retryNotBefore !== undefined) {
        return { kind: 'retry', dueAt: result.custody.retryNotBefore };
    }
    if (result.kind === 'settlementPending' || (result.kind === 'notAttempted' && result.reason === 'attemptInProgress')
        || (result.kind === 'settled'
        && (result.custody.state === 'partial' || result.custody.state === 'outcomeUnknown'))) {
        return { kind: 'outcome_uncertain', errorCode: `hosted_data_view_${intent}_outcome_uncertain` };
    }
    return { kind: 'failed', errorCode: `hosted_data_view_${intent}_not_delivered` };
}

/** deployment_worker executes an admitted Git API operation from the deployment environment owner. */
export async function runHostedApiDeployment(job: HostedDeploymentExecution, signal: AbortSignal) {
    signal.throwIfAborted();
    const target = readPlatformDeploymentTarget(job.receipt.target);
    const grant = await inTx(tx => readHostedDeploymentOperationSecretInTx(tx, job));
    if (!grant.ok) return grant;
    signal.throwIfAborted();

    const http = createHostedDeploymentHttp(target, grant.value.secretValue, globalThis.fetch);
    const operands = bindPlatformDeploymentReceipt(job.receipt.operation.operands, {
        id: job.deploymentId, revision: job.revision, actionOperationId: job.actionOperationId,
    });
    return { ok: true as const, value: await runPlatformTargetRole(job.receipt.target, job.receipt.operation.role,
        operands, { http, signal, now: Date.now }) };
}

async function runHostedApiProviderLifecycle(
    job: HostedDeploymentExecution,
    providerDeploymentId: string,
    role: 'observe' | 'cancel',
    signal: AbortSignal,
) {
    signal.throwIfAborted();
    const target = readPlatformDeploymentTarget(job.receipt.target);
    const grant = await inTx(tx => readHostedDeploymentOperationSecretInTx(tx, job));
    if (!grant.ok) return grant;
    signal.throwIfAborted();

    const http = createHostedDeploymentHttp(target, grant.value.secretValue, globalThis.fetch);
    const baseOperands = job.receipt.operation.role === 'deploy'
        ? (({ sourceIntent: _sourceIntent, sourceMethod: _sourceMethod, ...rest }) => rest)(job.receipt.operation.operands)
        : (({ priorDeployment: _priorDeployment, ...rest }) => rest)(job.receipt.operation.operands);
    const operands = {
        ...bindPlatformDeploymentReceipt(baseOperands, {
            id: job.deploymentId, revision: job.revision, actionOperationId: job.actionOperationId,
        }),
        operation: job.receipt.operation.role,
        providerDeploymentId,
    };
    return { ok: true as const, value: await runPlatformTargetRole(job.receipt.target, role,
        operands, { http, signal, now: Date.now }) };
}

/** Observe a provider-acknowledged Brokerless deployment to its terminal state using the admitted requester secret. */
export async function observeHostedApiDeployment(job: HostedDeploymentExecution, providerDeploymentId: string, signal: AbortSignal) {
    return await runHostedApiProviderLifecycle(job, providerDeploymentId, 'observe', signal);
}

/** Cancel a provider-acknowledged Brokerless deployment once, falling back to observation if the target has no cancel role. */
export async function cancelHostedApiDeployment(job: HostedDeploymentExecution, providerDeploymentId: string, signal: AbortSignal) {
    const role = await platformTargetSupportsRole(job.receipt.target, 'cancel') ? 'cancel' : 'observe';
    return await runHostedApiProviderLifecycle(job, providerDeploymentId, role, signal);
}

/** Inline target reads share the same admitted provider transport. */
export async function prepareHostedApiDeploymentTargetRead(tx: Tx, use: AdmittedDeploymentTargetCheckSecretUse,
    key: PlatformDeploymentTargetKey,
    operation: Readonly<{ kind: 'inspect'; input: unknown } | { kind: 'options'; input: DeploymentTargetHostedOptionsInputV1 }>,
    signal: AbortSignal,
) {
    const grant = await readHostedWorkerSavedSecretInTx(tx, use);
    if (!grant.ok) return grant;
    return { ok: true as const, read: prepareHostedDeploymentTargetRead(key, grant.value.secretValue, operation, signal) };
}

export type HostedApiFindPreviewInput = Readonly<{
    target: PlatformDeploymentTargetKey;
    secretValue: string;
    serverId: string;
    environmentId: string;
    expectedRevision: number;
    targetLinkId: string;
    expectedTargetLinkRevision: number;
    credentialPrincipal: DeploymentTargetFindPreviewInputV1['credentialPrincipal'];
    providerIdentity: DeploymentTargetFindPreviewInputV1['providerIdentity'];
    providerEnvironment: DeploymentTargetFindPreviewInputV1['providerEnvironment'];
    repositoryAccess?: DeploymentTargetFindPreviewInputV1['repositoryAccess'];
    preparedNative?: DeploymentTargetFindPreviewInputV1['preparedNative'];
    repository: DeploymentTargetFindPreviewInputV1['repository'];
    pullRequestNumber?: number;
    headBranch?: string;
    headSha?: string;
    pullRequests?: DeploymentTargetFindPreviewInputV1['pullRequests'];
}>;

/** Read-only hosted preview lookup without a HostedDeploymentExecution receipt. */
export async function findHostedApiPreviewDeployment(
    input: HostedApiFindPreviewInput,
    signal: AbortSignal,
    fetchProvider: typeof fetch = globalThis.fetch,
): Promise<DeploymentTargetFindPreviewResultV1> {
    signal.throwIfAborted();
    if (!(await platformTargetSupportsRole(input.target, 'findPreview'))) {
        return { v: 1, kind: 'unmatched' };
    }
    const target = readPlatformDeploymentTarget(input.target);
    const http = createHostedDeploymentHttp(target, input.secretValue, fetchProvider);
    const operands = {
        v: 1 as const,
        serverId: input.serverId,
        environmentId: input.environmentId,
        expectedRevision: input.expectedRevision,
        targetLinkId: input.targetLinkId,
        expectedTargetLinkRevision: input.expectedTargetLinkRevision,
        credentialPrincipal: input.credentialPrincipal,
        providerIdentity: input.providerIdentity,
        providerEnvironment: input.providerEnvironment,
        ...(input.repositoryAccess ? { repositoryAccess: input.repositoryAccess } : {}),
        ...(input.preparedNative ? { preparedNative: input.preparedNative } : {}),
        repository: input.repository,
        ...(input.pullRequestNumber === undefined ? {} : { pullRequestNumber: input.pullRequestNumber }),
        ...(input.headBranch === undefined ? {} : { headBranch: input.headBranch }),
        ...(input.headSha === undefined ? {} : { headSha: input.headSha }),
        ...(input.pullRequests === undefined ? {} : { pullRequests: input.pullRequests }),
    };
    const raw = await runPlatformTargetRole(input.target, 'findPreview', operands, { http, signal, now: Date.now });
    return DeploymentTargetFindPreviewResultV1Schema.parse(raw);
}
