import { ApprovalRequestV2Schema } from '../approvals/approvalRequestV1.js';
import { describe, expect, it } from 'vitest';
import { SESSION_PRESET_BODY_VERSION } from '../profiles/v2/schema.js';
import { buildBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import { createActionExecutor } from './actionExecutor.js';
import { getActionSpec } from './actionSpecs.js';
import { DiscussionInviteResponseV1Reader } from '../discussions/participants.js';
import type { ActionExecutorDeps } from './executor/types.js';
import { DiscussionInviteInputV1Schema, DiscussionParticipantRemoveInputV1Schema, type DiscussionInviteInputV1 } from '../discussions/actions.js';
import { normalizeActionsSettingsV1 } from './actionSettings.js';
import { createProfileActionExecuteV1 } from '../profiles/profileActionsV1.js';
import { BUILT_IN_ROLES_V1 } from '../prompts/roles/builtInRolesV1.js';
import { createProfileOperations } from '../profiles/profileOperations.js';
import { buildCrewArtifactHeaderV1 } from '../sessions/crews/crewArtifactV1.js';
import { buildManagedSessionDefaultsContext } from '../teams/managedDefaults.js';
import { projectSessionSpawnStartV1 } from '../sessions/creation/projectSessionSpawnStartV1.js';
import { ProfileRecordV1Schema } from '../profiles/profileRecordSchemaV1.js';
import { createDiscussionParticipantLaunchSaltV1, discussionParticipantLaunchTagV1,
  modelParticipantLaunchesEqual, projectDiscussionModelParticipantLaunchV1 } from '../discussions/modelParticipantLaunch.js';
import { SessionSpawnNewInputV2Schema } from '../sessions/creation/sessionSpawnNewInputV2.js';

const launch = {
  executionTarget: { serverId: 'home', machineId: 'selected-machine' },
  directory: { kind: 'path', path: '/work' },
  agentTarget: { kind: 'agent', identity: { pluginId: 'acme.agents', localId: 'reviewer' } },
  permissionMode: 'read-only',
} as const;
const request = { discussionId: 'discussion',
  participant: { kind: 'model', participantSlotId: 'reviewer-slot', launch } } as const;
const grantResult = { discussionId: 'discussion', ownerAccountId: 'owner', access: 'owner', grants: [], changed: true } as const;
const context = { surface: 'ui', authority: 'present_user', serverId: 'home',
  actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
    'discussion.invite': ['ui'], 'discussion.archive': ['ui'],
    'session.spawn_new': ['ui'], 'session.stop': ['ui'], 'session.archive': ['ui'],
  } }),
} as const;

