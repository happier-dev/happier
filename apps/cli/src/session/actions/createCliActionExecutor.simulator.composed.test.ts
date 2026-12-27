import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FeaturesResponseSchema,
  type ActionExecutorContext,
} from '@happier-dev/protocol';
import { RuntimeActionIdV1Schema } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import {
  ExternalActionMachineBootstrapV1Schema,
  ExternalActionRequestEnvelopeSchema,
  prepareExternalActionResponseEnvelopeV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import type { RuntimeActionExecute } from '@happier-dev/protocol/actions/executor/types';
import type {
  SimulatorDeviceResourceV1,
  SimulatorPreviewActionResultV1,
  SimulatorPreviewActionV1,
  SimulatorPreviewSnapshotV1,
} from '@happier-dev/protocol/devices/simulator/runtimeV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import {
  RPC_ERROR_CODES,
  RPC_ERROR_MESSAGES,
} from '@happier-dev/protocol/rpc/errors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createExternalMcpServer } from '@/mcp/createExternalMcpServer';
import { registerDaemonSimulatorPreviewHandlers } from '@/rpc/handlers/daemonSimulatorPreview';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createCliActionExecutorHarness } from './createCliActionExecutorHarness';
import { createSimulatorDaemonRuntimeActionExecutor } from '@/daemon/devices/simulator/actions/runtimeActionExecutor';
import { createSimulatorDaemonFeatureGate } from '@/daemon/devices/simulator/featureGate';

const { io } = vi.hoisted(() => ({ io: vi.fn() }));
// Socket.IO is the Home relay boundary. Machine RPC framing, the registered
// daemon handlers and their serializers below are the production owners.
vi.mock('socket.io-client', () => ({ io }));

const owner = {
  token: `header.${Buffer.from(JSON.stringify({
    sub: 'owner',
    tokenEpoch: 0,
    provenance: { v: 1, kind: 'account', authority: 'present_user' },
  })).toString('base64url')}.signature`,
  encryption: null,
};
const features = FeaturesResponseSchema.parse({
  features: {
    devices: { enabled: true, simulatorPreview: { enabled: true } },
    machines: { enabled: true, liveStream: { enabled: true } },
    browser: { enabled: true, viewTargets: { enabled: true } },
  },
  capabilities: { serverIdentity: { serverIdentityId: 'srv_simulator_home' } },
});

/** Home HTTP is a network boundary: Account mode, Machine bootstrap, and Machine Action delivery. */
async function startHome(machineActions?: ReadonlyMap<string, RuntimeActionExecute>): Promise<
  Readonly<{ url: string; server: Server; paths: string[] }>
