const GITHUB_REPO = 'https://api.github.com/repos/happier-dev/happier';
const FRESH_FOR_MS = 60 * 60 * 1000;
const FRESH_UNTIL_HEADER = 'X-Stars-Fresh-Until';
const RESPONSE_HEADERS = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
};

async function fetchGitHubStars(): Promise<number | null> {
    const response = await fetch(GITHUB_REPO, {
        headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'happier.dev',
        },
    });
    if (!response.ok) return null;

    const data: { stargazers_count?: unknown } | null = await response.json();
    const stars = data?.stargazers_count;
    return typeof stars === 'number' && Number.isSafeInteger(stars) && stars >= 0 ? stars : null;
}

export async function handleGitHubStars(url: URL): Promise<Response> {
    const cache = (caches as CacheStorage & { default: Cache }).default;
    const key = new Request(new URL(url.pathname, url.origin));
    const cached = await cache.match(key).catch(() => undefined);

    if (!cached || Date.now() >= Number(cached.headers.get(FRESH_UNTIL_HEADER))) {
        const stars = await fetchGitHubStars().catch(() => null);
        if (stars !== null) {
            // Keep the entry past the one-hour refresh point so it can cover
            // a failed refresh. Use Cloudflare's standard 120-minute 200 TTL.
            await cache.put(key, Response.json({ stars }, {
                headers: {
                    'Cache-Control': 'public, max-age=7200',
                    [FRESH_UNTIL_HEADER]: String(Date.now() + FRESH_FOR_MS),
                },
            })).catch(() => {});
            return Response.json({ stars }, { headers: RESPONSE_HEADERS });
        }
    }

    return cached
        ? new Response(cached.body, { headers: RESPONSE_HEADERS })
        : Response.json({ error: 'unavailable' }, { status: 503, headers: RESPONSE_HEADERS });
}
