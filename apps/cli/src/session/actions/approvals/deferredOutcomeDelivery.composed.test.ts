import axios from 'axios';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { AccountSettingsSchema, ApprovalRequestV2Schema, FeaturesResponseSchema } from '@happier-dev/protocol';
import { ArtifactJsonUpdateHttpInputV1Schema } from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { DeploymentTeardownResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionRequestEnvelopeSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { buildTrustedHostSessionInputAdmissionV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { createCliActionDeps } from '../createCliActionDeps';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { executeExternalAction, type VerifyExternalActionExecutionAuthorization } from '@/daemon/externalActions/executeExternalAction';
import { createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createDeferredOutcomeDeliveryBoundary } from './deferredOutcomeDelivery.testkit';
import { UserMessageSchema } from '@/api/types';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { configuration } from '@/configuration';
import { createCliActionExecutorFromCredentials } from '../createCliActionExecutorFromCredentials';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createArtifactOwnerRecipientFixture, readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { encryptWithDataKey } from '@/api/encryption';
import { encryptSessionPayload, sealSessionStoredContent } from '@/session/transport/encryption/sessionEncryptionContext';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// #117 retained a requester cause on each deferred agent approval. That makes
// its host-produced result protected input even for a plain Account.
it.each(([
  { actionId: 'deployments.environments.create', actionArgs: { requestKey: 'create', contentArtifactId: 'definition',
    contentHeaderVersion: 1, contentBodyVersion: 1, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers' }, failed: false, restrictedCredential: false },
  { actionId: 'deployments.templates.instantiate', actionArgs: { mode: 'apply', machineId: 'machine',
    projectSourceId: 'source', templateRef: { sourceId: 'data-services', itemId: 'redis', version: '0.0.0' } }, failed: false, restrictedCredential: false },
  { actionId: 'deployments.domains.add', actionArgs: { environmentId: 'environment', domainId: 'app.invalid',
    expectedRevision: 2, requestKey: 'domain', content: { hostname: 'app.invalid', target: { service: 'web', containerPort: 80 } } }, failed: true, restrictedCredential: false },
  { actionId: 'projects.sources.update', actionArgs: { sourceId: 'source', expectedRevision: 1, patch: { name: 'Edited' } }, failed: false, restrictedCredential: false, deliveryFailure: 'before_lookup' },
  { actionId: 'projects.sources.update', actionArgs: { sourceId: 'source', expectedRevision: 1, patch: { name: 'Edited' } }, failed: false, restrictedCredential: false, deliveryFailure: 'during_lookup' },
  { actionId: 'projects.sources.update', actionArgs: { sourceId: 'source', expectedRevision: 1, patch: { name: 'Edited' } }, failed: false, restrictedCredential: false, deliveryFailure: 'before_pending' },
  { actionId: 'projects.sources.update', actionArgs: { sourceId: 'source', expectedRevision: 1, patch: { name: 'Edited' } }, failed: false, restrictedCredential: false, deliveryFailure: 'lost_ack' },
  { actionId: 'projects.sources.update', actionArgs: { sourceId: 'source', expectedRevision: 1, patch: { name: 'Edited' } }, failed: false, restrictedCredential: false, standaloneCredential: 'terminal' },
  { actionId: 'projects.sources.update', actionArgs: { sourceId: 'source', expectedRevision: 1, patch: { name: 'Edited' } }, failed: false, restrictedCredential: false, standaloneCredential: 'account' },
  { actionId: 'projects.sources.update', actionArgs: { sourceId: 'source', expectedRevision: 1, patch: { name: 'Edited' } }, failed: false, restrictedCredential: false, encryptionMode: 'e2ee' },
  ...(['account', 'recipient'] as const).map(approvalWriter => ({ actionId: 'projects.sources.update' as const,
    actionArgs: { sourceId: 'source', expectedRevision: 1, patch: { name: 'Edited' } }, failed: false,
    restrictedCredential: false, encryptionMode: 'e2ee' as const, approvalWriter })),
  { actionId: 'projects.sources.update', actionArgs: { sourceId: 'source', expectedRevision: 1, patch: { name: 'Edited' } },
    failed: false, restrictedCredential: false, encryptionMode: 'e2ee', approvalWriter: 'plain-view' },
  { actionId: 'deployments.teardown', actionArgs: { environmentId: 'environment', requestKey: 'teardown', removeEnvironment: true }, failed: false, restrictedCredential: false },
  { actionId: 'deployments.teardown', actionArgs: { environmentId: 'environment', targetLinkId: 'railway-postgres',
    requestKey: 'remove-railway-postgres', providerRemoval: 'delete' }, failed: false, restrictedCredential: false, encryptionMode: 'e2ee',
    actionResult: { ok: true, environmentId: 'environment', revision: 3, deploymentId: 'railway-removal', deploymentRevision: 2, state: 'succeeded' } },
  { actionId: 'deployments.environments.create', actionArgs: { requestKey: 'restricted-create', contentArtifactId: 'definition',
    contentHeaderVersion: 1, contentBodyVersion: 1 }, failed: false, restrictedCredential: true },
] as const).map(scenario => ({ encryptionMode: 'plain' as const, ...scenario })))('settles $actionId delivery with its own credential custody ($encryptionMode, $restrictedCredential, $deliveryFailure, $approvalWriter)', async scenario => {
  await withConfiguredDaemonTestHome({ prefix: 'approval-result-delivery-', env: {
    HAPPIER_SERVER_URL: 'https://approval-home.test', HAPPIER_WEBAPP_URL: 'https://approval-home.test',
    HAPPIER_TOKEN: undefined, HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined,
    HAPPIER_ACCOUNT_SETTINGS_MODE: 'auto', HAPPIER_ACTIONS_SETTINGS_V1: undefined,
  } }, async () => {
  const { actionId, actionArgs, failed } = scenario;
  const actionResult = 'actionResult' in scenario ? DeploymentTeardownResultV1Schema.parse(scenario.actionResult) : { ok: true };
  const authenticationKind = 'standaloneCredential' in scenario ? scenario.standaloneCredential : 'account' as const;
  const canRelay = !scenario.restrictedCredential;
  const mode = scenario.encryptionMode;
  const approvalWriter = 'approvalWriter' in scenario ? scenario.approvalWriter : undefined;
  const serverId = approvalWriter ? 'srv_approval_home' : configuration.activeServerId;
  const accountId = 'owner', machineId = 'machine', sessionId = 'cmv3approvaldeliveryaaaa';
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 0,
    provenance: { v: 1, kind: authenticationKind, authority: authenticationKind === 'terminal' ? 'account_automation' : 'present_user' } })).toString('base64url')}.signature`;
  const secret = new Uint8Array(32).fill(23);
  const credentials = { token, encryption: mode === 'plain' ? null : { type: 'legacy' as const, secret }, credentialProvenance: canRelay ? 'stored_session' as const : 'api_token' as const };
  const sessionCrypto = mode === 'plain' ? { mode, ctx: null } as const
    : { mode, ctx: { encryptionKey: secret, encryptionVariant: 'legacy' as const } } as const;
  const plainView = approvalWriter === 'plain-view';
  const recipient = approvalWriter && !plainView ? await createArtifactOwnerRecipientFixture({ homeId: serverId, accountId, accountSecret: secret }) : undefined;
  let sessionActive = true;
  const deliveryFailure = 'deliveryFailure' in scenario ? scenario.deliveryFailure : undefined;
  const pendingAdmission = vi.fn(async (request: Parameters<typeof origin.machineAdmissionTransport>[0]) => {
    if (deliveryFailure === 'before_pending') return { status: 'rejected', code: 'session_input_target_unavailable' } as const;
    const receipt = await origin.machineAdmissionTransport(request);
    if (deliveryFailure === 'lost_ack') throw new Error('socket closed after dispatch');
    return receipt;
  });
  const origin = await createDeferredOutcomeDeliveryBoundary({ accountId, serverId, serverIdentityId: serverId,
    machineId, sessionId, sessionCrypto, callerAuthority: authenticationKind === 'terminal' ? 'account_automation' : 'present_user',
    readReceiver: () => receiver });
  const { installation, currentness, admittedInputs, delivered } = origin;
  onTestFinished(() => origin.close());
  const lifetime = new AbortController();
  onTestFinished(() => lifetime.abort());
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(FeaturesResponseSchema.parse({ features: {},
    capabilities: { serverIdentity: { serverIdentityId: serverId }, encryption: {
      storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' } } }))));
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: accountId } };
    if (url.endsWith(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) && recipient) {
      return { status: 200, data: { ...createAccountEncryptionCurrentnessFixture({ mode }), ...recipient } };
    }
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode }) };
    if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode, updatedAt: 1 } };
    if (url.endsWith('/v1/account/settings') || url.endsWith('/v2/account/settings')) return { status: 200,
      data: { version: 1, content: { t: 'plain', v: AccountSettingsSchema.parse({}) } } };
    if (url.endsWith(`/v1/machines/${machineId}`)) return { status: 200, data: { machine: {
      id: machineId, kind: 'persistent', active: true, installationId: 'installation',
      installationPublicKey: encodeBase64(installation.publicKey), revokedAt: null, replacedByMachineId: null,
      storageMode: 'plain', access: { custodian: { accountId, displayName: 'Owner' }, role: 'manage',
        resourceMode: 'plain', accessState: 'ready' },
    } } };
    if (deliveryFailure === 'before_lookup' && new URL(url).pathname === '/v2/sessions') {
      return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
    }
    if (url.endsWith('/v1/artifacts/approval')) return { status: 200, data: artifact };
    if (url.endsWith(`/messages/by-local-id/${encodeURIComponent('approval-result:approval')}`)) {
      if (deliveryFailure === 'during_lookup') throw Object.assign(new axios.AxiosError('Session not found'), {
        response: { status: 404, data: { error: 'Session not found' } },
      });
      const retainedContent = origin.readRetainedContent('approval-result:approval');
      if (!retainedContent) throw Object.assign(new axios.AxiosError('Message not found'), {
        response: { status: 404, data: { error: 'Message not found' } },
      });
      return { status: 200, data: { message: { id: 'delivered-outcome', seq: 1, localId: 'approval-result:approval',
        content: retainedContent, createdAt: 2, updatedAt: 2 } } };
    }
    if (deliveryFailure === 'before_lookup' && url.includes(`/v2/sessions/${sessionId}`)) {
      return { status: 404, data: { error: 'Session not found' } };
    }
    if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
      id: sessionId, active: sessionActive, encryptionMode: mode, machineId,
      metadata: sessionCrypto.mode === 'plain' ? JSON.stringify({ machineId })
        : encryptSessionPayload({ ctx: sessionCrypto.ctx, payload: { machineId } }) }) } };
    throw new Error(`Unexpected HTTP path: ${new URL(url).pathname}`);
  });
  const transportFailures: unknown[] = [];
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    try {
    if (deliveryFailure === 'before_lookup' && url.endsWith('/v2/sessions/lookup-by-tags')) {
      return { status: 200, data: { sessions: [] } };
    }
    if (url.endsWith('/v1/artifacts') && approvalWriter) {
      const row = readCarrierMutation(body);
      expect(row).toMatchObject({ id: 'approval', header: expect.any(String), body: expect.any(String),
        dataEncryptionKey: expect.any(String) });
      artifact = { ...artifact, header: String(row.header), body: String(row.body), dataEncryptionKey: String(row.dataEncryptionKey) };
      return { status: 200, data: artifact };
    }
    if (url.endsWith('/v1/artifacts/read')) return { status: 200, data: artifactReadResponse(body,
      id => id === artifact.id ? artifact : null).data };
    if (url.endsWith('/v1/artifacts/approval')) {
      const updated = ArtifactJsonUpdateHttpInputV1Schema.parse(body);
      if (updated.expectedHeaderVersion !== artifact.headerVersion || updated.expectedBodyVersion !== artifact.bodyVersion) {
        return { status: 200, data: { success: false, error: 'version-mismatch' } };
      }
      artifact = { ...artifact, header: updated.header ?? artifact.header, body: updated.body ?? artifact.body,
        headerVersion: artifact.headerVersion + 1, bodyVersion: artifact.bodyVersion + 1 };
      return { status: 200, data: { success: true, headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion } };
    }
    if (url.endsWith('/execution-authorization/verify')) return { status: 200, data: { ok: true } };
    const carrier = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
    const envelope = ExternalActionRequestEnvelopeSchema.parse(carrier.success ? carrier.data.envelope : body);
    if (envelope.v !== 1) throw new Error('Plain Account fixture');
    if (url.endsWith('/execution-authorization')) return { status: 200, data: { v: 1, token: 'home-admission', binding: {
      serverIdentityId: serverId, accountId, custodianAccountId: accountId,
      authentication: { kind: authenticationKind, tokenEpoch: 0 }, accountEncryptionMode: 'plain',
      machineId, installationId: 'installation', actionId: 'session.message.send',
      requestId: envelope.requestId, target: envelope.target,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
    } } };
    expect(new URL(url).pathname).toBe('/v1/actions/session.message.send');
    // Only network boundaries are replaced. The receiving external Action,
    // installation-private requester custody and Session input author stay real.
    const received = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: 'session.message.send', envelope,
      principal: { accountId, authority: 'present_user', authentication: { kind: authenticationKind, tokenEpoch: 0 } },
      ...(carrier.success ? { executionAuthorization: carrier.data.executionAuthorization } : {}),
      currentMachineId: machineId, currentAccountId: accountId, currentServerId: serverId,
      ...(envelope.target?.kind === 'session' ? { currentSessionId: sessionId } : {}),
      currentInstallationId: 'installation', currentServerHttpBaseUrl: 'https://approval-home.test',
      externalActionMachineRequestPrivateKey: installation.secretKey,
      verifyExecutionAuthorization,
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials, serverApiUrl: 'https://approval-home.test' }),
      executor: receiver,
      prepareRequesterAccountContext: input => prepareRequesterAccountActionContext({ ...input,
        purpose: { kind: 'external_action' }, machineId, installationId: 'installation',
        installationPrivateKey: installation.secretKey, serverId, serverIdentityId: serverId,
        serverHttpBaseUrl: 'https://approval-home.test',
        isCurrent: () => verifyExecutionAuthorization({ authorization: input.authorization,
          effectActionId: input.authorization.binding.actionId, target: input.authorization.binding.target }),
        isCustodyCurrent: async () => !lifetime.signal.aborted, createExecutor: () => receiver,
      }),
    });
    for (const call of receivingExecute.mock.results) {
      if (call.type === 'throw') transportFailures.push(call.value);
      else if (call.type === 'return') await Promise.resolve(call.value).catch(error => { transportFailures.push(error); });
    }
    if (received.kind !== 'response') throw new Error(`Receiving Action refused: ${received.errorCode}`);
    return { status: 200, data: received.prepared.response };
    } catch (error) { transportFailures.push(error); throw error; }
  });
  const status = failed ? 'failed' : 'executed';
  const stored = ApprovalRequestV2Schema.parse({ v: 2, status, createdAtMs: 1, updatedAtMs: 2,
    createdBy: { surface: 'agent' }, requestedSurface: 'agent', approval: { flow: 'deferred', result: 'required' },
    actionId, actionArgs, summary: 'Reviewed deployment change',
    decision: { kind: 'approve', decidedAtMs: 1, authority: 'present_user' },
    execution: failed ? { executedAtMs: 2, ok: false, errorCode: 'required_fact_unavailable', error: 'required_fact_unavailable' }
      : { executedAtMs: 2, ok: true, result: actionResult },
    executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', accountId, serverId, serverIdentityId: serverId,
      sessionId, machineId, ...(approvalWriter ? { requesterSessionMachineId: machineId } : {}), caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      actionId, requestId: 'original', actionRequestAttributionV1: {
        requestRef: 'original-person-input', requester: { serverId, accountId }, persona: { serverId, sessionId }, origin: null } } });
  const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode: plainView ? 'plain' : mode });
  const sealArtifact = (value: unknown) => resource.mode === 'plain' ? encodePlainArtifactStoredContent(value)
    : encodeBase64(encryptWithDataKey(value, resource.dataKey));
  const initialArtifact = { id: 'approval', ownerAccountId: plainView ? 'other-account' : accountId,
    access: plainView ? 'view' : 'owner', encryptionMode: resource.mode, publicAudience: 'none',
    dataEncryptionKey: resource.dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
    header: sealArtifact(buildApprovalRequestArtifactHeaderV1(stored)),
    body: sealArtifact({ body: JSON.stringify(stored) }),
    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2 };
  let artifact = initialArtifact;
  const deps = createCliActionDeps({ credentials, token, ...sessionCrypto, sessionId: '', serverId,
    serverIdentityId: serverId, serverHttpBaseUrl: 'https://approval-home.test' });
  const verifyExecutionAuthorization: VerifyExternalActionExecutionAuthorization = input =>
    verifyExternalActionExecutionAuthorizationCurrent({ ...input, privateKey: installation.secretKey,
      installationId: 'installation', serverHttpBaseUrl: 'https://approval-home.test' });
  const receiver = createActionExecutor(createCliActionDeps({ credentials, token, ...sessionCrypto,
    sessionId: '', serverId, serverIdentityId: serverId, serverHttpBaseUrl: 'https://approval-home.test',
    externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: installation.secretKey,
    machineAdmissionTransport: pendingAdmission,
  }));
  const receivingExecute = vi.spyOn(receiver, 'execute');
  const outcomeReplayArtifacts = origin.replayArtifacts;
  const executor = 'standaloneCredential' in scenario
    ? createCliActionExecutorFromCredentials({ credentials, serverId, serverIdentityId: serverId,
      serverApiUrl: 'https://approval-home.test',
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: AccountSettingsSchema.parse({}) }) })
    : mode === 'e2ee' ? receiver : createActionExecutor(deps);
  if (plainView) {
    expect(await deps.approvalsGet?.({ artifactId: 'approval', serverId })).toMatchObject({
      status, executionOriginV1: { accountId, serverId, serverIdentityId: serverId, requesterSessionMachineId: machineId, sessionId },
    });
    await receiver.replayApprovedApprovalRequest({ artifactId: 'approval',
      currentAccount: { accountId, serverId, serverIdentityId: serverId }, publishRecordedResultForMachineId: machineId });
    expect(origin.readMachineAdmissionRequests()).toBe(0);
    expect([...delivered]).toEqual([]);
    return;
  }
  if (approvalWriter && recipient) {
    const writer = createAccountArtifactStore({ serverIdentityId: serverId, getAccountEncryptionMode: async () => 'e2ee',
      credentials: approvalWriter === 'account' ? credentials
        : { token, encryption: null, accountXWingPublicKey: decodeBase64(recipient.signedXWingRecipient.binding.xWingDraft11Pk, 'base64url') } });
    await writer.create({ artifactId: 'approval', header: buildApprovalRequestArtifactHeaderV1(stored),
      body: JSON.stringify(stored) });
    const read = { artifactId: 'approval', serverId };
    expect(await deps.approvalsGet?.(read)).toMatchObject({ status, executionOriginV1: { requesterSessionMachineId: machineId } });
    const currentAccount = { accountId, serverId, serverIdentityId: serverId };
    await receiver.replayApprovedApprovalRequest({ artifactId: 'approval', currentAccount, publishRecordedResultForMachineId: machineId });
    expect([...delivered]).toEqual(approvalWriter === 'account' ? ['approval-result:approval'] : []);
    if (approvalWriter === 'recipient') {
      expect(await receiver.execute('approval.request.decide', { artifactId: 'approval', decision: 'approve' }, {
        surface: 'cli', authority: 'present_user', runtimeAccountId: accountId, serverId, serverIdentityId: serverId,
      })).toMatchObject({ ok: true, result: { status, delivery: { status: 'accepted' } } });
    }
    await receiver.replayApprovedApprovalRequest({ artifactId: 'approval', currentAccount, publishRecordedResultForMachineId: machineId });
    expect([...delivered]).toEqual(['approval-result:approval']);
    expect(origin.readMachineAdmissionRequests()).toBe(1);
    return;
  }
  if (deliveryFailure) {
    const result = await receiver.execute('approval.request.decide', { artifactId: 'approval', decision: 'approve' }, {
      surface: 'cli', authority: 'present_user', runtimeAccountId: accountId, serverId, serverIdentityId: serverId,
    });
    expect(result).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true },
      delivery: deliveryFailure === 'lost_ack'
        ? { status: 'outcomeUnknown', code: 'machine_admission_acknowledgement_failed' }
        : { status: 'rejected', code: 'session_input_target_unavailable' } } });
    expect(pendingAdmission).toHaveBeenCalledTimes(deliveryFailure === 'before_pending' || deliveryFailure === 'lost_ack' ? 1 : 0);
    expect([...delivered]).toEqual(deliveryFailure === 'lost_ack' ? ['approval-result:approval'] : []);
    return;
  }
  let recordedDelivery: unknown;
  if (canRelay) {
    // The hosting origin has its authenticated Machine transport. Settle its
    // already-recorded outcome before the standalone deciding CLI rejoins it.
    const originResult = await receiver.execute('approval.request.decide', { artifactId: 'approval', decision: 'approve' }, {
      surface: 'cli', authority: 'present_user', runtimeAccountId: accountId, serverId, serverIdentityId: serverId,
    });
    expect(originResult).toMatchObject({ ok: true, result: { status, delivery: { status: 'accepted' } } });
    if (!originResult.ok || !originResult.result || typeof originResult.result !== 'object' || !('delivery' in originResult.result)) {
      throw new Error('Missing original delivery receipt');
    }
    recordedDelivery = originResult.result.delivery;
    sessionActive = false;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await executor.execute('approval.request.decide', {
      artifactId: 'approval', decision: 'approve' }, { surface: 'cli', authority: 'present_user', runtimeAccountId: accountId,
      serverId, serverIdentityId: serverId });
    expect(transportFailures).toEqual([]);
    // The run record answers the decision; a restricted credential's refused
    // delivery is its own receipt beside it, never the decision's failure.
    expect(result, JSON.stringify(result)).toMatchObject(canRelay
      ? { ok: true, result: { status, delivery: recordedDelivery } }
      : { ok: true, result: { status, delivery: { status: 'rejected', code: 'session_input_target_unavailable' } } });
  }
  for (const authored of admittedInputs) {
    if (authored.content.type !== 'text') throw new Error('Expected outcome text');
    expect(JSON.parse(authored.content.text)).toMatchObject({ actionId, status: failed ? 'failed' : 'executed',
      ...(failed ? {} : { execution: { ok: true, result: actionResult } }) });
  }
  expect([...delivered]).toEqual(canRelay ? ['approval-result:approval'] : []);
  expect(origin.readMachineAdmissionRequests()).toBe(canRelay ? 1 : 0);
  if ('standaloneCredential' in scenario) {
    // Both standalone principals read the saved delivery without reaching the origin again.
    expect(outcomeReplayArtifacts).toEqual([]);
  }
  if (canRelay) {
    if (!stored.executionOriginV1) throw new Error('Missing stored execution origin');
    // The native origin already published this localId before the deciding CLI
    // returned. Every rejoin must retain that same canonical protected input.
    const originalInput = buildTrustedHostSessionInputAdmissionV1('mcp', stored.executionOriginV1.actionRequestAttributionV1);
    expect(admittedInputs[0]).toMatchObject({ meta: {
      happierProvenanceV1: originalInput.provenance, happierInputRequestV1: originalInput.request,
    } });
    expect(admittedInputs).toEqual([admittedInputs[0]]);
  }
  if (mode === 'e2ee') {
    const originalInput = UserMessageSchema.parse(admittedInputs[0]);
    // Exercise recovery when Session input exists and its delivery receipt was never saved.
    artifact = initialArtifact;
    // A matching localId is insufficient when the retained result differs.
    origin.setRetainedContent('approval-result:approval', sealSessionStoredContent({ ...sessionCrypto, payload: {
      ...originalInput, content: { type: 'text', text: 'different outcome' },
    } }));
    expect(await executor.execute('approval.request.decide', { artifactId: 'approval', decision: 'approve' }, {
      surface: 'cli', authority: 'present_user', runtimeAccountId: accountId, serverId, serverIdentityId: serverId,
    })).toMatchObject({ ok: true, result: { status, delivery: { status: 'rejected', code: 'session_input_idempotency_conflict' } } });
    // Never reinterpret a plain envelope as the E2EE Session's retained input.
    artifact = initialArtifact;
    origin.setRetainedContent('approval-result:approval', { t: 'plain', v: originalInput });
    const plainEnvelope = await executor.execute('approval.request.decide', { artifactId: 'approval', decision: 'approve' }, {
      surface: 'cli', authority: 'present_user', runtimeAccountId: accountId, serverId, serverIdentityId: serverId,
    });
    expect(plainEnvelope).toMatchObject({ ok: true, result: { status } });
    expect(['rejected', 'outcomeUnknown']).toContain(plainEnvelope.ok
      && (plainEnvelope.result as { delivery?: { status?: string } }).delivery?.status);
    expect(admittedInputs).toEqual([originalInput]);
    expect(origin.readMachineAdmissionRequests()).toBe(1);
  }
  });
});

it.each(['same', 'cross', 'offline', 'legacy', 'approve',
  'approve-app-closed', 'reject-app-closed', 'reject-machine-reconnected', 'approve-app-open',
  'reject-other-machine', 'reject-other-account', 'reject-with-receipt',
] as const)('delivers a deferred approval result (%s)', async placement => {
  const { socketRpcCodec } = await import('@happier-dev/sync-client');
  const { buildApprovalExecutionOriginV1 } = await import('@happier-dev/protocol/actions/executor/approvalOrigins');
  const { RPC_METHODS } = await import('@happier-dev/protocol/rpc/methods');
  const { registerApprovalRpcHandlers } = await import('@/rpc/handlers/approvals');
  const { createRequesterCurrentnessSocketHarness } = await import('@/testkit/backends/requesterCurrentnessSocketHarness');
  const { createOriginDaemonApprovalOutcomePublisher } = await import('./publishOutcome');
  const accountId = 'requester', serverId = 'srv_delivery_repro', sessionId = 'asking-session';
  const sourceMachine = 'machine-x', targetMachine = placement === 'same' ? sourceMachine : 'machine-y';
  const actionId = 'deployments.templates.instantiate';
  const actionArgs = { mode: 'apply', serverId, machineId: targetMachine, projectSourceId: 'source',
    templateRef: { sourceId: 'apps', itemId: 'web', version: '1',
      ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
    environment: { kind: 'create', requestKey: 'install', name: 'Web', controllerMachineId: targetMachine,
      protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers' },
    target: { kind: 'new', installationId: 'installed' }, destination: { kind: 'stored' }, bindings: [],
    domainBindings: [{ templateDomainId: 'web', hostname: 'web.example.test' }] };
  const caller = { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } as const;
  const target = { kind: 'machine', machineId: targetMachine } as const;
  const requestId = 'original-fixture';
  const envelope = { v: 1, requestId, target, input: actionArgs } as const;
  const recoveringFromFeed = placement.includes('-');
  const approving = placement.startsWith('approve');
  const { signExternalActionApprovalInputV1, computeExternalActionRequestEnvelopeDigestV1 } = await import('@happier-dev/protocol/actions/externalActionExecutionAuthorization');
  const { projectDeploymentPreparationAdmissionV1 } = await import('@happier-dev/protocol/deployments/deploymentPreparationAdmissionV1');
  const { default: nacl } = await import('tweetnacl');
  const installation = nacl.sign.keyPair();
  const executionOriginV1 = buildApprovalExecutionOriginV1({ actionId, input: actionArgs, targetSessionId: null,
    context: { surface: 'agent', authority: 'account_automation', serverId, serverIdentityId: serverId,
      runtimeAccountId: accountId, defaultSessionId: sessionId,
      defaultSessionMachineId: approving ? targetMachine : sourceMachine,
      actionRequestId: requestId, actionCaller: caller,
      ...(approving ? {
        externalActionTarget: target, originalActionEnvelope: envelope, callerPermissionMode: null,
        sessionInputSource: { via: 'action', sourceSessionId: sessionId, sourceTurnId: 'source-turn' },
        externalActionExecutionAuthorization: { v: 1, token: 'fixture-approval-origin', binding: {
          serverIdentityId: serverId, accountId, authentication: { kind: 'account', tokenEpoch: 0 },
          accountEncryptionMode: 'plain', machineId: targetMachine, actionId, requestId, target,
          custodianAccountId: 'target-owner', installationId: actionArgs.target.installationId,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
          deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, actionArgs),
          sessionActionOrigin: { v: 1, caller, sourceTurnId: 'source-turn', callerPermissionMode: null, requestId },
          sessionActionSource: { machineId: sourceMachine, installationId: 'source-installation' },
        } },
        signExternalActionApprovalInput: ({ authorization, input, actionId, target }) =>
          signExternalActionApprovalInputV1({ authorizationToken: authorization.token, input, actionId, target,
            privateKey: installation.secretKey }),
      } : {}) } });
  expect(executionOriginV1).toMatchObject({ machineId: targetMachine, caller: { sessionId } });
  expect(executionOriginV1?.requesterSessionMachineId).toBe(sourceMachine);
  let online = placement !== 'offline';
  const outcomeStatus = approving ? 'executed' : 'rejected';
  if (placement === 'legacy' && executionOriginV1) Reflect.deleteProperty(executionOriginV1, 'requesterSessionMachineId');
  const { decideApprovalRequestTransition, settleApprovalRequestReplayInputs } = await import('@happier-dev/protocol/approvals/approvalRequestTransition');
  let stored = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
    createdBy: { surface: 'agent', sessionId }, requestedSurface: 'agent', approval: { flow: 'deferred', result: 'required' },
    actionId, actionArgs, summary: 'Fixture approval', executionOriginV1 });
  const credentials = { token: 'fixture', encryption: null, credentialProvenance: 'stored_session' as const };
  const transport = await createRequesterCurrentnessSocketHarness();
  onTestFinished(() => transport.close());
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    const machineId = url.endsWith(sourceMachine) ? sourceMachine : targetMachine;
    return { status: 200, data: { machine: { id: machineId, kind: 'persistent', active: true,
      storageMode: 'plain', access: { custodian: { accountId: machineId === sourceMachine ? accountId : 'target-owner',
        displayName: 'Fixture' }, role: machineId === sourceMachine ? 'manage' : 'use', resourceMode: 'plain', accessState: 'ready' } } } };
  });
  const inputs: unknown[] = [];
  const admittedKeys = new Set<string>();
  const attemptedKeys: string[] = [];
  let releaseConcurrentSenders: (() => void) | undefined;
  const concurrentSenders = placement === 'approve-app-open'
    ? new Promise<void>(resolve => { releaseConcurrentSenders = resolve; })
    : undefined;
  const sendSessionInput: NonNullable<ActionExecutorDeps['sessionSendMessage']> = async ({ sessionId, localId, message }) => {
    attemptedKeys.push(localId);
    if (concurrentSenders) {
      if (attemptedKeys.length === 2) releaseConcurrentSenders?.();
      await concurrentSenders;
    }
    if (admittedKeys.has(localId)) return { status: 'alreadyAccepted', localId };
    admittedKeys.add(localId);
    inputs.push({ sessionId, localId, outcome: JSON.parse(message) });
    return { status: 'accepted', localId };
  };
  const store = { approvalsGet: async () => stored,
    approvalsUpdate: async ({ request, expectedStatus }: { request: unknown; expectedStatus?: typeof stored.status }) => {
      const next = ApprovalRequestV2Schema.parse(request);
      const transition = decideApprovalRequestTransition(stored, next, { expectedStatus });
      if (!transition.ok) return transition;
      stored = next;
      return { ok: true } as const;
    } };
  const receiver = createActionExecutor({ ...store, sessionSendMessage: sendSessionInput });
  let receiverAccount = { accountId, serverId, serverIdentityId: serverId };
  const handlers = new Map<string, Parameters<Parameters<typeof registerApprovalRpcHandlers>[0]['rpcHandlerManager']['registerHandler']>[1]>();
  registerApprovalRpcHandlers({ actionExecutor: { ...receiver, replayApprovedApprovalRequest: (args, ingress) =>
    receiver.replayApprovedApprovalRequest({ ...args, currentAccount: receiverAccount }, ingress) },
    rpcHandlerManager: { registerHandler: (method, handler) => { handlers.set(method, handler); } } });
  const destinations: string[] = [];
  const replay = handlers.get(RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED)!;
  const receive = (machineId: string, custodianAccountId: string, params: unknown) =>
    replay(params, { callerAuthority: 'present_user', signal: new AbortController().signal,
      machineAdmission: { actorAccountId: accountId, custodianAccountId, machineId, installationId: 'installation',
        role: custodianAccountId === accountId ? 'manage' : 'use', encryptionMode: 'plain' },
      verifyMachineAdmissionCurrent: async () => true });
  transport.server.on('connection', socket => socket.on('rpc-call', async (
    packet: { method: string; params: unknown }, acknowledge: (value: unknown) => void,
  ) => {
    const codec = { mode: 'plain' } as const;
    const decoded = await socketRpcCodec.decodeRequestParams(codec, packet.params, packet.method);
    const machineId = packet.method.split(':')[0]!;
    destinations.push(machineId);
    if (!online && machineId === sourceMachine) {
      acknowledge({ ok: false, error: 'RPC target unavailable', errorCode: 'target_unavailable' });
      return;
    }
    const outcome = await receive(machineId, machineId === sourceMachine ? accountId : 'target-owner', decoded.params);
    acknowledge({ ok: true, result: await socketRpcCodec.encodeResponse(codec, outcome, decoded.callId) });
  }));
  const artifactId = 'approval-fixture';
  const effectDestinations: string[] = [];
  const appPublisher = createOriginDaemonApprovalOutcomePublisher({ credentials, serverUrl: transport.serverUrl });
  const decider = createActionExecutor({ ...store,
    approvalRequestOutcomePublication: recoveringFromFeed && placement !== 'reject-with-receipt' ? async () => null : appPublisher,
    ...(approving ? {
    // The remote effect boundary returns the terminal execution acknowledgement.
    // Its signed effect cannot author input for the unrelated asking Session.
    approvalRequestApprovedReplay: async ({ request }) => {
      effectDestinations.push(request.executionOriginV1!.machineId!);
      const execution = { executedAtMs: 3, ok: true, result: { ok: true } } as const;
      stored = ApprovalRequestV2Schema.parse({ ...settleApprovalRequestReplayInputs(stored), status: 'executed', updatedAtMs: 3,
        decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' }, execution });
      return { ok: true as const, result: { ok: true, status: 'executed', execution } };
    },
  } : {}) });
  const decision = { artifactId, decision: approving ? 'approve' : 'reject' };
  const context = { surface: approving ? 'ui' : 'cli', authority: 'present_user',
    runtimeAccountId: accountId, serverId, serverIdentityId: serverId } as const;
  const decide = () => decider.execute('approval.request.decide', decision, context);
  const first = await decide();
  if (recoveringFromFeed) {
    const { ApiMachineClient } = await import('@/api/apiMachine');
    const persistence = await import('@/persistence');
    const { emptyAccountSettingsHistoryCaptureResponse } = await import('@/settings/accountSettings/emptyAccountSettingsHistoryCapture.testkit');
    const { getActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot, clearActiveAccountSettingsSnapshot } =
      await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
    const { resolveAccountSettingsScopeKeyForToken } = await import('@/settings/accountSettings/accountSettingsScopeKey');
    const { APPROVAL_ARTIFACT_KINDS_V1 } = await import('@happier-dev/protocol/approvals/approvalArtifactKindV1');
    vi.stubEnv('HAPPY_ENABLE_V2_CHANGES', 'true');
    const reconnecting = placement === 'reject-machine-reconnected';
    const wrongMachine = placement === 'reject-other-machine';
    const wrongAccount = placement === 'reject-other-account';
    const receipted = placement === 'reject-with-receipt';
    const installedAccount = wrongAccount ? 'installed-account' : accountId;
    const cursor = 17;
    const readCursor = vi.spyOn(persistence, 'readAccountChangesCursor').mockResolvedValue(cursor);
    const writeCursor = vi.spyOn(persistence, 'writeAccountChangesCursor').mockResolvedValue(undefined);
    const reads: string[] = [];
    const previousSettings = getActiveAccountSettingsSnapshot();
    setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse({}), rawSettings: {},
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token) });
    onTestFinished(() => {
      clearActiveAccountSettingsSnapshot();
      if (previousSettings) setActiveAccountSettingsSnapshot(previousSettings);
    });
    vi.mocked(axios.get).mockImplementation(async url => {
      const request = new URL(url);
      if (request.pathname === '/v1/account/profile') return { status: 200, data: { id: installedAccount } };
      if (request.pathname === '/v2/changes') {
        expect(request.searchParams.get('after')).toBe(String(cursor));
        return { status: 200, data: { changes: [
          { cursor: cursor + 1, kind: 'artifact', entityId: 'unrelated', changedAt: 2,
            hint: { artifactKinds: ['v1:other:bot_template.v1'] } },
          { cursor: cursor + 2, kind: 'artifact', entityId: artifactId, changedAt: 3,
            hint: reconnecting ? null : { artifactKinds: [`v1:other:${APPROVAL_ARTIFACT_KINDS_V1.builtIn}`] } },
        ], nextCursor: cursor + 2 } };
      }
      if (request.pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (request.pathname === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: [] } };
      if (request.pathname === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (request.pathname === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      const history = emptyAccountSettingsHistoryCaptureResponse(request.pathname);
      if (history) return history;
      throw new Error(`Unexpected approval changes request: ${request.pathname}`);
    });
    const client = new ApiMachineClient(credentials.token, {
      id: wrongMachine ? 'other-machine' : sourceMachine, encryptionMode: 'plain',
      metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
    }, undefined, { resolveCurrentServerIdentityId: () => serverId });
    client.onConnectedServicesProjection(async () => {});
    const feedExecutor = createActionExecutor({ ...store, approvalsGet: async ({ artifactId: id }) => {
      reads.push(id);
      return id === artifactId ? stored : null;
    }, sessionSendMessage: sendSessionInput });
    Object.assign(client, { externalActionIngressOwner: { executor: feedExecutor, currentServerId: serverId } });
    expect(stored.status).toBe(outcomeStatus);
    expect(stored.delivery?.status).toBe(receipted ? 'accepted' : undefined);
    try {
      const catchUp = (client as unknown as { syncChangesOnConnect(options: { reason: 'live' | 'reconnect' }): Promise<void> })
        .syncChangesOnConnect({ reason: reconnecting ? 'reconnect' : 'live' });
      if (placement === 'approve-app-open') {
        await Promise.all([catchUp, receive(sourceMachine, accountId, { artifactId })]);
        expect(attemptedKeys).toEqual([`approval-result:${artifactId}`, `approval-result:${artifactId}`]);
      } else {
        await catchUp;
      }
      expect(inputs).toEqual(wrongMachine || wrongAccount ? [] : [{
        sessionId, localId: `approval-result:${artifactId}`, outcome: expect.objectContaining({ status: outcomeStatus }),
      }]);
      expect(reads).toEqual([artifactId]);
      expect(stored.delivery?.localId).toBe(wrongMachine || wrongAccount ? undefined : `approval-result:${artifactId}`);
      expect(readCursor).toHaveBeenCalledWith(installedAccount);
      expect(writeCursor).toHaveBeenCalledWith(installedAccount, cursor + 2);
      expect(effectDestinations).toEqual(approving ? [targetMachine] : []);
    } finally {
      await client.shutdown();
    }
    return;
  }
  if (placement === 'legacy') {
    expect(first).toMatchObject({ ok: true, result: { status: 'rejected', delivery: {
      status: 'rejected', failureCause: { errorCode: 'requester_account_material_unavailable' },
    } } });
    expect(destinations).toEqual([targetMachine]);
    expect(inputs).toEqual([]);
    return;
  }
  if (placement === 'offline') {
    expect(first).toMatchObject({ ok: true, result: { status: 'rejected', delivery: {
      status: 'rejected', failureCause: { errorCode: 'target_unavailable', phase: 'approval.result.delivery' },
    } } });
    expect(stored.delivery).toMatchObject({ status: 'rejected' });
    expect(destinations).toEqual([sourceMachine]);
    expect(inputs).toEqual([]);
    online = true;
  }
  const result = placement === 'offline' ? await decide() : first;
  expect(result).toMatchObject({ ok: true, result: {
    status: outcomeStatus, delivery: { status: 'accepted', localId: 'approval-result:approval-fixture' },
  } });
  expect(stored.delivery).toMatchObject({ status: 'accepted' });
  const savedDecision = stored.decision;
  expect(await decide()).toEqual(result);
  expect(stored.decision).toEqual(savedDecision);
  expect(destinations).toEqual(placement === 'offline' ? [sourceMachine, sourceMachine] : [sourceMachine]);
  expect(effectDestinations).toEqual(approving ? [targetMachine] : []);
  if (placement === 'cross') {
    await expect(receive(targetMachine, 'target-owner', { artifactId }))
      .resolves.toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
    await expect(receive('machine-z', accountId, { artifactId }))
      .resolves.toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
    receiverAccount = { ...receiverAccount, serverIdentityId: 'srv_other_home' };
    await expect(receive(sourceMachine, accountId, { artifactId }))
      .resolves.toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
    receiverAccount = { ...receiverAccount, serverIdentityId: serverId, accountId: 'other-account' };
    await expect(receive(sourceMachine, accountId, { artifactId }))
      .resolves.toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
  }
  expect(inputs).toMatchObject([{ sessionId, localId: 'approval-result:approval-fixture', outcome: { status: outcomeStatus } }]);
});

it('sends an answer refused on the way again only for a person, through the real Home', async () => {
  const { randomUUID } = await import('node:crypto');
  const { io } = await import('socket.io-client');
  const { createDeploymentSocketHome } = await import('../../../../../server/sources/testkit/deploymentSocketHome.testkit.mjs');
  const { buildApprovalExecutionOriginV1 } = await import('@happier-dev/protocol/actions/executor/approvalOrigins');
  const { decideApprovalRequestTransition } = await import('@happier-dev/protocol/approvals/approvalRequestTransition');
  const { signMachineInstallationProof } = await import('@happier-dev/protocol/machines/identity/installationIdentity');
  const { RPC_METHODS } = await import('@happier-dev/protocol/rpc/methods');
  const { SOCKET_RPC_EVENTS } = await import('@happier-dev/protocol/socketRpc');
  const { buildCurrentCliClientCompatibilitySocketAuth } = await import('@/api/clientCompatibility/cliClientCompatibility');
  const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
  const { authorizeMachineRpcRequest, verifyMachineRpcAdmissionCurrent } = await import('@/api/machine/machineRpcAuthorization');
  const { RpcHandlerManager } = await import('@/api/rpc/RpcHandlerManager');
  const { registerApprovalRpcHandlers } = await import('@/rpc/handlers/approvals');
  const { createOriginDaemonApprovalOutcomePublisher } = await import('./publishOutcome');

  const home = await createDeploymentSocketHome();
  onTestFinished(() => home.close());
  const { accountId, serverId, machineId, installationId, baseUrl, daemonToken } = home;
  if (!daemonToken) throw new Error('Missing the CLI login');
  const actionId = 'projects.sources.update';
  const actionArgs = { sourceId: 'source', expectedRevision: 1, patch: { name: 'Edited' } };
  const savedRefusal = { status: 'rejected', code: 'session_input_target_unavailable', effectAttempted: false,
    failureCause: { phase: 'session.message.input_schema', errorClass: 'Error', errorCode: null, httpStatus: null } } as const;

  // The decider and the computer share one record here. Storing it at the Home is covered by the app's real-Home suite.
  const requests = new Map<string, ReturnType<typeof ApprovalRequestV2Schema.parse>>();
  const store = { approvalsGet: async ({ artifactId }: { artifactId: string }) => requests.get(artifactId),
    approvalsUpdate: async ({ artifactId, request, expectedStatus }: {
      artifactId: string; request: unknown; expectedStatus?: ReturnType<typeof ApprovalRequestV2Schema.parse>['status'];
    }) => {
      const next = ApprovalRequestV2Schema.parse(request);
      const transition = decideApprovalRequestTransition(requests.get(artifactId)!, next, { expectedStatus });
      if (!transition.ok) return transition;
      requests.set(artifactId, next);
      return { ok: true } as const;
    } };

  const sent: string[] = [];
  const stamped = new Map<string, string | undefined>();
  const refusedOnTheWay = new Set<string>();
  const receiver = createActionExecutor({ ...store, sessionSendMessage: async ({ localId }) => {
    sent.push(localId!);
    return { status: 'accepted', localId };
  } });
  const computer = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain', logger: () => {},
    authorizeRequest: request => authorizeMachineRpcRequest(request, { machineId,
      resolveCustodianAccountId: async () => accountId, resolveInstallationId: () => installationId,
      verifyMachineAdmission: input => verifyMachineRpcAdmissionCurrent({ ...input,
        privateKey: home.keys.secretKey, daemonToken, serverHttpBaseUrl: baseUrl }) }) });
  registerApprovalRpcHandlers({ actionExecutor: { ...receiver, replayApprovedApprovalRequest: (args, ingress) =>
    receiver.replayApprovedApprovalRequest({ ...args, currentAccount: { accountId, serverId, serverIdentityId: serverId } }, ingress) },
    rpcHandlerManager: { registerHandler: (method, handler) => computer.registerHandler(method, async (input, context) => {
      if (method === RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED) {
        const { artifactId } = input as { artifactId: string };
        stamped.set(artifactId, context?.callerAuthority);
        // Another reviewer's attempt was refused after this decider's read and before this one.
        if (refusedOnTheWay.has(artifactId)) requests.set(artifactId,
          ApprovalRequestV2Schema.parse({ ...requests.get(artifactId), delivery: savedRefusal }));
      }
      return await handler(input, context);
    }) } });
  const socket = io(baseUrl, { path: '/v1/updates', transports: ['websocket'], autoConnect: false, reconnection: false,
    auth: { token: daemonToken, clientType: 'machine-scoped', machineId, installationId,
      installationPublicKey: encodeBase64(home.keys.publicKey, 'base64url'),
      installationProof: signMachineInstallationProof({ payload: { version: 1, installationId, machineId, accountId },
        privateKey: home.keys.secretKey }),
      ...buildCurrentCliClientCompatibilitySocketAuth('daemon') } });
  onTestFinished(() => { socket.close(); });
  socket.on(SOCKET_RPC_EVENTS.REQUEST, (request, acknowledge) => {
    void runWithServerHttpBaseUrl(baseUrl, () => computer.handleRequest(request, undefined, 'authenticated_home_socket')).then(acknowledge);
  });
  socket.on('connect', () => computer.onSocketConnect(socket));
  socket.on('disconnect', () => computer.onSocketDisconnect());
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
    socket.connect();
  });
  expect(await computer.waitForRegisteredHandlers([RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED], { timeoutMs: 10_000 }))
    .toEqual({ status: 'ready' });

  const decider = createActionExecutor({ ...store, approvalRequestOutcomePublication: createOriginDaemonApprovalOutcomePublisher({
    credentials: { token: daemonToken, encryption: null, credentialProvenance: 'stored_session' }, serverUrl: baseUrl }) });
  const decide = async (authority: 'present_user' | 'account_automation' | undefined, refused: boolean) => {
    const artifactId = randomUUID(), requestId = randomUUID(), sessionId = 'asking-session';
    requests.set(artifactId, ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'agent', sessionId }, requestedSurface: 'agent', approval: { flow: 'deferred', result: 'required' },
      actionId, actionArgs, summary: 'Rename the source',
      executionOriginV1: buildApprovalExecutionOriginV1({ actionId, input: actionArgs, targetSessionId: null,
        context: { surface: 'agent', authority: 'account_automation', serverId, serverIdentityId: serverId, runtimeAccountId: accountId,
          defaultSessionId: sessionId, defaultSessionMachineId: machineId, actionRequestId: requestId,
          actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } } }) }));
    if (refused) refusedOnTheWay.add(artifactId);
    const result = await decider.execute('approval.request.decide', { artifactId, decision: 'reject' }, {
      surface: 'cli', ...(authority ? { authority } : {}), runtimeAccountId: accountId, serverId, serverIdentityId: serverId,
      // This Account lets its agents and scripts decide.
      actionsSettings: { v: 1, actions: {}, approvalWaivedSurfaces: { 'approval.request.decide': ['cli'] } } });
    return { computerSaw: stamped.get(artifactId), sends: sent.filter(localId => localId === `approval-result:${artifactId}`).length,
      answer: result.ok ? (result.result as { delivery?: { status?: string } }).delivery?.status : result.errorCode };
  };

  expect({
    'script, first send': await decide('account_automation', false),
    'script, refused on the way': await decide('account_automation', true),
    'no authority, refused on the way': await decide(undefined, true),
    'person, refused on the way': await decide('present_user', true),
  }).toEqual({
    'script, first send': { computerSaw: 'account_automation', sends: 1, answer: 'accepted' },
    'script, refused on the way': { computerSaw: 'account_automation', sends: 0, answer: 'rejected' },
    'no authority, refused on the way': { computerSaw: 'account_automation', sends: 0, answer: 'rejected' },
    'person, refused on the way': { computerSaw: 'present_user', sends: 1, answer: 'accepted' },
  });
}, 120_000);

it('sends a result the computer could not hand over while its own connection was away, once and without a person', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'approval-result-reconnect-', env: {
    HAPPIER_SERVER_URL: 'https://approval-home.test', HAPPIER_WEBAPP_URL: 'https://approval-home.test',
    HAPPIER_TOKEN: undefined, HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined,
    HAPPIER_ACCOUNT_SETTINGS_MODE: 'auto', HAPPIER_ACTIONS_SETTINGS_V1: undefined,
  } }, async () => {
    const { enqueueSessionPendingByMachineOnSocket } = await import('@/api/machine/enqueueSessionPendingByMachine');
    const serverId = configuration.activeServerId;
    const accountId = 'owner', machineId = 'machine', sessionId = 'cmv3approvaldeliveryaaaa';
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 0,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const sessionCrypto = { mode: 'plain', ctx: null } as const;
    const origin = await createDeferredOutcomeDeliveryBoundary({ accountId, serverId, serverIdentityId: serverId,
      machineId, sessionId, sessionCrypto, callerAuthority: 'account_automation', readReceiver: () => computer });
    onTestFinished(() => origin.close());

    // The Home's HTTP side answers throughout; only the computer's socket is away.
    let artifact: Record<string, unknown> & { id: string; headerVersion: number; bodyVersion: number } | null = null;
    let writes = 0;
    const unexpected: string[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(FeaturesResponseSchema.parse({ features: {},
      capabilities: { serverIdentity: { serverIdentityId: serverId }, encryption: {
        storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' } } }))));
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
      if (path === '/v1/account/encryption/currentness') {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      }
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path.endsWith('/account/settings')) return { status: 200,
        data: { version: 1, content: { t: 'plain', v: AccountSettingsSchema.parse({}) } } };
      if (path === `/v1/machines/${machineId}`) return { status: 200, data: { machine: origin.machine } };
      if (path === '/v1/artifacts') return { status: 200, data: [] };
      if (artifact && path === `/v1/artifacts/${artifact.id}`) return { status: 200, data: artifact };
      if (path.includes('/messages/by-local-id/')) {
        const message = origin.readMessage(decodeURIComponent(path.split('/').at(-1)!));
        if (message) return { status: 200, data: { message } };
        throw Object.assign(new axios.AxiosError('Message not found'), { response: { status: 404, data: { error: 'Message not found' } } });
      }
      if (path.startsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
        id: sessionId, active: true, encryptionMode: 'plain', machineId, metadata: JSON.stringify({ machineId }) }) } };
      unexpected.push(path); throw new Error(`Unexpected HTTP path: ${path}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      const path = new URL(url).pathname;
      if (path === '/v1/artifacts') {
        const row = readCarrierMutation(body);
        artifact = { id: String(row.id), ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
          dataEncryptionKey: row.dataEncryptionKey, header: row.header, body: row.body,
          headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        return { status: 200, data: artifact };
      }
      if (path === '/v1/artifacts/read') return { status: 200, data: artifactReadResponse(body, id => id === artifact?.id ? artifact : null).data };
      if (artifact && path === `/v1/artifacts/${artifact.id}`) {
        const updated = ArtifactJsonUpdateHttpInputV1Schema.parse(body);
        writes++;
        artifact = { ...artifact, header: updated.header ?? artifact.header, body: updated.body ?? artifact.body,
          headerVersion: artifact.headerVersion + 1, bodyVersion: artifact.bodyVersion + 1 };
        return { status: 200, data: { success: true, headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion } };
      }
      unexpected.push(path); throw new Error(`Unexpected HTTP path: ${path}`);
    });

    const socket = { connected: false, emitted: [] as string[],
      async emitWithAck(_event: string, payload: Parameters<typeof origin.machineAdmissionTransport>[0]) {
        socket.emitted.push(payload.localId);
        return { v: 1, result: await origin.machineAdmissionTransport(payload) };
      } };
    const deps = createCliActionDeps({ credentials, token, ...sessionCrypto, sessionId: '', serverId, serverIdentityId: serverId,
      serverHttpBaseUrl: 'https://approval-home.test',
      machineAdmissionTransport: (request, options) => enqueueSessionPendingByMachineOnSocket({
        socket: socket as never, machineId, readInstallation: () => null, request, options }) });
    const computer = createActionExecutor(deps);
    const home = { serverId, serverIdentityId: serverId, runtimeAccountId: accountId } as const;
    const asked = await computer.execute('session.title.set', { title: 'Review the API' }, { ...home,
      surface: 'agent', authority: 'account_automation', actionRequestId: 'title-ask',
      defaultSessionId: sessionId, defaultSessionMachineId: machineId,
      actionRequestAttributionV1: { requestRef: 'original-person-input', requester: { serverId, accountId },
        persona: { serverId, sessionId }, origin: null },
      actionsSettings: { v: 1, actions: { 'session.title.set': { enabled: true, approvalRequiredSurfaces: ['agent'] } } } as never,
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } });
    expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    const artifactId = artifact!.id;
    // The page that decides goes away before it sends the answer.
    await createActionExecutor({ ...deps, sessionSendMessage: undefined, approvalRequestOutcomePublication: async () => null })
      .execute('approval.request.decide', { artifactId, decision: 'reject' }, { ...home, surface: 'ui', authority: 'present_user' });
    const read = async () => ApprovalRequestV2Schema.parse(await deps.approvalsGet!({ artifactId, serverId }));
    expect(await read()).toMatchObject({ status: 'rejected', executionOriginV1: { requesterSessionMachineId: machineId } });
    expect((await read()).delivery).toBeUndefined();

    const feedPass = () => computer.replayApprovedApprovalRequest({ artifactId, publishRecordedResultForMachineId: machineId,
      currentAccount: { accountId, serverId, serverIdentityId: serverId } });
    const away = { status: 'rejected', code: 'session_input_target_unavailable',
      failureCause: { phase: 'session.message.machine_admission_disconnected' } };
    writes = 0;
    await feedPass();
    expect(unexpected).toEqual([]);
    expect((await read()).delivery).toMatchObject(away);
    // Still away: the same receipt is not written again, so it names no new change to the feed.
    await feedPass();
    expect((await read()).delivery).toMatchObject(away);
    expect({ writes, emitted: socket.emitted }).toEqual({ writes: 1, emitted: [] });

    socket.connected = true;
    await feedPass();
    await feedPass();
    const localId = `approval-result:${artifactId}`;
    expect((await read()).delivery).toMatchObject({ status: 'accepted', localId });
    expect({ writes, emitted: socket.emitted, delivered: [...origin.delivered] })
      .toEqual({ writes: 2, emitted: [localId], delivered: [localId] });
  });
});
