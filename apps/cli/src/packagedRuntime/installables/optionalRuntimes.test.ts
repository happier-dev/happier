import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as tar from 'tar';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const boundary = vi.hoisted(() => ({
  home: '',
  publicKey: '',
  release: { assets: [] as Array<{ name: string; browser_download_url: string }> },
  requests: [] as string[],
  runtimeProbes: 0,
  runtimeDiscovery: null as ((path: string) => Promise<void>) | null,
  offline: false,
  withoutBundledIroh: false,
  irohArchive: null as Buffer | null,
  irohArchiveRequests: 0,
  releaseWait: null as Promise<void> | null,
  server: null as Server | null,
  homeServerIdentityId: null as string | null,
}));

// Configuration and signing authority are external boundaries. A real loopback
// release server keeps HTTP parsing, resolution and verification on the real path.
// Resolution, signature verification, extraction, promotion and capability logic stay real.
vi.mock('@/configuration', () => ({
  configuration: {
    get happyHomeDir() { return boundary.home; },
    get logsDir() { return join(boundary.home, 'logs'); },
    get settingsFile() { return join(boundary.home, 'settings.json'); },
    get serversDir() { return join(boundary.home, 'servers'); },
    get activeServerDir() { return join(boundary.home, 'servers', 'fixture'); },
    activeServerId: 'fixture',
    serverUrl: 'https://iroh-installed.invalid',
    apiServerUrl: 'https://iroh-installed.invalid',
    webappUrl: 'https://iroh-installed.invalid',
    readHomeClientCertificateForUrl: () => undefined,
    organizationPolicy: { status: 'absent' },
    buildDefaultProfile: { home: null },
    currentCliVersion: '0.2.13-dev.6',
    publicReleaseRing: 'publicdev',
    isDaemonProcess: false,
    memoryMaxTranscriptWindowMessages: 500,
  },
}));
vi.mock('@happier-dev/release-runtime/minisign', async (importOriginal) => ({
  ...await importOriginal<typeof import('@happier-dev/release-runtime/minisign')>(),
  get DEFAULT_MINISIGN_PUBLIC_KEY() { return boundary.publicKey; },
}));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    existsSync: (path: Parameters<typeof actual.existsSync>[0]) =>
      String(path).replaceAll('\\', '/').includes('/tools/unpacked/difft')
        || (boundary.withoutBundledIroh && /happier-iroh-native-lifecycle\..+\.node$/.test(String(path)))
        ? false : actual.existsSync(path),
  };
});
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, async access(path: Parameters<typeof actual.access>[0], mode?: number) {
    await boundary.runtimeDiscovery?.(String(path));
    return actual.access(path, mode);
  } };
});
// Source dependency resolution is an OS/module-installation boundary. Keep the
// runtime-authority resolver real, with an isolated installed dependency tree.
vi.mock('node:module', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:module')>();
  return {
    ...actual,
    createRequire: (filename: Parameters<typeof actual.createRequire>[0]) => {
      if (String(filename).replaceAll('\\', '/').endsWith('/apps/cli/package.json')) {
        boundary.runtimeProbes += 1;
        return actual.createRequire(join(boundary.home, 'source', 'package.json'));
      }
      const require = actual.createRequire(filename);
      if (boundary.withoutBundledIroh && /happier-iroh-native-lifecycle\..+\.node$/.test(String(filename))) {
        // The addon is absent from the npm package. The installed component
        // uses the same native loader with its own physical file.
        return new Proxy(require, {
          apply: () => require(join(boundary.home, 'missing-packaged-addon.node')),
        });
      }
      return require;
    },
  };
});

