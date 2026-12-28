import { createHash } from 'node:crypto';
import crypto from 'node:crypto';
import { readdir, readFile, rm, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import fastify from 'fastify';
import fs from 'node:fs/promises';
import { createServer, request as httpRequest, type IncomingMessage } from 'node:http';
import https from 'node:https';
import { once } from 'node:events';
import { Writable } from 'node:stream';
import type { AddressInfo } from 'node:net';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createPluginCompatibilityProjectionV1,
  PluginManifestV2Schema,
  type MarketplaceIndexSourceSnapshotV1,
} from '@happier-dev/protocol';

import { createNpmRegistryHttpsClient, NpmRegistryHttpError, type NpmRegistryArtifactClient } from '@/plugins/distribution/npm/httpsClient';
import { npmHttpRequestBoundary, npmHttpResponse } from '@/plugins/distribution/testkit/npmHttp';
import { createTestNpmTarball, sriSha512, type TestTarEntry } from '@/plugins/distribution/testkit/npmTarball';
import type { PluginUiArtifactsManifestV2 } from '@happier-dev/protocol/plugins/ui';
import {
  createPluginRegistryStateStore,
  type PluginRegistryRuntimeCandidate,
} from '@/plugins/store/registry/currentState';
import type { PluginGenerationCustodyRetirementRemoteDependencies } from '@/plugins/store/registry/generationCustodyRetirement';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { createNpmRegistryProfileService } from '@/plugins/distribution/npm/profiles/service';
import { createPluginRegistryUpdateTracker } from '@/registries/updates/trackers/pluginUpdateTracker';
import {curatedMarketplaceSourceFixture,communityMarketplaceSourceFixture,publishAccountRegistrySourcesFixture,publishMarketplaceUserBindingFixture} from '@/plugins/testkit/accountRegistrySources';
import {resetActiveAccountSettingsSnapshotForTests} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import {createMarketplaceIndexService} from '@/plugins/store/marketplace/service';
import { marketplaceListingMatchesExpected } from '@/plugins/store/marketplace/exactInstall';
import * as undici from 'undici';
import {createMarketplaceNpmDiscoveryProjectionV1} from '@happier-dev/protocol/marketplace/marketplaceIndexV1';
import {PluginCompatibilityProjectionV1Schema} from '@happier-dev/protocol/plugins/availability/v1';

import { createDaemonPluginChangeService } from './changeService';
import { prepareInstallationOnly } from './installationPreparation.testkit';
import { createPortableCollectionMigrationPackage } from './portableCollectionMigration.testkit';
import { readPluginManifest } from '@/plugins/manifest/read';
import type { DaemonPluginChangeService } from './changeService';
import { resolveInstalledPluginUpdate } from './resolveInstalledUpdate';
import { readInstalledPluginUpdateCandidate } from './updateCandidate';
import {
  COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1,
  PluginInstallationReviewSchema,
  type ExpectedMarketplaceListingV1,
} from '@happier-dev/protocol/marketplace/internal';

import { createDaemonNpmPluginChangePreparer } from './npmChangePreparer';
import { createDaemonPluginRuntimeOwner } from './runtimeOwner';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { createPackedTestConnectedAccountsRuntime } from './packedTestConnectedAccounts';
import { createRegistryHostV1 } from '@happier-dev/protocol/registries';
import { createCliRegistryHostV1 } from '@/registries/createCliRegistryHost';
import { createRegistryHttpV1 } from '@/registries/registryHttp';
import { createRequiredPluginInstaller, readMissingRequiredPluginIds } from './requiredPlugins';
import { createDaemonPathPluginChangePreparer } from './pathChangePreparer';
import { readInstalledPluginCatalog } from '@/plugins/projection/catalog/installed';
import { projectPluginListDisplay } from '@/plugins/projection/introspection/catalogSnapshot';
import { configuration } from '@/configuration';
import { deriveMarketplaceSourceId } from '@happier-dev/protocol/marketplace/marketplaceSourceRegistryV1';
import { parseOrganizationPolicyV1 } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { registerDaemonPluginChangeRoutes, PLUGIN_CHANGE_REQUEST_PATH, PLUGIN_CHANGE_DECISION_PATH, PLUGIN_CHANGE_LIST_PATH } from './controlRoutes';

// Only third-party DNS/HTTP transport is mocked below.
vi.mock('node:dns/promises',async original=>({...await original<typeof import('node:dns/promises')>(),lookup:async()=>[{address:'93.184.216.34',family:4}]}));
vi.mock('undici',async original=>{const actual=await original<typeof import('undici')>();return {...actual,fetch:vi.fn(actual.fetch)};});
const roots: string[] = [];
const COMMUNITY_NPM_MARKETPLACE_SOURCE=communityMarketplaceSourceFixture();
beforeEach(()=>{publishAccountRegistrySourcesFixture();vi.stubGlobal('fetch',undici.fetch);});

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises') & { default: typeof import('node:fs/promises') }>();
  const open = vi.fn(fs.open);
  return { ...fs, open, default: { ...fs.default, open } };
});

describe('plugin download request lifetime', () => {
  it.each(['archive', 'npm', 'marketplace', 'listing', 'pointer', 'update', 'disk'] as const)(
    'closes the paused %s body when the operation ends',
    async (kind) => {
      const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-plugin-transfer-'));
      roots.push(happyHomeDir);
      const pluginId = 'acme.npm-candidate';
      const initial = await createNpmPackageFixture({ version: '1.2.3', markerPath: join(happyHomeDir, 'initial') });
      const updated = await createNpmPackageFixture({ version: '1.2.4', markerPath: join(happyHomeDir, 'updated') });
      const initialBody = await initial.client.getBody({ url: '', headers: {} });
      const initialBytes = await initialBody.body.toArray();
      const source = curatedMarketplaceSourceFixture();
      if (kind === 'marketplace') exactMarketplaceIndexService(happyHomeDir, { fixture: updated, source });
      let fixture = initial;
      let paused = false;
      let bodyClosed = false;
      const bodyStarted = Promise.withResolvers<void>();
      const upstream = createServer((request, response) => {
        if (!request.url?.endsWith('.tgz') && request.url !== '/listing') {
          response.setHeader('content-type', 'application/json');
          response.end(JSON.stringify(fixture.metadata));
          return;
        }
        if (!paused) {
          response.end(Buffer.concat(initialBytes));
          return;
        }
        response.on('close', () => { bodyClosed = true; });
        response.write('partial body');
        bodyStarted.resolve();
      });
      upstream.listen(0, '127.0.0.1');
      await once(upstream, 'listening');
      const port = (upstream.address() as AddressInfo).port;
      // Use a real local socket at the registry client's native HTTP boundary.
      vi.spyOn(https, 'request').mockImplementation(((options: https.RequestOptions, callback?: (response: IncomingMessage) => void) =>
        httpRequest({ hostname: '127.0.0.1', port, path: options.path, method: options.method }, callback)) as typeof https.request);
      if (kind === 'listing' || kind === 'pointer') {
        const { fetch } = await vi.importActual<typeof import('undici')>('undici');
        vi.mocked(undici.fetch).mockImplementation((_url, init) => fetch(`http://127.0.0.1:${port}/listing`, init));
      }
      let unhandledDiskError = false;
      const diskWriteStarted = Promise.withResolvers<void>();
      if (kind === 'disk') {
        const { open } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
        vi.mocked(fs.open).mockImplementation(async (...[path, flags, mode]) => {
          const file = await open(path, flags, mode);
          if (typeof path === 'string' && path.endsWith('candidate.tgz') && flags === 'wx') {
            const fault = new Writable({
              write(chunk, _encoding, callback) {
                diskWriteStarted.resolve();
                void file.write(chunk).then(() => setImmediate(() => callback(
                  Object.assign(new Error('disk full'), { code: 'ENOSPC' }),
                )), callback);
              },
              destroy(failure, callback) {
                void file.close().then(() => callback(failure), callback);
              },
            });
            fault.on('error', () => {
              // Observe whether the downloader owned the error without stopping the test daemon.
              unhandledDiskError = fault.listenerCount('error') === 1;
            });
            file.createWriteStream = () => fault as ReturnType<typeof file.createWriteStream>;
          }
          return file;
        });
      }
      syncBuiltinESMExports();
      const reloadController = createPluginReloadController({ happyHomeDir });
      const owner = createDaemonPluginRuntimeOwner({
        happyHomeDir,
        staleCandidateCleanup: 'disabled',
        reloadController,
        connectedAccounts: createPackedTestConnectedAccountsRuntime({ happyHomeDir, pluginId }).owner,
      });
      const service = owner.changeService;
      const app = fastify();
      registerDaemonPluginChangeRoutes(app, { service, requireAuth: async () => undefined });
      const store = createPluginRegistryStateStore({ happyHomeDir });
      const install = { kind: 'installNpm' as const, packageName: initial.packageName, selector: initial.version,
        registryOrigin: 'https://registry.npmjs.org' };
      try {
        if (kind === 'update') {
          const review = await service.requestPluginChange(install);
          expect(review).toMatchObject({ kind: 'reviewRequired' });
          if (review.kind !== 'reviewRequired') throw new Error('Expected review');
          await expect(service.decidePluginChange({
            pendingChangeId: review.pendingChangeId, decision: 'installAndTrust',
          })).resolves.toMatchObject({ kind: 'committed', pluginId });
        }
        const before = await store.readSnapshot();
        fixture = updated;
        paused = true;
        const request = kind === 'archive'
          ? { kind: 'installArchive', locator: `http://127.0.0.1:${port}/archive.tgz` }
          : kind === 'marketplace' || kind === 'listing'
            ? { kind: 'installMarketplace', sourceId: source.id, pluginId }
            : kind === 'pointer' ? { kind: 'installGit', source: { kind: 'gitCatalog', sourceId: source.id, itemId: pluginId } }
            : kind === 'update' ? { kind: 'update', pluginId } : { ...install, selector: updated.version };
        if (kind === 'disk') {
          const completed = Promise.withResolvers<{ statusCode: number; body: string }>();
          void app.inject({ method: 'POST', url: PLUGIN_CHANGE_REQUEST_PATH, payload: request })
            .then(completed.resolve, completed.reject);
          let result: Awaited<typeof completed.promise> | undefined;
          void completed.promise.then(value => { result = value; }, () => undefined);
          let reachedDisk = false;
          void diskWriteStarted.promise.then(() => { reachedDisk = true; });
          await vi.waitFor(() => expect(reachedDisk).toBe(true), { timeout: 5_000 });
          await vi.waitFor(() => expect(result).toBeDefined(), { timeout: 5_000 });
          expect(result?.statusCode).toBe(200);
          expect(JSON.parse(result!.body)).toMatchObject({ kind: 'failed' });
          expect(unhandledDiskError).toBe(false);
          const status = await app.inject({ method: 'POST', url: PLUGIN_CHANGE_LIST_PATH });
          expect(status.statusCode).toBe(200);
        } else {
          const address = await app.listen({ host: '127.0.0.1', port: 0 });
          const caller = httpRequest(address + PLUGIN_CHANGE_REQUEST_PATH, {
            method: 'POST', headers: { 'content-type': 'application/json' },
          });
          caller.end(JSON.stringify(request));
          try {
            await Promise.race([
              bodyStarted.promise,
              once(caller, 'response').then(async ([response]) => {
                const chunks = await response.toArray();
                throw new Error(`Control response before transfer: ${response.statusCode} ${Buffer.concat(chunks).toString()}`);
              }),
            ]);
          } finally {
            caller.destroy();
          }
        }
        await vi.waitFor(() => expect(bodyClosed).toBe(true));
        await service.shutdown();
        expect(await store.readSnapshot()).toEqual(before);
        const cache = resolvePluginStorePaths({ happyHomeDir }).cacheDir;
        const remaining = await readdir(cache).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return [];
          throw error;
        });
        expect(remaining.filter(entry => /^plugin-(archive|npm)-candidate-/.test(entry))).toEqual([]);
      } finally {
        if (kind === 'disk') vi.mocked(fs.open).mockReset();
        upstream.closeAllConnections();
        await Promise.all([app.close(), service.shutdown(), reloadController.shutdown(),
          new Promise<void>((resolve) => upstream.close(() => resolve()))]);
      }
    },
    60_000,
  );
});

/**
 * Reports what the runtime adopted exactly as `registryRuntimeLifecycle` does:
 * one applied generation for each plugin the candidate changed. A stub that
 * adopts silently reports nothing, so the daemon can only ever project
 * `appliedGeneration: null` — tests that assert the applied fact need this one.
 */
function reportAdoptedGenerations(
  candidate: PluginRegistryRuntimeCandidate,
): Readonly<Record<string, string | null>> {
  return Object.freeze(Object.fromEntries(
    candidate.changedPluginIds.map((pluginId) => [
      pluginId,
      candidate.pluginOccurrenceIds[pluginId]?.immutableGenerationId ?? null,
    ]),
  ));
}

afterEach(async () => {
  vi.unstubAllGlobals();vi.restoreAllMocks();syncBuiltinESMExports();vi.mocked(undici.fetch).mockReset();resetActiveAccountSettingsSnapshotForTests();
  await Promise.all(roots.splice(0).map(async (root) => await rm(root, { recursive: true, force: true })));
});

async function createNpmPackageFixture(params: Readonly<{
  packageName?: string;
  packageJsonName?: string;
  pluginId?: string;
  version?: string;
  entrypoints?: Readonly<Record<string, string>>;
  hostAccess?: Readonly<{
    required: readonly unknown[];
    optional: readonly unknown[];
  }>;
  contributes?: Readonly<Record<string, unknown>>;
  generatedUiArtifacts?: PluginUiArtifactsManifestV2;
  extraEntries?: readonly TestTarEntry[];
  happierEngine?: string;
  includeCompatibilityProjection?: boolean;
  compatibilityProjection?: unknown;
  integrity?: string;
  markerPath: string;
  tarballUrl?: string;
}>): Promise<Readonly<{
  packageName: string;
  version: string;
  integrity: string;
  manifestDigest: string;
  metadata: Readonly<{
    name: string;
    'dist-tags': Readonly<{ latest: string }>;
    versions: Readonly<Record<string, unknown>>;
  }>;
  client: NpmRegistryArtifactClient;
}>> {
  const packageName = params.packageName ?? '@acme/npm-candidate';
  const pluginId = params.pluginId ?? 'acme.npm-candidate';
  const version = params.version ?? '1.2.3';
  const manifest = {
    schemaVersion: 2,
    id: pluginId,
    version,
    displayName: 'Acme npm candidate',
    engines: { happier: params.happierEngine ?? '^0.3.0' }, runtime: { apiVersion: 1 },
    entrypoints: params.entrypoints ?? { daemon: './dist/daemon.mjs' },
    hostAccess: params.hostAccess ?? { required: [], optional: [] },
    contributes: params.contributes ?? {},
  };
  const compatibilityProjection = params.includeCompatibilityProjection === false
    ? undefined
    : params.compatibilityProjection ?? createPluginCompatibilityProjectionV1({
        manifest: PluginManifestV2Schema.parse(manifest),
        uiArtifacts: params.generatedUiArtifacts ?? { version: 2, entries: [] },
      });
  const manifestRaw = JSON.stringify(manifest);
  const archive = await createTestNpmTarball([
    {
      name: 'package/package.json',
      body: JSON.stringify({
        name: params.packageJsonName ?? packageName,
        version,
        keywords: ['happier-plugin'],
        files: ['.happier-plugin', 'dist', 'payload.txt'],
        happier: {
          manifest: '.happier-plugin/plugin.json',
          ...(compatibilityProjection === undefined ? {} : { compatibilityProjection }),
        },
        scripts: { preinstall: `touch ${params.markerPath}.lifecycle` },
        dependencies: { 'ordinary-runtime-dependency': '^1.0.0' },
      }),
    },
    {
      name: 'package/.happier-plugin/plugin.json',
      body: manifestRaw,
    },
    {
      name: 'package/dist/daemon.mjs',
      body: [
        "import './runtimeDependency.mjs';",
        "import { writeFileSync } from 'node:fs';",
        `writeFileSync(${JSON.stringify(params.markerPath)}, 'imported');`,
        'export async function activate() {}',
        '',
      ].join('\n'),
    },
    { name: 'package/dist/runtimeDependency.mjs', body: 'export const bundledDependency = true;\n' },
    { name: 'package/payload.txt', body: `reviewed bytes ${version}` },
    ...(params.extraEntries ?? []),
  ]);
  const integrity = params.integrity ?? sriSha512(archive);
  const metadata = {
    name: packageName,
    'dist-tags': { latest: version },
    versions: {
      [version]: {
        name: packageName,
        version,
        happier: {
          manifest: '.happier-plugin/plugin.json',
          ...(compatibilityProjection === undefined ? {} : { compatibilityProjection }),
        },
        dist: {
          integrity,
          tarball: params.tarballUrl
            ?? `https://registry.npmjs.org/${encodeURIComponent(packageName)}/-/candidate-${version}.tgz`,
        },
      },
    },
  };
  const client: NpmRegistryArtifactClient = {
    getJson: async () => metadata,
    getBody: async () => ({ body: Readable.from([archive]), contentLength: archive.byteLength }),
  };
  return {
    packageName,
    version,
    integrity,
    manifestDigest: `sha256:${createHash('sha256').update(manifestRaw).digest('hex')}`,
    metadata,
    client,
  };
}

