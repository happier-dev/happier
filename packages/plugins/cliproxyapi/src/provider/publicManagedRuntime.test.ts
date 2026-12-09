import { spawn, type ChildProcess } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { projectActionFailureCauseV1 } from '@happier-dev/plugin-sdk/errors';

import type {
  ConnectedAccountsService,
  ConnectedAccountBindingSummary,
} from '@happier-dev/plugin-sdk/connected-accounts';
import type {
  ManagedProviderRuntime,
} from '@happier-dev/plugin-sdk/providers';
import type {
  ManagedServiceHandle,
  ManagedServiceResponse,
  ManagedServiceSnapshot,
  ManagedServices,
} from '@happier-dev/plugin-sdk/managed-services';

import { CLIPROXYAPI_MANAGED_PURPOSE_FAMILIES } from './managedContract.js';
import { CLIPROXYAPI_PUBLIC_MANAGED_PROVIDER_RUNTIME } from './publicManagedRuntime.js';
import { CLIPROXYAPI_STATIC_MODEL_SDK_VERSION } from './staticModels.generated.js';

type ManagedPurpose = typeof CLIPROXYAPI_MANAGED_PURPOSE_FAMILIES[number]['purpose'];

const isOptInFamily = (family: typeof CLIPROXYAPI_MANAGED_PURPOSE_FAMILIES[number]) => 'explicitOptIn' in family && family.explicitOptIn === true;
const projectManagedPurposeFamily = (family: typeof CLIPROXYAPI_MANAGED_PURPOSE_FAMILIES[number]) => ({
  ...family.authEntry,
  purpose: family.purpose,
  allowedHttpsOrigins: family.origins,
  protocols: family.protocols,
  endpointTemplateIds: ['cliproxyapi-openai-responses', 'cliproxyapi-openai-chat', 'cliproxyapi-anthropic'],
});
// Opt-in upstreams are configured only while bound; these launch snapshots bind none of them.
const managedPurposeFamilies = CLIPROXYAPI_MANAGED_PURPOSE_FAMILIES.filter((family) => !isOptInFamily(family)).map((family) => ({
  ...family.authEntry,
  purpose: family.purpose,
  allowedHttpsOrigins: family.origins,
  protocols: family.protocols,
  endpointTemplateIds: ['cliproxyapi-openai-responses', 'cliproxyapi-openai-chat', 'cliproxyapi-anthropic'],
}));

const healthySnapshot = Object.freeze({
  id: 'cliproxyapi-managed',
  state: 'healthy',
  mode: 'spawn',
  baseUrl: 'http://127.0.0.1:45123',
  startedAtMs: 1,
  lastHealthyAtMs: 2,
  diagnostics: Object.freeze([]),
  diagnosticsTruncated: false,
} satisfies ManagedServiceSnapshot);

function bindingFor(purpose: ManagedPurpose): ConnectedAccountBindingSummary {
  const service = CLIPROXYAPI_MANAGED_PURPOSE_FAMILIES.find((family) => family.purpose === purpose)!.connectedAccount.service;
  return Object.freeze({
    purpose,
    service,
    account: Object.freeze({
      service,
      accountId: `${purpose}-account`,
    }),
    target: Object.freeze({ kind: 'account' as const, displayName: purpose }),
  });
}

function connectedAccounts(boundPurposes: readonly ManagedPurpose[]): Readonly<{
  service: ConnectedAccountsService;
  getBinding: ReturnType<typeof vi.fn<ConnectedAccountsService['getBinding']>>;
}> {
  const bound = new Set(boundPurposes);
  const getBinding = vi.fn<ConnectedAccountsService['getBinding']>(async (purpose) => (
    CLIPROXYAPI_MANAGED_PURPOSE_FAMILIES.some((family) => family.purpose === purpose)
      ? (bound.has(purpose as ManagedPurpose) ? bindingFor(purpose as ManagedPurpose) : null)
      : null
  ));
  return Object.freeze({
    getBinding,
    service: Object.freeze({
      getBinding,
      async requestSelection() {
        throw new Error('selection is unavailable during managed start');
      },
      async materialize() {
        throw new Error('materialization is unavailable during managed start');
      },
      async listAccounts() {
        throw new Error('account listing is unavailable during managed start');
      },
      async materializeListedAccount() {
        throw new Error('exact-listed materialization is unavailable during managed start');
      },
      watch() { return Object.freeze({ dispose() {} }); },
    }) satisfies ConnectedAccountsService,
  });
}

