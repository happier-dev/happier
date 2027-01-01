import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { createRequesterHopAccount, createRequesterHopFixture } from '@/testkit/auth/requesterHop';
import fastify from 'fastify';
import nacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1, createDeploymentCandidatePublicationV1, EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { AccountSettingsSchema } from '@happier-dev/protocol';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentBindingsSetInputV1Schema } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { normalizeActionExecuteResult, projectCliActionFailure } from '@/cli/commands/session/shared/normalizeActionExecuteResult';
import { createPrepareDeploymentBindingsForHost } from '@/deployments/secrets/prepareDeploymentBindingsForHost';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveApprovalExecutionOriginV1 } from '@happier-dev/protocol/actions/executor/approvalOrigins';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { type ApprovalExecutionOriginV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { projectExternalActionRequesterHttpAuthorization, resolveExternalActionRequesterServerRequestHeaders, verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { configuration } from '@/configuration';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { admitRequesterAccountActionContext, prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { decodeStoredCredentials, encodeRequesterCredentials, writeStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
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
import { acquireWorkflowApprovalRequester, acquireWorkflowRequesterCredentials, retainWorkflowRequesterCredentials, retireWorkflowRequesterCredentials } from '@/daemon/workflows/requesterCustody';
import { createMachineAccessReadFixture } from '@/daemon/workflows/machineAccessRead.testkit';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createMachineRebootAction } from '@/daemon/lifecycle/machineReboot';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { resolveSessionMetadataCryptoFromCredentials } from '@/session/transport/encryption/sessionEncryptionContext';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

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
    const credentials: StoredCredentials = createRequesterHopAccount({ accountId, encryption }).credentials;
    const features = registerAccountHomeHttp(app, { accountId, serverId: homeId, settings: {}, encryptionMode: mode });
    let settingsVersion = 1;
    let guestSettings = {};
    if (encryption) {
      app.addHook('preSerialization', async (request, _reply, payload) => {
        if (request.url === '/v2/account/settings') {
          const content = { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings',
            material: encryption, payload: guestSettings, randomBytes: nacl.randomBytes,
          }) };
          return { content, version: settingsVersion };
        }
        if (request.url.split('?')[0] === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) {
          return { ...AccountEncryptionCurrentnessResponseSchema.parse(payload), settingsVersion };
        }
        return payload;
      });
    }
    app.get('/v1/features', async () => ({ ...features, capabilities: { ...features.capabilities,
      encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: mode } } }));
    const environmentPath = '/v1/deployments/environments/staging';
    app.get(environmentPath, async (request, reply) => {
      if (request.headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER] !== DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1
        || request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] !== `bindings-settings-${settingsVersion}`) {
        return reply.code(403).send({ error: 'action_forbidden' });
      }
      const environment = createDeploymentEnvironmentHeaderV1({
        id: 'staging', serverId: homeId, revision: 1, owner: { kind: 'account', accountId }, createdByAccountId: accountId,
      });
      return { ok: true, environment, targetLinks: [] };
    });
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
    app.post(bindExternalActionExecutionAuthorizationVerifyHttpPathV1(DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1), async () => ({ ok: true }));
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
        credentials: await encodeRequesterCredentials(credentials), accountProofKeys: resolveAccountProofKeys(credentials),
        ...(transportMaterial ? { transportMaterial } : {}),
        ...(invocation && !('ok' in invocation) ? { invocation } : {}),
        ...await readOwnInstallationRecipient(installation), randomBytes: nacl.randomBytes });
      if (sealed) workflowRequester = await runWithServerHttpBaseUrl(endpoint, () => admitRequesterAccountActionContext({
        authorization: carried, credentials, purpose: { kind: 'external_action' },
        ...(invocation && !('ok' in invocation) ? { invocation } : {}),
        serverId: configuration.activeServerId, serverIdentityId: homeId,
        serverHttpBaseUrl: endpoint, isCurrent: async () => true }));
      if (sealed && !workflowRequester) throw new Error('Workflow requester admission unavailable');
      if (switchedForeign && workflowRequester) {
        expect(workflowRequester.accountSettingsContext).toBeNull();
        expect(requests.filter(url => url === '/v2/account/settings')).toHaveLength(settingsReadsBeforeInvocation);
      }
      // The durable Ask keeps the original transport proof without its live requester ports.
      const stored = ExternalActionExecutionAuthorizationV1Schema.parse(JSON.parse(JSON.stringify(workflowRequester?.authorization ?? authorization)));
      if (switchedForeign) expect(stored.invocationTransportKey).toBeDefined();
      if (sealed && workflow && !switchedForeign) expect(stored.requesterAccountContext).toEqual(carried.requesterAccountContext);
      else expect(stored.requesterAccountContext).toBeUndefined();
      expect(JSON.stringify(stored)).not.toContain(credentials.token);
      const executor = createActionExecutor(createUnavailableActionTransportDeps());
      const prepare = createDaemonApprovalExecutionAuthorizationPreparer({ receivingCustody: testAccountActionCustody, machineId,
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
        const wireCredentials = decodeStoredCredentials(await encodeRequesterCredentials(credentials));
        expect(wireCredentials?.encryption).toBeNull();
        const localCredentials = readRequesterAccountActionContext(prepared?.authorization)?.credentials;
        expect(localCredentials?.token).toBe(credentials.token);
        if (encryption) expect(localCredentials?.encryption).toMatchObject({ type: 'dataKey' });
        else expect(localCredentials?.encryption).toBeNull();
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
          externalActionMachinePublicKey: readInstallationMlDsa65PublicKey(installation),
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

        if (!transportMaterial) throw new Error('Expected the guest Machine transport');
        const installedCredentials: StoredCredentials = {
          token: createRequesterHopAccount({ accountId: decidingAccountId }).credentials.token,
          encryption: null,
        };
        const installedSettings = createInvocationSavedSecretOperationContextV1({
          credentials: installedCredentials, serverHttpBaseUrl: endpoint, isCurrent: async () => true,
          snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 1,
            loadedAtMs: 1, scopeKey: resolveAccountSettingsScopeKey({ token: installedCredentials.token }), settingsSecretsReadKeys: [] },
        });
        const prepareBindings = createPrepareDeploymentBindingsForHost({
          credentials: installedCredentials, savedSecretOperationContext: installedSettings,
          serverId: homeId, serverHttpBaseUrl: endpoint, machineId,
          resolveRequestHeaders: (context, effectActionId, request) => resolveExternalActionRequesterServerRequestHeaders({
            ...request, context, effectActionId, serverHttpBaseUrl: endpoint,
          }),
        });
        const bindingAction = DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1;
        const bindingInput = DeploymentBindingsSetInputV1Schema.parse({
          serverId: homeId, environmentId: 'staging', expectedRevision: 1, remove: [],
          set: [{ purpose: 'variable', name: 'API_TOKEN', phase: 'runtime',
            source: { kind: 'secret', ref: formatSharedSavedSecretRefV1('guest-secret'), resourceRevision: 1 } }],
        });
        const attemptBinding = async (version: number) => {
          const bindingRequestId = `bindings-settings-${version}`;
          const invocationContext = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
          const bindingEnvelope = sealExternalActionRequestV2({
            input: bindingInput, writePolicy: 'invocation', projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            material: transportMaterial, randomBytes: nacl.randomBytes,
            binding: { serverIdentityId: homeId, accountId, actionId: bindingAction, requestId: bindingRequestId, target, authentication },
          });
          const root = ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1, token: bindingRequestId, binding: { serverIdentityId: homeId, accountId, custodianAccountId: decidingAccountId,
              authentication, accountEncryptionMode: mode, actionId: bindingAction, requestId: bindingRequestId,
              machineId, installationId: installation.installationId, target, admittedMachineRole: 'manage',
              environmentId: bindingInput.environmentId,
              requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(bindingEnvelope),
              ...(bindingEnvelope.machineRuntimeDemand ? { machineRuntimeDemand: bindingEnvelope.machineRuntimeDemand } : {}) },
          });
          const client = await runWithServerHttpBaseUrl(endpoint, () => admitRequesterAccountActionContext({
            authorization: root, credentials, serverId: configuration.activeServerId, serverIdentityId: homeId,
            serverHttpBaseUrl: endpoint, isCurrent: async () => true,
          }));
          if (!client) throw new Error('Expected guest requester custody');
          try {
            const settings = client.accountSettingsContext;
            expect(settings?.settingsVersion).toBe(version);
            if (!settings) throw new Error('Expected Settings on the guest’s client');
            expect(settings.settings).toMatchObject(guestSettings);
            const invocation = projectExternalActionRequesterInvocationV1({
              actionId: bindingAction, account: { accountId, serverId: homeId }, target, context: invocationContext,
              requesterPolicy: { requestId: bindingRequestId, input: bindingInput, settings: settings.settings.actionsSettingsV1,
                settingsVersion: settings.settingsVersion },
            });
            if (!invocation || 'ok' in invocation) throw new Error('Expected guest binding invocation');
            const sealedBinding = sealExternalActionRequesterAccountContextV1({
              authorization: root, purpose: { kind: 'external_action' },
              credentials: await encodeRequesterCredentials(credentials), accountProofKeys: resolveAccountProofKeys(credentials),
              transportMaterial, invocation,
              ...await readOwnInstallationRecipient(installation), randomBytes: nacl.randomBytes,
            });
            const received = await prepareRequesterAccountActionContext({
              authorization: sealedBinding, purpose: { kind: 'external_action' }, machineId, installationId: installation.installationId,
              installationPrivateKey: Buffer.from(installation.privateKey, 'base64url'), serverId: configuration.activeServerId,
              serverIdentityId: homeId, serverHttpBaseUrl: endpoint, isCurrent: async () => true,
              ownCredentials: installedCredentials, createExecutor: () => executor,
            });
            if (!received) throw new Error('Expected admission with current requester Settings');
            try {
              expect(readRequesterAccountActionContext(received.authorization)).toMatchObject({
                credentials: { token: credentials.token }, accountSettingsContext: null,
              });
              // Match Machine ingress: Account custody and the exact HTTP effect port share the admitted root.
              const authorization = await projectExternalActionRequesterHttpAuthorization({
                authorization: received.authorization, serverId: configuration.activeServerId, serverIdentityId: homeId,
                serverHttpBaseUrl: endpoint, target, installationId: installation.installationId,
                privateKey: Buffer.from(installation.privateKey, 'base64url'), rootAdmitted: true,
              });
              if (!authorization) throw new Error('Expected the admitted requester HTTP projection');
              const homeRequestsBeforeEffect = requests.length;
              const response = await prepareBindings({ input: bindingInput, context: {
                ...invocationContext, actionRequestId: bindingRequestId, runtimeAccountId: decidingAccountId,
                externalActionTarget: target, externalActionExecutionAuthorization: authorization,
              } });
              if (!('ok' in response)) throw new Error('Unexpected successful binding preparation');
              const normalized = normalizeActionExecuteResult(response);
              if (normalized.ok) throw new Error('Unexpected successful Action result');
              expect(projectCliActionFailure(normalized), JSON.stringify(requests.slice(homeRequestsBeforeEffect))).toMatchObject({
                code: 'requester_account_material_unavailable',
                effectAttempted: false,
                failureCause: { phase: 'requester.settings', errorCode: 'requester_account_material_unavailable', nativeErrorReason: 'saved_secret' },
              });
              expect(requests.slice(homeRequestsBeforeEffect)).toEqual([`${environmentPath}?serverId=${homeId}`]);
            } finally { await received.dispose?.(); }
          } finally { await client.dispose(); }
        };
        await attemptBinding(settingsVersion);
        guestSettings = { experiments: true };
        settingsVersion++;
        await attemptBinding(settingsVersion);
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

