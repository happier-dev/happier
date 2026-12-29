import { roleInstructionsFromTextV1 } from '../prompts/roles/roleInstructionsV1.js';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '../profiles/v2/schema.js';
import {describe,expect,it} from 'vitest';
import type { RegistryRemoteSourceDescriptorV1 } from './registrySourcesV1.js';
import {createActionExecuteFailureError} from '../actions/actionExecutionResult.js';
import {readFileSync} from 'node:fs';
import {createRegistryHostV1, detectRegistrySourceV1} from './registryHostV1.js';
import {createHappierCommunitySourceV1, listRegistrySourcesV1,type RegistrySourceDescriptorV1} from './registrySourcesV1.js';
import type {RegistryHttpV1} from './formats/registryFormatAdapterV1.js';
import {computeGitBlobShaV1,computeGitTreeShaV1} from './registryGitTreeV1.js';
import {encodeBase64} from '../crypto/base64.js';
import {REGISTRY_ACTION_OUTPUT_SCHEMAS_V1} from './registryActionsV1.js';
import {REPOSITORY_REVIEW_WORKFLOW_V1} from '../workflows/builtins/repositoryReview.js';
import { StoredPromptLibraryRecordV1Schema } from '../prompts/library/promptLibraryRowsV1.js';
import { readPromptLibraryCatalogRecordV1, updatePromptLibraryRegistrySourcesV1, type PromptLibraryStackActionPortV1 } from '../prompts/library/promptLibraryCatalogV1.js';
import { BotTemplateArtifactV1Schema, BotTemplateContentV1Schema, projectBotTemplateArtifactHeaderV1 } from '../bots/templates/botTemplateV1.js';
const commit='1'.repeat(40);
const source=(id:string):RegistrySourceDescriptorV1=>({id,title:id,format:'git',kinds:['skill'],url:`https://github.com/account/${id}`,enabled:true,addedAt:0,origin:{kind:'user'},removable:true});
const tree={sha:'tree',tree:[{path:'review/SKILL.md',type:'blob',mode:'100644',sha:'blob',size:3},{path:'review',type:'tree',mode:'040000',sha:'subtree'}]};

