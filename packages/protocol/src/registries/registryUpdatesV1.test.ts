import { createActionExecuteFailureError } from '../actions/actionExecutionResult.js';
import { describe, expect, it } from 'vitest';
import { z } from 'zod/mini';
import { checkRegistryUpstreamV1, compareRegistryContentRefV1, registryUpstreamEqualV1, RegistryUpdateCheckResultV1Schema } from './registryUpdatesV1.js';
import { RegistryItemV1Schema, RegistryProvenanceV1Schema, type RegistryContentRefV1 } from './registryItemsV1.js';
import { githubRegistryAdapterV1 } from './formats/github.js';
import type { RegistryHttpV1 } from './formats/registryFormatAdapterV1.js';
import type { RegistrySourceDescriptorV1 } from './registrySourcesV1.js';
import { acpRegistryAdapterV1 } from './formats/acpRegistry.js';
import { ACP_REGISTRY_V1_FIXTURE } from './formats/fixtures/acpRegistryV1Fixture.js';
import { claudeMarketplaceRegistryAdapterV1 } from './formats/claudeMarketplace.js';
import { composeCatalogRegistryAdapterV1 } from './formats/composeCatalog.js';
import { computeGitBlobShaV1 } from './registryGitTreeV1.js';
import type { RegistrySourceStatusV1 } from './registryListV1.js';
import { happierCatalogRegistryAdapterV1 } from './formats/happierCatalog.js';
import { normalizeComposeTemplateV1 } from './formats/composeTemplateNormalizationV1.js';
import { createRegistryHostV1, type RegistryHostDepsV1 } from './registryHostV1.js';
import { RegistryPackagedSourceDescriptorV1Schema } from './registrySourcesV1.js';
import { REGISTRY_ACTION_INPUT_SCHEMAS_V1, registryCopyUpdateKeyV1 } from './registryActionsV1.js';
import { deriveMarketplaceSourceId } from '../marketplace/marketplaceSourceRegistryV1.js';
import { checkRegistryAppUpdatesV1 } from './registryUpdatesV1.js';
import { createRegistryUpdateCheck, type RegistryUpdateTrackerV1 } from './updates/registryUpdateCheckV1.js';

it.each([false, true])('checks both installed faces of a custom catalog listing through its daemon when browser HTTP rejects (admitted=%s)', async admitted => {
  const url = 'https://127.0.0.1:43985/catalog.json';
  const id = deriveMarketplaceSourceId(url);
  const source = { id, title: 'QA Themes local fixture', url, format: 'happier-catalog', kinds: ['theme'],
    enabled: true, addedAt: 0, origin: { kind: 'user' }, removable: true } satisfies RegistrySourceDescriptorV1;
  const itemId = 'qa-live3-neutral';
  const includes = [{ key: 'light', label: 'Neutral Light', mode: 'light' },
    { key: 'dark', label: 'Neutral Dark', mode: 'dark' }];
  const catalog = {
    source: { id, title: '127.0.0.1', kind: 'user', sourceUrl: url },
    freshness: { state: 'fresh', fetchedAtMs: null },
    entries: [], picks: [], diagnostics: [],
    themes: [{ itemId, title: 'QA Neutral Pair', version: '2.0.0', listing: { includes, license: 'CC0-1.0' },
      contentUrl: 'https://127.0.0.1:43985/face-bodies.json' }],
  };
  const unexpectedRead = async (): Promise<never> => { throw new Error('Unexpected content read'); };
  const daemonReads: string[] = [];
  const daemon = createRegistryHostV1({ host: 'node', readSources: async () => [source], http: {
    getText: unexpectedRead, getBytes: unexpectedRead,
    async getJson(requestUrl) {
      daemonReads.push(requestUrl);
      if (requestUrl !== url) return unexpectedRead();
      return { ok: true, value: catalog, fetchedAt: 1 };
    },
  } });
  const provenance = { sourceId: id, sourceUrl: url, format: source.format, itemId,
    ref: { kind: 'version' as const, version: '1.0.0' }, importedAt: 1 };
  const keys = ['11111111-1111-4111-8111-000000000000', '11111111-1111-4111-8111-000000000001'];
  const deps: RegistryHostDepsV1 = {
    host: 'web' as const, readSources: async () => [source],
    readThemeUpdateItems: async () => keys.map(key => ({ key, provenance })),
    http: { getText: unexpectedRead, getBytes: unexpectedRead,
      async getJson() { throw new TypeError('Failed to fetch'); } },
    ...(admitted ? { admitSource: async () => ({ http: deps.http }) } : {}),
  };
  const host = createRegistryHostV1({ ...deps, daemonFetch: request => daemon.fetchRequest(request) });
  const control = await host.execute('registries.items.read', { kind: 'theme', sourceId: id, itemId });
  expect(control).toMatchObject({ item: { payload: { kind: 'theme', state: 'listing', version: '2.0.0' } } });
  daemonReads.length = 0;

  const demand = { kind: 'theme', keys };
  await expect(host.execute('registries.updates.check', demand)).resolves.toMatchObject({
    results: keys.map(key => ({ kind: 'theme', key, upstream: {
      state: 'update_available', latest: { kind: 'version', version: '2.0.0' },
    } })),
  });
  expect(daemonReads).toEqual([url]);

  await expect(createRegistryHostV1(deps).execute('registries.updates.check', demand)).resolves.toMatchObject({
    results: keys.map(key => ({ kind: 'theme', key, upstream: { state: 'unchecked', reason: { state: 'needs_machine' } },
      sourceId: id, sourceTitle: source.title })),
  });
});

const commit = '1'.repeat(40), next = '2'.repeat(40);
const source: RegistrySourceDescriptorV1 = { id: 'repo', title: 'Repo', format: 'git', kinds: ['skill'],
  url: 'https://github.com/a/b', ref: 'release', path: 'skills', token: { secretRef: 'private-token' },
  enabled: true, addedAt: 0, origin: { kind: 'user' }, removable: true };

function fixture() {
  let head = commit, subtree: string | null = 'subtree';
  const calls: { url: string; sourceId?: string; token?: string }[] = [];
  const unused = async (): Promise<never> => { throw new Error('Unexpected HTTP method'); };
  const http: RegistryHttpV1 = {
    async getJson(url, options) {
      calls.push({ url, sourceId: options?.source?.id, token: options?.source?.token?.secretRef });
      return { ok: true, fetchedAt: 1, value: url.includes('/commits/') ? { sha: head } : { sha: 'root', tree: subtree ? [
        { path: 'skills/review', type: 'tree', mode: '040000', sha: subtree },
        { path: 'skills/review/SKILL.md', type: 'blob', mode: '100644', sha: 'blob', size: 1 },
      ] : [] } };
    },
    getText: async () => ({ ok: true, fetchedAt: 1, value: '# Review\n' }), getBytes: unused,
  };
  return { http, calls, move: (sha: string, tree: string | null) => { head = sha; subtree = tree; } };
}
async function imported(http: RegistryHttpV1) {
  const item = await githubRegistryAdapterV1.read({ http }, { source, kind: 'skill', itemId: 'review' });
  return { ...RegistryProvenanceV1Schema.parse({ sourceId: source.id, format: source.format, sourceUrl: source.url,
    itemId: item.summary.itemId, ref: item.payload.skill.ref, importedAt: item.fetchedAt }), ref: item.payload.skill.ref };
}

