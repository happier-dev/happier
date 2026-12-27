import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createNativeAgentSessionPublications } from '@happier-dev/agent-session-host/nativeAgentSessionPublications';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import type { OpenCodeRuntimeContext } from '../../../../../../packages/plugins/opencode/src/agent/runtime/server/runtimeContext';
import { createOpenCodeServerRuntimeAssembly } from '../../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly';
import { openOpenCodeServerConversation } from '../../../../../../packages/plugins/opencode/src/agent/runtime/server/nativeConversation';
import { cleanupAndShutdown } from '@/daemon/lifecycle/cleanupAndShutdown';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { createManagedServiceProcessSupervisorHost } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';

export async function writeOpenCodeCustodyVendor(root: string) {
  const script = join(root, 'vendor.cjs');
  await writeFile(script, `
    const {createServer} = require('node:http');
    const {randomUUID} = require('node:crypto');
    const {existsSync, readFileSync, writeFileSync} = require('node:fs');
    const {join} = require('node:path');
    const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
    const birth = readFileSync('/proc/self/stat', 'utf8').split(') ').at(-1).split(' ')[19];
    const streams = new Set();
    const emit = (type, properties) => {
      for (const stream of streams) stream.write('data: ' + JSON.stringify({type, properties}) + '\\n\\n');
    };
    let active;
    createServer(async (req, res) => {
      const {pathname} = new URL(req.url, 'http://localhost');
      const json = (body, status = 200) => res.writeHead(status, {'content-type': 'application/json'}).end(JSON.stringify(body));
      if (pathname === '/global/health') return json({healthy: true, version: '1.19.6'});
      if (pathname === '/event') {
        res.writeHead(200, {'content-type': 'text/event-stream'})
          .write('data: {"type":"server.connected","properties":{}}\\n\\n');
        streams.add(res);
        res.on('close', () => streams.delete(res));
        return;
      }
      if (pathname === '/session' && req.method === 'POST') {
        const id = randomUUID();
        writeFileSync(join(process.cwd(), id), '[]');
        return json({id});
      }
      if (pathname === '/session/status') return json(active ? {[active]: {type: 'busy'}} : {});
      const [, area, id, action] = pathname.split('/');
      if (area !== 'session' || !id) return json([]);
      const history = join(process.cwd(), id);
      if (!existsSync(history)) return json({}, 404);
      if (action !== 'message') return json({id});
      if (req.method === 'GET') return json(JSON.parse(readFileSync(history, 'utf8')));
      let payload = '';
      for await (const chunk of req) payload += chunk;
      const body = JSON.parse(payload);
      const user = {info: {id: body.messageID ?? randomUUID(), sessionID: id, role: 'user', time: {created: Date.now()}}, parts: body.parts};
      const previous = JSON.parse(readFileSync(history, 'utf8'));
      writeFileSync(history, JSON.stringify([...previous, user]));
      active = id;
      emit('message.updated', {sessionID: id, info: user.info});
      emit('session.status', {sessionID: id, status: {type: 'busy'}});
      res.writeHead(200, {'content-type': 'application/json'}).flushHeaders();
    }).listen(port, '127.0.0.1', () => {
      writeFileSync(join(process.cwd(), 'process'), JSON.stringify({pid: process.pid, birth}));
    });
  `);
  const quote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
  return writeExecutableShimSync({ dir: root, fileName: 'opencode', contents: `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n` });
}

