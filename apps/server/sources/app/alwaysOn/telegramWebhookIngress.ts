import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";

import { admitAutomationRunTx, type AutomationRunAdmissionIneligibleReason } from "@/app/automations/automationRunAdmissionService";
import { createConnectionWorker, type HostedWorkerExecutionError } from "@/app/workers/hostedWorkerExecution";
import { inTx } from "@/storage/inTx";

const TELEGRAM_SECRET_TOKEN_HEADER = "x-telegram-bot-api-secret-token";

const TelegramWebhookUpdateSchema = z.object({
    update_id: z.number().int().nonnegative(),
    message: z.object({
        message_id: z.number().int().positive(),
        date: z.number().int().nonnegative(),
        chat: z.object({
            id: z.union([z.number().int(), z.string().min(1)]),
            type: z.string().min(1),
        }),
        message_thread_id: z.number().int().positive().optional(),
        text: z.string().optional(),
    }).optional(),
});

export interface TelegramSecretBindingRef {
    readonly resourceId: string;
    readonly expectedRevision: number;
}

export interface AdmitTelegramWebhookUpdateInput {
    readonly requesterAccountId: string;
    readonly automationId: string;
    readonly bindingId: string;
    readonly webhookSecretRef: TelegramSecretBindingRef;
    readonly botTokenSecretRef: TelegramSecretBindingRef;
    readonly headers: Readonly<Record<string, unknown>>;
    readonly payload: unknown;
    readonly now?: Date;
}

export type AdmitTelegramWebhookUpdateResult =
    | Readonly<{ kind: "accepted"; runId: string; duplicate: boolean }>
    | Readonly<{ kind: "ignored"; reason: "no_message" }>
    | Readonly<{
        kind: "rejected";
        statusCode: 400 | 401 | 403 | 409;
        code: "invalid_payload" | "unauthorized" | HostedWorkerExecutionError | AutomationRunAdmissionIneligibleReason;
    }>;

function readHeaderValue(headers: Readonly<Record<string, unknown>>, name: string): string | null {
    const direct = headers[name] ?? headers[name.toLowerCase()];
    return typeof direct === "string" ? direct : null;
}

/** Fixed-size SHA-256 + timingSafeEqual verification, matching `verifiers/catalog.ts`. */
function verifyTelegramSecretTokenConstantTime(expectedSecret: string, suppliedHeader: string | null): boolean {
    const expected = createHash("sha256").update(expectedSecret, "utf8").digest();
    const validSupplied = typeof suppliedHeader === "string"
        && suppliedHeader.length > 0
        && !/[\r\n\0]/u.test(suppliedHeader);
    const supplied = createHash("sha256").update(validSupplied ? suppliedHeader : "", "utf8").digest();
    return timingSafeEqual(expected, supplied) && validSupplied && expectedSecret.length > 0;
}

/**
 * Signed shared Telegram webhook ingress for Always-On Automations:
 * 1. Reads the webhook secret exclusively via the narrow `connection_worker`
 *    (`purpose: "webhook_ingress"`) backed by Lane 4's `readHostedWorkerSavedSecretInTx`.
 * 2. Verifies `x-telegram-bot-api-secret-token` in constant time.
 * 3. Validates the Telegram update payload with Zod.
 * 4. Admits the AutomationRun via canonical `admitAutomationRunTx` using a deterministic
 *    `telegram:${bindingId}:update:${update_id}` idempotency key (so retries rejoin the exact
 *    same run and never spawn duplicate sandboxes, and preset-targeted automations
 *    automatically publish Lane 2's U6 `publishManagedPresetAcquisitionWakeInTx`).
 */
export async function admitTelegramWebhookUpdate(
    input: AdmitTelegramWebhookUpdateInput,
): Promise<AdmitTelegramWebhookUpdateResult> {
    const parsedPayload = TelegramWebhookUpdateSchema.safeParse(input.payload);
    if (!parsedPayload.success) {
        return { kind: "rejected", statusCode: 400, code: "invalid_payload" };
    }
    const update = parsedPayload.data;
    const idempotencyKey = `telegram:${input.bindingId}:update:${update.update_id}`;

    const connectionWorker = createConnectionWorker();
    const signatureCheck = await connectionWorker.runWithSecret({
        service: "always_on",
        purpose: "webhook_ingress",
        jobId: idempotencyKey,
        idempotencyKey,
        requesterAccountId: input.requesterAccountId,
        resourceId: input.webhookSecretRef.resourceId,
        expectedRevision: input.webhookSecretRef.expectedRevision,
        bindingId: input.bindingId,
        authorizedBinding: {
            bindingId: input.bindingId,
            resourceId: input.webhookSecretRef.resourceId,
            resourceRevision: input.webhookSecretRef.expectedRevision,
        },
        run: async ({ secret }) =>
            verifyTelegramSecretTokenConstantTime(
                secret.secretValue,
                readHeaderValue(input.headers, TELEGRAM_SECRET_TOKEN_HEADER),
            ),
    });

    if (!signatureCheck.ok) {
        return { kind: "rejected", statusCode: 403, code: signatureCheck.error };
    }
    if (!signatureCheck.value) {
        return { kind: "rejected", statusCode: 401, code: "unauthorized" };
    }
    if (!update.message) {
        return { kind: "ignored", reason: "no_message" };
    }

    const now = input.now ?? new Date();
    const admission = await inTx((tx) =>
        admitAutomationRunTx({
            tx,
            accountId: input.requesterAccountId,
            automationId: input.automationId,
            cause: { kind: "manual", invokedAt: now.getTime() },
            manualIdempotencyKey: idempotencyKey,
            triggerEvidenceEnvelope: null,
            now,
            recipeFeaturePolicy: { workflowsEnabled: true },
        }),
    );

    if (admission.kind === "admitted") {
        return { kind: "accepted", runId: admission.run.id, duplicate: false };
    }
    if (admission.kind === "rejoined") {
        return { kind: "accepted", runId: admission.run.id, duplicate: true };
    }
    return { kind: "rejected", statusCode: 409, code: admission.reason };
}
