import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { probeAgentSignInStatus as readAgentSignInStatus } from './agentSignIn';
import { createTempDirSync, removeTempDirSync } from '@/testkit/fs/tempDir';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { registerMachineAgentSignInRpcHandlers } from '@/api/machine/rpcHandlers.agentSignIn';
import type { RpcHandler, RpcHandlerContext } from '@/api/rpc/types';
import { AgentSignInPrepareResponseSchema, AgentSignInStatusResponseSchema } from '@happier-dev/protocol/daemon/agentSignIn';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveCliConnectedDefaultSelection } from '@/session/services/agentConnectedDefaultRoutes';
import { createActionExecutor } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';

describe('on-demand native sign-in status', () => {
  const directories: string[] = [];
  // Every admitted Machine request carries its admission check, and the daemon knows its own Home.
  const requestIngress = { callerAuthority: 'present_user', verifyMachineAdmissionCurrent: async () => true } as const;
  const resolveHostHomeServerIdentityId = async () => 'home';
  const probeAgentSignInStatus = async (agentId: string, context?: RpcHandlerContext) => {
    const handlers = new Map<string, RpcHandler>();
    registerMachineAgentSignInRpcHandlers({ rpcHandlerManager: {
      registerHandler: (method, handler) => { handlers.set(method, handler); },
    }, deps: { resolveHostHomeServerIdentityId } });
    const handler = handlers.get('daemon.agents.signIn.status');
    expect(handler, 'the native on-demand status operation must be registered').toBeTypeOf('function');
    return AgentSignInStatusResponseSchema.parse(await handler!({ agentId }, context));
  };
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of directories.splice(0)) removeTempDirSync(dir);
  });
  it('reads the native probe each time, including signed-out and unparseable results', async () => {
    const dir = createTempDirSync('agent-sign-in-'); directories.push(dir);
    for (const name of ['HOME', 'USERPROFILE', 'HAPPIER_HOME_DIR']) vi.stubEnv(name, dir);
    vi.stubEnv('CURSOR_API_KEY', undefined);
    const fileName = process.platform === 'win32' ? 'cursor-agent.cmd' : 'cursor-agent';
    const write = (output: string) => writeExecutableShimSync({ dir, fileName,
      contents: process.platform === 'win32' ? `@echo off\r\necho ${output}\r\n` : `#!/bin/sh\nprintf '%s\\n' '${output}'\n`,
    });
    vi.stubEnv('HAPPIER_CURSOR_PATH', join(dir, fileName));
    // The manifest's system-tool probe also resolves by executable name.
    vi.stubEnv('PATH', `${dir}${delimiter}${process.env.PATH ?? ''}`);
    write('{"user":{"email":"fixture@example.invalid"}}');
    // The native JSON interpretation belongs to Cursor's admitted cliAuth
    // contribution. The cold declaration projection is not executable authority.
    const runtime = await createAdmittedPluginRuntimeFixture({
      controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.cursor'] },
    });
    try {
      expect(await probeAgentSignInStatus('cursor')).toMatchObject({ status: 'signedIn', accountLabel: 'fixture@example.invalid', credentialSource: 'machineLogin' });
      const admission = { actorAccountId: 'guest', custodianAccountId: 'owner', machineId: 'machine',
        installationId: 'installation', role: 'use', encryptionMode: 'plain' } as const;
      const guestContext = { ...requestIngress, signal: new AbortController().signal, machineAdmission: admission };
      const guest = await probeAgentSignInStatus('cursor', guestContext);
      expect(guest).toMatchObject({ status: 'signedIn', signInScope: 'machineOwner', credentialSource: 'machineLogin' });
      expect(guest).not.toHaveProperty('accountLabel');
      // Start at the real Action dispatcher, retaining its admitted root across
      // the local Machine transport and native probe rather than supplying a reply.
      const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger: () => {} });
      registerMachineAgentSignInRpcHandlers({ rpcHandlerManager: rpc, deps: { resolveHostHomeServerIdentityId } });
      const actionId = 'machines.agents.signIn.status';
      const target = { kind: 'machine' as const, machineId: 'machine' };
      const executor = createActionExecutor(createCliActionDeps({ token: '', sessionId: '', mode: 'plain', ctx: null,
        serverId: 'home', serverHttpBaseUrl: 'http://home.test', serverIdentityId: 'home',
        externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: new Uint8Array(64),
        machineActionDirectTargetTransport: { machineId: 'machine', invoke: (method, input, options) => rpc.invokeLocal(method, input, options) },
      }));
      for (const [actorAccountId, role] of [['guest', 'use'], ['owner', 'manage'], ['manager', 'manage']] as const) {
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-admitted-root', binding: {
          accountId: actorAccountId, custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
          accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId, requestId: 'status-read',
          machineId: 'machine', installationId: 'installation', target, requestEnvelopeDigest: 'a'.repeat(43),
        } });
        const context = { surface: 'cli', authority: 'present_user',
          verifyMachineAdmissionCurrent: requestIngress.verifyMachineAdmissionCurrent, serverId: 'home', actionRequestId: 'status-read',
          machineAdmission: { ...admission, actorAccountId, role }, externalActionExecutionAuthorization: authorization,
          externalActionTarget: target } satisfies RpcActionExecutorContext;
        const result = await executor.execute(actionId, { machineId: 'machine', agentId: 'cursor' }, context);
        expect(result).toMatchObject({ ok: true, result: { status: 'signedIn' } });
        if (!result.ok) throw new Error('Status Action failed');
        if (role === 'use') {
          expect(result.result).not.toHaveProperty('accountLabel');
          expect(result.result).toMatchObject({ signInScope: 'machineOwner' });
        } else {
          expect(result.result).toMatchObject({ accountLabel: 'fixture@example.invalid', signInScope: 'machineOwner' });
        }
      }
      for (const actorAccountId of ['owner', 'manager']) {
        const full = await probeAgentSignInStatus('cursor', { ...guestContext,
          machineAdmission: { ...admission, actorAccountId, role: 'manage' },
        });
        expect(full).toMatchObject({ status: 'signedIn', accountLabel: 'fixture@example.invalid', signInScope: 'machineOwner' });
      }
      write('{}');
      expect(await probeAgentSignInStatus('cursor')).toMatchObject({ status: 'signedOut', credentialSource: 'none' });
      expect(await probeAgentSignInStatus('cursor', guestContext)).toMatchObject({ status: 'signedOut', signInScope: 'machineOwner' });
      write('not-json');
      const installedUnknown = await probeAgentSignInStatus('cursor');
      expect(installedUnknown).toMatchObject({ status: 'unknown', credentialSource: null });
      expect(installedUnknown).toMatchObject({ installed: true });
      vi.stubEnv('HAPPIER_CURSOR_PATH', join(dir, 'missing-cursor'));
      expect(await probeAgentSignInStatus('cursor')).toMatchObject({ status: 'unknown', installed: false });
      expect(await probeAgentSignInStatus('cursor', guestContext)).toMatchObject({ status: 'unknown', signInScope: 'machineOwner' });
    } finally {
      await runtime.dispose();
    }
  });
  it.skipIf(process.platform !== 'linux')('reports the existing shared-user CLI installation without reading credentials as the daemon', async () => {
    const home = createTempDirSync('agent-sign-in-shared-'); directories.push(home);
    const bin = join(home, 'bin');
    mkdirSync(bin);
    mkdirSync(join(home, '.copilot'));
    writeFileSync(join(home, '.copilot', 'config.json'), '{"loggedInUsers":[{"login":"daemon-fixture"}]}');
    writeExecutableShimSync({ dir: bin, fileName: 'copilot', contents: '#!/bin/sh\nexit 0\n' });
    const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.copilot'] } });
    try {
      await expect(readAgentSignInStatus('copilot', {
        agentIsolation: { read: () => ({ enabled: true,
          status: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' }, workspaceRoots: [] }) },
        cwd: home, processEnv: { HOME: home, PATH: bin }, signal: new AbortController().signal,
      })).resolves.toMatchObject({ installed: true, status: 'unknown', credentialSource: null });
    } finally { await runtime.dispose(); }
  });
  it('retains a selected connected source for Use without claiming native login or exposing Account identity', async () => {
    const consumer = { pluginId: 'acme.cli', localId: 'helper' };
    const service = { pluginId: consumer.pluginId, localId: 'account' };
    const id = `${consumer.pluginId}/${consumer.localId}`;
    const handlers = new Map<string, RpcHandler>();
    const contributions = { agentDefinitionsById: new Map(), systemTools: [{ pluginId: consumer.pluginId,
      definition: { id: consumer.localId, title: 'Helper', executableNames: ['helper'],
        connectedAccountLaunch: { purpose: 'auth', service: service.localId, environmentKey: 'HELPER_TOKEN' } } }] };
    const purposeCatalog = { status: 'ready' as const, revision: 1, record: { key: 'purposes' as const,
      value: { v: 1 as const, bindings: [{ purpose: { consumer, purpose: 'auth' },
        target: { kind: 'account' as const, account: { service, accountId: 'unavailable-private-account' } } }] } } };
    registerMachineAgentSignInRpcHandlers({ rpcHandlerManager: { registerHandler: (method, handler) => handlers.set(method, handler) },
      deps: { resolveHostHomeServerIdentityId, readSignInConnectedDefaultSelection: async agentId => resolveCliConnectedDefaultSelection({
        agentId, contributions, purposeCatalog,
      }) } });
    const result = AgentSignInStatusResponseSchema.parse(await handlers.get('daemon.agents.signIn.status')!({ agentId: id }, {
      ...requestIngress, signal: new AbortController().signal, machineAdmission: { actorAccountId: 'member', custodianAccountId: 'owner',
        machineId: 'machine', installationId: 'installation', role: 'use', encryptionMode: 'plain' },
    }));
    expect(result).toMatchObject({ status: 'unknown', credentialSource: 'connectedAccount', signInScope: 'machineOwner' });
    expect(result).not.toHaveProperty('accountLabel');
    expect(JSON.stringify(result)).not.toContain('unavailable-private-account');
  });
  it('prepares a native sign-in carrying exactly the scope its Status reports for the same admitted caller', async () => {
    const runtime = await createAdmittedPluginRuntimeFixture({
      controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.codex'] },
    });
    try {
      const admission = (role: 'use' | 'manage') => ({ ...requestIngress, signal: new AbortController().signal, machineAdmission: {
        actorAccountId: 'guest', custodianAccountId: 'owner', machineId: 'machine', installationId: 'installation',
        role, encryptionMode: 'plain' as const } });
      const isolationPolicies = [undefined, { enabled: false }, { enabled: true },
        { enabled: true, memberProvisioning: 'linuxUsersV1' }] as const;
      const observed: unknown[] = [];
      for (const policy of isolationPolicies) {
        const handlers = new Map<string, RpcHandler>();
        registerMachineAgentSignInRpcHandlers({ rpcHandlerManager: { registerHandler: (method, handler) => { handlers.set(method, handler); } },
          deps: { resolveHostHomeServerIdentityId, ...(policy ? { agentIsolation: { read: () => policy } as never } : {}) } });
        for (const context of [undefined, admission('use'), admission('manage')]) {
          const status = AgentSignInStatusResponseSchema.parse(await handlers.get('daemon.agents.signIn.status')!({ agentId: 'codex' }, context));
          const prepared = AgentSignInPrepareResponseSchema.parse(await handlers.get('daemon.agents.signIn.prepare')!(
            { agentId: 'codex', method: 'native' }, context));
          expect(prepared).toMatchObject({ method: 'native', launch: { kind: 'agent_login', agentId: 'codex' } });
          expect('method' in prepared && prepared.method === 'native' ? prepared.signInScope : 'not native').toBe(status.signInScope);
          observed.push(status.signInScope ?? null);
        }
      }
      // The guest's shared placements are reported (Machine owner's user, the shared Agent user); the owner's own call none.
      expect(observed).toEqual(expect.arrayContaining(['machineOwner', 'sharedAgent']));
      expect(observed[0]).toBeNull();
    } finally {
      await runtime.dispose();
    }
  });
  it('does not infer signed-in or signed-out when no native probe can answer', async () => {
    expect(await probeAgentSignInStatus('missing-fixture-agent')).toMatchObject({ status: 'unknown' });
  });
  it('prefers an admitted Agent\'s declared connected service and refuses unsupported native or undeclared service login', async () => {
    const handlers = new Map<string, RpcHandler>();
    registerMachineAgentSignInRpcHandlers({ rpcHandlerManager: {
      registerHandler: (method, handler) => { handlers.set(method, handler); },
    } });
    const prepare = handlers.get('daemon.agents.signIn.prepare');
    expect(prepare).toBeTypeOf('function');
    const runtime = await createAdmittedPluginRuntimeFixture({
      controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.gemini'] },
    });
    try {
      expect(await prepare!({ agentId: 'gemini' })).toMatchObject({ method: 'connected', command: {
        operation: 'beginConnect', service: { pluginId: 'happier.agent.gemini', localId: 'gemini-account' }, modeId: 'api-key',
      } });
      expect(await prepare!({ agentId: 'gemini', method: 'native' })).toMatchObject({ ok: false, errorCode: 'agent_login_unsupported' });
      expect(await prepare!({ agentId: 'gemini', method: 'connected', serviceId: 'not-declared' })).toMatchObject({ ok: false, errorCode: 'connected_service_unsupported' });
    } finally {
      await runtime.dispose();
    }
  });
});
