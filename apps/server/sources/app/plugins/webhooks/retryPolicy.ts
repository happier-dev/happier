import { resolveEqualJitterRetryDelayMs } from "@/app/workers/retryBackoff";

const BASE_RETRY_CAP_MS_V1 = 5_000;
const MAX_RETRY_CAP_MS_V1 = 3 * 60 * 60 * 1_000;

/** Versioned equal-jitter policy; later attempt windows never start below an earlier window's cap. */
export function resolvePluginWebhookRetryDelayMsV1(params: Readonly<{
    attempt: number;
    random?: () => number;
}>): number {
    if (!Number.isSafeInteger(params.attempt) || params.attempt < 1 || params.attempt > 12) {
        throw new TypeError("Plugin webhook retry attempt must be an integer from 1 through 12");
    }
    return resolveEqualJitterRetryDelayMs({
        attempt: params.attempt,
        baseCapMs: BASE_RETRY_CAP_MS_V1,
        maxCapMs: MAX_RETRY_CAP_MS_V1,
        random: params.random,
    });
}