import { createInstallableCapabilitiesFromContributions } from '@/capabilities/registry/installables';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { ensureInstalledFirstPartyComponent } from '@happier-dev/cli-common/firstPartyRuntime';
import { HomeConnectionDescriptorV1Schema, INSTALLABLE_KEYS } from '@happier-dev/protocol';
import { ensureOptionalRuntime, resolveInstalledOptionalRuntime } from './optionalRuntimes';
import * as optionalRuntimes from './optionalRuntimes';
import { createFeatureExtractionPipelineWithFallback } from '@/daemon/memory/deepIndex/embeddings/createLocalTransformersEmbeddingsProvider';
import { resolveFirstPartyManagedProviderRuntimeExecutable } from '@/providers/lifecycle/resolveManagedProviderRuntimeLaunch';
import { registerDifftasticHandler } from '@/rpc/handlers/difftastic';
import { setActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { accountSettingsParse } from '@happier-dev/protocol';
import { loadIrohNodeNativeAtPath, resolveIrohNodeAddonPath, SUPPORTED_IROH_NODE_TARGETS } from '@happier-dev/iroh-native/node';
import { resolveEmbeddingsProvider } from '@/daemon/memory/deepIndex/embeddings/resolveEmbeddingsProvider';
import { resolveOperationalMemoryEmbeddingsSettings } from '@/daemon/memory/resolveOperationalMemoryEmbeddingsSettings';
import { prepareDaemonMachineIrohRuntime } from '@/daemon/startup/prepareDaemonMachineIrohRuntime';
import { trimCliProcessAllocator } from './resolveCliIrohNative';
import { createDaemonMachineIrohRuntime } from '@/daemon/peer/iroh/daemonMachineIrohRuntime';
import { acquireTerminalAuthEnrollmentRuntime } from '@/auth/terminalAuthEnrollmentRuntime';
import { runWithRunnerHomeTransport } from '@/api/connection/runWithRunnerHomeTransport';
import { fetchWithConfiguredHomeTransport } from '@/utils/proxy/resolveHomeTransportForUrl';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { updateSettings } from '@/persistence';
import { createMinisignTestSigner } from '../../../../../scripts/testing/releaseArtifactFixtures.mjs';

function publishAccountSettings(
  settings = accountSettingsParse({}),
  source: 'network' | 'cache' | 'none' = 'cache',
) {
  setActiveAccountSettingsSnapshot({
    source,
    loadedAtMs: Date.now(),
    settingsVersion: 1,
    settingsSecretsReadKeys: [],
    settings,
  });
}

async function memoryCapability() {
  const installableDepCapabilities = await createInstallableCapabilitiesFromContributions({
    installables: getResolvedContributionRegistry().managedDependencies,
  });
  const capability = installableDepCapabilities.find((candidate) => candidate.descriptor.id === 'dep.local-embeddings');
  expect(capability, 'Local embeddings must expose explicit installation for offline preparation').toBeDefined();
  return capability!;
}

async function voiceCapability() {
  const installableDepCapabilities = await createInstallableCapabilitiesFromContributions({
    installables: getResolvedContributionRegistry().managedDependencies,
  });
  const capability = installableDepCapabilities.find((candidate) => candidate.descriptor.id === 'dep.local-voice-runtime');
  expect(capability, 'On-device voice must expose explicit installation for offline preparation').toBeDefined();
  return capability!;
}

const nativeFixtures = {
  difftastic: { entry: 'difft', output: 'Difftastic acquired fixture' },
  ripgrep: { entry: 'rg', output: 'ripgrep acquired fixture' },
  zellij: { entry: 'zellij', output: 'zellij 0.44.3 acquired fixture' },
  'cliproxyapi-managed': { entry: 'happier-cliproxyapi-managed', output: 'gateway acquired fixture' },
} as const;

const irohFixturePath = process.env.HAPPIER_TEST_IROH_NODE_ADDON_PATH?.trim()
  || (SUPPORTED_IROH_NODE_TARGETS.some(target => target === `${process.platform}-${process.arch}`)
    ? resolveIrohNodeAddonPath() : undefined);
const irohFixture = irohFixturePath ? await readFile(irohFixturePath).catch((error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT' && !process.env.HAPPIER_TEST_IROH_NODE_ADDON_PATH?.trim()) return null;
  throw error;
}) : null;

async function prepareSignedOptionalRelease(kind: 'memory' | 'voice' | 'iroh-native' | keyof typeof nativeFixtures = 'memory') {
  const root = join(boundary.home, 'fixture', kind);
  const entryName = kind === 'memory'
    ? 'node_modules/@huggingface/transformers/dist/transformers.node.mjs'
    : kind === 'voice'
      ? 'node_modules/sherpa-onnx-node/sherpa-onnx.js'
      : kind === 'iroh-native' ? 'happier-iroh-native-lifecycle.node'
        : nativeFixtures[kind].entry + (process.platform === 'win32' ? '.exe' : '');
  const entry = join(root, entryName);
  await mkdir(dirname(entry), { recursive: true });
  await writeFile(entry, kind === 'memory'
    ? 'export const env = {}; export function pipeline() { return async () => ({ data: new Float32Array([1, 0]), dims: [1, 2] }); }\n'
    : kind === 'voice'
      ? 'module.exports = { OnlineRecognizer: class OnlineRecognizer {} };\n'
      : kind === 'iroh-native' ? irohFixture!
        : `#!/bin/sh\nprintf "${nativeFixtures[kind].output}\\n"\n`);
  await chmod(entry, kind === 'iroh-native' ? 0o644 : 0o755);
  const chunks: Buffer[] = [];
  for await (const chunk of tar.c({ cwd: dirname(root), gzip: true }, [kind])) chunks.push(Buffer.from(chunk));
  const bytes = Buffer.concat(chunks);
  const os = process.platform === 'win32' ? 'windows' : process.platform;
  const product = kind === 'memory'
    ? 'happier-memory-runtime'
    : kind === 'voice'
      ? 'happier-voice-runtime'
      : `happier-${kind}`;
  const version = '0.2.13-dev.6';
  const archiveName = `${product}-v${version}-${os}-${process.arch}.tar.gz`;
  const checksumName = `checksums-${product}-v${version}.txt`;
  const checksums = `${createHash('sha256').update(bytes).digest('hex')}  ${archiveName}\n`;
  const signer = createMinisignTestSigner();
  boundary.publicKey = signer.publicKeyFile;
  const signedFile = signer.sign(checksums);
  const asset = (name: string, content: Buffer | string) => ({
    name,
    browser_download_url: `data:application/octet-stream;base64,${Buffer.from(content).toString('base64')}`,
  });
  const archive = kind === 'iroh-native' ? {
    name: archiveName,
    browser_download_url: `${process.env.HAPPIER_FIRST_PARTY_RELEASE_API_BASE_URL}/iroh-archive`,
  } : asset(archiveName, bytes);
  if (kind === 'iroh-native') boundary.irohArchive = bytes;
  boundary.release = { assets: [archive, asset(checksumName, checksums), asset(`${checksumName}.minisig2`, signedFile)] };
}

beforeEach(async () => {
  boundary.home = await mkdtemp(join(tmpdir(), 'happier-optional-runtime-'));
  boundary.requests = [];
  boundary.runtimeProbes = 0;
  boundary.offline = false;
  boundary.withoutBundledIroh = false;
  boundary.irohArchive = null;
  boundary.irohArchiveRequests = 0;
  boundary.releaseWait = null;
  boundary.homeServerIdentityId = null;
  vi.stubEnv('HAPPIER_HOME_DIR', boundary.home);
  vi.stubEnv('NODE_ENV', 'development');
  boundary.server = createServer(async (request, response) => {
    if (request.url === '/v1/features' && boundary.homeServerIdentityId) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ features: {}, capabilities: {
        ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: boundary.homeServerIdentityId },
      } }));
      return;
    }
    if (request.url === '/iroh-archive' && boundary.irohArchive) {
      boundary.irohArchiveRequests += 1;
      response.end(boundary.irohArchive);
      return;
    }
    boundary.requests.push(request.url ?? '');
    await boundary.releaseWait;
    response.writeHead(boundary.offline ? 400 : 200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(boundary.release));
  });
  await new Promise<void>(resolve => boundary.server!.listen(0, '127.0.0.1', resolve));
  const address = boundary.server.address();
  if (!address || typeof address === 'string') throw new Error('Missing loopback release server port');
  vi.stubEnv('HAPPIER_FIRST_PARTY_RELEASE_API_BASE_URL', `http://127.0.0.1:${address.port}`);
  await mkdir(join(boundary.home, 'source'), { recursive: true });
  await writeFile(join(boundary.home, 'source', 'package.json'), '{}');
  await prepareSignedOptionalRelease();
  const registrationDir = join(boundary.home, 'servers', 'fixture');
  await mkdir(registrationDir, { recursive: true });
  await writeFile(join(registrationDir, 'machine-registration.json'), JSON.stringify({ machineId: 'fixture-machine' }));
});