it.each([
  { principalKind: 'session', savedRole: 'use', roleNow: 'use' },
  { principalKind: 'host', savedRole: 'use', roleNow: 'use' },
  { principalKind: 'host', savedRole: 'manage', roleNow: 'manage' },
  // A schedule keeps the role it was saved with. Allowing its Ask later is new admission, so today's role decides.
  { principalKind: 'host', savedRole: 'manage', roleNow: 'use' },
] as const)('replays a guest $principalKind-principal Workflow Ask with its own Run requester custody, saved as $savedRole and now $roleNow', async ({ principalKind, savedRole, roleNow }) => {
  await withConfiguredDaemonTestHome({ prefix: 'workflow-approval-guest-replay-' }, async () => {
    const app = fastify();
    const endpoint = 'http://workflow-approval-guest-replay.test';
    const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
    const channel = await createRequesterCurrentnessSocketHarness();
    const homeId = 'srv_workflow';
    const machineId = 'shared-machine';
    const identities = createRequesterHopFixture({
      installed: { accountId: 'owner' }, requester: { accountId: 'guest' },
      foreign: { accountId: 'mallory' }, sessionId: 'guest-session',
    });
    // HTTP is the only boundary: the Run's retained custody belongs to the guest.
    registerAccountHomeHttp(app, { accountId: identities.requester.accountId, serverId: homeId });
    app.get('/v1/machines/:machineId/access', async () => createMachineAccessReadFixture({
      machineId, custodianAccountId: identities.installed.accountId, role: roleNow, effectiveAccessClass: 'full' }));
    const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async resource => {
      const url = new URL(resource instanceof Request ? resource.url : String(resource));
      if (url.origin !== endpoint) throw new Error('Unexpected Home');
      const response = await app.inject({ method: 'GET', url: `${url.pathname}${url.search}` });
      return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
    });
    const installation = await readOrCreateInstallationIdentity();
    const runId = 'guest-workflow-run';
    const attribution = { serverId: configuration.activeServerId, accountId: identities.requester.accountId, machineId,
      installationId: installation.installationId };
    const admitted = (accountId: string) => ({ serverId: configuration.activeServerId, homeServerIdentityId: homeId,
      accountId, machineId, runId, requestId: 'guest-request', principal: principalKind === 'host' ? 'host' as const : 'requester' as const });
    const acquire = (accountId: string) => runWithServerHttpBaseUrl(endpoint, () => acquireWorkflowApprovalRequester({
      requester: admitted(accountId), serverHttpBaseUrl: endpoint, happyHomeDir: configuration.happyHomeDir,
      installationId: installation.installationId }));
    let replay: Awaited<ReturnType<typeof acquireWorkflowApprovalRequester>> = null;
    try {
      await app.ready();
      const claimed = { scopeId: runId, credentials: identities.requester.credentials, attribution, happyHomeDir: configuration.happyHomeDir,
        homeServerIdentityId: homeId, fromRunClaim: true as const,
        machineAdmission: { actorAccountId: identities.requester.accountId, custodianAccountId: identities.installed.accountId, role: savedRole } };
      // Custody without the claim's encryption mode is no longer available; the mode is never guessed.
      await retainWorkflowRequesterCredentials(claimed);
      expect(await acquire(identities.requester.accountId)).toBeNull();
      await retainWorkflowRequesterCredentials({ ...claimed, machineAdmission: { ...claimed.machineAdmission, encryptionMode: 'plain' } });
      // Cross-person refusal: neither the installed owner nor another person can reopen the guest's Run custody.
      expect(await acquire(identities.installed.accountId)).toBeNull();
      expect(await acquire(identities.foreign.accountId)).toBeNull();

      replay = await acquire(identities.atHop.accountId);
      expect(replay?.context).toMatchObject({ executionRunWorkflowRunId: runId, actionRequestId: 'guest-request',
        machineAdmission: { actorAccountId: identities.requester.accountId, custodianAccountId: identities.installed.accountId, role: roleNow, machineId,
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
            ? { kind: 'host' } : identities.agentSession } } } },
        hostHomeServerIdentityId: homeId, hostCustodianAccountId: identities.installed.accountId,
        hostExecutionTarget: { machineId, installationId: installation.installationId } });
      expect(identity).toMatchObject({ kind: 'isolated', requester: { accountId: identities.requester.accountId }, separationRequired: true });
      expect(isHostRequesterUnrestrictedOwner(identity)).toBe(false);
      // The Machine's own restart takes the replay's admission: only somebody who can manage it today gets that far.
      const target = { serverId: configuration.activeServerId, machineId, installationId: installation.installationId,
        custodianAccountId: identities.installed.accountId };
      // A daemon that is already finishing up answers an admitted restart without restarting anything.
      const admissionDrain = createDaemonAdmissionDrain();
      admissionDrain.beginTemporaryDrain();
      const unused = () => { throw new Error('The restart itself is outside this case'); };
      const reboot = createMachineRebootAction({
        routes: { target: () => target, readServiceFacts: unused, admissionDrain, get inventory() { return unused(); },
          get nativeAdmission() { return unused(); }, get vitals() { return unused(); } },
        operations: createHostActionOperationRuntime({ machineId, serverId: target.serverId, custodyBinding: target,
          resolveAccountId: async () => identities.requester.accountId }),
        captureElevation: unused });
      await expect(reboot({ input: { serverId: target.serverId, machineId, expectedInstallationId: target.installationId },
        context: { ...replay.context, authority: 'account_automation' } }))
        .resolves.toEqual(roleNow === 'manage' ? { ok: false, errorCode: 'daemon_draining', error: 'daemon_draining', details: { kind: 'unavailable', reason: 'daemon_draining' } } : { ok: false, errorCode: 'plan_changed', error: 'plan_changed' });
      // A Run started by this approval keeps the guest's access after the approval ends, and gives it up when it ends.
      const requester = replay.context.requesterSessionBootstrap;
      const endRun = requester.retain?.();
      await replay.release();
      expect(await requester.isCurrent()).toBe(true);
      expect(requester.savedSecretOperationContext.readSnapshot()).not.toBeNull();
      await endRun?.();
      expect(await requester.isCurrent()).toBe(false);
      expect(requester.savedSecretOperationContext.readSnapshot()).toBeNull();
    } finally { await replay?.release(); await channel.close(); fetchBoundary.mockRestore(); restore(); await app.close(); }
  });
});

