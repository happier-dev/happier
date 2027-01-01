import '../../../../../../ui/sources/dev/vitestSetup';
import { createDeferred } from '@/testkit/async/deferred';
import { selectGrokAuthentication } from '@happier-dev/plugins-grok';
import { sanitizeNativeAgentSessionBoundaryError } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionBoundaryError';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { writeExecutableScript } from '@/capabilities/probes/agentModelsProbe.testkit';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { readHostedSessionScope, runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createStablePluginExecService, issueAgentNativeLaunchQualifierForHost } from '@/plugins/runtime/invocation/services/exec';
import { assertStartupFailureThroughCli } from '@/session/services/createSpawnedSession.startupFailure.testkit';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createPublicAcpSession } from './createPublicAcpSession';
import { createPublicAcpDiagnostic } from './diagnostic';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { createFirstConversationAgentFixture } from '@/daemon/testkit/firstConversationAgent.testkit';
import { runInstalledFirstConversationRuntime } from '@/daemon/testkit/firstConversationRuntime.testkit';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { projectRuntimeIssueForServer } from '@/api/session/client/transport/mutations/projectRuntimeIssueForServer';

const workFailurePath = '../../../../../../ui/sources/components/sessions/work/workFailureCause';
const homeHarnessPath = '../../../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness';
const { readWorkSessionFailure } = await import(workFailurePath);
const { createHomeGovernanceHarness } = await import(homeHarnessPath);
const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
vi.mock('@/daemon/controlServer', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlServer')>(),
  // Only listening on the OS socket is replaced; the daemon router stays real.
  startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
  boundary.control = input;
  return { port: 43129, stop: async () => {} };
} }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); resetActiveAccountSettingsSnapshotForTests(); boundary.control = null; });

it('retains a non-ACP executable transport refusal in the public startup diagnostic consumed by host publication', async () => {
  // Portable equivalent of Account A's /bin/echo exact-argument fixture: stdout
  // contains ordinary text and the process exits before an ACP handshake.
  const nativeSource = `process.stdout.write(' two words   padded  \\n');`;
  await withTempDir('acp-native-transport-refusal-', async directory => {
    const script = writeAcpTestAgentScript({ dir: directory, fileName: 'echo.mjs', source: nativeSource });
    const lifetime = new AbortController();
    const publications = createNativeAgentSessionPublications({ agentId: 'acp-start-canary', session: null,
      signal: lifetime.signal, isCurrent: () => !lifetime.signal.aborted, supportsInFlightSteer: false });
    try {
      const refusal: unknown = await createPublicAcpSession({ kind: 'create',
        sessionId: 'c1234567890123456789012345', cwd: directory }, {
        transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'native-cli' }, args: [] },
      }, {
        pluginId: 'acme.start-canary', agentId: 'acp-start-canary', signal: lifetime.signal,
        isCurrent: () => !lifetime.signal.aborted,
        // The installed executable lookup is the OS boundary; ACP and failure
        // classification run their production implementations.
        systemTools: { resolve: async () => ({ toolId: 'native-cli', launch: { kind: 'binary',
          executablePath: process.execPath, args: [script], env: {} } }) },
        interactions: { async request() { throw new Error('Unexpected ACP interaction'); } },
        media: { async registerSourceRoot() { throw new Error('Unexpected ACP media'); } },
        models: publications.services.models, modes: publications.services.modes,
      }).then(async session => { await session.dispose(); throw new Error('Non-ACP command unexpectedly opened'); }, error => error);
      expect(refusal).toMatchObject({ code: 'agent_startup_transport_failed' });
      expect(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: refusal })).toMatchObject({
        code: 'agent_startup_transport_failed', source: 'agent_session_error', status: 'failed',
        failureCause: { phase: 'client_start' },
      });
    } finally { lifetime.abort(); publications.dispose(); }
  });
});

