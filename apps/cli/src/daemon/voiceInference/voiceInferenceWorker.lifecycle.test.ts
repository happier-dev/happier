import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DaemonVoiceInferenceModelStatusSchema, getModelPackCatalogEntry, listModelPackCatalogEntries, VoiceModelPackRuntimeV1Schema, type ModelPackManifest } from '@happier-dev/protocol';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { BUILTIN_MEMORY_EMBEDDING_PACKS } from '@happier-dev/protocol/modelPacks/embeddingPacks';
import { parseModelPackManifest } from '@happier-dev/protocol/modelPacks/manifest';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

// Count actual model-file streams, keeping every filesystem effect real.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, createReadStream: vi.fn(actual.createReadStream) };
});
// Count real manifest reads, one per installed-plugin catalog projection.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readFile: vi.fn(actual.readFile), stat: vi.fn(actual.stat) };
});

import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createInferenceInstallBookkeeping } from '@/daemon/inference/inferenceInstallBookkeeping';
import { materializeZipformerVoiceModelPackPluginFixture } from '@/plugins/testkit/voiceModelPackPackage';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginRegistryStateStore } from '@/plugins/store/registry/currentState';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolvePluginContributes } from '@/plugins/projection/registry/resolvePluginContributions';
import type { NodeModelPackDownloadTransport } from './nodeModelPackInstallerHost';
import { createNodeModelPackInstallerHost } from './nodeModelPackInstallerHost';
import {
  createDaemonPublicVoiceModelPackRuntime,
  resolveDefaultDaemonVoiceModelPackHostCapabilities,
} from './publicModelPacks/runtime';
import { installVoiceModelPackPluginArchiveFixture, VOICE_MODEL_PACK_TEST_RUNTIME_LIFECYCLE } from './publicModelPacks/pluginArchiveFixture';
import { hashVoiceModelPackManifest, installVoiceModelPack } from './voiceModelPackInstaller';
import * as lifecycleModule from './voiceInferenceWorker.lifecycle';
import { resolveVoiceInferencePaths } from './voiceInferencePaths';
import { startVoiceInferenceWorker } from './voiceInferenceWorker';
import { createVoiceInferenceWorkerExecution } from './voiceInferenceWorker.execution';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerMachineInferenceModelRpcHandlers } from '@/api/machine/rpcHandlers.inferenceModels';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

const ZIPFORMER_PACK_ID = 'sherpa-onnx-streaming-zipformer-en-20M-2023-02-17';
const KOKORO_PACK_ID = 'kokoro-82m-v1.0-onnx-q8-wasm';

