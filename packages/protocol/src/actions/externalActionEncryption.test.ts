import { REVIEW_NEW_ROUND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from './actionIds.js';
import { doesExternalActionConsumeRequesterAccountContentV1, projectExternalActionMachineRuntimeDemandV1, readExternalActionMachineRuntimeDemandV1 } from './actionSpecs.js';
import { SETTINGS_GET_ACTION_ID_V1 } from './settingsDeclarationActionIdsV1.js';
import { HELPER_QUIET_REPORT_SETTING_ANCHOR } from './settingsDeclarationGetInputV1.js';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1 } from './actionIdsDatabaseV1.js';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { DESIGN_BUILD_SAVE_ACTION_REF_V1 } from '../artifacts/artifactDesignBuildActionIdsV1.js';
import { createDiscussionParticipantLaunchSaltV1, discussionParticipantLaunchTagV1, type DiscussionParticipantLaunchReservationV1, type DiscussionReservedParticipantLaunchV1 } from '../discussions/modelParticipantLaunch.js';
import { FORGE_REVIEW_PUBLICATION_ACTIONS_V1 } from '../reviews/comments/actions.js';
import { describe, expect, it } from 'vitest';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '../crypto/accountScopedCipher.js';
import { ACCOUNT_SCOPED_BLOB_V2_PREFIX } from '../crypto/accountScopedCipherEnvelope.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { computeWorkspaceSyncPolicyDigest } from '../sessions/control/handoff/workspaceSyncSchemas.js';
import {
  EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES,
  EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
  EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES_V2,
  isExternalActionRequestWithinLimit,
  measureExternalActionResponseEnvelopeUtf8BytesV1,
  projectExternalActionPendingResetStartAdmissionV1,
  isDeploymentPreparationActionIdV1,
  ExternalActionExecutionAuthorizationBindingV1Schema,
  ExternalActionRequestEnvelopeV1Schema,
  ExternalActionRequestEnvelopeV2Schema,
  createDeploymentCandidatePublicationV1,
  createDeploymentLinkContentArtifactIdV1,
  projectDeploymentNativeAdmissionV1,
  isDeploymentDomainNativeAdmissionV1,
  prepareExternalActionResponseEnvelopeV1,
} from './externalActionApi.js';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  isExternalActionAuthorizationBoundToEnvelope,
} from './externalActionExecutionAuthorization.js';
import { RPC_METHODS } from '../rpc/methods.js';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '../tasks/entryRefV1.js';
import { DaemonPluginUiResourceReadRequestSchema, DaemonPluginUiResourceReadResponseSchema, DaemonPluginUiResourceWatchOpenResponseSchema,
  DaemonPluginUiResourceWatchNextRequestSchema, DaemonPluginUiResourceWatchCloseRequestSchema } from '../daemon/contributionRegistryProjection.js';
import { MachineSetupApplyInputV1Schema, MachineSetupCombinedPlanInputV1Schema } from '../machines/managed/actionsV1.js';
import {
  openExternalActionRequestV2,
  openExternalActionResponseV2,
  sealExternalActionRequestV2,
  prepareExternalActionResponseV2,
} from './externalActionEncryption.js';

const predecessorPolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });

const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(9) };
const binding = {
  serverIdentityId: 'srv_test', accountId: 'account-1',
  credentialId: '00000000-0000-4000-8000-000000000001',
  actionId: 'session.message.send', requestId: 'reused-request',
  target: { kind: 'machine' as const, machineId: 'machine-1' },
};
const randomBytes = (length: number) => new Uint8Array(length).fill(2);

