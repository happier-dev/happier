import { describe, expect, it } from 'vitest';
import type {
    ConnectedAccountPortableAuthenticationContext,
    ConnectedAccountReadContext,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { cursorSubscriptionMode } from './subscription.js';
import { cursorConnectedAccountRuntime } from './portableRuntime.js';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

describe('Cursor connected account concurrency cost contract (W74)', () => {
    it('parallelizes credential writes in subscription.poll() and reads in status()', async () => {
        const jwtPayload = Buffer.from(JSON.stringify({ exp: 2_000_000_000 })).toString('base64url');
        const accessToken = `hdr.${jwtPayload}.sig`;
        const attempt = new Map<string, string>([
            ['cursorPoll', JSON.stringify({ uuid: 'u-1', verifier: 'v-1' })],
        ]);
        let inFlightMut = 0, maxInFlightMut = 0;
        let inFlightGet = 0, maxInFlightGet = 0;

        const tracked = (map: Map<string, string>) => ({
            async get(key: string) {
                inFlightGet += 1;
                maxInFlightGet = Math.max(maxInFlightGet, inFlightGet);
                await delay(15);
                const val = map.get(key) ?? null;
                inFlightGet -= 1;
                return val;
            },
            async set(key: string, value: string) {
                inFlightMut += 1;
                maxInFlightMut = Math.max(maxInFlightMut, inFlightMut);
                await delay(15);
                map.set(key, value);
                inFlightMut -= 1;
            },
            async delete(key: string) {
                inFlightMut += 1;
                maxInFlightMut = Math.max(maxInFlightMut, inFlightMut);
                await delay(15);
                map.delete(key);
                inFlightMut -= 1;
            },
        });

        const pollContext = {
            signal: new AbortController().signal,
            invokedAtMs: 1000,
            attempt: { kind: 'connect' },
            attemptCredentials: tracked(attempt),
            services: {
                http: {
                    async request() {
                        return {
                            status: 200,
                            headers: {},
                            finalUrl: 'https://api2.cursor.sh/auth/poll',
                            body: encode({ accessToken, refreshToken: 'rt-1' }),
                        };
                    },
                },
            },
        } as unknown as ConnectedAccountPortableAuthenticationContext;

        const polled = await cursorSubscriptionMode.poll(pollContext);
        expect(polled).toMatchObject({ status: 'connected', credentialKind: 'oauth' });
        expect(attempt.has('cursorPoll')).toBe(false);
        expect(attempt.get('accessToken')).toBe(accessToken);
        expect(maxInFlightMut).toBeGreaterThanOrEqual(4);

        maxInFlightGet = 0;
        const statusContext = {
            signal: new AbortController().signal,
            invokedAtMs: 1000,
            credentials: tracked(attempt),
        } as unknown as ConnectedAccountReadContext;
        const status = await cursorConnectedAccountRuntime.status(statusContext);
        expect(status).toEqual({ status: 'connected', credentialKind: 'oauth', expiresAt: 2_000_000_000_000 });
        expect(maxInFlightGet).toBeGreaterThanOrEqual(3);
    });
});