describe('registry link operation',()=>{
  it('lists an asset pack without its bytes and reads the selected pinned pack from package content', async () => {
    const source: RegistrySourceDescriptorV1 = {
      id: 'plugin/expressions', title: 'Expressions', format: 'happier-catalog', kinds: ['asset'],
      packageContent: { pluginId: 'plugin', pluginVersion: '1.0.0', occurrenceId: 'installed', path: 'assets.json' },
      enabled: true, addedAt: 0, removable: false,
      origin: { kind: 'plugin', pluginId: 'plugin', localId: 'expressions', suppliers: ['machine'] },
    };
    const summary = { sourceId: source.id, kind: 'asset', itemId: 'hello', title: 'Hello', version: '2',
      assetPackMetadata: { itemType: 'sticker', itemCount: 1 } };
    const payload = { kind: 'asset', version: '2', itemType: 'sticker', items: [
      { id: 'wave', label: 'wave', mediaType: 'image/png', contentBase64: 'aGVsbG8=' },
    ] };
    let text = JSON.stringify({ v: 1, kind: 'happier-catalog', items: [{ summary, payload }] });
    const unavailable = async (): Promise<never> => { throw new Error('Package catalog must not use HTTP'); };
    const host = createRegistryHostV1({ host: 'node', readSources: async () => [source],
      http: { getJson: unavailable, getText: unavailable, getBytes: unavailable },
      packageContent: { read: async () => ({ text, fetchedAt: 1 }) },
    });

    const list = await host.fetchRequest({ op: 'list', sourceId: source.id, kind: 'asset' });
    expect(list).toMatchObject({ op: 'list', page: { status: { state: 'ok' }, items: [summary] } });
    expect(JSON.stringify(list)).not.toContain('aGVsbG8=');
    const read = { op: 'read', sourceId: source.id, kind: 'asset', itemId: 'hello', version: '2' } as const;
    await expect(host.fetchRequest(read)).resolves.toMatchObject({ op: 'read', item: { summary, payload } });
    const { op: _op, ...actionInput } = read;
    await expect(host.execute('registries.items.read', actionInput)).resolves.toMatchObject({ item: { summary, payload } });

    text = JSON.stringify({ v: 1, kind: 'happier-catalog', items: [{ summary, payload: { ...payload,
      items: [{ ...payload.items[0], itemType: 'emoji' }],
    } }] });
    await expect(host.fetchRequest(read)).resolves.toMatchObject({ op: 'error', status: { state: 'invalid_source' } });
  });

  it.each(['remote', 'package'] as const)('refuses a withdrawn legacy Starter version from %s content', async placement => {
    const catalogUrl = 'https://starters.test/catalog.json';
    const remote: RegistryRemoteSourceDescriptorV1 = { id: 'plugin/starters', title: 'Starters', format: 'happier-catalog', kinds: ['starter'],
      url: catalogUrl, enabled: true, addedAt: 0, origin: { kind: 'user' }, removable: true };
    let packageVersion = '1.0.0';
    let title = 'Reviewed starter';
    const value = () => ({ schemaVersion: 1, starters: [{ itemId: 'site', starter: {
      title, repository: 'https://github.com/happier/site', description: 'Small website', tags: ['website'], buildGoal: 'Build a website.',
    } }] });
    const forbidden = async (): Promise<never> => { throw new Error('Unexpected transport'); };
    const host = createRegistryHostV1({ host: 'node',
      readSources: async () => placement === 'remote' ? [remote] : [{
        id: remote.id, title: remote.title, format: remote.format, kinds: ['starter'], enabled: true, addedAt: 0,
        removable: false, origin: { kind: 'plugin', pluginId: 'plugin', localId: 'starters', suppliers: ['machine'] },
        packageContent: { pluginId: 'plugin', pluginVersion: packageVersion, occurrenceId: 'installed', path: 'starters.json' },
      }],
      http: { getJson: async () => ({ ok: true, fetchedAt: 1, value: value() }), getText: forbidden, getBytes: forbidden },
      packageContent: { read: async () => ({ text: JSON.stringify(value()), fetchedAt: 1 }) },
    });
    const selector = { op: 'read', sourceId: remote.id, kind: 'starter', itemId: 'site' } as const;
    const reviewed = await host.fetchRequest(selector);
    expect(reviewed).toMatchObject({ op: 'read', item: { summary: { title, version: expect.any(String) } } });
    if (reviewed.op !== 'read') throw new Error('Expected to review a Starter');
    const exact = { ...selector, version: reviewed.item.summary.version };
    expect(await host.fetchRequest(exact)).toEqual(reviewed);
    packageVersion = '2.0.0';
    title = 'Current starter';
    expect(await host.fetchRequest(selector)).toMatchObject({ op: 'read', item: { summary: { title } } });
    expect(await host.fetchRequest(exact)).toEqual({ op: 'error', status: { state: 'invalid_source' } });
  });

  it('resolves Cloud Community on a clean Account and reads the selected version directly', async () => {
    const sourceId = 'builtin:happier-community';
    const catalogUrl = 'https://index.example.test/v1/community-index/catalog.json';
    const summary = { sourceId, kind: 'theme', itemId: 'starlight', title: 'Starlight', version: '2' };
    const urls: string[] = [];
    const forbidden = async (): Promise<never> => { throw new Error('Unexpected transport'); };
    const host = createRegistryHostV1({ host: 'web',
      readSources: async () => listRegistrySourcesV1({ record: { v: 2, sources: [], disabledSourceIds: [] },
        pluginSources: [], communitySource: createHappierCommunitySourceV1('https://index.example.test') }),
      http: { getText: forbidden, getBytes: forbidden, getJson: async url => {
        urls.push(url);
        return { ok: true, fetchedAt: 1, value: url === catalogUrl
          ? { v: 1, kind: 'happier-catalog', items: [{ summary }] }
          : { summary, payload: { kind: 'theme', state: 'listing', version: '2', listing: { includes: [] } }, fetchedAt: 1 } };
      } },
    });
    await expect(host.fetchRequest({ op: 'list', sourceId, kind: 'theme' })).resolves.toMatchObject({
      op: 'list', page: { status: { state: 'ok' }, items: [summary] },
    });
    await expect(host.fetchRequest({ op: 'read', sourceId, kind: 'theme', itemId: 'starlight', version: '2' }))
      .resolves.toMatchObject({ op: 'read', item: { summary, payload: { kind: 'theme', version: '2' } } });
    expect(urls).toEqual([catalogUrl, 'https://index.example.test/v1/community-index/listings/starlight/versions/2']);
  });

  it('keeps a Store Bot pointer exact for preview and reads its current Community release for updates', async () => {
    const sourceId = 'builtin:happier-community';
    const catalogUrl = 'https://index.example.test/v1/community-index/catalog.json';
    const pointer = { sourceId, itemId: 'garden-bot', version: '1.0.0' };
    const publication = (version: string) => {
      const artifact = BotTemplateArtifactV1Schema.parse({ v: 1, state: 'released', release: { v: 1, version,
        releasedAtMs: 1, changelog: '', content: BotTemplateContentV1Schema.parse({ v: 1,
          identity: { name: 'Garden Bot', description: '' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden Bot', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden Bot', instructions: roleInstructionsFromTextV1(version), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] }, memoryRules: [],
          needs: { software: [], connectedAccounts: [], mcpServers: [] },
        }) } });
      return { kind: 'botTemplate' as const, version, artifactKind: 'bot_template.v1' as const,
        header: projectBotTemplateArtifactHeaderV1(artifact), body: JSON.stringify(artifact) };
    };
    const urls: string[] = [];
    const host = createRegistryHostV1({ host: 'web',
      readSources: async () => listRegistrySourcesV1({ record: { v: 2, sources: [], disabledSourceIds: [] },
        pluginSources: [], communitySource: createHappierCommunitySourceV1('https://index.example.test') }),
      http: { getText: async () => { throw new Error('Unexpected text transport'); }, getBytes: async () => { throw new Error('Unexpected byte transport'); },
        getJson: async url => {
          urls.push(url);
          if (url === catalogUrl) return { ok: true as const, fetchedAt: 1, value: { v: 1, kind: 'happier-catalog', items: [{
            summary: { ...pointer, kind: 'botTemplate', title: 'Garden Bot' },
          }] } };
          const version = url.endsWith('/versions/1.0.0') ? '1.0.0' : '1.1.0';
          return { ok: true as const, fetchedAt: 1, value: { fetchedAt: 1,
            summary: { sourceId, itemId: pointer.itemId, kind: 'botTemplate', title: 'Garden Bot', version }, payload: publication(version) } };
        } },
    });
    await expect(host.readStoreBotTemplate(pointer)).resolves.toMatchObject({
      source: { kind: 'registry', registryItem: pointer }, release: { version: '1.0.0' },
    });
    await expect(host.readStoreBotTemplateUpdate(pointer)).resolves.toMatchObject({
      source: { kind: 'registry', registryItem: { ...pointer, version: '1.1.0' } }, release: { version: '1.1.0' },
    });
    expect(urls).toEqual([
      'https://index.example.test/v1/community-index/listings/garden-bot/versions/1.0.0',
      'https://index.example.test/v1/community-index/listings/garden-bot/versions',
    ]);
  });

  it('browses and selects each typed member of one mixed catalog', async () => {
    const catalogUrl = 'https://catalog.example.test/bundles.json';
    const sourceId = 'mixed-catalog';
    const version = '2';
    const payloads = [
      { kind: 'designSystem', state: 'published', version, contentBase64: 'aGVsbG8=' },
      { kind: 'designTemplate', version, contentBase64: 'aGVsbG8=' },
      { kind: 'workflow', version, definition: REPOSITORY_REVIEW_WORKFLOW_V1 },
      { kind: 'theme', state: 'listing', version, listing: { includes: [] } },
    ] as const;
    const descriptor: RegistrySourceDescriptorV1 = { ...source(sourceId), format: 'happier-catalog', url: catalogUrl,
      kinds: payloads.map(payload => payload.kind) };
    const items = payloads.map(payload => ({ payload, summary: { sourceId, kind: payload.kind, itemId: payload.kind,
      title: payload.kind, version } }));
    const forbidden = async (): Promise<never> => { throw new Error('Unexpected transport'); };
    const host = createRegistryHostV1({ host: 'web', readSources: async () => [descriptor],
      http: { getText: forbidden, getBytes: forbidden, getJson: async url => {
        expect(url).toBe(catalogUrl);
        return { ok: true, fetchedAt: 1, value: { v: 1, kind: 'happier-catalog', items } };
      } },
    });
    for (const { summary, payload } of items) {
      await expect(host.fetchRequest({ op: 'list', sourceId, kind: summary.kind }))
        .resolves.toMatchObject({ op: 'list', page: { items: [summary] } });
      await expect(host.fetchRequest({ op: 'read', sourceId, kind: summary.kind, itemId: summary.itemId, version }))
        .resolves.toMatchObject({ op: 'read', item: { summary, payload } });
    }
  });

  it('carries form POST through admitted transport to the Chrome Web Store parser', async () => {
    const selected: RegistrySourceDescriptorV1 = { id: 'cws-test', title: 'CWS', format: 'chrome-web-store', kinds: ['browserExtension'], url: 'https://chromewebstore.google.com', enabled: true, addedAt: 0, origin: {kind: 'user'}, removable: true };
    const forbidden = async (): Promise<never> => { throw new Error('Unexpected transport'); };
    const http: RegistryHttpV1 = { getJson: forbidden, getText: forbidden, getBytes: forbidden,
      postForm: async (_url, body, opts) => {
        expect(opts?.source?.id).toBe(selected.id);
        expect(new URLSearchParams(body).get('f.req')).toContain('ublock');
        return {ok: true, fetchedAt: 1, value: readFileSync(new URL('./formats/fixtures/chromeWebStoreSearch.txt', import.meta.url), 'utf8')};
      },
    };
    const host = createRegistryHostV1({host: 'node', http, readSources: async () => [selected]});
    const result = await host.fetchRequest({op: 'list', sourceId: selected.id, kind: 'browserExtension', query: 'ublock'});
    expect(result).toMatchObject({op: 'list', page: {status: {state: 'ok'}}});
    if (result.op !== 'list') throw new Error('Expected list');
    expect(result.page.items).toHaveLength(20);
  });

  it('uses one admitted credential context for every transport read and refreshes it for the next fetch', async () => {
    const selected = source('vault-registry');
    let credential = 'first';
    const admitted: string[] = [];
    const reads: string[] = [];
    const forbidden = async (): Promise<never> => { throw new Error('Unadmitted registry transport'); };
    const host = createRegistryHostV1({ host: 'node', readSources: async () => [selected],
      http: { getJson: forbidden, getText: forbidden, getBytes: forbidden },
      admitSource: async descriptor => {
        expect(descriptor.id).toBe(selected.id);
        const captured = credential;
        admitted.push(captured);
        // HTTP transport boundary; real source selection and format adapters run.
        return { http: { getJson: async url => {
          reads.push(captured);
          return { ok: true, fetchedAt: 1, value: url.includes('/commits/') ? { sha: commit } : tree };
        }, getText: forbidden, getBytes: forbidden } };
      },
    });
    await expect(host.fetchRequest({ op: 'list', kind: 'skill', sourceId: selected.id }))
      .resolves.toMatchObject({ op: 'list', page: { status: { state: 'ok' }, total: 1 } });
    credential = 'rotated';
    await expect(host.fetchRequest({ op: 'list', kind: 'skill', sourceId: selected.id }))
      .resolves.toMatchObject({ op: 'list', page: { status: { state: 'ok' }, total: 1 } });
    expect(admitted).toEqual(['first', 'rotated']);
    expect(reads).toEqual(['first', 'first', 'rotated', 'rotated']);
  });

  it('reads a reviewed packaged app through the public Action while preserving its selected source pin', async () => {
    const packaged: RegistrySourceDescriptorV1 = {
      id: 'plugin/apps', title: 'Apps', format: 'happier-catalog', kinds: ['app'],
      packageContent: { pluginId: 'plugin', pluginVersion: '1.0.0', occurrenceId: 'installed', path: 'apps.json' },
      enabled: true, addedAt: 0, removable: false,
      origin: { kind: 'plugin', pluginId: 'plugin', localId: 'apps', suppliers: ['machine'] },
    };
    const catalog = readFileSync(new URL('../../../plugins/deployment-templates/resources/registry/apps.json', import.meta.url), 'utf8');
    const forbidden = async (): Promise<never> => { throw new Error('Package catalog must not use HTTP'); };
    const host = createRegistryHostV1({ host: 'node', readSources: async () => [packaged],
      http: { getJson: forbidden, getText: forbidden, getBytes: forbidden },
      packageContent: { read: async () => ({ fetchedAt: 1, text: catalog }) },
    });
    const operand = { kind: 'app' as const, sourceId: packaged.id, itemId: 'postgresql' };
    const before = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(await host.execute('registries.items.read', operand)).item;
    if (before.payload.kind !== 'app' || before.payload.state !== 'ready') throw new Error('Expected packaged app');
    const reviewed = { ...before.payload.app, title: 'Reviewed packaged database' };
    const corrected = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(await host.execute('registries.items.read', {
      ...operand, version: before.summary.version, appMappingCorrection: { document: JSON.stringify(reviewed) },
    })).item;
    expect(corrected.payload).toEqual({ kind: 'app', state: 'ready', app: reviewed, ref: before.payload.ref });
    expect(corrected.summary.version).toBe(before.summary.version);
  });

  it('reuses one admitted source inside an operation and reads authority again for the next operation', async () => {
    const packaged: RegistrySourceDescriptorV1 = {
      id: 'plugin/apps', title: 'Apps', format: 'happier-catalog', kinds: ['app'],
      packageContent: { pluginId: 'plugin', pluginVersion: '1.0.0', occurrenceId: 'installed', path: 'apps.json' },
      enabled: true, addedAt: 0, removable: false,
      origin: { kind: 'plugin', pluginId: 'plugin', localId: 'apps', suppliers: ['machine'] },
    };
    let sources = [packaged];
    let reads = 0;
    const forbidden = async (): Promise<never> => { throw new Error('Package catalog must not use HTTP'); };
    const host = createRegistryHostV1({ host: 'node', readSources: async () => { reads++; return sources; },
      http: { getJson: forbidden, getText: forbidden, getBytes: forbidden },
      packageContent: { read: async () => ({ fetchedAt: 1, text: '{"schemaVersion":1,"apps":[]}' }) },
    });
    await host.withSource(packaged.id, async (admitted, fetch) => {
      expect(admitted.id).toBe(packaged.id);
      sources = [];
      expect(await fetch({ op: 'list', kind: 'app' })).toMatchObject({ op: 'list', page: { items: [] } });
      expect(await fetch({ op: 'list', kind: 'app' })).toMatchObject({ op: 'list', page: { items: [] } });
    });
    expect(reads).toBe(1);
    await expect(host.withSource(packaged.id, async () => undefined)).rejects.toMatchObject({ status: { state: 'invalid_source' } });
    expect(reads).toBe(2);
  });
  it('retains app source detection without probing app catalogs for a selected skill link', async () => {
    const requests: string[] = [];
    const url = 'https://github.com/owner/catalog';
    const indexUrl = 'https://raw.githubusercontent.com/owner/catalog/HEAD/templates/service-templates.json';
    const forbidden = async (): Promise<never> => { throw new Error('Detection cannot read selected bodies'); };
    const http: RegistryHttpV1 = { getJson: async target => {
      requests.push(target);
      if (target === indexUrl) return { ok: true, fetchedAt: 1, value: { database: { slogan: 'Database' } } };
      if (target.endsWith('/.claude-plugin/marketplace.json')) return { ok: true, fetchedAt: 1, value: { plugins: [] } };
      throw new Error(`Unexpected detection request: ${target}`);
    }, getText: forbidden, getBytes: forbidden };
    const host = createRegistryHostV1({ host: 'web', http, readSources: async () => [] });
    expect(await host.execute('registries.sources.detect', { url })).toMatchObject({ detected: {
      format: 'coolify-templates', kinds: ['app'],
    } });
    expect(requests).toEqual([indexUrl]);
    requests.length = 0;
    expect(await host.fetchRequest({ op: 'link', url })).toEqual({ op: 'link', items: [] });
    expect(requests.length).toBeGreaterThan(0);
    expect(requests).not.toContain(indexUrl);
  });
  it('rejects skill files from an app package catalog before reading package content', async () => {
    const packaged: RegistrySourceDescriptorV1 = {
      id: 'plugin/apps', title: 'Apps', format: 'happier-catalog', kinds: ['app'],
      packageContent: { pluginId: 'plugin', pluginVersion: '1.0.0', occurrenceId: 'installed', path: 'apps.json' },
      enabled: true, addedAt: 0, removable: false,
      origin: { kind: 'plugin', pluginId: 'plugin', localId: 'apps', suppliers: ['machine'] },
    };
    let packageReads = 0;
    const forbidden = async (): Promise<never> => { throw new Error('Package catalog must not use HTTP'); };
    const host = createRegistryHostV1({ host: 'node', readSources: async () => [packaged],
      http: { getJson: forbidden, getText: forbidden, getBytes: forbidden },
      packageContent: { read: async () => { packageReads++; return { fetchedAt: 1, text: '{"schemaVersion":1,"apps":[]}' }; } },
    });
    expect(await host.fetchRequest({ op: 'files', kind: 'skill', sourceId: packaged.id, itemId: 'app', version: '1.0.0' }))
      .toEqual({ op: 'error', status: { state: 'invalid_source' } });
    expect(packageReads).toBe(0);
    expect(await host.fetchRequest({ op: 'list', kind: 'app', sourceId: packaged.id }))
      .toMatchObject({ op: 'list', page: { status: { state: 'ok' }, items: [] } });
    expect(packageReads).toBe(1);
  });
  it.each([
    ['tree/main/skills/pdf', 'skills/pdf', 'main'],
    ['blob/main/skills/pdf/SKILL.md', 'skills/pdf', 'main'],
    ['blob/main/SKILL.md', '', 'main'],
    ['tree/release%2Fv1/skills/pdf/', 'skills/pdf', 'release%2Fv1'],
  ])('reads the selected GitHub skill despite a repository-root marketplace: %s', async (suffix, path, ref) => {
    const url = `https://github.com/anthropics/skills/${suffix}`;
    const prefix = path ? path + '/' : '';
    const requests: string[] = [];
    const markdown = '---\nname: pdf\ndescription: PDF tools\n---\nInstructions';
    const file = { path: 'SKILL.md', unixMode: 0o644 as const, bytes: new TextEncoder().encode(markdown) };
    const http: RegistryHttpV1 = {
      getJson: async target => {
        requests.push(target);
        if (target === 'https://raw.githubusercontent.com/anthropics/skills/HEAD/.claude-plugin/marketplace.json'
          || target === 'https://raw.githubusercontent.com/anthropics/skills/main/.claude-plugin/marketplace.json') {
          return { ok: true, fetchedAt: 1, value: { plugins: [{ name: 'documents', source: './' }] } };
        }
        if (target.endsWith('/marketplace.json')) return { ok: false, status: { state: 'invalid_source' } };
        if (target.includes('/commits/')) return { ok: true, fetchedAt: 1, value: { sha: commit } };
        if (target.includes('/git/trees/')) return { ok: true, fetchedAt: 1, value: { sha: computeGitTreeShaV1([file]), tree: [
          ...(path ? [{ path, type: 'tree', mode: '040000', sha: computeGitTreeShaV1([file]) },
            { path: 'skills/other/SKILL.md', type: 'blob', mode: '100644', sha: '3'.repeat(40), size: 1 }] : []),
          { path: prefix + 'SKILL.md', type: 'blob', mode: '100644', sha: computeGitBlobShaV1(file.bytes), size: file.bytes.length },
        ] } };
        return { ok: true, fetchedAt: 1, value: { name: 'skills' } };
      },
      getText: async target => {
        expect(target).toBe(`https://raw.githubusercontent.com/anthropics/skills/${commit}/${prefix}SKILL.md`);
        return { ok: true, fetchedAt: 1, value: markdown };
      },
      getBytes: async () => ({ ok: true, fetchedAt: 1, value: file.bytes }),
    };
    const host = createRegistryHostV1({ host: 'node', http, readSources: async () => [] });
    const items = await host.readLinkSkills(url);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ summary: { title: 'pdf', version: commit }, payload: { kind: 'skill', skill: {
      ref: { repo: 'https://github.com/anthropics/skills', path, commit },
    } } });
    expect(await host.fetchLinkSkillFiles(url, items[0]!)).toEqual([file]);
    expect(requests).toContain(`https://api.github.com/repos/anthropics/skills/commits/${ref}`);
  });
  it('opens a skills.sh page link with or without its final slash', async () => {
    const bytes = new TextEncoder().encode('---\nname: pdf\n---\nInstructions');
    const file = { path: 'SKILL.md', unixMode: 0o644 as const, bytes };
    const requests: string[] = [];
    const http: RegistryHttpV1 = {
      getJson: async target => {
        requests.push(target);
        return { ok: true, fetchedAt: 1, value: target.includes('/commits/') ? { sha: commit } : { sha: '2'.repeat(40), tree: [
        { path: 'skills/pdf', type: 'tree', mode: '040000', sha: computeGitTreeShaV1([file]) },
        { path: 'skills/pdf/SKILL.md', type: 'blob', mode: '100644', sha: computeGitBlobShaV1(bytes), size: bytes.length },
      ] } };
      },
      getText: async () => ({ ok: true, fetchedAt: 1, value: new TextDecoder().decode(bytes) }),
      getBytes: async () => ({ ok: true, fetchedAt: 1, value: bytes }),
    };
    const skillsSource: RegistrySourceDescriptorV1 = {
      id: 'skills', title: 'Skills', format: 'skills-sh', url: 'https://skills.sh', kinds: ['skill'],
      enabled: true, addedAt: 0, origin: { kind: 'user' }, removable: true,
    };
    const host = createRegistryHostV1({ host: 'node', http, readSources: async () => [skillsSource] });
    const [plain, slashed] = await Promise.all(['', '/'].map(end => host.readLinkSkills(`https://skills.sh/owner/repo/pdf${end}`)));
    expect(plain).toMatchObject([{ summary: { itemId: 'owner/repo/pdf', title: 'pdf' } }]);
    expect(slashed?.map(item => item.summary)).toEqual(plain?.map(item => item.summary));
    requests.length = 0;
    await expect(host.readRegistryItem({ sourceId: skillsSource.id, itemId: 'owner/repo/pdf', version: commit }))
      .resolves.toMatchObject({ summary: { itemId: 'owner/repo/pdf', version: commit } });
    expect(requests.filter(url => url.includes('/git/trees/'))).toEqual([
      `https://api.github.com/repos/owner/repo/git/trees/${commit}?recursive=1`,
    ]);
  });
  it.each(['rate_limited','auth_failed'] as const)('preserves %s during detection without continuing quota requests',async state=>{
    const requests:string[]=[];
    const fail=async(url:string)=>{requests.push(url);return {ok:false as const,status:{state}};};
    const host=createRegistryHostV1({host:'web',readSources:async()=>[],http:{getJson:fail,getText:fail,getBytes:fail}});
    expect(await host.fetchRequest({op:'link',url:'https://github.com/owner/limited'})).toEqual({op:'error',status:{state}});
    // Skill-link auth detection tries the marketplace, then repository;
    // a quota refusal must stop at the first response.
    expect(requests).toHaveLength(state==='rate_limited'?1:2);
  });
  it('reads a native marketplace Skill Link through the Machine when only the Machine can reach the index', async () => {
    const url = 'https://marketplace.example.test/catalog/marketplace.json';
    const repo = 'https://github.com/acme/review';
    const markdown = '---\nname: review\n---\nReview instructions';
    const bytes = new TextEncoder().encode(markdown);
    const subtree = computeGitTreeShaV1([{ path: 'SKILL.md', unixMode: 0o644, bytes }]);
    const readable: RegistryHttpV1 = {
      getJson: async target => {
        if (target === url) return { ok: true, fetchedAt: 1, value: { plugins: [{ name: 'review', source: { source: 'url', url: repo } }] } };
        if (target.includes('/commits/')) return { ok: true, fetchedAt: 1, value: { sha: commit } };
        if (target.includes('/git/trees/')) return { ok: true, fetchedAt: 1, value: { sha: '2'.repeat(40), tree: [
          { path: 'review', type: 'tree', mode: '040000', sha: subtree },
          { path: 'review/SKILL.md', type: 'blob', mode: '100644', sha: computeGitBlobShaV1(bytes), size: bytes.length },
        ] } };
        if (target.endsWith('/plugin.json')) return { ok: false, status: { state: 'invalid_source' } };
        throw new Error(`Unexpected registry JSON: ${target}`);
      },
      getText: async () => ({ ok: true, fetchedAt: 1, value: markdown }),
      getBytes: async () => ({ ok: true, fetchedAt: 1, value: bytes }),
    };
    const readSources = async () => [];
    const owner = createRegistryHostV1({ host: 'node', http: readable, readSources });
    let indexReachable = true;
    const native = createRegistryHostV1({ host: 'native', readSources, http: { ...readable, getJson: async (target, options) => {
      if (target === url && !indexReachable) throw new TypeError('Network request failed');
      return readable.getJson(target, options);
    } }, daemonFetch: request => owner.fetchRequest(request) });
    const request = { op: 'link', url } as const;
    const control = await native.fetchRequest(request);
    expect(control).toMatchObject({ op: 'link', items: [{ summary: { title: 'review' }, payload: { kind: 'skill' } }] });
    indexReachable = false;
    expect(await native.fetchRequest(request)).toEqual(control);
  });
  it('reuses the repository reader across marketplace listing and pinned skill reads, then refreshes the next operation',async()=>{
    const requests:string[]=[];
    const names=['review','release','debug'];
    const markdown=(name:string)=>`---\nname: ${name}\n---\nInstructions`;
    const bytes=(name:string)=>new TextEncoder().encode(markdown(name));
    const http:RegistryHttpV1={getJson:async url=>{
      requests.push(url);
      return {ok:true,fetchedAt:2,value:url.endsWith('marketplace.json')?{plugins:names.map(name=>({name,source:`./plugins/${name}`}))}
        :url.endsWith('plugin.json')?{}:url.includes('/commits/')?{sha:commit}:{sha:'2'.repeat(40),tree:names.flatMap(name=>[
          {path:`plugins/${name}/skills/${name}`,type:'tree',mode:'040000',sha:computeGitTreeShaV1([{path:'SKILL.md',unixMode:0o644,bytes:bytes(name)}])},
          {path:`plugins/${name}/skills/${name}/SKILL.md`,type:'blob',mode:'100644',sha:computeGitBlobShaV1(bytes(name)),size:bytes(name).length},
        ])}};
    },getText:async url=>({ok:true,fetchedAt:2,value:markdown(url.split('/').at(-2)!)}),
      getBytes:async url=>({ok:true,fetchedAt:2,value:bytes(url.split('/').at(-2)!)})};
    const host=createRegistryHostV1({host:'web',http,readSources:async()=>[]});
    for(let operation=1;operation<=2;operation++){
      const items=await host.readLinkSkills('https://github.com/owner/market');
      expect(items.map(item=>item.summary.title)).toEqual(names);
      await Promise.all(items.map(item=>host.fetchLinkSkillFiles('https://github.com/owner/market',item)));
      expect(requests.filter(url=>url.includes('/commits/'))).toHaveLength(operation);
      expect(requests.filter(url=>url.includes('/git/trees/'))).toHaveLength(operation);
    }
  });
  it('retains the prescribed file transport fallback and refuses changed pinned bytes',async()=>{
    const markdown='---\nname: review\n---\nInstructions';
    const bytes=new TextEncoder().encode(markdown);
    const file={path:'SKILL.md',unixMode:0o644 as const,bytes};
    let transportFails=false,corrupted=false;
    const daemonRequests:unknown[]=[];
    const http:RegistryHttpV1={getJson:async url=>url.endsWith('marketplace.json')?{ok:false,status:{state:'invalid_source'}}
      :{ok:true,fetchedAt:2,value:url.includes('/commits/')?{sha:commit}:url.includes('/git/trees/')?{sha:'2'.repeat(40),tree:[
        {path:'review',type:'tree',mode:'040000',sha:computeGitTreeShaV1([file])},
        {path:'review/SKILL.md',type:'blob',mode:'100644',sha:computeGitBlobShaV1(bytes),size:bytes.length},
      ]}:{name:'skills'}},getText:async()=>({ok:true,fetchedAt:2,value:markdown}),getBytes:async()=>{
        if(transportFails)throw new TypeError('Raw-file transport unavailable');
        return {ok:true,fetchedAt:2,value:corrupted?new TextEncoder().encode(markdown+' changed'):bytes};
      }};
    const host=createRegistryHostV1({host:'web',http,readSources:async()=>[],daemonFetch:async request=>{
      daemonRequests.push(request);return {op:'files',files:[{path:'SKILL.md',unixMode:0o644,contentBase64:encodeBase64(bytes)}]};
    }});
    const item=(await host.readLinkSkills('https://github.com/owner/skills'))[0]!;
    transportFails=true;
    expect(await host.fetchLinkSkillFiles('https://github.com/owner/skills',item)).toEqual([file]);
    expect(daemonRequests).toEqual([{op:'linkFiles',url:'https://github.com/owner/skills',itemId:'review',version:commit,
      ref:item.payload.skill.ref}]);
    transportFails=false;corrupted=true;
    await expect(host.fetchLinkSkillFiles('https://github.com/owner/skills',item)).rejects.toThrow('registry_blob_sha_mismatch');
    expect(daemonRequests).toHaveLength(1);
  });
});

