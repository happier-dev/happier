import { describe, expect, it } from 'vitest';
import type {
    ConnectedAccountAuthenticationContext,
    ConnectedAccountReadContext,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { createDevinConnectedAccountRuntime } from './runtime.js';
import { DEVIN_DEFAULT_API_SERVER, DEVIN_NATIVE_FILE, DEVIN_NATIVE_GENERATION, DEVIN_SESSION_METADATA } from './nativeCredentials.js';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

describe('Devin connected account runtime concurrency cost contract (W74)', () => {
    it('parallelizes credential writes in enterprise-seat.complete() and reads in materialize(files)', async () => {
        const runtime = createDevinConnectedAccountRuntime();
        const saved = new Map<string, string>();
        let inFlightSet = 0, maxInFlightSet = 0;
        let inFlightGet = 0, maxInFlightGet = 0;

        const completeContext = {
            signal: new AbortController().signal,
            invokedAtMs: 1000,
            attemptCredentials: {
                async set(key: string, value: string) {
                    inFlightSet += 1;
                    maxInFlightSet = Math.max(maxInFlightSet, inFlightSet);
                    await delay(15);
                    saved.set(key, value);
                    inFlightSet -= 1;
                },
            },
        } as unknown as ConnectedAccountAuthenticationContext;

        const mode = runtime.authentication.modes['enterprise-seat'];
        if (!mode || mode.kind !== 'manual') throw new Error('Expected enterprise-seat mode');
        const completed = await mode.complete(
            { fields: { seatToken: 'seat-tok-1', apiServerUrl: 'https://server.enterprise.windsurf.com' } },
            completeContext,
        );
        expect(completed).toMatchObject({ status: 'connected', credentialKind: 'token' });
        expect(saved.size).toBe(5);
        expect(maxInFlightSet).toBeGreaterThanOrEqual(4);

        const stored = new Map<string, string>([
            ['credentialMode', 'session'],
            ['apiServerUrl', DEVIN_DEFAULT_API_SERVER],
            ['sessionToken', 'devin-session-token$eyJhbGciOiJIUzI1NiJ9.e30.sig'],
            ['nativeGeneration', DEVIN_NATIVE_GENERATION],
            ['nativeMetadata', JSON.stringify(DEVIN_SESSION_METADATA)],
        ]);
        const readContext = {
            signal: new AbortController().signal,
            invokedAtMs: 1000,
            account: { accountId: 'acc-1' },
            credentials: {
                async get(key: string) {
                    inFlightGet += 1;
                    maxInFlightGet = Math.max(maxInFlightGet, inFlightGet);
                    await delay(15);
                    const value = stored.get(key) ?? null;
                    inFlightGet -= 1;
                    return value;
                },
            },
        } as unknown as ConnectedAccountReadContext;

        const materialized = await runtime.materialize!({ kind: 'files', fileIds: [DEVIN_NATIVE_FILE] }, readContext);
        expect(materialized.kind).toBe('files');
        expect(maxInFlightGet).toBeGreaterThanOrEqual(4);
    });
});
