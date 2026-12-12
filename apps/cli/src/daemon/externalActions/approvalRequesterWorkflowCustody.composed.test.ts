import fastify from 'fastify';
import nacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1, createDeploymentCandidatePublicationV1, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { resolveApprovalExecutionOriginV1 } from '@happier-dev/protocol/actions/executor/approvalOrigins';
import { computeExternalActionRequestEnvelopeDigestV1, signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { type ApprovalExecutionOriginV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { configuration } from '@/configuration';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { admitRequesterAccountActionContext, prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readRequesterAccountActionContext, resolveRequesterSavedSecretActionCustody } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { decodeStoredCredentials, encodeRequesterCredentials, type StoredCredentials } from '@/persistence';
import { projectExternalActionRequesterInvocationV1, sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { createDaemonApprovalExecutionAuthorizationPreparer } from './approvalExecutionAuthorization';
import { createDaemonApprovalExecutionOriginCurrentness, createDaemonExternalActionTargetResolver } from './daemonExternalActionTargetResolver';
import { invokeHostReviewedChildV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { isHostRequesterUnrestrictedOwner, selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { acquireWorkflowApprovalRequester, retainWorkflowRequesterCredentials } from '@/daemon/workflows/requesterCustody';

it.each([
  { sealed: false, mode: 'plain' as const, workflow: true },
  { sealed: true, mode: 'plain' as const, workflow: true },
  { sealed: true, mode: 'e2ee' as const, workflow: true },
  { sealed: true, mode: 'plain' as const, workflow: false },
  { sealed: true, mode: 'e2ee' as const, workflow: true, switchedForeign: true },
])('a stored root retains original custody without borrowing the deciding Account ($mode, sealed=$sealed, workflow=$workflow, switched=$switchedForeign)', async ({ sealed, mode, workflow, switchedForeign }) => {
  await withConfiguredDaemonTestHome({ prefix: 'workflow-approval-custody-' }, async () => {
    const app = fastify();
    const requests: string[] = [];
    app.addHook('onRequest', async request => { requests.push(request.url); });
    const endpoint = 'http://workflow-approval-custody.test';
    const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
    const channel = await createRequesterCurrentnessSocketHarness();
    const accountId = switchedForeign ? 'guest' : 'owner';
    const decidingAccountId = 'owner';
    const homeId = 'srv_workflow';
    const machineId = 'workflow-machine';
    const encryption = mode === 'plain' ? null : { type: 'legacy' as const, secret: nacl.randomBytes(32) };
    const credentials: StoredCredentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption };
    const features = registerAccountHomeHttp(app, { accountId, serverId: homeId, settings: {}, encryptionMode: mode });
    if (encryption) {
      const content = { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings',
        material: encryption, payload: {}, randomBytes: nacl.randomBytes }) };
      app.addHook('preSerialization', async (request, _reply, payload) => request.url === '/v2/account/settings'
        ? { content, version: 1 } : payload);
    }
    app.get('/v1/features', async () => ({ ...features, capabilities: { ...features.capabilities,
      encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: mode } } }));
    const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async resource => {
      const url = new URL(resource instanceof Request ? resource.url : String(resource));
      if (url.origin !== endpoint) throw new Error('Unexpected Home');
      const response = await app.inject({ method: 'GET', url: `${url.pathname}${url.search}` });
      return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
    });
    const installation = await readOrCreateInstallationIdentity();
    const target = { kind: 'machine' as const, machineId };
    const requestId = switchedForeign ? 'workflow-run/deploy/0' : 'workflow-request';
    const actionId = 'deployments.deploy';
    const authentication = { kind: 'account' as const, tokenEpoch: 1 };
    const transportMaterial = switchedForeign ? { type: 'dataKey' as const, machineKey: nacl.randomBytes(32) } : undefined;
    const deployInput = { serverId: homeId, environmentId: 'staging', targetLinkId: 'runtime', expectedRevision: 1,
      expectedTargetLinkRevision: 1, requestKey: requestId,
      contentArtifactId: 'prepared-candidate', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const envelope = transportMaterial ? sealExternalActionRequestV2({ input: deployInput, writePolicy: 'invocation',
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      material: transportMaterial, randomBytes: nacl.randomBytes,
      binding: { serverIdentityId: homeId, accountId, actionId, requestId, target, authentication } })
      : { v: 1 as const, requestId, target, input: {} };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'workflow-root', binding: {
      serverIdentityId: homeId, accountId, custodianAccountId: decidingAccountId,
      authentication, accountEncryptionMode: mode,
      actionId, requestId: envelope.requestId, machineId,
      installationId: installation.installationId, target, admittedMachineRole: 'manage',
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      ...(switchedForeign ? { environmentId: deployInput.environmentId, deploymentCandidatePublication: createDeploymentCandidatePublicationV1({
        serverIdentityId: homeId, accountId, authentication, actionId, requestId, target,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        environmentId: deployInput.environmentId, source: { id: 'source', revision: 1 },
      }) } : {}),
      ...(workflow ? { workflowActionOrigin: { runId: 'workflow-run', requestId: envelope.requestId } } : {}),
      ...('machineRuntimeDemand' in envelope && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
    } });
    const binding = authorization.binding;
    if (!('authentication' in binding)) throw new Error('Expected an Account root');
    app.post(bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId), async () => ({ ok: true }));
    // HTTP and the installation filesystem are the only boundaries. The
    // requester admission, private projection and replay preparer stay real.
    let requester: Awaited<ReturnType<typeof admitRequesterAccountActionContext>> | undefined;
    let workflowRequester: Awaited<ReturnType<typeof admitRequesterAccountActionContext>> | undefined;
    let disposePrepared: (() => void | Promise<void>) | undefined;
    try {
      requester = await runWithServerHttpBaseUrl(endpoint, () => admitRequesterAccountActionContext({ authorization: {
        ...authorization, binding: { ...binding, workflowActionOrigin: undefined },
      }, credentials, serverId: configuration.activeServerId, serverIdentityId: homeId,
        serverHttpBaseUrl: endpoint, isCurrent: async () => true })).catch(error => {
          throw new Error(`Requester fixture failed after ${JSON.stringify(requests)}`, { cause: error });
        });
      expect(requester).not.toBeNull();
      if (!requester) throw new Error('Requester admission unavailable');
      const invocation = switchedForeign ? projectExternalActionRequesterInvocationV1({ actionId,
        account: { accountId, serverId: homeId }, target,
        context: { surface: 'agent', actionCaller: { kind: 'host' }, authority: 'account_automation' },
        requesterPolicy: { requestId, input: deployInput, settings: { v: 1, actions: {} }, settingsVersion: 1 },
      }) : null;
      if (switchedForeign && (!invocation || 'ok' in invocation)) throw new Error('Requester policy was not admitted');
      const settingsReadsBeforeInvocation = requests.filter(url => url === '/v2/account/settings').length;
      const carried = sealExternalActionRequesterAccountContextV1({ authorization, purpose: { kind: 'external_action' },
        credentials: encodeRequesterCredentials(credentials, { requesterAccountId: accountId, targetOwnerAccountId: decidingAccountId }),
        ...(transportMaterial ? { transportMaterial } : {}),
        ...(invocation && !('ok' in invocation) ? { invocation } : {}),
        installationPublicKey: Buffer.from(installation.publicKey, 'base64url'), randomBytes: nacl.randomBytes });
      if (sealed) workflowRequester = await runWithServerHttpBaseUrl(endpoint, () => admitRequesterAccountActionContext({
        authorization: carried, credentials, purpose: { kind: 'external_action' },
        ...(invocation && !('ok' in invocation) ? { invocation } : {}),
        serverId: configuration.activeServerId, serverIdentityId: homeId,
        serverHttpBaseUrl: endpoint, isCurrent: async () => true }));
      if (sealed && !workflowRequester) throw new Error('Workflow requester admission unavailable');
      if (switchedForeign && workflowRequester) {
        expect(workflowRequester.accountSettingsContext).toBeNull();
        expect(() => resolveRequesterSavedSecretActionCustody({
          authorization: workflowRequester.authorization, credentials,
        })).toThrow(expect.objectContaining({ errorCode: 'requester_account_material_unavailable',
          details: { requirement: 'saved_secret' }, effectAttempted: false }));
        expect(requests.filter(url => url === '/v2/account/settings')).toHaveLength(settingsReadsBeforeInvocation);
      }
      // The durable Ask keeps the original transport proof without its live requester ports.
      const stored = ExternalActionExecutionAuthorizationV1Schema.parse(JSON.parse(JSON.stringify(workflowRequester?.authorization ?? authorization)));
      if (switchedForeign) expect(stored.invocationTransportKey).toBeDefined();
      if (sealed && workflow && !switchedForeign) expect(stored.requesterAccountContext).toEqual(carried.requesterAccountContext);
      else expect(stored.requesterAccountContext).toBeUndefined();
      expect(JSON.stringify(stored)).not.toContain(credentials.token);
      const executor = createActionExecutor(createUnavailableActionTransportDeps());
      const prepare = createDaemonApprovalExecutionAuthorizationPreparer({ machineId,
        serverId: configuration.activeServerId, serverBaseUrl: endpoint,
        ...(switchedForeign ? {} : { requesterAccountContext: requester }), daemonWorkSignal: new AbortController().signal,
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId }),
        prepareRequesterAccountContext: request => prepareRequesterAccountActionContext({ authorization: request.authorization,
          purpose: { kind: 'external_action' }, machineId, installationId: installation.installationId,
          installationPrivateKey: Buffer.from(installation.privateKey, 'base64url'), serverId: configuration.activeServerId,
          serverIdentityId: homeId, serverHttpBaseUrl: endpoint, isCurrent: async () => true,
          // The installed ingress has already admitted this receiver's custody.
          isCustodyCurrent: async () => true,
          ownCredentials: credentials,
          createExecutor: () => executor }),
      });
      const prepared = await prepare({ authorization: stored, ...(transportMaterial ? { originalActionEnvelope: envelope } : {}) });
      disposePrepared = prepared?.dispose;
      expect(prepared?.authorization).toMatchObject({ token: authorization.token, binding });
      if (sealed && workflow && !switchedForeign) expect(prepared?.authorization.requesterAccountContext).toEqual(carried.requesterAccountContext);
      else expect(prepared?.authorization.requesterAccountContext).toBeUndefined();
      if (!switchedForeign) {
        const expected = decodeStoredCredentials(encodeRequesterCredentials(credentials))!;
        expect(readRequesterAccountActionContext(prepared?.authorization)?.credentials)
          .toMatchObject({ token: expected.token, encryption: expected.encryption });
      } else expect(readRequesterAccountActionContext(prepared?.authorization)).toBeNull();
      if (!prepared) throw new Error('Expected replay authorization');
      if (switchedForeign) {
        const caller = { kind: 'workflowRun', runId: 'workflow-run',
          authorization: { admittedPermissionCeiling: 'read-only', principal: { kind: 'session', sessionId: 'guest-session' } } } as const;
        const retained = resolveApprovalExecutionOriginV1({ actionId, input: deployInput, targetSessionId: null,
          context: { actionRequestId: requestId, runtimeAccountId: accountId,
            serverId: configuration.activeServerId, serverIdentityId: homeId,
            authority: 'account_automation', surface: 'agent', externalActionTarget: target,
            callerPermissionMode: 'read-only', actionCaller: caller,
            externalActionExecutionAuthorization: stored, originalActionEnvelope: envelope,
            signExternalActionApprovalInput: ({ actionId, input, target }) => signExternalActionApprovalInputV1({
              authorizationToken: stored.token, actionId, input, target, privateKey: installation.privateKey,
            }),
          },
        });
        if (!retained.ok) throw new Error(JSON.stringify(retained));
        const approvalOrigin: ApprovalExecutionOriginV1 = retained.origin;
        const isCurrent = createDaemonApprovalExecutionOriginCurrentness({ accountId: decidingAccountId, machineId,
          serverId: configuration.activeServerId,
          resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId }),
          resolveTarget: createDaemonExternalActionTargetResolver({ credentials }),
          isAccountCurrent: async () => true, listAccountApiTokens: async () => ({ tokens: [] }),
          externalActionMachinePublicKey: installation.publicKey,
          verifyExternalExecutionAuthorization: args => verifyExternalActionExecutionAuthorizationCurrent({ ...args,
            privateKey: installation.privateKey, installationId: installation.installationId, serverHttpBaseUrl: endpoint }),
        });
        const reasons: string[] = [];
        expect(await isCurrent({ origin: approvalOrigin, actionInput: deployInput, reportStale: reason => reasons.push(reason) })).toBe(true);
        expect(await isCurrent({ origin: { ...approvalOrigin, accountId: 'third-person' }, actionInput: deployInput,
          reportStale: reason => reasons.push(reason) })).toBe(false);
        expect(await isCurrent({ origin: { ...approvalOrigin, caller: { ...caller, authorization: { ...caller.authorization,
          principal: { kind: 'session', sessionId: 'edited-session' } } } }, actionInput: deployInput,
          reportStale: reason => reasons.push(reason) })).toBe(false);
        expect(reasons).toEqual(['credential_changed', 'credential_changed']);
        expect(await prepare({ authorization: { ...stored, binding: { ...stored.binding, accountId: 'third-person' } },
          originalActionEnvelope: envelope })).toBeNull();
        const identity = selectHostRequesterExecutionIdentity({ actionContext: { authority: 'account_automation',
          runtimeAccountId: decidingAccountId, executionRunWorkflowRunId: 'workflow-run',
          actionCaller: approvalOrigin.caller, externalActionExecutionAuthorization: prepared.authorization },
          hostHomeServerIdentityId: homeId, hostCustodianAccountId: decidingAccountId,
          hostExecutionTarget: { machineId, installationId: installation.installationId } });
        expect(identity).toMatchObject({ kind: 'isolated', requester: { accountId }, separationRequired: true });
        expect(isHostRequesterUnrestrictedOwner(identity)).toBe(false);
        return;
      }
      const action = { pluginId: 'acme.external', localId: 'upload' };
      // The durable root above has no private ports. Its real replay preparer
      // restores original ingress before the reviewed child wraps HTTP custody.
      await invokeHostReviewedChildV1({ parent: { actionId: 'deployments.deploy', input: {} },
        context: { authority: 'account_automation', surface: 'cli', runtimeAccountId: accountId,
          actionCaller: { kind: 'host' }, externalActionTarget: target,
          externalActionExecutionAuthorization: prepared.authorization },
        child: { action, role: 'uploadDeploy', input: {} }, admittedReview: { action, role: 'uploadDeploy', surface: 'cli' },
        execute: async (_input, context) => {
          const identity = selectHostRequesterExecutionIdentity({ actionContext: context,
            hostHomeServerIdentityId: homeId, hostCustodianAccountId: accountId,
            hostExecutionTarget: { machineId, installationId: installation.installationId } });
          expect(identity).toMatchObject({ kind: 'isolated', separationRequired: false, accountAutomation: true });
          expect(isHostRequesterUnrestrictedOwner(identity)).toBe(true);
          return { ok: true, result: null };
        } });
    } finally { await disposePrepared?.(); await workflowRequester?.dispose(); await requester?.dispose(); await channel.close(); fetchBoundary.mockRestore(); restore(); await app.close(); }
  });
});