function healthyIdentity(boundPurposes: readonly ManagedPurpose[]) {
  // The wrapper reports every configured purpose: always-on families plus bound opt-in ones.
  const families = CLIPROXYAPI_MANAGED_PURPOSE_FAMILIES
    .filter((family) => !isOptInFamily(family) || boundPurposes.includes(family.purpose))
    .map(projectManagedPurposeFamily);
  return Object.freeze({
    v: 1,
    contractVersion: 'happier.cliproxyapi-managed/v3',
    sdkVersion: CLIPROXYAPI_STATIC_MODEL_SDK_VERSION,
    wrapperBuildVersion: 'cliproxyapi-test-build',
    protocols: [...new Set(families.flatMap((family) => family.protocols))],
    purposes: families.map((family) => Object.freeze({
      consumer: Object.freeze({
        pluginId: 'happier.provider.cliproxyapi',
        localId: 'cliproxyapi',
      }),
      purpose: family.purpose,
    })),
    modelListEnabled: true,
    sourceClass: 'connected_account',
  });
}

function healthResponse(boundPurposes: readonly ManagedPurpose[]): ManagedServiceResponse {
  return Object.freeze({
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: Object.freeze({ 'content-type': 'application/json' }),
    body: new Response(JSON.stringify(healthyIdentity(boundPurposes))).body,
  });
}

function managedService(boundPurposes: readonly ManagedPurpose[]): ManagedServiceHandle {
  return Object.freeze({
    snapshot: () => healthySnapshot,
    observe: vi.fn(() => Object.freeze({ dispose() {} })),
    waitUntilHealthy: vi.fn(async () => healthySnapshot),
    request: vi.fn(async () => healthResponse(boundPurposes)),
    stop: vi.fn(async () => Object.freeze({ status: 'stopped' as const })),
    dispose: vi.fn(async () => undefined),
  });
}

const requestedEndpointTemplateIds = Object.freeze([
  'cliproxyapi-openai-responses',
  'cliproxyapi-openai-chat',
  'cliproxyapi-anthropic',
]);

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const MANAGED_RUNTIME_ROOT = join(PACKAGE_ROOT, 'managed-runtime');
const MANAGED_PURPOSE_CONFIGURATION_ENV =
  'HAPPIER_CLIPROXYAPI_MANAGED_PURPOSE_CONFIGURATION';
const DOWNSTREAM_BEARER_ENV = 'HAPPIER_CLIPROXYAPI_DOWNSTREAM_BEARER';
const CONSUMER_ACCESS_PATH_ENV = 'HAPPIER_CLIPROXYAPI_CONSUMER_ACCESS_PATH';
const DOWNSTREAM_BEARER = 'cliproxyapi-composed-downstream-bearer';
const CONSUMER_BEARER = Buffer.alloc(32, 11).toString('base64url');

type ChildExit = Readonly<{
  code: number | null;
  signal: NodeJS.Signals | null;
}>;

type DeclaredPurpose = Readonly<{
  consumer: Readonly<{ pluginId: string; localId: string }>;
  purpose: string;
  protocols: readonly string[];
}>;

type SpawnedManagedWrapper = Readonly<{
  handle: ManagedServiceHandle;
  purposeConfiguration: string;
}>;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readDeclaredPurposes(purposeConfiguration: string): readonly DeclaredPurpose[] {
  const parsed: unknown = JSON.parse(purposeConfiguration);
  if (!isRecord(parsed) || parsed.v !== 3 || !Array.isArray(parsed.purposes)) {
    throw new Error('managed purpose declaration is invalid');
  }
  return Object.freeze(parsed.purposes.map((value) => {
    if (!isRecord(value) || !isRecord(value.consumer)
      || typeof value.consumer.pluginId !== 'string'
      || typeof value.consumer.localId !== 'string'
      || typeof value.purpose !== 'string'
      || !Array.isArray(value.protocols)
      || value.protocols.some((protocol) => typeof protocol !== 'string')) {
      throw new Error('managed purpose declaration row is invalid');
    }
    return Object.freeze({
      consumer: Object.freeze({
        pluginId: value.consumer.pluginId,
        localId: value.consumer.localId,
      }),
      purpose: value.purpose,
      protocols: Object.freeze([...value.protocols]),
    });
  }));
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => {
    setTimeout(resolveDelay, milliseconds);
  });
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolveListen, rejectListen) => {
    const rejectOnce = (error: Error): void => {
      server.off('error', rejectOnce);
      rejectListen(error);
    };
    server.once('error', rejectOnce);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectOnce);
      resolveListen();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('test HTTP server did not receive a loopback port');
  }
  return address.port;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolveClose, rejectClose) => {
    server.close((error) => {
      if (error) {
        rejectClose(error);
        return;
      }
      resolveClose();
    });
  });
}

function awaitChildExit(child: ChildProcess): Promise<ChildExit> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(Object.freeze({
      code: child.exitCode,
      signal: child.signalCode,
    }));
  }
  return new Promise((resolveExit) => {
    let settled = false;
    const resolveOnce = (result: ChildExit): void => {
      if (settled) return;
      settled = true;
      resolveExit(result);
    };
    child.once('exit', (code, signal) => {
      resolveOnce(Object.freeze({ code, signal }));
    });
    child.once('error', () => {
      resolveOnce(Object.freeze({ code: null, signal: null }));
    });
  });
}

