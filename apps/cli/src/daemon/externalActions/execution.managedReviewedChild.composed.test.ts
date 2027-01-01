import { installationRecipientAnswerFixture, installationRecipientFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import axios from 'axios';
import { tmpdir } from 'node:os';
import nacl from 'tweetnacl';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { AccountSettingsSchema } from '@happier-dev/protocol';
import { createHostReviewedChildPortV1, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { projectExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionHttpError';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { AUTH_TOKEN_KIND_AUTHORITIES } from '@happier-dev/protocol/auth/authToken';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, deriveAccountMachineKeyFromRecoverySecret, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ManagedAcquireInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedMachineFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { mutateMachineAdminAccessV1, readMachineAdminAccessV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import { MachineAdminAccessSetInputV1Schema } from '@happier-dev/protocol/actions/specs/machine/adminAccess';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { initializeManagedMachineEnrollmentPolicies } from '@/machines/managed/enrollmentPolicy';
import { ManagedMachineControllerError } from '@/machines/managed/controllerErrors';
import { ManagedEnrollmentPolicyRefusal } from '@happier-dev/cli-common/machines/managed';
import { createEnrollmentJourneyProviderAuthority } from '@/machines/managed/enrollmentJourney.testkit';
import { fixture as createManagedCustodyFixture } from '@/plugins/runtime/invocation/actions/managedCustody.testkit';
import type { ManagedMachineAcquisitionDriverInput } from '@/machines/managed/acquire';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/socketRpc';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { dispatchManagedMachineAdminAccess, verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { encodeRequesterCredentials } from '@/persistence';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { encryptSessionPayload } from '@/session/transport/encryption/sessionEncryptionContext';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { prepareInstalledRequesterAccountActionContext, prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import * as installationStore from '@/daemon/identity/store';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createDaemonApprovalExecutionAuthorizationPreparer } from './approvalExecutionAuthorization';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createDaemonExternalActionTargetResolver } from './daemonExternalActionTargetResolver';
import { executeExternalAction } from './executeExternalAction';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

// Preset acquisitions (app Create one, CLI preset) omit the controller; Home's continuation names it (#160 op dbe4cd8c).
// A sealed preset's policy children are opened only by its keyholder controller; the public declaration omits them (F14, #161).
it.each([['requester', true, 'one-off', 'ui'], ['team', true, 'one-off', 'ui'], ['team', false, 'one-off', 'ui'],
  ['team', false, 'preset', 'ui'], ['team', true, 'preset', 'ui'], ['requester', true, 'one-off', 'agent'],
  // A controller signed in through terminal pairing carries terminal authentication (L12 r197-r202).
  ['requester', true, 'one-off', 'agent', 'terminal'],
  ['requester', true, 'one-off', 'agent', 'terminal', 'delayed administrator result'],
  // A person's yes to the creation answers the step, and only for the reviewed choice. A step that gives nobody access needs none.
  ['requester', true, 'one-off', 'agent', 'account', 'an Agent Create that no person decided'],
  ['requester', true, 'one-off', 'agent', 'account', 'administrator access the person did not review'],
  ['requester', true, 'one-off', 'agent', 'account', 'an Allowed Create that gives nobody access'],
  ['requester', true, 'preset', 'agent', 'account', 'administrator access named by a Create from a preset'],
  ['requester', true, 'one-off', 'ui', 'account', 'first administrator handoff with one Home verification'],
  ['requester', true, 'one-off', 'ui', 'account', 'first administrator handoff while guest Account observation reconnects']] as const)(
  'restores admitted Create review on the guest when controller custody is %s (input names controller: %s, selection: %s, surface: %s, authentication: %s) %s',
  async (controllerAccountId, inputNamesController, selectionKind, surface, authenticationKind: 'account' | 'terminal' = 'account', scenario?: string) => {
  const currentness = await createRequesterCurrentnessSocketHarness();
  onTestFinished(async () => { vi.restoreAllMocks(); await currentness.close(); });
  const homeId = 'srv_reviewed_creation', serverUrl = 'https://reviewed-creation.test';
  const controller = { machineId: 'controller', installationId: 'controller-installation' };
  const guest = { machineId: 'guest', installationId: 'guest-installation' };
  const controllerKeys = installationKeyPairFixture(new Uint8Array(32).fill(18));
  const guestKeys = installationKeyPairFixture(new Uint8Array(32).fill(19));
  const authentication = { kind: authenticationKind, tokenEpoch: 1 };
  const tokenFor = (accountId: string) => `fixture.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 1,
    provenance: { v: 1, kind: authenticationKind, authority: AUTH_TOKEN_KIND_AUTHORITIES[authenticationKind] } })).toString('base64url')}.signature`;
  const token = tokenFor('requester');
  const secret = new Uint8Array(32).fill(20);
  const reconnectingHandoff = scenario === 'first administrator handoff while guest Account observation reconnects';
  const firstHandoff = reconnectingHandoff || scenario === 'first administrator handoff with one Home verification';
  const requestId = reconnectingHandoff ? 'reviewed-create-reconnect' : 'reviewed-create';
  const guestServerUrl = firstHandoff ? 'http://127.0.0.1:38703' : serverUrl;
  const mode = surface === 'agent' || firstHandoff ? 'e2ee' : 'plain';
  const credentials = { token, encryption: mode === 'e2ee' ? { type: 'legacy' as const, secret } : null };
  const material = { type: 'dataKey' as const, machineKey: deriveAccountMachineKeyFromRecoverySecret(secret) };
  const contentKeyFingerprint = mode === 'e2ee' ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
    createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: mode, material: { type: 'legacy', secret } }).contentPublicKeyFingerprint) : null;
  const sourceSession = createSessionRecordFixture({ id: 'reviewed-create-source-session', active: true, share: null,
    encryptionMode: 'e2ee', machineId: controller.machineId, metadata: encryptSessionPayload({
      ctx: { encryptionVariant: 'legacy', encryptionKey: secret }, payload: { machineId: controller.machineId },
    }) });
  const sessionActionOrigin = surface === 'agent' ? SessionActionRpcOriginV1Schema.parse({ v: 1,
    caller: { kind: 'session', sessionId: sourceSession.id, starterDepth: 0, turnDepth: 1 }, sourceTurnId: 'agent-turn',
    callerPermissionMode: 'yolo', causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
    requestId: 'reviewed-create' }) : undefined;
  const authority = sessionActionOrigin ? 'account_automation' : 'present_user';
  const undecided = scenario === 'an Agent Create that no person decided';
  const unreviewedChoice = scenario === 'administrator access the person did not review';
  const namedByPresetCreate = scenario === 'administrator access named by a Create from a preset';
  const personDecided = surface === 'agent' && !undecided && scenario !== 'an Allowed Create that gives nobody access';
  const enrollmentIdentity = { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user',
    role: 'server', adminAccessAtCreation: firstHandoff || undecided || namedByPresetCreate ? 'preauthorized' : 'none' };
  const input = ManagedAcquireInputV1Schema.parse(selectionKind === 'preset'
    ? { selection: { kind: 'preset', homeId, id: 'sealed-preset', revision: 1 }, ...(inputNamesController ? { controller } : {}),
      ...(namedByPresetCreate ? { presetContentOverride: { content: { t: 'plain', v: { enrollmentIdentity } } } } : {}) }
    : {
    enrollmentIdentity,
    selection: { kind: 'one-off', homeId, ...(inputNamesController ? { controller } : {}),
      launch: { provider: { pluginId: 'example.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
      retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
  });
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-create', installationRecipient: installationRecipientAnswerFixture(guestKeys, controller.installationId), binding: {
    accountId: 'requester', custodianAccountId: controllerAccountId, authentication, accountEncryptionMode: mode,
    serverIdentityId: homeId, actionId: 'machines.managed.acquire', requestId,
    machineId: controller.machineId, installationId: controller.installationId,
    target: { kind: 'machine', machineId: controller.machineId }, requestEnvelopeDigest: 'a'.repeat(43),
    ...(sessionActionOrigin ? { sessionActionOrigin, sessionActionSource: controller } : {}),
  } });
  const adminInput = { serverId: homeId, machineId: guest.machineId, expectedMetadataVersion: 0,
    expectedAdminAccess: { version: 1 as const, mode: 'none' as const },
    adminAccess: { version: 1 as const, mode: unreviewedChoice || undecided || namedByPresetCreate ? 'preauthorized' as const : 'none' as const }, comparison: 'field' as const };
  const nativeEffects: unknown[] = [], asks: unknown[] = [];
  const delayedChild = firstHandoff || scenario === 'delayed administrator result';
  const guestEntered = Promise.withResolvers<void>();
  const guestReturned = Promise.withResolvers<void>();
  const releaseGuest = Promise.withResolvers<void>();
  let guestMetadata: Record<string, unknown> = {};
  if (firstHandoff) vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
  if (firstHandoff) vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
    version: 1, installationId: guest.installationId, createdAt: 1,
    publicKey: Buffer.from(guestKeys.ed25519PublicKey).toString('base64url'),
    privateKey: Buffer.from(guestKeys.secretKey).toString('base64url'),
  });
  const guestOperations = createHostActionOperationRuntime({ machineId: guest.machineId, resolveAccountId: async () => 'requester',
    generateOperationId: () => 'guest-admin-operation' });
  onTestFinished(() => { releaseGuest.resolve(); });
  let differentInstalledAccountResult: Awaited<ReturnType<typeof executeExternalAction>> | undefined;
  let storedChildRoot: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse> | undefined;
  let originalActionEnvelope: ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse>['envelope'] | undefined;
  const harness = createCliActionExecutorHarness({ token, credentials, mode, ctx: null,
    sessionId: '', serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl: guestServerUrl,
    externalActionMachineInstallationId: guest.installationId, externalActionMachineRequestPrivateKey: guestKeys.secretKey,
    actionsSettingsProvider: createActionSettingsProvider({
      accountSettings: AccountSettingsSchema.parse({ actionsSettingsV1: { v: 1,
        actions: { 'machines.setup.adminAccess.set': { approvalRequiredSurfaces: [surface] } } } }) }),
    // The physical guest Machine RPC is the effect boundary, after real Action policy.
    machineActionDirectTargetTransport: { machineId: guest.machineId, invoke: async (method, value) => {
      expect(method).toBe('machines.setup.adminAccess.set'); nativeEffects.push(value);
      if (delayedChild) {
        const { serverId: _serverId, machineId: _machineId, ...mutation } = MachineAdminAccessSetInputV1Schema.parse(value);
        return mutateMachineAdminAccessV1(mutation, {
          read: async () => {
            guestEntered.resolve();
            await releaseGuest.promise;
            return { status: 'ready', metadata: guestMetadata, metadataVersion: 0 };
          },
          compareAndSwap: async ({ metadata }) => {
            if (!firstHandoff) throw new Error('An unchanged default policy must not write');
            guestMetadata = metadata;
            return { status: 'applied', metadata, metadataVersion: 1 };
          },
        }, { initializeIfAbsent: firstHandoff });
      }
      return { status: 'applied', policy: { version: 1, mode: 'none' }, metadataVersion: 1 };
    } },
  }, { ...(delayedChild ? { runActionOperation: guestOperations.runActionOperation } : {}),
    approvalsCreate: async ({ request }) => { asks.push(request); return { artifactId: 'unexpected-guest-ask' }; } });
  const executor = harness.executor;
  // The original approval may precede a daemon reload. Model the source
  // observer's installed credential read as unavailable after the child replies.
  const controllerObserver = createCliActionExecutorFromCredentials({ credentials, serverId: homeId, serverApiUrl: serverUrl,
    readCredentials: async () => null });
  // Home credential/currentness and signed-root issuance are network boundaries.
  // The real source dispatcher seals its reviewed parent; the guest opens it,
  // prepares its own Account custody and runs the ordinary CLI Action executor.
  const differentAccountToken = tokenFor('different-installed-account');
  const guestReconnectStarted = Promise.withResolvers<void>();
  const permitGuestReconnect = Promise.withResolvers<void>();
  const handoffLifetime = new AbortController();
  let guestDisconnected = false;
  let guestSocket: (typeof currentness.clients)[number] | undefined;
  vi.spyOn(axios, 'get').mockImplementation(async (rawUrl, config) => {
    const url = new URL(String(rawUrl));
    const path = url.pathname;
    if (path.endsWith('/account/profile')) {
      if (url.origin === guestServerUrl && guestSocket?.connected && !guestDisconnected) {
        guestDisconnected = true;
        const peer = currentness.server.sockets.sockets.get(guestSocket.id!);
        if (!peer) throw new Error('Missing guest Account socket');
        const disconnected = new Promise<void>(resolve => guestSocket!.once('disconnect', () => resolve()));
        peer.conn.close();
        await disconnected;
      }
      return { status: 200, data: {
        id: config?.headers?.Authorization === `Bearer ${differentAccountToken}` ? 'different-installed-account' : 'requester',
      } };
    }
    if (path.endsWith('/account/encryption')) return { status: 200, data: { mode, updatedAt: 1 } };
    if (path.endsWith('/encryption/currentness')) return { status: 200, data: { mode, version: 1,
      settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint, updatedAt: 0 } };
    if (path.endsWith('/v2/account/settings')) {
      return { status: 200, data: { version: 1,
        content: mode === 'plain' ? { t: 'plain', v: {} } : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
          kind: 'account_settings', material: { type: 'legacy', secret }, payload: {}, randomBytes: nacl.randomBytes }) } } };
    }
    if (path.endsWith(`/v2/sessions/${sourceSession.id}`)) return { status: 200, data: { session: sourceSession } };
    if (path === '/v1/artifacts') return { status: 200, data: {
      items: [], hasUnclassified: false, coverage: { status: 'complete', unclassifiedCount: 0 },
    } };
    if (path.endsWith('/v1/machines/controller')) return { status: 200, data: { machine: {
      id: controller.machineId, metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
      access: { custodian: { accountId: controllerAccountId, displayName: 'Controller custodian' },
        role: 'manage', resourceMode: 'plain', accessState: 'ready' } } } };
    throw new Error(`Unexpected Home GET ${path}`);
  });
  vi.spyOn(axios, 'request').mockImplementation(async request => {
    if (request.url === `${serverUrl}${AUTOMATION_ACTION_INDEX_HTTP_PATH_V1}` && request.method === 'GET') {
      return { status: 200, data: { v: 1, rows: [] } };
    }
    throw new Error('Unexpected Home request');
  });
  let guestVerifications = 0;
  vi.spyOn(axios, 'post').mockImplementation(async (rawUrl, rawBody) => {
    const path = new URL(String(rawUrl)).pathname;
    if (path.endsWith('/verify')) {
      if (firstHandoff && String(rawUrl).startsWith(guestServerUrl) && ++guestVerifications > 1) {
        throw new axios.AxiosError('socket hang up', 'ECONNRESET');
      }
      return { status: 200, data: { ok: true } };
    }
    if (path.endsWith('/v1/machines/managed/controller/context')) return { status: 200, data: {
      requestId: authorization.binding.requestId, enrollmentInstallation: { machineId: guest.machineId,
        ...installationRecipientAnswerFixture(guestKeys, guest.installationId) } } };
    if (delayedChild && path === '/v1/actions/machines.agentIsolation.preview') {
      return { status: 503, data: { error: 'target_unavailable' } };
    }
    if (path === '/v1/artifacts/read') return artifactReadResponse(rawBody, () => null);
    if (path !== '/v1/actions/machines.setup.adminAccess.set') throw new Error(`Unexpected Home POST ${path}`);
    const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse(rawBody);
    expect(body.envelope.managedCreationCodec).toBeDefined();
    const childAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-guest-child', installationRecipient: installationRecipientAnswerFixture(guestKeys, guest.installationId), binding: {
      ...authorization.binding, custodianAccountId: 'requester', machineId: guest.machineId,
      installationId: guest.installationId, actionId: 'machines.setup.adminAccess.set',
      target: body.envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(body.envelope),
      ...(delayedChild ? { admittedMachineRole: 'manage' } : {}),
      managedContinuation: { ...body.managedContinuation, controller,
        acquireRequestEnvelopeDigest: authorization.binding.requestEnvelopeDigest },
    } });
    storedChildRoot = childAuthorization;
    originalActionEnvelope = body.envelope;
    const receive = (receivedAuthorization = childAuthorization, installedCredentials = credentials) => executeExternalAction({
      receivingCustody: testAccountActionCustody,
      actionId: 'machines.setup.adminAccess.set', envelope: body.envelope,
      executionAuthorization: receivedAuthorization, principal: { accountId: 'requester', authority, authentication,
        ...(sessionActionOrigin ? { sessionActionOrigin } : {}) },
      currentMachineId: guest.machineId, currentAccountId: 'requester', currentInstallationId: guest.installationId,
      currentServerId: homeId, currentServerHttpBaseUrl: guestServerUrl, externalActionMachineRequestPrivateKey: guestKeys.secretKey,
      machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'requester', ...guest, role: 'manage', encryptionMode: mode },
      signal: handoffLifetime.signal,
      ...(mode === 'e2ee' ? { resolveEncryption: async () => ({ serverIdentityId: homeId, material }) } : {}),
      verifyExecutionAuthorization: request => verifyExternalActionExecutionAuthorizationCurrent({ ...request,
        installationId: guest.installationId, privateKey: guestKeys.secretKey, serverHttpBaseUrl: guestServerUrl }),
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: installedCredentials }), executor,
      prepareRequesterAccountContext: request => firstHandoff ? prepareInstalledRequesterAccountActionContext({
        ...request, purpose: { kind: 'external_action' }, machineId: guest.machineId, serverId: homeId,
        serverHttpBaseUrl: guestServerUrl, ownCredentials: installedCredentials,
        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: guest.machineId, serverIdentityId: homeId }),
        createExecutor: () => executor,
      }) : prepareRequesterAccountActionContext({ authorization: request.authorization,
        purpose: { kind: 'external_action' }, ...guest, installationPrivateKey: guestKeys.secretKey,
        serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl: serverUrl, ownCredentials: installedCredentials,
        isCurrent: async () => !request.signal?.aborted, createExecutor: () => executor }),
    });
    const received = await receive();
    if (firstHandoff) {
      guestReturned.resolve();
      if (received.kind === 'response') return { status: 200, data: received.response };
      const refusal = projectExternalActionHttpError(received.errorCode, received.requestId,
        undefined, undefined, undefined, undefined, received.failureCause, 'daemon');
      return { status: refusal.statusCode, data: refusal.payload };
    }
    // The verified codec still binds requester, controller and enrolled guest;
    // custody delegation cannot make another root's continuation executable.
    for (const changedBinding of [
      { ...childAuthorization.binding, accountId: 'other-account' },
      { ...childAuthorization.binding, custodianAccountId: 'other-account' },
      { ...childAuthorization.binding, managedContinuation: { ...childAuthorization.binding.managedContinuation,
        controller: { ...controller, machineId: 'other-controller' } } },
      { ...childAuthorization.binding, target: { kind: 'machine' as const, machineId: 'other-guest' } },
    ]) {
      expect(await receive(ExternalActionExecutionAuthorizationV1Schema.parse({ ...childAuthorization,
        binding: changedBinding }))).toMatchObject({ kind: 'invalid_request' });
    }
    if (surface === 'agent') {
      // Even with a genuine sealed child and unchanged requested Account, a
      // different installed holder may never perform the native effect.
      differentInstalledAccountResult = await receive(childAuthorization, { ...credentials, token: differentAccountToken });
    }
    expect(received.kind).toBe('response');
    if (received.kind !== 'response') throw new Error(`Guest dispatch refused: ${received.kind}`);
    return { status: 200, data: received.response };
  });
  const context: ActionExecutorContext = { surface, authority, actionCaller: sessionActionOrigin?.caller ?? { kind: 'host' },
    runtimeAccountId: 'requester', serverId: homeId, serverIdentityId: homeId,
    externalActionExecutionAuthorization: authorization, externalActionTarget: authorization.binding.target,
    actionRequestId: authorization.binding.requestId, defaultSessionMachineId: controller.machineId,
    signal: handoffLifetime.signal };
  const declaration = getActionSpec('machines.managed.acquire').hostReviewedChildren;
  const children = typeof declaration === 'function' ? declaration(input) : declaration ?? [];
  const homeTarget = resolveHomeTargetFromDescriptor({ descriptor: { v: 1, homeServerIdentityId: homeId,
    canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] }, authority: 'current_connection' });
  const dispatchAdmin = (childContext: ActionExecutorContext) => dispatchManagedMachineAdminAccess({ input: adminInput, serverId: homeId,
    context: childContext, authorization, authority, installationId: controller.installationId,
    ...(mode === 'e2ee' ? { credentials, encryption: { serverIdentityId: homeId, material } } : {}),
    observeRecordedApprovalExecution: controllerObserver.observeRecordedApprovalExecution,
    privateKey: controllerKeys.secretKey, serverHttpBaseUrl: serverUrl,
    homeTarget,
    continuation: { managedId: 'managed', creationRequestId: authorization.binding.requestId, expectedIntentRevision: 0 } });
  const reviewed = createHostReviewedChildPortV1({ actionId: 'machines.managed.acquire', input, context,
    reviewAdmitted: true, ...(personDecided ? { personDecision: true } : {}), plan: { children }, policies: children.map(child => ({ action: child.action, role: child.role, surface })),
    execute: async (_input, childContext) => dispatchAdmin(childContext),
  });
  if (delayedChild) {
    const controllerRequester = await prepareRequesterAccountActionContext({
      authorization: sealExternalActionRequesterAccountContextV1({ authorization,
        credentials: await encodeRequesterCredentials(credentials), accountProofKeys: resolveAccountProofKeys(credentials), purpose: { kind: 'external_action' },
        ...installationRecipientFixture(controllerKeys), randomBytes: nacl.randomBytes }),
      purpose: { kind: 'external_action' }, ...controller, installationPrivateKey: controllerKeys.secretKey,
      serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl: serverUrl, ownCredentials: credentials,
      isCurrent: async () => true, createExecutor: () => controllerObserver,
    });
    if (!controllerRequester) throw new Error('Controller requester preparation failed');
    onTestFinished(() => controllerRequester.dispose?.());
    if (reconnectingHandoff) {
      const observation = acquireRequesterAccountEncryptionCurrentness({ accountId: 'requester', token, serverBaseUrl: guestServerUrl });
      onTestFinished(() => observation.dispose());
      await observation.readWitness();
      guestSocket = currentness.clients.at(-1);
      expect(guestSocket?.connected).toBe(true);
      currentness.server.use((_socket, next) => {
        guestReconnectStarted.resolve();
        void permitGuestReconnect.promise.then(() => next());
      });
      onTestFinished(() => permitGuestReconnect.resolve());
    }
    const launch = { provider: { pluginId: 'example.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} };
    const enrolled = ManagedMachineFullV1Schema.parse({
      id: 'managed', homeId, custodianAccountId: 'requester', controller, launch, allocation: 'bound',
      resource: { contributionRef: launch.provider, schemaVersion: 1, value: {} }, enrolledMachineId: guest.machineId,
      creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 0,
      retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
      enrollmentIdentity: { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user',
        role: 'server', adminAccessAtCreation: firstHandoff ? 'preauthorized' : 'none' },
    });
    const { runtimeRegistry } = createManagedCustodyFixture();
    const driver: ManagedMachineAcquisitionDriverInput = { controller, homeId, homeTarget, serverUrl, credentials, token, runtimeRegistry,
      managedProviderOperationAuthority: createEnrollmentJourneyProviderAuthority(tmpdir()),
      externalActionMachineRequestPrivateKey: controllerKeys.secretKey,
      observeRecordedApprovalExecution: controllerObserver.observeRecordedApprovalExecution,
    };
    const controllerOperations = createHostActionOperationRuntime({ machineId: controller.machineId,
      resolveAccountId: async () => 'requester', generateOperationId: () => 'controller-acquire-operation' });
    const execution = controllerOperations.runActionOperation({ actionId: 'machines.managed.acquire', input,
      context: { ...context, externalActionExecutionAuthorization: controllerRequester.authorization,
        approvedActionReplay: { artifactId: 'reviewed-create-approval' } },
      execute: async operation => {
        try {
          await initializeManagedMachineEnrollmentPolicies(driver, enrolled, { requestId: authorization.binding.requestId,
            signal: operation.signal, context: { ...operation, hostReviewedChild: reviewed } });
          return { ok: true, result: {} };
        } catch (error) {
          // The real reconciler consumes the policy-stage wrapper before the Action settles.
          const refusal = error instanceof ManagedEnrollmentPolicyRefusal ? error.refusal : error;
          if (!(refusal instanceof ManagedMachineControllerError)) throw refusal;
          return refusal.toActionFailure('machines.managed.acquire');
        }
      } });
    onTestFinished(async () => {
      handoffLifetime.abort();
      permitGuestReconnect.resolve();
      releaseGuest.resolve();
      await execution.catch(() => undefined);
    });
    if (reconnectingHandoff) {
      await Promise.race([guestReconnectStarted.promise, execution]);
      expect(guestDisconnected).toBe(true);
      expect(nativeEffects).toEqual([]);
      permitGuestReconnect.resolve();
    }
    await Promise.race([guestEntered.promise, guestReturned.promise, execution]);
    const running = await controllerOperations.handlers.getV2({ operationId: 'controller-acquire-operation' });
    expect(running, JSON.stringify(running)).toMatchObject({
      kind: 'found', operation: { state: 'running', progress: { phase: 'machines.setup.adminAccess.set' } },
    });
    if (reconnectingHandoff) expect(nativeEffects).toHaveLength(1);
    const settled = controllerOperations.handlers.getV2({ operationId: 'controller-acquire-operation', waitForTerminal: true });
    releaseGuest.resolve();
    const policy = { mode: firstHandoff ? 'preauthorized' : 'none' };
    expect(await guestOperations.handlers.getV2({ operationId: 'guest-admin-operation', waitForTerminal: true }))
      .toMatchObject({ kind: 'found', operation: { state: 'succeeded', result: {
        status: firstHandoff ? 'applied' : 'unchanged', policy,
      } } });
    expect(readMachineAdminAccessV1(guestMetadata)).toMatchObject({ policy });
    if (firstHandoff) expect(guestVerifications).toBe(1);
    expect(asks).toEqual([]);
    // The next child is deliberately unavailable at the HTTP boundary. Its
    // phase proves that the controller consumed the real administrator result.
    expect(await settled).toMatchObject({ kind: 'found', operation: {
      state: 'failed', progress: { phase: 'machines.agentIsolation.preview' }, error: { errorCode: 'target_unavailable' },
    } });
    await execution;
    return;
  }
  // The keyholder controller derives a sealed preset's policy from its opened
  // row and dispatches it directly under the acquire's reviewed context (enrollmentPolicy.ts).
  const result = selectionKind === 'preset' ? await dispatchAdmin({ ...context, hostReviewedChild: reviewed })
    : await reviewed.invoke({ action: 'machines.setup.adminAccess.set', role: 'machines.setup.adminAccess.set',
      input: normalizeStrictJsonValue(adminInput) });
  if (undecided || unreviewedChoice) {
    // The guest prepares its own Ask; this fixture's Home has no recipient key to store it.
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, failureCause: { phase: 'approval.artifact_create' } });
    expect(nativeEffects).toEqual([]);
    return;
  }
  // A guest Ask on this child stores the root without private ports (L12 r197).
  // Its approved replay reopens the same own-guest-Account custody as ingress.
  const stored = ExternalActionExecutionAuthorizationV1Schema.parse(JSON.parse(JSON.stringify(storedChildRoot)));
  vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
    version: 1, installationId: guest.installationId, createdAt: 1,
    publicKey: Buffer.from(guestKeys.ed25519PublicKey).toString('base64url'),
    privateKey: Buffer.from(guestKeys.secretKey).toString('base64url'),
  });
  const prepare = createDaemonApprovalExecutionAuthorizationPreparer({ receivingCustody: testAccountActionCustody, ...guest, serverId: homeId, serverBaseUrl: serverUrl,
    daemonWorkSignal: new AbortController().signal,
    installedAccountId: 'requester',
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId: guest.machineId }),
    prepareRequesterAccountContext: request => prepareRequesterAccountActionContext({ authorization: request.authorization,
      purpose: { kind: 'external_action' }, ...guest, installationPrivateKey: guestKeys.secretKey,
      serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl: serverUrl, ownCredentials: credentials,
      isCurrent: async () => true, createExecutor: () => executor }) });
  const prepared = await prepare({ authorization: stored, originalActionEnvelope });
  onTestFinished(async () => { await prepared?.dispose?.(); });
  expect(prepared?.authorization.token).toBe(stored.token);
  // The approved replay passes the child's own Project admission on that prepared root (L12 r202:
  // `signed_root_projection` after the replay preparer ran). Only admission is asserted here;
  // the guest Machine RPC behind it is outside this fixture.
  const replayed: unknown = await harness.deps.machineAdminAccessAction!({ actionId: 'machines.setup.adminAccess.set', input: adminInput,
    context: { surface, authority, actionCaller: sessionActionOrigin?.caller ?? { kind: 'host' }, runtimeAccountId: 'requester',
      serverId: homeId, serverIdentityId: homeId, actionRequestId: stored.binding.requestId,
      externalActionExecutionAuthorization: prepared!.authorization, externalActionTarget: stored.binding.target },
    signal: new AbortController().signal }).catch((error: unknown) => error);
  expect(replayed, JSON.stringify(replayed)).not.toMatchObject({ errorCode: 'project_requester_authority_unavailable' });
  expect(readRequesterAccountActionContext(prepared?.authorization)?.credentials.token).toBe(token);
  expect(result, JSON.stringify({ result, asks: asks.length })).toMatchObject({ ok: true, result: { status: 'applied', policy: { mode: 'none' } } });
  if (surface === 'agent') {
    expect(differentInstalledAccountResult).toMatchObject({
      kind: 'invalid_request', errorCode: 'target_not_local', requestId: authorization.binding.requestId,
    });
  }
  expect(nativeEffects).toEqual([adminInput]);
  expect(asks).toEqual([]);
}, 120_000);

