import fastify from 'fastify';
import { expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import {
  ExternalActionExecutionAuthorizationV1Schema,
  projectExternalActionApprovalDecisionAdmissionV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { projectExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { acceptSignInHome, forgetSavedHttpHomeAnswer } from '@/api/client/savedHttpHomeAnswer';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import {
  createAdmittedRequesterAccountActionContext,
  rebindRequesterAccountActionContext,
} from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createAccountPluginDataStorageHost } from '@/plugins/runtime/context/accountPluginDataStorage';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';
import { createWithheldRequesterAccountSettings } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createRequesterHopAccount } from '@/testkit/auth/requesterHop';
import { capturePreferenceKey, readCapturePreference } from '../../../../../packages/plugins/telemetry/src/configuration';
import { createDaemonApprovalExecutionAuthorizationPreparer } from './approvalExecutionAuthorization';

it.each([true, false])('uses the encrypted guest’s Capture preference (%s) on native approval replay', async guestCapture => {
  await withConfiguredDaemonTestHome({ prefix: 'approval-capture-requester-' }, async () => {
    const { installationId } = await readOrCreateInstallationIdentity();
    const scope = { serverId: 'home', machineId: 'shared-machine', projectId: 'same-project' };
    const target = { kind: 'machine', machineId: scope.machineId } as const;
    const pluginId = 'happier.telemetry';
    const serviceAction = 'localServices.launcher.start' as const;
    const approve = 'approval.request.decide' as const;
    const decision = { artifactId: 'service-ask', decision: 'approve' } as const;
    const serviceInput = { machineId: scope.machineId, targetId: 'service', sessionId: 'guest-session' };
    const signal = new AbortController().signal;
    const isCurrent = async () => true;
    const installed = createRequesterHopAccount({ accountId: 'owner',
      encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(1) } }).credentials;
    const guest = createRequesterHopAccount({ accountId: 'guest', encryption: null }).credentials;
    const app = fastify();
    const features = registerAccountHomeHttp(app, { accountId: 'guest', serverId: scope.serverId, encryptionMode: 'e2ee' });
    app.get('/v1/features', async () => ({ ...features, capabilities: { ...features.capabilities,
      encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'e2ee' } } }));
    const serverHttpBaseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    acceptSignInHome(serverHttpBaseUrl);
    const channel = await createRequesterCurrentnessSocketHarness();
    const authorization = (accountId: string, actionId: typeof serviceAction | typeof approve, requestId: string, session = false) =>
      ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `root-${requestId}`, binding: {
        accountId, custodianAccountId: 'owner', serverIdentityId: scope.serverId, machineId: scope.machineId,
        installationId, accountEncryptionMode: 'e2ee', admittedMachineRole: 'manage',
        authentication: { kind: session ? 'terminal' : 'account', tokenEpoch: 1 },
        actionId, requestId, target, requestEnvelopeDigest: 'a'.repeat(43),
        ...(actionId === approve ? { approvalDecisionAdmission: projectExternalActionApprovalDecisionAdmissionV1(decision) } : {}),
        ...(session ? { sessionActionOrigin: { v: 1, sourceTurnId: 'turn', callerPermissionMode: 'default', requestId,
          caller: { kind: 'session', sessionId: 'guest-session', starterDepth: 0, turnDepth: 0 } },
          sessionActionSource: { machineId: scope.machineId, installationId } } : {}),
      } });
    const admit = (row: ReturnType<typeof authorization>, invocation?: Parameters<typeof createAdmittedRequesterAccountActionContext>[0]['input']['invocation']) => {
      const accountId = row.binding.accountId;
      const credentials = accountId === 'owner' ? installed : guest;
      const snapshot = row.binding.sessionActionOrigin ? createWithheldRequesterAccountSettings(credentials, 1) : null;
      const observation = acquireRequesterAccountEncryptionCurrentness({ accountId, token: credentials.token,
        serverBaseUrl: serverHttpBaseUrl });
      return createAdmittedRequesterAccountActionContext({
        input: { credentials, serverIdentityId: scope.serverId, serverHttpBaseUrl, isCurrent, ...(invocation ? { invocation } : {}) },
        authorization: { ...row, requesterAccountProjection: { accountId, serverId: scope.serverId,
          accountEncryptionMode: 'e2ee', isCurrent, readArtifact: async () => null,
          projectAccountRowCipher: { open: () => { throw new Error('No Project row is handed to this fixture'); } },
        } },
        currentness: { mode: 'e2ee', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
        accountSettingsContext: null, observation, onRetire: () => observation.dispose(),
        savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({ credentials, snapshot,
          serverHttpBaseUrl, isCurrent, settingsWithheld: true, ...(accountId === 'guest' ? { accountMaterialWithheld: true } : {}) }),
      });
    };
    // The device opens its own saved value and sends just that Project's KV with Start or Yes.
    const device = (accountId: string, capture: boolean, deciding: boolean) => {
      const row = authorization(accountId, deciding ? approve : serviceAction, `${accountId}-${deciding ? 'yes' : 'start'}`);
      const invocation = projectExternalActionRequesterInvocationV1({
        actionId: row.binding.actionId, account: { accountId, serverId: scope.serverId }, target,
        context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } },
        requesterPolicy: { requestId: row.binding.requestId, input: deciding ? decision : serviceInput,
          settings: { v: 1, actions: {} }, settingsVersion: 1, settingsWithheld: true,
          pluginData: [{ pluginId, kv: [{ key: capturePreferenceKey(scope), entry: { version: 1, value: capture } }] }],
          ...(deciding ? { approvedAsk: { artifactId: decision.artifactId, actionId: serviceAction, surface: 'agent' } } : {}) },
      });
      if (!invocation || 'ok' in invocation) throw new Error('The device could not project its own invocation');
      return admit(row, invocation);
    };
    const ownerStart = device('owner', !guestCapture, false);
    const guestStart = device('guest', guestCapture, false);
    const guestDecision = device('guest', guestCapture, true);
    const ownerDecision = device('owner', !guestCapture, true);
    const noHomeRead = async () => { throw new Error('No private Account read is available in this fixture'); };
    const storage = createAccountPluginDataStorageHost({ contracts: [], readCredentials: async () => installed,
      isCurrentAccount: () => true, resolveAccountScopeKey: () => 'owner', resolveBaseUrl: () => serverHttpBaseUrl,
      http: { get: noHomeRead, post: noHomeRead } });
    const readCapture = (root: typeof ownerStart.authorization) => {
      const data = storage.bind({ pluginId, occurrenceId: 'capture', signal, isOccurrenceCurrent: () => true,
        requester: { accountId: root.binding.accountId, approvalContext: { surface: 'agent', externalActionExecutionAuthorization: root } } });
      if (!data) throw new Error('The Capture Account storage port was not bound');
      return readCapturePreference(data.kv.get, scope);
    };
    try {
      await expect(readCapture(ownerStart.authorization)).resolves.toBe(!guestCapture);
      await expect(readCapture(guestStart.authorization)).resolves.toBe(guestCapture);
      const prepareDecidedBy = (decider: typeof guestDecision) => createDaemonApprovalExecutionAuthorizationPreparer({ machineId: scope.machineId, serverId: scope.serverId,
        serverBaseUrl: serverHttpBaseUrl, daemonWorkSignal: signal, receivingCustody: testAccountActionCustody, installedAccountId: 'owner',
        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: scope.machineId, serverIdentityId: scope.serverId }),
        requesterAccountContext: decider,
        // The signed Session credential boundary reopens the guest without a device payload or an Account key.
        prepareRequesterAccountContext: async request => {
          const session = admit(request.authorization);
          return { authorization: session.authorization, dispose: session.dispose,
            executor: createActionExecutor(createUnavailableActionTransportDeps()) };
        },
      });
      const asked = authorization('guest', serviceAction, 'session-start', true);
      const replayDecidedBy = async (decider: typeof guestDecision) => {
        const replay = await prepareDecidedBy(decider)({ authorization: asked,
          approvedAction: { actionId: serviceAction, actionArgs: serviceInput } });
        if (!replay) throw new Error('The guest’s admitted native replay was not prepared');
        const authorized = rebindRequesterAccountActionContext(replay.authorization, replay.authorization);
        expect(authorized.binding).toMatchObject({ accountId: 'guest', custodianAccountId: 'owner' });
        return { capture: readCapture(authorized), dispose: async () => { await replay.dispose?.(); } };
      };
      const own = await replayDecidedBy(guestDecision);
      try { await expect(own.capture).resolves.toBe(guestCapture); } finally { await own.dispose(); }
      // Somebody else's Yes never lends their preference to the guest's work.
      const others = await replayDecidedBy(ownerDecision);
      try {
        await expect(others.capture).rejects.toMatchObject({ code: 'requester_account_material_unavailable' });
      } finally { await others.dispose(); }
    } finally {
      await Promise.all([ownerStart.dispose(), guestStart.dispose(), guestDecision.dispose(), ownerDecision.dispose()]);
      await channel.close();
      forgetSavedHttpHomeAnswer(serverHttpBaseUrl);
      await app.close();
    }
  });
});