describe('registry final transport failure classification',()=>{
  it.each(['native','web'] as const)('keeps healthy source pages when %s placement exhausts a network TypeError',async hostKind=>{
    const http:RegistryHttpV1={getJson:async url=>{if(url.includes('/failing/'))throw new TypeError('network unavailable');return {ok:true,fetchedAt:2,value:url.includes('/commits/')?{sha:commit}:tree};},
      getText:async()=>({ok:true,fetchedAt:2,value:'text'}),getBytes:async()=>({ok:true,fetchedAt:2,value:new Uint8Array()})};
    const host=createRegistryHostV1({host:hostKind,http,readSources:async()=>[source('failing'),source('healthy')],
      daemonFetch:async request=>{expect(hostKind).toBe('web');expect(request).toEqual({op:'list',sourceId:'failing',kind:'skill'});throw new TypeError('daemon transport unavailable');}});
    expect(await host.execute('registries.items.list',{kind:'skill'})).toMatchObject({pages:[
      {sourceId:'failing',status:{state:'unreachable'},items:[]},{sourceId:'healthy',status:{state:'ok'},items:[{itemId:'review',version:commit}]},
    ]});
  });
  it.each([new DOMException('Cancelled','AbortError'),new TypeError('custom cancellation reason')])('preserves cancellation instead of falling back or returning unreachable',async reason=>{
    const controller=new AbortController();const cancelled=async()=>{controller.abort(reason);throw reason;};
    const host=createRegistryHostV1({host:'web',signal:controller.signal,http:{getJson:cancelled,getText:cancelled,getBytes:cancelled},readSources:async()=>[source('failing')],
      daemonFetch:async()=>{throw new Error('cancelled request must not fall back');}});
    await expect(host.execute('registries.items.list',{kind:'skill'})).rejects.toBe(reason);
  });
  it('does not classify a miswired successful HTTP value as a transport failure',async()=>{
    const http:RegistryHttpV1={getJson:async url=>({ok:true,fetchedAt:2,value:url.includes('/commits/')?{sha:commit}:tree}),
      // Deliberately invalid external text-success fixture: the real parser raises a programming TypeError.
      getText:async()=>({ok:true,fetchedAt:2,value:undefined as unknown as string}),getBytes:async()=>({ok:true,fetchedAt:2,value:new Uint8Array()})};
    const host=createRegistryHostV1({host:'native',http,readSources:async()=>[source('healthy')]});
    await expect(host.fetchRequest({op:'read',kind:'skill',sourceId:'healthy',itemId:'review'})).rejects.toBeInstanceOf(TypeError);
  });
  it('follows the prescribed web user-link fallback when URL discovery itself loses transport',async()=>{
    const lost=async()=>{throw new TypeError('network unavailable');};
    const host=createRegistryHostV1({host:'web',http:{getJson:lost,getText:lost,getBytes:lost},readSources:async()=>[],
      daemonFetch:async request=>{expect(request).toEqual({op:'link',url:'https://github.com/account/repository'});return {op:'link',items:[]};}});
    expect(await host.readLinkSkills('https://github.com/account/repository')).toEqual([]);
  });
  it('preserves non-network programmer errors raised inside a transport implementation',async()=>{
    const original=new Error('programmer failure');const failed=async()=>{throw original;};
    const host=createRegistryHostV1({host:'native',http:{getJson:failed,getText:failed,getBytes:failed},readSources:async()=>[source('healthy')]});
    await expect(host.execute('registries.items.list',{kind:'skill'})).rejects.toBe(original);
  });
});

