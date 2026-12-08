import { describe, expect, it } from 'vitest';
import * as issuer from './deploymentRoleChild.js';
import type { ActionExecutorContext } from './types.js';
import { ExternalActionExecutionAuthorizationV1Schema, projectDeploymentPreparationAdmissionV1 } from '../externalActionApi.js';
import { computeActionInputApprovalDigestV1 } from '../decisionAuthority.js';
import { SESSION_AGENT_READINESS_CHILDREN_V1, readSessionAgentReadinessChildActionV1 } from '../../machines/managed/actionIdsV1.js';
import { API_TOKEN_FULL_GRANT_V1 } from '../../auth/apiTokenGrant.js';
import { readOriginalActionEnvelopeMachineRpcKindV1 } from '../../rpc/socket.js';
import { RPC_METHODS } from '../../rpc/methods.js';
import { createActionExecutor } from '../actionExecutor.js';
import { ActionsSettingsV1Schema } from '../actionSettings.js';
import { createEmptyActionAutomationPortV1 } from './actionAutomationAdmission.testkit.js';
import { SessionSpawnNewActionInputV2Schema } from '../../sessions/creation/sessionSpawnNewInputV2.js';

describe('ordinary reviewed child admission transport', () => {
  it.each(['exact', 'captured-session-executor', 'nested-template', 'wrong-child', 'wrong-input', 'wrong-target', 'wrong-root', 'wrong-root-request', 'missing-root-envelope'] as const)(
    'admits opaque preset custody only for the exact ordinary Session acquire child (%s)', async scenario => {
      const parent = { actionId: 'session.spawn_new', input: SessionSpawnNewActionInputV2Schema.parse({
        executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'path', path: '/tmp' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      }) };
      const acquisition = { selection: { kind: 'preset' as const, homeId: 'home', id: 'preset', revision: 1 },
        controller: { machineId: 'machine', installationId: 'installation' }, retention: { kind: 'until-delete' as const } };
      const nativeParent = { actionId: 'machines.managed.acquire', input: acquisition };
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-root', binding: {
        serverIdentityId: 'home', accountId: 'member', custodianAccountId: 'owner',
        authentication: { kind: 'account', tokenEpoch: 1 }, machineId: 'machine', installationId: 'installation',
        actionId: scenario === 'wrong-root' ? 'machines.roles.set'
          : scenario === 'nested-template' ? 'template.instantiate' : parent.actionId,
        requestId: 'request', requestEnvelopeDigest: 'A'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
      } });
      let custodyAdmitted = false;
      let managedRequestId: string | undefined;
      // The protocol's managed Action transport is the substituted process
      // boundary; exact child issuance and ordinary executor admission stay real.
      const executor = createActionExecutor({ actionAutomations: createEmptyActionAutomationPortV1('member'), managedMachineAction: async request => {
        managedRequestId = request.context.actionRequestId ?? undefined;
        const policy = { action: { pluginId: 'acme.compute', localId: 'acquire' }, role: 'acquire', surface: 'cli' as const };
        custodyAdmitted = issuer.retainManagedOpaquePresetCustodianAdmissionV1(policy, {
          parent: nativeParent, context: request.context,
          admission: { homeId: 'home', requestId: request.context.actionRequestId!, custodianAccountId: 'owner', controller: acquisition.controller },
        }) !== null;
        return { managedId: 'managed', operation: { operationId: 'parent-operation' } };
      }, sessionSpawnNew: async args => {
        if (!args.context || !args.admittedInput || !args.executeSessionIsolationAcquire) throw new Error('Missing admitted Session producer');
        const acquired = await issuer.invokeHostReviewedChildV1({ parent: { actionId: 'session.spawn_new', input: args.admittedInput },
          context: args.context, child: { action: 'machines.managed.acquire', role: 'acquire-session-sandbox', input: acquisition },
          execute: (input, childContext) => args.executeSessionIsolationAcquire!(input as typeof acquisition, childContext) });
        expect(acquired).toMatchObject({ ok: true });
        return { type: 'success', disposition: 'created', sessionId: 'session',
          executionTarget: { serverId: 'home', machineId: 'machine' },
          organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } };
      } });
      const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: 'home', runtimeAccountId: 'member', actionRequestId: 'request',
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'machines.managed.acquire': ['cli'], 'session.spawn_new': ['cli'] } }),
        externalActionExecutionAuthorization: authorization,
        externalActionTarget: { kind: 'machine', machineId: scenario === 'wrong-target' ? 'another-machine' : 'machine' },
        ...(scenario === 'missing-root-envelope' ? {} : { originalActionEnvelope: {
          v: 1, requestId: scenario === 'wrong-root-request' ? 'another-request' : 'request',
          target: authorization.binding.target, input: parent.input } as const }),
        operationAcceptance: { operationId: 'parent-operation', accept() {} },
      };
      const child = scenario === 'wrong-child'
        ? { action: 'machines.managed.get' as const, role: 'read', input: { homeId: 'home', managedId: 'managed' } }
        : { action: 'machines.managed.acquire' as const, role: 'acquire-session-sandbox',
          input: scenario === 'wrong-input' ? { ...acquisition, selection: { ...acquisition.selection, id: 'another-preset' } } : acquisition };
      const invokeAcquire = (context: ActionExecutorContext) => issuer.invokeHostReviewedChildV1({ parent, context, child,
        execute: (input, childContext, actionId) => executor.execute(actionId, input, childContext) });
      if (scenario === 'captured-session-executor') {
        const spawned = await executor.execute('session.spawn_new', parent.input, context);
        if (!spawned.ok) throw new Error(`Session admission failed before custody: ${JSON.stringify(spawned)}`);
        expect(spawned).toMatchObject({ ok: true });
        expect(managedRequestId).toEqual(expect.any(String));
        expect(managedRequestId).not.toBe(context.actionRequestId);
      } else if (scenario === 'nested-template') {
        const acquired = await issuer.invokeHostReviewedChildV1({ parent: { actionId: 'template.instantiate', input: { machineId: 'machine' } },
          context, child: { action: 'session.spawn_new', role: 'create-session', input: parent.input },
          admittedReview: { action: 'session.spawn_new', role: 'create-session', surface: 'cli' },
          execute: async (_input, spawnContext) => {
            const admitted = issuer.retainHostReviewedChildAdmissionV1(spawnContext, parent.actionId, parent.input);
            if (!admitted) throw new Error('The canonical issuer must admit the exact Session child');
            return invokeAcquire(admitted);
          } });
        expect(acquired, JSON.stringify(acquired)).toMatchObject({ ok: true });
      } else {
        const acquired = await invokeAcquire(context);
        const expectedOutcome = scenario === 'wrong-target'
          ? { ok: false, errorCode: 'credential_scope_denied', failureCause: { errorCode: 'issuer_target' } }
          : scenario === 'wrong-child'
            ? { ok: false, errorCode: 'invalid_action_output' }
            : { ok: true };
        expect(acquired, JSON.stringify(acquired)).toMatchObject(expectedOutcome);
      }
      expect(custodyAdmitted).toBe(scenario === 'exact' || scenario === 'captured-session-executor' || scenario === 'nested-template');
    });

  it.each(['before reentry', 'during execution'] as const)('keeps exact reviewed HTTP effects on the admitted operation lifetime after caller cancellation %s', async cancellationPhase => {
    const caller = new AbortController();
    const operation = new AbortController();
    const parent = { actionId: 'deployments.templates.instantiate', input: {
      mode: 'apply', serverId: 'home', machineId: 'machine', projectSourceId: 'source',
      templateRef: { sourceId: 'builtin:apps', itemId: 'app', version: '1',
        ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
      environment: { kind: 'create', name: 'App', requestKey: 'create-app', protection: 'nonProduction',
        purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'machine' },
      target: { kind: 'new', installationId: 'installation' }, destination: { kind: 'stored' }, bindings: [],
      deploy: { requestKey: 'deploy-app' },
    } };
    const child = { action: 'deployments.deploy' as const, role: 'deploy', input: {
      serverId: 'home', environmentId: 'environment', expectedRevision: 3, requestKey: 'deploy-app',
      targetLinkId: 'link', expectedTargetLinkRevision: 4,
      contentArtifactId: 'definition', contentHeaderVersion: 1, contentBodyVersion: 1,
    } };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'root', binding: {
      serverIdentityId: 'home', accountId: 'member', custodianAccountId: 'member',
      authentication: { kind: 'account', tokenEpoch: 1 }, machineId: 'machine', installationId: 'installation',
      actionId: parent.actionId, requestId: 'request', requestEnvelopeDigest: 'A'.repeat(43),
      deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(parent.actionId, parent.input),
      target: { kind: 'machine', machineId: 'machine' },
    } });
    const ingressRequests: unknown[] = [];
    const ownedRequests: unknown[] = [];
    const makeHttp = (signal: AbortSignal, requests: unknown[]) => ({
      accountId: 'member', serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.test',
      isCurrent: async () => !signal.aborted,
      createRequestHeaders: async (request: unknown) => {
        if (signal.aborted) return null;
        requests.push(request);
        return { Authorization: 'fixture' };
      },
    });
    Object.defineProperty(authorization, 'requesterHttpProjection', { value: makeHttp(caller.signal, ingressRequests) });
    const request = { effectActionId: child.action, method: 'POST', path: '/v1/deployments/environments/environment/transition' };
    const expectedProof = { actionId: child.action, role: child.role, input: child.input,
      inputDigest: computeActionInputApprovalDigestV1(child.action, child.input) };
    let entered = false;
    const executor = createActionExecutor({ actionAutomations: createEmptyActionAutomationPortV1(),
      resolveEnvironmentApprovalScope: async () => ({ scope: { kind: 'environment', environmentId: 'environment' } }),
      prepareDeploymentAction: async () => ({ input: child.input, preview: {} }),
      // The host operation and native effect are process boundaries; the real
      // executor reentry, private issuer and HTTP child projection stay intact.
      runActionOperation: async admitted => {
        const retained = { ...authorization };
        Object.defineProperty(retained, 'requesterHttpProjection', { value: makeHttp(operation.signal, ownedRequests) });
        if (cancellationPhase === 'before reentry') caller.abort();
        return admitted.execute({ ...admitted.context, signal: operation.signal,
          externalActionExecutionAuthorization: retained,
          operationAcceptance: { operationId: 'owned-child', actionId: admitted.actionId, accept() {} } });
      },
      deploymentAction: async (_actionId, _input, context) => {
        entered = true;
        expect(context.signal).toBe(operation.signal);
        caller.abort();
        expect(issuer.readHostAdmittedReviewedRootV1(context)).toEqual(parent);
        expect(issuer.readHostAdmittedReviewedChildV1(context)).toEqual(expectedProof);
        const http = context.externalActionExecutionAuthorization?.requesterHttpProjection;
        expect(await http?.createRequestHeaders(request)).toEqual({ Authorization: 'fixture' });
        expect(ownedRequests).toEqual([{ ...request, reviewedChild: {
          actionId: child.action, role: child.role, inputDigest: expectedProof.inputDigest,
        } }]);
        expect(ingressRequests).toEqual([]);
        operation.abort();
        expect(issuer.readHostAdmittedReviewedChildV1(context)).toBeNull();
        expect(await http?.createRequestHeaders(request)).toBeNull();
        return { ok: true, environmentId: 'environment', revision: 4, kind: 'pending', actionOperationId: 'owned-child' };
      },
    });
    const rootContext: ActionExecutorContext = { surface: 'cli', authority: 'present_user',
      actionCaller: { kind: 'host' }, serverId: 'home', runtimeAccountId: 'member', signal: caller.signal,
      externalActionExecutionAuthorization: authorization, externalActionTarget: authorization.binding.target,
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'deployments.deploy': ['cli'] } }) };
    const port = issuer.createHostReviewedChildPortV1({ actionId: parent.actionId, input: parent.input,
      context: rootContext, plan: { children: [child] }, reviewAdmitted: true,
      policies: [{ action: child.action, role: child.role, surface: 'cli' }],
      execute: (input, context, actionId) => executor.execute(actionId, input, context) });
    const result = await port.invoke(child);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { ok: true, kind: 'pending', actionOperationId: 'owned-child' } });
    expect(entered).toBe(true);
    expect(await port.invoke(child)).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
  });

  it.each(['template.instantiate', 'deployments.prepare', 'discussion.second_opinion.start'] as const)('retains the admitted %s root while its Session readiness leaf awaits ordinary admission', async rootActionId => {
    const requests: unknown[] = [];
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'root', binding: {
      serverIdentityId: 'home', accountId: 'member', principalId: 'member', credentialId: 'credential',
      grant: API_TOKEN_FULL_GRANT_V1, custodianAccountId: 'owner', machineId: 'machine', installationId: 'installation',
      actionId: rootActionId, requestId: 'request', requestEnvelopeDigest: 'A'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' }, admittedMachineRole: 'use',
      ...(rootActionId === 'deployments.prepare' ? { deploymentPreparationAdmission: {
        operation: 'prepare', source: { id: 'source', revision: 1 }, workspace: { kind: 'workspace-ref', id: 'workspace' },
      } } : {}),
    } });
    Object.defineProperty(authorization, 'requesterHttpProjection', { value: {
      createRequestHeaders: async (request: unknown) => { requests.push(request); return { Authorization: 'fixture' }; },
    } });
    const context: ActionExecutorContext = { runtimeAccountId: 'member',
      externalActionExecutionAuthorization: authorization, externalActionTarget: authorization.binding.target };
    const parent = { actionId: rootActionId, input: { machineId: 'machine' } };
    const spawnInput = { machineId: 'machine' };
    const inventory = SESSION_AGENT_READINESS_CHILDREN_V1.inventory;
    const inventoryInput = { machineId: 'machine', agentId: 'codex' };
    await issuer.invokeHostReviewedChildV1({ context, parent,
      child: { action: 'session.spawn_new', role: 'create-session', input: spawnInput },
      admittedReview: { action: 'session.spawn_new', role: 'create-session', surface: 'cli' },
      execute: async (_input, spawnContext) => issuer.invokeHostReviewedChildV1({ context: spawnContext,
        parent: { actionId: 'session.spawn_new', input: spawnInput }, child: { ...inventory, input: inventoryInput },
        execute: async (_input, inventoryContext) => {
          expect(issuer.readHostAdmittedReviewedRootV1(inventoryContext)).toEqual(parent);
          const admitted = inventoryContext;
          expect(issuer.readHostAdmittedReviewedChildV1(admitted)).toEqual({ actionId: inventory.action,
            role: inventory.role, input: inventoryInput,
            inputDigest: computeActionInputApprovalDigestV1(inventory.action, inventoryInput) });
          expect(issuer.readHostAdmittedReviewedRootV1(admitted)).toEqual(parent);
          const leaf = issuer.readHostAdmittedReviewedChildV1(admitted) ?? undefined;
          expect(readSessionAgentReadinessChildActionV1(authorization.binding, leaf)).toBe(inventory.action);
          expect(readOriginalActionEnvelopeMachineRpcKindV1({ machineId: 'machine',
            method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
            envelope: { v: 1, requestId: 'request', target: authorization.binding.target, input: parent.input },
            execution: { v: 1, authorization, effectActionId: inventory.action,
              target: authorization.binding.target, installationId: 'installation', machineSignature: 'fixture', reviewedChild: leaf },
            params: { machineId: 'machine', selection: 'agents' },
          })).toBe('child');
          expect(readSessionAgentReadinessChildActionV1({ ...authorization.binding, actionId: 'template.updates.apply' }, leaf)).toBeNull();
          expect(readSessionAgentReadinessChildActionV1(authorization.binding, leaf,
            { machineId: 'different', installationId: 'installation' })).toBeNull();
          const projection = admitted?.externalActionExecutionAuthorization?.requesterHttpProjection;
          expect(projection).toBeDefined();
          await projection?.createRequestHeaders({ effectActionId: inventory.action, method: 'GET', path: '/v1/machines/machine' });
          expect(requests).toEqual([{ effectActionId: inventory.action, method: 'GET', path: '/v1/machines/machine',
            reviewedChild: { actionId: inventory.action, role: inventory.role,
              inputDigest: computeActionInputApprovalDigestV1(inventory.action, inventoryInput) } }]);
          expect(issuer.readHostAdmittedReviewedRootV1({ ...inventoryContext,
            externalActionExecutionAuthorization: { ...authorization, binding: { ...authorization.binding, actionId: 'machines.agents.list' } },
          })).toBeNull();
          expect(issuer.retainHostReviewedChildAdmissionV1(inventoryContext, inventory.action,
            { ...inventoryInput, machineId: 'different' })).toBeUndefined();
          expect(issuer.readHostAdmittedReviewedChildV1(inventoryContext)).toEqual(leaf);
          return { ok: true, result: null };
        } }).then(async result => {
          const reboundRequests: unknown[] = [];
          const reboundAuthorization = { ...authorization, token: 'independently-bound-root' };
          Object.defineProperty(reboundAuthorization, 'requesterHttpProjection', { value: {
            createRequestHeaders: async (request: unknown) => { reboundRequests.push(request); return { Authorization: 'rebound' }; },
          } });
          await issuer.invokeHostReviewedChildV1({ context: { ...spawnContext,
            externalActionExecutionAuthorization: reboundAuthorization },
            parent: { actionId: 'session.spawn_new', input: spawnInput }, child: { ...inventory, input: inventoryInput },
            execute: async (_input, pendingContext) => {
              const admitted = issuer.retainHostReviewedChildAdmissionV1(pendingContext, inventory.action, inventoryInput);
              await admitted?.externalActionExecutionAuthorization?.requesterHttpProjection?.createRequestHeaders({
                effectActionId: inventory.action, method: 'GET', path: '/v1/machines/machine',
              });
              expect(reboundRequests).toHaveLength(1);
              expect(requests).toHaveLength(1);
              return { ok: true, result: null };
            } });
          return result;
        }),
    });
  });

  it('retains the exact accepted operand without admitting a serialized or different child', async () => {
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'root', binding: {
      serverIdentityId: 'home', accountId: 'member', principalId: 'member', credentialId: 'credential',
      grant: API_TOKEN_FULL_GRANT_V1, custodianAccountId: 'owner',
      machineId: 'machine', installationId: 'installation', actionId: 'session.spawn_new',
      requestId: 'request', requestEnvelopeDigest: 'A'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' }, admittedMachineRole: 'use',
    } });
    const context: ActionExecutorContext = { runtimeAccountId: 'member',
      externalActionExecutionAuthorization: authorization, externalActionTarget: authorization.binding.target };
    const child = SESSION_AGENT_READINESS_CHILDREN_V1.acquire;
    const input = { machineId: 'machine', agentId: 'codex', intent: 'install' };
    await issuer.invokeHostReviewedChildV1({ context,
      parent: { actionId: 'session.spawn_new', input: { machineId: 'machine' } },
      child: { ...child, input }, execute: async (_input, childContext) => {
        expect(issuer.readHostAdmittedReviewedChildV1(childContext)).toBeNull();
        const retain: unknown = Reflect.get(issuer, 'retainHostReviewedChildAdmissionV1');
        if (typeof retain !== 'function') throw new Error('ordinary accepted child admission is not retained');
        const admitted: ActionExecutorContext | undefined = retain(childContext, child.action, input);
        expect(issuer.readHostAdmittedReviewedChildV1(admitted)).toEqual({ actionId: child.action,
          role: child.role, input, inputDigest: computeActionInputApprovalDigestV1(child.action, input) });
        expect(retain(childContext, child.action, { ...input, agentId: 'claude' })).toBeUndefined();
        expect(retain(childContext, child.action, { ...input, agentId: 'claude' }, input)).toBeUndefined();
        expect(retain(context, child.action, input)).toBeUndefined();
        expect(retain({ ...childContext, externalActionExecutionAuthorization: {
          ...authorization, binding: { ...authorization.binding, actionId: 'machines.agents.list' },
        } }, child.action, input)).toBeUndefined();
        expect(issuer.readHostAdmittedReviewedChildV1(childContext)).toBeNull();
        return { ok: true, result: null };
      } });
  });

  it('retains backup.bindings effectActionId and reviewedChild on GET artifact recipient-preparation reads under deployments.backups.configure', async () => {
    const requests: Array<{ effectActionId?: string; method?: string; path?: string; reviewedChild?: unknown }> = [];
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'root', binding: {
      serverIdentityId: 'home', accountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 }, custodianAccountId: 'owner',
      machineId: 'machine', installationId: 'installation', environmentId: 'env-1', actionId: 'deployments.backups.configure',
      requestId: 'backup-req', requestEnvelopeDigest: 'B'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' },
      deploymentNativeAdmission: {
        kind: 'backupConfigure', actionId: 'deployments.backups.configure', environmentId: 'env-1',
        expectedRevision: 13, intent: 'initializeAndSave', inputDigest: 'C'.repeat(43),
      },
      deploymentReviewedChildPlan: [
        { action: 'deployments.bindings.set', role: 'backup.bindings', access: 'write' },
      ],
    } });
    Object.defineProperty(authorization, 'requesterHttpProjection', { value: {
      accountId: 'owner', serverIdentityId: 'home', accountEncryptionMode: 'e2ee', isCurrent: async () => true,
      createRequestHeaders: async (request: { effectActionId?: string; method?: string; path?: string; reviewedChild?: unknown }) => {
        requests.push(request);
        return { Authorization: 'signed-child' };
      },
    } });
    const context: ActionExecutorContext = {
      runtimeAccountId: 'owner',
      externalActionExecutionAuthorization: authorization,
      externalActionTarget: authorization.binding.target,
    };
    const bindingsInput = { serverId: 'home', environmentId: 'env-1', expectedRevision: 14, set: [], remove: [] };
    await issuer.invokeHostReviewedChildV1({
      context,
      parent: { actionId: 'deployments.backups.configure', input: { serverId: 'home', environmentId: 'env-1' } },
      child: { action: 'deployments.bindings.set', role: 'backup.bindings', input: bindingsInput },
      admittedReview: { action: 'deployments.bindings.set', role: 'backup.bindings', surface: 'cli' },
      execute: async (_input, childContext) => {
        await childContext.externalActionExecutionAuthorization?.requesterHttpProjection?.createRequestHeaders({
          effectActionId: 'deployments.bindings.set', method: 'GET', path: '/v1/artifacts/bindings-candidate-1',
        });
        await childContext.externalActionExecutionAuthorization?.requesterHttpProjection?.createRequestHeaders({
          effectActionId: 'deployments.bindings.set', method: 'GET', path: '/v1/artifacts/bindings-candidate-1/access/recipients',
        });
        return { ok: true, result: null };
      },
    });
    expect(requests).toHaveLength(2);
    for (const req of requests) {
      expect(req.effectActionId).toBe('deployments.bindings.set');
      expect(req.reviewedChild).toMatchObject({ actionId: 'deployments.bindings.set', role: 'backup.bindings' });
    }
  });
});