async function candidateRoots(happyHomeDir: string): Promise<readonly string[]> {
  const cacheDir = resolvePluginStorePaths({ happyHomeDir }).cacheDir;
  try {
    return (await readdir(cacheDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('plugin-npm-candidate-'))
      .map((entry) => join(cacheDir, entry.name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return [];
    throw error;
  }
}

async function preparedGenerationRoots(happyHomeDir: string): Promise<readonly string[]> {
  const generationsDir = resolvePluginStorePaths({ happyHomeDir }).generationsDir;
  try {
    return (await readdir(generationsDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(generationsDir, entry.name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return [];
    throw error;
  }
}

async function findFile(rootPath: string, fileName: string): Promise<string> {
  const pending = [rootPath];
  while (pending.length > 0) {
    const current = pending.pop()!;
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile() && entry.name === fileName) return path;
    }
  }
  throw new Error(`Could not find ${fileName} below npm candidate root`);
}

function curatedListing(
  fixture: Readonly<{
    packageName: string;
    version: string;
    integrity: string;
    manifestDigest: string;
  }>,
  source: Readonly<{ id: string; sourceUrl: string; registryProfileId?: string | null;origin?:'curated'|'user'|'community-npm' }>,
  overrides: Partial<ExpectedMarketplaceListingV1> = {},
): ExpectedMarketplaceListingV1 {
  return {
    source: { id: source.id, kind: source.origin??'curated', sourceUrl: source.sourceUrl },
    pluginId: 'acme.npm-candidate',
    publisher: { id: 'acme', displayName: 'Acme' },
    packageName: fixture.packageName,
    registryOrigin: 'https://registry.npmjs.org',
    ...(source.registryProfileId ? { registryProfileId: source.registryProfileId } : {}),
    version: fixture.version,
    integrity: fixture.integrity,
    manifestDigest: fixture.manifestDigest,
    review: source.origin==='user'?{status:'unreviewed',reviewedAt:null}:{ status: 'approved', reviewedAt: '2026-07-21T00:00:00.000Z' },
    updatePolicy: 'allowed',
    ...overrides,
  } as ExpectedMarketplaceListingV1;
}

function exactMarketplaceIndexSourceSnapshot(params: Readonly<{
  fixture: Readonly<{
    packageName: string;
    version: string;
    integrity: string;
    manifestDigest: string;
    metadata?:Readonly<{versions:Readonly<Record<string,unknown>>}>;
  }>;
  source: Readonly<{
    id: string;
    sourceUrl: string;
    title?: string;
    origin?: 'curated' | 'community-npm' | 'user';
    registryProfileId?: string | null;
  }>;
  review?: Readonly<{ status: 'approved'; reviewedAt: string }> | Readonly<{ status: 'unreviewed'; reviewedAt: null }>;
  listingOverrides?: Partial<ExpectedMarketplaceListingV1>;
}>): MarketplaceIndexSourceSnapshotV1 {
  const sourceKind = params.source.origin ?? 'curated';
  const source = {
    id: params.source.id,
    title: params.source.title ?? (sourceKind === 'curated' ? 'Curated marketplace' : 'Community npm'),
    kind: sourceKind,
    sourceUrl: params.source.sourceUrl,
  } as const;
  const curated = sourceKind === 'curated';
  // A private registry binding belongs to the persisted source, whatever its
  // kind: a user catalog can name one exactly as a curated catalog can.
  const registryProfileId = params.source.registryProfileId ?? null;
  const expectedUpdatePolicy = params.listingOverrides?.updatePolicy
    ?? 'allowed';
  return {
    source,
    freshness: { state: 'fresh', fetchedAtMs: 1 },
    picks: [],
    diagnostics: [],
    entries: [{
      pluginId: params.listingOverrides?.pluginId ?? 'acme.npm-candidate',
      publisher: params.listingOverrides?.publisher ?? { id: 'acme', displayName: 'Acme' },
      display: { title: 'Acme npm candidate', description: curated ? 'Reviewed curated plugin' : 'Community npm plugin' },
      distribution: {
        kind: 'npm',
        packageName: params.fixture.packageName,
        registryOrigin: params.listingOverrides?.registryOrigin ?? 'https://registry.npmjs.org',
        version: params.fixture.version,
        integrity: params.fixture.integrity,
        ...(registryProfileId ? { registryProfileId } : {}),
      },
      manifestDigest: params.fixture.manifestDigest,
      compatibility: { happier: '>=1.0.0', platforms: ['linux'] },
      summary: { contributions: [], requiredHostAccess: [], optionalHostAccess: [], executableRealms: ['daemon'] },
      review: params.review ?? (curated
        ? { status: 'approved', reviewedAt: '2026-07-21T00:00:00.000Z' }
        : { status: 'unreviewed', reviewedAt: null }),
      categories: [],
      media: [],
      updatePolicy: expectedUpdatePolicy,
      links: {},
    }],
  };
}

/** Remote catalog/npm response fixture beneath the real exact source service. */
function exactMarketplaceIndexService(
  happyHomeDir:string,
  params:Parameters<typeof exactMarketplaceIndexSourceSnapshot>[0]|(()=>Parameters<typeof exactMarketplaceIndexSourceSnapshot>[0]),
){
  const read=typeof params==='function'?params:()=>params;
  vi.mocked(undici.fetch).mockImplementation(async url=>{
    const current=read();
    if(current.source.origin==='community-npm'){
      if(String(url).includes('/-/v1/search'))return new undici.Response(JSON.stringify({total:1,objects:[{package:{name:current.fixture.packageName,version:current.fixture.version,publisher:{username:'acme'}}}]}),{status:200});
      const metadata=current.fixture.metadata;
      const raw=metadata?.versions[current.fixture.version];
      if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('npm metadata fixture absent');
      const version=raw as Record<string,unknown>; // Untrusted external npm metadata fixture.
      const happier=version.happier as Record<string,unknown>;
      const compatibility=PluginCompatibilityProjectionV1Schema.parse(happier.compatibilityProjection);
      const discovery=createMarketplaceNpmDiscoveryProjectionV1({compatibility,manifestDigest:current.fixture.manifestDigest});
      const published={...metadata,'dist-tags':{latest:current.fixture.version},versions:{...metadata?.versions,[current.fixture.version]:{...version,_npmUser:{name:'acme'},happier:{...happier,marketplaceDiscovery:discovery}}}};
      return new undici.Response(JSON.stringify(published),{status:200});
    }
    return new undici.Response(JSON.stringify(exactMarketplaceIndexSourceSnapshot(current)),{status:200});
  });
  return createMarketplaceIndexService({happyHomeDir});
}

/**
 * The change service exactly as `runtimeOwner` composes it: an `update`
 * request resolves the installed record's own trusted channel and hands the
 * preparer the canonical `installedUpdate` context, while every install
 * request reaches the preparer without one. Tests that exercise the review-free
 * update contract must go through this dispatch, because the context — not the
 * requested npm coordinates — is what makes an update an update.
 */
function createNpmPluginChangeService(params: Readonly<{
  happyHomeDir: string;
  prepare: ReturnType<typeof createDaemonNpmPluginChangePreparer>;
}>): DaemonPluginChangeService {
  return createDaemonPluginChangeService({
    prepare: async (request) => {
      if (request.kind !== 'update') return await params.prepare(request);
      const installed = (
        await createPluginRegistryStateStore({ happyHomeDir: params.happyHomeDir }).read()
      ).plugins[request.pluginId];
      const update = resolveInstalledPluginUpdate(request.pluginId, installed);
      if (update.kind !== 'npm') throw new Error('Expected an installed npm update channel');
      return await params.prepare(update.request, {
        installedUpdate: { pluginId: request.pluginId, updatePolicy: update.updatePolicy },
      });
    },
  });
}

async function requestInstalledUpdate(
  service: DaemonPluginChangeService,
  pluginId = 'acme.npm-candidate',
) {
  return await service.requestPluginChange({ kind: 'update', pluginId });
}

async function installReviewedCuratedCandidate(params: Readonly<{
  service: DaemonPluginChangeService;
  fixture: Readonly<{
    packageName: string;
    version: string;
    integrity: string;
    manifestDigest: string;
  }>;
  source: Readonly<{ id: string; sourceUrl: string }>;
  optionalSelections?: readonly Readonly<{ accessId: string; selected: boolean }>[];
  listingOverrides?: Partial<ExpectedMarketplaceListingV1>;
}>): Promise<void> {
  const result = await params.service.requestPluginChange({
    kind: 'installNpm',
    packageName: params.fixture.packageName,
    selector: params.fixture.version,
    registryOrigin: 'https://registry.npmjs.org',
    expectedMarketplaceListing: curatedListing(
      params.fixture,
      params.source,
      params.listingOverrides,
    ),
  });
  if (result.kind !== 'reviewRequired') throw new Error('Expected initial curated npm review');
  const committed = await params.service.decidePluginChange({
    pendingChangeId: result.pendingChangeId,
    decision: 'installAndTrust',
    ...(params.optionalSelections ? { optionalSelections: params.optionalSelections } : {}),
  });
  if (committed.kind !== 'committed') throw new Error('Expected initial curated npm commit');
}

async function requestCuratedUpdate(params: Readonly<{
  service: DaemonPluginChangeService;
  fixture: Readonly<{
    packageName: string;
    version: string;
    integrity: string;
    manifestDigest: string;
  }>;
  source: Readonly<{ id: string; sourceUrl: string; registryProfileId?: string | null }>;
  listingOverrides?: Partial<ExpectedMarketplaceListingV1>;
  registryOrigin?: string;
}>) {
  return await params.service.requestPluginChange({
    kind: 'installNpm',
    packageName: params.fixture.packageName,
    selector: params.fixture.version,
    registryOrigin: params.registryOrigin ?? 'https://registry.npmjs.org',
    ...(params.source.registryProfileId ? { registryProfileId: params.source.registryProfileId } : {}),
    expectedMarketplaceListing: curatedListing(
      params.fixture,
      params.source,
      params.listingOverrides,
    ),
  });
}

describe('npm generation and update checks', () => {
  it.each(['reinstall', 'check'] as const)('uses admitted npm integrity for %s', async (kind) => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-identical-home-'));
    roots.push(happyHomeDir);
    const pluginId = 'acme.npm-candidate';
    const first = await createNpmPackageFixture({ version: '1.2.3', markerPath: join(happyHomeDir, 'first') });
    const second = await createNpmPackageFixture({ version: '1.2.4', markerPath: join(happyHomeDir, 'second') });
    const changed = await createNpmPackageFixture({ version: '1.2.4', markerPath: join(happyHomeDir, 'changed') });
    let upstream = first;
    const runtimeLifecycle = { prepare: async () => ({ abort: async () => {}, adopt: async () => {} }) };
    const store = createPluginRegistryStateStore({ happyHomeDir, runtimeLifecycle });
    const prepare = createDaemonNpmPluginChangePreparer({
      happyHomeDir, runtimeLifecycle, createClient: () => upstream.client,
    });
    const service = createDaemonPluginChangeService({ prepare: prepareInstallationOnly(prepare) });
    async function install() {
      const result = await service.requestPluginChange({
        kind: 'installNpm', packageName: upstream.packageName, registryOrigin: 'https://registry.npmjs.org',
      });
      if (result.kind === 'reviewRequired') {
        await expect(service.decidePluginChange({
          pendingChangeId: result.pendingChangeId, decision: 'installAndTrust',
        })).resolves.toMatchObject({ kind: 'committed', pluginId });
      } else {
        expect(result).toMatchObject({ kind: 'committed', pluginId });
      }
    }
    try {
      await install();
      upstream = second;
      await install();
      if (kind === 'reinstall') {
        const before = await store.readSnapshot();
        await install();
        const after = await store.readSnapshot();
        expect(after.pluginOccurrenceIds[pluginId]).toBeDefined();
        expect(after.pluginOccurrenceIds[pluginId]?.immutableGenerationId)
          .not.toBe(before.pluginOccurrenceIds[pluginId]?.immutableGenerationId);
        expect((await store.rollbackWithResult(pluginId)).catalog.plugins[pluginId].install.manifestVersion).toBe('1.2.3');
      } else {
        expect(changed.integrity).not.toBe(second.integrity);
        const tracker = createPluginRegistryUpdateTracker({ happyHomeDir, createNpmClient: () => upstream.client });
        expect((await tracker.check!(await tracker.list([pluginId]))).get(pluginId)).toMatchObject({ state: 'current' });
        upstream = changed;
        expect((await tracker.check!(await tracker.list([pluginId]))).get(pluginId)).toMatchObject({
          state: 'update_available', latest: { kind: 'version', version: '1.2.4' },
        });
      }
    } finally {
      await service.shutdown();
    }
  });
});

describe('createDaemonNpmPluginChangePreparer', () => {
  it('admits an exact marketplace pointer once before review and sees removal on the next install', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-marketplace-admission-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'never') });
    const source = curatedMarketplaceSourceFixture();
    exactMarketplaceIndexService(happyHomeDir, { fixture, source });
    const sources = vi.fn(() => createCliRegistryHostV1().readSources());
    const host = createCliRegistryHostV1({ readSources: sources });
    const query = vi.fn(createMarketplaceIndexService({ happyHomeDir, registryHost: host }).queryExactListing);
    const prepareRuntime = vi.fn(async () => ({ abort: async () => undefined, adopt: async () => undefined }));
    const service = createDaemonPluginChangeService({ prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
      happyHomeDir, runtimeLifecycle: { prepare: prepareRuntime }, createClient: () => fixture.client,
      marketplaceIndexService: { queryExactListing: query },
    })) });
    const request = { kind: 'installMarketplace' as const, sourceId: source.id, pluginId: 'acme.npm-candidate',
      packageName: fixture.packageName, version: fixture.version };
    const app = fastify();
    registerDaemonPluginChangeRoutes(app, { service, requireAuth: async () => undefined });
    try {
      const response = await app.inject({ method: 'POST', url: PLUGIN_CHANGE_REQUEST_PATH, payload: request });
      expect(response.statusCode).toBe(200);
      const result = response.json<Awaited<ReturnType<typeof service.requestPluginChange>>>();
      expect(result).toMatchObject({ kind: 'reviewRequired', review: { pluginId: 'acme.npm-candidate', version: fixture.version } });
      expect(query).toHaveBeenCalledTimes(1);
      expect(sources).toHaveBeenCalledTimes(1);
      publishAccountRegistrySourcesFixture([], [source.id]);
      if (result.kind !== 'reviewRequired') throw new Error('Expected the exact candidate review');
      const decision = await app.inject({ method: 'POST', url: PLUGIN_CHANGE_DECISION_PATH,
        payload: { pendingChangeId: result.pendingChangeId, decision: 'installAndTrust' } });
      expect(decision.json()).toMatchObject({ kind: 'committed', pluginId: 'acme.npm-candidate' });
      expect(query).toHaveBeenCalledTimes(1);
      expect(sources).toHaveBeenCalledTimes(1);
      const next = await app.inject({ method: 'POST', url: PLUGIN_CHANGE_REQUEST_PATH, payload: request });
      expect(next.json()).toMatchObject({ kind: 'failed', code: 'install_unavailable' });
      expect(query).toHaveBeenCalledTimes(2);
      expect(sources).toHaveBeenCalledTimes(2);
    } finally { await app.close(); await service.shutdown(); }
  });
  it('refuses a blocked marketplace plugin before contacting the catalog or npm registry', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-marketplace-blocked-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'never') });
    const source = curatedMarketplaceSourceFixture();
    const pluginId = 'acme.npm-candidate';
    exactMarketplaceIndexService(happyHomeDir, { fixture, source });
    const npmRequests: Parameters<typeof npmHttpRequestBoundary>[0]['seen'] = [];
    const prepare = createDaemonNpmPluginChangePreparer({
      happyHomeDir,
      runtimeLifecycle: { prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }) },
      createClient: (options) => createNpmRegistryHttpsClient({
        ...options,
        request: npmHttpRequestBoundary({
          seen: npmRequests,
          responses: [npmHttpResponse('', { statusCode: 401 }), npmHttpResponse('', { statusCode: 401 })],
        }),
      }),
    });
    const allowed = createDaemonPluginChangeService({
      organizationPolicy: parseOrganizationPolicyV1(JSON.stringify({ schemaVersion: 4, organization: 'Example' })),
      prepare: (change, signal) => prepare(change, { signal }),
    });
    const blocked = createDaemonPluginChangeService({
      organizationPolicy: parseOrganizationPolicyV1(JSON.stringify({
        schemaVersion: 4, organization: 'Example', plugins: { blocked: [pluginId] },
      })),
      prepare: (change, signal) => prepare(change, { signal }),
    });
    const request = { kind: 'installMarketplace' as const, sourceId: source.id, pluginId };
    const catalogFetch = vi.mocked(undici.fetch);
    const app = fastify();
    registerDaemonPluginChangeRoutes(app, { service: blocked, requireAuth: async () => undefined });
    try {
      catalogFetch.mockClear();
      await expect(allowed.requestPluginChange(request)).resolves.toMatchObject({ kind: 'registryProfileRequired' });
      expect(catalogFetch).toHaveBeenCalled();
      expect(npmRequests.length).toBeGreaterThan(0);
      catalogFetch.mockClear();
      npmRequests.length = 0;

      const response = await app.inject({ method: 'POST', url: PLUGIN_CHANGE_REQUEST_PATH, payload: request });
      expect(response.statusCode).toBe(200);
      expect({
        result: response.json(),
        catalogRequests: catalogFetch.mock.calls.map(([url, init]) => [String(url), init?.method]),
        npmRequests: npmRequests.map(({ method, path }) => [method, path]),
      }).toEqual({
        result: { kind: 'failed', code: 'organization_policy_plugin_blocked', message: expect.stringContaining('Example') },
        catalogRequests: [],
        npmRequests: [],
      });
    } finally {
      await app.close();
      await allowed.shutdown();
      await blocked.shutdown();
    }
  });

  it("lets only new plugins wait while the company's policy file can't be read", async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-unreadable-policy-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'never') });
    const pluginId = 'acme.npm-candidate';
    const installedPolicy = configuration.organizationPolicy;
    const unreadable = () => Object.assign(configuration, { organizationPolicy: parseOrganizationPolicyV1('{ "schemaVersion": 4,') });
    const runtimeLifecycle = { prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }) };
    const prepareNpm = createDaemonNpmPluginChangePreparer({ happyHomeDir, runtimeLifecycle, createClient: () => fixture.client });
    const preparePath = createDaemonPathPluginChangePreparer({ happyHomeDir, runtimeLifecycle,
      readManagedResources: async () => ({ resources: [], reviewed: true }) });
    const changeService = createDaemonPluginChangeService({ prepare: async (request, signal) =>
      request.kind === 'installNpm' || request.kind === 'installMarketplace' ? prepareNpm(request) : preparePath(request, signal) });
    const add = async () => {
      const requested = await changeService.requestPluginChange({ kind: 'installNpm', packageName: fixture.packageName,
        selector: fixture.version, registryOrigin: 'https://registry.npmjs.org' });
      return requested.kind === 'reviewRequired' && requested.reviewKind === 'installation'
        ? await changeService.decidePluginChange({ pendingChangeId: requested.pendingChangeId, decision: 'installAndTrust' }) : requested;
    };
    const row = async () => (await readInstalledPluginCatalog({ happyHomeDir })).find(entry => entry.pluginId === pluginId);
    try {
      unreadable();
      await expect(add()).resolves.toMatchObject({ kind: 'failed', code: 'organization_policy_invalid', message: expect.stringContaining('policy.json') });
      // Naming it as if it were here changes nothing: the installed record decides.
      await expect(changeService.requestPluginChange({ kind: 'enable', pluginId })).resolves.toMatchObject({ kind: 'failed' });
      expect(await row()).toBeUndefined();

      Object.assign(configuration, { organizationPolicy: installedPolicy });
      await expect(add()).resolves.toMatchObject({ kind: 'committed' });
      unreadable();
      await expect(add()).resolves.toMatchObject({ kind: 'committed' });
      for (const kind of ['disable', 'enable'] as const) {
        await expect(changeService.requestPluginChange({ kind, pluginId })).resolves.toMatchObject({ kind: 'committed' });
      }
      expect(await row()).toMatchObject({ enabled: true });

      // Once its trust is withdrawn it comes in like a new one.
      await expect(changeService.requestPluginChange({ kind: 'forgetTrust', pluginId })).resolves.toMatchObject({ kind: 'committed' });
      await expect(add()).resolves.toMatchObject({ kind: 'failed', code: 'organization_policy_invalid' });
      await expect(changeService.requestPluginChange({ kind: 'uninstall', pluginId })).resolves.toMatchObject({ kind: 'committed' });
    } finally {
      Object.assign(configuration, { organizationPolicy: installedPolicy });
      await changeService.shutdown();
    }
  });

  it("keeps the plugin a company requires on the computer and drops it once the company blocks it", async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-organization-plugins-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'never') });
    const pluginId = 'acme.npm-candidate';
    const url = 'https://plugins.example.com/';
    exactMarketplaceIndexService(happyHomeDir, { fixture, source: { id: deriveMarketplaceSourceId(url), sourceUrl: url, origin: 'user' } });
    const installedPolicy = configuration.organizationPolicy;
    const writePolicy = (plugins: object) => Object.assign(configuration, { organizationPolicy: parseOrganizationPolicyV1(JSON.stringify({
      schemaVersion: 4, organization: 'Example', plugins: { catalog: { url: 'https://PLUGINS.example.com:443' }, ...plugins },
    })) });
    const runtimeLifecycle = { prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }) };
    const downloads = vi.fn(() => fixture.client);
    const prepareNpm = createDaemonNpmPluginChangePreparer({ happyHomeDir, runtimeLifecycle, createClient: downloads });
    const preparePath = createDaemonPathPluginChangePreparer({ happyHomeDir, runtimeLifecycle,
      // The Home answers what a plugin still runs for the person; this one runs nothing.
      readManagedResources: async () => ({ resources: [], reviewed: true }) });
    const changeService = createDaemonPluginChangeService({ prepare: async (request, signal) =>
      request.kind === 'installNpm' || request.kind === 'installMarketplace' ? prepareNpm(request) : preparePath(request, signal) });
    const ensureRequired = createRequiredPluginInstaller({ happyHomeDir, changeService });
    const row = async () => (await readInstalledPluginCatalog({ happyHomeDir })).find(entry => entry.pluginId === pluginId);
    try {
      writePolicy({});
      await ensureRequired();
      expect(await row()).toBeUndefined();

      writePolicy({ required: [pluginId] });
      expect(await readMissingRequiredPluginIds(configuration.organizationPolicy, happyHomeDir)).toEqual([pluginId]);
      await Promise.all([ensureRequired(), ensureRequired()]);
      expect(await readMissingRequiredPluginIds(configuration.organizationPolicy, happyHomeDir)).toEqual([]);
      expect(await row()).toMatchObject({ enabled: true, organizationPolicy: { rule: 'required', organization: 'Example' } });
      // The same fact reaches `happier plugins list` and an Agent's list.
      expect(projectPluginListDisplay([(await row())!], 'summary')).toMatchObject([{ organizationPolicy: { rule: 'required' } }]);
      expect(downloads).toHaveBeenCalledTimes(1);
      for (const kind of ['disable', 'uninstall', 'forgetTrust'] as const) {
        await expect(changeService.requestPluginChange({ kind, pluginId }))
          .resolves.toMatchObject({ kind: 'failed', code: 'organization_policy_plugin_required' });
      }

      writePolicy({});
      await expect(changeService.requestPluginChange({ kind: 'disable', pluginId })).resolves.toMatchObject({ kind: 'committed' });
      expect(await row()).toMatchObject({ enabled: false });
      writePolicy({ required: [pluginId] });
      await ensureRequired();
      expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins[pluginId]?.state.enabled).toBe(true);
      expect(downloads).toHaveBeenCalledTimes(1);

      // Its trust was withdrawn before the company required it: it is installed from the catalogue again.
      writePolicy({});
      await expect(changeService.requestPluginChange({ kind: 'forgetTrust', pluginId })).resolves.toMatchObject({ kind: 'committed' });
      expect(await row()).toMatchObject({ enabled: false });
      writePolicy({ required: [pluginId] });
      await ensureRequired();
      expect(await row()).toMatchObject({ enabled: true, organizationPolicy: { rule: 'required' } });

      writePolicy({ blocked: [pluginId] });
      await ensureRequired();
      expect(await row()).toMatchObject({ enabled: false, organizationPolicy: { rule: 'blocked' } });
      await expect(changeService.requestPluginChange({ kind: 'uninstall', pluginId })).resolves.toMatchObject({ kind: 'committed' });
      await expect(changeService.requestPluginChange({ kind: 'installMarketplace', sourceId: deriveMarketplaceSourceId(url), pluginId }))
        .resolves.toMatchObject({ kind: 'failed', code: 'organization_policy_plugin_blocked' });
      expect(await row()).toBeUndefined();
    } finally {
      Object.assign(configuration, { organizationPolicy: installedPolicy });
      await changeService.shutdown();
    }
  });
  it.each([true, false])('admits npm SRI once at extraction before installation (valid=%s)', async (valid) => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-sri-admission-'));
    roots.push(happyHomeDir);
    const markerPath = join(happyHomeDir, 'never-imported');
    const fixture = await createNpmPackageFixture({ markerPath,
      ...(valid ? {} : { integrity: sriSha512(Buffer.from('different archive bytes')) }),
    });
    // Observe native hash work while preserving the real download, extractor and staging owners.
    const hash = vi.spyOn(crypto, 'createHash');
    syncBuiltinESMExports();
    const applied = vi.fn();
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: { prepare: async () => { throw new Error('Review preparation must not activate candidate code'); } },
        createClient: () => fixture.client,
        onRegistryApplied: applied,
      })),
    });
    try {
      const result = await service.requestPluginChange({
        kind: 'installNpm', packageName: fixture.packageName, selector: fixture.version,
        registryOrigin: 'https://registry.npmjs.org',
      });
      expect(result).toMatchObject(valid
        ? { kind: 'reviewRequired', review: { pluginId: 'acme.npm-candidate' } }
        : { kind: 'failed', code: 'archive_rejected' });
      expect(hash.mock.calls.filter(([algorithm]) => algorithm === 'sha512')).toHaveLength(1);
      expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins).toEqual({});
      expect(applied).not.toHaveBeenCalled();
      if (!valid) expect(await candidateRoots(happyHomeDir)).toEqual([]);
      await expect(readFile(markerPath)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(readFile(`${markerPath}.lifecycle`)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await service.shutdown();
    }
  });
  it.each([
    ['default', undefined],
    ['tag', 'latest'],
    ['range', '^1.0.0'],
    ['exact', '1.2.3'],
  ] as const)('reviews a %s npm selector with invalid Settings skipped and healthy siblings retained', async (_label, selector) => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-settings-home-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'never'), contributes: {
      settings: [{ id: 'preferences', title: 'Preferences', scope: 'daemon', target: { kind: 'plugin' },
        fields: [{ id: 'enabled', title: 'Enabled', schema: { type: 'boolean' }, default: 'private-settings-value' }] },
        { id: 'healthy', title: 'Healthy', scope: 'daemon', target: { kind: 'plugin' },
          fields: [{ id: 'healthyEnabled', title: 'Enabled', schema: { type: 'boolean' }, default: true }] }],
    } });
    const service = createDaemonPluginChangeService({ prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
      happyHomeDir, createClient: () => fixture.client,
      runtimeLifecycle: { prepare: async () => { throw new Error('Unreviewed candidate must not publish'); } },
    })) });
    try {
      const result = await service.requestPluginChange({ kind: 'installNpm', packageName: fixture.packageName,
        ...(selector === undefined ? {} : { selector }), registryOrigin: 'https://registry.npmjs.org' });
      expect(result).toMatchObject({ kind: 'reviewRequired', reviewKind: 'installation', reason: 'firstInstall',
        review: { pluginId: 'acme.npm-candidate', version: fixture.version } });
      if (result.kind !== 'reviewRequired') throw new Error('Expected installation review');
      const stagedRoots = await candidateRoots(happyHomeDir);
      expect(stagedRoots).toHaveLength(1);
      const admitted = await readPluginManifest({
        manifestPath: await findFile(stagedRoots[0]!, 'plugin.json'),
        sourceProvenance: 'registryCustodied',
        purpose: 'admission',
      });
      expect(admitted).toMatchObject({ ok: true,
        manifest: { contributes: { settings: [{ id: 'healthy' }] } },
        diagnostics: [expect.objectContaining({ code: 'plugin_contribution_skipped',
          contribution: { pluginId: 'acme.npm-candidate', localId: 'preferences' } })],
      });
      expect(JSON.stringify(result)).not.toContain('private-settings-value');
      expect(JSON.stringify(admitted.diagnostics)).not.toContain('private-settings-value');
      expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins).toEqual({});
      await expect(service.decidePluginChange({ pendingChangeId: result.pendingChangeId, decision: 'cancel' }))
        .resolves.toEqual({ kind: 'cancelled' });
      expect(await candidateRoots(happyHomeDir)).toEqual([]);
      expect(await preparedGenerationRoots(happyHomeDir)).toEqual([]);
    } finally { await service.shutdown(); }
  });
  it('uses supplied generation-custody retirement dependencies for the npm registry mutation', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-retirement-dependencies-home-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'never') });
    const readRunnerRetainedGenerationIds = vi.fn(async () => new Set<string>());
    const generationCustodyRetirement: PluginGenerationCustodyRetirementRemoteDependencies = {
      readRunnerRetainedGenerationIds,
    };
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
        },
        createClient: () => fixture.client,
        generationCustodyRetirement,
      })),
    });

    const begun = await service.requestPluginChange({
      kind: 'installNpm',
      packageName: fixture.packageName,
      registryOrigin: 'https://registry.npmjs.org',
    });
    if (begun.kind !== 'reviewRequired') throw new Error('Expected npm installation review');
    await expect(service.decidePluginChange({
      pendingChangeId: begun.pendingChangeId,
      decision: 'installAndTrust',
    })).resolves.toMatchObject({ kind: 'committed', pluginId: 'acme.npm-candidate' });

    expect(readRunnerRetainedGenerationIds).toHaveBeenCalled();
  });

  it('keeps credential-bearing npm tarball query data out of the serializable installation review', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-review-redaction-home-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'never'),
      tarballUrl: 'https://registry.npmjs.org/@acme/npm-candidate/-/candidate-1.2.3.tgz?token=private-registry-secret',
    });
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
        },
        createClient: () => fixture.client,
      })),
    });

    const result = await service.requestPluginChange({
      kind: 'installNpm',
      packageName: fixture.packageName,
      registryOrigin: 'https://registry.npmjs.org',
    });

    expect(result).toMatchObject({
      kind: 'reviewRequired', reviewKind: 'installation', reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
      review: {
        source: {
          kind: 'npm',
          locator: `${fixture.packageName}@${fixture.version}`,
          integrity: fixture.integrity,
        },
      },
    });
    expect(JSON.stringify(result)).not.toContain('private-registry-secret');
    if (result.kind === 'reviewRequired') {
      await service.decidePluginChange({
        pendingChangeId: result.pendingChangeId,
        decision: 'cancel',
      });
    }
  });

  it.each(['allowed'] as const)(
    'stages an exact unreviewed community npm candidate with its %s policy for one real Install and trust review',
    async (chosenPolicy) => {
      const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-community-npm-change-home-'));
      roots.push(happyHomeDir);
      const fixture = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'never') });
      const profiles = createNpmRegistryProfileService({ happyHomeDir, probe: async () => ({ status: 'available' }) });
      await expect(profiles.mutate({
        action: 'add', machineId: 'machine-1', expectedRevision: 0, mutationId: 'add-same-origin', profileId: 'registry_public',
        profile: { displayName: 'Public', origin: 'https://registry.npmjs.org', scopes: ['@acme'], useAsDefault: true, allowPrivateNetwork: false },
      })).resolves.toMatchObject({ status: 'success' });
      const service = createDaemonPluginChangeService({
        prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
          happyHomeDir,
          runtimeLifecycle: {
            prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
          },
          createClient: () => fixture.client,
          marketplaceIndexService: exactMarketplaceIndexService(happyHomeDir, {
            fixture,
            source: COMMUNITY_NPM_MARKETPLACE_SOURCE,
            review: { status: 'unreviewed', reviewedAt: null },
            listingOverrides: { updatePolicy: chosenPolicy },
          }),
        })),
      });

      const result = await service.requestPluginChange({
        kind: 'installNpm',
        packageName: fixture.packageName,
        selector: fixture.version,
        registryOrigin: 'https://registry.npmjs.org',
        expectedMarketplaceListing: {
          source: {
            id: COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1,
            kind: 'community-npm',
            sourceUrl: COMMUNITY_NPM_MARKETPLACE_SOURCE.sourceUrl,
          },
          pluginId: 'acme.npm-candidate',
          publisher: { id: 'acme', displayName: 'acme' },
          packageName: fixture.packageName,
          registryOrigin: 'https://registry.npmjs.org',
          version: fixture.version,
          integrity: fixture.integrity,
          manifestDigest: fixture.manifestDigest,
          review: { status: 'unreviewed', reviewedAt: null },
          updatePolicy: chosenPolicy,
        },
      });

      expect(result).toMatchObject({
        kind: 'reviewRequired', reviewKind: 'installation', reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
        review: {
          pluginId: 'acme.npm-candidate',
          version: fixture.version,
          source: { kind: 'npm', integrity: fixture.integrity },
          updatePolicy: chosenPolicy,
        },
      });
      if (result.kind !== 'reviewRequired') throw new Error('Expected community npm Install and trust review');
      const committed = await service.decidePluginChange({
        pendingChangeId: result.pendingChangeId,
        decision: 'installAndTrust',
      });
      expect(committed).toMatchObject({ kind: 'committed', pluginId: 'acme.npm-candidate' });
      expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins['acme.npm-candidate'])
        .toMatchObject({
          install: {
            updatePolicy: chosenPolicy,
            trust: { distribution: { kind: 'npm', packageName: fixture.packageName } },
          },
          source: {
            resolvedVersion: fixture.version,
          },
        });
      const installed = (await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins['acme.npm-candidate'];
      expect(installed?.install.trust?.distribution).not.toHaveProperty('registryProfileId');
      expect(await candidateRoots(happyHomeDir)).toEqual([]);
    },
  );

  it('prepares an exact approved curated marketplace candidate through the captured Registry host and commits only after a decision', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'never') });
    const marketplaceSource = curatedMarketplaceSourceFixture();
    const adopt = vi.fn(async () => undefined);
    const prepareRuntime = vi.fn(async () => ({ abort: async () => undefined, adopt }));
    const readRegistrySources=createCliRegistryHostV1().readSources;
    const catalogFetch=vi.fn(async()=>new Response(JSON.stringify(exactMarketplaceIndexSourceSnapshot({fixture,source:marketplaceSource})),{status:200}));
    const marketplaceRegistryHost={...createRegistryHostV1({host:'node',readSources:readRegistrySources,
      http:createRegistryHttpV1({fetch:catalogFetch})}),readSources:readRegistrySources};
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: { prepare: prepareRuntime },
        createClient: () => fixture.client,
        marketplaceRegistryHost,
        readRegistrySources,
      })),
    });

    const result = await service.requestPluginChange({
      kind: 'installNpm',
      packageName: fixture.packageName,
      selector: fixture.version,
      registryOrigin: 'https://registry.npmjs.org',
      expectedMarketplaceListing: {
        source: {
          id: marketplaceSource.id,
          kind: 'curated',
          sourceUrl: marketplaceSource.sourceUrl,
        },
        pluginId: 'acme.npm-candidate',
        publisher: { id: 'acme', displayName: 'Acme' },
        packageName: fixture.packageName,
        registryOrigin: 'https://registry.npmjs.org',
        version: fixture.version,
        integrity: fixture.integrity,
        manifestDigest: fixture.manifestDigest,
        review: { status: 'approved', reviewedAt: '2026-07-21T00:00:00.000Z' },
        updatePolicy: 'allowed',
      },
    });

    expect(result).toMatchObject({
      kind: 'reviewRequired', reviewKind: 'installation', reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
      review: {
        pluginId: 'acme.npm-candidate',
        packageIdentity: { name: fixture.packageName, version: fixture.version },
        publisherIdentity: { status: 'unverified', id: 'acme', displayName: 'Acme' },
        updateChannel: {
          kind: 'npm',
          packageName: fixture.packageName,
          registryOrigin: 'https://registry.npmjs.org',
          marketplaceSource: {
            id: marketplaceSource.id,
            kind: 'curated',
            sourceUrl: marketplaceSource.sourceUrl,
          },
        },
        signature: { status: 'notProvided' },
        provenance: { status: 'notProvided' },
        curation: {
          status: 'approved',
          sourceId: marketplaceSource.id,
          reviewedAt: '2026-07-21T00:00:00.000Z',
        },
        contributions: [],
        uiArtifacts: { status: 'none', contributionIds: [] },
        compatibility: { happier: '^0.3.0', runtimeApiVersion: 1 },
        updatePolicy: 'allowed',
      },
    });
    if (result.kind !== 'reviewRequired') throw new Error('Expected curated npm Install and trust review');
    expect(result.review).not.toHaveProperty('integrity');
    // The daemon verifies the requested listing against its source once, at
    // admission, so the review shows verified facts and apply fetches nothing.
    expect(catalogFetch).toHaveBeenCalledTimes(1);
    await expect(service.decidePluginChange({
      pendingChangeId: result.pendingChangeId,
      decision: 'installAndTrust',
    })).resolves.toMatchObject({ kind: 'committed', pluginId: 'acme.npm-candidate' });
    expect(catalogFetch).toHaveBeenCalledTimes(1);
    expect(prepareRuntime).toHaveBeenCalledOnce();
    expect(adopt).toHaveBeenCalledOnce();
    expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins['acme.npm-candidate']).toMatchObject({
      source: { resolvedVersion: fixture.version },
      install: {
        // Curation is discovery only: nothing about the marketplace source is
        // persisted as an update authority beside the trusted npm channel.
        updatePolicy: 'allowed',
        trust: {
          distribution: {
            kind: 'npm',
            registryOrigin: 'https://registry.npmjs.org',
            packageName: fixture.packageName,
          },
        },
      },
    });
    await expect(createPluginRegistryStateStore({ happyHomeDir }).readSnapshot()).resolves.toMatchObject({
      admittedIntegrityByPluginId: {
        'acme.npm-candidate': fixture.integrity,
      },
    });
    expect(await candidateRoots(happyHomeDir)).toEqual([]);
  });

  it('reviews an exact marketplace install of an already installed plugin instead of applying it silently', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-installed-exact-install-home-'));
    roots.push(happyHomeDir);
    const initialFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'initial'),
      version: '1.2.3',
    });
    const laterFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'later'),
      version: '1.2.4',
    });
    const marketplaceSource = curatedMarketplaceSourceFixture();
    let activeClient = initialFixture.client;
    let activeMarketplaceFixture = initialFixture;
    const service = createNpmPluginChangeService({
      happyHomeDir,
      prepare: createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
        },
        createClient: () => activeClient,
        marketplaceIndexService: exactMarketplaceIndexService(
          happyHomeDir,
          () => ({ fixture: activeMarketplaceFixture, source: marketplaceSource }),
        ),
      }),
    });
    await installReviewedCuratedCandidate({ service, fixture: initialFixture, source: marketplaceSource });
    const before = (await createPluginRegistryStateStore({ happyHomeDir }).read())
      .plugins['acme.npm-candidate']!;

    activeClient = laterFixture.client;
    activeMarketplaceFixture = laterFixture;
    // The same trusted channel, the same `allowed` listing, and
    // no manifest change at all: a present user still acted on a listing, so
    // this is an install and it keeps its post-download review.
    const result = await requestCuratedUpdate({
      service,
      fixture: laterFixture,
      source: marketplaceSource,
    });

    expect(result).toMatchObject({ kind: 'reviewRequired' });
    if (result.kind !== 'reviewRequired') throw new Error('Expected an exact-install review');
    expect((await createPluginRegistryStateStore({ happyHomeDir }).read())
      .plugins['acme.npm-candidate']).toEqual(before);
    await service.decidePluginChange({ pendingChangeId: result.pendingChangeId, decision: 'cancel' });
    expect(await candidateRoots(happyHomeDir)).toEqual([]);
  });

  it('automatically applies an unchanged same-channel npm update and preserves valid optional selections exactly', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-automatic-update-home-'));
    roots.push(happyHomeDir);
    const hostAccess = {
      required: [],
      optional: [{
        id: 'session-read',
        capability: 'sessions',
        reason: 'Read the selected sessions',
        scope: { access: ['read'] },
      }],
    } as const;
    const initialFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'initial'),
      version: '1.2.3',
      hostAccess,
    });
    const updateFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'update'),
      version: '1.2.4',
      hostAccess,
    });
    const widenedFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'widened'),
      version: '1.2.5',
      hostAccess: {
        required: [],
        optional: [{
          id: 'session-read',
          capability: 'sessions',
          reason: 'Read and write the selected sessions',
          scope: { access: ['read', 'write'] },
        }],
      },
    });
    const marketplaceSource = curatedMarketplaceSourceFixture();
    let activeClient = initialFixture.client;
    let activeMarketplaceFixture = initialFixture;
    const marketplaceIndexService = exactMarketplaceIndexService(
      happyHomeDir,
      () => ({ fixture: activeMarketplaceFixture, source: marketplaceSource }),
    );
    const service = createNpmPluginChangeService({
      happyHomeDir,
      prepare: createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async (candidate) => ({
            abort: async () => undefined,
            adopt: async () => reportAdoptedGenerations(candidate),
          }),
        },
        createClient: () => activeClient,
        marketplaceIndexService,
      }),
    });
    await installReviewedCuratedCandidate({
      service,
      fixture: initialFixture,
      source: marketplaceSource,
      optionalSelections: [{ accessId: 'session-read', selected: true }],
    });
    const store = createPluginRegistryStateStore({
      happyHomeDir,
      runtimeLifecycle: {
        prepare: async (candidate) => ({
          abort: async () => undefined,
          adopt: async () => reportAdoptedGenerations(candidate),
        }),
      },
    });
    const beforeSnapshot = await store.readSnapshot();
    const before = beforeSnapshot.state.plugins['acme.npm-candidate']!;
    const beforePrincipalDigest = beforeSnapshot
      .installReviewPrincipalDigestsByPluginId['acme.npm-candidate'];
    const beforePrincipalPresentation = beforeSnapshot
      .installReviewPrincipalPresentationsByPluginId['acme.npm-candidate'];
    expect(beforePrincipalDigest).toBeDefined();
    expect(beforePrincipalPresentation).not.toHaveProperty('publisherIdentity');
    expect(beforePrincipalPresentation).not.toHaveProperty('packageSignature');

    activeClient = updateFixture.client;
    activeMarketplaceFixture = updateFixture;
    await expect(requestInstalledUpdate(service)).resolves.toMatchObject({
      kind: 'committed',
      pluginId: 'acme.npm-candidate',
      desiredGeneration: expect.any(String),
      appliedGeneration: expect.any(String),
    });

    const afterSnapshot = await store.readSnapshot();
    const after = afterSnapshot.state.plugins['acme.npm-candidate']!;
    expect(after.source.resolvedVersion).toBe('1.2.4');
    expect(after.install.trust).toEqual(before.install.trust);
    expect(after.install.optionalAccess).toEqual(before.install.optionalAccess);
    // A review-free update reuses the selection time the reviewed install
    // stamped; it does not restamp it from the update's own clock.
    expect(after.install.optionalAccess?.[0]?.selectedAtMs)
      .toBe(before.install.optionalAccess?.[0]?.selectedAtMs);
    // A review-free update preserves the exact principal the user reviewed;
    // it must not replace catalog presentation or registry-signature evidence
    // with facts derived from an update that had no new human review.
    expect(afterSnapshot.installReviewPrincipalDigestsByPluginId['acme.npm-candidate'])
      .toEqual(beforePrincipalDigest);
    expect(afterSnapshot.installReviewPrincipalPresentationsByPluginId['acme.npm-candidate'])
      .toEqual(beforePrincipalPresentation);
    expect(await candidateRoots(happyHomeDir)).toEqual([]);

    activeClient = widenedFixture.client;
    activeMarketplaceFixture = widenedFixture;
    await expect(requestInstalledUpdate(service)).resolves.toMatchObject({
      kind: 'reviewRequired',
      reason: 'authorityExpansion',
      authorityExpansion: expect.arrayContaining(['selectedOptionalHostAccess']),
    });
  });

  it('reports a newer blocked version through the install review while downloading only the selected compatible artifact', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-compatibility-review-home-'));
    roots.push(happyHomeDir);
    const compatibleFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'compatible'),
      version: '1.2.4',
    });
    const incompatibleFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'incompatible'),
      version: '1.2.5',
      compatibilityProjection: createPluginCompatibilityProjectionV1({
        manifest: PluginManifestV2Schema.parse({
          schemaVersion: 2,
          id: 'acme.npm-candidate',
          version: '1.2.5',
          displayName: 'Acme npm candidate',
          engines: { happier: '>=9999.0.0' },
          runtime: { apiVersion: 1 },
          entrypoints: { daemon: './dist/daemon.mjs' },
          hostAccess: { required: [], optional: [] },
          contributes: {},
        }),
        uiArtifacts: { version: 2, entries: [] },
      }),
    });
    const bodyRequests: string[] = [];
    const client: NpmRegistryArtifactClient = {
      getJson: async () => ({
        name: compatibleFixture.packageName,
        'dist-tags': { latest: incompatibleFixture.version },
        versions: {
          ...compatibleFixture.metadata.versions,
          ...incompatibleFixture.metadata.versions,
        },
      }),
      getBody: async (input) => {
        bodyRequests.push(input.url);
        if (!input.url.endsWith(`candidate-${compatibleFixture.version}.tgz`)) {
          throw new Error('An incompatible newer artifact must not be downloaded');
        }
        return await compatibleFixture.client.getBody(input);
      },
    };
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
        },
        createClient: () => client,
      })),
    });

    const result = await service.requestPluginChange({
      kind: 'installNpm',
      packageName: compatibleFixture.packageName,
      selector: 'latest',
      registryOrigin: 'https://registry.npmjs.org',
    });

    expect(result).toMatchObject({
      kind: 'reviewRequired', reviewKind: 'installation', reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
      review: {
        version: compatibleFixture.version,
        compatibility: {
          blockedNewerVersions: [{
            version: incompatibleFixture.version,
            diagnostics: [expect.objectContaining({
              code: 'plugin_manifest_engine_incompatible',
            })],
          }],
        },
      },
    });
    expect(bodyRequests).toEqual([
      `https://registry.npmjs.org/${encodeURIComponent(compatibleFixture.packageName)}/-/candidate-${compatibleFixture.version}.tgz`,
    ]);
    if (result.kind === 'reviewRequired') {
      await expect(service.decidePluginChange({
        pendingChangeId: result.pendingChangeId,
        decision: 'cancel',
      })).resolves.toEqual({ kind: 'cancelled' });
    }
  });

  it('keeps a long rejected daemon entry diagnostic compatible with the daemon review contract', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-bounded-compatibility-review-home-'));
    roots.push(happyHomeDir);
    const compatibleFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'compatible'),
      version: '1.2.4',
    });
    const longDaemonEntry = `./${'x'.repeat(40 * 1024)}.unsupported`;
    const incompatibleFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'incompatible'),
      version: '1.2.5',
      compatibilityProjection: createPluginCompatibilityProjectionV1({
        manifest: PluginManifestV2Schema.parse({
          schemaVersion: 2,
          id: 'acme.npm-candidate',
          version: '1.2.5',
          displayName: 'Acme npm candidate',
          engines: { happier: '^0.3.0' },
          runtime: { apiVersion: 1 },
          entrypoints: { daemon: longDaemonEntry },
          hostAccess: { required: [], optional: [] },
          contributes: {},
        }),
        uiArtifacts: { version: 2, entries: [] },
      }),
    });
    const bodyRequests: string[] = [];
    const client: NpmRegistryArtifactClient = {
      getJson: async () => ({
        name: compatibleFixture.packageName,
        'dist-tags': { latest: incompatibleFixture.version },
        versions: {
          ...compatibleFixture.metadata.versions,
          ...incompatibleFixture.metadata.versions,
        },
      }),
      getBody: async (input) => {
        bodyRequests.push(input.url);
        if (!input.url.endsWith(`candidate-${compatibleFixture.version}.tgz`)) {
          throw new Error('A newer incompatible artifact must not be downloaded');
        }
        return await compatibleFixture.client.getBody(input);
      },
    };
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
        },
        createClient: () => client,
      })),
    });

    const result = await service.requestPluginChange({
      kind: 'installNpm',
      packageName: compatibleFixture.packageName,
      selector: 'latest',
      registryOrigin: 'https://registry.npmjs.org',
    });

    expect(result).toMatchObject({
      kind: 'reviewRequired', reviewKind: 'installation', reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
      review: {
        version: compatibleFixture.version,
        compatibility: {
          blockedNewerVersions: [{
            version: incompatibleFixture.version,
            diagnostics: [{
              code: 'plugin_manifest_invalid',
              message: 'Plugin daemon entry uses an unsupported extension',
            }],
          }],
        },
      },
    });
    expect(bodyRequests).toEqual([
      `https://registry.npmjs.org/${encodeURIComponent(compatibleFixture.packageName)}/-/candidate-${compatibleFixture.version}.tgz`,
    ]);
    if (result.kind !== 'reviewRequired' || result.reviewKind !== 'installation') throw new Error('Expected a manual installation review');
    expect(PluginInstallationReviewSchema.safeParse(result.review).success).toBe(true);
    await expect(service.decidePluginChange({
      pendingChangeId: result.pendingChangeId,
      decision: 'cancel',
    })).resolves.toEqual({ kind: 'cancelled' });
  });

  it('keeps a long incompatible happier engine diagnostic compatible with the daemon review contract', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-bounded-engine-compatibility-review-home-'));
    roots.push(happyHomeDir);
    const compatibleFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'compatible'),
      version: '1.2.4',
    });
    const longHappierEngine = `>=9999.0.0${' '.repeat(37_976)}<10000.0.0`;
    const incompatibleFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'incompatible'),
      version: '1.2.5',
      compatibilityProjection: createPluginCompatibilityProjectionV1({
        manifest: PluginManifestV2Schema.parse({
          schemaVersion: 2,
          id: 'acme.npm-candidate',
          version: '1.2.5',
          displayName: 'Acme npm candidate',
          engines: { happier: longHappierEngine },
          runtime: { apiVersion: 1 },
          entrypoints: { daemon: './dist/daemon.mjs' },
          hostAccess: { required: [], optional: [] },
          contributes: {},
        }),
        uiArtifacts: { version: 2, entries: [] },
      }),
    });
    const bodyRequests: string[] = [];
    const client: NpmRegistryArtifactClient = {
      getJson: async () => ({
        name: compatibleFixture.packageName,
        'dist-tags': { latest: incompatibleFixture.version },
        versions: {
          ...compatibleFixture.metadata.versions,
          ...incompatibleFixture.metadata.versions,
        },
      }),
      getBody: async (input) => {
        bodyRequests.push(input.url);
        if (!input.url.endsWith(`candidate-${compatibleFixture.version}.tgz`)) {
          throw new Error('A newer incompatible artifact must not be downloaded');
        }
        return await compatibleFixture.client.getBody(input);
      },
    };
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
        },
        createClient: () => client,
      })),
    });

    const result = await service.requestPluginChange({
      kind: 'installNpm',
      packageName: compatibleFixture.packageName,
      selector: 'latest',
      registryOrigin: 'https://registry.npmjs.org',
    });

    expect(result).toMatchObject({
      kind: 'reviewRequired', reviewKind: 'installation', reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
      review: {
        version: compatibleFixture.version,
        compatibility: {
          blockedNewerVersions: [{
            version: incompatibleFixture.version,
            diagnostics: [{
              code: 'plugin_manifest_engine_incompatible',
            }],
          }],
        },
      },
    });
    expect(bodyRequests).toEqual([
      `https://registry.npmjs.org/${encodeURIComponent(compatibleFixture.packageName)}/-/candidate-${compatibleFixture.version}.tgz`,
    ]);
    if (result.kind !== 'reviewRequired' || result.reviewKind !== 'installation') throw new Error('Expected a manual installation review');
    const diagnostic = result.review.compatibility.blockedNewerVersions?.[0]?.diagnostics[0];
    expect(diagnostic?.message).not.toContain(longHappierEngine);
    expect(diagnostic?.message.length).toBeLessThanOrEqual(32_768);
    expect(PluginInstallationReviewSchema.safeParse(result.review).success).toBe(true);
    await expect(service.decidePluginChange({
      pendingChangeId: result.pendingChangeId,
      decision: 'cancel',
    })).resolves.toEqual({ kind: 'cancelled' });
  });

  it('reports a generated UI artifact compatibility failure code regardless of authored range length', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-bounded-ui-artifact-compatibility-review-home-'));
    roots.push(happyHomeDir);
    const compatibleFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'compatible'),
      version: '1.2.4',
    });
    const longHostUiApiRange = `>=999.0.0${' '.repeat(32_769)}<1000.0.0`;
    const incompatibleFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'incompatible'),
      version: '1.2.5',
      compatibilityProjection: createPluginCompatibilityProjectionV1({
        manifest: PluginManifestV2Schema.parse({
          schemaVersion: 2,
          id: 'acme.npm-candidate',
          version: '1.2.5',
          displayName: 'Acme npm candidate',
          engines: { happier: '^0.3.0' },
          runtime: { apiVersion: 1 },
          entrypoints: { daemon: './dist/daemon.mjs' },
          hostAccess: { required: [], optional: [] },
          contributes: {},
        }),
        uiArtifacts: {
          version: 2,
          entries: [{
            artifactId: 'generated-ui',
            tier: 'hostedWeb',
            entry: 'hosted-web/generated-ui/index.html',
            files: [{
              relativePath: 'hosted-web/generated-ui/index.html',
              digest: `sha256:${'a'.repeat(64)}`,
              byteSize: 1,
            }],
            digest: `sha256:${'b'.repeat(64)}`,
            builtWith: { staging: 'staticDirectory' },
            hostUiApiRange: longHostUiApiRange,
          }],
        },
      }),
    });
    const bodyRequests: string[] = [];
    const client: NpmRegistryArtifactClient = {
      getJson: async () => ({
        name: compatibleFixture.packageName,
        'dist-tags': { latest: incompatibleFixture.version },
        versions: {
          ...compatibleFixture.metadata.versions,
          ...incompatibleFixture.metadata.versions,
        },
      }),
      getBody: async (input) => {
        bodyRequests.push(input.url);
        if (!input.url.endsWith(`candidate-${compatibleFixture.version}.tgz`)) {
          throw new Error('A newer incompatible artifact must not be downloaded');
        }
        return await compatibleFixture.client.getBody(input);
      },
    };
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
        },
        createClient: () => client,
      })),
    });

    const result = await service.requestPluginChange({
      kind: 'installNpm',
      packageName: compatibleFixture.packageName,
      selector: 'latest',
      registryOrigin: 'https://registry.npmjs.org',
    });

    expect(result).toMatchObject({
      kind: 'reviewRequired', reviewKind: 'installation', reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
      review: {
        version: compatibleFixture.version,
        compatibility: {
          blockedNewerVersions: [{
            version: incompatibleFixture.version,
            diagnostics: [{
              code: 'plugin_compatibility_projection_invalid',
              message: 'Generated UI artifact compatibility check failed: generated_ui_host_api_mismatch.',
            }],
          }],
        },
      },
    });
    expect(bodyRequests).toEqual([
      `https://registry.npmjs.org/${encodeURIComponent(compatibleFixture.packageName)}/-/candidate-${compatibleFixture.version}.tgz`,
    ]);
    if (result.kind !== 'reviewRequired' || result.reviewKind !== 'installation') throw new Error('Expected a manual installation review');
    const diagnostic = result.review.compatibility.blockedNewerVersions?.[0]?.diagnostics[0];
    expect(diagnostic?.message).not.toContain(longHostUiApiRange);
    expect(PluginInstallationReviewSchema.safeParse(result.review).success).toBe(true);
    await expect(service.decidePluginChange({
      pendingChangeId: result.pendingChangeId,
      decision: 'cancel',
    })).resolves.toEqual({ kind: 'cancelled' });
  });

  it('preserves a long compatible selected happier engine range through the daemon review', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-bounded-selected-engine-review-home-'));
    roots.push(happyHomeDir);
    const happierEngine = `>=0.0.0${' '.repeat(37_980)}<10000.0.0`;
    const fixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'selected'),
      happierEngine,
    });
    const getBody = vi.fn(fixture.client.getBody);
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
        },
        createClient: () => ({ ...fixture.client, getBody }),
      })),
    });

    const result = await service.requestPluginChange({
      kind: 'installNpm',
      packageName: fixture.packageName,
      selector: 'latest',
      registryOrigin: 'https://registry.npmjs.org',
    });

    expect(result).toMatchObject({
      kind: 'reviewRequired', reviewKind: 'installation', reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
      review: {
        version: fixture.version,
        compatibility: {
          happier: happierEngine,
          runtimeApiVersion: 1,
        },
      },
    });
    expect(getBody).toHaveBeenCalledTimes(1);
    if (result.kind !== 'reviewRequired' || result.reviewKind !== 'installation') {
      throw new Error('Expected a manual installation review');
    }
    expect(result.review.compatibility.happier).toBe(happierEngine);
    expect(PluginInstallationReviewSchema.safeParse(result.review).success).toBe(true);
    await expect(service.decidePluginChange({
      pendingChangeId: result.pendingChangeId,
      decision: 'cancel',
    })).resolves.toEqual({ kind: 'cancelled' });
  });

  it('automatically applies an exact trusted daemon-owned update without a marketplace request DTO', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-explicit-update-home-'));
    roots.push(happyHomeDir);
    const initialFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'initial'),
      version: '1.2.3',
    });
    const updateFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'update'),
      version: '1.2.4',
    });
    const marketplaceSource = curatedMarketplaceSourceFixture();
    const runtimeLifecycle = {
      prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
    };
    const initialService = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle,
        createClient: () => initialFixture.client,
        marketplaceIndexService: exactMarketplaceIndexService(happyHomeDir, { fixture: initialFixture, source: marketplaceSource }),
      })),
    });
    await installReviewedCuratedCandidate({
      service: initialService,
      fixture: initialFixture,
      source: marketplaceSource,
    });

    const prepareUpdate = createDaemonNpmPluginChangePreparer({
      happyHomeDir,
      runtimeLifecycle,
      createClient: () => updateFixture.client,
    });
    const updateService = createDaemonPluginChangeService({
      prepare: async (request) => await prepareUpdate(request, {
        installedUpdate: {
          pluginId: 'acme.npm-candidate',
          updatePolicy: 'allowed',
        },
      }),
    });
    await expect(updateService.requestPluginChange({
      kind: 'installNpm',
      packageName: updateFixture.packageName,
      registryOrigin: 'https://registry.npmjs.org',
    })).resolves.toMatchObject({
      kind: 'committed',
      pluginId: 'acme.npm-candidate',
    });
    expect((await createPluginRegistryStateStore({ happyHomeDir }).read())
      .plugins['acme.npm-candidate']).toMatchObject({
        source: { resolvedVersion: '1.2.4' },
        install: { updatePolicy: 'allowed' },
      });
  });

  it('does not fetch an automatic update when no generated compatibility projection is available', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-missing-projection-home-'));
    roots.push(happyHomeDir);
    const initialFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'initial'),
      version: '1.2.3',
    });
    const updateFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'update'),
      version: '1.2.4',
      includeCompatibilityProjection: false,
    });
    const marketplaceSource = curatedMarketplaceSourceFixture();
    const runtimeLifecycle = {
      prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
    };
    const initialService = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle,
        createClient: () => initialFixture.client,
        marketplaceIndexService: exactMarketplaceIndexService(happyHomeDir, { fixture: initialFixture, source: marketplaceSource }),
      })),
    });
    await installReviewedCuratedCandidate({
      service: initialService,
      fixture: initialFixture,
      source: marketplaceSource,
    });

    const getBody = vi.fn(updateFixture.client.getBody);
    const updateClient: NpmRegistryArtifactClient = {
      ...updateFixture.client,
      getBody,
    };
    const prepareUpdate = createDaemonNpmPluginChangePreparer({
      happyHomeDir,
      runtimeLifecycle,
      createClient: () => updateClient,
    });
    const updateService = createDaemonPluginChangeService({
      prepare: async (request) => await prepareUpdate(request, {
        installedUpdate: {
          pluginId: 'acme.npm-candidate',
          updatePolicy: 'allowed',
        },
      }),
    });

    await expect(updateService.requestPluginChange({
      kind: 'installNpm',
      packageName: updateFixture.packageName,
      registryOrigin: 'https://registry.npmjs.org',
    })).resolves.toMatchObject({
      kind: 'failed',
      code: 'plugin_change_preparation_failed',
      message: expect.stringMatching(/compatibility projection/i),
    });
    expect(getBody).not.toHaveBeenCalled();
  });

  it('keeps the post-download review exception to an exact present-user selector', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-manual-selector-compatibility-home-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'never'),
      includeCompatibilityProjection: false,
    });
    const getBody = vi.fn(fixture.client.getBody);
    const prepare = createDaemonNpmPluginChangePreparer({
      happyHomeDir,
      runtimeLifecycle: {
        prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
      },
      createClient: () => ({ ...fixture.client, getBody }),
    });

    const exact = await prepare({
      kind: 'installNpm',
      packageName: fixture.packageName,
      selector: fixture.version,
      registryOrigin: 'https://registry.npmjs.org',
    });
    expect(exact.requiresReview).toBe(true);
    expect(getBody).toHaveBeenCalledOnce();
    await exact.cleanup();

    for (const selector of [undefined, 'latest', '^1.0.0'] as const) {
      getBody.mockClear();
      await expect(prepare({
        kind: 'installNpm',
        packageName: fixture.packageName,
        ...(selector === undefined ? {} : { selector }),
        registryOrigin: 'https://registry.npmjs.org',
      })).rejects.toThrow(/compatible generated compatibility projection/i);
      expect(getBody).not.toHaveBeenCalled();
    }
  });

  it('installs compatible staged facts despite differing metadata enrichment', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-projection-mismatch-home-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'never'),
      compatibilityProjection: createPluginCompatibilityProjectionV1({
        manifest: PluginManifestV2Schema.parse({
          schemaVersion: 2,
          id: 'acme.npm-candidate',
          version: '1.2.3',
          displayName: 'Mismatched metadata projection',
          engines: { happier: '^0.3.0' },
          runtime: { apiVersion: 1 },
          entrypoints: { daemon: './dist/daemon.mjs' },
          hostAccess: { required: [], optional: [] },
          contributes: {},
        }),
        uiArtifacts: { version: 2, entries: [] },
      }),
    });
    const prepare = createDaemonNpmPluginChangePreparer({
      happyHomeDir,
      runtimeLifecycle: {
        prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
      },
      createClient: () => fixture.client,
    });

    const prepared = await prepare({
      kind: 'installNpm',
      packageName: fixture.packageName,
      selector: fixture.version,
      registryOrigin: 'https://registry.npmjs.org',
    });
    expect(prepared.review).toMatchObject({ pluginId: 'acme.npm-candidate' });
    await expect(prepared.apply({ optionalSelections: [] })).resolves.toMatchObject({ kind: 'committed' });
    const installed = await createPluginRegistryStateStore({ happyHomeDir }).read();
    expect(installed.plugins['acme.npm-candidate']?.install.manifestVersion).toBe(fixture.version);
    await prepared.cleanup();
  });

  it('drops a removed optional selection while preserving still-valid selections during an automatic update', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-optional-contraction-home-'));
    roots.push(happyHomeDir);
    const retainedAccess = {
      id: 'session-read',
      capability: 'sessions',
      reason: 'Read the selected sessions',
      scope: { access: ['read'] },
    } as const;
    const removedAccess = {
      id: 'session-control',
      capability: 'sessions',
      reason: 'Control the selected sessions',
      scope: { access: ['control'] },
    } as const;
    const initialFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'initial'),
      version: '1.2.3',
      hostAccess: { required: [], optional: [retainedAccess, removedAccess] },
    });
    const updateFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'update'),
      version: '1.2.4',
      hostAccess: { required: [], optional: [retainedAccess] },
    });
    const marketplaceSource = curatedMarketplaceSourceFixture();
    let activeClient = initialFixture.client;
    let activeMarketplaceFixture = initialFixture;
    const marketplaceIndexService = exactMarketplaceIndexService(
      happyHomeDir,
      () => ({ fixture: activeMarketplaceFixture, source: marketplaceSource }),
    );
    const service = createNpmPluginChangeService({
      happyHomeDir,
      prepare: createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
        },
        createClient: () => activeClient,
        marketplaceIndexService,
      }),
    });
    await installReviewedCuratedCandidate({
      service,
      fixture: initialFixture,
      source: marketplaceSource,
      optionalSelections: [
        { accessId: retainedAccess.id, selected: true },
        { accessId: removedAccess.id, selected: true },
      ],
    });
    const before = (await createPluginRegistryStateStore({ happyHomeDir }).read())
      .plugins['acme.npm-candidate']!;

    activeClient = updateFixture.client;
    activeMarketplaceFixture = updateFixture;
    await expect(requestInstalledUpdate(service))
      .resolves.toMatchObject({ kind: 'committed', pluginId: 'acme.npm-candidate' });

    const afterSelections = (await createPluginRegistryStateStore({ happyHomeDir }).read())
      .plugins['acme.npm-candidate']?.install.optionalAccess;
    expect(afterSelections).toEqual([before.install.optionalAccess?.[0]]);
  });

  it('uses the persisted release record when an installed manifest file no longer matches it', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-prior-manifest-mismatch-home-'));
    roots.push(happyHomeDir);
    const initialFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'initial'),
      version: '1.2.3',
    });
    const updateFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'update'),
      version: '1.2.4',
    });
    const marketplaceSource = curatedMarketplaceSourceFixture();
    let activeClient = initialFixture.client;
    let activeMarketplaceFixture = initialFixture;
    const marketplaceIndexService = exactMarketplaceIndexService(
      happyHomeDir,
      () => ({ fixture: activeMarketplaceFixture, source: marketplaceSource }),
    );
    const service = createNpmPluginChangeService({
      happyHomeDir,
      prepare: createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
        },
        createClient: () => activeClient,
        marketplaceIndexService,
      }),
    });
    await installReviewedCuratedCandidate({ service, fixture: initialFixture, source: marketplaceSource });
    const installed = (await createPluginRegistryStateStore({ happyHomeDir }).read())
      .plugins['acme.npm-candidate']!;
    const priorManifest = JSON.parse(await readFile(installed.source.manifestPath, 'utf8')) as Record<string, unknown>;
    await writeFile(installed.source.manifestPath, JSON.stringify({ ...priorManifest, version: '1.2.2' }), 'utf8');

    activeClient = updateFixture.client;
    activeMarketplaceFixture = updateFixture;
    await expect(requestInstalledUpdate(service)).resolves.toMatchObject({
      kind: 'committed',
      pluginId: 'acme.npm-candidate',
    });
  });

  it('requires review when a same-channel update widens required access but not for unselected optional access', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-access-update-home-'));
    roots.push(happyHomeDir);
    const initialFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'initial'),
      version: '1.2.3',
      hostAccess: {
        required: [{
          id: 'sessions',
          capability: 'sessions',
          reason: 'Read sessions',
          scope: { access: ['read'] },
        }],
        optional: [{
          id: 'session-selection',
          capability: 'sessions',
          reason: 'Read the selected sessions',
          scope: { access: ['read'] },
        }],
      },
    });
    const widenedRequiredFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'required-update'),
      version: '1.2.4',
      hostAccess: {
        required: [{
          id: 'sessions',
          capability: 'sessions',
          reason: 'Read and write sessions',
          scope: { access: ['read', 'write'] },
        }],
        optional: [{
          id: 'session-selection',
          capability: 'sessions',
          reason: 'Read the selected sessions',
          scope: { access: ['read'] },
        }],
      },
    });
    const changedOptionalFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'changed-optional-update'),
      version: '1.2.5',
      hostAccess: {
        required: [{
          id: 'sessions',
          capability: 'sessions',
          reason: 'Read sessions',
          scope: { access: ['read'] },
        }],
        optional: [{
          id: 'session-selection',
          capability: 'sessions',
          reason: 'Read and write the selected sessions',
          scope: { access: ['read', 'write'] },
        }],
      },
    });
    const newOptionalFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'optional-update'),
      version: '1.2.6',
      hostAccess: {
        required: [{
          id: 'sessions',
          capability: 'sessions',
          reason: 'Read sessions',
          scope: { access: ['read'] },
        }],
        optional: [{
          id: 'session-selection',
          capability: 'sessions',
          reason: 'Read the selected sessions',
          scope: { access: ['read'] },
        }, {
          id: 'session-control',
          capability: 'sessions',
          reason: 'Control the selected sessions',
          scope: { access: ['control'] },
        }],
      },
    });
    const marketplaceSource = curatedMarketplaceSourceFixture();
    let activeClient = initialFixture.client;
    let activeMarketplaceFixture = initialFixture;
    const marketplaceIndexService = exactMarketplaceIndexService(
      happyHomeDir,
      () => ({ fixture: activeMarketplaceFixture, source: marketplaceSource }),
    );
    const service = createNpmPluginChangeService({
      happyHomeDir,
      prepare: createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
        },
        createClient: () => activeClient,
        marketplaceIndexService,
      }),
    });
    await installReviewedCuratedCandidate({ service, fixture: initialFixture, source: marketplaceSource });

    activeClient = widenedRequiredFixture.client;
    activeMarketplaceFixture = widenedRequiredFixture;
    const requiredResult = await requestInstalledUpdate(service);
    expect(requiredResult).toMatchObject({
      kind: 'reviewRequired',
      reason: 'authorityExpansion',
      currentVersion: '1.2.3',
      authorityExpansion: ['requiredHostAccess'],
    });
    if (requiredResult.kind !== 'reviewRequired') throw new Error('Expected widened required-access review');
    await service.decidePluginChange({ pendingChangeId: requiredResult.pendingChangeId, decision: 'cancel' });

    // The install selected no optional access, so these declarations grant
    // nothing: widening one and adding another discloses a request the user can
    // still refuse, not authority they now hold.
    activeClient = changedOptionalFixture.client;
    activeMarketplaceFixture = changedOptionalFixture;
    expect(await requestInstalledUpdate(service))
      .toMatchObject({ kind: 'committed', pluginId: 'acme.npm-candidate' });

    activeClient = newOptionalFixture.client;
    activeMarketplaceFixture = newOptionalFixture;
    expect(await requestInstalledUpdate(service))
      .toMatchObject({ kind: 'committed', pluginId: 'acme.npm-candidate' });
  });

  it('applies an authority-neutral explicit update without another review decision', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-manual-policy-update-home-'));
    roots.push(happyHomeDir);
    const initialFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'initial'),
      version: '1.2.3',
    });
    const updateFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'update'),
      version: '1.2.4',
    });
    const marketplaceSource = curatedMarketplaceSourceFixture();
    let activeClient = initialFixture.client;
    let activeMarketplaceFixture = initialFixture;
    const allowedPolicy = { updatePolicy: 'allowed' } as const;
    const service = createNpmPluginChangeService({
      happyHomeDir,
      prepare: createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
        },
        createClient: () => activeClient,
        marketplaceIndexService: exactMarketplaceIndexService(happyHomeDir, () => ({
          fixture: activeMarketplaceFixture,
          source: marketplaceSource,
          listingOverrides: allowedPolicy,
        })),
      }),
    });
    await installReviewedCuratedCandidate({
      service,
      fixture: initialFixture,
      source: marketplaceSource,
      listingOverrides: allowedPolicy,
    });
    expect((await createPluginRegistryStateStore({ happyHomeDir }).read())
      .plugins['acme.npm-candidate']?.install.updatePolicy).toBe('allowed');

    activeClient = updateFixture.client;
    activeMarketplaceFixture = updateFixture;
    const updateResult = await requestInstalledUpdate(service);

    expect(updateResult).toMatchObject({ kind: 'committed', pluginId: 'acme.npm-candidate' });
  });

  it('requires review for npm channel or publisher-package substitution', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-substitution-update-home-'));
    roots.push(happyHomeDir);
    const initialFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'initial'),
      version: '1.2.3',
    });
    const channelFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'channel-update'),
      version: '1.2.4',
      tarballUrl: 'https://other-registry.example.test/@acme/npm-candidate/-/candidate-1.2.4.tgz',
    });
    const publisherFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'publisher-update'),
      packageName: '@other-publisher/npm-candidate',
      version: '1.2.4',
    });
    const marketplaceSource = await publishMarketplaceUserBindingFixture({sourceUrl:'https://catalog.example/substitutions.json'});
    let activeClient = initialFixture.client;
    let activeMarketplaceFixture = initialFixture;
    let activeMarketplaceListingOverrides: Partial<ExpectedMarketplaceListingV1> | undefined;
    const marketplaceIndexService = exactMarketplaceIndexService(happyHomeDir, () => ({
      fixture: activeMarketplaceFixture,
      source: marketplaceSource,
      ...(activeMarketplaceListingOverrides ? { listingOverrides: activeMarketplaceListingOverrides } : {}),
    }));
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
        },
        createClient: () => activeClient,
        marketplaceIndexService,
      })),
    });
    await installReviewedCuratedCandidate({ service, fixture: initialFixture, source: marketplaceSource });

    // A listing moved to another, private registry is reachable only once this
    // Home binds a signed-in profile for that registry to the source.
    const otherRegistryProfiles = createNpmRegistryProfileService({
      happyHomeDir,
      probe: async () => ({ status: 'available' }),
    });
    const added = await otherRegistryProfiles.mutate({
      action: 'add', machineId: 'machine-1', expectedRevision: 0, mutationId: 'mutation-add-other-registry',
      profileId: 'registry_other',
      profile: {
        displayName: 'Other', origin: 'https://other-registry.example.test', scopes: ['@acme'],
        useAsDefault: false, allowPrivateNetwork: false,
      },
    });
    expect(added).toMatchObject({ status: 'success', snapshot: { profiles: [{ availability: 'available' }] } });
    const reboundSource = await publishMarketplaceUserBindingFixture({ sourceUrl: marketplaceSource.sourceUrl, registryProfileId: 'registry_other' });
    activeClient = channelFixture.client;
    activeMarketplaceFixture = channelFixture;
    activeMarketplaceListingOverrides = { registryOrigin: 'https://other-registry.example.test' };
    const channelResult = await requestCuratedUpdate({
      service,
      fixture: channelFixture,
      source: reboundSource,
      registryOrigin: 'https://other-registry.example.test',
      listingOverrides: { registryOrigin: 'https://other-registry.example.test' },
    });
    expect(channelResult).toMatchObject({ kind: 'reviewRequired' });
    if (channelResult.kind !== 'reviewRequired') throw new Error('Expected channel-substitution review');
    await service.decidePluginChange({ pendingChangeId: channelResult.pendingChangeId, decision: 'cancel' });
    await publishMarketplaceUserBindingFixture({sourceUrl:marketplaceSource.sourceUrl});

    activeClient = publisherFixture.client;
    activeMarketplaceFixture = publisherFixture;
    activeMarketplaceListingOverrides = { publisher: { id: 'other-publisher', displayName: 'Other Publisher' } };
    const publisherResult = await requestCuratedUpdate({
      service,
      fixture: publisherFixture,
      source: marketplaceSource,
      listingOverrides: { publisher: { id: 'other-publisher', displayName: 'Other Publisher' } },
    });
    expect(publisherResult).toMatchObject({ kind: 'reviewRequired' });
    if (publisherResult.kind !== 'reviewRequired') throw new Error('Expected publisher-package substitution review');
    await service.decidePluginChange({ pendingChangeId: publisherResult.pendingChangeId, decision: 'cancel' });
  });

  it('applies trusted automatic code updates adding executable realms or integrations without expanding grants', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-integration-update-home-'));
    roots.push(happyHomeDir);
    const initialFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'initial'),
      version: '1.2.3',
      entrypoints: {},
    });
    const realmFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'realm-update'),
      version: '1.2.4',
    });
    const integrationFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'integration-update'),
      version: '1.2.5',
      entrypoints: {},
      contributes: {
        browserTargets: [{
          id: 'docs',
          title: 'Docs',
          url: 'https://example.test/docs',
        }],
      },
    });
    const marketplaceSource = curatedMarketplaceSourceFixture();
    let activeClient = initialFixture.client;
    let activeMarketplaceFixture = initialFixture;
    const marketplaceIndexService = exactMarketplaceIndexService(
      happyHomeDir,
      () => ({ fixture: activeMarketplaceFixture, source: marketplaceSource }),
    );
    const service = createNpmPluginChangeService({
      happyHomeDir,
      prepare: createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
        },
        createClient: () => activeClient,
        marketplaceIndexService,
      }),
    });
    await installReviewedCuratedCandidate({ service, fixture: initialFixture, source: marketplaceSource });

    activeClient = realmFixture.client;
    activeMarketplaceFixture = realmFixture;
    const realmResult = await requestInstalledUpdate(service);
    expect(realmResult).toMatchObject({ kind: 'committed' });

    activeClient = integrationFixture.client;
    activeMarketplaceFixture = integrationFixture;
    const integrationResult = await requestInstalledUpdate(service);
    expect(integrationResult).toMatchObject({ kind: 'committed' });
  });

  it('keeps the prior generation active when an automatic update fails runtime preparation', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-failed-automatic-update-home-'));
    roots.push(happyHomeDir);
    const initialFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'initial'),
      version: '1.2.3',
    });
    const updateFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'update'),
      version: '1.2.4',
    });
    const marketplaceSource = curatedMarketplaceSourceFixture();
    let activeClient = initialFixture.client;
    let activeMarketplaceFixture = initialFixture;
    const marketplaceIndexService = exactMarketplaceIndexService(
      happyHomeDir,
      () => ({ fixture: activeMarketplaceFixture, source: marketplaceSource }),
    );
    let failRuntimePreparation = false;
    const service = createNpmPluginChangeService({
      happyHomeDir,
      prepare: createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => {
            if (failRuntimePreparation) throw new Error('candidate activation failed');
            return { abort: async () => undefined, adopt: async () => undefined };
          },
        },
        createClient: () => activeClient,
        marketplaceIndexService,
      }),
    });
    await installReviewedCuratedCandidate({ service, fixture: initialFixture, source: marketplaceSource });
    const before = await createPluginRegistryStateStore({ happyHomeDir }).read();

    activeClient = updateFixture.client;
    activeMarketplaceFixture = updateFixture;
    failRuntimePreparation = true;
    await expect(requestInstalledUpdate(service)).resolves.toMatchObject({ kind: 'failed' });

    expect(await createPluginRegistryStateStore({ happyHomeDir }).read()).toEqual(before);
    expect(await candidateRoots(happyHomeDir)).toEqual([]);
  });

  it('returns busy for a concurrent duplicate automatic update and applies the candidate once', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-concurrent-update-home-'));
    roots.push(happyHomeDir);
    const initialFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'initial'),
      version: '1.2.3',
    });
    const updateFixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'update'),
      version: '1.2.4',
    });
    const marketplaceSource = curatedMarketplaceSourceFixture();
    let activeClient = initialFixture.client;
    let activeMarketplaceFixture = initialFixture;
    const marketplaceIndexService = exactMarketplaceIndexService(
      happyHomeDir,
      () => ({ fixture: activeMarketplaceFixture, source: marketplaceSource }),
    );
    let blockRuntimePreparation = false;
    let releaseRuntimePreparation!: () => void;
    let reportRuntimePreparationStarted!: () => void;
    const runtimePreparationRelease = new Promise<void>((resolve) => {
      releaseRuntimePreparation = resolve;
    });
    const runtimePreparationStarted = new Promise<void>((resolve) => {
      reportRuntimePreparationStarted = resolve;
    });
    const adopt = vi.fn(async () => undefined);
    const service = createNpmPluginChangeService({
      happyHomeDir,
      prepare: createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => {
            if (blockRuntimePreparation) {
              reportRuntimePreparationStarted();
              await runtimePreparationRelease;
            }
            return { abort: async () => undefined, adopt };
          },
        },
        createClient: () => activeClient,
        marketplaceIndexService,
      }),
    });
    await installReviewedCuratedCandidate({ service, fixture: initialFixture, source: marketplaceSource });

    activeClient = updateFixture.client;
    activeMarketplaceFixture = updateFixture;
    blockRuntimePreparation = true;
    const first = requestInstalledUpdate(service);
    await runtimePreparationStarted;
    const duplicate = await requestInstalledUpdate(service);
    expect(duplicate).toEqual({ kind: 'busy', pluginId: 'acme.npm-candidate' });
    releaseRuntimePreparation();
    await expect(first).resolves.toMatchObject({ kind: 'committed', pluginId: 'acme.npm-candidate' });

    expect(adopt).toHaveBeenCalledTimes(2);
    expect((await createPluginRegistryStateStore({ happyHomeDir }).read())
      .plugins['acme.npm-candidate']?.source.resolvedVersion).toBe('1.2.4');
    expect(await candidateRoots(happyHomeDir)).toEqual([]);
  });

  it('commits the approved exact candidate when editorial listing facts change during review', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'never') });
    const marketplaceSource = curatedMarketplaceSourceFixture();
    const prepareRuntime = vi.fn(async () => ({ abort: async () => undefined, adopt: async () => undefined }));
    let reviewedAt = '2026-07-21T00:00:00.000Z';
    const marketplaceIndexService = exactMarketplaceIndexService(happyHomeDir, () => ({
      fixture,
      source: marketplaceSource,
      review: { status: 'approved', reviewedAt },
    }));
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: { prepare: prepareRuntime },
        createClient: () => fixture.client,
        marketplaceIndexService,
      })),
    });

    const result = await service.requestPluginChange({
      kind: 'installNpm',
      packageName: fixture.packageName,
      selector: fixture.version,
      registryOrigin: 'https://registry.npmjs.org',
      expectedMarketplaceListing: {
        source: { id: marketplaceSource.id, kind: 'curated', sourceUrl: marketplaceSource.sourceUrl },
        pluginId: 'acme.npm-candidate',
        publisher: { id: 'acme', displayName: 'Acme' },
        packageName: fixture.packageName,
        registryOrigin: 'https://registry.npmjs.org',
        version: fixture.version,
        integrity: fixture.integrity,
        manifestDigest: fixture.manifestDigest,
        review: { status: 'approved', reviewedAt },
        updatePolicy: 'allowed',
      },
    });
    if (result.kind !== 'reviewRequired') throw new Error('Expected curated npm Install and trust review');

    // A catalog correction after the person reviewed the pinned bytes.
    reviewedAt = '2026-07-22T00:00:00.000Z';
    await expect(service.decidePluginChange({
      pendingChangeId: result.pendingChangeId,
      decision: 'installAndTrust',
    })).resolves.toMatchObject({ kind: 'committed', pluginId: 'acme.npm-candidate' });
    expect(prepareRuntime).toHaveBeenCalledOnce();
  });

  it('refuses an expected listing its source does not list before any registry access or review', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'never') });
    const marketplaceSource = curatedMarketplaceSourceFixture();
    const prepareRuntime = vi.fn(async () => ({ abort: async () => undefined, adopt: async () => undefined }));
    // The request names facts the source does not list (an agent or stale
    // caller), so daemon admission refuses before acquisition and review.
    const marketplaceIndexService = exactMarketplaceIndexService(happyHomeDir, {
      fixture,
      source: marketplaceSource,
      review: { status: 'approved', reviewedAt: '2026-07-22T00:00:00.000Z' },
    });
    const createClient = vi.fn(() => fixture.client);
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: { prepare: prepareRuntime },
        createClient,
        marketplaceIndexService,
      })),
    });

    await expect(service.requestPluginChange({
      kind: 'installNpm',
      packageName: fixture.packageName,
      selector: fixture.version,
      registryOrigin: 'https://registry.npmjs.org',
      expectedMarketplaceListing: {
        source: { id: marketplaceSource.id, kind: 'curated', sourceUrl: marketplaceSource.sourceUrl },
        pluginId: 'acme.npm-candidate',
        publisher: { id: 'acme', displayName: 'Acme' },
        packageName: fixture.packageName,
        registryOrigin: 'https://registry.npmjs.org',
        version: fixture.version,
        integrity: fixture.integrity,
        manifestDigest: fixture.manifestDigest,
        review: { status: 'approved', reviewedAt: '2026-07-21T00:00:00.000Z' },
        updatePolicy: 'allowed',
      },
    })).resolves.toMatchObject({
      kind: 'failed', code: 'source_changed',
      message: 'The catalog now lists this plugin differently than when it was reviewed.',
    });

    expect(createClient).not.toHaveBeenCalled();
    expect(prepareRuntime).not.toHaveBeenCalled();
    expect(await candidateRoots(happyHomeDir)).toEqual([]);
  });

  it('rejects a nonexistent public curated source before registry access', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'never') });
    const createClient = vi.fn(() => fixture.client);
    const prepareRuntime = vi.fn(async () => ({ abort: async () => undefined, adopt: async () => undefined }));
    const prepare = createDaemonNpmPluginChangePreparer({
      happyHomeDir,
      runtimeLifecycle: { prepare: prepareRuntime },
      createClient,
    });

    await expect(prepare({
      kind: 'installNpm',
      packageName: fixture.packageName,
      selector: fixture.version,
      registryOrigin: 'https://registry.npmjs.org',
      expectedMarketplaceListing: {
        source: {
          id: 'marketplace:missing-curated-source',
          kind: 'curated',
          sourceUrl: 'https://marketplace.example.test/missing-catalog.json',
        },
        pluginId: 'acme.npm-candidate',
        publisher: { id: 'acme', displayName: 'Acme' },
        packageName: fixture.packageName,
        registryOrigin: 'https://registry.npmjs.org',
        version: fixture.version,
        integrity: fixture.integrity,
        manifestDigest: fixture.manifestDigest,
        review: { status: 'approved', reviewedAt: '2026-07-21T00:00:00.000Z' },
        updatePolicy: 'allowed',
      },
    })).rejects.toMatchObject({ code: 'install_unavailable' });

    expect(createClient).not.toHaveBeenCalled();
    expect(prepareRuntime).not.toHaveBeenCalled();
    expect(await candidateRoots(happyHomeDir)).toEqual([]);
  });

  it.each([true, false])('checks and updates a scoped install with profile present at installation: %s', async (profilePresentAtInstall) => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-default-npm-update-'));
    roots.push(happyHomeDir);
    const pluginId = 'acme.npm-candidate';
    const registryOrigin = 'https://registry.npmjs.org';
    const initial = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'initial'), version: '1.2.3' });
    const updated = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'updated'), version: '1.2.4' });
    let candidate = initial;
    const profiles = createNpmRegistryProfileService({ happyHomeDir, probe: async () => ({ status: 'available' }) });
    const profileId = 'registry_default';
    const addProfile = async () => await expect(profiles.mutate({
      action: 'add', machineId: 'machine-1', expectedRevision: 0, mutationId: 'add-default', profileId,
      profile: { displayName: 'Default', origin: registryOrigin, scopes: [], useAsDefault: true, allowPrivateNetwork: false },
    })).resolves.toMatchObject({ status: 'success' });
    if (profilePresentAtInstall) await addProfile();
    const createClient = vi.fn(() => candidate.client);
    const service = createNpmPluginChangeService({
      happyHomeDir,
      prepare: createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: { prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }) },
        createClient,
      }),
    });
    try {
      const request = { kind: 'installNpm' as const, packageName: initial.packageName, selector: initial.version };
      const review = await service.requestPluginChange(request);
      if (review.kind !== 'reviewRequired') throw new Error(JSON.stringify(review));
      await expect(service.decidePluginChange({ pendingChangeId: review.pendingChangeId, decision: 'installAndTrust' }))
        .resolves.toMatchObject({ kind: 'committed', pluginId });
      const store = createPluginRegistryStateStore({ happyHomeDir });
      const installed = (await store.read()).plugins[pluginId]!;
      expect(installed.install.trust?.distribution).toMatchObject({ registryOrigin });
      const installedDistribution = installed.install.trust?.distribution;
      expect(installedDistribution?.kind === 'npm' && installedDistribution.registryProfileId)
        .toBe(profilePresentAtInstall ? profileId : undefined);
      if (!profilePresentAtInstall) {
        await addProfile();
        await expect(profiles.mutate({
          action: 'login', machineId: 'machine-1', expectedRevision: 1, mutationId: 'sign-in-same-origin', profileId,
          credential: { kind: 'bearer_token', secret: 'example-registry-credential' },
        })).resolves.toMatchObject({ status: 'success' });
      }
      candidate = updated;

      createClient.mockClear();
      await expect(service.requestPluginChange({ ...request, registryProfileId: profileId }))
        .resolves.toMatchObject({ kind: 'failed' });
      expect(createClient).not.toHaveBeenCalled();
      const checked = await readInstalledPluginUpdateCandidate({ happyHomeDir, pluginId, installed, createNpmClient: createClient });
      expect(checked, JSON.stringify(checked)).toMatchObject({ state: 'resolved', candidateVersion: updated.version });
      expect(createClient).toHaveBeenLastCalledWith({ registryOrigin });
      await expect(service.requestPluginChange({ kind: 'update', pluginId }))
        .resolves.toMatchObject({ kind: 'committed', pluginId });
      expect(createClient).toHaveBeenLastCalledWith({ registryOrigin });
      expect((await store.read()).plugins[pluginId]?.install).toMatchObject({
        manifestVersion: updated.version,
        trust: { distribution: installedDistribution },
      });
    } finally { await service.shutdown(); }
  });

  it('admits the exact private profile once and observes logout on the next install', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-private-npm-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'never') });
    const profiles = createNpmRegistryProfileService({
      happyHomeDir,
      probe: async () => ({ status: 'available' }),
    });
    const added = await profiles.mutate({
      action: 'add', machineId: 'machine-1', expectedRevision: 0, mutationId: 'mutation-add-private',
      profileId: 'registry_private',
      profile: {
        displayName: 'Private', origin: 'https://registry.npmjs.org', scopes: ['@acme'],
        useAsDefault: false, allowPrivateNetwork: false,
      },
    });
    if (added.status !== 'success') throw new Error('Expected the private registry to be saved');
    const loggedIn = await profiles.mutate({
      action: 'login', machineId: 'machine-1', expectedRevision: added.snapshot.revision, mutationId: 'mutation-login-private',
      profileId: 'registry_private', credential: { kind: 'bearer_token', secret: 'boundary-secret' },
    });
    if (loggedIn.status !== 'success') throw new Error('Expected the private registry login to succeed');
    const marketplaceSource = await publishMarketplaceUserBindingFixture({
      sourceUrl: 'https://catalog.example/private.json',
      registryProfileId: 'registry_private',
    });
    const createClient = vi.fn((options: Readonly<{
      registryOrigin: string;
      authorizationHeader?: string;
      allowPrivateNetwork?: boolean;
    }>) => {
      expect(options).toMatchObject({ authorizationHeader: 'Bearer boundary-secret' });
      return fixture.client;
    });
    const prepare = createDaemonNpmPluginChangePreparer({
      happyHomeDir,
      runtimeLifecycle: { prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }) },
      npmRegistryProfiles: profiles,
      createClient,
      marketplaceIndexService: exactMarketplaceIndexService(happyHomeDir, { fixture, source: marketplaceSource }),
    });
    const request = {
      kind: 'installNpm',
      packageName: fixture.packageName,
      selector: fixture.version,
      registryOrigin: 'https://registry.npmjs.org',
      registryProfileId: 'registry_private',
      expectedMarketplaceListing: {
        source: { id: marketplaceSource.id, kind: 'user', sourceUrl: marketplaceSource.sourceUrl },
        pluginId: 'acme.npm-candidate',
        publisher: { id: 'acme', displayName: 'Acme' },
        packageName: fixture.packageName,
        registryOrigin: 'https://registry.npmjs.org',
        registryProfileId: 'registry_private',
        version: fixture.version,
        integrity: fixture.integrity,
        manifestDigest: fixture.manifestDigest,
        review: {status:'unreviewed',reviewedAt:null},
        updatePolicy: 'allowed',
      },
    } as const;
    const resolvedExactListing = await exactMarketplaceIndexService(happyHomeDir, { fixture, source: marketplaceSource })
      .queryExactListing({ sourceId: marketplaceSource.id, pluginId: 'acme.npm-candidate' });
    expect(resolvedExactListing.ok).toBe(true);
    expect(marketplaceListingMatchesExpected(
      request.expectedMarketplaceListing,
      (resolvedExactListing.ok ? resolvedExactListing.result.items[0] : undefined)!,
    )).toBe(true);

    const prepared = await prepare(request);
    if (!prepared.review) throw new Error('Expected private npm installation review');
    expect(prepared.review.updateChannel).toEqual({
      kind: 'npm',
      packageName: fixture.packageName,
      registryOrigin: 'https://registry.npmjs.org',
      registryProfileId: 'registry_private',
      marketplaceSource: {
        id: marketplaceSource.id,
        kind: 'user',
        sourceUrl: marketplaceSource.sourceUrl,
      },
    });
    // The finite candidate already holds verified bytes. Changing credentials
    // affects the next acquisition, not this reviewed installation.
    await expect(profiles.mutate({
      action: 'logout', machineId: 'machine-1', expectedRevision: loggedIn.snapshot.revision, mutationId: 'mutation-logout-private',
      profileId: 'registry_private',
    })).resolves.toMatchObject({ status: 'success' });
    await expect(prepared.apply({
      optionalSelections: [],
    })).resolves.toMatchObject({ kind: 'committed' });
    const installedBeforeLogout = await createPluginRegistryStateStore({ happyHomeDir }).read();
    expect(createClient).toHaveBeenCalledOnce();
    expect(installedBeforeLogout.plugins['acme.npm-candidate']?.install.trust?.distribution).toEqual({
      kind: 'npm',
      registryOrigin: 'https://registry.npmjs.org',
      registryProfileId: 'registry_private',
      packageName: fixture.packageName,
    });
    expect(JSON.stringify(installedBeforeLogout.plugins['acme.npm-candidate'])).not.toContain('boundary-secret');

    await publishMarketplaceUserBindingFixture({ sourceUrl: marketplaceSource.sourceUrl, registryProfileId: 'registry_other' });
    await expect(prepare(request)).rejects.toMatchObject({ code: 'source_changed' });
    await publishMarketplaceUserBindingFixture({ sourceUrl: marketplaceSource.sourceUrl, registryProfileId: 'registry_private' });

    // A signed-out bound profile is a registry selection the user still owes,
    // named exactly, and nothing reaches the registry.
    await expect(prepare(request)).rejects.toMatchObject({
      requirement: {
        registryOrigin: 'https://registry.npmjs.org',
        packageName: fixture.packageName,
        registryProfileId: 'registry_private',
      },
    });
    expect(createClient).toHaveBeenCalledOnce();
    await expect(createPluginRegistryStateStore({ happyHomeDir }).read()).resolves.toEqual(installedBeforeLogout);
  });

  it('names the private registry a marketplace source still needs a profile for, before contacting it', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-unbound-private-npm-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'never') });
    const createClient = vi.fn(() => fixture.client);
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: { prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }) },
        createClient,
      })),
    });
    const userSource = await publishMarketplaceUserBindingFixture({ sourceUrl: 'https://catalog.acme.example.test/index.json' });
    // The single admission now reads the public catalog before deciding which
    // private artifact registry profile is missing. Only that catalog HTTP is available.
    exactMarketplaceIndexService(happyHomeDir, { fixture, source: userSource,
      listingOverrides: { registryOrigin: 'https://npm.acme.example.test' } });
    const request = {
      kind: 'installNpm',
      packageName: fixture.packageName,
      selector: fixture.version,
      registryOrigin: 'https://npm.acme.example.test',
      expectedMarketplaceListing: {
        source: { id: userSource.id, kind: 'user', sourceUrl: userSource.sourceUrl },
        pluginId: 'acme.npm-candidate',
        publisher: { id: 'acme', displayName: 'Acme' },
        packageName: fixture.packageName,
        registryOrigin: 'https://npm.acme.example.test',
        version: fixture.version,
        integrity: fixture.integrity,
        manifestDigest: fixture.manifestDigest,
        review: { status: 'unreviewed', reviewedAt: null },
        updatePolicy: 'allowed',
      },
    } as const;

    await expect(service.requestPluginChange(request)).resolves.toEqual({
      kind: 'registryProfileRequired',
      registryOrigin: 'https://npm.acme.example.test',
      packageName: fixture.packageName,
      registryProfileId: null,
    });

    // An existing profile for that registry on this Home is named as the one
    // to select; it is still not used until the source is bound to it.
    await createNpmRegistryProfileService({ happyHomeDir }).mutate({
      action: 'add', machineId: 'machine-1', expectedRevision: 0, mutationId: 'mutation-add-unbound-private',
      profileId: 'registry_acme',
      profile: {
        displayName: 'Acme', origin: 'https://npm.acme.example.test', scopes: ['@acme'],
        useAsDefault: false, allowPrivateNetwork: false,
      },
    });
    await expect(service.requestPluginChange(request)).resolves.toEqual({
      kind: 'registryProfileRequired',
      registryOrigin: 'https://npm.acme.example.test',
      packageName: fixture.packageName,
      registryProfileId: 'registry_acme',
    });
    expect(createClient).not.toHaveBeenCalled();
    expect(await candidateRoots(happyHomeDir)).toEqual([]);
  });

  it('asks for a registry profile when a registry refuses an anonymous direct npm request', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-anonymous-refused-npm-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'never') });
    const refusing: NpmRegistryArtifactClient = {
      ...fixture.client,
      getJson: async () => { throw new NpmRegistryHttpError(401); },
      getBody: async () => { throw new NpmRegistryHttpError(401); },
    };
    const createClient = vi.fn((options: Readonly<{ authorizationHeader?: string }>) => {
      expect(options.authorizationHeader).toBeUndefined();
      return refusing;
    });
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: { prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }) },
        createClient,
      })),
    });

    await expect(service.requestPluginChange({
      kind: 'installNpm',
      packageName: fixture.packageName,
      selector: fixture.version,
      registryOrigin: 'https://npm.acme.example.test',
    })).resolves.toEqual({
      kind: 'registryProfileRequired',
      registryOrigin: 'https://npm.acme.example.test',
      packageName: fixture.packageName,
      registryProfileId: null,
    });
    expect(createClient).toHaveBeenCalledOnce();
    expect(await candidateRoots(happyHomeDir)).toEqual([]);
  });

  it('keeps the admitted profile through apply and resolves a rebound mapping on the next install', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-inferred-private-npm-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'never') });
    const getBody = vi.fn(fixture.client.getBody);
    const profiles = createNpmRegistryProfileService({
      happyHomeDir,
      probe: async () => ({ status: 'available' }),
    });
    const added = await profiles.mutate({
      action: 'add',
      machineId: 'machine-1',
      expectedRevision: 0,
      mutationId: 'mutation-add-inferred-private-a',
      profileId: 'registry_private_a',
      profile: {
        displayName: 'Private A',
        origin: 'https://registry.npmjs.org',
        scopes: ['@acme'],
        useAsDefault: false,
        allowPrivateNetwork: false,
      },
    });
    if (added.status !== 'success') throw new Error('Expected the first registry to be saved');
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
        },
        npmRegistryProfiles: profiles,
        createClient: () => ({ ...fixture.client, getBody }),
      })),
    });

    const requested = await service.requestPluginChange({
      kind: 'installNpm',
      packageName: fixture.packageName,
      selector: fixture.version,
    });
    expect(requested).toMatchObject({
      kind: 'reviewRequired', reviewKind: 'installation', reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
      review: {
        updateChannel: {
          kind: 'npm',
          registryProfileId: 'registry_private_a',
        },
      },
    });
    if (requested.kind !== 'reviewRequired') throw new Error('Expected inferred-profile installation review');

    const removed = await profiles.mutate({
      action: 'remove',
      machineId: 'machine-1',
      expectedRevision: added.snapshot.revision,
      mutationId: 'mutation-remove-inferred-private-a',
      profileId: 'registry_private_a',
    });
    if (removed.status !== 'success') throw new Error('Expected the first registry to be removed');
    await expect(profiles.mutate({
      action: 'add',
      machineId: 'machine-1',
      expectedRevision: removed.snapshot.revision,
      mutationId: 'mutation-add-inferred-private-b',
      profileId: 'registry_private_b',
      profile: {
        displayName: 'Private B',
        origin: 'https://registry.npmjs.org',
        scopes: ['@acme'],
        useAsDefault: false,
        allowPrivateNetwork: false,
      },
    })).resolves.toMatchObject({ status: 'success' });

    await expect(service.decidePluginChange({
      pendingChangeId: requested.pendingChangeId,
      decision: 'installAndTrust',
    })).resolves.toMatchObject({
      kind: 'committed',
      pluginId: 'acme.npm-candidate',
    });
    expect(getBody).toHaveBeenCalledOnce();
    expect(
      (await createPluginRegistryStateStore({ happyHomeDir }).read())
        .plugins['acme.npm-candidate']?.install.trust?.distribution,
    ).toMatchObject({ registryProfileId: 'registry_private_a' });
    const next = await service.requestPluginChange({
      kind: 'installNpm', packageName: fixture.packageName, selector: fixture.version,
    });
    expect(next).toMatchObject({ kind: 'reviewRequired', review: {
      updateChannel: { registryProfileId: 'registry_private_b' },
    } });
    expect(getBody).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['package name', { packageName: '@acme/not-the-listing' }],
    ['version', { version: '1.2.4' }],
    ['integrity', { integrity: `sha512-${Buffer.alloc(64, 2).toString('base64')}` }],
    ['manifest digest', { manifestDigest: `sha256:${'b'.repeat(64)}` }],
    ['plugin id', { pluginId: 'acme.not-the-listing' }],
  ] as const)('rejects a curated marketplace candidate with mismatched %s before runtime preparation', async (_label, override) => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'never') });
    const marketplaceSource = curatedMarketplaceSourceFixture();
    const prepareRuntime = vi.fn(async () => ({ abort: async () => undefined, adopt: async () => undefined }));
    // The source itself lists these facts, so only the staged bytes disagree.
    const listed = override as Partial<ExpectedMarketplaceListingV1>;
    const prepare = createDaemonNpmPluginChangePreparer({
      happyHomeDir,
      runtimeLifecycle: { prepare: prepareRuntime },
      createClient: () => fixture.client,
      marketplaceIndexService: exactMarketplaceIndexService(happyHomeDir, {
        fixture: {
          ...fixture,
          ...(listed.integrity ? { integrity: listed.integrity } : {}),
          ...(listed.manifestDigest ? { manifestDigest: listed.manifestDigest } : {}),
        },
        source: marketplaceSource,
        ...(listed.pluginId ? { listingOverrides: { pluginId: listed.pluginId } } : {}),
      }),
    });

    await expect(prepare({
      kind: 'installNpm',
      packageName: fixture.packageName,
      selector: fixture.version,
      registryOrigin: 'https://registry.npmjs.org',
      expectedMarketplaceListing: {
        source: {
          id: marketplaceSource.id,
          kind: 'curated',
          sourceUrl: marketplaceSource.sourceUrl,
        },
        pluginId: 'acme.npm-candidate',
        publisher: { id: 'acme', displayName: 'Acme' },
        packageName: fixture.packageName,
        registryOrigin: 'https://registry.npmjs.org',
        version: fixture.version,
        integrity: fixture.integrity,
        manifestDigest: fixture.manifestDigest,
        review: { status: 'approved', reviewedAt: '2026-07-21T00:00:00.000Z' },
        updatePolicy: 'allowed',
        ...override,
      },
    })).rejects.toThrow(/marketplace listing/i);

    expect(prepareRuntime).not.toHaveBeenCalled();
    expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins['acme.npm-candidate']).toBeUndefined();
    expect(await candidateRoots(happyHomeDir)).toEqual([]);
  });

  it('reviews an exact npm candidate before committing it through the supplied daemon runtime lifecycle', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-change-home-'));
    roots.push(happyHomeDir);
    const markerPath = join(happyHomeDir, 'lifecycle-script-ran');
    const fixture = await createNpmPackageFixture({ markerPath });
    let preparedCandidate: PluginRegistryRuntimeCandidate | undefined;
    const adopt = vi.fn(async () => (
      preparedCandidate ? reportAdoptedGenerations(preparedCandidate) : undefined
    ));
    const prepareRuntime = vi.fn(async (candidate: PluginRegistryRuntimeCandidate) => {
      preparedCandidate = candidate;
      return { abort: async () => undefined, adopt };
    });
    const createClient = vi.fn(() => fixture.client);
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: { prepare: prepareRuntime },
        createClient,
      })),
      createPendingChangeId: () => 'pending-npm-candidate',
    });

    const begun = await service.requestPluginChange({
      kind: 'installNpm',
      packageName: fixture.packageName,
      registryOrigin: 'https://registry.npmjs.org',
    });

    expect(begun).toEqual(expect.objectContaining({
      kind: 'reviewRequired', reviewKind: 'installation', reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
      review: expect.objectContaining({
        pluginId: 'acme.npm-candidate',
        version: fixture.version,
        source: expect.objectContaining({ kind: 'npm', integrity: fixture.integrity }),
        executableRealms: ['daemon'],
      }),
    }));
    expect(prepareRuntime).not.toHaveBeenCalled();
    await expect(readFile(markerPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(`${markerPath}.lifecycle`)).rejects.toMatchObject({ code: 'ENOENT' });
    if (begun.kind !== 'reviewRequired') throw new Error('Expected npm installation review');

    const committed = await service.decidePluginChange({
      pendingChangeId: begun.pendingChangeId,
      decision: 'installAndTrust',
    });
    expect(committed).toEqual(expect.objectContaining({
      kind: 'committed',
      pluginId: 'acme.npm-candidate',
      desiredGeneration: expect.any(String),
      appliedGeneration: expect.any(String),
    }));
    if (committed.kind !== 'committed') throw new Error('Expected npm candidate commit');
    expect(committed.appliedGeneration).toBe(committed.desiredGeneration);

    expect(createClient).toHaveBeenCalledWith(expect.objectContaining({
      registryOrigin: 'https://registry.npmjs.org',
    }));
    expect(prepareRuntime).toHaveBeenCalledTimes(1);
    expect(adopt).toHaveBeenCalledTimes(1);
    await expect(readFile(markerPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(`${markerPath}.lifecycle`)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await candidateRoots(happyHomeDir)).toEqual([]);

    const installed = (await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins['acme.npm-candidate'];
    expect(installed).toMatchObject({
      source: {
        kind: 'package',
        locator: fixture.packageName,
        resolvedVersion: fixture.version,
      },
      install: {
        mode: 'managed_install',
        trust: {
          distribution: {
            kind: 'npm',
            registryOrigin: 'https://registry.npmjs.org',
            packageName: fixture.packageName,
          },
        },
      },
    });
    const installedPackage = JSON.parse(await readFile(join(installed!.install.installedPath!, 'package.json'), 'utf8')) as Record<string, unknown>;
    expect(installedPackage.dependencies).toEqual({ 'ordinary-runtime-dependency': '^1.0.0' });
    await expect(readFile(join(installed!.install.installedPath!, 'dist', 'runtimeDependency.mjs'), 'utf8'))
      .resolves.toContain('bundledDependency = true');
  });

  it('retains the verified Collection migration bundle in a portable npm release', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-collection-home-'));
    roots.push(happyHomeDir);
    const migration = createPortableCollectionMigrationPackage('acme.npm-candidate', '1.2.3');
    const fixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'lifecycle-script-ran'),
      contributes: migration.manifest.contributes,
      generatedUiArtifacts: migration.generated,
      extraEntries: migration.entries,
    });
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        createClient: () => fixture.client,
        runtimeLifecycle: { prepare: async () => ({ abort: async () => {}, adopt: async () => {} }) },
      })),
    });
    const begun = await service.requestPluginChange({
      kind: 'installNpm',
      packageName: fixture.packageName,
      registryOrigin: 'https://registry.npmjs.org',
    });
    expect(begun.kind).toBe('reviewRequired');
    if (begun.kind !== 'reviewRequired') throw new Error(`Expected npm review, got ${JSON.stringify(begun)}`);
    await expect(service.decidePluginChange({
      pendingChangeId: begun.pendingChangeId,
      decision: 'installAndTrust',
    })).resolves.toMatchObject({ kind: 'committed' });

    const inventory = await createPluginRegistryStateStore({ happyHomeDir }).readAvailabilityInventory();
    expect(inventory.releasePublications).toMatchObject([{ facts: {
      ref: { pluginId: migration.manifest.id, version: fixture.version },
      uiSlots: ['android', 'ios', 'web'].map(platform => ({
        contributionId: migration.collectionId,
        artifactId: migration.graph.artifactId,
        artifactDigest: migration.graph.digest,
        artifactGraph: migration.graph,
        platform,
      })),
    } }]);
  });

  it('reports outcomeUnknown when an npm generation may be durable but adoption cannot be confirmed', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'never') });
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => ({
            abort: async () => undefined,
            adopt: async () => {
              throw new Error('serving swap failed');
            },
          }),
        },
        createClient: () => fixture.client,
      })),
      createPendingChangeId: () => 'pending-npm-adoption',
    });
    const begun = await service.requestPluginChange({
      kind: 'installNpm',
      packageName: fixture.packageName,
      registryOrigin: 'https://registry.npmjs.org',
    });
    if (begun.kind !== 'reviewRequired') throw new Error('Expected npm installation review');

    await expect(service.decidePluginChange({
      pendingChangeId: begun.pendingChangeId,
      decision: 'installAndTrust',
    })).resolves.toMatchObject({
      kind: 'outcomeUnknown',
      pluginId: 'acme.npm-candidate',
      expectedCandidate: expect.any(String),
    });
  });

  it('installs the daemon-custodied reviewed npm candidate when staging bytes change after review', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'never') });
    const prepareRuntime = vi.fn(async () => ({ abort: async () => undefined, adopt: async () => undefined }));
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: { prepare: prepareRuntime },
        createClient: () => fixture.client,
      })),
      createPendingChangeId: () => 'pending-tamper',
    });
    const begun = await service.requestPluginChange({
      kind: 'installNpm',
      packageName: fixture.packageName,
      registryOrigin: 'https://registry.npmjs.org',
    });
    if (begun.kind !== 'reviewRequired') throw new Error('Expected npm installation review');
    const rootsBeforeDecision = await candidateRoots(happyHomeDir);
    expect(rootsBeforeDecision).toHaveLength(1);
    await writeFile(await findFile(rootsBeforeDecision[0]!, 'payload.txt'), 'substituted bytes');

    await expect(service.decidePluginChange({
      pendingChangeId: begun.pendingChangeId,
      decision: 'installAndTrust',
    })).resolves.toMatchObject({ kind: 'committed', pluginId: 'acme.npm-candidate' });

    expect(prepareRuntime).toHaveBeenCalledOnce();
    const installed = (await createPluginRegistryStateStore({ happyHomeDir }).read())
      .plugins['acme.npm-candidate'];
    expect(installed).toBeDefined();
    await expect(readFile(join(installed!.source.resolvedPath, 'payload.txt'), 'utf8'))
      .resolves.toBe('reviewed bytes 1.2.3');
    expect(await candidateRoots(happyHomeDir)).toEqual([]);
    expect(await preparedGenerationRoots(happyHomeDir)).toHaveLength(1);
  });

  it('rejects when the same installed plugin changes after npm review', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'never') });
    const runtimeLifecycle = {
      prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
    };
    const prepare = createDaemonNpmPluginChangePreparer({
      happyHomeDir,
      runtimeLifecycle,
      createClient: () => fixture.client,
    });
    const service = createDaemonPluginChangeService({ prepare: prepareInstallationOnly(prepare) });
    const initial = await service.requestPluginChange({
      kind: 'installNpm',
      packageName: fixture.packageName,
      registryOrigin: 'https://registry.npmjs.org',
    });
    if (initial.kind !== 'reviewRequired') throw new Error('Expected initial npm review');
    await service.decidePluginChange({
      pendingChangeId: initial.pendingChangeId,
      decision: 'installAndTrust',
    });

    const prepared = await prepare({
      kind: 'installNpm',
      packageName: fixture.packageName,
      registryOrigin: 'https://registry.npmjs.org',
    });
    const takeoverStore = createPluginRegistryStateStore({ happyHomeDir, runtimeLifecycle });
    await takeoverStore.update((state) => ({
      ...state,
      plugins: {
        ...state.plugins,
        'acme.npm-candidate': {
          ...state.plugins['acme.npm-candidate']!,
          state: { ...state.plugins['acme.npm-candidate']!.state, enabled: false },
        },
      },
    }));

    await expect(prepared.apply({
      optionalSelections: [],
    })).resolves.toEqual({ kind: 'conflict', pluginId: 'acme.npm-candidate' });
    await prepared.cleanup();
  });

  it('cleans daemon-owned temporary bytes when staging rejects the package contract', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({
      markerPath: join(happyHomeDir, 'never'),
      packageJsonName: '@acme/substituted-package',
    });
    const prepareRuntime = vi.fn(async () => ({ abort: async () => undefined, adopt: async () => undefined }));
    const prepare = createDaemonNpmPluginChangePreparer({
      happyHomeDir,
      runtimeLifecycle: { prepare: prepareRuntime },
      createClient: () => fixture.client,
    });

    await expect(prepare({
      kind: 'installNpm',
      packageName: fixture.packageName,
      registryOrigin: 'https://registry.npmjs.org',
    })).rejects.toThrow(/package_identity_mismatch/);

    expect(prepareRuntime).not.toHaveBeenCalled();
    expect(await candidateRoots(happyHomeDir)).toEqual([]);
    expect(await preparedGenerationRoots(happyHomeDir)).toEqual([]);
  });

  it('cleans a reviewed candidate once when the user cancels', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-npm-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createNpmPackageFixture({ markerPath: join(happyHomeDir, 'never') });
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonNpmPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: { prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }) },
        createClient: () => fixture.client,
      })),
      createPendingChangeId: () => 'pending-cancel',
    });
    const begun = await service.requestPluginChange({
      kind: 'installNpm',
      packageName: fixture.packageName,
      registryOrigin: 'https://registry.npmjs.org',
    });
    if (begun.kind !== 'reviewRequired') throw new Error('Expected npm installation review');
    expect(await candidateRoots(happyHomeDir)).toHaveLength(1);

    await expect(service.decidePluginChange({
      pendingChangeId: begun.pendingChangeId,
      decision: 'cancel',
    })).resolves.toEqual({ kind: 'cancelled' });

    expect(await candidateRoots(happyHomeDir)).toEqual([]);
    expect(await preparedGenerationRoots(happyHomeDir)).toEqual([]);
    await expect(service.decidePluginChange({
      pendingChangeId: begun.pendingChangeId,
      decision: 'cancel',
    })).resolves.toEqual({ kind: 'expired' });
  });
});
