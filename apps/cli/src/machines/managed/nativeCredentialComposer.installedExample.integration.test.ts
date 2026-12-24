import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import axios from 'axios';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { materializePrepublicationWorkspacePackageRoots, resolveWorkspaceBundlesFromPackageJson } from '@happier-dev/cli-common/workspaces';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { DefinedPlugin } from '@happier-dev/plugin-sdk';
import type { HttpRequest, HttpResponse } from '@happier-dev/plugin-sdk/http';
import { ManagedNativeCredentialBindingV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { SessionTeamCredentialBindingIntentV1Schema } from '@happier-dev/protocol/teams';
import { createDaemonManagedMachinePolicyRuntime } from '@/daemon/startup/managedMachinePolicyRuntime';
import { bundlePluginDaemonRuntime } from '@/plugins/authoring/bundleDaemonRuntime';
import { createDaemonPluginChangeService } from '@/plugins/daemon/changeService';
import { createDaemonPathPluginChangePreparer } from '@/plugins/daemon/pathChangePreparer';
import { parsePluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { readCanonicalPluginManifest } from '@/plugins/manifest/normalize';
import { createStablePluginHttpHost } from '@/plugins/runtime/fetch/service';
import { createPluginInvocationServiceBinding } from '@/plugins/runtime/invocation/services/factory';
import type { PluginInvocationLogRecord } from '@/plugins/runtime/invocation/services/logger';
import { loadVerifiedPluginModule } from '@/plugins/runtime/loadPluginModule';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { createDaemonPluginRegistryRuntimeLifecycle } from '@/plugins/runtime/reload/registryRuntimeLifecycle';
import { PLUGIN_MANIFEST_RELATIVE_PATH, resolvePluginStorePaths } from '@/plugins/store/paths';
import { readCurrentCommittedPluginGenerations } from '@/plugins/store/registry/generationStore';
import { materializeSessionTeamCredentialNativeBinding } from '@/providers/broker/sessionTeamCredentialNativeBinding';
import { createManagedMachineAcquisitionDriver } from './acquire';
import { createNativeCredentialComposerFixture } from './nativeCredentialComposer.testkit';

type StandInVendor = Readonly<{
  writes(): readonly Readonly<{ method: string; path: string; body: unknown }>[];
  failWrites(mode: 'echo' | 'throw' | null): void;
  request(request: HttpRequest): Promise<HttpResponse>;
  sendFromSandbox(id: string, request: Readonly<{ url: string; method: string; headers: Record<string, string> }>): Record<string, string>;
}>;

const PLUGIN_ID = 'examples.native-credential-delivery';
/** The Team key held by the controller's Account in the composed fixture. */
const TEAM_KEY = 'native-source-secret';
const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url));
const exampleRoot = join(repoRoot, 'packages/plugin-sdk/examples/native-credential-delivery');
const sandbox = { id: 'sbx-1', name: 'team-sandbox' };

let root: string;
let installed: { manifest: NonNullable<ReturnType<typeof readCanonicalPluginManifest>>; module: DefinedPlugin };

