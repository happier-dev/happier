import { describe, expect, it } from 'vitest';
import { createRegistryHostV1, type RegistrySourceDescriptorV1 } from '@happier-dev/protocol/registries';
import { createUiRegistryHttpV1 } from './registryHttpV1';

describe('UI registry HTTP boundary', () => {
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
