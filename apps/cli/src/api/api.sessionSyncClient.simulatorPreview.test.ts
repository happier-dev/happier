import { createDaemonRuntimeActionExecutor } from '@/daemon/runtimeActionExecutor';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import {
  BrowserAutomationActionResultV1Schema,
  createUnavailableRuntimeActionExecutor,
  FeaturesResponseSchema,
} from '@happier-dev/protocol';

import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER } from '@happier-dev/protocol/actions/externalActionApi';

import type { RestrictedSessionSocketProof } from '@/agent/runtime/sessionAttachPayload';
import type { Session } from '@/api/types';
import type { SessionClientTransport } from './session/client/transport/sessionClientTransport';
import { configuration, reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { updateSettings } from '@/persistence';
import type { Credentials } from '@/persistence';
import { createDaemonPeerMediationObservabilityStore } from '../daemon/peer/mediation/observability/store';
import { createPluginInvocationActionsService } from '../plugins/runtime/invocation/services/actions';
import { createPluginActionCallerMaterializationFixture } from '../plugins/runtime/invocation/services/actionCaller.testkit';
import { createCliActionExecutor } from '../session/actions/createCliActionExecutor';
import { createBrowserAutomationReverseDispatcher } from '../daemon/browser/automation/reverseDispatch';
import { createBrowserDaemonControlBroker } from '../daemon/browser/control/broker';
import { createBrowserDaemonControlRoutes } from '../daemon/browser/control/routes';
import type { BrowserDaemonControlAdapter } from '../daemon/browser/control/types';

const createSocketAtBoundary = vi.hoisted(() => vi.fn());
vi.mock('socket.io-client', async (importOriginal) => {
  const { io, ...actual } = await importOriginal<typeof import('socket.io-client')>();
  return { ...actual, io: (endpoint: string, options: Parameters<typeof io>[1]) => {
    createSocketAtBoundary(endpoint, options);
    return io(endpoint, options);
  } };
});

const apiSessionClientConstructorMock = vi.hoisted(() => vi.fn());

vi.mock('./session/sessionClient', () => ({
  ApiSessionClient: class {
    constructor(...args: unknown[]) {
      apiSessionClientConstructorMock(...args);
    }
  },
}));

vi.mock('./pushNotifications', () => ({
  PushNotificationClient: class {},
}));

vi.mock('./client/connectedServiceCredentialApi', () => ({
  createConnectedServiceCredentialApi: () => ({}),
  ConnectedServiceCredentialUnsupportedFormatError: class extends Error {},
}));

describe('ApiClient sessionSyncClient runtime-action routes', () => {
  beforeEach(() => {
    apiSessionClientConstructorMock.mockClear();
  });

  it('forwards UI cancellation through current machine ownership without provisioning Chromium', async () => {
    const { ApiClient } = await import('./api');
    const api = await ApiClient.create({ token: 'token_1', encryption: { type: 'legacy', secret: new Uint8Array(32) } } satisfies Credentials);
    api.setServerFeaturesSnapshotProvider(() => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {
      browser: { enabled: true, viewTargets: { enabled: true }, internal: { enabled: true }, automation: { enabled: true } },
    } }) }));
    const broker = createBrowserDaemonControlBroker();
    const provision = vi.fn(async (): Promise<never> => { throw new Error('Cancellation must not provision Chromium'); });
    api.setBrowserAutomationRuntimeProvisionerProvider(() => provision);
    // The machine RPC transport is the system boundary; route composition and forwarding stay real.
    const payloads: unknown[] = [];
    const reverse = createBrowserAutomationReverseDispatcher({ getMachineClient: () => ({
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (_method, payload) => {
        payloads.push(payload);
        return { ok: true, result: { v: 1, outcome: 'no_active', canceledCount: 0 } };
      },
    }) });
    api.setBrowserUiAutomationProvider(() => ({ ownsAutomationView: broker.ownsView, uiAutomation: reverse }));
    const execute = api.createBrowserRuntimeActionExecutor(createDaemonRuntimeActionExecutor);
    const request = { actionId: 'browser.automation.cancelActive', input: { browserSessionId: 'mounted-session', viewId: 'mounted-view' },
      context: { surface: 'agent', authority: 'present_user', defaultSessionId: 'happier-session' } } as const;
    expect(await execute(request)).toEqual({ v: 1, outcome: 'no_active', canceledCount: 0 });
    expect(payloads).toEqual([{
      v: 1,
      actionId: request.actionId,
      input: request.input,
      authority: 'present_user',
      sessionId: 'happier-session',
    }]);
    api.setBrowserUiAutomationProvider(null);
    expect(await execute(request)).toMatchObject({ errorCode: 'runtime_action_disabled' });
    expect(provision).not.toHaveBeenCalled();
  }, 60_000);

  it('passes configured runtime-action route providers to session clients', async () => {
    const { ApiClient } = await import('./api');
    const api = await ApiClient.create({
      token: 'token_1',
      encryption: {
        type: 'legacy',
        secret: new Uint8Array(32),
      },
    } satisfies Credentials);
    const simulatorPreview = {
      getSnapshot: vi.fn(),
      dispatchAction: vi.fn(),
    };
    const localServices = {
      inventoryRoutes: {
        getSnapshot: vi.fn(),
        refreshSnapshot: vi.fn(),
      },
      launcherRoutes: {
        getSnapshot: vi.fn(),
      },
      previewRoutes: {
        getSnapshot: vi.fn(),
      },
      actionRoutes: {
        execute: vi.fn(),
      },
    };

    api.setLocalServicesRuntimeActionRoutesProvider(() => localServices);
    api.setSimulatorPreviewRoutesProvider(() => simulatorPreview);
    await api.sessionSyncClient({ id: 'session_1' } as never);

    const options = apiSessionClientConstructorMock.mock.calls[0]?.[2] as Readonly<{
      getLocalServicesRuntimeActionRoutes?: () => unknown;
      getSimulatorPreviewRoutes?: () => unknown;
    }> | undefined;
    expect(options?.getLocalServicesRuntimeActionRoutes?.()).toBe(localServices);
    expect(options?.getSimulatorPreviewRoutes?.()).toBe(simulatorPreview);
  }, 60_000);

  it('passes the local runtime machine id to session clients', async () => {
    const { ApiClient } = await import('./api');
    const api = await ApiClient.create({
      token: 'token_1',
      encryption: {
        type: 'legacy',
        secret: new Uint8Array(32),
      },
    } satisfies Credentials);

    api.setLocalMachineId(' machine-local ');
    await api.sessionSyncClient({ id: 'session_1' } as never);

    const options = apiSessionClientConstructorMock.mock.calls[0]?.[2] as Readonly<{
      localMachineId?: string;
    }> | undefined;
    expect(options?.localMachineId).toBe('machine-local');
  }, 60_000);

  it("connects another person's Session with the Machine's bearer and offers no Account token", async () => {
    const { ApiClient } = await import('./api');
    const { bindRestrictedSessionRuntime } = await import('@/agent/runtime/sessionAttachPayload');
    const { WITHHELD_SESSION_CREDENTIALS } = await import('@/agent/runtime/lifecycle/withheldSessionAccount');
    const { configuration } = await import('@/configuration');
    const { resolveServerHttpBaseUrl } = await import('./client/serverHttpBaseUrl');
    const api = await ApiClient.create(WITHHELD_SESSION_CREDENTIALS);
    api.setLocalMachineId('machine');
    const proof = { [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: 'root', [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'session.spawn_new',
      [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: 'proof', [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: 'target' } as const;
    const detailProof = { ...proof, [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: 'detail-proof' };
    const session = bindRestrictedSessionRuntime({ id: 'session_1' }, { accountId: 'another-person', sessionId: 'session_1', machineId: 'machine',
      serverId: configuration.activeServerId, serverIdentityId: 'srv_legacy_route',
      serverUrl: resolveServerHttpBaseUrl(), machineBearer: 'machine-bearer',
      proof, detailProof });
    await api.sessionSyncClient(session as never);

    const [token, , options] = apiSessionClientConstructorMock.mock.calls[0] as [string, unknown, Readonly<{
      transport: { resolveToken(): Promise<string | null> }; metadataAuthority: unknown; authenticatedAccountId: unknown;
    }>];
    expect(token).toBe('machine-bearer');
    expect(await options.transport.resolveToken()).toBeNull();
    const { default: axios, AxiosHeaders } = await import('axios');
    const sent = async (method: string, path: string, bearer = 'machine-bearer') => {
      let headers: Record<string, unknown> = {};
      await axios.request({ method, url: `${resolveServerHttpBaseUrl()}${path}`, headers: { Authorization: `Bearer ${bearer}` },
        adapter: async config => {
          headers = AxiosHeaders.from(config.headers).toJSON();
          return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
        } });
      return headers;
    };
    // Its own Session's declared calls carry the proof of its live connection, whichever module sends them.
    expect(await sent('GET', '/v2/sessions/session_1/pending?includeDiscarded=true')).toMatchObject(proof);
    expect(await sent('GET', '/v1/sessions/session_1/messages?scope=all&afterSeq=3')).toMatchObject(proof);
    for (const [method, path, bearer] of [['GET', '/v2/sessions/another/pending'], ['GET', '/v2/sessions/session_1/execution-runs'],
      ['POST', '/v2/sessions/session_1/pending'], ['GET', '/v2/sessions/session_1/pending', 'account-token']] as const) {
      expect(await sent(method, path, bearer)).not.toHaveProperty(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER);
    }
    expect(options).toMatchObject({ metadataAuthority: { kind: 'shared_editor' }, runtimePrincipalAccountId: 'another-person',
      transport: { sessionDetailProof: detailProof } });
    expect(options.authenticatedAccountId).toBeUndefined();
  }, 60_000);

  it.each([
    ["a guest's own Session", {}, 'guest'],
    ["the computer owner's own Session", { custodianAccountId: 'guest' }, undefined],
    ["another Session's sign-in", { sessionId: 'another-session' }, undefined],
  ] as const)('takes files itself only from the person a plain start on a shared computer was made for (%s)', async (_case, changed, person) => {
    const { ApiClient } = await import('./api');
    const { bindRequesterSessionCredentialScope } = await import('@/persistence');
    const { resolveServerHttpBaseUrl } = await import('./client/serverHttpBaseUrl');
    const { readOrCreateInstallationIdentity } = await import('@/daemon/identity/store');
    const { installationId } = await readOrCreateInstallationIdentity();
    const requester = { serverId: configuration.activeServerId, accountId: 'guest', machineId: 'machine', installationId };
    const token = ['header', Buffer.from(JSON.stringify({ sub: 'guest' })).toString('base64url'), 'signature'].join('.');
    const { custodianAccountId = 'owner', sessionId = 'session_1' } = changed as Readonly<{ custodianAccountId?: string; sessionId?: string }>;
    const api = await ApiClient.create(bindRequesterSessionCredentialScope({ token, encryption: null }, {
      serverId: configuration.activeServerId, serverHttpBaseUrl: resolveServerHttpBaseUrl(),
      requesterSession: { sessionId, attribution: requester, homeServerIdentityId: 'home',
        machineAdmission: { custodianAccountId, role: 'use' } },
    }));
    api.setLocalMachineId('machine');
    await api.sessionSyncClient({ id: 'session_1' } as never);

    const options = apiSessionClientConstructorMock.mock.calls[0]?.[2];
    expect(options?.startAttachmentRequester).toEqual(person && { sessionId: 'session_1', homeServerIdentityId: 'home',
      identity: { kind: 'isolated', separationRequired: true, requester } });
  }, 60_000);

  it.each(['same Home', 'different Home', 'different Machine', 'different Session'] as const)(
    'fences protected encrypted runner attachment for %s before the socket or scoped HTTP proof',
    async (scope) => {
      const { ApiClient } = await import('./api');
      const { bindRestrictedSessionRuntime } = await import('@/agent/runtime/sessionAttachPayload');
      const { WITHHELD_SESSION_CREDENTIALS } = await import('@/agent/runtime/lifecycle/withheldSessionAccount');
      const { runWithRunnerHomeTransport } = await import('./connection/runWithRunnerHomeTransport');
      const { resolveServerHttpBaseUrl } = await import('./client/serverHttpBaseUrl');
      const { default: axios, AxiosHeaders } = await import('axios');
      const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
        'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_HOME_CARRIER_POLICY']);
      const homeDir = await createTempDir('protected-guest-runner-');
      const serverId = 'guest-runner-profile';
      const homeIdentity = 'srv_guest_shared_home';
      const birthOrigin = 'https://birth.example.test';
      const runnerOrigin = 'https://runner.example.test';
      const machineId = 'shared-full-machine';
      const sessionId = `guest-session-${scope.replaceAll(' ', '-')}`;
      const machineBearer = 'fixture-scoped-machine-bearer';
      const proof = { [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: 'fixture-root',
        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'session.spawn_new',
        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: 'fixture-proof',
        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: 'fixture-target' } satisfies RestrictedSessionSocketProof;
      const detailProof = { ...proof, [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: 'fixture-detail-proof' };
      const features = vi.fn<typeof fetch>(async (url, init) => {
        expect(new Headers(init?.headers).has('Authorization')).toBe(false);
        expect([birthOrigin, runnerOrigin].map(origin => `${origin}/v1/features`)).toContain(String(url));
        return new Response(JSON.stringify({ features: {},
          capabilities: { serverIdentity: { serverIdentityId: homeIdentity } } }),
        { headers: { 'content-type': 'application/json' } });
      });
      vi.stubGlobal('fetch', features);
      createSocketAtBoundary.mockClear();
      try {
        env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: serverId,
          HAPPIER_SERVER_URL: undefined, HAPPIER_LOCAL_SERVER_URL: undefined,
          HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_HOME_CARRIER_POLICY: 'automatic' });
        reloadConfiguration();
        await seedTestServerProfile({ id: serverId, homeId: homeIdentity, serverUrl: runnerOrigin });
        // Without an address override the CLI uses the person's selected Home, so this one is selected.
        await updateSettings(settings => ({ ...settings, activeServerId: serverId }));
        reloadConfiguration();
        const { observeServerFeaturesSnapshot, readServerIdentityIdFromFeaturesSnapshot } =
          await import('@/features/serverFeaturesClient');
        expect(readServerIdentityIdFromFeaturesSnapshot(await observeServerFeaturesSnapshot({ serverUrl: birthOrigin })))
          .toBe(homeIdentity);
        const api = await ApiClient.create(WITHHELD_SESSION_CREDENTIALS);
        api.setLocalMachineId(machineId);
        const binding = {
          accountId: 'encrypted-guest', sessionId: scope === 'different Session' ? 'another-session' : sessionId,
          machineId: scope === 'different Machine' ? 'another-machine' : machineId,
          serverId: configuration.activeServerId,
          serverIdentityId: scope === 'different Home' ? 'srv_another_home' : homeIdentity,
          // Leave only the named fence mismatched on each denied case.
          serverUrl: scope === 'same Home' ? birthOrigin : runnerOrigin,
          machineBearer, proof, detailProof,
        };
        const session: Session = { id: sessionId, seq: 0, metadata: createTestMetadata({ path: homeDir, host: 'fixture' }),
          metadataVersion: 0, agentState: null, agentStateVersion: 0, encryptionMode: 'e2ee',
          encryptionVariant: 'dataKey', encryptionKey: new Uint8Array(32) };
        bindRestrictedSessionRuntime(session, binding);
        await runWithRunnerHomeTransport(async () => {
          expect(resolveServerHttpBaseUrl()).toBe(runnerOrigin);
          const attach = api.sessionSyncClient(session);
          if (scope === 'same Home') {
            await attach;
            const options: { transport: SessionClientTransport } = apiSessionClientConstructorMock.mock.calls[0]?.[2];
            const connection = options.transport.createSessionSocketTransport({ sessionId, machineId });
            expect(connection).toBeDefined();
            expect(createSocketAtBoundary).toHaveBeenCalledOnce();
            const [endpoint, socketOptions] = createSocketAtBoundary.mock.calls[0];
            expect(endpoint).toBe(`${runnerOrigin}/`);
            expect(socketOptions.auth).toMatchObject({ token: machineBearer, sessionId, machineId,
              restrictedSessionExecution: proof });
            await expect(options.transport.resolveToken?.()).resolves.toBeNull();
            connection.socket.disconnect();
          } else {
            await expect(attach).rejects.toThrow('restricted_session_transport_scope_mismatch');
            expect(apiSessionClientConstructorMock).not.toHaveBeenCalled();
            expect(createSocketAtBoundary).not.toHaveBeenCalled();
            if (scope === 'different Home') {
              const { reportSessionRunnerFailure } = await import('@/cli/resolveSessionRunnerFailureExitCode');
              const { appendBoundedChildStderr, buildChildExitBeforeWebhookFailure } =
                await import('@/daemon/spawn/childStderrDiagnostic');
              const { projectSessionSpawnFailure } = await import('@/session/creation/projectSessionSpawnFailure');
              const { readSessionStartupFailurePreview } = await import('@happier-dev/protocol/sessions/control/runtimeIssueV1');
              const { logger } = await import('@/ui/logger');
              const error = await attach.catch((failure: unknown) => failure);
              let stderr: ReturnType<typeof appendBoundedChildStderr> = { head: '', tail: '' };
              const output = vi.spyOn(console, 'error').mockImplementation((...values: unknown[]) => {
                stderr = appendBoundedChildStderr(stderr, `${values.join(' ')}\n`);
              });
              const fatal = vi.spyOn(logger, 'fatal').mockImplementation(() => {});
              let exitCode: number;
              try {
                exitCode = reportSessionRunnerFailure(error);
              } finally {
                output.mockRestore();
                fatal.mockRestore();
              }
              const code = 'restricted_session_transport_scope_mismatch';
              const failure = buildChildExitBeforeWebhookFailure({
                pid: 123, code: exitCode, signal: null, failureCause: stderr.failureCause,
              });
              expect(failure.errorDetail.code).toBe(code);
              expect(projectSessionSpawnFailure(failure)).toMatchObject({
                type: 'error', code: 'spawn_failed', retryable: false, launchError: {
                  code, message: readSessionStartupFailurePreview(code),
                  failureCause: { code, phase: 'client_start', failureReason: 'permission_denied', retryable: false },
                },
              });
            }
          }
          await axios.get(`${runnerOrigin}/v2/sessions/${sessionId}/pending`, {
            headers: { Authorization: `Bearer ${machineBearer}` },
            adapter: async config => {
              const headers = AxiosHeaders.from(config.headers);
              expect(headers.has(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER)).toBe(scope === 'same Home');
              return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
            },
          });
        });
        expect(features.mock.calls.some(([url]) => String(url) === `${runnerOrigin}/v1/features`)).toBe(true);
      } finally {
        vi.unstubAllGlobals();
        env.restore();
        reloadConfiguration();
        await removeTempDir(homeDir);
      }
    },
  );

  it('dispatches plugin browser actions through the current daemon route owner', async () => {
    const { ApiClient } = await import('./api');
    const api = await ApiClient.create({
      token: 'token_1',
      encryption: {
        type: 'legacy',
        secret: new Uint8Array(32),
      },
    } satisfies Credentials);
    api.setServerFeaturesSnapshotProvider(() => ({
      status: 'ready',
      features: FeaturesResponseSchema.parse({
        features: {
          browser: {
            enabled: true,
            viewTargets: { enabled: true },
            internal: { enabled: true },
            sidecar: { enabled: true },
            automation: { enabled: true },
          },
        },
      }),
    }));
    const firstDispatch = vi.fn(async (command: Readonly<{ commandId: string }>) => ({
      v: 1 as const,
      commandId: command.commandId,
      status: 'dispatched' as const,
      adapterKind: 'chromiumSidecar' as const,
      events: [],
    }));
    const secondDispatch = vi.fn(async (command: Readonly<{ commandId: string }>) => ({
      v: 1 as const,
      commandId: command.commandId,
      status: 'dispatched' as const,
      adapterKind: 'chromiumSidecar' as const,
      events: [],
    }));
    function routesForChromium(dispatchCommand: BrowserDaemonControlAdapter['dispatchCommand']) {
      const broker = createBrowserDaemonControlBroker();
      // Chromium's physical command adapter is the external boundary. The
      // declared feature decision, current routes and view broker remain real.
      broker.registerAdapter({
        adapterKind: 'chromiumSidecar',
        ownsView: ({ browserSessionId, viewId }) => browserSessionId === 'browser-session-1' && viewId === 'view-1',
        supportsOpenView: () => false,
        dispatchCommand,
      });
      return createBrowserDaemonControlRoutes({ broker });
    }
    let currentRoutes = routesForChromium(firstDispatch);
    api.setBrowserDaemonControlRoutesProvider(() => currentRoutes);
    const execute = api.createBrowserRuntimeActionExecutor(createDaemonRuntimeActionExecutor);
    const input = {
      kind: 'navigate',
      commandId: 'command-1',
      browserSessionId: 'browser-session-1',
      viewId: 'view-1',
      url: 'https://example.com',
    } as const;

    await expect(execute({
      actionId: 'browser.navigate',
      input,
      context: {
        surface: 'plugin',
        actionCaller: { kind: 'plugin', pluginId: 'acme.browser' },
      },
    })).resolves.toMatchObject({ status: 'dispatched' });

    currentRoutes = routesForChromium(secondDispatch);
    await expect(execute({
      actionId: 'browser.navigate',
      input: { ...input, commandId: 'command-2' },
      context: {
        surface: 'plugin',
        actionCaller: { kind: 'plugin', pluginId: 'acme.browser' },
      },
    })).resolves.toMatchObject({ commandId: 'command-2', status: 'dispatched' });
    expect(firstDispatch).toHaveBeenCalledOnce();
    expect(secondDispatch).toHaveBeenCalledOnce();

    const cancelled = new AbortController();
    cancelled.abort();
    await expect(execute({
      actionId: 'browser.navigate',
      input: { ...input, commandId: 'command-cancelled' },
      context: {
        surface: 'plugin',
        actionCaller: { kind: 'plugin', pluginId: 'acme.browser' },
        signal: cancelled.signal,
      },
    })).rejects.toMatchObject({ name: 'AbortError' });
    expect(secondDispatch).toHaveBeenCalledOnce();
  }, 60_000);

  it('gives a trusted plugin every backed daemon runtime-action family while retaining unbacked actions', async () => {
    const { ApiClient } = await import('./api');
    const api = await ApiClient.create({
      token: 'token_1',
      encryption: {
        type: 'legacy',
        secret: new Uint8Array(32),
      },
    } satisfies Credentials);
    api.setServerFeaturesSnapshotProvider(() => ({
      status: 'ready',
      features: FeaturesResponseSchema.parse({
        features: {
          browser: {
            enabled: true,
            viewTargets: { enabled: true },
            internal: { enabled: true },
            sidecar: { enabled: true },
            diagnostics: { enabled: true },
            context: { enabled: true },
            automation: { enabled: true },
            recording: { enabled: true, attachments: { enabled: true } },
          },
          localServices: {
            enabled: true,
            inventory: { enabled: true },
          },
          devices: {
            enabled: true,
            simulatorPreview: { enabled: true },
          },
          machines: {
            enabled: true,
            liveStream: { enabled: true },
            peerMediation: {
              enabled: true,
              observability: { enabled: true },
            },
          },
        },
      }),
    }));

    const diagnosticsSnapshot = {
      v: 1 as const,
      machineId: 'machine_1',
      generatedAt: 2_000,
      refreshState: 'idle' as const,
      events: [],
      diagnostics: [],
    };
    const diagnosticsDispatch = vi.fn(async () => diagnosticsSnapshot);
    const contextDispatch = vi.fn(async () => ({
      v: 1 as const,
      kind: 'browserPageReference' as const,
      contextId: 'context_1',
      sourceViewId: 'view_1',
      sourceAdapterKind: 'chromiumSidecar' as const,
      fidelity: 'cdp' as const,
      capturedAtMs: 2_000,
      navigationGeneration: 1,
      lifecycleState: 'available' as const,
      redactionLevel: 'metadataOnly' as const,
    }));
    const automationResult = BrowserAutomationActionResultV1Schema.parse({
      v: 1,
      automationRequestId: 'automation_1',
      status: 'succeeded',
      durationMs: 0,
      adapterKind: 'chromiumSidecar',
      fidelity: 'cdp',
      trustedInput: true,
      navigationGenerationBefore: 1,
      navigationGenerationAfter: 1,
      controlEpochBefore: 0,
      controlEpochAfter: 0,
    });
    const automationDispatch = vi.fn(async () => automationResult);
    const recordingStatus = vi.fn(async () => null);
    const inventorySnapshot = {
      v: 1 as const,
      machineId: 'machine_1',
      generatedAt: 2_000,
      refreshState: 'idle' as const,
      entries: [],
      diagnostics: [],
    };
    const inventoryGetSnapshot = vi.fn(async () => inventorySnapshot);
    const simulatorSnapshot = {
      v: 1 as const,
      machineId: 'machine_1',
      generatedAt: 2_000,
      refreshState: 'idle' as const,
      resources: [],
      diagnostics: [],
    };
    const simulatorGetSnapshot = vi.fn(async () => simulatorSnapshot);
    const simulatorDispatchAction = vi.fn();
    const peerMediationStore = createDaemonPeerMediationObservabilityStore({ nowMs: () => 2_000 });

    api.setBrowserDiagnosticsActionRoutesProvider(() => ({ dispatch: diagnosticsDispatch }));
    api.setBrowserDaemonContextRoutesProvider(() => ({ dispatch: contextDispatch }));
    api.setBrowserDaemonAutomationRoutesProvider(() => ({ dispatch: automationDispatch,
      prepareConfidentialFill: async () => { throw new Error('Confidential browser input is not available in this fixture'); } }));
    const broker = createBrowserDaemonControlBroker();
    // Physical ownership comes from the real broker; only the Chromium command boundary is fake.
    broker.registerAdapter({ adapterKind: 'chromiumSidecar',
      ownsView: view => view.browserSessionId === 'browser_session_1' && view.viewId === 'view_1',
      supportsOpenView: () => false,
      dispatchCommand: async command => ({ v: 1, commandId: command.commandId, status: 'dispatched',
        adapterKind: 'chromiumSidecar', events: [] }),
    });
    api.setBrowserUiAutomationProvider(() => ({ ownsAutomationView: broker.ownsView,
      uiAutomation: createUnavailableRuntimeActionExecutor() }));
    api.setBrowserRecordingRoutesProvider(() => ({
      startRecording: vi.fn(),
      stopRecording: vi.fn(),
      cancelRecording: vi.fn(),
      getRecordingStatus: recordingStatus,
      listRecordingsForView: vi.fn(),
      cleanupExpiredRecordings: vi.fn(),
    }) as never);
    api.setLocalServicesRuntimeActionRoutesProvider(() => ({
      inventoryRoutes: {
        getSnapshot: inventoryGetSnapshot,
        refreshSnapshot: vi.fn(),
      },
    }));
    api.setSimulatorPreviewRoutesProvider(() => ({
      getSnapshot: simulatorGetSnapshot,
      dispatchAction: simulatorDispatchAction,
    }) as never);
    api.setPeerMediationObservabilityRuntimeActionContextProvider(() => ({
      store: peerMediationStore,
      accountId: 'account_1',
      machineId: 'machine_1',
    }));

    const actionExecutor = createCliActionExecutor({
      token: 'token_1',
      sessionId: 'plugin-global',
      mode: 'plain',
      ctx: null,
      runtimeActionExecute: api.createBrowserRuntimeActionExecutor(createDaemonRuntimeActionExecutor),
    });
    const pluginId = 'com.example.runtime-actions';
    const callerMaterialization = createPluginActionCallerMaterializationFixture(pluginId);
    const service = createPluginInvocationActionsService({
      seed: {
        plugin: { id: pluginId, version: '1.0.0' },
        resolveCurrentPluginMaterializationRef: callerMaterialization.resolveCurrentPluginMaterializationRef,
        occurrenceId: 'generation_1',
        surface: 'cli',
        signal: new AbortController().signal,
        isOccurrenceCurrent: () => true,
      },
      actionExecutor,
      invokeContributedAction: vi.fn(),
    });

    await expect(service.execute('browser.diagnostics.snapshot', {
      browserSessionId: 'browser_session_1',
      viewId: 'view_1',
    })).resolves.toEqual(diagnosticsSnapshot);
    await expect(service.execute('browser.context.capturePage', {
      browserSessionId: 'browser_session_1',
      viewId: 'view_1',
      navigationGeneration: 1,
    })).resolves.toMatchObject({ contextId: 'context_1' });
    await expect(service.execute('browser.automation.snapshot', {
      v: 1,
      automationRequestId: 'automation_1',
      browserSessionId: 'browser_session_1',
      viewId: 'view_1',
      navigationGeneration: 1,
      actionKind: 'snapshot',
      requestedBy: 'agent',
      requesterRef: { kind: 'agent', id: 'agent_1' },
      payload: {},
      timeoutMs: 5_000,
    })).resolves.toEqual(automationResult);
    await expect(service.execute('browser.recording.status', {
      recordingId: 'recording_1',
    })).resolves.toBeNull();
    await expect(service.execute('localServices.inventory.list', {
      machineId: 'machine_1',
    // A registry without a Preview registration reports that none has changed yet.
    })).resolves.toEqual({ ...inventorySnapshot, previewChangedAt: 0 });
    await expect(service.execute('peerMediation.observability.snapshot', {})).resolves.toMatchObject({
      ok: true,
      snapshot: { v: 1, scope: { kind: 'machine', accountId: 'account_1', machineId: 'machine_1' } },
    });
    await expect(service.execute('devices.simulator.list', {
      type: 'simulator.devices.list',
    })).resolves.toEqual(simulatorSnapshot);

    expect(diagnosticsDispatch).toHaveBeenCalledOnce();
    expect(contextDispatch).toHaveBeenCalledOnce();
    expect(automationDispatch).toHaveBeenCalledOnce();
    expect(inventoryGetSnapshot).toHaveBeenCalledOnce();
    expect(simulatorGetSnapshot).toHaveBeenCalledOnce();

    const runtimeActionExecute = api.createBrowserRuntimeActionExecutor(createDaemonRuntimeActionExecutor);
    await expect(runtimeActionExecute({
      actionId: 'devices.simulator.input.orientation',
      input: {
        type: 'simulator.control.send',
        control: {
          v: 1,
          kind: 'orientation',
          streamId: 'stream_1',
          sourceId: 'source_1',
          eventId: 'orientation_1',
          leaseId: 'lease_1',
          orientation: 'landscapeLeft',
        },
      },
      context: {},
    })).resolves.toEqual({
      ok: false,
      errorCode: 'runtime_action_disabled',
      error: 'runtime_action_disabled:devices.simulator:simulator_runtime_action_unbacked',
    });
    expect(simulatorDispatchAction).not.toHaveBeenCalled();
  }, 60_000);

  it('passes the scoped session-input transformer and post-admission attachment notifier to the session owner', async () => {
    const { ApiClient } = await import('./api');
    const api = await ApiClient.create({
      token: 'token_1',
      encryption: {
        type: 'legacy',
        secret: new Uint8Array(32),
      },
    } satisfies Credentials);
    const transformSessionInputBeforeCommit = vi.fn(async (
      payload: Record<string, unknown>,
    ) => payload);
    const afterComposerAttachmentMessageAccepted = vi.fn(async () => undefined);

    await api.sessionSyncClient(
      { id: 'session_1' } as never,
      {
        transformSessionInputBeforeCommit,
        afterComposerAttachmentMessageAccepted,
      },
    );

    const options = apiSessionClientConstructorMock.mock.calls[0]?.[2] as Readonly<{
      transformSessionInputBeforeCommit?: unknown;
      afterComposerAttachmentMessageAccepted?: unknown;
    }> | undefined;
    expect(options?.transformSessionInputBeforeCommit).toBe(
      transformSessionInputBeforeCommit,
    );
    expect(options?.afterComposerAttachmentMessageAccepted).toBe(
      afterComposerAttachmentMessageAccepted,
    );
  }, 60_000);

  it('keeps restricted Session authority and Action policy out of the Account owner path', async () => {
    const { ApiClient } = await import('./api');
    const api = await ApiClient.create({ token: 'runner-token', encryption: null });
    const actionsSettingsProvider = { getActionsSettings: () => ({ v: 1 as const, actions: {} }) };

    await api.sessionSyncClient({ id: 'runner-session' } as never, {
      metadataAuthority: { kind: 'shared_editor' },
      actionsSettingsProvider,
    });

    expect(apiSessionClientConstructorMock.mock.calls[0]?.[2]).toMatchObject({
      metadataAuthority: { kind: 'shared_editor' },
      actionsSettingsProvider,
    });
  });
});