describe('whole external Action encryption', () => {
  it('carries the inviter’s retained Crew launch only inside the machine request', () => {
    const { credentialId: _credentialId, ...root } = binding;
    const options = { binding: { ...root, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
      authentication: { kind: 'account', tokenEpoch: 1 } } as const, material, randomBytes,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 };
    const agentIdentity = { pluginId: 'happier.agent.codex', localId: 'codex' };
    const launch = { kind: 'crew_member', crewId: 'inviter-private-crew', crewRowId: 'inviter-private-row',
      display: { agentIdentity, name: 'Private Reviewer' } } satisfies DiscussionReservedParticipantLaunchV1;
    const salt = createDiscussionParticipantLaunchSaltV1();
    const sidecar = { launch, salt, reserved: { kind: 'sealed', agentIdentity, crewInvitation: true,
      launch: 'retained-launch-ciphertext', tag: discussionParticipantLaunchTagV1(launch, salt) } } satisfies DiscussionParticipantLaunchReservationV1;
    const input = {
      executionTarget: { serverId: binding.serverIdentityId, machineId: binding.target.machineId },
      directory: { kind: 'path', path: '/private-workspace' }, agentTarget: { kind: 'agent', identity: agentIdentity },
    };
    const request = sealExternalActionRequestV2({ ...options, input, writePolicy: predecessorPolicy,
      reservedDiscussionParticipantLaunch: sidecar });
    expect(JSON.stringify(request)).not.toMatch(/inviter-private|retained-launch-ciphertext/);
    expect(openExternalActionRequestV2({ ...options, envelope: request })).toEqual({
      input, reservedDiscussionParticipantLaunch: sidecar,
    });
    expect(() => sealExternalActionRequestV2({ ...options, binding, input, writePolicy: predecessorPolicy,
      reservedDiscussionParticipantLaunch: sidecar })).toThrow();
  });
  it('carries the exact direct Team model for session.model.set admission', () => {
    const options = { binding: { ...binding, actionId: 'session.model.set' }, material, randomBytes,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 };
    const selection = { resourceId: 'team-provider', teamId: 'team-1', expectedResourceRevision: 3,
      deliveryMode: 'direct', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'model-1' };
    const input = { sessionId: 'session-1', modelSelection: { source: 'team_resource', ...selection }, applyTiming: 'next_prompt' };
    const envelope = sealExternalActionRequestV2({ ...options, input, writePolicy: predecessorPolicy });
    expect(envelope.sessionDirectTeamModel).toEqual({ kind: 'team_credential_provider_model', ...selection });
    expect(openExternalActionRequestV2({ ...options, envelope })).toEqual({ input });
  });

  it('authenticates the public Save Build destination against the sealed input', () => {
    const { credentialId: _credentialId, ...root } = binding;
    const options = { binding: { ...root, actionId: 'action.invoke', authentication: { kind: 'account', tokenEpoch: 1 } } as const,
      material, randomBytes, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 };
    const input = {
      action: DESIGN_BUILD_SAVE_ACTION_REF_V1,
      input: { designArtifactRef: { artifactId: 'design-a', serverId: binding.serverIdentityId }, note: 'Private build note' },
    };
    const request = sealExternalActionRequestV2({ ...options, input, writePolicy: predecessorPolicy });
    expect(request).toHaveProperty('designBuildArtifactId', 'design-a');
    expect(JSON.stringify(request)).not.toContain('Private build note');
    expect(openExternalActionRequestV2({ ...options, envelope: request })).toEqual({ input });
    expect(openExternalActionRequestV2({ ...options, envelope: { ...request, designBuildArtifactId: 'design-b' } })).toBeNull();
    const { designBuildArtifactId: _artifactId, ...missing } = { ...request, designBuildArtifactId: 'design-a' };
    expect(openExternalActionRequestV2({ ...options, envelope: missing })).toBeNull();
  });

  it('binds only the selected Document edition for a Workflow Review New round', () => {
    const { credentialId: _credentialId, ...root } = binding;
    const accountRoot = { ...root, actionId: REVIEW_NEW_ROUND_ACTION_ID_V1,
      authentication: { kind: 'account', tokenEpoch: 1 } } as const;
    const options = { binding: accountRoot, material, randomBytes,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 };
    const subject = { kind: 'document', artifactId: 'release-notes', bodyVersion: 7 };
    const input = { runId: 'workflow-run', continuedReviewId: 'review', subject };
    const envelope = sealExternalActionRequestV2({ ...options, input, writePolicy: predecessorPolicy });
    expect(envelope.reviewDocumentSubject).toEqual(subject);
    expect(openExternalActionRequestV2({ ...options, envelope })).toEqual({ input });
    expect(openExternalActionRequestV2({ ...options,
      envelope: { ...envelope, reviewDocumentSubject: { ...subject, bodyVersion: 8 } } })).toBeNull();

    const signed = ExternalActionExecutionAuthorizationBindingV1Schema.parse({
      ...accountRoot, machineId: root.target.machineId, installationId: 'installation',
      custodianAccountId: root.accountId, accountEncryptionMode: 'e2ee',
      reviewDocumentSubject: subject, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
    });
    const target = { actionId: accountRoot.actionId, machineId: root.target.machineId };
    expect(isExternalActionAuthorizationBoundToEnvelope(signed, { ...target, envelope })).toBe(true);
    expect(isExternalActionAuthorizationBoundToEnvelope({ ...signed, reviewDocumentSubject: { ...subject, bodyVersion: 8 } },
      { ...target, envelope })).toBe(false);

    const legacy = sealExternalActionRequestV2({ ...options,
      input: { runId: input.runId }, writePolicy: predecessorPolicy });
    expect(legacy.reviewDocumentSubject).toBeUndefined();
    const native = sealExternalActionRequestV2({ ...options,
      input: { ...input, target: { kind: 'detached' } }, writePolicy: predecessorPolicy });
    expect(native.reviewDocumentSubject).toEqual(subject);
    const invalid = sealExternalActionRequestV2({ ...options,
      input: { subject }, writePolicy: predecessorPolicy });
    expect(invalid.reviewDocumentSubject).toBeUndefined();
  });

  it('binds the selected edition of a signed-in Review Workflow replay', () => {
    const { credentialId, ...root } = binding;
    const accountRoot = { ...root, actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
      authentication: { kind: 'account', tokenEpoch: 1 } } as const;
    const options = { binding: accountRoot, material, randomBytes,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 };
    const subject = { kind: 'document', artifactId: 'release-notes', bodyVersion: 7 };
    const replay = { runId: '60cded38-9ee9-4005-af82-f3cb89d7ddfd', intent: 'another_round', subject };
    const input = {
      runId: 'a8c5c6e7-dbb8-40e1-8c43-9cd50b4f2509',
      source: { kind: 'inline', definition: { blocks: ['replay'] }, replay },
    };
    const envelope = sealExternalActionRequestV2({ ...options, input, writePolicy: predecessorPolicy });
    expect(envelope.reviewDocumentSubject).toEqual(subject);
    expect(openExternalActionRequestV2({ ...options, envelope })).toEqual({ input });
    expect(openExternalActionRequestV2({ ...options,
      envelope: { ...envelope, reviewDocumentSubject: { ...subject, bodyVersion: 8 } } })).toBeNull();

    const signed = {
      ...accountRoot, machineId: root.target.machineId, installationId: 'installation',
      custodianAccountId: root.accountId, accountEncryptionMode: 'e2ee',
      reviewDocumentSubject: subject, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
    };
    expect(ExternalActionExecutionAuthorizationBindingV1Schema.safeParse(signed).success).toBe(true);
    expect(ExternalActionExecutionAuthorizationBindingV1Schema.safeParse({ ...signed, custodianAccountId: 'another-account' }).success).toBe(false);
    const { authentication: _authentication, reviewDocumentSubject, ...tokenRoot } = signed;
    const scopedToken = { ...tokenRoot, credentialId, principalId: 'principal', grant: {
      v: 1, actions: { families: [], ids: [WORKFLOW_RUN_START_ACTION_ID_V1] },
      targets: { machines: [root.target.machineId], sessions: [] }, approve: false, origins: [],
      models: null, permissionModes: null, create: null,
    } };
    expect(ExternalActionExecutionAuthorizationBindingV1Schema.safeParse(scopedToken).success).toBe(true);
    expect(ExternalActionExecutionAuthorizationBindingV1Schema.safeParse({ ...scopedToken, reviewDocumentSubject }).success).toBe(false);
    const ordinary = sealExternalActionRequestV2({ ...options, writePolicy: predecessorPolicy,
      input: { ...input, source: { ...input.source, replay: { runId: replay.runId } } } });
    expect(ordinary.reviewDocumentSubject).toBeUndefined();
  });

  it('binds selected Review comments to token roots while preserving signed-in Account roots', () => {
    const forge = FORGE_REVIEW_PUBLICATION_ACTIONS_V1.github;
    const options = { binding: { ...binding, actionId: 'action.invoke' }, material, randomBytes,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 };
    const plan = {
      target: { providerId: 'github', configuredAccountId: 'private-forge-connection', subtarget: null,
        entryRef: { sourceId: 'github', kindId: 'pull-request', collisionScope: 'repository', entryId: '42' } },
      baseRevision: 'base', headRevision: 'head', verdict: null,
      entries: [{ happierCommentId: 'selected-review-comment', expectedServerRevision: 1,
        anchor: { kind: 'file', filePath: 'a.ts' }, snapshot: { kind: 'none', capturedAt: 1 }, body: 'Private finding' }],
    };
    const input = {
      action: { pluginId: forge.pluginId, localId: forge.ids.pullRequestReviewCommentCreate },
      input: { publicationPlan: plan },
    };
    const request = sealExternalActionRequestV2({ ...options, input, writePolicy: predecessorPolicy });
    expect(request.reviewCommentPublicationSelection).toMatch(/^[a-zA-Z0-9_-]{43}$/u);
    expect(JSON.stringify(request)).not.toContain('private-forge-connection');
    expect(JSON.stringify(request)).not.toContain('Private finding');
    expect(openExternalActionRequestV2({ ...options, envelope: request })).toEqual({ input });

    const { credentialId, ...root } = options.binding;
    const accountRoot = { ...root, authentication: { kind: 'account', tokenEpoch: 1 } } as const;
    const accountRequest = sealExternalActionRequestV2({ ...options, binding: accountRoot, input, writePolicy: predecessorPolicy });
    expect.soft(accountRequest).not.toHaveProperty('reviewCommentPublicationSelection');
    expect(openExternalActionRequestV2({ ...options, binding: accountRoot, envelope: accountRequest })).toEqual({ input });

    const plainRequest = { v: 1, requestId: root.requestId, target: root.target, input } as const;
    for (const [mode, accountEnvelope, tokenEnvelope] of [
      ['plain', plainRequest, plainRequest],
      ['e2ee', accountRequest, request],
    ] as const) {
      const selection = request.reviewCommentPublicationSelection;
      const signedRoot = {
        ...root, machineId: root.target.machineId, installationId: 'installation',
        custodianAccountId: root.accountId, accountEncryptionMode: mode,
        contributedActionId: formatQualifiedPluginActionId(input.action),
      };
      const accountProof = ExternalActionExecutionAuthorizationBindingV1Schema.parse({
        ...signedRoot, authentication: accountRoot.authentication,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(accountEnvelope),
      });
      const tokenProof = ExternalActionExecutionAuthorizationBindingV1Schema.parse({
        ...signedRoot, credentialId, principalId: 'principal',
        grant: { v: 1, actions: null, targets: null, approve: false, origins: [], models: null, permissionModes: null, create: null },
        reviewCommentPublicationSelection: selection,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(tokenEnvelope),
      });
      const operands = { actionId: root.actionId, machineId: root.target.machineId };
      expect.soft(isExternalActionAuthorizationBoundToEnvelope(accountProof, { ...operands, envelope: accountEnvelope })).toBe(true);
      expect.soft(isExternalActionAuthorizationBoundToEnvelope({ ...accountProof, reviewCommentPublicationSelection: selection },
        { ...operands, envelope: accountEnvelope })).toBe(false);
      expect.soft(isExternalActionAuthorizationBoundToEnvelope(tokenProof, { ...operands, envelope: tokenEnvelope })).toBe(true);
      expect.soft(isExternalActionAuthorizationBoundToEnvelope({ ...tokenProof, reviewCommentPublicationSelection: undefined },
        { ...operands, envelope: tokenEnvelope })).toBe(false);
    }

    const otherSelection = sealExternalActionRequestV2({ ...options, writePolicy: predecessorPolicy,
      input: { ...input, input: { publicationPlan: { ...plan, entries: [{ ...plan.entries[0]!, happierCommentId: 'another-review-comment' }] } } } });
    expect(otherSelection.reviewCommentPublicationSelection).not.toBe(request.reviewCommentPublicationSelection);
    expect(openExternalActionRequestV2({ ...options, envelope: {
      ...request, reviewCommentPublicationSelection: otherSelection.reviewCommentPublicationSelection,
    } })).toBeNull();

    const approval = sealExternalActionRequestV2({ ...options, writePolicy: predecessorPolicy,
      input: { ...input, input: { publicationPlan: { ...plan, verdict: { kind: 'approve', body: 'Approved.' } } } } });
    expect(approval.reviewCommentPublicationSelection).toBeUndefined();
  });

  it('authenticates the PAT spawn Workspace selector while keeping its address sealed', () => {
    const options = { binding: { ...binding, actionId: 'session.spawn_new' }, material, randomBytes,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 };
    const input = {
      executionTarget: { serverId: binding.serverIdentityId, machineId: binding.target.machineId },
      directory: { kind: 'managed' },
      sessionPlacement: { kind: 'in_place', workspace: { v: 2, kind: 'managed', workspaceId: 'workspace-row',
        managedId: 'private-managed-resource', serverId: binding.serverIdentityId,
        controller: { machineId: binding.target.machineId, installationId: 'private-installation' },
        rootPath: '/private-workspace-root' } },
    };
    const request = sealExternalActionRequestV2({ ...options, input, writePolicy: predecessorPolicy });
    expect(request).toHaveProperty('inPlaceWorkspaceId', 'workspace-row');
    expect(JSON.stringify(request)).not.toContain('/private-workspace-root');
    expect(openExternalActionRequestV2({ ...options, envelope: request })).toEqual({ input });
    expect(openExternalActionRequestV2({ ...options, envelope: { ...request, inPlaceWorkspaceId: 'different-row' } })).toBeNull();
    const { inPlaceWorkspaceId: _workspaceId, ...legacyRequest } = { ...request, inPlaceWorkspaceId: 'workspace-row' };
    expect(openExternalActionRequestV2({ ...options, envelope: legacyRequest })).toEqual({ input });
  });

  it('round-trips an inventory Delete without projecting a retained control admission', () => {
    const options = { binding: { ...binding, actionId: 'machines.managed.delete' }, material, randomBytes,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 };
    const input = {
      homeId: binding.serverIdentityId,
      providerInventory: { providerId: 'provider', managedId: 'unrecorded', nativeId: 'native' },
      intent: 'delete', reviewedDependencies: true,
    };
    const envelope = sealExternalActionRequestV2({ ...options, input, writePolicy: predecessorPolicy });

    expect(envelope.managedAdmission).toBeUndefined();
    expect(openExternalActionRequestV2({ ...options, envelope })).toEqual({ input });
  });

  it('binds signed cloud Browse admission to the encrypted source while keeping the account reference private', async () => {
    const { EXTERNAL_SESSION_CANDIDATES_LIST_ACTION_ID_V1: actionId } = await import('./actionIds.js');
    const options = { binding: { ...binding, actionId }, material, randomBytes,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 };
    const input = { machineId: binding.target.machineId, agentId: 'cursor', source: {
      kind: 'cursorCloud', accountId: 'owned-connected-account-private-marker',
    } };
    const request = sealExternalActionRequestV2({ ...options, input, writePolicy: predecessorPolicy });
    expect(request).toHaveProperty('externalSessionCloud', true);
    expect(JSON.stringify(request)).not.toContain('owned-connected-account-private-marker');
    expect(openExternalActionRequestV2({ ...options, envelope: request })).toEqual({ input });
    const { externalSessionCloud: _cloudAdmission, ...withoutAdmission } = { ...request, externalSessionCloud: true };
    expect(openExternalActionRequestV2({ ...options, envelope: withoutAdmission })).toBeNull();

    const localInput = { ...input, source: { kind: 'cursorHome' } };
    const local = sealExternalActionRequestV2({ ...options, input: localInput, writePolicy: predecessorPolicy });
    expect(local).not.toHaveProperty('externalSessionCloud');
    expect(openExternalActionRequestV2({ ...options, envelope: { ...local, externalSessionCloud: true } })).toBeNull();
    expect(openExternalActionRequestV2({ ...options, envelope: local })).toEqual({ input: localInput });
  });

  it('round-trips an encrypted request and reply after Account key rotation', () => {
    const rotated = {
      ...material,
      contentRoot: new Uint8Array(32).fill(17),
      predecessorReadOnly: true as const,
    };
    const input = { sessionId: 'session-1', text: 'continue' };
    const current = { type: 'contentRoot' as const, contentRoot: rotated.contentRoot };
    const options = { binding, material: rotated, randomBytes,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 };
    const currentPolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
    const request = sealExternalActionRequestV2({ ...options, input, writePolicy: currentPolicy });
    expect(request.payload.c.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)).toBe(true);
    expect(openExternalActionRequestV2({ ...options, material, envelope: request })).toBeNull();
    expect(openExternalActionRequestV2({ ...options, material: current, envelope: request })).toEqual({ input });

    const execution = { ok: true, result: { status: 'sent' } };
    const { response } = prepareExternalActionResponseV2({ ...options, material: current, request, execution,
      executedMachineId: binding.target.machineId });
    expect(response.payload.c.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)).toBe(true);
    expect(openExternalActionResponseV2({ ...options, material, request, envelope: response })).toBeNull();
    expect(openExternalActionResponseV2({ ...options, request, envelope: response })).toEqual(execution);
  });
  it('keeps already-sealed predecessor exchanges readable after rotation', () => {
    const input = { sessionId: 'session-1', text: 'continue' };
    const options = { binding, material, randomBytes,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 };
    const request = sealExternalActionRequestV2({ ...options, input, writePolicy: predecessorPolicy });
    const execution = { ok: true, result: { status: 'sent' } };
    const { response } = prepareExternalActionResponseV2({ ...options, request, execution,
      executedMachineId: binding.target.machineId });
    const retained = { ...material, contentRoot: new Uint8Array(32).fill(17), predecessorReadOnly: true as const };

    expect(openExternalActionRequestV2({ ...options, material: retained, envelope: request })).toEqual({ input });
    expect(openExternalActionResponseV2({ ...options, material: retained, request, envelope: response })).toEqual(execution);
    expect(() => sealExternalActionRequestV2({ ...options, material: retained, input, writePolicy: predecessorPolicy }))
      .toThrow(expect.objectContaining({ code: 're_link_required' }));
  });

  it('uses the independent invocation key for both sides of an invocation exchange', () => {
    const input = { sessionId: 'session-1', text: 'continue' };
    const options = { binding, material, randomBytes,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 };
    const request = sealExternalActionRequestV2({ ...options, input, writePolicy: 'invocation' });
    const execution = { ok: true, result: { status: 'sent' } };
    const { response } = prepareExternalActionResponseV2({ ...options, request, execution,
      executedMachineId: binding.target.machineId });
    const accountRoot = { type: 'contentRoot' as const, contentRoot: new Uint8Array(32).fill(17) };

    expect(openExternalActionRequestV2({ ...options, envelope: request })).toEqual({ input });
    expect(openExternalActionRequestV2({ ...options, material: accountRoot, envelope: request })).toBeNull();
    expect(openExternalActionResponseV2({ ...options, request, envelope: response })).toEqual(execution);
    expect(openExternalActionResponseV2({ ...options, material: accountRoot, request, envelope: response })).toBeNull();
  });

  it('binds the selected GitHub App repository outside the sealed Project Open input', () => {
    const openBinding = { ...binding, actionId: 'projects.open' };
    const input = { serverId: 'srv_test', machineId: 'machine-1',
      source: { kind: 'repository', selector: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
        repository: { nameWithOwner: 'Acme/repository' }, protocol: 'https' } },
      materialization: { kind: 'clone', destinationParentPath: '/workspaces', destinationDirectoryName: 'repository',
        authentication: 'connected_account', gitHubApp: { installationId: 'installation', repositoryId: 99 } } };
    const envelope = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: openBinding, input, material, randomBytes });
    expect(envelope.gitHubAppCloneSelection).toEqual({ installationId: 'installation', repositoryId: 99 });
    const open = (candidate: unknown) => openExternalActionRequestV2({
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: candidate, binding: openBinding, material });
    expect(open(envelope)).toEqual({ input });
    expect(open({ ...envelope, gitHubAppCloneSelection: { installationId: 'installation', repositoryId: 100 } })).toBeNull();
    expect(open({ ...envelope, gitHubAppCloneSelection: undefined })).toBeNull();
  });
  it('binds the clone of a Start that leaves its Agent to the default and picks a section', () => {
    const { gitHubAppCloneSelection } = sealExternalActionRequestV2({ writePolicy: predecessorPolicy,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: { ...binding, actionId: 'session.spawn_new' }, material, randomBytes,
      input: { executionTarget: { serverId: 'srv_test', machineId: 'machine-1' }, directory: { kind: 'managed' },
        organizationPlacement: { sectionId: 'section-1', tagIds: [] },
        sessionPlacement: { kind: 'machine', target: { serverId: 'srv_test', machineId: 'machine-1' },
          projectFiles: { kind: 'git_clone', gitHubApp: { installationId: 'installation', repositoryId: 99 } } } } });
    expect(gitHubAppCloneSelection).toEqual({ installationId: 'installation', repositoryId: 99 });
  });
  it('binds the selected GitHub App repository outside a sealed Session birth', () => {
    const spawnBinding = { ...binding, actionId: 'session.spawn_new' };
    const input = { executionTarget: { serverId: 'srv_test', machineId: 'machine-1' },
      directory: { kind: 'path', path: '/workspace/project' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      sessionPlacement: { kind: 'machine', target: { serverId: 'srv_test', machineId: 'machine-1' },
        projectFiles: { kind: 'git_clone', gitHubApp: { installationId: 'installation', repositoryId: 99 } } } };
    const envelope = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: spawnBinding, input, material, randomBytes });
    expect(envelope.gitHubAppCloneSelection).toEqual({ installationId: 'installation', repositoryId: 99 });
    const open = (candidate: unknown) => openExternalActionRequestV2({
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope: candidate, binding: spawnBinding, material });
    expect(open(envelope)).toEqual({ input });
    expect(open({ ...envelope, gitHubAppCloneSelection: { installationId: 'installation', repositoryId: 100 } })).toBeNull();
    expect(open({ ...envelope, gitHubAppCloneSelection: undefined })).toBeNull();
  });
  it('authenticates the exact Task operand before opening a Discussion Action', () => {
    const readBinding = { ...binding, actionId: 'discussion.read' };
    const anchorTask = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-a', binding.accountId) };
    const input = { anchorTask, throughSeq: 2 };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: readBinding, input, material, randomBytes });
    const open = (envelope: unknown) => openExternalActionRequestV2({
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding: readBinding, material,
    });
    expect(request).toMatchObject({ discussionTask: anchorTask });
    expect(open(request)).toEqual({ input });
    expect(open({ ...request, discussionTask: { ...anchorTask, entryId: 'different-task' } })).toBeNull();
    expect(open({ ...request, discussionTask: undefined, discussionId: 'different-discussion' })).toBeNull();
    expect(open({ ...request, discussionTask: undefined })).toBeNull();
  });

  it('carries an authored primary Team for signed spawn and rejects a substituted Team', () => {
    const spawnBinding = { ...binding, actionId: 'session.spawn_new' };
    const input = { primaryTeamId: 'authored-team' };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: spawnBinding, input, material, randomBytes });
    expect(request.projectSessionDefaultsAdmission).toEqual({ primaryTeamId: input.primaryTeamId });
    const open = (envelope: unknown) => openExternalActionRequestV2({
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding: spawnBinding, material,
    });
    expect(open(request)).toEqual({ input });
    expect(open({ ...request, projectSessionDefaultsAdmission: { primaryTeamId: 'substituted-team' } })).toBeNull();
    const { projectSessionDefaultsAdmission: _scope, ...withoutScope } = request;
    expect(open(withoutScope)).toBeNull();
  });

  it('binds only the selected Home of a Quiet Report settings read through its sealed input', () => {
    const readBinding = { ...binding, actionId: SETTINGS_GET_ACTION_ID_V1 };
    const input = { anchor: HELPER_QUIET_REPORT_SETTING_ANCHOR, target: { kind: 'home', serverId: readBinding.serverIdentityId } };
    const seal = (declaredInput: unknown) => sealExternalActionRequestV2({
      writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: readBinding, input: declaredInput, material, randomBytes,
    });
    const open = (envelope: unknown) => openExternalActionRequestV2({
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding: readBinding, material,
    });

    const quiet = seal(input);
    expect(quiet.quietReportHomeRead).toEqual({ serverId: input.target.serverId });
    expect(open(quiet)).toEqual({ input });
    expect(open({ ...quiet, quietReportHomeRead: { serverId: 'another-home' } })).toBeNull();
    const { quietReportHomeRead, ...withoutHome } = quiet;
    expect(open(withoutHome)).toBeNull();

    const capacityInput = { ...input, anchor: 'coordination.workAtOnce' };
    const capacity = seal(capacityInput);
    expect(capacity.quietReportHomeRead).toEqual({ serverId: input.target.serverId });
    expect(open(capacity)).toEqual({ input: capacityInput });

    const ordinaryInput = { ...input, anchor: 'profile.appearance' };
    const ordinary = seal(ordinaryInput);
    expect(ordinary.quietReportHomeRead).toBeUndefined();
    expect(open(ordinary)).toEqual({ input: ordinaryInput });
    expect(open({ ...ordinary, quietReportHomeRead })).toBeNull();
  });

  it('seals an own-Machine terminal read byte-identically to the envelope before the session operand', () => {
    const readBinding = { ...binding, actionId: 'machines.terminal.read' };
    const input = { serverId: 'srv_test', machineId: 'machine-1', terminalId: 'terminal-a', byteOffset: 0 };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: readBinding, input, material, randomBytes });
    // Sealed by the protocol at ebf567707ae^ with the same binding, input, key and random bytes.
    expect(JSON.stringify(request)).toBe(JSON.stringify({"v":2,"requestId":"reused-request","target":{"kind":"machine","machineId":"machine-1"},"payload":{"t":"encrypted","c":"oRsCAgICAgICAgICAgICAgICAgICAgICAgJZ6a5+zxn1dFLcN0DF0LBhYSlqvdQsh7auPpzc6LwEN3wHishhXaCA9b8mfO6x59ZiiI5R4qTcs8W3XOt40iioBGO1rb0HC7IoEmrIJ5KlhEk8StQWdpYLu/uxxO/RWm55Ordzd4Lde+d8ZQ39wnyAVh44hsUAJHNhT16a3jKEwHVlhKTF2JuHMN17l19mJpsPHeNccK+YLEY8VOOFsAEMZQvOeLROsdPrus/f1dq6Ms8amlzO+9PBrP5kqK1xzhhD1NxEPUXwZuHbKfUrBF4XUHA37cS4HfY3VNy0DYtRa7s39pyrzcvExGy7jtbCbyFZb9VFtAcOVKmvy69yb8Pci0tU2e0hBEGkVqVrqR23K27s2Qke6iCD3iT43FmJwaEqCQYGIoDetLNbmAAIFXaDM8rnEBbwMhSHenrg64h9PdvBPO3OvBaT8tI8MQc5aEq2kkmXvQ8HeFtINlldTAU75tTxywppnN6d8JxlsiRb"}}));
    // A receiver accepts that old-shape envelope; without the operand it can never bind a session root.
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope: request, binding: readBinding, material })).toEqual({ input });
  });

  it('carries the terminal session operand only when the sender opts in, and rejects a substituted terminal', () => {
    const readBinding = { ...binding, actionId: 'machines.terminal.read' };
    const input = { serverId: 'srv_test', machineId: 'machine-1', terminalId: 'terminal-a', byteOffset: 0 };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: readBinding, input, material, randomBytes, terminalSession: true });
    expect(request.terminalId).toBe('terminal-a');
    const open = (envelope: unknown) => openExternalActionRequestV2({
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding: readBinding, material });
    expect(open(request)).toEqual({ input });
    expect(open({ ...request, terminalId: 'terminal-b' })).toBeNull();
    // Writes never carry the operand, even when the sender opts in.
    expect(sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: { ...binding, actionId: 'machines.terminal.write' }, terminalSession: true,
      input: { serverId: 'srv_test', machineId: 'machine-1', terminalId: 'terminal-a', event: { t: 'text', data: 'x' } },
      material, randomBytes })).not.toHaveProperty('terminalId');
  });

  it('keeps the finite theme-content read intent inside its authenticated requester envelope', () => {
    const themeBinding = { ...binding, actionId: 'registries.items.read' };
    const input = { kind: 'theme', sourceId: 'private-open-vsx', itemId: 'sample/palette' };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: themeBinding, input, registryThemeContent: true, material, randomBytes });
    expect(Reflect.has(request, 'registryThemeContent')).toBe(false);
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope: request, binding: themeBinding, material })).toEqual({ input, registryThemeContent: true });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope: request, binding: { ...themeBinding, requestId: 'other' }, material })).toBeNull();
  });
  it.each(['machines.presets.prepare', 'machines.presets.archive'])('authenticates the exact %s scope while keeping its payload encrypted', actionId => {
    const prepareBinding = { ...binding, actionId };
    const input = { homeId: binding.serverIdentityId, id: 'private-preset', expectedRevision: 7,
      ...(actionId === 'machines.presets.prepare' ? { machineId: 'machine-1' } : {}) };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: prepareBinding, input, material, randomBytes });
    expect(request).toMatchObject({ presetPreparationAdmission: input });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope: request, binding: prepareBinding, material })).toEqual({ input });
    for (const changed of [{ ...input, id: 'other' }, { ...input, homeId: 'other' },
      { ...input, machineId: 'other' }, { ...input, expectedRevision: 8 }, undefined]) {
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        envelope: { ...request, presetPreparationAdmission: changed }, binding: prepareBinding, material })).toBeNull();
    }
    const ordinary = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding, input: { sessionId: 'session', text: 'message' }, material, randomBytes });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope: { ...ordinary, presetPreparationAdmission: input }, binding, material })).toBeNull();
  });
  it('carries a present person\'s review only inside the encrypted response and fails closed without its material', () => {
    // A receiving executor's own-UI refusal: its review is Account content (a Machine-discovered command).
    const execution = { ok: false as const, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
      details: { review: { actionArgs: { browserSessionId: 'owner-session', viewId: 'view' },
        preview: { summary: 'Restart web, then start serve-web-private-command' } }, reviewDigest: 'D'.repeat(43) } };
    const reviewBinding = { ...binding, actionId: 'browser.view.open' };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: reviewBinding, input: { browserSessionId: 'owner-session', viewId: 'view' }, material, randomBytes });
    const prepared = prepareExternalActionResponseV2({ binding: reviewBinding, request, executedMachineId: 'machine-1',
      execution, material, randomBytes });
    // What Home relays: no review content, operands or digest, only the sealed payload.
    expect(Object.keys(JSON.parse(prepared.body)).sort()).toEqual(['actionId', 'payload', 'requestId', 'v']);
    expect(prepared.body).not.toContain('serve-web-private-command');
    expect(prepared.body).not.toContain('review');
    expect(prepared.body).not.toContain('D'.repeat(43));
    // The person's client opens exactly that refusal and its review.
    expect(openExternalActionResponseV2({ envelope: prepared.response, binding: reviewBinding, request, material })).toEqual({ ...execution, requestId: reviewBinding.requestId });
    // Without the Account material there is no review and no plaintext fallback.
    expect(openExternalActionResponseV2({ envelope: prepared.response, binding: reviewBinding, request,
      material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(8) } })).toBeNull();
    // A plain Account's existing plain envelope carries the same refusal.
    expect(prepareExternalActionResponseEnvelopeV1({ v: 1, actionId: reviewBinding.actionId, requestId: reviewBinding.requestId,
      execution }).response.execution).toEqual(execution);
  });
  it('binds backup configure admission without disclosing authored destination configuration', () => {
    const root = { ...binding, actionId: 'deployments.backups.configure' };
    const input = { serverId: binding.serverIdentityId, environmentId: 'environment', expectedRevision: 2,
      intent: 'save', destinationSetup: { kind: 'anotherMachine', machineId: 'receiver',
        expectedInstallationId: 'receiver-installation', receiverInputs: {} }, configuration: { configRevision: 1,
        destinationRef: { pluginId: 'happier.backup.local', localId: 'open' }, occurrenceId: 'destination',
        config: { path: '/private/repository' }, credentialBindings: [],
        sources: [{ kind: 'dump', sourceId: 'database', service: 'postgres', consistency: 'logical' }],
        ownership: { environmentId: 'environment', prefix: 'private-owner-prefix' }, retention: { kind: 'keepEverything' } } };
    const envelope = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: root, input, material, randomBytes });
    expect(envelope.deploymentNativeAdmission).toMatchObject({ kind: 'backupConfigure', actionId: root.actionId,
      environmentId: input.environmentId, expectedRevision: 2, intent: 'save', receiverMachineId: 'receiver' });
    expect(JSON.stringify(envelope)).not.toContain('/private/repository');
    expect(JSON.stringify(envelope)).not.toContain('private-owner-prefix');
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope, binding: root, material })).toEqual({ input });
    for (const admission of [undefined,
      { ...envelope.deploymentNativeAdmission, environmentId: 'foreign' },
      { ...envelope.deploymentNativeAdmission, expectedRevision: 3 },
      { ...envelope.deploymentNativeAdmission, receiverMachineId: 'different-receiver' },
      { ...envelope.deploymentNativeAdmission, intent: 'initializeAndSave' },
      projectDeploymentNativeAdmissionV1(root.actionId, { ...input, configuration: {
        ...input.configuration, config: { path: '/substituted/repository' } } })]) {
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        envelope: { ...envelope, deploymentNativeAdmission: admission }, binding: root, material })).toBeNull();
    }
  });
  it.each([
    { actionId: 'browser.view.open', input: { browserSessionId: 'owner-session', viewId: 'view' } },
    { actionId: 'browser.bridge.captureToTarget', input: {
      sessionId: 'owner-session', destination: 'active_session', mode: 'tab', payload: { textExcerpt: 'private' },
    } },
  ])('binds the Session in sealed $actionId operands before execution', ({ actionId, input }) => {
    const browserBinding = { ...binding, actionId };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: browserBinding, input, material, randomBytes });
    expect(request).toMatchObject({ browserSessionId: 'owner-session' });
    const open = (envelope: unknown) => openExternalActionRequestV2({
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: browserBinding, envelope, material });
    expect(open(request)?.input).toEqual(input);
    expect(open({ ...request, browserSessionId: 'guest-session' })).toBeNull();
    const { browserSessionId: _session, ...missingProjection } = request;
    expect(open(missingProjection)).toBeNull();
  });
  it('binds Stop to the selected Environment, receipt and revision', () => {
    const stop = { ...binding, actionId: 'deployments.cancel' };
    const input = { serverId: binding.serverIdentityId, environmentId: 'environment', deploymentId: 'receipt', expectedReceiptRevision: 2 };
    const request = sealExternalActionRequestV2({
      writePolicy: predecessorPolicy,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: stop, input, material, randomBytes,
    });
    const open = (envelope: unknown) => openExternalActionRequestV2({
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding: stop, material,
    });
    expect(request.deploymentMetadataEnvironmentId).toBe(input.environmentId);
    expect(request.deploymentStopReceipt).toEqual({ deploymentId: input.deploymentId, expectedReceiptRevision: input.expectedReceiptRevision });
    expect(open(request)).toEqual({ input });
    expect(open({ ...request, deploymentMetadataEnvironmentId: 'another-environment' })).toBeNull();
    expect(open({ ...request, deploymentStopReceipt: { deploymentId: input.deploymentId, expectedReceiptRevision: 3 } })).toBeNull();
    const { deploymentStopReceipt: _receipt, ...unbound } = request;
    expect(open(unbound)).toBeNull();
  });

  it.each(['deployments.bindings.set', 'deployments.environments.controller.set', 'deployments.restart', 'deployments.environments.delete', 'deployments.targets.unlink'] as const)(
    'binds the selected %s Environment while keeping authored values encrypted', actionId => {
    const bindingRequest = { ...binding, actionId };
    const input = actionId === 'deployments.environments.controller.set'
      ? { serverId: 'home', environmentId: 'environment', expectedRevision: 2, controllerMachineId: 'private-value' }
      : actionId === 'deployments.restart'
      ? { serverId: 'home', environmentId: 'environment', deploymentId: 'deployment', targetLinkId: 'link',
        machineId: 'machine-1', installationId: 'installation', expectedGeneration: 'generation',
        service: { kind: 'deployment', machineId: 'machine-1', environmentId: 'environment',
          environmentInstanceId: 'private-value', composeService: 'web', serviceId: 'private-value/web' } }
      : actionId === 'deployments.environments.delete'
      ? { serverId: 'home', environmentId: 'environment', expectedRevision: 2, requestKey: 'private-value' }
      : actionId === 'deployments.targets.unlink'
      ? { serverId: 'home', environmentId: 'environment', expectedRevision: 2, requestKey: 'private-value',
        targetLinkId: 'link', expectedTargetLinkRevision: 2 }
      : { serverId: 'home', environmentId: 'environment', expectedRevision: 2,
        set: [{ purpose: 'variable', name: 'PUBLIC_LABEL', phase: 'runtime', source: { kind: 'value', value: 'private-value' } }], remove: [] };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: bindingRequest, input, material, randomBytes });
    expect(request.deploymentMetadataEnvironmentId).toBe(input.environmentId);
    expect(JSON.stringify(request)).not.toContain('private-value');
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope: request, binding: bindingRequest, material })).toEqual({ input });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope: { ...request, deploymentMetadataEnvironmentId: 'unrelated' }, binding: bindingRequest, material })).toBeNull();
    const { deploymentMetadataEnvironmentId: _environment, ...missing } = request;
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope: missing, binding: bindingRequest, material })).toBeNull();
  });

  it('binds receipt observation to the selected Environment and receipt in the sealed request', () => {
    const observer = { ...binding, actionId: 'deployments.receipts.observe' };
    const input = { serverId: binding.serverIdentityId, environmentId: 'environment', deploymentId: 'receipt' };
    const open = (envelope: ReturnType<typeof sealExternalActionRequestV2>) => openExternalActionRequestV2({
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding: observer, material,
    });
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: observer, input, material, randomBytes });
    expect(open(request)).toEqual({ input });
    expect.soft(request.deploymentMetadataReceiptId).toBe(input.deploymentId);
    expect(open({ ...request, deploymentMetadataReceiptId: 'unrelated' })).toBeNull();
    const { deploymentMetadataReceiptId: _receipt, ...unscoped } = request;
    expect(open(unscoped)).toBeNull();
  });

  it('keeps managed guest diagnostics encrypted while binding its exact resource for admission', () => {
    const recoveryBinding = { ...binding, actionId: 'machines.managed.inspect' };
    const input = { homeId: 'home', managedId: 'resource', includeGuestDiagnostics: true };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: recoveryBinding, input, material, randomBytes });
    expect(request.managedAdmission).toEqual({ actionId: recoveryBinding.actionId,
      input: { homeId: input.homeId, managedId: input.managedId } });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: recoveryBinding, material })).toEqual({ input });
    const substituted = { ...request, managedAdmission: { actionId: recoveryBinding.actionId,
      input: { homeId: input.homeId, managedId: 'unrelated' } } };
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: substituted, binding: recoveryBinding, material })).toBeNull();
    const { managedAdmission: _admission, ...missing } = request;
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: missing, binding: recoveryBinding, material })).toBeNull();
  });

  it.each([
    { actionId: 'daemon.filesystem.listDirectory', expected: undefined },
    { actionId: 'session.message.send', expected: 'required' },
    { actionId: 'daemon.filesystem.readFile', expected: 'required' },
  ] as const)('admits sealed runtime demand only for a declared finite root: $actionId', ({ actionId, expected }) => {
    const envelope = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: { ...binding, actionId }, input: { rootPath: '/work', path: '.', message: 'private' }, material, randomBytes });
    const projected = { ...envelope, machineRuntimeDemand: 'required' as const };
    expect(readExternalActionMachineRuntimeDemandV1(actionId, projected)).toBe(expected);
    // Home reads the declared capability; the receiving opener still binds the
    // projection to this exact encrypted operand (Send requires explicit now).
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope: projected, binding: { ...binding, actionId }, material }))
      .toEqual(actionId === 'daemon.filesystem.readFile' ? { input: { rootPath: '/work', path: '.', message: 'private' } } : null);
  });
  it.each([
    { actionId: 'session.open', target: { kind: 'session' as const, sessionId: 'chosen' }, input: { sessionId: 'chosen', intent: 'resume' }, demanded: true },
    { actionId: 'session.open', target: { kind: 'session' as const, sessionId: 'chosen' }, input: { sessionId: 'chosen' }, demanded: false },
    // Public dispatch wakes before delivery even when local activation waits for accepted input (f301186495b).
    { actionId: 'session.message.send', target: { kind: 'session' as const, sessionId: 'chosen' }, input: { sessionId: 'chosen', message: 'private input' }, demanded: true },
    { actionId: 'session.message.send', target: { kind: 'session' as const, sessionId: 'chosen' }, input: { sessionId: 'chosen', message: 'private input', requestedAction: { v: 1, kind: 'send_now' } }, demanded: true },
    { actionId: 'daemon.filesystem.readFile', target: binding.target, input: { rootPath: '/work', path: 'private-file' }, demanded: true },
    { actionId: 'daemon.filesystem.listDirectory', target: binding.target, input: { rootPath: '/work', path: '.' }, demanded: false },
  ])('projects only explicit pre-effect runtime demand for $actionId ($demanded)', ({ actionId, target, input, demanded }) => {
    const root = { ...binding, actionId, target };
    const envelope = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: root, input, material, randomBytes });
    expect(envelope).toMatchObject(demanded ? { machineRuntimeDemand: 'required' } : {});
    if (!demanded) expect(envelope).not.toHaveProperty('machineRuntimeDemand');
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: root, envelope, material })?.input).toEqual(input);
    const forged = { ...envelope, machineRuntimeDemand: demanded ? undefined : 'required' };
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: root, envelope: forged, material })).toBeNull();
  });

  it.each(['projects.script.run', 'projects.compute.exec', 'localServices.launcher.start', 'projects.service.relocate'] as const)(
    'binds preparation source identifiers outside sealed %s content', actionId => {
      const preparationBinding = { ...binding, actionId };
      const workspace = { serverId: binding.serverIdentityId, machineId: 'source-machine',
        workspaceId: 'source-workspace', rootPath: '/private/source' };
      const input = actionId === 'projects.script.run' ? { workspace, selection: { kind: 'named', name: 'test' } }
        : actionId === 'projects.compute.exec' ? { workspace, executable: 'git', argv: ['status'], cwd: workspace.rootPath }
          : actionId === 'projects.service.relocate' ? { sourceMachineId: workspace.machineId,
            workspace: { serverId: workspace.serverId, refId: workspace.workspaceId }, serviceName: 'web', requestId: 'reviewed-move',
            currentTarget: { kind: 'managed_service', machineId: binding.target.machineId, managedServiceId: 'native-web' },
            destination: { kind: 'workers', destination: { kind: 'machine', machineId: binding.target.machineId } },
            selectedTarget: { machineId: binding.target.machineId }, desiredPlacement: {
              workspace: { serverId: workspace.serverId, refId: workspace.workspaceId }, serviceName: 'web', expectedRevision: 0,
              expected: { kind: 'absent' }, value: { runsOn: { kind: 'workers', destination: { kind: 'machine', machineId: binding.target.machineId } }, unavailable: 'fail' } } }
          : { machineId: binding.target.machineId, targetId: 'project-service:web', workspace,
            declaration: { workspaceRefId: workspace.workspaceId, selection: { kind: 'manifest', name: 'web' } } };
      const envelope = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: preparationBinding, input, material, randomBytes });
      expect(envelope).toMatchObject({ workspaceSyncAdmission: {
        sourceMachineId: workspace.machineId, sourceWorkspaceRefId: workspace.workspaceId } });
      expect(JSON.stringify(envelope)).not.toContain('/private/');
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding: preparationBinding, material })).toEqual({ input });
      for (const workspaceSyncAdmission of [undefined, { sourceMachineId: 'foreign-machine',
        sourceWorkspaceRefId: workspace.workspaceId }]) {
        expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: { ...envelope, workspaceSyncAdmission },
          binding: preparationBinding, material })).toBeNull();
      }
    });
  it('binds only the accepted checkout row outside sealed Source creation', () => {
    const sourceBinding = { ...binding, actionId: 'projects.sources.create' };
    const input = {
      serverId: binding.serverIdentityId, name: 'Repository', requestKey: 'link-repo',
      repository: {
        provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
        repository: { nameWithOwner: 'example/repo', cloneUrl: 'https://github.com/example/repo.git', visibility: 'private' },
        protocol: 'https',
      },
      checkout: { v: 2, kind: 'managed', serverId: binding.serverIdentityId, workspaceId: 'accepted-checkout',
        managedId: 'private-managed-identity', controller: { machineId: 'private-controller', installationId: 'private-installation' },
        rootPath: '/guest/private-path' },
    };
    const envelope = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: sourceBinding, input, material, randomBytes });
    expect(envelope).toMatchObject({ projectSourceCheckoutId: input.checkout.workspaceId });
    expect(JSON.stringify(envelope)).not.toMatch(/private-(?:path|controller|installation|managed-identity)/u);
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope, binding: sourceBinding, material })).toEqual({ input });
    for (const projectSourceCheckoutId of ['another-checkout', undefined]) {
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        envelope: { ...envelope, projectSourceCheckoutId }, binding: sourceBinding, material })).toBeNull();
    }
  });
  it('rejects a sealed Source Setup read routed to a different Source', () => {
    const sourceBinding = { ...binding, actionId: 'projects.sources.setupRequirements' };
    const input = { serverId: binding.serverIdentityId, sourceId: 'published-source' };
    const envelope = sealExternalActionRequestV2({ writePolicy: predecessorPolicy,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: sourceBinding, input, material, randomBytes });
    expect(envelope.projectSourceSetupRead).toEqual(input);
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope, binding: sourceBinding, material })).toEqual({ input });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope: { ...envelope, projectSourceSetupRead: { ...input, sourceId: 'other-source' } },
      binding: sourceBinding, material })).toBeNull();
  });
  it('binds Link Environment routing without exposing sealed provider content', () => {
    const linkBinding = { ...binding, actionId: 'deployments.targets.link' };
    const input = { serverId: binding.serverIdentityId, environmentId: 'admitted-environment',
      provider: { private: 'sealed-provider-content' } };
    const envelope = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: linkBinding, input, material, randomBytes });
    expect(Reflect.get(envelope, 'deploymentLinkEnvironmentId')).toBe(input.environmentId);
    expect(JSON.stringify(envelope)).not.toContain('sealed-provider-content');
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding: linkBinding, material })).toEqual({ input });
    for (const deploymentLinkEnvironmentId of ['another-environment', undefined]) {
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: { ...envelope, deploymentLinkEnvironmentId },
        binding: linkBinding, material })).toBeNull();
    }
  });
  it.each(['copy_once', 'create_relationship', 'relationship'] as const)('binds only source identifiers outside sealed Sync content (%s)', kind => {
    const syncBinding = { ...binding, actionId: 'projects.open' };
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const input = { serverId: binding.serverIdentityId, machineId: binding.target.machineId,
      source: { kind: 'workspace', workspaceId: 'source-workspace', checkout: {
        serverId: binding.serverIdentityId, workspaceId: 'source-workspace', machineId: 'source-machine', rootPath: '/private/source' } },
      materialization: { kind: 'sync', targetPath: '/private/target', workspaceAction: {
        kind, ...(kind === 'create_relationship' ? { mode: 'keep_both_in_sync', flushBeforeCommit: true } : {}),
        ...(kind === 'relationship' ? { relationshipId: 'existing-relationship', flushBeforeCommit: true }
          : { contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) } }) } } };
    const envelope = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: syncBinding, input, material, randomBytes });
    expect(envelope).toMatchObject({ workspaceSyncAdmission: {
      sourceMachineId: 'source-machine', sourceWorkspaceRefId: 'source-workspace',
      ...(kind === 'relationship' ? { relationshipId: 'existing-relationship' } : {}) } });
    expect(JSON.stringify(envelope)).not.toContain('/private/');
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding: syncBinding, material })).toEqual({ input });
    for (const sourceMachineId of ['foreign-machine', undefined]) {
      const tampered = { ...envelope, workspaceSyncAdmission: sourceMachineId
        ? { sourceMachineId, sourceWorkspaceRefId: 'source-workspace' } : undefined };
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: tampered, binding: syncBinding, material })).toBeNull();
    }
  });
  it('admits the exact workspace-only worker-copy input without a checkout projection', () => {
    const syncBinding = { ...binding, actionId: 'projects.open' };
    const input = {
      serverId: 'srv_niq7wbpMyJviL4EtO5YlTEd0Us0Ou0nN',
      machineId: 'eadc2422-b42b-478d-97b1-af9b530d5f08',
      source: { kind: 'workspace' as const, workspaceId: '2fc9c4f3-ce25-40df-b130-1bdfb7337d6f' },
      materialization: {
        kind: 'sync' as const,
        targetPath: '/home/happier/wave-agent-1110-owner-worker',
        workspaceAction: { kind: 'create_relationship' as const, mode: 'keep_both_in_sync' as const,
          contentPolicy: { v: 1 as const, selection: 'git_worktree' as const, extraIgnorePatterns: [], extraIncludePatterns: [],
            policyDigest: 'ecf40d098d4b8ace3d0f51cb9e3fa9bea4b3b1f975afb51ed60e6e157d44c8de' }, flushBeforeCommit: true },
      },
    };
    const envelope = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: syncBinding, input, material, randomBytes });
    expect(envelope.workspaceSyncAdmission).toEqual({
      sourceMachineId: input.machineId,
      sourceWorkspaceRefId: input.source.workspaceId,
    });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope, binding: syncBinding, material })).toEqual({ input });
  });
  it('binds an operation Environment projection without choosing an Environment from the token grant', () => {
    const operationBinding = { ...binding, actionId: 'action.operations.get' };
    const input = { serverId: binding.serverIdentityId, machineId: binding.target.machineId,
      operationId: 'original-operation', environmentId: 'selected-environment' };
    const envelope = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: operationBinding, input, material, randomBytes });
    expect(envelope.deploymentNativeAdmission).toEqual({ environmentId: input.environmentId });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding: operationBinding, material })).toEqual({ input });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: { ...envelope,
      deploymentNativeAdmission: { environmentId: 'another-environment' } }, binding: operationBinding, material })).toBeNull();
    const { environmentId: _environmentId, ...ordinary } = input;
    const ordinaryEnvelope = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: operationBinding, input: ordinary, material, randomBytes });
    expect(ordinaryEnvelope.deploymentNativeAdmission).toBeUndefined();
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: ordinaryEnvelope, binding: operationBinding, material })).toEqual({ input: ordinary });
  });
  it('keeps same-token content access exclusively in the bound encrypted request', () => {
    const deploymentBinding = { ...binding, actionId: 'deployments.deploy' };
    const input = { serverId: binding.serverIdentityId, environmentId: 'environment-a', requestKey: 'deploy-request' };
    const apiTokenContentAccess = { contentPublicKey: 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=',
      wrappingSecret: 'AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI' };
    const args = { binding: deploymentBinding, input, material, randomBytes, apiTokenContentAccess };
    const envelope = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, ...args, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding: deploymentBinding, material }))
      .toEqual({ input, apiTokenContentAccess });
    expect(JSON.stringify(envelope)).not.toContain(apiTokenContentAccess.wrappingSecret);
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding: { ...deploymentBinding, credentialId: '00000000-0000-4000-8000-000000000002' }, material })).toBeNull();
    const ordinaryEnvelope = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, ...args, binding });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: ordinaryEnvelope, binding, material }))
      .toEqual({ input, apiTokenContentAccess });
    expect(JSON.stringify(ordinaryEnvelope)).not.toContain(apiTokenContentAccess.wrappingSecret);
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: ordinaryEnvelope,
      binding: { ...binding, credentialId: '00000000-0000-4000-8000-000000000002' }, material })).toBeNull();
    expect(() => sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, ...args, binding: {
      serverIdentityId: binding.serverIdentityId, accountId: binding.accountId, actionId: deploymentBinding.actionId,
      requestId: binding.requestId, target: binding.target, authentication: { kind: 'account', tokenEpoch: 1 },
    } })).toThrow();
    expect(ExternalActionRequestEnvelopeV1Schema.safeParse({ v: 1, requestId: binding.requestId,
      target: binding.target, input, apiTokenContentAccess }).success).toBe(false);
  });
  it('gives a changed Source snapshot a fresh native candidate identity', () => {
    const scope = { serverIdentityId: 'home', accountId: 'owner', actionId: 'deployments.deploy', requestId: 'request',
      requestEnvelopeDigest: 'digest', environmentId: 'environment', source: { id: 'source', revision: 1 } };
    const original = createDeploymentCandidatePublicationV1(scope);
    expect(createDeploymentCandidatePublicationV1(scope)).toEqual(original);
    expect(createDeploymentCandidatePublicationV1({ ...scope, source: { ...scope.source, revision: 2 } }).contentArtifactId)
      .not.toBe(original.contentArtifactId);
  });

  it('confines Link publication identity to its signed invocation and Environment', () => {
    const scope = { serverIdentityId: 'home', accountId: 'owner', actionId: 'deployments.targets.link',
      requestId: 'opaque-request', requestEnvelopeDigest: 'digest', deploymentLinkAdmission: { environmentId: 'environment' } };
    const original = createDeploymentLinkContentArtifactIdV1(scope);
    expect(createDeploymentLinkContentArtifactIdV1(scope)).toBe(original);
    expect(original).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-b[0-9a-f]{3}-[0-9a-f]{12}$/u);
    for (const key of ['accountId', 'serverIdentityId', 'actionId', 'requestId', 'requestEnvelopeDigest'] as const) {
      expect(createDeploymentLinkContentArtifactIdV1({ ...scope, [key]: `${scope[key]}-other` })).not.toBe(original);
    }
    expect(createDeploymentLinkContentArtifactIdV1({ ...scope, deploymentLinkAdmission: { environmentId: 'other' } })).not.toBe(original);
  });

  it.each(['deployments.deploy', 'deployments.domains.add', 'deployments.domains.remove', 'deployments.domains.verify'])(
    'projects %s Environment custody and rejects a changed encrypted projection', actionId => {
    const nativeBinding = { ...binding, actionId };
    const base = { serverId: 'srv_test', environmentId: 'environment-a', requestKey: 'candidate-request' };
    const input = actionId === 'deployments.deploy' ? base : actionId === 'deployments.domains.add'
      ? { ...base, domainId: 'domain-a', expectedRevision: 1, expectedDomainRevision: 1, targetLinkId: 'runtime',
        expectedTargetLinkRevision: 1, contentArtifactId: 'domain-content', contentHeaderVersion: 1, contentBodyVersion: 1 }
      : { ...base, domainId: 'domain-a', expectedRevision: 1, expectedDomainRevision: 1 };
    const envelope = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: nativeBinding, input, material, randomBytes });
    expect(envelope).toMatchObject({ deploymentNativeAdmission: { environmentId: input.environmentId } });
    expect(envelope.deploymentNativeAdmission).toEqual(projectDeploymentNativeAdmissionV1(actionId, input));
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding: nativeBinding, material })).toEqual({ input });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: { ...envelope, deploymentNativeAdmission: { environmentId: 'environment-b' } },
      binding: nativeBinding, material })).toBeNull();
    const { deploymentNativeAdmission: _admission, ...missing } = envelope as typeof envelope & { deploymentNativeAdmission?: unknown };
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: missing, binding: nativeBinding, material })).toBeNull();
    if (actionId !== 'deployments.deploy' && isDeploymentDomainNativeAdmissionV1(envelope.deploymentNativeAdmission)) {
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: { ...envelope, deploymentNativeAdmission: {
        ...envelope.deploymentNativeAdmission, domainId: 'domain-b' } }, binding: nativeBinding, material })).toBeNull();
      const replacement = projectDeploymentNativeAdmissionV1(actionId, { ...input, requestKey: 'another-request' });
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: { ...envelope, deploymentNativeAdmission: replacement },
        binding: nativeBinding, material })).toBeNull();
    }
  });

  it('requires the full native identity for OPEN, joined reads and disposal', () => {
    const input = { serverId: 'home', machineId: 'machine-1', serviceId: 'worker' };
    const resource = { hostRead: 'machines.services.logs', input, expectedGeneration: 'generation',
      sourceRevision: 'actual-native-source' };
    const { sourceRevision: _sourceRevision, ...withoutRevision } = resource;
    const candidate = { method: RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN,
      params: { machineId: input.machineId, subscriptionId: 'watch', resource } };
    const plain = { v: 1, requestId: binding.requestId, target: binding.target, input, resourceContinuation: candidate };
    expect(ExternalActionRequestEnvelopeV1Schema.safeParse(plain).success).toBe(true);
    const { resourceContinuation } = ExternalActionRequestEnvelopeV1Schema.parse(plain);
    const args = { binding: { ...binding, actionId: 'machines.services.logs.read' }, input,
      resourceContinuation, material, randomBytes };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, ...args, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: args.binding, material }))
      .toEqual({ input, resourceContinuation });
    expect(ExternalActionRequestEnvelopeV1Schema.safeParse({ ...plain, resourceContinuation: {
      ...candidate, params: { ...candidate.params, resource: withoutRevision },
    } }).success).toBe(false);
    const readSelector = { machineId: input.machineId, resource };
    expect(DaemonPluginUiResourceReadRequestSchema.safeParse(readSelector).success).toBe(true);
    expect(DaemonPluginUiResourceReadRequestSchema.safeParse({ ...readSelector,
      subscriptionId: 'watch' }).success).toBe(false);
    for (const [schema, selector] of [
      [DaemonPluginUiResourceReadRequestSchema, readSelector],
      [DaemonPluginUiResourceWatchNextRequestSchema, { ...readSelector, subscriptionId: 'watch' }],
      [DaemonPluginUiResourceWatchCloseRequestSchema, { ...readSelector, subscriptionId: 'watch' }],
    ] as const) {
      expect(schema.safeParse({ ...selector, resource: withoutRevision }).success).toBe(false);
      expect(schema.safeParse({ ...selector, actorAccountId: 'forged' }).success).toBe(false);
    }
    const snapshot = { ok: true, resource, contentType: 'application/json',
      bytesBase64: 'e30=', digest: `sha256:${'0'.repeat(64)}` };
    expect(DaemonPluginUiResourceReadResponseSchema.safeParse(snapshot).success).toBe(true);
    expect(DaemonPluginUiResourceWatchOpenResponseSchema.safeParse({ ok: true,
      subscriptionId: 'watch', digest: snapshot.digest }).success).toBe(true);
    expect(DaemonPluginUiResourceWatchOpenResponseSchema.safeParse({ ...snapshot,
      subscriptionId: 'watch' }).success).toBe(false);
  });

  it('binds encrypted shared quota reads to the exact Team share', () => {
    const quotaBinding = { ...binding, actionId: 'connectedServices.quota.get' };
    const input = { teamCredential: { resourceId: 'approved-share' } };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: quotaBinding, input, material, randomBytes });
    expect(request.teamCredentialResourceId).toBe('approved-share');
    const open = (envelope: typeof request) => openExternalActionRequestV2({
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding: quotaBinding, material,
    });
    expect(open(request)).toEqual({ input });
    expect(open({ ...request, teamCredentialResourceId: 'other-share' })).toBeNull();
    expect(open({ ...request, teamCredentialResourceId: undefined })).toBeNull();
  });

  it('binds encrypted Discussion repair admission to the exact root Discussion', () => {
    const discussionBinding = { ...binding, actionId: 'discussion.get' };
    const input = { discussionId: 'discussion-a' };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: discussionBinding, input, material, randomBytes });
    expect(request).toMatchObject({ discussionId: input.discussionId });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: discussionBinding, material })).toEqual({ input });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: { ...request, discussionId: 'discussion-b' },
      binding: discussionBinding, material })).toBeNull();
    const { discussionId: _discussionId, ...missing } = request;
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: missing, binding: discussionBinding, material })).toBeNull();
  });

  it.each([
    RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ,
    RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN,
    RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_NEXT,
    RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_CLOSE,
  ])('protects the exact native logs Resource continuation for %s', method => {
    const input = { serverId: 'home', machineId: 'machine-1', serviceId: 'worker',
      cursor: { sourceRevision: 'source', token: 'position' } };
    const resource = { hostRead: 'machines.services.logs' as const, input,
      expectedGeneration: 'generation', sourceRevision: 'source' };
    const candidate = { method, params: { machineId: input.machineId, resource,
      ...(method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ ? {} : { subscriptionId: 'watch' }) } };
    const plain = { v: 1, requestId: binding.requestId, target: binding.target, input, resourceContinuation: candidate };
    expect(ExternalActionRequestEnvelopeV1Schema.safeParse(plain).success).toBe(true);
    const { resourceContinuation } = ExternalActionRequestEnvelopeV1Schema.parse(plain);
    const args = { binding: { ...binding, actionId: 'machines.services.logs.read' }, input,
      resourceContinuation, material, randomBytes };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, ...args, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
    expect(request).not.toHaveProperty('resourceContinuation');
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: args.binding, material }))
      .toEqual({ input, resourceContinuation });
    expect(ExternalActionRequestEnvelopeV1Schema.safeParse({ ...plain, resourceContinuation: {
      ...resourceContinuation, params: { ...resourceContinuation.params, authority: 'present_user' },
    } }).success).toBe(false);
  });

  it.each([
    { actionId: 'machines.managed.inspect', input: { homeId: 'home', managedId: 'resource' } },
    { actionId: 'machines.managed.bootstrap.retry', input: { homeId: 'home', managedId: 'resource', expectedIntentRevision: 3 } },
    { actionId: 'action.operations.list', input: { serverId: 'profile', machineId: 'machine-1', managed: { homeId: 'home', managedId: 'resource' } } },
    { actionId: 'action.operations.get', input: { serverId: 'profile', machineId: 'machine-1', operationId: 'operation',
      managed: { homeId: 'home', managedId: 'resource' } } },
  ])('binds the exact $actionId recovery resource without disclosing other operands', ({ actionId, input }) => {
    const recoveryBinding = { ...binding, actionId };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: recoveryBinding, input, material, randomBytes });
    const projected = 'managed' in input ? { ...input.managed, ...('operationId' in input ? { operationId: input.operationId } : {}) }
      : input;
    expect(request.managedAdmission).toEqual({ actionId, input: projected });
    const root = { serverIdentityId: projected.homeId, accountId: binding.accountId,
      authentication: { kind: 'account', tokenEpoch: 0 }, actionId, requestId: binding.requestId, target: binding.target,
      machineId: binding.target.machineId, installationId: 'installation', custodianAccountId: 'custodian',
      requestEnvelopeDigest: 'a'.repeat(43), managedAdmission: request.managedAdmission };
    expect(ExternalActionExecutionAuthorizationBindingV1Schema.safeParse(root).success).toBe(true);
    expect(ExternalActionExecutionAuthorizationBindingV1Schema.safeParse({ ...root, actionId: 'machines.managed.delete' }).success).toBe(false);
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: recoveryBinding, material })).toEqual({ input });
    const substituted = { ...request, managedAdmission: { actionId, input: { ...projected, managedId: 'unrelated' } } };
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: substituted, binding: recoveryBinding, material })).toBeNull();
    const { managedAdmission: _admission, ...missing } = request;
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: missing, binding: recoveryBinding, material })).toBeNull();
    const arbitrary = { ...request, managedAdmission: { actionId: 'machines.managed.delete', input } };
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: arbitrary, binding: recoveryBinding, material })).toBeNull();
  });

  it('binds only exact Environment app-update demand and rejects substituted or missing admission', () => {
    const appBinding = { ...binding, actionId: 'registries.updates.check' };
    const input = { kind: 'app', environments: [{ environmentId: 'instantiated', expectedRevision: 3 }] };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: appBinding, input, material, randomBytes });
    expect(request).toMatchObject({ registryAppUpdateAdmission: { environments: input.environments } });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: appBinding, material })).toEqual({ input });
    for (const replacement of [{ environments: [{ environmentId: 'other', expectedRevision: 3 }] },
      { environments: [{ environmentId: 'instantiated', expectedRevision: 4 }] },
      { environments: [...input.environments, { environmentId: 'unrequested', expectedRevision: 1 }] }]) {
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: { ...request, registryAppUpdateAdmission: replacement },
        binding: appBinding, material })).toBeNull();
    }
    const { registryAppUpdateAdmission: _admission, ...missing } = request;
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: missing, binding: appBinding, material })).toBeNull();
    const skillInput = { kind: 'skill', keys: ['skill'] };
    const skillRequest = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: appBinding, input: skillInput, material, randomBytes });
    expect(skillRequest).not.toHaveProperty('registryAppUpdateAdmission');
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: skillRequest, binding: appBinding, material })).toEqual({ input: skillInput });
  });

  it('binds copy-only create preparation to the exact source revision without exposing selected values', () => {
    const createBinding = { ...binding, actionId: 'deployments.environments.create' };
    const input = { serverId: binding.serverIdentityId, projectSourceId: 'destination', requestKey: 'duplicate',
      name: 'Staging', protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
      copyFrom: { environmentId: 'source-environment', expectedRevision: 7, choices: {
        secrets: [], data: [], values: [{ binding: { purpose: 'variable', name: 'PRIVATE_VALUE', phase: 'runtime' },
          kind: 'remap', source: { kind: 'value', value: 'private-copy-value' } }],
      } } };
    const admission = { operation: 'create', mode: 'apply', source: { id: 'destination' },
      requestKey: 'duplicate', protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
      copyFrom: { environmentId: 'source-environment', expectedRevision: 7 } };
    const { name: _name, ...preparedMetadata } = input;
    for (const createInput of [input, { ...preparedMetadata, controllerMachineId: binding.target.machineId,
      contentArtifactId: 'independent-content', contentHeaderVersion: 1, contentBodyVersion: 1,
      copyPlan: { bindings: [] }, copyIntentCommitment: 'A'.repeat(43) }]) {
      const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: createBinding, input: createInput, material, randomBytes });
      expect(request).toMatchObject({ deploymentPreparationAdmission: admission });
      expect(JSON.stringify(request)).not.toContain('private-copy-value');
      expect(JSON.stringify(request)).not.toContain('PRIVATE_VALUE');
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: createBinding, material })).toEqual({ input: createInput });
      for (const copyFrom of [{ environmentId: 'another', expectedRevision: 7 },
        { environmentId: 'source-environment', expectedRevision: 8 }]) {
        expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: { ...request,
          deploymentPreparationAdmission: { ...admission, copyFrom } }, binding: createBinding, material })).toBeNull();
      }
      const { deploymentPreparationAdmission: _admission, ...missing } = request;
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: missing, binding: createBinding, material })).toBeNull();
    }
  });

  it('binds Prepare reference-only read admission without exposing repository or workspace paths', () => {
    const prepareBinding = { ...binding, actionId: 'deployments.prepare' };
    const input = { projectSourceId: 'source', sourceRevision: 1,
      workspace: { kind: 'workspace-ref', serverId: binding.serverIdentityId, id: 'workspace' },
      repository: { kind: 'github', deployment: 'https://github.com', repository: 'private/project' },
      baseCommit: 'a'.repeat(40), environmentId: 'staging' };
    const admission = { operation: 'prepare', source: { id: 'source', revision: 1 },
      workspace: { kind: 'workspace-ref', id: 'workspace' }, environment: { id: 'staging' } };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: prepareBinding, input, material, randomBytes });
    expect(request).toMatchObject({ deploymentPreparationAdmission: admission });
    expect(JSON.stringify(request)).not.toContain('private/project');
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: prepareBinding, material })).toEqual({ input });
    for (const replacement of [{ ...admission, source: { id: 'another', revision: 1 } },
      { ...admission, source: { id: 'source', revision: 2 } }, { ...admission, environment: { id: 'another' } },
      { ...admission, workspace: { kind: 'workspace-ref', id: 'another' } }, { ...admission, serverId: 'another' }]) {
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: { ...request, deploymentPreparationAdmission: replacement },
        binding: prepareBinding, material })).toBeNull();
    }
    const { deploymentPreparationAdmission: _admission, ...missing } = request;
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: missing, binding: prepareBinding, material })).toBeNull();
  });

  it('binds reviewed setup connector references while keeping recipe operands encrypted', () => {
    const root = { homeId: binding.serverIdentityId, machineId: binding.target.machineId };
    const grantRef = '[1,"connectorToken","machine","installation",{"kind":"builtin","id":"tailscale"},"reviewed-config-digest"]';
    const selection = { ref: { pluginId: 'example.network', recipeId: 'connector-join', revision: '1' },
      inputs: { privateJoinCredential: 'saved-secret-reference' } };
    const input = MachineSetupApplyInputV1Schema.parse({ ...root, targets: [{ ...root, desiredRevision: 0,
      sources: [{ kind: 'direct', setup: { items: [{ kind: 'setupRecipe', selection }] } }],
      recipePlans: [{ sourceIndex: 0, itemIndex: 0, plan: { v: 1,
        basis: { kind: 'setup', machineId: root.machineId, desiredRevision: 0, selection },
        steps: [{ id: 'key', kind: 'file', path: '/private/invocation/connector-key', owner: 'root', group: 'root',
          mode: 0o600, lifetime: 'invocation', content: { kind: 'secretGrant', grantRef } }],
        nativeFacts: [{ stepId: 'key', status: 'drifted', facts: { present: false } }], planDigest: 'a'.repeat(64),
      } }],
    }] });
    const setupBinding = { ...binding, actionId: 'machines.setup.apply' };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: setupBinding, input, material, randomBytes });
    const admission = { operation: 'setup' as const, deployments: [], machineTargets: [root.machineId],
      connectorGrants: [{ machineId: root.machineId, grantRef }] };
    expect(request.deploymentPreparationAdmission).toEqual(admission);
    expect(JSON.stringify(request)).not.toContain('/private/invocation/connector-key');
    expect(JSON.stringify(request)).not.toContain('saved-secret-reference');
    const open = (envelope: unknown) => openExternalActionRequestV2({
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding: setupBinding, material });
    expect(open(request)).toEqual({ input });
    for (const changed of [{ machineId: 'another-machine', grantRef },
      { machineId: root.machineId, grantRef: 'unreviewed-connector' }]) {
      expect(open({ ...request, deploymentPreparationAdmission: { ...admission, connectorGrants: [changed] } })).toBeNull();
    }
    const { deploymentPreparationAdmission: _admission, ...missing } = request;
    expect(open(missing)).toBeNull();
  });

  it.each(['machines.setup.plan', 'machines.setup.apply'] as const)(
    'binds reviewed app references and Apply Machine targets for %s', actionId => {
      const child = { sourceIndex: 0, itemIndex: 0, actionId: 'deployments.deploy', input: {
        serverId: binding.serverIdentityId, environmentId: 'staging', expectedRevision: 4,
        targetLinkId: 'runtime', expectedTargetLinkRevision: 2, requestKey: 'reviewed-deploy',
        contentArtifactId: 'candidate', contentHeaderVersion: 2, contentBodyVersion: 3,
      } };
      const sources = [{ kind: 'direct', setup: { items: [{ kind: 'app', definition: {
        name: 'Private app title', project: { kind: 'existing', projectSourceId: 'source' }, bindings: [],
        definition: { from: 'compose', document: 'services: { private: { image: private/image } }', profiles: [], services: [] },
      } }] } }];
      const root = { homeId: binding.serverIdentityId, machineId: binding.target.machineId };
      const input = actionId === 'machines.setup.apply'
        ? MachineSetupApplyInputV1Schema.parse({ ...root, targets: [{ ...root, sources, desiredRevision: 0, recipePlans: [], appChildren: [child] }] })
        : MachineSetupCombinedPlanInputV1Schema.parse({ ...root, targets: [{ ...root, mode: 'effects', sources, appChildren: [child] }] });
      const setupBinding = { ...binding, actionId };
      const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: setupBinding, input, material, randomBytes });
      const reference = { machineId: root.machineId, environment: { id: 'staging', revision: 4 },
        target: { id: 'runtime', revision: 2 }, candidate: { contentArtifactId: 'candidate', contentHeaderVersion: 2, contentBodyVersion: 3 } };
      const admission = { operation: 'setup', deployments: [reference] };
      expect(request).toMatchObject({ deploymentPreparationAdmission: admission });
      expect(JSON.stringify(request)).not.toContain('Private app title');
      expect(JSON.stringify(request)).not.toContain('private/image');
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: setupBinding, material })).toEqual({ input });
      for (const changed of [{ ...reference, machineId: 'unreviewed' },
        { ...reference, environment: { id: 'another', revision: 4 } },
        { ...reference, candidate: { ...reference.candidate, contentBodyVersion: 4 } }]) {
        expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: { ...request,
          deploymentPreparationAdmission: { operation: 'setup', deployments: [changed] } }, binding: setupBinding, material })).toBeNull();
      }
      const { deploymentPreparationAdmission: _admission, ...missing } = request;
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: missing, binding: setupBinding, material })).toBeNull();
      const plainSetup = { ...root, targets: input.targets.map(({ appChildren: _children, ...target }) => target) };
      const ordinary = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: setupBinding, input: plainSetup, material, randomBytes });
      if (actionId === 'machines.setup.apply') expect(ordinary).toMatchObject({ deploymentPreparationAdmission: {
        operation: 'setup', deployments: [], machineTargets: [root.machineId],
      } });
      else expect(ordinary).not.toHaveProperty('deploymentPreparationAdmission');
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: ordinary, binding: setupBinding, material })).toEqual({ input: plainSetup });
      expect(isDeploymentPreparationActionIdV1(actionId)).toBe(false);
    });

  it.each(['machines.setup.plan', 'machines.setup.apply'] as const)(
    'binds the exact catalog app Source of %s without exposing private app operands', actionId => {
      const root = { homeId: binding.serverIdentityId, machineId: binding.target.machineId };
      const templateRef = { sourceId: 'catalog', itemId: 'dashboard', version: '1',
        ref: { kind: 'gitTree', repo: 'https://private.example/apps.git', path: 'dashboard', commit: 'abc', treeSha: 'def' } };
      const bindings = [{ purpose: 'variable', name: 'PRIVATE_VALUE', phase: 'runtime',
        source: { kind: 'value', value: 'private-runtime-value' } }];
      const sources = [{ kind: 'direct', setup: { items: [{ kind: 'app', definition: {
        name: 'Private catalog app title', project: { kind: 'existing', projectSourceId: 'source' }, bindings,
        definition: { from: 'catalogApp', templateRef },
      } }] } }];
      const child = { sourceIndex: 0, itemIndex: 0, actionId: 'deployments.templates.instantiate', input: {
        mode: 'apply', serverId: root.homeId, machineId: root.machineId, projectSourceId: 'source', templateRef,
        environment: { kind: 'create', name: 'Private catalog app title', requestKey: 'create-environment',
          protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: root.machineId },
        target: { kind: 'new', installationId: 'installation' }, destination: { kind: 'stored' }, bindings,
        deploy: { requestKey: 'reviewed-deploy' },
      } };
      const input = actionId === 'machines.setup.apply'
        ? MachineSetupApplyInputV1Schema.parse({ ...root, targets: [{ ...root, sources, desiredRevision: 0, recipePlans: [], appChildren: [child] }] })
        : MachineSetupCombinedPlanInputV1Schema.parse({ ...root, targets: [{ ...root, mode: 'effects', sources, appChildren: [child] }] });
      const setupBinding = { ...binding, actionId };
      const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: setupBinding, input, material, randomBytes });
      const admission = { operation: 'setup', deployments: [],
        ...(actionId === 'machines.setup.apply' ? {
          machineTargets: [root.machineId],
          catalogApps: [{
            operation: 'template', mode: 'apply', machineId: root.machineId, source: { id: 'source' },
            environment: {
              kind: 'create', requestKey: 'create-environment', protection: 'nonProduction', purpose: 'standard',
              deployerMode: 'managers', controllerMachineId: root.machineId,
            },
            target: { kind: 'new', installationId: 'installation' }, deploy: { requestKey: 'reviewed-deploy' },
          }],
        } : {}),
        catalogSources: [{ machineId: root.machineId, source: { id: 'source' } }] };
      expect(request.deploymentPreparationAdmission).toEqual(admission);
      for (const privateValue of ['Private catalog app title', 'private-runtime-value', 'PRIVATE_VALUE', templateRef.ref.repo]) {
        expect(JSON.stringify(request)).not.toContain(privateValue);
      }
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: setupBinding, material })).toEqual({ input });
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: { ...request, deploymentPreparationAdmission: { ...admission,
        catalogSources: [{ machineId: root.machineId, source: { id: 'another-source' } }] } },
        binding: setupBinding, material })).toBeNull();
      const { deploymentPreparationAdmission: _admission, ...missing } = request;
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: missing, binding: setupBinding, material })).toBeNull();
      if (actionId === 'machines.setup.plan') {
        const scalarInput = { ...root, mode: 'effects', sources, appChildren: [child] };
        const scalar = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: setupBinding, input: scalarInput, material, randomBytes });
        expect(scalar.deploymentPreparationAdmission).toEqual(admission);
        expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: scalar, binding: setupBinding, material })).toEqual({ input: scalarInput });
        for (const privateValue of ['Private catalog app title', 'private-runtime-value', 'PRIVATE_VALUE', templateRef.ref.repo]) {
          expect(JSON.stringify(scalar)).not.toContain(privateValue);
        }
      }
    });

  it.each(['deployment_service', 'managed_deployment'] as const)('binds encrypted semantic input to the exact %s credential scope', kind => {
    const action = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
    if (!action) throw new Error('The canonical database Action has a qualified identity');
    const environment = { serverId: binding.serverIdentityId, projectSourceId: 'source', environmentId: 'environment' };
    const target = kind === 'deployment_service'
      ? { kind, environment, deploymentId: 'receipt', targetLinkId: 'runtime', serviceId: 'postgres', database: 'app' }
      : { kind, environment, targetLinkId: 'data', contribution: { pluginId: 'happier.deploy.neon', contributionId: 'neon' },
          platformProjectId: 'project', branchId: 'branch', database: 'app' };
    const input = { action, input: { operation: 'statement.run', mode: 'read', target,
      statement: { sql: 'SELECT $1', parameters: [{ type: 'text', value: 'private-sql-value' }] } } };
    const readBinding = { ...binding, actionId: 'action.invoke' };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: readBinding, input, material, randomBytes });
    expect(request.deploymentReadAdmission).toEqual({ actionId: 'action.invoke', action,
      environmentId: environment.environmentId, targetLinkId: target.targetLinkId, databaseTarget: target, access: 'read' });
    expect(JSON.stringify(request)).not.toContain('private-sql-value');
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope: request, binding: readBinding, material })).toEqual({ input });
    for (const databaseTarget of [{ ...target, database: 'neighbor' }, { ...target, targetLinkId: 'neighbor' }]) {
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        envelope: { ...request, deploymentReadAdmission: { actionId: 'action.invoke', action,
          environmentId: environment.environmentId, targetLinkId: target.targetLinkId, databaseTarget } },
        binding: readBinding, material })).toBeNull();
    }
  });

  it('authenticates the non-content contributedAction identity on ordinary V2 action.invoke requests', () => {
    const contributedAction = { pluginId: 'com.acme.runner', localId: 'deploy-step' };
    const input = { action: contributedAction, input: { secretToken: 'requester-private-token' } };
    const invokeBinding = { ...binding, actionId: 'action.invoke' };
    const request = sealExternalActionRequestV2({
      writePolicy: predecessorPolicy,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: invokeBinding, input, material, randomBytes,
    });
    expect(request.contributedAction).toEqual(contributedAction);
    expect(JSON.stringify(request)).not.toContain('requester-private-token');
    expect(openExternalActionRequestV2({
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope: request, binding: invokeBinding, material,
    })).toEqual({ input });

    const phases: string[] = [];
    expect(openExternalActionRequestV2({
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope: { ...request, contributedAction: { pluginId: 'com.acme.runner', localId: 'other-step' } },
      binding: invokeBinding, material,
      onFailure: failure => { phases.push(failure.phase); },
    })).toBeNull();
    const { contributedAction: _stripped, ...withoutContributed } = request;
    expect(openExternalActionRequestV2({
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope: withoutContributed, binding: invokeBinding, material,
      onFailure: failure => { phases.push(failure.phase); },
    })).toBeNull();
    expect(phases).toEqual(['contributed_action_admission', 'contributed_action_admission']);

    const ordinary = sealExternalActionRequestV2({
      writePolicy: predecessorPolicy,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding, input: { sessionId: 'session-1', text: 'hello' }, material, randomBytes,
    });
    expect(ordinary).not.toHaveProperty('contributedAction');
    expect(openExternalActionRequestV2({
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope: { ...ordinary, contributedAction }, binding, material,
    })).toBeNull();
  });

  it.each(['deployments.health.read', 'deployments.drift.read', 'deployments.logs.read'] as const)(
    'binds non-content deployment read admission to the encrypted %s input', actionId => {
      const references = { serverId: binding.serverIdentityId, environmentId: 'environment', deploymentId: 'receipt',
        targetLinkId: 'runtime', machineId: binding.target.machineId, installationId: 'installation' };
      const operation = actionId === 'deployments.drift.read' ? { expectedRevision: 1 }
        : actionId === 'deployments.logs.read' ? { kind: 'runtime' } : {};
      const input = { ...references, ...operation, service: { kind: 'deployment', machineId: binding.target.machineId,
        environmentId: 'environment', environmentInstanceId: 'instance', composeService: 'private-service-name',
        serviceId: 'instance/private-service-name' } };
      const readBinding = { ...binding, actionId };
      const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: readBinding, input, material, randomBytes });
      const { serverId: _serverId, ...routing } = references;
      const admission = { actionId, ...routing, ...operation };
      expect(request).toMatchObject({ deploymentReadAdmission: admission });
      expect(JSON.stringify(request)).not.toContain('private-service-name');
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: readBinding, material })).toEqual({ input });
      for (const replacement of [
        { ...admission, environmentId: 'another' }, { ...admission, deploymentId: 'another' },
        { ...admission, targetLinkId: 'another' }, { ...admission, machineId: 'another' },
        { ...admission, installationId: 'another' }, { ...admission, serverId: 'another' },
        { ...admission, serviceName: 'leaked' },
      ]) expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: { ...request, deploymentReadAdmission: replacement },
        binding: readBinding, material })).toBeNull();
      const { deploymentReadAdmission: _admission, ...missing } = request;
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: missing, binding: readBinding, material })).toBeNull();
    });
  it('binds Environment issue status to the collector without authorizing assignment or tracker edits', () => {
    const action = parseQualifiedPluginActionId(TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1);
    const address = { serverId: binding.serverIdentityId, environmentId: 'environment', issueId: 'observed-issue' };
    const actionBinding = { ...binding, actionId: 'action.invoke' };
    const seal = (input: unknown) => sealExternalActionRequestV2({ writePolicy: predecessorPolicy,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: actionBinding, input, material, randomBytes });
    const input = { action, input: { ...address, action: 'resolve' } };
    const request = seal(input);
    expect(request.deploymentReadAdmission).toEqual({ actionId: actionBinding.actionId, action,
      telemetryCollector: { serverId: address.serverId, environmentIds: [address.environmentId] } });
    const open = (envelope: typeof request) => openExternalActionRequestV2({
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding: actionBinding, material,
    });
    expect(open(request)).toEqual({ input });
    for (const edit of [{ action: 'assign', assigneeIds: [] }, { action: 'link_tracker', trackerLink: null }]) {
      const metadata = seal({ action, input: { ...address, ...edit } });
      expect(metadata.deploymentReadAdmission).toBeUndefined();
      expect(open({ ...metadata, deploymentReadAdmission: request.deploymentReadAdmission })).toBeNull();
    }
  });
  it('binds Project readiness scope to encrypted input without widening Project or Environment reads', () => {
    const input = { serverId: binding.serverIdentityId, machineId: binding.target.machineId,
      projectId: 'selected-project', environments: [{ environmentId: 'environment', expectedRevision: 3 }] };
    const readBinding = { ...binding, actionId: 'projects.readiness.read' };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: readBinding, input, material, randomBytes });
    expect(request.deploymentReadAdmission).toEqual({ actionId: readBinding.actionId, machineId: input.machineId,
      projectId: input.projectId, environments: input.environments });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      envelope: request, binding: readBinding, material })).toEqual({ input });
    for (const replacement of [undefined, { ...request.deploymentReadAdmission, projectId: 'another-project' },
      { ...request.deploymentReadAdmission, machineId: 'another-controller' },
      { ...request.deploymentReadAdmission, environments: [] },
      { ...request.deploymentReadAdmission, environments: [{ environmentId: 'another-environment', expectedRevision: 3 }] },
      { ...request.deploymentReadAdmission, environments: [{ environmentId: 'environment', expectedRevision: 4 }] }]) {
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        envelope: { ...request, deploymentReadAdmission: replacement }, binding: readBinding, material })).toBeNull();
    }
  });
  it('binds current edge routing to encrypted input without accepting caller-supplied proof', () => {
    const input = { serverId: binding.serverIdentityId, environmentId: 'environment', targetLinkId: 'runtime',
      machineId: binding.target.machineId };
    const readBinding = { ...binding, actionId: 'deployments.health.current' };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: readBinding, input, material, randomBytes });
    expect(request.deploymentReadAdmission).toEqual({ actionId: readBinding.actionId,
      environmentId: input.environmentId, targetLinkId: input.targetLinkId, machineId: input.machineId });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: readBinding, material })).toEqual({ input });
    for (const replacement of [undefined, { ...request.deploymentReadAdmission, environmentId: 'another' },
      { ...request.deploymentReadAdmission, targetLinkId: 'another' },
      { ...request.deploymentReadAdmission, machineId: 'another' },
      { ...request.deploymentReadAdmission, observation: { status: 'up' } }]) {
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: { ...request, deploymentReadAdmission: replacement },
        binding: readBinding, material })).toBeNull();
    }
  });
  it('preserves pre-effect refusal evidence through the encrypted public envelope', () => {
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, input: {}, material, randomBytes });
    const execution = { ok: false as const, effectAttempted: false,
      errorCode: 'target_unavailable', error: 'target_unavailable' };
    const prepared = prepareExternalActionResponseV2({ binding, request, execution, material,
      executedMachineId: binding.target.machineId, randomBytes });
    expect(openExternalActionResponseV2({ envelope: prepared.response, binding, request, material }))
      .toEqual({ ...execution, requestId: binding.requestId });
  });

  it('binds approval decision admission to the encrypted input without exposing private operands', () => {
    const approvalBinding = { ...binding, actionId: 'approval.request.decide' };
    const input = { artifactId: 'private-draft-artifact', decision: 'approve', originServerId: 'device-home',
      narrowedInput: { privateText: 'Never expose this narrowed operand' } };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: approvalBinding, input, material, randomBytes });
    expect(request).toMatchObject({ approvalDecisionAdmission: { artifactId: input.artifactId, decision: input.decision } });
    expect(JSON.stringify(request)).not.toContain(input.narrowedInput.privateText);
    expect(JSON.stringify(request)).not.toContain(input.originServerId);
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: approvalBinding, material })).toEqual({ input });
    for (const admission of [
      { artifactId: 'another-artifact', decision: 'approve' },
      { artifactId: input.artifactId, decision: 'reject' },
      { artifactId: input.artifactId, decision: 'approve', privateText: 'forged' },
    ]) expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: { ...request, approvalDecisionAdmission: admission },
      binding: approvalBinding, material })).toBeNull();
    // Existing clients can still decide and perform unrelated Actions. Only
    // the new signed settlement purpose requires the new admission at Home.
    const { approvalDecisionAdmission: _admission, ...legacy } = request;
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: legacy, binding: approvalBinding, material })).toEqual({ input });
    const unrelated = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, input: {}, material, randomBytes });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: { ...unrelated,
      approvalDecisionAdmission: { artifactId: input.artifactId, decision: input.decision } }, binding, material })).toBeNull();
  });
  it('reports only the failed opening phase while preserving opaque public refusal', () => {
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, material, randomBytes, input: { privateInput: 'private-content' } });
    const failures: unknown[] = [];
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding,
      material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(3) },
      onFailure: failure => { failures.push(failure); },
    })).toBeNull();
    expect(failures).toEqual([{ phase: 'ciphertext_open' }]);
    failures.length = 0;
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: { ...binding, accountId: 'different' }, material,
      onFailure: failure => { failures.push(failure); },
    })).toBeNull();
    expect(failures).toEqual([{ phase: 'plaintext_binding' }]);
    expect(JSON.stringify(failures)).not.toContain('private-content');
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding, material })).toEqual({ input: { privateInput: 'private-content' } });
  });
  it('retains narrowing mounted provenance beside E2EE content through the root codec', () => {
    const pluginInvocation = { kind: 'mountedPluginSurface' as const, mountedBinding: {
      pluginId: 'happier.inspector', contributionLocalId: 'inspector-app', occurrenceId: 'occurrence',
      sourceCustody: { kind: 'development' as const, registeredRootId: 'inspector-root' },
      materializationRef: { machineId: binding.target.machineId, pluginId: 'happier.inspector', materializationId: 'installed' },
    } };
    const input = { privateInput: 'account content' };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, material, randomBytes, input, pluginInvocation });
    expect(request.pluginInvocation).toEqual(pluginInvocation);
    expect(JSON.stringify(request)).not.toContain(input.privateInput);
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding, material })).toEqual({ input });
  });
  it('binds a mounted selection commitment without widening the public V2 envelope', () => {
    const selectedActionInputDigest = 'a'.repeat(43);
    const input = { query: 'read' };
    const params = { projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, material,
      writePolicy: predecessorPolicy, randomBytes, input, selectedActionInputDigest };
    const request = sealExternalActionRequestV2(params);
    expect(ExternalActionRequestEnvelopeV2Schema.safeParse({ ...request, selectedActionInputDigest }).success).toBe(false);
    expect(JSON.stringify(request)).not.toContain(selectedActionInputDigest);
    expect(openExternalActionRequestV2({ ...params, envelope: request })).toEqual({ input, selectedActionInputDigest });
    expect(ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: binding.requestId, target: binding.target,
      input, selectedActionInputDigest }).selectedActionInputDigest).toBe(selectedActionInputDigest);
  });
  it('binds fresh reset preparatory facts to the encrypted input without exposing initial content', () => {
    const reset = { source: { bindingKind: 'account' as const, ref: { service: { pluginId: 'example.usage', localId: 'quota' }, accountId: 'connected' } },
      recordId: 'paug_v1_abcdefgh', meterId: 'weekly', witness: { id: 'accepted', observedAtMs: 100 } };
    const resetBinding = { ...binding, actionId: 'session.pending.resetStart.set', target: { kind: 'session' as const, sessionId: 'session' } };
    const input = { sessionId: 'session', localId: 'prepared', reset,
      initialInput: { content: { t: 'encrypted' as const, c: 'private-session-ciphertext' } } };
    expect(doesExternalActionConsumeRequesterAccountContentV1({ ...resetBinding, input })).toBe(true);
    const cancelInput = { sessionId: input.sessionId, localId: input.localId };
    expect(doesExternalActionConsumeRequesterAccountContentV1({ ...resetBinding, actionId: 'session.pending.resetStart.cancel', input: cancelInput })).toBe(false);
    expect(doesExternalActionConsumeRequesterAccountContentV1({ ...resetBinding, input: cancelInput })).toBe(false);
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: resetBinding, input, material, randomBytes });
    expect(request).toMatchObject({ pendingResetStartAdmission: projectExternalActionPendingResetStartAdmissionV1(input) });
    expect(JSON.stringify(request)).not.toContain('weekly');
    expect(JSON.stringify(request)).not.toContain('private-session-ciphertext');
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: resetBinding, material })).toEqual({ input });
    // Strict JSON preserves lone UTF-16 surrogates; digest encoding must not
    // collapse distinct accepted identities into TextEncoder's replacement character.
    const surrogateInput = { ...input, reset: { ...reset, meterId: '\ud800' } };
    const surrogateRequest = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: resetBinding, input: surrogateInput, material, randomBytes });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: { ...surrogateRequest,
      pendingResetStartAdmission: projectExternalActionPendingResetStartAdmissionV1({ ...surrogateInput,
        reset: { ...reset, meterId: '\ufffd' } }) }, binding: resetBinding, material })).toBeNull();
    for (const substituted of [
      { sessionId: 'another', localId: input.localId, reset },
      { sessionId: input.sessionId, localId: 'another', reset },
      { sessionId: input.sessionId, localId: input.localId, reset: { ...reset, meterId: 'another' } },
      { sessionId: input.sessionId, localId: input.localId, reset: { ...reset, witness: { ...reset.witness, id: 'another' } } },
      { ...input, reset: { ...reset, source: { ...reset.source, ref: { ...reset.source.ref, accountId: 'another' } } } },
      { ...input, reset: { ...reset, recordId: 'paug_v1_anotherrecord' } },
      { ...input, reset: { ...reset, witness: { ...reset.witness, observedAtMs: 101 } } },
    ]) expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: { ...request,
      pendingResetStartAdmission: projectExternalActionPendingResetStartAdmissionV1(substituted) }, binding: resetBinding, material })).toBeNull();
    const { pendingResetStartAdmission: _admission, ...missing } = request;
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: missing, binding: resetBinding, material })).toBeNull();
  });
  it('retains terminal authentication kind across encrypted finite requests and responses without an Account upgrade', () => {
    const { credentialId: _credentialId, ...routing } = binding;
    const terminal = { ...routing, actionId: 'projects.script.run', authentication: { kind: 'terminal' as const, tokenEpoch: 7 } };
    const account = { ...terminal, authentication: { kind: 'account' as const, tokenEpoch: 7 } };
    const input = { privateCommand: 'caller-owned finite work' };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: terminal, input, material, randomBytes });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: terminal, material })).toEqual({ input });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: account, material })).toBeNull();
    const response = prepareExternalActionResponseV2({ binding: terminal, request,
      executedMachineId: binding.target.machineId, execution: { ok: true, result: { finite: true } }, material, randomBytes });
    expect(openExternalActionResponseV2({ envelope: response.response, binding: terminal, request, material }))
      .toEqual({ ok: true, result: { finite: true } });
    expect(openExternalActionResponseV2({ envelope: response.response, binding: account, request, material })).toBeNull();
  });
  it('binds ordinary Account ciphertext to the exact authentication epoch without a PAT alias', () => {
    const { credentialId: _credentialId, ...routing } = binding;
    const accountBinding = { ...routing, authentication: { kind: 'account' as const, tokenEpoch: 7 } };
    const input = { privateStartupInstructions: 'Do not expose this to the Home' };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: accountBinding, input, material, randomBytes });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: accountBinding, material })).toEqual({ input });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: { ...accountBinding,
      authentication: { kind: 'account', tokenEpoch: 8 } }, material })).toBeNull();
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding, material })).toBeNull();
    const response = prepareExternalActionResponseV2({ binding: accountBinding, request,
      executedMachineId: binding.target.machineId, execution: { ok: true, result: { managedId: 'waiting' } }, material, randomBytes });
    expect(openExternalActionResponseV2({ envelope: response.response, binding: accountBinding, request, material }))
      .toEqual({ ok: true, result: { managedId: 'waiting' } });
  });
  it('preserves the complete decoded V1 request budget for domain input', () => {
      const target = binding.target;
      const input = { blob: '' };
      const baseEnvelope = { v: 1 as const, requestId: binding.requestId, target, input };
      const baseBytes = new TextEncoder().encode(JSON.stringify(baseEnvelope)).byteLength;
      const padding = 'x'.repeat(EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES - baseBytes);
      const completeInput = { blob: padding };
      const completeTarget = target;
      const completeEnvelope = {
        v: 1 as const,
        requestId: binding.requestId,
        target: completeTarget,
        input: completeInput,
      };

      expect(new TextEncoder().encode(JSON.stringify(completeEnvelope)).byteLength)
        .toBe(EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES);
      expect(isExternalActionRequestWithinLimit(completeEnvelope)).toBe(true);

      const completeBinding = { ...binding, target: completeTarget };
      const sealed = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        binding: completeBinding,
        input: completeInput,
        material,
        randomBytes,
      });
      const opened = openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        envelope: sealed,
        binding: completeBinding,
        material,
      });

      expect(opened).not.toBeNull();
      expect((opened?.input as { blob: string }).blob).toHaveLength(padding.length);
  }, 120_000);

  it('preserves the decoded reset input budget with compact exact facts for Home admission', () => {
    const target = { kind: 'session' as const, sessionId: 'session' };
    const reset = { source: { bindingKind: 'account' as const, ref: { service: { pluginId: 'example.usage', localId: 'quota' }, accountId: 'connected' } },
      recordId: 'paug_v1_abcdefgh', meterId: '', witness: { id: 'accepted', observedAtMs: 100 } };
    const input = { sessionId: 'session', localId: 'prepared', reset };
    const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, requestId: binding.requestId, target, input })).byteLength;
    input.reset.meterId = 'x'.repeat(EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES - bytes);
    const resetBinding = { ...binding, actionId: 'session.pending.resetStart.set', target };
    const sealed = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: resetBinding, input, material, randomBytes });
    expect(isExternalActionRequestWithinLimit(sealed)).toBe(true);
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: sealed, binding: resetBinding, material })).toEqual({ input });
  }, 120_000);

  it('rejects before transmission when duplicated visible routing metadata exceeds the V2 body ceiling', () => {
    const target = {
      kind: 'machine' as const,
      machineId: 'machine-1',
      project: { machineId: 'machine-1', directory: '', workspaceRefId: 'workspace-1' },
    };
    const baseEnvelope = { v: 1 as const, requestId: binding.requestId, target, input: {} };
    const baseBytes = new TextEncoder().encode(JSON.stringify(baseEnvelope)).byteLength;
    const completeTarget = {
      ...target,
      project: {
        ...target.project,
        directory: 'x'.repeat(EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES - baseBytes),
      },
    };

    expect(isExternalActionRequestWithinLimit({
      ...baseEnvelope,
      target: completeTarget,
    })).toBe(true);
    expect(() => sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: { ...binding, target: completeTarget },
      input: {},
      material,
      randomBytes,
    })).toThrowError('External Action request exceeds its protected wire limit');
  }, 120_000);

  it('preserves the complete decoded V1 response budget', () => {
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, input: {}, material, randomBytes });
    const fixedResponseBytes = measureExternalActionResponseEnvelopeUtf8BytesV1({
      v: 1,
      actionId: binding.actionId,
      requestId: binding.requestId,
      execution: { ok: true, result: '' },
    });
    const result = 'y'.repeat(
      EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES - fixedResponseBytes,
    );
    const response = prepareExternalActionResponseV2({
      binding,
      request,
      executedMachineId: binding.target.machineId,
      execution: { ok: true, result },
      material,
      randomBytes,
    });
    const openedResponse = openExternalActionResponseV2({
      envelope: response.response,
      binding,
      request,
      material,
    });

    expect(response.byteLength).toBeLessThanOrEqual(
      EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES_V2,
    );
    expect(openedResponse?.ok).toBe(true);
    if (openedResponse?.ok) {
      expect(openedResponse.result).toHaveLength(result.length);
    }
  }, 30_000);

  it('rejects an authenticated response that exceeds the existing decoded response budget', () => {
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, input: {}, material, randomBytes });
    const fixed = measureExternalActionResponseEnvelopeUtf8BytesV1({ v: 1, actionId: binding.actionId,
      requestId: binding.requestId, execution: { ok: true, result: '' } });
    const c = sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'external_action_transport', material, randomBytes,
      payload: { ...binding, v: 2, direction: 'response', executedMachineId: 'machine-1',
        requestPayloadDigest: computeCanonicalDomainSeparatedDigest('happier:external_action_request:v2', [request.payload.c]),
        execution: { ok: true, result: 'x'.repeat(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES - fixed + 1) } } });
    expect(openExternalActionResponseV2({ envelope: { v: 2, actionId: binding.actionId, requestId: binding.requestId,
      payload: { t: 'encrypted', c } }, binding, request, material })).toBeNull();
  }, 30_000);

  it('protects complete input and result and binds a response to exact ciphertext', () => {
    const input = { sessionId: 'session-1', message: 'private request sentinel' };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, input, material, randomBytes });
    expect(JSON.stringify(request)).not.toContain(input.message);
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding, material })).toEqual({ input });
    const execution = { ok: false as const, errorCode: 'conflict', error: 'private error sentinel',
      details: { document: 'private conflict sentinel' } };
    const response = prepareExternalActionResponseV2({ binding, request, executedMachineId: 'machine-1',
      execution, material, randomBytes });
    expect(response.body).not.toContain('sentinel');
    expect(openExternalActionResponseV2({ envelope: response.response, binding, request, material })).toEqual({ ...execution, requestId: binding.requestId });
    const changed = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, input: { ...input, message: 'other' }, material, randomBytes });
    expect(openExternalActionResponseV2({ envelope: response.response, binding, request: changed, material })).toBeNull();
    const resealed = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, input, material,
      randomBytes: (length) => new Uint8Array(length).fill(3) });
    expect(openExternalActionResponseV2({ envelope: response.response, binding, request: resealed, material })).toBeNull();
  });

  it.each(['serverIdentityId', 'accountId', 'credentialId', 'actionId', 'requestId'] as const)(
    'rejects a different authenticated %s', (field) => {
      const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, input: {}, material, randomBytes });
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: { ...binding, [field]: 'different' }, material })).toBeNull();
    },
  );

  it('rejects target swapping, wrong key, unknown fields and response direction as input', () => {
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, input: {}, material, randomBytes });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: { ...request, target: { kind: 'session', sessionId: 'other' } }, binding, material })).toBeNull();
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding, material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(1) } })).toBeNull();
    for (const extra of [{ direction: 'response' }, { authority: 'present_user' }]) {
      const c = sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'external_action_transport', material, randomBytes,
        payload: { v: 2, direction: 'request', ...binding, input: {}, ...extra } });
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: { ...request, payload: { t: 'encrypted', c } }, binding, material })).toBeNull();
    }
  });

  it('binds every Machine target field inside the encrypted request', () => {
    const projectBinding = { ...binding, target: { ...binding.target, project: { machineId: 'machine-1', directory: '/repo/a', workspaceRefId: 'workspace-1' } } };
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: projectBinding, input: {}, material, randomBytes });
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: projectBinding, material })).toEqual({ input: {} });
    for (const target of [
      { kind: 'machine' as const, machineId: 'machine-2', project: { ...projectBinding.target.project, machineId: 'machine-2' } },
      { ...projectBinding.target, project: { ...projectBinding.target.project, directory: '/repo/b' } },
      { ...projectBinding.target, project: { ...projectBinding.target.project, workspaceRefId: 'workspace-2' } },
      { kind: 'machine' as const, machineId: 'machine-1' },
      { kind: 'session' as const, sessionId: 'session-1' },
    ]) {
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding: { ...projectBinding, target }, material })).toBeNull();
    }
  });

  it('retains nested stored ciphertext and protects approval results', () => {
    const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, input: {}, material, randomBytes });
    for (const result of [
      { content: { t: 'encrypted', c: 'stored ciphertext stays byte exact' } },
      { kind: 'approval_request_created', artifactId: 'private-artifact', actionId: binding.actionId },
    ]) {
      const prepared = prepareExternalActionResponseV2({ binding, request, executedMachineId: 'machine-1',
        execution: { ok: true, result }, material, randomBytes });
      expect(openExternalActionResponseV2({ envelope: prepared.response, binding, request, material }))
        .toEqual({ ok: true, result });
    }
    expect(computeCanonicalDomainSeparatedDigest('happier:external_action_request:v2', [request.payload.c])).toHaveLength(43);
  });
});


it('retains a V2 outer-only failure ID only after authenticated request matching', () => {
  const request = sealExternalActionRequestV2({ writePolicy: predecessorPolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
    binding, input: { sessionId: 'session-1', message: 'hello' }, material, randomBytes });
  const execution = { ok: false as const, errorCode: 'target_not_local', error: 'target_not_local' };
  const prepared = prepareExternalActionResponseV2({ binding, request, executedMachineId: 'machine-1', execution, material, randomBytes });
  expect(openExternalActionResponseV2({ envelope: prepared.response, binding, request, material }))
    .toEqual({ ...execution, requestId: binding.requestId });
  expect(openExternalActionResponseV2({ envelope: { ...prepared.response, requestId: 'other-request' }, binding, request, material })).toBeNull();
});
