import '@/daemon/agentIsolation/agentIsolationTailscaleOs.testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACTION_ID_FAMILIES_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { createCliMachineActionTransport } from './machineTransport';
import type { MachineActionDirectTargetTransport } from '../createCliActionDeps';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { readMachineAdminAccessV1 } from '@happier-dev/protocol';
import type { MachineMetadataFieldPortV1 } from '@happier-dev/protocol/machines/machineMetadataFieldV1';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { registerDaemonMachineAdminAccessRpcHandlers } from '@/rpc/handlers/daemonMachineAdminAccess';
import { createMachineAdminAccessObserver } from '@/machines/adminAccess/observeMachineAdminAccess';
import { createMachineAdminAccessHost } from '@/machines/adminAccess/machineAdminAccessHost';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { registerDaemonMachineAgentIsolationRpcHandlers } from '@/rpc/handlers/daemonMachineAgentIsolation';
import { createAgentIsolationEffectsBoundary } from '@/daemon/agentIsolation/agentIsolationEffects.testkit';

afterEach(() => vi.restoreAllMocks());

describe('isolation and admin-access Machine admission', () => {
  it('previews enrollment isolation with the receiving Action admission instead of serializing its proof again', async () => {
    const actionId = 'machines.agentIsolation.preview';
    const target = { serverId: 'home-profile', machineId: 'guest', installationId: 'installation', custodianAccountId: 'owner' };
    const machineAdmission = { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'guest',
      installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const };
    const externalTarget = { kind: 'machine' as const, machineId: 'guest' };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'receiving-admission', binding: {
      accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId, requestId: 'enrollment-preview', machineId: 'guest',
      installationId: 'installation', target: externalTarget, requestEnvelopeDigest: 'a'.repeat(43),
      managedContinuation: { managedId: 'managed', creationRequestId: 'creation', expectedIntentRevision: 0,
        controller: { machineId: 'controller', installationId: 'controller-installation' }, acquireRequestEnvelopeDigest: 'a'.repeat(43) },
    } });
    const request = { serverId: 'home', machineId: 'guest', enabled: true, memberProvisioning: 'linuxUsersV1' };
    const native = createAgentIsolationEffectsBoundary({ installationId: 'installation', installedCli: '/opt/happier/current/happier',
      readRoots: () => [], readSessionsToReplace: () => 0, publishStatus: async () => {} });
    const rpc = new RpcHandlerManager({ scopePrefix: 'guest', encryptionMode: 'plain', logger: () => {},
      authorizeRequest: input => authorizeMachineRpcRequest(input, { machineId: 'guest', resolveInstallationId: () => 'installation',
        resolveCustodianAccountId: async () => 'owner', resolveHomeServerIdentityId: async () => 'home', verifyMachineAdmission: async () => true }) });
    registerDaemonMachineAgentIsolationRpcHandlers(rpc, { target: () => target, readCanonicalHomeServerIdentityId: () => 'home',
      read: () => ({ enabled: false, status: { kind: 'disabled' } }), effects: native.effects,
      captureMetadataPort: () => ({ read: async () => ({ status: 'ready', metadata: {}, metadataVersion: 0 }),
        compareAndSwap: async () => { throw new Error('Preview must not write'); } }) });
    // Socket transport is the boundary: the Action envelope digest is not the
    // digest of a newly serialized native RPC. Keep the receiver/authorizer real.
    vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async input => rpc.handleRequest({
      method: `guest:${input.method}`, params: input.request, requestId: 'rpc-enrollment-preview',
      callerAuthority: 'present_user', callerInputAuthorization: authorization, machineAdmission,
    }));
    const transport = createCliMachineActionTransport({ credentials: { token: 'fixture', encryption: null, credentialProvenance: 'stored_session' },
      serverId: 'home-profile', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.example.test',
      externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: new Uint8Array(64),
      machineActionDirectTargetTransport: { machineId: 'guest', invoke: (method, input, options) => rpc.invokeLocal(method, input, options) } });
    const context = { surface: 'cli', authority: 'present_user', serverId: 'home', actionRequestId: 'enrollment-preview',
      machineAdmission, externalActionExecutionAuthorization: authorization, externalActionTarget: externalTarget } satisfies RpcActionExecutorContext;
    expect(await transport.callMachineAction({ machineId: 'guest', serverId: 'home', method: actionId, effectActionId: actionId,
      request, context, exactMachine: true })).toMatchObject({ kind: 'ready' });
    expect(native.mutations).toEqual([]);
  });
  it.each([
    { kind: 'ordinary', comparison: 'field', storedNone: false, status: 'applied', mode: 'preauthorized' },
    { kind: 'creation', comparison: 'field', storedNone: false, status: 'applied', mode: 'preauthorized' },
    { kind: 'creation', comparison: 'field', storedNone: true, status: 'conflict', mode: 'none' },
    { kind: 'creation', comparison: 'initial', storedNone: false, status: 'applied', mode: 'preauthorized' },
    { kind: 'creation', comparison: 'initial', storedNone: true, status: 'conflict', mode: 'none' },
  ] as const)('settles a receiving administrator Action ($kind/$comparison, stored None: $storedNone)', async scenario => {
    const actionId = 'machines.setup.adminAccess.set';
    const target = { serverId: 'home', machineId: 'machine', installationId: 'installation', custodianAccountId: 'owner' };
    const machineAdmission = { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
      installationId: 'installation', role: 'manage' as const, encryptionMode: 'e2ee' as const };
    const externalTarget = { kind: 'machine' as const, machineId: 'machine' };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'receiving-admission',
      binding: { accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
        accountEncryptionMode: 'e2ee', serverIdentityId: 'home', actionId, requestId: 'enrollment-admin',
        machineId: 'machine', installationId: 'installation', target: externalTarget, requestEnvelopeDigest: 'a'.repeat(43),
        ...(scenario.kind === 'creation' ? { managedContinuation: {
          managedId: 'managed', creationRequestId: 'creation', expectedIntentRevision: 0,
          controller: { machineId: 'controller', installationId: 'controller-installation' }, acquireRequestEnvelopeDigest: 'a'.repeat(43),
        } } : {}) } });
    const request = { serverId: 'home', machineId: 'machine', expectedMetadataVersion: 0, expectedAdminAccess: { version: 1, mode: 'none' },
      adminAccess: { version: 1, mode: 'preauthorized' }, comparison: scenario.comparison };
    let metadata: Record<string, unknown> = scenario.storedNone ? { adminAccess: { version: 1, mode: 'none' } } : {};
    let metadataVersion = scenario.storedNone ? 3 : 0;
    // Opened Machine metadata is the storage boundary; mutation and operation logic remain real.
    const port: MachineMetadataFieldPortV1 = { read: async () => ({ status: 'ready', metadata, metadataVersion }),
      compareAndSwap: async input => {
        if (input.expectedMetadataVersion !== metadataVersion) return { status: 'conflict', metadata, metadataVersion };
        metadata = input.metadata; metadataVersion++;
        return { status: 'applied', metadata, metadataVersion };
      } };
    const operations = createHostActionOperationRuntime({ machineId: 'machine', resolveAccountId: async () => 'owner' });
    // Home verification is the authorization boundary. The native receiver still checks the exact Machine and Manage role.
    const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger: () => {},
      authorizeRequest: input => authorizeMachineRpcRequest(input, { machineId: 'machine',
        resolveInstallationId: () => 'installation', resolveCustodianAccountId: async () => 'owner',
        resolveHomeServerIdentityId: async () => 'home', verifyMachineAdmission: async () => true }) });
    const observer = createMachineAdminAccessObserver({ platform: 'win32', onChanged: async () => {} });
    const host = createMachineAdminAccessHost({ installationId: 'installation', installedCli: '/unused',
      readPolicy: async () => { const value = readMachineAdminAccessV1(metadata);
        if (value.status !== 'ready') throw new Error('Metadata unavailable'); return value.policy; },
      observe: async () => (await observer.inspect()).observation });
    registerDaemonMachineAdminAccessRpcHandlers(rpc, { target: () => target, observer,
      reconcile: host.reconcile, captureMetadataPort: () => port, runActionOperation: operations.runActionOperation });
    // A serialized self-RPC cannot retain the active host operation and would join itself.
    vi.spyOn(machineRpc, 'callExactMachineRpc').mockRejectedValue(new Error('Lost receiving operation through self-RPC'));
    const transport = createCliMachineActionTransport({
      credentials: { token: 'fixture', encryption: null, credentialProvenance: 'stored_session' },
      serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.example.test',
      externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: new Uint8Array(64),
      machineActionDirectTargetTransport: { machineId: 'machine', invoke: (method, input, options) => rpc.invokeLocal(method, input, options) },
    });
    const context = { surface: 'cli', authority: 'present_user', serverId: 'home', actionRequestId: 'enrollment-admin',
      machineAdmission, externalActionExecutionAuthorization: authorization, externalActionTarget: externalTarget } satisfies RpcActionExecutorContext;
    const result = await operations.runActionOperation({ actionId, input: request, context,
      execute: async context => ({ ok: true, result: await transport.callMachineAction({ machineId: 'machine',
        method: actionId, effectActionId: actionId, request, context, exactMachine: true }) }) });
    expect(result).toMatchObject({ ok: true, result: { status: scenario.status, policy: { version: 1, mode: scenario.mode } } });
    expect(readMachineAdminAccessV1(metadata)).toMatchObject({ status: 'ready', source: 'stored', policy: { mode: scenario.mode } });
    if (scenario.storedNone) expect(metadataVersion).toBe(3);
  });
  describe('signed Guard Undo way back on its own Machine', () => {
    const machineAdmission = { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
      installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const };
    const externalTarget = { kind: 'machine' as const, machineId: 'machine' };
    const authorizationFor = (actionId: string) => ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'receiving-admission',
      binding: { accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'terminal', tokenEpoch: 0 },
        accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId, requestId: 'guard-undo',
        machineId: 'machine', installationId: 'installation', target: externalTarget, requestEnvelopeDigest: 'a'.repeat(43) } });
    const run = async (rootActionId: string, effectActionId: string, method: string) => {
      const local = vi.fn<MachineActionDirectTargetTransport['invoke']>().mockResolvedValue({ ok: true });
      // Home is the boundary this host child must not re-enter: its signed root admits Undo, not the child's family.
      const home = vi.spyOn(machineRpc, 'callExactMachineRpc').mockReset().mockRejectedValue(new Error('home_signed_authorization_rejected:effect_family'));
      const transport = createCliMachineActionTransport({
        credentials: { token: 'fixture', encryption: null, credentialProvenance: 'stored_session' },
        serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.example.test',
        externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: new Uint8Array(64),
        machineActionDirectTargetTransport: { machineId: 'machine', invoke: local },
      });
      const context = { surface: 'rpc', authority: 'present_user', serverId: 'home', actionRequestId: 'guard-undo-child',
        machineAdmission, externalActionExecutionAuthorization: authorizationFor(rootActionId),
        externalActionTarget: externalTarget } satisfies RpcActionExecutorContext;
      const result = await transport.callMachineAction({ machineId: 'machine', serverId: 'home', method, effectActionId,
        request: { machineId: 'machine', terminalKey: 'idle' }, context, exactMachine: true }).catch((error: Error) => error.message);
      return { result, local, home };
    };
    it.each(['machines.terminal.open', 'machines.processes.startAgain', 'machines.storage.trash.restore'] as const)(
      'runs the %s child on this Machine with the receiving Undo admission', async effectActionId => {
        const { result, local, home } = await run('machines.guard.activity.undo', effectActionId, getActionSpec(effectActionId).bindings!.rpcMethod!);
        expect(result).toEqual({ ok: true });
        expect(home).not.toHaveBeenCalled();
        expect(local).toHaveBeenCalledOnce();
        expect(local.mock.calls[0]![2]).toMatchObject({ admissionResult: { ok: true },
          localActionContext: { externalActionExecutionAuthorization: { binding: { actionId: 'machines.guard.activity.undo' } } } });
      });
    it('keeps a child on another method, or under another root, on Home admission', async () => {
      const wrongMethod = await run('machines.guard.activity.undo', 'machines.terminal.open', 'bash');
      expect(wrongMethod.local).not.toHaveBeenCalled();
      expect(wrongMethod.home).toHaveBeenCalledOnce();
      const otherRoot = await run('machines.terminal.list', 'machines.terminal.open', getActionSpec('machines.terminal.open').bindings!.rpcMethod!);
      expect(otherRoot.local).not.toHaveBeenCalled();
      expect(otherRoot.home).toHaveBeenCalledOnce();
    });
  });
  it.each([...ACTION_ID_FAMILIES_V1.machine_agent_isolation, ...ACTION_ID_FAMILIES_V1.machine_admin_access]
    .flatMap(actionId => { const method = getActionSpec(actionId).bindings?.rpcMethod; return method ? [method] : []; }))('keeps protected native %s on authenticated Machine ingress', async method => {
      const local = vi.fn<MachineActionDirectTargetTransport['invoke']>();
      const admitted = vi.spyOn(machineRpc, 'callMachineRpc').mockResolvedValue({ status: 'unavailable', code: 'permission_denied' });
      const transport = createCliMachineActionTransport({
        credentials: { token: 'fixture', encryption: null, credentialProvenance: 'stored_session' },
        serverId: 'home-profile', serverIdentityId: 'srv_home', serverHttpBaseUrl: 'https://home.example.test',
        machineActionDirectTargetTransport: { machineId: 'machine', invoke: local },
      });
      expect(await transport.callMachineAction({ machineId: 'machine', method, request: {} }))
        .toEqual({ status: 'unavailable', code: 'permission_denied' });
      expect(local).not.toHaveBeenCalled();
      expect(admitted).toHaveBeenCalledOnce();
    });
});

