import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createRpcCallError, readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createActionExecutor, type ActionExecutorDeps, type ActionId, type ApprovalRequest } from '@happier-dev/protocol';
import { buildActionExecuteResultFromRecordedApprovalExecution } from '@happier-dev/protocol/actions/actionExecutor';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import type { TokenOnlyCredentials } from '@/persistence';
import { createApiSessionSocketStub, type ApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { fetchServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { writeCommittedLocalPathPluginFixture } from '@/plugins/store/state.testkit';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { resolveMergedContributionRegistry } from '@/plugins/projection/registry/merged';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { configuration } from '@/configuration';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { emptyAccountSettingsHistoryCaptureResponse } from '@/settings/accountSettings/emptyAccountSettingsHistoryCapture.testkit';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { applyAccountSettingsSavedSecretMutation, resolveAccountSettingsPluginSecretBinding } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { handlePluginsSettingsCommand } from '@/cli/commands/pluginsSettings';
import { captureConsoleText } from '@/testkit/logger/captureOutput';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ArtifactHeaderMetadataV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { PluginAccountSettingsMutationRequestV1Schema, PluginAccountSettingsStorageUnavailableV1Schema } from '@happier-dev/protocol/plugins/settings/accountSettingsV1';
import { createStablePluginSettingsModel } from '@happier-dev/protocol/plugins/contributions/ui';
import { PluginSettingsContributionV2Schema } from '@happier-dev/protocol/plugins/contributions/settings';
import { NO_TEAM_CAPABILITIES_V1, TeamPolicySetInputV1Schema, TeamSummaryV1Schema } from '@happier-dev/protocol/teams';
import { createCliSettingsActionDeps } from '@/session/actions/cliActionDeps/settings';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { requesterActionContext, type RequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { retainVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { createCliPluginAdministrationActionDeps } from '@/session/actions/cliActionDeps/pluginAdministration';

const {
  daemonReply,
  readStoredCredentials,
  axiosGet,
  axiosPost,
  sockets,
} = vi.hoisted(() => ({
  daemonReply: vi.fn(),
  readStoredCredentials: vi.fn(),
  axiosGet: vi.fn(),
  axiosPost: vi.fn(),
  sockets: [] as ApiSessionSocketStub[],
}));

function settingsApprovalDeps(actionId: ActionId): Partial<ActionExecutorDeps> {
  let request: ApprovalRequest | null = null;
  return {
    readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: {
      [actionId]: { approvalRequiredSurfaces: ['cli'] },
    } }),
    approvalsCreate: async args => { request = args.request; return { artifactId: 'stale-settings' }; },
    approvalsGet: async () => request,
    approvalsUpdate: async args => { request = args.request; return { ok: true }; },
    isApprovalExecutionOriginCurrent: async () => true,
  };
}

async function observeStaleSettingsApproval(executor: ReturnType<typeof createActionExecutor>,
  context: NonNullable<Parameters<ReturnType<typeof createActionExecutor>['execute']>[2]>) {
  await executor.execute('approval.request.decide', { artifactId: 'stale-settings', decision: 'approve' },
    { ...context, surface: 'ui' });
  const observed = await executor.execute('approval.request.get', { artifactId: 'stale-settings' }, context);
  if (!observed.ok) throw new Error(`Could not read the Settings approval: ${observed.errorCode}`);
  const { request } = ApprovalRequestGetResultV1Schema.parse(observed.result);
  expect(request.status).toBe('failed');
  const outcome = buildActionExecuteResultFromRecordedApprovalExecution(request);
  if (!outcome) throw new Error('Missing terminal Settings approval outcome');
  return outcome;
}

// Exercise the real Machine RPC codec, acknowledgement lifetime and cancellation
// owner. Only the HTTP and Socket.IO network adapters are replaced.
vi.mock('socket.io-client', () => ({ io: () => {
  const socket = createApiSessionSocketStub({
    emitWithAck: async (_event, payload) => {
      if (!payload || typeof payload !== 'object') throw new Error('Invalid RPC packet');
      const qualifiedMethod = Reflect.get(payload, 'method');
      if (typeof qualifiedMethod !== 'string') throw new Error('Invalid RPC method');
      const separator = qualifiedMethod.indexOf(':');
      try {
        const result = await daemonReply({
          machineId: qualifiedMethod.slice(0, separator),
          method: qualifiedMethod.slice(separator + 1),
          request: Reflect.get(payload, 'params'),
        });
        return { ok: true, result };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : 'Network error', errorCode: readRpcErrorCode(error) };
      }
    },
  });
  sockets.push(socket);
  return socket;
} }));

vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: {
    ...actual.default,
    get: (...args: unknown[]) => axiosGet(...args),
    post: (...args: unknown[]) => axiosPost(...args),
  } };
});

vi.mock('@/configuration', async () => {
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  return { configuration: {
    currentCliVersion: '0.2.10',
    serverUrl: 'https://api.example.test', apiServerUrl: 'https://api.example.test',
    activeServerId: 'home', activeServerDir: join(tmpdir(), 'happier-settings-transport-test'),
    readHomeClientCertificateForUrl: () => undefined,
    organizationPolicy: { status: 'absent' },
    happyHomeDir: join(tmpdir(), 'happier-settings-transport-test'),
  } };
});

vi.mock('@/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials,
}));

import { executePluginSettingsAdministrationAction } from './administration';

// Transport admission starts with the host's real bundled catalog admitted.
// Keep its cold manifest/schema preparation in collection, not the first RPC's lifetime.
getResolvedContributionRegistry();

const credentials: TokenOnlyCredentials = {
  token: 'account-token',
  encryption: null,
};
const daemonAccount = { credentials, serverUrl: 'https://api.example.test' };
const localAccount = {
  credentials: { token: `header.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.signature`, encryption: null },
  serverUrl: 'https://api.example.test',
};
const emptyIntent = { status: 200, data: {
  availabilityCursor: 42, hostingCapability: { enabled: false },
  intent: null, release: null, packageAssets: [], uiArtifacts: [],
} };
function emptyAvailabilityRead(url: string, body: { pluginIds?: readonly string[] }) {
  const path = new URL(url).pathname;
  if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read']) return emptyIntent;
  if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
    const pluginIds = body.pluginIds ?? [];
    return { status: 200, data: { availabilityCursor: 42, pluginIds, failedPluginIds: [],
      intentReads: pluginIds.map(pluginId => ({ pluginId, response: emptyIntent.data })) } };
  }
  return undefined;
}

const target = {
  kind: 'daemon' as const,
  serverIdentityId: 'srv_settings_1',
  machineId: 'machine-1',
};

const listRequest = {
  actionId: 'plugins.settings.list' as const,
  account: daemonAccount,
  input: {
    pluginId: 'acme.settings',
    scope: { kind: 'daemon' as const },
    target,
  },
};

let fixtureHome: string | undefined;

async function installDeclaredPlugin(overrides: Readonly<Record<string, unknown>>): Promise<string> {
  fixtureHome = await mkdtemp(join(tmpdir(), 'happier-settings-transport-'));
  const pluginRoot = join(fixtureHome, 'source');
  const manifestPath = join(pluginRoot, '.happier-plugin', 'plugin.json');
  await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
  await writeFile(join(pluginRoot, 'daemon.mjs'), 'export function activate() {}\n');
  await writeFile(manifestPath, JSON.stringify(createPluginManifestV2Fixture({
    id: 'acme.settings', ...overrides,
  })));
  await writeCommittedLocalPathPluginFixture({
    happyHomeDir: fixtureHome,
    pluginId: 'acme.settings',
    sourceRootPath: pluginRoot,
    plugin: {
      source: { kind: 'path', locator: pluginRoot, trustPolicy: 'local_trusted', installPolicy: 'link', resolvedPath: pluginRoot, manifestPath },
      compatibility: { status: 'compatible', diagnostics: [] },
      install: { mode: 'link', manifestVersion: '1.0.0', installedPath: null },
      state: { enabled: true },
    },
  });
  return fixtureHome;
}

async function installDeclaredDaemonSecret(): Promise<string> {
  return await installDeclaredPlugin({ secrets: [{ id: 'daemon-token', custody: 'daemon' }] });
}

beforeEach(() => {
  resetServerFeaturesClientForTests();
  sockets.length = 0;
  axiosGet.mockReset();
  axiosGet.mockResolvedValue({ data: { machine: {
    id: target.machineId, storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
  } } });
  axiosPost.mockReset();
  axiosPost.mockImplementation(async (url: string, body: { pluginIds?: readonly string[] }) => {
    const reply = emptyAvailabilityRead(url, body);
    if (reply) return reply;
    throw new Error(`Unexpected Account POST ${new URL(url).pathname}`);
  });
  vi.stubGlobal('fetch', async () => Response.json({ features: {}, capabilities: {
    serverIdentity: { serverIdentityId: target.serverIdentityId },
  } }));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetServerFeaturesClientForTests();
  if (fixtureHome) await rm(fixtureHome, { recursive: true, force: true });
  fixtureHome = undefined;
});

