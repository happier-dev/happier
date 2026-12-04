import {
    readHostedWorkerSavedSecretInTx,
    type HostedWorkerSavedSecretError,
    type HostedWorkerSavedSecretValue,
    type HostedWorkerSecretPurpose,
    type HostedWorkerSecretService,
    type HostedWorkerSecretUsageContext,
} from "@/app/account/savedSecrets/savedSecretResourceService";
import { inReadSnapshot } from "@/storage/inTx";
import { log } from "@/utils/logging/log";

/**
 * Narrow-privilege server worker classes. Each class may only acquire Saved Secrets
 * for its own strictly partitioned purposes so a compromised connection worker can
 * never touch cloud-provider credentials and a runtime controller can never read
 * channel/conversation secrets.
 */
export type HostedWorkerClass = "runtime_controller" | "connection_worker";

export type RuntimeControllerSecretPurpose = "cloud_machine_wake" | "hosted_home_provision";
export type ConnectionWorkerSecretPurpose = "webhook_ingress" | "channel_status_notice";

const WORKER_CLASS_ALLOWED_PURPOSES: Readonly<Record<HostedWorkerClass, ReadonlySet<HostedWorkerSecretPurpose>>> = {
    runtime_controller: new Set<HostedWorkerSecretPurpose>([
        "cloud_machine_wake",
        "hosted_home_provision",
    ]),
    connection_worker: new Set<HostedWorkerSecretPurpose>([
        "webhook_ingress",
        "channel_status_notice",
    ]),
};

export function isPurposeAllowedForWorkerClass(
    workerClass: HostedWorkerClass,
    purpose: HostedWorkerSecretPurpose,
): boolean {
    return WORKER_CLASS_ALLOWED_PURPOSES[workerClass].has(purpose);
}

export type HostedWorkerExecutionError =
    | "worker_class_purpose_forbidden"
    | HostedWorkerSavedSecretError;

export type HostedWorkerExecutionResult<T> =
    | Readonly<{ ok: true; value: T }>
    | Readonly<{ ok: false; error: HostedWorkerExecutionError }>;

export interface HostedWorkerJobExecutionInput<
    TResult,
    TPurpose extends HostedWorkerSecretPurpose = HostedWorkerSecretPurpose,
> extends Omit<HostedWorkerSecretUsageContext, "purpose"> {
    readonly workerClass: HostedWorkerClass;
    readonly service: HostedWorkerSecretService;
    readonly purpose: TPurpose;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
    readonly run: (context: Readonly<{
        secret: HostedWorkerSavedSecretValue;
        jobId: string;
        idempotencyKey: string;
        signal?: AbortSignal;
    }>) => Promise<TResult>;
}

function emitHostedWorkerExecutionAudit(params: Readonly<{
    workerClass: HostedWorkerClass;
    service: HostedWorkerSecretService;
    purpose: HostedWorkerSecretPurpose;
    jobId: string;
    idempotencyKey: string;
    requesterAccountId: string;
    resourceId: string;
    outcome: "completed" | "failed" | HostedWorkerExecutionError;
    durationMs: number;
}>): void {
    // Plaintext secret values and user conversation payloads are NEVER logged.
    log(
        {
            module: "hosted-worker-execution",
            workerClass: params.workerClass,
            service: params.service,
            purpose: params.purpose,
            jobId: params.jobId,
            idempotencyKey: params.idempotencyKey,
            requesterAccountId: params.requesterAccountId,
            resourceId: params.resourceId,
            outcome: params.outcome,
            durationMs: params.durationMs,
        },
        "hosted_worker_job_execution",
    );
}

/**
 * Stateless, job-scoped credentialed execution primitive shared across narrow-privilege
 * server worker classes. Enforces worker-class secret-purpose isolation fail-closed,
 * reads secrets exclusively through Lane 4's canonical `readHostedWorkerSavedSecretInTx`,
 * and never caches or logs secret plaintext.
 */
export async function executeHostedWorkerJobWithSecret<
    TResult,
    TPurpose extends HostedWorkerSecretPurpose = HostedWorkerSecretPurpose,