async function buildManagedWrapper(root: string): Promise<string> {
  const operatingSystem = process.platform === 'win32'
    ? 'windows'
    : process.platform;
  const architecture = process.arch === 'x64' ? 'amd64' : process.arch;
  if (
    (operatingSystem !== 'darwin' && operatingSystem !== 'linux'
      && operatingSystem !== 'windows')
    || (architecture !== 'amd64' && architecture !== 'arm64')
  ) {
    throw new Error(
      `CLIProxyAPI composed wrapper test does not support ${process.platform}/${process.arch}`,
    );
  }
  const executable = join(
    root,
    `happier-cliproxyapi-managed${operatingSystem === 'windows' ? '.exe' : ''}`,
  );
  const child = spawn('go', [
    '-C',
    MANAGED_RUNTIME_ROOT,
    'run',
    './tools/build',
    '--target',
    `${operatingSystem}-${architecture}`,
    '--output',
    executable,
  ], {
    env: {
      ...process.env,
      HAPPIER_VERSION: 'cliproxyapi-composed-test',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  const exit = await awaitChildExit(child);
  if (exit.code !== 0) {
    throw new Error(
      `build managed CLIProxyAPI wrapper exited ${String(exit.code)} ${stderr}`,
    );
  }
  return executable;
}

async function spawnManagedWrapper(input: Readonly<{
  executable: string;
  spec: Parameters<ManagedServices['supervise']>[0];
  capabilityPath: string;
  boundPurposes: readonly ManagedPurpose[];
  outboundProxyPort: number;
}>): Promise<SpawnedManagedWrapper> {
  if (input.spec.mode.kind !== 'spawn') {
    throw new Error('CLIProxyAPI managed runtime must use the spawn mode');
  }
  const purposeConfiguration = input.spec.mode.launch.env[
    MANAGED_PURPOSE_CONFIGURATION_ENV
  ];
  if (typeof purposeConfiguration !== 'string') {
    throw new Error('CLIProxyAPI managed runtime did not emit its purpose declaration');
  }
  const consumerAccessPath = join(dirname(input.capabilityPath), 'consumers.json');
  await writeFile(consumerAccessPath, JSON.stringify({ v: 1, consumers: [{
    token: CONSUMER_BEARER,
    capabilityPath: input.capabilityPath,
    purposes: input.boundPurposes.map((purpose) => ({
      consumer: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' }, purpose,
    })),
  }] }), { mode: 0o600 });
  const portServer = createServer();
  const port = await listen(portServer);
  await close(portServer);
  const baseUrl = `http://127.0.0.1:${port}`;
  let startupError: Error | null = null;
  const child = spawn(input.executable, [], {
    env: {
      ...process.env,
      // This exact producer-owned value is what the real wrapper consumes.
      ...input.spec.mode.launch.env,
      PORT: String(port),
      [DOWNSTREAM_BEARER_ENV]: DOWNSTREAM_BEARER,
      [CONSUMER_ACCESS_PATH_ENV]: consumerAccessPath,
      HTTP_PROXY: `http://127.0.0.1:${input.outboundProxyPort}`,
      HTTPS_PROXY: `http://127.0.0.1:${input.outboundProxyPort}`,
      http_proxy: `http://127.0.0.1:${input.outboundProxyPort}`,
      https_proxy: `http://127.0.0.1:${input.outboundProxyPort}`,
      NO_PROXY: '127.0.0.1,localhost',
      no_proxy: '127.0.0.1,localhost',
    },
    stdio: ['pipe', 'ignore', 'pipe'],
    windowsHide: true,
  });
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  child.once('error', (error) => {
    startupError = error;
  });
  const exit = awaitChildExit(child);
  let disposed = false;
  let ready = false;
  const snapshot = (): ManagedServiceSnapshot => Object.freeze({
    id: 'cliproxyapi-managed',
    state: ready ? 'healthy' : 'running',
    mode: 'spawn',
    baseUrl,
    startedAtMs: 1,
    lastHealthyAtMs: ready ? 1 : null,
    diagnostics: Object.freeze([]),
    diagnosticsTruncated: false,
  } satisfies ManagedServiceSnapshot);
  const dispose = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await Promise.race([exit, delay(10_000)]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await exit;
      }
    }
  };
  const handle = Object.freeze({
    snapshot,
    observe() {
      return Object.freeze({ dispose() {} });
    },
    async waitUntilHealthy(options) {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        if (options?.signal?.aborted) {
          throw options.signal.reason ?? new Error('managed wrapper health was aborted');
        }
        if (startupError !== null) throw startupError;
        if (child.exitCode !== null || child.signalCode !== null) {
          throw new Error(
            `managed CLIProxyAPI wrapper exited before health ${String(child.exitCode)} ${stderr}`,
          );
        }
        try {
          const response = await fetch(`${baseUrl}/healthz`, {
            signal: options?.signal,
          });
          await response.body?.cancel();
          if (response.status === 200) {
            ready = true;
            return snapshot();
          }
        } catch (error) {
          if (options?.signal?.aborted) throw error;
        }
        await delay(25);
      }
      throw new Error(`managed CLIProxyAPI wrapper did not become healthy ${stderr}`);
    },
    async request(request) {
      const response = await fetch(new URL(request.pathAndQuery, baseUrl), {
        method: request.method ?? 'GET',
        headers: {
          ...request.headers,
          authorization: `Bearer ${request.pathAndQuery === '/healthz' ? DOWNSTREAM_BEARER : CONSUMER_BEARER}`,
        },
        body: request.body,
        signal: request.signal,
      });
      return Object.freeze({
        ok: response.ok,
        status: response.status,
        statusText: response.statusText,
        headers: Object.freeze(Object.fromEntries(response.headers.entries())),
        body: response.body,
      } satisfies ManagedServiceResponse);
    },
    async stop() {
      await dispose();
      return Object.freeze({ status: 'stopped' as const });
    },
    dispose,
  } satisfies ManagedServiceHandle);
  return Object.freeze({ handle, purposeConfiguration });
}

