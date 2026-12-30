import { describe, expect, it } from 'vitest';
import { createRegistryHostV1, detectRegistrySourceV1 } from '../registryHostV1.js';
import { BUILT_IN_REGISTRY_SOURCES_V1 } from '../registrySourcesV1.js';
import { RegistryItemV1Schema, RegistryItemSummaryV1Schema } from '../registryItemsV1.js';
import type { RegistryHttpV1 } from './registryFormatAdapterV1.js';
import { ACP_REGISTRY_GOOSE_1_63_FIXTURE, ACP_REGISTRY_V1_FIXTURE } from './fixtures/acpRegistryV1Fixture.js';
import { acpRegistryAdapterV1 } from './acpRegistry.js';
import { resolveAcpPlatformFitV1 } from '../../acp/catalog/registry/acpPlatformFitV1.js';

const sourceUrl = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';
function context(value: unknown = ACP_REGISTRY_V1_FIXTURE) {
  const unused = async (): Promise<never> => { throw new Error('Unexpected transport'); };
  const http: RegistryHttpV1 = { getJson: async () => ({ ok: true, value, fetchedAt: 10 }), getText: unused, getBytes: unused };
  const host = createRegistryHostV1({ host: 'web', http, readSources: async () => BUILT_IN_REGISTRY_SOURCES_V1 });
  return { host, http };
}
describe('ACP Registry through the registered host reader', () => {
  it.each([{ state: 'rate_limited', retryAt: 12345 }, { state: 'auth_failed' }] as const)(
    'preserves $state when Add rechecks a detected ACP source',
    async status => {
      const url = 'https://acp.test/registry.json';
      let available = true;
      const unused = async (): Promise<never> => { throw new Error('Unexpected transport'); };
      const host = createRegistryHostV1({ host: 'web', readSources: async () => [],
        http: {
          getJson: async target => {
            if (target !== url) return { ok: false, status: { state: 'invalid_source' } };
            return available ? { ok: true, value: ACP_REGISTRY_V1_FIXTURE, fetchedAt: 10 } : { ok: false, status };
          },
          getText: unused, getBytes: unused,
        },
        mutateSources: async () => ({ status: 'updated', revision: 1 }),
      });
      await expect(host.execute('registries.sources.detect', { url })).resolves.toMatchObject({
        detected: { format: 'acp-registry', kinds: ['agent'] },
      });

      available = false;
      await expect(host.execute('registries.sources.create', { url, kinds: ['agent'] })).rejects.toMatchObject({ status });

      available = true;
      await expect(host.execute('registries.sources.create', { url, kinds: ['agent'] })).resolves.toMatchObject({
        source: { url, format: 'acp-registry' },
      });
    },
  );

  it.each([{ state: 'rate_limited', retryAt: 12345 }, { state: 'auth_failed' }] as const)(
    'adds a readable MCP registry when the entered URL returns $state',
    async status => {
      const url = 'https://mcp.test/catalog';
      const unused = async (): Promise<never> => { throw new Error('Unexpected transport'); };
      const host = createRegistryHostV1({ host: 'web', readSources: async () => [],
        http: {
          getJson: async target => {
            if (target === url) return { ok: false, status };
            if (target === `${url}/v0.1/servers?limit=1`) {
              return { ok: true, value: { servers: [], metadata: { count: 0 } }, fetchedAt: 10 };
            }
            return { ok: false, status: { state: 'invalid_source' } };
          },
          getText: unused, getBytes: unused,
        },
        mutateSources: async () => ({ status: 'updated', revision: 1 }),
      });
      await expect(host.execute('registries.sources.create', { url })).resolves.toMatchObject({
        source: { url, format: 'mcp-registry', kinds: ['mcpServer'] },
      });
    },
  );

  it('publishes minimal platform facts from the captured registry through strict list summaries', async () => {
    const response = await context().host.execute('registries.items.list', { kind: 'agent', sourceIds: ['builtin:acp-registry'] });
    if (!('pages' in response)) throw new Error('Missing list');
    const items = response.pages.flatMap(page => page.items).map(item => RegistryItemSummaryV1Schema.parse(item));
    expect(items.find(item => item.itemId === 'goose')).toMatchObject({ agentDistribution: { kind: 'archive', platforms: {
      'linux-x64': 'supported', 'win32-x64': 'supported',
    } } });
    expect(items.find(item => item.itemId === 'junie')).toMatchObject({ agentDistribution: { kind: 'archive', platforms: {
      'linux-x64': 'supported', 'darwin-arm64': 'supported',
    } } });
    expect(items.find(item => item.itemId === 'claude-acp')).toMatchObject({ agentDistribution: { kind: 'npm' } });
    expect(items.find(item => item.itemId === 'fast-agent')).toMatchObject({ agentDistribution: { kind: 'uv' } });
    for (const item of items) {
      const read = await context().host.fetchRequest({ op: 'read', kind: 'agent', sourceId: item.sourceId, itemId: item.itemId });
      if (read.op !== 'read' || read.item.payload.kind !== 'agent' || !item.agentDistribution) throw new Error('Missing producer facts');
      for (const [platform, arch] of [['linux', 'x86_64'], ['linux', 'aarch64'], ['darwin', 'x86_64'],
        ['darwin', 'aarch64'], ['windows', 'x86_64'], ['windows', 'aarch64'], ['linux', null]] as const) {
        const machine = { platform, arch };
        expect(resolveAcpPlatformFitV1(item.agentDistribution, machine))
          .toEqual(resolveAcpPlatformFitV1(read.item.payload.agent.distributions, machine));
      }
    }
  });
  it('keeps the published Goose 1.63.0 builds in list and exact detail when upstream adds musl targets', async () => {
    const { host } = context({ version: '1.0.0', agents: [ACP_REGISTRY_GOOSE_1_63_FIXTURE] });
    const list = await host.execute('registries.items.list', { kind: 'agent', sourceIds: ['builtin:acp-registry'] });
    const read = await host.fetchRequest({ op: 'read', kind: 'agent', sourceId: 'builtin:acp-registry',
      itemId: 'goose', version: '1.63.0' });
    expect(read).toMatchObject({ op: 'read', item: { summary: { itemId: 'goose', version: '1.63.0' } } });
    if (!('pages' in list) || read.op !== 'read' || read.item.payload.kind !== 'agent') throw new Error('Missing Goose');
    const [listed] = list.pages.flatMap(page => page.items);
    if (!listed?.agentDistribution) throw new Error('Missing Goose platform facts');
    const distribution = listed.agentDistribution;
    expect(listed).toEqual(read.item.summary);
    expect(listed.problem).toBeUndefined();
    expect(distribution).toEqual({ kind: 'archive', platforms: {
      'darwin-arm64': 'supported', 'darwin-x64': 'supported',
      'linux-arm64': 'supported', 'linux-x64': 'supported', 'win32-x64': 'supported',
    } });
    const { distributions } = read.item.payload.agent;
    expect(Object.keys(distributions.binary ?? {}).sort())
      .toEqual(['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64']);
    const published = ACP_REGISTRY_GOOSE_1_63_FIXTURE.distribution.binary;
    expect(distributions.binary?.['linux-arm64']).toMatchObject({
      archiveUrl: published['linux-aarch64'].archive, sha256: published['linux-aarch64'].sha256,
    });
    expect(distributions.binary?.['linux-x64']).toMatchObject({
      archiveUrl: published['linux-x86_64'].archive, sha256: published['linux-x86_64'].sha256,
    });
    for (const [platform, arch] of [['linux', 'x86_64'], ['linux', 'aarch64'], ['darwin', 'x86_64'],
      ['darwin', 'aarch64'], ['windows', 'x86_64'], ['windows', 'aarch64']] as const) {
      expect(resolveAcpPlatformFitV1(distribution, { platform, arch }))
        .toEqual(resolveAcpPlatformFitV1(distributions, { platform, arch }));
    }
    expect(resolveAcpPlatformFitV1(distribution, { platform: 'linux', arch: 'x86_64' }))
      .toEqual({ kind: 'can_run', via: 'archive', target: 'linux-x64' });
    expect(resolveAcpPlatformFitV1(distribution, { platform: 'windows', arch: 'aarch64' }))
      .toEqual({ kind: 'cant_run', reason: 'no_build_for_platform' });
  });
  it('opens exact detail with the same typed unsupported result when every upstream target is unknown', async () => {
    const goose = ACP_REGISTRY_GOOSE_1_63_FIXTURE;
    const { host } = context({ version: '1.0.0', agents: [{ ...goose, distribution: { binary: {
      'linux-x86_64-musl': goose.distribution.binary['linux-x86_64-musl'],
    } } }] });
    const list = await host.execute('registries.items.list', { kind: 'agent', sourceIds: ['builtin:acp-registry'] });
    const problem = { code: 'unsupported_entry', reason: 'distribution' };
    expect(list).toMatchObject({ pages: [{ items: [{ itemId: 'goose', problem }] }] });
    const read = await host.fetchRequest({ op: 'read', kind: 'agent', sourceId: 'builtin:acp-registry',
      itemId: 'goose', version: '1.63.0' });
    expect(read).toMatchObject({ op: 'read', item: { summary: { itemId: 'goose', problem } } });
    if (read.op !== 'read' || read.item.payload.kind !== 'agent') throw new Error('Missing Goose');
    expect(resolveAcpPlatformFitV1(read.item.payload.agent.distributions, { platform: 'linux', arch: 'x86_64' }))
      .toEqual({ kind: 'cant_run', reason: 'no_build_for_platform' });
  });
  it('declares its icons monochrome, as the registry admits only currentColor icons', async () => {
    // agentclientprotocol/registry CONTRIBUTING "Icon Validation": fill/stroke only currentColor, none or inherit.
    const response = await context().host.execute('registries.items.list', { kind: 'agent', sourceIds: ['builtin:acp-registry'] });
    if (!('pages' in response)) throw new Error('Missing list');
    const items = response.pages.flatMap(page => page.items).map(item => RegistryItemSummaryV1Schema.parse(item));
    expect(items.find(item => item.itemId === 'claude-acp')).toMatchObject({
      iconUrl: 'https://cdn.agentclientprotocol.com/registry/v1/latest/claude-acp.svg', iconMonochrome: true });
  });
  it('lists, detects and reads pinned live records through strict consumer schemas', async () => {
    const { host, http } = context();
    expect(await detectRegistrySourceV1({ http }, sourceUrl)).toMatchObject({ format: 'acp-registry', kinds: ['agent'], itemCount: 4 });
    expect(await host.execute('registries.items.list', { kind: 'agent', sourceIds: ['builtin:acp-registry'], query: 'goose' })).toMatchObject({ pages: [{ status: { state: 'ok' }, items: [{ itemId: 'goose' }] }] });
    const response = await host.fetchRequest({ op: 'read', kind: 'agent', sourceId: 'builtin:acp-registry', itemId: 'goose', version: '1.54.0' });
    expect(response.op).toBe('read');
    if (response.op !== 'read') throw new Error('Missing read');
    expect(RegistryItemV1Schema.parse(response.item)).toMatchObject({ summary: { version: '1.54.0' }, payload: { kind: 'agent', agent: { distributions: { binary: {
      'linux-x64': { command: './goose', args: ['acp'], sha256: 'bf01cb6359f7a2b1acb54ca4827e1d059b18aabb3d2b75202e21066cfd3a3396' },
    } } } } });
    const read = (itemId: string, version?: string) => host.fetchRequest({ op: 'read', kind: 'agent', sourceId: 'builtin:acp-registry', itemId, ...(version ? { version } : {}) });
    expect(await read('claude-acp')).toMatchObject({ op: 'read', item: { payload: { agent: { distributions: { npm: { package: '@agentclientprotocol/claude-agent-acp', version: '0.89.1' } } } } } });
    expect(await read('fast-agent')).toMatchObject({ op: 'read', item: { payload: { agent: { distributions: { uv: { package: 'fast-agent-acp', version: '0.10.1', env: { FAST_AGENT_MODEL: 'codexplan' } } } } } } });
    expect(await read('goose', '1.53.0')).toMatchObject({ op: 'error', status: { state: 'invalid_source' } });
  });
  it('reports new envelope versions and keeps malformed entries visible without admitting executable declarations', async () => {
    expect(await context({ ...ACP_REGISTRY_V1_FIXTURE, version: '2.0.0' }).host.execute('registries.items.list', { kind: 'agent', sourceIds: ['builtin:acp-registry'] })).toMatchObject({ pages: [{ status: { state: 'newer_format', found: '2.0.0' } }] });
    const value = { version: '1.0.0', agents: [{ ...ACP_REGISTRY_V1_FIXTURE.agents[0], distribution: { npx: { package: 'package@latest' } } }, ACP_REGISTRY_V1_FIXTURE.agents[1]] };
    expect(await context(value).host.execute('registries.items.list', { kind: 'agent', sourceIds: ['builtin:acp-registry'] })).toMatchObject({ pages: [{ status: { state: 'ok' }, items: [{ itemId: 'claude-acp', problem: { code: 'unsupported_entry', reason: 'distribution' } }, { itemId: 'fast-agent' }] }] });
    expect(await context(value).host.fetchRequest({ op: 'read', kind: 'agent', sourceId: 'builtin:acp-registry', itemId: 'claude-acp' })).toMatchObject({ op: 'error', status: { state: 'invalid_source' } });
    const unpinned = { version: '1.0.0', agents: [{ ...ACP_REGISTRY_V1_FIXTURE.agents[2], distribution: {
      ...ACP_REGISTRY_V1_FIXTURE.agents[2]!.distribution, npx: { package: 'agent@latest' },
    } }] };
    expect(await context(unpinned).host.execute('registries.items.list', { kind: 'agent', sourceIds: ['builtin:acp-registry'] })).toMatchObject({ pages: [{ items: [{ problem: { code: 'unsupported_entry', reason: 'distribution' } }] }] });
  });
  it('checks updates without turning a corrupt existing entry into removal', async () => {
    const provenance = (itemId: string) => ({ sourceId: 'builtin:acp-registry', sourceUrl, format: 'acp-registry' as const, itemId, ref: { kind: 'version' as const, version: '0.1.0' }, importedAt: 1 });
    const { http } = context();
    expect(await acpRegistryAdapterV1.latest({ http }, [provenance('goose'), provenance('removed')])).toEqual(new Map([
      ['goose', { kind: 'version', version: '1.54.0' }], ['removed', 'removed'],
    ]));
    const corrupt = context({ version: '1.0.0', agents: [{ ...ACP_REGISTRY_V1_FIXTURE.agents[2], version: null }] });
    expect((await acpRegistryAdapterV1.latest({ http: corrupt.http }, [provenance('goose')])).get('goose')).toMatchObject({ status: { state: 'invalid_source' } });
  });
});
