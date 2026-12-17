import { beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({ fetch: vi.fn(), generation: 1 }));

// Network boundary: both requests of this flow go through it.
vi.mock('@/sync/http/client', () => ({ serverFetch: server.fetch }));
vi.mock('@/sync/domains/server/serverRuntime', () => ({
    getActiveServerSnapshot: () => ({ serverId: 's1', serverUrl: 'https://server.test', generation: server.generation }),
}));
vi.mock('@/sync/api/capabilities/getReadyServerFeatures', () => ({ getReadyServerFeatures: async () => null }));

import { signOutEverywhere } from './signOutEverywhere';

const withSecretKey = { token: 'old', secret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' };

function answer(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status });
}

function serve(signOut: () => Response | Promise<Response>): void {
    server.fetch.mockImplementation(async (path: string) =>
        path === '/v1/auth' ? answer(200, { token: 'signed-in-again' }) : await signOut());
}

describe('signOutEverywhere', () => {
    beforeEach(() => {
        server.fetch.mockReset();
        server.generation = 1;
    });

    it('returns the new sign-in for this device', async () => {
        serve(() => answer(200, { token: 'new' }));
        await expect(signOutEverywhere(withSecretKey)).resolves.toEqual({ confirmed: true, token: 'new' });
    });

    it.each([
        ['a lost answer', () => { throw new Error('network'); }],
        ['an unreadable answer', () => answer(200, {})],
        ['a refused old sign-in', () => answer(401, { code: 'invalid-token' })],
        ['a server failure', () => answer(503, {})],
    ])('keeps this device signed in after %s, without claiming success', async (_case, signOut) => {
        serve(signOut);
        await expect(signOutEverywhere(withSecretKey)).resolves.toEqual({ confirmed: false, token: 'signed-in-again' });
    });

    it('leaves the sign-in alone when the server clearly did nothing', async () => {
        serve(() => answer(404, {}));
        await expect(signOutEverywhere(withSecretKey)).resolves.toEqual({ confirmed: false, token: null });
        expect(server.fetch).toHaveBeenCalledTimes(1);
    });

    it('never sends the secret key sign-in to a server the person switched to meanwhile', async () => {
        serve(() => { server.generation = 2; throw new Error('stale'); });
        await expect(signOutEverywhere(withSecretKey)).resolves.toEqual({ confirmed: false, token: null });
        expect(server.fetch).toHaveBeenCalledTimes(1);
    });
});
