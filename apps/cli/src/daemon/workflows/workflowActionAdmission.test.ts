import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { buildApprovalExecutionOriginV1, createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionAutomationPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { createAutomaticApprovalContinuation } from '@happier-dev/protocol/actions/executor/automaticApprovalContinuation';
import { resolveSessionSpawnCreationIdentity } from '@happier-dev/protocol/actions/executor/sessionSpawn';
import { deriveWorkflowSessionCreationTag } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { APPROVED_ASK_REPLAY_VERIFY_HEADER_V1, EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, ExternalActionExecutionAuthorizationV1Schema,
  type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { WorkflowAcceptedSnapshotV1Schema, type WorkflowAcceptedOriginV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { ApprovalRequestV2Schema, resolveApprovalRequesterConfirmationV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { prepareWorkflowRunDataKeyV1, type WorkflowRunReadEncryptionV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, sealWorkflowRunRevisionStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { createDaemonApprovalExecutionOriginCurrentness, createDaemonExternalActionTargetResolver } from '../externalActions/daemonExternalActionTargetResolver';
import { executeExternalAction } from '../externalActions/executeExternalAction';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';
import { readWorkflowSessionStartAdmission } from './workflowSessionStartAdmission';
import { readWorkflowStepSessionCreationKey } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { ApprovalProfileV1Schema } from '@happier-dev/protocol/actions/approvalProfiles';
import { createWorkflowActionAdmissionReader } from './workflowActionAdmission';
import { buildWorkflowActionContext, readWorkflowActionPolicyContext } from './workflowActionContext';
import { createWorkflowRunStorageClient, WORKFLOW_RUN_STORAGE_HTTP_PATH } from './workflowRunStorageClient';
import { createPlainWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import type { WorkflowRunStorageOperation } from './workflowRunStorageClient';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createWorkflowAcceptedAuthorizationCurrentness } from './daemonRuntime';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { accountSettingsParse, NO_TEAM_CAPABILITIES_V1, resolveTeamAdmissionProjectionV1, TeamSummaryV1Schema } from '@happier-dev/protocol';
import { DeploymentTeardownInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { projectDeploymentNativeAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import { DeploymentBackupRestorePrepareInputV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupRestoreV1';
import { resolveRolesSnapshotV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { createProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/createHandler';
import { ServerBoundPermissionRpcHandlerManager } from '@/agent/permissions/testkit/serverBoundPermissionRpcHandlerManager';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import type { JsonObject } from '@happier-dev/protocol/json/strictJsonValue';

afterEach(() => vi.restoreAllMocks());

async function pausedWorkflow(encrypted = false, dispatch = false, originalAuthorization?: ExternalActionExecutionAuthorizationV1,
  preparedContent?: Readonly<{ contentArtifactId: string; contentHeaderVersion: number; contentBodyVersion: number }>,
  origin: WorkflowAcceptedOriginV1 = { kind: 'direct' },
  runOrigin?: Parameters<typeof createWorkflowRunStorageTestkit>[0]['origin'],
  nativeSendArtifactId?: string, restoreInput?: Readonly<{ actionInput: JsonObject; storedInput: JsonObject }>, freshStart = false, visibleTeamId?: string, definitionRevision?: number, roleAsks = false) {
  const runId = '52bd37c4-99c6-41cf-90a5-3a1be2b1e031';
  const accountId = 'owner';
  const invocationId = 'exact-child';
  const localInputId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId, invocationRecordId: invocationId });
  const requestId = nativeSendArtifactId ? `${localInputId}:execution-run-send` : `${runId}/${invocationId}/0`;
  const actionId: typeof DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 | 'deployments.teardown' = restoreInput
    ? DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 : 'deployments.teardown';
  const blockId = freshStart ? 'launch' : restoreInput ? 'restore' : 'teardown';
  const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
  const sessionCreationKey = readWorkflowStepSessionCreationKey(runId, invocationId);
  const environmentVariables = { WORKFLOW_VALUE: 'value-from-accepted-run' };
  const placement = { machineId: 'away', directory: '/work', checkoutRootPath: '/work' };
  const role = roleAsks ? {
    ...resolveRolesSnapshotV1({ defaultEngine: { agentTargetKey: 'agent:happier.agent.codex/codex' } }).builder!,
    workspaceWrites: 'ask' as const,
  } : undefined;
  const actionInput = restoreInput?.actionInput ?? { serverId: 'identity', environmentId: 'environment', targetLinkId: 'target',
    expectedRevision: 1, expectedTargetLinkRevision: 1, requestKey: 'teardown', reason: 'manual' as const, ...preparedContent };
  const definition = { version: 1, inputs: [], defaults: {}, blocks: [
    freshStart ? { kind: 'step', id: blockId, execution: { conversation: { kind: 'fresh' } },
      document: { text: 'Start here.', references: [], attachments: [] } }
      : { kind: 'action', id: blockId, actionId, input: {} },
  ] };
  const accepted = WorkflowAcceptedSnapshotV1Schema.parse({ startedBy: 'user', authoredDefinition: definition, definition,
    materializedLeaves: [freshStart ? { sourceKey: '$root', blockId, kind: 'step', selection: { agentTarget, environmentVariables, connectedServices: null,
      ...(role ? { workspaceWrites: 'allow' } : { allowedTools: ['read'], unlistedTools: 'deny' }),
      ...(definitionRevision !== undefined ? { profileId: 'original-preset', profileRevision: { record: 3 } } : {}) },
      authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'session' },
      ...(role ? { role, participant: { kind: 'model', launch: {
        roleId: role.roleId, agentTarget, executionTarget: { serverId: 'identity', machineId: 'away' },
        directory: { kind: 'path', path: placement.directory },
        configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
          permissionIntent: { value: 'yolo', updatedAtMs: 0 }, options: {}, workspaceWrites: role.workspaceWrites },
      } } } : {}) }
      : { sourceKey: '$root', blockId, kind: 'action', selection: {},
      authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'session' }, actionId, actionInput,
      actionContract: { inputSchema: { type: 'object' }, outputSchema: {} } }],
    frozenChildren: {}, workDepth: dispatch ? 3 : 0, metadata: null, inputs: {}, machineId: 'host', executionTarget: { kind: 'session' },
    workspaceTarget: { project: { machineId: 'host', directory: '/repo', checkoutRootPath: '/repo' } },
    source: runOrigin?.kind === 'automation' ? { kind: 'automation', automationId: runOrigin.automationId } : { kind: 'inline' }, origin,
    authorization: { admittedPermissionCeiling: freshStart && !role ? 'read-only' : 'default', principal: originalAuthorization && 'credentialId' in originalAuthorization.binding
      ? { kind: 'api', accountId, principalId: originalAuthorization.binding.principalId,
        credentialId: originalAuthorization.binding.credentialId } : { kind: 'host' },
      ...(originalAuthorization ? { externalActionExecutionAuthorization: originalAuthorization } : {}) } });
  const secret = new Uint8Array(32).fill(7);
  const contentRoot = deriveAccountContentRootV2(secret);
  const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
    material: { type: 'legacy', secret, contentRoot } });
  const accountEncryption = { kind: 'available' as const, witness: { mode: 'e2ee' as const, version: 1,
    contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) }, material };
  const keyCensus = { ...createPlainWorkflowRunKeyCensusFixture({ runId, accountId }),
    ...(!encrypted && visibleTeamId ? { visibleTeamId } : {}) };
  const recipientPublicKey = encrypted ? await deriveAccountXWingDraft11PublicKey(contentRoot) : null;
  const ownerCensus = recipientPublicKey ? { ...keyCensus, encryptionMode: 'e2ee' as const,
    ownerAccountCurrentness: accountEncryption.witness,
    ownerWriteRecipient: { kind: 'other' as const, publicKey: encodeBase64(recipientPublicKey),
      bindingFingerprint: computeContentPublicKeyFingerprint(recipientPublicKey) } } : keyCensus;
  const preparedKey = encrypted ? await prepareWorkflowRunDataKeyV1({ accountId, encryption: accountEncryption,
    census: ownerCensus, randomBytes: length => new Uint8Array(length).fill(3) }) : null;
  const mode = preparedKey ? { ...preparedKey.runCrypto, randomBytes } : { mode: 'plain' as const };
  const encryption: WorkflowRunReadEncryptionV1 = encrypted ? accountEncryption : { witness: { mode: 'plain' } };
  const keyEnvelope = preparedKey?.recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
  const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
    ...mode,
    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted }));
  const storage = createWorkflowRunStorageTestkit({ runId, machineId: 'host', accountId,
    state: 'running', origin: runOrigin ?? { kind: 'direct' }, acceptedEnvelope,
    keyCensus: { ...ownerCensus, dataEncryptionKey: keyEnvelope, callerDataEncryptionKey: keyEnvelope } });
  if (dispatch) {
    const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ ...mode,
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: 'root', sequence: '0',
        parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root',
        invocationPath: { blockId: '$root', scope: [] }, attempt: '0', logicalInvocationRecordId: 'root' } }));
    await storage.execute({ operation: 'initialize', runId, expectedRevision: 0,
      checkpointEnvelope: '{}', rootInvocation: { id: 'root', contentEnvelope: rootEnvelope } });
  }
  const progress = { kind: 'happier.workflow-progress.v1' as const, blockKind: freshStart || nativeSendArtifactId ? 'step' as const : 'action' as const,
    invocationPath: { blockId, scope: [] }, attempt: '0', logicalInvocationRecordId: invocationId,
    ...(freshStart ? { workspace: { descriptor: placement, sessionCreationKey },
      ...(definitionRevision !== undefined ? { definitionRevision } : {}) } : { execution: nativeSendArtifactId ? {
      kind: 'action' as const, actionId: 'execution.run.send', actionRequestId: requestId, localInputId, input: { runId: 'retained-conversation' },
      output: { kind: 'approval_request_created', artifactId: nativeSendArtifactId, actionId: 'execution.run.send' },
    } : { kind: 'action' as const, actionId, actionRequestId: requestId, localInputId: 'local', input: restoreInput?.storedInput ?? actionInput } }) };
  const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ ...mode,
    binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: invocationId, sequence: '1',
      parentRecordId: 'root', memberOrdinal: '0', attempt: '0' }, progress }));
  await storage.execute({ operation: 'invocations.admit', runId, parentAttempt: 0, expectedRevision: storage.run().revision,
    checkpointEnvelope: '{}', invocations: [{ id: invocationId, sequence: '1', parentRecordId: 'root', memberOrdinal: '0', contentEnvelope }] });
  await storage.execute({ operation: 'invocations.fact', runId, invocationId, invocationAttempt: '0',
    expectedContentRevision: '0', expectedLifecycle: 'pending', lifecycle: dispatch ? 'admitting' : 'waiting_for_approval', contentEnvelope });
  if (definitionRevision !== undefined) {
    for (const [offset, localId] of ['claude', 'gemini'].entries()) {
      const revision = offset + 1;
      const recordId = `edit-${revision}`;
      const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunRevisionStoredEnvelopeV1({
        ...mode, binding: { v: 1, purpose: 'run_revision', accountId, runId, revision, recordId },
        revision: { requestDigest: 'a'.repeat(43), settings: [], materializedLeaves: [{
          sourceKey: '$root', blockId, selection: {
            agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${localId}`, localId } },
            profileId: 'edited-preset', profileRevision: { record: 6 + revision }, connectedServices: null,
          },
        }] },
      }));
      await storage.execute({ operation: 'transition', runId, state: 'running', expectedRevision: storage.run().revision,
        checkpointEnvelope: '{}', revisionRecord: { id: recordId, revision, contentEnvelope } });
    }
  }
  if (!dispatch) await storage.execute({ operation: 'transition', runId, expectedRevision: storage.run().revision,
    state: 'paused', checkpointEnvelope: '{}' });
  // Run storage and Home verification terminate at their HTTP boundaries.
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    if (url === 'https://home.example/v1/actions/deployments.teardown/execution-authorization/verify') {
      return { status: 200, data: { ok: true } };
    }
    expect(url).toBe(`https://home.example${WORKFLOW_RUN_STORAGE_HTTP_PATH}`);
    return { status: 200, data: await storage.execute(body as WorkflowRunStorageOperation) };
  });
  const target = { kind: 'machine', machineId: 'host' } as const;
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'issued-root', binding: {
    serverIdentityId: 'identity', accountId, custodianAccountId: accountId, machineId: 'host', installationId: 'installation',
    actionId, authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: encrypted ? 'e2ee' : 'plain', requestId,
    requestEnvelopeDigest: restoreInput ? computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input: actionInput }) : 'a'.repeat(43),
    target,
    ...(restoreInput ? { environmentId: actionInput.environmentId,
      deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(actionId, actionInput) } : {}),
    workflowActionOrigin: { runId, requestId },
  } });
  const context = { actionRequestId: requestId, externalActionExecutionAuthorization: authorization };
  const readAdmission = createWorkflowActionAdmissionReader({
    storage: createWorkflowRunStorageClient({ token: 'account-token', serverHttpBaseUrl: 'https://home.example' }),
    resolveEncryption: async () => encryption,
  });
  return { runId, accountId, actionId, actionInput, authorization, context, readAdmission, storage, encryption, invocationId, placement, sessionCreationKey, environmentVariables };
}

describe('accepted Workflow Action approval replay', () => {
  it.each([
    { encrypted: false, definitionRevision: undefined, agentId: 'codex' },
    { encrypted: true, definitionRevision: undefined, agentId: 'codex' },
    { encrypted: true, definitionRevision: 0, agentId: 'codex' },
    { encrypted: true, definitionRevision: 1, agentId: 'claude' },
  ])('opens the exact Step Session selection (encrypted=$encrypted, pinned revision=$definitionRevision)', async ({ encrypted, definitionRevision, agentId }) => {
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId: 'trigger',
      triggerRevision: 1, occurredAt: 2000, occurrenceKey: 'A'.repeat(43), evidence: { scheduledFor: 2000 } });
    const h = await pausedWorkflow(encrypted, true, undefined, undefined, { kind: 'direct', actionPolicy: {
      authority: 'account_automation', approvalProfileId: READ_ONLY_APPROVAL_PROFILE_ID,
    } }, { kind: 'automation', automationId: 'schedule-1', cause }, undefined, undefined, true, undefined, definitionRevision);
    const target = { kind: 'machine', machineId: 'away' } as const;
    const requestId = h.sessionCreationKey;
    const binding = { ...h.authorization.binding, actionId: 'session.spawn_new' as const, requestId, target, machineId: target.machineId,
      workflowActionOrigin: { runId: h.runId, requestId, sessionStartLeaf: { invocationId: h.invocationId } },
      workflowSessionStartAdmission: { publisherMachineId: 'host', requesterOwnsPublisher: true } };
    const externalActionExecutionAuthorization = { ...h.authorization, binding };
    const context = { actionRequestId: requestId, externalActionExecutionAuthorization };
    const openedInput = { executionTarget: { serverId: 'identity', machineId: 'away' },
      directory: { kind: 'path', path: h.placement.directory }, creationKey: requestId,
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
    const signedRow = await h.readAdmission({ runId: h.runId, context });
    expect(signedRow).toMatchObject({ run: { id: h.runId }, sessionStartInvocation: { index: { id: h.invocationId } } });
    if (!signedRow) throw new Error('Expected the committed leaf');
    expect(await signedRow.readActionInvocation('dispatch')).toBeUndefined();
    const args = { admission: signedRow, context, openedInput: { ...openedInput,
      environmentVariables: { WORKFLOW_VALUE: 'sender-value' }, profileId: 'sender-profile', permissionMode: 'yolo',
      allowedTools: ['shell'], unlistedTools: 'ask' }, machineId: 'away',
      teamRead: { credentials: { token: 'account-token', encryption: null },
        serverId: 'identity', serverHttpBaseUrl: 'https://home.example' } };
    const acceptedStart = await readWorkflowSessionStartAdmission(args);
    expect(acceptedStart?.input).toMatchObject({
      agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${agentId}`, localId: agentId } },
      executionTarget: openedInput.executionTarget, directory: openedInput.directory, creationKey: requestId,
      allowedTools: ['read'], unlistedTools: 'deny',
    });
    expect(acceptedStart?.input).not.toHaveProperty('environmentVariables');
    if (definitionRevision === undefined) {
      expect(acceptedStart?.input).not.toHaveProperty('profileId');
    } else {
      const profileId = definitionRevision === 0 ? 'original-preset' : 'edited-preset';
      expect(acceptedStart?.input).toHaveProperty('profileId', profileId);
      expect(acceptedStart?.context.admittedWorkflowSessionPreset).toEqual({
        profileId, revision: { record: definitionRevision === 0 ? 3 : 7 },
      });
    }
    expect(acceptedStart?.input).not.toHaveProperty('permissionMode');
    const participant = { discussionId: 'discussion', participantSlotId: 'participant-slot' };
    for (const serverId of ['local-home-profile', 'another-home-profile']) {
      expect(resolveSessionSpawnCreationIdentity(openedInput, { ...context, ...acceptedStart?.context, serverId }, participant))
        .toEqual({ creationKey: requestId, sessionCreationTag: deriveWorkflowSessionCreationTag('identity', h.runId, requestId) });
    }
    expect(acceptedStart).toMatchObject({ context: {
      workflowSessionStartRuntime: { environmentVariables: h.environmentVariables, connectedServices: null },
      approvalProfileId: READ_ONLY_APPROVAL_PROFILE_ID, approvalProfileTeamOrGroupDerived: true,
      callerPermissionMode: 'read-only', agentStartWorkDepth: 4, workflowSessionStartDirectory: h.placement.directory,
      actionCaller: { kind: 'workflowRun', runId: h.runId, automation: { automationId: 'schedule-1', cause } },
    } });
    for (const changed of [{ directory: { kind: 'path', path: '/different' } },
      { directory: { kind: 'devcontainerWorkspace' } }, { creationKey: 'wrong' },
      { executionTarget: { serverId: 'identity', machineId: 'foreigner' } }]) {
      expect(await readWorkflowSessionStartAdmission({ ...args, openedInput: { ...openedInput, ...changed } })).toBeNull();
    }
    const wrongRow = await h.readAdmission({ runId: h.runId, context: { ...context, externalActionExecutionAuthorization: {
      ...externalActionExecutionAuthorization, binding: { ...binding, workflowActionOrigin: {
        ...binding.workflowActionOrigin, sessionStartLeaf: { invocationId: 'uncommitted-other-row' },
      } },
    } } });
    expect(wrongRow).toBeNull();
  });
  it('asks before writing in a fresh Session on the receiving computer when its frozen Role asks', async () => {
    const h = await pausedWorkflow(false, true, undefined, undefined, { kind: 'direct' },
      undefined, undefined, undefined, true, undefined, undefined, true);
    const target = { kind: 'machine', machineId: 'away' } as const;
    const requestId = h.sessionCreationKey;
    const context = { actionRequestId: requestId, externalActionExecutionAuthorization: { ...h.authorization, binding: {
      ...h.authorization.binding, actionId: 'session.spawn_new' as const, requestId, target, machineId: target.machineId,
      workflowActionOrigin: { runId: h.runId, requestId, sessionStartLeaf: { invocationId: h.invocationId } },
      workflowSessionStartAdmission: { publisherMachineId: 'host', requesterOwnsPublisher: true },
    } } };
    const admission = await h.readAdmission({ runId: h.runId, context });
    if (!admission) throw new Error('Expected the committed leaf');
    const acceptedStart = await readWorkflowSessionStartAdmission({
      admission, context, machineId: 'away',
      openedInput: { executionTarget: { serverId: 'identity', machineId: 'away' }, creationKey: requestId,
        directory: { kind: 'path', path: h.placement.directory } },
      teamRead: { credentials: { token: 'account-token', encryption: null },
        serverId: 'identity', serverHttpBaseUrl: 'https://home.example' },
    });
    expect(acceptedStart).toMatchObject({
      input: { configuration: { workspaceWrites: 'ask' } },
      context: { admittedSessionRolesV1: { roleId: 'builder', sessionRoles: { builder: { workspaceWrites: 'ask' } } } },
    });
    const session = createMutableApiSessionClientFixture({ sessionId: 'away-session' });
    const rpc = new ServerBoundPermissionRpcHandlerManager(session.sessionId);
    vi.spyOn(session.rpcHandlerManager, 'registerHandler').mockImplementation((name, handler) => rpc.registerHandler(name, handler));
    const permissions = createProviderEnforcedPermissionHandler({ session, logPrefix: '[AwaySession]',
      getWorkspaceWrites: () => acceptedStart?.input.configuration?.workspaceWrites });
    permissions.setPermissionMode('yolo');
    const write = permissions.handleToolCall('edit', 'Edit', { file_path: '/work/file' });
    try {
      await vi.waitFor(() => expect(session.getAgentStateSnapshot()?.requests?.edit).toBeTruthy());
      await rpc.handlers.get('permission')?.({ id: 'edit', approved: true, decision: 'approved' });
      await expect(write).resolves.toMatchObject({ decision: 'approved' });
    } finally {
      await session.close();
    }
  });

  it.each([false, true])('lets only the requester’s own Run publisher use a profile that waives Session startup approval (owns publisher=%s)', async requesterOwnsPublisher => {
    const actionId = 'session.spawn_new';
    const profile = ApprovalProfileV1Schema.parse({
      id: 'lenient-start', name: 'Start without asking', approvalWaivedSurfaces: { [actionId]: ['agent'] },
    });
    const h = await pausedWorkflow(false, true, undefined, undefined, {
      kind: 'direct', startApprovedBy: { accountId: 'owner' }, invokedByOwner: true,
      actionPolicy: { authority: 'account_automation', approvalProfileId: profile.id },
    }, undefined, undefined, undefined, true);
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: h.accountId, tokenEpoch: 0 })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const };
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      expect(url).toBe('https://home.example/v1/account/encryption/currentness');
      return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
    });
    const requestId = h.sessionCreationKey;
    const target = { kind: 'machine', machineId: 'away' } as const;
    const workflowActionOrigin = { runId: h.runId, requestId, sessionStartLeaf: { invocationId: h.invocationId } };
    const requestInput = { executionTarget: { serverId: 'identity', machineId: 'away' }, creationKey: requestId,
      directory: { kind: 'path', path: h.placement.directory },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
    const asks: ReturnType<typeof ApprovalRequestV2Schema.parse>[] = [];
    const installationKeys = installationKeyPairFixture(new Uint8Array(32).fill(9));
    const launches: Array<Readonly<{ creationTag: string | undefined; permissionMode: string | undefined }>> = [];
    const spawn: NonNullable<Parameters<typeof createActionExecutor>[0]['sessionSpawnNew']> = async args => {
      expect(args.environmentVariables).toEqual(h.environmentVariables);
      launches.push({ creationTag: args.sessionCreationTag, permissionMode: args.permissionMode });
      return { type: 'success', disposition: 'created', sessionId: 'workflow-session',
        executionTarget: { serverId: 'identity', machineId: 'away' },
        organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } };
    };
    const native = createActionExecutor({
      actionAutomations: createActionAutomationPortV1({ accountId: h.accountId,
        seed: async () => ({ v: 1, rows: [] }), settle: async () => {} }),
      sessionSpawnNew: spawn,
      readActionsSettings: () => accountSettingsParse({ actionsSettingsV1: { v: 1,
        actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } },
      } }).actionsSettingsV1,
      readApprovalProfile: id => bindApprovalProfileV1([{ id: profile.id, profile }], id),
      approvalsCreate: async ({ request }) => {
        asks.push(ApprovalRequestV2Schema.parse(request));
        return { artifactId: 'owned-ask' };
      },
    });
    const receive = (openedInput: typeof requestInput, serverId = 'away-local-profile', accountId = h.accountId) => {
      const envelope = { v: 1 as const, requestId, target, input: openedInput };
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...h.authorization, binding: {
        ...h.authorization.binding, actionId, requestId, machineId: 'away', target, workflowActionOrigin,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        workflowSessionStartAdmission: { publisherMachineId: 'host', requesterOwnsPublisher },
      } });
      return executeExternalAction({ actionId, envelope, executionAuthorization: authorization,
        principal: { accountId: h.accountId, authority: 'account_automation', authentication: { kind: 'account', tokenEpoch: 0 }, workflowActionOrigin },
        currentMachineId: 'away', currentAccountId: accountId, currentInstallationId: 'installation',
        currentServerId: serverId, currentServerHttpBaseUrl: 'https://home.example',
        receivingCustody: { ...testAccountActionCustody, readOwnWorkflowRunCredentials: id => id === accountId ? credentials : undefined },
        verifyExecutionAuthorization: async () => true,
        externalActionMachineRequestPrivateKey: installationKeys.secretKey,
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials }),
        executor: native,
      });
    };
    expect(await receive({ ...requestInput, directory: { kind: 'path', path: '/different' } })).toMatchObject({
      kind: 'response', response: { execution: { ok: false, errorCode: 'target_unavailable' } },
    });
    expect(await receive(requestInput, 'away-local-profile', 'other-account')).toMatchObject({
      kind: 'response', response: { execution: { ok: false } },
    });
    const received = await receive(requestInput);
    if (requesterOwnsPublisher) {
      expect(received, JSON.stringify(received)).toMatchObject({ kind: 'response', response: { execution: {
        ok: true, result: { type: 'success', sessionId: 'workflow-session' },
      } } });
      await receive(requestInput, 'reconfigured-away-profile');
      expect(launches).toHaveLength(2);
      expect(launches[0]).toMatchObject({ creationTag: expect.any(String), permissionMode: 'read-only' });
      expect(launches[0]?.creationTag).toBe(launches[1]?.creationTag);
      expect(asks).toEqual([]);
      return;
    }
    expect(received, JSON.stringify(received)).toMatchObject({ kind: 'response', response: { execution: {
      ok: true, result: { kind: 'approval_request_created', artifactId: 'owned-ask', actionId },
    } } });
    expect(asks).toEqual([expect.objectContaining({ actionId, executionOriginV1: expect.objectContaining({
      callerPermissionMode: 'read-only', workflowSessionStartDirectory: h.placement.directory,
      caller: expect.objectContaining({ kind: 'workflowRun', runId: h.runId }),
    }) })]);
    expect(JSON.stringify(asks)).not.toContain(h.environmentVariables.WORKFLOW_VALUE);
    expect(asks[0]).toMatchObject({ executionOriginV1: {
      originalActionEnvelope: expect.objectContaining({ requestId, input: requestInput }),
    } });
    expect(launches).toEqual([]);

    const ask = asks[0];
    if (!ask?.executionOriginV1 || !ask.automaticChecks) throw new Error('Expected the receiver-signed Ask');
    const origin = ask.executionOriginV1;
    const approvedAtMs = ask.createdAtMs + 1;
    const request = await createAutomaticApprovalContinuation({}, async () => null).admit('owned-ask', {
      ...ask, updatedAtMs: approvedAtMs, automaticChecks: { ...ask.automaticChecks,
        humanDecision: { kind: 'approve', authority: 'present_user', decidingAccountId: h.accountId, decidedAtMs: approvedAtMs } },
    }, {});
    if ('ok' in request || request.status !== 'approved') throw new Error('Expected an admitted Account approval');
    const storageBoundary = vi.mocked(axios.post).getMockImplementation()!;
    const homeChecks: unknown[] = [];
    vi.mocked(axios.post).mockImplementation(async (url, body, config) => {
      if (url !== `https://home.example/v1/actions/${actionId}/execution-authorization/verify`) {
        return await storageBoundary(url, body, config);
      }
      homeChecks.push(config?.headers?.[APPROVED_ASK_REPLAY_VERIFY_HEADER_V1]);
      return { status: 200, data: { ok: true } };
    });
    const current = createDaemonApprovalExecutionOriginCurrentness({ accountId: h.accountId, machineId: 'away', serverId: 'away-local-profile',
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'identity', machineId: 'away' }),
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials }),
      isAccountCurrent: async () => true,
      listAccountApiTokens: async () => ({ tokens: [] }), externalActionMachinePublicKey: installationKeys.publicKey,
      verifyExternalExecutionAuthorization: args => verifyExternalActionExecutionAuthorizationCurrent({ ...args,
        privateKey: installationKeys.secretKey, installationId: 'installation', serverHttpBaseUrl: 'https://home.example' }),
      readWorkflowActionAdmission: h.readAdmission });
    const previousStorageReads = h.storage.operations().length;
    expect(await current({ origin, request })).toBe(true);
    expect(await current({ origin: { ...origin, workflowSessionStartDirectory: '/other/new' }, request })).toBe(false);
    expect(await current({ origin: { ...origin, agentStartWorkDepth: 0 }, request })).toBe(false);
    expect(await current({ origin: { ...origin, callerPermissionMode: 'yolo' }, request })).toBe(false);
    expect(homeChecks).toEqual(['1']);
    expect(h.storage.operations().slice(previousStorageReads)).toEqual([]);
  });

  it.each([false, true])('opens native Account replay against sealed authorization, not editable caller policy (encrypted=%s)', async encrypted => {
    const h = await pausedWorkflow(encrypted);
    const read = createWorkflowActionAdmissionReader({ storage: h.storage,
      nativeAccountId: h.accountId, resolveEncryption: async () => h.encryption });
    const context = { actionRequestId: h.context.actionRequestId, runtimeAccountId: h.accountId,
      executionRunWorkflowRunId: h.runId, actionCaller: { kind: 'workflowRun' as const, runId: h.runId,
        authorization: { admittedPermissionCeiling: 'default' as const, principal: { kind: 'host' as const } } } };
    expect(await read({ runId: h.runId, context, phase: 'approval_replay' })).not.toBeNull();
    expect(await read({ runId: h.runId, context: { ...context, actionCaller: { ...context.actionCaller,
      authorization: { ...context.actionCaller.authorization, admittedPermissionCeiling: 'yolo' } } }, phase: 'approval_replay' })).toBeNull();
    expect(await read({ runId: h.runId, context: { ...context, runtimeAccountId: 'other-account' }, phase: 'approval_replay' })).toBeNull();
  });
  it('refuses an approved step of a Run whose key was only sealed to the Account', async () => {
    const h = await pausedWorkflow(true);
    const context = { actionRequestId: h.context.actionRequestId, runtimeAccountId: h.accountId,
      executionRunWorkflowRunId: h.runId, actionCaller: { kind: 'workflowRun' as const, runId: h.runId,
        authorization: { admittedPermissionCeiling: 'default' as const, principal: { kind: 'host' as const } } } };
    // Whoever knows only the Account's public key can seal the same Run key to it.
    const publicKey = await deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(new Uint8Array(32).fill(7)));
    const sealedTo = (await prepareWorkflowRunDataKeyV1({ accountId: h.accountId, randomBytes: length => new Uint8Array(length).fill(3),
      targetAccountRecipient: { recipientAccountId: h.accountId, publicKey, bindingFingerprint: computeContentPublicKeyFingerprint(publicKey) } }))
      .recipientKeyEnvelopes[0].encryptedDataKey;
    const read = createWorkflowActionAdmissionReader({ nativeAccountId: h.accountId, resolveEncryption: async () => h.encryption,
      storage: { ...h.storage, execute: async (...args: Parameters<typeof h.storage.execute>) => {
        const stored = await h.storage.execute(...args) as { keyCensus?: object };
        return stored.keyCensus ? { ...stored, keyCensus: { ...stored.keyCensus, dataEncryptionKey: sealedTo, callerDataEncryptionKey: sealedTo } } : stored;
      } } });
    expect(await read({ runId: h.runId, context, phase: 'approval_replay' })).toBeNull();
  });
  it('admits a deployment leaf after its original PAT expires, while new admissions refuse it', async () => {
    const original = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'original-pat-root', binding: {
      serverIdentityId: 'identity', accountId: 'owner', principalId: 'owner', credentialId: 'expired-pat',
      grant: API_TOKEN_FULL_GRANT_V1, custodianAccountId: 'owner', machineId: 'host', installationId: 'installation',
      actionId: 'deployments.teardown', requestId: 'original-request', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'host' },
    } });
    const h = await pausedWorkflow(false, true, original, {
      contentArtifactId: 'prepared-teardown', contentHeaderVersion: 1, contentBodyVersion: 1,
    });
    DeploymentTeardownInputV1Schema.parse(h.actionInput);
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 0 })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const };
    const isCurrent = createWorkflowAcceptedAuthorizationCurrentness({ accountId: 'owner',
      // This is the Account token inventory transport boundary. The real
      // evaluator must still refuse this credential for a new admission.
      listAccountApiTokens: async () => ({ tokens: [{ tokenId: 'expired-pat', label: { content: { t: 'plain', v: 'Original' }, recipientEnvelope: null },
        displayPrefix: 'hap_v1_test', expiresAt: '2000-01-01T00:00:00.000Z', createdAt: '1999-01-01T00:00:00.000Z',
        lastUsedAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
        parentTokenId: null, activeChildCount: 0, embedConfig: null, grant: API_TOKEN_FULL_GRANT_V1 }] }),
      resolveCurrentPluginOccurrenceId: async () => null,
      isMediatedSourceCurrent: async () => false });
    const admission = await h.readAdmission({ runId: h.runId, context: h.context });
    if (!admission) throw new Error('Expected admitted deployment leaf');
    expect(await isCurrent({ authorization: admission.accepted.authorization })).toBe(false);
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      expect(url).toBe('https://home.example/v1/account/encryption/currentness');
      return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
    });
    const deploymentRequest = vi.spyOn(axios, 'request').mockImplementation(async config => {
      const url = new URL(config.url!);
      expect(url.origin + url.pathname).toBe('https://home.example/v1/deployments/environments/environment');
      expect(url.searchParams.get('serverId')).toBe('identity');
      expect(config.method).toBe('GET');
      expect(config.headers).toMatchObject({
        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: h.authorization.token,
        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'deployments.environments.get',
        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: expect.any(String),
      });
      return { status: 404, data: { ok: false, error: 'deployment_unavailable' } };
    });
    const executor = createCliActionExecutorFromCredentials({ credentials,
      serverId: 'home', serverIdentityId: 'identity', serverApiUrl: 'https://home.example',
      externalActionMachineInstallationId: 'installation',
      externalActionMachineRequestPrivateKey: installationKeyPairFixture(new Uint8Array(32).fill(9)).secretKey,
      pluginActionExecutionOwner: 'current_process', workflowAcceptedAuthorizationCurrentness: isCurrent,
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({
        actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'deployments.teardown': ['agent'] } },
      }) }) });
    const context = { ...h.context, surface: 'agent' as const, authority: 'account_automation' as const,
      serverId: 'home', serverIdentityId: 'identity', runtimeAccountId: 'owner',
      externalActionTarget: h.authorization.binding.target };
    // The real deployment owner reads the exact environment for approval scope.
    // Its Home refusal proves the admitted leaf crossed the signed HTTP boundary.
    expect(await executor.execute(h.actionId, h.actionInput, context))
      .toMatchObject({ ok: false, errorCode: 'deployment_unavailable' });
    expect(deploymentRequest).toHaveBeenCalledTimes(1);
    expect(await executor.execute(h.actionId, { ...h.actionInput, environmentId: 'another-environment' }, context))
      .toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
    expect(await executor.execute(h.actionId, h.actionInput, { ...context,
      externalActionExecutionAuthorization: { ...h.authorization, binding: { ...h.authorization.binding, accountId: 'another-account' } },
    })).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
    await h.storage.execute({ operation: 'transition', runId: h.runId,
      expectedRevision: h.storage.run().revision, state: 'cancelled', checkpointEnvelope: '{}' });
    expect(await executor.execute(h.actionId, h.actionInput, context))
      .toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
    expect(deploymentRequest).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('retains the PAT root and grant through accepted storage and local invocation (encrypted=%s)', async encrypted => {
    const grant = ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
      actions: { families: [], ids: ['machines.setup.plan'] } });
    const original = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'original-pat-root', binding: {
      serverIdentityId: 'identity', accountId: 'owner', principalId: 'owner', credentialId: 'pat', grant,
      custodianAccountId: 'owner', machineId: 'host', installationId: 'installation',
      actionId: 'machines.setup.plan', requestId: 'original-request', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'host' },
    } });
    const h = await pausedWorkflow(encrypted, true, original);
    // Read the sealed accepted snapshot first; a process restart has no private requester functions.
    const restored = await h.readAdmission({ runId: h.runId, context: h.context });
    expect(restored).not.toBeNull();
    if (!restored) throw new Error('Expected persisted Workflow admission');
    const context = { ...buildWorkflowActionContext({ runId: h.runId,
      authorization: restored.accepted.authorization }), actionRequestId: h.context.actionRequestId };
    expect(context.externalActionExecutionAuthorization).toEqual(original);
    expect(context.externalActionCredential).toEqual({ accountId: 'owner', principalId: 'owner', credentialId: 'pat', grant });
    expect(context.externalActionTarget).toEqual(original.binding.target);
    expect(context.runtimeAccountId).toBe('owner');
    expect(await createActionExecutor({}).execute(h.actionId, h.actionInput, context))
      .toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    expect(await h.readAdmission({ runId: h.runId, context })).not.toBeNull();
    expect(await h.readAdmission({ runId: h.runId, context: { ...context,
      externalActionExecutionAuthorization: { ...original, token: 'another-root' } } })).toBeNull();
    expect(() => buildWorkflowActionContext({ runId: h.runId, authorization: {
      admittedPermissionCeiling: 'default', principal: { kind: 'api', accountId: 'owner', principalId: 'owner', credentialId: 'pat' },
    } })).toThrow('run_access_denied');
  });

  it.each([false, true])('restores protected Session input from the admitted invocation (encrypted=%s)', async encrypted => {
    const h = await pausedWorkflow(encrypted, true);
    const admission = await h.readAdmission({ runId: h.runId, context: h.context });
    expect(admission).not.toBeNull();
    if (!admission) throw new Error('Expected admitted Workflow invocation');
    const policy = await readWorkflowActionPolicyContext({ admission, actionId: h.actionId,
      input: h.actionInput, context: h.context });
    expect(policy).toMatchObject({ actionCaller: { kind: 'workflowRun', runId: h.runId,
      authorization: admission.accepted.authorization } });
    expect(policy?.workflowSessionInput).toEqual({ purpose: 'invocation', runId: h.runId,
      invocationRecordId: 'exact-child', workDepth: 3 });
    expect(await readWorkflowActionPolicyContext({ admission, actionId: h.actionId,
      input: { ...h.actionInput, environmentId: 'other' }, context: h.context })).toBeNull();
  });

  it('rehydrates redacted restore policy only for the exact verified Workflow input', async () => {
    const actionInput = DeploymentBackupRestorePrepareInputV1Schema.parse({
      mode: 'prepare', serverId: 'identity', environmentId: 'environment', targetLinkId: 'target',
      machineId: 'host', installationId: 'installation', expectedRevision: 1,
      source: { kind: 'upload', transferId: 'transfer' }, dataCheck: { fixture: 'private check' },
    });
    const storedInput = { ...actionInput, dataCheck: '[REDACTED]' };
    const h = await pausedWorkflow(false, true, undefined, undefined, undefined, undefined, undefined, { actionInput, storedInput });
    const { binding, token } = h.authorization;
    const envelope = { v: 1 as const, requestId: binding.requestId, target: binding.target, input: actionInput };
    const authorize = (request: typeof envelope) => ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token, binding: {
      ...binding, deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(h.actionId, request.input),
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request),
    } });
    const authorization = authorize(envelope);
    const changedCheck = { ...actionInput, dataCheck: { fixture: 'different private check' } };
    const verifyExecutionAuthorization = vi.fn(async () => true);
    const receive = (request: typeof envelope, executionAuthorization: typeof authorization) => executeExternalAction({
      receivingCustody: testAccountActionCustody, actionId: h.actionId, envelope: request, executionAuthorization,
      principal: { accountId: h.accountId, authority: 'account_automation', authentication: { kind: 'account', tokenEpoch: 0 },
        workflowActionOrigin: { runId: h.runId, requestId: binding.requestId } },
      currentMachineId: 'host', currentAccountId: h.accountId, currentInstallationId: 'installation', currentServerId: 'identity',
      verifyExecutionAuthorization, externalActionMachineRequestPrivateKey: installationKeyPairFixture(new Uint8Array(32).fill(9)).secretKey,
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: 'fixture', encryption: null } }),
      // The native restore is beyond this fixture. The receiver opens the actual stored invocation and resolves its policy.
      executor: { execute: async (actionId, input, context) => {
        if (!context) throw new Error('Expected the receiver context');
        const admission = await h.readAdmission({ runId: h.runId, context });
        if (!admission) throw new Error('Expected the sealed dispatch');
        expect((await admission.readActionInvocation('dispatch'))?.progress.execution).toMatchObject({ input: storedInput });
        expect(await readWorkflowActionPolicyContext({ admission, actionId, input: changedCheck, context })).toBeNull();
        expect(await readWorkflowActionPolicyContext({ admission, actionId, input: storedInput, context })).toBeNull();
        const policy = await readWorkflowActionPolicyContext({ admission, actionId, input, context });
        if (!policy) return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
        expect(policy.actionCaller).toMatchObject({ kind: 'workflowRun', runId: h.runId });
        return { ok: false, errorCode: 'deployment_unavailable', error: 'deployment_unavailable' };
      } },
    });

    expect(await receive({ ...envelope, input: changedCheck }, authorization)).toMatchObject({ kind: 'invalid_request' });
    expect(verifyExecutionAuthorization).not.toHaveBeenCalled();
    const wrongTarget = { ...envelope, input: { ...actionInput, targetLinkId: 'different-target' } };
    expect(await receive(wrongTarget, authorize(wrongTarget))).toMatchObject({ kind: 'response', response: {
      execution: { ok: false, errorCode: 'admission_unavailable' },
    } });
    expect(await receive(envelope, authorization)).toMatchObject({ kind: 'response', response: {
      execution: { ok: false, errorCode: 'deployment_unavailable' },
    } });
  });

  it('restores Automation provenance only from the authenticated Workflow Run', async () => {
    const cause = AutomationRunCauseSchema.parse({
      kind: 'trigger', triggerKind: 'schedule', triggerId: 'schedule-trigger', triggerRevision: 1,
      occurredAt: 2000, occurrenceKey: 'A'.repeat(43), evidence: { scheduledFor: 2000 },
    });
    const h = await pausedWorkflow(false, true, undefined, undefined, undefined,
      { kind: 'automation', automationId: 'schedule-1', cause });
    const admission = await h.readAdmission({ runId: h.runId, context: h.context });
    if (!admission) throw new Error('Expected admitted Workflow invocation');
    const policy = await readWorkflowActionPolicyContext({ admission, actionId: h.actionId,
      input: h.actionInput, context: h.context });
    expect(policy?.actionCaller).toMatchObject({
      kind: 'workflowRun', runId: h.runId, automation: { automationId: 'schedule-1', cause },
    });
    expect(await readWorkflowActionPolicyContext({ admission, actionId: h.actionId, context: h.context,
      input: { ...h.actionInput, automationId: 'forged' } })).toBeNull();
  });

  it('retains the admitted agent requester when restoring a Machine-only Workflow Ask', async () => {
    const attribution = { requestRef: 'origin-request', requester: { serverId: 'home', accountId: 'owner' },
      persona: { serverId: 'home', sessionId: 'origin-session' }, origin: null };
    const h = await pausedWorkflow(false, true, undefined, undefined, { kind: 'direct',
      actionRequestAttributionV1: attribution });
    const admission = await h.readAdmission({ runId: h.runId, context: h.context });
    if (!admission) throw new Error('Expected admitted Workflow invocation');
    const policy = await readWorkflowActionPolicyContext({ admission, actionId: h.actionId,
      input: h.actionInput, context: h.context });
    expect(policy).toMatchObject({ actionRequestAttributionV1: attribution });
    expect(resolveApprovalRequesterConfirmationV1({ actionId: h.actionId, input: h.actionInput, required: false,
      context: { ...h.context, ...policy, runtimeAccountId: h.accountId, serverIdentityId: 'home' } }))
      .toEqual({ ok: true, requesterConfirmation: null });
  });

  it.each([false, true])('opens an exact paused invocation only for signed approval replay (encrypted=%s)', async encrypted => {
    const h = await pausedWorkflow(encrypted);
    expect(await h.readAdmission({ runId: h.runId, context: h.context })).toBeNull();
    const admission = await h.readAdmission({ runId: h.runId, context: h.context, phase: 'approval_replay' });
    expect(admission?.accepted.authorization.admittedPermissionCeiling).toBe('default');
    expect((await admission?.readActionInvocation('approval_replay'))?.progress.execution)
      .toMatchObject({ actionId: h.actionId, actionRequestId: h.context.actionRequestId });
    expect(await h.readAdmission({ runId: h.runId, phase: 'approval_replay', context: {
      actionRequestId: h.context.actionRequestId, executionRunWorkflowRunId: h.runId,
      actionCaller: { kind: 'workflowRun', runId: h.runId,
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } },
    } })).toBeNull();
  });

  it('opens the exact waiting Step for a retained Workflow send approval', async () => {
    const h = await pausedWorkflow(false, false, undefined, undefined, undefined, undefined, 'retained-send-ask');
    const read = createWorkflowActionAdmissionReader({ storage: h.storage,
      nativeAccountId: h.accountId, resolveEncryption: async () => h.encryption });
    const request = { runId: h.runId, phase: 'approval_replay' as const, invocationRecordId: h.invocationId,
      context: { actionRequestId: h.context.actionRequestId, runtimeAccountId: h.accountId,
        executionRunWorkflowRunId: h.runId, actionCaller: { kind: 'workflowRun' as const, runId: h.runId,
          authorization: { admittedPermissionCeiling: 'default' as const, principal: { kind: 'host' as const } } } } };
    const accepted = await read(request);
    expect((await accepted?.readActionInvocation('approval_replay'))?.progress.execution).toMatchObject({
      kind: 'action', actionId: 'execution.run.send', actionRequestId: h.context.actionRequestId,
      output: { artifactId: 'retained-send-ask' },
    });
    const wrongRequest = await read({ ...request, context: { ...request.context, actionRequestId: 'another-send' } });
    expect(wrongRequest).toBeNull();
    expect(await read({ ...request, context: { ...request.context, runtimeAccountId: 'other-account' } })).toBeNull();
  });

  it("asks Home for the guest's current role when a Workflow step's Ask is allowed, not while the Run works", async () => {
    // The guest ('owner' of the Run) started it on somebody else's computer.
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-start-root', binding: {
      serverIdentityId: 'identity', accountId: 'owner', custodianAccountId: 'computer-owner', admittedMachineRole: 'manage',
      machineId: 'host', installationId: 'installation', actionId: 'workflow.run.start', requestId: 'signed-start',
      authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'host' } } });
    const h = await pausedWorkflow(false, false, root);
    let role: 'manage' | 'use' = 'manage';
    const roleChecks: unknown[] = [];
    const storageBoundary = vi.mocked(axios.post).getMockImplementation()!;
    vi.mocked(axios.post).mockImplementation(async (url, body, config) => {
      if (url !== 'https://home.example/v1/actions/workflow.run.start/execution-authorization/verify') return await storageBoundary(url, body, config);
      const marked = config?.headers?.[APPROVED_ASK_REPLAY_VERIFY_HEADER_V1];
      roleChecks.push(marked);
      return marked === '1' && role !== 'manage' ? { status: 403,
        data: { error: 'credential_scope_denied', authorizationRefusal: 'credential_action_admission' } } : { status: 200, data: { ok: true } };
    });
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(19));
    const origin = buildApprovalExecutionOriginV1({ actionId: h.actionId, input: h.actionInput, targetSessionId: null,
      context: { actionRequestId: h.context.actionRequestId, externalActionExecutionAuthorization: root, surface: 'agent',
        authority: 'account_automation', actionCaller: { kind: 'workflowRun', runId: h.runId,
          authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' },
            externalActionExecutionAuthorization: root } },
        serverId: 'home', serverIdentityId: 'identity', runtimeAccountId: h.accountId, callerPermissionMode: 'default',
        externalActionTarget: { kind: 'machine', machineId: 'host' },
        signExternalActionApprovalInput: ({ actionId, input, target }) => signExternalActionApprovalInputV1({
          authorizationToken: root.token, actionId, input, target, privateKey: keys.secretKey }) } });
    if (!origin) throw new Error('Expected canonical signed approval origin');
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'approved', createdAtMs: 1, updatedAtMs: 2,
      createdBy: { surface: 'agent' }, actionId: h.actionId, actionArgs: h.actionInput, summary: 'Tear down',
      executionOriginV1: origin, decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 } });
    const current = createDaemonApprovalExecutionOriginCurrentness({ accountId: h.accountId, machineId: 'host', serverId: 'home',
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'identity', machineId: 'host' }),
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: 'account-token', encryption: null } }),
      isAccountCurrent: async () => true,
      listAccountApiTokens: async () => ({ tokens: [] }), externalActionMachinePublicKey: keys.publicKey,
      verifyExternalExecutionAuthorization: args => verifyExternalActionExecutionAuthorizationCurrent({ ...args,
        privateKey: keys.secretKey, installationId: 'installation', serverHttpBaseUrl: 'https://home.example' }),
      readWorkflowActionAdmission: h.readAdmission });
    const reportStale = vi.fn();
    expect(await current({ origin, request, reportStale })).toBe(true);
    role = 'use';
    expect(await current({ origin, request, reportStale })).toBe(false);
    expect(reportStale).toHaveBeenCalledTimes(1);
    expect(reportStale.mock.calls[0]?.[0]).toBe('credential_changed');
    // One Home check for each Allow; the Run's own next step asks nothing.
    expect(await current({ origin, actionInput: h.actionInput })).toBe(true);
    expect(roleChecks).toEqual(['1', '1']);
  });

  it('compares signed host replay against the accepted ceiling rather than editable approval content', async () => {
    const h = await pausedWorkflow();
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(19));
    const origin = buildApprovalExecutionOriginV1({ actionId: h.actionId, input: h.actionInput, targetSessionId: null,
      context: { ...h.context, surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
        serverId: 'home', serverIdentityId: 'identity', runtimeAccountId: h.accountId, callerPermissionMode: 'default',
        externalActionTarget: { kind: 'machine', machineId: 'host' },
        signExternalActionApprovalInput: ({ actionId, input, target }) => signExternalActionApprovalInputV1({
          authorizationToken: h.authorization.token, actionId, input, target, privateKey: keys.secretKey }) } });
    if (!origin) throw new Error('Expected canonical signed approval origin');
    const current = createDaemonApprovalExecutionOriginCurrentness({ accountId: h.accountId, machineId: 'host', serverId: 'home',
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'identity', machineId: 'host' }),
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: 'account-token', encryption: null } }),
      isAccountCurrent: async () => true,
      listAccountApiTokens: async () => ({ tokens: [] }), externalActionMachinePublicKey: keys.publicKey,
      verifyExternalExecutionAuthorization: args => verifyExternalActionExecutionAuthorizationCurrent({ ...args,
        privateKey: keys.secretKey, installationId: 'installation', serverHttpBaseUrl: 'https://home.example' }),
      readWorkflowActionAdmission: h.readAdmission });
    const beforeReplay = h.storage.operations().length;
    expect(await current({ origin, actionInput: h.actionInput })).toBe(true);
    expect(h.storage.operations().slice(beforeReplay)).toEqual(['get', 'invocations.get']);
    expect(await current({ origin: { ...origin, callerPermissionMode: 'yolo' }, actionInput: h.actionInput })).toBe(false);
    expect(await current({ origin, actionInput: { ...h.actionInput, environmentId: 'other' } })).toBe(false);
  });
});


