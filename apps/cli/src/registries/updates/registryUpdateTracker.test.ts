import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol';
import { createRegistryHostV1, RegistryProvenanceV1Schema, RegistryUpstreamV1Schema, RegistryUpstreamCheckV1Schema, REGISTRY_ACTION_OUTPUT_SCHEMAS_V1,
  type RegistryRemoteSourceDescriptorV1, type RegistrySourceDescriptorV1, type RegistryHttpV1 } from '@happier-dev/protocol/registries';
import { ACP_REGISTRY_V1_FIXTURE } from '../../../../../packages/protocol/src/registries/formats/fixtures/acpRegistryV1Fixture';
import { normalizeComposeTemplateV1 } from '../../../../../packages/protocol/src/registries/formats/composeTemplateNormalizationV1';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createRegistryHttpV1 } from '../registryHttp';
import { createRegistryUpdateCheck, type RegistryUpdateTrackerV1 } from '@happier-dev/protocol/registries/updates/registryUpdateCheckV1';
import { startBackgroundRuntimeInstallableUpdate } from '@/packagedRuntime/installables/startBackgroundUpdate';
import { readRuntimeInstallableLastCheckAtMs } from '@/packagedRuntime/installables/updateState';
import { configuration } from '@/configuration';
import { mkdir } from 'node:fs/promises';
import { createNpmRegistryHttpsClient } from '@/plugins/distribution/npm/httpsClient';
import { npmHttpRequestBoundary, npmHttpResponse } from '@/plugins/distribution/testkit/npmHttp';
import { createPluginRegistryUpdateTracker } from './trackers/pluginUpdateTracker';
import { pluginUpdateNpmMetadata, seedPluginUpdateChannels } from './trackers/pluginUpdateTracker.testkit';

const source: RegistryRemoteSourceDescriptorV1 = { id: 'test-repo', title: 'Repo', format: 'git', kinds: ['skill'],
  url: 'https://github.com/test/repo', enabled: true, addedAt: 0, origin: { kind: 'user' }, removable: true };
const commit = '1'.repeat(40), next = '2'.repeat(40);

async function fixture(stateDir: string) {
  let head = commit, treeSha = 'old-tree', limited = false, requests = 0;
  const unused = async (): Promise<never> => { throw new Error('Unexpected HTTP request'); };
  const http: RegistryHttpV1 = { getJson: async url => {
    ++requests;
    if (limited) return { ok: false, status: { state: 'rate_limited' } };
    return { ok: true, fetchedAt: 1, value: url.includes('/commits/') ? { sha: head } : { sha: treeSha,
      tree: [{ path: 'SKILL.md', type: 'blob', mode: '100644', sha: 'blob', size: 1 }] } };
  }, getText: async () => ({ ok: true, fetchedAt: 1, value: '# Skill\n' }), getBytes: unused };
  const host = createRegistryHostV1({ host: 'node', http, readSources: async () => [source] });
  const item = await host.readRegistryItem({ sourceId: source.id, itemId: '', version: commit });
  const provenance = RegistryProvenanceV1Schema.parse({ sourceId: source.id, format: source.format, sourceUrl: source.url,
    itemId: '', ref: item.payload.skill.ref, importedAt: item.fetchedAt });
  const statePath = join(stateDir, 'observation.json');
  await writeFile(statePath, JSON.stringify({ state: 'current', latest: provenance.ref }));
  const changes: Parameters<RegistryUpdateTrackerV1['record']>[0][] = [];
  // Filesystem is the tracker boundary; all check, comparison, Action and strict consumption logic is real.
  const tracker: RegistryUpdateTrackerV1 = { kind: 'skill', list: async keys => keys && !keys.includes('skill') ? [] : [{ key: 'skill', provenance,
    upstream: RegistryUpstreamV1Schema.parse(JSON.parse(await readFile(statePath, 'utf8'))) }],
    record: async updates => { changes.push(updates); await writeFile(statePath, JSON.stringify(updates[0]!.upstream)); } };
  const check = createRegistryUpdateCheck({ trackers: [tracker], ctx: { http }, readSources: async () => [source] });
  return { check, tracker, http, provenance, changes, requests: () => requests,
    move: () => { head = next; treeSha = 'new-tree'; }, limit: () => { limited = true; } };
}