> {
  const paths: string[] = [];
  const server = createServer(async (request, response) => {
    const actionPath = /^\/v1\/actions\/([^/?]+)$/u.exec(request.url ?? '')?.[1];
    if (request.method === 'POST' && actionPath && machineActions) {
      try {
        const actionId = RuntimeActionIdV1Schema.parse(actionPath);
        const chunks = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const envelope = ExternalActionRequestEnvelopeSchema.parse(JSON.parse(Buffer.concat(chunks).toString()));
        if (envelope.v !== 1 || envelope.target.kind !== 'machine') throw new Error('Expected a plain Machine Action');
        const execute = machineActions.get(envelope.target.machineId);
        if (!execute) throw new Error('Unexpected Machine');
        const result = await execute({ actionId, input: envelope.input, context: {
          externalActionTarget: envelope.target,
          actionRequestId: envelope.requestId,
        } });
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify(prepareExternalActionResponseEnvelopeV1({
          v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result },
        }).response));
      } catch {
        response.statusCode = 500;
        response.end('{}');
      }
      return;
    }
    request.resume();
    paths.push(request.url ?? '');
    response.setHeader('content-type', 'application/json');
    const machine = /^\/v1\/machines\/([^/?]+)$/u.exec(request.url ?? '')?.[1];
    if (request.url === '/v1/account/encryption')
      response.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
    else if (request.url === '/v1/account/encryption/currentness')
      response.end(
        JSON.stringify({
          mode: 'plain',
          version: 1,
          updatedAt: 1,
          signingKeyFingerprint: null,
          contentKeyFingerprint: null,
        }),
      );
    else if (request.url === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1)
      response.end(JSON.stringify(ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] })));
    else if (request.url === '/v2/account/settings')
      response.end(
        JSON.stringify({ version: 1, content: { t: 'plain', v: {} } }),
      );
    else if (machine)
      response.end(
        JSON.stringify({
          machine: {
            ...ExternalActionMachineBootstrapV1Schema.parse({
              id: machine,
              kind: 'persistent',
              active: true,
              dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
              revokedAt: null,
              replacedByMachineId: null,
            }),
            storageMode: 'plain',
            access: { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
          },
        }),
      );
    else {
      response.statusCode = 404;
      response.end('{}');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Missing Home address');
  return { url: `http://127.0.0.1:${address.port}`, server, paths };
}

/**
 * The addressed daemon: the real registered simulator Machine RPC handlers over
 * a native-adapter boundary. Home admits Machines in `admitted`; any other
 * Machine receives Home's Machine-admission refusal and never reaches a daemon.
 */
function relayToDaemons(admitted: ReadonlySet<string>) {
  const snapshots: string[] = [];
  const events: SimulatorPreviewActionV1[] = [];
  const calls: string[] = [];
  const daemons = new Map<string, RpcHandlerManager>();
  for (const machineId of admitted) {
    const rpc = new RpcHandlerManager({
      scopePrefix: machineId,
      encryptionMode: 'plain',
      logger() {},
    });
    registerDaemonSimulatorPreviewHandlers(rpc, {
      simulatorPreview: {
        getSnapshot: async (): Promise<SimulatorPreviewSnapshotV1> => {
          snapshots.push(machineId);
          return {
            v: 1,
            machineId,
            generatedAt: 1,
            refreshState: 'idle',
            resources: [],
            diagnostics: [],
          };
        },
        dispatchAction: async (
          event,
        ): Promise<SimulatorPreviewActionResultV1> => {
          events.push(event);
          return {
            v: 1,
            eventType: event.type,
            status: 'accepted',
            diagnostics: [],
          };
        },
      },
    });
    daemons.set(machineId, rpc);
  }
  io.mockImplementation(() =>
    createApiSessionSocketStub({
      emit(event, args, socket) {
        if (event === SOCKET_RPC_EVENTS.REGISTER)
          socket.trigger(SOCKET_RPC_EVENTS.REGISTERED, args[0]);
      },
      async emitWithAck(event, payload) {
        expect(event).toBe(SOCKET_RPC_EVENTS.CALL);
        if (
          !payload ||
          typeof payload !== 'object' ||
          !('method' in payload) ||
          typeof payload.method !== 'string' ||
          !('params' in payload)
        )
          throw new Error('Missing RPC request');
        calls.push(payload.method);
        const machineId = payload.method.slice(0, payload.method.indexOf(':'));
        const daemon = daemons.get(machineId);
        if (!daemon)
          return {
            ok: false,
            error: RPC_ERROR_MESSAGES.FORBIDDEN,
            errorCode: RPC_ERROR_CODES.FORBIDDEN,
            failureCause: {
              phase: 'rpc.admission.machine',
              errorClass: 'Error',
              errorCode: 'access_denied',
              httpStatus: 403,
            },
          };
        return {
          ok: true,
          result: await daemon.handleRequest({
            method: payload.method,
            params: payload.params,
          }),
        };
      },
    }),
  );
  return { snapshots, events, calls };
}

/**
 * The harness's runtime bridge is the seam under test: Action admission and
 * approval run above it unchanged, the MCP case below drives the whole executor.
 */
function runtimeBridge(homeUrl: string, surface: 'agent' | 'mcp' | 'cli') {
  const { deps } = createCliActionExecutorHarness({
    credentials: owner,
    token: owner.token,
    mode: 'plain',
    ctx: null,
    sessionId: 'session-a',
    serverId: 'home-a',
    serverHttpBaseUrl: homeUrl,
    resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }),
  });
  const context: ActionExecutorContext = {
    surface,
    authority: surface === 'cli' ? 'present_user' : 'account_automation',
    serverId: 'home-a',
    actionRequestId: 'simulator-invocation',
    defaultSessionId: 'session-a',
    defaultSessionMachineId: 'machine-a',
  };
  const execute = deps.runtimeActionExecute;
  if (!execute) throw new Error('Missing runtime Action bridge');
  return { execute, context };
}

