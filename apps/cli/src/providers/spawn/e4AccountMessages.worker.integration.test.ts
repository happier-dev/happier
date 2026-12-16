import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { hostname } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';

import { afterEach, expect, it, vi } from 'vitest';
import {
  accountSettingsParse, buildBackendTargetKeyV2, DEFAULT_PROVIDER_SETTINGS_V1,
  formatSharedSavedSecretRefV1, ProviderConnectionIdSchema, ProviderSettingsV1Schema,
  sealSavedSecretResourceStoredContentV1,
} from '@happier-dev/protocol';
import { setProviderExperimentalConfirmationV1 } from '@happier-dev/protocol/providers/settings/operationsV1';
import { splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { ProviderErrorV1Schema } from '@happier-dev/protocol/providers/errors';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createRuntimeProviderModelManagementServices } from '../modelManagement/runtimeServices';
import { createProviderRuntimeStateStore } from '../runtimeState';
import { prepareDirectProviderLaunch } from '../lifecycle/prepareDirectLaunch';
import { resolveProviderConnectionForMachine } from '../registry/resolve';
import { createRuntimeProviderSpawnAuthorizationAttempt } from './authorize';
import { ClaudeSdkQuery } from '../../../../../packages/plugins/claude/src/agent/sdk/query';
import { createClaudeNativeSdkQueryContext } from '../../../../../packages/plugins/claude/src/agent/sdk/nativeExec';
import * as pinnedHttp from '@/network/pinnedHttp';
import * as dnsPromises from 'node:dns/promises';
import { bindAccountMessagesLoopback } from './e4-loopback-destination';

const input = vi.hoisted(() => ({ mapUrl: undefined as ((url: string) => string) | undefined }));
vi.mock('@/network/pinnedHttp', async importOriginal => {
  const real = await importOriginal<typeof pinnedHttp>();
  return { ...real, openPinnedHttpStream: (request: Parameters<typeof real.openPinnedHttpStream>[0]) => {
    if (!input.mapUrl) throw new Error('E4 network boundary is closed');
    return real.openPinnedHttpStream({ ...request, url: input.mapUrl(request.url), validatedAddresses: ['127.0.0.1'] });
  } };
});
vi.mock('node:dns/promises', async importOriginal => {
  const real = await importOriginal<typeof dnsPromises>();
  return { ...real, lookup: async (name: string) => {
    if (name !== 'api.cloudflare.com') throw new Error('Unexpected E4 DNS name');
    // Synthetic public DNS at the system boundary. The product classifies and authorizes it normally.
    return [{ address: '1.1.1.1', family: 4 }];
  } };
});

afterEach(() => { input.mapUrl = undefined; });

const agentId = 'claude';
const pluginId = 'happier.provider.cloudflare-ai-gateway';
const endpointTemplateId = 'cloudflare-account-messages';
const accountBase = 'https://api.cloudflare.com/client/v4/accounts/e4-synthetic/ai/v1';
const modelId = 'anthropic/claude-sonnet-4-5';
const syntheticBearer = 'e4-synthetic-account-bearer';
const machineId = 'e4-worker-machine';
const connectionId = ProviderConnectionIdSchema.parse('pc_e4_messages');
const backendTarget = { kind: 'backend', backendId: agentId, sourceKind: 'built_in' } as const;
const agentTargetKey = buildBackendTargetKeyV2(backendTarget);
const selection = { v: 1 as const, updatedAt: 1, ref: { agentTargetKey, providerConnectionId: connectionId, modelId } };

type Capture = { kind: 'messages_capture'; method: string; path: string; gatewayHeaderPresent: boolean };

