import { installationKeyPairFixture } from '../../machines/identity/installationRecipientV1.testkit.js';
import { signExternalActionApprovalInputV1 } from '../externalActionMachineSignature.js';
import type { SessionCrewRosterV1 } from '../../prompts/roles/sessionRolesSnapshot.js';
import { formatSharedSavedSecretRefV1 } from '../../account/settings/savedSecretReferenceV1.js';
import { ActionsSettingsV1Schema } from '../actionSettings.js';
import { decideApprovalRequestTransition } from '../../approvals/approvalRequestTransition.js';
import { ApprovalRequestSchema, type ApprovalRequest } from '../../approvals/approvalRequestV1.js';
import { ApprovalRequestGetResultV1Schema, ApprovalRequestPublicReadSchema } from '../../approvals/approvalRequestPublicRead.js';
import { describeApprovalActionFields, projectApprovalRequestForPublicRead } from '../actionApprovalPresentation.js';
import { describe, expect, it } from 'vitest';
import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from '../actionExecutor.js';
import { ExternalActionExecutionAuthorizationV1Schema } from '../externalActionApi.js';
import { computeExternalActionRequestEnvelopeDigestV1 } from '../externalActionExecutionAuthorization.js';
import { StrictJsonValueSchema } from '../../json/strictJsonValue.js';
import { createEmptyActionAutomationPortV1 } from './actionAutomationAdmission.testkit.js';
import { createProfileActionExecuteV1 } from '../../profiles/profileActionsV1.js';
import { createProfileOperations } from '../../profiles/profileOperations.js';
import { ProfileRecordV1Schema } from '../../profiles/profileRecordSchemaV1.js';
import { roleInstructionsFromTextV1 } from '../../prompts/roles/roleInstructionsV1.js';
import { SESSION_PRESET_BODY_VERSION } from '../../profiles/v2/schema.js';
import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { SessionCapabilitySelectionAuthoringV1Schema } from '../../reach/sessionCapabilitySelectionV1.js';
import { buildSessionSpawnNewArgs } from './sessionSpawn.js';
import { DiscussionInviteInputV1Schema } from '../../discussions/actions.js';
import { modelParticipantLaunchesEqual, type DiscussionModelParticipantLaunchV1 } from '../../discussions/modelParticipantLaunch.js';

it.each([
  { admitted: 'builtin:external_restricted', requested: undefined, expected: 'builtin:external_restricted' },
  { admitted: 'builtin:external_restricted', requested: null, expected: null },
] as const)('starts a Session using the Workflow admission even without its original Event ($requested)', ({ admitted, requested, expected }) => {
  const context = {
    surface: 'agent' as const, authority: 'account_automation' as const, serverId: 'home',
    actionCaller: { kind: 'workflowRun' as const, runId: 'child-run', authorization: {
      principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const,
    } },
    approvalProfileId: admitted,
  };
  expect(buildSessionSpawnNewArgs({ creationKey: 'session-lifetime', approvalProfileId: requested }, context))
    .toMatchObject({ ok: true, args: { approvalProfileId: expected } });
});

import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '../actionIds.js';
import { buildCrewArtifactHeaderV1, type CrewArtifactV1 } from '../../sessions/crews/crewArtifactV1.js';

