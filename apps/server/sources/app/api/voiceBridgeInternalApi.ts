import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { createApiServer } from "./apiServer";
import type { Fastify } from "./types";
import { enableSchemaValidation } from "./utils/enableSchemaValidation";
import { enableErrorHandlers } from "./utils/enableErrorHandlers";
import { registerVoiceBridgeLeaseRoutes } from "./routes/voice/registerVoiceBridgeLeaseRoutes";
import { log } from "@/utils/logging/log";

/** Callback ingress has its own explicit bind and is never registered on public HTTP/Iroh. */
export async function startVoiceBridgeInternalApi(env: NodeJS.ProcessEnv = process.env, onLeaseCommitted?: (deadlineMs: number) => void) {
    const rawPort = env.VOICE_BRIDGE_INTERNAL_PORT?.trim();
    if (!rawPort) return null;
    const port = Number(rawPort);
    if (!Number.isInteger(port) || port < 0 || port > 65_535) {
        throw new Error("VOICE_BRIDGE_INTERNAL_PORT must be a valid TCP port");
    }
    const secret = env.VOICE_BRIDGE_INTERNAL_SECRET?.trim();
    if (!secret) {
        log({ module: "voice", level: "warn" }, "Voice bridge internal listener requires a callback secret");
        return null;
    }
    const app = createApiServer();
    enableSchemaValidation(app);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as Fastify;
    enableErrorHandlers(typed);
    registerVoiceBridgeLeaseRoutes(typed, onLeaseCommitted, secret);
    try {
        await app.listen({ port, host: env.VOICE_BRIDGE_INTERNAL_HOST?.trim() || "127.0.0.1" });
        return app;
    } catch (error) {
        await app.close().catch(() => {
            log({ module: "voice", level: "warn" }, "Voice internal listener cleanup failed after startup failure");
        });
        throw error;
    }
}
