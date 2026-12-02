import { describe, expect, it } from 'vitest';
import { createRegistryHostV1 } from '../registryHostV1.js';
import { RegistryFetchResponseV1Schema } from '../registryRpcV1.js';
import type { RegistrySourceDescriptorV1 } from '../registrySourcesV1.js';
import type { RegistryHttpV1 } from './registryFormatAdapterV1.js';

const firstCommit = '1'.repeat(40);
const nextCommit = '2'.repeat(40);
const repository = 'https://github.com/example/designs';
const api = 'https://api.github.com/repos/example/designs';
const raw = 'https://raw.githubusercontent.com/example/designs';
const url = `${repository}/blob/main/systems/base/DESIGN.md`;
const success = <T>(value: T) => ({ ok: true as const, value, fetchedAt: 1 });
const missing = { ok: false as const, status: { state: 'unreachable' as const } };

function fixture() {
  let head = firstCommit;
  const jsonReads: string[] = [];
  const textReads: string[] = [];
  const files = {
    'DESIGN.md': '# Base\n\nUse a neutral surface.',
    'tokens.css': ':root { --surface: #fff; }',
    'manifest.json': '{"name":"Base tokens","description":"An internal Design System","license":"MIT"}',
  };
  const tree = [
    { path: 'systems/base', type: 'tree', mode: '040000', sha: 'a'.repeat(40) },
    ...Object.keys(files).map(path => ({
      path: `systems/base/${path}`, type: 'blob', mode: '100644', sha: 'b'.repeat(40),
    })),
  ];
  const http: RegistryHttpV1 = {
    async getJson(request) {
      jsonReads.push(request);
      if (request === `${api}/commits/main`) return success({ sha: head });
      if (request === `${api}/git/trees/${firstCommit}?recursive=1`) return success({ sha: 'c'.repeat(40), tree });
      if (request === `${api}/git/trees/${nextCommit}?recursive=1`) return success({ sha: 'd'.repeat(40), tree: [] });
      if (request === api) return success({ name: 'designs' });
      return missing;
    },
    async getText(request) {
      textReads.push(request);
      const file = (Object.keys(files) as (keyof typeof files)[]).find(path => request === `${raw}/${firstCommit}/systems/base/${path}`);
      return file ? success(files[file]) : missing;
    },
    async getBytes() { throw new Error('Unexpected byte read'); },
  };
  const source = {
    id: 'designs', title: 'Systems', format: 'design-md', kinds: ['designSystem'], url,
    enabled: true, addedAt: 0, origin: { kind: 'user' }, removable: true,
  } satisfies RegistrySourceDescriptorV1;
  const host = createRegistryHostV1({ host: 'node', http, readSources: async () => [source] });
  return { host, source, jsonReads, textReads, files, moveBranch: () => { head = nextCommit; } };
}

describe('Design System GitHub Registry', () => {
  it('only probes Design on explicit demand and retains the preview commit during import', async () => {
    const { host, source, jsonReads, textReads, files, moveBranch } = fixture();
    await host.execute('registries.sources.list', {});
    await host.execute('registries.sources.list', { kind: 'skill' });
    expect([...jsonReads, ...textReads]).toEqual([]);
    await expect(host.execute('registries.sources.detect', { url: repository })).resolves.toMatchObject({
      detected: { format: 'git', kinds: ['skill'] },
    });
    expect(jsonReads.some(path => path.includes('/commits/') || path.includes('/git/trees/'))).toBe(false);
    await expect(host.execute('registries.sources.detect', { url, kind: 'designSystem' })).resolves.toMatchObject({
      detected: { format: 'design-md', kinds: ['designSystem'], itemCount: 1 },
    });

    const list = RegistryFetchResponseV1Schema.parse(await host.fetchRequest({ op: 'list', sourceId: source.id, kind: 'designSystem' }));
    if (list.op !== 'list') throw new Error('Expected Design list');
    expect(list.page.items).toMatchObject([{ itemId: '', version: firstCommit }]);
    moveBranch();
    jsonReads.length = 0;
    textReads.length = 0;
    const read = RegistryFetchResponseV1Schema.parse(await host.fetchRequest({
      op: 'read', sourceId: source.id, kind: 'designSystem', itemId: '', version: firstCommit,
    }));
    expect(read).toMatchObject({
      op: 'read',
      item: {
        summary: { title: 'Base tokens', license: 'MIT', version: firstCommit },
        payload: {
          kind: 'designSystem', state: 'ready', itemId: '',
          ref: { kind: 'gitTree', repo: repository, path: 'systems/base', commit: firstCommit },
          designMarkdown: files['DESIGN.md'], tokensCss: files['tokens.css'],
        },
      },
    });
    expect(jsonReads.filter(path => path.includes('/commits/'))).toEqual([]);
    expect(textReads.filter(path => !path.includes(`/${firstCommit}/`))).toEqual([]);
    if (read.op !== 'read') throw new Error('Expected Design read');
    expect(RegistryFetchResponseV1Schema.safeParse({
      ...read, item: { ...read.item, summary: { ...read.item.summary, itemId: 'other' } },
    }).success).toBe(false);
  });

  it('returns an unsupported layout on explicit demand instead of falling back to skills', async () => {
    const { host, moveBranch } = fixture();
    moveBranch();
    await expect(host.execute('registries.sources.detect', { url, kind: 'designSystem' })).resolves.toEqual({
      detected: { unsupported: 'unknown_format' },
    });
  });
});
