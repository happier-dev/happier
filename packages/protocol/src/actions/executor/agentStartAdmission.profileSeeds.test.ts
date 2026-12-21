import { formatSharedSavedSecretRefV1 } from '../../account/settings/savedSecretReferenceV1.js';
import { ActionsSettingsV1Schema } from '../actionSettings.js';
import { decideApprovalRequestTransition } from '../../approvals/approvalRequestTransition.js';
import { ApprovalRequestSchema, type ApprovalRequest } from '../../approvals/approvalRequestV1.js';
import { ApprovalRequestPublicReadSchema } from '../../approvals/approvalRequestPublicRead.js';
import { describeApprovalActionFields, projectApprovalRequestForPublicRead } from '../actionApprovalPresentation.js';
import { describe, expect, it } from 'vitest';
import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from '../actionExecutor.js';
import { createProfileActionExecuteV1 } from '../../profiles/profileActionsV1.js';
import { createProfileOperations } from '../../profiles/profileOperations.js';
import { ProfileRecordV1Schema } from '../../profiles/profileRecordSchemaV1.js';
import { roleInstructionsFromTextV1 } from '../../prompts/roles/roleInstructionsV1.js';
import { SESSION_PRESET_BODY_VERSION } from '../../profiles/v2/schema.js';
import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { SessionCapabilitySelectionAuthoringV1Schema } from '../../reach/sessionCapabilitySelectionV1.js';
import { buildSessionSpawnNewArgs } from './sessionSpawn.js';
import { DiscussionInviteInputV1Schema } from '../../discussions/actions.js';
import { DiscussionModelParticipantLaunchV1Schema, modelParticipantLaunchesEqual } from '../../discussions/modelParticipantLaunch.js';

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

describe('Preset capabilities at new Session admission', () => {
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
      directory: { kind: 'path', path: '/repo' }, presetId: 'unknown-profile',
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
      presetId: profile.id, ...(caller === 'fresh' ? { initialToolCalls: 'shown' } : {}), capabilitySelection: { skills: {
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

  /** One waiting approval for an Agent's start; the Profile row can change before the person decides. */
  function pendingStartFixture(actionId: 'session.spawn_new' | 'discussion.invite', secretRef?: string) {
    const profile = { v: SESSION_PRESET_BODY_VERSION, id: 'seed-profile', name: 'Seed Profile', createdAt: 1, updatedAt: 1, toolCalls: 'hidden',
      capabilitySelection: { skills: { forceIncludeSkillIds: ['review'] } },
      ...(secretRef ? { envVarRequirements: [{ name: 'TOKEN', kind: 'secret', required: true }] } : {}),
      extraEnvironmentVariables: [{ name: 'DEPLOY_TARGET', value: 'staging-env-value' }] };
    const row = { revision: 1, record: ProfileRecordV1Schema.parse({ v: 1, id: profile.id, definition: { kind: 'inline', profile },
      enabled: true, secretBindings: secretRef ? { TOKEN: secretRef } : {} }) };
    let catalogReads = 0;
    const profileActionExecute = createProfileActionExecuteV1({ operations: createProfileOperations({
      // Account catalog persistence is the boundary; Profile read/admission stays real.
      readCatalog: () => {
        catalogReads += 1;
        return { status: 'ready', source: 'destination', authority: 'inactive', control: null,
          controlRevision: 'absent', records: [{ ...row }], diagnostics: [], referenceGuardRevision: 1 };
      },
      writeRecord: async () => { throw new Error('Admission must not change the Profile'); },
      deleteRecord: async () => { throw new Error('Admission must not delete the Profile'); },
    }) });
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const launch = { executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'path', path: '/repo' },
      agentTarget, presetId: profile.id } as const;
    const targetKey = buildBackendTargetKeyV2(agentTarget);
    const caller = { kind: 'session', sessionId: 'parent', starterDepth: 0, turnDepth: 0 } as const;
    const startContext: NonNullable<ActionExecutorContext['agentStartContext']> = { caller,
      baseline: { machineId: 'machine', directory: '/repo', configuration: { agentTarget } },
      roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'default' };
    const approval: { stored: ApprovalRequest | null } = { stored: null };
    const starts: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
    // The slot already exists with the original authored launch and no bound Session.
    const retainedLaunch = DiscussionModelParticipantLaunchV1Schema.parse(launch);
    let homeReservations = 0;
    const executor = createActionExecutor({ profileActionExecute,
      // Session input transport returns the delivery receipt after replay.
      sessionSendMessage: async ({ localId }) => {
        if (!localId) throw new Error('Expected the replay delivery id');
        return { status: 'accepted', localId };
      },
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
    const ask = (explicit = false) => {
      const actionArgs = actionId === 'session.spawn_new'
        ? { ...launch, creationKey: 'profile-approval-session' }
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
    const approve = () => executor.execute('approval.request.decide', { artifactId: 'profile-approval', decision: 'approve' },
      { surface: 'ui', authority: 'present_user', runtimeAccountId: 'account', serverId: 'home', serverIdentityId: 'home' });
    const editProfile = () => {
      row.revision += 1;
      row.record = ProfileRecordV1Schema.parse({ ...row.record, definition: { kind: 'inline',
        profile: { ...profile, toolCalls: 'shown', capabilitySelection: { skills: { forceIncludeSkillIds: ['review', 'deploy'] } },
          extraEnvironmentVariables: [{ name: 'DEPLOY_TARGET', value: 'production' }] } } });
    };
    return { approval, starts, ask, approve, editProfile, readCount: () => catalogReads, reservationCount: () => homeReservations };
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
      presetId: 'seed-profile', profileRevision: { record: 1 }, initialToolCalls: 'hidden',
      capabilitySelection: { skills: { forceIncludeSkillIds: ['review'] } },
    });
    expect(f.readCount()).toBe(1);
    expect(f.reservationCount()).toBe(actionId === 'discussion.invite' ? 1 : 0);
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
    expect(start?.admittedInput).toMatchObject({ presetId: 'seed-profile', profileRevision: { record: 1 } });
  });

  it('refuses a saved nested approval that recorded only its Profile revision', async () => {
    const f = pendingStartFixture('discussion.invite');
    expect(await f.ask()).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    // The predecessor wrote the revision, with the raw authored Discussion launch in actionArgs.
    const recordedOnly = ApprovalRequestSchema.safeParse({ ...f.approval.stored,
      launchProfile: { profileId: 'seed-profile', revision: { record: 1 } } });
    expect(recordedOnly.success).toBe(true);
    if (!recordedOnly.success) throw recordedOnly.error;
    f.approval.stored = recordedOnly.data;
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
      nested: { kind: 'discussion', selection: { fields: { title: 'Unadmitted title' }, omitted: ['presetId'] } },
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
    const f = pendingStartFixture('discussion.invite', ref);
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
    expect(f.starts[0]?.admittedInput).toMatchObject({ presetId: 'seed-profile', profileRevision: { record: 1 },
      initialToolCalls: 'hidden', capabilitySelection: { skills: { forceIncludeSkillIds: ['review'] } } });
    expect(f.readCount()).toBe(1);
    // Home stores and later compares the participant's launch; the version stays out of it.
    expect(f.starts[0]?.discussionParticipantLaunch).not.toHaveProperty('profileRevision');
  });
});
