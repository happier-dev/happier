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