describe('vendor marketplace detection', () => {
  const rawRoot = 'https://raw.githubusercontent.com/owner/market/HEAD/';
  const repoUrl = 'https://github.com/owner/market';

  it.each([
    ['Claude index', rawRoot + '.claude-plugin/marketplace.json', rawRoot + '.claude-plugin/marketplace.json'],
    ['Codex index', rawRoot + '.agents/plugins/marketplace.json', rawRoot + '.agents/plugins/marketplace.json'],
    ['Cursor index', rawRoot + '.cursor-plugin/marketplace.json', rawRoot + '.cursor-plugin/marketplace.json'],
    ['Claude repo', repoUrl, rawRoot + '.claude-plugin/marketplace.json'],
    ['Codex repo', repoUrl, rawRoot + '.agents/plugins/marketplace.json'],
    ['Cursor repo', repoUrl, rawRoot + '.cursor-plugin/marketplace.json'],
    ['Codex index on a GitHub branch', repoUrl + '/blob/release/collections/.agents/plugins/marketplace.json',
      'https://raw.githubusercontent.com/owner/market/release/collections/.agents/plugins/marketplace.json'],
  ])('advertises plugins and skills for a %s', async (_layout, url, indexUrl) => {
    const unused = async () => { throw new Error('Detection should only fetch JSON'); };
    const http: RegistryHttpV1 = {
      getJson: async target => target === indexUrl
        ? { ok: true, fetchedAt: 1, value: { plugins: [{ name: 'review', source: './plugins/review' }] } }
        : target === 'https://api.github.com/repos/owner/market'
          ? { ok: true, fetchedAt: 1, value: { name: 'market' } }
          : { ok: false, status: { state: 'invalid_source' } },
      getText: unused,
      getBytes: unused,
    };
    expect(await detectRegistrySourceV1({ http }, url)).toMatchObject({
      format: 'claude-marketplace', kinds: ['skill', 'plugin'],
    });
  });

  it('does not admit unrelated JSON as a marketplace based on its filename', async () => {
    const unused = async () => { throw new Error('Detection should only fetch JSON'); };
    const http: RegistryHttpV1 = { getJson: async () => ({ ok: true, fetchedAt: 1, value: { plugins: {} } }),
      getText: unused, getBytes: unused };
    expect(await detectRegistrySourceV1({ http }, 'https://owner.example/marketplace.json')).toEqual({ unsupported: 'unknown_format' });
  });
});