afterEach(async () => {
  if (boundary.server) await new Promise<void>((resolve, reject) => boundary.server!.close(error => error ? reject(error) : resolve()));
  boundary.server = null;
  await rm(boundary.home, { recursive: true, force: true });
  vi.unstubAllEnvs();
  resetActiveAccountSettingsSnapshotForTests();
});

describe.skipIf(!irohFixture)('Iroh native addon at daemon startup', () => {
  const observeInstallCompletion = (onCompletion: (message: string) => void) =>
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      const message = String(chunk);
      if (/try again when online|restart the daemon/i.test(message)) onCompletion(message);
      return true;
    });

  const start = (homeDescriptor?: Parameters<typeof prepareDaemonMachineIrohRuntime>[0]['homeDescriptor']) => prepareDaemonMachineIrohRuntime({
    applicationCarrierEligibility: 'automatic',
    homeDescriptor,
    readRuntimeOptions: () => ({ happyHomeDir: boundary.home, identity: 'ephemeral',
      relayConfig: { relayPolicy: 'disabled', relayUrls: [] } }),
  });

  it('waits for the addon on the first start of a Home that only Iroh reaches', async () => {
    boundary.withoutBundledIroh = true;
    await prepareSignedOptionalRelease('iroh-native');
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const runtime = await start({ endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }] });
      try {
        expect(runtime).toMatchObject({ available: true });
      } finally {
        await runtime?.shutdown();
      }
    } finally {
      stderr.mockRestore();
    }
  });

  it('settles startup while the signed release is pending and loads the addon on restart', async () => {
    boundary.withoutBundledIroh = true;
    await prepareSignedOptionalRelease('iroh-native');
    const release = Promise.withResolvers<void>();
    boundary.releaseWait = release.promise;
    const installation = Promise.withResolvers<string>();
    const stderr = observeInstallCompletion(installation.resolve);
    try {
      expect(await start()).toMatchObject({ available: false, reason: 'native_unavailable' });
      await vi.waitFor(() => expect(boundary.requests).toHaveLength(1));
      release.resolve();
      expect(await installation.promise).toMatch(/restart the daemon/i);
      const runtime = await start();
      try {
        expect(runtime).toMatchObject({ available: true });
        expect(boundary.requests).toHaveLength(1);
        expect(boundary.irohArchiveRequests).toBe(1);
        const installed = await resolveInstalledOptionalRuntime(INSTALLABLE_KEYS.IROH_NATIVE);
        expect(createHash('sha256').update(await readFile(installed!)).digest('hex'))
          .toBe(createHash('sha256').update(irohFixture!).digest('hex'));
        expect(stderr.mock.calls.filter(([line]) => line === 'fetching iroh-native\n')).toHaveLength(1);
      } finally {
        await runtime?.shutdown();
      }
    } finally {
      release.resolve();
      stderr.mockRestore();
    }
  });

  it.skipIf(process.platform !== 'linux')('gives unused memory back through the downloaded addon', async () => {
    boundary.withoutBundledIroh = true;
    expect(await trimCliProcessAllocator()).toBe(false);
    await prepareSignedOptionalRelease('iroh-native');
    const installed = await ensureOptionalRuntime(INSTALLABLE_KEYS.IROH_NATIVE);
    await trimCliProcessAllocator();
    const report = process.report.getReport() as unknown as { sharedObjects: string[] };
    expect(report.sharedObjects).toContain(await realpath(installed));
  });

  it('keeps the standard carrier available offline and retries acquisition on next use', async () => {
    boundary.withoutBundledIroh = true;
    boundary.offline = true;
    await prepareSignedOptionalRelease('iroh-native');
    const failed = Promise.withResolvers<string>();
    const retried = Promise.withResolvers<string>();
    let completion = failed;
    const stderr = observeInstallCompletion((message) => completion.resolve(message));
    try {
      expect(await start()).toMatchObject({ available: false, reason: 'native_unavailable' });
      expect(await failed.promise).toMatch(/try again when online/i);
      const failedRequests = boundary.requests.length;
      expect(failedRequests).toBeGreaterThan(0);
      completion = retried;
      boundary.offline = false;
      expect(await start()).toMatchObject({ available: false, reason: 'native_unavailable' });
      expect(await retried.promise).toMatch(/restart the daemon/i);
      expect(boundary.requests).toHaveLength(failedRequests + 1);
    } finally {
      stderr.mockRestore();
    }
  });
});