>(
    input: HostedWorkerJobExecutionInput<TResult, TPurpose>,
): Promise<HostedWorkerExecutionResult<TResult>> {
    const startedAtMs = Date.now();
    const idempotencyKey = input.idempotencyKey.trim();
    if (!idempotencyKey) {
        emitHostedWorkerExecutionAudit({
            workerClass: input.workerClass,
            service: input.service,
            purpose: input.purpose,
            jobId: input.jobId,
            idempotencyKey: "",
            requesterAccountId: input.requesterAccountId,
            resourceId: input.resourceId,
            outcome: "invalid_usage_context",
            durationMs: Math.max(0, Date.now() - startedAtMs),
        });
        return { ok: false, error: "invalid_usage_context" };
    }

    if (!isPurposeAllowedForWorkerClass(input.workerClass, input.purpose)) {
        emitHostedWorkerExecutionAudit({
            workerClass: input.workerClass,
            service: input.service,
            purpose: input.purpose,
            jobId: input.jobId,
            idempotencyKey,
            requesterAccountId: input.requesterAccountId,
            resourceId: input.resourceId,
            outcome: "worker_class_purpose_forbidden",
            durationMs: Math.max(0, Date.now() - startedAtMs),
        });
        return { ok: false, error: "worker_class_purpose_forbidden" };
    }

    const secretRead = await inReadSnapshot((tx) =>
        readHostedWorkerSavedSecretInTx(tx, {
            requesterAccountId: input.requesterAccountId,
            resourceId: input.resourceId,
            expectedRevision: input.expectedRevision,
            service: input.service,
            purpose: input.purpose,
            jobId: input.jobId,
            bindingId: input.bindingId,
            authorizedBinding: input.authorizedBinding,
            ...(input.authentication ? { authentication: input.authentication } : {}),
        }),
    );

    if (!secretRead.ok) {
        emitHostedWorkerExecutionAudit({
            workerClass: input.workerClass,
            service: input.service,
            purpose: input.purpose,
            jobId: input.jobId,
            idempotencyKey,
            requesterAccountId: input.requesterAccountId,
            resourceId: input.resourceId,
            outcome: secretRead.error,
            durationMs: Math.max(0, Date.now() - startedAtMs),
        });
        return { ok: false, error: secretRead.error };
    }

    try {
        const value = await input.run({
            secret: secretRead.value,
            jobId: input.jobId,
            idempotencyKey,
            ...(input.signal ? { signal: input.signal } : {}),
        });
        emitHostedWorkerExecutionAudit({
            workerClass: input.workerClass,
            service: input.service,
            purpose: input.purpose,
            jobId: input.jobId,
            idempotencyKey,
            requesterAccountId: input.requesterAccountId,
            resourceId: input.resourceId,
            outcome: "completed",
            durationMs: Math.max(0, Date.now() - startedAtMs),
        });
        return { ok: true, value };
    } catch (error) {
        emitHostedWorkerExecutionAudit({
            workerClass: input.workerClass,
            service: input.service,
            purpose: input.purpose,
            jobId: input.jobId,
            idempotencyKey,
            requesterAccountId: input.requesterAccountId,
            resourceId: input.resourceId,
            outcome: "failed",
            durationMs: Math.max(0, Date.now() - startedAtMs),
        });
        throw error;
    }
}

export interface NarrowHostedWorker<TPurpose extends HostedWorkerSecretPurpose> {
    readonly workerClass: HostedWorkerClass;
    runWithSecret<TResult>(
        input: Omit<HostedWorkerJobExecutionInput<TResult, TPurpose>, "workerClass">,
    ): Promise<HostedWorkerExecutionResult<TResult>>;
}

/**
 * Runtime controller worker: create, wake, stop, and delete managed machines/sandboxes.
 * Compile-time and runtime isolated from channel/webhook/voice secrets.
 */
export function createRuntimeControllerWorker(): NarrowHostedWorker<RuntimeControllerSecretPurpose> {
    return {
        workerClass: "runtime_controller",
        runWithSecret(input) {
            return executeHostedWorkerJobWithSecret({
                ...input,
                workerClass: "runtime_controller",
            });
        },
    };
}

/**
 * Connection worker: Slack, Telegram, email, and webhook ingress/delivery.
 * Compile-time and runtime isolated from cloud-provider master credentials.
 */
export function createConnectionWorker(): NarrowHostedWorker<ConnectionWorkerSecretPurpose> {
    return {
        workerClass: "connection_worker",
        runWithSecret(input) {
            return executeHostedWorkerJobWithSecret({
                ...input,
                workerClass: "connection_worker",
            });
        },
    };
}

/** monitor_worker probes public targets and consumes heartbeat observations without Saved Secrets. */
export async function runHostedMonitorProbe(...args: Parameters<typeof import('./homeMonitorProbe').probeHomeMonitor>) {
    const { probeHomeMonitor } = await import('./homeMonitorProbe');
    return probeHomeMonitor(...args);
}
