import { roleInstructionsFromTextV1 } from '../prompts/roles/roleInstructionsV1.js';
import { BUILT_IN_ROLES_V1 } from '../prompts/roles/builtInRolesV1.js';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';

import { RPC_ERROR_CODES } from '../rpc/index.js';
import { RpcError } from '../rpc/errors.js';
import { deriveSessionCreationTagV1 } from '../sessions/creation/sessionCreationIdentityV1.js';
import { SessionDirectoryIntentKindV1Schema } from '../sessions/creation/sessionDirectoryIntentV1.js';
import { createActionExecutorWithEmptyAutomationPort as createActionExecutor } from './executor/actionAutomationAdmission.testkit.js';
import type { ActionExecutorDeps } from './executor/types.js';
import type { ResolvedRolesSnapshotV1 } from '../prompts/roles/rolesV1.js';
import { API_TOKEN_FULL_GRANT_V1 } from '../auth/apiTokenGrant.js';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '../account/settings/sessionAgentSpawnPolicyV1.js';
import { buildBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import { buildQualifiedPluginContributionKey } from '../plugins/contributionIdentity.js';
import { ActionDefinitionV1Schema } from './actionDefinitionV1.js';
import { compileActionInputJsonSchema } from './actionInputJsonSchemaValidation.js';
import { ActionsSettingsV1Schema, normalizeActionsSettingsV1 } from './actionSettings.js';
import { allowsApiTokenContentDelegation } from '../auth/accountApiTokenCredentialV1.js';
import { doesExternalActionConsumeRequesterAccountContentV1, PUBLIC_ACTION_INPUT_SCHEMAS, readExternalActionRequesterAccountContentDemandV1 } from './actionSpecs.js';
import { admitSessionSpawnNewActionInputV2, SessionSpawnNewActionInputV2Schema, SessionSpawnNewMachineActionInputV2Schema } from '../sessions/creation/sessionSpawnNewInputV2.js';
import { ApprovalRequestV2Schema, type ApprovalRequest, type ApprovalRequestV2 } from '../approvals/approvalRequestV1.js';
import { ApprovalRequestPublicReadSchema } from '../approvals/approvalRequestPublicRead.js';
import { projectApprovalRequestForPublicRead } from './actionApprovalPresentation.js';
import { decideApprovalRequestTransition } from '../approvals/approvalRequestTransition.js';
import { createBlockingApprovalCoordinator } from './blockingApprovalCoordinator.js';
import { invokeHostReviewedChildV1, readHostAdmittedReviewedChildV1, readHostAdmittedReviewedRootV1,
  readHostReviewedChildRootV1 } from './executor/deploymentRoleChild.js';
import { projectNativeJsonValueForTransport } from '../json/strictJsonValue.js';
import { buildManagedSessionDefaultsContext, resolveSessionBirthSettingsV1 } from '../teams/managedDefaults.js';
import { buildAskMeApprovalProfileIdV1 } from './approvalProfileIdV1.js';
import { bindApprovalProfileV1 } from './approvalProfileArtifactV1.js';
import { ProfileRecordV1Schema } from '../profiles/profileRecordV1.js';
import { createProfileOperations } from '../profiles/profileOperations.js';
import { createProfileActionExecuteV1 } from '../profiles/profileActionsV1.js';
import { SESSION_PRESET_BODY_VERSION } from '../profiles/v2/schema.js';
import { openPersonSessionStartV1 } from './executor/agentStartAdmission.js';
import { SessionSetupBodyV1Schema } from '../sessions/creation/sessionSetupBodyV1.js';
import { buildCrewArtifactHeaderV1, type CrewArtifactV1 } from '../sessions/crews/crewArtifactV1.js';
import { resolveApprovalExecutor } from '../approvals/resolveApprovalExecutor.js';
import { sessionProjectFilesOpenChildrenV1 } from '../sessions/creation/sessionProjectFilesOpenV1.js';
import { projectRequesterSessionCredentialDisclosure } from '../sessions/creation/sessionRequesterBootstrapV1.js';
import { projectSessionSpawnStartV1 } from '../sessions/creation/projectSessionSpawnStartV1.js';

const canonicalInput = {
  creationKey: 'plugin-operation-7',
  executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
  directory: { kind: 'path', path: '/workspace/project' },
  organizationPlacement: { sectionId: null, tagIds: [] },
  agentTarget: {
    kind: 'agent',
    identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
  },
} as const;

const apiSpawnInput = {
  creationKey: 'api-operation-7',
  directory: { kind: 'path', path: '/workspace/project' },
  organizationPlacement: { sectionId: null, tagIds: [] },
  agentTarget: {
    kind: 'agent',
    identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
  },
} as const;

const canonicalBirthInput = admitSessionSpawnNewActionInputV2(SessionSpawnNewActionInputV2Schema.parse(canonicalInput));

const agentStartContext = {
  caller: { kind: 'session', sessionId: 'parent-session', starterDepth: 0, turnDepth: 0 },
  baseline: { machineId: 'parent-machine', directory: canonicalInput.directory.path, configuration: { agentTarget: canonicalInput.agentTarget } },
  roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'yolo',
} as const;

/** The host's Agent catalog, needed to turn a Role's Agent into a start target. */
const readSessionStartAgentRouting: NonNullable<ActionExecutorDeps['readSessionStartAgentRouting']> = key =>
  key === 'agent:codex' || key === buildBackendTargetKeyV2(canonicalInput.agentTarget)
    ? { target: canonicalInput.agentTarget, key: buildBackendTargetKeyV2(canonicalInput.agentTarget) } : undefined;

function createExternalSpawnApprovalContext(requestId: string) {
  const target = { kind: 'machine' as const, machineId: 'machine-host' };
  const credentialId = '11111111-1111-4111-8111-111111111111';
  return {
    surface: 'api' as const,
    authority: 'account_automation' as const,
    actionCaller: { kind: 'host' as const },
    serverId: 'server-host',
    actionRequestId: requestId,
    externalActionCredential: { accountId: 'account-1', principalId: 'account-1', credentialId, grant: API_TOKEN_FULL_GRANT_V1 },
    externalActionTarget: target,
    externalActionExecutionAuthorization: {
      v: 1 as const,
      token: 'opaque-authorization',
      binding: {
        serverIdentityId: 'stable-home-1',
        accountId: 'account-1',
        principalId: 'account-1',
        credentialId,
        grant: API_TOKEN_FULL_GRANT_V1,
        machineId: target.machineId,
        custodianAccountId: 'account-1',
        installationId: 'installation-1',
        actionId: 'session.spawn_new' as const,
        requestId,
        requestEnvelopeDigest: 'a'.repeat(43),
        target,
      },
    },
    signExternalActionApprovalInput: () => 'a'.repeat(4_412),
  };
}

describe('session.spawn_new canonical execution', () => {
  it.each(['different local id', 'same local id', 'changed folder', 'changed Machine', 'other Home'] as const)(
    'replays the App-owned Agent start with reviewed Project files (%s)',
    async scenario => {
      const accountId = 'requester';
      const agentHome = canonicalInput.executionTarget.serverId;
      const appHome = scenario === 'same local id' ? agentHome : 'app-home';
      const serverIdentityId = 'stable-home';
      const filesSource = {
        target: { serverId: agentHome, machineId: 'source-machine' },
        directory: '/workspace/source',
      };
      const spawn = { ...canonicalInput, sessionPlacement: {
        kind: 'machine' as const, target: canonicalInput.executionTarget,
        projectFiles: { kind: 'copy_once' as const }, projectFilesSource: filesSource,
      } };
      const reviewedSource = {
        directory: scenario === 'changed folder' ? '/workspace/different' : filesSource.directory,
        target: {
          serverId: scenario === 'other Home' ? 'different-home' : agentHome,
          machineId: scenario === 'changed Machine' ? 'different-machine' : filesSource.target.machineId,
        },
      };
      const changed = scenario === 'changed folder' || scenario === 'changed Machine' || scenario === 'other Home';
      const actionsSettings = normalizeActionsSettingsV1({ v: 1 });
      let stored: ApprovalRequestV2 | null = null;
      const agent = createActionExecutor({
        buildApprovalPreview: ({ defaultPreview }) => ({ ...defaultPreview,
          requesterCredentialDisclosure: projectRequesterSessionCredentialDisclosure({
            disposition: 'ordinary_requester', accountId, machineId: canonicalInput.executionTarget.machineId,
            custodian: { accountId: 'machine-owner', displayName: 'Machine owner' },
          }),
        }),
        // A host can supply a prior Project Files placement from the Session birth it is carrying.
        ...(changed ? { prepareSessionSpawnProjectFilesReview: async input => ({
          children: sessionProjectFilesOpenChildrenV1({ ...input, sessionPlacement: {
            ...spawn.sessionPlacement, projectFilesSource: reviewedSource,
          } }),
        }) } satisfies Partial<ActionExecutorDeps> : {}),
        approvalsCreate: async ({ request }) => {
          stored = ApprovalRequestV2Schema.parse(JSON.parse(JSON.stringify(request)));
          return { artifactId: 'project-files-review' };
        },
      });
      const agentContext = {
        surface: 'agent', authority: 'account_automation', serverId: agentHome, serverIdentityId, runtimeAccountId: accountId,
        machineId: canonicalInput.executionTarget.machineId, actionRequestId: 'project-files-start',
        defaultSessionId: agentStartContext.caller.sessionId, actionCaller: agentStartContext.caller,
        agentStartContext: { ...agentStartContext, baseline: { ...agentStartContext.baseline,
          machineId: canonicalInput.executionTarget.machineId } },
        callerPermissionMode: 'default',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
        sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        actionsSettings, requesterReviewRequired: true, externalActionTarget: { kind: 'machine', machineId: canonicalInput.executionTarget.machineId },
      } as const;
      const proposed = await agent.execute('session.spawn_new', spawn, agentContext);
      expect(proposed, JSON.stringify(proposed)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      if (!stored) throw new Error('Missing Agent proposal');
      const proposal = ApprovalRequestV2Schema.parse(stored);
      expect(resolveApprovalExecutor(proposal)).toMatchObject({ kind: 'app' });
      expect(proposal.preview).toMatchObject({ hostReviewedChildren: { children: [
        { action: 'projects.open', input: { ...reviewedSource.target, source: { kind: 'folder', path: reviewedSource.directory } } },
        { action: 'projects.open', scopeInput: canonicalInput.executionTarget },
      ] } });

      const sessionSpawnNew = vi.fn<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>(async () => ({
        type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
      }));
      const app = createActionExecutor({
        approvalsGet: async () => stored,
        approvalsUpdate: async ({ request, expectedStatus }) => {
          if (!stored) throw new Error('Missing Agent proposal');
          const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
          if (!transition.ok) return transition;
          stored = ApprovalRequestV2Schema.parse(request);
          return { ok: true };
        },
        // The App's verified Home profile and signed-in Account are host facts.
        isApprovalExecutionOriginCurrent: async ({ origin }) =>
          origin.serverIdentityId === serverIdentityId && origin.accountId === accountId,
        sessionSpawnNew,
        sessionSendMessage: async ({ localId }) => ({ status: 'accepted', localId }),
      });
      const decided = await app.execute('approval.request.decide', { artifactId: 'project-files-review', decision: 'approve' },
        { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
          serverId: appHome, serverIdentityId, runtimeAccountId: accountId, actionsSettings });
      if (changed) {
        expect(decided, JSON.stringify(decided)).toMatchObject({
          ok: true, result: { status: 'failed', execution: { ok: false, errorCode: 'approval_stale' } },
        });
        expect(sessionSpawnNew).not.toHaveBeenCalled();
      } else {
        expect(decided, JSON.stringify(decided)).toMatchObject({
          ok: true, result: { status: 'executed', execution: { ok: true } },
        });
        expect(sessionSpawnNew.mock.calls[0]?.[0]).toMatchObject({
          executionTarget: { ...canonicalInput.executionTarget, serverId: appHome },
          sessionPlacement: { projectFilesSource: { ...filesSource, target: { ...filesSource.target, serverId: appHome } } },
        });
      }
    },
  );

  it.each([true, false])("asks the person for an Agent's start on another person's computer only when it copies a folder there (copy=%s)", async copy => {
    const created: ApprovalRequestV2[] = [];
    const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>(async () => ({
      type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
    }));
    const executor = createActionExecutor({
      sessionSpawnNew,
      prepareSessionSpawnProjectFilesReview: async input => ({ children: sessionProjectFilesOpenChildrenV1(input) }),
      buildApprovalPreview: ({ defaultPreview }) => ({ ...defaultPreview,
        requesterCredentialDisclosure: projectRequesterSessionCredentialDisclosure({
          disposition: 'ordinary_requester', accountId: 'requester', machineId: canonicalInput.executionTarget.machineId,
          custodian: { accountId: 'machine-owner', displayName: 'Machine owner' },
        }),
      }),
      approvalsCreate: async ({ request }) => {
        created.push(ApprovalRequestV2Schema.parse(JSON.parse(JSON.stringify(request))));
        return { artifactId: 'copy-question' };
      },
    });
    const result = await executor.execute('session.spawn_new', { ...canonicalInput, ...(copy ? { sessionPlacement: {
      kind: 'machine', target: canonicalInput.executionTarget, projectFiles: { kind: 'copy_once' },
      projectFilesSource: { target: { serverId: 'server-1', machineId: 'parent-machine' }, directory: '/workspace/source' },
    } } : {}) }, {
      surface: 'agent', authority: 'account_automation', serverId: 'server-1', serverIdentityId: 'stable-home',
      runtimeAccountId: 'requester', actionRequestId: 'copy-start',
      // The daemon names its own computer in both; the start goes to another one.
      defaultSessionId: 'parent-session', defaultSessionMachineId: 'parent-machine', executionRunTargetMachineId: 'parent-machine',
      actionCaller: agentStartContext.caller, agentStartContext, callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId: canonicalInput.executionTarget.machineId },
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
      actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'session.spawn_new': ['agent'] } }),
    });
    if (!copy) {
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'pending' } });
      expect(created).toEqual([]);
      return;
    }
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
    expect(created).toEqual([expect.objectContaining({ executionOriginV1: expect.objectContaining({
      machineId: 'machine-1', requesterSessionMachineId: 'parent-machine', target: { kind: 'machine', machineId: 'machine-1' },
    }) })]);
    expect(resolveApprovalExecutor(created[0]!)).toMatchObject({ kind: 'app' });
  });

  it('carries the place admitted by the lead to Session birth', async () => {
    const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>(async () => ({
      type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
    }));
    const executor = createActionExecutor({ sessionSpawnNew });
    const result = await executor.execute('session.spawn_new', canonicalInput, {
      surface: 'agent', authority: 'account_automation', serverId: 'server-1', runtimeAccountId: 'account-1',
      defaultSessionId: 'parent-session', actionCaller: agentStartContext.caller,
      agentStartContext: { ...agentStartContext, baseline: { ...agentStartContext.baseline, machineId: 'machine-1' },
        workCapacityV1: { freePlaces: 1 } },
      callerPermissionMode: 'default',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
      actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'session.spawn_new': ['agent'] } }),
    });
    expect(result).toMatchObject({ ok: true, result: { type: 'pending' } });
    const birth = sessionSpawnNew.mock.calls[0]?.[0];
    expect(birth?.context?.agentStartWorkCapacityShareV1).toBe(1);
    expect(birth?.admittedInput).not.toHaveProperty('workCapacityShareV1');
  });

  it.each(['inherited', 'explicit', 'different Agent'] as const)('starts with the %s shared model choice and the original task', async choice => {
    const target = canonicalInput.agentTarget;
    const shared = {
      v: 2, updatedAt: 0,
      ref: { source: 'team_resource', teamId: 'team-1', resourceId: 'shared-model',
        expectedResourceRevision: 7, deliveryMode: 'brokered', agentTargetKey: buildBackendTargetKeyV2(target), modelId: 'shared' },
    } as const;
    const explicit = { ...shared, ref: { ...shared.ref, resourceId: 'explicit-model', modelId: 'explicit' } };
    const childTarget = choice === 'different Agent'
      ? { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const : target;
    const initialInput = { text: 'Write the helper report.' };
    let birth: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0] | undefined;
    const executor = createActionExecutor({
      // The target Machine owns the birth. Exercise the Action's real admission and input projection.
      sessionSpawnNew: async args => {
        birth = args;
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
      },
    });
    const result = await executor.execute('session.spawn_new', {
      ...canonicalInput, agentTarget: childTarget, initialInput,
      ...(choice === 'explicit' ? { modelSelection: explicit } : {}),
    }, {
      surface: 'agent', authority: 'account_automation', serverId: 'server-1', runtimeAccountId: 'requester',
      defaultSessionId: 'parent-session', actionCaller: agentStartContext.caller,
      agentStartContext: { ...agentStartContext, baseline: { machineId: 'machine-1',
        directory: canonicalInput.directory.path, configuration: { agentTarget: target }, appliedTeamModelSelection: shared } },
      callerPermissionMode: 'default',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
      actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'session.spawn_new': ['agent'] } }),
    });
    expect(result).toMatchObject({ ok: true, result: { type: 'pending' } });
    const expected = choice === 'explicit' ? explicit : choice === 'inherited' ? shared : undefined;
    expect(birth?.modelSelection).toEqual(expected);
    expect(birth?.admittedInput?.modelSelection).toEqual(expected);
    expect(birth?.initialInput).toMatchObject(initialInput);
  });

  it.each(['captured', 'captured ref', 'explicit model', 'Automatic', 'selected Project', 'selected Source'] as const)(
    'preserves the %s model at attached native Session birth', async choice => {
      const target = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.muse', localId: 'muse' } };
      const model = (modelId: string) => ({ v: 1 as const, updatedAt: 0,
        ref: { agentTargetKey: buildBackendTargetKeyV2(target), providerConnectionId: null, modelId } });
      const capturedModel = model('meta/muse-spark-1.3-contributor');
      const selectedModel = model('meta/muse-spark-1.2-contributor');
      const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>(async () => ({
        type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
      }));
      const executor = createActionExecutor({ sessionSpawnNew });
      const result = await executor.execute('session.spawn_new', {
        ...canonicalInput, agentTarget: target,
        ...(choice === 'explicit model' ? { modelSelection: selectedModel } : {}),
        ...(choice === 'Automatic' ? { configuration: {
          model: { value: null, updatedAtMs: 1, selectionSource: 'explicit' },
          mode: { value: null, updatedAtMs: 1 }, permissionIntent: { value: null, updatedAtMs: 1 }, options: {},
        } } : {}),
        ...(choice === 'selected Project' ? {
          projectContext: { projectRef: { serverId: 'server-1', projectKey: 'selected-project' } },
        } : {}),
        ...(choice === 'selected Source' ? {
          projectContext: { sourceRef: { serverId: 'server-1', sourceId: 'selected-source' } },
        } : {}),
      }, {
        surface: 'agent', authority: 'account_automation', serverId: 'server-1', runtimeAccountId: 'account-1',
        defaultSessionId: 'parent-session', actionCaller: agentStartContext.caller,
        agentStartContext: { ...agentStartContext, baseline: { machineId: 'machine-1',
          directory: canonicalInput.directory.path, configuration: { agentTarget: target,
            modelSelection: choice === 'captured ref' ? capturedModel.ref : capturedModel } } },
        callerPermissionMode: 'default',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
        sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'session.spawn_new': ['agent'] } }),
      });
      expect(result).toMatchObject({ ok: true, result: { type: 'pending' } });
      const birth = sessionSpawnNew.mock.calls[0]?.[0];
      const expectedModel = choice === 'captured' || choice === 'captured ref' ? capturedModel
        : choice === 'explicit model' ? selectedModel : undefined;
      expect(birth?.modelSelection).toEqual(expectedModel);
      expect(birth?.admittedInput?.modelSelection).toEqual(expectedModel);
      if (choice === 'Automatic') expect(birth?.configuration?.model).toEqual({
        value: null, updatedAtMs: 1, selectionSource: 'explicit',
      });
    },
  );

  it('starts a Crew that its own host already opened, without opening it again', async () => {
    const crewId = 'c0d044df-63f7-453d-9337-a2899949eddb';
    const checkerRoleId = 'cdace5c4-5e48-41c5-b0e3-1a45bc9a2110';
    const target = canonicalInput.agentTarget;
    const key = buildBackendTargetKeyV2(target);
    const crew: CrewArtifactV1 = { name: 'Release crew', members: [
      { rowId: 'check', as: 'session', label: 'Release check', job: 'Read the release notes' },
      { rowId: 'review', as: 'subagent', roleId: checkerRoleId, job: 'Review the change' },
    ], lead: { rowId: 'lead', as: 'session', roleId: 'orchestrator', job: 'Coordinate the release',
      setup: { kind: 'custom', setup: SessionSetupBodyV1Schema.parse({ preferredAgentTargetKey: key }) } } };
    const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>(async () => ({
      type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
    }));
    // The saved Crew and the Session host are the boundaries.
    const deps = {
      artifactAction: vi.fn<NonNullable<ActionExecutorDeps['artifactAction']>>(async () => ({ artifact: { artifactId: crewId, ownerAccountId: 'account',
        access: 'admin', publicAudience: 'none', header: buildCrewArtifactHeaderV1(crew), body: JSON.stringify(crew),
        revision: { headerVersion: 1, bodyVersion: 1 }, seq: 1, createdAt: 1, updatedAt: 1 } })),
      roleActionExecute: async ({ input }: Parameters<NonNullable<ActionExecutorDeps['roleActionExecute']>>[0]) => {
        const { roleId } = input as { roleId: string };
        return { roleId, role: roleId === checkerRoleId ? { ...BUILT_IN_ROLES_V1.reviewer, name: 'Change checker' } : BUILT_IN_ROLES_V1.orchestrator,
          shared: false, viewOnly: false, migratedFromV0_2: false };
      },
      readSessionStartAgentRouting,
      sessionSpawnNew,
    };
    const context = { surface: 'cli' as const, authority: 'present_user' as const, serverId: 'server-1',
      runtimeAccountId: 'account', actionCaller: { kind: 'host' as const } };
    const { agentTarget: _lead, ...authored } = canonicalInput;
    const input = SessionSpawnNewMachineActionInputV2Schema.parse({ ...authored, crewId });
    const opened = await openPersonSessionStartV1(input, deps, context);
    if (!opened.ok) throw new Error(opened.errorCode);
    const prepared = projectSessionSpawnStartV1(input, { documents: opened.documents, routingFor: readSessionStartAgentRouting, managed: {} });
    if (!prepared.ok) throw new Error(prepared.refusal.code);
    expect(prepared.input).toMatchObject({ crewId, roleId: 'orchestrator' });
    deps.artifactAction.mockClear();

    const result = await createActionExecutor(deps).execute('session.spawn_new', prepared.input, { ...opened.context,
      sessionCreationDefaults: { context: buildManagedSessionDefaultsContext({}), authoredChoices: {} } });

    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'pending' } });
    expect(deps.artifactAction).not.toHaveBeenCalled();
    expect(sessionSpawnNew.mock.calls[0]?.[0]).toMatchObject({ agentTarget: target,
      initialSessionRolesV1: { crew: { rows: [{ rowId: 'check' }, { rowId: 'review' }] } } });
    // The person's own Role runs as a review, not as a Session; the crew still names it.
    expect(opened.context.admittedSessionRolesV1?.crew?.rows.map(row => row.title)).toEqual([undefined, 'Change checker']);
  });

  describe('starting one saved Crew row as a person', () => {
    const crewId = 'c0d044df-63f7-453d-9337-a2899949eddb';
    const roleId = 'cdace5c4-5e48-41c5-b0e3-1a45bc9a2110';
    const role = { ...BUILT_IN_ROLES_V1.orchestrator, name: 'Release Coordinator' };
    const presetId = 'release-preset';
    const presetName = 'Release Preset';
    const presetTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
    const presetTargetKey = buildBackendTargetKeyV2(presetTarget);
    const personTarget = canonicalInput.agentTarget;
    const personTargetKey = buildBackendTargetKeyV2(personTarget);
    const fixedTarget = { serverId: 'server-1', machineId: 'release-machine' };
    const fixedFolder = '/workspace/release';
    const service = { pluginId: 'test.accounts', localId: 'auth' };
    const purpose = { consumer: presetTarget.identity, purpose: 'auth' };
    const account = (accountId: string) => ({ kind: 'account' as const, account: { service, accountId } });
    const lead = { rowId: 'lead', label: 'Release Lead', as: 'session', job: 'Lead the release' } as const;
    const plain = { rowId: 'plain', label: 'Release Notes', as: 'session', job: 'Write the release notes' } as const;
    const withPreset = {
      rowId: 'coordinator',
      roleId,
      as: 'session',
      job: 'Coordinate the release',
      instructions: 'Work from the release checklist',
      setup: { kind: 'preset', presetId, presetName },
    } as const;
    const nested = {
      rowId: 'branch', label: 'Release Branch', as: 'session', job: 'Run the branch Crew',
      setup: { kind: 'crew', crewId: 'branch-crew', crewName: 'Branch Crew' },
    } as const;

    function startFixture(crewLead: NonNullable<CrewArtifactV1['lead']> = lead) {
      const crew: CrewArtifactV1 = { name: 'Release Crew', lead: crewLead, members: [plain, withPreset, nested] };
      const record = ProfileRecordV1Schema.parse({
        v: 1, id: presetId, enabled: true, secretBindings: {},
        definition: { kind: 'inline', profile: {
          v: SESSION_PRESET_BODY_VERSION, id: presetId, name: presetName, createdAt: 1, updatedAt: 1,
          startsAs: { kind: 'role', roleId },
          preferredAgentTargetKey: presetTargetKey,
          preferredModelSelection: { v: 2, updatedAt: 1,
            ref: { source: 'native', agentTargetKey: presetTargetKey, modelId: 'release-model' } },
          placement: { fixed: fixedTarget, directory: fixedFolder },
          connectedAccounts: [{ purpose, choice: { account: 'personal', target: account('release-account') } }],
        } },
      });
      const readCatalog = vi.fn(() => ({
        status: 'ready' as const, source: 'destination' as const, authority: 'active' as const, control: null,
        controlRevision: 'absent' as const, referenceGuardRevision: 1, diagnostics: [], records: [{ record, revision: 19 }],
      }));
      const profileActionExecute = createProfileActionExecuteV1({ operations: createProfileOperations({
        readCatalog,
        writeRecord: async () => { throw new Error('Unexpected Profile write'); },
        deleteRecord: async () => { throw new Error('Unexpected Profile deletion'); },
      }) });
      const routingFor: NonNullable<ActionExecutorDeps['readSessionStartAgentRouting']> = key =>
        key === presetTargetKey ? { key: presetTargetKey, target: presetTarget } : readSessionStartAgentRouting(key);
      const births: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
      const provenance: Extract<ReturnType<typeof projectSessionSpawnStartV1>, { ok: true }>['provenance'][] = [];
      const executor = createActionExecutor({
        profileActionExecute,
        artifactAction: async ({ actionId, input }) => {
          expect({ actionId, input }).toEqual({ actionId: 'artifact.get', input: { artifactId: crewId } });
          return { artifact: { artifactId: crewId, ownerAccountId: 'account', access: 'view', publicAudience: 'none',
            header: buildCrewArtifactHeaderV1(crew), body: JSON.stringify(crew),
            revision: { headerVersion: 1, bodyVersion: 1 }, seq: 1, createdAt: 1, updatedAt: 1 } };
        },
        roleActionExecute: async ({ actionId, input }) => {
          expect({ actionId, input }).toEqual({ actionId: 'roles.get', input: { roleId } });
          return { roleId, role, shared: false, viewOnly: false, migratedFromV0_2: false };
        },
        readSessionStartAgentRouting: routingFor,
        prepareSessionSpawnNewInput: async (input, _context, documents) => {
          const managed = buildManagedSessionDefaultsContext({});
          const projected = projectSessionSpawnStartV1(input, { documents, managed, routingFor,
            accountTarget: { key: personTargetKey, target: personTarget },
            setupConnectedServiceFacts: { purposes: [{ purpose, service, target: account('personal-default'), teamResource: null }] },
          });
          if (!projected.ok) throw new Error(projected.refusal.code);
          provenance.push(projected.provenance);
          return { input: projected.input, defaults: { context: managed, authoredChoices: {}, startProvenance: projected.provenance } };
        },
        sessionSpawnNew: async input => {
          births.push(input);
          return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
        },
      });
      return { births, provenance, readCatalog, start: (crewRowId?: string, place?: Pick<typeof canonicalInput, 'executionTarget' | 'directory'>) =>
        executor.execute('session.spawn_new', { creationKey: `start-${crewRowId ?? 'crew'}`, crewId, crewRowId, ...place }, {
          surface: 'cli', authority: 'present_user', serverId: 'server-1', runtimeAccountId: 'account', actionCaller: { kind: 'host' },
        }) };
    }

    it('keeps the lead’s own Preset version when starting the Crew directly', async () => {
      const { start, births, readCatalog } = startFixture({ ...lead, roleId, setup: withPreset.setup });
      const result = await start();

      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'pending' } });
      expect(readCatalog).toHaveBeenCalledTimes(1);
      expect(births).toMatchObject([{
        agentTarget: presetTarget,
        initialSessionRolesV1: {
          crew: { source: { crewId }, rows: expect.any(Array) },
          startedCrewRow: { rowId: lead.rowId },
        },
        context: { sessionCreationDefaults: { startProvenance: {
          profileId: presetId, profileRevision: { record: 19 },
          target: 'row', model: 'row', placement: 'row', directory: 'row',
        } } },
      }]);
    });

    it('starts a Crew with custom lead Setup without recording a Preset', async () => {
      const { start, births, readCatalog } = startFixture({
        ...lead,
        setup: { kind: 'custom', setup: SessionSetupBodyV1Schema.parse({ preferredAgentTargetKey: personTargetKey }) },
      });
      const result = await start(undefined, { executionTarget: fixedTarget, directory: canonicalInput.directory });

      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'pending' } });
      expect(readCatalog).not.toHaveBeenCalled();
      expect(births).toHaveLength(1);
      const provenance = births[0]?.context?.sessionCreationDefaults?.startProvenance;
      expect(provenance).toMatchObject({ target: 'row' });
      expect(provenance).not.toHaveProperty('profileId');
      expect(provenance).not.toHaveProperty('profileRevision');
    });

    it('uses the selected member’s Role and Preset in its standalone Session', async () => {
      const { start, births, provenance } = startFixture();
      const result = await start(withPreset.rowId);

      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'pending' } });
      expect(births).toMatchObject([{
        agentTarget: presetTarget,
        executionTarget: fixedTarget,
        directory: { kind: 'path', path: fixedFolder },
        modelSelection: { ref: { modelId: 'release-model' } },
        connectedServices: { v: 2, bindingsByServiceId: {
          [buildQualifiedPluginContributionKey(service)]: { source: 'connected', selection: 'profile', profileId: 'release-account' },
        } },
        initialSessionRolesV1: {
          roleId,
          startedCrewRow: { rowId: withPreset.rowId, title: role.name, job: withPreset.job, instructions: withPreset.instructions },
        },
      }]);
      expect(births[0]?.initialSessionRolesV1?.crew).toBeUndefined();
      expect(births[0]?.manager).toBeUndefined();
      expect(provenance).toMatchObject([{ target: 'row', model: 'row', placement: 'row', directory: 'row' }]);
    });

    it.each([plain, lead])('starts only the selected $label with the person’s default Agent', async row => {
      const { start, births } = startFixture();
      const place = { executionTarget: canonicalInput.executionTarget, directory: canonicalInput.directory };
      const result = await start(row.rowId, place);

      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'pending' } });
      expect(births).toMatchObject([{ ...place, agentTarget: personTarget,
        initialSessionRolesV1: { startedCrewRow: { rowId: row.rowId, title: row.label, job: row.job } },
      }]);
      expect(births[0]?.initialSessionRolesV1?.crew).toBeUndefined();
      expect(births[0]?.manager).toBeUndefined();
    });

    it('refuses a member whose Setup starts a nested Crew', async () => {
      const { start, births } = startFixture();
      const result = await start(nested.rowId);

      expect(result).toMatchObject({ ok: false, errorCode: 'crew_row_wrong_run_kind', details: { crewRowId: nested.rowId } });
      expect(births).toHaveLength(0);
    });
  });

  it.each([
    { managed: 'read-only', ceiling: 'default' },
    { managed: 'default', ceiling: 'read-only' },
  ] as const)('uses an omitted Workflow Session permission default within the admitted ceiling ($managed, $ceiling)', async ({ managed, ceiling }) => {
    const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>(async () => ({
      type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
    }));
    const executor = createActionExecutor({ sessionSpawnNew });
    const result = await executor.execute('session.spawn_new', {
      ...canonicalInput, projectContext: { sourceRef: { serverId: 'server-1', sourceId: 'selected-project' } },
    }, {
      surface: 'agent', authority: 'account_automation', serverId: 'server-1', runtimeAccountId: 'account-1',
      actionCaller: { kind: 'workflowRun', runId: 'workflow-run', authorization: {
        principal: { kind: 'host' }, admittedPermissionCeiling: ceiling,
      } },
      agentStartContext: { ...agentStartContext, caller: { kind: 'originless', runId: 'workflow-run', runDepth: 0 },
        baseline: { machineId: 'machine-1', directory: canonicalInput.directory.path } },
      sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
      actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'session.spawn_new': ['agent'] } }),
      sessionCreationDefaults: {
        context: buildManagedSessionDefaultsContext({}), authoredChoices: {}, defaultPermissionMode: managed,
      },
    });
    expect(result).toMatchObject({ ok: true });
    expect(sessionSpawnNew.mock.calls[0]?.[0]).toMatchObject({
      permissionMode: 'read-only', admittedInput: { permissionMode: 'read-only' },
    });
  });

  it.each([
    { profile: 'team-policy', team: true, otherAgent: false, reviewed: false },
    { profile: 'personal', team: false, otherAgent: true, reviewed: false },
    { profile: 'builtin:ask_me', team: false, otherAgent: true, reviewed: false },
    { profile: 'builtin:ask_me+team-policy', team: true, otherAgent: true, reviewed: false },
    { profile: undefined, team: false, otherAgent: false, reviewed: true },
  ] as const)('prepares an attached helper with $profile (reviewed=$reviewed)', async ({ profile, team, otherAgent, reviewed }) => {
    const claude = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
    const routingFor: typeof readSessionStartAgentRouting = key =>
      key === buildBackendTargetKeyV2(claude) ? { target: claude, key } : readSessionStartAgentRouting(key);
    const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>(async () => ({
      type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
    }));
    const executor = createActionExecutor({
      sessionSpawnNew, readApprovalProfile: async id => bindApprovalProfileV1([], id), readSessionStartAgentRouting: routingFor,
      prepareSessionSpawnNewInput: reviewed ? undefined : async (input, _context, documents) => {
        const projected = projectSessionSpawnStartV1(input, { documents, managed: {}, routingFor });
        if (!projected.ok) throw new Error(projected.refusal.code);
        return { input: projected.input, defaults: { context: {}, authoredChoices: {}, startProvenance: projected.provenance } };
      },
    });
    const result = await executor.execute('session.spawn_new', { ...canonicalInput,
      agentTarget: otherAgent ? claude : canonicalInput.agentTarget }, {
      surface: 'agent', authority: 'account_automation', serverId: 'server-1', runtimeAccountId: 'account-1',
      defaultSessionId: 'parent-session', actionCaller: agentStartContext.caller,
      agentStartContext: { ...agentStartContext, callerPermissionCeiling: 'default' },
      approvalProfileId: profile, approvalProfileTeamOrGroupDerived: team, callerPermissionMode: 'default',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      sessionInputSource: { sourceSessionId: 'parent-session', sourceTurnId: 'parent-turn-1', via: 'action' },
      sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
      actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'session.spawn_new': ['agent'] } }),
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'pending' } });
    const [birth] = sessionSpawnNew.mock.calls[0]!;
    if (reviewed) expect(birth.context?.sessionCreationDefaults?.context).toBeUndefined();
    expect(birth.approvalProfileId).toBe(profile ?? null);
    expect(birth.admittedInput?.approvalProfileId).toBeUndefined();
  });

  it.each([{ level: 'ask', mode: 'yolo' }, { level: 'imp', mode: 'default' }] as const)('never lets a Preset loosen $level to own unseen', async ({ level, mode }) => {
    const profileId = 'looser';
    const record = ProfileRecordV1Schema.parse({ v: 1, id: profileId, enabled: true, secretBindings: {},
      definition: { kind: 'inline', profile: {
        v: SESSION_PRESET_BODY_VERSION, id: profileId, name: 'Looser', createdAt: 1, updatedAt: 1,
        settings: { approvalInvolvement: 'own' },
      } } });
    const executor = createActionExecutor({
      readSessionStartAgentRouting,
      profileActionExecute: createProfileActionExecuteV1({ operations: createProfileOperations({
        readCatalog: () => ({ status: 'ready', source: 'destination', authority: 'active', control: null, controlRevision: 'absent',
          records: [{ record, revision: 1 }], diagnostics: [], referenceGuardRevision: 1 }),
        writeRecord: async () => { throw new Error('Unexpected write'); }, deleteRecord: async () => { throw new Error('Unexpected delete'); },
      }) }),
      approvalsCreate: async () => ({ artifactId: 'looser-request' }),
      sessionSpawnNew: async () => ({ type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' }),
    });
    const approvalProfileId = level === 'ask' ? buildAskMeApprovalProfileIdV1('team') : 'team';
    const result = await executor.execute('session.spawn_new', { ...canonicalInput,
      profileId }, {
      surface: 'agent', authority: 'account_automation', serverId: 'server-1', runtimeAccountId: 'account-1',
      defaultSessionId: 'parent-session', actionCaller: agentStartContext.caller,
      agentStartContext: { ...agentStartContext, callerPermissionCeiling: mode },
      approvalProfileId, approvalProfileTeamOrGroupDerived: true,
      approvalProfile: { profile: { id: 'team', name: 'Team' }, resolution: { status: 'available', requestedId: approvalProfileId } }, callerPermissionMode: mode,
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: mode },
      sessionInputSource: { sourceSessionId: 'parent-session', sourceTurnId: 'parent-turn-1', via: 'action' },
      sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
      actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'session.spawn_new': ['agent'] } }),
    });
    expect(result, JSON.stringify(result)).toMatchObject(level === 'ask' ? { ok: true, result: { kind: 'approval_request_created' } }
      : { ok: false, errorCode: 'permission_exceeds_ceiling' });
  });

  it.each([
    { name: 'selected Project', selection: {
      projectContext: { projectRef: { serverId: 'server-1', projectKey: 'other-project' } },
    }, profile: undefined },
    { name: 'selected Source', selection: {
      projectContext: { sourceRef: { serverId: 'server-1', sourceId: 'other-source' } },
    }, profile: undefined },
    { name: 'empty context', selection: { projectContext: {} }, profile: 'parent-profile' },
    { name: 'ordinary attached child', selection: {}, profile: 'parent-profile' },
    { name: 'retained replay', selection: {
      projectContext: { sourceRef: { serverId: 'server-1', sourceId: 'other-source' } },
      sourceContext: { v: 1, kind: 'session_replay', sourceSessionId: 'parent-session', forkPoint: { type: 'latest' } },
    }, profile: 'parent-profile' },
  ] as const)('sends the $name approval selection to the native Session owner', async ({ selection, profile }) => {
    const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>(async () => ({
      type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
    }));
    const executor = createActionExecutor({ sessionSpawnNew, readApprovalProfile: async id => bindApprovalProfileV1([], id) });
    const result = await executor.execute('session.spawn_new', { ...canonicalInput, ...selection }, {
      surface: 'agent', authority: 'account_automation', serverId: 'server-1', runtimeAccountId: 'account-1',
      defaultSessionId: 'parent-session', actionCaller: agentStartContext.caller, agentStartContext,
      approvalProfileId: 'parent-profile', callerPermissionMode: 'default',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      sessionInputSource: { sourceSessionId: 'parent-session', sourceTurnId: 'parent-turn-1', via: 'action' },
      sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
      actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'session.spawn_new': ['agent'] } }),
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'pending' } });
    expect(sessionSpawnNew).toHaveBeenCalledOnce();
    expect(sessionSpawnNew.mock.calls[0]?.[0].approvalProfileId).toBe(profile);
  });

  it.each([true, false])('uses native confirmation for a saved UI profile-change Ask without an Inbox request (accept=%s)', async accept => {
    const confirmations: unknown[] = [];
    const requests: unknown[] = [];
    const births: unknown[] = [];
    // Native confirmation, Session creation and Artifact persistence are system
    // boundaries; parsing, profile-control routing and dispatch remain real.
    const executor = createActionExecutor({
      readApprovalProfile: async id => bindApprovalProfileV1([], id),
      presentUserActionConfirmation: async request => { confirmations.push(request); return accept; },
      sessionSpawnNew: async request => { births.push(request);
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' }; },
      approvalsCreate: async ({ request }) => { requests.push(request); return { artifactId: 'unexpected-self-approval' }; },
    }, { confirmUiDefault: true });
    const result = await executor.execute('session.spawn_new', { ...canonicalInput,
      projectContext: { sourceRef: { serverId: 'server-1', sourceId: 'selected-source' } }, approvalProfileId: null,
    }, {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      serverId: 'server-1', runtimeAccountId: 'account-1', approvalProfileId: 'builtin:apply-safe',
      actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {
        'session.approval_profile.set': { approvalRequiredSurfaces: ['ui'] },
      }, approvalWaivedSurfaces: { 'session.spawn_new': ['ui'] } }),
    });
    expect(result).toMatchObject(accept ? { ok: true, result: { type: 'pending', outcome: 'accepted' } }
      : { ok: false, errorCode: 'approval_canceled' });
    expect(confirmations).toMatchObject([{ actionId: 'session.spawn_new', input: { approvalProfileId: null } }]);
    expect(births).toHaveLength(accept ? 1 : 0);
    if (accept) expect(births[0]).toMatchObject({ approvalProfileId: null });
    expect(requests).toHaveLength(0);
  });

  // An Agent the call names wins over its Role's (Presets and Crews plan, start order). The grant follows the Agent that starts.
  it.each([
    { named: false, granted: 'role', starts: true }, { named: false, granted: 'other', starts: false },
    { named: true, granted: 'other', starts: true }, { named: true, granted: 'role', starts: false },
  ] as const)('checks the create grant against the Agent a Role start runs (Agent named=$named, grant=$granted)', async ({ named, granted, starts }) => {
    const roleAgentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>(async () => ({
      type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
    }));
    const context = createExternalSpawnApprovalContext('role-grant');
    const roleTargetKey = buildBackendTargetKeyV2(roleAgentTarget);
    const { agentTarget, ...withoutAgent } = apiSpawnInput;
    const grant = { ...API_TOKEN_FULL_GRANT_V1, create: {
      machineId: 'machine-host', directory: 'managed' as const,
      agentTargetKey: buildBackendTargetKeyV2(granted === 'role' ? roleAgentTarget : apiSpawnInput.agentTarget),
      placement: { folderId: null, tagIds: [] },
    } };
    // An API caller's Role is opened from the saved catalog; the host then routes its Agent.
    const role = { ...BUILT_IN_ROLES_V1.builder, engine: { agentTargetKey: roleTargetKey } };
    const result = await createActionExecutor({ sessionSpawnNew,
      roleActionExecute: async () => ({ roleId: 'builder', role, shared: false, viewOnly: false, migratedFromV0_2: false }),
      readSessionStartAgentRouting: key => key === roleTargetKey ? { target: roleAgentTarget, key: roleTargetKey }
        : readSessionStartAgentRouting(key),
    }).execute('session.spawn_new', {
      ...withoutAgent, ...(named ? { agentTarget } : {}), directory: { kind: 'managed' }, roleId: 'builder',
    }, { ...context, bypassApprovals: true,
      externalActionCredential: { ...context.externalActionCredential, grant },
      externalActionExecutionAuthorization: { ...context.externalActionExecutionAuthorization,
        binding: { ...context.externalActionExecutionAuthorization.binding, grant } },
      agentStartContext: { ...agentStartContext, caller: { kind: 'originless', runId: 'role-grant', runDepth: 0 },
        baseline: { ...agentStartContext.baseline, machineId: 'machine-host' }, roles: {
          builder: { roleId: 'builder', name: 'Builder', instructions: roleInstructionsFromTextV1('Build it'), engine: { agentTargetKey: roleTargetKey },
            runsAs: { kind: 'session' }, workspaceWrites: 'allow', secondOpinion: 'off', enabled: true },
        } },
    });
    if (starts) {
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
      expect(sessionSpawnNew).toHaveBeenCalledWith(expect.objectContaining({
        admittedInput: expect.objectContaining({ agentTarget: named ? agentTarget : roleAgentTarget }),
      }));
    } else {
      expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
      expect(sessionSpawnNew).not.toHaveBeenCalled();
    }
  });

  it('returns unsupported_action when this host has no Session spawn implementation', async () => {
    // The missing native host implementation is the boundary; parsing and dispatch stay real.
    const executor = createActionExecutor({} as ActionExecutorDeps);
    await expect(executor.execute('session.spawn_new', canonicalInput, {
      surface: 'cli', authority: 'present_user',
    })).resolves.toEqual({
      ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.spawn_new',
    });
  });
  const attestedContext = { externalPrincipalId: 'sales@batiplus.ch', sourceMessageId: '<lead@example.test>' };

  it('uses the accepted Workflow Session selection when current launch defaults would change it', async () => {
    const runId = 'workflow-run';
    const births: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
    const executor = createActionExecutor({
      // Host preparation projects its current defaults across the executor's transport boundary.
      prepareSessionSpawnNewInput: async input => ({
        input: { ...input, executionTarget: canonicalInput.executionTarget, permissionMode: 'yolo' },
        defaults: { context: buildManagedSessionDefaultsContext({}), authoredChoices: {} },
      }),
      sessionSpawnNew: async launch => {
        births.push(launch);
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
      },
    });
    const result = await executor.execute('session.spawn_new', { ...canonicalInput, permissionMode: 'read-only' }, {
      surface: 'agent', authority: 'account_automation', serverId: 'server-1', runtimeAccountId: 'requester-account',
      executionRunTargetMachineId: 'machine-1', executionRunWorkflowRunId: runId, agentStartWorkDepth: 1,
      actionCaller: { kind: 'workflowRun', runId, authorization: {
        principal: { kind: 'host' }, admittedPermissionCeiling: 'yolo' } },
      actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'session.spawn_new': ['agent'] } }),
    });
    expect(result).toMatchObject({ ok: true });
    expect(births[0]).toMatchObject({ permissionMode: 'read-only', context: { runtimeAccountId: 'requester-account' } });
  });

  it.each(['exact', 'different operation', 'different caller', 'aborted'] as const)(
    'holds a Workflow Session birth in its original native operation until the real approval decision (%s)', async custody => {
    const lifetime = new AbortController();
    const coordinator = createBlockingApprovalCoordinator();
    let stored: ApprovalRequestV2 | null = null;
    let effects = 0;
    let creationTag: string | undefined;
    let waiting!: () => void;
    const waitStarted = new Promise<'waiting'>(resolve => { waiting = () => resolve('waiting'); });
    const caller = { kind: 'workflowRun' as const, runId: 'workflow-run', authorization: {
      principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const } };
    const operationAcceptance = { operationId: 'workflow-startup', actionId: 'session.spawn_new' as const, accept: () => {} };
    // Artifact persistence and native creation are genuine system boundaries.
    // Routing, approval transitions, live decision custody and dispatch stay real.
    const executor = createActionExecutor({
      hostActionApprovalLifetime: { operationId: 'workflow-startup', signal: lifetime.signal },
      sessionSpawnNew: async args => { effects++; creationTag = args.sessionCreationTag;
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' }; },
      approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'workflow-startup-review' }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!stored) throw new Error('Missing startup approval');
        const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
        if (!transition.ok) return transition;
        stored = ApprovalRequestV2Schema.parse(request);
        coordinator.notifyApprovalUpdated({ artifactId: 'workflow-startup-review', request: stored });
        return { ok: true };
      },
      approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
      approvalsWaitForDecision: async args => {
        const decision = coordinator.waitForDecision(args);
        waiting();
        const result = await decision;
        return { ...result, request: ApprovalRequestV2Schema.parse(result.request) };
      },
    });
    try {
      const pending = executor.execute('session.spawn_new', { ...canonicalInput, approvalProfileId: null }, {
        surface: 'agent', authority: 'account_automation', serverId: 'server-1', serverIdentityId: 'server-1',
        runtimeAccountId: 'account-1', actionRequestId: 'workflow-startup', signal: lifetime.signal,
        executionRunTargetMachineId: 'machine-1', executionRunWorkflowRunId: 'workflow-run', agentStartWorkDepth: 1,
        approvalProfileChange: true,
        actionCaller: caller,
        actionRequestAttributionV1: { requestRef: 'person-request', requester: { serverId: 'server-1', accountId: 'account-1' },
          persona: { serverId: 'server-1', sessionId: 'origin-session' }, origin: null },
        operationAcceptance,
        sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        agentStartContext: { ...agentStartContext, caller: { kind: 'originless', runId: 'workflow-run', runDepth: 0 },
          baseline: { machineId: 'machine-1', directory: canonicalInput.directory.path } },
        actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'session.spawn_new': ['agent'] } }),
      });
      expect(await Promise.race([waitStarted, pending])).toBe('waiting');
      expect(effects).toBe(0);
      expect(stored).toMatchObject({ status: 'open', approval: { flow: 'blocking' } });
      if (custody === 'different operation') operationAcceptance.operationId = 'another-operation';
      if (custody === 'different caller') caller.runId = 'another-workflow';
      if (custody === 'aborted') {
        lifetime.abort();
        const result = await pending;
        expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'cancelled' });
        expect(effects).toBe(0);
        return;
      }
      expect(await executor.execute('approval.request.decide', { artifactId: 'workflow-startup-review', decision: 'approve' }, {
        surface: 'ui', authority: 'present_user', serverId: 'server-1', runtimeAccountId: 'account-1',
      })).toMatchObject({ ok: true });
      const result = await pending;
      if (custody !== 'exact') {
        expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'approval_stale' });
        expect(effects).toBe(0);
        return;
      }
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'pending', outcome: 'accepted' } });
      expect(effects).toBe(1);
      expect(creationTag).toBe(deriveSessionCreationTagV1({
        callerCreationNamespace: JSON.stringify(['workflow', 'server-1', 'workflow-run']), creationKey: canonicalInput.creationKey,
      }));
      expect(stored).toMatchObject({ status: 'executed' });
    } finally { lifetime.abort(); coordinator.dispose(); }
  });

  it.each([
    ['template.instantiate', 'create_bot', true],
    ['deployments.prepare', 'prepare-session', false],
  ] as const)('keeps %s readiness review in its original native operation', async (rootActionId, sessionRole, withPlacement) => {
    const lifetime = new AbortController();
    const coordinator = createBlockingApprovalCoordinator();
    let stored: ApprovalRequestV2 | null = null;
    let installed = 0;
    let launched = 0;
    let readinessResult: unknown;
    let waiting!: () => void;
    const waitStarted = new Promise<'waiting'>(resolve => { waiting = () => resolve('waiting'); });
    const parent = { actionId: rootActionId, input: { serverId: 'server-1' } };
    const sessionInput = { creationKey: canonicalInput.creationKey, executionTarget: canonicalInput.executionTarget,
      directory: canonicalInput.directory, agentTarget: canonicalInput.agentTarget,
      ...(withPlacement ? { organizationPlacement: canonicalInput.organizationPlacement } : {}) };
    // Session creation is waived, but this parent has no person review.
    // Its Agent install therefore retains its own Require and native operation.
    const executor = createActionExecutor({
      hostActionApprovalLifetime: { operationId: 'workflow-startup', signal: lifetime.signal },
      sessionSpawnNew: async args => {
        if (!args.invokeAgentReadinessAction) throw new Error('Missing readiness callback');
        const result = await args.invokeAgentReadinessAction('machines.agents.install', {
          machineId: 'machine-1', agentId: 'codex', intent: 'install',
        });
        readinessResult = result;
        if (!result.ok) return { type: 'error', code: 'agent_cli_missing', agentId: 'codex', retryable: false };
        launched++;
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
      },
      // The Machine install RPC is the effect boundary.
      machineAgentInstallStart: async args => {
        installed++;
        expect(args.signal).toBe(lifetime.signal);
        expect(args.context?.operationAcceptance?.actionId).toBe(rootActionId);
        expect(args.context && readHostReviewedChildRootV1(args.context, 'machines.agents.install', {
          machineId: 'machine-1', agentId: 'codex', intent: 'install', consent: { vendorRecipe: true },
        })).toEqual(parent);
        return { ok: true, jobId: 'agent-install' };
      },
      approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'nested-agent-review' }; },
      approvalsGet: async () => stored,
      isApprovalExecutionOriginCurrent: async () => true,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!stored) throw new Error('Missing Agent approval');
        const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
        if (!transition.ok) return transition;
        stored = ApprovalRequestV2Schema.parse(request);
        coordinator.notifyApprovalUpdated({ artifactId: 'nested-agent-review', request: stored });
        return { ok: true };
      },
      approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
      approvalsWaitForDecision: async args => {
        const decision = coordinator.waitForDecision(args);
        waiting();
        const result = await decision;
        return { ...result, request: ApprovalRequestV2Schema.parse(result.request) };
      },
    });
    try {
      const pending = invokeHostReviewedChildV1({ parent,
        context: {
          surface: 'agent', authority: 'account_automation', serverId: 'server-1', serverIdentityId: 'server-1',
          runtimeAccountId: 'account-1', actionRequestId: 'workflow-startup', signal: lifetime.signal,
          executionRunTargetMachineId: 'machine-1', executionRunWorkflowRunId: 'workflow-run', agentStartWorkDepth: 1,
          actionCaller: { kind: 'workflowRun', runId: 'workflow-run', authorization: {
            principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
          actionRequestAttributionV1: { requestRef: 'person-request', requester: { serverId: 'server-1', accountId: 'account-1' },
            persona: { serverId: 'server-1', sessionId: 'origin-session' }, origin: null },
          operationAcceptance: { operationId: 'workflow-startup', actionId: rootActionId, accept: () => {} },
          sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
          agentStartContext: { ...agentStartContext, caller: { kind: 'originless', runId: 'workflow-run', runDepth: 0 },
            baseline: { machineId: 'machine-1', directory: canonicalInput.directory.path } },
          actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'session.spawn_new': ['agent'] },
            actions: { 'machines.agents.install': { approvalRequiredSurfaces: ['agent'] } } }),
        },
        child: { action: 'session.spawn_new', role: sessionRole, input: projectNativeJsonValueForTransport(sessionInput) },
        execute: (input, context) => executor.execute('session.spawn_new', input, context),
      });
      expect(await Promise.race([waitStarted, pending]), JSON.stringify(readinessResult)).toBe('waiting');
      expect(installed).toBe(0);
      expect(launched).toBe(0);
      expect(stored).toMatchObject({ actionId: 'machines.agents.install', status: 'open', approval: { flow: 'blocking' } });
      expect(await executor.execute('approval.request.decide', { artifactId: 'nested-agent-review', decision: 'approve' }, {
        surface: 'ui', authority: 'present_user', serverId: 'server-1', runtimeAccountId: 'account-1',
      })).toMatchObject({ ok: true });
      const result = await pending;
      expect(readinessResult, JSON.stringify(readinessResult)).toMatchObject({ ok: true });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'pending', outcome: 'accepted' } });
      expect(installed).toBe(1);
      expect(launched).toBe(1);
      expect(stored).toMatchObject({ status: 'executed' });
    } finally { lifetime.abort(); coordinator.dispose(); }
  });

  it.each(['session', 'workflowRun'] as const)('retains the reviewed Template start and its permission limit for a %s caller', async caller => {
    const parent = { actionId: 'template.instantiate', input: { serverId: 'server-1' } };
    const workflowCaller = { kind: 'workflowRun', runId: 'workflow-run', authorization: {
      principal: { kind: 'host' }, admittedPermissionCeiling: 'read-only',
    } } as const;
    const target = { kind: 'machine' as const, machineId: 'machine-1' };
    const inherited = { v: 2 as const, bindingsByServiceId: {} };
    let inventoryRoot: unknown;
    let inventoryLeaf: unknown;
    let readinessResult: unknown;
    let operationInput: unknown;
    let permissionMode: unknown;
    const approvalsCreate = vi.fn<NonNullable<ActionExecutorDeps['approvalsCreate']>>(async () => ({ artifactId: 'extra-ask' }));
    const executor = createActionExecutor({
      // The daemon operation lifecycle is a host boundary. Its executor callback
      // re-enters the real Action owner with the admitted operand and lifetime.
      runActionOperation: async request => {
        operationInput = request.input;
        return request.execute({ ...request.context, operationAcceptance: {
          operationId: 'template-child-operation', actionId: request.actionId, accept() {},
        } });
      },
      approvalsCreate,
      sessionSpawnNew: async args => {
        permissionMode = args.permissionMode;
        if (!args.invokeAgentReadinessAction) throw new Error('Missing readiness callback');
        readinessResult = await args.invokeAgentReadinessAction('machines.agents.list', {
          machineId: target.machineId, agentId: 'codex', refresh: true,
        });
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
      },
      // Native Machine inventory is the network effect boundary.
      machinesAgentsList: async (_input, context) => {
        inventoryRoot = readHostAdmittedReviewedRootV1(context);
        inventoryLeaf = readHostAdmittedReviewedChildV1(context);
        return { items: [] };
      },
    });
    const result = await invokeHostReviewedChildV1({ parent,
      context: {
        surface: 'agent', authority: 'account_automation', serverId: 'server-1', serverIdentityId: 'stable-home',
        runtimeAccountId: 'account-1', actionRequestId: 'agent-copy-request', defaultSessionId: 'parent-session',
        actionCaller: caller === 'session' ? agentStartContext.caller : workflowCaller,
        agentStartContext: { ...agentStartContext,
          caller: caller === 'session' ? agentStartContext.caller : { kind: 'originless', runId: workflowCaller.runId, runDepth: 0 },
          baseline: { ...agentStartContext.baseline,
            machineId: target.machineId, configuration: { agentTarget: canonicalInput.agentTarget, connectedServices: inherited } } },
        ...(caller === 'session' ? {
          callerPermissionMode: 'read-only',
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
          sessionInputSource: { sourceSessionId: 'parent-session', sourceTurnId: 'parent-turn', via: 'action' },
        } : {}),
        actionsSettings: normalizeActionsSettingsV1({ v: 1,
          actions: { 'session.spawn_new': { approvalRequiredSurfaces: ['agent'] } },
        }),
        sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        externalActionTarget: target,
        externalActionExecutionAuthorization: { v: 1, token: 'original-template-root', binding: {
          serverIdentityId: 'stable-home', accountId: 'account-1', custodianAccountId: 'account-1',
          authentication: { kind: 'terminal', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee',
          machineId: target.machineId, installationId: 'installation-1', actionId: 'template.instantiate',
          requestId: 'agent-copy-request', requestEnvelopeDigest: 'a'.repeat(43), target,
        } },
      },
      child: { action: 'session.spawn_new', role: 'create_bot', input: projectNativeJsonValueForTransport(canonicalInput) },
      admittedReview: { action: 'session.spawn_new', role: 'create_bot', surface: 'agent' },
      execute: (input, context) => executor.execute('session.spawn_new', input, context),
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'pending', outcome: 'accepted' } });
    expect(approvalsCreate).not.toHaveBeenCalled();
    expect(operationInput).toMatchObject({ permissionMode: 'read-only' });
    if (caller === 'session') expect(operationInput).toMatchObject({ connectedServices: inherited });
    expect(permissionMode).toBe('read-only');
    expect(readinessResult, JSON.stringify(readinessResult)).toMatchObject({ ok: true });
    expect(inventoryRoot).toEqual(parent);
    expect(inventoryLeaf).toMatchObject({ actionId: 'machines.agents.list', role: 'session_agent_inventory' });
  });

  it("installs a missing Agent on the computer an Agent's signed Start reached without another review", async () => {
    const target = { kind: 'machine' as const, machineId: 'machine-1' };
    let installed = 0;
    let readinessResult: unknown;
    const executor = createActionExecutor({
      sessionSpawnNew: async args => {
        if (!args.invokeAgentReadinessAction) throw new Error('Missing readiness callback');
        readinessResult = await args.invokeAgentReadinessAction('machines.agents.install', {
          machineId: target.machineId, agentId: 'codex', intent: 'install',
        });
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
      },
      // The Machine install RPC is the effect boundary.
      machineAgentInstallStart: async () => { installed++; return { ok: true, jobId: 'agent-install' }; },
    });
    const result = await executor.execute('session.spawn_new', canonicalInput, {
      surface: 'agent', authority: 'account_automation', serverId: 'server-1', serverIdentityId: 'stable-home',
      runtimeAccountId: 'account-1', actionRequestId: 'agent-start', actionCaller: agentStartContext.caller,
      callerPermissionMode: 'default', externalActionTarget: target, approvalProfileId: null,
      externalRequesterPolicy: { actionId: 'session.spawn_new', requestId: 'agent-start', approvalRequired: false },
      actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {} }),
      externalActionExecutionAuthorization: { v: 1, token: 'agent-start-root', binding: {
        serverIdentityId: 'stable-home', accountId: 'account-1', custodianAccountId: 'account-1',
        authentication: { kind: 'terminal', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
        machineId: target.machineId, installationId: 'installation-1', actionId: 'session.spawn_new',
        requestId: 'agent-start', requestEnvelopeDigest: 'a'.repeat(43), target,
        sessionActionOrigin: { v: 1, caller: agentStartContext.caller, sourceTurnId: 'parent-turn', requestId: 'agent-start',
          callerPermissionMode: 'default', agentStartAdmission: { workDepth: 1 } },
        sessionActionSource: { machineId: 'starting-machine', installationId: 'starting-installation' },
      } },
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(readinessResult, JSON.stringify(readinessResult)).toMatchObject({ ok: true });
    expect(installed).toBe(1);
  });

  it('keeps the Run as the starter when its admitted Session start reaches another computer', async () => {
    const target = { kind: 'machine' as const, machineId: 'machine-1' };
    const sessionSpawnNew = vi.fn<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>(async () => ({
      type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
    }));
    const caller = agentStartContext.caller;
    const execute = (runId: string) => {
      const sessionStartRunNamespace = deriveSessionCreationTagV1({ callerCreationNamespace: 'execution-run', creationKey: runId });
      const origin = {
        v: 1 as const, caller, sourceTurnId: 'parent-turn', requestId: 'run-start',
        callerPermissionMode: 'default' as const, agentStartAdmission: { workDepth: 1, sessionStartRunNamespace },
      };
      return createActionExecutor({ sessionSpawnNew }).execute('session.spawn_new', canonicalInput, {
        surface: 'agent', authority: 'account_automation', serverId: 'server-1', serverIdentityId: 'stable-home',
        runtimeAccountId: 'account-1', actionRequestId: 'run-start', actionCaller: caller, defaultSessionId: 'parent-session',
        callerPermissionMode: 'default', externalActionTarget: target, approvalProfileId: null,
        externalRequesterPolicy: { actionId: 'session.spawn_new', requestId: 'run-start', approvalRequired: false },
        actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {} }),
        externalActionExecutionAuthorization: { v: 1, token: 'run-start-root', binding: {
          serverIdentityId: 'stable-home', accountId: 'account-1', custodianAccountId: 'account-1',
          authentication: { kind: 'terminal', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
          machineId: target.machineId, installationId: 'installation-1', actionId: 'session.spawn_new',
          requestId: 'run-start', requestEnvelopeDigest: 'a'.repeat(43), target,
          sessionActionOrigin: origin,
          sessionActionSource: { machineId: 'starting-machine', installationId: 'starting-installation' },
        } },
      });
    };
    for (const runId of ['starter-run-1', 'starter-run-2', 'starter-run-1']) {
      const result = await execute(runId);
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    }
    const [first, second, replay] = sessionSpawnNew.mock.calls.map(([args]) => args);
    expect(first?.manager).toBeUndefined();
    expect(first?.sessionCreationTag).toBeDefined();
    expect(second?.sessionCreationTag).toBeDefined();
    expect(first?.sessionCreationTag).not.toBe(second?.sessionCreationTag);
    expect(replay?.sessionCreationTag).toBe(first?.sessionCreationTag);
  });

  it('rejects a padded Provider model id from the public flat spawn Action before preparation', async () => {
    const prepareSessionSpawnNewInput = vi.fn<NonNullable<ActionExecutorDeps['prepareSessionSpawnNewInput']>>(async () => {
      throw new Error('Rejected input reached preparation');
    });
    const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>();
    const result = await createActionExecutor({ prepareSessionSpawnNewInput, sessionSpawnNew }).execute('session.spawn_new', {
      ...canonicalInput,
      modelSelectionInput: { providerConnectionId: 'pc_work', modelId: 'Vendor/Model With Space\r\n', updatedAt: 31 },
    }, { surface: 'cli', authority: 'present_user' });
    expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters', details: { issues: expect.arrayContaining([
      expect.objectContaining({ path: expect.arrayContaining(['modelSelectionInput']) }),
    ]) } });
    expect(prepareSessionSpawnNewInput).not.toHaveBeenCalled();
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it.each(['agent', 'mcp', 'cli'] as const)('returns repairable directory validation facts on %s', async surface => {
    const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>(async () => {
      throw new Error('Invalid input must not create a Session');
    });
    const result = await createActionExecutor({ sessionSpawnNew } as ActionExecutorDeps).execute('session.spawn_new', {
      ...canonicalInput, directory: { kind: 'local', path: '/private/submitted-path' },
    }, { surface, authority: surface === 'cli' ? 'present_user' : 'account_automation' });
    expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters', details: { issues: [{
      code: 'invalid_union', path: ['directory', 'kind'],
      acceptedValues: Object.values(SessionDirectoryIntentKindV1Schema._zod.def.entries),
    }] } });
    expect(JSON.stringify(result)).not.toContain('/private/submitted-path');
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it('keeps a Discussion-owned slot on one birth identity across caller surfaces and uncertain replies', async () => {
    // Native Session creation is the external boundary; Action parsing and birth identity stay real.
    const births: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
    const sessionSpawnNew: ActionExecutorDeps['sessionSpawnNew'] = async args => {
      births.push(args);
      return { type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' };
    };
    const executor = createActionExecutor({ sessionSpawnNew } as ActionExecutorDeps);
    const discussionParticipant = { discussionId: 'discussion-1', participantSlotId: 'reviewer-slot' };
    for (const surface of ['ui', 'cli', 'plugin', 'agent'] as const) {
      const response = await executor.execute('session.spawn_new', {
        ...canonicalInput, creationKey: `lost-response-${surface}`, discussionParticipant,
      }, { surface, authority: 'present_user', serverId: 'server-1',
        actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'session.spawn_new': [surface] } }),
        ...(surface === 'plugin' ? { actionCaller: { kind: 'plugin', pluginId: 'acme.reviewers' } as const } : {}),
        ...(surface === 'agent' ? { actionCaller: { kind: 'workflowRun' as const, runId: 'workflow-run',
          authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const } },
          executionRunWorkflowRunId: 'workflow-run', agentStartWorkDepth: 1 } : {}),
      });
      expect(response).toMatchObject({ ok: true, result: { type: 'pending', outcome: 'unknown' } });
    }
    expect(births).toHaveLength(4);
    for (const [index, surface] of ['ui', 'cli', 'plugin', 'agent'].entries()) {
      expect(births[index]?.admittedInput).toEqual({ ...canonicalBirthInput,
        creationKey: `lost-response-${surface}`, discussionParticipant,
        ...(surface === 'agent' ? { permissionMode: 'default' } : {}) });
    }
    const expectedTag = births[0]?.sessionCreationTag;
    expect(expectedTag).toBeTruthy();
    for (const birth of births) {
      expect(birth).toMatchObject({ creationKey: 'reviewer-slot', sessionCreationTag: expectedTag,
        originKind: 'discussion', discussionParticipant });
      expect(birth.initialInput).toBeUndefined();
      expect(birth.originSessionId).toBeUndefined();
      expect(birth.originRunId).toBeUndefined();
      expect(birth.manager).toBeUndefined();
    }
  });

  it.each([
    { failure: new RpcError('private Machine content details', 'MACHINE_ENCRYPTION_UNAVAILABLE'), code: 'spawn_failed', retryable: false },
    { failure: new RpcError('Forbidden', RPC_ERROR_CODES.FORBIDDEN, {
      phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: 403,
    }), code: 'target_unavailable', retryable: true },
    { failure: new RpcError('Forbidden', RPC_ERROR_CODES.FORBIDDEN, {
      phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'access_denied', httpStatus: 403,
    }), code: 'permission_denied', retryable: false },
    { failure: new RpcError('RPC method not available', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE), code: 'incompatible_target',
      retryable: false, reason: 'daemon_rpc_unavailable' },
    { failure: new RpcError('RPC method not found', RPC_ERROR_CODES.METHOD_NOT_FOUND), code: 'incompatible_target',
      retryable: false, reason: 'target_preparation_rpc_unavailable' },
    { failure: Object.assign(new Error('Machine RPC timed out'), { code: 'MACHINE_RPC_TIMEOUT' }), code: 'spawn_failed', retryable: true },
    { failure: new Error('Target preparation failed'), code: 'spawn_failed', retryable: true },
  ])('preserves the directory preflight refusal $code ($reason)', async ({ failure, code, retryable, reason }) => {
    let spawned = false;
    const deps = {
      // The transported target read and native Session launch are system boundaries.
      sessionSpawnNewDirectoryApprovalPreflight: async () => { throw failure; },
      sessionSpawnNew: async () => { spawned = true; throw new Error('Must not launch'); },
    } satisfies Partial<ActionExecutorDeps>;
    const result = await createActionExecutor(deps as ActionExecutorDeps).execute('session.spawn_new', canonicalInput,
      { surface: 'ui', authority: 'present_user' });
    expect(result).toMatchObject({ ok: false, errorCode: code, details: { type: 'error', code, retryable } });
    if (failure instanceof RpcError && failure.failureCause) {
      expect(result).toMatchObject({ details: { failureCause: failure.failureCause } });
    }
    if (failure instanceof RpcError && failure.rpcErrorCode === 'MACHINE_ENCRYPTION_UNAVAILABLE') {
      expect(result).toMatchObject({ details: { launchError: {
        kind: 'launch_error', code: failure.rpcErrorCode, message: failure.rpcErrorCode,
      } } });
      expect(JSON.stringify(result)).not.toContain('private Machine content details');
    }
    if (reason) expect(result).toMatchObject({ details: { incompatibleTarget: { reason } } });
    expect(spawned).toBe(false);
  });

  it.each([false, true].flatMap(observed => [
    { observed, label: 'canonical', inherited: canonicalInput.agentTarget, expected: canonicalInput.agentTarget },
    { observed, label: 'bundled routing', inherited: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' }, expected: canonicalInput.agentTarget },
    { observed, label: 'configured ACP routing',
      inherited: { kind: 'backend', backendId: 'review-bot', configuredBackendId: 'review-bot', sourceKind: 'configured' },
      expected: { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'review-bot' } },
    { observed, label: 'qualified plugin routing', inherited: { kind: 'backend', backendId: 'acme.agents/reviewer', sourceKind: 'built_in' },
      expected: { kind: 'agent', identity: { pluginId: 'acme.agents', localId: 'reviewer' } } },
    { observed, label: 'unresolvable legacy routing', inherited: { kind: 'backend', backendId: 'retired-backend', sourceKind: 'built_in' },
      expected: null },
  ] as const))('resolves inherited Machine and Agent choices before parsing an installed Session spawn ($label, observed=$observed)', async ({ observed, inherited, expected }) => {
    // Native Session creation is the process boundary; inheritance and admission stay real.
    const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>(async () => ({
      type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
    }));
    const executor = createActionExecutor({ sessionSpawnNew,
      // Installed-plugin observation is an external notification boundary.
      ...(observed ? { observeActionExecution: async () => {} } : {}),
    } as unknown as ActionExecutorDeps);
    const result = await executor.execute('session.spawn_new', {
      creationKey: 'inherited-session-child',
      directory: { kind: 'path', path: '/workspace/project' },
      initialInput: { text: 'Reply READY, then idle.' },
    }, {
      surface: 'agent', authority: 'account_automation',
      serverId: 'server-1', runtimeAccountId: 'account-1', defaultSessionId: 'parent-session',
      actionCaller: { kind: 'session', sessionId: 'parent-session', starterDepth: 0, turnDepth: 0 },
      agentStartContext: { ...agentStartContext, baseline: { ...agentStartContext.baseline,
        configuration: { agentTarget: inherited } } }, callerPermissionMode: 'default',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      sessionInputSource: { sourceSessionId: 'parent-session', sourceTurnId: 'parent-turn-1', via: 'action' },
      sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
    });
    if (expected === null) {
      expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable', details: { reason: 'selection_unavailable' } });
      expect(sessionSpawnNew).not.toHaveBeenCalled();
      return;
    }
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'pending', outcome: 'accepted' } });
    expect(sessionSpawnNew.mock.calls[0]?.[0]).toMatchObject({
      executionTarget: { serverId: 'server-1', machineId: 'parent-machine' },
      agentTarget: expected,
      manager: { sessionId: 'parent-session' },
    });
  });

  it.each(['omitted', 'pool', 'explicit', 'native', 'inheritedNative', 'otherAgent', 'otherMachine'] as const)(
    'resolves a Session child Connected choice at canonical admission: %s', async choice => {
    const inherited = { v: 2 as const, bindingsByServiceId: {
      'acme.auth/subscription': choice === 'pool'
        ? { source: 'connected' as const, selection: 'group' as const, groupId: 'parent-pool', profileId: 'current-member' }
        : { source: 'connected' as const, selection: 'profile' as const, profileId: 'parent-selected' },
    } };
    const explicit = { v: 2 as const, bindingsByServiceId: choice === 'native' ? {} : {
      'acme.auth/subscription': { source: 'connected' as const, selection: 'profile' as const, profileId: 'explicit-child' },
    } };
    const target = { kind: 'agent' as const, identity: { pluginId: 'acme.agents', localId: choice === 'otherAgent' ? 'other' : 'reviewer' } };
    let launched: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0] | undefined;
    const executor = createActionExecutor({ sessionSpawnNew: async input => {
      launched = input;
      return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
    } } satisfies Partial<ActionExecutorDeps>);
    const result = await executor.execute('session.spawn_new', { ...canonicalInput, agentTarget: target,
      ...(choice === 'explicit' || choice === 'native' ? { connectedServices: explicit } : {}),
    }, { surface: 'agent', authority: 'account_automation', serverId: 'server-1', runtimeAccountId: 'account-1',
      defaultSessionId: 'parent-session', actionCaller: agentStartContext.caller,
      agentStartContext: { ...agentStartContext, baseline: { ...agentStartContext.baseline,
        machineId: choice === 'otherMachine' ? 'other-machine' : canonicalInput.executionTarget.machineId, configuration: {
        agentTarget: { ...target, identity: { ...target.identity, localId: 'reviewer' } },
        connectedServices: choice === 'inheritedNative' ? null : inherited,
      } } }, callerPermissionMode: 'default',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      sessionInputSource: { sourceSessionId: 'parent-session', sourceTurnId: 'parent-turn-1', via: 'action' },
      sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(launched?.connectedServices).toEqual(choice === 'pool' ? { v: 2, bindingsByServiceId: {
      'acme.auth/subscription': { source: 'connected', selection: 'group', groupId: 'parent-pool' },
    } } : choice === 'inheritedNative' ? { v: 2, bindingsByServiceId: {} } : choice === 'omitted' ? inherited
      : choice === 'otherAgent' || choice === 'otherMachine' ? undefined : explicit);
  });

  it.each(['reviewer', 'other'] as const)('opens the Preset a Session child takes over from its parent (%s Agent)', async localId => {
    const profileId = 'parent-preset';
    const envVarRequirements = [{ name: 'REVIEW_KEY', kind: 'secret' as const, required: false }];
    const row = { revision: 1, record: ProfileRecordV1Schema.parse({ v: 1, id: profileId, enabled: true,
      secretBindings: { REVIEW_KEY: 'review-secret' },
      definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: profileId,
        name: 'Parent', createdAt: 1, updatedAt: 1, envVarRequirements } } }) };
    const target = { kind: 'agent' as const, identity: { pluginId: 'acme.agents', localId } };
    const sessionSpawnNew = vi.fn<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>(async () => ({
      type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
    }));
    const executor = createActionExecutor({ sessionSpawnNew,
      profileActionExecute: createProfileActionExecuteV1({ operations: createProfileOperations({
        readCatalog: () => ({ status: 'ready', source: 'destination', authority: 'active', control: null,
          controlRevision: 'absent', referenceGuardRevision: 1, diagnostics: [], records: [row] }),
        writeRecord: async () => { throw new Error('Unexpected Profile write'); },
        deleteRecord: async () => { throw new Error('Unexpected Profile deletion'); },
      }) }) } satisfies Partial<ActionExecutorDeps>);
    const result = await executor.execute('session.spawn_new', { ...canonicalInput, agentTarget: target }, {
      surface: 'agent', authority: 'account_automation', serverId: 'server-1', runtimeAccountId: 'account-1',
      defaultSessionId: 'parent-session', actionCaller: agentStartContext.caller,
      agentStartContext: { ...agentStartContext, baseline: { ...agentStartContext.baseline,
        machineId: canonicalInput.executionTarget.machineId, configuration: {
          agentTarget: { ...target, identity: { ...target.identity, localId: 'reviewer' } }, profileId } } },
      callerPermissionMode: 'default',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      sessionInputSource: { sourceSessionId: 'parent-session', sourceTurnId: 'parent-turn-1', via: 'action' },
      sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    const [input] = sessionSpawnNew.mock.calls[0]!;
    expect(input.profileId).toBe(localId === 'reviewer' ? profileId : undefined);
    if (localId === 'reviewer') expect(JSON.stringify(input.context?.admittedPresetSecretBindingsV1)).toContain('review-secret');
    else expect(input.context?.admittedPresetSecretBindingsV1).toBeUndefined();
  });

  it('carries attestation only for the host-stamped plugin spawn caller', async () => {
    const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>(async () => ({
      type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
    }));
    const executor = createActionExecutor({ sessionSpawnNew } as unknown as ActionExecutorDeps);
    expect(await executor.execute('session.spawn_new', { ...canonicalInput, attestedContext }, {
      surface: 'plugin', authority: 'account_automation',
      actionCaller: { kind: 'plugin', pluginId: 'happier.channels' },
    })).toMatchObject({ ok: true });
    expect(sessionSpawnNew.mock.calls[0]?.[0]).toMatchObject({ attestedContext });
  });

  it.each(['ui', 'agent', 'mcp', 'cli', 'api', 'plugin'] as const)(
    'refuses attestation from an unstamped %s caller before spawn', async (surface) => {
      const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>();
      const executor = createActionExecutor({ sessionSpawnNew } as unknown as ActionExecutorDeps);
      // Plugin provenance is required at public ingress, before attestation admission.
      const errorCode = surface === 'plugin' ? 'plugin_action_caller_required' : 'session_attested_context_forbidden';
      expect(await executor.execute('session.spawn_new', { ...canonicalInput, attestedContext }, {
        surface, authority: 'present_user', actionCaller: { kind: 'host' },
      })).toEqual({ ok: false, errorCode, error: errorCode });
      expect(sessionSpawnNew).not.toHaveBeenCalled();
    },
  );

  it('opens a deferred Workflow Preset before using its fallback Session Agent', async () => {
    const claude = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
    const claudeKey = buildBackendTargetKeyV2(claude);
    const sessionSpawnNew = vi.fn<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>(async () => ({
      type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
    }));
    const executor = createActionExecutor({
      sessionSpawnNew,
      readSessionStartAgentRouting: key => key === claudeKey ? { key, target: claude } : readSessionStartAgentRouting(key),
      profileActionExecute: async () => ({ ok: true, result: { status: 'present', location: { kind: 'builtin' }, profile: {
        v: SESSION_PRESET_BODY_VERSION, id: 'later', name: 'Later', enabled: true,
        createdAt: 1, updatedAt: 1, preferredAgentTargetKey: claudeKey,
      } } }),
    });
    const context = {
      surface: 'agent', authority: 'account_automation', serverId: 'server-1',
      actionCaller: { kind: 'workflowRun', runId: 'workflow-run', authorization: {
        principal: { kind: 'host' }, admittedPermissionCeiling: 'default',
      } },
      executionRunWorkflowRunId: 'workflow-run', agentStartWorkDepth: 0, callerPermissionMode: 'default',
      workflowAgentDefault: { actionId: 'session.spawn_new', fields: ['agentTarget'] },
    } as const;

    const result = await executor.execute('session.spawn_new', { ...canonicalInput, profileId: 'later' }, context);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(sessionSpawnNew.mock.calls[0]?.[0].admittedInput?.agentTarget).toEqual(claude);
  });

  it('refuses API-token attestation even with a valid spawn grant', async () => {
    const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>();
    const executor = createActionExecutor({ sessionSpawnNew } as unknown as ActionExecutorDeps);
    const result = await executor.execute('session.spawn_new', { ...canonicalInput, attestedContext }, {
      ...createExternalSpawnApprovalContext('attestation-spoof'),
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'session_attested_context_forbidden' });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it.each([
    { roleId: 'orchestrator', ref: 'builtin:plan-with-a-panel', events: ['sessionStarted'], inputs: { request: 'Plan the issue with a panel before implementing it.' } },
    { roleId: 'builder', ref: 'builtin:review-and-converge', events: ['parentTurnCompleted'], inputs: {} },
  ])('admits an Agent-created $roleId with its inherited $ref trigger', async ({ roleId, ref, events, inputs }) => {
    // Native Session creation is the system boundary; Action parsing, role and Agent admission remain real.
    const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>(async () => ({
      type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
    }));
    const executor = createActionExecutor({ sessionSpawnNew, readSessionStartAgentRouting } as unknown as ActionExecutorDeps);
    const initialTriggers = [{
      target: { kind: 'workflow', ref },
      trigger: { kind: 'sessionLifecycle', enabled: true, events, policy: { kind: 'firstMatch' } },
      inputs,
      onComplete: { kind: 'originating_session' },
    }];
    const result = await executor.execute('session.spawn_new', {
      ...canonicalInput, roleId, initialTriggers,
    }, {
      surface: 'agent', authority: 'account_automation',
      serverId: 'server-1', runtimeAccountId: 'account-1', defaultSessionId: 'parent-session',
      agentStartContext: { ...agentStartContext, roles: {
        [roleId]: { roleId, name: roleId, instructions: roleInstructionsFromTextV1('Complete the brief.'),
          engine: { agentTargetKey: buildBackendTargetKeyV2(canonicalInput.agentTarget) },
          runsAs: { kind: 'session' }, workspaceWrites: 'deny', secondOpinion: 'off', enabled: true },
      } }, callerPermissionMode: 'yolo',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
      sessionInputSource: { sourceSessionId: 'parent-session', sourceTurnId: 'parent-turn-1', via: 'action' },
      sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'pending', outcome: 'accepted' } });
    expect(sessionSpawnNew.mock.calls[0]?.[0]).toMatchObject({
      roleId, initialTriggers, manager: { sessionId: 'parent-session' },
    });
    expect(sessionSpawnNew.mock.calls[0]?.[0].initialTriggers?.[0]?.inputs).not.toHaveProperty('engines');
  });

  it.each([{ FEATURE_FLAG: 'enabled' }, {}])('refuses the environment policy before approval or native spawn: %j', async (environmentVariables) => {
    // Approval storage and native Session creation are genuine system boundaries.
    const approvalsCreate = vi.fn();
    const sessionSpawnNew = vi.fn();
    // Unused transport dependencies are omitted: policy rejection precedes every effect.
    const executor = createActionExecutor({ approvalsCreate, sessionSpawnNew, readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.spawn_new': { approvalRequiredSurfaces: [context.surface] } } }) } as unknown as ActionExecutorDeps);
    expect(await executor.execute('session.spawn_new', { ...canonicalInput, environmentVariables }, {
      surface: 'agent', defaultSessionId: 'parent-session', agentStartContext,
      callerPermissionMode: 'yolo',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
      sessionInputSource: { sourceSessionId: 'parent-session', sourceTurnId: 'parent-turn-1', via: 'action' },
      sessionAgentSpawnPolicyV1: { ...DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, allowEnvironmentVariables: false },
    })).toMatchObject({ ok: false, errorCode: 'policy_denied_field',
      details: { code: 'policy_denied_field', field: 'environmentVariables' } });
    expect(approvalsCreate).not.toHaveBeenCalled();
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it.each([['a Role created since then', true], ['a Role that is still missing', false]] as const)(
    'reads the Role list again when an Agent starts %s', async (_case, created) => {
      const builder: ResolvedRolesSnapshotV1[string] = { roleId: 'builder', name: 'Builder',
        instructions: roleInstructionsFromTextV1('Build it'), engine: { agentTargetKey: buildBackendTargetKeyV2(canonicalInput.agentTarget) },
        runsAs: { kind: 'session' }, workspaceWrites: 'allow', secondOpinion: 'encouraged', enabled: true };
      const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>(async () => ({ type: 'pending' as const,
        retryWithSameCreationKey: true as const, outcome: 'accepted' as const }));
      const executor = createActionExecutor({ sessionSpawnNew, readSessionStartAgentRouting,
        resolveAgentStartContext: async () => ({ ...agentStartContext, roles: created ? { builder } : {} }),
      } as unknown as ActionExecutorDeps);
      const started = await executor.execute('session.spawn_new', { ...canonicalInput, roleId: 'builder' }, {
        surface: 'agent', authority: 'account_automation', actionCaller: agentStartContext.caller,
        serverId: 'server-1', runtimeAccountId: 'account-1', defaultSessionId: 'parent-session', agentStartContext,
        callerPermissionMode: 'yolo',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
        sessionInputSource: { sourceSessionId: 'parent-session', sourceTurnId: 'parent-turn-1', via: 'action' },
        sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
      });
      if (created) {
        expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
        expect(sessionSpawnNew.mock.calls[0]?.[0]).toMatchObject({ initialSessionRolesV1: { roleId: 'builder' } });
      } else {
        expect(started).toMatchObject({ ok: false, errorCode: 'role_target_unavailable' });
        expect(sessionSpawnNew).not.toHaveBeenCalled();
      }
    });

  it('snapshots the host-resolved complete roles and notes without inheriting the lead role selection', async () => {
    const roles: ResolvedRolesSnapshotV1 = {
      builder: { roleId: 'builder', name: 'Builder', instructions: roleInstructionsFromTextV1('Resolved project and Account instructions'),
        engine: { agentTargetKey: 'agent:codex', modelId: 'worker-model', effort: 'high' },
        runsAs: { kind: 'session' }, workspaceWrites: 'allow', secondOpinion: 'encouraged', enabled: true },
      orchestrator: { roleId: 'orchestrator', name: 'Orchestrator', instructions: roleInstructionsFromTextV1('Lead only'),
        engine: { agentTargetKey: 'agent:codex' }, runsAs: { kind: 'session' },
        workspaceWrites: 'deny', secondOpinion: 'off', enabled: true },
    };
    const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>(async () => ({ type: 'pending' as const,
      retryWithSameCreationKey: true as const, outcome: 'accepted' as const }));
    // A plugin's Role start opens the saved Role first, as a person's does.
    const { roleId: _roleId, ...savedBuilder } = roles.builder!;
    const executor = createActionExecutor({ sessionSpawnNew, readSessionStartAgentRouting,
      roleActionExecute: async () => ({ roleId: 'builder', role: savedBuilder, shared: false, viewOnly: false, migratedFromV0_2: false }),
    } as unknown as ActionExecutorDeps);
    const context = {
      surface: 'plugin' as const,
      actionCaller: { kind: 'plugin' as const, pluginId: 'plugin.example', contributionLocalId: 'feature-a' },
      defaultSessionId: 'parent-session',
      agentStartContext: { ...agentStartContext, roles },
      sessionRoleConfiguration: { sessionRoles: {}, overrides: {}, notes: 'Finish the bounded worker task' },
    };

    const started = await executor.execute('session.spawn_new', { ...canonicalInput, roleId: 'builder' }, context);
    expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
    expect(sessionSpawnNew.mock.calls[0]?.[0]).toMatchObject({ initialSessionRolesV1: {
      roleId: 'builder', inheritedFrom: 'parent-session', overrides: {}, sessionRoles: roles,
      notes: 'Finish the bounded worker task',
    } });
    expect(sessionSpawnNew.mock.calls[0]?.[0].initialSessionRolesV1).not.toHaveProperty('memoryDocRef');
    roles.builder!.instructions = roleInstructionsFromTextV1('A later edit');
    expect(sessionSpawnNew.mock.calls[0]?.[0].initialSessionRolesV1?.sessionRoles.builder?.instructions)
      .toEqual(roleInstructionsFromTextV1('Resolved project and Account instructions'));

    expect((await executor.execute('session.spawn_new', canonicalInput, context)).ok).toBe(true);
    expect(sessionSpawnNew.mock.calls[1]?.[0].initialSessionRolesV1).not.toHaveProperty('roleId');
  });

  it('rejects a caller-supplied role snapshot before spawn dispatch', async () => {
    const sessionSpawnNew = vi.fn();
    const executor = createActionExecutor({ sessionSpawnNew } as unknown as ActionExecutorDeps);
    const result = await executor.execute('session.spawn_new', {
      ...canonicalInput, initialSessionRolesV1: { overrides: {}, sessionRoles: {}, notes: 'forged' },
    }, { surface: 'plugin', actionCaller: { kind: 'plugin', pluginId: 'plugin.example', contributionLocalId: 'feature-a' } });
    expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it('signs the exact materialized API spawn input persisted for deferred replay', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'approval-api-spawn' }));
    const signExternalActionApprovalInput = vi.fn(() => 'a'.repeat(4_412));
    const executor = createActionExecutor({
      approvalsCreate,
      sessionSpawnNew: vi.fn(),
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.spawn_new': { approvalRequiredSurfaces: [context.surface] } } }),
    } as unknown as ActionExecutorDeps);
    const { creationKey: _creationKey, ...input } = apiSpawnInput;
    const target = { kind: 'machine' as const, machineId: 'machine-1' };

    const result = await executor.execute('session.spawn_new', input, {
      surface: 'api',
      authority: 'account_automation',
      serverId: 'server-1',
      actionRequestId: 'spawn-request-1',
      actionCaller: { kind: 'host' },
      externalActionCredential: {
        accountId: 'account-1',
        principalId: 'account-1',
        credentialId: '11111111-1111-4111-8111-111111111111',
        grant: API_TOKEN_FULL_GRANT_V1,
      },
      externalActionTarget: target,
      externalActionExecutionAuthorization: {
        v: 1,
        token: 'opaque-authorization',
        binding: {
          serverIdentityId: 'stable-home-1',
          accountId: 'account-1',
          principalId: 'account-1',
          credentialId: '11111111-1111-4111-8111-111111111111',
          grant: API_TOKEN_FULL_GRANT_V1,
          machineId: 'machine-1',
          custodianAccountId: 'account-1',
          installationId: 'installation-1',
          actionId: 'session.spawn_new',
          requestId: 'spawn-request-1',
          requestEnvelopeDigest: 'a'.repeat(43),
          target,
        },
      },
      signExternalActionApprovalInput,
    });
    expect(result).toEqual({
      ok: true,
      result: {
        kind: 'approval_request_created',
        artifactId: 'approval-api-spawn',
        actionId: 'session.spawn_new',
      },
    });

    const persistedRequest = approvalsCreate.mock.calls[0]?.[0].request;
    expect(persistedRequest.actionArgs).toMatchObject({
      creationKey: 'action-request:spawn-request-1',
    });
    expect(signExternalActionApprovalInput).toHaveBeenCalledWith(expect.objectContaining({
      actionId: 'session.spawn_new',
      input: persistedRequest.actionArgs,
    }));
  });

  it('tells the calling Agent why a second delegation at a work depth limit of one cannot start', async () => {
    const sessionSpawnNew = vi.fn();
    const caller = { ...agentStartContext.caller, starterDepth: 1 };
    const executor = createActionExecutor({
      sessionSpawnNew,
      resolveAgentStartContext: async () => ({ ...agentStartContext, caller, workDepthLimit: 1 }),
    });

    await expect(executor.execute('session.spawn_new', canonicalInput, {
      surface: 'agent',
      actionCaller: caller,
      defaultSessionId: caller.sessionId,
      callerPermissionMode: 'yolo',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
      sessionAgentSpawnPolicyV1: { ...DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, allowCustomDirectory: true },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'work_depth_exceeded',
      error: expect.stringMatching(/reached.*Work depth limit.*Settings › Subagents › Work depth/),
      details: { code: 'work_depth_exceeded' },
    });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it('enforces Home-admitted Machine reach before creating an Agent spawn approval artifact', async () => {
    const approvalsCreate = vi.fn();
    const sessionSpawnNew = vi.fn();
    const executor = createActionExecutor({
      approvalsCreate,
      sessionSpawnNew,
      resolveAgentStartContext: async () => agentStartContext,
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.spawn_new': { approvalRequiredSurfaces: [context.surface] } } }),
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('session.spawn_new', canonicalInput, {
      surface: 'agent',
      defaultSessionId: 'parent-session',
      callerPermissionMode: 'yolo',
      causalPermissionAuthority: {
        kind: 'admittedSessionInputV1',
        admittedPermissionCeiling: 'yolo',
      },
      sessionInputSource: {
        sourceSessionId: 'parent-session',
        sourceTurnId: 'parent-turn-1',
        via: 'action',
      },
      sessionAgentSpawnPolicyV1: {
        ...DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        allowCustomDirectory: true,
      },
      machineDriveReach: { kind: 'own_machine' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'machine_reach_denied',
      error: 'machine_reach_denied',
      details: { code: 'machine_reach_denied', machineId: 'machine-1', rule: { kind: 'own_machine' } },
    });
    expect(approvalsCreate).not.toHaveBeenCalled();
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it.each([undefined, 'read-only'] as const)('stores the effective mode in the Agent start approval when it asks for %s', async permissionMode => {
    const approvalsCreate = vi.fn(async ({ request }: { request: Record<string, unknown> }) => ({
      artifactId: 'approval-agent-spawn',
      request,
    }));
    const executor = createActionExecutor({
      approvalsCreate,
      sessionSpawnNew: vi.fn(),
      resolveAgentStartContext: async () => agentStartContext,
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.spawn_new': { approvalRequiredSurfaces: [context.surface] } } }),
    } as unknown as ActionExecutorDeps);

    await executor.execute('session.spawn_new', { ...canonicalInput, ...(permissionMode === undefined ? {} : { permissionMode }) }, {
      surface: 'agent',
      defaultSessionId: 'parent-session',
      callerPermissionMode: 'read-only',
      causalPermissionAuthority: {
        kind: 'admittedSessionInputV1',
        admittedPermissionCeiling: 'read-only',
      },
      sessionAgentSpawnPolicyV1: {
        v: 1,
        allowCustomDirectory: true,
        machineReach: { kind: 'any' },
        allowBackendTargetOverride: true,
        allowModelOverride: true,
        allowPermissionModeOverride: true,
        allowAgentModeOverride: true,
        allowConfigOptionOverrides: true,
        allowProfileOverride: true,
        allowConnectedServicesOverride: true,
        allowMcpSelectionOverride: true,
        allowTranscriptStorageOverride: true,
        permissionCeiling: 'read-only',
      },
    });

    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        actionArgs: expect.objectContaining({ permissionMode: 'read-only' }),
      }),
    }));
  });

  it('binds API session spawn placement only from host-stamped daemon context', async () => {
    const sessionSpawnNew = vi.fn(async () => ({
      type: 'pending' as const,
      retryWithSameCreationKey: true as const,
      outcome: 'accepted' as const,
    }));
    const executor = createActionExecutor({
      sessionSpawnNew,
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('session.spawn_new', apiSpawnInput, {
      surface: 'api',
      authority: 'present_user',
      actionCaller: { kind: 'host' },
      serverId: 'server-host',
      externalActionTarget: { kind: 'machine', machineId: 'machine-host' },
    })).resolves.toMatchObject({ ok: true });

    expect(sessionSpawnNew).toHaveBeenCalledWith(expect.objectContaining({
      executionTarget: { serverId: 'server-host', machineId: 'machine-host' },
    }));
  });

  it.each(['admitted', 'foreign'] as const)('handles the %s Home on an explicit Cloud API placement', async home => {
    const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>(async () => ({
      type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
    }));
    const executor = createActionExecutor({ sessionSpawnNew });
    const context = createExternalSpawnApprovalContext('cloud-spawn');
    const serverIdentityId = context.externalActionExecutionAuthorization.binding.serverIdentityId;
    const executionTarget = { serverId: home === 'admitted' ? serverIdentityId : 'foreign-home',
      machineId: context.externalActionTarget.machineId };

    const result = await executor.execute('session.spawn_new', {
      ...apiSpawnInput,
      executionTarget,
      directory: { kind: 'managed' },
      sessionPlacement: { kind: 'machine', target: executionTarget, projectFiles: { kind: 'none' } },
      initialInput: { text: 'Start in the saved environment' },
      configuration: {
        mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: null, updatedAtMs: 0 }, options: {},
        providerEnvironment: { selection: { savedEnvironmentId: 'saved-env' } },
      },
    }, { ...context, serverIdentityId });

    if (home === 'admitted') {
      expect(result).toMatchObject({ ok: true });
      expect(sessionSpawnNew).toHaveBeenCalledWith(expect.objectContaining({
        executionTarget,
        sessionPlacement: { kind: 'machine', target: executionTarget, projectFiles: { kind: 'none' } },
      }));
    } else {
      expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
      expect(sessionSpawnNew).not.toHaveBeenCalled();
    }
  });

  it.each(['verified Home', 'foreign Home', 'profile alias', 'foreign controller'] as const)(
    'binds an in-place API Workspace with %s to the admitted controller', async placementCase => {
      const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>(async () => ({
        type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
      }));
      const executor = createActionExecutor({ sessionSpawnNew });
      const context = createExternalSpawnApprovalContext('controller-workspace-spawn');
      const serverIdentityId = context.externalActionExecutionAuthorization.binding.serverIdentityId;
      const serverId = placementCase === 'foreign Home' ? 'foreign-home'
        : placementCase === 'profile alias' ? context.serverId : serverIdentityId;
      const machineId = placementCase === 'foreign controller' ? 'foreign-controller' : context.externalActionTarget.machineId;
      const executionTarget = { serverId, machineId };
      const sessionPlacement = {
        kind: 'in_place',
        workspace: {
          v: 2, kind: 'managed', serverId, workspaceId: '8188df43-cb6e-438a-86fe-b9b98b9be901',
          managedId: 'managed-1', controller: { machineId, installationId: 'installation-1' },
          rootPath: '/workspace/project',
        },
      } as const;

      const result = await executor.execute('session.spawn_new', {
        ...apiSpawnInput,
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        executionTarget,
        directory: { kind: 'managed' },
        sessionPlacement,
      }, { ...context, serverIdentityId });

      if (placementCase === 'verified Home') {
        expect(result).toMatchObject({ ok: true });
        expect(sessionSpawnNew).toHaveBeenCalledWith(expect.objectContaining({ executionTarget, sessionPlacement }));
      } else {
        expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
        expect(sessionSpawnNew).not.toHaveBeenCalled();
      }
    });

  it.each(['explicit', 'admitted'] as const)(
    'demands requester Account content for an in-place Workspace with an %s API target', targetSource => {
      const { externalActionTarget, externalActionExecutionAuthorization } = createExternalSpawnApprovalContext('controller-workspace-content');
      const serverId = externalActionExecutionAuthorization.binding.serverIdentityId;
      const machineId = externalActionTarget.machineId;
      const input = {
        ...apiSpawnInput,
        ...(targetSource === 'explicit' ? { executionTarget: { serverId, machineId } } : {}),
        directory: { kind: 'path', path: '/workspace/project' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        sessionPlacement: {
          kind: 'in_place',
          agent: 'controller',
          workspace: {
            v: 2, kind: 'managed', serverId, workspaceId: '8188df43-cb6e-438a-86fe-b9b98b9be901',
            managedId: 'managed-1', controller: { machineId, installationId: 'installation-1' },
            rootPath: '/workspace/project',
          },
        },
      } as const;
      expect(PUBLIC_ACTION_INPUT_SCHEMAS['session.spawn_new'].safeParse(input)).toMatchObject({ success: true });
      expect(doesExternalActionConsumeRequesterAccountContentV1({
        actionId: 'session.spawn_new',
        target: externalActionTarget,
        input,
      })).toBe(true);
    });

  it('requests Account content for first delivery only in the opted-in caller’s own Account frame', () => {
    const { externalActionTarget } = createExternalSpawnApprovalContext('spawn-first-message');
    const demandFor = (text: string) => readExternalActionRequesterAccountContentDemandV1({
      actionId: 'session.spawn_new', target: externalActionTarget,
      input: { ...apiSpawnInput, initialInput: { text } },
    });
    const demand = demandFor('Start a review');
    expect(allowsApiTokenContentDelegation(demand, true)).toBe(true);
    expect(allowsApiTokenContentDelegation(demand, false)).toBe(false);
    expect(demandFor('TITLE: Review')).toBe(false);
  });

  it('does not demand requester Account content for an ordinary API spawn with an admitted target', () => {
    const { externalActionTarget } = createExternalSpawnApprovalContext('ordinary-spawn-content');
    expect(doesExternalActionConsumeRequesterAccountContentV1({
      actionId: 'session.spawn_new', target: externalActionTarget, input: apiSpawnInput,
    })).toBe(false);
  });

  it('rejects deterministic user Session identity without host-stamped present-user authority', async () => {
    const sessionSpawnNew = vi.fn();
    const executor = createActionExecutor({
      sessionSpawnNew,
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('session.spawn_new', apiSpawnInput, {
      surface: 'api',
      actionCaller: { kind: 'host' },
      serverId: 'server-host',
      externalActionTarget: { kind: 'machine', machineId: 'machine-host' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it('derives deterministic Account-automation Session identity only from a verified API principal', async () => {
    const sessionSpawnNew = vi.fn(async () => ({
      type: 'pending' as const,
      retryWithSameCreationKey: true as const,
      outcome: 'accepted' as const,
    }));
    const executor = createActionExecutor({
      sessionSpawnNew,
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('session.spawn_new', apiSpawnInput, {
      surface: 'api',
      authority: 'account_automation',
      actionCaller: { kind: 'host' },
      serverId: 'server-host',
      externalActionTarget: { kind: 'machine', machineId: 'machine-host' },
      externalActionCredential: {
        accountId: 'account-1',
        principalId: 'principal-1',
        credentialId: 'credential-1',
        grant: API_TOKEN_FULL_GRANT_V1,
      },
    })).resolves.toMatchObject({ ok: true });

    expect(sessionSpawnNew).toHaveBeenCalledWith(expect.objectContaining({
      sessionCreationTag: deriveSessionCreationTagV1({
        callerCreationNamespace: 'api-principal:account-1:principal-1',
        creationKey: apiSpawnInput.creationKey,
      }),
    }));
  });

  it('fails deterministic Account-automation Session spawn closed without verified API principal identity', async () => {
    const sessionSpawnNew = vi.fn();
    const executor = createActionExecutor({
      sessionSpawnNew,
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('session.spawn_new', apiSpawnInput, {
      surface: 'api',
      authority: 'account_automation',
      actionCaller: { kind: 'host' },
      serverId: 'server-host',
      externalActionTarget: { kind: 'machine', machineId: 'machine-host' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    await expect(executor.execute('session.spawn_new', apiSpawnInput, {
      surface: 'api',
      authority: 'account_automation',
      actionCaller: { kind: 'host' },
      serverId: 'server-host',
      externalActionTarget: { kind: 'machine', machineId: 'machine-host' },
      externalActionCredential: {
        accountId: 'account-1',
        principalId: '',
        credentialId: 'credential-1',
        grant: API_TOKEN_FULL_GRANT_V1,
      },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it.each(['voice', 'cli'] as const)('binds host %s creation retries to the admitted Home and Account without promoting authority', async (surface) => {
    const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>(async () => ({
      type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
    }));
    const executor = createActionExecutor({ sessionSpawnNew } as unknown as ActionExecutorDeps);
    const context = {
      surface, authority: 'account_automation' as const,
      serverId: 'server-1', runtimeAccountId: 'account-1',
      actionRequestId: 'host-request-1',
    };
    const { creationKey: _creationKey, ...input } = canonicalInput;
    for (const scope of [context, { ...context, actionCaller: { kind: 'host' as const } },
      { ...context, runtimeAccountId: 'account-2' }, { ...context, serverId: 'server-2' }]) {
      const executionTarget = { ...input.executionTarget, serverId: scope.serverId };
      expect(await executor.execute('session.spawn_new', { ...input, executionTarget }, scope)).toMatchObject({ ok: true });
    }
    expect(await executor.execute('session.spawn_new', input, { ...context, serverId: 'server-2' }))
      .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
    const args = sessionSpawnNew.mock.calls.map(([args]) => args);
    expect(args).toHaveLength(4);
    expect(args[0]?.sessionCreationTag).toBe(deriveSessionCreationTagV1({
      callerCreationNamespace: JSON.stringify([surface, 'server-1', 'account-1']),
      creationKey: 'action-request:host-request-1',
    }));
    expect(args[1]?.sessionCreationTag).toBe(args[0]?.sessionCreationTag);
    expect(new Set(args.map((args) => args.sessionCreationTag)).size).toBe(3);
    expect(args.every((args) => args.context?.authority === 'account_automation')).toBe(true);
  });

  it('creates the exact Session named by a verified first input from the person’s CLI', async () => {
    const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>(async () => ({
      type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
    }));
    const executor = createActionExecutor({ sessionSpawnNew });
    const target = { kind: 'machine' as const, machineId: canonicalInput.executionTarget.machineId };
    const context = {
      surface: 'cli' as const, authority: 'account_automation' as const,
      serverId: 'server-1', runtimeAccountId: 'account-1', actionRequestId: 'signed-cli-start',
      externalActionTarget: target,
    };
    const input = { ...canonicalInput, permissionMode: 'default', initialInput: { text: 'Start a review' } };
    const signedCreationTag = deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: input.creationKey });
    const binding = {
      serverIdentityId: 'server-1', accountId: 'account-1', custodianAccountId: 'account-1',
      authentication: { kind: 'terminal' as const, tokenEpoch: 1 }, accountEncryptionMode: 'e2ee' as const,
      machineId: target.machineId, installationId: 'installation-1', actionId: 'session.spawn_new' as const,
      requestId: context.actionRequestId, requestEnvelopeDigest: 'a'.repeat(43), target,
    };
    const cliCreationTag = deriveSessionCreationTagV1({
      callerCreationNamespace: JSON.stringify(['cli', 'server-1', 'account-1']), creationKey: input.creationKey,
    });
    const proof = { verifiedPresentSessionSpawnCreationTag: signedCreationTag };
    for (const [actionRequestId, signedProof, expectedTag] of [
      [context.actionRequestId, {}, cliCreationTag],
      ['derived-child-request', proof, cliCreationTag],
      [context.actionRequestId, proof, signedCreationTag],
    ] as const) {
      const result = await executor.execute('session.spawn_new', input, {
        ...context, actionRequestId,
        externalActionExecutionAuthorization: { v: 1, token: 'home-signed-start', binding: { ...binding, ...signedProof } },
      });
      expect(result).toMatchObject({ ok: true });
      expect(sessionSpawnNew).toHaveBeenLastCalledWith(expect.objectContaining({ sessionCreationTag: expectedTag,
        context: expect.objectContaining({ authority: 'account_automation' }) }));
    }
  });

  it.each((['voice', 'cli'] as const).flatMap((surface) => [
    { surface, serverId: 'server-1' },
    { surface, runtimeAccountId: 'account-1' },
    { surface, serverId: 'server-1', runtimeAccountId: 'account-1', authority: undefined },
  ]))('refuses host creation with incomplete admitted scope: %j', async (scope) => {
    const sessionSpawnNew = vi.fn();
    const executor = createActionExecutor({ sessionSpawnNew } as unknown as ActionExecutorDeps);
    expect(await executor.execute('session.spawn_new', canonicalInput, {
      authority: 'account_automation', actionCaller: { kind: 'host' }, ...scope,
    })).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it.each(['voice', 'cli'] as const)('retains required approval for a scoped host %s creation', async (surface) => {
    const sessionSpawnNew = vi.fn();
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'voice-spawn-approval' }));
    const executor = createActionExecutor({ sessionSpawnNew, approvalsCreate, readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.spawn_new': { approvalRequiredSurfaces: [context.surface] } } }) } as unknown as ActionExecutorDeps);
    expect(await executor.execute('session.spawn_new', canonicalInput, {
      surface, authority: 'account_automation', actionCaller: { kind: 'host' },
      serverId: 'server-1', runtimeAccountId: 'account-1',
    })).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'voice-spawn-approval' } });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it.each([
    ['missing target', {}],
    ['Session target', { externalActionTarget: { kind: 'session' as const, sessionId: 'session-1' } }],
  ])('rejects API session spawn with a %s before creating a Session', async (_name, targetContext) => {
    const sessionSpawnNew = vi.fn();
    const executor = createActionExecutor({
      sessionSpawnNew,
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('session.spawn_new', apiSpawnInput, {
      surface: 'api',
      authority: 'present_user',
      actionCaller: { kind: 'host' },
      serverId: 'server-host',
      ...targetContext,
    })).resolves.toEqual({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });

    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it('persists and replays the host-bound canonical target for an API spawn approval', async () => {
    const sessionSpawnNew = vi.fn(async () => ({
      type: 'pending' as const,
      retryWithSameCreationKey: true as const,
      outcome: 'accepted' as const,
    }));
    let persistedApproval: unknown = null;
    const approvalsCreate = vi.fn(async ({ request }: Readonly<{ request: unknown }>) => {
      persistedApproval = request;
      return { artifactId: 'approval-api-spawn-1' };
    });
    const approvalsGet = vi.fn(async () => persistedApproval);
    const approvalsUpdate = vi.fn(async ({ request }: Readonly<{ request: unknown }>) => {
      persistedApproval = request;
      return { ok: true as const };
    });
    const executor = createActionExecutor({
      sessionSpawnNew,
      approvalsCreate,
      approvalsGet,
      approvalsUpdate,
      isApprovalExecutionOriginCurrent: async () => true,
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.spawn_new': { approvalRequiredSurfaces: ['api'] } } }),
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute(
      'session.spawn_new',
      apiSpawnInput,
      createExternalSpawnApprovalContext('api-spawn-approval-1'),
    )).resolves.toMatchObject({
      ok: true,
      result: { kind: 'approval_request_created', artifactId: 'approval-api-spawn-1' },
    });
    expect(persistedApproval).toMatchObject({
      actionId: 'session.spawn_new',
      actionArgs: expect.objectContaining({
        executionTarget: { serverId: 'server-host', machineId: 'machine-host' },
      }),
    });

    await expect(executor.execute('approval.request.decide', {
      artifactId: 'approval-api-spawn-1',
      decision: 'approve',
    }, { surface: 'cli', authority: 'present_user' })).resolves.toMatchObject({ ok: true });
    expect(sessionSpawnNew).toHaveBeenCalledWith(expect.objectContaining({
      executionTarget: { serverId: 'server-host', machineId: 'machine-host' },
    }));
  });

  it('replays an API spawn approval when its creation identity came from the host request id', async () => {
    const sessionSpawnNew = vi.fn(async () => ({
      type: 'pending' as const,
      retryWithSameCreationKey: true as const,
      outcome: 'accepted' as const,
    }));
    let persistedApproval: Record<string, unknown> | null = null;
    const approvalsCreate = vi.fn(async ({ request }: Readonly<{ request: Record<string, unknown> }>) => {
      persistedApproval = request;
      return { artifactId: 'approval-api-request-id-spawn-1' };
    });
    const approvalsGet = vi.fn(async () => persistedApproval);
    const approvalsUpdate = vi.fn(async ({ request }: Readonly<{ request: Record<string, unknown> }>) => {
      persistedApproval = request;
      return { ok: true as const };
    });
    const executor = createActionExecutor({
      sessionSpawnNew,
      approvalsCreate,
      approvalsGet,
      approvalsUpdate,
      isApprovalExecutionOriginCurrent: async () => true,
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.spawn_new': { approvalRequiredSurfaces: ['api'] } } }),
    } as unknown as ActionExecutorDeps);
    const { creationKey: _creationKey, ...apiInputWithoutCreationKey } = apiSpawnInput;

    await expect(executor.execute(
      'session.spawn_new',
      apiInputWithoutCreationKey,
      createExternalSpawnApprovalContext('api-request-identity-7'),
    )).resolves.toMatchObject({
      ok: true,
      result: { kind: 'approval_request_created', artifactId: 'approval-api-request-id-spawn-1' },
    });

    await expect(executor.execute('approval.request.decide', {
      artifactId: 'approval-api-request-id-spawn-1',
      decision: 'approve',
    }, { surface: 'cli', authority: 'present_user' })).resolves.toMatchObject({
      ok: true,
      result: { status: 'executed', execution: { ok: true } },
    });

    expect(persistedApproval).toMatchObject({
      actionArgs: expect.objectContaining({
        creationKey: 'action-request:api-request-identity-7',
        executionTarget: { serverId: 'server-host', machineId: 'machine-host' },
      }),
      status: 'executed',
    });
    expect(sessionSpawnNew).toHaveBeenCalledWith(expect.objectContaining({
      creationKey: 'action-request:api-request-identity-7',
      executionTarget: { serverId: 'server-host', machineId: 'machine-host' },
    }));
  });

  it('replays a manually-created spawn approval with its host request identity', async () => {
    const sessionSpawnNew = vi.fn(async () => ({
      type: 'pending' as const,
      retryWithSameCreationKey: true as const,
      outcome: 'accepted' as const,
    }));
    let persistedApproval: Record<string, unknown> | null = null;
    const approvalsCreate = vi.fn(async ({ request }: Readonly<{ request: Record<string, unknown> }>) => {
      persistedApproval = request;
      return { artifactId: 'approval-manual-request-id-spawn-1' };
    });
    const approvalsGet = vi.fn(async () => persistedApproval);
    const approvalsUpdate = vi.fn(async ({ request }: Readonly<{ request: Record<string, unknown> }>) => {
      persistedApproval = request;
      return { ok: true as const };
    });
    const executor = createActionExecutor({
      sessionSpawnNew,
      approvalsCreate,
      approvalsGet,
      approvalsUpdate,
      isApprovalExecutionOriginCurrent: async () => true,
    } as unknown as ActionExecutorDeps);
    const { creationKey: _creationKey, ...inputWithoutCreationKey } = canonicalInput;

    await expect(executor.execute('approval.request.create', {
      actionId: 'session.spawn_new',
      actionArgs: inputWithoutCreationKey,
      summary: 'Create a session',
      createdBy: { surface: 'system' },
    }, {
      surface: 'cli',
      authority: 'present_user',
      actionRequestId: 'manual-request-identity-7',
    })).resolves.toMatchObject({ ok: true });

    await expect(executor.execute('approval.request.decide', {
      artifactId: 'approval-manual-request-id-spawn-1',
      decision: 'approve',
    }, { surface: 'cli', authority: 'present_user' })).resolves.toMatchObject({
      ok: true,
      result: { status: 'executed', execution: { ok: true } },
    });

    expect(persistedApproval).toMatchObject({
      actionArgs: expect.objectContaining({
        creationKey: 'action-request:manual-request-identity-7',
        executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
      }),
      status: 'executed',
    });
    expect(sessionSpawnNew).toHaveBeenCalledWith(expect.objectContaining({
      creationKey: 'action-request:manual-request-identity-7',
    }));
  });

  it('projects compact spawn input schemas and hints when API callers discover Action specs', async () => {
    const executor = createActionExecutor({
    } as unknown as ActionExecutorDeps);
    const context = {
      surface: 'api' as const,
      authority: 'account_automation' as const,
      actionCaller: { kind: 'host' as const },
    };

    const getResult = await executor.execute('action.spec.get', {
      id: 'session.spawn_new',
    }, context);
    const searchResult = await executor.execute('action.spec.search', {
      query: 'session.spawn_new',
      limit: 1,
    }, context);

    expect(getResult, JSON.stringify(getResult)).toMatchObject({
      ok: true,
      result: {
        actionSpec: {
          kindVersion: 1,
          inputHints: {
            fields: expect.arrayContaining([
              expect.objectContaining({ path: 'directory' }),
            ]),
          },
        },
      },
    });
    if (!getResult.ok) throw new Error('Action discovery failed');
    const { actionSpec: definition } = z.object({ actionSpec: ActionDefinitionV1Schema }).parse(getResult.result);
    const validate = compileActionInputJsonSchema(definition.inputSchema);
    expect(validate(apiSpawnInput)).toBe(true);
    expect(validate({ ...apiSpawnInput, directory: { kind: 'managed' } })).toBe(true);
    expect(validate({ ...apiSpawnInput, directory: { kind: 'path', path: '' } })).toBe(false);
    expect(validate({ ...apiSpawnInput, directory: { kind: 'unknown' } })).toBe(false);
    // Machine API callers may leave executionTarget for the stamp or supply the canonical shape.
    expect(validate({ ...apiSpawnInput, executionTarget: canonicalInput.executionTarget })).toBe(true);
    expect(validate({ ...apiSpawnInput, executionTarget: { serverId: 'server-1' } })).toBe(false);

    const homeInput = {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.cursor', localId: 'cursor' } },
      directory: { kind: 'managed' },
      sessionPlacement: { kind: 'home' },
      configuration: {
        mode: { value: null, updatedAtMs: 0 },
        model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: null, updatedAtMs: 0 },
        options: {},
        providerEnvironment: { selection: { savedEnvironmentId: 'repo-fixture' } },
      },
      initialInput: { text: 'Write a short README' },
    };
    expect(validate(homeInput)).toBe(true);
    expect(validate({ ...homeInput, executionTarget: canonicalInput.executionTarget })).toBe(false);
    expect(getResult).not.toMatchObject({
      result: {
        actionSpec: {
          inputHints: {
            fields: expect.arrayContaining([
              expect.objectContaining({ path: 'executionTarget.serverId' }),
            ]),
          },
        },
      },
    });
    expect(getResult).not.toMatchObject({
      result: {
        actionSpec: {
          inputHints: {
            fields: expect.arrayContaining([
              expect.objectContaining({ path: 'executionTarget.machineId' }),
            ]),
          },
        },
      },
    });
    expect(searchResult).toMatchObject({
      ok: true,
      result: {
        actionSpecs: [expect.objectContaining({
          id: 'session.spawn_new',
          inputHints: expect.objectContaining({
            fields: expect.arrayContaining([
              expect.objectContaining({ path: 'directory' }),
            ]),
          }),
        })],
      },
    });
    expect(searchResult).not.toMatchObject({
      result: {
        actionSpecs: [expect.objectContaining({
          id: 'session.spawn_new',
          inputHints: {
            fields: expect.arrayContaining([
              expect.objectContaining({ path: 'executionTarget.serverId' }),
            ]),
          },
        })],
      },
    });
    expect(searchResult).not.toMatchObject({
      result: {
        actionSpecs: [expect.objectContaining({
          id: 'session.spawn_new',
          inputHints: {
            fields: expect.arrayContaining([
              expect.objectContaining({ path: 'executionTarget.machineId' }),
            ]),
          },
        })],
      },
    });
  });

  it('host-stamps plugin creation identity without applying an external Channel profile', async () => {
    const sessionSpawnNew = vi.fn(async () => ({
      type: 'pending' as const,
      retryWithSameCreationKey: true as const,
      outcome: 'accepted' as const,
    }));
    const executor = createActionExecutor({ sessionSpawnNew } as unknown as ActionExecutorDeps);

    const context = {
      surface: 'plugin',
      actionCaller: {
        kind: 'plugin',
        pluginId: 'plugin.example',
        contributionLocalId: 'feature-a',
      },
      actionRequestId: 'attempt-1',
    } as const;
    const result = await executor.execute('session.spawn_new', canonicalInput, context);

    expect(result).toEqual({
      ok: true,
      result: {
        type: 'pending',
        retryWithSameCreationKey: true,
        outcome: 'accepted',
      },
    });
    expect(sessionSpawnNew).toHaveBeenCalledWith(expect.objectContaining({
      ...canonicalBirthInput,
      approvalProfileId: undefined,
      admittedInput: canonicalBirthInput,
      creationKey: 'plugin-operation-7',
      sessionCreationTag: deriveSessionCreationTagV1({
        callerCreationNamespace: 'plugin:plugin.example',
        creationKey: 'plugin-operation-7',
      }),
      callerSurface: 'plugin',
      context: expect.objectContaining(context),
      invokeAgentReadinessAction: expect.any(Function),
      actionCaller: {
        kind: 'plugin',
        pluginId: 'plugin.example',
        contributionLocalId: 'feature-a',
      },
      actionRequestId: 'attempt-1',
    }));
  });

  it('uses the host-stamped Automation Run namespace without exposing it in Action input', async () => {
    const sessionSpawnNew = vi.fn(async () => ({
      type: 'pending' as const,
      retryWithSameCreationKey: true as const,
      outcome: 'accepted' as const,
    }));
    const executor = createActionExecutor({ sessionSpawnNew } as unknown as ActionExecutorDeps);

    await executor.execute('session.spawn_new', {
      ...canonicalInput,
      creationKey: 'automation-run:run-42',
    }, {
      surface: 'cli',
      actionCaller: {
        kind: 'automationRun',
        automationId: 'automation-7',
        runId: 'run-42',
        cause: { kind: 'manual', invokedAt: 1 },
      },
    });

    expect(sessionSpawnNew).toHaveBeenCalledWith(expect.objectContaining({
      creationKey: 'automation-run:run-42',
      sessionCreationTag: deriveSessionCreationTagV1({
        callerCreationNamespace: 'automation:automation-7',
        creationKey: 'automation-run:run-42',
      }),
      actionCaller: {
        kind: 'automationRun',
        automationId: 'automation-7',
        runId: 'run-42',
        cause: { kind: 'manual', invokedAt: 1 },
      },
    }));
  });

  it('rejects an Automation Run caller whose V2 creation key is not that Run', async () => {
    const sessionSpawnNew = vi.fn(async () => ({
      type: 'pending' as const,
      retryWithSameCreationKey: true as const,
      outcome: 'accepted' as const,
    }));
    const executor = createActionExecutor({ sessionSpawnNew } as unknown as ActionExecutorDeps);

    const result = await executor.execute('session.spawn_new', {
      ...canonicalInput,
      creationKey: 'automation-run:other-run',
    }, {
      surface: 'cli',
      actionCaller: {
        kind: 'automationRun',
        automationId: 'automation-7',
        runId: 'run-42',
        cause: { kind: 'manual', invokedAt: 1 },
      },
    });

    expect(result).toEqual({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it('derives a stable user creation key only from durable Action request identity', async () => {
    const sessionSpawnNew = vi.fn(async () => ({
      type: 'pending' as const,
      retryWithSameCreationKey: true as const,
      outcome: 'unknown' as const,
    }));
    const executor = createActionExecutor({ sessionSpawnNew } as unknown as ActionExecutorDeps);
    const { creationKey: _creationKey, ...withoutCreationKey } = canonicalInput;

    await executor.execute('session.spawn_new', withoutCreationKey, {
      surface: 'cli',
      authority: 'present_user',
      actionRequestId: 'request-9',
    });

    expect(sessionSpawnNew).toHaveBeenCalledWith(expect.objectContaining({
      creationKey: 'action-request:request-9',
      actionCaller: { kind: 'host' },
      sessionCreationTag: deriveSessionCreationTagV1({
        callerCreationNamespace: 'user',
        creationKey: 'action-request:request-9',
      }),
    }));
  });

  it('preserves a typed method-unavailable Session-spawn transport error', async () => {
    const sessionSpawnNew = vi.fn(async () => {
      throw new RpcError('RPC method not available', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE);
    });
    const executor = createActionExecutor({ sessionSpawnNew } as unknown as ActionExecutorDeps);

    const result = await executor.execute('session.spawn_new', canonicalInput, {
      surface: 'voice',
      authority: 'present_user',
    });

    expect(result).toEqual({
      ok: false,
      errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
      error: 'RPC method not available',
      failureCause: {
        errorClass: 'RpcError', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        httpStatus: null, phase: 'dispatch',
      },
    });
  });

  it.each([
    { tag: '  predecessor metadata label  ' },
    { codexBackendMode: 'acp' },
  ])('rejects live legacy spawn extras before Session birth or approval: %j', async legacyExtras => {
    const sessionSpawnNew = vi.fn(async () => ({
      type: 'pending' as const,
      retryWithSameCreationKey: true as const,
      outcome: 'accepted' as const,
    }));
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'must-not-create' }));
    const executor = createActionExecutor({ sessionSpawnNew, approvalsCreate,
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.spawn_new': { approvalRequiredSurfaces: [context.surface] } } }) } satisfies Partial<ActionExecutorDeps>);
    const { creationKey: _creationKey, ...inputWithoutCreationKey } = canonicalInput;

    const result = await executor.execute('session.spawn_new', {
      ...inputWithoutCreationKey,
      // `tag` is accepted only while replaying a provenance-bounded predecessor
      // approval artifact. It is never a live public Action field.
      ...legacyExtras,
    }, {
      surface: 'cli',
      authority: 'present_user',
      actionRequestId: 'legacy-request-7',
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
    expect(approvalsCreate).not.toHaveBeenCalled();
  });

  it('reads but never replays a provenance-pinned predecessor approval', async () => {
    const sessionSpawnNew = vi.fn(async () => ({
      type: 'pending' as const,
      retryWithSameCreationKey: true as const,
      outcome: 'accepted' as const,
    }));
    const predecessorActionArgs = {
      // Pinned predecessor artifact vocabulary: remote-dev@1649b084249241dd68806d5150f498e944632442.
      tag: 'predecessor metadata label',
      agentId: 'codex',
      modelId: 'gpt-5',
      directory: '/workspace/project',
      machineId: 'machine-1',
      prompt: 'Inspect this repository.',
    } as const;
    let persistedApproval: Record<string, unknown> = {
      v: 1,
      status: 'open',
      createdAtMs: 100,
      updatedAtMs: 100,
      createdBy: { surface: 'cli' },
      requestedSurface: 'cli',
      actionId: 'session.spawn_new',
      actionArgs: predecessorActionArgs,
      summary: 'Create session',
      serverId: 'server-1',
    };
    const approvalsGet = vi.fn(async () => persistedApproval);
    const approvalsUpdate = vi.fn(async ({ request }: { request: Record<string, unknown> }) => {
      persistedApproval = request;
      return { ok: true as const };
    });
    const executor = createActionExecutor({
      sessionSpawnNew,
      approvalsGet,
      approvalsUpdate,
      isApprovalExecutionOriginCurrent: async () => true,
    } as unknown as ActionExecutorDeps);

    const decide = () => executor.execute('approval.request.decide', {
      artifactId: 'approval-remote-dev-1',
      decision: 'approve',
    }, { surface: 'cli', authority: 'present_user' });

    await expect(decide()).resolves.toMatchObject({ ok: false, effectAttempted: false, errorCode: 'approval_stale' });
    await expect(decide()).resolves.toMatchObject({ ok: false, effectAttempted: false, errorCode: 'approval_stale' });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
    expect(persistedApproval).toMatchObject({ status: 'approved' });
    expect(persistedApproval.execution).toBeUndefined();
    expect(approvalsUpdate).toHaveBeenCalledTimes(1);
  });

  it('executes a live canonical Action without a legacy approval compatibility path', async () => {
    const sessionSpawnNew = vi.fn(async () => ({
      type: 'pending' as const,
      retryWithSameCreationKey: true as const,
      outcome: 'accepted' as const,
    }));
    const executor = createActionExecutor({
      sessionSpawnNew,
    } as unknown as ActionExecutorDeps);

    const result = await executor.execute('session.spawn_new', {
      ...canonicalInput,
    }, {
      surface: 'plugin',
      actionCaller: {
        kind: 'plugin',
        pluginId: 'plugin.example',
        contributionLocalId: 'feature-a',
      },
    });

    expect(result.ok).toBe(true);
  });

  it('does not expose an unsupported legacy approval artifact to Session-spawn observers', async () => {
    const sessionSpawnNew = vi.fn(async () => ({
      type: 'pending' as const,
      retryWithSameCreationKey: true as const,
      outcome: 'accepted' as const,
    }));
    const observeActionExecution = vi.fn(async () => undefined);
    const predecessorActionArgs = {
      agentId: 'codex',
      directory: '/workspace/project',
      machineId: 'machine-1',
      environmentVariables: { TOKEN: 'must-not-reach-observation' },
    } as const;
    let persistedApproval: Record<string, unknown> = {
      v: 1,
      status: 'open',
      createdAtMs: 100,
      updatedAtMs: 100,
      createdBy: { surface: 'cli' },
      requestedSurface: 'cli',
      actionId: 'session.spawn_new',
      actionArgs: predecessorActionArgs,
      summary: 'Create session',
      serverId: 'server-1',
    };
    const approvalsGet = vi.fn(async () => persistedApproval);
    const approvalsUpdate = vi.fn(async ({ request }: { request: Record<string, unknown> }) => {
      persistedApproval = request;
      return { ok: true as const };
    });
    const executor = createActionExecutor({
      sessionSpawnNew,
      approvalsGet,
      approvalsUpdate,
      observeActionExecution,
    } as unknown as ActionExecutorDeps);

    const decide = () => executor.execute('approval.request.decide', {
      artifactId: 'approval-remote-dev-env-1',
      decision: 'approve',
    }, { surface: 'cli', authority: 'present_user' });

    await expect(decide()).resolves.toMatchObject({ ok: false, effectAttempted: false, errorCode: 'approval_stale' });
    await expect(decide()).resolves.toMatchObject({ ok: false, effectAttempted: false, errorCode: 'approval_stale' });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
    expect(observeActionExecution).not.toHaveBeenCalledWith(expect.objectContaining({
      actionId: 'session.spawn_new',
      input: expect.objectContaining({ environmentVariables: predecessorActionArgs.environmentVariables }),
    }));
    expect(persistedApproval).toMatchObject({ status: 'approved' });
    expect(persistedApproval.execution).toBeUndefined();
    expect(approvalsUpdate).toHaveBeenCalledTimes(1);
  });

  it.each([
    { surface: 'ui', authority: 'present_user', ask: false, waived: false },
    { surface: 'rpc', authority: 'present_user', ask: false, waived: false },
    { surface: 'ui', authority: 'present_user', ask: true, waived: false },
    { surface: 'rpc', authority: 'present_user', ask: true, waived: false },
    { surface: 'agent', authority: 'account_automation', ask: false, waived: false },
    { surface: 'agent', authority: 'account_automation', ask: false, waived: true },
  ] as const)('resolves missing-directory spawn through Action policy for $surface/$authority (Ask=$ask, waived=$waived)', async ({ surface, authority, ask, waived }) => {
    const directoryApproval = { v: 1 as const, executionTarget: canonicalInput.executionTarget,
      directory: canonicalInput.directory.path };
    const effects: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
    const requests: unknown[] = [];
    const confirmations: unknown[] = [];
    // Target inspection/spawn, native consent and the Account Artifact store are system
    // boundaries. The executor, declaration, policy and request codec stay real.
    const deps = {
      sessionSpawnNewDirectoryApprovalPreflight: async () => ({ type: 'approval_required' as const, approval: directoryApproval }),
      sessionSpawnNew: async (input) => {
        effects.push(input);
        return { type: 'pending' as const, retryWithSameCreationKey: true as const, outcome: 'accepted' as const };
      },
      approvalsCreate: async ({ request }) => { requests.push(request); return { artifactId: 'directory-policy-approval' }; },
      presentUserActionConfirmation: async request => { confirmations.push(request); return true; },
      resolveAgentStartContext: async () => agentStartContext,
    } satisfies Partial<ActionExecutorDeps>;
    const executor = createActionExecutor(deps as ActionExecutorDeps, { confirmUiDefault: true });
    const requiresApproval = surface !== 'ui' && (ask || (surface === 'agent' && !waived));
    const result = await executor.execute('session.spawn_new', canonicalInput, {
      surface, authority, actionCaller: surface === 'agent' ? agentStartContext.caller : { kind: 'host' },
      serverId: 'server-1', runtimeAccountId: 'account-1',
      ...(surface === 'agent' ? { defaultSessionId: 'parent-session' } : {}),
      actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: ask ? { 'session.spawn_new': { approvalRequiredSurfaces: [surface] } } : {},
        ...(waived ? { approvalWaivedSurfaces: { 'session.spawn_new': [surface] } } : {}),
      }),
    });
    expect(result).toMatchObject(requiresApproval
      ? { ok: true, result: { kind: 'approval_request_created', actionId: 'session.spawn_new' } }
      : { ok: true, result: { type: 'pending', outcome: 'accepted' } });
    expect(effects).toHaveLength(requiresApproval ? 0 : 1);
    if (!requiresApproval) expect(effects[0]).toMatchObject({ sessionCreationDirectoryApproval: directoryApproval,
      context: { authority }, actionCaller: surface === 'agent' ? agentStartContext.caller : { kind: 'host' },
    });
    expect(requests).toHaveLength(requiresApproval ? 1 : 0);
    expect(confirmations).toHaveLength(surface === 'ui' ? 1 : 0);
  });

  // Owner decision 2026-11-12 (W7): an Agent placing a Session on one of the person's managed
  // targets asks by default; the person can waive it for that surface in Action settings.
  it.each([
    { surface: 'agent', authority: 'account_automation', placed: true, waived: false, requiresApproval: true },
    { surface: 'agent', authority: 'account_automation', placed: true, waived: true, requiresApproval: false },
    { surface: 'mcp', authority: 'account_automation', placed: true, waived: false, requiresApproval: true },
    { surface: 'agent', authority: 'account_automation', placed: false, waived: false, requiresApproval: false },
    { surface: 'ui', authority: 'present_user', placed: true, waived: false, requiresApproval: false },
  ] as const)('routes managed-target placement through Action policy for $surface (placed=$placed, waived=$waived)', async ({ surface, authority, placed, waived, requiresApproval }) => {
    const managedTargetPlacement = { managedId: 'managed-1', workspaceRoot: '/workspace/project' };
    const effects: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
    const requests: unknown[] = [];
    const confirmations: unknown[] = [];
    // Session creation, native consent and the Account Artifact store are system
    // boundaries. The executor, declaration, policy and request codec stay real.
    const deps = {
      sessionSpawnNew: async (input) => {
        effects.push(input);
        return { type: 'pending' as const, retryWithSameCreationKey: true as const, outcome: 'accepted' as const };
      },
      approvalsCreate: async ({ request }) => { requests.push(request); return { artifactId: 'placement-approval' }; },
      presentUserActionConfirmation: async request => { confirmations.push(request); return true; },
      resolveAgentStartContext: async () => agentStartContext,
    } satisfies Partial<ActionExecutorDeps>;
    const executor = createActionExecutor(deps as ActionExecutorDeps, { confirmUiDefault: true });
    const isAgent = surface === 'agent';
    const result = await executor.execute('session.spawn_new', { ...canonicalInput, ...(placed ? { managedTargetPlacement } : {}) }, {
      surface, authority, actionCaller: isAgent ? agentStartContext.caller : { kind: 'host' },
      serverId: 'server-1', runtimeAccountId: 'account-1',
      ...(isAgent ? { defaultSessionId: 'parent-session' } : {}),
      actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {},
        ...(waived ? { approvalWaivedSurfaces: { 'session.spawn_new': [surface] } } : {}),
      }),
    });
    expect(result, JSON.stringify(result)).toMatchObject(requiresApproval
      ? { ok: true, result: { kind: 'approval_request_created', actionId: 'session.spawn_new' } }
      : { ok: true, result: { type: 'pending', outcome: 'accepted' } });
    expect(effects).toHaveLength(requiresApproval ? 0 : 1);
    if (!requiresApproval && placed) expect(effects[0]).toMatchObject({ managedTargetPlacement });
    expect(requests).toHaveLength(requiresApproval ? 1 : 0);
    if (requiresApproval) expect(JSON.stringify(requests[0])).toContain('managed-1');
    // The person's own UI placement is unaffected: no added confirmation.
    expect(confirmations).toHaveLength(0);
  });

  it.each([
    { destination: 'attached', projectContext: undefined, approvalProfileId: 'builtin:apply-safe', involved: false },
    { destination: 'selected Source',
      projectContext: { sourceRef: { serverId: 'server-1', sourceId: 'selected-source' } }, approvalProfileId: undefined, involved: false },
    { destination: 'selected level', projectContext: undefined, approvalProfileId: 'builtin:apply-safe', involved: true },
  ])('preserves the $destination profile intent and exact directory approval through Session spawn replay', async ({ projectContext, approvalProfileId, involved }) => {
    const directoryApproval = {
      v: 1 as const,
      executionTarget: canonicalInput.executionTarget,
      directory: canonicalInput.directory.path,
    };
    const sessionSpawnNew = vi.fn<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>(async () => ({
      type: 'pending' as const,
      retryWithSameCreationKey: true as const,
      outcome: 'accepted' as const,
    }));
    const sessionSpawnNewDirectoryApprovalPreflight = vi.fn(async () => ({
      type: 'approval_required' as const,
      approval: directoryApproval,
    }));
    let persistedApproval: Record<string, unknown> | null = null;
    const approvalsCreate = vi.fn(async ({ request }: { request: Record<string, unknown> }) => {
      persistedApproval = request;
      return { artifactId: 'approval-directory-1' };
    });
    const approvalsGet = vi.fn(async () => persistedApproval);
    const approvalsUpdate = vi.fn(async ({ request }: { request: Record<string, unknown> }) => {
      persistedApproval = request;
      return { ok: true as const };
    });
    const prepareSessionSpawnNewInput: ActionExecutorDeps['prepareSessionSpawnNewInput'] = async (input, _context, documents) => {
      const managed = { memberDefaults: { settings: { approvalInvolvement: 'imp' } } };
      const projected = projectSessionSpawnStartV1(input, { documents, managed, routingFor: readSessionStartAgentRouting });
      if (!projected.ok) throw new Error(projected.refusal.code);
      return { input: projected.input, defaults: { context: managed, authoredChoices: {}, startProvenance: projected.provenance } };
    };
    const executor = createActionExecutor({
      readApprovalProfile: async id => bindApprovalProfileV1([], id),
      sessionSpawnNew,
      sessionSpawnNewDirectoryApprovalPreflight,
      approvalsCreate,
      approvalsGet,
      approvalsUpdate,
      ...(involved ? { prepareSessionSpawnNewInput } : {}),
      isApprovalExecutionOriginCurrent: async () => true,
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('session.spawn_new', { ...canonicalInput, ...(projectContext ? { projectContext } : {}) }, {
      surface: 'cli',
      authority: 'present_user',
      approvalProfileId: 'builtin:apply-safe',
    })).resolves.toEqual({
      ok: true,
      result: {
        kind: 'approval_request_created',
        artifactId: 'approval-directory-1',
        actionId: 'session.spawn_new',
        approvalProfile: { status: 'missing', requestedId: 'builtin:apply-safe' },
      },
    });

    expect(sessionSpawnNew).not.toHaveBeenCalled();
    expect(persistedApproval).toMatchObject({
      actionId: 'session.spawn_new',
      executionOriginV1: expect.objectContaining({ approvalProfileId: 'builtin:apply-safe' }),
      approval: { flow: 'deferred', result: 'required' },
      sessionCreationDirectoryApproval: directoryApproval,
      // The person deciding reads which folder will be made.
      preview: { sessionCreationDirectoryApproval: directoryApproval },
    });

    await expect(executor.execute('approval.request.decide', {
      artifactId: 'approval-directory-1',
      decision: 'approve',
    }, { surface: 'cli', authority: 'present_user' })).resolves.toMatchObject({ ok: true });

    expect(sessionSpawnNewDirectoryApprovalPreflight).toHaveBeenCalledTimes(2);
    expect(sessionSpawnNew).toHaveBeenCalledWith(expect.objectContaining({
      sessionCreationDirectoryApproval: directoryApproval,
      ...(approvalProfileId === undefined ? {} : { approvalProfileId }),
      ...(involved ? { permissionMode: 'default', startSettings: { approvalInvolvement: 'imp' } } : {}),
    }));
  });

  it('uses the Preset quiet choice on a Session Action and the Project choice after clearing it', async () => {
    const profileId = 'project-preset';
    const target = canonicalInput.agentTarget;
    const key = buildBackendTargetKeyV2(target);
    const record = (afterMinutes?: number) => ProfileRecordV1Schema.parse({
      v: 1, id: profileId, enabled: true, secretBindings: {},
      definition: { kind: 'inline', profile: {
        v: SESSION_PRESET_BODY_VERSION, id: profileId, name: 'Release', createdAt: 1, updatedAt: 1,
        ...(afterMinutes === undefined ? {} : { settings: { coordinationHelperQuietReport: { afterMinutes } } }),
      } },
    });
    let row = { record: record(20), revision: 1 };
    const profileActionExecute = createProfileActionExecuteV1({ operations: createProfileOperations({
      readCatalog: () => ({
        status: 'ready', source: 'destination', authority: 'active', control: null, controlRevision: 'absent',
        referenceGuardRevision: row.revision, diagnostics: [], records: [row],
      }),
      writeRecord: async () => { throw new Error('Unexpected Profile write'); },
      deleteRecord: async () => { throw new Error('Unexpected Profile deletion'); },
    }) });
    const projectDefaults = { settings: { coordinationHelperQuietReport: { afterMinutes: 5 } } };
    const decisions: unknown[] = [];
    const births: unknown[] = [];
    const executor = createActionExecutor({
      profileActionExecute,
      prepareSessionSpawnNewInput: async (input, _context, documents) => {
        const projected = projectSessionSpawnStartV1(input, { documents, managed: { projectDefaults },
          routingFor: candidate => candidate === key ? { target, key } : undefined });
        if (!projected.ok) throw new Error(projected.refusal.code);
        decisions.push(projected.quietReport);
        return { input: { ...projected.input, executionTarget: canonicalInput.executionTarget },
          defaults: { context: buildManagedSessionDefaultsContext({}), authoredChoices: {} } };
      },
      sessionSpawnNew: async input => {
        births.push(input);
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
      },
    });
    const context = { surface: 'cli' as const, authority: 'present_user' as const };
    const first = await executor.execute('session.spawn_new', { ...canonicalInput, profileId }, context);
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true, result: { type: 'pending' } });
    row = { record: record(), revision: 2 };
    await expect(executor.execute('session.spawn_new', { ...canonicalInput, creationKey: 'next-start', profileId }, context)).resolves
      .toMatchObject({ ok: true, result: { type: 'pending' } });
    expect(births).toHaveLength(2);
    expect(decisions).toEqual([
      expect.objectContaining({ status: 'available', source: 'preset', value: { afterMinutes: 20 } }),
      expect.objectContaining({ status: 'available', source: 'project', value: { afterMinutes: 5 } }),
    ]);
  });

  it('keeps the original Preset and both work intervals after directory approval', async () => {
    const profileId = 'project-preset';
    const target = canonicalInput.agentTarget;
    const key = buildBackendTargetKeyV2(target);
    const record = (updates: 'disabled' | 'initial', permissionMode: 'read-only' | 'default') => ProfileRecordV1Schema.parse({
      v: 1, id: profileId, enabled: true, secretBindings: {},
      definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: profileId,
        name: 'Project', createdAt: 1, updatedAt: 1,
        defaultPermissionModeByTargetKey: { [key]: permissionMode },
        codingPromptBehaviorOverrides: { sessionTitleUpdates: updates } } },
    });
    let row = { record: record('disabled', 'read-only'), revision: 1 };
    const opens = vi.fn(() => ({
      status: 'ready' as const, source: 'destination' as const, authority: 'active' as const,
      control: null, controlRevision: 'absent' as const, referenceGuardRevision: row.revision, diagnostics: [], records: [row],
    }));
    const profileActionExecute = createProfileActionExecuteV1({ operations: createProfileOperations({
      readCatalog: opens,
      writeRecord: async () => { throw new Error('Unexpected Profile write'); },
      deleteRecord: async () => { throw new Error('Unexpected Profile deletion'); },
    }) });
    const directoryApproval = { v: 1 as const, executionTarget: canonicalInput.executionTarget, directory: canonicalInput.directory.path };
    let stored: ApprovalRequest | null = null;
    let settings = { coordinationHelperQuietReport: { afterMinutes: 7 }, sessionMessageCollect: { afterMinutes: 5 } };
    const workAtBirth: unknown[] = [];
    const births: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
    const executor = createActionExecutor({
      profileActionExecute,
      prepareSessionSpawnNewInput: async (input, _context, documents) => {
        const projected = projectSessionSpawnStartV1(input, { documents, managed: { memberDefaults: { settings } },
          routingFor: candidate => candidate === key ? { target, key } : undefined });
        if (!projected.ok) throw new Error(projected.refusal.code);
        return { input: { ...projected.input, executionTarget: canonicalInput.executionTarget },
          defaults: { context: buildManagedSessionDefaultsContext({}), authoredChoices: {},
            quietReport: projected.quietReport, sessionMessageCollect: projected.sessionMessageCollect,
            startSettingsApplied: projected.startSettingsApplied } };
      },
      sessionSpawnNewDirectoryApprovalPreflight: async () => ({ type: 'approval_required', approval: directoryApproval }),
      approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'approved-project' }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request }) => { stored = request; return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      sessionSpawnNew: async input => {
        births.push(input);
        const admitted = input.context?.admittedSessionBirthSettings;
        const result = resolveSessionBirthSettingsV1({ memberDefaults: { settings } }, admitted ?? {}, {
          record: { admitted: admitted?.startSettingsApplied },
        });
        workAtBirth.push(result.startSettingsApplied);
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
      },
    });
    const context = { surface: 'cli' as const, authority: 'present_user' as const };
    await expect(executor.execute('session.spawn_new', { ...canonicalInput, profileId }, context)).resolves
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(stored).toMatchObject({ actionArgs: {
      profileId, permissionMode: 'read-only', codingPromptBehaviorOverrides: { sessionTitleUpdates: 'disabled' },
    } });
    expect(births).toEqual([]);
    // Whoever may only look at the question doesn't see the person's own settings.
    const publicRead = projectApprovalRequestForPublicRead(ApprovalRequestV2Schema.parse(JSON.parse(JSON.stringify(stored))));
    expect(publicRead).not.toHaveProperty('admittedSessionBirthSettings');
    expect(ApprovalRequestPublicReadSchema.safeParse(publicRead).success).toBe(true);

    row = { record: record('initial', 'default'), revision: 2 };
    settings = { coordinationHelperQuietReport: { afterMinutes: 17 }, sessionMessageCollect: { afterMinutes: 15 } };
    await expect(executor.execute('approval.request.decide', { artifactId: 'approved-project', decision: 'approve' }, context))
      .resolves.toMatchObject({ ok: true });
    expect(opens).toHaveBeenCalledTimes(1);
    expect(workAtBirth).toEqual([{
      coordinationHelperQuietReport: { value: { afterMinutes: 7 }, source: 'member' },
      sessionMessageCollect: { value: { afterMinutes: 5 }, source: 'member' },
    }]);
    expect(births).toEqual([expect.objectContaining({
      profileId, permissionMode: 'read-only', codingPromptBehaviorOverrides: { sessionTitleUpdates: 'disabled' },
    })]);
  });

  it('does not forward a legacy V1 directory approval to the target Action owner', async () => {
    const directoryApproval = {
      v: 1 as const,
      executionTarget: canonicalInput.executionTarget,
      directory: canonicalInput.directory.path,
    };
    const sessionSpawnNew = vi.fn(async () => {
      throw new Error('ui_must_not_forward_directory_approval_as_spawn_input');
    });
    let persistedApproval: Record<string, unknown> = {
      v: 1,
      status: 'open',
      createdAtMs: 1,
      updatedAtMs: 1,
      createdBy: { surface: 'mcp' },
      requestedSurface: 'mcp',
      actionId: 'session.spawn_new',
      actionArgs: canonicalInput,
      summary: 'Create session',
      serverId: canonicalInput.executionTarget.serverId,
      sessionCreationDirectoryApproval: directoryApproval,
    };
    const approvalsGet = vi.fn(async () => persistedApproval);
    const approvalsUpdate = vi.fn(async ({ request }: Readonly<{ request: Record<string, unknown> }>) => {
      persistedApproval = request;
      return { ok: true as const };
    });
    const executor = createActionExecutor({
      sessionSpawnNew,
      approvalsGet,
      approvalsUpdate,
    } as unknown as ActionExecutorDeps);
    const controller = new AbortController();

    const decide = () => executor.execute('approval.request.decide', {
      artifactId: 'approval-directory-target-1',
      decision: 'approve',
    }, {
      surface: 'ui',
      authority: 'present_user',
      serverId: canonicalInput.executionTarget.serverId,
      signal: controller.signal,
    });
    await expect(decide()).resolves.toMatchObject({ ok: false, effectAttempted: false, errorCode: 'approval_stale' });
    await expect(decide()).resolves.toMatchObject({ ok: false, effectAttempted: false, errorCode: 'approval_stale' });

    expect(sessionSpawnNew).not.toHaveBeenCalled();
    expect(approvalsUpdate).toHaveBeenCalledTimes(1);
    expect(persistedApproval).toMatchObject({ status: 'approved' });
    expect(persistedApproval.execution).toBeUndefined();
  });

  it('lets the canonical target-action approval owner claim a decision before generic Artifact handling', async () => {
    const targetActionApprovalReplay = vi.fn(async () => ({
      ok: true as const,
      result: { ok: true, status: 'executed' },
    }));
    const approvalsGet = vi.fn(async () => {
      throw new Error('generic_approval_store_must_not_read_target_action_artifact');
    });
    const executor = createActionExecutor({
      targetActionApprovalReplay,
      approvalsGet,
    } as unknown as ActionExecutorDeps);
    const controller = new AbortController();

    await expect(executor.execute('approval.request.decide', {
      artifactId: 'target-action-approval-1',
      decision: 'approve',
    }, {
      surface: 'ui',
      authority: 'present_user',
      signal: controller.signal,
    })).resolves.toEqual({ ok: true, result: { ok: true, status: 'executed' } });

    expect(targetActionApprovalReplay).toHaveBeenCalledExactlyOnceWith({
      artifactId: 'target-action-approval-1',
      decision: 'approve',
      signal: controller.signal,
      context: expect.objectContaining({ surface: 'ui', authority: 'present_user', signal: controller.signal }),
      publishResult: expect.any(Function),
      readWorkflowInvocation: expect.any(Function),
    });
    expect(approvalsGet).not.toHaveBeenCalled();
  });

  it('rejects creation without either caller key or durable Action request identity', async () => {
    const sessionSpawnNew = vi.fn();
    const executor = createActionExecutor({ sessionSpawnNew } as unknown as ActionExecutorDeps);
    const { creationKey: _creationKey, ...withoutCreationKey } = canonicalInput;

    const result = await executor.execute('session.spawn_new', withoutCreationKey, {
      surface: 'plugin',
      actionCaller: { kind: 'plugin', pluginId: 'plugin.example' },
    });

    expect(result).toEqual({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });
});