async function responseStatus(
  service: ManagedServiceHandle,
  pathAndQuery: string,
  method: 'GET' | 'POST',
  model?: string,
): Promise<number> {
  const response = await service.request({
    pathAndQuery,
    method,
    headers: Object.freeze({
      authorization: `Bearer ${DOWNSTREAM_BEARER}`,
      'content-type': 'application/json',
    }),
    body: method === 'POST' ? new TextEncoder().encode(JSON.stringify({ model, max_tokens: 16, messages: [{ role: 'user', content: 'hello' }], input: 'hello' })) : undefined,
  });
  await response.body?.cancel();
  return response.status;
}

async function catalogModelIds(service: ManagedServiceHandle): Promise<readonly string[]> {
  const response = await service.request({
    pathAndQuery: '/v1/models',
    method: 'GET',
    headers: Object.freeze({ authorization: `Bearer ${DOWNSTREAM_BEARER}` }),
  });
  if (response.status !== 200 || response.body === null) {
    await response.body?.cancel();
    throw new Error(`managed wrapper catalog status = ${response.status}`);
  }
  const parsed: unknown = await new Response(response.body).json();
  if (!isRecord(parsed) || !Array.isArray(parsed.data)) {
    throw new Error('managed wrapper catalog has an invalid shape');
  }
  return Object.freeze(parsed.data.map((row) => {
    if (!isRecord(row) || typeof row.id !== 'string') {
      throw new Error('managed wrapper catalog row has no model id');
    }
    return row.id;
  }));
}

async function healthIdentity(service: ManagedServiceHandle): Promise<unknown> {
  const response = await service.request({ pathAndQuery: '/healthz', method: 'GET' });
  if (response.status !== 200 || response.body === null) {
    await response.body?.cancel();
    throw new Error(`managed wrapper health status = ${response.status}`);
  }
  return new Response(response.body).json();
}

