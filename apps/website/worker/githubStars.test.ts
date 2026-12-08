import { afterEach, describe, expect, it, vi } from 'vitest';

import worker from './index';

const origin = 'https://next.happier.dev';
const path = '/api/github/stars';
const hour = 60 * 60 * 1000;
const env = { ASSETS: { fetch: async () => new Response('asset fallback', { status: 404 }) } };

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

function setup() {
    const entries = new Map<string, Response>();
    const cache = {
        async match(request: Request) {
            return entries.get(request.url)?.clone();
        },
        async put(request: Request, response: Response) {
            entries.set(request.url, response.clone());
        },
    };
    vi.stubGlobal('caches', { default: cache });
    const github = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', github);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-30T12:00:00Z'));
    return github;
}

function getStars(suffix = '') {
    return worker.fetch(new Request(origin + path + suffix, {
        headers: { Cookie: 'session=private', 'CF-Connecting-IP': '192.0.2.1' },
    }), env);
}

describe('GET /api/github/stars', () => {
    it('fetches the public count without forwarding visitor headers and reuses it for one hour', async () => {
        const github = setup();
        github.mockResolvedValueOnce(Response.json({ stargazers_count: 1234 }));
        const first = await getStars();
        expect(first.status).toBe(200);
        expect(await first.json()).toEqual({ stars: 1234 });

        expect(github).toHaveBeenCalledTimes(1);
        const [input, init] = github.mock.calls[0]!;
        const outbound = new Request(input, init);
        expect(outbound.url).toBe('https://api.github.com/repos/happier-dev/happier');
        expect(outbound.headers.get('User-Agent')).toBeTruthy();
        expect(outbound.headers.has('Cookie')).toBe(false);
        expect(outbound.headers.has('CF-Connecting-IP')).toBe(false);

        const start = Date.now();
        vi.setSystemTime(start + hour - 1);
        expect(await (await getStars('?ignored=1')).json()).toEqual({ stars: 1234 });
        expect(github).toHaveBeenCalledTimes(1);

        vi.setSystemTime(start + hour);
        github.mockResolvedValueOnce(Response.json({ stargazers_count: 1235 }));
        expect(await (await getStars()).json()).toEqual({ stars: 1235 });
        expect(github).toHaveBeenCalledTimes(2);
    });

    it('serves the last count when GitHub rate limits an hourly refresh', async () => {
        const github = setup();
        github.mockResolvedValueOnce(Response.json({ stargazers_count: 1234 }));
        expect((await getStars()).status).toBe(200);

        vi.setSystemTime(Date.now() + hour);
        github.mockResolvedValueOnce(new Response(null, { status: 403 }));
        const stale = await getStars();
        expect(github).toHaveBeenCalledTimes(2);
        expect(stale.status).toBe(200);
        expect(await stale.json()).toEqual({ stars: 1234 });
    });

    it('returns an uncached 503 on a cold failure and recovers on a successful request', async () => {
        const github = setup();
        github.mockRejectedValueOnce(new Error('GitHub unreachable'));
        const failed = await getStars();
        expect(failed.status).toBe(503);
        expect(await failed.json()).toEqual({ error: 'unavailable' });

        github.mockResolvedValueOnce(Response.json({ stargazers_count: 0 }));
        expect(await (await getStars()).json()).toEqual({ stars: 0 });
    });
});