describe('issued own-Machine Session root', () => {
  // Home admitted the native Session's Action for this exact installation. The
  // Session issuer carries only the transport requester context, so a serialized
  // self-RPC through Home would be refused (FIXES-LOG row 118).
  const machineAdmissionFor = (actorAccountId: string, custodianAccountId = 'owner') => ({ actorAccountId, custodianAccountId,
    machineId: 'machine', installationId: 'installation', role: actorAccountId === custodianAccountId ? 'manage' as const : 'use' as const,
    encryptionMode: 'plain' as const });
  const externalTarget = { kind: 'machine' as const, machineId: 'machine' };
  const caller = { kind: 'session' as const, sessionId: 'agent-session', starterDepth: 0, turnDepth: 1 };
  const run = async (scenario: Readonly<{ actionId: string; method: string; request: unknown; accountId?: string;
    custodianAccountId?: string; callerSessionId?: string }>) => {
    const accountId = scenario.accountId ?? 'owner';
    const custodianAccountId = scenario.custodianAccountId ?? 'owner';
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'issued-root', binding: {
      accountId, custodianAccountId, authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
      serverIdentityId: 'home', actionId: scenario.actionId, requestId: 'native-read', machineId: 'machine',
      installationId: 'installation', target: externalTarget, requestEnvelopeDigest: 'a'.repeat(43),
      admittedMachineRole: accountId === custodianAccountId ? 'manage' : 'use',
      sessionActionOrigin: { v: 1, caller, sourceTurnId: 'turn', requestId: 'native-read', callerPermissionMode: null },
      sessionActionSource: { machineId: 'machine', installationId: 'installation' } } });
    const local = vi.fn<MachineActionDirectTargetTransport['invoke']>().mockResolvedValue({ ok: true });
    // Home is the boundary a transport-only issued root cannot cross for these phases.
    const home = vi.spyOn(machineRpc, 'callExactMachineRpc').mockRejectedValue(new Error('RPC_FORBIDDEN'));
    const homeAny = vi.spyOn(machineRpc, 'callMachineRpc').mockRejectedValue(new Error('RPC_FORBIDDEN'));
    const transport = createCliMachineActionTransport({
      credentials: { token: 'fixture', encryption: null, credentialProvenance: 'stored_session' },
      serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.example.test',
      externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: new Uint8Array(64),
      machineActionDirectTargetTransport: { machineId: 'machine', invoke: local },
    });
    const context = { surface: 'agent', authority: 'account_automation', serverId: 'home', actionRequestId: 'native-read',
      actionCaller: { ...caller, sessionId: scenario.callerSessionId ?? caller.sessionId },
      machineAdmission: machineAdmissionFor(accountId), externalActionExecutionAuthorization: authorization,
      externalActionTarget: externalTarget } satisfies RpcActionExecutorContext;
    const result = await transport.callMachineAction({ machineId: 'machine', serverId: 'home', method: scenario.method,
      effectActionId: scenario.actionId, request: scenario.request, context, exactMachine: true })
      .catch((error: Error) => error.message);
    return { result, local, homeCalls: home.mock.calls.length + homeAny.mock.calls.length };
  };
  const probe = (method: string) => ({ id: 'cli.codex', method, params: {} });
  it.each([
    ['agents.models.list', RPC_METHODS.CAPABILITIES_INVOKE, probe('probeModels')],
    ['agents.session_modes.list', RPC_METHODS.CAPABILITIES_INVOKE, probe('probeModes')],
    ['agents.config_options.list', RPC_METHODS.CAPABILITIES_INVOKE, probe('probeConfigOptions')],
    ['sessions.spawn.mcp_servers.preview', RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, { machineId: 'machine', directory: '/w', agentId: 'codex' }],
    ['sessions.spawn.capabilities.preview', RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, { machineId: 'machine', directory: '/w', agentId: 'codex' }],
  ] as const)('spends a %s root for its own calling Session on this Machine', async (actionId, method, request) => {
    for (const accountId of ['owner', 'member']) {
      const { result, local, homeCalls } = await run({ actionId, method, request, accountId });
      expect(result).toEqual({ ok: true });
      expect(homeCalls).toBe(0);
      expect(local).toHaveBeenCalledOnce();
      expect(local.mock.calls[0]![2]).toMatchObject({ admissionResult: { ok: true },
        localActionContext: { externalActionExecutionAuthorization: { binding: { actionId, accountId } } } });
      vi.restoreAllMocks();
    }
  });
  it.each([
    ['another native capability method', { actionId: 'agents.models.list', method: RPC_METHODS.CAPABILITIES_INVOKE, request: probe('probeConfigOptions') }],
    ['an install through the inventory root', { actionId: 'agents.models.list', method: RPC_METHODS.CAPABILITIES_INVOKE, request: probe('install') }],
    ['another calling Session', { actionId: 'agents.models.list', method: RPC_METHODS.CAPABILITIES_INVOKE, request: probe('probeModels'),
      callerSessionId: 'other-session' }],
    ['an outsider root from another Account', { actionId: 'agents.models.list', method: RPC_METHODS.CAPABILITIES_INVOKE,
      request: probe('probeModels'), accountId: 'outsider', custodianAccountId: 'other-owner' }],
  ] as const)('keeps %s on Home admission', async (_label, scenario) => {
    const { result, local, homeCalls } = await run(scenario);
    expect(local).not.toHaveBeenCalled();
    expect(homeCalls).toBe(1);
    expect(result).toBe('RPC_FORBIDDEN');
  });
});