it.each(['refused', 'unavailable'] as const)('preserves a $0 replay bootstrap outcome when requester retirement also fails', async outcome => {
  await withConfiguredDaemonTestHome({ prefix: 'workflow-approval-release-' }, async () => {
    const app = fastify();
    const endpoint = 'http://workflow-approval-release.test';
    const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
    const accountId = 'guest';
    const homeId = 'srv_workflow';
    const machineId = 'shared-machine';
    const runId = 'guest-workflow-run';
    const credentials = createRequesterHopAccount({ accountId }).credentials;
    const installation = await readOrCreateInstallationIdentity();
    const attribution = { accountId, machineId, serverId: configuration.activeServerId, installationId: installation.installationId };
    const scope = { ...attribution, scopeId: runId, happyHomeDir: configuration.happyHomeDir,
      homeServerIdentityId: homeId, serverHttpBaseUrl: endpoint };
    let endInitialHold: (() => Promise<void>) | undefined;
    let replaying = false;
    let answerBootstrapProfile = false;
    let retireReads = 0;
    app.addHook('onRequest', async (request, reply) => {
      if (!answerBootstrapProfile || request.url.split('?')[0] !== '/v1/account/profile') return;
      answerBootstrapProfile = false;
      await endInitialHold?.();
      if (outcome === 'unavailable') return reply.code(502).send({ error: 'profile_unavailable' });
      return reply.send({ id: 'another-account' });
    });
    registerAccountHomeHttp(app, { accountId, serverId: homeId });
    app.get('/v1/machines/:machineId/access', async () => {
      answerBootstrapProfile = replaying;
      return createMachineAccessReadFixture({ machineId, custodianAccountId: 'owner', role: 'use', effectiveAccessClass: 'full' });
    });
    app.post('/v3/automations/runs/workflow-storage', async (_request, reply) => {
      retireReads++;
      return reply.code(503).send({ error: 'storage_unavailable' });
    });
    try {
      await app.ready();
      await retainWorkflowRequesterCredentials({ ...scope, credentials, attribution, fromRunClaim: true,
        machineAdmission: { actorAccountId: accountId, custodianAccountId: 'owner', role: 'use', encryptionMode: 'plain' } });
      const held = await acquireWorkflowRequesterCredentials(scope);
      if (!held) throw new Error('Expected the guest Run to hold its custody');
      endInitialHold = held.release;
      await retireWorkflowRequesterCredentials(scope);
      expect(retireReads).toBe(0);
      replaying = true;
      const result = runWithServerHttpBaseUrl(endpoint, () => acquireWorkflowApprovalRequester({
        ...scope, requester: { ...attribution, homeServerIdentityId: homeId, runId, requestId: 'guest-ask', principal: 'requester' },
      }));
      if (outcome === 'unavailable') {
        await expect(result).rejects.toMatchObject({
          data: { code: 'project_requester_home_unavailable', failureCause: { httpStatus: 502, phase: 'requester.home_read' } },
        });
      } else {
        await expect(result).resolves.toBeNull();
      }
      expect(retireReads).toBe(1);
    } finally { restore(); await app.close(); }
  });
});