describe('Plugin Settings administration daemon transport', () => {
  beforeEach(() => {
    daemonReply.mockReset();
    readStoredCredentials.mockReset();
    readStoredCredentials.mockResolvedValue(credentials);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    RPC_ERROR_CODES.METHOD_NOT_FOUND,
    RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
  ])('maps an older daemon receiver absence (%s) to typed unsupported without another owner', async (rpcErrorCode) => {
    daemonReply.mockRejectedValue(createRpcCallError({
      error: 'The selected daemon has no Plugin Settings administration receiver.',
      errorCode: rpcErrorCode,
    }));

    await expect(executePluginSettingsAdministrationAction(listRequest)).resolves.toMatchObject({
      ok: false,
      kind: 'plugins.settings.list',
      errorCode: 'plugin_settings_daemon_unsupported',
    });
    expect(daemonReply).toHaveBeenCalledTimes(1);
    expect(daemonReply).toHaveBeenCalledWith(expect.objectContaining({
      machineId: target.machineId,
      method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
    }));
  });

  it('fails the exact target currentness check before any daemon read', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ features: {}, capabilities: {
      serverIdentity: { serverIdentityId: 'srv_replaced_1' },
    } }));

    await expect(executePluginSettingsAdministrationAction(listRequest)).resolves.toMatchObject({
      ok: false,
      kind: 'plugins.settings.list',
      errorCode: 'plugin_settings_target_not_current',
    });
    expect(daemonReply).not.toHaveBeenCalled();
  });

  it('preserves cancellation instead of turning it into availability', async () => {
    const controller = new AbortController();
    const reason = new Error('cancelled');
    controller.abort(reason);

    await expect(executePluginSettingsAdministrationAction({
      ...listRequest,
      signal: controller.signal,
    })).rejects.toBe(reason);
    expect(daemonReply).not.toHaveBeenCalled();
  });

  it('withdraws one shared server identity reader before reply while retaining its neighbor', async () => {
    const controller = new AbortController();
    const reason = new Error('Identity observation withdrawn');
    const failures: unknown[] = [];
    let release!: (response: Response) => void;
    let transportSignal: NonNullable<RequestInit['signal']> | undefined;
    const fetch = vi.fn((_url: unknown, options: RequestInit) => new Promise<Response>((resolve) => {
      release = resolve;
      transportSignal = options.signal ?? undefined;
    }));
    vi.stubGlobal('fetch', fetch);
    const cancelled = executePluginSettingsAdministrationAction({ ...listRequest, signal: controller.signal })
      .catch((error: unknown) => { failures.push(error); });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const retained = fetchServerFeaturesSnapshot({ serverUrl: 'https://api.example.test' });
    controller.abort(reason);
    try {
      await vi.waitFor(() => expect(failures[0]).toBe(reason));
      expect(transportSignal?.aborted).toBe(false);
      release(Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: target.serverIdentityId } } }));
      await expect(retained).resolves.toMatchObject({ status: 'ready' });
      expect(daemonReply).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledOnce();
    } finally {
      release(Response.json({ features: {}, capabilities: {} }));
      await Promise.all([cancelled, retained]);
    }
  });

  it('does not route daemon secret unbind through the destructive delete receiver', async () => {
    const happyHomeDir = await installDeclaredDaemonSecret();

    await expect(executePluginSettingsAdministrationAction({
      actionId: 'plugins.settings.secret.unbind',
      account: daemonAccount,
      happyHomeDir,
      input: {
        pluginId: 'acme.settings',
        localId: 'daemon-token',
        secretDaemonTarget: target,
      },
    })).resolves.toMatchObject({
      ok: false,
      kind: 'plugins.settings.secret.unbind',
      errorCode: 'plugin_settings_secret_binding_unavailable',
    });
    expect(daemonReply).not.toHaveBeenCalled();
  });

  it.each(['status', 'delete'] as const)('routes secret %s to the requested native origin, retaining omitted-origin behavior', async (operation) => {
    const happyHomeDir = await installDeclaredDaemonSecret();
    const canonicalOrigin = 'https://selected.example';
    const method = operation === 'status' ? RPC_METHODS.DAEMON_PLUGIN_SECRET_STATUS : RPC_METHODS.DAEMON_PLUGIN_SECRET_DELETE;
    // The genuine daemon transport distinguishes two native resources sharing
    // a secret declaration; losing the origin would touch the default resource.
    daemonReply.mockImplementation(async (request: { method: string; request: { canonicalOrigin?: string } }) => {
      if (request.method !== method) throw new Error('Unexpected daemon method');
      return { protocolVersion: 1, pluginId: 'acme.settings', secretId: 'daemon-token',
        state: operation === 'status' ? 'configured' : 'missing',
        revision: request.request.canonicalOrigin === canonicalOrigin ? 'selected-revision' : 'default-revision' };
    });
    const actionId = operation === 'status' ? 'plugins.settings.secret.status' : 'plugins.settings.secret.delete';
    const input = { pluginId: 'acme.settings', localId: 'daemon-token', secretDaemonTarget: target };
    const routed = await executePluginSettingsAdministrationAction({ actionId, account: daemonAccount, happyHomeDir,
      input: { ...input, canonicalOrigin } });
    expect(routed.ok ? routed.data.revision : routed).toBe('selected-revision');
    await expect(executePluginSettingsAdministrationAction({ actionId, account: daemonAccount, happyHomeDir, input }))
      .resolves.toMatchObject({ ok: true, data: { revision: 'default-revision' } });
  });

  it.each([false, true])('settles a stale daemon secret delete with the selected origin and owning revision (approval=%s)', async approve => {
    const happyHomeDir = await installDeclaredDaemonSecret();
    const canonicalOrigin = 'https://selected.example';
    const receipt = { protocolVersion: 1, pluginId: 'acme.settings', secretId: 'daemon-token',
      state: 'configured', revision: 'selected-revision' };
    const details = { kind: 'secret_snapshot', localId: receipt.secretId, custody: 'daemon', target,
      state: receipt.state, revision: receipt.revision, canonicalOrigin };
    daemonReply.mockImplementation(async ({ method, request }: { method: string; request: unknown }) => {
      if (method === RPC_METHODS.DAEMON_PLUGIN_SECRET_STATUS) return receipt;
      expect(method).toBe(RPC_METHODS.DAEMON_PLUGIN_SECRET_DELETE);
      expect(request).toMatchObject({ canonicalOrigin, expectedRevision: 'stale-revision' });
      return { name: 'PluginError', code: 'plugin_secret_revision_conflict', message: 'Plugin secret revision conflict.', details };
    });
    const cli = createCliPluginAdministrationActionDeps({ credentials: localAccount.credentials, serverHttpBaseUrl: daemonAccount.serverUrl, happyHomeDir }, {
      approvalsStore: null, notSupported: () => { throw new Error('Unsupported'); },
      readRecord: () => ({}), resolveCurrentSessionValue: async () => null,
    });
    const actionId = 'plugins.settings.secret.delete';
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...cli, ...settingsApprovalDeps(actionId) });
    const context = { surface: 'cli' as const, authority: 'present_user' as const, serverId: target.serverIdentityId,
      actionCaller: { kind: 'host' as const }, bypassApprovals: !approve };
    const input = { pluginId: receipt.pluginId, localId: receipt.secretId, secretDaemonTarget: target, canonicalOrigin };
    let rejected = await executor.execute(actionId, { ...input, expectedRevision: 'stale-revision' }, context);
    if (approve) {
      expect(rejected).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      rejected = await observeStaleSettingsApproval(executor, context);
    }
    expect(rejected, JSON.stringify(rejected)).toMatchObject({ ok: false, errorCode: 'plugin_secret_revision_conflict', details });
    expect(daemonReply.mock.calls.map(([request]) => request.method)).toEqual([RPC_METHODS.DAEMON_PLUGIN_SECRET_DELETE]);
    await expect(executor.execute('plugins.settings.secret.status', input, context))
      .resolves.toMatchObject({ ok: true, result: { data: { revision: receipt.revision, state: receipt.state } } });
  });

  it.each(['status', 'delete'] as const)('refuses native origin routing for Account secret %s before reaching its store', async (operation) => {
    const happyHomeDir = await installDeclaredPlugin({ secrets: [{ id: 'account-token', custody: 'account' }] });
    await expect(executePluginSettingsAdministrationAction({
      actionId: operation === 'status' ? 'plugins.settings.secret.status' : 'plugins.settings.secret.delete',
      account: daemonAccount,
      happyHomeDir, input: { pluginId: 'acme.settings', localId: 'account-token', canonicalOrigin: 'https://selected.example' },
    })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_arguments' });
    expect(daemonReply).not.toHaveBeenCalled();
    expect(axiosGet).not.toHaveBeenCalled();
  });

});

