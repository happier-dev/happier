import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { resolveSessionHandoffRuntimeConfig } from './sessionHandoffRuntimeConfig';

const ENV_KEYS = [
    'EXPO_PUBLIC_HAPPIER_SESSION_HANDOFF_MACHINE_RPC_POLL_TIMEOUT_MS',
] as const;

describe('resolveSessionHandoffRuntimeConfig', () => {
    const envBackup = new Map<string, string | undefined>();

    beforeEach(() => {
        envBackup.clear();
        for (const key of ENV_KEYS) {
            envBackup.set(key, process.env[key]);
            delete process.env[key];
        }
    });

    afterEach(() => {
        for (const key of ENV_KEYS) {
            const previous = envBackup.get(key);
            if (previous === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = previous;
            }
        }
    });

    it('returns the default runtime config when env vars are unset', () => {
        expect(resolveSessionHandoffRuntimeConfig()).toEqual({
            machineRpcPollTimeoutMs: 120_000,
        });
    });

    it('clamps configured runtime values to their allowed ranges', () => {
        process.env.EXPO_PUBLIC_HAPPIER_SESSION_HANDOFF_MACHINE_RPC_POLL_TIMEOUT_MS = '500';

        expect(resolveSessionHandoffRuntimeConfig()).toEqual({
            machineRpcPollTimeoutMs: 1_000,
        });
    });
});