async function startReceiver() {
  const child = spawn(process.execPath, [join(import.meta.dirname, 'e4-messages-loopback.mjs')], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const exited = once(child, 'close');
  const lines = createInterface({ input: child.stdout });
  const captures: Capture[] = [];
  const ready = new Promise<string>((resolve, reject) => {
    void exited.then(() => reject(new Error('E4 receiver exited before readiness')), reject);
    lines.on('line', line => {
      const message = JSON.parse(line);
      if (message.kind === 'listener_ready') resolve(message.origin);
      if (message.kind === 'messages_capture') captures.push(message);
    });
  });
  return { origin: await ready, captures, async close() { child.kill(); await exited; lines.close(); } };
}

const resourceId = 'e4-cloudflare-synthetic';
const ref = formatSharedSavedSecretRefV1(resourceId);
const owner = 'e4-fixture-account';
const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: owner })).toString('base64url')}.fixture`, encryption: null };
const secretContent = sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
  content: { v: 1, name: 'E4 synthetic credential', kind: 'apiKey', value: syntheticBearer } });
const secretResource = { resourceId, ownerAccountId: owner, displayName: 'E4 synthetic credential', kind: 'apiKey' as const,
  encryptionMode: 'plain' as const, revision: 1, materialStatus: 'ready' as const, storedContent: secretContent };

async function startFixtureHome(readCatalog: () => ReturnType<typeof splitProviderSettingsV1>['catalog']) {
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.headers.authorization !== `Bearer ${credentials.token}`) {
      response.writeHead(401).end('{}');
      return;
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const entry = { ref, source: 'shared_resource', relationship: 'owner', name: secretResource.displayName, kind: 'apiKey',
      ownerAccountId: owner, revision: 1, materialStatus: 'ready', capabilities: { use: true, rename: true,
        rotate: true, manageAccess: true, delete: true } };
    switch (url.pathname) {
      case '/v1/account/encryption':
        response.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
        return;
      case '/v1/account/encryption/currentness':
        response.end(JSON.stringify({ mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null,
          contentKeyFingerprint: null, updatedAt: 1 }));
        return;
      case '/v1/account/entity-rows/provider-connections':
        response.end(JSON.stringify({ status: 'present', revision: 1, content: { t: 'plain', v: readCatalog() } }));
        return;
      case '/v1/account/saved-secrets/resources':
        response.end(JSON.stringify({ resources: [entry] }));
        return;
      case '/v1/account/saved-secrets/resources/materials':
        response.end(JSON.stringify({ resources: [{ resourceId, encryptionMode: 'plain', recipientEnvelope: null,
          entry, storedContent: secretContent }] }));
        return;
      default:
        response.writeHead(404).end('{}');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('E4 fixture Home is unavailable');
  return { origin: `http://127.0.0.1:${address.port}`, async close() {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  } };
}

function throwRefusal(arm: string, error: unknown): never {
  const parsed = ProviderErrorV1Schema.safeParse(error);
  throw new Error(`${arm} stopped before capture: ${parsed.success ? parsed.data.code : 'untyped failure'}`);
}

