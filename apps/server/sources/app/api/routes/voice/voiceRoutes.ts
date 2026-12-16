import type { ServerRoleVoiceMint } from "@/app/workers/serverRoleWork";
import { registerVoiceBalanceRoute } from "./registerVoiceBalanceRoute";
import { type Fastify } from "../../types";
import { registerVoiceMintRoute } from "./registerVoiceMintRoute";
import { registerVoiceSessionCompleteRoute } from "./registerVoiceSessionCompleteRoute";
import { registerVoiceSessionStartRoute } from "./registerVoiceSessionStartRoute";
import { registerVoiceSessionReleaseRoute } from "./registerVoiceSessionReleaseRoute";

export function voiceRoutes(app: Fastify, voiceBridgeCallbacksReady: ServerRoleVoiceMint["voiceBridgeCallbacksReady"], onLeaseCommitted?: (deadlineMs: number) => void): void {
    registerVoiceMintRoute(app, voiceBridgeCallbacksReady, onLeaseCommitted);
    registerVoiceBalanceRoute(app);
    registerVoiceSessionStartRoute(app);
    registerVoiceSessionCompleteRoute(app);
    registerVoiceSessionReleaseRoute(app);
}
