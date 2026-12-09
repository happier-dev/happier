import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { validateStoredAuthTokenAgainstServer } from '@/auth/validateStoredAuthTokenAgainstActiveServer';
import { fetchAccountProfile } from './accountProfile';
import { fetchChangesAccountId } from './changes';

type RecordedRequest = Readonly<{ method: string | undefined; url: string | undefined }>;

async function withLoopbackProfileServer(
    handler: (req: IncomingMessage, res: ServerResponse) => void,
    run: (baseUrl: string, requests: RecordedRequest[]) => Promise<void>,
): Promise<void> {
    const requests: RecordedRequest[] = [];
    const server = createServer((req, res) => {
        requests.push({ method: req.method, url: req.url });
        handler(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const baseUrl = address && typeof address !== 'string' ? `http://127.0.0.1:${address.port}` : '';
    try {
        await run(baseUrl, requests);
    } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
}

describe('CLI account profile ?projection=self wire contract', () => {
    afterEach(() => vi.restoreAllMocks());

    it('sends ?projection=self on the wire for fetchAccountProfile({ projection: "self" }) and omits it for full', async () => {
        await withLoopbackProfileServer((req, res) => {
            const url = new URL(req.url ?? '/', 'http://127.0.0.1');
            res.writeHead(200, { 'content-type': 'application/json' });
            if (url.searchParams.get('projection') === 'self') {
                res.end(JSON.stringify({
                    id: 'acct-self',
                    timestamp: 123,
                    name: 'Ada Lovelace',
                    firstName: 'Ada Lovelace',
                    lastName: null,
                    username: 'ada',
                    avatar: null,
                }));
                return;
            }
            res.end(JSON.stringify({
                id: 'acct-self',
                timestamp: 123,
                name: 'Ada Lovelace',
                firstName: 'Ada Lovelace',
                lastName: null,
                username: 'ada',
                avatar: null,
                linkedProviders: [],
                connectedServices: ['openai'],
                connectedServicesV2: [],
                connectedServiceCredentialRevisionsV1: [],
                connectedAccountsV4: [],
                connectedAccountGroupsV4: [],
            }));
        }, async (baseUrl, requests) => {
            const selfProfile = await runWithServerHttpBaseUrl(baseUrl, () =>
                fetchAccountProfile({ token: 'tok-self', projection: 'self' }),
            );
            expect(selfProfile).toMatchObject({ id: 'acct-self', name: 'Ada Lovelace', username: 'ada' });
            expect(requests[0]).toEqual({ method: 'GET', url: '/v1/account/profile?projection=self' });

            const defaultProfile = await runWithServerHttpBaseUrl(baseUrl, () =>
                fetchAccountProfile({ token: 'tok-full' }),
            );
            expect(defaultProfile.connectedServices).toEqual(['openai']);
            expect(requests[1]).toEqual({ method: 'GET', url: '/v1/account/profile' });

            const explicitFullProfile = await runWithServerHttpBaseUrl(baseUrl, () =>
                fetchAccountProfile({ token: 'tok-full', projection: 'full' }),
            );
            expect(explicitFullProfile.connectedServices).toEqual(['openai']);
            expect(requests[2]).toEqual({ method: 'GET', url: '/v1/account/profile' });
        });
    });

    it('passes the ?projection=self path to authorizeRequest when projection is self', async () => {
        const authorizeRequest = vi.fn(() => ({ Authorization: 'Bearer tok-signed' }));
        await withLoopbackProfileServer((_req, res) => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ id: 'acct-signed', timestamp: 1, name: null, firstName: null, lastName: null, username: null, avatar: null }));
        }, async (baseUrl, requests) => {
            const self = await runWithServerHttpBaseUrl(baseUrl, () =>
                fetchAccountProfile({ token: 'unused', projection: 'self', authorizeRequest }),
            );
            expect(self.id).toBe('acct-signed');
            expect(authorizeRequest).toHaveBeenCalledWith({ method: 'GET', path: '/v1/account/profile?projection=self' });
            expect(requests[0]).toEqual({ method: 'GET', url: '/v1/account/profile?projection=self' });
        });
    });

    it('sends ?projection=self from fetchChangesAccountId and validateStoredAuthTokenAgainstServer', async () => {
        await withLoopbackProfileServer((_req, res) => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({
                id: 'acct-lite',
                timestamp: 456,
                name: 'Grace Hopper',
                firstName: 'Grace Hopper',
                lastName: null,
                username: 'grace',
                avatar: null,
            }));
        }, async (baseUrl, requests) => {
            const accountId = await fetchChangesAccountId({ token: 'tok-changes', serverHttpBaseUrl: baseUrl });
            expect(accountId).toBe('acct-lite');

            const validated = await validateStoredAuthTokenAgainstServer({ token: 'tok-validate', baseUrl });
            expect(validated).toEqual({
                state: 'valid',
                httpStatus: 200,
                accountId: 'acct-lite',
                accountLabel: 'grace',
            });

            expect(requests).toEqual([
                { method: 'GET', url: '/v1/account/profile?projection=self' },
                { method: 'GET', url: '/v1/account/profile?projection=self' },
            ]);
        });
    });
});