async function appFixture() {
  const appSource: RegistrySourceDescriptorV1 = { ...source, id: 'apps', format: 'coolify-templates', kinds: ['app'],
    url: 'https://github.com/example/apps', path: undefined, ref: undefined };
  let head = commit, body = 'services:\n  web:\n    image: nginx:1\n', present = true, ignored = false;
  let failure: Exclude<RegistrySourceStatusV1, { state: 'ok' }> | undefined;
  const calls: { method: 'json' | 'text'; url: string }[] = [];
  const http: RegistryHttpV1 = {
    getJson: async (url, options) => {
      calls.push({ method: 'json', url });
      expect(options?.source?.token).toEqual(appSource.token);
      if (failure) return { ok: false, status: failure };
      return { ok: true, fetchedAt: 1, value: url.includes('/commits/') ? { sha: head }
        : url.includes('/git/trees/') ? { truncated: false, tree: present ? [{ path: 'templates/compose/web.yaml',
          mode: '100644', type: 'blob', sha: computeGitBlobShaV1(new TextEncoder().encode(body)) }] : [] }
        : { ...Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`other-${i}`, { compose: 'invalid-base64' }])),
          web: { slogan: 'Web app', compose: 'invalid-base64', ...(ignored ? { ignore: true } : {}) } } };
    },
    getText: async url => { calls.push({ method: 'text', url }); return { ok: true, fetchedAt: 1, value: body }; },
    getBytes: async () => { throw new Error('Updates must not fetch image or body bytes'); },
  };
  const selected = RegistryItemV1Schema.parse(await composeCatalogRegistryAdapterV1.read({ http }, { source: appSource, kind: 'app', itemId: 'web', version: commit }));
  if (selected.payload.kind !== 'app') throw new Error('Expected selected app');
  const provenance = RegistryProvenanceV1Schema.parse({ sourceId: appSource.id, sourceUrl: appSource.url, format: appSource.format,
    itemId: selected.summary.itemId, ref: selected.payload.ref, importedAt: selected.fetchedAt });
  calls.length = 0;
  return { appSource, http, calls, provenance,
    move: (value: string) => { head = next; body = value; },
    remove: () => { present = false; }, ignore: () => { ignored = true; },
    fail: (status: Exclude<RegistrySourceStatusV1, { state: 'ok' }>) => { failure = status; } };
}

