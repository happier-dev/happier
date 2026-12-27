import {describe,expect,it} from 'vitest';
import type { RegistryFetchResponseV1 } from './registryRpcV1.js';
import {createRegistryHostV1} from './registryHostV1.js';
import type {RegistrySourceDescriptorV1} from './registrySourcesV1.js';

describe('retained Git source fetch placement',()=>{
  it.each(['https://git.example.org/a/b.git','git@github.com:a/b.git','ssh://git@example.org/a/b','git://example.org/a/b','/srv/skills','C:\\skills'])('reads %s through the native daemon boundary',async url=>{
    const source:RegistrySourceDescriptorV1={id:'legacy',title:'Legacy',format:'git',kinds:['skill'],url,enabled:true,addedAt:0,origin:{kind:'user'},removable:true};
    const forbidden=async()=>{throw new Error('retained daemon-only source queried in native host');};
    const host=createRegistryHostV1({host:'native',http:{getJson:forbidden,getText:forbidden,getBytes:forbidden},readSources:async()=>[source],
      daemonFetch:async request=>{expect(request).toEqual({op:'list',kind:'skill',sourceId:'legacy'});return {op:'list',page:{sourceId:'legacy',status:{state:'ok',fetchedAt:1},items:[],nextCursor:null}};}});
    expect(await host.fetchRequest({op:'list',kind:'skill',sourceId:'legacy'})).toEqual({op:'list',page:{sourceId:'legacy',status:{state:'ok',fetchedAt:1},items:[],nextCursor:null}});
  });
});

it('retries a configured GitHub source with the Machine after an anonymous access refusal', async () => {
  const source: RegistrySourceDescriptorV1 = { id: 'private', title: 'Private', format: 'git', kinds: ['skill'],
    url: 'https://github.com/account/private', enabled: true, addedAt: 0, origin: { kind: 'user' }, removable: true };
  const request = { op: 'list', kind: 'skill', sourceId: source.id } as const;
  const anonymousRefusal = async () => ({ ok: false as const, status: { state: 'github_account_required' as const } });
  const result = { op: 'list', page: { sourceId: source.id, items: [], nextCursor: null,
    status: { state: 'github_account_required' } } } as const;
  const host = createRegistryHostV1({ host: 'native', readSources: async () => [source],
    http: { getJson: anonymousRefusal, getText: anonymousRefusal, getBytes: anonymousRefusal },
    daemonFetch: async received => {
      expect(received).toEqual(request);
      // The Machine wire response is newer than the RED reader.
      return result as unknown as RegistryFetchResponseV1;
    },
  });
  expect(await host.fetchRequest(request)).toEqual(result);
});

it.each(['invalid HTTP content', 'source kind mismatch'] as const)('preserves %s without Machine admission', async failure => {
  const source: RegistrySourceDescriptorV1 = { id: 'configured', title: 'Configured', format: 'git',
    kinds: failure === 'source kind mismatch' ? ['designSystem'] : ['skill'], url: 'https://github.com/account/repo',
    enabled: true, addedAt: 0, origin: { kind: 'user' }, removable: true };
  const invalid = async () => ({ ok: false as const, status: { state: 'invalid_source' as const } });
  const host = createRegistryHostV1({ host: 'web', readSources: async () => [source],
    http: { getJson: invalid, getText: invalid, getBytes: invalid },
    daemonFetch: async () => ({ op: 'error', status: { state: 'needs_machine' } }),
  });
  const response = await host.fetchRequest({ op: 'list', kind: 'skill', sourceId: source.id });
  expect(response.op === 'list' ? response.page.status : response.op === 'error' ? response.status : null)
    .toEqual({ state: 'invalid_source' });
});

describe('a private registry with a saved token', () => {
  const token = { secretRef: 'happier:shared-secret:v1:private-resource' };
  const catalog = { schemaVersion: 1, apps: [] };
  const privateSource = (url: string, format: 'happier-catalog' | 'git'): RegistrySourceDescriptorV1 => ({ id: 'private', title: 'Private', format,
    kinds: [format === 'git' ? 'skill' : 'app'], url, enabled: true, addedAt: 0, token, origin: { kind: 'user' }, removable: true });
  const hostFor = (host: 'web' | 'native', source: RegistrySourceDescriptorV1, read: () => Promise<unknown>) => {
    const asked: string[] = [];
    const getJson = async (url: string, options?: { source?: unknown }) => {
      expect(options?.source).toMatchObject({ token }); asked.push(url);
      return { ok: true as const, value: await read(), fetchedAt: 1 };
    };
    const forbidden = async () => { throw new Error('Unexpected transport'); };
    return { asked, registry: createRegistryHostV1({ host, readSources: async () => [source], http: { getJson, getText: forbidden, getBytes: forbidden },
      daemonFetch: async () => ({ op: 'error', status: { state: 'needs_machine' } }) }) };
  };

  it.each(['web', 'native'] as const)('is read by the %s App itself', async host => {
    const { registry, asked } = hostFor(host, privateSource('https://registry.example/catalog.json', 'happier-catalog'), async () => catalog);
    expect(await registry.fetchRequest({ op: 'list', kind: 'app', sourceId: 'private' })).toMatchObject({ op: 'list', page: { status: { state: 'ok' } } });
    expect(asked).toEqual(['https://registry.example/catalog.json']);
  });

  it.each(['web', 'native'] as const)('moves to a computer when the %s App cannot reach it', async host => {
    const { registry } = hostFor(host, privateSource('https://registry.internal/catalog.json', 'happier-catalog'),
      async () => { throw new TypeError('Failed to fetch'); });
    expect(await registry.fetchRequest({ op: 'list', kind: 'app', sourceId: 'private' })).toMatchObject({ op: 'error', status: { state: 'needs_machine' } });
  });

  it.each(['web', 'native'] as const)('places a GitHub source with a saved token on %s', async host => {
    const { registry, asked } = hostFor(host, privateSource('https://github.com/account/private', 'git'), async () => ({ sha: 'fixture-tree', tree: [] }));
    const response = await registry.fetchRequest({ op: 'list', kind: 'skill', sourceId: 'private' });
    if (host === 'web') {
      expect(response).toEqual({ op: 'error', status: { state: 'needs_machine' } });
      expect(asked).toEqual([]);
    } else {
      expect(response).toMatchObject({ op: 'list', page: { status: { state: 'ok' } } });
      expect(asked[0]).toBe('https://api.github.com/repos/account/private/commits/HEAD');
    }
  });

  it('is added from the App without a computer', async () => {
    const stored: unknown[] = [];
    const forbidden = async () => { throw new Error('Unexpected transport'); };
    const host = createRegistryHostV1({ host: 'web', readSources: async () => [], mutateSources: async mutation => { stored.push(mutation); return { status: 'updated', revision: 1 }; },
      http: { getText: forbidden, getBytes: forbidden, getJson: async (url, options) => {
        expect(options?.source?.token).toEqual(token);
        return url === 'https://registry.example/catalog.json' ? { ok: true, value: catalog, fetchedAt: 1 } : { ok: false, status: { state: 'invalid_source' } };
      } } });
    expect(await host.execute('registries.sources.create', { url: 'https://registry.example/catalog.json', token }))
      .toMatchObject({ existing: false, source: { format: 'happier-catalog', token } });
    expect(stored).toMatchObject([{ kind: 'create', source: { token } }]);
  });
});
