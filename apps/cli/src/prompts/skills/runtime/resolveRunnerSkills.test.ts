import type { StartSkills } from './startSkills';
import type { StartSkillV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { FIRST_PARTY_SKILLS_V1, buildFirstPartySkillSeedRuleV1 } from '@happier-dev/protocol/prompts/library/skills/firstPartySkillsV1';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { CLAUDE_PLUGIN } from '@happier-dev/plugins-claude/manifest';
import { projectAgentPreflightSessionControlsCatalogEntry } from '@/plugins/projection/registry/agentCatalogEntryHooks';
import { installEmptyProjectAccountRowsHttpBoundary } from '@/testkit/http/projectAccountRows';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { SessionMcpSelectionV1Schema } from '@happier-dev/protocol/mcp/servers/sessionSelectionV1';
import axios from 'axios';
import retained from '../../../../../../packages/protocol/fixtures/0.2-retained-skill-path.json';
import retainedFrontmatter from '../../../../../../packages/protocol/fixtures/0.2-retained-skill-frontmatter.json';
import { PromptBundleBodyV1Schema, readSkillBundleContentV1, validatePromptBundleBodyV1AgainstSchemaId } from '@happier-dev/protocol/prompts/library/promptBundleSchemas';
import { readSkillLibraryCatalog } from '@happier-dev/protocol/prompts/library/skills/readSkillLibraryCatalog';
import { resolveSessionCapabilitiesV1 } from '@happier-dev/protocol/reach/resolveSessionCapabilitiesV1';
import { readSessionCapabilityNoticeV1 } from '@happier-dev/protocol/sessions/messages/sessionCapabilityNoticeV1';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { ensureSkillSessionDirHttp } from '@/daemon/controlClient';
import * as persistence from '@/persistence';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createSkillStore } from '../store/skillStore';
import { readRequiredRunSkillFailure, resolveRunnerSkills, type ResolveRunnerSkillsInput } from './resolveRunnerSkills';
import { prepareGeminiNativeMcpShaping } from '../../../../../../packages/plugins/gemini/src/agent/mcp/shaping';
import { resolveHappierSkillIdentity } from './resolveHappierSkillIdentity';
import { prepareSessionSkillPlan } from './prepareSessionSkillPlan';
import { buildMentionRefForKindV1, MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { prepareSessionInputForProviderDispatch } from '@/agent/runtime/turns/prepareSessionInputForProviderDispatch';
import { buildOpenCodePromptParts } from '../../../../../../packages/plugins/opencode/src/agent/runtime/server/promptParts';
import { publishRunnerSkillNotice } from './publishRunnerSkillNotice';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveMergedContributionRegistry } from '@/plugins/projection/registry/merged';
import { createSkillActionExecuteV1 } from '@happier-dev/protocol/prompts/library/skills/skillActionOperations';
import { SKILL_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/prompts/library/skills/skillActionSchemasV1';
import type { PromptLibraryArtifactStore, PromptLibraryStoredArtifact } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import { createRegistryHostV1, computeGitBlobShaV1, computeGitTreeShaV1,
  type RegistryHttpV1, type RegistrySourceDescriptorV1 } from '@happier-dev/protocol/registries';
import type { SkillArtifactStore } from '../library/readSkillLibraryContent';
import type { AccountArtifact, AccountArtifactHeader } from '@/api/artifacts/accountArtifactStore';
import {
  AgentRuntimeDaemonSessionOpenRequestV1Schema,
  AgentRuntimeDaemonSessionOpenAttestationRequestV1Schema,
  projectAgentRuntimeDaemonSessionOpenAttestationRequestV1,
} from '@/agent/runtime/session/process/agentRuntimeRunnerProtocol';

// Count the genuine filesystem boundary while preserving its real reads and every internal owner.
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readdir: vi.fn(actual.readdir) };
});