describe('registry upstream content observations', () => {
  it('admits each selected update source once for all of its upstream reads', async () => {
    const f = fixture();
    const provenance = await imported(f.http);
    f.move(next, 'next-tree');
    f.calls.length = 0;
    const admitted: string[] = [];
    const forbidden = async (): Promise<never> => { throw new Error('Unadmitted upstream transport'); };
    const result = await checkRegistryUpstreamV1({ http: { getJson: forbidden, getText: forbidden, getBytes: forbidden } }, {
      sources: [source], items: [{ key: 'skill', provenance }],
      admitSource: async selected => { admitted.push(selected.id); return { http: f.http }; },
    });
    expect(result.get('skill')).toMatchObject({ state: 'update_available', latest: { commit: next } });
    expect(admitted).toEqual([source.id]);
    expect(f.calls).toHaveLength(2);
  });

  it('admits exact Environment app demand but never caller provenance or a broad app scan', () => {
    const schema = REGISTRY_ACTION_INPUT_SCHEMAS_V1['registries.updates.check'];
    const input = { kind: 'app', environments: [{ environmentId: 'environment', expectedRevision: 3 }] };
    expect(schema.safeParse(input).success).toBe(true);
    for (const invalid of [{ kind: 'app' }, { kind: 'app', keys: ['environment'] },
      { ...input, provenance: {} }, { ...input, url: 'https://untrusted.example' },
      { ...input, environments: [{ ...input.environments[0], ref: { kind: 'version', version: '1' } }] }]) {
      expect(schema.safeParse(invalid).success).toBe(false);
    }
    expect(schema.safeParse({ kind: 'skill', keys: ['skill'] }).success).toBe(true);
  });

  it('resolves only demanded instantiated Environments before canonical upstream acquisition', async () => {
    const f = await appFixture();
    const templateRef = { sourceId: f.appSource.id, itemId: f.provenance.itemId, version: commit, ref: f.provenance.ref };
    const definition = { kind: 'stored' as const, contentRevision: 2, composeDigest: `sha256:${'a'.repeat(64)}` };
    const opened: string[] = [];
    // This port is the authorized Environment transport boundary. Source parsing,
    // exact admission, finite grouping and comparison remain the production owners.
    const readEnvironment = async (environmentId: string) => {
      opened.push(environmentId);
      expect(f.calls).toEqual([]);
      return { environment: { id: environmentId, revision: 3 }, content: { definition,
        ...(environmentId === 'plain' ? {} : { template: { templateRef, definition } }) } };
    };
    const result = await checkRegistryAppUpdatesV1({ http: f.http }, {
      environments: [{ environmentId: 'selected', expectedRevision: 3 }, { environmentId: 'plain', expectedRevision: 3 }],
      readEnvironment, readSources: async () => [f.appSource],
    });
    expect(opened).toEqual(['selected', 'plain']);
    expect(result.results).toEqual([{ kind: 'app', key: 'selected', upstream: { state: 'current', latest: f.provenance.ref } }]);
    expect(f.calls.filter(call => call.url.includes('/commits/'))).toHaveLength(1);
    expect(f.calls.every(call => call.method === 'json')).toBe(true);
  });

  it('refuses stale Environment baselines while checking reloaded contributors', async () => {
    const f = await appFixture();
    const definition = { kind: 'stored' as const, contentRevision: 2, composeDigest: `sha256:${'a'.repeat(64)}` };
    const templateRef = { sourceId: f.appSource.id, itemId: f.provenance.itemId, version: commit, ref: f.provenance.ref,
      expectedContributorOccurrenceId: 'previous-occurrence' };
    const appSource: RegistrySourceDescriptorV1 = { ...f.appSource, origin: { kind: 'plugin', pluginId: 'apps', localId: 'apps',
      suppliers: [], contributor: { occurrenceId: 'current-occurrence', pluginVersion: '1' } } };
    const result = await checkRegistryAppUpdatesV1({ http: f.http }, {
      environments: ['stale', 'replaced'].map(environmentId => ({ environmentId, expectedRevision: 3 })),
      readEnvironment: async environmentId => ({ environment: { id: environmentId, revision: environmentId === 'stale' ? 4 : 3 },
        content: { definition, template: { templateRef, definition } } }), readSources: async () => [appSource],
    });
    expect(result.results).toHaveLength(2);
    expect(result.results.find(item => item.key === 'stale')?.upstream.state).toBe('unchecked');
    expect(result.results.find(item => item.key === 'replaced')?.upstream).toMatchObject({ state: 'current', latest: f.provenance.ref });
    expect(f.calls.some(call => call.url.includes('/commits/'))).toBe(true);
    const edited = await checkRegistryAppUpdatesV1({ http: f.http }, {
      environments: [{ environmentId: 'edited', expectedRevision: 3 }],
      readEnvironment: async id => ({ environment: { id, revision: 3 }, content: {
        definition: { ...definition, contentRevision: 4 }, template: { templateRef, definition } } }),
      readSources: async () => [f.appSource],
    });
    expect(edited.results[0]?.upstream.state).toBe('current');
  });

  it('projects the strict unchecked result for schema consumers without admitting a successful source reason', () => {
    expect(() => z.toJSONSchema(RegistryUpdateCheckResultV1Schema)).not.toThrow();
    const result = { checkedAt: 1, results: [{ kind: 'skill', key: 'item', upstream: { state: 'unchecked', reason: { state: 'rate_limited' } } }] };
    expect(RegistryUpdateCheckResultV1Schema.parse(result)).toEqual(result);
    expect(RegistryUpdateCheckResultV1Schema.safeParse({ ...result, results: [{ ...result.results[0],
      upstream: { state: 'unchecked', reason: { state: 'ok', fetchedAt: 1 } } }] }).success).toBe(false);
  });

  it('compares content identity and registry version strings without guessing semver ordering', () => {
    const current: RegistryContentRefV1 = { kind: 'gitTree', repo: source.url, path: 'skills/review', commit, treeSha: 'subtree' };
    expect(compareRegistryContentRefV1(current, { ...current, commit: next })).toBe('current');
    expect(compareRegistryContentRefV1(current, { ...current, treeSha: 'changed' })).toBe('update_available');
    expect(compareRegistryContentRefV1(current, 'removed')).toBe('removed_from_source');
    expect(compareRegistryContentRefV1({ kind: 'version', version: '2026.10' }, { kind: 'version', version: '2026.9' })).toBe('update_available');
    expect(compareRegistryContentRefV1({ kind: 'version', version: 'v1' }, { kind: 'version', version: 'v1' })).toBe('current');
    expect(registryUpstreamEqualV1({ state: 'current', latest: current }, { latest: { ...current }, state: 'current' })).toBe(true);
    expect(registryUpstreamEqualV1({ state: 'current', latest: current }, { state: 'current', latest: { ...current, commit: next } })).toBe(false);
    expect(registryUpstreamEqualV1(undefined, { state: 'current' })).toBe(false);
  });

  it('compares selected app content digests and strict observation identity', () => {
    const current: RegistryContentRefV1 = { kind: 'content', digest: `sha256:${'1'.repeat(64)}` };
    const changed: RegistryContentRefV1 = { kind: 'content', digest: `sha256:${'2'.repeat(64)}` };
    const observation = { state: 'current' as const, latest: current };
    expect(compareRegistryContentRefV1(current, { ...current })).toBe('current');
    expect(registryUpstreamEqualV1(observation, { ...observation, latest: { ...current } })).toBe(true);
    expect(compareRegistryContentRefV1(current, changed)).toBe('update_available');
    expect(registryUpstreamEqualV1(observation, { state: 'update_available', latest: changed })).toBe(false);
    expect(registryUpstreamEqualV1(observation, { ...observation, latest: changed })).toBe(false);
    expect(compareRegistryContentRefV1(current, 'removed')).toBe('removed_from_source');
    expect(compareRegistryContentRefV1(current, { kind: 'version', version: current.digest })).toBe('update_available');
    expect(RegistryUpdateCheckResultV1Schema.parse({ checkedAt: 1, results: [{ kind: 'app', key: 'environment', upstream: observation }] }))
      .toEqual({ checkedAt: 1, results: [{ kind: 'app', key: 'environment', upstream: observation }] });
  });

  it('checks the configured branch once and skips the tree when the imported commit is still current', async () => {
    const f = fixture(), provenance = await imported(f.http); f.calls.length = 0;
    const result = await checkRegistryUpstreamV1({ http: f.http }, { sources: [source], items: [
      { key: 'first', provenance }, { key: 'second', provenance },
    ] });
    expect(result.get('first')).toEqual({ state: 'current', latest: provenance.ref });
    expect(result.get('second')).toEqual(result.get('first'));
    expect(f.calls).toEqual([{ url: 'https://api.github.com/repos/a/b/commits/release', sourceId: source.id, token: 'private-token' }]);
  });

  it('checks only the selected app pointers and distinguishes unchanged content, changes and removal without body reads', async () => {
    const f = await appFixture();
    const sources = [f.appSource, ...Array.from({ length: 1000 }, (_, i) => ({ ...source, id: `unrelated-${i}` }))];
    const check = () => checkRegistryUpstreamV1({ http: f.http }, { sources, items: [{ key: 'environment', provenance: f.provenance }] });
    expect((await check()).get('environment')).toMatchObject({ state: 'current' });
    expect(f.calls).toHaveLength(3);
    expect(f.calls.every(call => call.method === 'json' && call.url.includes('/example/apps/'))).toBe(true);
    f.calls.length = 0;
    f.move('services:\n  web:\n    image: nginx:1\n');
    expect((await check()).get('environment')).toMatchObject({ state: 'current', latest: { kind: 'gitTree', commit: next } });
    f.move('services:\n  web:\n    image: nginx:2\n');
    expect((await check()).get('environment')).toMatchObject({ state: 'update_available', latest: { kind: 'gitTree', commit: next } });
    f.remove();
    expect((await check()).get('environment')).toEqual({ state: 'removed_from_source' });
    f.ignore();
    expect((await check()).get('environment')).toEqual({ state: 'removed_from_source' });
    expect(f.calls.every(call => call.method === 'json' && call.url.includes('/example/apps/'))).toBe(true);
  });

  it('keeps disabled, retired and failed app sources unchecked instead of claiming current or removal', async () => {
    const f = await appFixture();
    const items = [{ key: 'environment', provenance: f.provenance }];
    for (const sources of [[], [{ ...f.appSource, enabled: false }]]) {
      expect((await checkRegistryUpstreamV1({ http: f.http }, { sources, items })).get('environment'))
        .toEqual({ state: 'unchecked', reason: { state: 'invalid_source' } });
    }
    expect(f.calls).toEqual([]);
    for (const state of ['auth_failed', 'unreachable'] as const) {
      f.fail({ state });
      expect((await checkRegistryUpstreamV1({ http: f.http }, { sources: [f.appSource], items })).get('environment'))
        .toEqual({ state: 'unchecked', reason: { state } });
    }
    expect(f.calls.every(call => call.method === 'json')).toBe(true);
  });

  it('checks exact HTTP app demand by selected raw content without decoding or fetching unrelated bodies', async () => {
    const appSource: RegistrySourceDescriptorV1 = { ...source, id: 'http-apps', format: 'coolify-templates', kinds: ['app'],
      url: 'https://apps.example/service-templates.json', path: undefined, ref: undefined };
    let body = 'services:\n  web:\n    image: nginx:1\n';
    let present = true;
    let bodyFailure: Exclude<RegistrySourceStatusV1, { state: 'ok' }> | undefined;
    const calls: { method: 'json' | 'text'; url: string }[] = [];
    const http: RegistryHttpV1 = {
      getJson: async (url, options) => {
        calls.push({ method: 'json', url });
        expect(url).toBe(appSource.url);
        expect(options?.source?.token).toEqual(appSource.token);
        return { ok: true, fetchedAt: 1, value: {
          ...Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`unrelated-${i}`, { compose: 'invalid-base64' }])),
          ...(present ? { web: { slogan: 'Web app', compose: 'invalid-base64' } } : {}),
        } };
      },
      getText: async (url, options) => {
        calls.push({ method: 'text', url });
        expect(url).toBe('https://apps.example/compose/web.yaml');
        expect(options?.source?.token).toEqual(appSource.token);
        return bodyFailure ? { ok: false, status: bodyFailure } : { ok: true, fetchedAt: 1, value: body };
      },
      getBytes: async () => { throw new Error('Updates fetched image or body bytes'); },
    };
    const host = createRegistryHostV1({ host: 'node', http, readSources: async () => [appSource] });
    const selected = await host.fetchRequest({ op: 'read', sourceId: appSource.id, kind: 'app', itemId: 'web' });
    if (selected.op !== 'read' || selected.item.payload.kind !== 'app' || selected.item.payload.state !== 'ready') throw new Error('Expected admitted HTTP app');
    const templateRef = { sourceId: appSource.id, itemId: 'web', version: selected.item.summary.version!, ref: selected.item.payload.ref };
    const check = async () => {
      calls.length = 0;
      return checkRegistryAppUpdatesV1({ http }, {
        environments: ['first', 'second'].map(environmentId => ({ environmentId, expectedRevision: 3 })),
        readEnvironment: async id => ({ environment: { id, revision: 3 }, content: { template: { templateRef } } }),
        readSources: async () => [appSource, ...Array.from({ length: 1000 }, (_, i) => ({ ...source, id: `unrelated-${i}` }))],
      });
    };
    const current = await check();
    expect(current.results.map(result => result.upstream)).toEqual([
      { state: 'current', latest: templateRef.ref }, { state: 'current', latest: templateRef.ref },
    ]);
    expect(calls).toEqual([{ method: 'json', url: appSource.url }, { method: 'text', url: 'https://apps.example/compose/web.yaml' }]);
    // A finite check compares raw bytes, without trying to normalize a newly
    // authored body before the person selects and reviews that replacement.
    body = 'services: [';
    expect((await check()).results.every(result => result.upstream.state === 'update_available')).toBe(true);
    expect(calls).toHaveLength(2);
    bodyFailure = { state: 'auth_failed' };
    expect((await check()).results.map(result => result.upstream)).toEqual([
      { state: 'unchecked', reason: bodyFailure }, { state: 'unchecked', reason: bodyFailure },
    ]);
    expect(calls).toHaveLength(2);
    present = false;
    expect((await check()).results.map(result => result.upstream)).toEqual([
      { state: 'removed_from_source' }, { state: 'removed_from_source' },
    ]);
    expect(calls).toEqual([{ method: 'json', url: appSource.url }]);
  });

  it('checks inline app content from one acquisition without admitting malformed unrelated descriptors', async () => {
    const appSource: RegistrySourceDescriptorV1 = { ...source, id: 'inline-apps', format: 'happier-catalog', kinds: ['app'],
      url: 'https://apps.example/catalog.json' };
    const app = normalizeComposeTemplateV1({ document: 'services:\n  web:\n    image: nginx:1\n', title: 'Web' }).app;
    const catalog: { schemaVersion: number; apps: unknown[] } = { schemaVersion: 1, apps: [{ itemId: 'web', app }, ...Array.from({ length: 1000 }, (_, i) => ({
      itemId: `unrelated-${i}`, app: { notAnApp: true },
    }))] };
    let requests = 0;
    const http: RegistryHttpV1 = { getJson: async (url, options) => {
      ++requests;
      expect(url).toBe(appSource.url); expect(options?.source?.token).toEqual(appSource.token);
      return { ok: true, value: catalog, fetchedAt: 1 };
    }, getText: async () => { throw new Error('Unexpected app body fanout'); }, getBytes: async () => { throw new Error('Unexpected image read'); } };
    const selected = RegistryItemV1Schema.parse(await happierCatalogRegistryAdapterV1.read({ http }, { source: appSource, kind: 'app', itemId: 'web' }));
    if (selected.payload.kind !== 'app') throw new Error('Expected app');
    const provenance = RegistryProvenanceV1Schema.parse({ sourceId: appSource.id, sourceUrl: appSource.url, format: appSource.format,
      itemId: 'web', ref: selected.payload.ref, importedAt: 1 });
    const check = async () => {
      requests = 0;
      const result = await checkRegistryUpstreamV1({ http }, { sources: [appSource], items: [{ key: 'environment', provenance }] });
      expect(requests).toBe(1);
      return result.get('environment');
    };
    expect(await check()).toMatchObject({ state: 'current', latest: selected.payload.ref });
    catalog.apps[0] = { itemId: 'web', app: { ...app, title: 'Changed' } };
    expect(await check()).toMatchObject({ state: 'update_available', latest: { kind: 'content' } });
    catalog.apps.shift();
    expect(await check()).toEqual({ state: 'removed_from_source' });
    catalog.apps.unshift({ itemId: 'web', app, unexpected: true });
    expect(await check()).toEqual({ state: 'unchecked', reason: { state: 'invalid_source' } });
    const review = RegistryItemV1Schema.parse(await happierCatalogRegistryAdapterV1.read({ http }, { source: appSource, kind: 'app', itemId: 'web' }));
    expect(review.payload).toMatchObject({ kind: 'app', state: 'needs_review', ref: { kind: 'content' } });
    expect(review.payload).not.toHaveProperty('app');
    catalog.apps[0] = { itemId: 'web', app: { notAnApp: true } };
    expect(await check()).toEqual({ state: 'unchecked', reason: { state: 'invalid_source' } });
    catalog.apps[0] = { itemId: 'web', app };
    catalog.apps.push({ itemId: 'web', app });
    expect(await check()).toEqual({ state: 'unchecked', reason: { state: 'invalid_source' } });
    catalog.apps.pop();
    const mixed = await checkRegistryUpstreamV1({ http }, { sources: [appSource], items: [
      { key: 'healthy', provenance }, { key: 'malformed', provenance: { ...provenance, itemId: 'unrelated-0' } },
    ] });
    expect(mixed.get('healthy')).toMatchObject({ state: 'current' });
    expect(mixed.get('malformed')).toEqual({ state: 'unchecked', reason: { state: 'invalid_source' } });
  });

  it('compares package pins by content and package identity across supplier reloads', () => {
    const packageContent = { pluginId: 'com.example.apps', pluginVersion: '1.0.0', occurrenceId: 'occurrence-1', path: 'apps/catalog.json' };
    const ref: RegistryContentRefV1 = { kind: 'packageContent', ...packageContent, digest: `sha256:${'1'.repeat(64)}` };
    expect(compareRegistryContentRefV1(ref, { ...ref })).toBe('current');
    expect(registryUpstreamEqualV1({ state: 'current', latest: ref }, { state: 'current', latest: { ...ref } })).toBe(true);
    expect(compareRegistryContentRefV1(ref, { ...ref, digest: `sha256:${'2'.repeat(64)}` })).toBe('update_available');
    expect(compareRegistryContentRefV1(ref, { ...ref, occurrenceId: 'replacement' })).toBe('current');
    expect(registryUpstreamEqualV1({ state: 'current', latest: ref }, { state: 'current', latest: { ...ref, occurrenceId: 'replacement' } })).toBe(true);
    for (const changed of [{ ...ref, pluginId: 'other.apps' }, { ...ref, pluginVersion: '2.0.0' },
      { ...ref, path: 'other/catalog.json' }, { ...ref, digest: `sha256:${'2'.repeat(64)}` }]) {
      expect(compareRegistryContentRefV1(ref, changed)).toBe('update_available');
      expect(registryUpstreamEqualV1({ state: 'current', latest: ref }, { state: 'current', latest: changed })).toBe(false);
    }
  });

  it('declines changed package source identity before fetching', async () => {
    const packageContent = { pluginId: 'com.example.apps', pluginVersion: '1.0.0', occurrenceId: 'occurrence-1', path: 'apps/catalog.json' };
    const ref: RegistryContentRefV1 = { kind: 'packageContent', ...packageContent, digest: `sha256:${'1'.repeat(64)}` };
    const provenance = RegistryProvenanceV1Schema.parse({ sourceId: 'com.example.apps/catalog', format: 'happier-catalog',
      itemId: 'web', ref, importedAt: 1 });
    const appSource: RegistrySourceDescriptorV1 = { id: provenance.sourceId, title: 'Apps', format: 'happier-catalog', kinds: ['app'],
      packageContent, enabled: true, addedAt: 0, removable: false,
      origin: { kind: 'plugin', pluginId: packageContent.pluginId, localId: 'catalog', suppliers: ['machine'] } };
    let requests = 0;
    const unexpected = async (): Promise<never> => { ++requests; throw new Error('Replaced package authority must not fetch'); };
    const http: RegistryHttpV1 = { getJson: unexpected, getText: unexpected, getBytes: unexpected };
    for (const replacement of [{ ...packageContent, pluginId: 'other.apps' },
      { ...packageContent, path: 'other/catalog.json' }]) {
      expect((await checkRegistryUpstreamV1({ http }, { sources: [{ ...appSource, packageContent: replacement }],
        items: [{ key: 'environment', provenance }] })).get('environment'))
        .toEqual({ state: 'unchecked', reason: { state: 'invalid_source' } });
    }
    expect(requests).toBe(0);
  });

  it('checks package observations through the admitted package reader with no HTTP or sibling descriptor reads', async () => {
    const source = RegistryPackagedSourceDescriptorV1Schema.parse({ id: 'com.example.apps/catalog', title: 'Apps', format: 'happier-catalog', kinds: ['app'],
      packageContent: { pluginId: 'com.example.apps', pluginVersion: '1.0.0', occurrenceId: 'occurrence-1', path: 'apps/catalog.json' },
      enabled: true, addedAt: 0, removable: false,
      origin: { kind: 'plugin', pluginId: 'com.example.apps', localId: 'catalog', suppliers: ['machine'] } });
    const app = normalizeComposeTemplateV1({ document: 'services:\n  web:\n    image: nginx:1\n', title: 'Web' }).app;
    const catalog: { schemaVersion: number; apps: unknown[] } = { schemaVersion: 1,
      apps: [{ itemId: 'web', app }, { itemId: 'broken', app: { notAnApp: true } }] };
    let reads = 0;
    const unexpected = async (): Promise<never> => { throw new Error('Package updates must not fetch HTTP'); };
    const http: RegistryHttpV1 = { getJson: unexpected, getText: unexpected, getBytes: unexpected };
    const packageContent = { read: async () => { ++reads; return { text: JSON.stringify(catalog), fetchedAt: 1 }; } };
    const host = createRegistryHostV1({ host: 'node', http, packageContent, readSources: async () => [source] });
    const selected = await host.fetchRequest({ op: 'read', sourceId: source.id, kind: 'app', itemId: 'web', version: '1.0.0' });
    if (selected.op !== 'read' || selected.item.payload.kind !== 'app') throw new Error('Expected packaged app');
    const provenance = RegistryProvenanceV1Schema.parse({ sourceId: source.id, format: source.format, itemId: 'web',
      ref: selected.item.payload.ref, importedAt: 1 });
    const check = async () => {
      reads = 0;
      const result = await checkRegistryUpstreamV1({ http, packageContent }, { sources: [source], items: [{ key: 'environment', provenance }] });
      expect(reads).toBe(1);
      return result.get('environment');
    };
    expect(await check()).toMatchObject({ state: 'current', latest: selected.item.payload.ref });
    source.packageContent = { ...source.packageContent, occurrenceId: 'replacement' };
    expect(await check()).toMatchObject({ state: 'current', latest: { occurrenceId: 'replacement' } });
    source.packageContent = { ...source.packageContent, pluginVersion: '2.0.0' };
    expect(await check()).toMatchObject({ state: 'update_available', latest: { pluginVersion: '2.0.0' } });
    source.packageContent = { ...source.packageContent, pluginVersion: '1.0.0' };
    catalog.apps[0] = { itemId: 'web', app: { ...app, title: 'Changed' } };
    expect(await check()).toMatchObject({ state: 'update_available', latest: { kind: 'packageContent', pluginVersion: '1.0.0' } });
    catalog.apps.shift();
    expect(await check()).toEqual({ state: 'removed_from_source' });
    expect((await checkRegistryUpstreamV1({ http }, { sources: [source], items: [{ key: 'environment', provenance }] })).get('environment'))
      .toEqual({ state: 'unchecked', reason: { state: 'needs_machine' } });
  });

  it('compares the imported subtree on a changed commit, and treats a missing SKILL.md as removal', async () => {
    const f = fixture(), provenance = await imported(f.http);
    const check = () => checkRegistryUpstreamV1({ http: f.http }, { sources: [source], items: [{ key: 'item', provenance }] });
    f.move(next, 'subtree');
    expect((await check()).get('item')).toMatchObject({ state: 'current', latest: { commit: next, treeSha: 'subtree' } });
    f.move(next, 'changed');
    expect((await check()).get('item')).toMatchObject({ state: 'update_available', latest: { treeSha: 'changed' } });
    f.move(next, null);
    expect((await check()).get('item')).toEqual({ state: 'removed_from_source' });
    const withoutSkill: RegistryHttpV1 = { ...f.http, getJson: async url => ({ ok: true, fetchedAt: 2,
      value: url.includes('/commits/') ? { sha: next } : { sha: 'root', tree: [{ path: 'skills/review', type: 'tree', mode: '040000', sha: 'changed' }] } }) };
    expect((await checkRegistryUpstreamV1({ http: withoutSkill }, { sources: [source], items: [{ key: 'item', provenance }] })).get('item'))
      .toEqual({ state: 'removed_from_source' });
  });

  it('keeps a failed or disabled source unchecked while another source succeeds', async () => {
    const f = fixture(), provenance = await imported(f.http);
    const healthy = { ...source, id: 'healthy', url: 'https://github.com/a/healthy' };
    const rateLimited: RegistryHttpV1 = { ...f.http, getJson: async (url, opts) => url.includes('/a/b/')
      ? { ok: false, status: { state: 'rate_limited', retryAt: 1000 } } : f.http.getJson(url, opts) };
    const result = await checkRegistryUpstreamV1({ http: rateLimited }, { sources: [source, healthy], items: [
      { key: 'limited', provenance }, { key: 'healthy', provenance: { ...provenance, sourceId: healthy.id, sourceUrl: healthy.url,
        ref: { ...provenance.ref, repo: healthy.url } } },
    ] });
    expect(result.get('limited')).toEqual({ state: 'unchecked', reason: { state: 'rate_limited', retryAt: 1000 } });
    expect(result.get('healthy')).toMatchObject({ state: 'current' });
    expect((await checkRegistryUpstreamV1({ http: f.http }, { sources: [{ ...source, enabled: false }],
      items: [{ key: 'disabled', provenance }] })).get('disabled')).toEqual({ state: 'unchecked', reason: { state: 'invalid_source' } });
  });

  it('does not convert cancellation into an unchecked result', async () => {
    const f = fixture(), provenance = await imported(f.http), controller = new AbortController();
    const reason = new TypeError('Account retired');
    const cancelled: RegistryHttpV1 = { ...f.http, getJson: async () => { controller.abort(reason); throw reason; } };
    await expect(checkRegistryUpstreamV1({ http: cancelled, signal: controller.signal }, {
      sources: [source], items: [{ key: 'item', provenance }],
    })).rejects.toBe(reason);
  });

  it('batches an ACP index with its source credential binding and treats only absent ids as removed', async () => {
    const acp: RegistrySourceDescriptorV1 = { ...source, id: 'private-acp', format: 'acp-registry', kinds: ['agent'],
      url: 'https://acp.example/registry.json' };
    const requests: string[] = [];
    const unused = async (): Promise<never> => { throw new Error('Unexpected HTTP request'); };
    const http: RegistryHttpV1 = { getJson: async (url, opts) => {
      requests.push(url); expect(opts?.source?.token).toEqual(acp.token);
      return { ok: true, fetchedAt: 1, value: ACP_REGISTRY_V1_FIXTURE };
    }, getText: unused, getBytes: unused };
    const item = await acpRegistryAdapterV1.read({ http }, { source: acp, kind: 'agent', itemId: 'goose' });
    const provenance = RegistryProvenanceV1Schema.parse({ sourceId: acp.id, sourceUrl: acp.url, format: acp.format,
      itemId: 'goose', ref: { kind: 'version', version: item.summary.version }, importedAt: item.fetchedAt });
    requests.length = 0;
    const result = await checkRegistryUpstreamV1({ http }, { sources: [acp], items: [
      { key: 'goose', provenance }, { key: 'gone', provenance: { ...provenance, itemId: 'gone' } },
    ] });
    expect(result.get('goose')).toEqual({ state: 'current', latest: provenance.ref });
    expect(result.get('gone')).toEqual({ state: 'removed_from_source' });
    expect(requests).toEqual([acp.url]);
  });

  it('retains the source branch and token receiver when skills.sh resolves a GitHub repository', async () => {
    const f = fixture(), original = await imported(f.http); f.calls.length = 0;
    const skillsSh: RegistrySourceDescriptorV1 = { ...source, format: 'skills-sh', url: 'https://skills.sh', path: undefined };
    const provenance = { ...original, format: skillsSh.format, sourceUrl: skillsSh.url, itemId: 'a/b/review' };
    expect((await checkRegistryUpstreamV1({ http: f.http }, { sources: [skillsSh], items: [{ key: 'skill', provenance }] })).get('skill'))
      .toMatchObject({ state: 'current' });
    expect(f.calls).toEqual([{ url: 'https://api.github.com/repos/a/b/commits/release', sourceId: source.id, token: 'private-token' }]);
  });

  it('starts independent GitHub repositories together in one skills.sh update check', async () => {
    const f = fixture();
    const original = await imported(f.http);
    f.calls.length = 0;
    const skillsSh: RegistrySourceDescriptorV1 = { ...source, format: 'skills-sh', url: 'https://skills.sh', path: undefined };
    const firstStarted = Promise.withResolvers<void>();
    const firstResponse = Promise.withResolvers<void>();
    const http: RegistryHttpV1 = { ...f.http, async getJson(url, options) {
      const request = f.http.getJson(url, options);
      if (url.includes('/a/b/')) {
        firstStarted.resolve();
        await firstResponse.promise;
      }
      return request;
    } };
    const items = ['a/b', 'c/d'].map(repo => ({ key: repo, provenance: {
      ...original, format: skillsSh.format, sourceUrl: skillsSh.url, itemId: `${repo}/review`,
      ref: { ...original.ref, repo: `https://github.com/${repo}` },
    } }));
    const pending = checkRegistryUpstreamV1({ http }, { sources: [skillsSh], items });
    await firstStarted.promise;
    const readsBeforeFirstResponse = [...f.calls];
    firstResponse.resolve();

    const result = await pending;
    expect(readsBeforeFirstResponse).toEqual(['a/b', 'c/d'].map(repo => ({
      url: `https://api.github.com/repos/${repo}/commits/release`, sourceId: skillsSh.id, token: 'private-token',
    })));
    expect(f.calls).toHaveLength(2);
    for (const { key, provenance } of items) {
      expect(result.get(key)).toEqual({ state: 'current', latest: provenance.ref });
    }
  });

  it('resolves a marketplace plugin branch without forwarding the catalog token', async () => {
    const market: RegistrySourceDescriptorV1 = { ...source, url: 'https://github.com/a/catalog', format: 'claude-marketplace', path: undefined, ref: 'catalog-main' };
    const calls: { url: string; credentialUrl?: string; hasToken: boolean }[] = [];
    const unused = async (): Promise<never> => { throw new Error('Unexpected HTTP request'); };
    const http: RegistryHttpV1 = { getJson: async (url, opts) => {
      calls.push({ url, credentialUrl: opts?.source?.url, hasToken: !!opts?.source?.token });
      return { ok: true, fetchedAt: 1, value: url.endsWith('/marketplace.json')
        ? { plugins: [{ name: 'remote', source: { source: 'github', repo: 'a/skills', ref: 'stable' } }] }
        : url.endsWith('/plugin.json') ? {} : url.includes('/commits/') ? { sha: commit }
          : { sha: 'root', tree: [{ path: 'skills/review', type: 'tree', mode: '040000', sha: 'subtree' },
            { path: 'skills/review/SKILL.md', type: 'blob', mode: '100644', sha: 'blob', size: 1 }] } };
    }, getText: async () => ({ ok: true, fetchedAt: 1, value: '# Review\n' }), getBytes: unused };
    const item = await claudeMarketplaceRegistryAdapterV1.read({ http }, { source: market, kind: 'skill', itemId: 'remote/skills/review' });
    const provenance = RegistryProvenanceV1Schema.parse({ sourceId: market.id, sourceUrl: market.url, format: market.format,
      itemId: item.summary.itemId, ref: item.payload.skill.ref, importedAt: item.fetchedAt });
    calls.length = 0;
    expect((await checkRegistryUpstreamV1({ http }, { sources: [market], items: [{ key: 'skill', provenance }] })).get('skill')).toMatchObject({ state: 'current' });
    expect(calls.map(call => call.url)).toEqual(['https://raw.githubusercontent.com/a/catalog/catalog-main/.claude-plugin/marketplace.json',
      'https://api.github.com/repos/a/skills/commits/stable']);
    expect(calls.map(({ credentialUrl, hasToken }) => ({ credentialUrl, hasToken }))).toEqual([
      { credentialUrl: market.url, hasToken: true },
      { credentialUrl: 'https://github.com/a/skills', hasToken: false },
    ]);
  });

  it.each([{ plugins: 'invalid envelope' }, { plugins: [{ name: 'remote' }] }])('keeps malformed marketplace declarations unchecked rather than removed', async body => {
    const f = fixture(), original = await imported(f.http);
    const market: RegistrySourceDescriptorV1 = { ...source, format: 'claude-marketplace', url: 'https://github.com/a/catalog' };
    const provenance = RegistryProvenanceV1Schema.parse({ ...original, sourceUrl: market.url, format: market.format, itemId: 'remote/skills/review' });
    const http: RegistryHttpV1 = { ...f.http, getJson: async () => ({ ok: true, fetchedAt: 1, value: body }) };
    expect((await checkRegistryUpstreamV1({ http }, { sources: [market], items: [{ key: 'skill', provenance }] })).get('skill'))
      .toEqual({ state: 'unchecked', reason: { state: 'invalid_source' } });
  });
});

