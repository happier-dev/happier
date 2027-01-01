import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { installationRecipientAnswerFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { PROFILE_RECORD_READ_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1, PROFILE_ROWS_ROUTE_V1, ProfileRecordV1Schema, ProfileRowReadRequestV1Schema,
  sealProfileRecordContentV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { buildRoleArtifactHeaderV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { prepareAccountSettingsV2Content } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import fastify from 'fastify';
import nacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, ApprovalRequestV2Schema, encodeBase64, encodePlainArtifactStoredContent,
  projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, bindExternalActionExecutionAuthorizationVerifyHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { projectBotTemplateArtifactHeaderV1, type BotTemplateReleaseV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/socketRpc';
import { encryptWithDataKey } from '@/api/encryption';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createSessionRoleContext } from '@/session/roles/sessionRoleContext';
import { createRoleSourceReader } from '@/session/roles/roleSources';
import { prepareExternalActionRequesterAccountAuthorizationResult } from '@/api/externalActionExecutionAuthorization';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { publishAccountActionSettings } from '@/testkit/accountActionSettings';
import { createAccountSealCurrentnessFixture, createSessionReadBatchResponseFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createSessionOwnerMetadataV1, createPlainSessionOwnerMetadataEnvelopeV1,
  projectSessionOwnerCompatibilityViewV1, projectSessionSharedMetadataV1, SessionMetadataOwnerPatchV1Schema,
  SessionMetadataTuplePatchSuccessV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createCliActionExecutorHarness } from './createCliActionExecutorHarness';
import { registerAccountArtifactRoutes, registerAccountHomeHttp } from './widgetApproval.testkit';

afterEach(() => { vi.restoreAllMocks(); resetActiveAccountSettingsSnapshotForTests(); });

it.each(['plain', 'e2ee'] as const)('projects a supplied signed Session-agent origin into a %s update preview and approval Artifact', async mode => {
  const app = fastify();
  const endpoint = 'http://template-update-approval.test';
  const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
  const accountId = 'update-owner';
  const homeId = 'srv_template_update';
  const machineId = 'update-machine';
  const installationId = 'update-installation';
  // This test supplies the signed origin and signer. It exercises projection
  // and approval storage, not the runner that produces that authority.
  const keys = installationKeyPairFixture(new Uint8Array(32).fill(18));
  const machine = { id: machineId, kind: 'persistent', active: true,
    revokedAt: null, replacedByMachineId: null, installationId,
    installationPublicKey: encodeBase64(keys.ed25519PublicKey), installationMlDsa65PublicKey: Buffer.from(keys.publicKey).toString('base64url'),
    access: { custodian: { accountId, displayName: 'Template owner' }, role: 'manage', resourceMode: mode, accessState: 'ready' } };
  app.get(`/v1/machines/${machineId}`, async () => ({ machine }));
  app.get('/v1/machines', async () => [machine]);
  const sessionId = 'c000000000000000000000011';
  const sourceId = '80f7dabe-1f05-44b7-8e44-d98f2127f523';
  const baseId = '70f7dabe-1f05-44b7-8e44-d98f2127f523';
  const requests: string[] = [];
  app.addHook('onRequest', async request => {
    requests.push(`${request.method} ${request.url}`);
    if (request.method !== 'GET' || ![sourceId, baseId].some(id => request.url === `/v1/artifacts/${id}`)) return;
    expect(request.headers.authorization).toBe(`Bearer ${token}`);
    expect(request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBeUndefined();
    expect(request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]).toBeUndefined();
  });
  const machineKey = new Uint8Array(32).fill(26);
  const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 7,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
  const credentials = { token, encryption: mode === 'plain' ? null : { type: 'dataKey' as const,
    machineKey, publicKey: nacl.box.keyPair.fromSecretKey(machineKey).publicKey, contentRoot: deriveAccountContentRootV2(machineKey) } };
  const enrolled = mode === 'e2ee' ? await createAccountSealCurrentnessFixture(credentials, homeId) : null;
  const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
  const encode = (value: unknown) => resource.mode === 'plain' ? encodePlainArtifactStoredContent(value)
    : encodeBase64(encryptWithDataKey(value, resource.dataKey));
  const writePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At: null });
  const settingsContent = prepareAccountSettingsV2Content({ writePolicy, credentials, raw: {},
    envelopeKind: mode === 'e2ee' ? 'encrypted' : 'plain' });
  const features = registerAccountHomeHttp(app, { accountId, serverId: homeId, encryptionMode: mode, settingsContent,
    ...(enrolled ? { contentKeyFingerprint: enrolled.contentKeyFingerprint!, sealRecipient: enrolled } : {}) });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ ...features,
    features: { ...features.features, bots: { enabled: true } } }));
  const artifacts = registerAccountArtifactRoutes(app, accountId, { encryptionMode: mode });
  const base: BotTemplateReleaseV1 = { v: 1, version: '1.0.0', changelog: '', releasedAtMs: 1,
    content: { v: 1, identity: { name: 'Helper', description: '' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Helper', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Helper', instructions: roleInstructionsFromTextV1('original'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
      memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } } };
  const upstream: BotTemplateReleaseV1 = { ...base, version: '1.1.0',
    content: { ...base.content, startsAs: { ...base.content.startsAs, role: { ...base.content.startsAs.role,
                instructions: roleInstructionsFromTextV1('updated instructions') } } } };
  for (const [id, release] of [[baseId, base], [sourceId, upstream]] as const) {
    const content = { v: 1 as const, state: 'released' as const, release };
    artifacts.seed(id, encode(projectBotTemplateArtifactHeaderV1(content)), encode({ body: JSON.stringify(content) }),
      resource.mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : resource.dataEncryptionKey,
      id === sourceId ? { ownerAccountId: 'upstream-author', access: 'view' } : undefined);
  }
  const roleId = 'c0f7dabe-1f05-44b7-8e44-d98f2127f523';
  const presetId = 'd0f7dabe-1f05-44b7-8e44-d98f2127f523';
  const installedRole = base.content.startsAs.role;
  artifacts.seed(roleId, encode(buildRoleArtifactHeaderV1(installedRole)), encode({ body: JSON.stringify(installedRole) }),
    resource.mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : resource.dataEncryptionKey);
  const presetRecord = ProfileRecordV1Schema.parse({ v: 1, id: presetId, enabled: true, promptStack: [], secretBindings: {},
    definition: { kind: 'inline', profile: { ...base.content.startsAs.preset, id: presetId } } });
  const presetContent = sealProfileRecordContentV1({ mode, writePolicy,
    material: credentials.encryption ? { type: 'dataKey', machineKey } : null, record: presetRecord });
  app.get(PROFILE_ROWS_ROUTE_V1, async () => ({ status: 'listed', rows: [{ id: presetId, revision: 1, content: presetContent }],
    nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 1, transferControl: { status: 'absent' } }));
  app.post(PROFILE_RECORD_READ_ROUTE_V1, async request =>
    ({ row: ProfileRowReadRequestV1Schema.parse(request.body).id === presetId
      ? { status: 'present', revision: 1, content: presetContent } : { status: 'absent' }, transferControl: { status: 'absent' } }));
  app.get(PROFILE_REFERENCE_GUARD_ROUTE_V1, async () => ({ status: 'ready', revision: 1 }));
  app.get(PROFILE_TRANSFER_ROUTE_V1, async () => ({ status: 'absent' }));
  const metadata = createTestMetadata({ machineId, work: { templateInstance: { v: 1,
    source: { kind: 'artifact', serverId: homeId, artifactId: sourceId }, acceptedVersion: base.version,
    acceptedBase: { serverId: homeId, artifactId: baseId }, skillIds: {}, mcpServerIds: {}, follow: true,
    installedRole: { id: roleId, revision: { headerVersion: 1, bodyVersion: 1 } },
    installedPreset: { id: presetId, revision: 1 } } } });
  let session = createSessionRecordFixture({ id: sessionId,
    encryptionMode: mode, metadata: resource.mode === 'plain' ? JSON.stringify(metadata) : encode(metadata),
    dataEncryptionKey: resource.mode === 'plain' ? null : resource.dataEncryptionKey,
    effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
      capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } });
  let failSettlement = true;
  let baseRetired = false;
  app.get(`/v2/sessions/${sessionId}`, async () => ({ session }));
  app.post('/v2/sessions/read-batch', async request =>
    createSessionReadBatchResponseFixture({ request: request.body, sessions: [session] }));
  app.patch(`/v2/sessions/${sessionId}`, async (request, reply) => {
    if (failSettlement) return reply.code(403).send({ error: 'forbidden' });
    const patch = SessionMetadataOwnerPatchV1Schema.parse(request.body);
    expect(patch.expectedOwnerMetadata).toEqual(session.ownerMetadata);
    session = { ...session, ownerMetadata: patch.ownerMetadata, metadata: patch.sharedMetadata.ciphertext,
      metadataVersion: session.metadataVersion + 1, agentState: patch.agentState.ciphertext,
      agentStateVersion: (session.agentStateVersion ?? 0) + 1 };
    return SessionMetadataTuplePatchSuccessV1Schema.parse({ success: true, metadataLayoutVersion: 1,
      sharedMetadata: { version: session.metadataVersion }, agentState: { version: session.agentStateVersion } });
  });
  app.delete(`/v1/artifacts/${baseId}`, async request => {
    expect(request.headers.authorization).toBe(`Bearer ${token}`);
    if (session.ownerMetadata?.t !== 'plain') throw new Error('Expected plain private metadata');
    const persisted = projectSessionOwnerCompatibilityViewV1({ sharedMetadata: JSON.parse(session.metadata!),
      ownerMetadata: session.ownerMetadata.v });
    expect(persisted.work).toMatchObject({ templateInstance: { acceptedVersion: upstream.version } });
    baseRetired = true;
    return { success: true };
  });
  const roleContext = createSessionRoleContext({ readMetadata: () => metadata, readOrganization: async () => ({}),
    readRoleSources: createRoleSourceReader({}), readAccountRoleOverrides: () => ({ status: 'ready', overrides: {} }),
    readAppliedChildSelection: () => ({ status: 'applied', backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
      modelId: 'fixture-model', connectedServices: null }) });
  const input = { sessionRef: { serverId: homeId, sessionId }, expectedVersion: upstream.version,
    expectedRevision: { headerVersion: 1, bodyVersion: 1 },
  };
  const target = { kind: 'machine' as const, machineId };
  const requestId = `agent-update-${mode}`;
  const sessionActionOrigin = SessionActionRpcOriginV1Schema.parse({ v: 1,
    caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 }, sourceTurnId: 'update-turn',
    callerPermissionMode: 'default', causalPermissionAuthority: null, requestId });
  const authentication = { kind: 'account' as const, tokenEpoch: 7 };
  let wire = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `signed-update-${mode}`, installationRecipient: installationRecipientAnswerFixture(keys, installationId), binding: {
    accountId, authentication, serverIdentityId: homeId,
    machineId, custodianAccountId: accountId, installationId, actionId: 'template.updates.apply', admittedMachineRole: 'manage',
    requestId, target, accountEncryptionMode: mode, sessionActionOrigin,
    sessionActionSource: { machineId, installationId }, requestEnvelopeDigest: 'a'.repeat(43),
  } });
  app.post(bindExternalActionExecutionAuthorizationVerifyHttpPathV1('template.updates.apply'), async () => ({ ok: true }));
  app.post('/v1/actions/template.updates.apply/execution-authorization', async request => {
    const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.body);
    wire = ExternalActionExecutionAuthorizationV1Schema.parse({ ...wire, binding: { ...wire.binding,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(body.envelope) } });
    return wire;
  });
  const lifetime = new AbortController();
  try {
    const prepared = await prepareExternalActionRequesterAccountAuthorizationResult({
      actionId: 'template.updates.apply', input, requestId, target, machineId, sourceMachineId: machineId,
      accountId, accountEncryptionMode: mode, tokenEpochHint: 7, token,
      ...(resource.mode === 'e2ee' ? { actionCrypto: { material: { type: 'dataKey' as const, machineKey }, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) } } : {}),
      serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl: endpoint, installationId,
      privateKey: keys.secretKey, sessionActionOrigin, signal: lifetime.signal });
    if (!('authorization' in prepared)) throw new Error(`requester_authorization_unavailable:${prepared.phase}:${prepared.code ?? prepared.requiredFact}`);
    const { authorization, envelope } = prepared;
    expect(authorization.requesterAccountProjection).toBeUndefined();
    const policy = { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1, actions: {
      'template.updates.apply': { approvalRequiredSurfaces: ['agent'] } } }), getAccountSettings: () => ({}) };
    // Role reads are answered only while this Account's settings are the current ones.
    runWithServerHttpBaseUrl(endpoint, () => publishAccountActionSettings(token, { v: 1 }));
    const { executor } = createCliActionExecutorHarness({ token, credentials, sessionId,
      ...(resource.mode === 'plain' ? { mode: 'plain' as const, ctx: null }
        : { mode: 'e2ee' as const, ctx: { encryptionKey: resource.dataKey, encryptionVariant: 'dataKey' as const } }),
      serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl: endpoint, actionsSettingsProvider: policy,
      externalActionMachineRequestPrivateKey: keys.secretKey, externalActionMachineInstallationId: installationId,
      // The Session's runner has read the Account's Role changes before its Agent acts; here there are none.
      getSessionRoleContext: () => roleContext,
    });
    const result = await runWithServerHttpBaseUrl(endpoint, () => executor.execute('template.updates.apply', input, {
      surface: 'agent', authority: 'account_automation', actionCaller: sessionActionOrigin.caller,
      defaultSessionId: sessionId, serverId: homeId, serverIdentityId: homeId, runtimeAccountId: accountId,
      callerPermissionMode: 'default', causalPermissionAuthority: null,
      sessionInputSource: { sourceSessionId: sessionId, sourceTurnId: sessionActionOrigin.sourceTurnId, via: 'action' },
      actionRequestId: envelope.requestId, externalActionExecutionAuthorization: authorization,
      externalActionTarget: target, originalActionEnvelope: envelope, signal: lifetime.signal,
      signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ authorizationToken: args.authorization.token,
        actionId: args.actionId, input: args.input, target: args.target, privateKey: keys.secretKey,
        requesterConfirmation: args.requesterConfirmation, sessionTargetsV1: args.sessionTargetsV1 }),
    }));
    expect(result.ok, JSON.stringify({ result, requests })).toBe(true);
    if (!result.ok) throw new Error(result.errorCode);
    const { artifactId: approvalId } = ActionApprovalRequestCreatedResultSchema.parse(result.result);
    const stored = await runWithServerHttpBaseUrl(endpoint, () => createCredentialedAccountArtifactStore(credentials)
      .read(approvalId, { prepareRecipients: false, includeSharedAudience: false }));
    const approval = ApprovalRequestV2Schema.parse(JSON.parse(stored!.body as string));
    expect(approval).toMatchObject({ actionId: 'template.updates.apply', createdBy: { surface: 'agent', sessionId } });
    expect(approval.preview).toMatchObject({ hostReviewedContent: { offer: 'available',
      upstream: { release: { version: '1.1.0' } }, instance: { acceptedVersion: '1.0.0' },
      startsAs: { role: { id: roleId }, preset: { id: presetId } },
    } });
    if (mode === 'plain') {
      const owner = createSessionOwnerMetadataV1({ metadata });
      if (!owner.ok) throw new Error('Invalid owner metadata fixture');
      session = { ...session, metadataLayoutVersion: 1, ownerAccountId: accountId, active: false, share: null,
        metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata, agentState: null })),
        ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata) };
      const apply = () => runWithServerHttpBaseUrl(endpoint, () => executor.execute('template.updates.apply', input, {
        surface: 'cli', authority: 'present_user', defaultSessionId: sessionId, serverId: homeId, serverIdentityId: homeId,
      }));
      const refused = await apply();
      expect(refused).toMatchObject({ ok: false });
      expect(requests, JSON.stringify(refused)).toContain(`PATCH /v2/sessions/${sessionId}`);
      expect(baseRetired).toBe(false);
      failSettlement = false;
      const settled = await apply();
      expect(settled, JSON.stringify({ settled, requests })).toMatchObject({ ok: true, result: { acceptedVersion: upstream.version } });
      expect(baseRetired).toBe(true);
    }
  } finally { lifetime.abort(); restore(); await app.close(); }
});
