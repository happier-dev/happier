import { describe, expect, it } from 'vitest';
import { createRegistryHostV1, type RegistrySourceDescriptorV1 } from '@happier-dev/protocol/registries';
import { createUiRegistryHttpV1 } from './registryHttpV1';

describe('UI registry HTTP boundary', () => {
  it('revalidates a selected Community version and surfaces a newly imposed restriction', async () => {
    const url = 'https://community.happier.dev/v1/community-index/listings/starlight/versions/2';
    const source = { id: 'builtin:happier-community', title: 'Happier Community', format: 'happier-catalog',
      kinds: ['theme'], url: 'https://community.happier.dev/v1/community-index/catalog.json', enabled: true, addedAt: 0 } as const;
    const options = { source: { ...source, kinds: [...source.kinds] } };
    let restricted = false;
    const requests: (RequestCache | undefined)[] = [];
    const http = createUiRegistryHttpV1(async (_url, init) => {
      requests.push(init?.cache);
      return restricted ? Response.json({ status: 'restricted', reason: 'Under review' }, { status: 403 }) : Response.json({ title: 'Starlight' });
    });
    await expect(http.getJson(url, options)).resolves.toMatchObject({ ok: true });
    restricted = true;
    await expect(http.getJson(url, options)).resolves.toMatchObject({ ok: false, status: { state: 'restricted', reason: 'Under review' } });
    expect(requests).toEqual(['no-cache', 'no-cache']);
  });

  it('posts form data through the same result projection as GET', async () => {
    let method = '';
    let body: BodyInit | null | undefined;
    const http = createUiRegistryHttpV1(async (_url, init) => {
      method = init?.method ?? '';
      body = init?.body;
      return new Response('fixture', { status: 200 });
    });
    await expect(http.postForm?.('https://registry-form.example/rpc', 'f.req=fixture')).resolves
      .toMatchObject({ ok: true, value: 'fixture' });
    expect(method).toBe('POST');
    expect(body).toBe('f.req=fixture');
  });
});

it.each([200, 404, 401, 403])('preserves GitHub HTTP %i except for anonymous access refusal', async status => {
    const source: RegistrySourceDescriptorV1 = { id: 'configured', title: 'Configured', format: 'git',
        kinds: ['skill'], url: 'https://github.com/account/repo', enabled: true, addedAt: 0,
        origin: { kind: 'user' }, removable: true };
    const http = createUiRegistryHttpV1(async () => new Response('not json', { status }),
        undefined, Date.now, undefined, undefined, source.url);
    const host = createRegistryHostV1({ host: 'web', readSources: async () => [source], http,
        daemonFetch: async () => ({ op: 'error', status: { state: 'needs_machine' } }),
    });
    const result = await host.fetchRequest({ op: 'list', kind: 'skill', sourceId: source.id });
    expect(result.op === 'list' ? result.page.status : result.op === 'error' ? result.status : null)
        .toEqual({ state: status === 200 ? 'invalid_source' : 'needs_machine' });
});

it('scopes a saved GitHub token to the repository and refuses a redirect within that repository', async () => {
    const source: RegistrySourceDescriptorV1 = { id: 'configured', title: 'Configured', format: 'git',
        kinds: ['skill'], url: 'https://github.com/account/repo', enabled: true, addedAt: 0,
        origin: { kind: 'user' }, removable: true, token: { secretRef: 'fixture-ref' } };
    const api = 'https://api.github.com/repos/account/repo';
    const raw = 'https://raw.githubusercontent.com/account/repo/pin/SKILL.md';
    const requests: { url: string; authorization: 'expected' | 'absent' | 'unexpected'; cacheControl: string | null }[] = [];
    const http = createUiRegistryHttpV1(async (input, init) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        const value = headers.get('authorization');
        const authorization = value === 'Bearer invented-secret' ? 'expected' : value === null ? 'absent' : 'unexpected';
        const cacheControl = headers.get('cache-control');
        requests.push({ url, authorization, cacheControl });
        if (url === api + '/redirect') {
            if (init?.redirect === 'follow' || !init?.redirect) {
                requests.push({ url: api + '/target', authorization, cacheControl });
                return new Response('followed');
            }
            return new Response(null, { status: 302, headers: { location: api + '/target' } });
        }
        if (url === api + '/network-error') throw new TypeError(value ?? 'anonymous');
        if (url === api + '/body-error') {
            return new Response(new ReadableStream({ start(controller) { controller.error(new TypeError(value ?? 'anonymous')); } }));
        }
        return new Response('fixture');
    }, undefined, undefined, undefined, undefined, source.url, async () => 'invented-secret');
    const anonymous = [
        api + '-other/commits/HEAD', 'https://raw.githubusercontent.com/account/other/pin/SKILL.md',
        'https://api.github.com.other.test/repos/account/repo', source.url,
    ];
    for (const url of [api, raw, ...anonymous]) await http.getText(url, { source });
    await expect(http.getText(api + '/redirect', { source }))
        .resolves.toEqual({ ok: false, status: { state: 'unreachable' } });
    await expect(http.getText(api + '/network-error', { source }))
        .resolves.toEqual({ ok: false, status: { state: 'unreachable' } });
    await expect(http.getText(api + '/body-error', { source }))
        .resolves.toEqual({ ok: false, status: { state: 'unreachable' } });
    expect(requests).toEqual([
        ...[api, raw].map(url => ({ url, authorization: 'expected', cacheControl: 'no-store' })),
        ...anonymous.map(url => ({ url, authorization: 'absent', cacheControl: null })),
        ...['/redirect', '/network-error', '/body-error'].map(path => ({ url: api + path, authorization: 'expected', cacheControl: 'no-store' })),
    ]);
});