describe('one broken entry beside a healthy one from the same source', () => {
  const invalid = { state: 'unchecked', reason: { state: 'invalid_source' } };
  const unused = async (): Promise<never> => { throw new Error('Unexpected HTTP request'); };
  const oldRef = (path = ''): RegistryContentRefV1 => ({ kind: 'gitTree', repo: 'https://github.com/a/b', path, commit, treeSha: 'old' });
  const check = async (http: RegistryHttpV1, descriptor: RegistrySourceDescriptorV1, itemIds: readonly string[], ref: (itemId: string) => RegistryContentRefV1) => {
    if (!('url' in descriptor)) throw new Error('Expected a remote source');
    return Object.fromEntries(await checkRegistryUpstreamV1({ http }, { sources: [descriptor], items: itemIds.map(itemId => ({ key: itemId,
      provenance: RegistryProvenanceV1Schema.parse({ sourceId: descriptor.id, sourceUrl: descriptor.url, format: descriptor.format,
        itemId, ref: ref(itemId), importedAt: 1 }) })) }));
  };

  it('keeps an Agent update when another Agent entry is malformed, and still fails both when the index is unreadable', async () => {
    const acp: RegistrySourceDescriptorV1 = { ...source, format: 'acp-registry', kinds: ['agent'], url: 'https://acp.example/registry.json' };
    let failed = false;
    const http: RegistryHttpV1 = { getText: unused, getBytes: unused, getJson: async () => failed ? { ok: false, status: { state: 'unreachable' } }
      : { ok: true, fetchedAt: 1, value: { version: '1.0.0', agents: [{ id: 'claude-acp', version: null }, ...ACP_REGISTRY_V1_FIXTURE.agents.slice(1)] } } };
    const run = () => check(http, acp, ['claude-acp', 'goose'], () => ({ kind: 'version', version: '0.1.0' }));
    expect(await run()).toEqual({ 'claude-acp': invalid, goose: { state: 'update_available', latest: { kind: 'version', version: expect.any(String) } } });
    failed = true;
    const unreachable = { state: 'unchecked', reason: { state: 'unreachable' } };
    expect(await run()).toEqual({ 'claude-acp': unreachable, goose: unreachable });
  });

  it('keeps a marketplace Skill update when a sibling plugin is malformed or its repository is gone', async () => {
    const market: RegistrySourceDescriptorV1 = { ...source, format: 'claude-marketplace', url: 'https://github.com/a/catalog', path: undefined, ref: undefined };
    const http: RegistryHttpV1 = { getText: unused, getBytes: unused, getJson: async url => {
      if (url.includes('/a/gone')) return { ok: false, status: { state: 'not_found' } };
      return { ok: true, fetchedAt: 1, value: url.endsWith('/marketplace.json') ? { plugins: [{ name: 'broken' },
        { name: 'gone', source: { source: 'github', repo: 'a/gone' } }, { name: 'healthy', source: { source: 'github', repo: 'a/skills' } }] }
        : url.includes('/commits/') ? { sha: next } : { sha: 'root', tree: [{ path: 'review', type: 'tree', mode: '040000', sha: 'new' },
          { path: 'review/SKILL.md', type: 'blob', mode: '100644', sha: 'blob', size: 1 }] } };
    } };
    expect(await check(http, market, ['broken/review', 'gone/review', 'healthy/review'], () => oldRef('review'))).toMatchObject({
      'broken/review': invalid, 'gone/review': { state: 'unchecked', reason: { state: 'not_found' } },
      'healthy/review': { state: 'update_available', latest: { treeSha: 'new' } },
    });
  });

  it.each(['repository', 'http'] as const)('keeps an App update from a %s catalog when a sibling template is broken', async carrier => {
    const apps: RegistrySourceDescriptorV1 = { ...source, format: 'coolify-templates', kinds: ['app'], path: undefined, ref: undefined,
      url: carrier === 'http' ? 'https://apps.example/service-templates.json' : 'https://github.com/example/apps' };
    const http: RegistryHttpV1 = { getBytes: unused,
      getJson: async url => ({ ok: true, fetchedAt: 1, value: url.includes('/commits/') ? { sha: next }
        : url.includes('/git/trees/') ? { truncated: false, tree: [{ path: 'templates/compose/web.yaml', mode: '100644', type: 'blob', sha: '3'.repeat(40) }] }
        : { malformed: 'not a record', escaping: { filename: '../outside.yaml' }, ...(carrier === 'http' ? { missing: {} } : {}), web: { slogan: 'Web' } } }),
      getText: async url => url.includes('/missing.') ? { ok: false, status: { state: 'not_found' } }
        : { ok: true, fetchedAt: 1, value: 'services:\n  web:\n    image: nginx:2\n' },
    };
    const itemIds = ['malformed', 'escaping', ...(carrier === 'http' ? ['missing'] : []), 'web'];
    expect(await check(http, apps, itemIds, () => carrier === 'http' ? { kind: 'content', digest: `sha256:${'1'.repeat(64)}` } : oldRef()))
      .toMatchObject({ malformed: invalid, escaping: invalid, web: { state: 'update_available' },
        ...(carrier === 'http' ? { missing: { state: 'unchecked', reason: { state: 'not_found' } } } : {}) });
  });
});

