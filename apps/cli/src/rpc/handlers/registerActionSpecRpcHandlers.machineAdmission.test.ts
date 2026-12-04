import { describe, expect, it, vi } from 'vitest';
import axios, { AxiosHeaders } from 'axios';
import tweetnacl from 'tweetnacl';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest, verifyMachineRpcAdmissionCurrent, type MachineRpcAdmissionBoundary } from '@/api/machine/machineRpcAuthorization';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createProjectWorkerAdmission } from '@/workspaces/execution/projectWorkerAdmission';
import { createProjectFiniteAction, type ProjectFiniteActionRuntime } from '@/workspaces/projectSetup/projectFiniteAction';
import { createTerminalPtySessionManager } from '@/terminal/pty/sessions';
import { readDaemonTerminalPtyConfig } from '@/terminal/pty/config';
import { createWorkspaceExecutionConfigClientV1 } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigClientV1';
import { PROJECT_FINITE_ACTION_RPC_METHODS_V1 } from '@happier-dev/protocol/actions/projectActionFamily';
import { registerActionSpecRpcHandlers, unwrapActionResultForRpc } from './registerActionSpecRpcHandlers';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';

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
});
