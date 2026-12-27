import { readServerConfig, readServerConfigRaw } from "@happier-dev/protocol/serverConfig/serverConfigCodec";
import { SERVER_RUNTIME_SERVER_CONFIG } from "@happier-dev/protocol/serverConfig/entries/serverRuntimeEntries";

type EnvLike = Record<string, string | undefined>;

const { HAPPIER_PRESENCE_STREAM_MAXLEN, HAPPIER_PRESENCE_WORKER_READ_COUNT } = SERVER_RUNTIME_SERVER_CONFIG;
export const DEFAULT_PRESENCE_STREAM_MAX_LEN = HAPPIER_PRESENCE_STREAM_MAXLEN.default;
export const DEFAULT_PRESENCE_REDIS_WORKER_READ_COUNT = HAPPIER_PRESENCE_WORKER_READ_COUNT.default;

function parsePresenceStreamMaxLen(raw: string | undefined): number | null {
    if (raw === undefined) {
        return DEFAULT_PRESENCE_STREAM_MAX_LEN;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) {
        return DEFAULT_PRESENCE_STREAM_MAX_LEN;
    }
    if (parsed === 0) {
        return null;
    }
    return Math.floor(parsed);
}

export function readPresenceStreamConfigFromEnv(env: EnvLike): Readonly<{
    streamMaxLen: number | null;
}> {
    return {
        streamMaxLen: parsePresenceStreamMaxLen(
            readServerConfigRaw(env, HAPPIER_PRESENCE_STREAM_MAXLEN)?.raw,
        ),
    };
}

type PresenceRedisWorkerConfig = Readonly<{
    readCount: number;
}>;

export function readPresenceRedisWorkerConfigFromEnv(
    env: EnvLike,
    overrides: Partial<PresenceRedisWorkerConfig> = {},
): PresenceRedisWorkerConfig {
    return {
        readCount: overrides.readCount ?? readServerConfig(env, HAPPIER_PRESENCE_WORKER_READ_COUNT),
    };
}