describe.each([false, true])('two kinds published under one id (reversed=%s)', reversed => {
  const catalogSource: RegistrySourceDescriptorV1 = { ...source, id: 'mixed', format: 'happier-catalog', kinds: ['app', 'theme', 'skill', 'agent'],
    url: 'https://catalog.example/catalog.json', path: undefined, ref: undefined, token: undefined };
  const provenance = (version: string) => RegistryProvenanceV1Schema.parse({ sourceId: 'mixed', sourceUrl: 'https://catalog.example/catalog.json',
    format: 'happier-catalog', itemId: 'same', ref: { kind: 'version', version }, importedAt: 1 });
  const http: RegistryHttpV1 = {
    getJson: async () => {
      const items = [['app', '1'], ['theme', '2'], ['skill', '3'], ['agent', '4']].map(([kind, version]) =>
        ({ summary: { sourceId: 'mixed', kind, itemId: 'same', title: 'Same', version } }));
      return { ok: true, fetchedAt: 1, value: { v: 1, kind: 'happier-catalog', items: reversed ? items.reverse() : items } };
    },
    getText: async () => { throw new Error('Unexpected body read'); }, getBytes: async () => { throw new Error('Unexpected body read'); },
  };
  it('compares an installed App with the App', async () => {
    const result = await checkRegistryAppUpdatesV1({ http }, { environments: [{ environmentId: 'environment', expectedRevision: 1 }],
      readSources: async () => [catalogSource],
      readEnvironment: async id => ({ environment: { id, revision: 1 }, content: { template: { templateRef: {
        sourceId: 'mixed', itemId: 'same', version: '1', ref: { kind: 'version', version: '1' } } } } }) });
    expect(result.results).toEqual([{ kind: 'app', key: 'environment', upstream: { state: 'current', latest: { kind: 'version', version: '1' } } }]);
  });
  it('compares an installed theme with the theme', async () => {
    const host = createRegistryHostV1({ host: 'web', http, readSources: async () => [catalogSource],
      readThemeUpdateItems: async () => [{ key: 'theme', provenance: provenance('2') }] });
    expect(await host.execute('registries.updates.check', { kind: 'theme' })).toMatchObject({ results: [
      { kind: 'theme', key: 'theme', upstream: { state: 'current', latest: { version: '2' } } }] });
  });
  it.each([false, true])('returns completed observations with the original computer refusal (native partial=%s)', async nativePartial => {
    const native = { kind: 'plugin', key: 'plugin', machineId: 'working', upstream: { state: 'current' } };
    const refusal = { machineId: 'refusing', kind: 'browserExtension', errorCode: 'machine_unavailable' };
    const details = nativePartial ? { machineFailures: [refusal], partialUpdateCheck: { checkedAt: 1, results: [native] } } : undefined;
    const host = createRegistryHostV1({ host: 'web', http, readSources: async () => [catalogSource],
      updates: async () => { throw createActionExecuteFailureError({
        ok: false, errorCode: 'machine_unavailable', error: 'Computer refused the check', details,
      }); },
      readThemeUpdateItems: async () => [{ key: 'theme', provenance: provenance('1') }] });
    await expect(host.execute('registries.updates.check', {})).rejects.toMatchObject({
      errorCode: 'machine_unavailable',
      details: { ...(details ? { machineFailures: [refusal] } : {}), partialUpdateCheck: {
        ...(nativePartial ? { checkedAt: 1 } : {}),
        results: [
          ...(nativePartial ? [native] : []),
          { kind: 'theme', key: 'theme', upstream: { state: 'update_available', latest: { version: '2' } } },
        ],
      } },
    });
  });
  it('compares a Skill and an Agent of one check each with its own kind', async () => {
    const tracker = (kind: 'skill' | 'agent', version: string): RegistryUpdateTrackerV1 => ({ kind,
      list: async () => [{ key: kind, provenance: provenance(version) }], record: async () => {} });
    const checker = createRegistryUpdateCheck({ ctx: { http }, readSources: async () => [catalogSource], trackers: [tracker('skill', '3'), tracker('agent', '4')] });
    expect((await checker.checkNow()).results).toMatchObject([
      { kind: 'skill', upstream: { state: 'current', latest: { version: '3' } } }, { kind: 'agent', upstream: { state: 'current', latest: { version: '4' } } }]);
  });
});

