import { describe, expect, it } from 'vitest';
import type {
    ConnectedAccountAuthenticationContext,
    ConnectedAccountReadContext,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { jiraAccountRuntime } from './connect.js';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

describe('Jira connected account concurrency cost contract (W74)', () => {
    it('parallelizes email/token credential writes in complete() and reads in status() / materialize()', async () => {
        const stored = new Map<string, string>();
        let inFlightSet = 0, maxInFlightSet = 0;
        let inFlightGet = 0, maxInFlightGet = 0;

        const http = {
            async request() {
                return {
                    status: 200,
                    headers: {},
                    finalUrl: 'https://acme.atlassian.net/rest/api/3/myself',
                    body: encode({ accountId: 'acc-1', displayName: 'Ada' }),
                };
            },
        };

        const mode = jiraAccountRuntime.authentication.modes['api-token'];
        if (!mode || mode.kind !== 'manual') throw new Error('Expected api-token mode');
        const completeCtx = {
            signal: new AbortController().signal,
            configuration: { values: { site: 'https://acme.atlassian.net' } },
            services: { http },
            attemptCredentials: {
                async set(key: string, value: string) {
                    inFlightSet += 1;
                    maxInFlightSet = Math.max(maxInFlightSet, inFlightSet);
                    await delay(15);
                    stored.set(key, value);
                    inFlightSet -= 1;
                },
            },
        } as unknown as ConnectedAccountAuthenticationContext;

        const completed = await mode.complete({ fields: { email: 'ada@acme.test', token: 'tok-1' } }, completeCtx);
        expect(completed).toEqual({ status: 'connected', displayName: 'Ada', scopes: [] });
        expect(maxInFlightSet).toBe(2);

        const readCtx = {
            signal: new AbortController().signal,
            configuration: { values: { site: 'https://acme.atlassian.net' } },
            services: { http },
            credentials: {
                async get(key: string) {
                    inFlightGet += 1;
                    maxInFlightGet = Math.max(maxInFlightGet, inFlightGet);
                    await delay(15);
                    const val = stored.get(key) ?? null;
                    inFlightGet -= 1;
                    return val;
                },
            },
        } as unknown as ConnectedAccountReadContext;

        const health = await jiraAccountRuntime.status(readCtx);
        expect(health).toEqual({ status: 'connected', displayName: 'Ada', scopes: [] });
        expect(maxInFlightGet).toBe(2);

        maxInFlightGet = 0;
        const materialized = await jiraAccountRuntime.materialize!(
            { kind: 'httpHeaders', origin: 'https://acme.atlassian.net', headerNames: ['authorization'] },
            readCtx,
        );
        expect(materialized.kind).toBe('httpHeaders');
        expect(maxInFlightGet).toBe(2);
    });
});
