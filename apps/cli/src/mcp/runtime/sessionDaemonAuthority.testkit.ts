import { createServer } from 'node:http';
import { join } from 'node:path';
import { vi } from 'vitest';
import type { ActionExecuteResult } from '@happier-dev/protocol';
import type { RequesterAgentStartPolicyV1 } from '@/daemon/sessionEncryption/requesterAgentStartPolicy';
import type { TrackedSession } from '@/daemon/types';
import type { createDaemonControlApp } from '@/daemon/controlServer';
import { configuration } from '@/configuration';
import * as processIdentity from '@/daemon/processIdentity';
import { hashProcessCommand } from '@/daemon/sessionRegistry';
import { resolveSessionRunnerEntrypointIdentityFromProcessCommand } from '@/daemon/sessionRunnerRuntime/resolveRunnerEntrypointIdentity';
import { hashPrivateBearer } from '@/daemon/privateBearerFile';
import { createAgentSessionRunnerFactoryBinding } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import {
  createAgentRuntimeDaemonServiceAuthorityPath,
  publishAgentRuntimeDaemonServiceAuthority,
  removeAgentRuntimeDaemonServiceAuthorityIfOwned,
} from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import {
  AGENT_RUNTIME_DAEMON_SERVICES_PATH,
  AgentRuntimeDaemonServiceRequestV1Schema,
  AgentRuntimeDaemonServiceResponseV1Schema,
  type AgentRuntimeDaemonServiceRequestV1,
  type AgentRuntimeDaemonServiceResponseV1,
} from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { dispatchPluginHookEvent } from '@/plugins/runtime/hooks/execution/dispatchPluginHookEvent';

type ActionOperation = Extract<AgentRuntimeDaemonServiceRequestV1['operation'], { kind: 'action.execute' }>;

/** What the control route adds for a Send that waits for its reply. */
type ReplySubject = Pick<Parameters<NonNullable<Parameters<typeof createDaemonControlApp>[0]['agentRuntimeDaemonServices']>['dispatch']>[1],
  'sessionReplyStopSignal' | 'leaveReplyToSource'>;

