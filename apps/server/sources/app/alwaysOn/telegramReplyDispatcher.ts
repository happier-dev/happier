import { createConnectionWorker, type HostedWorkerExecutionError } from "@/app/workers/hostedWorkerExecution";

import type { TelegramSecretBindingRef } from "./telegramWebhookIngress";

export interface TelegramReplyDispatchRequest {
    readonly requesterAccountId: string;
    readonly handoffId: string;
    readonly bindingId: string;
    readonly botTokenSecretRef: TelegramSecretBindingRef;
    readonly chatId: string;
    readonly replyToMessageId?: string;
    readonly messageThreadId?: string;
    readonly text: string;
    readonly signal?: AbortSignal;
}

export type TelegramReplyDispatchResult =
    | Readonly<{ kind: "delivered"; providerMessageId: string }>
    | Readonly<{ kind: "unavailable"; code: "rate_limited" | "provider_unavailable" | "transport_error"; retryAfterMs?: number }>
    | Readonly<{ kind: "blocked"; code: "invalid_request" | "provider_rejected" | HostedWorkerExecutionError }>;

type FetchLike = (url: string | URL, init?: RequestInit) => Promise<Response>;

function parsePositiveIntId(value: string | undefined): number | undefined {
    if (!value) return undefined;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Stateless, job-scoped Telegram reply handoff dispatcher.
 * Uses `createConnectionWorker` (`purpose: "channel_status_notice"`) backed by
 * Lane 4's `readHostedWorkerSavedSecretInTx` so cloud-provider secrets remain
 * inaccessible and bot tokens are never cached, persisted, or logged.
 */
export function createTelegramReplyHandoffDispatcher(params?: Readonly<{
    fetchImpl?: FetchLike;
    apiBaseUrl?: string;
}>): (request: TelegramReplyDispatchRequest) => Promise<TelegramReplyDispatchResult> {
    const fetchImpl: FetchLike = params?.fetchImpl ?? ((url, init) => fetch(url, init));
    const apiBaseUrl = (params?.apiBaseUrl ?? "https://api.telegram.org").replace(/\/+$/u, "");
    const connectionWorker = createConnectionWorker();

    return async (request: TelegramReplyDispatchRequest): Promise<TelegramReplyDispatchResult> => {
        if (!request.chatId.trim() || !request.text.trim()) {
            return { kind: "blocked", code: "invalid_request" };
        }

        const execution = await connectionWorker.runWithSecret({
            service: "always_on",
            purpose: "channel_status_notice",
            jobId: request.handoffId,
            idempotencyKey: `telegram:reply:${request.handoffId}`,
            requesterAccountId: request.requesterAccountId,
            resourceId: request.botTokenSecretRef.resourceId,
            expectedRevision: request.botTokenSecretRef.expectedRevision,
            bindingId: request.bindingId,
            authorizedBinding: {
                bindingId: request.bindingId,
                resourceId: request.botTokenSecretRef.resourceId,
                resourceRevision: request.botTokenSecretRef.expectedRevision,
            },
            ...(request.signal ? { signal: request.signal } : {}),
            run: async ({ secret, signal }): Promise<TelegramReplyDispatchResult> => {
                const replyToMessageId = parsePositiveIntId(request.replyToMessageId);
                const messageThreadId = parsePositiveIntId(request.messageThreadId);
                const body = {
                    chat_id: request.chatId,
                    // Match `packages/plugins/channel-telegram/src/telegramDelivery.ts`:
                    // prevent accidental @mention entity expansion server-side.
                    text: request.text.replaceAll("@", "＠"),
                    ...(replyToMessageId !== undefined ? { reply_to_message_id: replyToMessageId } : {}),
                    ...(messageThreadId !== undefined ? { message_thread_id: messageThreadId } : {}),
                };

                let response: Response;
                try {
                    response = await fetchImpl(`${apiBaseUrl}/bot${secret.secretValue}/sendMessage`, {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify(body),
                        ...(signal ? { signal } : {}),
                    });
                } catch {
                    return { kind: "unavailable", code: "transport_error" };
                }

                if (response.status === 429) {
                    const retryAfterHeader = response.headers.get("retry-after");
                    const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
                    return {
                        kind: "unavailable",
                        code: "rate_limited",
                        ...(Number.isFinite(retryAfterSec) && retryAfterSec > 0
                            ? { retryAfterMs: Math.ceil(retryAfterSec * 1000) }
                            : {}),
                    };
                }
                if (response.status >= 500) {
                    return { kind: "unavailable", code: "provider_unavailable" };
                }
                if (!response.ok) {
                    return { kind: "blocked", code: "provider_rejected" };
                }

                let json: unknown;
                try {
                    json = await response.json();
                } catch {
                    return { kind: "unavailable", code: "provider_unavailable" };
                }

                const messageId = typeof json === "object" && json !== null
                    && (json as { ok?: unknown }).ok === true
                    && typeof (json as { result?: { message_id?: unknown } }).result?.message_id === "number"
                    ? String((json as { result: { message_id: number } }).result.message_id)
                    : null;

                if (!messageId) {
                    return { kind: "blocked", code: "provider_rejected" };
                }
                return { kind: "delivered", providerMessageId: messageId };
            },
        });

        if (!execution.ok) {
            return { kind: "blocked", code: execution.error };
        }
        return execution.value;
    };
}