it('uses one version segment in installed Claude and direct background Messages requests from the same Cloudflare Account source', async () => {
  const binary = process.env.HAPPIER_E4_CLAUDE_BIN;
  if (process.env.HAPPIER_DEV_TARGET_EXECUTION !== '1' || process.env.HAPPIER_E4_WORKER !== '1' || !binary || !isAbsolute(binary)) {
    throw new Error('Run only on the approved E4 worker with its installed Claude binary');
  }
  const abort = new AbortController();
  const receiver = await startReceiver();
  const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.claude', pluginId] } });
  let home: Awaited<ReturnType<typeof startFixtureHome>> | undefined;
  try {
    const settings = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1,
      connections: [{ v: 1, id: connectionId, role: 'named', displayName: 'E4 Cloudflare Account',
        displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1,
        source: { kind: 'contribution', contributionKey: `${pluginId}/cloudflare-ai-gateway-account` },
        endpointOverrides: [{ endpointTemplateId, baseUrl: accountBase, publicHeaders: { 'cf-aig-gateway-id': 'e4-gateway' } }] }],
      manualModelsByConnectionId: { [connectionId]: [{ id: modelId, addedAt: 1 }] },
      secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: ref }, byMachineId: {} } },
    });
    const resolved = resolveProviderConnectionForMachine({ connectionId, machineId, providerSettings: settings,
      registry: fixture.registry.contributes, dnsEvidenceByEndpointUrl: new Map([[accountBase, ['1.1.1.1']]]) });
    if (resolved.status !== 'resolved') throw new Error(`Account Messages connection could not resolve: ${resolved.status}`);
    let admittedSettings = ProviderSettingsV1Schema.parse({ ...settings,
      accountGrants: [{ v: 1, connectionId, confirmedAt: 1,
        connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint }],
    });
    let { catalog } = splitProviderSettingsV1(admittedSettings);
    home = await startFixtureHome(() => catalog);
    const snapshot = () => ({
      source: 'network' as const, scopeKey: resolveAccountSettingsScopeKey(credentials),
      settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1,
      settingsSecretsReadKeys: [], providerConnectionsCatalog: { status: 'ready' as const, revision: 1, catalog },
      savedSecretCatalogState: 'ready' as const, savedSecretResources: [secretResource],
    });
    const homeOrigin = home.origin;
    if (!fixture.registry.acquireAgentCatalogEntry) throw new Error('E4 requires the admitted Agent catalog');
    await fixture.registry.acquireAgentCatalogEntry(agentId);
    const models = createRuntimeProviderModelManagementServices({ machineId,
      runtimeStore: createProviderRuntimeStateStore({ happyHomeDir: fixture.happyHomeDir, machineId }),
      acquireRuntimeLease: async () => fixture.lease, featureGate: { isEnabled: () => true },
      getAccountSettingsSnapshot: snapshot, resolveAddresses: async () => ['1.1.1.1'],
      modelSettingsMutation: async () => { throw new Error('E4 does not mutate model settings'); },
    });
    const projection = await runWithServerHttpBaseUrl(homeOrigin, () => models.projectModels({
      machineId, agentTargetKey, sourceConnectionId: connectionId, mode: 'management',
    }));
    if (projection.status !== 'success') throw new Error(`Account Messages model projection: ${projection.status}`);
    const model = projection.groups.flatMap(group => group.rows).find(row => row.descriptor.id === modelId);
    if (!model) throw new Error('Account Messages model is missing from the real catalog');
    const compatibility = model.compatibility;
    if (compatibility.result.status === 'experimental') {
      admittedSettings = setProviderExperimentalConfirmationV1(admittedSettings, { connectionId, agentTargetKey,
        modelId: compatibility.result.confirmationScope.kind === 'connection' ? null : modelId,
        compatibilityFingerprint: compatibility.compatibilityFingerprint, confirmedAt: 1 });
      catalog = splitProviderSettingsV1(admittedSettings).catalog;
    }
    const launch = async (sessionId: string, backgroundTaskDirect?: true) => {
      const scope = { kind: 'session' as const, sessionId };
      const secretContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot: snapshot(),
        serverHttpBaseUrl: homeOrigin, isCurrent: async () => !abort.signal.aborted });
      return prepareDirectProviderLaunch<never>({ signal: abort.signal, selection, backendTarget, machineId, agentId, scope,
        previousBinding: null, confirmation: null, connectedServices: null, featureEnabled: true, backgroundTaskDirect,
      }, {
        resolvePrerequisites: async () => ({ ok: true }),
        createAuthorizationAttempt: context => createRuntimeProviderSpawnAuthorizationAttempt({ ...context,
          signal: abort.signal, scope, sessionId, backgroundTaskDirect, lease: fixture.lease,
          getAccountSettingsSnapshot: secretContext.readSnapshot, savedSecretOperationContext: secretContext,
          materializationBaseDir: fixture.happyHomeDir,
        }),
      });
    };
    await runWithServerHttpBaseUrl(homeOrigin, async () => {
      const native = await launch('e4-native');
      if (!native.ok) throwRefusal('native', native.error);
      if (native.kind !== 'provider') throw new Error('Native E4 did not produce the external binding');
      try {
        const admittedUrl = native.environment.ANTHROPIC_BASE_URL;
        if (!admittedUrl) throw new Error('Native Claude launch lost its admitted base URL');
        expect(new URL(admittedUrl).origin).toBe(new URL(accountBase).origin);
        const mapNativeUrl = bindAccountMessagesLoopback(admittedUrl, receiver.origin);
        input.mapUrl = mapNativeUrl;
        expect(() => pinnedHttp.openPinnedHttpStream({ url: 'https://unexpected.invalid/v1/messages',
          validatedAddresses: ['1.1.1.1'], headers: {}, method: 'POST', signal: abort.signal })).toThrow('E4 refused');
        expect(receiver.captures).toEqual([]);
        const execEnvironment = {
          PATH: process.env.PATH ?? '', HOME: fixture.happyHomeDir, CLAUDE_CONFIG_DIR: fixture.happyHomeDir,
          // Isolate incidental traffic as well as the admitted Messages destination.
          HTTPS_PROXY: receiver.origin, HTTP_PROXY: receiver.origin, ALL_PROXY: receiver.origin, NO_PROXY: '127.0.0.1',
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
        };
        const claude = execFileSync(binary, ['--version'], { env: execEnvironment, encoding: 'utf8' }).trim();
        console.log(JSON.stringify({ kind: 'e4_runtime', worker: hostname(), claude,
          source: process.env.HAPPIER_E4_SOURCE_PIN }));
        const exec = createStablePluginExecService({ signal: abort.signal, isOccurrenceCurrent: () => !abort.signal.aborted,
          inheritedEnvironment: execEnvironment, defaultCwd: fixture.happyHomeDir,
          resolvePath: async () => fixture.happyHomeDir,
          resolveExecutable: async () => { throw new Error('Expected the installed Claude system-tool grant'); },
          systemTools: { async resolve(request) {
            if (request.toolId !== 'claude-cli') throw new Error('Unexpected E4 system tool');
            return { grantId: 'e4-installed-claude', toolId: request.toolId, displayName: 'Claude', source: 'system',
              executablePath: binary, launch: { kind: 'binary', executablePath: binary, args: [] } };
          } },
        });
        const context = createClaudeNativeSdkQueryContext(exec);
        const query = new ClaudeSdkQuery({ ...context, spawnClient(spec, options) {
          const env = spec.launch.env;
          if (!env?.ANTHROPIC_BASE_URL) throw new Error('Claude Exec lost the admitted base URL');
          return context.spawnClient({ ...spec, launch: { ...spec.launch, env: {
            ...env, ANTHROPIC_BASE_URL: mapNativeUrl(env.ANTHROPIC_BASE_URL),
          } } }, options);
        } }, { prompt: 'Reply with a short greeting.', options: {
          env: { ...execEnvironment, ...native.environment }, abort: abort.signal, cwd: fixture.happyHomeDir,
          model: modelId, maxTurns: 1, settingSources: [],
        } });
        try {
          for await (const event of query) {
            if (event.type === 'result') break;
          }
        } catch (error) {
          if (!receiver.captures.some(capture => capture.path.endsWith('/messages'))) throwRefusal('native', error);
        } finally { await query.dispose(); }
      } finally { await native.cleanupOnExit?.(); }
      const nativeRequests = receiver.captures.splice(0).filter(capture => capture.path.endsWith('/messages'));
      for (const record of nativeRequests) console.log(JSON.stringify({ ...record, arm: 'native' }));
      expect(nativeRequests.length).toBeGreaterThan(0);
      expect(nativeRequests.every(capture => capture.method === 'POST' && capture.gatewayHeaderPresent)).toBe(true);
      const background = await launch('e4-background', true);
      if (!background.ok) throwRefusal('background', background.error);
      if (background.kind !== 'backgroundTask') throw new Error('E4 did not produce the direct background generator');
      try {
        const committed = await background.revalidateBeforeCommit(abort.signal);
        if (!committed.ok) throwRefusal('background', committed.error);
        await background.generateBackgroundTaskText('Reply with a short greeting.', abort.signal).catch(error => throwRefusal('background', error));
      } finally { await background.cleanupOnExit?.(); }
      const backgroundRequests = receiver.captures.filter(capture => capture.path.endsWith('/messages'));
      for (const record of backgroundRequests) console.log(JSON.stringify({ ...record, arm: 'background' }));
      expect(backgroundRequests).toEqual([{ kind: 'messages_capture', method: 'POST',
        path: '/client/v4/accounts/<account>/ai/v1/messages', gatewayHeaderPresent: true }]);
      expect(nativeRequests.map(capture => capture.path))
        .toEqual(nativeRequests.map(() => '/client/v4/accounts/<account>/ai/v1/messages'));
    });
  } finally {
    abort.abort();
    await Promise.all([fixture.dispose(), home?.close(), receiver.close()]);
  }
}, 75_000);