it.skipIf(process.platform === 'win32')('carries the held native child signal when retained ACP Session open loses its process', async () => {
  await withTempDir('acp-native-retained-open-exit-', async directory => {
    const requestLog = join(directory, 'methods.log');
    const script = writeAcpTestAgentScript({ dir: directory, fileName: 'retained-exit.mjs', source: `
      import { createInterface } from 'node:readline';
      import { appendFileSync } from 'node:fs';
      for await (const line of createInterface({ input: process.stdin })) {
        const request = JSON.parse(line);
        if (request.id === undefined) continue;
        appendFileSync(${JSON.stringify(requestLog)}, request.method + '\\n');
        if (request.method === 'session/load') {
          process.kill(process.pid, 'SIGKILL');
          continue;
        }
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id,
          result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } }) + '\\n');
      }
    ` });
    const lifetime = new AbortController();
    const publications = createNativeAgentSessionPublications({ agentId: 'acp-start-canary', session: null,
      signal: lifetime.signal, isCurrent: () => !lifetime.signal.aborted, supportsInFlightSteer: false });
    const sessionId = 'c1234567890123456789012345';
    const exec = createStablePluginExecService({
      signal: lifetime.signal, isOccurrenceCurrent: () => !lifetime.signal.aborted,
      prepareAgentNativeLaunch: async () => undefined,
      resolveExecutable: async () => { throw new Error('Already resolved the native executable'); },
      resolvePath: async () => directory,
    });
    try {
      const refusal: unknown = await runAddedHostedSession({ environment: { ...process.env }, workingDirectory: directory, end() {} }, async () => {
        readHostedSessionScope()!.sessionId = sessionId;
        const session = await createPublicAcpSession({ kind: 'resume',
          sessionId, providerSessionId: 'native-retained', cwd: directory }, {
          transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'native-cli' }, args: [] },
        }, {
          pluginId: 'acme.start-canary', agentId: 'acp-start-canary', signal: lifetime.signal,
          isCurrent: () => !lifetime.signal.aborted, exec,
          nativeLaunch: issueAgentNativeLaunchQualifierForHost(exec, undefined, undefined, undefined, 'primary'),
          resolveHostLaunch: () => ({ command: process.execPath, args: [script], env: {}, unsetEnv: [], timeouts: {}, release() {} }),
          systemTools: { resolve: async () => { throw new Error('Already resolved the native executable'); } },
          interactions: { async request() { throw new Error('Unexpected ACP interaction'); } },
          media: { async registerSourceRoot() { throw new Error('Unexpected ACP media'); } },
          models: publications.services.models, modes: publications.services.modes,
        });
        await session.dispose();
        throw new Error('Killed ACP process unexpectedly opened');
      }).catch(error => error);
      expect((await readFile(requestLog, 'utf8')).trim().split('\n')).toEqual(['initialize', 'session/load']);
      const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error',
        error: sanitizeNativeAgentSessionBoundaryError(refusal, true) });
      expect(issue).toMatchObject({ code: 'agent_startup_transport_failed', source: 'agent_session_error', status: 'failed',
        failureCause: { phase: 'client_start', providerErrorCode: 'SIGKILL' } });
      expect(projectRuntimeIssueForServer(issue)).toMatchObject({
        failureCause: { phase: 'client_start', providerErrorCode: 'SIGKILL' },
      });
    } finally { lifetime.abort(); publications.dispose(); }
  });
});