describe.skipIf(!irohFixture)('Iroh native addon for a selected carrier', () => {
  const installIroh = async () => {
    boundary.withoutBundledIroh = true;
    await prepareSignedOptionalRelease('iroh-native');
    const installed = await ensureOptionalRuntime(INSTALLABLE_KEYS.IROH_NATIVE);
    boundary.offline = true;
    return installed;
  };

  it('starts a finite Machine endpoint from the installed addon while offline', async () => {
    await installIroh();
    const runtime = await createDaemonMachineIrohRuntime({
      happyHomeDir: boundary.home, identity: 'ephemeral',
      relayConfig: { relayPolicy: 'disabled', relayUrls: [] },
    });
    try {
      expect(runtime).toMatchObject({ available: true, endpoint: { endpointId: expect.stringMatching(/^[a-f0-9]{64}$/) } });
      expect(boundary.irohArchiveRequests).toBe(1);
    } finally {
      await runtime.shutdown();
    }
  });

  it.each(['runner', 'enrollment'] as const)('opens a %s Home tunnel from the installed addon while offline', async (caller) => {
    const installed = await installIroh();
    const loaded = loadIrohNodeNativeAtPath(installed);
    if (!loaded.available) throw new Error(loaded.message);
    vi.stubEnv('HAPPIER_HOME_CARRIER_POLICY', 'automatic');
    vi.stubEnv('HAPPIER_IROH_RELAY_POLICY', 'disabled');
    const address = boundary.server?.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback Home port');
    const endpoint = await loaded.native.createEndpoint({ relayPolicy: 'disabled', capProfile: 'homeInteractive' });
    try {
      await loaded.native.startHomeAcceptor({ endpointHandle: endpoint.endpointHandle, targetPort: address.port });
      const status = await loaded.native.getEndpointStatus(endpoint.endpointHandle);
      if (!status?.directAddresses.length) throw new Error('Home fixture did not publish a direct address');
      boundary.homeServerIdentityId = 'srv_iroh_installed';
      const descriptor = HomeConnectionDescriptorV1Schema.parse({
        v: 1, revision: 1, homeServerIdentityId: boundary.homeServerIdentityId,
        canonicalServerUrl: 'https://iroh-installed.invalid',
        endpoints: [{ kind: 'iroh', endpointId: endpoint.endpointId, directAddresses: status.directAddresses }],
      });
      const readHome = async (origin: string) => await (await fetch(new URL('/v1/features', origin))).json();
      if (caller === 'runner') {
        await updateSettings(settings => ({
          ...settings,
          activeServerId: 'fixture',
          servers: { ...settings.servers, fixture: { id: 'fixture', name: 'Fixture', serverUrl: descriptor.canonicalServerUrl,
            webappUrl: descriptor.canonicalServerUrl, createdAt: 1, updatedAt: 1, homeConnectionDescriptor: descriptor } },
        }));
        await expect(runWithRunnerHomeTransport(async () =>
          await (await fetchWithConfiguredHomeTransport(`${resolveServerHttpBaseUrl()}/v1/features`)).json()))
          .resolves.toHaveProperty('capabilities.serverIdentity.serverIdentityId', descriptor.homeServerIdentityId);
      } else {
        const acquired = await acquireTerminalAuthEnrollmentRuntime(descriptor);
        if (!acquired.ok) throw acquired.error;
        try {
          expect(acquired.runtime.carrier).toBe('iroh');
          await expect(readHome(acquired.runtime.runtimeOrigin))
            .resolves.toHaveProperty('capabilities.serverIdentity.serverIdentityId', descriptor.homeServerIdentityId);
        } finally {
          await acquired.close();
        }
      }
      expect(boundary.irohArchiveRequests).toBe(1);
    } finally {
      await loaded.native.shutdownEndpoint({ endpointHandle: endpoint.endpointHandle });
    }
  });
});