describe('registry tracker coordinator through Actions and strict result consumption', () => {
  afterEach(() => vi.useRealTimers());
  it('Check now keeps a newer plugin and catalog skill when an npm connection fails', async () => withTempDir('happier-registry-npm-connection-', async happyHomeDir => {
    const f = await fixture(happyHomeDir);
    f.move();
    const unreachable = 'https://unreachable.example.test';
    await seedPluginUpdateChannels(happyHomeDir, [
      { pluginId: 'acme.unreachable', distribution: { kind: 'npm', packageName: 'acme.unreachable', registryOrigin: unreachable } },
      { pluginId: 'acme.healthy' },
    ]);
    const connectionReset = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    const tracker = createPluginRegistryUpdateTracker({ happyHomeDir, createNpmClient: options => createNpmRegistryHttpsClient({
      ...options, lookup: async () => [{ address: '127.0.0.1', family: 4 }],
      request: npmHttpRequestBoundary({ responses: [options.registryOrigin === unreachable ? connectionReset
        : npmHttpResponse(pluginUpdateNpmMetadata('https://registry.npmjs.org/acme.healthy'))], seen: [] }),
    }) });
    const readSources = async () => [source];
    const check = createRegistryUpdateCheck({ trackers: [tracker, f.tracker], ctx: { http: f.http }, readSources });
    const host = createRegistryHostV1({ host: 'node', http: f.http, readSources, updates: check.checkNow });
    expect(REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'].parse(await host.execute('registries.updates.check', {})).results)
      .toMatchObject([
        { kind: 'plugin', key: 'acme.unreachable', upstream: { state: 'unchecked', reason: { state: 'unreachable' } } },
        { kind: 'plugin', key: 'acme.healthy', upstream: { state: 'update_available', latest: { kind: 'version', version: '1.1.0' } } },
        { kind: 'skill', key: 'skill', upstream: { state: 'update_available' } },
      ]);
  }));

  it('joins native version checks with catalog trackers without fabricating provenance or persisting failed observations', async () => withTempDir('happier-registry-native-', async dir => {
    const f = await fixture(dir);
    const statePath = join(dir, 'browser-observation.json');
    let nativeCalls = 0;
    let available = true;
    // Native acquisition is an external HTTP boundary; this tracker reads and records its real filesystem observation.
    const http: RegistryHttpV1 = { ...f.http, getJson: async (url, options) => url === 'https://extensions.example/latest'
      ? { ok: true, fetchedAt: 1, value: available ? { state: 'update_available', latest: { kind: 'version', version: '2.0' } }
        : { state: 'unchecked', reason: { state: 'unreachable' } } } : f.http.getJson(url, options) };
    const key = JSON.stringify(['work', 'a'.repeat(32)]);
    const native = {
      kind: 'browserExtension' as const,
      list: async () => [{ key }],
      check: async (items: readonly Readonly<{ key: string }>[]) => {
        nativeCalls += 1;
        const response = await http.getJson('https://extensions.example/latest');
        if (!response.ok) throw new Error('Unexpected transport refusal');
        return new Map(items.map(item => [item.key, RegistryUpstreamCheckV1Schema.parse(response.value)]));
      },
      record: async (changes: Parameters<RegistryUpdateTrackerV1['record']>[0]) => {
        await writeFile(statePath, JSON.stringify(changes));
      },
    };
    const check = createRegistryUpdateCheck({ trackers: [f.tracker, native], ctx: { http }, readSources: async () => [source] });
    const host = createRegistryHostV1({ host: 'node', http, readSources: async () => [source], updates: check.checkNow });
    const consumed = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'].parse(await host.execute('registries.updates.check', {}));
    expect(consumed.results).toMatchObject([{ kind: 'skill', key: 'skill', upstream: { state: 'current' } },
      { kind: 'browserExtension', key, upstream: { state: 'update_available', latest: { kind: 'version', version: '2.0' } } }]);
    const recorded = await readFile(statePath, 'utf8');
    expect(JSON.parse(recorded)).toEqual([{ key, upstream: { state: 'update_available', latest: { kind: 'version', version: '2.0' } } }]);
    available = false;
    expect((await check.checkNow({ kind: 'browserExtension', keys: [key] })).results).toEqual([
      { kind: 'browserExtension', key, upstream: { state: 'unchecked', reason: { state: 'unreachable' } } },
    ]);
    expect(await readFile(statePath, 'utf8')).toBe(recorded);
    expect(nativeCalls).toBe(2);
  }));
  it('checks only the exact Environment app pin without enumerating or mutating installed trackers', async () => withTempDir('happier-registry-app-demand-', async dir => {
    const f = await fixture(dir);
    const appSource: RegistrySourceDescriptorV1 = { ...source, id: 'apps', format: 'happier-catalog', kinds: ['app'],
      url: 'https://apps.example/catalog.json' };
    const normalized = normalizeComposeTemplateV1({ title: 'Web', document: 'services:\n  web:\n    image: nginx:1\n' });
    if (normalized.state !== 'ready') throw new Error('Expected ready producer output');
    const template = normalized.app;
    const http: RegistryHttpV1 = { ...f.http, getJson: async url => {
      expect(url).toBe(appSource.url);
      return { ok: true, fetchedAt: 1, value: { schemaVersion: 1, apps: [{ itemId: 'web', app: template }] } };
    } };
    const selectedHost = createRegistryHostV1({ host: 'node', http, readSources: async () => [appSource] });
    const selected = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(await selectedHost.execute('registries.items.read', {
      kind: 'app', sourceId: appSource.id, itemId: 'web' })).item;
    if (selected.payload.kind !== 'app') throw new Error('Expected app');
    const selectedRef = selected.payload.ref;
    const opened: string[] = [];
    let sources = [appSource];
    const check = createRegistryUpdateCheck({ ctx: { http }, readSources: async () => sources,
      trackers: [{ ...f.tracker, list: async () => { throw new Error('App demand must not enumerate trackers'); },
        record: async () => { throw new Error('App demand must not persist observations'); },
        applyAutomaticUpdates: async () => { throw new Error('App updates are never automatic'); } }],
      readEnvironment: async environmentId => {
        opened.push(environmentId);
        return { environment: { id: environmentId, revision: 3 }, content: { template: { templateRef: {
          sourceId: appSource.id, itemId: 'web', version: selected.summary.version!, ref: selectedRef } } } };
      },
    });
    const host = createRegistryHostV1({ host: 'node', http, readSources: async () => [appSource], updates: check.checkNow });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      registryActionExecute: ({ actionId, input }) => host.execute(actionId, input) });
    expect(await executor.execute('registries.updates.check', { kind: 'app', environments: [{ environmentId: 'selected', expectedRevision: 3 }] }, { surface: 'ui' }))
      .toMatchObject({ ok: true, result: { results: [{ kind: 'app', key: 'selected', upstream: { state: 'current' } }] } });
    expect(opened).toEqual(['selected']);
    expect(f.changes).toEqual([]);
    sources = [{ ...appSource, enabled: false }];
    const failure = await executor.execute('registries.updates.check', {
      kind: 'app', environments: [{ environmentId: 'selected', expectedRevision: 3 }],
    }, { surface: 'ui' });
    expect(failure).toMatchObject({ ok: true, result: { results: [{ kind: 'app', key: 'selected',
      sourceId: appSource.id, sourceTitle: appSource.title, upstream: { state: 'unchecked', reason: { state: 'invalid_source' } } }] } });
  }));

  it('reports an unavailable check machine as the registry typed refusal', async () => withTempDir('happier-registry-no-machine-', async dir => {
    const f = await fixture(dir);
    const host = createRegistryHostV1({ host: 'web', http: f.http, readSources: async () => [source] });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      registryActionExecute: ({ actionId, input }) => host.execute(actionId, input) });
    expect(await executor.execute('registries.updates.check', { kind: 'skill' }, { surface: 'ui' }))
      .toMatchObject({ ok: false, errorCode: 'needs_machine', details: { registryStatus: { state: 'needs_machine' } } });
    expect(f.changes).toEqual([]);
  }));

  it('does not trust a raw transport error code as a typed registry refusal', async () => withTempDir('happier-registry-raw-error-', async dir => {
    const f = await fixture(dir);
    const raw = Object.assign(new Error('Transport implementation failure'), { code: 'needs_machine' });
    const http: RegistryHttpV1 = { ...f.http, getJson: async () => { throw raw; } };
    const check = createRegistryUpdateCheck({ ctx: { http }, trackers: [f.tracker], readSources: async () => [source] });
    const host = createRegistryHostV1({ host: 'node', http, readSources: async () => [source], updates: check.checkNow });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      registryActionExecute: ({ actionId, input }) => host.execute(actionId, input) });
    expect(await executor.execute('registries.updates.check', { kind: 'skill' }, { surface: 'ui' }))
      .toMatchObject({ ok: false, errorCode: 'action_failed' });
    expect(f.changes).toEqual([]);
  }));

  it('uses the real installables gate and retained state interval without another registry schedule', async () => withTempDir('happier-registry-gate-', async dir => {
    vi.useFakeTimers(); vi.setSystemTime(5000);
    const f = await fixture(dir), key = `registry-items:${dir}`, interval = configuration.installablesRuntimeAutoUpdateCheckIntervalMs;
    const environment = { ...process.env, HAPPIER_HOME_DIR: dir };
    const stateDir = join(dir, 'installables');
    await mkdir(stateDir, { recursive: true });
    const dependencies = {
      autoUpdateCheckIntervalMs: interval,
      readLastCheckAtMs: (id: string) => readRuntimeInstallableLastCheckAtMs(id, environment),
      // Only the filesystem destination is substituted; the gate and its
      // canonical retained-state reader execute in process on a real temp dir.
      writeLastCheckAtMs: async (id: string, at: number) => writeFile(join(stateDir, 'runtime-auto-update-state.json'),
        JSON.stringify({ lastCheckAtMsByInstallableKey: { [id]: at } })),
    };
    await startBackgroundRuntimeInstallableUpdate({ installableKey: key, adapter: f.check }, dependencies);
    expect(await readRuntimeInstallableLastCheckAtMs(key, environment)).toBe(5000);
    const afterFirst = f.requests();
    await startBackgroundRuntimeInstallableUpdate({ installableKey: key, adapter: f.check }, dependencies);
    expect(f.requests()).toBe(afterFirst);
    vi.setSystemTime(5000 + interval + 1);
    await startBackgroundRuntimeInstallableUpdate({ installableKey: key, adapter: f.check }, dependencies);
    expect(f.requests()).toBeGreaterThan(afterFirst);
    expect(f.changes).toEqual([]);
  }));

  it('records only changed observations and preserves the run provenance for the kind CAS', async () => withTempDir('happier-registry-check-', async dir => {
    vi.useFakeTimers(); vi.setSystemTime(5000);
    const f = await fixture(dir);
    expect((await f.check.checkNow()).checkedAt).toBe(5000);
    expect(f.changes).toEqual([]);
    f.move();
    const result = await f.check.checkNow({ kind: 'skill', keys: ['skill'] });
    expect(REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'].parse(JSON.parse(JSON.stringify(result)))).toMatchObject({
      results: [{ kind: 'skill', key: 'skill', upstream: { state: 'update_available', latest: { commit: next } } }],
    });
    expect(f.changes).toHaveLength(1);
    expect(f.changes[0]![0]).toMatchObject({ key: 'skill', provenance: f.provenance });
    await f.check.checkNow();
    expect(f.changes).toHaveLength(1);
  }));

  it('runs Check now through the registered Action host and returns unchecked recovery evidence without storing it', async () => withTempDir('happier-registry-action-', async dir => {
    const f = await fixture(dir); f.limit();
    const host = createRegistryHostV1({ host: 'node', http: f.http, readSources: async () => [source], updates: f.check.checkNow });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      registryActionExecute: ({ actionId, input }) => host.execute(actionId, input) });
    const response = await executor.execute('registries.updates.check', { kind: 'skill', keys: ['skill'] }, { surface: 'cli' });
    expect(response.ok).toBe(true); if (!response.ok) throw new Error(response.errorCode);
    const consumed = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'].parse(JSON.parse(JSON.stringify(response.result)));
    expect(consumed.results).toEqual([{ kind: 'skill', key: 'skill', sourceId: source.id, sourceTitle: source.title,
      upstream: { state: 'unchecked', reason: { state: 'rate_limited' } } }]);
    expect(f.changes).toEqual([]);
    expect(REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'].safeParse({ ...response.result as object, unexpected: true }).success).toBe(false);
  }));

  it('filters before fetching and retains distinct keys across tracker kinds', async () => withTempDir('happier-registry-filter-', async dir => {
    const f = await fixture(dir), baseline = f.requests();
    expect((await f.check.checkNow({ kind: 'agent' })).results).toEqual([]);
    expect((await f.check.checkNow({ keys: ['missing'] })).results).toEqual([]);
    expect(f.requests()).toBe(baseline);
    const agentSource: RegistrySourceDescriptorV1 = { ...source, id: 'agent-registry', format: 'acp-registry', kinds: ['agent'], url: 'https://acp.example/registry.json' };
    const http: RegistryHttpV1 = { ...f.http, getJson: (url, options) => url === agentSource.url
      ? Promise.resolve({ ok: true, fetchedAt: 1, value: ACP_REGISTRY_V1_FIXTURE }) : f.http.getJson(url, options) };
    const agentHost = createRegistryHostV1({ host: 'node', http, readSources: async () => [agentSource] });
    const response = await agentHost.fetchRequest({ op: 'read', sourceId: agentSource.id, kind: 'agent', itemId: 'goose' });
    if (response.op !== 'read') throw new Error('Agent fixture unavailable');
    const provenance = RegistryProvenanceV1Schema.parse({ sourceId: agentSource.id, sourceUrl: agentSource.url, format: agentSource.format,
      itemId: response.item.summary.itemId, ref: { kind: 'version', version: response.item.summary.version }, importedAt: response.item.fetchedAt });
    const other: RegistryUpdateTrackerV1 = { ...f.tracker, kind: 'agent', list: async () => [{ key: 'skill', provenance, upstream: { state: 'current', latest: provenance.ref } }] };
    const check = createRegistryUpdateCheck({ trackers: [f.tracker, other], ctx: { http }, readSources: async () => [source, agentSource] });
    const results = (await check.checkNow()).results;
    expect(results.map(result => [result.kind, result.key])).toEqual([['skill', 'skill'], ['agent', 'skill']]);
    expect(results.every(result => result.upstream.state === 'current')).toBe(true);
  }));

  it('revalidates through the real HTTP memo and leaves a 304 observation unchanged', async () => withTempDir('happier-registry-304-', async dir => {
    const f = await fixture(dir); let responses = 0;
    const http = createRegistryHttpV1({ fetch: async (_url, init) => {
      ++responses;
      if (responses === 1) return Response.json({ sha: commit }, { headers: { etag: '"commit"' } });
      expect(new Headers(init?.headers).get('if-none-match')).toBe('"commit"');
      return new Response(null, { status: 304 });
    } });
    const check = createRegistryUpdateCheck({ trackers: [f.tracker], ctx: { http }, readSources: async () => [source] });
    expect((await check.checkNow()).results[0]?.upstream.state).toBe('current');
    expect((await check.checkNow()).results[0]?.upstream.state).toBe('current');
    expect(responses).toBe(2); expect(f.changes).toEqual([]);
  }));

  it('conditionally revalidates only the selected HTTP app index and body without reusing a denied response', async () => {
    const appSource: RegistrySourceDescriptorV1 = { ...source, id: 'http-apps', format: 'coolify-templates', kinds: ['app'],
      url: 'https://apps.example/service-templates.json' };
    const bodyUrl = 'https://apps.example/compose/web.yaml';
    let denied = false;
    const requests: Array<{ url: string; conditional: string | null }> = [];
    const http = createRegistryHttpV1({ fetch: async (input, init) => {
      const url = String(input);
      const conditional = new Headers(init?.headers).get('if-none-match');
      requests.push({ url, conditional });
      expect([appSource.url, bodyUrl]).toContain(url);
      if (denied && url === bodyUrl) return new Response(null, { status: 403 });
      if (conditional) return new Response(null, { status: 304 });
      return url === appSource.url
        ? Response.json({ web: { slogan: 'Web app', compose: 'invalid-base64' } }, { headers: { etag: '"index"' } })
        : new Response('services:\n  web:\n    image: nginx:1\n', { headers: { etag: '"body"' } });
    } });
    const host = createRegistryHostV1({ host: 'node', http, readSources: async () => [appSource] });
    const selected = await host.fetchRequest({ op: 'read', sourceId: appSource.id, kind: 'app', itemId: 'web' });
    if (selected.op !== 'read' || selected.item.payload.kind !== 'app' || selected.item.payload.state !== 'ready') throw new Error('Expected admitted HTTP app');
    const templateRef = { sourceId: appSource.id, itemId: 'web', version: selected.item.summary.version!, ref: selected.item.payload.ref };
    const check = createRegistryUpdateCheck({ trackers: [], ctx: { http }, readSources: async () => [appSource],
      readEnvironment: async id => ({ environment: { id, revision: 3 }, content: { template: { templateRef } } }) });
    const demand = { kind: 'app' as const, environments: [{ environmentId: 'selected', expectedRevision: 3 }] };
    requests.length = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await check.checkNow(demand)).results).toEqual([
        { kind: 'app', key: 'selected', upstream: { state: 'current', latest: templateRef.ref } },
      ]);
    }
    expect(requests).toEqual(Array.from({ length: 2 }, () => [
      { url: appSource.url, conditional: '"index"' }, { url: bodyUrl, conditional: '"body"' },
    ]).flat());
    denied = true;
    expect((await check.checkNow(demand)).results).toMatchObject([
      { kind: 'app', key: 'selected', upstream: { state: 'unchecked', reason: { state: 'auth_failed' } } },
    ]);
  });

  it('preserves Account cancellation through the tracker record boundary', async () => withTempDir('happier-registry-cancel-', async dir => {
    const f = await fixture(dir); f.move();
    const controller = new AbortController(), reason = new Error('Account retired');
    const check = createRegistryUpdateCheck({ ctx: { http: f.http, signal: controller.signal },
      trackers: [{ ...f.tracker, list: async () => { const items = await f.tracker.list(); controller.abort(reason); return items; } }],
      readSources: async () => [source] });
    await expect(check.checkNow()).rejects.toBe(reason);
    expect(f.changes).toEqual([]);
  }));
});