it('does not offer a theme version to an Agent of the same id in a curated catalog', async () => {
  const url = 'https://curated.example/catalog.json';
  const id = deriveMarketplaceSourceId(url);
  const curated: RegistrySourceDescriptorV1 = { id, title: 'Curated', format: 'happier-catalog', kinds: ['theme', 'agent'], url,
    enabled: true, addedAt: 0, origin: { kind: 'user' }, removable: true };
  const unused = async (): Promise<never> => { throw new Error('Unexpected body read'); };
  const http: RegistryHttpV1 = { getText: unused, getBytes: unused, getJson: async () => ({ ok: true, fetchedAt: 1, value: {
    source: { id, title: 'Curated', kind: 'user', sourceUrl: url }, freshness: { state: 'fresh', fetchedAtMs: null },
    entries: [], picks: [], diagnostics: [], themes: [{ itemId: 'same', title: 'Same', version: '2', contentUrl: 'https://curated.example/faces.json',
      listing: { includes: [{ key: 'dark', label: 'Dark', mode: 'dark' }], license: 'CC0-1.0' } }] } }) };
  const provenance = RegistryProvenanceV1Schema.parse({ sourceId: id, sourceUrl: url, format: 'happier-catalog', itemId: 'same',
    ref: { kind: 'version', version: '2' }, importedAt: 1 });
  expect(Object.fromEntries(await checkRegistryUpstreamV1({ http }, { sources: [curated], items: [
    { key: 'theme', kind: 'theme', provenance }, { key: 'agent', kind: 'agent', provenance }] }))).toEqual({
    theme: { state: 'current', latest: { kind: 'version', version: '2' } }, agent: { state: 'removed_from_source' } });
});

