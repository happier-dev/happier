import { resolve } from 'node:path';
import fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import axios, { AxiosHeaders } from 'axios';
import tweetnacl from 'tweetnacl';
import { accountSettingsParse, FeaturesResponseSchema } from '@happier-dev/protocol';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest, verifyMachineRpcAdmissionCurrent, type MachineRpcAdmissionBoundary } from '@/api/machine/machineRpcAuthorization';
import { registerMachineRpcHandlers } from '@/api/machine/rpcHandlers';
import { requiresOriginalAccountMachineActionProof, resolveOriginalAccountMachineActionProof } from '@/api/externalActionExecutionAuthorization';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createProjectWorkerAdmission } from '@/workspaces/execution/projectWorkerAdmission';
import { createProjectFiniteAction, type ProjectFiniteActionRuntime } from '@/workspaces/projectSetup/projectFiniteAction';
import { createTerminalPtySessionManager } from '@/terminal/pty/sessions';
import { readDaemonTerminalPtyConfig } from '@/terminal/pty/config';
import { createWorkspaceExecutionConfigClientV1 } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigClientV1';
import { PROJECT_FINITE_ACTION_RPC_METHODS_V1 } from '@happier-dev/protocol/actions/projectActionFamily';
import { registerExecutionRunActionRpcHandlers } from './executionRuns/actionRpcRegistration';
import { registerActionSpecRpcHandlers, unwrapActionResultForRpc } from './registerActionSpecRpcHandlers';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import * as railway from '../../../../../packages/plugins/deploy-railway/src/index';

