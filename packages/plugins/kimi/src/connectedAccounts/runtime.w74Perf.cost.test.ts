import { describe, expect, it } from 'vitest';
import type {
    ConnectedAccountAuthenticationContext,
    ConnectedAccountMutationContext,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { createKimiConnectedAccountRuntime } from './runtime.js';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

describe('Kimi connected account runtime concurrency cost contract (W74)', () => {
    it('parallelizes credential reads and writes in refresh() and device.poll()', async () => {
        const runtime = createKimiConnectedAccountRuntime();
        const stored = new Map<string, string>([
            ['credentialKind', 'oauth'],
            ['refreshToken', 'rt-1'],
            ['apiBase', 'https://api.kimi.ai/coding/v1'],
            ['oauthHost', 'https://auth.kimi.ai'],
            ['deviceId', 'dev-1'],
            ['accessToken', 'at-0'],
        ]);
        const staged = new Map<string, string>();
        let inFlightGet = 0, maxInFlightGet = 0;
        let inFlightSet = 0, maxInFlightSet = 0;

        const trackedStore = (map: Map<string, string>) => ({
            async get(key: string) {
                inFlightGet += 1;
                maxInFlightGet = Math.max(maxInFlightGet, inFlightGet);
                await delay(15);
                const val = map.get(key) ?? null;
                inFlightGet -= 1;
                return val;
            },
            async set(key: string, value: string) {
                inFlightSet += 1;
                maxInFlightSet = Math.max(maxInFlightSet, inFlightSet);
                await delay(15);
                map.set(key, value);
                inFlightSet -= 1;
            },
            async delete(key: string) {
                inFlightSet += 1;
                maxInFlightSet = Math.max(maxInFlightSet, inFlightSet);
                await delay(15);
                map.delete(key);
                inFlightSet -= 1;
            },
        });

        const refreshContext = {
            signal: new AbortController().signal,
            invokedAtMs: 1000,
            configuration: { values: { region: 'global' } },
            credentials: trackedStore(stored),
            stagedCredentials: trackedStore(staged),
            services: {
                http: {
                    async request() {
                        return {
                            status: 200,
                            headers: {},
                            finalUrl: 'https://auth.kimi.ai/api/oauth/token',
                            body: encode({
                                access_token: 'at-new',
                                refresh_token: 'rt-new',
                                expires_in: 3600,
                                scope: 'coding',
                                token_type: 'Bearer',
                            }),
                        };
                    },
                },
            },
        } as unknown as ConnectedAccountMutationContext;

        const refreshed = await runtime.refresh(refreshContext);
        expect(refreshed).toEqual({ status: 'connected', credentialKind: 'oauth', expiresAt: 1000 + 3600_000 });
        expect(staged.get('accessToken')).toBe('at-new');
        expect(staged.get('refreshToken')).toBe('rt-new');
        expect(staged.get('scope')).toBe('coding');
        expect(staged.get('tokenType')).toBe('Bearer');
        expect(maxInFlightGet).toBeGreaterThanOrEqual(4);
        expect(maxInFlightSet).toBeGreaterThanOrEqual(4);

        // Also check device.poll (4 reads + 10 mutations)
        const attempt = new Map<string, string>([
            ['deviceCode', 'dc-1'],
            ['deviceId', 'dev-1'],
            ['apiBase', 'https://api.kimi.ai/coding/v1'],
            ['devicePollIntervalMs', '5000'],
        ]);
        maxInFlightGet = 0;
        maxInFlightSet = 0;
        const pollContext = {
            signal: new AbortController().signal,
            invokedAtMs: 2000,
            configuration: { values: { region: 'global' } },
            attemptCredentials: trackedStore(attempt),
            services: refreshContext.services,
        } as unknown as ConnectedAccountAuthenticationContext;

        const mode = runtime.authentication.modes.device;
        if (!mode || mode.kind !== 'oauthDeviceCode') throw new Error('Expected device mode');
        const polled = await mode.poll(pollContext);
        expect(polled).toMatchObject({ status: 'connected', credentialKind: 'oauth' });
        expect(attempt.has('deviceCode')).toBe(false);
        expect(attempt.get('accessToken')).toBe('at-new');
        expect(maxInFlightGet).toBeGreaterThanOrEqual(4);
        expect(maxInFlightSet).toBeGreaterThanOrEqual(6);
    });
});