it.each([
  { requesterId: 'owner', opens: true },
  { requesterId: 'guest', opens: false },
])('opens the containing encrypted Session for an approved Workflow step of $requesterId: $opens', async ({ requesterId, opens }) => {
  await withConfiguredDaemonTestHome({ prefix: 'workflow-approval-session-open-' }, async () => {
    const app = fastify();
    const endpoint = 'http://workflow-approval-session-open.test';
    const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
    const channel = await createRequesterCurrentnessSocketHarness();
    const homeId = 'srv_workflow';
    const machineId = 'owner-machine';
    const runId = 'approved-run';
    const sessionId = 'c123456789012345678901234';
    const encryption = { type: 'legacy' as const, secret: nacl.randomBytes(32) };
    const requester = createRequesterHopAccount({ accountId: requesterId, kind: 'terminal', tokenEpoch: 1, encryption });
    // The owner's sign-in on this Machine has rotated its bearer since the Run started.
    const installed = createRequesterHopAccount({ accountId: 'owner', kind: 'terminal', tokenEpoch: 2,
      encryption: opens ? encryption : { type: 'legacy' as const, secret: nacl.randomBytes(32) } });
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
    const features = registerAccountHomeHttp(app, { accountId: requesterId, serverId: homeId, encryptionMode: 'e2ee',
      settingsContent: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy, kind: 'account_settings',
        material: encryption, payload: {}, randomBytes: nacl.randomBytes }) } });
    app.get('/v1/features', async () => features);
    app.get('/v1/machines/:machineId/access', async () => createMachineAccessReadFixture({
      machineId, custodianAccountId: 'owner', role: opens ? 'manage' : 'use', effectiveAccessClass: 'full' }));
    const key = await createResourceDataKey({ credentials: requester.credentials, mode: 'e2ee', purpose: 'session', suite: 'self' });
    if (key.mode !== 'e2ee') throw new Error('Expected a sealed Session key');
    const fields = buildSessionMetadataEnvelopeFields({ credentials: requester.credentials, writePolicy,
      accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee', encryptionKey: key.dataKey, encryptionVariant: 'dataKey',
      metadata: { machineId, path: '/work/pull-request' }, agentState: null });
    app.get(`/v2/sessions/${sessionId}`, async () => ({ session: createSessionRecordFixture({ id: sessionId, machineId,
      encryptionMode: 'e2ee', metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext,
      ownerMetadata: fields.ownerMetadata, agentState: fields.agentState, dataEncryptionKey: key.dataEncryptionKey, share: null }) }));
    const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async resource => {
      const url = new URL(resource instanceof Request ? resource.url : String(resource));
      if (url.origin !== endpoint) throw new Error('Unexpected Home');
      const response = await app.inject({ method: 'GET', url: `${url.pathname}${url.search}` });
      return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
    });
    const installation = await readOrCreateInstallationIdentity();
    const serverId = configuration.activeServerId;
    let replay: Awaited<ReturnType<typeof acquireWorkflowApprovalRequester>> = null;
    try {
      await app.ready();
      // Only the credential already captured by the running daemon may open the owner's Run.
      await writeStoredCredentialsForServerId(serverId, { ...installed.credentials, encryption: null });
      await retainWorkflowRequesterCredentials({ scopeId: runId, credentials: requester.credentials,
        attribution: { serverId, accountId: requesterId, machineId, installationId: installation.installationId },
        happyHomeDir: configuration.happyHomeDir, homeServerIdentityId: homeId, fromRunClaim: true,
        machineAdmission: { actorAccountId: requesterId, custodianAccountId: 'owner', role: opens ? 'manage' : 'use', encryptionMode: 'e2ee' } });
      replay = await runWithServerHttpBaseUrl(endpoint, () => acquireWorkflowApprovalRequester({
        requester: { serverId, homeServerIdentityId: homeId, accountId: requesterId, machineId, runId,
          requestId: 'approved-step', principal: 'requester' },
        serverHttpBaseUrl: endpoint, happyHomeDir: configuration.happyHomeDir, installationId: installation.installationId,
        installedCredentials: installed.credentials }));
      const operation = replay?.context.requesterSessionBootstrap.savedSecretOperationContext;
      if (!operation) throw new Error('Expected the approved Run requester');
      expect(operation.credentials.token).toBe(requester.credentials.token);
      if (opens) expect(operation.credentials.encryption?.type).toBe('dataKey');
      // The Account host prepares each nested Action's approval origin from its containing Session.
      const deps = createCliActionDeps({ token: operation.credentials.token, credentials: operation.credentials, sessionId: '',
        ...resolveSessionMetadataCryptoFromCredentials(operation.credentials), serverId, serverIdentityId: homeId,
        serverHttpBaseUrl: endpoint, savedSecretOperationContext: operation });
      const origin = deps.prepareApprovalExecutionOriginContext!({ targetSessionId: sessionId });
      if (opens) await expect(origin).resolves.toMatchObject({ defaultSessionMachineId: machineId });
      // The Machine owner's key never opens another person's Session, so nothing in it is read.
      else await expect(origin).resolves.toEqual({ serverIdentityId: homeId });
    } finally { await replay?.release(); await channel.close(); fetchBoundary.mockRestore(); restore(); await app.close(); }
  });
});