describe('received Workflow Session Team access', () => {
  it.each(['private', 'private_default', 'team_required', 'unreadable'] as const)('starts only with the admitted Run Team policy (%s)', async policy => {
    const teamId = 'team-shared-workflow';
    const h = await pausedWorkflow(false, true, undefined, undefined,
      { kind: 'direct', startApprovedBy: { accountId: 'owner' }, invokedByOwner: true },
      undefined, undefined, undefined, true, policy === 'private' ? undefined : teamId);
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: h.accountId, tokenEpoch: 0 })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const };
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      expect(url).toBe('https://home.example/v1/account/encryption/currentness');
      return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
    });
    vi.spyOn(axios, 'request').mockImplementation(async config => {
      expect(config).toMatchObject({ url: 'https://home.example/v1/teams/get', method: 'POST',
        data: { v: 1, teamId }, headers: { Authorization: `Bearer ${credentials.token}` } });
      if (policy !== 'private_default' && policy !== 'team_required') return { status: 404, data: { error: 'team_unavailable' } };
      return { status: 200, data: TeamSummaryV1Schema.parse({
        id: teamId, name: 'Workflow Team', description: null, logo: null, archivedAt: null, recovery: null,
        policy: { v: 1, sessionCreationPolicy: policy, externalSharingPolicy: 'allowed',
          defaultSessionHistoryAccess: 'from_membership', admissionMode: 'invite_only', authenticationPolicy: null,
          managedDefaults: null, homeDefaults: null },
        managedDefaultsGroupIds: [], viewerRole: 'owner', capabilities: { ...NO_TEAM_CAPABILITIES_V1, viewTeam: true },
        admission: resolveTeamAdmissionProjectionV1(), counts: null,
      }) };
    });
    const actionId = 'session.spawn_new';
    const requestId = h.sessionCreationKey;
    const target = { kind: 'machine', machineId: 'away' } as const;
    const executionTarget = { serverId: 'identity', machineId: 'away' };
    const workflowActionOrigin = { runId: h.runId, requestId, sessionStartLeaf: { invocationId: h.invocationId } };
    const envelope = { v: 1 as const, requestId, target, input: { executionTarget, creationKey: requestId,
      directory: { kind: 'path', path: h.placement.directory },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...h.authorization, binding: {
      ...h.authorization.binding, actionId, requestId, machineId: 'away', target, workflowActionOrigin,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      workflowSessionStartAdmission: { publisherMachineId: 'host', requesterOwnsPublisher: true },
    } });
    const spawn = vi.fn<NonNullable<Parameters<typeof createActionExecutor>[0]['sessionSpawnNew']>>(async () => ({
      type: 'success', disposition: 'created', sessionId: 'workflow-session', executionTarget,
      organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' },
    }));
    const received = await executeExternalAction({ actionId, envelope, executionAuthorization: authorization,
      principal: { accountId: h.accountId, authority: 'account_automation', authentication: { kind: 'account', tokenEpoch: 0 }, workflowActionOrigin },
      currentMachineId: 'away', currentAccountId: h.accountId, currentInstallationId: 'installation',
      currentServerId: 'away-local-profile', currentServerHttpBaseUrl: 'https://home.example',
      receivingCustody: { ...testAccountActionCustody, readOwnWorkflowRunCredentials: id => id === h.accountId ? credentials : undefined },
      verifyExecutionAuthorization: async () => true,
      externalActionMachineRequestPrivateKey: installationKeyPairFixture(new Uint8Array(32).fill(9)).secretKey,
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials }),
      executor: createActionExecutor({ sessionSpawnNew: spawn,
        actionAutomations: createActionAutomationPortV1({ accountId: h.accountId,
          seed: async () => ({ v: 1, rows: [] }), settle: async () => {} }),
        readActionsSettings: () => accountSettingsParse({}).actionsSettingsV1,
      }),
    });
    if (policy === 'unreadable') {
      expect(received).toMatchObject({ kind: 'response', response: { execution: { ok: false, errorCode: 'target_unavailable' } } });
      expect(spawn).not.toHaveBeenCalled();
      return;
    }
    expect(received).toMatchObject({ kind: 'response', response: { execution: { ok: true,
      result: { type: 'success', sessionId: 'workflow-session' } } } });
    const born = spawn.mock.calls[0]?.[0];
    expect(born?.initialAccess).toEqual(policy === 'private' ? undefined : {
      grants: [{ subject: { kind: 'team', teamId }, accessLevel: 'view', canApprovePermissions: false }],
    });
    expect(born?.primaryTeamId).toBe(policy === 'team_required' ? teamId : undefined);
  });
});