describe('registered finite Action Machine admission', () => {
  it('preserves only the actual retirement dependency and uncertain-outcome facts across the public RPC failure', () => {
    const dependencies = [{ operationId: 'accepted', workspaceRefId: 'copy', state: 'reserved' as const }];
    const refused = { ok: false as const, errorCode: 'workspace_sync_relationship_in_use', error: 'in use',
      details: { dependencies, privatePath: '/must-not-cross' } };
    expect(unwrapActionResultForRpc('projects.worker.copy.retire', refused)).toEqual({ ...refused, details: { dependencies } });
    expect(unwrapActionResultForRpc('projects.worker.copy.retire', { ...refused,
      details: { dependencies: [{ ...dependencies[0], unexpected: true }] } })).not.toHaveProperty('details');
    const uncertain = { ok: false as const, errorCode: 'workspace_copy_removal_unknown', error: 'unknown',
      details: { kind: 'outcomeUnknown', privatePath: '/must-not-cross' } };
    expect(unwrapActionResultForRpc('projects.worker.copy.retire', uncertain)).toEqual({ ...uncertain, details: { kind: 'outcomeUnknown' } });
    const retiredWithDependencies = { ...refused, details: { kind: 'outcomeUnknown', dependencies, privatePath: '/must-not-cross' } };
    expect(unwrapActionResultForRpc('projects.worker.copy.retire', retiredWithDependencies))
      .toEqual({ ...retiredWithDependencies, details: { kind: 'outcomeUnknown', dependencies } });
    expect(unwrapActionResultForRpc('projects.worker.status', refused)).not.toHaveProperty('details');
  });
  it('consumes the actual Home stamp and currentness at the receiving factory before Account or process effects', async () => {
    const signal = new AbortController().signal;
    const noEffect = async (): Promise<never> => { throw new Error('No effect is admitted'); };
    // PTY spawn is the OS boundary; admission, custody and terminal policy are real.
    const terminalSessions = createTerminalPtySessionManager({ config: readDaemonTerminalPtyConfig({}).sessionManager,
      env: {}, ptyProvider: { spawn() { throw new Error('No process is admitted'); } } });
    const runtime: ProjectFiniteActionRuntime = {
      serverId: 'home', machineId: 'machine', accountId: 'owner',
      credentials: { token: 'receiver', encryption: null }, serverHttpBaseUrl: 'https://home.invalid',
      operationRuntime: createHostActionOperationRuntime({ machineId: 'machine', resolveAccountId: async () => 'owner' }),
      workerAdmission: createProjectWorkerAdmission({ machineId: 'machine', admissionDrain: createDaemonAdmissionDrain(),
        readPolicy: noEffect }),
      resolveWorkspaceExecutionConfig: async () => createWorkspaceExecutionConfigClientV1({ mode: 'plain', material: null,
        randomBytes: size => new Uint8Array(size), isCurrent: () => true,
        transport: { read: noEffect, mutate: noEffect } }),
      nativeIo: { resolveTool: noEffect }, environmentIo: { resolveTool: noEffect, run: noEffect,
        createInvocation: () => { throw new Error('No native invocation is admitted'); } },
      terminalSessions,
    };
    const keys = tweetnacl.sign.keyPair();
    // Only Home HTTP is substituted; the receiver signs and verifies arrival
    // admission before its real registered factory can use Account/process ports.
    const network = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { v: 1, ok: true },
      statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } });
    const boundary: MachineRpcAdmissionBoundary = { machineId: 'machine',
      resolveInstallationId: () => 'installation', resolveCustodianAccountId: async () => 'owner',
      resolveHomeServerIdentityId: async () => 'home',
      verifyMachineAdmission: input => verifyMachineRpcAdmissionCurrent({ ...input, privateKey: keys.secretKey,
        daemonToken: 'receiver', serverHttpBaseUrl: 'https://home.invalid' }) };
    const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger: () => {},
      authorizeRequest: request => authorizeMachineRpcRequest(request, boundary) });
    registerActionSpecRpcHandlers<'projects.prepare'>({
      rpcHandlerManager: rpc,
      targetMachineId: 'machine', actionIds: ['projects.prepare'],
      resolveActionExecutor: request => ({ execute: async (actionId, input, context) => {
        const ingress = request.ingress ?? { signal };
        const result = await createProjectFiniteAction({ ...runtime,
          requesterIdentity: selectHostRequesterExecutionIdentity({ rpcContext: ingress, hostHomeServerIdentityId: 'home' }) }, ingress)({ actionId, input,
          context: { ...context, serverId: 'home' } });
        return result && typeof result === 'object' && 'ok' in result
          ? result as import('@happier-dev/protocol/actions/actionExecutionResult').ActionExecuteResult
          : { ok: true, result };
      } }),
    });
    const input = { workspace: { serverId: 'home', machineId: 'machine', rootPath: '/accepted', workspaceId: 'accepted' }, phase: 'setup' };
    const request = { method: `machine:${PROJECT_FINITE_ACTION_RPC_METHODS_V1['projects.prepare']}`,
      params: input, callerAuthority: 'present_user' as const };
    const machineAdmission: NonNullable<RpcHandlerContext['machineAdmission']> = { actorAccountId: 'teammate', custodianAccountId: 'owner',
      machineId: 'machine', installationId: 'installation', role: 'manage', encryptionMode: 'plain' };
    try {
      await expect(rpc.handleRequest(request)).resolves.toMatchObject({ ok: false, errorCode: 'machine_admission_required' });
      await expect(rpc.handleRequest({ ...request, machineAdmission }))
        .resolves.toMatchObject({ ok: false, errorCode: 'project_requester_credentials_unavailable' });
      expect(network).toHaveBeenCalledTimes(1);
      await expect(rpc.handleRequest({ ...request, machineAdmission: { ...machineAdmission, installationId: 'replaced-installation' } }))
        .resolves.toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
      expect(network).toHaveBeenCalledTimes(1);
      network.mockResolvedValue({ status: 403, data: { v: 1, ok: false }, statusText: 'Forbidden',
        headers: {}, config: { headers: new AxiosHeaders() } });
      await expect(rpc.handleRequest({ ...request, machineAdmission: { ...machineAdmission, actorAccountId: 'owner' } }))
        .resolves.toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
      expect(network).toHaveBeenCalledTimes(2);
      expect(runtime.workerAdmission.dependencies()).toEqual([]);
    } finally { network.mockRestore(); terminalSessions.dispose(); }
  });

  it('takes the Home\'s word for a Session\'s owner only on that Session\'s own host, never on the daemon signed in as the computer\'s owner', async () => {
    const start = { sessionId: 'guest-session', intent: 'delegate', instructions: 'Look at the change.', permissionMode: 'read_only',
      retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', backendTarget: { kind: 'builtInAgent', agentId: 'codex' } };
    // What the Home forwards for `happier session run start`: a person's unsigned call.
    const ingress = { signal: new AbortController().signal, callerAuthority: 'present_user',
      authorization: { kind: 'session.write', sessionId: 'guest-session', authority: 'sessionOwner' },
      machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'owner', machineId: 'machine', installationId: 'installation',
        role: 'use', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true } as unknown as RpcHandlerContext;
    const startOn = async (hostSessionId: string | null) => {
      const handlers = new Map<string, (input: unknown, context?: RpcHandlerContext) => Promise<unknown>>();
      let reached = false;
      registerExecutionRunActionRpcHandlers({ registerHandler: (method: string, handler: never) => { handlers.set(method, handler); } } as never, {
        defaultSessionId: hostSessionId, machineId: 'machine', serverId: 'home', runtimeAccountId: hostSessionId ? 'guest' : 'owner',
        executor: { execute: async () => { reached = true; return { ok: false, errorCode: 'test_host_reached', error: 'test_host_reached' }; } } });
      return { answer: await handlers.get('execution.run.start')!(start, ingress), reached };
    };
    expect(await startOn('guest-session')).toMatchObject({ reached: true });
    expect(await startOn(null)).toMatchObject({ reached: false, answer: { errorCode: 'target_unavailable' } });
    expect(await startOn('another-session')).toMatchObject({ reached: false, answer: { errorCode: 'target_unavailable' } });
  });

  it('refuses a guest\'s unsigned managed Machine calls before the owner\'s sign-in is used on any of the owner\'s Machines', async () => {
    const calls = [
      ['machines.managed.list', { homeId: 'home' }],
      ['machines.managed.power.set', { homeId: 'home', managedId: 'machine-b', expectedRevision: 1, power: 'stopped' }],
      ['machines.managed.delete', { homeId: 'home', managedId: 'machine-b', expectedRevision: 1, intent: 'delete', when: 'now', reviewedDependencies: true }],
      ['machines.managed.acquire', { selection: { homeId: 'home' } }],
    ] as const;
    const keys = tweetnacl.sign.keyPair();
    // Home HTTP is the boundary: it confirms the admission of whoever it stamped, as it does for a guest with Manage.
    const network = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { v: 1, ok: true },
      statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } });
    const boundary: MachineRpcAdmissionBoundary = { machineId: 'machine-a',
      resolveInstallationId: () => 'installation-a', resolveCustodianAccountId: async () => 'owner',
      resolveHomeServerIdentityId: async () => 'home',
      verifyMachineAdmission: input => verifyMachineRpcAdmissionCurrent({ ...input, privateKey: keys.secretKey,
        daemonToken: 'receiver', serverHttpBaseUrl: 'https://home.invalid' }) };
    const rpc = new RpcHandlerManager({ scopePrefix: 'machine-a', localMachineId: 'machine-a', encryptionMode: 'plain', logger: () => {},
      authorizeRequest: request => authorizeMachineRpcRequest(request, boundary) });
    const executed: Array<{ as: string; actionId: string }> = [];
    // Whoever's sign-in runs the Action reaches that Account's managed Machines; the owner's include Machine B.
    const runsAs = (as: string) => async (actionId: string) => {
      executed.push({ as, actionId });
      return { ok: true as const, result: { machines: as === 'owner' ? ['machine-a', 'machine-b'] : [] } };
    };
    const handlers = new Map<string, (params: unknown, context?: RpcHandlerContext) => Promise<unknown>>();
    const registrar = {
      registerHandler: (method: string, handler: (params: unknown, context?: RpcHandlerContext) => Promise<unknown>) => {
        handlers.set(method, handler);
        rpc.registerHandler(method, handler);
      },
      invokeLocal: vi.fn(),
    } as unknown as RpcHandlerManager;
    const registration = registerMachineRpcHandlers({ rpcHandlerManager: registrar,
      handlers: { spawnSession: async () => ({ type: 'error', errorCode: 'UNEXPECTED', errorMessage: 'unused' }),
        stopSession: async () => false, requestShutdown: () => {} },
      deps: { currentMachineId: 'machine-a', currentServerId: 'home', externalAction: { executor: { execute: runsAs('owner') },
        machineId: 'machine-a', installationId: 'installation-a', accountId: 'owner', serverIdentityId: 'home',
        privateKey: keys.secretKey, credentials: { token: 'receiver', encryption: null }, serverHttpBaseUrl: 'https://home.invalid' } as never } });
    const admission = (actorAccountId: string): NonNullable<RpcHandlerContext['machineAdmission']> => ({ actorAccountId,
      custodianAccountId: 'owner', machineId: 'machine-a', installationId: 'installation-a', role: 'manage', encryptionMode: 'plain' });
    try {
      for (const [actionId, params] of calls) {
        const raw = (actorAccountId: string) => rpc.handleRequest({ method: `machine-a:${actionId}`, params,
          callerAuthority: 'present_user', machineAdmission: admission(actorAccountId) });
        await expect(raw('guest'), actionId).resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
        expect(executed, actionId).toEqual([]);

        await expect(raw('owner'), actionId).resolves.toEqual({ machines: ['machine-a', 'machine-b'] });
        // The guest's signed request carries their own admitted sign-in, and runs as them.
        const signed = Object.defineProperties({ v: 1, token: 'signed-guest', binding: { actionId, accountId: 'guest', custodianAccountId: 'owner' } }, {
          requesterAccountExecutor: { value: { execute: runsAs('guest') }, enumerable: false },
          requesterAccountProjection: { value: { isCurrent: async () => true }, enumerable: false },
        });
        await expect(handlers.get(actionId)!(params, { signal: new AbortController().signal, machineAdmission: admission('guest'),
          verifyMachineAdmissionCurrent: async () => true, callerInputAuthorization: signed as never }), actionId).resolves.toEqual({ machines: [] });
        expect(executed.splice(0), actionId).toEqual([{ as: 'owner', actionId }, { as: 'guest', actionId }]);
      }
    } finally { await registration.dispose(); network.mockRestore(); }
  });

  it('forwards same-account signed callerInputAuthorization for action.options.resolve only when every binding guard holds, and fails closed in createCliActionExecutor (QA-CUT74-1202 Cut 82)', async () => {
    const observed: Array<Record<string, unknown> | undefined> = [];
    const handlers = new Map<string, (params: unknown, context?: RpcHandlerContext) => Promise<unknown>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: unknown, context?: RpcHandlerContext) => Promise<unknown>) => {
        handlers.set(method, handler);
      },
    } as unknown as RpcHandlerManager;
    registerActionSpecRpcHandlers<'action.options.resolve' | 'projects.prepare'>({
      rpcHandlerManager,
      targetMachineId: 'machine',
      defaultMachineTarget: true,
      actionIds: ['action.options.resolve', 'projects.prepare'],
      resolveActionExecutor: () => ({
        execute: async (_actionId, _input, context) => {
          observed.push(context as unknown as Record<string, unknown>);
          return { ok: true, result: { options: [] } };
        },
      }),
    });
    const baseMachineAdmission: NonNullable<RpcHandlerContext['machineAdmission']> = {
      actorAccountId: 'owner', custodianAccountId: 'owner',
      machineId: 'machine', installationId: 'installation', role: 'manage', encryptionMode: 'plain',
    };
    const makeBinding = (overrides: Record<string, unknown> = {}) => ({
      actionId: 'action.options.resolve',
      accountId: 'owner',
      custodianAccountId: 'owner',
      machineId: 'machine',
      installationId: 'installation',
      serverIdentityId: 'srv_home',
      requestId: 'req-options-1',
      target: { kind: 'machine', machineId: 'machine' },
      requestEnvelopeDigest: 'a'.repeat(43),
      authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: 'plain',
      ...overrides,
    });
    const optionsHandler = handlers.get('action.options.resolve');
    expect(optionsHandler).toBeDefined();
    const callOptions = async (contextOverrides: Partial<RpcHandlerContext>) => {
      observed.length = 0;
      await optionsHandler!(
        { actionId: 'happier.deploy.railway:targets-inspect-v1', fieldPath: 'providerAccountId' },
        {
          signal: new AbortController().signal,
          transportRequestId: 'req-options-1',
          machineAdmission: baseMachineAdmission,
          verifyMachineAdmissionCurrent: async () => true,
          ...contextOverrides,
        },
      );
      return observed[0];
    };

    // Positive: verified same-account signed action.options.resolve forwards externalActionExecutionAuthorization.
    const admitted = await callOptions({
      callerInputAuthorization: { v: 1, token: 'signed-tok', binding: makeBinding() } as never,
    });
    expect(admitted?.externalActionExecutionAuthorization).toMatchObject({ token: 'signed-tok' });

    // Negative controls: every guard violation must drop externalActionExecutionAuthorization.
    const negativeCases: Array<Partial<RpcHandlerContext>> = [
      { callerInputAuthorization: { v: 1, token: 't', binding: makeBinding({ accountId: 'foreign', custodianAccountId: 'foreign' }) } as never },
      { callerInputAuthorization: { v: 1, token: 't', binding: makeBinding({ accountId: 'foreign' }) } as never },
      { callerInputAuthorization: { v: 1, token: 't', binding: makeBinding({ grant: { id: 'g1' } }) } as never },
      { callerInputAuthorization: { v: 1, token: 't', binding: makeBinding({ sessionActionOrigin: { sessionId: 's1' } }) } as never },
      { sessionActionOrigin: { caller: { kind: 'session', sessionId: 's1' }, requestId: 'req-options-1', sourceTurnId: 't1' } as never, callerInputAuthorization: { v: 1, token: 't', binding: makeBinding() } as never },
      { callerInputAuthorization: { v: 1, token: 't', binding: makeBinding({ requestId: 'req-other' }) } as never },
      { callerInputAuthorization: { v: 1, token: 't', binding: makeBinding({ target: { kind: 'machine', machineId: 'other-machine' } }) } as never },
      { callerInputAuthorization: { v: 1, token: 't', binding: makeBinding({ machineId: 'other-machine' }) } as never },
      { callerInputAuthorization: { v: 1, token: 't', binding: makeBinding({ installationId: 'other-inst' }) } as never },
      { verifyMachineAdmissionCurrent: undefined, callerInputAuthorization: { v: 1, token: 't', binding: makeBinding() } as never },
    ];
    for (const negative of negativeCases) {
      const ctx = await callOptions(negative);
      expect(ctx?.externalActionExecutionAuthorization).toBeUndefined();
    }

    // Negative control: non-action.options.resolve action never uses the options forwarding clause.
    const prepareHandler = handlers.get(PROJECT_FINITE_ACTION_RPC_METHODS_V1['projects.prepare']);
    expect(prepareHandler).toBeDefined();
    observed.length = 0;
    await prepareHandler!(
      { workspace: { serverId: 'home', machineId: 'machine', rootPath: '/p', workspaceId: 'w' }, phase: 'setup' },
      {
        signal: new AbortController().signal,
        transportRequestId: 'req-options-1',
        machineAdmission: baseMachineAdmission,
        verifyMachineAdmissionCurrent: async () => true,
        callerInputAuthorization: { v: 1, token: 't', binding: makeBinding({ actionId: 'projects.prepare' }) } as never,
      },
    );
    expect(observed[0]?.externalActionExecutionAuthorization).toBeUndefined();

    // Direct createCliActionExecutor test for sameAccountSignedRpcOptions + fail-closed return null on surface='rpc'.
    const { createCliActionExecutor } = await import('@/session/actions/createCliActionExecutor');
    const keys = tweetnacl.sign.keyPair();
    const ownerJwt = `h.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.s`;
    const diagnostics: Array<Record<string, unknown>> = [];
    const cliExecutor = createCliActionExecutor({
      token: ownerJwt,
      credentials: { token: ownerJwt, encryption: null },
      sessionId: '',
      mode: 'plain',
      ctx: null,
      serverId: 'srv_home',
      serverIdentityId: 'srv_home',
      serverHttpBaseUrl: 'https://home.invalid',
      externalActionMachineInstallationId: 'installation',
      externalActionMachineRequestPrivateKey: keys.secretKey,
    });
    // Fail-closed: surface='rpc' with unprojected action.options.resolve authorization whose requestId mismatches or carries workflowActionOrigin must refuse before invoking verifyMachineAdmissionCurrent.
    for (const badBinding of [
      makeBinding({ requestId: 'req-mismatched' }),
      makeBinding({ workflowActionOrigin: { runId: 'r1', requestId: 'req-options-1' } }),
    ]) {
      diagnostics.length = 0;
      const verifyBad = vi.fn(async () => true);
      const refused = await cliExecutor.execute(
        'action.options.resolve',
        { actionId: 'happier.deploy.railway:targets-inspect-v1', fieldPath: 'providerAccountId' },
        {
          surface: 'rpc',
          authority: 'account_automation',
          serverId: 'srv_home',
          serverIdentityId: 'srv_home',
          runtimeAccountId: 'owner',
          actionRequestId: 'req-options-1',
          externalActionTarget: { kind: 'machine', machineId: 'machine' },
          machineAdmission: baseMachineAdmission,
          verifyMachineAdmissionCurrent: verifyBad,
          externalActionExecutionAuthorization: { v: 1, token: 'signed-tok', binding: badBinding } as never,
          recordActionStartDiagnostic: d => diagnostics.push(d as Record<string, unknown>),
        },
      );
      expect(refused.ok).toBe(false);
      expect(verifyBad).not.toHaveBeenCalled();
      expect(diagnostics).toContainEqual(expect.objectContaining({ phase: 'requester_projection', refusalReason: 'requester_projection_unavailable' }));
    }

    // Fail-closed: valid sameAccountSignedRpcOptions reaches projectExternalActionRequesterHttpAuthorization and invokes verifyMachineAdmissionCurrent, failing closed when stale.
    diagnostics.length = 0;
    const verifyStale = vi.fn(async () => false);
    const staleCurrent = await cliExecutor.execute(
      'action.options.resolve',
      { actionId: 'happier.deploy.railway:targets-inspect-v1', fieldPath: 'providerAccountId' },
      {
        surface: 'rpc',
        authority: 'account_automation',
        serverId: 'srv_home',
        serverIdentityId: 'srv_home',
        runtimeAccountId: 'owner',
        actionRequestId: 'req-options-1',
        externalActionTarget: { kind: 'machine', machineId: 'machine' },
        machineAdmission: baseMachineAdmission,
        verifyMachineAdmissionCurrent: verifyStale,
        externalActionExecutionAuthorization: { v: 1, token: 'signed-tok', binding: makeBinding() } as never,
        recordActionStartDiagnostic: d => diagnostics.push(d as Record<string, unknown>),
      },
    );
    expect(staleCurrent.ok).toBe(false);
    expect(verifyStale).toHaveBeenCalledTimes(1);
    expect(diagnostics).toContainEqual(expect.objectContaining({ phase: 'requester_projection', refusalReason: 'requester_projection_unavailable' }));
  });

  it('routes Cut 83 --machine-id Team-selected action.options.resolve through registerMachineRpcHandlers -> createCliActionExecutor -> broker open with requester != team custodian, and refuses cross-person authorization', async () => {
    const requesterAccountId = 'member-requester-cut83';
    const teamCustodianAccountId = 'team-custodian-cut83';
    const serverId = 'srv_cut83_railway_options';
    const machineId = 'machine-cut83-1';
    const installationId = 'inst-cut83-1';
    const origin = 'https://cut83-railway-options.test';
    const brokeredSelection = {
      source: 'team_resource' as const,
      resourceId: 'res-cut83-railway-team-owned-by-custodian',
      deliveryMode: 'brokered' as const,
    };
    const brokeredRef = {
      teamId: 'team-cut83-railway',
      selection: brokeredSelection,
    };
    const actionId = 'happier.deploy.railway/actions/targets-inspect-v1';

    // Fix 1: Team selection in providerAccountId AND credentialRef requires Machine proof across all three sibling clauses.
    expect(requiresOriginalAccountMachineActionProof('action.options.resolve', {
      actionId,
      fieldPath: 'providerAccountId',
      draftInput: { providerAccountId: brokeredRef },
    })).toBe(true);
    expect(requiresOriginalAccountMachineActionProof('action.options.resolve', {
      actionId,
      fieldPath: 'providerAccountId',
      draftInput: { credentialRef: brokeredRef },
    })).toBe(true);
    expect(requiresOriginalAccountMachineActionProof('deployments.targets.check', {
      providerAccountId: brokeredRef,
    })).toBe(true);
    expect(requiresOriginalAccountMachineActionProof('action.invoke', {
      actionId,
      input: { providerAccountId: brokeredRef },
    })).toBe(true);

    const app = fastify();
    const features = registerAccountHomeHttp(app, { accountId: requesterAccountId, serverId });
    app.post(bindExternalActionExecutionAuthorizationVerifyHttpPathV1('action.options.resolve'), async () => ({ ok: true }));
    await registerAuthoredAccountActionRelease(app, requesterAccountId, {
      primary: {
        manifest: railway.manifest,
        projectRoot: resolve(import.meta.dirname, '../../../../../packages/plugins/deploy-railway'),
        entryPath: resolve(import.meta.dirname, '../../../../../packages/plugins/deploy-railway/src/accountRuntime.ts'),
        manifestExport: null,
      },
    });
    const token = `header.${Buffer.from(JSON.stringify({ sub: requesterAccountId })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null };
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: accountSettingsParse({}),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKeyForToken(token),
    });
    const qualifiedFeatures = FeaturesResponseSchema.parse({
      ...features,
      capabilities: { ...features.capabilities, connectedServices: { quotas: true, qualifiedV4: true } },
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const parsed = new URL(String(url));
      if (parsed.origin === origin) return Response.json(qualifiedFeatures);
      throw new Error(`Unexpected external fetch ${parsed.toString()}`);
    });
    await app.ready();
    const restoreHttp = installAxiosFastifyAdapter({ app, origin });

    const keys = tweetnacl.sign.keyPair();
    const brokerOpens: Array<{ actionId: string; resourceId: string; headers: Record<string, string> | null; resourceCustodianAccountId: string }> = [];
    const executeTeamCredentialBrokerAction = vi.fn(async (input: {
      subject: { actionId: string };
      teamResourceSelections: ReadonlyArray<{ selection: { resourceId: string } }>;
      resolveRequestHeaders?: (req: { method: string; path: string; body?: unknown; signal?: AbortSignal }) => Promise<Record<string, string> | null>;
    }) => {
      const headers = await input.resolveRequestHeaders?.({ method: 'POST', path: '/v1/provider-broker/open', body: {} }) ?? null;
      brokerOpens.push({
        actionId: input.subject.actionId,
        resourceId: input.teamResourceSelections[0]!.selection.resourceId,
        headers,
        resourceCustodianAccountId: teamCustodianAccountId,
      });
      return {
        ok: true as const,
        result: { options: [{ value: 'proj-cut83', label: 'Cut 83 Brokered Railway Project' }] },
      };
    });

    const cliExecutor = createCliActionExecutorFromCredentials({
      credentials,
      serverId,
      serverIdentityId: serverId,
      serverApiUrl: origin,
      pluginActionExecutionOwner: 'current_process',
      machineId,
      externalActionMachineInstallationId: installationId,
      externalActionMachineRequestPrivateKey: keys.secretKey,
      executeTeamCredentialBrokerAction: executeTeamCredentialBrokerAction as never,
    });

    const handlers = new Map<string, (params: unknown, context?: RpcHandlerContext) => Promise<unknown>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: unknown, context?: RpcHandlerContext) => Promise<unknown>) => {
        handlers.set(method, handler);
      },
      invokeLocal: vi.fn(),
    } as unknown as RpcHandlerManager;
    const machineRegistration = registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'error', errorCode: 'UNEXPECTED', errorMessage: 'unused' }),
        stopSession: async () => false,
        requestShutdown: () => {},
      },
      deps: {
        currentMachineId: machineId,
        currentServerId: serverId,
        externalAction: {
          executor: cliExecutor as never,
          machineId,
          installationId,
          accountId: requesterAccountId,
          serverIdentityId: serverId,
          privateKey: keys.secretKey,
          credentials,
          serverHttpBaseUrl: origin,
        } as never,
      },
    });

    try {
      const optionsHandler = handlers.get('action.options.resolve');
      expect(optionsHandler).toBeDefined();

      const makeSignedAuth = (overrides: Record<string, unknown> = {}) => ({
        v: 1,
        token: 'signed-cut83-options-tok',
        binding: {
          actionId: 'action.options.resolve',
          accountId: requesterAccountId,
          custodianAccountId: requesterAccountId,
          machineId,
          installationId,
          serverIdentityId: serverId,
          requestId: 'req-cut83-1',
          target: { kind: 'machine', machineId },
          requestEnvelopeDigest: 'b'.repeat(43),
          authentication: { kind: 'account', tokenEpoch: 0 },
          accountEncryptionMode: 'plain',
          ...overrides,
        },
      });

      const optionsInput = {
        actionId,
        fieldPath: 'providerAccountId',
        draftInput: {
          v: 1,
          serverId,
          environmentId: 'cmw0iact500c1mcns7bm1uoo5',
          expectedRevision: 1,
          credentialRef: brokeredRef,
          credentialPrincipal: {
            kind: 'team',
            teamId: brokeredRef.teamId,
            purpose: { consumer: { pluginId: railway.manifest.id, localId: 'targets-inspect-v1' }, purpose: 'cloud-api' },
            selection: brokeredSelection,
          },
          machineId,
        },
      };

      // Test 1: Same-account signed RPC options through registerMachineRpcHandlers -> createCliActionExecutor -> broker open
      // where requesterAccountId !== teamCustodianAccountId.
      const resolved = await optionsHandler!(optionsInput, {
        signal: new AbortController().signal,
        transportRequestId: 'req-cut83-1',
        machineAdmission: {
          actorAccountId: requesterAccountId,
          custodianAccountId: requesterAccountId,
          machineId,
          installationId,
          role: 'manage',
          encryptionMode: 'plain',
        },
        verifyMachineAdmissionCurrent: async () => true,
        callerInputAuthorization: makeSignedAuth() as never,
      });

      expect(resolved, JSON.stringify(resolved)).toMatchObject({
        options: [{ value: 'proj-cut83', label: 'Cut 83 Brokered Railway Project' }],
      });
      expect(brokerOpens).toHaveLength(1);
      expect(brokerOpens[0]).toMatchObject({
        actionId: 'happier.deploy.railway/actions/target-options-read',
        resourceId: brokeredSelection.resourceId,
        resourceCustodianAccountId: teamCustodianAccountId,
      });
      expect(brokerOpens[0]!.resourceCustodianAccountId).not.toBe(requesterAccountId);
      expect(brokerOpens[0]!.headers).toMatchObject({
        'x-happier-action-execution-authorization': 'signed-cut83-options-tok',
        'x-happier-action-effect': 'action.options.resolve',
      });

      // Test 2: Cross-person / mismatched-requester authorization refuses cleanly and never reaches broker open.
      const foreignActorResult = await optionsHandler!(optionsInput, {
        signal: new AbortController().signal,
        transportRequestId: 'req-cut83-2',
        machineAdmission: {
          actorAccountId: 'foreign-account-cut83',
          custodianAccountId: requesterAccountId,
          machineId,
          installationId,
          role: 'manage',
          encryptionMode: 'plain',
        },
        verifyMachineAdmissionCurrent: async () => true,
        callerInputAuthorization: makeSignedAuth({
          accountId: 'foreign-account-cut83',
          custodianAccountId: requesterAccountId,
          requestId: 'req-cut83-2',
        }) as never,
      });
      expect(foreignActorResult, JSON.stringify(foreignActorResult)).toMatchObject({ ok: false });

      const mismatchedBindingResult = await optionsHandler!(optionsInput, {
        signal: new AbortController().signal,
        transportRequestId: 'req-cut83-3',
        machineAdmission: {
          actorAccountId: requesterAccountId,
          custodianAccountId: requesterAccountId,
          machineId,
          installationId,
          role: 'manage',
          encryptionMode: 'plain',
        },
        verifyMachineAdmissionCurrent: async () => true,
        callerInputAuthorization: makeSignedAuth({
          accountId: 'foreign-account-cut83',
          requestId: 'req-cut83-3',
        }) as never,
      });
      expect(mismatchedBindingResult, JSON.stringify(mismatchedBindingResult)).toMatchObject({ ok: false });
      expect(brokerOpens).toHaveLength(1);
    } finally {
      await machineRegistration.dispose();
      fetchSpy.mockRestore();
      restoreHttp();
      resetActiveAccountSettingsSnapshotForTests();
      await app.close();
    }
  });

  it('requires 0 Home admissions for action.options.resolve when draftInput carries no Team selection (Cut 83 negative)', () => {
    const postSpy = vi.spyOn(axios, 'post');
    try {
      const nonTeamInputs = [
        {
          actionId: 'happier.deploy.railway/actions/targets-inspect-v1',
          fieldPath: 'providerAccountId',
          draftInput: {
            credentialRef: {
              service: { pluginId: 'happier.machine.railway', localId: 'railway-account' },
              accountId: 'personal-account-1',
            },
            providerAccountId: 'proj-personal-1',
          },
        },
        {
          actionId: 'happier.deploy.railway/actions/targets-inspect-v1',
          fieldPath: 'providerAccountId',
          draftInput: {},
        },
        {
          actionId: 'happier.deploy.railway/actions/targets-inspect-v1',
          fieldPath: 'providerAccountId',
        },
      ];
      for (const input of nonTeamInputs) {
        expect(requiresOriginalAccountMachineActionProof('action.options.resolve', input)).toBe(false);
        expect(resolveOriginalAccountMachineActionProof('action.options.resolve', input, { surface: 'cli' }))
          .toEqual({ ok: true, required: false });
      }
      expect(postSpy).not.toHaveBeenCalled();
    } finally {
      postSpy.mockRestore();
    }
  });
});