it('checks copied versions in one batch through the Machine carrier without reading version bodies', async () => {
  const source = { id: 'community', title: 'Community', format: 'happier-catalog',
    url: 'https://store.example/v1/community-index/catalog.json', kinds: ['workflow'], enabled: true,
    addedAt: 0, origin: { kind: 'user' }, removable: true } satisfies RegistrySourceDescriptorV1;
  const selected: string[][] = [];
  let token: { secretRef: string } | undefined;
  const readSources = async () => [{ ...source, ...(token ? { token } : {}) }];
  let browserReads = 0;
  let failure: Exclude<RegistrySourceStatusV1, { state: 'ok' }> | undefined;
  const unused = async (): Promise<never> => { throw new Error('Unexpected content read'); };
  const daemon = createRegistryHostV1({ host: 'node', readSources, http: {
    getText: unused, getBytes: unused, getJson: unused,
    async postJson(url, body, options) {
      expect(url).toBe('https://store.example/v1/community-index/listings/updates');
      expect(options?.source?.id).toBe(source.id);
      expect(options?.source?.token).toEqual(token);
      const { slugs } = body as { slugs: string[] };
      selected.push(slugs);
      if (failure) return { ok: false, status: failure };
      return { ok: true, fetchedAt: 1, value: { listings: slugs.map(slug => slug === 'review'
        ? { slug, status: 'live', kind: 'workflow', version: '2' }
        : { slug, status: 'restricted', reason: 'listing_restricted' }) } };
    },
  } });
  const web = createRegistryHostV1({ host: 'web', readSources, http: {
    getText: unused, getBytes: unused, getJson: unused,
    async postJson() { browserReads += 1; throw new TypeError('Failed to fetch'); },
  }, updates: input => daemon.execute('registries.updates.check', input).then(value => RegistryUpdateCheckResultV1Schema.parse(value)) });
  const demand = { kind: 'workflow', source: { sourceId: source.id, itemId: 'review', version: '2' } } as const;
  const copies = [demand,
    { ...demand, source: { ...demand.source, version: '1' } },
    { ...demand, source: { ...demand.source, itemId: 'restricted' } },
  ];
  await expect(web.execute('registries.updates.check', { copies })).resolves.toMatchObject({ results: [
    { key: registryCopyUpdateKeyV1(copies[0]!), sourceTitle: source.title, upstream: { state: 'current' } },
    { key: registryCopyUpdateKeyV1(copies[1]!), upstream: { state: 'update_available', latest: { version: '2' } } },
    { key: registryCopyUpdateKeyV1(copies[2]!), sourceTitle: source.title, upstream: { state: 'unchecked', reason: { state: 'restricted' } } },
  ] });
  expect(selected).toEqual([['review', 'restricted']]);
  expect(browserReads).toBe(1);
  token = { secretRef: 'requester-source-token' };
  for (const status of [{ state: 'restricted', reason: 'listing_restricted' }, { state: 'unreachable' }] as const) {
    failure = status;
    selected.length = 0;
    await expect(web.execute('registries.updates.check', demand)).resolves.toMatchObject({ results: [
      { kind: 'workflow', key: 'review', sourceTitle: source.title, upstream: { state: 'unchecked', reason: status } },
    ] });
    expect(selected).toEqual([['review']]);
  }
});