describe('CLIProxyAPI managed runtime bound-purpose launch snapshot', () => {
  it('opts only the selected saved gateway into the wire projection', async () => {
    vi.stubEnv('HAPPIER_CLIPROXYAPI_WIRE_PROJECTION_CONNECTION_ID', 'gateway-wire-replay');
    try {
      const requests = [
        { reason: 'catalogProbe', connectionId: 'gateway-wire-replay', connectionRevision: 1 },
        { reason: 'sessionDemand', connectionId: 'gateway-wire-replay', connectionRevision: 1 },
        { reason: 'sessionDemand', connectionId: 'gateway-other', connectionRevision: 1 },
        { reason: 'explicitStartLocal' },
      ] as const;
      const supervise = vi.fn<ManagedServices['supervise']>(async () => managedService(['meta-upstream']));
      const context = {
        connectedAccounts: connectedAccounts(['meta-upstream']).service,
        managedServices: { dependencies: {} as never, supervise },
        signal: new AbortController().signal,
      };
      for (const request of requests) {
        await CLIPROXYAPI_PUBLIC_MANAGED_PROVIDER_RUNTIME.start({
          ...request,
          endpointTemplateIds: requestedEndpointTemplateIds,
        }, context);
      }
      const configuration = supervise.mock.calls.map(([spec]) => {
        if (spec.mode.kind !== 'spawn') throw new Error('Missing physical gateway spec');
        return JSON.parse(spec.mode.launch.env!.HAPPIER_CLIPROXYAPI_MANAGED_PURPOSE_CONFIGURATION!);
      });
      expect(configuration.map((value) => value.wireProjection))
        .toEqual([true, true, undefined, undefined]);
      expect(configuration[0]).toEqual(configuration[1]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('accepts managed health metadata beyond former byte caps with unordered declarations', async () => {
    const identity = healthyIdentity(['openai-upstream']);
    const extended = { ...identity, wrapperBuildVersion: ` ${'build'.repeat(8192)} `,
      diagnostics: { ready: true }, protocols: [...identity.protocols].reverse(),
      purposes: [...identity.purposes].reverse().map(purpose => ({ ...purpose, detail: 'ready',
        consumer: { ...purpose.consumer, displayName: 'Managed gateway' } })) };
    const service = { ...managedService(['openai-upstream']),
      request: vi.fn(async () => ({ ...healthResponse(['openai-upstream']), body: Response.json(extended).body })) };
    const result = await CLIPROXYAPI_PUBLIC_MANAGED_PROVIDER_RUNTIME.start({ reason: 'sessionDemand',
      endpointTemplateIds: requestedEndpointTemplateIds }, {
      connectedAccounts: connectedAccounts(['openai-upstream']).service,
      managedServices: { dependencies: {} as never, supervise: async () => service },
      signal: new AbortController().signal,
    });
    expect(result.endpoints.map(endpoint => endpoint.endpointTemplateId)).toEqual(requestedEndpointTemplateIds);
    expect(service.dispose).not.toHaveBeenCalled();
  });

  it.each([
    { contractVersion: 'wrong-contract' }, { sdkVersion: 'wrong-sdk' }, { v: 2 },
    { protocols: ['openai-chat'] }, { purposes: [] },
    { sourceClass: 'provider_connection' }, { modelListEnabled: false },
  ])('refuses mismatched managed health facts and disposes the service (%j)', async mismatch => {
    const service = { ...managedService(['openai-upstream']), request: vi.fn(async () => ({
      ...healthResponse(['openai-upstream']), body: Response.json({ ...healthyIdentity(['openai-upstream']), ...mismatch }).body,
    })) };
    await expect(CLIPROXYAPI_PUBLIC_MANAGED_PROVIDER_RUNTIME.start({ reason: 'sessionDemand',
      endpointTemplateIds: requestedEndpointTemplateIds }, {
      connectedAccounts: connectedAccounts(['openai-upstream']).service,
      managedServices: { dependencies: {} as never, supervise: async () => service },
      signal: new AbortController().signal,
    })).rejects.toThrow('identity mismatch');
    expect(service.dispose).toHaveBeenCalledOnce();
  });

  it('preserves a typed readiness refusal when releasing the managed service also fails', async () => {
    const refusal = new PluginError({ code: 'plugin_managed_server_health_timeout' });
    const service = { ...managedService(['openai-upstream']),
      snapshot: () => ({ ...healthySnapshot, state: 'running' as const, lastHealthyAtMs: null }),
      waitUntilHealthy: vi.fn().mockRejectedValue(refusal),
      dispose: vi.fn().mockRejectedValue(new Error('Managed process cleanup failed')),
    };
    const pending = CLIPROXYAPI_PUBLIC_MANAGED_PROVIDER_RUNTIME.start({ reason: 'sessionDemand',
      connectionId: 'gateway-readiness', connectionRevision: 1, endpointTemplateIds: requestedEndpointTemplateIds }, {
      connectedAccounts: connectedAccounts(['openai-upstream']).service,
      managedServices: { dependencies: {} as never, supervise: async () => service },
      signal: new AbortController().signal,
    });
    await expect(pending).rejects.toBeInstanceOf(Error);
    expect(await pending.catch(error => projectActionFailureCauseV1(error))).toMatchObject({
      phase: 'providers.cliproxyapi.readiness', errorCode: refusal.code,
    });
    expect(service.dispose).toHaveBeenCalledOnce();
  });

  it('uses one authenticated identity read and no startup probes on an already healthy runtime', async () => {
    const bound = ['openai-upstream'] as const;
    const service = managedService(bound);
    await expect(CLIPROXYAPI_PUBLIC_MANAGED_PROVIDER_RUNTIME.start({
      reason: 'explicitStartLocal', connectionId: 'gateway-warm', connectionRevision: 1,
      endpointTemplateIds: [...requestedEndpointTemplateIds],
    }, {
      connectedAccounts: connectedAccounts(bound).service,
      managedServices: { dependencies: {} as never, supervise: async () => service },
      signal: new AbortController().signal,
    })).resolves.toMatchObject({ service });
    expect(service.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: 'GET', pathAndQuery: '/healthz',
    }));
    expect(service.waitUntilHealthy).not.toHaveBeenCalled();
  });

  it('starts all exact binding reads before the first family settles', async () => {
    const bound = ['openai-upstream'] as const;
    const services = connectedAccounts(bound);
    const original = services.getBinding.getMockImplementation()!;
    let release!: () => void;
    const firstBinding = new Promise<void>(resolve => { release = resolve; });
    services.getBinding.mockImplementationOnce(async (...args) => {
      await firstBinding;
      return original(...args);
    });
    const supervise = vi.fn<ManagedServices['supervise']>(async () => managedService(bound));
    const pending = CLIPROXYAPI_PUBLIC_MANAGED_PROVIDER_RUNTIME.start({
      reason: 'sessionDemand', connectionId: 'gateway-one', connectionRevision: 1,
      endpointTemplateIds: [...requestedEndpointTemplateIds],
    }, {
      connectedAccounts: services.service,
      managedServices: { dependencies: {} as never, supervise },
      signal: new AbortController().signal,
    });
    const bindingReadsBeforeFirstSettlement = services.getBinding.mock.calls.map(([purpose]) => purpose);
    release();
    await expect(pending).resolves.toMatchObject({ service: expect.any(Object) });
    expect(bindingReadsBeforeFirstSettlement).toEqual(CLIPROXYAPI_MANAGED_PURPOSE_FAMILIES.map(family => family.purpose));
  });

  it('G1 declares stable physical purpose families and consumer-scoped authority', async () => {
    const services = connectedAccounts(['openai-upstream']);
    const supervise = vi.fn<ManagedServices['supervise']>(async () => managedService(['openai-upstream', 'anthropic-upstream']));
    await CLIPROXYAPI_PUBLIC_MANAGED_PROVIDER_RUNTIME.start({
      reason: 'sessionDemand', connectionId: 'gateway-one', connectionRevision: 1,
      endpointTemplateIds: [...requestedEndpointTemplateIds],
    }, {
      connectedAccounts: services.service,
      managedServices: { dependencies: {} as never, supervise },
      signal: new AbortController().signal,
    });
    const spec = supervise.mock.calls[0]?.[0];
    expect(spec).toMatchObject({ requestAuth: { kind: 'connectedAccountConsumerAccessPath', injectEnvironmentKey: 'HAPPIER_CLIPROXYAPI_CONSUMER_ACCESS_PATH' } });
    if (spec?.mode.kind !== 'spawn') throw new Error('Missing physical gateway spec');
    const configuration = JSON.parse(spec.mode.launch.env!.HAPPIER_CLIPROXYAPI_MANAGED_PURPOSE_CONFIGURATION!);
    expect(configuration.purposes.map((purpose: { purpose: string }) => purpose.purpose))
      .toEqual(managedPurposeFamilies.map((family) => family.purpose));
  });

  it.each([
    { boundPurpose: 'openai-upstream', expectedProtocols: undefined },
    { boundPurpose: 'openrouter-upstream', expectedProtocols: ['openai-chat', 'openai-responses', 'anthropic'] },
  ] as const)('configures the OpenRouter route according to the binding for $boundPurpose', async ({
    boundPurpose, expectedProtocols,
  }) => {
    const boundPurposes = [boundPurpose];
    const supervise = vi.fn<ManagedServices['supervise']>(async () => managedService(boundPurposes));
    await CLIPROXYAPI_PUBLIC_MANAGED_PROVIDER_RUNTIME.start({
      reason: 'explicitStartLocal',
      endpointTemplateIds: requestedEndpointTemplateIds,
    }, {
      connectedAccounts: connectedAccounts(boundPurposes).service,
      managedServices: { dependencies: {} as never, supervise },
      signal: new AbortController().signal,
    });
    const spec = supervise.mock.calls[0]?.[0];
    if (spec?.mode.kind !== 'spawn') throw new Error('Missing physical gateway spec');
    const routes = readDeclaredPurposes(spec.mode.launch.env![MANAGED_PURPOSE_CONFIGURATION_ENV]!);
    expect(routes.find(({ purpose }) => purpose === 'openrouter-upstream')?.protocols)
      .toEqual(expectedProtocols);
  });

  it.each([
    {
      name: 'OpenAI only',
      boundPurposes: ['openai-upstream'] as const,
      expectedEndpointTemplateIds: [
        'cliproxyapi-openai-responses',
        'cliproxyapi-openai-chat',
        'cliproxyapi-anthropic',
      ],
    },
    {
      name: 'Claude only',
      boundPurposes: ['anthropic-upstream'] as const,
      expectedEndpointTemplateIds: ['cliproxyapi-openai-responses', 'cliproxyapi-openai-chat', 'cliproxyapi-anthropic'],
    },
    {
      name: 'both families',
      boundPurposes: ['openai-upstream', 'anthropic-upstream'] as const,
      expectedEndpointTemplateIds: [
        'cliproxyapi-openai-responses',
        'cliproxyapi-openai-chat',
        'cliproxyapi-anthropic',
      ],
    },
  ] as const)('derives $name serving facts from one non-secret purpose snapshot', async ({
    boundPurposes,
    expectedEndpointTemplateIds,
  }) => {
    const accounts = connectedAccounts(boundPurposes);
    const service = managedService(boundPurposes);
    const supervise = vi.fn<ManagedServices['supervise']>(async () => service);
    const signal = new AbortController().signal;

    const result = await CLIPROXYAPI_PUBLIC_MANAGED_PROVIDER_RUNTIME.start({
      reason: 'explicitStartLocal',
      endpointTemplateIds: requestedEndpointTemplateIds,
    }, {
      connectedAccounts: accounts.service,
      managedServices: Object.freeze({
        dependencies: Object.freeze({}) as never,
        supervise,
      }),
      signal,
    });

    const purposeConfiguration = JSON.stringify({
      v: 3,
      modelListEnabled: true,
      purposes: managedPurposeFamilies.map((family) => ({
        id: family.id,
        provider: family.provider,
        consumer: {
          pluginId: 'happier.provider.cliproxyapi',
          localId: 'cliproxyapi',
        },
        purpose: family.purpose,
        allowedHttpsOrigins: family.allowedHttpsOrigins,
        protocols: family.protocols,
      })),
    });
    expect(accounts.getBinding).toHaveBeenNthCalledWith(
      1,
      'openai-upstream',
      { signal },
    );
    expect(accounts.getBinding).toHaveBeenNthCalledWith(
      2,
      'anthropic-upstream',
      { signal },
    );
    // Every family's binding is read, including opt-in upstreams that stay unconfigured while unbound.
    expect(accounts.getBinding).toHaveBeenCalledTimes(CLIPROXYAPI_MANAGED_PURPOSE_FAMILIES.length);
    expect(supervise).toHaveBeenCalledWith(expect.objectContaining({
      mode: expect.objectContaining({
        launch: expect.objectContaining({
          // The host materializes this exact path: the native CLI payload stages
          // it and the npm CLI postinstall extracts it into the same runtime
          // root, then records it in the canonical runtime-asset manifest.
          executable: {
            kind: 'packaged-runtime-binary',
            directorySegments: ['tools', 'unpacked'],
            executableBaseName: 'happier-cliproxyapi-managed',
          },
          env: {
            HOST: '127.0.0.1',
            HAPPIER_CLIPROXYAPI_MANAGED_PURPOSE_CONFIGURATION:
              purposeConfiguration,
          },
        }),
      }),
    }), { signal });
    expect(JSON.stringify(supervise.mock.calls[0]?.[0]))
      .not.toContain('-account');
    expect(service.request).toHaveBeenCalledOnce();
    expect(result.endpoints.map((endpoint) => endpoint.endpointTemplateId))
      .toEqual(expectedEndpointTemplateIds);
  });

  it('composes the TypeScript declaration with the real wrapper for sparse bound purposes', async () => {
    const signal = new AbortController().signal;
    const root = await mkdtemp(join(tmpdir(), 'happier-cliproxyapi-composed-'));
    try {
      const executable = await buildManagedWrapper(root);
      for (const testCase of [
        {
          name: 'OpenAI only',
          boundPurposes: ['openai-upstream'] as const,
          expectedEndpointTemplateIds: [
            'cliproxyapi-openai-responses',
            'cliproxyapi-openai-chat',
            'cliproxyapi-anthropic',
          ],
          boundModelId: 'gpt-6.1-sol',
          unboundModelId: 'claude-sonnet-4-6',
        },
        {
          name: 'Claude only',
          boundPurposes: ['anthropic-upstream'] as const,
          expectedEndpointTemplateIds: ['cliproxyapi-openai-responses', 'cliproxyapi-openai-chat', 'cliproxyapi-anthropic'],
          boundModelId: 'claude-sonnet-4-6',
          unboundModelId: 'gpt-6.1-sol',
        },
      ] as const) {
        const requestAuthEffects = { count: 0 };
        const requestAuthServer = createServer((_request, response) => {
          requestAuthEffects.count += 1;
          response.writeHead(500, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ ok: false, error: { code: 'unexpected' } }));
  });
        const outboundTargets: string[] = [];
        const outboundProxy = createServer((request, response) => {
          outboundTargets.push(request.url ?? 'missing HTTP proxy target');
          response.writeHead(502);
          response.end();
        });
        outboundProxy.on('connect', (request, socket) => {
          outboundTargets.push(request.url ?? 'missing CONNECT target');
          socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        });
        const requestAuthPort = await listen(requestAuthServer);
        const outboundProxyPort = await listen(outboundProxy);
        const caseRoot = join(root, testCase.name.toLowerCase().replaceAll(' ', '-'));
        const capabilityPath = join(caseRoot, 'request-auth', 'capability.json');
        await mkdir(dirname(capabilityPath), { recursive: true, mode: 0o700 });
        await writeFile(capabilityPath, JSON.stringify({
          v: 2,
          materializationId: `cliproxyapi-composed-${testCase.name}`,
          subjectScopeDigest: 'a'.repeat(64),
          capability: Buffer.alloc(32, 7).toString('base64url'),
          httpPort: requestAuthPort,
        }), { mode: 0o600 });
        if (process.platform !== 'win32') await chmod(capabilityPath, 0o600);

        let wrapper: SpawnedManagedWrapper | null = null;
        try {
          const sparseAccounts = connectedAccounts(testCase.boundPurposes);
          const result = await CLIPROXYAPI_PUBLIC_MANAGED_PROVIDER_RUNTIME.start({
            reason: 'explicitStartLocal',
            endpointTemplateIds: requestedEndpointTemplateIds,
          }, {
            connectedAccounts: sparseAccounts.service,
            managedServices: Object.freeze({
              dependencies: Object.freeze({}) as never,
              async supervise(spec) {
                wrapper = await spawnManagedWrapper({
                  executable,
                  spec,
                  capabilityPath,
                  boundPurposes: testCase.boundPurposes,
                  outboundProxyPort,
                });
                return wrapper.handle;
              },
            }),
            signal,
          });
          if (wrapper === null) throw new Error('managed wrapper was never supervised');

          const declaredPurposes = readDeclaredPurposes(wrapper.purposeConfiguration);
          const actualHealthIdentity = await healthIdentity(result.service);
          if (!isRecord(actualHealthIdentity)) {
            throw new Error('managed wrapper health identity is invalid');
          }
          expect(actualHealthIdentity.protocols).toEqual(
            [...new Set(declaredPurposes.flatMap((purpose) => purpose.protocols))],
          );
          expect(actualHealthIdentity.purposes).toEqual(
            declaredPurposes.map((purpose) => ({
              consumer: purpose.consumer,
              purpose: purpose.purpose,
            })),
          );
          expect(actualHealthIdentity.modelListEnabled).toBe(true);
          expect(result.endpoints.map((endpoint) => endpoint.endpointTemplateId))
            .toEqual(testCase.expectedEndpointTemplateIds);

          const modelIds = await catalogModelIds(result.service);
          expect(modelIds).toContain(testCase.boundModelId);
          expect(modelIds).not.toContain(testCase.unboundModelId);
          for (const route of ['/v1/messages', '/v1/responses', '/v1/chat/completions']) {
            expect(await responseStatus(result.service, route, 'POST', testCase.unboundModelId)).toBeGreaterThanOrEqual(400);
          }
          expect(requestAuthEffects.count).toBe(0);
          // The embedded SDK starts catalog updaters and Antigravity's sentinel-only
          // probe even for sparse consumers. Keep those probes enabled; the
          // proxy refuses their CONNECTs and the broker remains untouched.
          expect(outboundTargets.filter((target) => ![
            'registry.npmjs.org:443',
            'raw.githubusercontent.com:443',
            'models.router-for.me:443',
            'antigravity-hub-auto-updater-974169037036.us-central1.run.app:443',
            ...CLIPROXYAPI_MANAGED_PURPOSE_FAMILIES
              .filter((family) => family.authEntry.provider === 'antigravity')
              .flatMap((family) => family.origins.map((origin) => `${new URL(origin).host}:443`)),
          ].includes(target))).toEqual([]);
        } finally {
          await wrapper?.handle.dispose();
          await close(requestAuthServer);
          await close(outboundProxy);
        }
      }
    } finally {
      await rm(root, { force: true, recursive: true });
    }
    // Budget derived from the two measured terms, not from a round number. `buildManagedWrapper`
    // compiles the Go wrapper in-test: 85.9 s against an empty GOCACHE and 37.7 s against a warm
    // one, both under heavy parallel load. Driving the built wrapper for both families adds ~30 s.
    // Worst measured total is therefore ~116 s, which the previous 120 s budget cleared by 3% --
    // it timed out under parallel suite load and passed at 115.2 s alone. 300 s is ~2.6x the
    // worst measurement and still bounds a wrapper that never becomes ready.
  }, 300_000);

  it('refuses an exact explicit start without a bound Connected Account before launching', async () => {
    const accounts = connectedAccounts([]);
    const signal = new AbortController().signal;
    const supervise = vi.fn<ManagedServices['supervise']>(async () => managedService([]));

    await expect(CLIPROXYAPI_PUBLIC_MANAGED_PROVIDER_RUNTIME.start({
      reason: 'explicitStartLocal',
      endpointTemplateIds: ['cliproxyapi-openai-responses'],
    }, {
      connectedAccounts: accounts.service,
      managedServices: Object.freeze({ dependencies: Object.freeze({}) as never, supervise }),
      signal,
    })).rejects.toThrow();
    expect(supervise).not.toHaveBeenCalled();
  });
});