it('groups installed ACP startup and turn authentication refusals in Work', async () => {
  await withTempDir('acp-native-start-refusal-', async directory => {
    const nativeSource = `
      import { createInterface } from 'node:readline';
      import { writeFileSync } from 'node:fs';
      const methods = [];
      for await (const line of createInterface({ input: process.stdin })) {
        const request = JSON.parse(line);
        if (request.id === undefined) continue;
        methods.push(request.method);
        writeFileSync(process.env.STARTCANARY_ACP_CAPTURE ?? ${JSON.stringify(join(directory, 'host-refused.json'))}, JSON.stringify(methods));
        const error = request.method === 'session/new' && process.env.STARTCANARY_ACP_REFUSE !== '0'
          ? { code: -32000, message: 'Authentication required' }
          : request.method === 'session/prompt'
            ? request.params.sessionId === 'native-start-positive'
              ? { code: -32000, message: 'Authentication required' }
              : { code: -32603, message: 'Internal error' }
            : null;
        const result = request.method === 'initialize' ? { protocolVersion: 1, agentCapabilities: {} }
          : request.method === 'session/new' ? { sessionId: process.env.STARTCANARY_ACP_SESSION ?? 'native-start-positive' } : {};
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...(error ? { error } : { result }) }) + '\\n');
      }
    `;
    const script = writeAcpTestAgentScript({ dir: directory, fileName: 'native.mjs', source: nativeSource });
    // An authored Agent declares its executable entrypoint. A raw Node binary
    // is a runtime, so the real system-tool resolver correctly refuses it.
    const nativeCli = join(directory, process.platform === 'win32' ? 'native-agent.cmd' : 'native-agent');
    await writeExecutableScript(nativeCli, process.platform === 'win32'
      ? '@echo off\r\n"' + process.execPath + '" %*\r\n'
      : '#!/bin/sh\nexec \'' + process.execPath.replaceAll("'", "'\\''") + '\' "$@"\n');
    const lifetime = new AbortController();
    const publications = createNativeAgentSessionPublications({ agentId: 'acp-start-canary', session: null,
      signal: lifetime.signal, isCurrent: () => !lifetime.signal.aborted, supportsInFlightSteer: false });
    const open = async (refuse: boolean, nativeSession = 'native-start-positive') => await createPublicAcpSession({ kind: 'create',
      sessionId: 'c1234567890123456789012345', cwd: directory }, {
      transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'native-cli' }, args: [] },
    }, {
      pluginId: 'acme.start-canary', agentId: 'acp-start-canary', signal: lifetime.signal,
      isCurrent: () => !lifetime.signal.aborted,
      systemTools: { resolve: async () => ({ toolId: 'native-cli', launch: { kind: 'binary',
        executablePath: process.execPath, args: [script], env: {
          STARTCANARY_ACP_CAPTURE: join(directory, refuse ? 'refused.json' : 'positive.json'), STARTCANARY_ACP_REFUSE: refuse ? '1' : '0',
          STARTCANARY_ACP_SESSION: nativeSession,
        } } }) },
      interactions: { async request() { throw new Error('Unexpected ACP interaction'); } },
      media: { async registerSourceRoot() { throw new Error('Unexpected ACP media'); } },
      models: publications.services.models, modes: publications.services.modes,
    });
    try {
      // The same real owner/OS protocol must accept an ordinary Session first.
      const positive = await open(false);
      await positive.dispose();
      expect(JSON.parse(await readFile(join(directory, 'positive.json'), 'utf8'))).toEqual(['initialize', 'session/new']);
      const refusal: unknown = await open(true).then(async session => {
        await session.dispose();
        throw new Error('Native authentication refusal unexpectedly opened a Session');
      }, error => error);
      expect(refusal).toMatchObject({ code: -32000, diagnostic: { details: { requestErrorCode: -32000,
        v: 1, source: 'auth_error', failureCause: { phase: 'authentication', providerErrorCode: -32000 },
      } } });
      expect(JSON.parse(await readFile(join(directory, 'refused.json'), 'utf8'))).toEqual(['initialize', 'session/new']);
      const home = 'srv_native_start_refusal';
      const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true,
        createFirstConversationAgentFixture('UNADMITTED_NATIVE_INPUT', {
          nativeReply: { executableNames: [nativeCli], args: [] }, nativeAcp: { source: nativeSource },
        }), undefined, {
          externalActionAccountId: 'requester', homeServerIdentityId: home, ordinaryAccountSession: true,
          resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: home, machineId: 'machine' }),
          agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
        });
      const control = boundary.control;
      if (!control) throw new Error('Installed daemon control boundary was not started');
      const agent = h.plugin.registry.contributes.agentDefinitionsById.get(h.retainedAgent.agentId);
      if (!agent?.identity) throw new Error('Missing installed ACP Agent identity');
      const agentId = agent.id;
      async function runPrompt(nativeSession: string) {
        const session = await open(false, nativeSession);
        const failure = createDeferred<ReturnType<typeof createPublicAcpDiagnostic>>();
        const watch = session.watch(event => { if (event.kind === 'turn-failed' && event.diagnostic) failure.resolve(event.diagnostic); });
        try {
          await session.send({ inputIds: ['input'], input: { text: 'Hello' }, delivery: { kind: 'newTurn', turnId: 'turn' } });
          return projectRuntimeIssueForServer(classifyPrimarySessionRuntimeIssue({
            cause: 'session_error', error: await failure.promise, provider: agentId,
          }));
        } finally { watch.dispose(); await session.dispose(); }
      }
      const turnIssue = await runPrompt('native-start-positive');
      const otherIssue = await runPrompt('native-internal-error');
      expect(turnIssue).toMatchObject({ agentId, code: 'acp_turn_failed', source: 'auth_error',
        failureCause: { failureReason: 'authentication_required' } });
      const homes = createHomeGovernanceHarness();
      const serverId = await homes.addHome({ name: 'Work Home', serverUrl: 'https://work-failure.test',
        accountId: 'requester', serverIdentityId: home });
      const where = { machineId: 'machine', serverId };
      await assertStartupFailureThroughCli({ preparationCode: 'provider_endpoint_auth_required', settlementKind: 'returned',
        agent: { id: agent.id, identity: agent.identity },
        expectedDiagnostic: '-32000: Authentication required',
        sessionId: h.sessionId,
        // The public ACP diagnostic owns this phase; strict startup attestation preserves it.
        expectedFailureCause: { phase: 'authentication', failureReason: 'authentication_required', providerErrorCode: -32000 },
        publishFailure: async persist => {
          const runtime = await runInstalledFirstConversationRuntime({ fixture: h, homeServerIdentityId: home, control,
            persistTurnMutation: persist });
          await Promise.race([runtime.failed.promise, runtime.outcome]);
          await runtime.stop();
          await runtime.outcome.catch(() => undefined);
          expect(runtime.assistant).toEqual([]);
          expect(runtime.turns).toContainEqual(expect.objectContaining({ action: 'fail',
            issue: expect.objectContaining({ code: 'provider_endpoint_auth_required', source: 'auth_error',
              sanitizedPreview: 'Sign in to Conversation fixture or choose an account for Conversation fixture.',
              failureCause: expect.objectContaining({ failureReason: 'authentication_required', providerErrorCode: -32000 }) }) }));
          const startupIssue = runtime.turns.find(turn => turn.action === 'fail')?.issue;
          if (!startupIssue) throw new Error('Missing installed startup refusal');
          const start = readWorkSessionFailure(startupIssue, startupIssue, where);
          const turn = readWorkSessionFailure(turnIssue, turnIssue, where);
          const otherMachine = readWorkSessionFailure(turnIssue, turnIssue, { ...where, machineId: 'other-machine' });
          const other = readWorkSessionFailure(otherIssue, otherIssue, where);
          expect(start?.repair).toMatchObject({ kind: 'sign_in' });
          expect(turn).toMatchObject({ key: start?.key, repair: start?.repair, waits: true });
          expect(otherMachine?.key).not.toBe(start?.key);
          expect(otherMachine?.repair).toMatchObject({ kind: 'sign_in' });
          const withoutRoute = readWorkSessionFailure(turnIssue, turnIssue, { machineId: where.machineId });
          expect(withoutRoute?.key).not.toBe(start?.key);
          expect(withoutRoute?.repair).toBeUndefined();
          expect(other?.key).not.toBe(start?.key);
          expect(other?.repair).toBeUndefined();
          // A definite native rejection settles without repeating session/new
          // or admitting the initial prompt.
          expect(JSON.parse(await readFile(join(directory, 'host-refused.json'), 'utf8'))).toEqual(['initialize', 'session/new']);
        } });
    } finally {
      lifetime.abort(); publications.dispose();
    }
  });
});