it('restores reviewed child admission for controllerless requester-owned managed creation and fails closed otherwise', async () => {
  const { invokeAdmittedReviewedChild } = await import('./managedReviewedChild');
  const { sealExternalActionRequesterAccountContextV1 } = await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1');
  const homeId = 'srv_home';
  const target = { kind: 'machine' as const, machineId: 'guest' };
  const guestKeys = installationKeyPairFixture(new Uint8Array(32).fill(41));
  const adminInput = {
    serverId: homeId, machineId: 'guest', expectedMetadataVersion: 0,
    expectedAdminAccess: { version: 1 as const, mode: 'none' as const },
    adminAccess: { version: 1 as const, mode: 'preauthorized' as const },
    comparison: 'field' as const,
  };
  const baseAcquire = {
    selection: {
      kind: 'one-off' as const,
      homeId,
      launch: { provider: { pluginId: 'happier.machine.hetzner', localId: 'hetzner' }, schemaVersion: 1, name: 'Guest', choices: {} },
      retention: { kind: 'until-delete' as const },
      wakeOnAcceptedMessage: false,
    },
    enrollmentIdentity: { kind: 'dedicatedDaemonUser' as const, role: 'server' as const, username: 'happier', serviceMode: 'user' as const, adminAccessAtCreation: 'preauthorized' as const },
    reviewedFacts: {
      launch: { provider: { pluginId: 'happier.machine.hetzner', localId: 'hetzner' }, schemaVersion: 1, name: 'Guest', choices: {} },
      optionStatus: 'current' as const,
      billing: { location: 'unknown' as const, stoppedBilling: 'unknown' as const },
      prerequisites: [],
      retentionCapabilities: { supportedIntents: ['start', 'delete'] as const },
      retention: { kind: 'until-delete' as const },
      wakeOnAcceptedMessage: false,
    },
  };
  const rawAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
    v: 1,
    token: 'guest-creation-proof',
    installationRecipient: installationRecipientAnswerFixture(guestKeys, 'guest-install'), binding: {
      actionId: 'machines.setup.adminAccess.set',
      requestId: 'creation-1',
      serverIdentityId: homeId,
      accountId: 'requester',
      custodianAccountId: 'requester',
      machineId: 'guest',
      installationId: 'guest-install',
      accountEncryptionMode: 'plain',
      authentication: { kind: 'account', tokenEpoch: 0 },
      target,
      requestEnvelopeDigest: 'a'.repeat(43),
      managedContinuation: {
        managedId: 'managed-1',
        creationRequestId: 'creation-1',
        expectedIntentRevision: 0,
        acquireRequestEnvelopeDigest: 'b'.repeat(43),
      },
    },
  });
  const sealedAuthorization = sealExternalActionRequesterAccountContextV1({
    authorization: rawAuthorization,
    credentials: { token: 'requester-token' },
    purpose: { kind: 'external_action' },
    ...installationRecipientFixture(guestKeys),
    randomBytes: nacl.randomBytes,
    invocation: {
      caller: { kind: 'host' },
      surface: 'ui',
      authority: 'present_user',
      reviewedParent: { actionId: 'machines.managed.acquire', input: baseAcquire },
    },
  });
  const { openExternalActionRequesterAccountContextV1 } = await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1');
  const { createAdmittedRequesterAccountActionContext } = await import('@/daemon/sessionEncryption/requesterAccountActionContext');
  const opened = openExternalActionRequesterAccountContextV1({
    authorization: sealedAuthorization,
    purpose: { kind: 'external_action' },
    machineId: 'guest',
    installationId: 'guest-install',
    serverIdentityId: homeId,
    installationXWing: installationXWingFixture(guestKeys.secretKey),
    includeInvocation: true,
  });
  expect(opened?.invocation?.reviewedParent).toEqual({ actionId: 'machines.managed.acquire', input: baseAcquire });
  const admittedAuthorization = Object.assign({}, sealedAuthorization, {
    requesterAccountProjection: { isCurrent: async () => true },
  }) as unknown as typeof sealedAuthorization;
  const requesterCtx = createAdmittedRequesterAccountActionContext({
    input: {
      credentials: { token: 'requester-token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
      serverIdentityId: homeId,
      serverHttpBaseUrl: 'https://home.example',
      isCurrent: async () => true,
      invocation: opened!.invocation,
    },
    authorization: admittedAuthorization,
    currentness: { mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0 },
    accountSettingsContext: null,
    settingsPublication: { ensureCurrent: async () => ({ ok: true }), dispose: () => {} } as never,
    savedSecretOperationContext: {} as never,
    observation: { isCurrent: async () => true, dispose: async () => {} } as never,
    onRetire: async () => {},
  });
  const context = {
    surface: 'ui' as const,
    authority: 'present_user' as const,
    actionCaller: { kind: 'host' as const },
    runtimeAccountId: 'requester',
    serverId: homeId,
    serverIdentityId: homeId,
    actionRequestId: 'creation-1',
    externalActionExecutionAuthorization: requesterCtx.authorization,
    externalActionTarget: target,
  };
  const execute = vi.fn(async (_value: unknown, _ctx: unknown) => ({ ok: true as const, result: { status: 'applied' } }));

  const { ManagedAcquireInputV1Schema } = await import('@happier-dev/protocol/machines/managed/actionsV1');
  const parsedAcquire = ManagedAcquireInputV1Schema.parse(baseAcquire);
  expect(readRequesterAccountActionContext(requesterCtx.authorization)).not.toBeNull();
  // Positive: controllerless browser-acquired creation with requesterOwnedReview=true
  const admitted = await invokeAdmittedReviewedChild({
    parent: { actionId: 'machines.managed.acquire', input: parsedAcquire },
    requesterOwnedReview: true,
    actionId: 'machines.setup.adminAccess.set',
    actionInput: adminInput,
    context,
    execute,
  });
  expect(admitted).toEqual({ ok: true, result: { status: 'applied' } });
  expect(execute).toHaveBeenCalledTimes(1);

  // Negative 1: non-requester-owned review without continuation.controller must fail closed (null)
  const nonRequester = await invokeAdmittedReviewedChild({
    parent: opened!.invocation!.reviewedParent,
    requesterOwnedReview: false,
    actionId: 'machines.setup.adminAccess.set',
    actionInput: adminInput,
    context,
    execute,
  });
  expect(nonRequester).toBeNull();

  // Negative 2: controller-bound acquire input without continuation.controller must fail closed (null)
  const controllerDowngrade = await invokeAdmittedReviewedChild({
    parent: {
      actionId: 'machines.managed.acquire',
      input: {
        ...baseAcquire,
        selection: { ...baseAcquire.selection, controller: { machineId: 'ctrl', installationId: 'ctrl-install' } },
        reviewedFacts: { ...baseAcquire.reviewedFacts, controller: { machineId: 'ctrl', installationId: 'ctrl-install' } },
      },
    },
    requesterOwnedReview: true,
    actionId: 'machines.setup.adminAccess.set',
    actionInput: adminInput,
    context,
    execute,
  });
  expect(controllerDowngrade).toBeNull();
});
