import {
    resolveApiHotEndpointRateLimit,
    type ApiHotEndpointRateLimitId,
} from "@/app/api/utils/apiRateLimitCatalog";
import type { ApiRouteRateLimitConfig } from "@/app/api/utils/apiRateLimitPolicy";

export const VOICE_MINT_RATE_LIMIT_ID: ApiHotEndpointRateLimitId = "voice.token";

/** Configure the mint endpoint's request budget. */
export function resolveVoiceMintRouteRateLimit(env: Record<string, string | undefined>): ApiRouteRateLimitConfig {
    return resolveApiHotEndpointRateLimit(env, VOICE_MINT_RATE_LIMIT_ID);
}