/** Only the Account row's storage is replaced; every edit still goes through its owner and revision. */
function accountRegistrySources() {
  let revision = 0;
  let stored = StoredPromptLibraryRecordV1Schema.parse({ key: 'registry-sources', value: { v: 2, sources: [], disabledSourceIds: [] } });
  const port: PromptLibraryStackActionPortV1 = { serverId: 'account-test', assertCurrent() {},
    readCatalog: async () => ({ catalog: { status: 'ready', rows: [{ record: stored, revision }], tombstones: [], diagnostics: [] } }),
    writeRecord: async input => { if (input.expectedRevision !== revision) return { status: 'conflict', revision };
      stored = StoredPromptLibraryRecordV1Schema.parse(input.record); return { status: 'updated', revision: ++revision }; } };
  const readSources = async () => {
    const read = readPromptLibraryCatalogRecordV1({ ...await port.readCatalog(), key: 'registry-sources' });
    if (read.status !== 'ready' || read.record.key !== 'registry-sources') throw new Error('Expected Account sources');
    return listRegistrySourcesV1({ record: read.record.value, pluginSources: [] });
  };
  return { readSources, revision: () => revision,
    mutateSources: (mutation: Parameters<typeof updatePromptLibraryRegistrySourcesV1>[1]) => updatePromptLibraryRegistrySourcesV1(port, mutation),
    saved: async () => (await readSources()).filter(source => source.origin.kind === 'user') };
}