describe('Plugin Settings administration declaration defaults', () => {
  const projectedField = (
    field: Readonly<Record<string, unknown>>,
  ): Readonly<Record<string, unknown>> => ({
    kind: 'settings.field',
    version: '1.0.0',
    secretCustody: null,
    ...field,
  });

  const projection = {
    protocolVersion: 1,
    projection: {
      v: 2,
      generation: 1,
      settingsById: {
        'acme.settings/main': {
          id: 'main',
          pluginId: 'acme.settings',
          version: 1,
          title: 'Acme',
          scope: { kind: 'daemon' },
          presentation: {},
          target: { kind: 'plugin' },
          fields: [
            projectedField({
              id: 'retries',
              valueSchema: { type: 'number' },
              valueType: 'number',
              control: 'number',
              displayKey: 'Retries',
              defaultValue: 3,
            }),
            projectedField({
              id: 'endpoint',
              valueSchema: { type: 'string' },
              valueType: 'string',
              control: 'text',
              displayKey: 'Endpoint',
              defaultValue: 'https://declared.example',
            }),
            projectedField({
              id: 'nullable',
              valueSchema: { type: 'string' },
              valueType: 'string',
              control: 'text',
              displayKey: 'Nullable',
              defaultValue: 'declared-fallback',
            }),
            projectedField({
              id: 'undeclared',
              valueSchema: { type: 'string' },
              valueType: 'string',
              control: 'text',
              displayKey: 'Undeclared',
            }),
          ],
        },
      },
    },
  };

  const snapshot = {
    protocolVersion: 1,
    pluginId: 'acme.settings',
    scope: { kind: 'daemon' },
    revision: '7',
    // Sparse by construction: only `nullable` was ever written, and it was
    // written as an explicit JSON null.
    values: { nullable: null },
    redactedKeys: [],
  };

  beforeEach(() => {
    daemonReply.mockReset();
    readStoredCredentials.mockReset();
    readStoredCredentials.mockResolvedValue(credentials);
    daemonReply.mockImplementation(async (params: { method: string; request?: unknown }) => {
      if (params.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
        expect(params.request).toEqual({ machineId: target.machineId, selection: 'settings' });
        return projection;
      }
      if (params.method === RPC_METHODS.DAEMON_PLUGIN_SETTINGS_GET) return snapshot;
      throw new Error(`Unexpected daemon method ${params.method}`);
    });
  });

  it('lists the declared default for an absent value and keeps an explicit null', async () => {
    const listed = await executePluginSettingsAdministrationAction(listRequest);

    expect(listed).toMatchObject({ ok: true, kind: 'plugins.settings.list' });
    expect(listed.ok && listed.kind === 'plugins.settings.list' ? listed.data.fields : null)
      .toEqual([
        { localId: 'retries', secret: false, value: 3 },
        { localId: 'endpoint', secret: false, value: 'https://declared.example' },
        { localId: 'nullable', secret: false, value: null },
        { localId: 'undeclared', secret: false, value: null },
      ]);
  });

  it('lists 257 daemon declarations from an empty Settings record', async () => {
    const wrapped = projection.projection.settingsById['acme.settings/main'];
    const fields = Array.from({ length: 257 }, (_, index) => projectedField({
      id: `field-${index}`, valueSchema: { type: 'number' }, valueType: 'number',
      control: 'number', displayKey: `Field ${index}`, defaultValue: index,
    }));
    daemonReply.mockImplementation(async ({ method }) =>
      method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
        ? { ...projection, projection: { ...projection.projection,
          settingsById: { 'acme.settings/main': { ...wrapped, fields } } } }
        : { ...snapshot, values: {} });
    const result = await executePluginSettingsAdministrationAction(listRequest);
    if (!result.ok || result.kind !== 'plugins.settings.list') throw new Error(JSON.stringify(result));
    expect(result.data.fields).toHaveLength(257);
    expect(result.data.fields).toContainEqual({ localId: 'field-256', secret: false, value: 256 });
  });

  it('accepts a late daemon Settings read under the caller lifetime', async () => {
    vi.useFakeTimers();
    daemonReply.mockImplementation((params: { method: string }) => new Promise((resolve) => {
      setTimeout(() => {
        resolve(params.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE ? projection : snapshot);
      }, 31_000);
    }));
    try {
      const listed = executePluginSettingsAdministrationAction(listRequest);
      await vi.advanceTimersByTimeAsync(62_000);
      expect(await listed).toMatchObject({ ok: true, kind: 'plugins.settings.list' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels only the entered Settings read and keeps a neighboring read alive', async () => {
    const replies: Array<(value: unknown) => void> = [];
    daemonReply.mockImplementation(() => new Promise((resolve) => { replies.push(resolve); }));
    const first = new AbortController();
    const reason = new Error('Read withdrawn');
    const cancelled = executePluginSettingsAdministrationAction({ ...listRequest, signal: first.signal });
    const rejection = expect(cancelled).rejects.toBe(reason);
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    const retained = executePluginSettingsAdministrationAction(listRequest);
    await vi.waitFor(() => expect(replies).toHaveLength(2));
    first.abort(reason);
    await rejection;
    expect(sockets[0]?.close).toHaveBeenCalledOnce();
    expect(sockets[1]?.close).not.toHaveBeenCalled();
    replies[0]!(projection);
    replies[1]!(projection);
    await vi.waitFor(() => expect(replies).toHaveLength(3));
    replies[2]!(snapshot);
    await expect(retained).resolves.toMatchObject({ ok: true, kind: 'plugins.settings.list' });
    expect(daemonReply.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_PLUGIN_SETTINGS_GET)).toHaveLength(1);
  });

  it.each(['settings', 'secret'] as const)('preserves the uncertain issued %s write when cancelled without replay', async (kind) => {
    const happyHomeDir = kind === 'secret' ? await installDeclaredDaemonSecret() : undefined;
    const method = kind === 'settings' ? RPC_METHODS.DAEMON_PLUGIN_SETTINGS_SET : RPC_METHODS.DAEMON_PLUGIN_SECRET_DELETE;
    let release!: (value: unknown) => void;
    daemonReply.mockImplementation((request: { method: string }) => request.method === method
      ? new Promise((resolve) => { release = resolve; })
      : Promise.resolve(projection));
    const controller = new AbortController();
    const pending = executePluginSettingsAdministrationAction({
      actionId: kind === 'settings' ? 'plugins.settings.set' : 'plugins.settings.secret.delete',
      account: daemonAccount,
      ...(happyHomeDir ? { happyHomeDir } : {}),
      input: kind === 'settings'
        ? { ...listRequest.input, localId: 'retries', value: 5 }
        : { pluginId: 'acme.settings', localId: 'daemon-token', secretDaemonTarget: target },
      signal: controller.signal,
    });
    const outcome = expect(pending).resolves.toMatchObject({
      ok: false, errorCode: kind === 'settings' ? 'plugin_settings_outcome_unknown' : 'plugin_secret_outcome_unknown',
    });
    await vi.waitFor(() => expect(daemonReply.mock.calls.filter(([request]) => request.method === method)).toHaveLength(1));
    controller.abort(new Error('Write observation withdrawn'));
    await outcome;
    release({});
    expect(daemonReply.mock.calls.filter(([request]) => request.method === method)).toHaveLength(1);
  });

  it('retains a decoded write receipt when its caller withdraws during socket cleanup', async () => {
    const controller = new AbortController();
    daemonReply.mockImplementation(async (request: { method: string }) => {
      if (request.method !== RPC_METHODS.DAEMON_PLUGIN_SETTINGS_SET) return projection;
      const socket = sockets.at(-1);
      if (!socket) throw new Error('Missing write socket');
      // Cleanup is a network boundary reached after the RPC owner decoded its
      // acknowledgement. Model cancellation arriving at that exact point.
      socket.close.mockImplementation(() => controller.abort(new Error('Observer withdrew after receipt')));
      return { status: 'applied', snapshot: { ...snapshot, revision: '8', values: { retries: 5 } } };
    });
    await expect(executePluginSettingsAdministrationAction({
      actionId: 'plugins.settings.set',
      account: daemonAccount,
      input: { ...listRequest.input, localId: 'retries', value: 5 },
      signal: controller.signal,
    })).resolves.toMatchObject({ ok: true, kind: 'plugins.settings.set', data: { revision: '8', application: { kind: 'live' } } });
    expect(controller.signal.aborted).toBe(true);
    expect(daemonReply.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_PLUGIN_SETTINGS_SET)).toHaveLength(1);
  });

  it.each([
    ['plugins.settings.set', false], ['plugins.settings.reset', false],
    ['plugins.settings.set', true], ['plugins.settings.reset', true],
  ] as const)('settles a stale %s with the daemon revision and unchanged value (approval=%s)', async (actionId, approve) => {
    const incumbent = { ...snapshot, revision: '8', values: { retries: 5, nullable: null } };
    daemonReply.mockImplementation(async ({ method, request }: { method: string; request: unknown }) => {
      switch (method) {
        case RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE: return projection;
        case RPC_METHODS.DAEMON_PLUGIN_SETTINGS_GET: return incumbent;
        case RPC_METHODS.DAEMON_PLUGIN_SETTINGS_SET:
          expect(request).toMatchObject({ fieldId: 'retries', expectedRevision: '7',
            mutation: actionId === 'plugins.settings.set' ? { kind: 'set', value: 9 } : { kind: 'delete' } });
          return { status: 'conflict', snapshot: incumbent };
        default: throw new Error(`Unexpected daemon method ${method}`);
      }
    });
    const cli = createCliPluginAdministrationActionDeps({ credentials: localAccount.credentials, serverHttpBaseUrl: daemonAccount.serverUrl }, {
      approvalsStore: null, notSupported: () => { throw new Error('Unsupported'); },
      readRecord: () => ({}), resolveCurrentSessionValue: async () => null,
    });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...cli, ...settingsApprovalDeps(actionId) });
    const context = { surface: 'cli' as const, authority: 'present_user' as const, serverId: target.serverIdentityId,
      actionCaller: { kind: 'host' as const }, bypassApprovals: !approve };
    const input = { ...listRequest.input, localId: 'retries' };
    let rejected = await executor.execute(actionId, { ...input, expectedRevision: '7',
      ...(actionId === 'plugins.settings.set' ? { value: 9 } : {}) }, context);
    if (approve) {
      expect(rejected).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      rejected = await observeStaleSettingsApproval(executor, context);
    }
    expect(rejected, JSON.stringify(rejected)).toMatchObject({ ok: false, errorCode: 'plugin_settings_revision_conflict',
      details: { kind: 'settings_snapshot', scope: { kind: 'daemon' }, target, revision: incumbent.revision, values: incumbent.values } });
    expect(daemonReply.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_PLUGIN_SETTINGS_SET)).toHaveLength(1);
    expect(daemonReply.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_PLUGIN_SETTINGS_GET)).toHaveLength(0);
    await expect(executor.execute('plugins.settings.get', input, context))
      .resolves.toMatchObject({ ok: true, result: { data: { revision: incumbent.revision, value: 5 } } });
  });

  it.each([
    ['the declared default for an absent value instead of reporting the daemon unsupported', 'retries', 3],
    ['an explicit null rather than substituting the declared default', 'nullable', null],
  ] as const)('gets %s', async (_contract, localId, value) => {
    await expect(executePluginSettingsAdministrationAction({
      actionId: 'plugins.settings.get',
      account: daemonAccount,
      input: {
        pluginId: 'acme.settings',
        scope: { kind: 'daemon' as const },
        target,
        localId,
      },
    })).resolves.toMatchObject({
      ok: true,
      kind: 'plugins.settings.get',
      data: { localId, value },
    });
  });
});