describe('Session folder preflight on the receiving Machine', () => {
  it.each([
    { target: 'machine', stamp: 'installed', expectedHomeCalls: 0 },
    { target: 'machine', stamp: 'different-installation', expectedHomeCalls: 1 },
    { target: 'different-machine', stamp: 'installed', expectedHomeCalls: 1 },
    { target: 'machine', stamp: null, expectedHomeCalls: 1 },
  ])('uses $expectedHomeCalls Home round trips for target $target with stamp $stamp', async ({ target, stamp, expectedHomeCalls }) => {
    const method = RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT;
    const signal = new AbortController().signal;
    const context: RpcActionExecutorContext = {
      surface: 'cli', authority: 'present_user', serverId: 'home',
      ...(stamp ? {
        machineAdmission: {
          actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
          installationId: stamp, role: 'manage', encryptionMode: 'plain',
        },
        verifyMachineAdmissionCurrent: async () => true,
      } : {}),
    };
    const result = { ok: true, directory: '/workspace', directoryKind: 'path', directoryCreationRequired: false, checkout: null };
    // Count the Home transport, while running the production local RPC manager.
    const home = vi.spyOn(machineRpc, 'callExactMachineRpc').mockResolvedValue(result);
    const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger: () => {},
      authorizeRequest: input => authorizeMachineRpcRequest(input, {
        machineId: 'machine',
        resolveInstallationId: () => 'installed',
        resolveCustodianAccountId: async () => 'owner',
        verifyMachineAdmission: async () => true,
      }) });
    rpc.registerHandler(method, (_, ingress) => {
      expect(ingress?.machineAdmission).toEqual(context.machineAdmission);
      expect(ingress?.signal).toBe(signal);
      return result;
    });
    const transport = createCliMachineActionTransport({
      credentials: { token: 'fixture', encryption: null, credentialProvenance: 'stored_session' },
      serverId: 'home', serverIdentityId: 'home',
      externalActionMachineInstallationId: 'installed',
      machineActionDirectTargetTransport: {
        machineId: 'machine', invoke: (name, request, options) => rpc.invokeLocal(name, request, options),
      },
    });
    await expect(transport.callMachineAction({
      machineId: target, method, exactMachine: true, effectActionId: 'session.spawn_new',
      request: { directory: { kind: 'path', path: '/workspace' }, prepareAgentIsolationMember: true },
      signal, context,
    })).resolves.toEqual(result);
    expect(home).toHaveBeenCalledTimes(expectedHomeCalls);
  });
});