export async function hostOpenCodeCustodyFixture(input: Readonly<{
  executable: string;
  roots: { idle: string; working: string; session: string };
  checkpoints?: { idle: string; working: string };
  sessionId?: string;
}>) {
  const signal = new AbortController().signal;
  const unused = async (): Promise<never> => { throw new Error('Unused custody fixture boundary'); };
  const noop = () => {};
  const owner = createManagedServicesOwner({
    processSupervisorHost: createManagedServiceProcessSupervisorHost(input.sessionId ? {
      custodyOwner: 'sessionRunner',
      // The daemon's launch authorization is the runner's only remote boundary here.
      authorizeRunnerSupervision: async request => request.mode === 'managedSpawn' ? {
        mode: 'managedSpawn', launch: { kind: 'daemonResolved', value: { command: input.executable } },
      } : { mode: 'externalAttach' },
    } : { custodyOwner: 'daemon' }),
    dependencies: { status: unused, ensure: unused, update: unused, remove: unused },
    resolveScope: scope => scope,
    registerRawForRedaction: noop,
  });
  const pluginId = 'happier.agent.opencode';
  const bindProcesses = (cwd: string, operationId: string, sessionId?: string) => {
    const exec = createStablePluginExecService({
      signal, isOccurrenceCurrent: () => true, defaultCwd: cwd,
      resolveExecutable: async () => ({ command: input.executable }),
      resolvePath: async () => cwd,
    });
    const managedServices = owner.bindScope({
      occurrenceId: 'custody-fixture', pluginId, contributionQualifiedId: `${pluginId}/agents/opencode`,
      operationId, ...(sessionId ? { sessionId } : {}), signal, isOccurrenceCurrent: () => true,
    }, exec);
    return { exec: { ...exec, systemTools: { resolve: async ({ toolId }: { toolId: string }) => ({
      executable: { kind: 'systemTool' as const, id: toolId }, executablePath: input.executable,
    }) } }, managedServices };
  };
  const context = (cwd: string, runId: string): OpenCodeRuntimeContext => {
    const { exec, managedServices } = bindProcesses(cwd, runId);
    return {
      exec,
      logger: { debug: noop, info: noop, warn: noop, error: noop },
      abort: { signal, compose: signals => AbortSignal.any([...signals]) },
      config: { values: {} },
      env: { list: () => ({}) },
      managedServices,
      sessions: { current: { permissions: { requestDecision: unused } }, writeStateField: async () => {} },
      storage: { daemonSession: { get: async () => null, set: async () => {} } },
      ui: { askQuestions: unused },
      experimental: { telemetry: { emit: noop } },
    };
  };
  if (input.sessionId) {
    const [{ createNativeAgentSessionInteractionHostRuntime }, { composeNativeAgentSessionRuntimeContext, createNativeAgentSessionHostServices }] = await Promise.all([
      import('@/agent/runtime/bridges/executionRun/nativeAgentExecutionRun'),
      import('@/agent/runtime/registry/engineRegistry/nativeAgentSession'),
    ]);
    const sessionId = input.sessionId;
    const cwd = input.roots.session;
    const runId = 'custody-session-run';
    const identity = { pluginId, pluginVersion: '0.0.0', agentId: 'opencode' };
    const processServices = bindProcesses(cwd, runId, sessionId);
    const host = createNativeAgentSessionInteractionHostRuntime({
      runtime: { sessions: { open: openOpenCodeServerConversation } },
      lease: { ...identity, localAgentId: 'opencode', occurrenceId: 'custody-fixture', isCurrent: () => true },
      options: { cwd, runId, scope: 'session_owned', happierSessionId: sessionId, backendId: 'opencode', permissionMode: 'default' },
      sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true },
      createSessionContext: ({ services, signal }) => ({
        context: composeNativeAgentSessionRuntimeContext({
          identity, contributionId: 'opencode', invokedAtMs: Date.now(), sessionId, signal,
          services: { ...services, ...processServices, logger: { debug: noop, info: noop, warn: noop, error: noop, diagnostic: noop },
            storage: { ...services.storage, daemonSession: { ...services.storage.daemonSession, get: async () => null, set: async () => {} } } },
          sessionServices: createNativeAgentSessionHostServices({
            owners: {
              features: { isEnabled: () => false }, happierTools: { readPluginToolCatalog: async () => [] },
              sessionHooks: { observeSessionHook: unused, startServer: unused, resolveForwarderAssets: unused,
                createPluginDir: unused, disposePluginDir: unused, publishProviderTranscript: unused },
              transcripts: { fileFollow: { follow: unused } },
              accountUsage: { resolveSourceContext: async () => null, recordSnapshot: unused, adoptProvisionalRecord: unused },
              mcp: { resolveForSession: async () => [] }, toolExecution: { before: unused, observeAfter: unused },
              dispose: async () => {},
            },
            agentId: 'opencode', sessionId, directory: cwd, signal, isCurrent: () => true,
            session: { sessionId, updateMetadata: async () => {}, enqueueAgentMessageCommitted: unused },
            publications: createNativeAgentSessionPublications({
              session: null, signal, isCurrent: () => true, supportsInFlightSteer: false,
            }).services,
            readToolExecutionCapability: () => null,
          }),
          // This native conversation has no ACP transport, presentation or work-state sink.
          ui: {} as AgentSessionRuntimeContext['ui'], protocols: {} as AgentSessionRuntimeContext['protocols'],
          workState: { publisher: () => ({ publish: async () => ({ status: 'unavailable',
            diagnostic: { code: 'custody_fixture_unavailable', severity: 'info' } }) }) },
        }),
        dispose: async () => {},
      }),
    });
    await host.provisionRuntime({ initialPrompt: 'Keep working' });
    const conversation = host.readProviderSessionId?.();
    if (!conversation) throw new Error('Session-owned Run has no provider Session');
    return { session: conversation };
  }
  const endpoint = { mode: 'managed-spawn' } as const;
  const openRun = async (name: 'idle' | 'working') => {
    const cwd = input.roots[name];
    const runId = `custody-${name}`;
    const checkpointId = input.checkpoints?.[name];
    const { runtime } = await createOpenCodeServerRuntimeAssembly({
      ctx: context(cwd, runId), directory: cwd, endpoint, executionRunId: runId,
      request: { runId, cwd, profile: { pluginId, localId: 'opencode' },
        ...(checkpointId ? { kind: 'resume', checkpointId } : { kind: 'create', input: { text: 'Start working' } }) },
    });
    let conversation: string | undefined;
    const watch = runtime.watch(event => {
      if (event.kind === 'provider-session-id') conversation = event.providerSessionId;
    });
    watch.dispose();
    if (!conversation) throw new Error('OpenCode Run did not publish its resume identity');
    if (name === 'working') {
      const result = await runtime.send({
        inputIds: [checkpointId ? 'continued-input' : 'input'],
        input: { text: checkpointId ? 'Continue working' : 'Start working' },
        delivery: { kind: 'newTurn', turnId: checkpointId ? 'continued-turn' : 'turn' },
      });
      if (result.status !== 'admitted') throw new Error(`OpenCode Run work was not admitted: ${JSON.stringify(result)}`);
    }
    return conversation;
  };
  const idle = await openRun('idle');
  const working = await openRun('working');
  if (!input.checkpoints) {
    process.once('SIGTERM', () => {
      const stop = async () => {};
      void cleanupAndShutdown({
        source: 'os-signal', processEnv: process.env, resolvePositiveIntEnv: (_raw, fallback) => fallback,
        restartOnStaleVersionAndHeartbeat: null, connectedServiceRefreshLoopHandle: null,
        connectedServiceQuotasLoopHandle: null, apiMachine: null, machineConnectionStateCleanup: null,
        automationWorker: null, roleActivations: null, trackedSessionCount: 1,
        stopDirectPeerServer: stop, stopTailscaleTransferServeLifecycle: stop, stopControlServer: stop,
        stopKeepAwake: stop, daemonLockHandle: null, releaseDaemonLock: stop,
        beforeShutdown: () => new Promise(() => {}),
      });
    });
  }
  return { idle, working };
}
