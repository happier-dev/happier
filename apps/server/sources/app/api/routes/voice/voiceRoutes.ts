import type { ServerRoleVoiceMint } from "@/app/workers/serverRoleWork";
import { registerVoiceBalanceRoute } from "./registerVoiceBalanceRoute";
import { type Fastify } from "../../types";
import { registerVoiceMintRoute } from "./registerVoiceMintRoute";
import { registerVoiceSessionCompleteRoute } from "./registerVoiceSessionCompleteRoute";
import { registerVoiceSessionStartRoute } from "./registerVoiceSessionStartRoute";
import { registerVoiceSessionReleaseRoute } from "./registerVoiceSessionReleaseRoute";
import { resolveVoiceMintRouteRateLimit } from "./voiceMintRateLimit";

export function voiceRoutes(app: Fastify, voiceBridgeCallbacksReady: ServerRoleVoiceMint["voiceBridgeCallbacksReady"], onLeaseCommitted?: () => void): void {
    // `@fastify/rate-limit` decorates the app during plugin boot. Register the
    // routes after that decoration exists, then create exactly one handler for
    // both aliases so they share the plugin's one child store.
    app.after((error) => {
        if (error) throw error;

        const mintRateLimitConfig = resolveVoiceMintRouteRateLimit(process.env);
        const mintRateLimit = mintRateLimitConfig === false ? undefined : app.rateLimit(mintRateLimitConfig);
        registerVoiceMintRoute(app, "/v1/voice/token", mintRateLimit, voiceBridgeCallbacksReady, onLeaseCommitted);
        registerVoiceMintRoute(app, "/v1/voice/lease/mint", mintRateLimit, voiceBridgeCallbacksReady, onLeaseCommitted);
        registerVoiceBalanceRoute(app);
        registerVoiceSessionStartRoute(app);
        registerVoiceSessionCompleteRoute(app);
        registerVoiceSessionReleaseRoute(app);
    });
}
