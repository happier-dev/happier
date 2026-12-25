type SessionHandoffRuntimeConfigEnv = Readonly<Record<string, string | undefined>>;

export type SessionHandoffRuntimeConfig = Readonly<{
    machineRpcPollTimeoutMs: number;
}>;

const DEFAULT_SESSION_HANDOFF_MACHINE_RPC_POLL_TIMEOUT_MS = 120_000;

const MIN_SESSION_HANDOFF_MACHINE_RPC_POLL_TIMEOUT_MS = 1_000;
const MAX_SESSION_HANDOFF_MACHINE_RPC_POLL_TIMEOUT_MS = 600_000;

function readClampedPositiveIntEnv(
    env: SessionHandoffRuntimeConfigEnv,
    name: string,
    fallback: number,
    min: number,
    max: number,
): number {
    const raw = String(env[name] ?? '').trim();
    if (!raw) return fallback;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(min, Math.min(max, parsed));
}

export function resolveSessionHandoffRuntimeConfig(
    env: SessionHandoffRuntimeConfigEnv = process.env,
): SessionHandoffRuntimeConfig {
    return {
        machineRpcPollTimeoutMs: readClampedPositiveIntEnv(
            env,
            'EXPO_PUBLIC_HAPPIER_SESSION_HANDOFF_MACHINE_RPC_POLL_TIMEOUT_MS',
            DEFAULT_SESSION_HANDOFF_MACHINE_RPC_POLL_TIMEOUT_MS,
            MIN_SESSION_HANDOFF_MACHINE_RPC_POLL_TIMEOUT_MS,
            MAX_SESSION_HANDOFF_MACHINE_RPC_POLL_TIMEOUT_MS,
        ),
    };
}
