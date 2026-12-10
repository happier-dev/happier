import { describe, expect, it } from 'vitest';
import { museConnectedAccountRuntime } from './museAccountRuntime.js';

describe('W72 museAccountRuntime refresh credential migration concurrency cost contract', () => {
    it('reads rewritten and target keys concurrently during refresh migration', async () => {
        const store = new Map<string, string>([
            ['credentialMode', 'native'],
            ['accessToken', 'tok-1'],
            ['apiKey', 'key-1'],
            ['nativeMechanism', '"oauth"'],
            ['expiresAtMs', String(Date.now() + 3_600_000)],
        ]);
        const staged = new Map<string, string>();
        let seenInitialRead = false;
        let inFlightReads = 0;
        let maxInFlightReads = 0;

        const credentials = {
            get: async (key: string) => {
                // readMuseUsableCredentials reads credentialMode, inferenceKey (-> apiKey), expiresAtMs first.
                // Once refresh() starts migrating MUSE_REWRITTEN_KEYS, accessToken is read.
                if (key === 'accessToken') seenInitialRead = true;
                if (seenInitialRead) {
                    inFlightReads += 1;
                    maxInFlightReads = Math.max(maxInFlightReads, inFlightReads);
                    await new Promise((resolve) => setTimeout(resolve, 12));
                    inFlightReads -= 1;
                }
                return store.get(key) ?? null;
            },
            set: async (key: string, value: string) => { store.set(key, value); },
            delete: async (key: string) => { store.delete(key); },
        };
        const stagedCredentials = {
            get: async (key: string) => staged.get(key) ?? null,
            set: async (key: string, value: string) => {
                await new Promise((resolve) => setTimeout(resolve, 10));
                staged.set(key, value);
            },
            delete: async (key: string) => {
                await new Promise((resolve) => setTimeout(resolve, 10));
                staged.delete(key);
            },
        };

        const result = await museConnectedAccountRuntime.refresh!(
            { credentials, stagedCredentials, signal: new AbortController().signal } as never,
            { signal: new AbortController().signal },
        );

        expect(result.status).toBe('connected');
        expect(staged.get('accountToken')).toBe('tok-1');
        expect(staged.get('inferenceKey')).toBe('key-1');
        expect(maxInFlightReads).toBeGreaterThanOrEqual(4);
    });
});