describe('adding a saved registry again for another kind', () => {
  const unused = async (): Promise<never> => { throw new Error('Unexpected transport'); };

  it('adds Plugins to a marketplace saved for Skills, once', async () => {
    const account = accountRegistrySources();
    const host = createRegistryHostV1({ host: 'web', ...account, http: { getText: unused, getBytes: unused,
      getJson: async () => ({ ok: true, fetchedAt: 1, value: { plugins: [] } }) } });
    const url = 'https://team.example/marketplace.json';
    await host.execute('registries.sources.create', { url, kinds: ['skill'] });
    expect(await host.execute('registries.sources.create', { url, kinds: ['plugin'] }))
      .toMatchObject({ existing: true, source: { url, kinds: expect.arrayContaining(['skill', 'plugin']) } });
    for (const kind of ['skill', 'plugin'] as const) {
      const listed = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.sources.list'].parse(await host.execute('registries.sources.list', { kind }));
      expect(listed.sources.filter(source => source.origin.kind === 'user')).toMatchObject([{ url }]);
    }
    const revision = account.revision();
    await host.execute('registries.sources.create', { url, kinds: ['plugin'] });
    expect(account.revision()).toBe(revision);
    await expect(host.execute('registries.sources.create', { url, kinds: ['theme'] })).rejects.toThrow('invalid_source_kind');
    expect(account.revision()).toBe(revision);
  });

  it.each(['App', 'Machine'] as const)('adds MCP servers to a catalog saved for Skills through the %s', async placement => {
    const account = accountRegistrySources();
    const url = 'https://team.example/catalog.json';
    const token = placement === 'Machine' ? { secretRef: 'happier:shared-secret:v1:private-resource' } : undefined;
    const http: RegistryHttpV1 = { getText: unused, getBytes: unused, getJson: async address => address === url
      ? { ok: true, fetchedAt: 1, value: { v: 1, kind: 'happier-catalog', items: (['skill', 'mcpServer'] as const).map(kind => ({
        summary: { sourceId: 'team', kind, itemId: kind, title: kind, version: '1' } })) } }
      : { ok: false, status: { state: 'invalid_source' } } };
    const machine = createRegistryHostV1({ host: 'node', ...account, http });
    const offline = async (): Promise<never> => { throw new TypeError('Network request failed'); };
    const app = createRegistryHostV1({ host: 'web', ...account, http: token ? { getJson: offline, getText: offline, getBytes: offline } : http,
      createSourceOnDaemon: async input => REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.sources.create'].parse(
        await machine.execute('registries.sources.create', input)) });
    await app.execute('registries.sources.create', { url, kinds: ['skill'], ...(token ? { token } : {}) });
    expect(await account.saved()).toMatchObject([{ kinds: ['skill'] }]);
    expect(await app.execute('registries.sources.create', { url, kinds: ['mcpServer'] }))
      .toMatchObject({ existing: true, source: { kinds: ['skill', 'mcpServer'] } });
    expect(await account.saved()).toMatchObject([{ url, kinds: ['skill', 'mcpServer'] }]);
    // The catalog lists no theme, so nothing is saved and nothing is claimed.
    await expect(app.execute('registries.sources.create', { url, kinds: ['theme'] })).rejects.toThrow('invalid_source_kind');
    expect(await account.saved()).toMatchObject([{ url, kinds: ['skill', 'mcpServer'] }]);
  });

  it('says so when the saved catalog cannot be read for the added kind', async () => {
    const existing: RegistrySourceDescriptorV1 = { ...source('existing'), format: 'happier-catalog', url: 'https://team.example/catalog.json' };
    const host = createRegistryHostV1({ host: 'native', readSources: async () => [existing], mutateSources: unused,
      http: { getText: unused, getBytes: unused, getJson: async () => { throw new TypeError('Network request failed'); } } });
    await expect(host.execute('registries.sources.create', { url: existing.url, kinds: ['mcpServer'] })).rejects.toMatchObject({ status: { state: 'unreachable' } });
  });

  it('adds a built-in marketplace as an own source for a kind the built-in one does not offer', async () => {
    const account = accountRegistrySources();
    const url = 'https://raw.githubusercontent.com/openai/plugins/HEAD/.agents/plugins/marketplace.json';
    const host = createRegistryHostV1({ host: 'web', ...account, http: { getText: unused, getBytes: unused,
      getJson: async () => ({ ok: true, fetchedAt: 1, value: { plugins: [] } }) } });
    expect(await host.execute('registries.sources.create', { url, kinds: ['plugin'] })).toMatchObject({ existing: true, source: { id: 'builtin:codex-plugins' } });
    expect(await host.execute('registries.sources.create', { url, kinds: ['skill'] })).toMatchObject({ existing: false });
    expect(await account.saved()).toMatchObject([{ url, kinds: ['skill'] }]);
  });

  it('saves Skills and Design from one repository as two sources, once each', async () => {
    const account = accountRegistrySources();
    const url = 'https://github.com/team/designs';
    const api = 'https://api.github.com/repos/team/designs';
    const http: RegistryHttpV1 = { getText: unused, getBytes: unused, getJson: async address =>
      address === api ? { ok: true, fetchedAt: 1, value: { name: 'designs', default_branch: 'main' } }
        : address.startsWith(`${api}/commits/`) ? { ok: true, fetchedAt: 1, value: { sha: commit } }
          : address.startsWith(`${api}/git/trees/`) ? { ok: true, fetchedAt: 1, value: { sha: 'c'.repeat(40), truncated: false,
            tree: [{ path: 'DESIGN.md', type: 'blob', mode: '100644', sha: 'b'.repeat(40), size: 6 }] } }
            : { ok: false, status: { state: 'invalid_source' } } };
    const host = createRegistryHostV1({ host: 'node', ...account, http });
    await host.execute('registries.sources.create', { url, kinds: ['skill'] });
    const design = await host.execute('registries.sources.create', { url, kinds: ['designSystem'] });
    expect(design).toMatchObject({ existing: false, source: { format: 'design-md' } });
    expect((await account.saved()).map(source => [source.format, source.kinds])).toEqual([['git', ['skill']], ['design-md', ['designSystem']]]);
    const revision = account.revision();
    for (const kind of ['skill', 'designSystem'] as const) {
      expect(await host.execute('registries.sources.create', { url, kinds: [kind] })).toMatchObject({ existing: true, source: { kinds: [kind] } });
    }
    expect(account.revision()).toBe(revision);
  });

  it('keeps the kinds of both when two devices add the same registry at once', async () => {
    const account = accountRegistrySources();
    const host = createRegistryHostV1({ host: 'web', ...account, readSources: async () => [], http: { getText: unused, getBytes: unused,
      getJson: async () => ({ ok: true, fetchedAt: 1, value: { plugins: [] } }) } });
    const url = 'https://team.example/marketplace.json';
    await host.execute('registries.sources.create', { url, kinds: ['skill'] });
    await host.execute('registries.sources.create', { url, kinds: ['plugin'] });
    expect(await account.saved()).toMatchObject([{ kinds: expect.arrayContaining(['skill', 'plugin']) }]);
  });
});