function deferred<T>(): Readonly<{
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createKokoroCatalogManifest(): ModelPackManifest {
  const catalogEntry = getModelPackCatalogEntry(KOKORO_PACK_ID);
  if (!catalogEntry || catalogEntry.runtimeFamily !== 'sherpa_kokoro_offline') {
    throw new Error('expected canonical Kokoro catalog entry');
  }
  const artifacts = [
    ...Object.values(catalogEntry.runtimeArtifacts),
    ...(catalogEntry.supportArtifacts ?? []),
  ];
  return {
    packId: KOKORO_PACK_ID,
    kind: 'tts_sherpa',
    model: 'kokoro',
    version: 'kokoro-int8-multi-lang-v1_1',
    files: artifacts.map((artifact, index) => ({
      path: artifact.path === 'espeak-ng-data'
        ? 'espeak-ng-data/voices/!v/Alex'
        : artifact.path,
      url: artifact.path === 'espeak-ng-data'
        ? 'https://github.com/happier-dev/happier-assets/releases/download/model-packs/kokoro-82m-v1.0-onnx-q8-wasm__espeak-ng-data__voices__.v__Alex'
        : `https://github.com/happier-dev/happier-assets/releases/download/model-packs/kokoro-82m-v1.0-onnx-q8-wasm__${artifact.path.replaceAll('/', '__')}`,
      sha256: String((index % 9) + 1).repeat(64),
      sizeBytes: index + 1,
    })),
  };
}

function createZipformerCatalogManifest(): Readonly<{
  manifest: ModelPackManifest;
  requiredRuntimePath: string;
}> {
  const catalogEntry = getModelPackCatalogEntry(ZIPFORMER_PACK_ID);
  if (!catalogEntry || catalogEntry.runtimeFamily !== 'sherpa_zipformer_streaming') {
    throw new Error('expected canonical Zipformer catalog entry');
  }
  const runtimePaths = Object.values(catalogEntry.runtimeArtifacts).map((artifact) => artifact.path);
  const paths = [
    ...runtimePaths,
    ...(catalogEntry.supportArtifacts ?? []).map((artifact) => artifact.path),
  ];

  return {
    manifest: {
      packId: catalogEntry.packId,
      kind: catalogEntry.kind,
      model: catalogEntry.model,
      version: 'catalog-fixture',
      files: paths.map((path, index) => ({
        path,
        url: `https://example.invalid/${path}`,
        sha256: String(index + 1).repeat(64),
        sizeBytes: 4,
      })),
    },
    requiredRuntimePath: runtimePaths[0],
  };
}

describe('createVoiceInferenceWorkerLifecycle', () => {
  const envKeys = ['HAPPIER_HOME_DIR', 'HAPPIER_MODEL_PACK_MANIFESTS'] as const;
  let envScope = createEnvKeyScope(envKeys);
  const tempDirs: string[] = [];
  const disposeRuntimes: Array<() => Promise<void>> = [];
  const closeAssetServers: Array<() => Promise<void>> = [];
  const retainedRuntimeHomes = new Set<string>();

  async function createHomeDir(): Promise<string> {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-voice-inference-lifecycle-'));
    tempDirs.push(homeDir);
    return homeDir;
  }

  async function importLifecycleModuleForHome(homeDir: string) {
    process.env.HAPPIER_HOME_DIR = homeDir;
    reloadConfiguration();
    return lifecycleModule;
  }

  async function serveModelPackManifest(
    manifest: ModelPackManifest,
    onAssetRequest?: (request: IncomingMessage, response: ServerResponse) => void,
  ) {
    const assets = new Map<string, Uint8Array>();
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(request.url ?? '');
      if (request.url === '/manifest.json') {
        response.end(JSON.stringify(manifest));
      } else if (onAssetRequest) {
        onAssetRequest(request, response);
      } else {
        const bytes = assets.get(request.url ?? '');
        response.writeHead(bytes ? 200 : 404);
        response.end(bytes);
      }
    });
    closeAssetServers.push(async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('fixture_server_failed_to_bind');
    const origin = `http://127.0.0.1:${address.port}`;
    for (const file of manifest.files) {
      const bytes = new TextEncoder().encode(`fixture:${file.path}`);
      file.sha256 = createHash('sha256').update(bytes).digest('hex');
      file.sizeBytes = bytes.byteLength;
      const path = `/${file.path.split('/').map(encodeURIComponent).join('/')}`;
      file.url = `${origin}${path}`;
      assets.set(path, bytes);
    }
    process.env.HAPPIER_MODEL_PACK_MANIFESTS = JSON.stringify({ [manifest.packId]: `${origin}/manifest.json` });
    return { assets, requests };
  }

  function createAssetTransport(assets: ReadonlyMap<string, Uint8Array>): NodeModelPackDownloadTransport {
    // Download transport is a system boundary; verification, promotion and disk are real.
    const transport: NodeModelPackDownloadTransport = async ({ url }) => {
      const bytes = assets.get(url);
      if (!bytes) throw new Error(`fixture_asset_missing:${url}`);
      let delivered = false;
      return {
        status: 200,
        headers: { 'content-length': String(bytes.byteLength) },
        contentLength: bytes.byteLength,
        read: async () => {
          if (delivered) return null;
          delivered = true;
          return bytes;
        },
        cancel: () => undefined,
      };
    };
    return transport;
  }

  function createAssetInstallerHost(
    input: Parameters<typeof createNodeModelPackInstallerHost>[0],
    assets: ReadonlyMap<string, Uint8Array>,
  ) {
    return createNodeModelPackInstallerHost({
      ...input,
      transport: createAssetTransport(assets),
    });
  }

  async function createInstalledPublicPack(
    homeDir: string,
    localId: string,
    pluginId = 'acme.voice',
    vision = false,
    siblingId?: string,
  ) {
    // The real controller owns one file-lifetime publication; keep its source roots until shutdown.
    retainedRuntimeHomes.add(homeDir);
    const packageRoot = join(homeDir, 'archive-source', 'package');
    await materializeZipformerVoiceModelPackPluginFixture(packageRoot);
    const pluginJsonPath = join(packageRoot, '.happier-plugin', 'plugin.json');
    const plugin = PluginManifestV2Schema.parse(JSON.parse(await readFile(pluginJsonPath, 'utf8')));
    const contribution = plugin.contributes?.modelPacks?.[0];
    if (!contribution) throw new Error('expected model-pack fixture contribution');
    const { BIREFNET_LITE_MODEL_PACK_ID } = await import('@happier-dev/protocol/modelPacks/catalog');
    const catalogEntry = getModelPackCatalogEntry(vision ? BIREFNET_LITE_MODEL_PACK_ID : KOKORO_PACK_ID);
    if (!catalogEntry || (catalogEntry.runtimeFamily !== 'sherpa_kokoro_offline' && catalogEntry.runtimeFamily !== 'transformers_onnx')) {
      throw new Error('expected a catalog fixture');
    }
    const host = resolveDefaultDaemonVoiceModelPackHostCapabilities(process.platform, process.arch);
    if (!host) throw new Error('model-pack fixture requires a supported daemon host');
    plugin.id = pluginId;
    contribution.id = localId;
    contribution.task = vision ? 'background-removal' : 'text-to-speech';
    const manifest = vision && catalogEntry.runtimeFamily === 'transformers_onnx'
      ? { ...catalogEntry.manifest, files: catalogEntry.manifest.files.map(file => ({
        ...file, url: `https://github.com/acme/vision/releases/download/v1/${file.path.replaceAll('/', '-')}`,
      })) }
      : createKokoroCatalogManifest();
    const assets = new Map<string, Uint8Array>();
    for (const file of manifest.files) {
      const bytes = new TextEncoder().encode(`fixture:${file.path}`);
      file.sha256 = createHash('sha256').update(bytes).digest('hex');
      file.sizeBytes = bytes.byteLength;
      assets.set(file.url, bytes);
    }
    const runtime = VoiceModelPackRuntimeV1Schema.parse({
      ...contribution.manifest.runtime,
      family: catalogEntry.runtimeFamily,
      artifacts: catalogEntry.runtimeArtifacts,
      abiVersion: 1,
      platforms: [host.platform],
      architectures: [host.architecture],
    });
    contribution.manifest = {
      ...contribution.manifest,
      kind: manifest.kind,
      model: manifest.model,
      files: manifest.files,
      supportArtifacts: [...(catalogEntry.supportArtifacts ?? [])],
      runtime,
      ...(vision ? { license: { ...contribution.manifest.license, requiresAcceptance: true, text: 'Fixture terms' } } : {
        voices: [
          { id: 'calm', title: 'Calm', sid: 4 },
          { id: 'bright', title: 'Bright', subtitle: 'English', sid: 7 },
        ],
        defaultVoiceId: 'bright',
      }),
    };
    if (siblingId) plugin.contributes?.modelPacks?.push({ ...contribution, id: siblingId });
    const commitPluginArchive = async () => {
      await writeFile(pluginJsonPath, JSON.stringify(PluginManifestV2Schema.parse(plugin)), 'utf8');
      await installVoiceModelPackPluginArchiveFixture({
        happyHomeDir: homeDir,
        archiveSourceRoot: join(homeDir, 'archive-source'),
        packageRoot,
        archiveFileName: 'voice-model-pack.tgz',
        interactionId: 'lifecycle-model-pack-install',
      });
    };
    await commitPluginArchive();
    const reload = async () => {
      const contributes = createResolvedContributionRegistry(await resolvePluginContributes({ happyHomeDir: homeDir }));
      const admitted = await createAdmittedPluginRuntimeFixture({
        happyHomeDir: homeDir,
        controller: pluginReloadController,
        runtimeOptions: { pluginIds: [plugin.id], contributes },
      });
      await admitted.lease.release();
      disposeRuntimes.push(admitted.dispose);
    };
    await reload();
    const publicModelPacks = createDaemonPublicVoiceModelPackRuntime({
      accountId: 'account-lifecycle',
      machineId: 'machine-lifecycle',
      happyHomeDir: homeDir,
      paths: resolveVoiceInferencePaths(),
      host,
      createInstallerHost: (input) => createAssetInstallerHost(input, assets),
    });
    const key = `${plugin.id}/${localId}`;
    if (!vision) await publicModelPacks.install({ key, signal: new AbortController().signal });
    const siblingKey = siblingId ? `${plugin.id}/${siblingId}` : null;
    if (siblingKey) await publicModelPacks.install({ key: siblingKey, signal: new AbortController().signal });
    const updatePlugin = async (version: string) => {
      plugin.version = version;
      await commitPluginArchive();
      await reload();
    };
    return { publicModelPacks, key, reload, siblingKey, updatePlugin };
  }

  afterEach(async () => {
    try {
      await Promise.all(closeAssetServers.splice(0).map((close) => close()));
    } finally {
      envScope.restore();
      envScope = createEnvKeyScope(envKeys);
      await Promise.all(tempDirs.splice(0).filter((dir) => !retainedRuntimeHomes.has(dir))
        .map(async (dir) => await rm(dir, { recursive: true, force: true }).catch(() => undefined)));
    }
  });

  afterAll(async () => {
    try {
      for (const dispose of disposeRuntimes.splice(0).reverse()) await dispose();
    } finally {
      try {
        await pluginReloadController.shutdown();
      } finally {
        await Promise.all([...retainedRuntimeHomes].map((dir) => rm(dir, { recursive: true, force: true })));
        retainedRuntimeHomes.clear();
      }
    }
  });

  it('reports model use from overlapping leases and clears it after success or failure', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const lifecycle = createVoiceInferenceWorkerLifecycle();
    const first = deferred<void>();
    const second = deferred<void>();
    const firstStarted = deferred<void>();
    const secondStarted = deferred<void>();
    const read = async () => DaemonVoiceInferenceModelStatusSchema.parse(
      (await lifecycle.getModelsStatus([ZIPFORMER_PACK_ID]))[0],
    );
    const firstUse = lifecycle.runWithModelLease(ZIPFORMER_PACK_ID, async () => {
      firstStarted.resolve();
      await first.promise;
    });
    const secondUse = lifecycle.runWithModelLease(ZIPFORMER_PACK_ID, async () => {
      secondStarted.resolve();
      await second.promise;
      throw new Error('native_operation_failed');
    }).catch((error: unknown) => error);
    try {
      await Promise.all([firstStarted.promise, secondStarted.promise]);
      expect(await read()).toMatchObject({ inUse: true });
      first.resolve();
      await firstUse;
      expect(await read()).toMatchObject({ inUse: true });
      second.resolve();
      expect(await secondUse).toBeInstanceOf(Error);
      expect(await read()).toMatchObject({ inUse: false });
    } finally {
      first.resolve();
      second.resolve();
      await Promise.all([firstUse, secondUse]);
      await lifecycle.stop();
    }
  });

  it('releases the Vision model and retires its slot when the final admitted use settles', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { BIREFNET_LITE_MODEL_PACK_ID, BIREFNET_GENERAL_MODEL_PACK_ID } = await import('@happier-dev/protocol/modelPacks/catalog');
    const entry = getModelPackCatalogEntry(BIREFNET_LITE_MODEL_PACK_ID);
    if (entry?.runtimeFamily !== 'transformers_onnx') throw new Error('expected Vision catalog fixture');
    const general = getModelPackCatalogEntry(BIREFNET_GENERAL_MODEL_PACK_ID);
    if (general?.runtimeFamily !== 'transformers_onnx') throw new Error('expected General catalog fixture');
    for (const pack of [entry, general]) {
      const packDir = join(resolveVoiceInferencePaths().packsRootDir, pack.packId);
      await mkdir(packDir, { recursive: true });
      await writeFile(join(packDir, 'pack.json'), JSON.stringify(pack.manifest));
    }
    const nativeStarted = deferred<void>();
    const unblockNative = deferred<void>();
    const transitions: string[] = [];
    const lifecycle = createVoiceInferenceWorkerLifecycle({
      visionRuntime: {
        warmModel: async ({ packId }) => { transitions.push(`warm:${packId}`); },
        releaseModel: async () => { transitions.push('release'); },
        async runBackgroundRemoval({ packId }) {
          transitions.push(`run:${packId}`);
          nativeStarted.resolve();
          await unblockNative.promise;
        },
        async synthesizeTts() { throw new Error('unexpected speech request'); },
        async transcribeAudio() { throw new Error('unexpected speech request'); },
      },
      retireUnusedRuntime: async () => { transitions.push('exit'); },
    });
    disposeRuntimes.push(lifecycle.stop);
    const input = {
      packId: entry.packId,
      inputPath: join(homeDir, 'input.png'),
      outputPath: join(homeDir, 'output.png'),
      signal: new AbortController().signal,
    };
    const first = lifecycle.runBackgroundRemoval(input);
    await Promise.race([first, nativeStarted.promise]);
    const switchModel = lifecycle.runBackgroundRemoval({ ...input, packId: general.packId });
    const second = lifecycle.runBackgroundRemoval(input);
    unblockNative.resolve();
    await Promise.all([first, switchModel, second]);
    expect(transitions).toEqual([
      `warm:${entry.packId}`, `run:${entry.packId}`, `run:${entry.packId}`, 'release', 'exit',
      `warm:${general.packId}`, `run:${general.packId}`, 'release', 'exit',
    ]);
    const [status] = await lifecycle.getModelsStatus([entry.packId]);
    expect(status).toMatchObject({ task: 'background-removal', runtimeState: 'cold', inUse: false });
  });

  it('withdraws a Machine removal cancelled while a cutout holds the same installed pack', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { BIREFNET_LITE_MODEL_PACK_ID: packId } = await import('@happier-dev/protocol/modelPacks/catalog');
    const entry = getModelPackCatalogEntry(packId);
    if (entry?.runtimeFamily !== 'transformers_onnx') throw new Error('expected Vision catalog fixture');
    const packDir = join(resolveVoiceInferencePaths().packsRootDir, packId);
    await mkdir(packDir, { recursive: true });
    const packManifest = join(packDir, 'pack.json');
    await writeFile(packManifest, JSON.stringify(entry.manifest));

    const cutoutStarted = deferred<void>();
    const finishCutout = deferred<void>();
    const worker = createVoiceInferenceWorkerLifecycle({
      visionRuntime: {
        async warmModel() {},
        async runBackgroundRemoval() {
          cutoutStarted.resolve();
          await finishCutout.promise;
        },
        async synthesizeTts() { throw new Error('unexpected speech request'); },
        async transcribeAudio() { throw new Error('unexpected speech request'); },
      },
    });
    disposeRuntimes.push(worker.stop);
    const manager = new RpcHandlerManager({
      scopePrefix: 'vision-removal-test',
      encryptionKey: new Uint8Array(32),
      encryptionVariant: 'legacy',
      encryptionMode: 'plain',
      logger: () => {},
    });
    const execution = createVoiceInferenceWorkerExecution({ lifecycle: worker });
    registerMachineInferenceModelRpcHandlers({
      rpcHandlerManager: manager,
      worker: { ...worker, ...execution, readProcessRoots: () => [] },
    });
    const status = () => manager.invokeLocal(RPC_METHODS.DAEMON_INFERENCE_MODELS_STATUS, { packIds: [packId] });
    const cutout = worker.runBackgroundRemoval({
      packId, inputPath: join(homeDir, 'input.png'), outputPath: join(homeDir, 'output.png'),
      signal: new AbortController().signal,
    });
    const cancelRemoval = new AbortController();
    try {
      await Promise.race([cutout, cutoutStarted.promise]);
      await expect(status()).resolves.toMatchObject({ ok: true, models: [{ installState: 'installed', inUse: true }] });
      const removal = manager.invokeLocal(RPC_METHODS.DAEMON_INFERENCE_MODELS_REMOVE, { packId }, {
        signal: cancelRemoval.signal,
      });
      await new Promise<void>(resolve => setImmediate(resolve));
      cancelRemoval.abort();
      finishCutout.resolve();
      await cutout;

      expect(await removal).toMatchObject({ ok: false, errorCode: 'cancelled' });
      await expect(readFile(packManifest, 'utf8')).resolves.toBe(JSON.stringify(entry.manifest));
      await expect(status()).resolves.toMatchObject({ ok: true, models: [{ installState: 'installed', inUse: false }] });
    } finally {
      finishCutout.resolve();
      await cutout;
    }
  });

  it('admits a contributed Vision pack through the same warm path for Warm and Run', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { publicModelPacks, key, reload } = await createInstalledPublicPack(homeDir, 'vision', 'acme.vision', true);
    const warmModel = vi.fn<NonNullable<import('./voiceInferenceRuntimeTypes').VoiceInferenceRuntime['warmModel']>>(async () => {});
    const runBackgroundRemoval = vi.fn(async () => {});
    const runtimeLoader = vi.fn(async () => { throw new Error('Vision reached speech'); });
    const lifecycle = createVoiceInferenceWorkerLifecycle({
      publicModelPacks, runtimeLoader,
      visionRuntime: { warmModel, runBackgroundRemoval,
        async synthesizeTts() { throw new Error('Vision reached speech'); },
        async transcribeAudio() { throw new Error('Vision reached speech'); },
      },
    });
    disposeRuntimes.push(lifecycle.stop);
    const input = {
      packId: key, inputPath: join(homeDir, 'input.png'), outputPath: join(homeDir, 'output.png'),
      signal: new AbortController().signal,
    };
    const [blocked] = await lifecycle.getModelsStatus([key]);
    const license = blocked?.licenseReview;
    if (!license) throw new Error('expected a public Vision licence');
    expect(license.accepted).toBe(false);
    const { createLocalInferenceService } = await import('../inference/createLocalInferenceService');
    await expect(createLocalInferenceService(() => lifecycle).status({ task: 'background-removal', model: key }))
      .resolves.toMatchObject({ state: 'needs_license', model: { packId: key } });
    await expect(lifecycle.warmModelPack(key)).rejects.toMatchObject({ code: 'local_inference_license_required' });
    await expect(lifecycle.runBackgroundRemoval(input)).rejects.toMatchObject({ code: 'local_inference_license_required' });
    expect(warmModel).not.toHaveBeenCalled();
    await lifecycle.acceptModelPackLicense({
      ...license, qualifiedPackId: key,
    });
    await lifecycle.installModel({ packId: key });
    await lifecycle.warmModelPack(key);
    await lifecycle.runBackgroundRemoval(input);
    expect(warmModel).toHaveBeenCalledTimes(2);
    const [warm, run] = warmModel.mock.calls.map(([args]) => ({ ...args, signal: undefined }));
    expect(warm).toEqual(run);
    expect(runBackgroundRemoval).toHaveBeenCalledOnce();
    expect(runtimeLoader).not.toHaveBeenCalled();

    const pluginStore = createPluginRegistryStateStore({ happyHomeDir: homeDir, runtimeLifecycle: VOICE_MODEL_PACK_TEST_RUNTIME_LIFECYCLE });
    await pluginStore.update(current => ({ ...current, plugins: { ...current.plugins,
      'acme.vision': { ...current.plugins['acme.vision']!, state: {
        ...current.plugins['acme.vision']!.state, enabled: false,
      } },
    } }));
    await reload();
    const reads = vi.mocked(readFile).mockClear();
    await expect(lifecycle.getModelsStatus(null)).resolves.toContainEqual(expect.objectContaining({
      packId: key, kind: null, installState: 'installed', runtimeSupported: false,
    }));
    const paths = resolveVoiceInferencePaths();
    expect(reads.mock.calls.filter(([path]) => String(path).startsWith(paths.packsRootDir)
      && String(path).endsWith('pack.json'))).toHaveLength(0);
    await expect(createLocalInferenceService(() => lifecycle).status({ task: 'background-removal', model: key }))
      .resolves.toMatchObject({ state: 'unavailable' });
  });

  it('keeps cold SDK status read-only and probes only the requested pack', async () => {
    const homeDir = await createHomeDir();
    await importLifecycleModuleForHome(homeDir);
    const { createLocalInferenceService } = await import('../inference/createLocalInferenceService');
    const { createDeferredInferenceWorker } = await import('../inference/createDeferredInferenceWorker');
    const { BIREFNET_LITE_MODEL_PACK_ID } = await import('@happier-dev/protocol/modelPacks/catalog');
    const { readVoiceInferencePaths } = await import('./voiceInferencePaths');
    const stats = vi.mocked(stat);
    stats.mockClear();
    const worker = createDeferredInferenceWorker(async () => ({
      worker: await startVoiceInferenceWorker(), publicModelPacks: null,
    }));
    disposeRuntimes.push(worker.stop);
    await expect(createLocalInferenceService(() => worker).status({ task: 'background-removal' }))
      .resolves.toMatchObject({ model: { packId: BIREFNET_LITE_MODEL_PACK_ID } });
    const packProbes = () => stats.mock.calls.map(([path]) => String(path)).filter(path => path.includes(join('voiceInference', 'packs')));
    expect.soft(packProbes()).toEqual([expect.stringContaining(BIREFNET_LITE_MODEL_PACK_ID)]);
    expect.soft((await readdir(homeDir, { recursive: true })).filter(path => path.includes('voiceInference'))).toEqual([]);
    stats.mockClear();
    await worker.getStatus();
    const transformers = listModelPackCatalogEntries('transformers_onnx').map(pack => pack.packId);
    expect(packProbes().filter(path => transformers.some(packId => path.includes(packId)))).toEqual([]);

    const { packsRootDir } = readVoiceInferencePaths();
    const packPath = join(packsRootDir, BIREFNET_LITE_MODEL_PACK_ID);
    const backupPath = join(packsRootDir, `.${BIREFNET_LITE_MODEL_PACK_ID}.backup`);
    await mkdir(packPath, { recursive: true });
    await mkdir(backupPath);
    const pack = getModelPackCatalogEntry(BIREFNET_LITE_MODEL_PACK_ID);
    if (pack?.runtimeFamily !== 'transformers_onnx') throw new Error('expected a built-in Vision pack');
    await writeFile(join(packPath, 'pack.json'), JSON.stringify(pack.manifest));
    await createLocalInferenceService(() => worker).status({ task: 'background-removal' });
    await expect(readdir(backupPath)).resolves.toEqual([]);
    await expect(worker.resolveInstalledPack(BIREFNET_LITE_MODEL_PACK_ID)).resolves.toMatchObject({ localPath: packPath });
    await expect(readdir(backupPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each(['first', 'second', 'neither', 'both'] as const)(
    'shares one if-missing transfer when %s of two callers withdraw',
    async withdrawn => {
      const homeDir = await createHomeDir();
      const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
      const { packId, manifest: published } = BUILTIN_MEMORY_EMBEDDING_PACKS.balanced;
      const manifest = parseModelPackManifest(published);
      const file = manifest.files[0]!;
      manifest.files = [file];
      const firstProgress = deferred<void>();
      const resume = deferred<void>();
      const disconnected = deferred<void>();
      const ranges: Array<string | undefined> = [];
      const { assets } = await serveModelPackManifest(manifest, (request, response) => {
        const bytes = assets.get(request.url!)!;
        ranges.push(request.headers.range);
        if (ranges.length > 1) {
          const start = request.headers.range === 'bytes=5-' ? 5 : 0;
          response.writeHead(start ? 206 : 200, {
            'content-length': bytes.length - start,
            ...(start ? { 'content-range': `bytes ${start}-${bytes.length - 1}/${bytes.length}` } : {}),
          });
          response.end(bytes.subarray(start));
          return;
        }
        response.once('close', () => disconnected.resolve());
        response.writeHead(200, { 'content-length': bytes.length, 'accept-ranges': 'bytes' });
        response.write(bytes.subarray(0, 5));
        void resume.promise.then(() => response.end(bytes.subarray(5)));
      });
      const worker = createVoiceInferenceWorkerLifecycle({
        enforceCatalogRuntimeManifest: false,
        installerOps: { fetchManifest: async () => manifest },
      });
      disposeRuntimes.push(worker.stop);
      const firstLifetime = new AbortController();
      const secondLifetime = new AbortController();
      const firstProgressBytes: number[] = [];
      const secondProgressBytes: number[] = [];
      const start = (signal: AbortSignal, samples: number[]) => worker.installModel({
        packId, ifMissing: true, signal, reportProgress(progress) {
          if (progress.phase !== 'downloading' || !progress.bytesDownloaded) return;
          samples.push(progress.bytesDownloaded);
          if (samples === firstProgressBytes) firstProgress.resolve();
        },
      }).catch((error: unknown) => error);
      const first = start(firstLifetime.signal, firstProgressBytes);
      try {
        await firstProgress.promise;
        const second = start(secondLifetime.signal, secondProgressBytes);
        await new Promise<void>(resolve => setImmediate(resolve));
        if (withdrawn === 'first' || withdrawn === 'both') firstLifetime.abort();
        if (withdrawn === 'second' || withdrawn === 'both') secondLifetime.abort();
        if (withdrawn === 'both') {
          await Promise.all([first, second, disconnected.promise]);
          expect(ranges).toEqual([undefined]);
          await expect(worker.installModel({ packId, ifMissing: true })).resolves.toMatchObject({ installState: 'installed' });
          expect(ranges).toEqual([undefined, 'bytes=5-']);
        } else {
          if (withdrawn === 'first') expect(await first).toMatchObject({ code: 'cancelled' });
          if (withdrawn === 'second') expect(await second).toMatchObject({ code: 'cancelled' });
          resume.resolve();
          if (withdrawn !== 'first') expect(await first).toMatchObject({ installState: 'installed' });
          if (withdrawn !== 'second') {
            expect(await second).toMatchObject({ installState: 'installed' });
            expect.soft(secondProgressBytes).toContain(file.sizeBytes);
          }
          expect.soft(ranges).toEqual([undefined]);
          expect.soft(firstProgressBytes).toContain(withdrawn === 'first' ? 5 : file.sizeBytes);
        }
        const { localPath } = await worker.resolveInstalledPack(packId);
        await expect(readFile(join(localPath, file.path))).resolves.toEqual(Buffer.from(assets.values().next().value!));
      } finally {
        firstLifetime.abort();
        secondLifetime.abort();
        resume.resolve();
      }
    },
  );

  it('reports a missing payload on failed cold warm and repairs it on the next download', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { manifest, requiredRuntimePath } = createZipformerCatalogManifest();
    const { requests } = await serveModelPackManifest(manifest);
    const runtimeLoader = async () => ({
      async warmModel({ packDir }: { packDir: string }) {
        await readFile(join(packDir, requiredRuntimePath));
      },
      async transcribeAudio() { throw new Error('unused'); },
      async synthesizeTts() { throw new Error('unused'); },
    });
    const makeWorker = () => createVoiceInferenceWorkerLifecycle({
      enforceCatalogRuntimeManifest: false, runtimeLoader,
      installerOps: { fetchManifest: async () => manifest },
    });
    const worker = makeWorker();
    disposeRuntimes.push(worker.stop);
    await worker.installModel({ packId: manifest.packId });
    const packDir = join(resolveVoiceInferencePaths().packsRootDir, manifest.packId);
    await rm(join(packDir, requiredRuntimePath));
    const readStatus = async (target: typeof worker) => (await target.getModelsStatus([manifest.packId]))[0];
    expect(await readStatus(worker)).toMatchObject({ installState: 'installed' });
    await expect.soft(worker.warmModelPack(manifest.packId)).rejects.toMatchObject({ code: 'model_not_installed' });
    expect.soft(await readStatus(worker)).toMatchObject({ installState: 'error' });

    await worker.stop();
    const reopened = makeWorker();
    disposeRuntimes.push(reopened.stop);
    expect.soft(await readStatus(reopened)).toMatchObject({ installState: 'error' });
    await expect(reopened.installModel({ packId: manifest.packId, ifMissing: true })).resolves.toMatchObject({ installState: 'installed' });
    await expect(reopened.warmModelPack(manifest.packId)).resolves.toBeUndefined();
    expect(requests.filter(path => path === new URL(manifest.files.find(file => file.path === requiredRuntimePath)!.url).pathname))
      .toHaveLength(2);
  });

  it('pushes model use only when the first lease starts and the last lease ends', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { manifest } = createZipformerCatalogManifest();
    await serveModelPackManifest(manifest);
    const worker = createVoiceInferenceWorkerLifecycle({ installerOps: { fetchManifest: async () => manifest } });
    disposeRuntimes.push(worker.stop);
    await worker.installModel({ packId: manifest.packId });
    const lifetime = new AbortController();
    const samples: Array<boolean | undefined> = [];
    const observation = worker.getModelsStatus(null, {
      signal: lifetime.signal,
      async send(update) {
        const row = update.models.find(model => model.packId === manifest.packId);
        if (row) samples.push(row.inUse);
      },
    }).catch((error: unknown) => error);
    const first = deferred<void>();
    const second = deferred<void>();
    try {
      await vi.waitFor(() => expect(samples).toEqual([false]));
      const firstUse = worker.runWithModelLease(manifest.packId, () => first.promise);
      await vi.waitFor(() => expect(samples).toEqual([false, true]));
      const secondUse = worker.runWithModelLease(manifest.packId, () => second.promise);
      first.resolve();
      await firstUse;
      second.resolve();
      await secondUse;
      await vi.waitFor(() => expect(samples).toEqual([false, true, false]));
    } finally {
      first.resolve();
      second.resolve();
      lifetime.abort();
      expect(await observation).toMatchObject({ code: 'cancelled' });
    }
  });

  it('keeps a built-in Memory pack incomplete after a required file is lost until it is retried', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { packId, manifest: published, runtimeArtifacts } = BUILTIN_MEMORY_EMBEDDING_PACKS.balanced;
    const manifest = parseModelPackManifest(published);
    const { requests } = await serveModelPackManifest(manifest);
    const worker = createVoiceInferenceWorkerLifecycle({
      enforceCatalogRuntimeManifest: false,
      installerOps: { fetchManifest: async () => manifest },
    });
    disposeRuntimes.push(worker.stop);
    const runtimePath = join(homeDir, 'memory-transformers.mjs');
    await writeFile(runtimePath, `
      import { access } from 'node:fs/promises';
      import { join } from 'node:path';
      let beforeMissing;
      export function setBeforeMissing(handler) { beforeMissing = handler; }
      export class ModelFileNotFoundError extends Error {}
      export async function pipeline(_task, directory, options) {
        if (!options.local_files_only) throw new Error('Expected local-only loading');
        const file = join(directory, ${JSON.stringify(runtimeArtifacts.model.path)});
        try { await access(file); }
        catch (error) {
          if (error.code !== 'ENOENT') throw error;
          await beforeMissing?.();
          throw new ModelFileNotFoundError(
            '\`local_files_only=true\` or \`env.allowRemoteModels=false\` and file was not found locally at "' + file + '".',
          );
        }
        return async () => ({ data: new Float32Array([0.25, 0.5]), dims: [1, 2] });
      }
    `);
    const optionalRuntime = await import('@/packagedRuntime/installables/optionalRuntimes');
    const ensure = vi.spyOn(optionalRuntime, 'ensureOptionalRuntime').mockResolvedValue(runtimePath);
    try {
      const acquisition = await import('@/daemon/inference/acquireMemoryEmbeddingPack');
      const { resolveEmbeddingsProvider } = await import('@/daemon/memory/deepIndex/embeddings/resolveEmbeddingsProvider');
      const { resolveOperationalMemoryEmbeddingsSettings } = await import('@/daemon/memory/resolveOperationalMemoryEmbeddingsSettings');
      const { DEFAULT_MEMORY_SETTINGS } = await import('@/settings/memorySettings');
      const settings = resolveOperationalMemoryEmbeddingsSettings({
        ...DEFAULT_MEMORY_SETTINGS.embeddings, enabled: true, mode: 'preset', presetId: 'balanced',
      });
      const open = (signal?: AbortSignal, beforeReport?: () => Promise<void>) => resolveEmbeddingsProvider({
        settings, cacheDir: homeDir, signal,
        acquireEmbeddingPack: (preset, useSignal) => acquisition.acquireMemoryEmbeddingPack(worker, preset, useSignal),
        reportMissingEmbeddingPack: async (report, useSignal) => {
          await beforeReport?.();
          await acquisition.reportMissingMemoryEmbeddingPack(worker, report, useSignal);
        },
      });
      const expectModelQuery = async () => {
        const opened = await open();
        expect(opened.runtimeState).toBe('ready');
        const vector = await opened.provider?.embedQuery('semantic search');
        expect(Array.from(vector ?? [])).toEqual([0.25, 0.5]);
      };

      await expectModelQuery();
      const { localPath } = await worker.resolveInstalledPack(packId);
      await rm(join(localPath, runtimeArtifacts.model.path));
      await expect(worker.getModelsStatus([packId])).resolves.toMatchObject([{ installState: 'installed' }]);

      ensure.mockRejectedValueOnce(new Error('runtime unavailable'));
      await expect(open()).resolves.toMatchObject({ usingFallback: true, lastError: 'local_inference_unavailable' });
      await expect(worker.getModelsStatus([packId])).resolves.toMatchObject([{ installState: 'installed' }]);

      const { loadTransformersRuntime } = await import('@/daemon/inference/tasks/loadTransformersRuntime');
      const setBeforeMissing: unknown = Reflect.get(await loadTransformersRuntime(runtimePath), 'setBeforeMissing');
      if (typeof setBeforeMissing !== 'function') throw new Error('Missing fixture control');
      const enteredMissing = deferred<void>();
      const releaseMissing = deferred<void>();
      setBeforeMissing(() => {
        enteredMissing.resolve();
        return releaseMissing.promise;
      });
      const controller = new AbortController();
      const cancelled = open(controller.signal);
      await enteredMissing.promise;
      controller.abort();
      setBeforeMissing(undefined);
      releaseMissing.resolve();
      await expect(cancelled).resolves.toMatchObject({ usingFallback: true, lastError: 'cancelled' });
      await expect(worker.getModelsStatus([packId])).resolves.toMatchObject([{ installState: 'installed' }]);

      const enteredReport = deferred<void>();
      const releaseReport = deferred<void>();
      const stale = open(undefined, () => {
        enteredReport.resolve();
        return releaseReport.promise;
      });
      await enteredReport.promise;
      try {
        await worker.installModel({ packId });
      } finally {
        releaseReport.resolve();
      }
      await expect(stale).resolves.toMatchObject({ usingFallback: true });
      await expect(worker.getModelsStatus([packId])).resolves.toMatchObject([{ installState: 'installed' }]);
      await rm(join(localPath, runtimeArtifacts.model.path));

      const before = requests.length;
      await expect(open()).resolves.toMatchObject({ usingFallback: true, provider: null, lastError: 'model_pack_incomplete' });
      await expect(worker.getModelsStatus([packId])).resolves.toMatchObject([{ installState: 'error' }]);
      await expect(open()).resolves.toMatchObject({ usingFallback: true, provider: null });
      expect(requests).toHaveLength(before);

      await worker.installModel({ packId });
      await expectModelQuery();
      await worker.removeModel(packId);
      await expectModelQuery();
    } finally { ensure.mockRestore(); }
  });

  it('reinstalls a removed built-in Memory pack through the shared pack owner', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { packId, manifest: published } = BUILTIN_MEMORY_EMBEDDING_PACKS.balanced;
    const manifest = parseModelPackManifest(published);
    const { assets, requests } = await serveModelPackManifest(manifest);
    const worker = createVoiceInferenceWorkerLifecycle({
      // The loopback publisher supplies substitute bytes and their own digests.
      enforceCatalogRuntimeManifest: false,
      installerOps: { fetchManifest: async () => manifest },
    });
    disposeRuntimes.push(worker.stop);
    await worker.installModel({ packId });
    const { localPath } = await worker.resolveInstalledPack(packId);
    await worker.removeModel(packId);
    await expect(readdir(localPath)).rejects.toMatchObject({ code: 'ENOENT' });

    await expect(worker.installModel({ packId, ifMissing: true })).resolves.toMatchObject({ installState: 'installed' });
    for (const [url, bytes] of assets) {
      expect(requests.filter(path => path === url)).toHaveLength(2);
      await expect(readFile(join(localPath, decodeURIComponent(url)))).resolves.toEqual(Buffer.from(bytes));
    }
  });

  it('rejects unsupported runtime families before manifest download or install mutation', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { requests } = await serveModelPackManifest(createZipformerCatalogManifest().manifest);
    const lifecycle = createVoiceInferenceWorkerLifecycle();

    await expect(lifecycle.installModel({
      packId: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8',
    })).rejects.toMatchObject({ code: 'unsupported_runtime_family' });
    expect(requests).toEqual([]);
    expect((await lifecycle.listModels()).filter(model => model.kind !== 'transformers_onnx')).toEqual([]);
    await lifecycle.stop();
  });

  it('answers one unscoped status read with every published catalog pack, installed or not', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { requests } = await serveModelPackManifest(createZipformerCatalogManifest().manifest);
    const lifecycle = createVoiceInferenceWorkerLifecycle();
    try {
      const statuses = await lifecycle.getModelsStatus(null);
      const published = listModelPackCatalogEntries()
        .filter(entry => entry.publicationStatus === 'published')
        .map(entry => entry.packId);
      expect(statuses.map(status => status.packId)).toEqual(expect.arrayContaining(published));
      expect(statuses.filter(status => status.installState === 'installed')).toEqual([]);
      expect(requests).toEqual([]);
    } finally {
      await lifecycle.stop();
    }
  });

  it('admits the exact published Kokoro catalog pack through the normal manifest installer', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const manifest = createKokoroCatalogManifest();
    const { assets, requests } = await serveModelPackManifest(manifest);
    const lifecycle = createVoiceInferenceWorkerLifecycle();
    try {
      await expect(lifecycle.getModelsStatus([
        'kokoro-82m-v1.0-onnx-q8-wasm',
      ])).resolves.toEqual([
        expect.objectContaining({
          runtimeFamily: 'sherpa_kokoro_offline',
          runtimeSupported: true,
          installState: 'not_installed',
        }),
      ]);
      await expect(lifecycle.installModel({
        packId: 'kokoro-82m-v1.0-onnx-q8-wasm',
      })).resolves.toMatchObject({
        packId: KOKORO_PACK_ID,
        runtimeFamily: 'sherpa_kokoro_offline',
        runtimeSupported: true,
        installState: 'installed',
      });
      const { resolveVoiceInferencePaths } = await import('./voiceInferencePaths');
      const packDir = join(resolveVoiceInferencePaths().packsRootDir, manifest.packId);
      const installedManifest: unknown = JSON.parse(await readFile(join(packDir, 'pack.json'), 'utf8'));
      expect(installedManifest).toEqual(manifest);
      expect(requests.filter((path) => path === '/manifest.json')).toHaveLength(1);
      for (const file of manifest.files) {
        const path = new URL(file.url).pathname;
        expect(requests.filter((requestedPath) => requestedPath === path)).toHaveLength(1);
        await expect(readFile(join(packDir, file.path))).resolves.toEqual(Buffer.from(assets.get(path)!));
      }
    } finally {
      await lifecycle.stop();
    }
  });

  it('cancels an in-flight model install when the caller aborts and never reports it installed', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const manifest = createKokoroCatalogManifest();
    const caller = new AbortController();
    const cancelledDownload = deferred<void>();
    await serveModelPackManifest(manifest, (_request, response) => {
      response.once('close', () => cancelledDownload.resolve());
      // Hold the real HTTP download open while its requesting caller gives up.
      caller.abort(new Error('caller_cancelled'));
    });
    const lifecycle = createVoiceInferenceWorkerLifecycle();

    await expect(lifecycle.installModel({
      packId: 'kokoro-82m-v1.0-onnx-q8-wasm',
      signal: caller.signal,
    })).rejects.toBeDefined();

    await cancelledDownload.promise;
    expect(caller.signal.aborted).toBe(true);
    await expect(lifecycle.getModelsStatus(['kokoro-82m-v1.0-onnx-q8-wasm'])).resolves.toEqual([
      expect.objectContaining({ installState: expect.not.stringMatching(/^installed$/) }),
    ]);
    await lifecycle.stop();
  });

  it('refreshes retained Kokoro voice metadata through model install and publishes it after restart', async () => {
    const homeDir = await createHomeDir();
    await importLifecycleModuleForHome(homeDir);
    const manifest = createKokoroCatalogManifest();
    const { requests } = await serveModelPackManifest(manifest);
    let worker = await startVoiceInferenceWorker();
    const manager = new RpcHandlerManager({
      scopePrefix: 'kokoro-catalog-metadata-test',
      encryptionKey: new Uint8Array(32),
      encryptionVariant: 'legacy',
      encryptionMode: 'plain',
      logger: () => {},
    });
    registerMachineInferenceModelRpcHandlers({ rpcHandlerManager: manager, worker });
    const status = () => manager.invokeLocal(RPC_METHODS.DAEMON_INFERENCE_MODELS_STATUS, { packIds: [KOKORO_PACK_ID] });
    try {
      await manager.invokeLocal(RPC_METHODS.DAEMON_INFERENCE_MODELS_INSTALL, { packId: KOKORO_PACK_ID });
      await expect(status()).resolves.toMatchObject({ ok: true, models: [{ voices: [], defaultVoiceId: null }] });

      manifest.voices = [
        { id: 'calm', title: 'Calm', subtitle: 'English', sid: 0 },
        { id: 'bright', title: 'Bright', subtitle: 'English', sid: 1 },
      ];
      manifest.defaultVoiceId = 'bright';
      const expected = {
        packId: KOKORO_PACK_ID,
        installState: 'installed',
        voices: manifest.voices,
        defaultVoiceId: 'bright',
      };
      const requestsBeforeRefresh = requests.length;
      await expect(manager.invokeLocal(RPC_METHODS.DAEMON_INFERENCE_MODELS_INSTALL, {
        packId: KOKORO_PACK_ID,
      })).resolves.toMatchObject({ ok: true, model: expected });
      expect(requests.slice(requestsBeforeRefresh)).toEqual(['/manifest.json']);
      await expect(status()).resolves.toMatchObject({ ok: true, models: [expected] });

      await worker.stop();
      worker = await startVoiceInferenceWorker();
      registerMachineInferenceModelRpcHandlers({ rpcHandlerManager: manager, worker });
      const requestsBeforeReads = requests.length;
      await expect(status()).resolves.toMatchObject({ ok: true, models: [expected] });
      await expect(manager.invokeLocal(RPC_METHODS.DAEMON_INFERENCE_MODELS_STATUS, {
        packIds: [KOKORO_PACK_ID],
      })).resolves.toMatchObject({ ok: true, models: [expected] });
      expect(requests).toHaveLength(requestsBeforeReads);
    } finally {
      await worker.stop();
    }
  });

  it('admits a supported catalog family for an explicit injected runtime fixture', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { resolveVoiceInferencePaths } = await import('./voiceInferencePaths');
    const manifest: ModelPackManifest = {
      packId: KOKORO_PACK_ID,
      kind: 'tts_sherpa',
      model: 'kokoro-82m-v1.0',
      version: 'injected-runtime-fixture',
      files: [{
        path: 'model.onnx',
        url: 'https://example.invalid/model.onnx',
        sha256: '1'.repeat(64),
        sizeBytes: 4,
      }],
    };
    const { requests } = await serveModelPackManifest(manifest);
    const warmModel = vi.fn(async () => undefined);
    const lifecycle = createVoiceInferenceWorkerLifecycle({
      enforceCatalogRuntimeManifest: false,
      runtimeLoader: async () => ({
        warmModel,
        synthesizeTts: async () => {
          throw new Error('not exercised');
        },
        transcribeAudio: async () => {
          throw new Error('not exercised');
        },
      }),
    });

    await expect(lifecycle.getModelsStatus([KOKORO_PACK_ID])).resolves.toEqual([
      expect.objectContaining({
        packId: KOKORO_PACK_ID,
        runtimeFamily: 'sherpa_kokoro_offline',
        runtimeSupported: true,
        installState: 'not_installed',
      }),
    ]);
    await expect(lifecycle.installModel({
      packId: KOKORO_PACK_ID,
    })).resolves.toMatchObject({
      packId: KOKORO_PACK_ID,
      runtimeSupported: true,
      installState: 'installed',
    });
    await lifecycle.warmModelPack(KOKORO_PACK_ID);

    expect(requests).toEqual(['/manifest.json', '/model.onnx']);
    expect(warmModel).toHaveBeenCalledWith(expect.objectContaining({
      packId: KOKORO_PACK_ID,
      packDir: join(resolveVoiceInferencePaths().packsRootDir, KOKORO_PACK_ID),
      manifest,
    }));
    await lifecycle.stop();
  });

  it('keeps previously-installed unpublished catalog bytes inert for status and runtime warmup', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { resolveVoiceInferencePaths } = await import('./voiceInferencePaths');
    const unavailablePackId = 'kokoro-en-v0_19';
    const catalogEntry = getModelPackCatalogEntry(unavailablePackId);
    if (!catalogEntry || catalogEntry.runtimeFamily !== 'sherpa_kokoro_offline') {
      throw new Error('expected unavailable neighboring Kokoro catalog entry');
    }
    const packDir = join(resolveVoiceInferencePaths().packsRootDir, unavailablePackId);
    await mkdir(packDir, { recursive: true });
    await writeFile(join(packDir, 'pack.json'), JSON.stringify({
      packId: catalogEntry.packId,
      kind: catalogEntry.kind,
      model: catalogEntry.model,
      version: 'installed-before-publication-was-disabled',
      files: [
        ...Object.values(catalogEntry.runtimeArtifacts),
        ...(catalogEntry.supportArtifacts ?? []),
      ].map((artifact, index) => ({
        path: artifact.path,
        url: `https://example.invalid/${artifact.path}`,
        sha256: String((index % 9) + 1).repeat(64),
        sizeBytes: 4,
      })),
    }), 'utf8');
    const runtimeLoader = vi.fn(async () => ({
      warmModel: vi.fn(async () => undefined),
      primeModel: vi.fn(async () => undefined),
      releaseModel: vi.fn(async () => undefined),
      synthesizeTts: vi.fn(async () => {
        throw new Error('unavailable_pack_reached_synthesis');
      }),
      transcribeAudio: vi.fn(async () => {
        throw new Error('unavailable_pack_reached_transcription');
      }),
    }));
    const lifecycle = createVoiceInferenceWorkerLifecycle({ runtimeLoader });

    const status = (await lifecycle.getModelsStatus([unavailablePackId]))[0];
    const listedStatuses = await lifecycle.listModels();
    const warmResult = await lifecycle.warmModelPack(unavailablePackId)
      .then(() => 'warmed' as const)
      .catch((error: unknown) => error);
    await lifecycle.removeModel(unavailablePackId);
    const removedStatus = (await lifecycle.getModelsStatus([unavailablePackId]))[0];
    const listedAfterRemoval = await lifecycle.listModels();
    await lifecycle.stop();

    expect(status).toMatchObject({
      packId: unavailablePackId,
      installState: 'installed',
      runtimeSupported: false,
    });
    expect(listedStatuses).toContainEqual(expect.objectContaining({
      packId: unavailablePackId,
      installState: 'installed',
      runtimeSupported: false,
    }));
    expect(warmResult).toMatchObject({ code: 'unsupported_runtime_family' });
    expect(runtimeLoader).not.toHaveBeenCalled();
    expect(removedStatus).toMatchObject({
      packId: unavailablePackId,
      installState: 'not_installed',
      runtimeSupported: false,
    });
    expect(listedAfterRemoval).not.toContainEqual(expect.objectContaining({
      packId: unavailablePackId,
    }));
  });

  it('projects runtime-family support for every requested catalog pack without downloading manifests', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { requests } = await serveModelPackManifest(createZipformerCatalogManifest().manifest);
    const lifecycle = createVoiceInferenceWorkerLifecycle();

    await expect(lifecycle.getModelsStatus([
      'sherpa-onnx-streaming-zipformer-en-20M-2023-02-17',
      'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8',
    ])).resolves.toEqual([
      expect.objectContaining({
        runtimeFamily: 'sherpa_zipformer_streaming',
        runtimeSupported: true,
        installState: 'not_installed',
      }),
      expect.objectContaining({
        runtimeFamily: 'sherpa_parakeet_offline',
        runtimeSupported: false,
        installState: 'not_installed',
      }),
    ]);
    expect(requests).toEqual([]);
    await lifecycle.stop();
  });

  it.each([
    {
      label: 'omits a required runtime file',
      defect: 'missing_runtime_file' as const,
    },
    {
      label: 'declares a different model kind',
      defect: 'different_kind' as const,
    },
  ])('rejects a supported-family manifest that $label before install mutation', async ({ defect }) => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const baseline = createZipformerCatalogManifest();
    const manifest: ModelPackManifest = defect === 'missing_runtime_file'
      ? {
          ...baseline.manifest,
          files: baseline.manifest.files.filter((file) => file.path !== baseline.requiredRuntimePath),
        }
      : {
          ...baseline.manifest,
          kind: 'tts_sherpa',
        };
    const { requests } = await serveModelPackManifest(manifest);
    const lifecycle = createVoiceInferenceWorkerLifecycle();

    await expect(lifecycle.installModel({ packId: ZIPFORMER_PACK_ID })).rejects.toMatchObject({
      code: 'internal_error',
      message: 'voice_inference_model_pack_manifest_incompatible',
    });
    expect(requests).toEqual(['/manifest.json']);
    expect((await lifecycle.listModels()).filter(model => model.kind !== 'transformers_onnx')).toEqual([]);
    await lifecycle.stop();
  });

  it('admits the canonical Zipformer manifest baseline before install mutation', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { manifest } = createZipformerCatalogManifest();
    const { requests } = await serveModelPackManifest(manifest);
    const lifecycle = createVoiceInferenceWorkerLifecycle();

    await expect(lifecycle.installModel({ packId: ZIPFORMER_PACK_ID })).resolves.toMatchObject({
      packId: ZIPFORMER_PACK_ID,
      kind: manifest.kind,
      runtimeFamily: 'sherpa_zipformer_streaming',
      runtimeSupported: true,
    });
    expect(requests.filter((path) => path !== '/manifest.json')).toHaveLength(manifest.files.length);
    const { resolveVoiceInferencePaths } = await import('./voiceInferencePaths');
    const installed: unknown = JSON.parse(await readFile(join(resolveVoiceInferencePaths().packsRootDir, manifest.packId, 'pack.json'), 'utf8'));
    expect(installed).toEqual(manifest);
    await lifecycle.stop();
  });

  it('projects a legacy installed manifest that cannot satisfy its runtime adapter as unsupported for recovery', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { resolveVoiceInferencePaths } = await import('./voiceInferencePaths');
    const packId = 'sherpa-onnx-streaming-zipformer-en-20M-2023-02-17';
    const packDir = join(resolveVoiceInferencePaths().packsRootDir, packId);
    await mkdir(packDir, { recursive: true });
    await writeFile(join(packDir, 'pack.json'), JSON.stringify({
      packId,
      kind: 'stt_sherpa',
      model: 'zipformer_transducer',
      version: 'legacy-incomplete',
      files: [{
        path: 'encoder.onnx',
        url: 'https://example.invalid/encoder.onnx',
        sha256: 'a'.repeat(64),
        sizeBytes: 4,
      }],
    }), 'utf8');
    const lifecycle = createVoiceInferenceWorkerLifecycle();

    await expect(lifecycle.getModelsStatus([packId])).resolves.toEqual([
      expect.objectContaining({
        packId,
        installState: 'installed',
        runtimeFamily: 'sherpa_zipformer_streaming',
        runtimeSupported: false,
      }),
    ]);
    await lifecycle.stop();
  });

  it('pushes a recovered install to an open model inventory', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { manifest } = createZipformerCatalogManifest();
    await serveModelPackManifest(manifest);
    const paths = resolveVoiceInferencePaths();
    const predecessor = createInferenceInstallBookkeeping({ stateFilePath: paths.installsStateFilePath, now: () => 1 });
    let interruptedCheckpoint = '';
    await predecessor.install({
      modelId: manifest.packId,
      version: manifest.version,
      manifestHash: hashVoiceModelPackManifest(manifest),
      kind: manifest.kind,
      model: manifest.model,
      performInstall: async reportProgress => {
        await installVoiceModelPack({ packsRootDir: paths.packsRootDir, manifest, reportProgress });
        interruptedCheckpoint = await readFile(paths.installsStateFilePath, 'utf8');
      },
    });
    // The pack was promoted before the stopped predecessor could publish its installed row.
    await writeFile(paths.installsStateFilePath, interruptedCheckpoint, 'utf8');

    const lifecycle = createVoiceInferenceWorkerLifecycle({ runtimeLoader: async () => ({
      warmModel: async () => {},
      synthesizeTts: async () => { throw new Error('unused'); },
      transcribeAudio: async () => { throw new Error('unused'); },
    }) });
    const send = vi.fn(async (_update: unknown) => {});
    const observation = lifecycle.getModelsStatus(null, {
      send, signal: new AbortController().signal,
    }).catch(error => error);
    try {
      await vi.waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'snapshot',
        models: expect.arrayContaining([expect.objectContaining({
          packId: manifest.packId, installState: 'error', lastError: 'inference_install_interrupted',
        })]),
      })));
      await lifecycle.warmModelPack(manifest.packId);
      await vi.waitFor(() => expect(send).toHaveBeenCalledWith({
        kind: 'change', models: [expect.objectContaining({ packId: manifest.packId, installState: 'installed' })],
      }));
    } finally {
      await lifecycle.stop();
      await observation;
    }
  });

  it.each(['missing weight', 'complete pack'] as const)(
    'preserves interrupted MiniLM install validation across a cancelled repair with a %s',
    async retainedPack => {
      const homeDir = await createHomeDir();
      const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
      const { packId, manifest: published, runtimeArtifacts } = BUILTIN_MEMORY_EMBEDDING_PACKS.balanced;
      const manifest = parseModelPackManifest(published);
      const { assets } = await serveModelPackManifest(manifest);
      const paths = resolveVoiceInferencePaths();
      const packDir = join(paths.packsRootDir, packId);
      const weightPath = join(packDir, runtimeArtifacts.model.path);
      const weightUrl = new URL(manifest.files.find(file => file.path === runtimeArtifacts.model.path)!.url);
      const expectedWeight = Buffer.from(assets.get(weightUrl.pathname)!);
      const incomplete = retainedPack === 'missing weight';
      const predecessor = createInferenceInstallBookkeeping({ stateFilePath: paths.installsStateFilePath, now: () => 1 });
      let interruptedCheckpoint = '';
      await predecessor.install({
        modelId: packId,
        version: manifest.version,
        manifestHash: hashVoiceModelPackManifest(manifest),
        kind: manifest.kind,
        model: manifest.model,
        performInstall: async reportProgress => {
          await installVoiceModelPack({ packsRootDir: paths.packsRootDir, manifest, reportProgress });
          interruptedCheckpoint = await readFile(paths.installsStateFilePath, 'utf8');
        },
      });
      // Keep exactly the checkpoint the predecessor wrote before recording completion.
      await writeFile(paths.installsStateFilePath, interruptedCheckpoint, 'utf8');
      if (incomplete) await rm(weightPath);

      const createWorker = () => createVoiceInferenceWorkerLifecycle({
        // The loopback publisher supplies substitute bytes and their own digests.
        enforceCatalogRuntimeManifest: false,
        installerOps: { fetchManifest: async () => manifest },
      });
      let lifecycle = createWorker();
      const expectAvailability = async () => {
        await expect.soft(lifecycle.getModelsStatus([packId])).resolves.toEqual([
          expect.objectContaining({ packId, installState: incomplete ? 'error' : 'installed' }),
        ]);
        if (incomplete) {
          await expect.soft(lifecycle.resolveInstalledPack(packId)).rejects.toMatchObject({ code: 'model_not_installed' });
        } else {
          await expect(lifecycle.resolveInstalledPack(packId)).resolves.toMatchObject({ localPath: packDir });
          await expect(readFile(weightPath)).resolves.toEqual(expectedWeight);
        }
      };
      try {
        await expect(lifecycle.getModelsStatus()).resolves.toContainEqual(expect.objectContaining({
          packId, installState: 'error', runtimeSupported: true, lastError: 'inference_install_interrupted',
        }));
        await expect(readFile(paths.installsStateFilePath, 'utf8')).resolves.toBe(interruptedCheckpoint);
        if (incomplete) {
          await expect(lifecycle.resolveInstalledPack(packId)).rejects.toMatchObject({ code: 'model_not_installed' });
        } else {
          await expect(lifecycle.resolveInstalledPack(packId)).resolves.toMatchObject({ localPath: packDir });
        }

        const cancellation = new AbortController();
        await expect(lifecycle.installModel({
          packId,
          ifMissing: incomplete,
          signal: cancellation.signal,
          reportProgress: () => cancellation.abort(),
        })).rejects.toBeDefined();
        expect(cancellation.signal.aborted).toBe(true);
        await expect(lifecycle.getModelsStatus([packId])).resolves.toMatchObject([
          { lastError: 'inference_install_cancelled' },
        ]);
        await expectAvailability();

        await lifecycle.stop();
        lifecycle = createWorker();
        await expectAvailability();
        if (incomplete) {
          await expect(lifecycle.installModel({ packId, ifMissing: true })).resolves.toMatchObject({
            installState: 'installed', lastError: null,
          });
          await expect(lifecycle.resolveInstalledPack(packId)).resolves.toMatchObject({ localPath: packDir });
          await expect.soft(readFile(weightPath)).resolves.toEqual(expectedWeight);
        }
      } finally {
        await lifecycle.stop();
      }
    },
  );

  it.each(['warm', 'status'])('bounds disk reads for %s operations', async mode => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { manifest } = createZipformerCatalogManifest();
    const packDir = join(resolveVoiceInferencePaths().packsRootDir, manifest.packId);
    await mkdir(packDir, { recursive: true });
    await writeFile(join(packDir, 'pack.json'), JSON.stringify(manifest), 'utf8');
    const lifecycle = createVoiceInferenceWorkerLifecycle({ runtimeLoader: async () => ({
      warmModel: async () => {}, synthesizeTts: async () => { throw new Error('unused'); },
      transcribeAudio: async () => { throw new Error('unused'); },
    }) });
    try {
      vi.mocked(readFile).mockClear();
      await lifecycle.warmRuntimeForPack(manifest.packId);
      if (mode === 'warm') for (let i = 0; i < 10; i++) {
        const warm = lifecycle.warmRuntimeForPack(manifest.packId);
        expect(lifecycle.getDiagnostics().runtimeState).toBe('ready');
        await warm;
      }
      if (mode === 'warm') expect(vi.mocked(readFile).mock.calls.filter(([path]) => String(path) === join(packDir, 'pack.json'))).toHaveLength(1);
      vi.mocked(readFile).mockClear();
      vi.mocked(stat).mockClear();
      const status = await lifecycle.getStatus();
      expect(status.serviceState).toBe('ready');
      expect(vi.mocked(stat).mock.calls.filter(([path]) => String(path).endsWith('pack.json')).length)
        .toBeLessThanOrEqual(listModelPackCatalogEntries().length);
    } finally { await lifecycle.stop(); }
  });

  it('reads the selected pack manifest only when its file exists', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { manifest } = createZipformerCatalogManifest();
    const packDir = join(resolveVoiceInferencePaths().packsRootDir, manifest.packId);
    const manifestPath = join(packDir, 'pack.json');
    const fileReads = () => vi.mocked(readFile).mock.calls.filter(([path]) => String(path) === manifestPath).length;
    const fileStats = () => vi.mocked(stat).mock.calls.filter(([path]) => String(path) === manifestPath).length;
    const lifecycle = createVoiceInferenceWorkerLifecycle();

    try {
      vi.mocked(readFile).mockClear();
      vi.mocked(stat).mockClear();
      await expect(lifecycle.getModelsStatus([manifest.packId])).resolves.toMatchObject([
        { packId: manifest.packId, installState: 'not_installed' },
      ]);
      expect(fileStats()).toBe(1);
      expect.soft(fileReads()).toBe(0);

      await mkdir(packDir, { recursive: true });
      await writeFile(manifestPath, JSON.stringify(manifest), 'utf8');
      vi.mocked(readFile).mockClear();
      await expect(lifecycle.getModelsStatus(null)).resolves.toEqual(expect.arrayContaining([
        expect.objectContaining({ packId: manifest.packId, installState: 'installed' }),
      ]));
      expect.soft(fileReads()).toBe(0);

      vi.mocked(readFile).mockClear();
      vi.mocked(stat).mockClear();
      await expect(lifecycle.getModelsStatus([manifest.packId])).resolves.toMatchObject([
        { packId: manifest.packId, installState: 'installed' },
      ]);
      expect(fileStats()).toBe(1);
      expect(fileReads()).toBe(1);
    } finally { await lifecycle.stop(); }
  });

  it('keeps absent pack status stable across repeated reads without a model change', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const lifecycle = createVoiceInferenceWorkerLifecycle();
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    try {
      const readStatus = () => lifecycle.getModelsStatus([ZIPFORMER_PACK_ID]);
      const first = await readStatus();
      expect(first).toMatchObject([{ packId: ZIPFORMER_PACK_ID, installState: 'not_installed' }]);

      const statuses = [];
      for (const step of [1, 2, 3]) {
        clock.mockReturnValue(start + step * 1_000);
        statuses.push(await readStatus());
      }
      expect(statuses.filter(snapshot => snapshot[0]?.updatedAtMs !== first[0]?.updatedAtMs)).toHaveLength(0);
    } finally {
      clock.mockRestore();
      await lifecycle.stop();
    }
  });

  it('clears failed warm readiness and exposes degraded service diagnostics before a retry', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { manifest } = createZipformerCatalogManifest();
    await serveModelPackManifest(manifest);

    let warmAttempts = 0;
    const lifecycle = createVoiceInferenceWorkerLifecycle({
      installerOps: { fetchManifest: async () => manifest },
      runtimeLoader: async () => ({
        warmModel: async () => {
          warmAttempts += 1;
          if (warmAttempts === 1) {
            throw new Error('warm-model-failed');
          }
        },
        synthesizeTts: async () => {
          throw new Error('not exercised');
        },
        transcribeAudio: async () => {
          throw new Error('not exercised');
        },
      }),
    });

    disposeRuntimes.push(lifecycle.stop);
    await lifecycle.installModel({ packId: manifest.packId });
    const firstWarmFailure = await lifecycle.warmModelPack(manifest.packId)
      .then(() => null)
      .catch((error: unknown) => error);
    const failedStatus = await lifecycle.getStatus();
    await lifecycle.warmModelPack(manifest.packId);
    const recoveredStatus = await lifecycle.getStatus();
    await lifecycle.stop();

    expect(firstWarmFailure).toMatchObject({ message: 'warm-model-failed' });
    expect(failedStatus).toMatchObject({
      serviceState: 'degraded',
      models: [
        expect.objectContaining({
          packId: manifest.packId,
          runtimeState: 'cold',
        }),
      ],
    });
    expect(warmAttempts).toBe(2);
    expect(recoveredStatus).toMatchObject({
      serviceState: 'ready',
      models: [
        expect.objectContaining({
          packId: manifest.packId,
          runtimeState: 'ready',
        }),
      ],
    });
  });

  it('keeps a runtime-unavailable warm failure unavailable instead of reporting the loaded service ready', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { resolveVoiceInferencePaths } = await import('./voiceInferencePaths');
    const { manifest } = createZipformerCatalogManifest();
    const packDir = join(resolveVoiceInferencePaths().packsRootDir, manifest.packId);
    await mkdir(packDir, { recursive: true });
    await writeFile(join(packDir, 'pack.json'), JSON.stringify(manifest), 'utf8');

    const lifecycle = createVoiceInferenceWorkerLifecycle({
      runtimeLoader: async () => ({
        warmModel: async () => {
          throw Object.assign(new Error('runtime-warm-unavailable'), { code: 'runtime_unavailable' });
        },
        synthesizeTts: async () => {
          throw new Error('not exercised');
        },
        transcribeAudio: async () => {
          throw new Error('not exercised');
        },
      }),
    });

    await expect(lifecycle.warmModelPack(manifest.packId)).rejects.toMatchObject({
      code: 'runtime_unavailable',
    });
    await expect(lifecycle.getStatus()).resolves.toMatchObject({
      serviceState: 'unavailable',
      models: [
        expect.objectContaining({
          packId: manifest.packId,
          runtimeState: 'cold',
        }),
      ],
    });
    await lifecycle.stop();
  });

  it.each([
    { kind: 'timeout', code: 'runtime_timeout', message: 'voice_inference_worker_request_timeout' },
    { kind: 'termination', code: 'runtime_unavailable', message: 'voice_inference_worker_terminated' },
  ])('does not publish a ready runtime after priming reports a fork-invalidating $kind', async ({ code, message }) => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { resolveVoiceInferencePaths } = await import('./voiceInferencePaths');
    const { manifest } = createZipformerCatalogManifest();
    const packDir = join(resolveVoiceInferencePaths().packsRootDir, manifest.packId);
    await mkdir(packDir, { recursive: true });
    await writeFile(join(packDir, 'pack.json'), JSON.stringify(manifest), 'utf8');

    const releasedPackIds: string[] = [];
    const lifecycle = createVoiceInferenceWorkerLifecycle({
      runtimeLoader: async () => ({
        warmModel: async () => {},
        primeModel: async () => {
          throw Object.assign(new Error(message), { code });
        },
        releaseModel: async ({ packId }) => {
          releasedPackIds.push(packId);
        },
        synthesizeTts: async () => {
          throw new Error('not exercised');
        },
        transcribeAudio: async () => {
          throw new Error('not exercised');
        },
      }),
    });

    await expect(lifecycle.warmModelPack(manifest.packId)).rejects.toMatchObject({
      code,
    });
    expect(releasedPackIds).toEqual([manifest.packId]);
    const status = await lifecycle.getStatus();
    expect(status.serviceState).not.toBe('ready');
    expect(status).toMatchObject({
      models: [
        expect.objectContaining({
          packId: manifest.packId,
          runtimeState: 'cold',
        }),
      ],
    });

    await lifecycle.stop();
  });

  it('publishes a ready runtime when a non-invalidating prime failure is best-effort', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { resolveVoiceInferencePaths } = await import('./voiceInferencePaths');
    const { manifest } = createZipformerCatalogManifest();
    const packDir = join(resolveVoiceInferencePaths().packsRootDir, manifest.packId);
    await mkdir(packDir, { recursive: true });
    await writeFile(join(packDir, 'pack.json'), JSON.stringify(manifest), 'utf8');

    const releasedPackIds: string[] = [];
    const runtime = {
      warmModel: async () => {},
      primeModel: async () => {
        throw new Error('best_effort_prime_failed');
      },
      releaseModel: async ({ packId }: Readonly<{ packId: string }>) => {
        releasedPackIds.push(packId);
      },
      synthesizeTts: async () => {
        throw new Error('not exercised');
      },
      transcribeAudio: async () => {
        throw new Error('not exercised');
      },
    };
    const lifecycle = createVoiceInferenceWorkerLifecycle({
      runtimeLoader: async () => runtime,
    });

    await expect(lifecycle.warmModelPack(manifest.packId)).resolves.toBeUndefined();
    expect(releasedPackIds).toEqual([]);
    await expect(lifecycle.getStatus()).resolves.toMatchObject({
      serviceState: 'ready',
      models: [
        expect.objectContaining({
          packId: manifest.packId,
          runtimeState: 'ready',
        }),
      ],
    });

    await lifecycle.stop();
    expect(releasedPackIds).toEqual([manifest.packId]);
  });

  it('lets one caller cancel a shared speech warm without cancelling its peer', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { manifest } = createZipformerCatalogManifest();
    const packDir = join(resolveVoiceInferencePaths().packsRootDir, manifest.packId);
    await mkdir(packDir, { recursive: true });
    await writeFile(join(packDir, 'pack.json'), JSON.stringify(manifest), 'utf8');

    const nativeWarmStarted = deferred<AbortSignal | null | undefined>();
    const finishNativeWarm = deferred<void>();
    const warmModel = vi.fn(async ({ signal }: { signal?: AbortSignal | null }) => {
      nativeWarmStarted.resolve(signal);
      await finishNativeWarm.promise;
    });
    const releaseModel = vi.fn(async () => {});
    const lifecycle = createVoiceInferenceWorkerLifecycle({
      perModelConcurrency: 2,
      runtimeLoader: async () => ({
        warmModel,
        releaseModel,
        synthesizeTts: async () => { throw new Error('not exercised'); },
        transcribeAudio: async () => { throw new Error('not exercised'); },
      }),
    });

    const firstLifetime = new AbortController();
    const first = lifecycle.warmModelPack(manifest.packId, firstLifetime.signal);
    const peer = lifecycle.warmModelPack(manifest.packId);
    void first.catch(() => undefined);
    void peer.catch(() => undefined);
    try {
      const nativeSignal = await nativeWarmStarted.promise;
      firstLifetime.abort();
      expect(nativeSignal?.aborted).toBe(false);
      await expect(first).rejects.toMatchObject({ code: 'cancelled' });

      finishNativeWarm.resolve();
      await expect(peer).resolves.toBeUndefined();
      expect(warmModel).toHaveBeenCalledTimes(1);
      expect(releaseModel).not.toHaveBeenCalled();
      await expect(lifecycle.getModelsStatus([manifest.packId])).resolves.toEqual([
        expect.objectContaining({ packId: manifest.packId, runtimeState: 'ready' }),
      ]);
    } finally {
      finishNativeWarm.resolve();
      await Promise.allSettled([first, peer]);
      await lifecycle.stop();
    }
  });

  it('releases a warmed runtime when priming is cancelled before publication', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { resolveVoiceInferencePaths } = await import('./voiceInferencePaths');
    const { manifest } = createZipformerCatalogManifest();
    const packDir = join(resolveVoiceInferencePaths().packsRootDir, manifest.packId);
    await mkdir(packDir, { recursive: true });
    await writeFile(join(packDir, 'pack.json'), JSON.stringify(manifest), 'utf8');

    const cancellation = new AbortController();
    let warmAttempts = 0;
    let primeAttempts = 0;
    const releasedPackIds: string[] = [];
    const lifecycle = createVoiceInferenceWorkerLifecycle({
      runtimeLoader: async () => ({
        warmModel: async () => {
          warmAttempts += 1;
        },
        primeModel: async () => {
          primeAttempts += 1;
          if (primeAttempts === 1) {
            cancellation.abort();
            throw Object.assign(new Error('prime-aborted'), { code: 'cancelled' });
          }
        },
        releaseModel: async ({ packId }) => {
          releasedPackIds.push(packId);
          if (releasedPackIds.length === 1) {
            throw new Error('release-after-prime-failed');
          }
        },
        synthesizeTts: async () => {
          throw new Error('not exercised');
        },
        transcribeAudio: async () => {
          throw new Error('not exercised');
        },
      }),
    });

    const warmFailure = await lifecycle.warmModelPack(manifest.packId, cancellation.signal)
      .then(() => null)
      .catch((error: unknown) => error);
    const failedStatus = await lifecycle.getStatus();

    expect(warmFailure).toMatchObject({ message: 'prime-aborted', code: 'cancelled' });
    expect(warmAttempts).toBe(1);
    expect(primeAttempts).toBe(1);
    expect(releasedPackIds).toEqual([manifest.packId]);
    expect(failedStatus).toMatchObject({
      serviceState: 'ready',
      models: [
        expect.objectContaining({
          packId: manifest.packId,
          runtimeState: 'cold',
        }),
      ],
    });
    expect(failedStatus.models[0]).not.toHaveProperty('loadedArtifactBytes');

    await lifecycle.warmModelPack(manifest.packId);
    expect(warmAttempts).toBe(2);
    expect(primeAttempts).toBe(2);
    expect(releasedPackIds).toEqual([manifest.packId]);
    await expect(lifecycle.getStatus()).resolves.toMatchObject({
      serviceState: 'ready',
      models: [
        expect.objectContaining({
          packId: manifest.packId,
          runtimeState: 'ready',
        }),
      ],
    });

    await lifecycle.stop();
  });

  it('releases the exact evicted runtime while retaining a replacement that serves the next inference', async () => {
    vi.useFakeTimers();
    const oldReleaseGate = deferred<void>();
    let stopLifecycle: (() => Promise<void>) | null = null;

    try {
      const homeDir = await createHomeDir();
      const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
      const { createVoiceInferenceWorkerExecution } = await import('./voiceInferenceWorker.execution');
      const { resolveVoiceInferencePaths } = await import('./voiceInferencePaths');
      const manifest: ModelPackManifest = {
        packId: KOKORO_PACK_ID,
        kind: 'tts_sherpa',
        model: 'kokoro',
        version: 'replacement-race-fixture',
        files: [{
          path: 'model.onnx',
          url: 'https://example.invalid/model.onnx',
          sha256: 'a'.repeat(64),
          sizeBytes: 4,
        }],
      };
      const packDir = join(resolveVoiceInferencePaths().packsRootDir, manifest.packId);
      await mkdir(packDir, { recursive: true });
      await writeFile(join(packDir, 'pack.json'), JSON.stringify(manifest), 'utf8');

      const oldReleaseStarted = deferred<void>();
      const replacementReleaseStarted = deferred<void>();
      const releasedRuntimeIds: string[] = [];
      const warmedRuntimeIds: string[] = [];
      const createRuntime = (runtimeId: 'old' | 'replacement') => ({
        warmModel: async () => {
          warmedRuntimeIds.push(runtimeId);
        },
        releaseModel: async () => {
          releasedRuntimeIds.push(runtimeId);
          if (runtimeId === 'old') {
            oldReleaseStarted.resolve();
            await oldReleaseGate.promise;
            return;
          }
          replacementReleaseStarted.resolve();
        },
        synthesizeTts: async () => ({
          bytes: Buffer.from(runtimeId, 'utf8'),
          output: { codec: 'wav' as const, mimeType: 'audio/wav' as const },
          name: `${runtimeId}.wav`,
        }),
        transcribeAudio: async () => ({ text: 'unused', language: null }),
      });
      const oldRuntime = createRuntime('old');
      const replacementRuntime = createRuntime('replacement');
      const runtimeLoader = vi.fn(async () => {
        const nextRuntime = [oldRuntime, replacementRuntime][warmedRuntimeIds.length];
        if (!nextRuntime) {
          throw new Error('unexpected_runtime_load');
        }
        return nextRuntime;
      });

      const lifecycle = createVoiceInferenceWorkerLifecycle({
        enforceCatalogRuntimeManifest: false,
        residencyMs: 1_000,
        runtimeLoader,
      });
      stopLifecycle = lifecycle.stop;
      const firstWarm = await lifecycle.warmRuntimeForPack(manifest.packId);
      expect(firstWarm.runtime).toBe(oldRuntime);

      const lifecycleLockEntered = deferred<void>();
      const releaseLifecycleLock = deferred<void>();
      const heldLifecycleLock = lifecycle.runLifecycleExclusive(manifest.packId, async () => {
        lifecycleLockEntered.resolve();
        await releaseLifecycleLock.promise;
      });
      await lifecycleLockEntered.promise;

      // The residency timer removes the old coordinator entry, but its asynchronous release
      // callback is deliberately queued behind this lock. A subsequent warm must therefore
      // publish a new runtime before the old callback reaches the lifecycle map.
      await vi.advanceTimersByTimeAsync(1_000);
      const replacementWarm = await lifecycle.warmRuntimeForPack(manifest.packId);
      expect(replacementWarm.runtime).toBe(replacementRuntime);
      expect(warmedRuntimeIds).toEqual(['old', 'replacement']);

      releaseLifecycleLock.resolve();
      await heldLifecycleLock;

      const releasedByEviction = await Promise.race([
        oldReleaseStarted.promise.then(() => 'old' as const),
        replacementReleaseStarted.promise.then(() => 'replacement' as const),
      ]);
      expect(releasedByEviction).toBe('old');
      await expect(lifecycle.getModelsStatus([manifest.packId])).resolves.toEqual([
        expect.objectContaining({
          packId: manifest.packId,
          runtimeState: 'ready',
          loadedArtifactBytes: 4,
        }),
      ]);

      oldReleaseGate.resolve();
      const execution = createVoiceInferenceWorkerExecution({ lifecycle });
      const synthesized = await execution.synthesizeTts({
        requestId: 'replacement-runtime-inference',
        text: 'hello',
        packId: manifest.packId,
        voiceId: null,
        speed: null,
        output: { codec: 'wav', mimeType: 'audio/wav' },
      });
      expect(Buffer.from(synthesized.bytes).toString('utf8')).toBe('replacement');
      expect(releasedRuntimeIds).toEqual(['old']);

      await lifecycle.stop();
      stopLifecycle = null;
      expect(releasedRuntimeIds).toEqual(['old', 'replacement']);
    } finally {
      oldReleaseGate.resolve();
      await stopLifecycle?.();
      vi.useRealTimers();
    }
  });

  it.each([1, 4])('projects only the selected plugin at speech admission with %i installed plugins', async (pluginCount) => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    for (let index = 1; index < pluginCount; index += 1) {
      await createInstalledPublicPack(homeDir, 'unrelated', `acme.unrelated-${index}`);
    }
    const { publicModelPacks, key } = await createInstalledPublicPack(homeDir, 'selected');
    const { manifest } = createZipformerCatalogManifest();
    await serveModelPackManifest(manifest);
    const lifecycle = createVoiceInferenceWorkerLifecycle({
      publicModelPacks,
      runtimeLoader: async () => ({
        warmModel: async () => undefined,
        synthesizeTts: async () => { throw new Error('not exercised'); },
        transcribeAudio: async () => { throw new Error('not exercised'); },
      }),
    });
    const reads = vi.mocked(readFile);
    const pluginProjections = () => reads.mock.calls.filter(([path]) => (
      String(path).endsWith(join('.happier-plugin', 'plugin.json'))
    )).length;
    try {
      await lifecycle.installModel({ packId: ZIPFORMER_PACK_ID });
      for (let admission = 0; admission < 2; admission += 1) {
        reads.mockClear();
        await lifecycle.warmModelPack(ZIPFORMER_PACK_ID);
        expect.soft(pluginProjections(), 'built-in admission').toBe(0);
        reads.mockClear();
        await lifecycle.warmModelPack(key);
        // VD-01: only the first admission resolves the installed plugin.
        expect.soft(pluginProjections(), 'plugin-pack admission').toBe(admission === 0 ? 1 : 0);
      }
      // A real enablement change still reaches the next exact read.
      const { createPluginRegistryStateStore } = await import('@/plugins/store/registry/currentState');
      await createPluginRegistryStateStore({ happyHomeDir: homeDir, runtimeLifecycle: VOICE_MODEL_PACK_TEST_RUNTIME_LIFECYCLE })
        .setEnabled('acme.voice', false);
      await expect(publicModelPacks.resolve(key)).resolves.toMatchObject({ descriptor: { loadable: false } });
    } finally {
      await lifecycle.stop();
      reads.mockClear();
    }
  });

  it('retires an idle sibling pack while another pack finishes its admitted use after plugin disable', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { publicModelPacks, key, siblingKey, reload } = await createInstalledPublicPack(
      homeDir, 'active-pack', 'acme.voice', false, 'idle-pack',
    );
    if (!siblingKey) throw new Error('expected two plugin packs');
    const released: string[] = [];
    const lifecycle = createVoiceInferenceWorkerLifecycle({
      publicModelPacks,
      runtimeLoader: async () => ({
        warmModel: async () => undefined,
        releaseModel: async ({ packId }) => { released.push(packId); },
        synthesizeTts: async () => { throw new Error('unused synthesis'); },
        transcribeAudio: async () => { throw new Error('unused recognition'); },
      }),
    });
    const admitted = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    let activeUse: Promise<void> | undefined;
    try {
      await lifecycle.warmModelPack(key);
      await lifecycle.warmModelPack(siblingKey);
      activeUse = lifecycle.runWithModelLease(key, async () => {
        admitted.resolve();
        await finish.promise;
      });
      await admitted.promise;
      const { createPluginRegistryStateStore } = await import('@/plugins/store/registry/currentState');
      await createPluginRegistryStateStore({ happyHomeDir: homeDir, runtimeLifecycle: VOICE_MODEL_PACK_TEST_RUNTIME_LIFECYCLE })
        .setEnabled('acme.voice', false);
      await reload();

      await vi.waitFor(() => expect(released).toEqual([siblingKey]));
      finish.resolve();
      await activeUse;
      await vi.waitFor(() => expect(released).toEqual([siblingKey, key]));
    } finally {
      finish.resolve();
      await activeUse;
      await lifecycle.stop();
    }
  });

  it('installs current plugin model bytes when a previous plugin version left a pack on disk', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { publicModelPacks, key, updatePlugin } = await createInstalledPublicPack(homeDir, 'updated');
    const lifecycle = createVoiceInferenceWorkerLifecycle({ publicModelPacks });
    try {
      const before = await publicModelPacks.resolve(key);
      if (!before?.installedMetadata) throw new Error('expected a previously installed pack');
      await updatePlugin('9.9.9');
      const stale = await publicModelPacks.resolve(key);
      expect(stale?.installedMetadata?.pluginVersion).toBe(before.installedMetadata.pluginVersion);
      expect(stale?.descriptor).toMatchObject({
        installable: true, loadable: false, lifecycleReason: 'plugin_version_changed',
      });

      await expect.soft(lifecycle.getModelsStatus([key])).resolves.toMatchObject([
        { packId: key, installState: 'not_installed' },
      ]);
      await expect.soft(lifecycle.getModelsStatus(null)).resolves.toEqual(expect.arrayContaining([
        expect.objectContaining({ packId: key, installState: 'not_installed' }),
      ]));
      await expect(lifecycle.installModel({ packId: key, ifMissing: true })).resolves.toMatchObject({ installState: 'installed' });
      await expect(publicModelPacks.resolve(key)).resolves.toMatchObject({
        installedMetadata: { pluginVersion: '9.9.9' }, descriptor: { loadable: true },
      });
    } finally {
      await lifecycle.stop();
    }
  });

  it('warms an admitted public pack without rehashing on repeated requests', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { publicModelPacks, key } = await createInstalledPublicPack(homeDir, 'warm-read');
    const streamFile = vi.mocked(createReadStream).mockClear();
    vi.mocked(readFile).mockClear();
    let warmCalls = 0;
    const lifecycle = createVoiceInferenceWorkerLifecycle({
      publicModelPacks,
      runtimeLoader: async () => ({
        warmModel: async () => { warmCalls += 1; },
        synthesizeTts: async () => { throw new Error('not exercised'); },
        transcribeAudio: async () => { throw new Error('not exercised'); },
      }),
    });
    try {
      for (let request = 0; request < 11; request += 1) {
        await lifecycle.warmModelPack(key);
        expect(streamFile).not.toHaveBeenCalled();
      }
      expect(warmCalls).toBe(1);
      expect(vi.mocked(readFile).mock.calls.filter(([path]) => String(path).endsWith('pack.json'))).toHaveLength(1);
      await lifecycle.stop();
      expect(streamFile).not.toHaveBeenCalled();
    } finally {
      await lifecycle.stop();
      streamFile.mockClear();
    }
  });

  it('retires a warmed public runtime when its owning plugin generation reloads', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { publicModelPacks, key, reload } = await createInstalledPublicPack(homeDir, 'english-small');
    let invalidate: ((changedPluginIds: readonly string[]) => void) | null = null;
    const releaseModel = vi.fn(async () => {});
    const listPublicEntries = vi.fn(() => publicModelPacks.list());
    const resolvePublicEntry = vi.fn((candidate: string) => publicModelPacks.resolve(candidate));
    const subscribeInvalidations = publicModelPacks.subscribeInvalidations!;
    const lifecycle = createVoiceInferenceWorkerLifecycle({
      publicModelPacks: {
        ...publicModelPacks,
        list: listPublicEntries,
        resolve: resolvePublicEntry,
        // Observe the real subscription while retaining explicit control over reload timing.
        subscribeInvalidations: (listener) => {
          invalidate = listener;
          const unsubscribe = subscribeInvalidations(listener);
          return () => { invalidate = null; unsubscribe(); };
        },
      },
      runtimeLoader: async () => ({
        warmModel: async () => {},
        releaseModel,
        synthesizeTts: async () => { throw new Error('not exercised'); },
        transcribeAudio: async () => { throw new Error('not exercised'); },
      }),
    });

    await lifecycle.warmModelPack(key);
    listPublicEntries.mockClear();
    resolvePublicEntry.mockClear();
    await expect(lifecycle.getModelsStatus([key])).resolves.toEqual([
      expect.objectContaining({
        runtimeState: 'ready',
        voices: [
          { id: 'calm', title: 'Calm', sid: 4 },
          { id: 'bright', title: 'Bright', subtitle: 'English', sid: 7 },
        ],
        defaultVoiceId: 'bright',
      }),
    ]);
    expect(listPublicEntries).toHaveBeenCalledTimes(1);
    expect(resolvePublicEntry).not.toHaveBeenCalled();

    expect(invalidate).not.toBeNull();
    await reload();
    await vi.waitFor(() => expect(releaseModel).toHaveBeenCalledTimes(1));
    await expect(lifecycle.getModelsStatus([key])).resolves.toEqual([
      expect.objectContaining({ runtimeState: 'cold' }),
    ]);

    await lifecycle.warmModelPack(key);
    expect(releaseModel).toHaveBeenCalledTimes(1);
    await lifecycle.stop();
    expect(releaseModel).toHaveBeenCalledTimes(2);
  });

  it('rejects a public descriptor that resolves after its plugin was invalidated', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { publicModelPacks, key, reload } = await createInstalledPublicPack(homeDir, 'deferred');
    const deferredResolve = deferred<void>();
    const resolutionEntered = deferred<void>();
    const originalResolve = publicModelPacks.resolve;
    const resolve = vi.fn(async (candidate: string) => {
      const entry = await originalResolve(candidate);
      resolutionEntered.resolve();
      await deferredResolve.promise;
      return entry;
    });
    let invalidate: ((changedPluginIds: readonly string[]) => void) | null = null;
    const subscribeInvalidations = publicModelPacks.subscribeInvalidations!;
    const warmModel = vi.fn(async () => {});
    const runtimeLoader = vi.fn(async () => ({
      warmModel,
      releaseModel: vi.fn(async () => {}),
      synthesizeTts: async () => { throw new Error('not exercised'); },
      transcribeAudio: async () => { throw new Error('not exercised'); },
    }));
    const lifecycle = createVoiceInferenceWorkerLifecycle({
      publicModelPacks: {
        ...publicModelPacks,
        resolve,
        subscribeInvalidations: (listener) => {
          invalidate = listener;
          const unsubscribe = subscribeInvalidations(listener);
          return () => { invalidate = null; unsubscribe(); };
        },
      },
      runtimeLoader,
    });

    const warming = lifecycle.warmModelPack(key);
    await resolutionEntered.promise;
    await vi.waitFor(() => expect(resolve).toHaveBeenCalledWith(key));
    expect(invalidate).not.toBeNull();
    await reload();
    deferredResolve.resolve();

    await expect(warming).rejects.toMatchObject({
      code: 'runtime_unavailable',
      message: 'voice_inference_public_pack_generation_stale',
    });
    expect(runtimeLoader).not.toHaveBeenCalled();
    expect(warmModel).not.toHaveBeenCalled();
    await expect(lifecycle.getModelsStatus([key])).resolves.toEqual([
      expect.objectContaining({ packId: key, runtimeState: 'cold' }),
    ]);
    await lifecycle.stop();
  });

  it('aborts a public warm during daemon stop and rejects a late native success before readiness publication', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { resolveVoiceInferencePaths } = await import('./voiceInferencePaths');
    const { manifest } = createZipformerCatalogManifest();
    const packDir = join(resolveVoiceInferencePaths().packsRootDir, manifest.packId);
    await mkdir(packDir, { recursive: true });
    await writeFile(join(packDir, 'pack.json'), JSON.stringify(manifest), 'utf8');

    const warmStarted = deferred<void>();
    const allowIgnoredNativeWarmToReturn = deferred<void>();
    let observedWarmSignal: AbortSignal | null = null;
    let releaseCalls = 0;
    const lifecycle = createVoiceInferenceWorkerLifecycle({
      runtimeLoader: async () => ({
        warmModel: async ({ signal }) => {
          observedWarmSignal = signal ?? null;
          warmStarted.resolve();
          await Promise.race([
            allowIgnoredNativeWarmToReturn.promise,
            new Promise<void>((resolve) => {
              if (signal?.aborted) {
                resolve();
                return;
              }
              signal?.addEventListener('abort', () => resolve(), { once: true });
            }),
          ]);
          // This deliberately reports normal completion after cancellation, like a synchronous
          // native call that only observes its signal after returning to JavaScript.
        },
        releaseModel: async () => {
          releaseCalls += 1;
        },
        synthesizeTts: async () => {
          throw new Error('not exercised');
        },
        transcribeAudio: async () => {
          throw new Error('not exercised');
        },
      }),
    });

    const warming = lifecycle.warmModelPack(manifest.packId);
    // Stop intentionally races the caller's await below. Attach a handler now so the expected
    // cancellation cannot be reported as unhandled between the stop and that assertion.
    void warming.catch(() => undefined);
    let stopPromise: Promise<void> | null = null;
    try {
      await warmStarted.promise;
      stopPromise = lifecycle.stop();

      await expect(Promise.race([
        stopPromise.then(() => 'stopped' as const),
        new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 50)),
      ])).resolves.toBe('stopped');
      expect(observedWarmSignal).not.toBeNull();
      expect(observedWarmSignal!.aborted).toBe(true);
      await expect(warming).rejects.toMatchObject({ code: 'cancelled' });
      expect(releaseCalls).toBe(1);
      await expect(lifecycle.getStatus()).resolves.toMatchObject({
        models: [expect.objectContaining({ packId: manifest.packId, runtimeState: 'cold' })],
      });
    } finally {
      // Keep the valid RED cleanup bounded: before the stop signal reaches public warm, this
      // models the native call eventually returning so the test leaves no lifecycle lock behind.
      allowIgnoredNativeWarmToReturn.resolve();
      await warming.catch(() => undefined);
      await stopPromise?.catch(() => undefined);
      await lifecycle.stop().catch(() => undefined);
    }
  });

  it('waits for native warm rollback on every stop and refuses a later warm', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { manifest } = createZipformerCatalogManifest();
    const packDir = join(resolveVoiceInferencePaths().packsRootDir, manifest.packId);
    await mkdir(packDir, { recursive: true });
    await writeFile(join(packDir, 'pack.json'), JSON.stringify(manifest), 'utf8');

    const nativeWarmStarted = deferred<void>();
    const finishNativeWarm = deferred<void>();
    const nativeReleaseStarted = deferred<void>();
    const finishNativeRelease = deferred<void>();
    const warmModel = vi.fn(async () => {
      nativeWarmStarted.resolve();
      // The native recogniser can return success after cancellation.
      await finishNativeWarm.promise;
    });
    const releaseModel = vi.fn(async () => {
      nativeReleaseStarted.resolve();
      await finishNativeRelease.promise;
    });
    const lifecycle = createVoiceInferenceWorkerLifecycle({
      runtimeLoader: async () => ({
        warmModel,
        releaseModel,
        synthesizeTts: async () => { throw new Error('not exercised'); },
        transcribeAudio: async () => { throw new Error('not exercised'); },
      }),
    });

    const warming = lifecycle.warmModelPack(manifest.packId);
    void warming.catch(() => undefined);
    const completedStops: string[] = [];
    let firstStop: Promise<void> | undefined;
    let secondStop: Promise<void> | undefined;
    try {
      await nativeWarmStarted.promise;
      firstStop = lifecycle.stop().then(() => { completedStops.push('first'); });
      finishNativeWarm.resolve();
      await nativeReleaseStarted.promise;
      secondStop = lifecycle.stop().then(() => { completedStops.push('second'); });
      await Promise.resolve();
      expect(completedStops).toEqual([]);

      finishNativeRelease.resolve();
      await Promise.all([firstStop, secondStop]);
      await expect(warming).rejects.toMatchObject({ code: 'cancelled' });
      await expect(lifecycle.getModelsStatus([manifest.packId])).resolves.toEqual([
        expect.objectContaining({ packId: manifest.packId, runtimeState: 'cold' }),
      ]);
      await expect(lifecycle.warmModelPack(manifest.packId)).rejects.toMatchObject({ code: 'cancelled' });
      expect(warmModel).toHaveBeenCalledTimes(1);
      expect(releaseModel).toHaveBeenCalledTimes(1);
    } finally {
      finishNativeWarm.resolve();
      finishNativeRelease.resolve();
      await Promise.allSettled([warming, firstStop, secondStop]);
      await lifecycle.stop();
    }
  });

  it('waits for the active install at Stop after the queued caller cancels', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { manifest } = createZipformerCatalogManifest();
    const enteredInstall = deferred<void>();
    const activeAborted = deferred<void>();
    const finishInstall = deferred<void>();
    const lifecycle = createVoiceInferenceWorkerLifecycle({
      installerOps: {
        fetchManifest: async ({ signal }) => {
          enteredInstall.resolve();
          signal?.addEventListener('abort', () => activeAborted.resolve(), { once: true });
          // The installer still owns its cleanup after observing daemon cancellation.
          await finishInstall.promise;
          signal?.throwIfAborted();
          return manifest;
        },
      },
    });

    const active = lifecycle.installModel({ packId: manifest.packId });
    void active.catch(() => undefined);
    const queuedLifetime = new AbortController();
    let stopped = false;
    try {
      await enteredInstall.promise;
      const queued = lifecycle.installModel({ packId: manifest.packId, signal: queuedLifetime.signal });
      // Recovery has settled. Let the second install reach the held lifecycle lock.
      await new Promise<void>(resolve => setImmediate(resolve));
      queuedLifetime.abort();
      await expect(queued).rejects.toMatchObject({ code: 'cancelled' });

      const stop = lifecycle.stop().then(() => { stopped = true; });
      await activeAborted.promise;
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(stopped).toBe(false);

      finishInstall.resolve();
      await expect(active).rejects.toMatchObject({ name: 'AbortError' });
      await stop;
    } finally {
      finishInstall.resolve();
      await lifecycle.stop();
      await active.catch(() => undefined);
    }
  });

  it('aborts an in-flight model-pack install so stop does not wait behind the lifecycle lock', async () => {
    const homeDir = await createHomeDir();
    const { createVoiceInferenceWorkerLifecycle } = await importLifecycleModuleForHome(homeDir);
    const { manifest } = createZipformerCatalogManifest();
    const installStarted = deferred<void>();
    const downloadClosed = deferred<void>();
    await serveModelPackManifest(manifest, (_request, response) => {
      response.once('close', () => downloadClosed.resolve());
      installStarted.resolve();
    });
    const lifecycle = createVoiceInferenceWorkerLifecycle();

    const installPromise = lifecycle.installModel({ packId: manifest.packId });
    // Observe rejection before Stop aborts the actual HTTP download.
    const installFailure = installPromise.then(() => undefined, (error: unknown) => error);
    await installStarted.promise;

    await Promise.all([lifecycle.stop(), downloadClosed.promise]);
    expect(await installFailure).toMatchObject({ name: 'ModelPackInstallError', message: 'aborted' });
    const { resolveVoiceInferencePaths } = await import('./voiceInferencePaths');
    await expect(readFile(join(resolveVoiceInferencePaths().packsRootDir, manifest.packId, 'pack.json')))
      .rejects.toMatchObject({ code: 'ENOENT' });
  });
});