it.each(['package', 'http'] as const)('retains the canonical %s catalog reader for copies without Community metadata', async carrier => {
  const remote = { id: 'legacy', title: 'Legacy', format: 'happier-catalog', kinds: ['designTemplate', 'workflow'],
    url: 'https://legacy.example/catalog.json', enabled: true, addedAt: 0,
    origin: { kind: 'user' }, removable: true } satisfies RegistrySourceDescriptorV1;
  const source = carrier === 'http' ? remote : RegistryPackagedSourceDescriptorV1Schema.parse({
    id: 'com.example.design/catalog', title: 'Design', format: 'happier-catalog', kinds: ['designTemplate', 'workflow'],
    packageContent: { pluginId: 'com.example.design', pluginVersion: '1.0.0', occurrenceId: 'installed-design', path: 'design/catalog.json' },
    enabled: true, addedAt: 0, removable: false,
    origin: { kind: 'plugin', pluginId: 'com.example.design', localId: 'catalog', suppliers: ['machine'] },
  });
  let version = '1';
  let present = true;
  const reads: string[] = [];
  const catalog = () => ({ v: 1, kind: 'happier-catalog', items: [{ summary: { sourceId: source.id, itemId: 'paper', kind: 'workflow', title: 'Unrelated Workflow', version: '999' } }, ...(present ? [{
    summary: { sourceId: source.id, itemId: 'paper', kind: 'designTemplate', title: 'Paper', version },
    payload: { kind: 'designTemplate', version, contentBase64: 'AA==' },
  }] : [])] });
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected content demand'); };
  const host = createRegistryHostV1({ host: 'node', readSources: async () => [source],
    packageContent: { async read(selected) {
      expect(carrier).toBe('package'); expect(selected.id).toBe(source.id);
      reads.push('package:design/catalog.json');
      return { text: JSON.stringify(catalog()), fetchedAt: 1 };
    } },
    http: { getText: unexpected, getBytes: unexpected, async getJson(url) {
      expect(carrier).toBe('http'); expect(url).toBe(remote.url);
      reads.push(url); return { ok: true, fetchedAt: 1, value: catalog() };
    } },
  });
  const pointer = { sourceId: source.id, itemId: 'paper', version: '1' };
  // The same catalog must first be usable by the existing pinned content reader.
  await expect(host.execute('registries.items.read', { kind: 'designTemplate', ...pointer }))
    .resolves.toMatchObject({ item: { payload: { kind: 'designTemplate', version: '1' } } });
  const demand = { kind: 'designTemplate', source: pointer };
  reads.length = 0;
  await expect(host.execute('registries.updates.check', { kind: 'workflow', source: { ...pointer, version: '999' } }))
    .resolves.toMatchObject({ results: [{ kind: 'workflow', key: pointer.itemId,
      upstream: { state: 'current', latest: { kind: 'version', version: '999' } } }] });
  expect(reads).toEqual([carrier === 'package' ? 'package:design/catalog.json' : remote.url]);
  const check = async (upstream: unknown) => {
    reads.length = 0;
    const result = host.execute('registries.updates.check', demand);
    await expect(result).resolves.toMatchObject({ results: [{ kind: 'designTemplate', key: pointer.itemId, upstream }] });
    expect(reads).toEqual([carrier === 'package' ? 'package:design/catalog.json' : remote.url]);
  };
  await check({ state: 'current', latest: { kind: 'version', version: '1' } });
  version = '2';
  await check({ state: 'update_available', latest: { kind: 'version', version: '2' } });
  present = false;
  await check({ state: 'removed_from_source' });
  reads.length = 0;
  await expect(host.execute('registries.updates.check', { copies: [demand,
    { kind: 'workflow', source: { ...pointer, version: '999' } }] })).resolves.toMatchObject({ results: [
    { kind: 'designTemplate', upstream: { state: 'removed_from_source' } },
    { kind: 'workflow', upstream: { state: 'current', latest: { version: '999' } } },
  ] });
  expect(reads).toEqual([carrier === 'package' ? 'package:design/catalog.json' : remote.url]);
});

// Community metadata is a separate HTTP object, but kind remains part of its identity.
it.each([
  { listingKind: { kind: 'designTemplate' }, status: 'not_found' },
  { listingKind: {}, status: 'invalid_source' },
])('refuses a Community update without the copied kind as $status', async ({ listingKind, status }) => {
  const source = { id: 'community', title: 'Community', format: 'happier-catalog',
    url: 'https://store.example/v1/community-index/catalog.json', kinds: ['workflow', 'designTemplate'], enabled: true,
    addedAt: 0, origin: { kind: 'user' }, removable: true } satisfies RegistrySourceDescriptorV1;
  const reads: string[] = [];
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected body demand'); };
  const host = createRegistryHostV1({ host: 'node', readSources: async () => [source], http: {
    getText: unexpected, getBytes: unexpected, getJson: unexpected, async postJson(url) {
      reads.push(url);
      return { ok: true, fetchedAt: 1, value: {
        listings: [{ slug: 'same-id', status: 'live', version: '999', ...listingKind }],
      } };
    },
  } });
  await expect(host.execute('registries.updates.check', { kind: 'workflow',
    source: { sourceId: source.id, itemId: 'same-id', version: '1' } })).resolves.toMatchObject({ results: [{
      kind: 'workflow', key: 'same-id', upstream: { state: 'unchecked', reason: { state: status } },
    }] });
  expect(reads).toEqual(['https://store.example/v1/community-index/listings/updates']);
});

it.each([
  { name: 'disabled', enabled: false, kinds: ['workflow'] },
  { name: 'no longer publishes the requested kind', enabled: true, kinds: ['designTemplate'] },
] as const)('settles a tokened copy whose descriptor is $name before any Machine placement', async fixture => {
  const source: RegistrySourceDescriptorV1 = { id: 'private-copy', title: 'Private copy', format: 'happier-catalog',
    // An Index answers every kind it publishes; an ordinary catalog only the kinds it holds.
    url: 'https://requester.example/catalog.json', kinds: [...fixture.kinds], enabled: fixture.enabled,
    token: { secretRef: 'happier:shared-secret:v1:requester-secret' }, addedAt: 0, origin: { kind: 'user' }, removable: true };
  for (const available of [false, true]) {
    let carrierCalls = 0;
    const reads: string[] = [];
    const unexpected = async (): Promise<never> => { reads.push('http'); throw new Error('Ineligible source must not read'); };
    const http = { getJson: unexpected, getText: unexpected, getBytes: unexpected };
    const daemon = createRegistryHostV1({ host: 'node', readSources: async () => [source], http });
    const host = createRegistryHostV1({ host: 'web', readSources: async () => [source], http,
      ...(available ? { updates: async (input?: import('./registryActionsV1.js').RegistryUpdateCheckInputV1) => {
        carrierCalls++;
        return RegistryUpdateCheckResultV1Schema.parse(await daemon.execute('registries.updates.check', input));
      } } : {}),
    });
    await expect(host.execute('registries.updates.check', { kind: 'workflow',
      source: { sourceId: source.id, itemId: 'review', version: '1' } })).resolves.toMatchObject({ results: [{
        kind: 'workflow', key: 'review', upstream: { state: 'unchecked', reason: { state: 'invalid_source' } },
      }] });
    expect({ carrierCalls, reads }).toEqual({ carrierCalls: 0, reads: [] });
  }
});