describe('Preset capabilities at new Session admission', () => {
  it.each([
    { machineId: 'source', change: 'edit', missing: true },
    { machineId: 'other', change: 'remove', missing: true },
    { machineId: 'source', change: 'edit', missing: false },
  ])('uses the admitted Preset after $change (Machine=$machineId, missing folder=$missing)', async ({ machineId, change, missing }) => {
    const actionId = SESSION_SPAWN_NEW_ACTION_ID_V1;
    const caller = { kind: 'session', sessionId: 'parent', starterDepth: 0, turnDepth: 0 } as const;
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const agentKey = buildBackendTargetKeyV2(agentTarget);
    const executionTarget = { serverId: 'home', machineId };
    const directory = '/saved-folder';
    const input = { creationKey: 'saved-preset-birth', profileId: 'saved-preset' };
    const profile = { v: SESSION_PRESET_BODY_VERSION, id: input.profileId, name: 'Saved Preset',
      createdAt: 1, updatedAt: 1, preferredAgentTargetKey: agentKey, toolCalls: 'hidden',
      placement: { fixed: executionTarget, directory } };
    const makeRecord = (value: object) => ProfileRecordV1Schema.parse({ v: 1, id: profile.id,
      definition: { kind: 'inline', profile: value }, enabled: true, promptStack: [], secretBindings: {}, skillSeeds: [] });
    let rows = [{ record: makeRecord(profile), revision: 1 }];
    let reads = 0;
    const profileActionExecute = createProfileActionExecuteV1({ operations: createProfileOperations({
      readCatalog: () => { reads += 1; return { status: 'ready', source: 'destination', authority: 'inactive', control: null,
        controlRevision: 'absent', records: rows, diagnostics: [], referenceGuardRevision: 1 }; },
      writeRecord: async () => { throw new Error('Unexpected catalog write'); },
      deleteRecord: async () => { throw new Error('Unexpected catalog delete'); },
    }) });
    const requests: ApprovalRequest[] = [];
    const spawns: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
    const checks: unknown[] = [];
    const executor = createActionExecutor({ profileActionExecute, actionAutomations: createEmptyActionAutomationPortV1('account'),
      readSessionStartAgentRouting: key => key === agentKey ? { target: agentTarget, key } : undefined,
      sessionSpawnNewDirectoryApprovalPreflight: async ({ input }) => {
        checks.push({ executionTarget: input.executionTarget, directory: input.directory });
        return missing ? { type: 'approval_required', approval: { v: 1, executionTarget, directory } } : { type: 'not_required' };
      },
      approvalsCreate: async ({ request }) => { requests.push(ApprovalRequestSchema.parse(request)); return { artifactId: 'folder-question' }; },
      sessionSpawnNew: async args => { spawns.push(args); return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' }; },
    });
    const context: ActionExecutorContext = {
      surface: 'agent', authority: 'account_automation', serverId: 'home', serverIdentityId: 'home',
      runtimeAccountId: 'account', defaultSessionId: caller.sessionId, defaultSessionMachineId: 'source',
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, ...(missing ? {} : { approvalWaivedSurfaces: { [actionId]: ['agent'] } }) }),
      actionCaller: caller, callerPermissionMode: 'default',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      sessionInputSource: { sourceSessionId: caller.sessionId, sourceTurnId: 'turn', via: 'action' },
      agentStartContext: { caller, callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {},
        baseline: { machineId: 'source', directory: '/source-folder', configuration: { agentTarget } } },
    };
    const preSign = await executor.prepare(actionId, input, context, { reviewOnly: true, retainSessionBirth: true });
    if (preSign.kind !== 'ready' || !preSign.operation?.agentStartAdmission) {
      throw new Error(`Expected source admission: ${JSON.stringify(preSign)}`);
    }
    expect(checks).toEqual([]);
    expect(reads).toBe(1);
    rows = change === 'remove' ? [] : [{ record: makeRecord({ ...profile, updatedAt: 2, toolCalls: 'shown' }), revision: 2 }];

    const normalized = StrictJsonValueSchema.parse(preSign.operation.normalizedInput);
    const target = { kind: 'machine', machineId } as const;
    const requestId = 'signed-preset-birth';
    const originalActionEnvelope = { v: 1 as const, requestId, target, input: normalized };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted', binding: {
      accountId: 'account', custodianAccountId: 'account', authentication: { kind: 'account', tokenEpoch: 0 },
      serverIdentityId: 'home', machineId, installationId: `installation-${machineId}`, actionId, requestId, target,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope),
      sessionActionSource: { machineId: 'source', installationId: 'installation-source' },
      sessionActionOrigin: { v: 1, caller, sourceTurnId: 'turn', callerPermissionMode: 'default', requestId,
        causalPermissionAuthority: context.causalPermissionAuthority, agentStartAdmission: preSign.operation.agentStartAdmission },
    } });
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(29));
    const result = await executor.execute(actionId, normalized, { ...context, actionRequestId: requestId, originalActionEnvelope,
      ...preSign.operation.admittedSessionBirth, externalActionTarget: target, externalActionExecutionAuthorization: authorization,
      signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ actionId: args.actionId, input: args.input,
        target: args.target, authorizationToken: args.authorization.token, requesterConfirmation: args.requesterConfirmation,
        privateKey: keys.secretKey }),
    });
    expect.soft(checks).toEqual([{ executionTarget, directory: { kind: 'path', path: directory } }]);
    expect.soft(reads).toBe(1);
    const choices = { agentTarget, executionTarget, directory: { kind: 'path', path: directory }, initialToolCalls: 'hidden' };
    if (missing) {
      expect.soft(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'folder-question' } });
      expect.soft(requests).toEqual([expect.objectContaining({ actionArgs: expect.objectContaining(choices),
        launchProfile: { profileId: input.profileId, revision: { record: 1 } } })]);
      expect(spawns).toEqual([]);
    } else {
      expect.soft(result, JSON.stringify(result)).toMatchObject({ ok: true });
      expect.soft(spawns).toEqual([expect.objectContaining({ workDepth: 1, permissionMode: 'default',
        admittedInput: expect.objectContaining({ ...choices, profileRevision: { record: 1 } }),
      })]);
      expect(requests).toEqual([]);
    }
  });

  it.each([{ inherited: false, disabled: false }, { inherited: true, disabled: false }, { inherited: false, disabled: true }])
    ('refuses an unavailable explicit Preset without birth or approval ($inherited, $disabled)', async ({ inherited, disabled }) => {
    const presetName = 'Release checklist';
    const rows = disabled ? [{ revision: 1, record: ProfileRecordV1Schema.parse({
      v: 1, id: 'unknown-profile', enabled: false, promptStack: [], secretBindings: {}, skillSeeds: [],
      definition: { kind: 'inline', profile: {
        v: SESSION_PRESET_BODY_VERSION, id: 'unknown-profile', name: presetName, createdAt: 1, updatedAt: 1,
      } },
    }) }] : [];
    let catalogReads = 0;
    let births = 0;
    let approvals = 0;
    const profileActionExecute = createProfileActionExecuteV1({ operations: createProfileOperations({
      // Account catalog persistence is the boundary; Profile read/admission stays real.
      readCatalog: () => {
        catalogReads += 1;
        return { status: 'ready', source: 'destination', authority: 'inactive', control: null,
          controlRevision: 'absent', records: rows, diagnostics: [], referenceGuardRevision: 1 };
      },
      writeRecord: async () => { throw new Error('Admission must not change the Profile'); },
      deleteRecord: async () => { throw new Error('Admission must not delete the Profile'); },
    }) });
    const executor = createActionExecutor({ profileActionExecute,
      presentUserActionConfirmation: async () => true,
      sessionSpawnNew: async () => { births += 1; return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' }; },
      approvalsCreate: async () => { approvals += 1; return { artifactId: 'must-not-create' }; },
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.spawn_new': { approvalRequiredSurfaces: [context.surface] } } }),
    });
    const input = { creationKey: 'missing-profile-session', executionTarget: { serverId: 'home', machineId: 'machine' },
      directory: { kind: 'path', path: '/repo' }, profileId: 'unknown-profile',
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } as const;
    const diagnostics: unknown[] = [];
    const context: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'account',
      defaultSessionId: 'parent', actionCaller: { kind: 'session', sessionId: 'parent', starterDepth: 0, turnDepth: 0 },
      callerPermissionMode: 'default',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      sessionInputSource: { sourceSessionId: 'parent', sourceTurnId: 'turn', via: 'action' },
      agentStartContext: { caller: { kind: 'session', sessionId: 'parent', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine', directory: '/repo', configuration: { agentTarget: input.agentTarget } },
        roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'default' },
      recordActionStartDiagnostic: diagnostic => {
        diagnostics.push(diagnostic);
      },
    };
    expect(await executor.execute('session.spawn_new', { ...input, directory: 1 }, context))
      .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(await executor.execute('session.spawn_new', input, { ...context, causalPermissionAuthority: undefined }))
      .toMatchObject({ ok: false, errorCode: 'causal_permission_authority_invalid' });
    expect(catalogReads).toBe(0);
    const { executionTarget, agentTarget, ...withoutTarget } = input;
    for (const surface of ['agent', 'ui'] as const) {
      const result = await executor.execute('session.spawn_new', surface === 'agent' && inherited ? withoutTarget : input,
        surface === 'agent' ? context : { surface, authority: 'present_user', serverId: 'home', actionCaller: { kind: 'host' } });
      expect(result, surface).toMatchObject({ ok: false, errorCode: 'target_unavailable',
        details: { code: 'target_unavailable', reason: 'profile_unavailable' } });
      if (disabled) expect(result).toHaveProperty('details.name', presetName);
      else expect(result).not.toHaveProperty('details.name');
      expect({ births, approvals }).toEqual({ births: 0, approvals: 0 });
    }
    expect(catalogReads).toBeGreaterThan(0);
    expect(diagnostics).toContainEqual({ phase: 'agent_start_context', refusalReason: 'profile_unavailable' });
  });

  it.each(['user', 'inherited', 'role', 'fresh'] as const)('keeps the admitted Preset capabilities and the composer exclusions (%s)', async caller => {
    const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const presetTarget = caller === 'inherited'
      ? { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const
      : target;
    const targetKey = buildBackendTargetKeyV2(presetTarget);
    const profile = { v: SESSION_PRESET_BODY_VERSION, id: 'seed-profile', name: 'Seed Preset',
      createdAt: 1, updatedAt: 1, toolCalls: 'hidden', preferredAgentTargetKey: targetKey,
      capabilitySelection: { skills: { forceIncludeSkillIds: ['lint', 'review'] } } };
    let revision = 1;
    let record = ProfileRecordV1Schema.parse({ v: 1, id: profile.id, definition: { kind: 'inline', profile },
      enabled: true, promptStack: [], secretBindings: {}, skillSeeds: [] });
    let catalogReads = 0;
    const profileActionExecute = createProfileActionExecuteV1({ operations: createProfileOperations({
      readCatalog: () => { catalogReads += 1; return { status: 'ready', source: 'destination', authority: 'inactive', control: null,
        controlRevision: 'absent', records: [{ record, revision }], diagnostics: [], referenceGuardRevision: 1 }; },
      writeRecord: async () => { throw new Error('Admission must not change the Profile'); },
      deleteRecord: async () => { throw new Error('Admission must not delete the Profile'); },
    }) });
    let spawned: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0] | undefined;
    const executor = createActionExecutor({ profileActionExecute,
      readSessionStartAgentRouting: key => key === targetKey ? { target: presetTarget, key: targetKey } : undefined,
      sessionSpawnNew: async input => {
      spawned = input;
      return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
    } });
    const input = { creationKey: 'seed-session', executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'path', path: '/repo' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      profileId: profile.id, ...(caller === 'fresh' ? { initialToolCalls: 'shown' } : {}), capabilitySelection: { skills: {
      v: 1, forceIncludeSkillIds: ['custom'], forceExcludeSkillIds: ['lint'], excludeNativeSkillNames: ['native'] },
      mcp: { v: 1, forceIncludeServerIds: [], forceExcludeServerIds: ['server'] } } };
    const agentCaller = { kind: 'session', sessionId: 'parent', starterDepth: 0, turnDepth: 0 } as const;
    const { executionTarget, agentTarget, ...withoutTarget } = input;
    const prepared = await executor.prepare('session.spawn_new', caller === 'inherited' ? withoutTarget
      : caller === 'role' ? { ...input, roleId: 'reviewer' } : input,
      caller === 'user' ? { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home' }
      : { surface: 'agent', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'account', defaultSessionId: 'parent',
        actionCaller: agentCaller, callerPermissionMode: 'default',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
        sessionInputSource: { sourceSessionId: 'parent', sourceTurnId: 'turn', via: 'action' },
        agentStartContext: { caller: agentCaller, callerPermissionCeiling: 'default',
          baseline: { machineId: 'machine', directory: '/repo', configuration: { agentTarget } },
          ledSubtreeSessionIds: [], workDepthLimit: 4, roles: caller === 'role' ? {
            reviewer: { roleId: 'reviewer', name: 'Reviewer', instructions: roleInstructionsFromTextV1('Review the work.'),
              engine: { agentTargetKey: 'agent:happier.agent.codex/codex' }, runsAs: { kind: 'session' },
              workspaceWrites: 'allow', secondOpinion: 'off', enabled: true },
          } : {} },
      });
    if (prepared.kind !== 'ready') throw new Error(`Expected admitted preparation: ${JSON.stringify(prepared.result)}`);
    // The user may change the Account Profile while approval/preparation is pending.
    if (caller === 'fresh') record = ProfileRecordV1Schema.parse({ ...record, definition: {
      kind: 'inline', profile: { ...profile, capabilitySelection: { skills: { forceIncludeSkillIds: ['lint', 'format'] } } },
    } });
    if (caller === 'fresh') revision += 1;
    const admitted = await prepared.invocation.run();
    expect(admitted, JSON.stringify(admitted)).toMatchObject({ ok: true });
    expect(spawned).toMatchObject({ capabilitySelection: { skills: {
      forceIncludeSkillIds: ['custom', 'review'], forceExcludeSkillIds: ['lint'], excludeNativeSkillNames: ['native'],
    }, mcp: input.capabilitySelection.mcp } });
    expect(spawned?.admittedInput?.agentTarget).toEqual(presetTarget);
    if (caller === 'fresh') expect(spawned?.admittedInput?.profileRevision).toEqual({ record: 1 });
    expect(spawned?.admittedInput?.initialToolCalls).toBe(caller === 'fresh' ? 'shown' : 'hidden');
    if (!admitted.ok) throw new Error('Expected admission');
    expect(SessionCapabilitySelectionAuthoringV1Schema.safeParse(spawned?.capabilitySelection).success).toBe(true);
    // Admission opens the Preset once and dispatch consumes its captured choices.
    expect(catalogReads).toBe(1);
  });

  it.each([
    { hasLead: true, surface: 'ui' }, { hasLead: false, surface: 'ui' },
    { hasLead: true, surface: 'agent' }, { hasLead: false, surface: 'agent' },
  ] as const)('starts a Crew through its Preset only when it has a lead (lead=$hasLead, surface=$surface)', async ({ hasLead, surface }) => {
    const crewId = 'delivery-crew';
    const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const targetKey = buildBackendTargetKeyV2(target);
    const crew: CrewArtifactV1 = {
      name: 'Delivery',
      ...(hasLead ? { lead: {
        rowId: 'lead-stable', label: 'Delivery lead', as: 'session' as const, job: 'Lead delivery',
        setup: { kind: 'custom' as const, setup: { preferredAgentTargetKey: targetKey } },
      } } : {}),
      members: [
        { rowId: 'review-stable', label: 'Reviewer', as: 'session', job: 'Review' },
        { rowId: 'tests-stable', parentRowId: 'review-stable', label: 'Tester', as: 'subagent', job: 'Test' },
      ],
    };
    const revision = { headerVersion: 4, bodyVersion: 7 };
    const profile = {
      v: SESSION_PRESET_BODY_VERSION, id: 'delivery-preset', name: 'Delivery preset',
      createdAt: 1, updatedAt: 1, toolCalls: 'hidden',
      startsAs: { kind: 'crew', crewId },
    };
    const record = ProfileRecordV1Schema.parse({ v: 1, id: profile.id, definition: { kind: 'inline', profile },
      enabled: true, promptStack: [], secretBindings: {}, skillSeeds: [] });
    const profileActionExecute = createProfileActionExecuteV1({ operations: createProfileOperations({
      readCatalog: () => ({ status: 'ready', source: 'destination', authority: 'inactive', control: null,
        controlRevision: 'absent', records: [{ record, revision: 1 }], diagnostics: [], referenceGuardRevision: 1 }),
      writeRecord: async () => { throw new Error('Admission must not change the Preset'); },
      deleteRecord: async () => { throw new Error('Admission must not delete the Preset'); },
    }) });
    const births: Array<Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0]> = [];
    const executor = createActionExecutor({
      profileActionExecute,
      artifactAction: async ({ actionId, input }) => {
        expect({ actionId, input }).toEqual({ actionId: 'artifact.get', input: { artifactId: crewId } });
        return { artifact: { artifactId: crewId, ownerAccountId: 'account', access: 'view', publicAudience: 'none',
          header: buildCrewArtifactHeaderV1(crew), body: JSON.stringify(crew), revision, seq: 1, createdAt: 1, updatedAt: 1 } };
      },
      readSessionStartAgentRouting: key => key === targetKey ? { target, key: targetKey } : undefined,
      sessionSpawnNew: async input => {
        births.push(input);
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
      },
    });
    const caller = { kind: 'session', sessionId: 'parent', starterDepth: 0, turnDepth: 0 } as const;
    const context: ActionExecutorContext = surface === 'ui'
      ? { surface, authority: 'present_user', serverId: 'home', actionCaller: { kind: 'host' } }
      : { surface, authority: 'account_automation', serverId: 'home', runtimeAccountId: 'account', defaultSessionId: 'parent',
        actionCaller: caller, callerPermissionMode: 'default',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
        sessionInputSource: { sourceSessionId: 'parent', sourceTurnId: 'turn', via: 'action' },
        agentStartContext: { caller, callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {},
          baseline: { machineId: 'machine', directory: '/repo', configuration: { agentTarget: target,
            modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey: targetKey, providerConnectionId: null, modelId: 'parent-only' } },
            connectedServices: { v: 2, bindingsByServiceId: {
              'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'parent-only' },
            } },
          } },
        },
      };
    const outcome = await executor.execute(SESSION_SPAWN_NEW_ACTION_ID_V1, {
      creationKey: 'preset-crew-start', profileId: profile.id,
      executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'path', path: '/repo' },
    }, context);
    if (!hasLead) {
      expect(outcome).toMatchObject({ ok: false, errorCode: 'crew_lead_unavailable', effectAttempted: false, details: { crewId } });
      expect(births).toEqual([]);
      return;
    }
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true });
    expect(births).toHaveLength(1);
    expect(births[0]?.admittedInput?.modelSelection).toBeUndefined();
    expect(births[0]?.admittedInput?.connectedServices).toBeUndefined();
    expect(births[0]).toMatchObject({
      admittedInput: { agentTarget: target, initialToolCalls: 'hidden' },
      initialSessionRolesV1: {
        crew: { source: { kind: 'crew', crewId, crewName: crew.name, revision }, rows: crew.members },
        startedCrewRow: { rowId: 'lead-stable', job: 'Lead delivery' },
      },
    });
  });

  it.each([
    ['the parent Machine', 'machine', { kind: 'path', path: '/repo' }],
    ['another Machine', 'other-machine', undefined],
  ] as const)('starts a Crew row in its lead’s folder only on %s', async (_where, machineId, directory) => {
    const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const targetKey = buildBackendTargetKeyV2(target);
    const births: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
    const executor = createActionExecutor({
      readSessionStartAgentRouting: key => key === targetKey ? { target, key: targetKey } : undefined,
      sessionSpawnNew: async input => {
        births.push(input);
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
      },
    } as unknown as ActionExecutorDeps);
    const caller = { kind: 'session', sessionId: 'lead', starterDepth: 0, turnDepth: 0 } as const;
    // The lead's own instructions name only the row.
    const outcome = await executor.execute(SESSION_SPAWN_NEW_ACTION_ID_V1, { creationKey: `row-${machineId}`, crewRowId: 'builder',
      ...(machineId === 'machine' ? {} : { executionTarget: { serverId: 'home', machineId } }),
    }, { surface: 'mcp', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'account', defaultSessionId: 'lead',
      actionCaller: caller, callerPermissionMode: 'default',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      sessionInputSource: { sourceSessionId: 'lead', sourceTurnId: 'turn', via: 'action' },
      agentStartContext: { caller, callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {},
        crew: { source: { kind: 'crew', crewId: 'release', crewName: 'Release', revision: { headerVersion: 1, bodyVersion: 1 } },
          rows: [{ rowId: 'builder', as: 'session', label: 'Builder', job: 'Prepare the release' }] },
        baseline: { machineId: 'machine', directory: '/repo', configuration: { agentTarget: target } } },
    });
    if (!directory) {
      expect(outcome).toMatchObject({ ok: false, errorCode: expect.not.stringMatching(/^internal_error$/) });
      expect(births).toEqual([]);
      return;
    }
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true });
    expect(births).toHaveLength(1);
    expect(births[0]?.admittedInput).toMatchObject({ directory, executionTarget: { machineId } });
  });

  it.each([
    ['takes the lead’s model and accounts when it names no Agent', undefined, undefined, true],
    // The lead's snapshot fills a Role that names no Agent with the lead's Agent and model id.
    ['takes them when its Role names no Agent', undefined, { modelId: 'lead-model' }, true],
    ['keeps its Role’s own model when that names one', undefined, { modelId: 'role-model' }, false],
    ['keeps its own Agent’s defaults when it names one', 'own-agent', undefined, false],
  ] as const)('a Crew Session row %s', async (_what, setup, roleEngine, inherits) => {
    const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const targetKey = buildBackendTargetKeyV2(target);
    const crew: SessionCrewRosterV1 = { source: { kind: 'crew', crewId: 'release', crewName: 'Release', revision: { headerVersion: 1, bodyVersion: 1 } },
      rows: [{ rowId: 'builder', as: 'session', label: 'Builder', job: 'Prepare the release',
        ...(roleEngine ? { roleId: 'mechanic' } : {}),
        ...(setup ? { setup: { kind: 'custom', setup: { preferredAgentTargetKey: targetKey } } } : {}) }] };
    const modelSelection = { v: 1, updatedAt: 1, ref: { agentTargetKey: targetKey, providerConnectionId: roleEngine ? 'pc_lead' : null, modelId: 'lead-model' } } as const;
    const roles = roleEngine ? { mechanic: { roleId: 'mechanic', name: 'Mechanic', enabled: true, workspaceWrites: 'allow', secondOpinion: 'off',
      instructions: roleInstructionsFromTextV1('Mend it.'), runsAs: { kind: 'session' },
      engine: { agentTargetKey: targetKey, ...roleEngine } } as const } : {};
    const births: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
    const executor = createActionExecutor({
      readSessionStartAgentRouting: key => key === targetKey ? { target, key: targetKey } : undefined,
      sessionSpawnNew: async input => {
        births.push(input);
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
      },
      readPersonSessionCrewStart: async () => ({ roles: { v: 1, crew },
        parent: { agentTarget: target, modelSelection, executionTarget: { serverId: 'home', machineId: 'machine' } } }),
    } as unknown as ActionExecutorDeps);
    const caller = { kind: 'session', sessionId: 'lead', starterDepth: 0, turnDepth: 0 } as const;
    const connectedServices = { v: 2, bindingsByServiceId: {
      'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'lead-account' },
    } } as const;
    const outcome = await executor.execute(SESSION_SPAWN_NEW_ACTION_ID_V1, { creationKey: 'row-model', crewRowId: 'builder' },
      { surface: 'mcp', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'account', defaultSessionId: 'lead',
        actionCaller: caller, callerPermissionMode: 'default',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
        sessionInputSource: { sourceSessionId: 'lead', sourceTurnId: 'turn', via: 'action' },
        agentStartContext: { caller, callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], workDepthLimit: 4, roles,
          crew,
          baseline: { machineId: 'machine', directory: '/repo', configuration: { agentTarget: target, modelSelection, connectedServices } } },
      });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true });
    expect(births).toHaveLength(1);
    if (inherits) expect(births[0]?.admittedInput?.modelSelection).toEqual(modelSelection);
    else expect(births[0]?.admittedInput?.modelSelection).not.toEqual(modelSelection);
    expect(births[0]?.admittedInput?.connectedServices).toEqual(inherits && !roleEngine ? connectedServices : undefined);
    if (roleEngine) return;

    // A person starts the same row from the Agents panel.
    const started = await executor.execute(SESSION_SPAWN_NEW_ACTION_ID_V1, { creationKey: 'row-person', crewRowId: 'builder',
      manager: { sessionId: 'lead' }, directory: { kind: 'path', path: '/repo' } },
    { surface: 'ui', authority: 'present_user', serverId: 'home', actionCaller: { kind: 'host' } });
    expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
    expect(births[1]?.admittedInput?.modelSelection).toEqual(inherits ? modelSelection : undefined);
  });

  it.each(['person', 'agent'] as const)('a Crew Session row can start with a named Preset from a %s request', async starter => {
    const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const targetKey = buildBackendTargetKeyV2(target);
    const crew: SessionCrewRosterV1 = { source: { kind: 'crew', crewId: 'release', crewName: 'Release', revision: { headerVersion: 1, bodyVersion: 1 } },
      rows: [{ rowId: 'builder', as: 'session', label: 'Builder', job: 'Prepare the release',
        setup: { kind: 'custom', setup: { preferredModelSelection: { v: 2, updatedAt: 1,
          ref: { source: 'native', agentTargetKey: targetKey, modelId: 'row-model' } } } } }] };
    const profileId = 'builder-preset';
    const record = ProfileRecordV1Schema.parse({ v: 1, id: profileId, enabled: true, secretBindings: {}, definition: { kind: 'inline',
      profile: { v: SESSION_PRESET_BODY_VERSION, id: profileId, name: 'Builder Preset', createdAt: 1, updatedAt: 1,
        preferredModelSelection: { v: 2, updatedAt: 1, ref: { source: 'native', agentTargetKey: targetKey, modelId: 'preset-model' } } } } });
    const profileActionExecute = createProfileActionExecuteV1({ operations: createProfileOperations({
      readCatalog: () => ({ status: 'ready', source: 'destination', authority: 'inactive', control: null,
        controlRevision: 'absent', records: [{ record, revision: 1 }], diagnostics: [], referenceGuardRevision: 1 }),
      writeRecord: async () => { throw new Error('Admission must not change the Preset'); },
      deleteRecord: async () => { throw new Error('Admission must not delete the Preset'); },
    }) });
    const births: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
    const executor = createActionExecutor({
      profileActionExecute,
      readSessionStartAgentRouting: key => key === targetKey ? { target, key: targetKey } : undefined,
      readPersonSessionCrewStart: async () => ({ roles: { v: 1, crew },
        parent: { agentTarget: target, executionTarget: { serverId: 'home', machineId: 'machine' } } }),
      sessionSpawnNew: async input => {
        births.push(input);
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
      },
    });
    const caller = { kind: 'session', sessionId: 'lead', starterDepth: 0, turnDepth: 0 } as const;
    const context: ActionExecutorContext = starter === 'person'
      ? { surface: 'ui', authority: 'present_user', serverId: 'home', actionCaller: { kind: 'host' } }
      : { surface: 'mcp', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'account', defaultSessionId: 'lead',
        actionCaller: caller, callerPermissionMode: 'default',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
        sessionInputSource: { sourceSessionId: 'lead', sourceTurnId: 'turn', via: 'action' },
        agentStartContext: { caller, callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, crew,
          baseline: { machineId: 'machine', directory: '/repo', configuration: { agentTarget: target } } } };
    const started = await executor.execute(SESSION_SPAWN_NEW_ACTION_ID_V1, { creationKey: 'row-with-preset', crewRowId: 'builder',
      profileId, ...(starter === 'person' ? { manager: { sessionId: 'lead' }, directory: { kind: 'path', path: '/repo' } } : {}) }, context);
    expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
    expect(births).toMatchObject([{ admittedInput: { modelSelection: { ref: { modelId: 'preset-model' } } } }]);
  });

  /** The saved launch inputs can change while an Agent's start awaits approval. */
  function pendingStartFixture(
    actionId: 'session.spawn_new' | 'discussion.invite',
    options?: Readonly<{ secretRef?: string; initialCrew?: CrewArtifactV1; selectedCrewRowId?: string }>,
  ) {
    const { initialCrew, secretRef, selectedCrewRowId } = options ?? {};
    const crewId = 'delivery-crew';
    let crew = initialCrew;
    let crewBodyVersion = 1;
    let crewReads = 0;
    const profile = { v: SESSION_PRESET_BODY_VERSION, id: 'seed-profile', name: 'Seed Profile', createdAt: 1, updatedAt: 1, toolCalls: 'hidden',
      capabilitySelection: { skills: { forceIncludeSkillIds: ['review'] } },
      ...(secretRef ? { envVarRequirements: [{ name: 'TOKEN', kind: 'secret', required: true }] } : {}),
      extraEnvironmentVariables: [{ name: 'DEPLOY_TARGET', value: 'staging-env-value' }],
      ...(crew ? { startsAs: { kind: 'crew', crewId } } : {}) };
    const row = { revision: 1, record: ProfileRecordV1Schema.parse({ v: 1, id: profile.id, definition: { kind: 'inline', profile },
      enabled: true, secretBindings: secretRef ? { TOKEN: secretRef } : {} }) };
    let profilePresent = true;
    let catalogReads = 0;
    const profileActionExecute = createProfileActionExecuteV1({ operations: createProfileOperations({
      // Account catalog persistence is the boundary; Profile read/admission stays real.
      readCatalog: () => {
        catalogReads += 1;
        return { status: 'ready', source: 'destination', authority: 'inactive', control: null,
          controlRevision: 'absent', records: profilePresent ? [{ ...row }] : [], diagnostics: [], referenceGuardRevision: 1 };
      },
      writeRecord: async () => { throw new Error('Admission must not change the Profile'); },
      deleteRecord: async () => { throw new Error('Admission must not delete the Profile'); },
    }) });
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const launch = { executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'path', path: '/repo' },
      agentTarget, profileId: profile.id } as const;
    const targetKey = buildBackendTargetKeyV2(agentTarget);
    const caller = { kind: 'session', sessionId: 'parent', starterDepth: 0, turnDepth: 0 } as const;
    const startContext: NonNullable<ActionExecutorContext['agentStartContext']> = { caller,
      baseline: { machineId: 'machine', directory: '/repo', configuration: { agentTarget } },
      roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'default' };
    const approval: { stored: ApprovalRequest | null } = { stored: null };
    // The Account Artifact store persists JSON, so absent optional fields never survive a read.
    const storeApproval = (request: unknown) => ApprovalRequestSchema.parse(JSON.parse(JSON.stringify(request)));
    const starts: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
    // The slot keeps the launch of its first reservation, the Preset's choices included.
    let retainedLaunch: DiscussionModelParticipantLaunchV1 | undefined;
    let homeReservations = 0;
    const executor = createActionExecutor({ profileActionExecute,
      // Session input transport returns the delivery receipt after replay.
      sessionSendMessage: async ({ localId }) => {
        if (!localId) throw new Error('Expected the replay delivery id');
        return { status: 'accepted', localId };
      },
      ...(initialCrew ? { artifactAction: async ({ actionId, input }) => {
        expect({ actionId, input }).toEqual({ actionId: 'artifact.get', input: { artifactId: crewId } });
        if (!crew) throw new Error('Expected the Crew in the Account artifact store');
        crewReads += 1;
        return { artifact: { artifactId: crewId, ownerAccountId: 'account', access: 'view', publicAudience: 'none',
          header: buildCrewArtifactHeaderV1(crew), body: JSON.stringify(crew), revision: { headerVersion: 1, bodyVersion: crewBodyVersion },
          seq: 1, createdAt: 1, updatedAt: 1 } };
      } } : {}),
      readSessionStartAgentRouting: key => key === targetKey ? { target: agentTarget, key: targetKey } : undefined,
      sessionSpawnNew: async input => {
        if (actionId === 'discussion.invite') {
          expect(input.discussionParticipantLaunch).toEqual(retainedLaunch);
        }
        starts.push(input);
        return actionId === 'discussion.invite'
          ? { type: 'success', disposition: 'created', sessionId: 'cm00000000000000000000001',
              executionTarget: launch.executionTarget, organizationPlacement: { sectionId: null, tagIds: [] },
              initialInput: { status: 'notRequested' } }
          : { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
      },
      // Home's reservation of the participant slot is an HTTP boundary.
      discussionAction: async ({ input }) => {
        const { discussionId, participant } = DiscussionInviteInputV1Schema.parse(input);
        if (participant.kind !== 'model') throw new Error('Expected model reservation');
        homeReservations += 1;
        retainedLaunch ??= participant.launch;
        if (!modelParticipantLaunchesEqual(retainedLaunch, participant.launch)) {
          return { ok: false, errorCode: 'discussion_idempotency_conflict', error: 'discussion_idempotency_conflict' };
        }
        return { discussionId, ownerAccountId: 'account', access: 'owner', grants: [], changed: false,
          modelParticipant: { participant: { kind: 'model', participantSlotId: participant.participantSlotId },
            launch: retainedLaunch, sessionId: null, answerPolicy: 'when_addressed', createdAt: 1 } };
      },
      // Approval storage, Home's origin currentness and the caller's start context are boundaries;
      // the request, the decision and the replay stay real.
      approvalsCreate: async ({ request }) => {
        approval.stored = storeApproval(request);
        return { artifactId: 'profile-approval' };
      },
      approvalsGet: async () => approval.stored,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        const transition = decideApprovalRequestTransition(approval.stored!, request, { expectedStatus });
        if (!transition.ok) return transition;
        approval.stored = storeApproval(request);
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async ({ origin }) => origin.serverId === 'home',
      resolveAgentStartContext: async () => startContext,
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
        actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } },
        ...(actionId === 'discussion.invite' ? { approvalWaivedSurfaces: { 'session.spawn_new': ['agent', 'ui'] } } : {}) }),
    });
    const selectedMemberLaunch = selectedCrewRowId ? {
      executionTarget: launch.executionTarget,
      directory: launch.directory,
      crewId,
      crewRowId: selectedCrewRowId,
    } : undefined;
    const ask = (explicit = false) => {
      const actionArgs = actionId === 'session.spawn_new'
        ? { ...(selectedMemberLaunch ?? launch), creationKey: 'profile-approval-session' }
        : { discussionId: 'discussion', participant: { kind: 'model', participantSlotId: 'reviewer-slot', launch } };
      return executor.execute(explicit ? 'approval.request.create' : actionId,
        explicit ? { actionId, actionArgs, createdBy: { surface: 'agent' }, summary: 'Start with the selected Profile' } : actionArgs,
        { surface: 'agent', authority: 'account_automation', serverId: 'home',
          serverIdentityId: 'home', runtimeAccountId: 'account', defaultSessionId: 'parent', actionCaller: caller,
          // Session MCP stamps the request id before crossing into the Action executor.
          actionRequestId: 'profile-approval-action',
          callerPermissionMode: 'default',
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
          sessionInputSource: { sourceSessionId: 'parent', sourceTurnId: 'turn', via: 'action' },
          agentStartContext: startContext });
    };
    // Delivering the outcome back to the requesting Session is outside these checks.
    const person = { surface: 'ui', authority: 'present_user', runtimeAccountId: 'account', serverId: 'home', serverIdentityId: 'home' } as const;
    const approve = () => executor.execute('approval.request.decide', { artifactId: 'profile-approval', decision: 'approve' }, person);
    const observe = async () => {
      const result = await executor.execute('approval.request.get', { artifactId: 'profile-approval' }, person);
      if (!result.ok) throw new Error(JSON.stringify(result));
      return ApprovalRequestGetResultV1Schema.parse(result.result);
    };
    const replaceCrew = (replacement: CrewArtifactV1) => {
      crew = replacement;
      crewBodyVersion += 1;
    };
    const editProfile = () => {
      row.revision += 1;
      row.record = ProfileRecordV1Schema.parse({ ...row.record, definition: { kind: 'inline',
        profile: { ...profile, toolCalls: 'shown', capabilitySelection: { skills: { forceIncludeSkillIds: ['review', 'deploy'] } },
          extraEnvironmentVariables: [{ name: 'DEPLOY_TARGET', value: 'production' }] } } });
    };
    const removeProfileFromAccount = () => { profilePresent = false; };
    return { approval, starts, ask, approve, editProfile, removeProfileFromAccount, observe, replaceCrew, crewReads: () => crewReads,
      readCount: () => catalogReads, reservationCount: () => homeReservations };
  }

  it.each(['session.spawn_new', 'discussion.invite'] as const)('executes an explicit Profile Ask through the person’s decision (%s)', async actionId => {
    const f = pendingStartFixture(actionId);
    const proposed = await f.ask(true);
    expect(proposed, JSON.stringify(proposed)).toMatchObject({ ok: true, result: { artifactId: 'profile-approval' } });
    expect(f.starts).toHaveLength(0);
    const opened = f.approval.stored;
    f.editProfile();

    const decision = await f.approve();

    expect(f.approval.stored, JSON.stringify(decision)).toMatchObject({ status: 'executed', execution: { ok: true } });
    expect(opened).toMatchObject({ launchProfile: { profileId: 'seed-profile', revision: { record: 1 } } });
    expect(f.starts).toHaveLength(1);
    expect(f.starts[0]?.admittedInput).toMatchObject({
      profileId: 'seed-profile', profileRevision: { record: 1 }, initialToolCalls: 'hidden',
      capabilitySelection: { skills: { forceIncludeSkillIds: ['review'] } },
    });
    expect(f.readCount()).toBe(1);
    expect(f.reservationCount()).toBe(actionId === 'discussion.invite' ? 1 : 0);
  });

  it('executes a waiting Session start Ask when its Preset has been removed from the Account', async () => {
    const f = pendingStartFixture('session.spawn_new');
    const proposed = await f.ask(true);
    expect(proposed, JSON.stringify(proposed)).toMatchObject({ ok: true, result: { artifactId: 'profile-approval' } });
    expect(f.starts).toHaveLength(0);
    f.removeProfileFromAccount();

    const decision = await f.approve();

    expect(f.approval.stored, JSON.stringify(decision)).toMatchObject({ status: 'executed', execution: { ok: true } });
    expect(f.starts).toHaveLength(1);
    expect(f.starts[0]?.admittedInput).toMatchObject({
      profileId: 'seed-profile', profileRevision: { record: 1 }, initialToolCalls: 'hidden',
      capabilitySelection: { skills: { forceIncludeSkillIds: ['review'] } },
    });
    expect(f.readCount()).toBe(1);
  });

  it.each([
    { actionId: 'session.spawn_new', explicit: false },
    { actionId: 'session.spawn_new', explicit: true },
    { actionId: 'discussion.invite', explicit: false },
  ] as const)('uses the admitted Crew on $actionId approval (explicit=$explicit) and releases private replay data', async ({ actionId, explicit }) => {
    const targetKey = buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } });
    const crew: CrewArtifactV1 = {
      name: 'Delivery',
      lead: { rowId: 'lead-stable', label: 'Lead', as: 'session', job: 'Private lead instruction',
        setup: { kind: 'custom', setup: { preferredAgentTargetKey: targetKey } } },
      members: [{ rowId: 'review-stable', label: 'Reviewer', as: 'session', job: 'Private review instruction' }],
    };
    const fixture = pendingStartFixture(actionId, { initialCrew: crew });
    const proposed = await fixture.ask(explicit);
    expect(proposed, JSON.stringify(proposed)).toMatchObject({ ok: true,
      result: explicit ? { artifactId: 'profile-approval' } : { kind: 'approval_request_created' } });
    expect(fixture.starts).toHaveLength(0);
    expect(fixture.crewReads()).toBe(1);

    const stored = fixture.approval.stored;
    if (stored?.v !== 2) throw new Error('Expected the pending approval to be stored');
    const { admittedSessionRolesV1 } = stored;
    expect(admittedSessionRolesV1).toMatchObject({ crew: { rows: crew.members } });
    const waiting = await fixture.observe();
    expect(waiting.request).toMatchObject({ status: 'open', actionId });
    expect(JSON.stringify(waiting.request)).not.toContain('Private lead instruction');
    expect(JSON.stringify(waiting.request)).not.toContain('Private review instruction');
    expect(ApprovalRequestGetResultV1Schema.safeParse({
      ...waiting,
      request: { ...waiting.request, admittedSessionRolesV1 },
    }).success).toBe(false);

    fixture.replaceCrew({ ...crew, members: [{ rowId: 'replacement', label: 'Replacement', as: 'session', job: 'Save changed later' }] });
    const decision = await fixture.approve();
    expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true });
    expect(fixture.starts).toHaveLength(1);
    expect(fixture.starts[0]?.initialSessionRolesV1).toMatchObject({
      crew: { source: { crewId: 'delivery-crew', revision: { headerVersion: 1, bodyVersion: 1 } }, rows: crew.members },
      startedCrewRow: { rowId: 'lead-stable', job: 'Private lead instruction' },
    });
    expect(fixture.crewReads()).toBe(1);
    expect((await fixture.observe()).request).toMatchObject({ status: 'executed', actionId });
    expect(JSON.stringify(fixture.approval.stored)).not.toContain('Private lead instruction');
    expect(JSON.stringify(fixture.approval.stored)).not.toContain('Private review instruction');
  });

  it('names the saved Crew and member in an Agent Ask and replays the admitted member', async () => {
    const targetKey = buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } });
    const member = {
      rowId: 'release-reviewer',
      label: 'Release Reviewer',
      as: 'session',
      job: 'Private review job',
      instructions: 'Private review instructions',
      setup: { kind: 'custom', setup: { preferredAgentTargetKey: targetKey } },
    } as const;
    const sibling = { rowId: 'release-builder', label: 'Release Builder', as: 'session', job: 'Build the release' } as const;
    const crew: CrewArtifactV1 = { name: 'Release Crew', members: [sibling, member] };
    const fixture = pendingStartFixture('session.spawn_new', { initialCrew: crew, selectedCrewRowId: member.rowId });

    const proposed = await fixture.ask();
    expect(proposed, JSON.stringify(proposed)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(fixture.starts).toHaveLength(0);
    const { request } = await fixture.observe();
    expect(request).toMatchObject({ status: 'open', summary: expect.stringContaining(crew.name) });
    expect(request.summary).toContain(member.label);
    expect(JSON.stringify(request)).not.toContain(member.job);
    expect(JSON.stringify(request)).not.toContain(member.instructions);

    fixture.replaceCrew({ ...crew, members: [sibling, { ...member, label: 'Edited Reviewer', job: 'Edited job' }] });
    const decision = await fixture.approve();

    expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true });
    expect((await fixture.observe()).request).toMatchObject({ status: 'executed' });
    expect(fixture.starts).toHaveLength(1);
    expect(fixture.starts[0]?.initialSessionRolesV1?.startedCrewRow).toEqual({
      rowId: member.rowId, title: member.label, job: member.job, instructions: member.instructions, crewName: crew.name,
    });
    expect(fixture.starts[0]?.manager).toBeUndefined();
    expect(fixture.starts[0]?.initialSessionRolesV1?.inheritedFrom).toBeUndefined();
    expect(fixture.starts[0]?.initialSessionRolesV1?.crew).toBeUndefined();
    expect(fixture.crewReads()).toBe(1);
  });

  it.each(['recorded', 'before recording'] as const)('starts only the Profile version a person approved when the Profile changes while the request is pending (%s)', async written => {
    const f = pendingStartFixture('session.spawn_new');
    const proposed = await f.ask();
    expect(proposed, JSON.stringify(proposed)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(f.starts).toEqual([]);
    // The review lists what will run, the Profile's skills included.
    const reviewRows = describeApprovalActionFields({ actionId: 'session.spawn_new', actionArgs: f.approval.stored!.actionArgs }).rows;
    expect(JSON.stringify(reviewRows)).toContain('review');
    // The Profile's tool-call choice is shown too, though the caller never named it.
    expect(reviewRows).toContainEqual(expect.objectContaining({ path: 'initialToolCalls', value: 'hidden' }));
    // The version is recorded; the Profile's environment never joins a request.
    expect(f.approval.stored).toMatchObject({ launchProfile: { profileId: 'seed-profile', revision: { record: 1 } } });
    expect(JSON.stringify(f.approval.stored)).not.toContain('staging-env-value');
    if (written === 'before recording') {
      // A request stored before its Profile version was recorded: the raw start alone.
      const { launchProfile: _recorded, ...older } = f.approval.stored as ApprovalRequest & { launchProfile?: unknown };
      const { capabilitySelection: _selection, initialToolCalls: _toolCalls, ...actionArgs } = older.actionArgs as Record<string, unknown>;
      f.approval.stored = ApprovalRequestSchema.parse({ ...older, actionArgs });
    }

    f.editProfile();
    await f.approve();
    expect(f.readCount()).toBe(1);
    if (written === 'before recording') {
      // Nothing runs with settings nobody saw; the typed reason tells the person to ask again.
      expect(f.starts).toEqual([]);
      expect(f.approval.stored).toMatchObject({ status: 'failed', execution: { ok: false,
        errorCode: 'approval_stale', details: { reason: 'launch_profile_unrecorded' } } });
      return;
    }
    expect(f.starts).toHaveLength(1);
    const [start] = f.starts;
    expect(start?.capabilitySelection?.skills?.forceIncludeSkillIds).toEqual(['review']);
    expect(start?.admittedInput?.initialToolCalls).toBe('hidden');
    // The launching Machine receives the approved version, so it can refuse the edited Profile's environment.
    expect(start?.admittedInput).toMatchObject({ profileId: 'seed-profile', profileRevision: { record: 1 } });
  });

  it('refuses a saved nested approval that recorded only its Profile revision', async () => {
    const f = pendingStartFixture('discussion.invite');
    expect(await f.ask()).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    // The predecessor wrote the revision, with the raw authored Discussion launch in actionArgs.
    f.approval.stored = ApprovalRequestSchema.parse({ ...f.approval.stored,
      launchProfile: { profileId: 'seed-profile', revision: { record: 1 } } });
    await f.approve();
    expect(f.approval.stored).toMatchObject({ status: 'failed',
      execution: { ok: false, effectAttempted: false, errorCode: 'approval_stale', details: { reason: 'launch_profile_unrecorded' } } });
    expect(f.reservationCount()).toBe(0);
    expect(f.starts).toHaveLength(0);
  });

  it('refuses a stored Discussion selection that can replace unrelated launch fields', async () => {
    const f = pendingStartFixture('discussion.invite');
    expect(await f.ask()).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    const request = f.approval.stored;
    if (request?.v !== 2 || !request.launchProfile) throw new Error('Expected the stored Discussion approval');
    expect(ApprovalRequestSchema.safeParse({ ...request, launchProfile: { ...request.launchProfile,
      nested: { kind: 'discussion', selection: { fields: { title: 'Unadmitted title' }, omitted: ['profileId'] } },
    } }).success).toBe(false);
    expect(ApprovalRequestSchema.safeParse({ ...request, launchProfile: { ...request.launchProfile,
      nested: { kind: 'discussion', selection: { initialToolCalls: 'hidden' } },
    } }).success).toBe(false);
  });

  it('keeps the authored Discussion launch out of the private selection for replay', async () => {
    const f = pendingStartFixture('discussion.invite');
    expect(await f.ask()).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(f.approval.stored).toMatchObject({ launchProfile: { nested: { kind: 'discussion' } } });
    const nested = f.approval.stored?.v === 2 ? f.approval.stored.launchProfile?.nested : undefined;
    expect(JSON.stringify(nested)).not.toContain('"/repo"');
  });

  it.each(['open', 'executed'] as const)('publishes only the Discussion Profile receipt (%s)', async status => {
    const f = pendingStartFixture('discussion.invite');
    expect(await f.ask()).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    if (status === 'executed') expect(await f.approve()).toMatchObject({ ok: true });
    const request = f.approval.stored!;
    expect(request.status).toBe(status);
    const receipt = { profileId: 'seed-profile', revision: { record: 1 } };
    const published = ApprovalRequestPublicReadSchema.parse(projectApprovalRequestForPublicRead(request));
    if (status === 'executed') {
      expect(request).toHaveProperty('actionArgs', null);
      expect(request).toHaveProperty('launchProfile', receipt);
    }
    expect(published).toHaveProperty('launchProfile', receipt);
    if (status === 'open' && request.v === 2) {
      expect(ApprovalRequestPublicReadSchema.safeParse({ ...published, launchProfile: request.launchProfile }).success).toBe(false);
    }
  });

  it('retires the admitted Saved Secret binding from the approved Discussion', async () => {
    const ref = formatSharedSavedSecretRefV1('private-review-preset-secret');
    const f = pendingStartFixture('discussion.invite', { secretRef: ref });
    expect(await f.ask()).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(f.approval.stored).toMatchObject({ admittedPresetSecretBindingsV1: { bindings: { TOKEN: { ref } } } });
    expect(projectApprovalRequestForPublicRead(f.approval.stored!)).not.toHaveProperty('admittedPresetSecretBindingsV1');
    expect(await f.approve()).toMatchObject({ ok: true });
    expect(f.starts[0]?.context).toMatchObject({ admittedPresetSecretBindingsV1: { bindings: { TOKEN: { ref } } } });
    expect(f.approval.stored).toMatchObject({ status: 'executed' });
    expect(f.approval.stored).not.toHaveProperty('admittedPresetSecretBindingsV1');
  });

  it('holds an approved Discussion invitation to the Profile version its request showed', async () => {
    const f = pendingStartFixture('discussion.invite');
    const proposed = await f.ask();
    expect(proposed, JSON.stringify(proposed)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(f.approval.stored).toMatchObject({ launchProfile: { profileId: 'seed-profile', revision: { record: 1 } } });
    f.editProfile();
    const decision = await f.approve();
    expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true });
    expect(f.starts, JSON.stringify({ decision, request: f.approval.stored })).toHaveLength(1);
    expect(f.approval.stored).toMatchObject({ status: 'executed', actionArgs: null, execution: { ok: true },
      launchProfile: { profileId: 'seed-profile', revision: { record: 1 } } });
    expect(f.starts[0]?.admittedInput).toMatchObject({ profileId: 'seed-profile', profileRevision: { record: 1 },
      initialToolCalls: 'hidden', capabilitySelection: { skills: { forceIncludeSkillIds: ['review'] } } });
    expect(f.readCount()).toBe(1);
    // Home stores and later compares the participant's launch; the version stays out of it.
    expect(f.starts[0]?.discussionParticipantLaunch).not.toHaveProperty('profileRevision');
  });
});
