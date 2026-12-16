import { ActionsSettingsV1Schema } from '../actionSettings.js';
import { decideApprovalRequestTransition } from '../../approvals/approvalRequestTransition.js';
import { ApprovalRequestSchema, type ApprovalRequest } from '../../approvals/approvalRequestV1.js';
import { describeApprovalActionFields } from '../actionApprovalPresentation.js';
import { describe, expect, it } from 'vitest';
import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from '../actionExecutor.js';
import { ExternalActionExecutionAuthorizationV1Schema } from '../externalActionApi.js';
import { createProfileActionExecuteV1 } from '../../profiles/profileActionsV1.js';
import { createProfileOperations } from '../../profiles/profileOperations.js';
import { ProfileRecordV1Schema } from '../../profiles/profileRecordSchemaV1.js';
import { SessionCapabilitySelectionAuthoringV1Schema } from '../../reach/sessionCapabilitySelectionV1.js';
import { buildSessionSpawnNewArgs } from './sessionSpawn.js';

it.each([
  { admitted: 'builtin:external_restricted', requested: undefined, expected: 'builtin:external_restricted' },
  { admitted: 'builtin:external_restricted', requested: null, expected: null },
] as const)('starts a Session using the Workflow admission even without its original Event ($requested)', ({ admitted, requested, expected }) => {
  const context = {
    surface: 'agent' as const, authority: 'account_automation' as const, serverId: 'home',
    actionCaller: { kind: 'workflowRun' as const, runId: 'child-run', authorization: {
      principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const,
    } },
    newSessionApprovalProfileId: admitted,
  };
  expect(buildSessionSpawnNewArgs({ creationKey: 'session-lifetime', approvalProfileId: requested }, context))
    .toMatchObject({ approvalProfileId: expected });
});