/** The external MCP server's public tool, exactly as the incident called it. */
async function callExternalMcp(homeUrl: string, machineId: string, actionId: string, input: unknown): Promise<unknown> {
  const { mcp } = runWithServerHttpBaseUrl(homeUrl, () =>
    createExternalMcpServer({
      credentials: { ...owner, credentialProvenance: 'stored_session' },
      machineId,
      serverFeaturesSnapshot: { status: 'ready', features },
    }),
  );
  const client = new Client({ name: 'simulator-ingress', version: '1' });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  try {
    await mcp.connect(serverTransport);
    await client.connect(clientTransport);
    const result = CallToolResultSchema.parse(
      await client.callTool({ name: 'action_execute', arguments: { actionId, input } }),
    );
    const text = result.content.find((item) => item.type === 'text');
    return text?.type === 'text' ? JSON.parse(text.text) : null;
  } finally {
    await client.close();
    await mcp.close();
  }
}

describe('simulator Actions outside the app reach the addressed Machine daemon', () => {
  const servers: Server[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      ),
    );
  });

  it('serves external MCP action_execute devices.simulator.list from the MCP Machine daemon', async () => {
    const home = await startHome();
    servers.push(home.server);
    const daemon = relayToDaemons(new Set(['machine-a']));
    // The incident's exact tool arguments (L12-FC-NATIVE simulator1120 replay).
    expect(getActionSpec('devices.simulator.list').surfaces.mcp).toBe(true);
    expect(await callExternalMcp(home.url, 'machine-a', 'devices.simulator.list', { type: 'simulator.devices.list' }))
      .toMatchObject({ v: 1, machineId: 'machine-a', resources: [] });
    expect(daemon.snapshots).toEqual(['machine-a']);
  });

  it('returns Home Machine-admission refusal to external MCP for a Machine it is not admitted to, without a local answer', async () => {
    const home = await startHome();
    servers.push(home.server);
    const daemon = relayToDaemons(new Set(['machine-a']));
    expect(await callExternalMcp(home.url, 'foreign-machine', 'devices.simulator.list', { type: 'simulator.devices.list' }))
      .toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
    expect(daemon.calls).toEqual([`foreign-machine:${RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT}`]);
    expect(daemon.snapshots).toEqual([]);
  });

  const qualityTarget = { simulatorId: 'sim-1', streamId: 'stream-1', sourceId: 'source-1' };
  const qualityResult = { v: 1, eventType: 'simulator.quality.set', status: 'accepted', diagnostics: [] };

  it.each([
    { actionId: 'devices.simulator.stream.fps.set', value: 24, expected: { maxFramesPerSecond: 24 } },
    { actionId: 'devices.simulator.stream.scale.set', value: 720, expected: { maxWidth: 720, maxHeight: 720 } },
  ])('delivers $actionId through MCP to the remote Machine encoder', async ({ actionId, value, expected }) => {
    const simulator: SimulatorDeviceResourceV1 = {
      v: 1, simulatorId: qualityTarget.simulatorId, platform: 'android', deviceId: 'emulator-5554', displayName: 'Pixel',
      capture: {
        status: 'available', sourceId: qualityTarget.sourceId, supportedCodecs: ['h264.avcc'], inputMode: 'exclusive',
        supportedInputKinds: ['tap'], streamControls: {
          requestKeyframe: true, snapshot: true, setQuality: true, setFps: true, setScale: true,
        },
      },
    };
    const events: SimulatorPreviewActionV1[] = [];
    const featureGate = createSimulatorDaemonFeatureGate({ env: {}, resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }) });
    await featureGate.refresh();
    const execute = createSimulatorDaemonRuntimeActionExecutor({ featureGate, routes: {
      getSnapshot: async () => ({ v: 1, machineId: 'machine-b', generatedAt: 1, refreshState: 'idle',
        resources: [simulator], diagnostics: [] }),
      dispatchAction: async (event) => {
        events.push(event);
        return { v: 1, eventType: event.type, status: 'accepted', diagnostics: [] };
      },
    } });
    const home = await startHome(new Map([['machine-b', execute]]));
    servers.push(home.server);
    const preview = relayToDaemons(new Set(['machine-a', 'machine-b']));
    expect(await callExternalMcp(home.url, 'machine-b', actionId, { ...qualityTarget, value })).toMatchObject(qualityResult);
    expect(events).toEqual([expect.objectContaining({
      ...qualityTarget, type: 'simulator.quality.set', control: expect.objectContaining({ kind: 'set_quality', ...expected }),
    })]);
    expect(preview.events).toEqual([]);
  });

  it('keeps the viewer quality event on the preview RPC path', async () => {
    const home = await startHome();
    servers.push(home.server);
    const preview = relayToDaemons(new Set(['machine-b']));
    const event = { type: 'simulator.quality.set', ...qualityTarget, control: {
      v: 1, streamId: qualityTarget.streamId, sourceId: qualityTarget.sourceId, eventId: 'quality-1',
      kind: 'set_quality', maxFramesPerSecond: 30,
    } };
    expect(await callExternalMcp(home.url, 'machine-b', 'devices.simulator.stream.quality.set', event)).toMatchObject(qualityResult);
    expect(preview.events).toEqual([event]);
  });

  it.each(['agent', 'mcp', 'cli'] as const)(
    'lists and controls a named Machine through the %s runtime Action bridge',
    async (surface) => {
      const home = await startHome();
      servers.push(home.server);
      const daemon = relayToDaemons(new Set(['machine-a', 'machine-b']));
      const { execute, context } = runtimeBridge(home.url, surface);
      const target = { ...context, externalActionTarget: { kind: 'machine' as const, machineId: 'machine-b' } };
      expect(await execute({ actionId: 'devices.simulator.list', input: { type: 'simulator.devices.list' }, context: target }))
        .toMatchObject({ machineId: 'machine-b' });
      const lease = { type: 'simulator.lease.acquire', simulatorId: 'sim-1', streamId: 'stream-1', sourceId: 'source-1', viewerId: 'viewer-1' };
      expect(await execute({ actionId: 'devices.simulator.lease.acquire', input: lease, context: target }))
        .toMatchObject({ eventType: 'simulator.lease.acquire', status: 'accepted' });
      // An unaddressed call uses the host's Session Machine.
      expect(await execute({ actionId: 'devices.simulator.list', input: { type: 'simulator.devices.list' }, context }))
        .toMatchObject({ machineId: 'machine-a' });
      expect(daemon.snapshots).toEqual(['machine-b', 'machine-a']);
      expect(daemon.events).toEqual([expect.objectContaining({ type: 'simulator.lease.acquire', simulatorId: 'sim-1' })]);
    },
  );
  it('answers from the addressed Machine, not the installed local daemon, when a daemon-hosted caller names another Machine', async () => {
    const home = await startHome();
    servers.push(home.server);
    const daemon = relayToDaemons(new Set(['machine-a', 'machine-b']));
    // The daemon-hosted Session tool path installs this Machine's own runtime owner.
    const localSnapshots: string[] = [];
    const featureGate = createSimulatorDaemonFeatureGate({ env: {}, resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }) });
    await featureGate.refresh();
    const installed = createSimulatorDaemonRuntimeActionExecutor({ featureGate, routes: {
      getSnapshot: async () => {
        localSnapshots.push('machine-a');
        return { v: 1, machineId: 'machine-a', generatedAt: 1, refreshState: 'idle', resources: [], diagnostics: [] };
      },
      dispatchAction: async (event) => ({ v: 1, eventType: event.type, status: 'accepted', diagnostics: [] }),
    } });
    const { deps } = createCliActionExecutorHarness({ credentials: owner, token: owner.token, mode: 'plain', ctx: null,
      sessionId: 'session-a', serverId: 'home-a', serverHttpBaseUrl: home.url, runtimeActionMachineId: 'machine-a',
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }) }, { runtimeActionExecute: installed });
    const context: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', serverId: 'home-a',
      actionRequestId: 'simulator-invocation', defaultSessionId: 'session-a', defaultSessionMachineId: 'machine-a' };
    const list = { type: 'simulator.devices.list' };
    expect(await deps.runtimeActionExecute!({ actionId: 'devices.simulator.list', input: list,
      context: { ...context, externalActionTarget: { kind: 'machine', machineId: 'machine-b' } } }))
      .toMatchObject({ machineId: 'machine-b' });
    // A Machine Home does not admit is refused by Home (the executor types the thrown refusal).
    await expect(deps.runtimeActionExecute!({ actionId: 'devices.simulator.list', input: list,
      context: { ...context, externalActionTarget: { kind: 'machine', machineId: 'foreign-machine' } } }))
      .rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN,
        failureCause: { phase: 'rpc.admission.machine', errorCode: 'access_denied' } });
    expect(daemon.calls).toContain(`foreign-machine:${RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT}`);
    // The installed owner keeps answering for its own Machine.
    expect(await deps.runtimeActionExecute!({ actionId: 'devices.simulator.list', input: list, context }))
      .toMatchObject({ machineId: 'machine-a' });
    expect(localSnapshots).toEqual(['machine-a']);
    expect(daemon.snapshots).toEqual(['machine-b']);
  });
});