/** Real capability files, admission parsers and TCP; only OS identity/remote daemon effects are fixtures. */
export async function createSessionDaemonAuthorityFixture(input: Readonly<{
  sessionId: string;
  retainedAgent?: ReturnType<typeof createAgentSessionRunnerFactoryBinding>;
  /** Source runners must retain the same publication as their Agent binding. */
  runnerRuntimeRoot?: string;
  /** The signal ends when the calling Agent gives the Action up, as on the daemon's own route. */
  execute(operation: ActionOperation, signal: AbortSignal, subject?: ReplySubject): Promise<ActionExecuteResult>;
  /** A typed refusal from the remote daemon service before Action execution. */
  actionServiceFailure?: Extract<AgentRuntimeDaemonServiceResponseV1, { ok: false }>;
  /** Explicit policy at the remote daemon boundary; absent never means defaults. */
  agentStartPolicy?: RequesterAgentStartPolicyV1;
  /** Use the real admitted registry for runner lifecycle observers at the remote daemon boundary. */
  lifecycleHookRegistry?: Parameters<typeof dispatchPluginHookEvent>[0]['runtimeRegistry'];
  dispatchService?: (request: AgentRuntimeDaemonServiceRequestV1, signal: AbortSignal) => Promise<unknown>;
  /** The daemon's own control route: an Action also needs its turn admitted there. Whose Session it is. */
  controlRoute?: Readonly<{ ownAccountId: string }>;
}>) {
  const command = input.runnerRuntimeRoot
    ? `node ${JSON.stringify(join(input.runnerRuntimeRoot, 'dist/index.mjs'))}`
    : 'node /runtime/.runner-snapshots/mcp-authority/dist/index.mjs';
  const entrypoint = resolveSessionRunnerEntrypointIdentityFromProcessCommand(command);
  if (entrypoint.status !== 'known') throw new Error('Missing fixture runner entrypoint identity');
  const runner = { pid: process.pid, processStartTimeMs: 23_346,
    processCommandHash: hashProcessCommand(command), snapshotIdentity: entrypoint.comparableId };
  const identity = vi.spyOn(processIdentity, 'readProcessIdentityByPid').mockResolvedValue({
    pid: runner.pid, processStartTimeMs: runner.processStartTimeMs, command,
  });
  const capability = 'A'.repeat(43);
  const errors: unknown[] = [];
  let actionRequestCount = 0;
  const readAgentStartPolicy = () => {
    const policy = input.agentStartPolicy;
    return policy ? { ok: true as const, result: { kind: 'agent_start.policy' as const, policy: {
      workDepthLimit: policy.workDepthLimit, sessionAgentStartAllowListsV1: policy.sessionAgentStartAllowListsV1,
      sessionAgentSpawnPolicyV1: policy.sessionAgentSpawnPolicyV1,
    } } } : { ok: false as const, error: { code: 'requester_agent_start_policy_unavailable', message: 'Fixture policy unavailable' } };
  };
  const controlRoute = input.controlRoute && await openControlRoute({ ...input.controlRoute, readAgentStartPolicy, execute: async (operation, signal, subject) => {
    actionRequestCount += 1;
    return await input.execute(operation, signal, subject);
  } });
  const server = createServer(async (request, response) => {
    try {
      // Match the control router: local-service discovery may inspect unrelated
      // endpoints on this listener; only the daemon Action POST is registered.
      if (request.method !== 'POST' || request.url !== AGENT_RUNTIME_DAEMON_SERVICES_PATH) {
        response.writeHead(404).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const parsed = AgentRuntimeDaemonServiceRequestV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      if (parsed.context.sessionId !== input.sessionId || parsed.context.token !== capability) throw new Error('Invalid daemon Action authority');
      const caller = new AbortController();
      response.once('close', () => { if (!response.writableEnded) caller.abort(); });
      if (parsed.operation.kind !== 'action.execute') {
        const lifecycleHook = parsed.operation.kind === 'turn_contributions.resolve'
          && parsed.operation.request.kind === 'lifecycleHook' ? parsed.operation.request : null;
        if (!input.dispatchService && parsed.operation.kind !== 'agent_start.policy.read'
          && !(lifecycleHook && input.lifecycleHookRegistry)) {
          throw new Error(`Unexpected daemon service: ${parsed.operation.kind}`);
        }
        const result = AgentRuntimeDaemonServiceResponseV1Schema.parse(input.dispatchService
          ? await input.dispatchService(parsed, caller.signal)
          : lifecycleHook && input.lifecycleHookRegistry
            ? { ok: true, result: { kind: 'turn_contributions', status: 'resolved', contributions: {
              kind: 'lifecycleHook', result: await dispatchPluginHookEvent({ runtimeRegistry: input.lifecycleHookRegistry,
                event: lifecycleHook.event }),
            } } }
          : readAgentStartPolicy());
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify(result));
        return;
      }
      actionRequestCount += 1;
      if (input.actionServiceFailure) {
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify(AgentRuntimeDaemonServiceResponseV1Schema.parse(input.actionServiceFailure)));
        return;
      }
      const outcome = await input.execute(parsed.operation, caller.signal);
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ ok: true, result: { kind: 'action.execution', requestId: parsed.operation.requestId, outcome } }));
    } catch (error) {
      errors.push(error);
      response.writeHead(500).end();
    }
  });
  if (!controlRoute) await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = (controlRoute?.app.server ?? server).address();
  if (!address || typeof address === 'string') throw new Error('Missing daemon endpoint');
  const path = await createAgentRuntimeDaemonServiceAuthorityPath(configuration);
  const authority = { happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
    path, sessionId: input.sessionId, runner, retainedAgent: input.retainedAgent ?? createAgentSessionRunnerFactoryBinding({
      v: 1, pluginId: 'acme.plugin', pluginVersion: '1.2.3', agentId: 'acme-agent', localAgentId: 'acme-agent',
      sourceCustody: { kind: 'managed', immutableGenerationId: `sha256:${'1'.repeat(64)}`, installSource: 'localPath' },
      locator: { module: './runtime.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
      normalizedModulePath: '/immutable/acme/runtime.mjs', loadMode: 'immutable-js',
    }) };
  const previousAuthorityPath = process.env.HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE;
  await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: address.port, capability });
  process.env.HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE = path;
  const trackedSession: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(runner.pid), startedBy: 'daemon', pid: runner.pid, happySessionId: input.sessionId,
      runnerProcessIdentity: { pid: runner.pid, processStartTimeMs: runner.processStartTimeMs,
        processCommandHash: runner.processCommandHash },
      agentRuntimeDaemonServiceAuthorityFilePath: path,
      agentRuntimeDaemonServiceCapabilityHash: hashPrivateBearer(capability),
      runnerAgentSourceCustodyV1: authority.retainedAgent.sourceCustody,
      runnerAgentInvocationContext: { cwd: '/fixture', environment: {}, providerBindingActive: false },
    };
  controlRoute?.children.push(trackedSession);
  return {
    runner,
    authority,
    get actionRequestCount() { return actionRequestCount; },
    /** The same daemon-owned record consumed by approval Session-currentness. */
    trackedSession,
    async close() {
      if (previousAuthorityPath === undefined) delete process.env.HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE;
      else process.env.HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE = previousAuthorityPath;
      try {
        await removeAgentRuntimeDaemonServiceAuthorityIfOwned({ ...authority, capabilityDigest: hashPrivateBearer(capability) });
      } finally {
        identity.mockRestore();
        if (controlRoute) await controlRoute.app.close();
        else await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      }
      if (errors.length > 0) throw new AggregateError(errors, 'Daemon Action boundary failed', { cause: errors[0] });
    },
  };
}