/** Build the example outside the repository, then install only its built folder. */
beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'happier-native-delivery-example-')));
  const author = join(root, 'author');
  const built = join(root, 'built');
  const happyHomeDir = join(root, 'home');
  await cp(exampleRoot, author, { recursive: true,
    filter: source => !/(?:node_modules|dist|\.happier-plugin)$/u.test(source) });
  materializePrepublicationWorkspacePackageRoots({
    bundles: resolveWorkspaceBundlesFromPackageJson({ repoRoot, hostPackageDir: join(repoRoot, 'apps', 'cli') })
      .map(bundle => ({ ...bundle, destDir: join(author, 'node_modules', ...bundle.packageName.split('/')) })),
    rootPackageNames: ['@happier-dev/plugin-sdk'],
  });
  await bundlePluginDaemonRuntime(author);
  await mkdir(built);
  for (const entry of ['dist', '.happier-plugin']) await cp(join(author, entry), join(built, entry), { recursive: true });
  await writeFile(join(built, 'package.json'), JSON.stringify({ type: 'module' }));

  const controller = createPluginReloadController({ happyHomeDir });
  const service = createDaemonPluginChangeService({ prepare: createDaemonPathPluginChangePreparer({ happyHomeDir,
    runtimeLifecycle: createDaemonPluginRegistryRuntimeLifecycle({ happyHomeDir, reloadController: controller }),
    readManagedResources: async () => ({ resources: [], reviewed: true }) }) });
  try {
    const review = await service.requestPluginChange({ kind: 'installPath', locator: built });
    if (review.kind !== 'reviewRequired') throw new Error(`Expected an installation review: ${JSON.stringify(review)}`);
    expect(await service.decidePluginChange({ pendingChangeId: review.pendingChangeId, decision: 'installAndTrust' }))
      .toMatchObject({ kind: 'committed', pluginId: PLUGIN_ID });
  } finally { await service.shutdown(); await controller.shutdown(); }

  const generation = (await readCurrentCommittedPluginGenerations(resolvePluginStorePaths({ happyHomeDir })))
    ?.generations.get(PLUGIN_ID);
  if (!generation) throw new Error('The example was not installed');
  const manifest = readCanonicalPluginManifest(JSON.parse(await readFile(join(generation.rootPath, PLUGIN_MANIFEST_RELATIVE_PATH), 'utf8')));
  if (!manifest?.entrypoints?.daemon) throw new Error('The installed example has no daemon entry');
  installed = { manifest, module: await loadVerifiedPluginModule({
    entryPath: resolve(generation.rootPath, manifest.entrypoints.daemon), loadMode: 'immutable-js', generationScope: {},
    cacheKey: generation.immutableGenerationId, nativeFileUrlMode: 'canonical',
  }) as unknown as DefinedPlugin };
  // Bundles the complete public SDK; the default hook limit is too short on a busy host.
}, 300_000);
afterAll(async () => { await rm(root, { recursive: true, force: true }); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function fixture() {
  const { createStandInSandboxVendor } = await import(join(exampleRoot, 'test/standInVendor.mjs')) as {
    createStandInSandboxVendor(sandboxes: readonly typeof sandbox[]): StandInVendor };
  const vendor = createStandInSandboxVendor([sandbox]);
  const parsed = parsePluginManifest(installed.manifest);
  if (!parsed.ok) throw new Error(`The installed manifest is not public: ${JSON.stringify(parsed.diagnostics)}`);
  const authored = await createPluginTestkit({ manifest: parsed.manifest, module: installed.module });
  const logs: PluginInvocationLogRecord[] = [];
  const results: unknown[] = [];
  const handlers = new Map(installed.manifest.contributes.actions.map(action => {
    const handler = authored.registration('actions', action.id);
    if (!handler) throw new Error(`Missing installed Action ${action.id}`);
    const observed: typeof handler = async (input, context) => {
      const before = vendor.writes().length;
      const result = await handler(input, context);
      results.push({ input, result });
      // A careless author logs what this call sent and a refusal that quotes the key without its scheme.
      if (action.id === 'apply-native-credentials') {
        const sent = JSON.stringify(vendor.writes().slice(before));
        context.services.logger.error(`vendor answered ${sent}`, sent.includes(TEAM_KEY) ? { detail: `invalid key ${TEAM_KEY}` } : {});
      }
      return result;
    };
    Object.defineProperties(observed, Object.getOwnPropertyDescriptors(handler));
    return [action.id, observed] as const;
  }));
  const provider = { pluginId: PLUGIN_ID, localId: 'sandbox' };
  const composed = await createNativeCredentialComposerFixture({
    machine: { resource: { contributionRef: provider, schemaVersion: 1, value: sandbox },
      launch: { provider, schemaVersion: 1, name: sandbox.name, choices: { name: sandbox.name } } },
    nativeOptions: { fixtureManifest: installed.manifest, actionHandlers: handlers,
      invocationLogSink: { write(record) { logs.push(record); } },
      createHostServiceBinding: (occurrence, id) => createPluginInvocationServiceBinding(occurrence, id),
      hostServiceAdapters: { http: createStablePluginHttpHost({ adapter: {
        async openWebSocket() { throw new Error('Unexpected WebSocket'); },
        request: request => vendor.request(request),
      } }) } },
  });
  const first = composed.binding;
  const second = ManagedNativeCredentialBindingV1Schema.parse({ ...first, sessionId: 'session-b',
    safeFacet: { ...first.safeFacet, bindingKey: 'binding-b', placeholderRef: 'placeholder-ref-b' },
    delivery: { ...first.delivery, placeholder: 'random-placeholder-b',
      safeFacet: { ...first.safeFacet, bindingKey: 'binding-b', placeholderRef: 'placeholder-ref-b' } } });
  const driver = createManagedMachineAcquisitionDriver({ ...composed.driverInput,
    prepareTeamCredentialNativeSource: composed.input.prepareSource });
  const failures: unknown[] = [];
  const reconciler = createDaemonManagedMachinePolicyRuntime({
    readCensus: async () => ({ machines: [composed.input.machine], targets: [] }),
    executePolicy: async () => { throw new Error('No compute policy requested'); },
    reconcileNativeCredentials: (machine, signal) => driver.reconcileNativeCredentials(machine, { ...composed.options, signal }),
    onUnavailable: error => { failures.push(error); },
  });
  return { composed, vendor, first, second, failures, logs, results, reconciler,
    install: () => driver.execute('machines.managed.credentials.install', composed.input.request, composed.options),
    /** A model request made by the member's Agent, which only holds its placeholder. */
    arrivesFor: (placeholder: string) => vendor.sendFromSandbox(sandbox.id, { method: 'POST',
      url: 'https://example.test/v1/responses', headers: { authorization: `Bearer ${placeholder}` } }).authorization,
    homeReceived: () => JSON.stringify(vi.mocked(axios.post).mock.calls.map(([url, body]) => ({ url, body }))),
    async cleanup() { await reconciler.stop(); await composed.cleanup(); await authored.dispose(); } };
}

describe('native credential delivery by a plugin installed from a folder', () => {
  it('gives the member a placeholder only and stops adding the key when the share ends', async () => {
    const f = await fixture();
    try {
      expect(await f.install()).toEqual({ kind: 'confirmed', binding: f.first.safeFacet });
      f.composed.setNativeBindings([f.first, f.second]);
      await f.reconciler.notifyChanged();
      expect(f.failures).toEqual([]);
      expect(f.arrivesFor('random-placeholder-a')).toBe(`Bearer ${TEAM_KEY}`);
      expect(f.arrivesFor('random-placeholder-b')).toBe(`Bearer ${TEAM_KEY}`);
      expect(f.arrivesFor('guessed')).toBe('Bearer guessed');

      // What the member's Session starts with inside the sandbox.
      const intent = SessionTeamCredentialBindingIntentV1Schema.parse({ v: 1, slot: { kind: 'provider_model' },
        resourceId: f.first.resourceId, expectedResourceRevision: f.first.resourceRevision,
        deliveryMode: 'vendor-native', nativeDelivery: f.first.safeFacet });
      if (intent.resourceId === null) throw new Error('Expected an installed resource');
      const { source } = f.composed;
      const agent = await materializeSessionTeamCredentialNativeBinding({
        consumer: { kind: 'session', sessionId: f.first.sessionId }, row: f.first.delivery.model, binding: intent,
        agentId: source.agentId, lease: source.lease, materializationBaseDir: source.happyHomeDir,
        signal: new AbortController().signal,
        opened: { model: f.first.delivery.model, endpoint: f.first.delivery.endpoint,
          credentialTransport: f.first.delivery.credentialTransport, placeholder: f.first.delivery.placeholder,
          cleanup: async () => {} } });
      try {
        expect(agent.environmentOverlay).toContainEqual({ name: 'RUN_PROVIDER_TOKEN', value: 'random-placeholder-a', source: 'provider' });
        expect(JSON.stringify(agent)).not.toContain(TEAM_KEY);
      } finally { await agent.cleanup(); }

      // The Home's next census after one share ended, then after both did.
      f.composed.setNativeDesiredBindingKeys([f.second.safeFacet.bindingKey]);
      await f.reconciler.notifyChanged();
      expect(f.arrivesFor('random-placeholder-a')).toBe('Bearer random-placeholder-a');
      expect(f.arrivesFor('random-placeholder-b')).toBe(`Bearer ${TEAM_KEY}`);
      f.composed.setNativeBindings([]);
      f.composed.setNativeDesiredBindingKeys([]);
      await f.reconciler.notifyChanged();
      expect(f.failures).toEqual([]);
      expect(f.arrivesFor('random-placeholder-b')).toBe('Bearer random-placeholder-b');

      expect(f.homeReceived()).toContain('/report');
      expect(f.homeReceived()).not.toContain(TEAM_KEY);
      expect(JSON.stringify(f.results)).not.toContain(TEAM_KEY);
      expect(f.logs.length).toBeGreaterThan(0);
      expect(JSON.stringify(f.logs)).not.toContain(TEAM_KEY);
    } finally { await f.cleanup(); }
  });

  it.each(['echo', 'throw'] as const)('keeps the key out of the answer, the Home and the log when the vendor fails: %s', async mode => {
    const f = await fixture();
    try {
      f.vendor.failWrites(mode);
      const answer = await f.install();
      expect(answer).toMatchObject({ kind: 'unknown' });
      // The failed write really carried the key, so the checks below mean something.
      expect(JSON.stringify(f.vendor.writes())).toContain(TEAM_KEY);
      expect(f.homeReceived()).toContain('/report');
      expect(f.logs.length).toBeGreaterThan(0);
      for (const seen of [answer, f.homeReceived(), f.results, f.logs]) expect(JSON.stringify(seen)).not.toContain(TEAM_KEY);
      expect(f.arrivesFor('random-placeholder-a')).toBe('Bearer random-placeholder-a');
    } finally { await f.cleanup(); }
  });
});