it.each(['ordinary', 'channel'] as const)('lists, sets, and gets %s settings from an Account-only release', async (kind) => {
  const happyHomeDir = await mkdtemp(join(tmpdir(), 'account-release-settings-'));
  onTestFinished(async () => { await rm(happyHomeDir, { recursive: true, force: true }); });
  const pluginId = 'acme.release-settings';
  const fallback = 'https://declared.example/hook';
  const next = 'https://updated.example/hook';
  const endpoint = { id: 'endpoint', title: 'Endpoint', schema: { type: 'string' as const }, default: fallback };
  const defaults = Array.from({ length: 256 }, (_, index) => ({ ...endpoint, id: `field-${index}` }));
  const manifest = createPluginManifestV2Fixture({ id: pluginId, entrypoints: {}, contributes: kind === 'ordinary'
    ? { settings: [{ id: 'preferences', title: 'Preferences', scope: 'account', target: { kind: 'plugin' }, fields: [endpoint, ...defaults] }] }
    : { notificationChannels: [{ id: 'webhook', kind: 'webhook', title: 'Webhook', configurable: true, settings: [endpoint] }] } });
  const localId = kind === 'ordinary' ? 'endpoint' : 'webhook.endpoint';
  const availability = PluginAvailabilityActionHttpPathsV1;
  const settingsPath = `/v1/account/plugin-settings/${pluginId}`;
  let revision = 7;
  let values: Record<string, JsonValue> = {};
  axiosGet.mockImplementation(async (url: string) => {
    const path = new URL(url).pathname;
    if (path === settingsPath) return { status: 200,
      data: { status: 'present', revision, content: { t: 'plain', v: { v: 1, values } } } };
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    const capture = emptyAccountSettingsHistoryCaptureResponse(path);
    if (capture) return capture;
    throw new Error(`Unexpected Account request ${path}`);
  });
  axiosPost.mockImplementation(async (url: string, body: {
    pluginIds?: readonly string[]; expectedRevision: number; content: { t: 'plain'; v: { values: Record<string, JsonValue> } };
  }) => {
    const path = new URL(url).pathname;
    if (path === availability['account.plugins.availability.intent.read']) return { status: 200, data: {
      availabilityCursor: 42, hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
      intent: { pluginId, desiredVersion: '1.0.0', enabled: false, offlineUiHosting: 'disabled', writableCollections: [], revision: 'intent-1' },
      release: { ref: { pluginId, version: '1.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
        normalizedManifest: manifest, collectionContracts: [], uiSlots: [],
        packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
      packageAssets: [], uiArtifacts: [],
    } };
    const available = emptyAvailabilityRead(url, body);
    if (available) return available;
    expect(path).toBe(settingsPath);
    expect(body.expectedRevision).toBe(revision);
    values = body.content.v.values;
    return { status: 200, data: { status: 'updated', revision: ++revision } };
  });
  const input = { pluginId, scope: { kind: 'account' }, target: { kind: 'account' } };
  const call = (actionId: 'plugins.settings.get' | 'plugins.settings.set' | 'plugins.settings.list', actionInput: unknown) =>
    executePluginSettingsAdministrationAction({ account: localAccount, happyHomeDir, actionId, input: actionInput });
  const listed = await call('plugins.settings.list', input);
  expect(listed).toMatchObject({ ok: true, data: { revision: '7', fields: expect.arrayContaining([expect.objectContaining({ localId, secret: false, value: fallback })]) } });
  if (!listed.ok || listed.kind !== 'plugins.settings.list') throw new Error(JSON.stringify(listed));
  expect(listed.data.fields).toHaveLength(kind === 'ordinary' ? 257 : 1);
  await expect(call('plugins.settings.set', { ...input, localId, value: next, expectedRevision: '7' }))
    .resolves.toMatchObject({ ok: true, data: { revision: '8' } });
  await expect(call('plugins.settings.get', { ...input, localId }))
    .resolves.toMatchObject({ ok: true, data: { value: next, revision: '8' } });
});

it('gets and sets a disabled Account-only release with the admitted requester, refusing another person', async () => {
  resetInMemoryAccountSettingsContextForTests();
  onTestFinished(resetInMemoryAccountSettingsContextForTests);
  const happyHomeDir = await installDeclaredPlugin({ secrets: [{ id: 'account-token', custody: 'account' }] });
  const pluginId = 'happier.agent.codex';
  const localId = 'codexReasoningSummaries';
  const requester = { token: `header.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`, encryption: null };
  const custodian = { token: `header.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.signature`, encryption: null };
  readStoredCredentials.mockResolvedValue(custodian);
  const serverUrl = 'https://requester.example.test';
  const path = `/v1/account/plugin-settings/${pluginId}`;
  const intentPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'];
  const manifest = createPluginManifestV2Fixture({ id: pluginId, entrypoints: {}, contributes: {
    agents: [{ id: 'codex', title: 'Codex', runtime: { kind: 'custom' }, primary: 'sessions',
      capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }],
    settings: [{
      id: 'agent-settings', title: 'Preferences', scope: 'account', target: { kind: 'agent', agent: 'codex' },
      fields: [{ id: localId, title: 'Reasoning summaries', schema: { type: 'string', enum: ['default', 'enabled', 'disabled'] },
        default: 'default', levels: { scope: 'agent', places: ['team'] } }],
    }] } });
  const openingFailure = { ok: false as const, effectAttempted: false as const,
    errorCode: 'credential_scope_denied', error: 'The requester cannot open this Account record.' };
  let refuseAccountOpening = false;
  let declarationMissing = false;
  let workStorageUnreadable = false;
  let releasedChoice = 'enabled';
  let value: 'enabled' | 'disabled' | undefined = 'enabled';
  let revision = 7;
  let secretSettingsVersion = 3;
  const savedSecret = {
    id: 'existing-saved-secret', name: 'Existing', kind: 'apiKey',
    encryptedValue: { _isSecretValue: true, encryptedValue: { t: 'enc-v1', c: 'fixture' } },
    createdAt: 1, updatedAt: 1,
  };
  const secretInput = { pluginId: 'acme.settings', localId: 'account-token' };
  let custodianSettings = accountSettingsParse(applyAccountSettingsSavedSecretMutation(
    accountSettingsParse({ secrets: [savedSecret] }), {
      kind: 'bindPluginSecret', target: secretInput, expectedSecretId: null,
      expectedSecretUpdatedAt: null, secretId: savedSecret.id,
    },
  ).settings);
  const checkRequester = (url: string, config: { headers: { Authorization: string } }) => {
    expect(new URL(url).origin).toBe(serverUrl);
    expect(config.headers.Authorization).toBe(`Bearer ${requester.token}`);
  };
  axiosGet.mockImplementation(async (url: string, config: { headers: { Authorization: string } }) => {
    const requestPath = new URL(url).pathname;
    if (requestPath === '/v1/account/encryption/currentness') {
      expect(new URL(url).origin).toBe(daemonAccount.serverUrl);
      expect(config.headers.Authorization).toBe(`Bearer ${custodian.token}`);
      return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
    }
    if (requestPath === '/v2/account/settings' || requestPath === '/v1/account/saved-secrets/resources/materials') {
      expect(new URL(url).origin).toBe(daemonAccount.serverUrl);
      expect(config.headers.Authorization).toBe(`Bearer ${custodian.token}`);
      return { status: 200, data: requestPath === '/v2/account/settings'
        ? { content: { t: 'plain', v: custodianSettings }, version: secretSettingsVersion } : { resources: [] } };
    }
    const capture = emptyAccountSettingsHistoryCaptureResponse(requestPath);
    if (capture) return capture;
    if (requestPath === `/v1/machines/${target.machineId}`) return { status: 200, data: { machine: {
      id: target.machineId, storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
    } } };
    if (requestPath === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    checkRequester(url, config);
    expect(requestPath).toBe(path);
    if (workStorageUnreadable) return { status: 503,
      data: PluginAccountSettingsStorageUnavailableV1Schema.parse({ error: 'plugin_account_settings_storage_unavailable' }) };
    return { status: 200, data: { status: 'present', revision, content: { t: 'plain', v: { v: 1, values: value === undefined ? { opaque: 'keep' } : { opaque: 'keep', [localId]: value } } } } };
  });
  axiosPost.mockReset();
  axiosPost.mockImplementation(async (url: string, body: { pluginIds?: readonly string[] }, config: { headers: { Authorization: string } }) => {
    if (new URL(url).pathname === '/v2/account/settings') {
      expect(new URL(url).origin).toBe(daemonAccount.serverUrl);
      expect(config.headers.Authorization).toBe(`Bearer ${custodian.token}`);
      const { content, expectedVersion } = AccountSettingsV2UpdateRequestSchema.parse(body);
      expect(expectedVersion).toBe(secretSettingsVersion);
      if (content?.t !== 'plain') throw new Error('Expected plain Settings');
      custodianSettings = accountSettingsParse(content.v);
      return { status: 200, data: { success: true, version: ++secretSettingsVersion } };
    }
    if (new URL(url).pathname === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
      return emptyAvailabilityRead(url, body);
    }
    checkRequester(url, config);
    if (refuseAccountOpening && new URL(url).pathname === intentPath) {
      throw createActionExecuteFailureError(openingFailure);
    }
    if (new URL(url).pathname === intentPath) return { status: 200, data: {
      availabilityCursor: 42, hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
      intent: { pluginId, desiredVersion: '1.0.0', enabled: false, offlineUiHosting: 'disabled', writableCollections: [], revision: 'intent-1' },
      release: declarationMissing ? null : { ref: { pluginId, version: '1.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
        normalizedManifest: manifest, collectionContracts: [], uiSlots: [],
        packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
      packageAssets: [], uiArtifacts: [],
    } };
    expect(new URL(url).pathname).toBe(path);
    const { content, expectedRevision } = PluginAccountSettingsMutationRequestV1Schema.parse(body);
    expect(expectedRevision).toBe(revision);
    if (content?.t !== 'plain') throw new Error('Expected plain Plugin Settings');
    expect(content.v.values.opaque).toBe('keep');
    const next = content.v.values[localId];
    if (next !== undefined && next !== 'disabled') throw new Error('Unexpected raw value');
    value = next;
    return { status: 200, data: { status: 'updated', revision: ++revision } };
  });
  const cli = createCliPluginAdministrationActionDeps({ credentials: custodian, serverHttpBaseUrl: daemonAccount.serverUrl, happyHomeDir }, {
    approvalsStore: null, notSupported: () => { throw new Error('Unsupported'); },
    readRecord: () => ({}), resolveCurrentSessionValue: async () => null,
  });
  const settings = createCliSettingsActionDeps({ credentials: custodian, serverHttpBaseUrl: daemonAccount.serverUrl },
    { callMachineAction: async () => { throw new Error('Unexpected Machine request'); } });
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...cli, ...settings });
  const input = { pluginId, scope: { kind: 'account' }, target: { kind: 'account' }, localId };
  const actionCaller = { kind: 'session' as const, sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 };
  function admittedContext(actionId: 'settings.get' | 'settings.set' | 'settings.reset' | 'plugins.settings.get' | 'plugins.settings.set'
    | 'plugins.settings.secret.status' | 'plugins.settings.secret.unbind' | 'plugins.settings.secret.delete', accountId: string, sessionCustodianId?: string) {
    const requestId = `settings-${actionId}`;
    const sessionActionOrigin = sessionCustodianId === undefined ? undefined : {
      v: 1 as const, caller: actionCaller, sourceTurnId: 'requester-turn', requestId, callerPermissionMode: 'yolo' as const,
    };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: requestId, binding: {
      accountId, custodianAccountId: sessionCustodianId ?? 'custodian', serverIdentityId: 'requester-home', machineId: 'custodian-machine',
      installationId: 'custodian-installation', admittedMachineRole: 'use', authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: 'plain', actionId, requestId, requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'custodian-machine' },
      ...(sessionActionOrigin ? { sessionActionOrigin,
        sessionActionSource: { machineId: 'custodian-machine', installationId: 'custodian-installation' },
      } : {}),
    } });
    if (accountId === 'requester' || sessionActionOrigin) {
      // Supply the private Account transport retained by ingress at the test boundary.
      Object.defineProperty(authorization, 'requesterAccountProjection', { value: {
        [requesterActionContext]: { authorization, credentials: accountId === 'requester' ? requester : custodian,
          serverHttpBaseUrl: accountId === 'requester' ? serverUrl : daemonAccount.serverUrl,
          isCurrent: async () => true, resolveEncryption: async () => null,
          ...(accountId === 'requester' ? { readAccountSettings: async () => ({ [localId]: releasedChoice }) } : {}),
        } satisfies RequesterAccountActionTransportContext,
      } });
    }
    return { surface: sessionActionOrigin ? 'agent' as const : 'mcp' as const, runtimeAccountId: accountId, actionCaller,
      ...(sessionActionOrigin ? { sessionActionOrigin } : {}),
      externalActionExecutionAuthorization: authorization, externalActionContinuation: true as const };
  }
  const read = await executor.execute('plugins.settings.get', input, admittedContext('plugins.settings.get', 'requester'));
  expect(read, JSON.stringify(read)).toMatchObject({ ok: true, result: { data: { value: 'enabled', revision: '7' } } });
  const write = await executor.execute('plugins.settings.set', { ...input, value: 'disabled', expectedRevision: '7' }, {
    ...admittedContext('plugins.settings.set', 'requester'), bypassApprovals: true,
  });
  expect(write, JSON.stringify(write)).toMatchObject({ ok: true, result: { data: { revision: '8' } } });
  const contribution = manifest.contributes?.settings?.[0];
  if (!contribution) throw new Error('Missing fixture Settings declaration');
  const anchor = createStablePluginSettingsModel({
    pluginId, contribution: PluginSettingsContributionV2Schema.parse(contribution),
  }).fields[0]!.qualifiedId;
  const agent = (actionId: 'settings.get' | 'settings.set' | 'settings.reset') => ({
    ...admittedContext(actionId, 'requester', 'custodian'), bypassApprovals: true as const,
  });
  const workRead = await executor.execute('settings.get', { anchor }, agent('settings.get'));
  expect(workRead, JSON.stringify(workRead)).toMatchObject({ ok: true, result: { revision: 8, value: 'disabled' } });
  await expect(executor.execute('settings.get', { anchor }, admittedContext('settings.get', 'someone-else')))
    .resolves.toMatchObject({ ok: false, errorCode: 'permission_denied' });
  await expect(executor.execute('settings.set', { anchor, value: 'bad' }, agent('settings.set')))
    .resolves.toMatchObject({ ok: false, errorCode: 'invalid_setting_value' });
  await expect(executor.execute('settings.reset', { anchor, expectedRevision: 8 }, agent('settings.reset')))
    .resolves.toMatchObject({ ok: true, result: { revision: 9, unset: true,
      effective: { status: 'available', source: 'member', value: 'enabled' } } });
  await expect(executor.execute('settings.reset', { anchor, expectedRevision: 9 }, agent('settings.reset')))
    .resolves.toMatchObject({ ok: true, result: { revision: 9, unset: true,
      effective: { status: 'available', source: 'member', value: 'enabled' } } });
  await expect(executor.execute('settings.get', { anchor }, agent('settings.get')))
    .resolves.toMatchObject({ ok: true, result: { revision: 9, unset: true,
      effective: { status: 'available', source: 'member', value: 'enabled' } } });
  releasedChoice = 'default';
  await expect(executor.execute('settings.get', { anchor }, agent('settings.get')))
    .resolves.toMatchObject({ ok: true, result: { revision: 9, unset: true,
      effective: { status: 'available', source: 'default', value: 'default' } } });
  declarationMissing = true;
  value = 'disabled';
  await expect(executor.execute('settings.reset', { anchor, expectedRevision: 9 }, agent('settings.reset')))
    .resolves.toMatchObject({ ok: true, result: { revision: 10, unset: true } });
  expect(value).toBeUndefined();
  await expect(executor.execute('settings.reset', { anchor, expectedRevision: 10 }, agent('settings.reset')))
    .resolves.toMatchObject({ ok: true, result: { revision: 10, unset: true } });
  declarationMissing = false;
  // The admitted requester can still clear an authorized Team choice when Me cannot be read.
  workStorageUnreadable = true;
  try {
    let teamRevision = 12;
    let teamSettings: Record<string, JsonValue> = { [anchor]: 'enabled', opaque: 'keep' };
    const describeTeam = () => TeamSummaryV1Schema.parse({
      id: 'requester-team', name: 'Requester team', description: null, logo: null, archivedAt: null, recovery: null,
      viewerRole: 'owner', capabilities: { ...NO_TEAM_CAPABILITIES_V1, viewTeam: true, managePolicy: true },
      counts: null, admission: { historyChoice: { admin: 'choice', member: 'choice', guest: 'hidden' } },
      policy: { v: 1, sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed',
        defaultSessionHistoryAccess: 'from_membership', admissionMode: 'invite_only', authenticationPolicy: null,
        managedDefaults: { team: { settings: teamSettings }, groups: {} }, managedDefaultsRevision: teamRevision },
    });
    if (!settings.settingsDeclarationAction) throw new Error('Missing CLI Settings owner');
    const updateTeam = (actionId: 'settings.set' | 'settings.reset', value?: JsonValue) => settings.settingsDeclarationAction!({
      actionId,
      input: { anchor, target: { kind: 'team', serverId: 'requester-home', teamId: 'requester-team' }, expectedRevision: teamRevision,
        ...(value === undefined ? {} : { value }) },
      context: { ...agent(actionId), serverIdentityId: 'requester-home' },
      executeOwnerAction: async request => {
        expect(request.context.runtimeAccountId).toBe('requester');
        if (request.actionId === 'teams.get') return { ok: true, result: describeTeam() };
        expect(request.actionId).toBe('teams.policy.set');
        const { teamId, managedSettings } = TeamPolicySetInputV1Schema.parse(request.input);
        expect(teamId).toBe('requester-team');
        expect(managedSettings).toMatchObject({ target: { kind: 'team' }, settingId: anchor, expectedRevision: teamRevision });
        teamSettings = managedSettings?.settings ?? {};
        teamRevision++;
        return { ok: true, result: describeTeam() };
      },
    });
    await expect(updateTeam('settings.reset')).resolves.toMatchObject({ unset: true, revision: 13,
      effective: { status: 'unavailable', source: 'member', failure: { errorCode: 'plugin_account_settings_storage_unavailable' } } });
    expect(teamSettings).toEqual({ opaque: 'keep' });

    refuseAccountOpening = true;
    await expect.soft(executor.execute('settings.get', { anchor }, agent('settings.get'))).resolves.toMatchObject(openingFailure);
    await expect.soft(updateTeam('settings.set', 'disabled')).resolves.toMatchObject({ revision: 14 });
    expect.soft(teamSettings).toEqual({ [anchor]: 'disabled', opaque: 'keep' });
    await expect.soft(updateTeam('settings.reset')).resolves.toMatchObject({ unset: true, revision: 15,
      effective: { status: 'unavailable', source: 'member', failure: openingFailure } });
    expect.soft(teamSettings).toEqual({ opaque: 'keep' });
  } finally {
    refuseAccountOpening = false;
    workStorageUnreadable = false;
  }
  await expect(executor.execute('plugins.settings.secret.status', secretInput, admittedContext('plugins.settings.secret.status', 'custodian')))
    .resolves.toMatchObject({ ok: true, result: { data: { state: 'configured' } } });
  const ownerSessionStatus = await executor.execute('plugins.settings.secret.status', secretInput,
    admittedContext('plugins.settings.secret.status', 'custodian', 'custodian'));
  expect.soft(ownerSessionStatus, JSON.stringify(ownerSessionStatus))
    .toMatchObject({ ok: true, result: { data: { state: 'configured' } } });
  const contributes = await resolveMergedContributionRegistry({ happyHomeDir, accountStorageDependencies: {
    readCredentials: async () => custodian, resolveBaseUrl: () => daemonAccount.serverUrl,
  } });
  const registry = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir, contributes });
  const published = await pluginReloadController.adoptPreparedRuntimeRegistry({
    registry, changedPluginIds: [secretInput.pluginId], runningSessionDisposition: 'retainRunningSessions',
  });
  onTestFinished(async () => {
    if (published.ok) await pluginReloadController.shutdown();
    else await registry.dispose();
  });
  expect(published.ok).toBe(true);
  const actionId = 'plugins.settings.secret.status';
  const grant = ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] } });
  const credentialId = '00000000-0000-4000-8000-000000000001';
  function admittedPat(accountId: string, verified = true) {
    const root = admittedContext(actionId, accountId).externalActionExecutionAuthorization.binding;
    if (!('authentication' in root)) throw new Error('Expected the signed root fixture');
    const { authentication: _, ...binding } = root;
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-pat-status',
      binding: { ...binding, credentialId, principalId: accountId, grant } });
    return { surface: 'api' as const, authority: 'account_automation' as const, runtimeAccountId: 'custodian',
      externalActionCredential: { accountId, principalId: accountId, credentialId, grant }, externalActionContinuation: true as const,
      externalActionExecutionAuthorization: verified
        ? retainVerifiedExternalActionRequester({ authorization, isCurrent: async () => true })
        : authorization };
  }
  // The Account change feed starts on its own once the runtime registry is adopted; the token reads nothing else.
  const requestCount = () => [...axiosGet.mock.calls, ...axiosPost.mock.calls]
    .filter(([url]) => new URL(url).pathname !== '/v2/changes').length;
  const beforePat = requestCount();
  const tokenStatus = await executor.execute(actionId, secretInput, admittedPat('custodian'));
  expect(tokenStatus, JSON.stringify(tokenStatus)).toMatchObject({ ok: true, result: { data: { state: 'configured', custody: 'account' } } });
  if (!ownerSessionStatus.ok || !tokenStatus.ok) throw new Error('Expected both Status reads to settle');
  expect(tokenStatus.result).toEqual(ownerSessionStatus.result);
  await expect(executor.execute(actionId, secretInput, admittedPat('requester')))
    .resolves.toMatchObject({ ok: false, errorCode: 'permission_denied' });
  await expect(executor.execute(actionId, secretInput, admittedPat('custodian', false)))
    .resolves.toMatchObject({ ok: false, errorCode: 'permission_denied' });
  expect(requestCount()).toBe(beforePat);
  const requests = requestCount();
  const socketCount = sockets.length;
  const denied = [await executor.execute('plugins.settings.secret.status', secretInput,
    admittedContext('plugins.settings.secret.status', 'custodian', 'different-custodian'))];
  for (const [actionId, actionInput] of [
    ['plugins.settings.get', input],
    ['plugins.settings.secret.status', secretInput],
    ['plugins.settings.secret.unbind', secretInput],
    ['plugins.settings.get', { ...listRequest.input, localId: 'retries' }],
  ] as const) {
    denied.push(await executor.execute(actionId, actionInput, {
      ...admittedContext(actionId, 'someone-else'), bypassApprovals: true,
    }));
  }
  expect(denied).toMatchObject(Array.from({ length: 5 }, () => ({ ok: false, errorCode: 'permission_denied' })));
  expect(requestCount()).toBe(requests);
  expect(sockets).toHaveLength(socketCount);
  expect(value).toBeUndefined();
  expect(secretSettingsVersion).toBe(3);
  // Naming one computer never reaches the Account's own secret.
  for (const daemonTarget of [{ secretDaemonTarget: target }, { scope: { kind: 'daemon' }, target }]) {
    const misdirected = await executor.execute('plugins.settings.secret.delete', { ...secretInput, ...daemonTarget }, {
      ...admittedContext('plugins.settings.secret.delete', 'custodian'), bypassApprovals: true,
    });
    expect(misdirected, JSON.stringify(misdirected)).toMatchObject({ ok: false, errorCode: 'invalid_arguments' });
  }
  expect(secretSettingsVersion).toBe(3);
  expect(resolveAccountSettingsPluginSecretBinding(custodianSettings, secretInput)?.savedSecretId).toBe(savedSecret.id);
  const unbound = await executor.execute('plugins.settings.secret.unbind', secretInput, {
    ...admittedContext('plugins.settings.secret.unbind', 'custodian'), bypassApprovals: true,
  });
  expect(unbound, JSON.stringify(unbound)).toMatchObject({ ok: true });
  await expect(executor.execute(actionId, secretInput, admittedPat('custodian')))
    .resolves.toMatchObject({ ok: true, result: { data: { state: 'missing', custody: 'account' } } });
  expect(resolveAccountSettingsPluginSecretBinding(custodianSettings, secretInput)).toBeNull();
  expect(custodianSettings.secrets).toEqual([expect.objectContaining({ id: savedSecret.id })]);
  expect(secretSettingsVersion).toBe(4);
  await expect(executor.execute('plugins.settings.secret.delete', { ...secretInput, scope: { kind: 'account' }, target: { kind: 'account' } }, {
    ...admittedContext('plugins.settings.secret.delete', 'custodian'), bypassApprovals: true,
  })).resolves.toMatchObject({ ok: true });
});