describe('Discussion model participant Action composition', () => {
  it('rejoins an uncertain ordinary start from the saved slot without sending an initial prompt', async () => {
    // HTTP reservation and native creation are system boundaries. Parsing,
    // Action admission and creation identity use their real canonical owners.
    const births: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
    const executor = createActionExecutor({
      discussionAction: async () => ({ ...grantResult, modelParticipant: {
        participant: { kind: 'model', participantSlotId: 'reviewer-slot' },
        launch, sessionId: null, answerPolicy: 'when_addressed', createdAt: 1,
      } }),
      sessionSpawnNew: async args => {
        births.push(args);
        return births.length === 1 ? { type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' }
          : { type: 'success', disposition: 'rejoined', sessionId: 'ordinary-reviewer', executionTarget: launch.executionTarget,
            organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } };
      },
    } as ActionExecutorDeps);
    const first = await executor.execute('discussion.invite', request, context);
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true,
      result: { modelParticipant: { sessionId: null }, sessionStart: { type: 'pending', outcome: 'unknown' } } });
    const retried = await executor.execute('discussion.invite', request, context);
    expect(retried, JSON.stringify(retried)).toMatchObject({ ok: true,
      result: { modelParticipant: { sessionId: 'ordinary-reviewer' }, sessionStart: { type: 'success', disposition: 'rejoined' } } });
    expect(births).toHaveLength(2);
    expect(births[0]?.sessionCreationTag).toBe(births[1]?.sessionCreationTag);
    for (const birth of births) {
      expect(birth).toMatchObject({ executionTarget: launch.executionTarget, agentTarget: launch.agentTarget,
        permissionMode: 'read-only', discussionParticipant: { discussionId: 'discussion', participantSlotId: 'reviewer-slot' } });
      expect(birth.initialInput).toBeUndefined();
      expect(birth.initialTriggers).toEqual([]);
      // The native transport must retain the public child intent rather than
      // reconstructing it from expanded host-only spawn arguments.
      expect(birth.admittedInput).toEqual({ ...launch,
        creationKey: 'reviewer-slot',
        discussionParticipant: { discussionId: 'discussion', participantSlotId: 'reviewer-slot' },
        initialTriggers: [],
      });
    }
  });

  it('starts with the reserved envelope and refuses a different launch before Session creation', async () => {
    const births: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
    const authored = { ...launch, title: 'Private review title' };
    const salt = createDiscussionParticipantLaunchSaltV1();
    const reserved = { kind: 'sealed' as const, agentIdentity: launch.agentTarget.identity,
      launch: 'account-ciphertext', tag: discussionParticipantLaunchTagV1(authored, salt) };
    let slotLaunch = authored;
    const executor = createActionExecutor({
      discussionAction: async () => ({ ...grantResult, modelParticipant: {
        participant: { kind: 'model', participantSlotId: 'reviewer-slot' },
        launch: slotLaunch, launchReservation: { launch: authored, reserved, salt },
        sessionId: null, answerPolicy: 'when_addressed', createdAt: 1,
      } }),
      sessionSpawnNew: async args => {
        births.push(args);
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' };
      },
    } as ActionExecutorDeps);

    const invite = { ...request, participant: { ...request.participant, launch: authored } };
    const start = await executor.execute('discussion.invite', invite, context);
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { sessionStart: { type: 'pending' } } });
    expect(start.ok && start.result).not.toHaveProperty('modelParticipant.launchReservation');
    expect(births[0]?.discussionParticipantLaunch).toEqual(reserved);
    slotLaunch = { ...authored, title: 'A different title' };
    expect(await executor.execute('discussion.invite', invite, context)).toMatchObject({
      ok: false, errorCode: 'invalid_parameters',
    });
    expect(births).toHaveLength(1);
  });

  it('reads the Home invite with an exact sealed launch and omits the private reservation from Ask observations', () => {
    const salt = createDiscussionParticipantLaunchSaltV1();
    const reserved = { kind: 'sealed' as const, agentIdentity: launch.agentTarget.identity,
      launch: 'account-ciphertext', tag: discussionParticipantLaunchTagV1(launch, salt) };
    const participant = { participant: { kind: 'model', participantSlotId: 'reviewer-slot' },
      sessionId: null, answerPolicy: 'when_addressed', createdAt: 1 };
    const response = { ...grantResult, modelParticipant: { ...participant, launch: reserved } };
    expect(DiscussionInviteResponseV1Reader.parse({ ...response, futureHomeField: true })).toEqual(response);
    expect(DiscussionInviteResponseV1Reader.safeParse({
      ...response, modelParticipant: { ...participant, launch: { ...reserved, futureLaunchField: true } },
    }).success).toBe(false);
    const prepared = { ...response, modelParticipant: { ...participant, launch,
      launchReservation: { launch, reserved, salt } } };
    const projectOutput = getActionSpec('discussion.invite').projectObservationOutput;
    expect(projectOutput?.(prepared)).toEqual({ ...response, modelParticipant: participant });
    expect(projectOutput?.({ ...response, modelParticipant: { ...participant, launch } }))
      .toEqual({ ...response, modelParticipant: { ...participant, launch } });
  });

  it('keeps an ordinary Session invitation independent of model allocation', async () => {
    let births = 0;
    const executor = createActionExecutor({ discussionAction: async () => grantResult,
      sessionSpawnNew: async () => { births++; throw new Error('An existing Session must not allocate a model'); },
    } as ActionExecutorDeps);
    const result = await executor.execute('discussion.invite', { discussionId: 'discussion',
      participant: { kind: 'session', sessionId: 'existing-reviewer' } }, context);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: grantResult });
    expect(births).toBe(0);
  });

  it('rejoins a saved slot through the current proven Home alias without changing its Machine or Agent', async () => {
    const births: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
    const savedLaunch = { ...launch, executionTarget: { ...launch.executionTarget, serverId: 'device-a-home' } };
    const executor = createActionExecutor({ discussionAction: async () => ({ ...grantResult, modelParticipant: {
      participant: { kind: 'model', participantSlotId: 'reviewer-slot' }, launch: savedLaunch,
      sessionId: null, answerPolicy: 'when_addressed', createdAt: 1,
    } }), sessionSpawnNew: async args => { births.push(args);
      return { type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' }; },
    } as ActionExecutorDeps);
    for (const serverId of ['device-a-home', 'device-b-home']) {
      const invite = { ...request, participant: { ...request.participant,
        launch: { ...launch, executionTarget: { ...launch.executionTarget, serverId: 'portable-home' } } } };
      expect(await executor.execute('discussion.invite', invite,
        { ...context, serverId, serverIdentityId: 'portable-home' })).toMatchObject({ ok: true });
    }
    expect(births.map(birth => birth.executionTarget)).toEqual([
      { ...launch.executionTarget, serverId: 'device-a-home' }, { ...launch.executionTarget, serverId: 'device-b-home' },
    ]);
    expect(births[0]?.sessionCreationTag).toBe(births[1]?.sessionCreationTag);
    expect(births.map(birth => birth.agentTarget)).toEqual([launch.agentTarget, launch.agentTarget]);
  });

  it('starts the saved Preset reviewer read-only through another alias of the same Home', async () => {
    const selectedLaunch = { ...launch, profileId: 'review-profile', approvalProfileId: 'custom:mine', modelSelection: { v: 2, updatedAt: 1, ref: { source: 'native', agentTargetKey: buildBackendTargetKeyV2(launch.agentTarget), modelId: 'chosen' } } } as const;
    const targetKey = buildBackendTargetKeyV2(selectedLaunch.agentTarget);
    const births: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
    const record = ProfileRecordV1Schema.parse({ v: 1, id: 'review-profile', enabled: true,
      definition: { kind: 'inline', profile: {
        v: SESSION_PRESET_BODY_VERSION, id: 'review-profile', name: 'Review', createdAt: 1, updatedAt: 1,
        capabilitySelection: { skills: { forceIncludeSkillIds: ['review-seed'] } },
      } },
      secretBindings: {},
    });
    // Only the persisted catalog is substituted; the Profile reader and its
    // Action, parser and seed admission remain the actual internal owners.
    const profileActionExecute = createProfileActionExecuteV1({ operations: createProfileOperations({
      readCatalog: () => ({ status: 'ready', records: [{ record, revision: 1 }], diagnostics: [], referenceGuardRevision: 1,
        source: 'destination', authority: 'active', controlRevision: 1,
        control: { revision: 1, record: { v: 1, phase: 'active', sourceSettingsVersion: 0, migratedLogicalRevision: 0, inventory: [] } } }),
      writeRecord: async () => { throw new Error('Selection must not write Profiles'); },
      deleteRecord: async () => { throw new Error('Selection must not delete Profiles'); },
    }) });
    let slot: unknown;
    const executor = createActionExecutor({ discussionAction: async args => {
      const invite = DiscussionInviteInputV1Schema.parse(args.input);
      if (invite.participant.kind !== 'model') throw new Error('Home stores only a concrete launch');
      slot = JSON.parse(JSON.stringify(invite.participant.launch));
      return { ...grantResult, modelParticipant: { participant: { kind: 'model', participantSlotId: 'reviewer-slot' }, launch: slot, sessionId: null,
        answerPolicy: 'when_addressed', createdAt: 1 } };
    },
      profileActionExecute,
      readSessionStartAgentRouting: key => key === targetKey ? { target: selectedLaunch.agentTarget, key: targetKey } : undefined,
      sessionSpawnNew: async args => { births.push(args);
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' }; },
    } as ActionExecutorDeps);
    const executionTarget = { ...selectedLaunch.executionTarget, serverId: 'other-device-home' };
    const result = await executor.execute('discussion.invite', { ...request,
      participant: { ...request.participant, launch: selectedLaunch } },
    { ...context, serverId: executionTarget.serverId, serverIdentityId: selectedLaunch.executionTarget.serverId });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(births[0]).toMatchObject({ executionTarget, permissionMode: 'read-only' });
    expect(births[0]?.admittedInput).toMatchObject({ sessionPlacement: { kind: 'machine', target: executionTarget } });
    // Another Machine has only the child's own input to claim its slot with; the Home compares that claim with the slot.
    const child = SessionSpawnNewInputV2Schema.parse(JSON.parse(JSON.stringify(births[0]?.admittedInput)));
    expect(modelParticipantLaunchesEqual(slot, projectDiscussionModelParticipantLaunchV1(child)), JSON.stringify({ slot, child })).toBe(true);
    expect(slot).toMatchObject({ modelSelection: selectedLaunch.modelSelection, approvalProfileId: 'custom:mine', permissionMode: 'read-only' });
    expect(slot).not.toHaveProperty('title');
    expect(births[0]?.capabilitySelection?.skills?.forceIncludeSkillIds).toContain('review-seed');
  });

  it.each(['Preset', 'Role'] as const)('stores and starts the resolved read-only launch of a saved %s', async kind => {
    const targetKey = buildBackendTargetKeyV2(launch.agentTarget);
    const { agentTarget: _agent, permissionMode: _permission, ...placement } = launch;
    const role = { ...BUILT_IN_ROLES_V1.builder, name: 'Release reader', engine: { agentTargetKey: targetKey } };
    const record = ProfileRecordV1Schema.parse({ v: 1, id: 'review-profile', enabled: true, secretBindings: {},
      definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: 'review-profile', name: 'Review', createdAt: 1, updatedAt: 1,
        preferredAgentTargetKey: targetKey, defaultPermissionModeByTargetKey: { [targetKey]: 'yolo' } } } });
    const stored: DiscussionInviteInputV1[] = [];
    const births: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
    // Home's slot row, the saved catalogs and native creation are the only substituted boundaries.
    const executor = createActionExecutor({
      discussionAction: async args => {
        const invite = DiscussionInviteInputV1Schema.parse(args.input);
        stored.push(invite);
        if (invite.participant.kind !== 'model') throw new Error('Home stores only a concrete launch');
        return { ...grantResult, modelParticipant: { participant: { kind: 'model', participantSlotId: invite.participant.participantSlotId },
          launch: invite.participant.launch, sessionId: null, answerPolicy: 'when_addressed', createdAt: 1 } };
      },
      roleActionExecute: async () => ({ roleId: 'release-reader', role, shared: false, viewOnly: false, migratedFromV0_2: false }),
      profileActionExecute: createProfileActionExecuteV1({ operations: createProfileOperations({
        readCatalog: () => ({ status: 'ready', records: [{ record, revision: 1 }], diagnostics: [], referenceGuardRevision: 1,
          source: 'destination', authority: 'active', controlRevision: 1,
          control: { revision: 1, record: { v: 1, phase: 'active', sourceSettingsVersion: 0, migratedLogicalRevision: 0, inventory: [] } } }),
        writeRecord: async () => { throw new Error('Selection must not write Profiles'); },
        deleteRecord: async () => { throw new Error('Selection must not delete Profiles'); },
      }) }),
      readSessionStartAgentRouting: key => key === targetKey ? { target: launch.agentTarget, key: targetKey } : undefined,
      sessionSpawnNew: async args => { births.push(args);
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' }; },
    } as ActionExecutorDeps);
    const choice = kind === 'Preset' ? { kind: 'preset', presetId: 'review-profile', presetName: 'Review' } : { kind: 'role', roleId: 'release-reader' };
    const invite = (selected: typeof choice) => executor.execute('discussion.invite', { discussionId: 'discussion',
      participant: { kind: 'agent', participantSlotId: 'reviewer-slot', choice: selected, placement } }, context);

    const result = await invite(choice);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { sessionStart: { type: 'pending' } } });
    expect(stored[0]?.participant).toMatchObject({ kind: 'model', participantSlotId: 'reviewer-slot', launch: { ...launch,
      ...(kind === 'Preset' ? { profileId: 'review-profile', title: 'Review' } : { roleId: 'release-reader', title: 'Release reader' }) } });
    expect(births[0]).toMatchObject({ agentTarget: launch.agentTarget, permissionMode: 'read-only',
      discussionParticipant: { discussionId: 'discussion', participantSlotId: 'reviewer-slot' } });
    if (kind === 'Preset') {
      expect(await invite({ kind: 'preset', presetId: 'deleted', presetName: 'Deleted' })).toMatchObject({ ok: false,
        errorCode: 'target_unavailable', details: { reason: 'profile_unavailable' } });
      expect(stored).toHaveLength(1);
      expect(births).toHaveLength(1);
    }
  });

  it('archives only the owned backing Session through ordinary stop and archive, including a lost-remove retry', async () => {
    // These ports model the actual Session process and persistent lifecycle boundaries.
    const sessions = new Map([['ordinary-reviewer', { active: true, archived: false }],
      ['existing-reviewer', { active: true, archived: false }]]);
    const ownedSession = { discussionId: 'discussion', participantSlotId: 'reviewer-slot', sessionId: 'ordinary-reviewer' };
    const executor = createActionExecutor({
      discussionAction: async ({ input }) => ({ ...grantResult,
        ...(DiscussionParticipantRemoveInputV1Schema.parse(input).participant.kind === 'model' ? { ownedSession } : {}) }),
      sessionStop: async ({ sessionId }) => {
        const state = sessions.get(sessionId);
        if (!state) throw new Error('Unknown Session');
        if (!state.active) return { sessionId, stopped: false,
          stopOutcome: { status: 'already_stopped', reason: 'no_runtime_session_inactive' } };
        state.active = false;
        return { ok: true, sessionId, stopped: true };
      },
      sessionArchiveSet: async ({ sessionId, archived }) => {
        const state = sessions.get(sessionId);
        if (!state || state.active) throw new Error('Only an inactive Session can archive');
        state.archived = archived;
        return { ok: true, sessionId, archivedAt: archived ? 1 : null };
      },
    } as ActionExecutorDeps);
    const input = { discussionId: 'discussion', participant: { kind: 'model', participantSlotId: 'reviewer-slot' } };
    const removed = await executor.execute('discussion.participant.remove', input, context);
    expect(removed, JSON.stringify(removed)).toMatchObject({ ok: true, result: { ownedSession } });
    expect(await executor.execute('discussion.participant.remove', input, context)).toMatchObject({ ok: true });
    expect(await executor.execute('discussion.participant.remove', { discussionId: 'discussion',
      participant: { kind: 'session', sessionId: 'existing-reviewer' } }, context)).toMatchObject({ ok: true });
    expect(sessions.get('ordinary-reviewer')).toEqual({ active: false, archived: true });
    expect(sessions.get('existing-reviewer')).toEqual({ active: true, archived: false });
    expect(await executor.execute('session.unarchive', { sessionId: 'ordinary-reviewer' }, context)).toMatchObject({ ok: true });
    expect(sessions.get('ordinary-reviewer')).toEqual({ active: false, archived: false });
  });

  it('refuses a foreign ownership descriptor before any Session lifecycle effect', async () => {
    let lifecycleEffects = 0;
    const executor = createActionExecutor({ discussionAction: async () => ({ ...grantResult,
      ownedSession: { discussionId: 'another-discussion', participantSlotId: 'reviewer-slot', sessionId: 'ordinary-reviewer' } }),
      sessionStop: async () => { lifecycleEffects++; return { ok: true, stopped: true }; },
      sessionArchiveSet: async () => { lifecycleEffects++; return { ok: true }; },
    } as ActionExecutorDeps);
    const result = await executor.execute('discussion.participant.remove', { discussionId: 'discussion',
      participant: { kind: 'model', participantSlotId: 'reviewer-slot' } }, context);
    expect(result).toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
    expect(lifecycleEffects).toBe(0);
  });

  it('rejects a model selected in another Home before reserving or allocating it', async () => {
    let effects = 0;
    const executor = createActionExecutor({ discussionAction: async () => { effects++; return grantResult; },
      sessionSpawnNew: async () => { effects++; throw new Error('Must not allocate'); },
    } as ActionExecutorDeps);
    expect(await executor.execute('discussion.invite', { ...request, participant: { ...request.participant,
      launch: { ...launch, executionTarget: { ...launch.executionTarget, serverId: 'other-home' } } } }, context))
      .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
    expect(effects).toBe(0);
  });

  it.each([
    { step: 'stop', stopConfirmed: false, errorCode: 'session_stop_unconfirmed' },
    { step: 'archive', stopConfirmed: true, errorCode: 'session_active' },
  ] as const)('reports committed removal beside a failed Session $step and can still finish cleanup', async ({ step, stopConfirmed, errorCode }) => {
    const ownedSession = { discussionId: 'discussion', participantSlotId: 'reviewer-slot', sessionId: 'ordinary-reviewer' };
    let inRoster = true;
    let archivePermitted = false;
    let archived = false;
    const executor = createActionExecutor({
      discussionAction: async () => {
        const changed = inRoster;
        inRoster = false;
        return { ...grantResult, changed, ownedSession };
      },
      sessionStop: async ({ sessionId }) => ({ sessionId, stopped: stopConfirmed || archivePermitted }),
      sessionArchiveSet: async ({ sessionId }) => {
        if (step === 'stop' && !archivePermitted) throw new Error('Cannot archive without confirmed Stop');
        if (!archivePermitted) return { ok: false, errorCode, error: errorCode };
        archived = true;
        return { sessionId, archivedAt: 1 };
      },
    } as ActionExecutorDeps);
    const input = { discussionId: 'discussion', participant: { kind: 'model', participantSlotId: 'reviewer-slot' } };
    const removed = await executor.execute('discussion.participant.remove', input, context);
    expect(inRoster).toBe(false);
    expect(removed).toMatchObject({ ok: true, result: { changed: true, ownedSession,
      sessionCleanupFailure: { step, failure: { ok: false, errorCode } } } });
    expect(archived).toBe(false);

    archivePermitted = true;
    const retried = await executor.execute('discussion.participant.remove', input, context);
    expect(retried).toMatchObject({ ok: true, result: { changed: false } });
    expect(retried.ok && retried.result).not.toHaveProperty('sessionCleanupFailure');
    expect(archived).toBe(true);
  });

  it('keeps a server-issued backing identity exact even when it resembles a Session selector', async () => {
    const affected: string[] = [];
    const executor = createActionExecutor({ discussionAction: async () => ({ ...grantResult,
      ownedSession: { discussionId: 'discussion', participantSlotId: 'reviewer-slot', sessionId: 'manager' } }),
      sessionStop: async ({ sessionId }) => { affected.push(sessionId); return { sessionId, stopped: true }; },
      sessionArchiveSet: async ({ sessionId }) => { affected.push(sessionId); return { sessionId, archivedAt: 1 }; },
    } as ActionExecutorDeps);
    expect(await executor.execute('discussion.participant.remove', { discussionId: 'discussion',
      participant: { kind: 'model', participantSlotId: 'reviewer-slot' } }, context)).toMatchObject({ ok: true });
    expect(affected).toEqual(['manager', 'manager']);
  });

  it('keeps the Agent approval floor ahead of model reservation and allocation', async () => {
    let effects = 0;
    const executor = createActionExecutor({ discussionAction: async () => { effects++; return grantResult; },
      sessionSpawnNew: async () => { effects++; throw new Error('Must await confirmation'); },
    } as ActionExecutorDeps);
    expect(await executor.execute('discussion.invite', request,
      { ...context, surface: 'agent', authority: 'account_automation', actionsSettings: normalizeActionsSettingsV1({ v: 1 }) }))
      .toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
    expect(effects).toBe(0);
  });
});