describe('registry source admission', () => {
  it('preserves a stored catalog token refusal while leaving an unreachable source intact', async () => {
    const existing: RegistrySourceDescriptorV1 = { ...source('existing'), format: 'happier-catalog',
      kinds: ['plugin'], url: 'https://catalog.example/index.json',
      token: { secretRef: 'happier:shared-secret:v1:private-resource' } };
    const unused = async () => { throw new Error('Stored token detection must use admitted transport and leave the row intact'); };
    let state: 'auth_failed' | 'unreachable' = 'auth_failed';
    const host = createRegistryHostV1({ host: 'node', readSources: async () => [existing],
      http: { getJson: unused, getText: unused, getBytes: unused }, mutateSources: unused,
      admitSource: async () => ({ http: { getText: unused, getBytes: unused, getJson: async () => ({ ok: false, status: { state } }) } }),
    });
    await expect(host.execute('registries.sources.create', { url: existing.url })).rejects.toMatchObject({
      code: 'auth_failed', status: { state: 'auth_failed' },
    });
    state = 'unreachable';
    await expect(host.execute('registries.sources.create', { url: existing.url })).resolves.toEqual({ source: existing, existing: true });
  });

  it('carries a delegated re-add revision conflict back to the caller', async () => {
    const existing: RegistrySourceDescriptorV1 = { ...source('existing'), format: 'happier-catalog',
      kinds: ['plugin'], url: 'https://catalog.example/index.json',
      token: { secretRef: 'happier:shared-secret:v1:private-resource' } };
    const refusal = createActionExecuteFailureError({
      ok: false, errorCode: 'registry_revision_conflict', error: 'registry_revision_conflict',
    });
    const unused = async () => { throw new TypeError('The App cannot reach this private registry'); };
    const host = createRegistryHostV1({ host: 'web', readSources: async () => [existing],
      http: { getJson: unused, getText: unused, getBytes: unused }, mutateSources: unused,
      createSourceOnDaemon: async () => { throw refusal; } });
    await expect(host.execute('registries.sources.create', { url: existing.url })).rejects.toBe(refusal);
  });

  it.each(['git', 'happier-catalog'] as const)('returns an existing %s source for a canonical-equivalent URL before fetching or writing', async format => {
    const existing: RegistrySourceDescriptorV1 = { ...source('existing'), format,
      kinds: format === 'happier-catalog' ? ['plugin'] : ['skill'],
      url: format === 'happier-catalog' ? 'https://catalog.example/index.json' : 'https://github.com/acme/skills' };
    const forbidden = async () => { throw new TypeError('Catalog transport unavailable'); };
    const host = createRegistryHostV1({ host: 'node', readSources: async () => [existing],
      http: { getJson: forbidden, getText: forbidden, getBytes: forbidden }, mutateSources: forbidden });
    expect(await host.execute('registries.sources.create', {
      url: format === 'happier-catalog' ? ' https://CATALOG.example/index.json ' : 'https://GitHub.com/acme/skills.git/',
      title: 'Must not replace the saved title',
    })).toEqual({ source: existing, existing: true });
  });

  it('refuses removal or rename of a built-in before persistence', async () => {
    const sources = listRegistrySourcesV1({ record: { v: 2, sources: [], disabledSourceIds: [] }, pluginSources: [] });
    const forbidden = async () => { throw new Error('Built-in authority must not fetch or write'); };
    const host = createRegistryHostV1({ host: 'node', readSources: async () => sources,
      http: { getJson: forbidden, getText: forbidden, getBytes: forbidden }, mutateSources: forbidden });
    await expect(host.execute('registries.sources.delete', { sourceId: 'builtin:skills-sh' })).rejects.toThrow('not_removable');
    await expect(host.execute('registries.sources.update', { sourceId: 'builtin:skills-sh', title: 'Mine' })).rejects.toThrow('not_editable');
  });

  it('refuses to switch off, rename or remove the company catalogue', async () => {
    const [source] = listRegistrySourcesV1({ record: { v: 2, sources: [], disabledSourceIds: [] }, pluginSources: [],
      organizationCatalog: { url: 'https://plugins.example.org/catalog.json', organization: 'Example' } });
    const forbidden = async () => { throw new Error('Company catalogue must not fetch or write'); };
    const host = createRegistryHostV1({ host: 'node', readSources: async () => [source!],
      http: { getJson: forbidden, getText: forbidden, getBytes: forbidden }, mutateSources: forbidden });
    const sourceId = source!.id;
    await expect(host.execute('registries.sources.update', { sourceId, enabled: false })).rejects.toThrow('not_editable');
    await expect(host.execute('registries.sources.update', { sourceId, title: 'Mine' })).rejects.toThrow('not_editable');
    await expect(host.execute('registries.sources.delete', { sourceId })).rejects.toThrow('not_removable');
  });
});