it('reads a required Account setting from a committed plugin with no executable entrypoint', async () => {
  const happyHomeDir = await installDeclaredPlugin({ entrypoints: {}, contributes: { settings: [{
    id: 'general', version: 1, title: 'General', scope: 'account', target: { kind: 'plugin' },
    fields: [{ id: 'workspaceName', title: 'QA Workspace Name', schema: { type: 'string' }, required: true }],
  }] } });
  axiosGet.mockImplementation(async (url: string) => {
    const path = new URL(url).pathname;
    if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (path === '/v1/account/plugin-settings/acme.settings') return { status: 200,
      data: { status: 'present', revision: 7, content: { t: 'plain', v: { v: 1, values: { workspaceName: 'QA workspace' } } } } };
    const capture = emptyAccountSettingsHistoryCaptureResponse(path);
    if (capture) return capture;
    throw new Error(`Unexpected Account request ${path}`);
  });
  const originalActiveServerDir = configuration.activeServerDir;
  Object.assign(configuration, { activeServerDir: happyHomeDir });
  resetInMemoryAccountSettingsContextForTests();
  try {
    const result = await executePluginSettingsAdministrationAction({ actionId: 'plugins.settings.get', account: localAccount, happyHomeDir, input: {
      pluginId: 'acme.settings', scope: { kind: 'account' }, target: { kind: 'account' }, localId: 'workspaceName',
    } });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, data: { localId: 'workspaceName', revision: '7', value: 'QA workspace' } });
  } finally {
    Object.assign(configuration, { activeServerDir: originalActiveServerDir });
    resetInMemoryAccountSettingsContextForTests();
  }
});