/** Only the marker file and the Action's effect are fixtures; the route decides itself whether the turn was admitted. */
async function openControlRoute({ ownAccountId, readAgentStartPolicy, execute }: Readonly<{
  ownAccountId: string;
  readAgentStartPolicy(): AgentRuntimeDaemonServiceResponseV1;
  execute(operation: ActionOperation, signal: AbortSignal, subject: ReplySubject): Promise<ActionExecuteResult>;
}>) {
  const [{ createDaemonControlApp }, { authorizeRunnerAgentTurnAdmission }] = await Promise.all([
    import('@/daemon/controlServer'), import('@/daemon/agentRuntime/runnerAgentTurnAdmission')]);
  const children: TrackedSession[] = [];
  const app = createDaemonControlApp({ getChildren: () => children, machineId: 'fixture', stopSession: async () => ({ status: 'not_found' as const }),
    spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
    requestShutdown() {}, onHappySessionWebhook() {}, controlToken: 'control-token',
    agentRuntimeDaemonServices: { dispatch: async ({ context, operation }, subject) => {
      if (operation.kind === 'action.execute') {
        if (!subject.signal) throw new Error('Expected the daemon request signal');
        return { ok: true, result: { kind: 'action.execution', requestId: operation.requestId, outcome: await execute(operation, subject.signal, subject) } };
      }
      if (operation.kind === 'agent_start.policy.read') return readAgentStartPolicy();
      if (operation.kind !== 'turn.admission.authorize') throw new Error(`Unexpected daemon service: ${operation.kind}`);
      const { kind: _kind, requestId: _requestId, ...admission } = operation;
      return await authorizeRunnerAgentTurnAdmission({ retainedAgent: subject.retainedAgent, ...admission,
        session: { sessionId: context.sessionId, accountId: ownAccountId, readHomeId: async () => null } });
    } },
    recordAgentRuntimeDaemonServiceAdmission: async () => true, clearAgentRuntimeDaemonServiceAdmission: async () => true });
  await app.listen({ port: 0, host: '127.0.0.1' });
  return { app, children };
}