describe('registry mutation acknowledged receipt',()=>{
  it('retains stored legacy references but refuses new legacy bindings before fetching or writing',async()=>{
    const forbidden=async()=>{throw new Error('Invalid new binding must not disclose or persist');};
    const record={v:2 as const,disabledSourceIds:[],sources:[{...source('legacy'),token:{secretRef:'retained-personal-id'}}]};
    const host=createRegistryHostV1({host:'node',http:{getJson:forbidden,getText:forbidden,getBytes:forbidden},
      readSources:async()=>listRegistrySourcesV1({record,pluginSources:[]}),mutateSources:forbidden});
    expect(await host.execute('registries.sources.list',{})).toMatchObject({sources:expect.arrayContaining([expect.objectContaining({id:'legacy',token:{secretRef:'retained-personal-id'}})])});
    for(const [action,input] of [
      ['registries.sources.token.set',{sourceId:'legacy',token:{secretRef:'unresolved-personal-id'}}],
      ['registries.sources.create',{url:'https://github.com/new/source',token:{secretRef:'unresolved-personal-id'}}],
    ] as const)await expect(host.execute(action,input)).rejects.toMatchObject({issues:expect.arrayContaining([expect.objectContaining({path:['token','secretRef']})])});
  });
  it('authenticates tokened source detection before storing the selected canonical reference',async()=>{
    const calls:{url:string;ref:string|undefined}[]=[];
    let stored:unknown;
    const unused=async()=>{throw new Error('unused transport');};
    const admitted: string[] = [];
    const selectedHttp: RegistryHttpV1 = {getText:unused,getBytes:unused,getJson:async(url,options)=>{
      calls.push({url,ref:options?.source?.token?.secretRef});
      return url.endsWith('/marketplace.json')?{ok:false,status:{state:'invalid_source'}}:{ok:true,value:{name:'private'},fetchedAt:1};
    }};
    const host=createRegistryHostV1({host:'node',readSources:async()=>[],
      http:{getText:unused,getBytes:unused,getJson:unused},
      admitSource: async source => { admitted.push(source.token?.secretRef ?? ''); return { http: selectedHttp }; },
      mutateSources:async mutation=>{stored=mutation;return {status:'updated',revision:1};}});
    const token={secretRef:'happier:shared-secret:v1:private-resource'};
    const result=await host.execute('registries.sources.create',{url:'https://github.com/a/private',token});
    expect(result).toMatchObject({source:{token},existing:false});
    expect(stored).toMatchObject({kind:'create',source:{token}});
    expect(calls.every(call=>call.ref===token.secretRef)).toBe(true);
    expect(admitted).toEqual([token.secretRef]);
    const failed=createRegistryHostV1({host:'node',readSources:async()=>[],http:{getText:unused,getBytes:unused,getJson:async()=>({ok:false,status:{state:'auth_failed'}})},
      mutateSources:async()=>{throw new Error('Failed authentication must not store a source');}});
    await expect(failed.execute('registries.sources.create',{url:'https://github.com/a/private',token})).rejects.toThrow('needs_token');
  });
  it('binds and clears credentials only on user sources through the Account mutation owner',async()=>{
    let sources:RegistrySourceDescriptorV1[]=[source('private')];
    const unavailable=async()=>{throw new Error('token binding must not disclose a value or fetch');};
    const host=createRegistryHostV1({host:'node',http:{getJson:unavailable,getText:unavailable,getBytes:unavailable},readSources:async()=>sources,
      mutateSources:async mutation=>{
        expect(mutation).toMatchObject({kind:'setToken',sourceId:'private'});
        if(mutation.kind!=='setToken')throw new Error('wrong owner mutation');
        const {token:_token,npmRegistryProfileId:_profile,...current}=sources[0]!;
        sources=[{...current,...(mutation.token?{token:mutation.token}:{}),...(mutation.npmRegistryProfileId?{npmRegistryProfileId:mutation.npmRegistryProfileId}:{})}];
        return {status:'updated',revision:1};
      }});
    const token={secretRef:'happier:shared-secret:v1:private-resource'};
    expect(await host.execute('registries.sources.token.set',{sourceId:'private',token})).toMatchObject({source:{token}});
    expect(await host.execute('registries.sources.token.set',{sourceId:'private',token:null})).toMatchObject({source:{id:'private'}});
    expect(sources[0]!.token).toBeUndefined();
    await expect(host.execute('registries.sources.token.set',{sourceId:'private',npmRegistryProfileId:'npm-private'})).rejects.toThrow('invalid_source_profile');
  });
  it('returns create and update receipts when cancellation retires the Account after the write ACK',async()=>{
    for(const action of ['create','update'] as const){
      const controller=new AbortController();
      const source:RegistrySourceDescriptorV1={id:'saved',title:'Before',format:'git',kinds:['skill'],url:'https://github.com/a/b',enabled:true,addedAt:0,origin:{kind:'user'},removable:true};
      const forbidden=async()=>{throw new Error('unused transport');};
      const host=createRegistryHostV1({host:'node',signal:controller.signal,
        http:{getJson:async url=>url.includes('marketplace.json')?{ok:false,status:{state:'invalid_source'}}:{ok:true,fetchedAt:1,value:{name:'b'}},getText:forbidden,getBytes:forbidden},
        readSources:async()=>{controller.signal.throwIfAborted();return action==='update'?[source]:[];},
        mutateSources:async()=>{controller.abort();return {status:'updated',revision:5};}});
      const result=action==='create'?await host.execute('registries.sources.create',{url:source.url,title:'Created'}):await host.execute('registries.sources.update',{sourceId:source.id,title:'After',enabled:false});
      expect(result).toMatchObject({source:{title:action==='create'?'Created':'After',enabled:action==='create'}});
    }
  });
});