const dirs: string[] = [];
const stores: ReturnType<typeof createSkillStore>[] = [];
let restoreProjectHttp: () => void;
beforeEach(() => { restoreProjectHttp = installEmptyProjectAccountRowsHttpBoundary(); });
afterEach(() => { restoreProjectHttp(); });
afterEach(async () => {
  for (const store of stores.splice(0)) {
    await store.releaseSkillSessionDirs('session');
    await store.collectSkillCache({ libraryDigests: [] });
  }
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
const bundle = (artifactId: string, name: string): AccountArtifact & AccountArtifactHeader => ({
  artifactId, ownerAccountId: 'account', access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 }, seq: 1, createdAt: 1, updatedAt: 1,
  headerVersion: 1, bodyVersion: 1,
  header: { v: 1, kind: 'prompt_bundle.v2', title: 'Display title', bundleSchemaId: 'skills.skill_md_v1' },
  body: JSON.stringify({ v: 1, createdAtMs: 1, updatedAtMs: 1, entries: [
    { path: 'SKILL.md', contentKind: 'utf8', contentBase64: Buffer.from(`---\nname: ${name}\ndescription: Useful\n---\nFull body`).toString('base64') },
    { path: 'references/note.md', contentKind: 'utf8', contentBase64: Buffer.from('Supporting file').toString('base64'), retainedAnnotation: 'read-only extension' },
  ] }),
});
// These delivery scenarios isolate Account skills; built-in defaults have dedicated coverage.
const builtInsOff = FIRST_PARTY_SKILLS_V1.filter(skill => !skill.requiresFeature)
  .map(skill => ({ ...buildFirstPartySkillSeedRuleV1(skill.skillId, 1), enabled: false }));
async function fixture(platform?: NodeJS.Platform) {
  const home = await mkdtemp(join(tmpdir(), 'happier-p3b-runner-')); dirs.push(home);
  const directory = join(home, 'project'); await mkdir(directory);
  const artifact = bundle('library', 'sample');
  const readIds: string[] = [];
  // Artifact persistence and daemon HTTP are genuine external boundaries; the store, scan and selection remain real.
  const artifacts: SkillArtifactStore = {
    list: async () => ({ items: [artifact, bundle('off', 'off')], coverage: 'complete' }),
    read: async id => { readIds.push(id); return id === 'library' ? artifact : bundle('off', 'off'); },
  };
  const store = createSkillStore({ happyHomeDir: join(home, 'happier'), platform });
  stores.push(store);
  const input: ResolveRunnerSkillsInput = {
    ownerKey: 'session', agentId: 'test', machineId: 'machine', directory, home,
    pluginSkills: [],
    credentials: { token: 'token', encryption: null }, sessionMetadata: {}, agentHasActionChannel: true,
    contributes: { catalogEntriesById: { test: { skills: { delivery: 'session_dir', nativeDisable: 'supported', liveReload: 'supported' } } } },
    accountSnapshot: { source: 'network', settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      promptLibraryCatalog: { status: 'ready', rows: [{ revision: 1, record: { key: 'skill-rules', value: { v: 1, rules: [...builtInsOff,
        { id: 'everywhere', skillId: 'library', target: { t: 'allMachines' }, enabled: true, createdAt: 1, updatedAt: 1 },
      ] } } }], tombstones: [], diagnostics: [] } },
  };
  return { home, directory, input, artifacts, store, readIds };
}
describe('runner skill resolution', () => {
  it('releases a detached Skill directory when currentness is lost after the daemon write', async () => {
    const f = await fixture();
    const ownerKey = 'runs/withdrawn-skill-owner';
    const controlToken = 'detached-skill-test';
    const app = createDaemonControlApp({ getChildren: () => [], machineId: 'machine',
      stopSession: async () => ({ status: 'not_found' }), spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {}, controlToken, skillStore: f.store });
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    const target = { pid: process.pid, httpPort: Number(new URL(url).port), controlToken };
    const state = vi.spyOn(persistence, 'readDaemonState').mockResolvedValue({ ...target,
      startedAt: Date.now(), startedWithCliVersion: 'test' });
    let isCurrent = true;
    let writtenSkill = '';
    try {
      const { credentials: _credentials, accountSnapshot, operationContext: _context, ...input } = f.input;
      if (!accountSnapshot) throw new Error('Missing fixture Account');
      const token = `e30.${Buffer.from(JSON.stringify({ sub: 'detached-skill-requester' })).toString('base64url')}.signature`;
      const credentials = { token, encryption: null };
      const operationContext = runWithServerHttpBaseUrl(url, () => createInvocationSavedSecretOperationContextV1({
        credentials, serverHttpBaseUrl: url,
        snapshot: { ...accountSnapshot, scopeKey: resolveAccountSettingsScopeKey({ token: token }) },
        isCurrent: async () => isCurrent,
      }));
      const result = await resolveRunnerSkills({
        ...input, ownerKey, run: { kind: 'requester', operationContext },
      }, {
        artifacts: f.artifacts,
        ensureSessionDir: async content => {
          const materialized = await ensureSkillSessionDirHttp(content, { target });
          writtenSkill = join(materialized.skillsRoot, 'sample', 'SKILL.md');
          expect(await readFile(writtenSkill, 'utf8')).toContain('name: sample');
          isCurrent = false;
          return materialized;
        },
      });
      expect(result).toMatchObject({ unavailable: true, unavailableReason: 'scope-retired' });
      expect(result.delivery).toBeUndefined();
      expect(writtenSkill).not.toBe('');
      await expect(readFile(writtenSkill, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      state.mockRestore();
      await app.close();
      await f.store.releaseSkillSessionDirs(ownerKey);
    }
  });

  it('delivers first-party skills according to each concurrent hosted Session policy', async () => {
    vi.stubEnv('HAPPIER_BUILD_FEATURES_DENY', '');
    const actualFetch = globalThis.fetch;
    const featureHttp = vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      const href = url instanceof Request ? url.url : String(url);
      return new URL(href).pathname === '/v1/features'
        ? Promise.resolve(Response.json({ features: { workflows: { enabled: true }, deployments: { enabled: true } }, capabilities: {} }))
        : actualFetch(url, init);
    });
    resetServerFeaturesClientForTests();
    onTestFinished(() => { featureHttp.mockRestore(); vi.unstubAllEnvs(); resetServerFeaturesClientForTests(); });
    const read = async (deny: string) => {
      const f = await fixture();
      return runAddedHostedSession({
        environment: { HAPPIER_BUILD_FEATURES_DENY: deny }, workingDirectory: f.directory, end: () => {},
      }, async () => {
        await Promise.resolve();
        const result = await resolveRunnerSkills({ ...f.input,
          accountSnapshot: { ...f.input.accountSnapshot!, settings: accountSettingsParse({ featureToggles: { automations: true, deployments: true } }) },
        }, {
          artifacts: f.artifacts, ensureSessionDir: request => f.store.ensureSkillSessionDir(request),
        });
        return result.delivery?.items.map(item => item.skillId);
      });
    };
    expect(await Promise.all([read('workflows,deployments'), read('')])).toEqual([
      ['library'], ['library', 'happier:deploy', 'happier:workflows'],
    ]);
  });

  it('delivers feature-admitted built-ins for an existing Account and retains its explicit opt-out', async () => {
    const f = await fixture();
    const actualFetch = globalThis.fetch;
    let featureReads = 0;
    const featureHttp = vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      const href = url instanceof Request ? url.url : String(url);
      if (new URL(href).pathname !== '/v1/features') return actualFetch(url, init);
      featureReads++;
      return Promise.resolve(new Response(JSON.stringify({ features: { automations: { enabled: true }, workflows: { enabled: true }, deployments: { enabled: true } }, capabilities: {} })));
    });
    resetServerFeaturesClientForTests();
    try {
      const transports = { artifacts: f.artifacts, ensureSessionDir: (request: Parameters<typeof f.store.ensureSkillSessionDir>[0]) => f.store.ensureSkillSessionDir(request) };
      const input = { ...f.input, accountSnapshot: { ...f.input.accountSnapshot!, settings: accountSettingsParse({ featureToggles: { automations: true, deployments: true } }) } };
      const enabled = await resolveRunnerSkills(input, transports);
      expect(enabled.delivery?.items.map(item => item.skillId)).toEqual(['library', 'happier:deploy', 'happier:workflows']);
      const optedOut = await resolveRunnerSkills({ ...input, accountSnapshot: { ...input.accountSnapshot,
        settings: accountSettingsParse({ featureToggles: { automations: false, deployments: false } }) },
        sessionMetadata: { skillSelectionV1: { v: 1, forceIncludeSkillIds: ['happier:deploy', 'happier:workflows'], forceExcludeSkillIds: [], excludeNativeSkillNames: [] } },
      }, transports);
      expect(optedOut.delivery?.items.map(item => item.skillId)).toEqual(['library']);
      expect(featureReads).toBe(1); // Both guides and the next plan share the Home feature owner.
      expect(input.accountSnapshot.promptLibraryCatalog).toEqual(f.input.accountSnapshot!.promptLibraryCatalog);
    } finally {
      featureHttp.mockRestore();
      resetServerFeaturesClientForTests();
    }
  });
  it('uses the daemon copy path for Agents whose plugin scanner rejects links', async () => {
    const f = await fixture();
    const input = { ...f.input, contributes: { catalogEntriesById: { test: {
      skills: { ...f.input.contributes!.catalogEntriesById.test!.skills!, materialization: 'copy' as const },
    } } } };
    const transports = { artifacts: f.artifacts, ensureSessionDir: (request: Parameters<typeof f.store.ensureSkillSessionDir>[0]) => f.store.ensureSkillSessionDir(request) };
    const linked = await resolveRunnerSkills(f.input, transports);
    expect(linked.delivery).toBeDefined();
    const result = await resolveRunnerSkills(input, transports);
    expect(result.unavailable).toBeUndefined();
    const root = result.delivery!.pluginRoot;
    const name = result.delivery!.items[0]!.name;
    expect((await fs.lstat(join(root, 'skills', name, 'SKILL.md'))).isSymbolicLink()).toBe(false);
    expect(JSON.parse(await fs.readFile(join(root, '.augment-plugin', 'marketplace.json'), 'utf8')))
      .toEqual({ name: 'happier', plugins: [{ name: 'happier', source: '.' }] });
    const before = await fs.stat(join(root, 'session.json'));
    await resolveRunnerSkills(input, transports);
    expect((await fs.stat(join(root, 'session.json'))).mtimeMs).toBe(before.mtimeMs);
  });
  it('skips unused native reads and folder creation only for an authoritative empty fresh start', async () => {
    const f = await fixture();
    const nativeRoot = join(f.home, '.native');
    await mkdir(nativeRoot);
    const input = { ...f.input, accountSnapshot: { ...f.input.accountSnapshot!, promptLibraryCatalog: {
      status: 'ready' as const, rows: [{ revision: 1, record: { key: 'skill-rules' as const, value: { v: 1 as const, rules: [...builtInsOff] } } }],
      tombstones: [], diagnostics: [],
    } }, contributes: { catalogEntriesById: { test: {
      skills: { ...f.input.contributes!.catalogEntriesById.test!.skills!, nativeRoots: { user: [['.native']] } },
    } } } };
    const reads = vi.mocked(fs.readdir);
    reads.mockClear();
    let materializations = 0;
    const transports = { artifacts: f.artifacts, ensureSessionDir: async (request: Parameters<typeof f.store.ensureSkillSessionDir>[0]) => {
      materializations++; return f.store.ensureSkillSessionDir(request);
    } };
    const startedAt = performance.now();
    const fresh = await resolveRunnerSkills(input, transports);
    const nativeReads = reads.mock.calls.filter(([path]) => String(path) === nativeRoot).length;
    console.info('empty-start preparation', { nativeReads, materializations, durationMs: performance.now() - startedAt });
    expect({ nativeReads, materializations }).toEqual({ nativeReads: 0, materializations: 0 });
    expect(fresh.unavailable).toBeUndefined();
    expect(fresh.delivery).toBeUndefined();
    expect(f.readIds).toEqual([]);

    await rm(nativeRoot, { recursive: true });
    await writeFile(nativeRoot, 'An unreadable native directory');
    const preview = await prepareSessionSkillPlan({ inventory: [], artifacts: f.artifacts,
      selected: { items: [], excludeNativeSkillNames: [] },
      agentSkills: input.contributes.catalogEntriesById.test.skills, agentHasActionChannel: true,
      directory: f.directory, home: f.home, assertCurrent: async () => {} });
    expect(preview.nativeSkills?.status).toBe('failed');
    const unknown = await resolveRunnerSkills({ ...input, accountSnapshot: { ...input.accountSnapshot,
      promptLibraryCatalog: { status: 'unavailable', reason: 'invalid-stored-content' },
    } }, transports);
    expect(unknown).toMatchObject({ unavailable: true, unavailableReason: 'invalid-stored-content' });
    const disable = await resolveRunnerSkills({ ...input, sessionMetadata: { skillSelectionV1: {
      v: 1, forceIncludeSkillIds: [], forceExcludeSkillIds: [], excludeNativeSkillNames: ['native'],
    } } }, transports);
    expect(disable).toMatchObject({ unavailable: true, unavailableReason: 'native_scan_failed' });
    const reapply = await resolveRunnerSkills({ ...input, lifecycle: 'reapply' }, transports);
    expect(reapply).toMatchObject({ unavailable: true, unavailableReason: 'native_scan_failed' });
    await rm(nativeRoot);
    const seeded = await resolveRunnerSkills({ ...input, sessionMetadata: { skillSelectionV1: {
      v: 1, forceIncludeSkillIds: ['library'], forceExcludeSkillIds: [], excludeNativeSkillNames: [],
    } } }, transports);
    expect(seeded.delivery?.items).toContainEqual(expect.objectContaining({ skillId: 'library' }));
    const cleared = await resolveRunnerSkills({ ...input, lifecycle: 'reapply' }, transports);
    expect(materializations).toBe(2);
    expect(cleared.delivery?.items).toEqual([]);
    expect(await readdir(cleared.delivery!.skillsRoot)).toEqual([]);
    const nativeSkill = join(nativeRoot, 'native', 'SKILL.md');
    await mkdir(join(nativeRoot, 'native'), { recursive: true });
    await writeFile(nativeSkill, '---\nname: native\n---\nNative instructions');
    const disableOnly = await resolveRunnerSkills({ ...input, sessionMetadata: { skillSelectionV1: {
      v: 1, forceIncludeSkillIds: [], forceExcludeSkillIds: [], excludeNativeSkillNames: ['native'],
    } } }, transports);
    expect(disableOnly.delivery).toMatchObject({ items: [], nativeDisables: [{ name: 'native', path: nativeSkill }] });
    expect(materializations).toBe(3);
  });
  it.each([
    ['upload', 'source-b', false, undefined], ['upload', 'declared-b', false, undefined], ['upload', 'declared-b', true, undefined],
    ['link', 'source-b', false, undefined], ['link', 'declared-b', false, undefined], ['registry', 'declared-b', false, undefined],
    ['folder-link', 'declared-b', false, undefined], ['upload', 'declared-b', true, 'win32'],
  ] as const)('delivers %s sibling source folders (declared %s, renamed %s) through Add and runner wiring', async (kind, declaredName, rename, platform) => {
    const f = await fixture(platform);
    const md = (name: string, body = '') => `---\nname: ${name}\n---\n${body}`;
    const prefix = kind === 'folder-link' ? 'skills/' : '';
    const sourceFiles = [
      { path: `${prefix}a/SKILL.md`, unixMode: 0o644 as const, bytes: Buffer.from(md('a', 'Read [setup](../source-b/SKILL.md) and [README](../README.md).')) },
      { path: `${prefix}source-b/SKILL.md`, unixMode: 0o644 as const, bytes: Buffer.from(md(declaredName)) },
    ];
    const directories = [...new Set(sourceFiles.flatMap(file => file.path.split('/').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('/'))))];
    const commit = '1'.repeat(40);
    let head = commit;
    const source: RegistrySourceDescriptorV1 = { id: 'pack', title: 'Pack', format: 'git', kinds: ['skill'],
      url: 'https://github.com/o/pack', enabled: true, addedAt: 1, origin: { kind: 'user' }, removable: true };
    const bytesAt = (url: string) => sourceFiles.find(file => url.endsWith('/' + file.path))!.bytes;
    // GitHub HTTP and independent Artifact persistence are the substituted system boundaries.
    const http: RegistryHttpV1 = {
      getJson: async url => url.includes('marketplace.json') ? { ok: false, status: { state: 'unreachable' } }
        : { ok: true, fetchedAt: 1, value: url.includes('/commits/') ? { sha: url.endsWith('/HEAD') ? head : decodeURIComponent(url.split('/').at(-1)!) } : {
          sha: computeGitTreeShaV1(sourceFiles), tree: [
            ...directories.map(path => ({ path, mode: '040000', type: 'tree', sha: computeGitTreeShaV1(sourceFiles
              .filter(file => file.path.startsWith(path + '/')).map(file => ({ ...file, path: file.path.slice(path.length + 1) }))) })),
            ...sourceFiles.map(file => ({ path: file.path, mode: '100644', type: 'blob', sha: computeGitBlobShaV1(file.bytes), size: file.bytes.length })),
          ],
        } },
      getText: async url => {
        expect(url).toContain(`/${commit}/`);
        if (kind === 'folder-link') head = '2'.repeat(40);
        return { ok: true, fetchedAt: 1, value: bytesAt(url).toString('utf8') };
      },
      getBytes: async url => { expect(url).toContain(`/${commit}/`); return { ok: true, fetchedAt: 1, value: bytesAt(url) }; },
    };
    const registry = createRegistryHostV1({ host: 'node', http, readSources: async () => [source] });
    const persisted = new Map<string, PromptLibraryStoredArtifact>();
    const store: PromptLibraryArtifactStore = {
      list: async () => ({ coverage: 'complete', items: [...persisted.values()].map(item => ({ id: item.id, header: item.header, updatedAtMs: 1, owned: true })) }),
      read: async id => persisted.get(id) ?? null,
      create: async input => { const id = `import-${persisted.size}`;
        persisted.set(id, { id, ...input, owned: true, revision: { headerVersion: 1, bodyVersion: 1 } }); return id; },
      update: async input => { const item = persisted.get(input.artifactId)!;
        const revision = { headerVersion: item.revision.headerVersion + 1, bodyVersion: item.revision.bodyVersion + 1 };
        persisted.set(item.id, { ...item, header: input.header, body: input.body, revision }); return { revision }; },
    };
    const actions = createSkillActionExecuteV1({ store, randomId: () => 'unused', nowMs: () => 1,
      skillRules: { serverId: 'home', assertCurrent() {}, listSkills: async () => [],
        ruleWriteContext: () => ({ nowMs: 1, newId: () => 'unused' }),
        readCatalog: async () => ({ catalog: f.input.accountSnapshot!.promptLibraryCatalog! }),
        writeRecord: async () => { throw new Error('No reach write requested'); } },
      readRegistryItem: registry.readRegistryItem, readRegistrySource: registry.readRegistrySource,
      fetchRegistrySkillFiles: registry.filesForPointer, readLinkSkills: registry.readLinkSkills, fetchLinkSkillFiles: registry.fetchLinkSkillFiles,
      includeInSession: async () => ({ ok: true, state: 'on', previous: 'inherit', applyTiming: { t: 'next_turn' } }) });
    const imported = kind === 'upload' ? { kind, files: sourceFiles.map(file => ({ path: file.path, contentKind: 'utf8', contentBase64: file.bytes.toString('base64') })) }
      : kind === 'link' || kind === 'folder-link' ? { kind: 'link', url: kind === 'folder-link' ? `${source.url}/tree/${commit}/skills/a` : source.url }
        : { kind, sourceId: source.id, itemId: 'a', version: commit };
    const preview = SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.install'].parse(await actions('skills.install', { source: imported, dryRun: true }, { surface: 'ui' }));
    expect(preview).toMatchObject({ items: [{ path: `${prefix}a`, outsideReferences: ['../source-b/SKILL.md', '../README.md'],
      siblingSkills: [{ path: `${prefix}source-b` }] }, { path: `${prefix}source-b`, name: declaredName }] });
    if (kind === 'folder-link') {
      const unticked = SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.install'].parse(await actions('skills.install', {
        source: imported, dryRun: true, selectPaths: [`${prefix}a`],
      }, { surface: 'ui' }));
      if (!('items' in unticked)) throw new Error('Expected preview');
      expect(unticked.items.map(item => item.path)).toEqual([`${prefix}a`]);
      expect(unticked.items[0]).not.toHaveProperty('siblingSkills');
      expect(unticked.items[0]!.outsideReferences).toContain('../README.md');
    }
    const added = SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.install'].parse(await actions('skills.install', {
      source: imported, where: { kind: 'replace', rules: [] }, selectPaths: [`${prefix}a`, `${prefix}source-b`],
    }, { surface: 'ui' }));
    if (!('skillIds' in added)) throw new Error('Expected Add acknowledgement');
    expect(added.skillIds).toHaveLength(2);
    if (kind === 'folder-link') {
      const held = SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.install'].parse(await actions('skills.install', { source: imported, dryRun: true }, { surface: 'ui' }));
      if (!('items' in held)) throw new Error('Expected held preview');
      expect(held.items.map(item => item.inLibrary)).toEqual(added.skillIds);
      expect(held.items[0]).not.toHaveProperty('siblingSkills');
      expect(await actions('skills.install', { source: imported }, { surface: 'ui' })).toMatchObject({ skillIds: added.skillIds });
      expect(persisted.size).toBe(2);
    }
    if (rename) expect(await actions('skills.update', { skillId: added.skillIds[1], expectedRevision: '1:1', name: 'renamed-b' }, { surface: 'ui' }))
      .toMatchObject({ revision: '2:2' });
    const artifacts: SkillArtifactStore = { list: async () => { throw new Error('Runner reads selected ids'); },
      read: async id => { const item = persisted.get(id); if (!item) return null;
        if (!item.header) throw new Error('Expected stored header');
        return { ...bundle(id, 'unused'), header: item.header, body: item.body, revision: item.revision }; } };
    const input = { ...f.input, sessionMetadata: { skillSelectionV1: { v: 1, forceIncludeSkillIds: added.skillIds, forceExcludeSkillIds: ['library'] } } };
    const delivered = await resolveRunnerSkills(input, { artifacts, ensureSessionDir: value => f.store.ensureSkillSessionDir(value) });
    expect(delivered.unavailable).toBeUndefined();
    expect(delivered.delivery?.items.map(item => item.name)).toEqual(['a', rename ? 'renamed-b' : declaredName]);
    expect(await readdir(delivered.delivery!.skillsRoot)).toEqual(['a', 'source-b']);
    expect(await readFile(`${delivered.delivery!.skillsRoot}/a/../source-b/SKILL.md`, 'utf8')).toContain(`name: ${rename ? 'renamed-b' : declaredName}`);
    const delivery = delivered.delivery!;
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    // Allocate the host's real secure temp directory before emulating Windows copy semantics.
    const shaping = prepareGeminiNativeMcpShaping({ HOME: f.home }, undefined, delivery);
    let shaped: Awaited<typeof shaping>;
    try {
      if (platform) Object.defineProperty(process, 'platform', { value: platform });
      shaped = await shaping;
    } finally { Object.defineProperty(process, 'platform', originalPlatform); }
    try {
      const destination = join(shaped.env.HOME, '.agents', 'skills');
      expect(await readFile(join(destination, 'a', '..', 'source-b', 'SKILL.md'), 'utf8')).toContain(`name: ${rename ? 'renamed-b' : declaredName}`);
      if (platform) {
        expect((await fs.lstat(join(destination, 'source-b'))).isSymbolicLink()).toBe(false);
        // Windows deletes a folder whatever its mode bits say; this host needs them writable first.
        for (const name of await readdir(destination)) await fs.chmod(join(destination, name), 0o700);
      }
    } finally { await shaped.cleanup(); }
    expect(resolveHappierSkillIdentity({ path: join(delivery.skillsRoot, 'source-b', 'SKILL.md') }, delivery)).toBe(added.skillIds[1]);
  });
  it('composes the registered Claude launch settings with masking and fails closed after registration retirement', async () => {
    const f = await fixture();
    const extra = join(f.home, 'extra');
    const native = join(extra, '.claude', 'skills', 'sample');
    await mkdir(native, { recursive: true });
    await writeFile(join(native, 'SKILL.md'), '---\nname: sample\n---\nNative');
    const plugin = await createPluginTestkit({ manifest: CLAUDE_PLUGIN.manifest, module: { activate: CLAUDE_PLUGIN.activate } });
    onTestFinished(() => plugin.dispose());
    const contribution = plugin.registration('agents', 'claude')?.preflightSessionControls;
    expect(contribution).toBeDefined();
    let current = true;
    const projected = projectAgentPreflightSessionControlsCatalogEntry({ agentId: 'claude', preflightSessionControls: contribution!,
      systemTools: [{ id: 'claude-cli', title: 'Claude', executableNames: ['claude'] }],
      retirementSignal: new AbortController().signal, isCurrent: () => current,
      resolvePluginSettings: async () => ({ account: { claudeRemoteAdvancedOptionsJson: JSON.stringify({ additionalDirectories: [extra] }) } }),
    });
    const input = { ...f.input, agentId: 'claude', contributes: { catalogEntriesById: { claude: {
      ...f.input.contributes!.catalogEntriesById.test!, ...projected,
      skills: { delivery: 'session_dir' as const, nativeDisable: 'supported' as const, liveReload: 'supported' as const,
        nativeRoots: { project: [['.claude', 'skills']] } },
    } } } };
    const transports = { artifacts: f.artifacts, ensureSessionDir: (request: Parameters<typeof f.store.ensureSkillSessionDir>[0]) => f.store.ensureSkillSessionDir(request) };
    const masked = await resolveRunnerSkills(input, transports);
    expect(masked.plan.items).toContainEqual(expect.objectContaining({ skillId: 'library', state: 'masked_by_native' }));
    const terminal = await resolveRunnerSkills({ ...input, sessionMetadata: { runtimeDescriptorV1: {
      v: 1, agentId: 'claude', agent: { backendMode: 'unifiedTerminal' },
    } } }, transports);
    expect(terminal.delivery?.items).toContainEqual(expect.objectContaining({ skillId: 'library' }));
    current = false;
    const retired = await resolveRunnerSkills(input, transports);
    expect(retired.unavailable).toBe(true);
    expect(retired.delivery).toBeUndefined();
  });
  it('masks a library skill using the requester launch directories on a cold Machine', async () => {
    const f = await fixture();
    const extra = join(f.home, 'extra');
    const native = join(extra, '.claude', 'skills', 'sample');
    await mkdir(native, { recursive: true });
    const nativeSkill = join(native, 'SKILL.md');
    await writeFile(nativeSkill, '---\nname: sample\n---\nNative');
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'skill-directory-requester' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null };
    const settings = { claudeRemoteAdvancedOptionsJson: JSON.stringify({ additionalDirectories: [extra] }) };
    let admitRequesterSettings = true;
    const home = createServer((request, response) => {
      response.setHeader('content-type', 'application/json');
      if (request.headers.authorization !== `Bearer ${token}`
        || (!admitRequesterSettings && request.url === '/v1/account/plugin-settings/happier.agent.claude')) {
        response.statusCode = 403;
        response.end(JSON.stringify({ error: 'forbidden' }));
      } else if (request.url === '/v1/account/encryption') {
        response.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
      } else if (request.url === '/v1/account/plugin-settings/happier.agent.claude') {
        response.end(JSON.stringify({ status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, values: settings } } }));
      } else {
        response.statusCode = 404;
        response.end(JSON.stringify({ error: 'not_found' }));
      }
    });
    home.listen(0, '127.0.0.1');
    await once(home, 'listening');
    try {
      const address = home.address();
      if (!address || typeof address === 'string') throw new Error('Missing fixture Home address');
      const serverHttpBaseUrl = `http://127.0.0.1:${address.port}`;
      // Keep the existing Project rows stub and send these Account GETs to the fixture Home.
      const { default: axios } = await import('axios');
      const homeHttp = axios.create();
      vi.mocked(axios.get).mockImplementation((url, config) => homeHttp.get(url, config));
      const runtime = await createAdmittedPluginRuntimeFixture({
        controller: pluginReloadController, happyHomeDir: f.home,
        runtimeOptions: {
          contributes: await resolveMergedContributionRegistry({ happyHomeDir: f.home, pluginIds: ['happier.agent.claude'] }),
          accountSettingsRecordAdapter: { bindOperation: async () => ({
            readRecord: async () => ({ status: 'present', revision: 1, values: {
              claudeRemoteAdvancedOptionsJson: JSON.stringify({ additionalDirectories: [join(f.home, 'installed-account')] }),
            } }),
            writeRecord: async () => ({ status: 'unavailable' }),
          }) },
        },
      });
      try {
        const contributes = readAgentCatalogSnapshot({ agentId: 'claude' });
        expect(contributes.catalogEntriesById.claude?.resolveNativeSkillDirectories).toBeUndefined();
        const prepare = () => runWithServerHttpBaseUrl(serverHttpBaseUrl, () => {
          const operationContext = createInvocationSavedSecretOperationContextV1({
            credentials, serverHttpBaseUrl,
            snapshot: { ...f.input.accountSnapshot!, scopeKey: resolveAccountSettingsScopeKey({ token: token }) },
            isCurrent: async () => true,
          });
          return resolveRunnerSkills({ ...f.input, credentials, operationContext, agentId: 'claude', contributes }, {
            artifacts: f.artifacts, ensureSessionDir: request => f.store.ensureSkillSessionDir(request),
          });
        });
        const result = await prepare();
        expect.soft(result.plan.items).toContainEqual(expect.objectContaining({
          skillId: 'library', state: 'masked_by_native', maskedBy: { path: nativeSkill },
        }));
        admitRequesterSettings = false;
        expect(await prepare()).toMatchObject({ unavailable: true, plan: { items: [] } });
      } finally { await runtime.dispose(); }
    } finally {
      await new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve()));
    }
  });

  it('uses Agent-owned effective launch directories for native masking and disables', async () => {
    const f = await fixture();
    const extra = join(f.home, 'extra');
    const native = join(extra, '.skills', 'sample');
    await mkdir(native, { recursive: true });
    await writeFile(join(native, 'SKILL.md'), '---\nname: sample\n---\nNative extra-directory skill');
    const catalog = { catalogEntriesById: { test: {
      skills: { delivery: 'session_dir' as const, nativeDisable: 'supported' as const, liveReload: 'supported' as const,
        nativeRoots: { project: [['.skills']] } },
      resolveProbePluginSettings: async () => ({ account: { extra } }),
      resolveNativeSkillDirectories: ({ pluginSettings }: { pluginSettings: { account?: Readonly<Record<string, unknown>> } }) =>
        [String(pluginSettings.account?.extra)],
    } } };
    const input = { ...f.input, contributes: catalog };
    const result = await resolveRunnerSkills(input, { artifacts: f.artifacts,
      ensureSessionDir: request => f.store.ensureSkillSessionDir(request) });
    expect(result.plan.items).toContainEqual(expect.objectContaining({ skillId: 'library', state: 'masked_by_native', maskedBy: { path: join(native, 'SKILL.md') } }));
    expect(result.delivery?.items).not.toContainEqual(expect.objectContaining({ skillId: 'library' }));
    const disabled = await resolveRunnerSkills({ ...input, sessionMetadata: { skillSelectionV1: {
      v: 1, forceIncludeSkillIds: [], forceExcludeSkillIds: [], excludeNativeSkillNames: ['sample'],
    } } }, { artifacts: f.artifacts, ensureSessionDir: request => f.store.ensureSkillSessionDir(request) });
    expect(disabled.delivery?.nativeDisables).toEqual([{ name: 'sample', path: join(native, 'SKILL.md') }]);
    expect(disabled.delivery?.items).toContainEqual(expect.objectContaining({ skillId: 'library' }));
  });
  it('delivers readable skills beside unavailable plugin content that is not selected', async () => {
    const f = await fixture();
    const selected = resolveSessionCapabilitiesV1({ context: { machineId: 'machine', machinePlatform: 'posix', directory: f.directory,
      projectKey: null, agentId: 'test' }, mcp: null, skills: { items: [{ skillId: 'library', name: 'sample' }],
      rules: [{ id: 'on', skillId: 'library', target: { t: 'allMachines' }, enabled: true, createdAt: 1, updatedAt: 1 }] },
      selection: {}, agentAcceptsUserMcp: false }).skills;
    const result = await prepareSessionSkillPlan({ inventory: [bundle('library', 'sample')], artifacts: f.artifacts, selected,
      pluginSkills: [{ skillId: 'plugin:external.skills/broken', files: [],
        provenance: { kind: 'plugin', pluginId: 'external.skills', occurrenceId: 'unavailable' } }],
      agentSkills: { delivery: 'session_dir', nativeDisable: 'supported', liveReload: 'supported' }, agentHasActionChannel: true,
      directory: f.directory, home: f.home, assertCurrent: async () => {} });
    expect(result.plan.items).toContainEqual(expect.objectContaining({ skillId: 'library', state: 'delivered' }));
    const runner = await resolveRunnerSkills({ ...f.input, pluginSkills: [{ skillId: 'plugin:external.skills/broken', files: [],
      provenance: { kind: 'plugin', pluginId: 'external.skills', occurrenceId: 'unavailable' } }] },
    { artifacts: f.artifacts, ensureSessionDir: request => f.store.ensureSkillSessionDir(request) });
    expect(runner.delivery?.items).toContainEqual(expect.objectContaining({ skillId: 'library' }));
  });
  it('delivers plugin library content through the ordinary skill plan and cache', async () => {
    const f = await fixture();
    const skillId = 'plugin:com.acme.skills/check';
    const pluginSkills = [{ skillId, provenance: { kind: 'plugin' as const, pluginId: 'com.acme.skills', occurrenceId: 'occurrence' },
      files: [{ path: 'SKILL.md', contentKind: 'utf8' as const,
        contentBase64: Buffer.from('---\nname: check\ndescription: Check the project\n---\nPlugin instructions').toString('base64') }] }];
    const input = { ...f.input, pluginSkills, sessionMetadata: { skillSelectionV1: {
      v: 1, forceIncludeSkillIds: [skillId], forceExcludeSkillIds: [], excludeNativeSkillNames: [] } } };
    const result = await resolveRunnerSkills(input, { artifacts: f.artifacts,
      ensureSessionDir: request => f.store.ensureSkillSessionDir(request) });
    expect(result.delivery?.items).toContainEqual(expect.objectContaining({ skillId, name: 'check' }));
    expect(await readFile(join(result.delivery!.skillsRoot, 'check', 'SKILL.md'), 'utf8')).toContain('Plugin instructions');
  });
  it('sends the explicitly selected indexed library skill with the first OpenCode input', async () => {
    const { input, artifacts } = await fixture();
    const skills = await resolveRunnerSkills({
      ...input,
      agentId: 'opencode',
      contributes: undefined,
      sessionMetadata: { skillSelectionV1: {
        v: 1, forceIncludeSkillIds: ['library'], forceExcludeSkillIds: [], excludeNativeSkillNames: [],
      } },
    }, { artifacts });
    expect(skills.indexItems).toContainEqual(expect.objectContaining({ skillId: 'library', name: 'sample' }));
    const skillMention = {
      kind: MENTION_KIND_V1.skill, ref: buildMentionRefForKindV1(MENTION_KIND_V1.skill, 'library'),
      token: '$sample', start: 0, end: 7,
    };
    const listSkills = vi.fn(async () => ({ supported: true, skills: [] }));
    const prepare = (ref: string) => prepareSessionInputForProviderDispatch({
      prompt: { text: '$sample review', localId: 'first-input', structuredInput: { v: 1, mentions: [{ ...skillMention, ref }] } },
      transformedUserText: '$sample review',
      providerNativeCommand: false,
      signal: new AbortController().signal,
      localId: 'first-input',
      services: { catalogs: {
        readIndexedSkill: (id) => skills.readIndexedSkill?.(id),
        listSkills,
      } },
    });
    const prepared = await prepare(skillMention.ref);
    const parts = await buildOpenCodePromptParts({ text: prepared.requiredPrompt, structuredInput: prepared.structuredInput });
    expect(parts).toEqual([{ type: 'text', text: expect.stringContaining('Full body') }]);
    expect(listSkills).not.toHaveBeenCalled();
    await expect(prepare(buildMentionRefForKindV1(MENTION_KIND_V1.skill, 'different-id')))
      .rejects.toMatchObject({ code: 'mention_reference_unresolved' });
    expect(listSkills).toHaveBeenCalledTimes(1);
  });

  it('uses explicit Run Skills and inherits pending parent Skill conversion for an MCP-only Run', async () => {
    const { input, artifacts, store } = await fixture();
    const { credentials: _credentials, accountSnapshot, operationContext: _context, ...common } = input;
    if (!accountSnapshot) throw new Error('Missing fixture Account');
    const accountId = 'skill-run-requester';
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null };
    const serverHttpBaseUrl = 'https://skill-run-requester.test';
    const get = vi.mocked(axios.get);
    const post = vi.mocked(axios.post);
    const getAccount = get.getMockImplementation()!;
    const postAccount = post.getMockImplementation()!;
    get.mockImplementation(async (url, config) => url.endsWith('/v1/account/encryption/currentness')
      ? { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } }
      : getAccount(url, config));
    post.mockImplementation(async (url, data, config) => {
      if (!url.endsWith('/v1/artifacts/read')) return postAccount(url, data, config);
      expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
      return artifactReadResponse(data, id => id === 'off' ? {
        id, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent(bundle('off', 'off').header),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
      } : null);
    });
    const operationContext = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createInvocationSavedSecretOperationContextV1({
      credentials, serverHttpBaseUrl,
      snapshot: { ...accountSnapshot, scopeKey: resolveAccountSettingsScopeKey({ token: token }) },
      isCurrent: async () => true,
    }));
    const sessionMetadata = {
      work: { promptStack: [{ id: 'legacy-skill', enabled: true, placement: 'system_append',
        ref: { kind: 'bundle', artifactId: 'off' } }] },
    };
    const prepare = (runId: string, capabilitySelection: ResolveRunnerSkillsInput['capabilitySelection']) =>
      resolveRunnerSkills({ ...common, ownerKey: `session/runs/${runId}`, sessionMetadata,
        run: { kind: 'requester', operationContext }, capabilitySelection },
      { artifacts, ensureSessionDir: request => store.ensureSkillSessionDir(request) });
    const inherited = await prepare('inherit', { mcp: SessionMcpSelectionV1Schema.parse({ forceIncludeServerIds: ['server'] }) });
    expect(inherited.delivery?.items.map(item => item.skillId).sort()).toEqual(['library', 'off']);
    const overridden = await prepare('explicit', { skills: {
      v: 1, forceIncludeSkillIds: [], forceExcludeSkillIds: ['off'], excludeNativeSkillNames: [],
    } });
    expect(overridden.delivery?.items.map(item => item.skillId)).toEqual(['library']);
  });

  it('uses the retained requester skill-rules revision before reading any skill content', async () => {
    const f = await fixture();
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'skills-requester' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null };
    const serverHttpBaseUrl = 'https://requester-skills.test';
    const original = f.input.accountSnapshot!;
    const catalog = original.promptLibraryCatalog!;
    if (catalog.status !== 'ready') throw new Error('Expected ready skill rules');
    const scopeKey = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveAccountSettingsScopeKey(credentials));
    const operationContext = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createInvocationSavedSecretOperationContextV1({
      credentials, serverHttpBaseUrl, snapshot: { ...original, scopeKey, promptLibraryCatalog: { ...catalog,
        rows: [{ revision: 2, record: { key: 'skill-rules', value: { v: 1, rules: [...builtInsOff] } } }] } },
      isCurrent: async () => true,
    }));
    const result = await resolveRunnerSkills({ ...f.input, credentials,
      accountSnapshot: { ...original, scopeKey: 'retired-account-scope' }, operationContext },
      { artifacts: f.artifacts });
    expect(result.reach?.catalog?.revision).toBe(2);
    expect(f.readIds).toEqual([]);
  });

  it('reads independent selected skills concurrently before authenticated folder delivery, preserving conflicts and failures', async () => {
    const f = await fixture();
    const older = { ...bundle('older', 'shared'), updatedAt: 1 };
    const newer = { ...bundle('newer', 'shared'), updatedAt: 2 };
    const broken = bundle('broken', 'broken');
    const off = bundle('off', 'off');
    const started: string[] = [];
    let allReadsStarted!: () => void;
    const readsStarted = new Promise<void>(resolve => { allReadsStarted = resolve; });
    let releasing = false;
    const pending = new Map<string, { resolve: (artifact: AccountArtifact | null) => void; reject: (error: Error) => void }>();
    // Artifact reads are the persistence boundary. Selection, content decoding,
    // native scanning, conflict resolution and daemon materialization stay real.
    const artifacts: SkillArtifactStore = {
      list: async () => ({ items: [older, newer, broken, off], coverage: 'complete' }),
      read: id => {
        if (releasing) return Promise.resolve(null);
        started.push(id);
        if (started.length === 3) allReadsStarted();
        return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); });
      },
    };
    const input = { ...f.input, accountSnapshot: { ...f.input.accountSnapshot!, promptLibraryCatalog: { status: 'ready' as const,
      rows: [{ revision: 1, record: { key: 'skill-rules' as const, value: { v: 1 as const,
        rules: [...builtInsOff, ...['older', 'newer', 'broken', 'off'].map(skillId => ({ id: `on-${skillId}`, skillId,
          target: { t: 'allMachines' as const }, enabled: skillId !== 'off', createdAt: 1, updatedAt: 1 }))],
      } } }], tombstones: [], diagnostics: [] } } };
    const app = createDaemonControlApp({ getChildren: () => [], machineId: 'machine',
      stopSession: async () => ({ status: 'not_found' }), spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {}, controlToken: 'parallel-test', skillStore: f.store });
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    const work = resolveRunnerSkills(input, { artifacts, ensureSessionDir: content => ensureSkillSessionDirHttp(content,
      { target: { pid: process.pid, httpPort: Number(new URL(url).port), controlToken: 'parallel-test' } }) });
    try {
      await readsStarted;
      expect(started).toEqual(['older', 'newer', 'broken']);
      pending.get('newer')!.resolve(newer);
      pending.get('broken')!.reject(new Error('Artifact transport unavailable'));
      pending.get('older')!.resolve(older);
      const result = await work;
      expect(result.plan.items.filter(item => ['older', 'newer', 'broken', 'off'].includes(item.skillId)))
        .toEqual([
          expect.objectContaining({ skillId: 'older', state: 'name_conflict' }),
          expect.objectContaining({ skillId: 'newer', state: 'delivered', name: 'shared' }),
          expect.objectContaining({ skillId: 'broken', state: 'unavailable', reason: 'content_unreadable' }),
          expect.objectContaining({ skillId: 'off', state: 'off' }),
        ]);
      expect(result.delivery?.items).toEqual([expect.objectContaining({ skillId: 'newer', name: 'shared' })]);
      expect(await readFile(join(result.delivery!.skillsRoot, 'shared', 'SKILL.md'), 'utf8')).toContain('name: shared');
      expect(result.unavailable).toBeUndefined();
      const notices: unknown[] = [];
      // Committed Session event persistence is the external boundary; the
      // real notice owner must identify only the unreadable sibling.
      await publishRunnerSkillNotice({ enqueueSessionEventCommitted: async event => {
        notices.push(event); return { persisted: true as const, delivered: false as const };
      } }, result);
      expect(notices.map(readSessionCapabilityNoticeV1)).toEqual([{ v: 1, items: [
        { kind: 'skill', name: 'broken', itemId: 'broken', code: 'skills_unavailable', detail: 'content_unreadable' },
      ] }]);
    } finally {
      // Also release a serialized implementation after the deciding assertion fails.
      releasing = true;
      for (const read of pending.values()) read.resolve(null);
      await work;
      await app.close();
    }
  });
  it.each(['linux', 'win32'] as const)('reads the predecessor bundle through the catalog and authenticated daemon Session delivery on %s', async platform => {
    const f = await fixture();
    const retainedArtifact = { ...bundle('library', 'retained'), header: retained.header, body: JSON.stringify(retained.body) };
    const healthy = bundle('healthy', 'healthy');
    const legacy = retainedFrontmatter.cases.find(item => item.id === 'unquoted-colon')!;
    const legacyArtifact = { ...bundle('legacy', legacy.expectedName), header: legacy.header, body: JSON.stringify(legacy.body) };
    const artifacts: SkillArtifactStore = { list: async () => ({ items: [retainedArtifact, healthy, legacyArtifact], coverage: 'complete' }),
      read: async id => id === 'library' ? retainedArtifact : id === 'legacy' ? legacyArtifact : healthy };
    const input = { ...f.input, accountSnapshot: { ...f.input.accountSnapshot!, promptLibraryCatalog: { status: 'ready' as const,
      rows: [{ revision: 1, record: { key: 'skill-rules' as const, value: { v: 1 as const, rules: [...builtInsOff, ...['library', 'healthy', 'legacy'].map(skillId => ({
        id: `everywhere-${skillId}`, skillId, target: { t: 'allMachines' as const }, enabled: true, createdAt: 1, updatedAt: 1,
      }))] } } }], tombstones: [], diagnostics: [] } } };
    const opened = readSkillBundleContentV1(retainedArtifact);
    expect(opened?.frontmatter.name).toBe('retained');
    expect(validatePromptBundleBodyV1AgainstSchemaId({ bundleSchemaId: 'skills.skill_md_v1', body: PromptBundleBodyV1Schema.parse(retained.body) }))
      .toMatchObject({ ok: false, errorCode: 'invalid_path', path: 'refs/CON.txt' });
    expect(await readSkillLibraryCatalog(artifacts)).toContainEqual({ id: 'library', name: 'retained' });
    expect(await readSkillLibraryCatalog(artifacts)).toContainEqual({ id: 'legacy', name: legacy.expectedName });
    const store = createSkillStore({ happyHomeDir: join(f.home, 'retained-store'), platform }); stores.push(store);
    const app = createDaemonControlApp({ getChildren: () => [], machineId: 'machine',
      stopSession: async () => ({ status: 'not_found' }), spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {}, controlToken: 'retained-test', skillStore: store });
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    const target = { pid: process.pid, httpPort: Number(new URL(url).port), controlToken: 'retained-test' };
    try {
      const result = await resolveRunnerSkills(input, { artifacts,
        ensureSessionDir: content => ensureSkillSessionDirHttp(content, { target }) });
      if (platform === 'win32') {
        expect(result.delivery?.items).toEqual([expect.objectContaining({ skillId: 'healthy', name: 'healthy' }),
          expect.objectContaining({ skillId: 'legacy', name: legacy.expectedName })]);
        expect(await readFile(join(result.delivery!.skillsRoot, 'healthy', 'references', 'note.md'), 'utf8')).toBe('Supporting file');
        expect(result.plan.items.find(item => item.skillId === 'library')).toMatchObject({ state: 'unavailable', reason: 'materialize_failed' });
        expect(result.failureDetails).toEqual([{ skillId: 'library', detail: 'invalid_path' }]);
      } else {
        expect(result.delivery?.items).toEqual(expect.arrayContaining([{ skillId: 'library', name: 'retained', digest: opened!.digest,
          directory: join(result.delivery!.skillsRoot, 'retained') },
          expect.objectContaining({ skillId: 'healthy', name: 'healthy' }),
          expect.objectContaining({ skillId: 'legacy', name: legacy.expectedName })]));
        expect(await readFile(join(result.delivery!.skillsRoot, 'retained', 'refs', 'CON.txt'), 'utf8')).toBe('Retained supporting bytes');
        expect(AgentRuntimeDaemonSessionOpenRequestV1Schema.parse({ kind: 'create', sessionId: 'session', cwd: f.directory,
          skills: result.delivery }).skills).toEqual(result.delivery);
      }
      expect(await readFile(join(result.delivery!.skillsRoot, legacy.expectedName, 'SKILL.md'), 'utf8')).toBe(legacy.input.skillMarkdown);
    } finally { await app.close(); }
  });
  it('gives an Agent every Skill that released 0.2 saved with the same first name, each under its own title', async () => {
    const f = await fixture();
    const text = '---\nname: skill\ndescription: Useful\n---\nWrite the notes.\n';
    const unnamed = (id: string, title: string) => ({ ...bundle(id, 'unused'), header: { ...retained.header, title }, body: JSON.stringify({
      ...retained.body, entries: [{ path: 'SKILL.md', contentKind: 'utf8', contentBase64: Buffer.from(text).toString('base64') }] }) });
    const stored = [unnamed('first', 'Release notes / App'), unnamed('second', 'Customer letters')];
    const artifacts: SkillArtifactStore = { list: async () => ({ items: stored, coverage: 'complete' }), read: async id => stored.find(item => item.artifactId === id) ?? null };
    const input = { ...f.input, sessionMetadata: { skillSelectionV1: {
      v: 1, forceIncludeSkillIds: ['first', 'second'], forceExcludeSkillIds: [], excludeNativeSkillNames: [] } } };
    const result = await resolveRunnerSkills(input, { artifacts, ensureSessionDir: content => f.store.ensureSkillSessionDir(content) });
    expect(result.delivery?.items.map(item => item.name).sort()).toEqual(['customer-letters', 'release-notes-app']);
    for (const name of ['customer-letters', 'release-notes-app']) {
      expect(await readFile(join(result.delivery!.skillsRoot, name, 'SKILL.md'), 'utf8')).toBe(text.replace('name: skill', `name: ${name}`));
    }
  });
  it.each(['body', 'base64', 'header'] as const)('keeps a malformed stored %s out of the shared name catalog while a valid neighbour remains deliverable', async fault => {
    const f = await fixture();
    const good = bundle('library', 'sample');
    const bad = fault === 'header' ? { ...bundle('bad', 'bad'), header: { ...good.header, title: '' } }
      : { ...bundle('bad', 'bad'), body: fault === 'body' ? '{malformed' : JSON.stringify({ ...retained.body,
        entries: retained.body.entries.map(entry => entry.path === 'SKILL.md' ? { ...entry, contentBase64: '!' } : entry) }) };
    const artifacts: SkillArtifactStore = { list: async () => ({ items: [bad, good], coverage: 'complete' }),
      read: async id => id === 'bad' ? bad : good };
    expect(await readSkillLibraryCatalog(artifacts)).toContainEqual({ id: 'library', name: 'sample' });
    expect(await readSkillLibraryCatalog(artifacts)).not.toContainEqual(expect.objectContaining({ id: 'bad' }));
    const result = await resolveRunnerSkills({ ...f.input, sessionMetadata: {
      skillSelectionV1: { v: 1, forceIncludeSkillIds: ['bad'], forceExcludeSkillIds: [], excludeNativeSkillNames: [] },
    } }, { artifacts, ensureSessionDir: value => f.store.ensureSkillSessionDir(value) });
    expect(result.delivery?.items).toEqual([expect.objectContaining({ skillId: 'library' })]);
    const name = fault === 'header' ? 'bad' : 'Display title';
    expect(result.plan.items.find(item => item.skillId === 'bad')).toMatchObject({ name, state: 'unavailable', reason: 'content_unreadable' });
    const notices: unknown[] = [];
    await publishRunnerSkillNotice({ enqueueSessionEventCommitted: async event => {
      notices.push(event); return { persisted: true as const, delivered: false as const };
    } }, result);
    expect(notices.map(readSessionCapabilityNoticeV1)).toEqual([{ v: 1, items: [
      { kind: 'skill', name, itemId: 'bad', code: 'skills_unavailable', detail: 'content_unreadable' },
    ] }]);
  });
  it('keeps a deleted skill inert on resume and live reapply despite leftover rules and Session selection', async () => {
    const { input, store } = await fixture();
    // Artifact persistence is the boundary; deletion, selection, preparation,
    // materialization and notice publication use their real owning logic.
    const persisted = new Map([['library', bundle('library', 'sample')]]);
    const artifacts: SkillArtifactStore = {
      list: async () => { throw new Error('Runner must read exact demand'); },
      read: async id => persisted.get(id) ?? null,
    };
    const actions = createSkillActionExecuteV1({ randomId: () => 'unused',
      store: {
        list: async () => ({ items: [], coverage: 'complete' }),
        read: async id => { const artifact = persisted.get(id);
          return artifact ? { id, header: artifact.header, body: typeof artifact.body === 'string' ? artifact.body : null,
            owned: true, revision: artifact.revision } : null; },
        create: async () => { throw new Error('No create requested'); },
        update: async () => { throw new Error('No update requested'); },
        delete: async ({ artifactId }) => { persisted.delete(artifactId); },
      },
      skillRules: { serverId: 'home', assertCurrent() {}, listSkills: async () => [],
        ruleWriteContext: () => ({ nowMs: 1, newId: () => 'unused' }),
        readCatalog: async () => ({ catalog: input.accountSnapshot!.promptLibraryCatalog! }),
        writeRecord: async () => { throw new Error('Rules write unavailable'); } },
      includeInSession: async () => ({ ok: true, state: 'on', previous: 'inherit', applyTiming: { t: 'next_turn' } }),
    });
    const selectedInput = { ...input, sessionMetadata: { skillSelectionV1: {
      v: 1, forceIncludeSkillIds: ['library'], forceExcludeSkillIds: [], excludeNativeSkillNames: [],
    } } };
    const transports = { artifacts, ensureSessionDir: (value: Parameters<typeof store.ensureSkillSessionDir>[0]) => store.ensureSkillSessionDir(value) };
    const initial = await resolveRunnerSkills(selectedInput, transports);
    expect(initial.delivery?.items).toEqual([expect.objectContaining({ skillId: 'library' })]);
    expect(await actions('skills.delete', { skillId: 'library', expectedRevision: '1:1' }, { surface: 'ui' }))
      .toEqual({ deleted: true, rulesLeft: true });
    const notices: unknown[] = [];
    for (const lifecycle of ['reapply', 'start'] as const) {
      const result = await resolveRunnerSkills({ ...selectedInput, lifecycle }, transports);
      expect(result.plan.items).not.toContainEqual(expect.objectContaining({ skillId: 'library' }));
      expect(result.unavailable).toBeUndefined();
      expect(result.delivery?.items ?? []).toEqual([]);
      await publishRunnerSkillNotice({ enqueueSessionEventCommitted: async event => {
        notices.push(event); return { persisted: true as const, delivered: false as const };
      } }, result);
    }
    expect(await readdir(initial.delivery!.skillsRoot)).toEqual([]);
    expect(notices).toEqual([]);
  });
  it('uses the same realpath preparation as MCP for linked workspace roots without matching a sibling prefix', async () => {
    const { input, artifacts, store, home, directory } = await fixture();
    const linked = join(home, 'linked');
    await symlink(directory, linked, process.platform === 'win32' ? 'junction' : 'dir');
    const skills = { items: [{ skillId: 'library', name: 'sample' }], rules: [{ id: 'folder', skillId: 'library',
      target: { t: 'workspace' as const, machineId: 'machine', workspaceRoot: linked }, enabled: true, createdAt: 1, updatedAt: 1 }] };
    const accountSnapshot = { ...input.accountSnapshot!, promptLibraryCatalog: { status: 'ready' as const,
      rows: [{ revision: 2 as const, record: { key: 'skill-rules' as const, value: { v: 1 as const, rules: [...builtInsOff, ...skills.rules] } } }], tombstones: [], diagnostics: [] } };
    const { resolveSessionCapabilitiesForDirectory } = await import('@/mcp/servers/resolveSessionCapabilitiesForDirectory');
    const mcp = { v: 1 as const, strictMode: false, servers: [{ id: 'server', name: 'server', transport: 'http' as const,
      remote: { url: 'https://example.test/mcp', headers: {} }, env: {}, createdAt: 1, updatedAt: 1 }],
      bindings: skills.rules.map(rule => ({ ...rule, serverId: 'server' })) };
    const preview = resolveSessionCapabilitiesForDirectory({ settings: mcp, skills, machineId: 'machine', directory, agentAcceptsUserMcp: true });
    expect(preview.mcp.items[0]).toMatchObject({ selected: true, reason: 'rule_on' });
    expect(preview.skills.items[0]).toMatchObject({ selected: true, reason: 'rule_on' });
    const resolved = await resolveRunnerSkills({ ...input, accountSnapshot }, { artifacts, ensureSessionDir: value => store.ensureSkillSessionDir(value) });
    expect(resolved.delivery?.items).toEqual([expect.objectContaining({ skillId: 'library' })]);
    const sibling = `${directory}2`; await mkdir(sibling);
    const adjacent = await resolveRunnerSkills({ ...input, directory: sibling, accountSnapshot }, { artifacts, ensureSessionDir: value => store.ensureSkillSessionDir(value) });
    expect(adjacent.delivery).toBeUndefined();
    expect(skills.rules[0]!.target.workspaceRoot).toBe(linked);
  });
  it.each(['rule', 'session'] as const)('delivers selected skill references without opening the unrelated Account inventory (%s demand)', async demand => {
    const { input, artifacts, store, readIds } = await fixture();
    const selectedInput = { ...input, sessionMetadata: { skillSelectionV1: {
      v: 1, forceIncludeSkillIds: demand === 'session' ? ['library', 'excluded'] : ['excluded'],
      forceExcludeSkillIds: ['excluded'], excludeNativeSkillNames: [],
    } }, ...(demand === 'session' ? { accountSnapshot: { ...input.accountSnapshot!, promptLibraryCatalog: { status: 'ready' as const,
      rows: [{ revision: 1, record: { key: 'skill-rules' as const, value: { v: 1 as const, rules: [...builtInsOff] } } }],
      tombstones: [], diagnostics: [] } } } : {}) };
    const result = await resolveRunnerSkills(selectedInput, { artifacts: { ...artifacts,
      list: async () => { throw new Error('Unrelated Account inventory unavailable'); } },
      ensureSessionDir: value => store.ensureSkillSessionDir(value) });
    expect(result.delivery?.items).toEqual([expect.objectContaining({ skillId: 'library', name: 'sample' })]);
    expect(readIds).toEqual(['library']);
    expect(result.indexItems).toEqual([]);
    expect(await readFile(join(result.delivery!.skillsRoot, 'sample', 'references', 'note.md'), 'utf8')).toBe('Supporting file');
    const request = { kind: 'create' as const, sessionId: input.ownerKey, cwd: input.directory, skills: result.delivery };
    expect(AgentRuntimeDaemonSessionOpenRequestV1Schema.parse(request).skills).toEqual(result.delivery);
    expect(AgentRuntimeDaemonSessionOpenAttestationRequestV1Schema.parse(
      projectAgentRuntimeDaemonSessionOpenAttestationRequestV1(request),
    )).toEqual({ kind: 'create', sessionId: input.ownerKey, cwd: input.directory });
  });
  it('keeps the session startable and marks daemon failure visibly', async () => {
    const { input, artifacts } = await fixture();
    const result = await resolveRunnerSkills(input, { artifacts, ensureSessionDir: async () => { throw new Error('daemon_unreachable'); } });
    expect(result.delivery).toBeUndefined();
    expect(result.unavailable).toBe(true);
    expect(result.plan.items[0]).toMatchObject({ state: 'unavailable', reason: 'materialize_failed' });
    expect(result.unavailableReason).toBe('materialize_failed');
  });
  it('defers Home feature resolution while the Skill rules are unavailable', async () => {
    const { input, artifacts } = await fixture();
    const actualFetch = globalThis.fetch;
    const readFeatures = vi.fn(async () => Response.json({
      features: { workflows: { enabled: true } }, capabilities: {},
    }));
    const http = vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      const href = String(url instanceof Request ? url.url : url);
      return new URL(href).pathname === '/v1/features' ? readFeatures() : actualFetch(url, init);
    });
    resetServerFeaturesClientForTests();
    try {
      const result = await resolveRunnerSkills({ ...input, accountSnapshot: { ...input.accountSnapshot!,
        promptLibraryCatalog: { status: 'unavailable', reason: 'invalid-stored-content' },
      } }, { artifacts });
      expect(result).toMatchObject({ unavailable: true, unavailableReason: 'invalid-stored-content' });
      expect(result.delivery).toBeUndefined();
      expect(readFeatures).not.toHaveBeenCalled();
    } finally {
      http.mockRestore();
      resetServerFeaturesClientForTests();
    }
  });
  it('still delivers readable selected skills at startup when another selected body is unavailable', async () => {
    const { input, artifacts, store } = await fixture();
    const unavailable = bundle('unavailable', 'missing');
    const result = await resolveRunnerSkills({ ...input, sessionMetadata: {
      skillSelectionV1: { v: 1, forceIncludeSkillIds: ['unavailable'], forceExcludeSkillIds: [], excludeNativeSkillNames: [] },
    } }, { artifacts: {
      list: async () => ({ items: [...(await artifacts.list()).items, unavailable], coverage: 'complete' }),
      read: async id => { if (id === 'unavailable') throw new Error('body_unavailable'); return artifacts.read(id); },
    }, ensureSessionDir: value => store.ensureSkillSessionDir(value) });
    expect(result.delivery?.items).toEqual([expect.objectContaining({ skillId: 'library', name: 'sample' })]);
    expect(result.plan.items.find(item => item.skillId === 'unavailable')).toMatchObject({ state: 'unavailable', reason: 'content_unreadable' });
    expect(await readFile(join(result.delivery!.skillsRoot, 'sample', 'references', 'note.md'), 'utf8')).toBe('Supporting file');
  });
  it('retains the daemon filesystem failure code without disclosing a partial skill', async () => {
    const { input, artifacts } = await fixture();
    const result = await resolveRunnerSkills(input, { artifacts, ensureSessionDir: async () => ({
      pluginRoot: '/session', skillsRoot: '/session/skills', items: [], failed: [{ skillId: 'library', reason: 'materialize_failed', detail: 'EACCES' }],
    }) });
    expect(result.delivery?.items).toEqual([]);
    expect(result.failureDetails).toEqual([{ skillId: 'library', detail: 'EACCES' }]);
    expect(AgentRuntimeDaemonSessionOpenRequestV1Schema.parse({
      kind: 'resume', sessionId: input.ownerKey, cwd: input.directory, providerSessionId: 'native-session', skills: result.delivery,
    }).skills).toEqual(result.delivery);
  });
  it('withholds uncertain native masking after a failed root and never asks the daemon to deliver', async () => {
    const { input, artifacts } = await fixture();
    await writeFile(join(input.home!, '.native'), 'This root is a file');
    const result = await resolveRunnerSkills({ ...input, contributes: { catalogEntriesById: { test: {
      skills: { ...input.contributes!.catalogEntriesById.test!.skills!, nativeRoots: { user: [['.native']] } },
    } } } }, { artifacts, ensureSessionDir: async () => { throw new Error('must_not_deliver'); } });
    expect(result.plan.items[0]).toMatchObject({ state: 'unavailable', reason: 'native_scan_failed' });
    expect(result.plan.diagnostics).toHaveLength(1);
  });
  it('opens a detached Run without private skill demand and refuses an explicitly selected skill without its Account', async () => {
    const { input } = await fixture();
    const { credentials: _credentials, accountSnapshot: _snapshot, operationContext: _context, ...common } = input;
    const detached = { ...common, ownerKey: 'runs/signed-run', sessionMetadata: null, run: { kind: 'sealed' as const } };
    const ordinary = await resolveRunnerSkills(detached);
    expect(ordinary).toMatchObject({ plan: { items: [] }, indexItems: [] });
    expect(ordinary.unavailable).toBeUndefined();
    await expect(resolveRunnerSkills({ ...detached,
      capabilitySelection: { skills: { v: 1, forceIncludeSkillIds: ['library'],
        forceExcludeSkillIds: [], excludeNativeSkillNames: [] } },
    })).resolves.toMatchObject({ unavailable: true, unavailableReason: 'requester_account_context_unavailable' });
  });

  it('delivers the Skills a start brought and names the ones it could not bring, without an Account', async () => {
    const { input, store } = await fixture();
    const { credentials: _credentials, accountSnapshot: _snapshot, operationContext: _context, pluginSkills: _plugins, ...common } = input;
    const files = [{ path: 'SKILL.md', contentKind: 'utf8' as const, contentBase64: Buffer.from('---\nname: brought\ndescription: Useful\n---\nPrivate steps').toString('base64') }];
    const startSkills = { chosen: [{ skillId: 'brought-id', name: 'brought', digest: 'version' }, { skillId: 'deleted', name: 'deleted' },
      { skillId: 'plugin:acme.tools/lint', name: 'plugin:acme.tools/lint' }], contents: new Map([['brought-id', { skillId: 'brought-id', files }]]) };
    // This Machine holds no Account Settings of that person, so its Agent starts without folders named there.
    const contributes = { catalogEntriesById: { test: { ...common.contributes!.catalogEntriesById.test!,
      resolveProbePluginSettings: async () => null, resolveNativeSkillDirectories: async () => ['/named-in-settings'] } } };
    const sealed = { ...common, contributes, sessionMetadata: null, run: { kind: 'sealed' as const, startSkills } };
    const session = await resolveRunnerSkills(sealed, { ensureSessionDir: value => store.ensureSkillSessionDir(value) });
    expect(session.unavailable).toBeUndefined();
    expect(session.plan.items.map(({ skillId, name, state, reason }) => ({ skillId, name, state, reason }))).toEqual(expect.arrayContaining([
      { skillId: 'brought-id', name: 'brought', state: 'delivered', reason: 'session_added' },
      { skillId: 'deleted', name: 'deleted', state: 'unavailable', reason: 'content_unreadable' },
      { skillId: 'plugin:acme.tools/lint', name: 'plugin:acme.tools/lint', state: 'unavailable', reason: 'content_unreadable' }]));
    expect(session.delivery?.items).toEqual([expect.objectContaining({ skillId: 'brought-id', name: 'brought' })]);
    await expect(readFile(join(session.delivery!.items[0]!.directory, 'SKILL.md'), 'utf8')).resolves.toContain('Private steps');
    // A Run in that Session that names a Skill nobody brought is refused by that Skill's own reason.
    const selection = { skills: { v: 1 as const, forceIncludeSkillIds: ['elsewhere'], forceExcludeSkillIds: [], excludeNativeSkillNames: [] } };
    const run = await resolveRunnerSkills({ ...sealed, ownerKey: 'session/runs/run', capabilitySelection: selection },
      { ensureSessionDir: value => store.ensureSkillSessionDir(value) });
    expect(readRequiredRunSkillFailure(run, selection)).toBe('content_unreadable');
  });

  it("keeps the Skills that came by a rule in a Run that chose its own, as on the person's own Machine", async () => {
    const { input, store } = await fixture();
    const { credentials: _credentials, accountSnapshot: _snapshot, operationContext: _context, pluginSkills: _plugins, ...common } = input;
    const content = (skillId: string): [string, StartSkillV1] => [skillId, { skillId, files: [{ path: 'SKILL.md', contentKind: 'utf8',
      contentBase64: Buffer.from(`---\nname: ${skillId}\ndescription: Useful\n---\nPrivate steps`).toString('base64') }] }];
    const startSkills: StartSkills = { chosen: [{ skillId: 'chosen', name: 'chosen', digest: 'version' }, { skillId: 'by-rule', name: 'by-rule', digest: 'version', rule: true },
      { skillId: 'also-by-rule', name: 'also-by-rule', digest: 'version', rule: true }], incomplete: true,
      contents: new Map(['chosen', 'by-rule', 'also-by-rule'].map(content)) };
    const prepare = (forced: Partial<Record<'forceIncludeSkillIds' | 'forceExcludeSkillIds', string[]>> | null,
      ownerKey = 'session/runs/run', mcp?: ReturnType<typeof SessionMcpSelectionV1Schema.parse>) => resolveRunnerSkills({
      ...common, ownerKey, sessionMetadata: null, run: { kind: 'sealed', startSkills },
      ...(forced ? { capabilitySelection: { skills: { v: 1, forceIncludeSkillIds: [], forceExcludeSkillIds: [], excludeNativeSkillNames: [], ...forced } } }
        : mcp ? { capabilitySelection: { mcp } } : {}) },
      { ensureSessionDir: value => store.ensureSkillSessionDir(value) });
    const session = await prepare(null, input.ownerKey);
    expect([...session.selectedIds!].sort()).toEqual(['also-by-rule', 'by-rule', 'chosen']);
    expect(session.incomplete).toBe(true);
    const mcpOnly = await prepare(null, 'session/runs/mcp-only', SessionMcpSelectionV1Schema.parse({ forceIncludeServerIds: ['server'] }));
    expect(mcpOnly.delivery?.items.map(item => item.skillId).sort()).toEqual(['also-by-rule', 'by-rule', 'chosen']);
    const run = await prepare({ forceIncludeSkillIds: ['chosen'], forceExcludeSkillIds: ['also-by-rule'] });
    expect(run.delivery?.items.map(item => item.skillId).sort()).toEqual(['by-rule', 'chosen']);
    expect((await prepare({})).delivery?.items.map(item => item.skillId).sort()).toEqual(['also-by-rule', 'by-rule']);
  });

  it('requires Account credentials but delivers known demand independently of partial inventory', async () => {
    const { input, artifacts, store } = await fixture();
    const scoped = await resolveRunnerSkills({ ...input, credentials: null }, { artifacts: { ...artifacts, list: async () => { throw new Error('must_not_read'); } } });
    expect(scoped.delivery).toBeUndefined();
    expect(scoped).toMatchObject({ unavailable: true, unavailableReason: 'requester_account_context_unavailable' });
    const resolved = await resolveRunnerSkills(input, { artifacts: { ...artifacts, list: async () => ({ items: [], coverage: 'partial' }) },
      ensureSessionDir: value => store.ensureSkillSessionDir(value) });
    expect(resolved.delivery?.items).toEqual([expect.objectContaining({ skillId: 'library', name: 'sample' })]);
  });
  it('serves an index without materializing a folder and without embedding skill bodies', async () => {
    const { input, artifacts } = await fixture();
    const result = await resolveRunnerSkills({ ...input, contributes: { catalogEntriesById: {} } }, { artifacts });
    expect(result.plan.plan).toBe('index');
    expect(result.indexItems).toEqual([expect.objectContaining({ skillId: 'library', name: 'sample', description: 'Useful' })]);
    expect(result.delivery).toBeUndefined();
  });
});