describe('Profile seeds at new Session admission', () => {
  it.each([false, true])('refuses an unknown explicit Profile without Session birth or approval (inherited target=%s)', async inherited => {
    let catalogReads = 0;
    let births = 0;
    let approvals = 0;
    const profileActionExecute = createProfileActionExecuteV1({ operations: createProfileOperations({
      // Account catalog persistence is the boundary; Profile read/admission stays real.
      readCatalog: () => {
        catalogReads += 1;
        return { status: 'ready', source: 'destination', authority: 'inactive', control: null,
          controlRevision: 'absent', records: [], diagnostics: [], referenceGuardRevision: 1 };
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
      expect({ births, approvals }).toEqual({ births: 0, approvals: 0 });
    }
    expect(catalogReads).toBeGreaterThan(0);
    expect(diagnostics).toContainEqual({ phase: 'agent_start_context', refusalReason: 'profile_unavailable' });
  });

  it("takes another person's signed start as admitted, without reading the installed Account's Profiles", async () => {
    let spawned: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0] | undefined;
    const executor = createActionExecutor({
      profileActionExecute: async () => { throw new Error('The installed Account must not answer for another person'); },
      sessionSpawnNew: async input => {
        spawned = input;
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
      },
    });
    const target = { kind: 'machine', machineId: 'machine' } as const;
    const externalActionExecutionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-start',
      binding: { actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
        accountId: 'requester', custodianAccountId: 'machine-owner', serverIdentityId: 'home', machineId: target.machineId,
        installationId: 'installation', requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43), target, restrictedTarget: true } });
    const result = await executor.execute('session.spawn_new', { creationKey: 'scoped-start', profileId: 'requester-profile',
      initialToolCalls: 'hidden', executionTarget: { serverId: 'home', machineId: target.machineId }, directory: { kind: 'path', path: '/repo' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
    { surface: 'ui', authority: 'present_user', serverId: 'home', actionCaller: { kind: 'host' }, externalActionExecutionAuthorization,
      // The receiving daemon continues the start its verified ingress admitted.
      externalActionContinuation: true });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(spawned?.admittedInput).toMatchObject({ profileId: 'requester-profile', initialToolCalls: 'hidden' });
  });

  it.each(['user', 'inherited', 'role', 'fresh'] as const)('adds the final Profile seeds once and keeps explicit exclusions (%s)', async caller => {
    const profile = { v: 2, id: 'seed-profile', name: 'Seed Profile', createdAt: 1, updatedAt: 1, toolCalls: 'hidden' };
    let record = ProfileRecordV1Schema.parse({ v: 1, id: profile.id, definition: { kind: 'inline', profile },
      enabled: true, promptStack: [], secretBindings: {}, skillSeeds: ['lint', 'review'] });
    let catalogReads = 0;
    const profileActionExecute = createProfileActionExecuteV1({ operations: createProfileOperations({
      readCatalog: () => { catalogReads += 1; return { status: 'ready', source: 'destination', authority: 'inactive', control: null,
        controlRevision: 'absent', records: [{ record, revision: 1 }], diagnostics: [], referenceGuardRevision: 1 }; },
      writeRecord: async () => { throw new Error('Admission must not change the Profile'); },
      deleteRecord: async () => { throw new Error('Admission must not delete the Profile'); },
    }) });
    let spawned: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0] | undefined;
    const executor = createActionExecutor({ profileActionExecute, sessionSpawnNew: async input => {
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
      : caller === 'role' ? { ...input, profileId: 'superseded-unknown-profile', roleId: 'reviewer' } : input,
      caller === 'user' ? { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home' }
      : { surface: 'agent', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'account', defaultSessionId: 'parent',
        actionCaller: agentCaller, callerPermissionMode: 'default',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
        sessionInputSource: { sourceSessionId: 'parent', sourceTurnId: 'turn', via: 'action' },
        agentStartContext: { caller: agentCaller, callerPermissionCeiling: 'default',
          baseline: { machineId: 'machine', directory: '/repo', configuration: { agentTarget } },
          ledSubtreeSessionIds: [], workDepthLimit: 4, roles: caller === 'role' ? {
            reviewer: { roleId: 'reviewer', name: 'Reviewer', instructions: 'Review the work.', profileId: profile.id,
              engine: { agentTargetKey: 'agent:happier.agent.codex/codex' }, runsAs: { kind: 'session' },
              workspaceWrites: 'allow', secondOpinion: 'off', enabled: true },
          } : {} },
      });
    if (prepared.kind !== 'ready') throw new Error(`Expected admitted preparation: ${JSON.stringify(prepared.result)}`);
    // Preparation admitted the Profile; changing it before the run doesn't change the admitted start.
    if (caller === 'fresh') record = ProfileRecordV1Schema.parse({ ...record, skillSeeds: ['lint', 'format'] });
    const admitted = await prepared.invocation.run();
    expect(admitted, JSON.stringify(admitted)).toMatchObject({ ok: true });
    expect(spawned).toMatchObject({ capabilitySelection: { skills: {
      forceIncludeSkillIds: ['custom', 'review'], forceExcludeSkillIds: ['lint'], excludeNativeSkillNames: ['native'],
    }, mcp: input.capabilitySelection.mcp } });
    expect(spawned?.admittedInput?.initialToolCalls).toBe(caller === 'fresh' ? 'shown' : 'hidden');
    if (!admitted.ok) throw new Error('Expected admission');
    expect(SessionCapabilitySelectionAuthoringV1Schema.safeParse(spawned?.capabilitySelection).success).toBe(true);
    // One actual Account catalog read supplies the final seeds; an early probe
    // must not add a second read to the same new-Session invocation.
    expect(catalogReads).toBe(1);
  });

  /** One waiting approval for an Agent's start; the Profile row can change before the person decides. */
  function pendingStartFixture(actionId: 'session.spawn_new' | 'discussion.invite') {
    const profile = { v: 2, id: 'seed-profile', name: 'Seed Profile', createdAt: 1, updatedAt: 1, toolCalls: 'hidden',
      extraEnvironmentVariables: [{ name: 'DEPLOY_TARGET', value: 'staging-env-value' }] };
    const row = { revision: 1, record: ProfileRecordV1Schema.parse({ v: 1, id: profile.id, definition: { kind: 'inline', profile },
      enabled: true, promptStack: [], secretBindings: {}, skillSeeds: ['review'] }) };
    const profileActionExecute = createProfileActionExecuteV1({ operations: createProfileOperations({
      // Account catalog persistence is the boundary; Profile read/admission stays real.
      readCatalog: () => ({ status: 'ready', source: 'destination', authority: 'inactive', control: null,
        controlRevision: 'absent', records: [{ ...row }], diagnostics: [], referenceGuardRevision: 1 }),
      writeRecord: async () => { throw new Error('Admission must not change the Profile'); },
      deleteRecord: async () => { throw new Error('Admission must not delete the Profile'); },
    }) });
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const launch = { executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'path', path: '/repo' },
      agentTarget, profileId: profile.id } as const;
    const caller = { kind: 'session', sessionId: 'parent', starterDepth: 0, turnDepth: 0 } as const;
    const startContext: NonNullable<ActionExecutorContext['agentStartContext']> = { caller,
      baseline: { machineId: 'machine', directory: '/repo', configuration: { agentTarget } },
      roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'default' };
    const approval: { stored: ApprovalRequest | null } = { stored: null };
    const starts: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
    const executor = createActionExecutor({ profileActionExecute,
      sessionSpawnNew: async input => { starts.push(input);
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' }; },
      // Home's reservation of the participant slot is an HTTP boundary.
      discussionAction: async () => ({ discussionId: 'discussion', ownerAccountId: 'account', access: 'owner', grants: [], changed: true,
        modelParticipant: { participant: { kind: 'model', participantSlotId: 'reviewer-slot' }, launch, sessionId: null,
          answerPolicy: 'when_addressed', createdAt: 1 } }),
      // Approval storage, Home's origin currentness and the caller's start context are boundaries;
      // the request, the decision and the replay stay real.
      approvalsCreate: async ({ request }) => {
        approval.stored = ApprovalRequestSchema.parse(request);
        return { artifactId: 'profile-approval' };
      },
      approvalsGet: async () => approval.stored,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        const transition = decideApprovalRequestTransition(approval.stored!, request, { expectedStatus });
        if (!transition.ok) return transition;
        approval.stored = ApprovalRequestSchema.parse(request);
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async ({ origin }) => origin.serverId === 'home',
      resolveAgentStartContext: async () => startContext,
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
        actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } },
        ...(actionId === 'discussion.invite' ? { approvalWaivedSurfaces: { 'session.spawn_new': ['agent', 'ui'] } } : {}) }),
    });
    const ask = () => executor.execute(actionId, actionId === 'session.spawn_new'
      ? { ...launch, creationKey: 'profile-approval-session' }
      : { discussionId: 'discussion', participant: { kind: 'model', participantSlotId: 'reviewer-slot', launch } },
    { surface: 'agent', authority: 'account_automation', serverId: 'home',
      serverIdentityId: 'home', runtimeAccountId: 'account', defaultSessionId: 'parent', actionCaller: caller,
      callerPermissionMode: 'default',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      sessionInputSource: { sourceSessionId: 'parent', sourceTurnId: 'turn', via: 'action' },
      agentStartContext: startContext });
    // Delivering the outcome back to the requesting Session is outside these checks.
    const approve = () => executor.execute('approval.request.decide', { artifactId: 'profile-approval', decision: 'approve' },
      { surface: 'ui', authority: 'present_user', runtimeAccountId: 'account', serverId: 'home', serverIdentityId: 'home' });
    const editProfile = () => {
      row.revision += 1;
      row.record = ProfileRecordV1Schema.parse({ ...row.record, skillSeeds: ['review', 'deploy'], definition: { kind: 'inline',
        profile: { ...profile, toolCalls: 'shown', extraEnvironmentVariables: [{ name: 'DEPLOY_TARGET', value: 'production' }] } } });
    };
    return { approval, starts, ask, approve, editProfile };
  }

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

  it('holds an approved Discussion invitation to the Profile version its request showed', async () => {
    const f = pendingStartFixture('discussion.invite');
    const proposed = await f.ask();
    expect(proposed, JSON.stringify(proposed)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(f.approval.stored).toMatchObject({ launchProfile: { profileId: 'seed-profile', revision: { record: 1 } } });
    f.editProfile();
    await f.approve();
    expect(f.starts, JSON.stringify(f.approval.stored)).toHaveLength(1);
    expect(f.starts[0]?.admittedInput).toMatchObject({ profileId: 'seed-profile', profileRevision: { record: 1 } });
    // Home stores and later compares the participant's launch; the version stays out of it.
    expect(f.starts[0]?.discussionParticipantLaunch).not.toHaveProperty('profileRevision');
  });
});