describe('optional runtime installation through capabilities', () => {
  it('uses the source CLI native voice dependency for detection, explicit install and first use offline', async () => {
    const dependencyRoot = join(boundary.home, 'source', 'node_modules', 'sherpa-onnx-node');
    await mkdir(dependencyRoot, { recursive: true });
    await writeFile(join(dependencyRoot, 'package.json'), JSON.stringify({
      name: 'sherpa-onnx-node', version: '1.12.38', main: 'sherpa-onnx.js',
    }));
    const entry = join(dependencyRoot, 'sherpa-onnx.js');
    await writeFile(entry, 'module.exports = { OnlineRecognizer: class OnlineRecognizer {} };');
    boundary.offline = true;
    const capability = await voiceCapability();

    expect(await capability.detect({ request: { id: 'dep.local-voice-runtime' }, context: { cliSnapshot: null } }))
      .toMatchObject({ installed: true, binPath: entry, runtimeState: 'ready' });
    expect(await ensureOptionalRuntime(INSTALLABLE_KEYS.LOCAL_VOICE_RUNTIME)).toBe(entry);
    expect(await capability.invoke!({ method: 'install' })).toMatchObject({ ok: true });
    expect(await resolveInstalledOptionalRuntime(INSTALLABLE_KEYS.LOCAL_VOICE_RUNTIME)).toBe(entry);
    expect(boundary.requests).toEqual([]);
  });

  it('uses the source Transformers Node entry from the workspace dependency tree offline', async () => {
    const dependencyRoot = join(boundary.home, 'node_modules', '@huggingface', 'transformers');
    const entry = join(dependencyRoot, 'dist', 'transformers.node.mjs');
    await mkdir(dirname(entry), { recursive: true });
    await writeFile(join(dependencyRoot, 'package.json'), JSON.stringify({
      name: '@huggingface/transformers',
      exports: { node: { import: './dist/transformers.node.mjs', require: './dist/transformers.node.cjs' } },
    }));
    await writeFile(join(dirname(entry), 'transformers.node.cjs'), 'module.exports = {};');
    await writeFile(entry, 'export const pipeline = () => {};');
    boundary.offline = true;

    expect(await resolveInstalledOptionalRuntime(INSTALLABLE_KEYS.LOCAL_EMBEDDINGS)).toBe(entry);
    expect(await ensureOptionalRuntime(INSTALLABLE_KEYS.LOCAL_EMBEDDINGS)).toBe(entry);
    expect(boundary.requests).toEqual([]);
  });

  it.skipIf(process.platform === 'win32').each([
    [INSTALLABLE_KEYS.DIFFTASTIC, () => ensureOptionalRuntime(INSTALLABLE_KEYS.DIFFTASTIC)],
    [INSTALLABLE_KEYS.RIPGREP, () => ensureOptionalRuntime(INSTALLABLE_KEYS.RIPGREP)],
    [INSTALLABLE_KEYS.ZELLIJ, () => ensureOptionalRuntime(INSTALLABLE_KEYS.ZELLIJ)],
    [INSTALLABLE_KEYS.CLIPROXYAPI_MANAGED, () => resolveFirstPartyManagedProviderRuntimeExecutable({
      kind: 'packaged-runtime-binary',
      executableBaseName: 'happier-cliproxyapi-managed',
      directorySegments: ['tools', 'unpacked'],
    }, { resolveAssetPath: (...segments) => join(boundary.home, ...segments) })],
  ] as const)('acquires %s without settings, shares fetches and retries after failure', async (key, launch) => {
    await prepareSignedOptionalRelease(key);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      boundary.offline = true;
      const failed = await Promise.allSettled([
        launch(),
        launch(),
      ]);
      for (const result of failed) {
        expect(result).toMatchObject({
          status: 'rejected',
          reason: { message: expect.stringMatching(/unavailable.*Try again when online.*machine settings/i) },
        });
      }
      expect(boundary.requests).toHaveLength(1);
      expect(stderr.mock.calls).toEqual([[`fetching ${key}\n`]]);

      boundary.offline = false;
      const installed = await launch();
      expect(installed).toBeTruthy();
      expect(execFileSync(installed!, ['--version'], { encoding: 'utf8' }).trim()).toBe(nativeFixtures[key].output);
      boundary.offline = true;
      expect(await launch()).toBe(installed);
      expect(boundary.requests).toHaveLength(2);
      expect(stderr.mock.calls).toEqual([[`fetching ${key}\n`], [`fetching ${key}\n`]]);
    } finally {
      stderr.mockRestore();
    }
  });

  it('honors the Machine tool opt-out when Account settings are available', async () => {
    publishAccountSettings(accountSettingsParse({
      installablesPolicyByMachineId: { 'fixture-machine': { ripgrep: { autoInstallWhenNeeded: false } } },
    }));
    await expect(ensureOptionalRuntime(INSTALLABLE_KEYS.RIPGREP)).rejects.toThrow(/machine settings/);
    expect(boundary.requests).toEqual([]);
  });

  it('rejects an invalid prepared runtime before publishing its version', async () => {
    await expect(ensureInstalledFirstPartyComponent({
      componentId: 'happier-memory-runtime',
      channel: 'publicdev',
      versionId: '0.2.13-dev.6',
      exactVersion: true,
      processEnv: { HAPPIER_HOME_DIR: boundary.home },
      validatePayload: (root) => {
        accessSync(join(root, 'node_modules/@huggingface/transformers/dist/transformers.node.mjs'));
        throw new Error('invalid runtime entry');
      },
    })).rejects.toThrow('invalid runtime entry');
    expect(await resolveInstalledOptionalRuntime(INSTALLABLE_KEYS.LOCAL_EMBEDDINGS)).toBeNull();
  });

  it('exposes pending acquisition and shares simultaneous explicit installs', async () => {
    let resume = () => {};
    boundary.releaseWait = new Promise<void>((resolve) => { resume = resolve; });
    const capability = await memoryCapability();
    const first = capability.invoke!({ method: 'install' });
    const second = capability.invoke!({ method: 'install' });
    try {
      expect(await capability.detect({ request: { id: 'dep.local-embeddings' }, context: { cliSnapshot: null } })).toMatchObject({ installed: false, runtimeState: 'downloading' });
    } finally {
      resume();
    }
    expect(await first).toMatchObject({ ok: true });
    expect(await second).toMatchObject({ ok: true });
    expect(boundary.requests).toHaveLength(1);
  });
  it('does not acquire a local runtime for disabled or remote embeddings', async () => {
    expect(await resolveEmbeddingsProvider({ settings: null, cacheDir: boundary.home })).toMatchObject({ provider: null, usingFallback: false });
    const settings = resolveOperationalMemoryEmbeddingsSettings({
      mode: 'custom', presetId: 'balanced', blend: { ftsWeight: 0.7, embeddingWeight: 0.3 },
      custom: { kind: 'openai_compatible', baseUrl: 'https://example.test/v1', model: 'fixture', dimensions: null, apiKey: { _isSecretValue: true, value: 'fixture-key' } },
    });
    expect(await resolveEmbeddingsProvider({ settings, cacheDir: boundary.home })).toMatchObject({ runtimeState: 'ready', providerKind: 'openai_compatible' });
    expect(boundary.requests).toEqual([]);
  });
  it('does not acquire during detection, explicitly installs verified bytes, and detects them offline', async () => {
    const capability = await memoryCapability();
    const detect = () => capability.detect({ request: { id: 'dep.local-embeddings' }, context: { cliSnapshot: null } });
    expect(await detect()).toMatchObject({ installed: false });
    expect(boundary.requests).toEqual([]);
    const installed = await capability.invoke!({ method: 'install' });
    expect(installed).toMatchObject({ ok: true });
    expect(boundary.requests).toEqual([expect.stringContaining('/releases/tags/cli-v0.2.13-dev.6')]);
    boundary.offline = true;
    const status = await detect();
    expect(status).toMatchObject({ installed: true, installedVersion: '0.2.13-dev.6' });
    expect(boundary.requests).toHaveLength(1);
    expect(status).toHaveProperty('binPath');
    const entry = (status as { binPath: string }).binPath;
    expect(await readFile(entry, 'utf8')).toContain('export function pipeline');
    const reused = await capability.invoke!({ method: 'install' });
    if (!reused?.ok) throw new Error('Expected the installed runtime to be reusable offline');
    const result = reused.result;
    if (!result || typeof result !== 'object' || !('logPath' in result) || typeof result.logPath !== 'string') {
      throw new Error('Expected an install log');
    }
    expect(await readFile(result.logPath, 'utf8')).toContain('Already installed local-embeddings');
    expect(boundary.requests).toHaveLength(1);
  });

  it('installs the exact voice runtime once and resolves the verified entrypoint offline', async () => {
    await prepareSignedOptionalRelease('voice');
    const capability = await voiceCapability();
    const detect = () => capability.detect({ request: { id: 'dep.local-voice-runtime' }, context: { cliSnapshot: null } });
    expect(await detect()).toMatchObject({ installed: false });
    expect(await capability.invoke!({ method: 'install' })).toMatchObject({ ok: true });
    expect(boundary.requests).toEqual([expect.stringContaining('/releases/tags/cli-v0.2.13-dev.6')]);
    boundary.offline = true;
    const status = await detect();
    expect(status).toMatchObject({ installed: true, installedVersion: '0.2.13-dev.6' });
    expect(boundary.requests).toHaveLength(1);
    expect(await readFile((status as { binPath: string }).binPath, 'utf8')).toContain('OnlineRecognizer');
  });

  it('reports acquisition failure and allows explicit retry without publishing an incomplete runtime', async () => {
    const capability = await memoryCapability();
    boundary.offline = true;
    expect(await capability.invoke!({ method: 'install' })).toMatchObject({ ok: false, error: { code: 'install-failed' } });
    expect(await capability.detect({ request: { id: 'dep.local-embeddings' }, context: { cliSnapshot: null } })).toMatchObject({ installed: false });
    boundary.offline = false;
    expect(await capability.invoke!({ method: 'install' })).toMatchObject({ ok: true });
  });

  it('acquires the absent local inference runtime on first use and reuses it offline', async () => {
    publishAccountSettings();
    const load = () => createFeatureExtractionPipelineWithFallback({
      modelId: 'fixture/model',
      cacheDir: join(boundary.home, 'models'),
      packageImport: async () => { throw new Error("Cannot find module '@huggingface/transformers'"); },
      runtimeAssetExists: () => false,
      runtimeImport: (moduleUrl) => import(/* @vite-ignore */ moduleUrl),
    });
    const extractor = await load();
    expect(await extractor('query')).toMatchObject({ dims: [1, 2] });
    expect(boundary.requests).toHaveLength(1);
    boundary.offline = true;
    expect(await (await load())('query')).toMatchObject({ dims: [1, 2] });
    expect(boundary.requests).toHaveLength(1);
  });

  it('defers automatic acquisition until policy is available while preserving explicit install and offline reuse', async () => {
    const load = () => createFeatureExtractionPipelineWithFallback({
      modelId: 'fixture/model',
      cacheDir: join(boundary.home, 'models'),
      packageImport: async () => { throw new Error("Cannot find module '@huggingface/transformers'"); },
      runtimeAssetExists: () => false,
      runtimeImport: (moduleUrl) => import(/* @vite-ignore */ moduleUrl),
    });

    await expect(load()).rejects.toThrow(/deferred until account settings are available/);
    expect(boundary.requests).toEqual([]);

    publishAccountSettings(accountSettingsParse({}), 'none');
    await expect(load()).rejects.toThrow(/deferred until account settings are available/);
    expect(boundary.requests).toEqual([]);

    expect(await (await memoryCapability()).invoke!({ method: 'install' })).toMatchObject({ ok: true });
    expect(boundary.requests).toHaveLength(1);

    boundary.offline = true;
    expect(await (await load())('query')).toMatchObject({ dims: [1, 2] });
    expect(boundary.requests).toHaveLength(1);
  });

  it('retries a requested Memory preset after explicit installation succeeds', async () => {
    const { writeMemorySettingsToDisk } = await import('@/settings/memorySettings');
    await writeMemorySettingsToDisk({
      v: 1,
      enabled: true,
      indexMode: 'deep',
      embeddings: { mode: 'preset', presetId: 'balanced' },
    });
    const { startMemoryWorker } = await import('@/daemon/memory/testkit/startMemoryWorker');
    const modelIdentity = 'memory-fixture:installed';
    const acquireEmbeddingPack = vi.fn(async () => {
      try {
        const runtimePath = await ensureOptionalRuntime(INSTALLABLE_KEYS.LOCAL_EMBEDDINGS);
        return { ok: true as const, runtimePath, localPath: join(boundary.home, 'prepared-pack'), modelIdentity };
      } catch {
        return { ok: false as const, code: 'local_inference_unavailable' };
      }
    });
    const worker = await startMemoryWorker({
      credentials: { token: 't', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      machineId: 'fixture-machine',
      acquireEmbeddingPack,
      deps: { fetchDecryptedTranscriptPageAfterSeq: async () => [] },
    });
    try {
      await worker.waitForReady();
      expect(acquireEmbeddingPack).not.toHaveBeenCalled();
      await expect(worker.embedQuery?.('query')).resolves.toBeNull();
      expect(worker.getEmbeddingsDiagnostics()).toMatchObject({ runtimeState: 'unavailable', usingFallback: true });
      expect(boundary.requests).toEqual([]);

      expect(await (await memoryCapability()).invoke!({ method: 'install' })).toMatchObject({ ok: true });
      expect(boundary.requests).toHaveLength(1);
      await vi.waitFor(() => expect(worker.getEmbeddingsDiagnostics()).toMatchObject({ runtimeState: 'ready', usingFallback: false }));
      await expect(worker.embedQuery?.('query')).resolves.toMatchObject({ modelId: modelIdentity, vector: new Float32Array([1, 0]) });
      expect(acquireEmbeddingPack).toHaveBeenCalledTimes(2);
    } finally {
      await worker.stop();
    }
  });

  it('applies the admitted Agent Session Account policy for a cold SDK call and isolates cancellation', async () => {
    const { createLocalInferenceService } = await import('@/daemon/inference/createLocalInferenceService');
    const { createInvocationSavedSecretOperationContextV1 } = await import('@/settings/secrets/savedSecretOperationContext');
    const { resolveAccountSettingsScopeKey } = await import('@/settings/accountSettings/accountSettingsScopeKey');
    const { createVoiceInferenceWorkerLifecycle } = await import('@/daemon/voiceInference/voiceInferenceWorker.lifecycle');
    const { resolveVoiceInferencePaths } = await import('@/daemon/voiceInference/voiceInferencePaths');
    const { BIREFNET_LITE_MODEL_PACK_ID, getModelPackCatalogEntry } = await import('@happier-dev/protocol/modelPacks/catalog');
    const token = (id: string) => `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.fixture`;
    const credentials = { token: token('requester'), encryption: null };
    const installedCredentials = { token: token('installed'), encryption: null };
    const machineId = 'fixture-machine';
    const settings = (allowed: boolean) => accountSettingsParse({
      installablesPolicyByMachineId: { [machineId]: { 'local-embeddings': { autoInstallWhenNeeded: allowed } } },
    });
    publishAccountSettings(settings(false));
    const requesterAccount = (allowed: boolean) => createInvocationSavedSecretOperationContextV1({
      credentials, serverHttpBaseUrl: 'https://requester.example', isCurrent: async () => true,
      snapshot: { source: 'cache', settings: settings(allowed), settingsVersion: 1, loadedAtMs: 1,
        settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) },
    });
    const admission = { runtimeAccountId: 'requester', sessionId: 'agent-session' };
    const authority = { approvalContext: admission, requesterAccount: requesterAccount(true), installedCredentials, machineId };
    const packPath = join(resolveVoiceInferencePaths().packsRootDir, BIREFNET_LITE_MODEL_PACK_ID);
    await mkdir(packPath, { recursive: true });
    const pack = getModelPackCatalogEntry(BIREFNET_LITE_MODEL_PACK_ID);
    if (pack?.runtimeFamily !== 'transformers_onnx') throw new Error('expected a built-in Vision pack');
    await writeFile(join(packPath, 'pack.json'), JSON.stringify(pack.manifest));
    const worker = createVoiceInferenceWorkerLifecycle({ visionRuntime: {
      async warmModel() {},
      async runBackgroundRemoval({ outputPath }) { await writeFile(outputPath, 'cutout'); },
      async synthesizeTts() { throw new Error('unexpected speech request'); },
      async transcribeAudio() { throw new Error('unexpected speech request'); },
    } });
    const release = Promise.withResolvers<void>();
    try {
      const service = createLocalInferenceService(() => worker);
      const input = { task: 'background-removal', input: { image: { mimeType: 'image/png', bytes: new Uint8Array() } } } as const;
      const { run } = service;
      await expect(run(input, undefined, { ...authority, approvalContext: { ...admission, runtimeAccountId: 'other-person' } }))
        .rejects.toMatchObject({ code: 'local_inference_runtime_install_forbidden' });
      await expect(run(input, undefined, { ...authority, requesterAccount: requesterAccount(false) }))
        .rejects.toMatchObject({ code: 'local_inference_runtime_install_forbidden' });
      expect(boundary.requests).toEqual([]);

      boundary.releaseWait = release.promise;
      const cancel = new AbortController();
      const firstBytes = vi.fn<(bytes: number) => void>();
      const peerBytes = vi.fn<(bytes: number) => void>();
      const first = run(input, { signal: cancel.signal, onProgress: ({ current }) => {
        if (current !== undefined) firstBytes(current);
      } }, authority).catch((error: unknown) => error);
      const peer = run(input, { onProgress: ({ current }) => {
        if (current !== undefined) peerBytes(current);
      } }, authority).catch((error: unknown) => error);
      await vi.waitFor(() => expect(boundary.requests).toHaveLength(1));
      cancel.abort();
      expect(await first).toMatchObject({ code: 'plugin_operation_aborted' });
      release.resolve();
      await expect(peer).resolves.toMatchObject({ image: { mimeType: 'image/png', bytes: Buffer.from('cutout') } });
      expect(firstBytes).not.toHaveBeenCalled();
      expect(peerBytes).toHaveBeenCalledWith(expect.any(Number));
      expect(await resolveInstalledOptionalRuntime(INSTALLABLE_KEYS.LOCAL_EMBEDDINGS)).toBeTruthy();
      expect(boundary.requests).toHaveLength(1);
    } finally {
      release.resolve();
      await worker.stop();
    }
  });

  it('does not start an optional runtime after Memory withdraws during discovery', async () => {
    const { acquireMemoryEmbeddingPack } = await import('@/daemon/inference/acquireMemoryEmbeddingPack');
    const { startVoiceInferenceWorker } = await import('@/daemon/voiceInference/voiceInferenceWorker');
    const worker = await startVoiceInferenceWorker();
    publishAccountSettings();
    const probing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    boundary.runtimeDiscovery = async path => {
      if (String(path).startsWith(boundary.home) && String(path).endsWith('transformers.node.mjs')) {
        probing.resolve();
        await release.promise;
      }
    };
    const acquisition = vi.spyOn(optionalRuntimes, 'ensureOptionalRuntime');
    const lifetime = new AbortController();
    const request = acquireMemoryEmbeddingPack(worker, 'balanced', lifetime.signal);
    try {
      await probing.promise;
      lifetime.abort();
      await expect(request).resolves.toEqual({ ok: false, code: 'cancelled' });
      release.resolve();
      const runtime = acquisition.mock.results[0]!.value as ReturnType<typeof ensureOptionalRuntime>;
      await runtime.catch(() => undefined);
      expect(boundary.requests).toEqual([]);
    } finally {
      release.resolve();
      boundary.runtimeDiscovery = null;
      acquisition.mockRestore();
      await worker.stop();
    }
  });

  it('reports the missing Vision model to the calling plugin and exposes download recovery', async () => {
    const { createLocalInferenceService } = await import('@/daemon/inference/createLocalInferenceService');
    const { createVoiceInferenceWorkerLifecycle } = await import('@/daemon/voiceInference/voiceInferenceWorker.lifecycle');
    const { resolveVoiceInferencePaths } = await import('@/daemon/voiceInference/voiceInferencePaths');
    const { BIREFNET_LITE_MODEL_PACK_ID, getModelPackCatalogEntry } = await import('@happier-dev/protocol/modelPacks/catalog');
    const pack = getModelPackCatalogEntry(BIREFNET_LITE_MODEL_PACK_ID);
    if (pack?.runtimeFamily !== 'transformers_onnx') throw new Error('expected a built-in Vision pack');
    const packDir = join(resolveVoiceInferencePaths().packsRootDir, pack.packId);
    await mkdir(packDir, { recursive: true });
    await writeFile(join(packDir, 'pack.json'), JSON.stringify(pack.manifest));
    publishAccountSettings();
    await ensureOptionalRuntime(INSTALLABLE_KEYS.LOCAL_EMBEDDINGS);
    const worker = createVoiceInferenceWorkerLifecycle({ visionRuntime: {
      async warmModel({ packDir }) { await readFile(join(packDir, pack.manifest.files[0]!.path)); },
      async runBackgroundRemoval() { throw new Error('unexpected inference before model repair'); },
      async synthesizeTts() { throw new Error('unexpected speech request'); },
      async transcribeAudio() { throw new Error('unexpected speech request'); },
    } });
    try {
      const service = createLocalInferenceService(() => worker);
      const request = {
        task: 'background-removal',
        model: pack.packId,
        input: { image: { mimeType: 'image/png', bytes: new Uint8Array() } },
      } as const;
      expect(await service.status(request)).toMatchObject({ state: 'ready' });
      await expect.soft(service.run(request)).rejects.toMatchObject({ code: 'model_not_installed' });
      expect(await service.status(request)).toMatchObject({ state: 'needs_download' });
    } finally {
      await worker.stop();
    }
  });

  it('projects passive local inference readiness before and after signed runtime acquisition', async () => {
    const { createLocalInferenceService } = await import('@/daemon/inference/createLocalInferenceService');
    const { createVoiceInferenceWorkerLifecycle } = await import('@/daemon/voiceInference/voiceInferenceWorker.lifecycle');
    const { BIREFNET_LITE_MODEL_PACK_ID, getModelPackCatalogEntry } = await import('@happier-dev/protocol/modelPacks/catalog');
    const worker = createVoiceInferenceWorkerLifecycle();
    const service = createLocalInferenceService(() => worker);
    const request = { task: 'background-removal' } as const;
    const pack = getModelPackCatalogEntry(BIREFNET_LITE_MODEL_PACK_ID);
    if (pack?.runtimeFamily !== 'transformers_onnx') throw new Error('expected a built-in Vision pack');
    try {
      await expect(createLocalInferenceService(() => null).status(request)).resolves.toEqual({ state: 'unavailable' });
      await expect(service.status({ ...request, model: 'not-a-model-pack' })).resolves.toEqual({ state: 'unavailable' });
      await expect(service.status(request)).resolves.toMatchObject({ state: 'needs_runtime',
        model: { packId: BIREFNET_LITE_MODEL_PACK_ID, displayName: pack.displayName } });
      expect(boundary.requests).toEqual([]);
      expect(await resolveInstalledOptionalRuntime(INSTALLABLE_KEYS.LOCAL_EMBEDDINGS)).toBeNull();

      publishAccountSettings();
      await ensureOptionalRuntime(INSTALLABLE_KEYS.LOCAL_EMBEDDINGS);
      const acquisitionRequests = [...boundary.requests];
      expect(acquisitionRequests).toHaveLength(1);
      boundary.offline = true;
      await expect(service.status(request)).resolves.toMatchObject({ state: 'needs_download' });
      expect(boundary.requests).toEqual(acquisitionRequests);
    } finally {
      await worker.stop();
    }
  });

  it('avoids redundant within-run optional-runtime probes on cold local inference acquisition and reports signed archive bytes', async () => {
    const { createLocalInferenceService } = await import('@/daemon/inference/createLocalInferenceService');
    const { createVoiceInferenceWorkerLifecycle } = await import('@/daemon/voiceInference/voiceInferenceWorker.lifecycle');
    const { resolveVoiceInferencePaths } = await import('@/daemon/voiceInference/voiceInferencePaths');
    const { BIREFNET_LITE_MODEL_PACK_ID, getModelPackCatalogEntry } = await import('@happier-dev/protocol/modelPacks/catalog');
    publishAccountSettings();
    const packPath = join(resolveVoiceInferencePaths().packsRootDir, BIREFNET_LITE_MODEL_PACK_ID);
    await mkdir(packPath, { recursive: true });
    const pack = getModelPackCatalogEntry(BIREFNET_LITE_MODEL_PACK_ID);
    if (pack?.runtimeFamily !== 'transformers_onnx') throw new Error('expected a built-in Vision pack');
    await writeFile(join(packPath, 'pack.json'), JSON.stringify(pack.manifest));
    const worker = createVoiceInferenceWorkerLifecycle({ visionRuntime: {
      async warmModel() {},
      async runBackgroundRemoval({ outputPath }) { await writeFile(outputPath, 'cutout'); },
      async synthesizeTts() { throw new Error('unexpected speech request'); },
      async transcribeAudio() { throw new Error('unexpected speech request'); },
    } });
    const archiveUrl = boundary.release.assets.find(({ name }) => name.endsWith('.tar.gz'))!.browser_download_url;
    const archiveBytes = Buffer.from(archiveUrl.split(',')[1]!, 'base64').length;
    const progress: Array<{ phase: string; current?: number; total?: number }> = [];
    try {
      const service = createLocalInferenceService(() => worker);
      boundary.runtimeProbes = 0;
      const result = await service.run(
        { task: 'background-removal', input: { image: { mimeType: 'image/png', bytes: new Uint8Array() } } },
        { onProgress: (sample) => progress.push(sample) },
      );
      expect(result).toMatchObject({ image: { mimeType: 'image/png', bytes: Buffer.from('cutout') } });
      expect(progress).toEqual([
        { phase: 'needs_runtime' },
        { phase: 'needs_runtime', current: archiveBytes, total: archiveBytes },
      ]);
      // 1 pre-install probe + 1 post-install verification probe (no redundant probes within the same cold acquisition).
      expect(boundary.runtimeProbes).toBeLessThanOrEqual(2);
      // Warm run probes fresh (no global cache): 1 probe and no needs_runtime phase.
      progress.length = 0;
      boundary.runtimeProbes = 0;
      await service.run(
        { task: 'background-removal', input: { image: { mimeType: 'image/png', bytes: new Uint8Array() } } },
        { onProgress: (sample) => progress.push(sample) },
      );
      expect(progress).toEqual([]);
      expect(boundary.runtimeProbes).toBe(1);
    } finally {
      await worker.stop();
    }
  });

  it('honors the existing machine auto-install opt-out on first inference use', async () => {
    setActiveAccountSettingsSnapshot({
      source: 'cache', loadedAtMs: Date.now(), settingsVersion: 1, settingsSecretsReadKeys: [],
      settings: accountSettingsParse({ installablesPolicyByMachineId: { 'fixture-machine': { 'local-embeddings': { autoInstallWhenNeeded: false } } } }),
    });
    await expect(createFeatureExtractionPipelineWithFallback({
      modelId: 'fixture/model', cacheDir: join(boundary.home, 'models'),
      packageImport: async () => { throw new Error("Cannot find module '@huggingface/transformers'"); },
      runtimeAssetExists: () => false,
    })).rejects.toThrow(/install.*machine settings/i);
    expect(boundary.requests).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('acquires difftastic through its existing RPC and keeps the response usable offline', async () => {
    publishAccountSettings();
    await prepareSignedOptionalRelease('difftastic');
    let invoke: (request: unknown) => unknown = () => { throw new Error('handler missing'); };
    registerDifftasticHandler({ registerHandler: (_name, handler) => { invoke = handler as typeof invoke; } }, boundary.home);
    expect(await invoke({ args: ['--version'] })).toMatchObject({ success: true, exitCode: 0, stdout: 'Difftastic acquired fixture\n' });
    expect(boundary.requests).toHaveLength(1);
    boundary.offline = true;
    expect(await invoke({ args: ['--version'] })).toMatchObject({ success: true, stdout: 'Difftastic acquired fixture\n' });
    expect(boundary.requests).toHaveLength(1);
  });
});