describe('Plugin Settings Account administration explicit binding', () => {
  const originalActiveServerDir = configuration.activeServerDir;
  let happyHomeDir: string;
  let values: Record<string, JsonValue>;
  let revision: number;
  const input = { pluginId: 'acme.settings', scope: { kind: 'account' }, target: { kind: 'account' }, localId: 'endpoint' };

  beforeEach(async () => {
    resetInMemoryAccountSettingsContextForTests();
    happyHomeDir = await installDeclaredPlugin({ contributes: { settings: [{
      id: 'preferences', version: 1, title: 'Preferences', target: { kind: 'plugin' }, scope: 'account',
      fields: [
        { id: 'endpoint', title: 'Endpoint', schema: { type: 'string', minLength: 1 }, default: 'https://declared.example',
          presentation: { binding: { kind: 'perActiveServer', fallbackSettingId: 'endpoint', byServerIdSettingId: 'endpointByServer' } } },
        { id: 'endpointByServer', title: 'Endpoints', schema: { type: 'object', additionalProperties: { type: 'string', minLength: 1 } },
          presentation: { hidden: true } },
        { id: 'other', title: 'Other', schema: { type: 'boolean' }, default: false },
        { id: 'token', title: 'Token', schema: { type: 'string' }, secret: true },
      ], presentation: { sections: [], subagentSections: [] },
    }] } });
    Object.assign(configuration, { activeServerDir: happyHomeDir });
    values = { endpoint: 'https://fallback.example', endpointByServer: {
      srv_selected_1: 'https://selected.example', srv_neighbor_1: 'https://neighbor.example',
    }, other: true };
    revision = 7;
    readStoredCredentials.mockResolvedValue({ token: 'plain-settings-token', encryption: null });
    axiosGet.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/plugin-settings/acme.settings') return { status: 200,
        data: { status: 'present', revision, content: { t: 'plain', v: { v: 1, values } } } };
      const capture = emptyAccountSettingsHistoryCaptureResponse(path);
      if (capture) return capture;
      throw new Error(`Unexpected Account request ${path}`);
    });
    axiosPost.mockReset();
    axiosPost.mockImplementation(async (url: string, body: { pluginIds?: readonly string[]; expectedRevision: number; content: { t: 'plain'; v: { values: Record<string, JsonValue> } } }) => {
      const available = emptyAvailabilityRead(url, body);
      if (available) return available;
      if (body.expectedRevision !== revision) return { status: 200, data: { status: 'conflict', revision } };
      values = body.content.v.values;
      revision += 1;
      return { status: 200, data: { status: 'updated', revision } };
    });
  });

  afterEach(() => {
    Object.assign(configuration, { activeServerDir: originalActiveServerDir });
    resetInMemoryAccountSettingsContextForTests();
  });

  function actionPort(): NonNullable<ActionExecutorDeps['pluginSettingsAdministrationAction']> {
    const { pluginSettingsAdministrationAction } = createCliPluginAdministrationActionDeps({ credentials: localAccount.credentials, happyHomeDir, serverHttpBaseUrl: localAccount.serverUrl }, {
      approvalsStore: null, notSupported: () => { throw new Error('Unsupported'); },
      readRecord: () => ({}), resolveCurrentSessionValue: async () => null,
    });
    if (!pluginSettingsAdministrationAction) throw new Error('Settings action is unavailable');
    return pluginSettingsAdministrationAction;
  }

  function executeAccountSettings(params: Parameters<typeof executePluginSettingsAdministrationAction>[0]) {
    return executePluginSettingsAdministrationAction({ ...params, account: localAccount });
  }

  function settingsRecordWrites() {
    return axiosPost.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v1/account/plugin-settings/acme.settings');
  }

  it('refuses declared secret record operands before hooks, approval disclosure, observations or writes', async () => {
    for (const transformToSecret of [false, true]) {
      const artifacts: ApprovalRequest[] = [];
      const intercepted: unknown[] = [];
      const observations: unknown[] = [];
      const secretValue = 'synthetic-private-credential';
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), pluginSettingsAdministrationAction: actionPort(),
        readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['plugins.settings.set']: { approvalRequiredSurfaces: Object.keys(ActionSurfaceSchema.shape) } } }),
        approvalsCreate: async ({ request }) => { artifacts.push(request); return { artifactId: 'settings-approval' }; },
        interceptActionExecution: async ({ input: operand }) => {
          intercepted.push(operand);
          return { status: 'continue', input: transformToSecret ? { ...input, localId: 'token', value: secretValue } : operand };
        },
        observeActionExecution: observation => { observations.push(observation); },
      });
      await expect(executor.execute('plugins.settings.set', { ...input,
        localId: transformToSecret ? 'other' : 'token', value: transformToSecret ? false : secretValue },
      { surface: 'cli', authority: 'present_user', serverId: 'server-1', actionCaller: { kind: 'host' }, actionRequestId: `private-write-${transformToSecret}` }))
        .resolves.toMatchObject({ ok: false, errorCode: 'plugin_settings_unknown_key' });
      expect(artifacts).toEqual([]);
      if (!transformToSecret) expect(intercepted).toEqual([]);
      expect(JSON.stringify(observations)).not.toContain(secretValue);
      expect(axiosGet).not.toHaveBeenCalled();
      expect(settingsRecordWrites()).toEqual([]);
      expect(revision).toBe(7);
    }
  });

  it.each([false, true])('retains an ordinary declared write for deferred approval and approved replay (signed CLI=%s)', async signed => {
    let request: ApprovalRequest | null = null;
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), pluginSettingsAdministrationAction: actionPort(),
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['plugins.settings.set']: { approvalRequiredSurfaces: Object.keys(ActionSurfaceSchema.shape) } } }),
      actionAutomations: createEmptyActionAutomationPort('account-1'),
      approvalsCreate: async args => { request = args.request; return { artifactId: 'settings-approval' }; },
      approvalsGet: async () => request,
      approvalsUpdate: async args => { request = args.request; return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
    });
    const operand = { ...input, localId: 'other', value: false, expectedRevision: '7' };
    const proposal = await executor.execute('plugins.settings.set', operand, { surface: 'cli', authority: 'present_user', serverId: 'server-1',
      actionCaller: { kind: 'host' }, actionRequestId: 'ordinary-write',
      ...(signed ? { runtimeAccountId: 'account-1', externalActionTarget: { kind: 'machine' as const, machineId: 'machine-1' },
        externalActionExecutionAuthorization: { v: 1 as const, token: 'signed-terminal-invocation', binding: {
          accountId: 'account-1', authentication: { kind: 'terminal' as const, tokenEpoch: 1 },
          serverIdentityId: 'srv_home', machineId: 'machine-1', custodianAccountId: 'account-1', installationId: 'installation-1',
          actionId: 'plugins.settings.set' as const, requestId: 'ordinary-write', requestEnvelopeDigest: 'a'.repeat(43),
          target: { kind: 'machine' as const, machineId: 'machine-1' },
        } }, signExternalActionApprovalInput: () => 'a'.repeat(4_412) } : {}),
    });
    expect(proposal, JSON.stringify(proposal)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(request).toMatchObject({ actionArgs: operand, approval: { flow: 'deferred' } });
    expect(values.other).toBe(true);
    await expect(executor.execute('approval.request.decide', { artifactId: 'settings-approval', decision: 'approve' },
      { surface: 'ui', authority: 'present_user', serverId: 'server-1', actionCaller: { kind: 'host' }, actionRequestId: 'ordinary-decision' })).resolves.toMatchObject({ ok: true });
    expect(values.other).toBe(false);
    expect(revision).toBe(8);
  });

  it('captures a standalone Settings command as an approval through the credentialed executor', async () => {
    const previousHome = configuration.happyHomeDir;
    Object.assign(configuration, { happyHomeDir });
    const credentials = { ...localAccount.credentials, credentialProvenance: 'stored_session' as const };
    const actionsSettingsProvider = createActionSettingsProvider({ accountSettings: accountSettingsParse({
      actionsSettingsV1: { v: 1, actions: { 'plugins.settings.set': { approvalRequiredSurfaces: ['cli'] } } },
    }) });
    let approvalArtifact: { id: string; header: string; body: string } | undefined;
    const storedApproval = (id: string) => approvalArtifact?.id === id ? { ...approvalArtifact, ownerAccountId: 'account-1', access: 'owner',
      encryptionMode: 'plain', publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } : null;
    const get = axiosGet.getMockImplementation()!;
    axiosGet.mockImplementation(async (url: string, ...args: unknown[]) => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      const artifactId = /^\/v1\/artifacts\/([^/]+)$/.exec(path)?.[1];
      if (!artifactId) return await get(url, ...args);
      const row = storedApproval(artifactId);
      return row ? { status: 200, data: row } : { status: 404, data: { error: 'not_found' } };
    });
    const post = axiosPost.getMockImplementation()!;
    axiosPost.mockImplementation(async (url: string, body: { id: string; header: string; body: string }) => {
      if (new URL(url).pathname === '/v1/artifacts') {
        approvalArtifact = body;
        return { status: 200, data: { id: body.id, headerVersion: 1, bodyVersion: 1 } };
      }
      if (new URL(url).pathname === '/v1/artifacts/read') return artifactReadResponse(body, storedApproval);
      return await post(url, body);
    });
    const output = captureConsoleText();
    try {
      await handlePluginsSettingsCommand([
        'set', 'acme.settings', 'other', '--scope', 'account', '--value', 'false', '--expected-revision', '7', '--json',
      ], {
        readCredentialsFn: async () => credentials,
        createExecutorFn: params => createCliActionExecutorFromCredentials({ ...params, actionsSettingsProvider,
          serverIdentityId: target.serverIdentityId,
        }),
      });
      expect(JSON.parse(output.text()), output.text()).toMatchObject({ ok: true, data: { kind: 'approval_request_created' } });
      expect(approvalArtifact).toBeDefined();
      const header = ArtifactHeaderMetadataV1Schema.parse(decodePlainArtifactStoredContent(approvalArtifact!.header));
      const body = decodePlainArtifactStoredContent(approvalArtifact!.body);
      const approval = approvalArtifactBodyMatchesHeaderV1(header, body && typeof body === 'object' && 'body' in body && typeof body.body === 'string' ? body.body : null);
      expect(approval).toMatchObject({ family: 'built_in', request: {
        actionId: 'plugins.settings.set', status: 'open', approval: { flow: 'deferred' },
        executionOriginV1: { surface: 'cli', requestId: expect.any(String) },
      } });
      expect(values.other).toBe(true);
      expect(revision).toBe(7);
    } finally {
      output.restore();
      Object.assign(configuration, { happyHomeDir: previousHome });
      process.exitCode = undefined;
    }
  });

  it('preserves the safe Account persistence cause through the Settings Action', async () => {
    const originalGet = axiosGet.getMockImplementation()!;
    let recordRead = false;
    axiosGet.mockImplementation(async (url: string, ...args: unknown[]) => {
      if (new URL(url).pathname === '/v1/account/plugin-settings/acme.settings') {
        recordRead = true;
        return { status: 503, data: PluginAccountSettingsStorageUnavailableV1Schema.parse({
          error: 'plugin_account_settings_storage_unavailable',
        }) };
      }
      return originalGet(url, ...args);
    });
    const result = await executeAccountSettings({
      actionId: 'plugins.settings.get', happyHomeDir, input,
    });
    expect(recordRead).toBe(true);
    expect(result).toMatchObject({ ok: false, errorCode: 'plugin_account_settings_storage_unavailable' });
  });

  it.each([
    ['projects effective values and revision from one snapshot while hiding the backing map', true, 'https://fallback.example'],
    ['lists the declared default when the same snapshot has no own value', false, 'https://declared.example'],
  ] as const)('%s', async (_contract, hasOwnEndpoint, endpoint) => {
    if (!hasOwnEndpoint) values = Object.fromEntries(Object.entries(values).filter(([key]) => key !== 'endpoint'));
    const listed = await executeAccountSettings({ actionId: 'plugins.settings.list', happyHomeDir,
      input: { pluginId: input.pluginId, scope: input.scope, target: input.target } });

    expect(listed).toMatchObject({ ok: true, kind: 'plugins.settings.list', data: { revision: '7' } });
    expect(listed.ok && listed.kind === 'plugins.settings.list' ? listed.data.fields : null).toEqual([
      { localId: 'endpoint', title: 'Endpoint', secret: false, value: endpoint },
      { localId: 'other', title: 'Other', secret: false, value: true },
      { localId: 'token', title: 'Token', secret: true },
    ]);
  });

  it('reads an exact server binding, explicit fallback, and omitted legacy fallback distinctly', async () => {
    for (const [routing, value] of [
      [{ bindingServerIdentityId: 'srv_selected_1' }, 'https://selected.example'],
      [{ bindingServerIdentityId: null }, 'https://fallback.example'],
      [{}, 'https://fallback.example'],
    ] as const) {
      await expect(executeAccountSettings({ actionId: 'plugins.settings.get', happyHomeDir,
        input: { ...input, ...routing } })).resolves.toMatchObject({ ok: true, data: { value } });
    }
  });

  it('sets and resets only the requested server entry while preserving fallback and neighboring values', async () => {
    await expect(executeAccountSettings({ actionId: 'plugins.settings.set', happyHomeDir,
      input: { ...input, bindingServerIdentityId: 'srv_selected_1', value: 'https://changed.example', expectedRevision: '7' } }))
      .resolves.toMatchObject({ ok: true, data: { revision: '8' } });
    expect(values).toEqual({ endpoint: 'https://fallback.example', endpointByServer: {
      srv_selected_1: 'https://changed.example', srv_neighbor_1: 'https://neighbor.example',
    }, other: true });
    await expect(executeAccountSettings({ actionId: 'plugins.settings.reset', happyHomeDir,
      input: { ...input, bindingServerIdentityId: 'srv_selected_1', expectedRevision: '8' } }))
      .resolves.toMatchObject({ ok: true, data: { revision: '9' } });
    expect(values).toEqual({ endpoint: 'https://fallback.example', endpointByServer: {
      srv_neighbor_1: 'https://neighbor.example',
    }, other: true });
  });

  it('refuses a stale bound mutation instead of replacing a newer map', async () => {
    await expect(executeAccountSettings({ actionId: 'plugins.settings.set', happyHomeDir,
      input: { ...input, bindingServerIdentityId: 'srv_selected_1', value: 'https://changed.example', expectedRevision: '6' } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'plugin_settings_revision_conflict' });
    expect(settingsRecordWrites()).toEqual([]);
    expect(values.endpointByServer).toEqual({ srv_selected_1: 'https://selected.example', srv_neighbor_1: 'https://neighbor.example' });
  });

  it('sets and resets explicit fallback without removing server overrides', async () => {
    await expect(executeAccountSettings({ actionId: 'plugins.settings.set', happyHomeDir,
      input: { ...input, bindingServerIdentityId: null, value: 'https://changed-fallback.example' } }))
      .resolves.toMatchObject({ ok: true });
    expect(values.endpoint).toBe('https://changed-fallback.example');
    await expect(executeAccountSettings({ actionId: 'plugins.settings.reset', happyHomeDir,
      input: { ...input, bindingServerIdentityId: null } })).resolves.toMatchObject({ ok: true });
    expect(values).toEqual({ endpointByServer: {
      srv_selected_1: 'https://selected.example', srv_neighbor_1: 'https://neighbor.example',
    }, other: true });
  });

  it('retains a newer neighboring map entry when it races a bound edit with no caller revision', async () => {
    const get = axiosGet.getMockImplementation()!;
    let recordReads = 0;
    axiosGet.mockImplementation(async (url: string, config: unknown) => {
      if (new URL(url).pathname === '/v1/account/plugin-settings/acme.settings' && ++recordReads === 2) {
        values = { ...values, endpointByServer: { srv_selected_1: 'https://selected.example', srv_neighbor_1: 'https://new-neighbor.example' } };
        revision = 8;
      }
      return await get(url, config);
    });
    await expect(executeAccountSettings({ actionId: 'plugins.settings.set', happyHomeDir,
      input: { ...input, bindingServerIdentityId: 'srv_selected_1', value: 'https://changed.example' } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'plugin_settings_revision_conflict' });
    expect(settingsRecordWrites()).toEqual([]);
    expect(values.endpointByServer).toEqual({ srv_selected_1: 'https://selected.example', srv_neighbor_1: 'https://new-neighbor.example' });
  });

  it('validates the visible field before writing its backing map', async () => {
    await expect(executeAccountSettings({ actionId: 'plugins.settings.set', happyHomeDir,
      input: { ...input, bindingServerIdentityId: 'srv_selected_1', value: '' } })).resolves.toMatchObject({ ok: false });
    expect(settingsRecordWrites()).toEqual([]);
  });

  it.each(['srv_selected_1', null])('refuses explicit server binding %s on an ordinary field without writing', async (bindingServerIdentityId) => {
    await expect(executeAccountSettings({ actionId: 'plugins.settings.set', happyHomeDir,
      input: { ...input, localId: 'other', bindingServerIdentityId, value: false } }))
      .resolves.toMatchObject({ ok: false });
    expect(settingsRecordWrites()).toEqual([]);
    expect(values.other).toBe(true);
  });
});
