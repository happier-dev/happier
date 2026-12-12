import {
    resolveApiHotEndpointRateLimit,
    type ApiHotEndpointRateLimitId,
} from "@/app/api/utils/apiRateLimitCatalog";
import type { ApiRouteRateLimitConfig } from "@/app/api/utils/apiRateLimitPolicy";

export const VOICE_MINT_RATE_LIMIT_ID: ApiHotEndpointRateLimitId = "voice.token";

type VoiceMintRouteRateLimit =
    | false
    | (Exclude<ApiRouteRateLimitConfig, false> &
          Readonly<{
              errorResponseBuilder: () => { statusCode: number; allowed: false; reason: string };
          }>);

/** Configure the mint endpoint's request limit and its typed 429 response. */
export function resolveVoiceMintRouteRateLimit(env: Record<string, string | undefined>): VoiceMintRouteRateLimit {
    const base = resolveApiHotEndpointRateLimit(env, VOICE_MINT_RATE_LIMIT_ID);
    if (base === false) return false;
    return {
        ...base,
        // `statusCode` drives the HTTP status; the route's 429 response schema
        // serializes only `{ allowed, reason }`, dropping `statusCode` from the body.
        errorResponseBuilder: () => ({ statusCode: 429, allowed: false, reason: "too_many_sessions" }),
    };
}