describe('an Account\'s own local automation of a requester-isolation method', () => {
  const daemonToken = `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.sig`;
  const method = RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE;
  const run = async (context: RpcActionExecutorContext) => {
    // The daemon's real receiver: an unadmitted in-process hop is refused here by design.
    const rpc = new RpcHandlerManager({ scopePrefix: 'machine-1', encryptionMode: 'plain', logger: () => {},
      authorizeRequest: async input => input.machineAdmission?.actorAccountId === 'owner'
        ? { ok: true } : { ok: false, error: 'not admitted', errorCode: 'RPC_FORBIDDEN' } });
    const effects: Array<string | undefined> = [];
    rpc.registerHandler(method, (_request: unknown, handlerContext) => {
      effects.push(handlerContext?.machineAdmission?.actorAccountId);
      return { ok: true };
    });
    // Home's Machine ingress is the boundary: it admits the sign-in's own Account
    // and the receiver runs with that admission.
    const home = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async input => rpc.handleRequest({
      method: `machine-1:${input.method}`, params: input.request, requestId: 'own-account-ingress',
      callerAuthority: 'account_automation', machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner',
        machineId: 'machine-1', installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
    }));
    const transport = createCliMachineActionTransport({
      credentials: { token: daemonToken, encryption: null, credentialProvenance: 'stored_session' },
      serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.example.test',
      machineActionDirectTargetTransport: { machineId: 'machine-1', invoke: (name, input, options) => rpc.invokeLocal(name, input, options) },
    });
    const result = await transport.callMachineAction({ machineId: 'machine-1', serverId: 'home', method, request: { directory: { kind: 'managed' } },
      effectActionId: 'session.spawn_new', exactMachine: true, context }).catch((error: unknown) => error);
    return { result, effects, homeCalls: home.mock.calls.length };
  };
  const plugin = { kind: 'plugin', pluginId: 'acme.channel-wake' } as unknown as NonNullable<RpcActionExecutorContext['actionCaller']>;

  it.each([
    ['a background plugin wake', { surface: 'plugin', authority: 'account_automation', actionCaller: plugin,
      requesterWorkAttributionV1: { serverId: 'home', accountId: 'owner', machineId: 'machine-1', installationId: 'installation' } }],
    ['host automation', { surface: 'cli', authority: 'account_automation' }],
  ] as const)('sends %s through Home Machine ingress as its own Account', async (_name, context) => {
    const { result, effects, homeCalls } = await run({ ...context, actionRequestId: 'wake-1' });
    expect(result).toEqual({ ok: true });
    expect(homeCalls).toBe(1);
    expect(effects).toEqual(['owner']);
  });

  it.each([
    ['an agent Session caller', { surface: 'agent', authority: 'account_automation',
      actionCaller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 } }],
    ['work attributed to another Account', { surface: 'plugin', authority: 'account_automation', actionCaller: plugin,
      runtimeAccountId: 'another-person',
      requesterWorkAttributionV1: { serverId: 'home', accountId: 'another-person', machineId: 'machine-1', installationId: 'installation' } }],
    ['a Session-originated plugin call', { surface: 'plugin', authority: 'account_automation', actionCaller: plugin,
      requesterWorkAttributionV1: { serverId: 'home', accountId: 'owner', machineId: 'machine-1', installationId: 'installation' },
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 } } }],
  ] as const)('keeps refusing %s without reaching Home or the receiver', async (_name, context) => {
    const { result, effects, homeCalls } = await run({ ...context, actionRequestId: 'wake-2' } as RpcActionExecutorContext);
    expect(result).toMatchObject({ errorCode: 'agent_isolation_unavailable' });
    expect(homeCalls).toBe(0);
    expect(effects).toEqual([]);
  });
});
