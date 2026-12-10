import { describe, expect, it } from 'vitest';
import type {
    ConnectedAccountAuthenticationContext,
    ConnectedAccountMutationContext,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { createGithubCopilotAuthentication, refreshGithubCopilotCredential } from './copilot.js';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

describe('GitHub Copilot connected account concurrency cost contract (W74)', () => {
    it('parallelizes token grant staging in poll() and reads/writes in refreshGithubCopilotCredential()', async () => {
        const attempt = new Map<string, string>([
            ['copilotDeviceGrant', JSON.stringify({ clientId: 'cid-1', deviceCode: 'dc-1', pollIntervalMs: 5000 })],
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

        const auth = createGithubCopilotAuthentication(async () => ({
            status: 'confirmed',
            providerAccountId: '42',
            displayName: 'octocat',
            scopes: ['read:user'],
        }));
        const pollContext = {
            signal: new AbortController().signal,
            invokedAtMs: 1000,
            attemptCredentials: tracked(attempt),
            services: {
                http: {
                    async request() {
                        return {
                            status: 200,
                            headers: {},
                            finalUrl: 'https://github.com/login/oauth/access_token',
                            body: encode({ access_token: 'ghu_1', refresh_token: 'ghr_1', expires_in: 3600 }),
                        };
                    },
                },
            },
        } as unknown as ConnectedAccountAuthenticationContext;

        const polled = await auth.poll(pollContext);
        expect(polled).toMatchObject({ status: 'connected', credentialKind: 'oauth' });
        expect(attempt.has('copilotDeviceGrant')).toBe(false);
        expect(attempt.get('token')).toBe('ghu_1');
        expect(maxInFlightMut).toBeGreaterThanOrEqual(5);

        maxInFlightGet = 0;
        maxInFlightMut = 0;
        const stored = new Map<string, string>([
            ['refreshToken', 'ghr_1'],
            ['oauthClientId', 'cid-1'],
        ]);
        const staged = new Map<string, string>();
        const refreshContext = {
            signal: new AbortController().signal,
            invokedAtMs: 2000,
            credentials: tracked(stored),
            stagedCredentials: tracked(staged),
            services: pollContext.services,
        } as unknown as ConnectedAccountMutationContext;

        const refreshed = await refreshGithubCopilotCredential(refreshContext);
        expect(refreshed).toMatchObject({ status: 'connected', credentialKind: 'oauth' });
        expect(staged.get('token')).toBe('ghu_1');
        expect(maxInFlightGet).toBeGreaterThanOrEqual(2);
        expect(maxInFlightMut).toBeGreaterThanOrEqual(5);
    });
});