it.each(['session', 'host'] as const)('replays a guest %s-principal Workflow Ask with its own Run requester custody, never the installed Account', async principalKind => {
  await withConfiguredDaemonTestHome({ prefix: 'workflow-approval-guest-replay-' }, async () => {
    const app = fastify();
    const endpoint = 'http://workflow-approval-guest-replay.test';
    const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
    const channel = await createRequesterCurrentnessSocketHarness();
    const homeId = 'srv_workflow';
    const machineId = 'shared-machine';
    // HTTP is the only boundary: the Run's retained custody belongs to the guest.
    registerAccountHomeHttp(app, { accountId: 'guest', serverId: homeId });
    app.get('/v1/machines/:machineId/access', async () => {
      const custodian = { accountId: 'owner', displayName: 'Machine owner' };
      return { machineId, custodian, access: { custodian, role: 'use', resourceMode: 'plain',
        accessState: 'ready', effectiveAccessClass: 'full' }, canManage: false, grants: [], ownDirectGrant: false, ownAccessSources: [] };
    });
    const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async resource => {
      const url = new URL(resource instanceof Request ? resource.url : String(resource));
      if (url.origin !== endpoint) throw new Error('Unexpected Home');
      const response = await app.inject({ method: 'GET', url: `${url.pathname}${url.search}` });
      return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
    });
    const installation = await readOrCreateInstallationIdentity();
    const runId = 'guest-workflow-run';
    const attribution = { serverId: configuration.activeServerId, accountId: 'guest', machineId,
      installationId: installation.installationId };
    const credentials: StoredCredentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'guest' })).toString('base64url')}.signature`,
      encryption: null };
    const admitted = (accountId: string) => ({ serverId: configuration.activeServerId, homeServerIdentityId: homeId,
      accountId, machineId, runId, requestId: 'guest-request', principal: principalKind === 'host' ? 'host' as const : 'requester' as const });
    const acquire = (accountId: string) => runWithServerHttpBaseUrl(endpoint, () => acquireWorkflowApprovalRequester({
      requester: admitted(accountId), serverHttpBaseUrl: endpoint, happyHomeDir: configuration.happyHomeDir,
      installationId: installation.installationId }));
    let replay: Awaited<ReturnType<typeof acquireWorkflowApprovalRequester>> = null;
    try {
      await app.ready();
      await retainWorkflowRequesterCredentials({ scopeId: runId, credentials, attribution, happyHomeDir: configuration.happyHomeDir,
        homeServerIdentityId: homeId, fromRunClaim: true,
        machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'owner', role: 'use' } });
      // Cross-person refusal: neither the installed owner nor another person can reopen the guest's Run custody.
      expect(await acquire('owner')).toBeNull();
      expect(await acquire('mallory')).toBeNull();

      replay = await acquire('guest');
      expect(replay?.context).toMatchObject({ executionRunWorkflowRunId: runId, actionRequestId: 'guest-request',
        machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'owner', role: 'use', machineId,
          installationId: installation.installationId },
        requesterWorkAttributionV1: attribution });
      expect(replay?.context.requesterSessionBootstrap).toBeDefined();
      expect(replay?.context.admittedHostWorkflowRequester !== undefined).toBe(principalKind === 'host');
      if (!replay) throw new Error('Expected guest replay custody');
      // The receiving authorizer selects the requester from this custody: the guest stays separated
      // from the installed owner Account on the shared Machine.
      const identity = selectHostRequesterExecutionIdentity({ actionContext: { authority: 'account_automation',
        machineAdmission: replay.context.machineAdmission, requesterSessionBootstrap: replay.context.requesterSessionBootstrap,
        verifyMachineAdmissionCurrent: replay.context.verifyMachineAdmissionCurrent,
        localActionContext: { authority: 'account_automation', actionCaller: { kind: 'workflowRun', runId,
          authorization: { admittedPermissionCeiling: 'read-only', principal: principalKind === 'host'
            ? { kind: 'host' } : { kind: 'session', sessionId: 'guest-session' } } } } },
        hostHomeServerIdentityId: homeId, hostCustodianAccountId: 'owner',
        hostExecutionTarget: { machineId, installationId: installation.installationId } });
      expect(identity).toMatchObject({ kind: 'isolated', requester: { accountId: 'guest' }, separationRequired: true });
      expect(isHostRequesterUnrestrictedOwner(identity)).toBe(false);
    } finally { await replay?.release(); await channel.close(); fetchBoundary.mockRestore(); restore(); await app.close(); }
  });
});