it.each(['authentication', 'thread_open', 'turn'] as const)('retains the shared classifier cause through ACP diagnostics (%s)', phase => {
  const failureCause = { phase, failureReason: 'authentication_required' as const, providerErrorCode: -32000,
    providerErrorMessage: 'Authentication required token=synthetic-private-token' };
  const error = Object.assign(new Error('Authentication required'), { code: -32000, details: { failureCause } });
  const issue = classifyPrimarySessionRuntimeIssue({ cause: 'status_error', fallbackSource: 'agent_session_error', error });
  const diagnostic = createPublicAcpDiagnostic('acp_turn_failed', error.message, error);
  expect(diagnostic.details).toMatchObject({ v: 1, source: issue.source, failureCause: issue.failureCause });
  expect(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: diagnostic }).failureCause).toEqual(issue.failureCause);
  expect(JSON.stringify(diagnostic)).not.toContain('synthetic-private-token');
  const published = projectRuntimeIssueForServer(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: diagnostic }));
  expect(published.failureCause).toMatchObject({ phase, failureReason: 'authentication_required', providerErrorCode: -32000 });
  expect(JSON.stringify(published)).not.toContain('synthetic-private-token');
});


it('retains Grok selected-method refusal through ACP startup and host publication', async () => {
  await withTempDir('grok-selected-auth-unavailable-', async directory => {
    const script = writeAcpTestAgentScript({ dir: directory, fileName: 'grok.mjs', source: `
      import { createInterface } from 'node:readline';
      for await (const line of createInterface({ input: process.stdin })) {
        const r = JSON.parse(line); if (r.id === undefined) continue;
        const result = r.method === 'initialize' ? { protocolVersion: 1, agentCapabilities: {},
          authMethods: [{ id: 'grok.com', name: 'Grok account' }] } : { sessionId: 'native-grok' };
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: r.id, result }) + '\\n');
      }
    ` });
    const lifetime = new AbortController();
    const publications = createNativeAgentSessionPublications({ agentId: 'grok', session: null,
      signal: lifetime.signal, isCurrent: () => !lifetime.signal.aborted, supportsInFlightSteer: false });
    try {
      const error: unknown = await createPublicAcpSession({ kind: 'create', sessionId: 'session', cwd: directory }, {
        transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'grok-cli' } },
        definition: { mcp: { policy: 'pass_through' }, auth: { selectMethod: context => selectGrokAuthentication(context,
          { GROK_CONNECTED_ACCOUNT_MODE: 'api-key' }) } },
      }, { pluginId: 'happier.agent.grok', agentId: 'grok', signal: lifetime.signal, isCurrent: () => !lifetime.signal.aborted,
        systemTools: { resolve: async () => ({ toolId: 'grok-cli', launch: { kind: 'binary', executablePath: process.execPath, args: [script] } }) },
        interactions: { async request() { throw new Error('Unexpected interaction'); } },
        media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
        models: publications.services.models, modes: publications.services.modes,
      }).then(async session => { await session.dispose(); throw new Error('Unavailable selected auth unexpectedly opened'); }, error => error);
      expect(error).toMatchObject({ code: 'grok_auth_method_unavailable' });
      const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start',
        error: sanitizeNativeAgentSessionBoundaryError(error, true) });
      expect(issue.failureCause).toMatchObject({ phase: 'authentication', failureReason: 'unknown',
        providerErrorCode: 'grok_auth_method_unavailable' });
      expect(JSON.stringify(issue)).not.toContain('unclassified_provider_error');
    } finally { lifetime.abort(); publications.dispose(); }
  });
});