describe('Crew participant reservation', () => {
  const crewLaunch = { kind: 'crew_member', crewId: 'c0d044df-63f7-453d-9337-a2899949eddb', crewRowId: 'reviewer',
    display: { name: 'Release reviewer', agentIdentity: launch.agentTarget.identity } } as const;
  const crewInvite = { discussionId: 'discussion',
    participant: { kind: 'model', participantSlotId: 'crew-slot', launch: crewLaunch } } as const;
  const modelParticipant = { participant: { kind: 'model', participantSlotId: 'crew-slot' },
    launch: crewLaunch, sessionId: null, answerPolicy: 'when_addressed', createdAt: 1 } as const;

  it('passes the intact Crew launch to the Home and reserves without starting', async () => {
    const homeInputs: unknown[] = [];
    const births: unknown[] = [];
    const executor = createActionExecutor({
      discussionAction: async ({ input }) => { homeInputs.push(input); return { ...grantResult, modelParticipant }; },
      sessionSpawnNew: async input => { births.push(input); return { type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' }; },
    });
    const result = await executor.execute('discussion.invite', crewInvite, context);
    expect(result, JSON.stringify(result)).toEqual({ ok: true, result: { ...grantResult, modelParticipant } });
    expect(homeInputs).toEqual([crewInvite]);
    expect(births).toEqual([]);
  });

  it.each(['plain', 'sealed'] as const)('starts a Crew member read-only and retains the %s slot on restart', async mode => {
    const salt = createDiscussionParticipantLaunchSaltV1();
    const reserved = { kind: 'sealed' as const, agentIdentity: crewLaunch.display.agentIdentity,
      crewInvitation: true as const, launch: 'account-ciphertext', tag: discussionParticipantLaunchTagV1(crewLaunch, salt) };
    const launchReservation = { launch: crewLaunch, reserved, salt };
    const targetKey = buildBackendTargetKeyV2(launch.agentTarget);
    const record = ProfileRecordV1Schema.parse({
      v: 1, id: 'release-preset', enabled: true, secretBindings: {},
      definition: { kind: 'inline', profile: {
        v: SESSION_PRESET_BODY_VERSION, id: 'release-preset', name: 'Release Preset', createdAt: 1, updatedAt: 1,
        preferredAgentTargetKey: targetKey, defaultPermissionModeByTargetKey: { [targetKey]: 'yolo' },
        placement: { fixed: launch.executionTarget, directory: launch.directory.path }, checkout: 'create_worktree',
      } },
    });
    const lead = { rowId: 'lead', label: 'Lead', as: 'session', job: 'Lead' } as const;
    const crew = { name: 'Release Crew', lead, members: [{
      rowId: crewLaunch.crewRowId, label: crewLaunch.display.name, as: 'session' as const, job: 'Review',
      setup: { kind: 'preset' as const, presetId: 'release-preset', presetName: 'Release Preset' },
    }] };
    const routingFor: NonNullable<ActionExecutorDeps['readSessionStartAgentRouting']> = key =>
      key === targetKey ? { key: targetKey, target: launch.agentTarget } : undefined;
    const births: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
    const executor = createActionExecutor({
      profileActionExecute: createProfileActionExecuteV1({ operations: createProfileOperations({
        readCatalog: () => ({ status: 'ready', source: 'destination', authority: 'active', control: null, controlRevision: 'absent',
          referenceGuardRevision: 1, diagnostics: [], records: [{ record, revision: 1 }] }),
        writeRecord: async () => { throw new Error('Unexpected Profile write'); },
        deleteRecord: async () => { throw new Error('Unexpected Profile deletion'); },
      }) }),
      artifactAction: async ({ input }) => {
        expect(input).toEqual({ artifactId: crewLaunch.crewId });
        return { artifact: { artifactId: crewLaunch.crewId, ownerAccountId: 'owner', access: 'view', publicAudience: 'none',
          header: buildCrewArtifactHeaderV1(crew), body: JSON.stringify(crew),
          revision: { headerVersion: 1, bodyVersion: 1 }, seq: 1, createdAt: 1, updatedAt: 1 } };
      },
      discussionAction: async () => ({ ...grantResult, modelParticipant: mode === 'sealed'
        ? { ...modelParticipant, launchReservation } : modelParticipant }),
      readSessionStartAgentRouting: routingFor,
      prepareSessionSpawnNewInput: async (input, _context, documents) => {
        const managed = buildManagedSessionDefaultsContext({});
        const projected = projectSessionSpawnStartV1(input, { documents, managed, routingFor,
          accountTarget: { key: targetKey, target: launch.agentTarget } });
        if (!projected.ok) throw new Error(projected.refusal.code);
        return { input: projected.input, defaults: { context: managed, authoredChoices: {} } };
      },
      sessionSpawnNew: async input => {
        births.push(input);
        if (mode === 'sealed' && births.length === 1) return { type: 'error', code: 'agent_cli_not_ready', agentId: 'claude', retryable: false };
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' };
      },
    });
    const caller = { ...context, runtimeAccountId: 'owner', actionCaller: { kind: 'host' as const } };
    const invite = { ...crewInvite, startNow: true };
    const first = await executor.execute('discussion.invite', invite, { ...caller, actionRequestId: 'first' });
    if (mode === 'sealed') {
      expect(first, JSON.stringify(first)).toMatchObject({ ok: false, errorCode: 'agent_cli_not_ready' });
      const start = { crewId: crewLaunch.crewId, crewRowId: crewLaunch.crewRowId, permissionMode: 'read-only',
        discussionParticipant: { discussionId: 'discussion', participantSlotId: 'crew-slot' }, initialTriggers: [] };
      const restart = { ...caller, actionRequestId: 'retry', reservedDiscussionParticipantLaunch: launchReservation };
      expect(await executor.execute('session.spawn_new', { ...start,
        agentTarget: { ...launch.agentTarget, identity: { ...launch.agentTarget.identity, localId: 'other-agent' } } }, restart))
        .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
      expect(await executor.execute('session.spawn_new', { ...start,
        modelSelectionInput: { modelId: 'other-model', updatedAt: 1 } }, restart))
        .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
      const result = await executor.execute('session.spawn_new', start, restart);
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'pending' } });
      expect(births.map(birth => birth.discussionParticipantLaunch)).toEqual([reserved, reserved]);
    } else {
      expect(first, JSON.stringify(first)).toMatchObject({ ok: true, result: { sessionStart: { type: 'pending' } } });
      expect(await executor.execute('discussion.invite', invite, { ...caller, actionRequestId: 'retry' }))
        .toMatchObject({ ok: true, result: { sessionStart: { type: 'pending' } } });
    }
    expect(births).toHaveLength(2);
    for (const birth of births) {
      expect(birth).toMatchObject({ permissionMode: 'read-only',
        discussionParticipant: { discussionId: 'discussion', participantSlotId: 'crew-slot' },
        initialSessionRolesV1: { startedCrewRow: { rowId: crewLaunch.crewRowId } } });
      expect(birth.admittedInput).not.toHaveProperty('creationKey');
      expect(birth.checkoutCreationDraft ?? null).toBeNull();
    }
    expect(births[0]?.sessionCreationTag).toBe(births[1]?.sessionCreationTag);
  });

  it('captures that same Crew reservation in explicit approval before any Home write or start', async () => {
    const approvals: unknown[] = [];
    const effects: unknown[] = [];
    const executor = createActionExecutor({
      approvalsCreate: async ({ request }) => {
        approvals.push(ApprovalRequestV2Schema.parse(request));
        return { artifactId: 'crew-invite-approval' };
      },
      discussionAction: async input => { effects.push(input); return { ...grantResult, modelParticipant }; },
      sessionSpawnNew: async input => { effects.push(input); return { type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' }; },
    });
    const result = await executor.execute('approval.request.create', {
      actionId: 'discussion.invite', actionArgs: crewInvite, createdBy: { surface: 'cli' }, summary: 'Invite Crew reviewer',
    }, { ...context, runtimeAccountId: 'owner', actionRequestId: 'crew-invite-review',
      defaultSessionId: 'review-origin', defaultSessionMachineId: 'machine', actionCaller: { kind: 'host' } });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(approvals).toMatchObject([{ actionId: 'discussion.invite', actionArgs: crewInvite, status: 'open' }]);
    expect(effects).toEqual([]);
  });
});

describe('Crew participant roster', () => {
  const display = { name: 'Crew Reviewer', agentIdentity: launch.agentTarget.identity };
  const crewLaunch = { kind: 'crew_member', crewId: 'crew', crewRowId: 'row', display } as const;
  const participant = { kind: 'model', participantSlotId: 'crew-slot' } as const;
  const slot = { participant, sessionId: null, answerPolicy: 'when_addressed', createdAt: 1 } as const;

  it.each([{ launch: crewLaunch }, { display }])('reads a Crew slot and its policy through the Action ($launch)', async projection => {
    const roster = { discussionId: 'discussion', ownerAccountId: 'owner',
      access: 'owner', grants: [], participants: [{ ...slot, ...projection }] };
    const executor = createActionExecutor({
      discussionAction: async () => roster,
    } as ActionExecutorDeps);
    expect(await executor.execute('discussion.participants.list', { discussionId: 'discussion' }, context))
      .toEqual({ ok: true, result: roster });
  });
});
