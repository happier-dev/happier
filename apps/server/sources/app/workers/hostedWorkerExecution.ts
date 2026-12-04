import { hostedApiDeploymentTargets } from './hostedApiDeploymentTargets';
import type { HostedDeploymentExecution } from '@/app/deployments/deploymentService';
import {
    readHostedWorkerSavedSecretInTx,
    readLegacyConnectionWorkerSavedSecretInTx,
    type HostedWorkerSavedSecretError,
    type HostedWorkerSavedSecretValue,
    type HostedWorkerSecretUsageContext,
    readTelegramStatusNoticeSetupSecretInTx,
    type HostedWorkerSavedSecretResult,
} from "@/app/account/savedSecrets/savedSecretResourceService";
import {
    mintPluginWebhookSecretUseInTx,
    type AdmittedSecretUse,
} from "@/app/account/savedSecrets/admittedSecretUse";
import { PluginError } from "@happier-dev/cli-common/plugins/errors";
import { createFetchPluginHttpRuntime, type HttpService } from "@happier-dev/cli-common/plugins/http";
import type { TelegramHostedStatusNotice } from "@happier-dev/plugins-channel-telegram/hosted";
import type { PluginWebhookTelegramStatusNoticeBindingV1 } from "@happier-dev/protocol/plugins/webhooks/endpointV1";
import { inReadSnapshot, type Tx } from "@/storage/inTx";

type ConnectionWorkerSecretPurpose = "webhook_ingress" | "channel_status_notice";
export type HostedWorkerExecutionError = HostedWorkerSavedSecretError | "worker_class_purpose_forbidden";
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

/** Compatibility for the existing Telegram ingress and reply owners. */
export function createConnectionWorker() {
    return {
        async runWithSecret<T>(input: HostedWorkerSecretUsageContext & Readonly<{
            service: "always_on";
            purpose: ConnectionWorkerSecretPurpose;
            idempotencyKey: string;
            signal?: AbortSignal;
            run: (context: Readonly<{
                secret: HostedWorkerSavedSecretValue;
                jobId: string;
                idempotencyKey: string;
                signal?: AbortSignal;
            }>) => Promise<T>;
        }>): Promise<{ ok: true; value: T } | { ok: false; error: HostedWorkerExecutionError }> {
            if (input.service !== "always_on" || (input.purpose !== "webhook_ingress" && input.purpose !== "channel_status_notice")) {
                return { ok: false, error: "worker_class_purpose_forbidden" };
            }
            const idempotencyKey = input.idempotencyKey.trim();
            if (!idempotencyKey) return { ok: false, error: "invalid_usage_context" };
            const secret = await inReadSnapshot(tx => readLegacyConnectionWorkerSavedSecretInTx(tx, input));
            if (!secret.ok) return secret;
            return { ok: true, value: await input.run({ secret: secret.value, jobId: input.jobId, idempotencyKey, signal: input.signal }) };
        },
    };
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
    return await inReadSnapshot(async (tx) => {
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
    const grant = await inReadSnapshot(tx => readTelegramStatusNoticeSetupSecretInTx(tx, {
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

/** deployment_worker executes an admitted Git API operation from the deployment environment owner. */
export async function runHostedApiDeployment(job: HostedDeploymentExecution, signal: AbortSignal,
    fetchProvider: typeof fetch = globalThis.fetch,
) {
    signal.throwIfAborted();
    const target = hostedApiDeploymentTargets[job.receipt.target];
    const run = await target.load();
    signal.throwIfAborted();
    const grant = await inReadSnapshot(tx => readHostedWorkerSavedSecretInTx(tx, job));
    if (!grant.ok) return grant;
    signal.throwIfAborted();

    const transport = createFetchPluginHttpRuntime(fetchProvider);
    const http: Pick<HttpService, 'request'> = {
        async request({ credentialBinding, ...request }, options) {
            if (credentialBinding?.kind !== 'connectedAccountPurpose' || credentialBinding.purpose !== target.purpose
                || credentialBinding.origin !== target.origin || credentialBinding.method !== request.method
                || credentialBinding.headerNames.length !== 1 || credentialBinding.headerNames[0] !== 'authorization'
                || new URL(request.url).origin !== target.origin || request.redirect !== 'error') {
                throw new PluginError({ code: 'deployment_access_denied', retryable: false });
            }
            const headers = { ...request.headers, authorization: `Bearer ${grant.value.secretValue}` };
            return await transport.request({ ...request, headers }, options);
        },
    };
    return { ok: true as const, value: await run(job.receipt.operation.role, {
        ...job.receipt.operation.operands, deploymentId: job.deploymentId, expectedDeploymentRevision: job.revision,
    }, { http, signal, now: Date.now }) };
}
