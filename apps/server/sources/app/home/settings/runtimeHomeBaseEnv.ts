import type { ServerConfigEnv } from '@happier-dev/protocol/serverConfig/serverConfigCodec';

// Apart from startupHomeEnv.ts, which needs the whole settings catalog: every database client reads this.
let currentRuntimeHomeBaseEnv: ServerConfigEnv | null = null;

/**
 * Frozen snapshot of the post-startup deployment environment captured once by
 * `startServer()` after startup composition finishes, or `null` outside a
 * running server (tests that mutate `process.env` keep live reads).
 */
export function readRuntimeHomeBaseEnv(): ServerConfigEnv | null {
    return currentRuntimeHomeBaseEnv;
}

/** Captures an immutable post-startup snapshot of `env` for hot-path request overlays. */
export function freezeRuntimeHomeBaseEnv(env: ServerConfigEnv): ServerConfigEnv {
    const frozen = Object.freeze({ ...env });
    currentRuntimeHomeBaseEnv = frozen;
    return frozen;
}

/** Releases the frozen runtime base snapshot on server shutdown or test teardown. */
export function clearRuntimeHomeBaseEnv(): void {
    currentRuntimeHomeBaseEnv = null;
}
