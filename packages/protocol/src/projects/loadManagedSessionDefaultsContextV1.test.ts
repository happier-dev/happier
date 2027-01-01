import { setImmediate } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { createActionExecuteFailureError, type ActionExecuteFailure } from '../actions/actionExecutionResult.js';
import { readKeptWorkflowSavedSettingsV1, loadManagedSessionDefaultsContextV1, loadScopedRunManagedDefaultsV1, loadWorkspaceManagedSessionDefaultsContextV1, ProjectSessionDefaultsGetOutputV1Schema, type ManagedSessionDefaultsContextLoaderV1 } from './loadManagedSessionDefaultsContextV1.js';
import { ManagedSessionDefaultsContextV1Schema, resolveLeveledSettingV1, resolveManagedSessionDefaults } from '../teams/managedDefaults.js';
import { ManagedSessionDefaultsV1Schema } from '../teams/managedSessionDefaultsV1.js';

describe('demanded project Session defaults context', () => {
  it.each([undefined, { serverId: 'home', projectKey: 'named-project' }])(
    'retains a failed Source as an unread Team requirement (private Project: %j)', async projectRef => {
    const failure: ActionExecuteFailure = { ok: false, effectAttempted: false, errorCode: 'source_unavailable', error: 'source_unavailable' };
    const id = 'coordinationHelperQuietReport';
    const loaded = await loadManagedSessionDefaultsContextV1({
      projectRef,
      sourceRef: { serverId: 'home', sourceId: 'unread-source' },
    }, {
      readPersonalDefaults: async () => null,
      readSource: async () => failure,
      readHome: async () => ({ homeDefaults: null }),
    });
    expect(loaded.unavailableDefaults).toEqual([failure]);
    const { context } = ProjectSessionDefaultsGetOutputV1Schema.parse(loaded);
    expect(resolveLeveledSettingV1({
      ...context, id, nearer: [{ source: 'request', settings: { [id]: { afterMinutes: 10 } } }],
    })).toMatchObject({ status: 'unavailable', source: 'team', failure });
  });

  it.each([false, true])('holds the Team choice when a selected Source cannot be read (private row: %s)', async hasPrivateRow => {
    const id = 'coordinationHelperQuietReport';
    const failure: ActionExecuteFailure = { ok: false, effectAttempted: false, errorCode: 'source_access_denied', error: 'Source access denied' };
    const selection = {
      sourceRef: { serverId: 'home', sourceId: 'checkout' },
      ...(hasPrivateRow ? { projectRef: { serverId: 'home', projectKey: 'checkout' } } : {}),
      sharedTeamIds: ['team-b'],
    };
    const load = (owner: { kind: 'team'; teamId: string } | { kind: 'account'; accountId: string } | null,
      overrides: Partial<Parameters<typeof loadManagedSessionDefaultsContextV1>[0]> = {},
    ) => loadManagedSessionDefaultsContextV1({ ...selection, ...overrides }, {
      readPersonalDefaults: async () => null,
      readSource: async () => owner ? { ok: true, source: { id: 'checkout', name: 'Checkout', revision: 1, owner }, canManage: false } : failure,
      readTeam: async teamId => ({ id: teamId, policy: { managedDefaults: { team: {
        fixedSettings: { [id]: { afterMinutes: teamId === 'team-a' ? 5 : 10 } },
      }, groups: {} } } }),
    });
    const choose = (loaded: Awaited<ReturnType<typeof load>>) =>
      resolveLeveledSettingV1({ ...ProjectSessionDefaultsGetOutputV1Schema.parse(loaded).context, id });

    expect(choose(await load({ kind: 'team', teamId: 'team-a' }))).toMatchObject({
      status: 'available', source: 'team', value: { afterMinutes: 5 }, lock: { organization: 'team-a' },
    });
    const unreadable = await load(null);
    expect(unreadable.context).toMatchObject({ primaryTeamId: null, teamDefaults: null });
    expect(unreadable.unavailableDefaults).toEqual([failure]);
    expect(choose(unreadable)).toMatchObject({ status: 'unavailable', source: 'team', failure });
    for (const readable of [
      await load(null, { primaryTeamId: 'team-b' }),
      await load({ kind: 'account', accountId: 'requester' }),
    ]) {
      expect(choose(readable)).toMatchObject({
        status: 'available', source: 'team', value: { afterMinutes: 10 }, lock: { organization: 'team-b' },
      });
    }
    expect(choose(await load(null, { policyDefaults: {
      organization: 'Company', locked: true, values: { settings: { [id]: { afterMinutes: 20 } } },
    } }))).toMatchObject({ status: 'available', source: 'policy', value: { afterMinutes: 20 } });
  });

  it('uses the lead’s admitted Primary Team when reading its workspace defaults', async () => {
    const lead = { serverId: 'home', machineId: 'machine', checkoutRootPath: '/lead', primaryTeamId: 'selected-team' };
    const settings = { coordinationHelperQuietReport: { afterMinutes: 5 } };
    const context = await loadWorkspaceManagedSessionDefaultsContextV1(lead, {
      readSource: async () => { throw new Error('No Project Source'); },
      readTeam: async teamId => ({ id: teamId, policy: { managedDefaults: { team: { settings }, groups: {} } } }),
      readHome: async () => ({ homeDefaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 7 } } } }),
    });
    expect(context).toMatchObject({ primaryTeamId: 'selected-team', teamDefaults: { team: { settings } } });
  });

  it('keeps the requester’s Me capacity and leaves Project capacity for claim', async () => {
    const saved = await readKeptWorkflowSavedSettingsV1({
      serverId: 'home', machineId: 'machine', checkoutRootPath: '/lead', projectKey: 'private-project',
    }, {
      readSource: async () => { throw new Error('No Project Source'); },
      readPersonalDefaults: async () => ({ revision: 1, defaults: { settings: {
        coordinationWorkAtOnce: { limit: 11 },
        coordinationHelperQuietReport: { afterMinutes: 5 },
      } } }),
    }, { coordinationWorkAtOnce: { limit: 4 } });
    expect(saved.privateSettings).toEqual({
      member: { coordinationWorkAtOnce: { limit: 4 } },
      project: { coordinationHelperQuietReport: { afterMinutes: 5 } },
    });
  });

  it('omits an unavailable Home reader while retaining captured Machine defaults', async () => {
    const loaded = await loadManagedSessionDefaultsContextV1({ creationMachineApprovalProfileId: 'captured-machine' }, {
      readSource: async () => { throw new Error('no Source selected'); },
      readTeam: async () => { throw new Error('no Team selected'); },
    });
    expect(loaded.context.homeDefaults).toBeNull();
    expect(loaded.context.memberDefaults?.approvalProfileId).toBe('captured-machine');
  });

  it('notes an unexpected Source failure while retaining available Home and captured Machine defaults', async () => {
    const loaded = await loadManagedSessionDefaultsContextV1({ sourceRef: { serverId: 'home', sourceId: 'selected' },
      creationMachineApprovalProfileId: 'captured-machine' }, {
      readSource: async () => { throw new Error('network disconnected'); },
      readHome: async () => ({ homeDefaults: { approvalProfileId: 'home-profile' } }),
    });
    expect(loaded.context.homeDefaults).toEqual({ approvalProfileId: 'home-profile' });
    expect(loaded.context.memberDefaults?.approvalProfileId).toBe('captured-machine');
    expect(loaded.unavailableDefaults).toMatchObject([{ errorCode: 'defaults_unavailable', effectAttempted: false }]);
    expect(loaded.source).toBeNull();
    expect(loaded.canManageSource).toBe(false);
  });

  it('keeps admitted Project and Team layers when the personal row is unreadable', async () => {
    const loaded = await loadManagedSessionDefaultsContextV1({ projectRef: { serverId: 'home', projectKey: 'private' },
      sourceRef: { serverId: 'home', sourceId: 'selected' } }, {
      readPersonalDefaults: async () => { throw new Error('private key unavailable'); },
      readSource: async () => ({ ok: true, source: { id: 'selected', name: 'Shared', revision: 1,
        owner: { kind: 'team', teamId: 'owner-team' } }, canManage: false,
        sessionDefaults: { revision: 1, defaults: { approvalProfileId: 'project-profile' } } }),
      readTeam: async id => ({ id, policy: { managedDefaults: { team: { approvalProfileId: 'team-profile' }, groups: {} } } }),
    });
    expect(loaded.personalDefaultsRow).toBeNull();
    expect(loaded.context.projectDefaults).toEqual({ approvalProfileId: 'project-profile' });
    expect(loaded.context.teamDefaults?.team).toEqual({ approvalProfileId: 'team-profile' });
    expect(loaded.unavailableDefaults).toMatchObject([{ errorCode: 'defaults_unavailable', effectAttempted: false }]);
  });

  it('retains member and captured Machine defaults when Home is unreadable', async () => {
    const memberDefaults = ManagedSessionDefaultsV1Schema.parse({ permissionModeByAgentTargetKey: {
      'agent:happier.agent.codex/codex': 'read-only',
    } });
    const loaded = await loadManagedSessionDefaultsContextV1({ memberDefaults,
      creationMachineApprovalProfileId: 'captured-machine' }, {
      readSource: async () => { throw new Error('no Source selected'); },
      readHome: async () => { throw new Error('Home unreachable'); },
    });
    expect(loaded.context.homeDefaults).toBeNull();
    expect(loaded.context.memberDefaults).toEqual({ ...memberDefaults, approvalProfileId: 'captured-machine' });
    expect(loaded.unavailableDefaults).toMatchObject([{ errorCode: 'defaults_unavailable', effectAttempted: false }]);
    expect(ProjectSessionDefaultsGetOutputV1Schema.parse(loaded)).toEqual(loaded);
  });

  it('skips unavailable requester-private rows while retaining admitted Project and Team defaults', async () => {
    const loaded = await loadManagedSessionDefaultsContextV1({
      projectRef: { serverId: 'home', projectKey: 'private-project' },
      sourceRef: { serverId: 'home', sourceId: 'shared-project' },
      creationMachineApprovalProfileId: 'machine-profile',
    }, {
      // No requester custody means there is no private reader to invoke.
      readSource: async () => ({ ok: true, source: { id: 'shared-project', name: 'Shared', revision: 1,
        owner: { kind: 'team', teamId: 'owner-team' } }, canManage: false,
        sessionDefaults: { revision: 1, defaults: { approvalProfileId: 'project-profile' } } }),
      readTeam: async teamId => ({ id: teamId, policy: {
        managedDefaults: { team: { approvalProfileId: 'team-profile' }, groups: {} },
        homeDefaults: { approvalProfileId: 'home-profile' },
      } }),
      readHome: async () => { throw new Error('selected Team supplies Home defaults'); },
    });
    expect(loaded.personalDefaultsRow).toBeNull();
    expect(loaded.context).toMatchObject({ personalProjectDefaults: null,
      projectDefaults: { approvalProfileId: 'project-profile' },
      teamDefaults: { team: { approvalProfileId: 'team-profile' } },
      homeDefaults: { approvalProfileId: 'home-profile' },
      memberDefaults: { approvalProfileId: 'machine-profile' }, memberApprovalProfileSource: 'machine' });
  });

  it('loads only selected addresses and uses the linked owner Team even without a defaults leaf', async () => {
    const reads: string[] = [];
    const crew = { purpose: 'crew' as const, ref: { kind: 'crew' as const, artifactId: 'release' } };
    // Storage and governance I/O are the loader's boundaries. Context and
    // precedence remain the real shared owners under those boundary adapters.
    const ports: ManagedSessionDefaultsContextLoaderV1 = {
      readPersonalDefaults: async project => { reads.push(`personal:${project.projectKey}`); return null; },
      readSource: async source => {
        reads.push(`source:${source.sourceId}`);
        return { ok: true, source: { id: source.sourceId, name: 'Selected', revision: 1,
          owner: { kind: 'team', teamId: 'owner-team' }, attachments: [
            { purpose: 'dashboard' as const, ref: { kind: 'doc' as const, artifactId: 'dashboard' } },
            crew,
          ] }, canManage: false };
      },
      readTeam: async teamId => { reads.push(`team:${teamId}`); return { id: teamId, policy: {} }; },
      readHome: async () => { reads.push('home'); return { homeDefaults: null }; },
    };
    const loaded = await loadManagedSessionDefaultsContextV1({
      projectRef: { serverId: 'home', projectKey: 'selected' }, sourceRef: { serverId: 'home', sourceId: 'linked' },
      sharedTeamIds: ['different-audience'],
    }, ports);
    expect(loaded.context.primaryTeamId).toBe('owner-team');
    expect(loaded.context.projectDefaults).toBeNull();
    expect(ProjectSessionDefaultsGetOutputV1Schema.parse(loaded)).toMatchObject({ crewAttachments: [crew] });
    expect(reads).toEqual(['personal:selected', 'source:linked', 'team:owner-team']);
  });

  it.each([
    { primaryTeamId: 'explicit-team', selectedTeamId: 'explicit-team' },
    { primaryTeamId: undefined, selectedTeamId: 'owner-team' },
  ])('starts reading $selectedTeamId as soon as its address is known', async ({ primaryTeamId, selectedTeamId }) => {
    const privateRow = Promise.withResolvers<{ revision: number; defaults: { approvalProfileId: string } }>();
    const sharedSource = Promise.withResolvers<void>();
    const reads: string[] = [];
    const result = loadManagedSessionDefaultsContextV1({
      projectRef: { serverId: 'home', projectKey: 'private' },
      sourceRef: { serverId: 'home', sourceId: 'selected' },
      primaryTeamId, sharedTeamIds: ['sole-fallback'],
    }, {
      readPersonalDefaults: async () => { reads.push('personal'); return privateRow.promise; },
      readSource: async () => {
        reads.push('source');
        await sharedSource.promise;
        return { ok: true, source: { id: 'selected', name: 'Shared', revision: 1,
          owner: { kind: 'team', teamId: 'owner-team' } }, canManage: false };
      },
      readTeam: async teamId => {
        reads.push(`team:${teamId}`);
        return { id: teamId, policy: { managedDefaults: { team: { approvalProfileId: 'team-profile' }, groups: {} } } };
      },
      readHome: async () => { reads.push('home'); return { homeDefaults: null }; },
    });
    try {
      // Drain the already runnable work while both storage reads are still held.
      await setImmediate();
      expect(reads.filter(read => read.startsWith('team:'))).toEqual(primaryTeamId ? [`team:${selectedTeamId}`] : []);
      sharedSource.resolve();
      await setImmediate();
      expect(reads.filter(read => read.startsWith('team:'))).toEqual([`team:${selectedTeamId}`]);
    } finally {
      sharedSource.resolve();
      privateRow.resolve({ revision: 1, defaults: { approvalProfileId: 'private-profile' } });
    }
    await expect(result).resolves.toMatchObject({ context: { primaryTeamId: selectedTeamId,
      personalProjectDefaults: { approvalProfileId: 'private-profile' },
      teamDefaults: { team: { approvalProfileId: 'team-profile' } } } });
    expect(reads.toSorted()).toEqual(['personal', 'source', `team:${selectedTeamId}`]);
  });

  it('uses explicit Team selection without discarding the admitted Project Source layer', async () => {
    const personalDefaults = { startAsPresetId: 'my-web-review' };
    const sharedDefaults = { startAsPresetId: 'web-review', subagentsCrewId: 'release' };
    const ports: ManagedSessionDefaultsContextLoaderV1 = {
      readPersonalDefaults: async () => ({ revision: 4, defaults: personalDefaults }),
      readSource: async () => ({ ok: true, source: { id: 'linked', name: 'Selected', revision: 1,
        owner: { kind: 'team', teamId: 'owner-team' } },
        // An audience Team admin manages metadata but never the owner side's defaults.
        canManage: true, canManageSessionDefaults: false, sessionDefaults: { revision: 2, defaults: sharedDefaults } }),
      readTeam: async teamId => ({ id: teamId, policy: {} }),
      readHome: async () => { throw new Error('Team context must not load Home independently'); },
    };
    const loaded = await loadManagedSessionDefaultsContextV1({ primaryTeamId: 'explicit-team',
      projectRef: { serverId: 'home', projectKey: 'selected' }, sourceRef: { serverId: 'home', sourceId: 'linked' },
    }, ports);
    expect(loaded.context.primaryTeamId).toBe('explicit-team');
    // Owner ruling 2026-11-16: Source admission determines project defaults;
    // selecting a different Team changes only the general Team/Group context.
    expect(ProjectSessionDefaultsGetOutputV1Schema.parse(loaded)).toEqual(loaded);
    expect(loaded.context.projectDefaults).toEqual(sharedDefaults);
    expect(loaded.personalDefaultsRow).toEqual({ revision: 4, defaults: personalDefaults });
    expect(resolveManagedSessionDefaults({ ...loaded.context, agentTargetKey: '' })).toMatchObject({
      startAsPresetId: { value: 'my-web-review', source: 'personal-project' },
      subagentsCrewId: { value: 'release', source: 'project' },
    });
    expect(loaded.canManageSource).toBe(false);
  });

  it('notes an optional Source refusal without disclosing its identity or edit authority', async () => {
    const loaded = await loadManagedSessionDefaultsContextV1({ sourceRef: { serverId: 'home', sourceId: 'linked' } }, {
      readSource: async () => ({ ok: false, error: 'source_access_denied' }),
      readHome: async () => ({ homeDefaults: { approvalProfileId: 'available-home' } }),
    });
    expect(loaded.context.homeDefaults).toEqual({ approvalProfileId: 'available-home' });
    expect(loaded.source).toBeNull();
    expect(loaded.canManageSource).toBe(false);
    expect(loaded.unavailableDefaults).toMatchObject([{ errorCode: 'source_access_denied', effectAttempted: false }]);
  });

  it('applies an admitted Account-owned Source layer without acquiring a Team projection', async () => {
    const ports: ManagedSessionDefaultsContextLoaderV1 = {
      readPersonalDefaults: async () => null,
      readSource: async () => ({ ok: true, source: { id: 'linked', name: 'Selected', revision: 1,
        owner: { kind: 'account', accountId: 'source-owner' } },
        canManage: true, canManageSessionDefaults: true, sessionDefaults: { revision: 1, defaults: {} } }),
      readTeam: async () => { throw new Error('Account-owned Source does not select a Team'); },
      readHome: async () => ({ homeDefaults: null }),
    };
    const loaded = await loadManagedSessionDefaultsContextV1({ sourceRef: { serverId: 'home', sourceId: 'linked' } }, ports);
    expect(loaded.context.primaryTeamId).toBeNull();
    expect(loaded.context.projectDefaults).toEqual({});
    expect(loaded.canManageSource).toBe(true);
  });

  it('retains admitted Source defaults and the Group read failure when its owner Team is inaccessible', async () => {
    const failure = { ok: false, errorCode: 'team_not_found', error: 'team_not_found', effectAttempted: false } as const;
    const teamReads: string[] = [];
    const loaded = await loadManagedSessionDefaultsContextV1({ sourceRef: { serverId: 'home', sourceId: 'linked' } }, {
      readPersonalDefaults: async () => null,
      readSource: async () => ({ ok: true, source: { id: 'linked', name: 'Shared Project', revision: 1,
        owner: { kind: 'team', teamId: 'owner-team' } }, canManage: false,
        sessionDefaults: { revision: 1, defaults: { approvalProfileId: null } } }),
      readTeam: async teamId => {
        teamReads.push(teamId);
        return failure;
      },
      readHome: async () => ({ homeDefaults: null }),
    });
    expect(loaded.context).toMatchObject({ primaryTeamId: 'owner-team', projectDefaults: { approvalProfileId: null }, teamDefaults: null });
    expect(ProjectSessionDefaultsGetOutputV1Schema.parse(loaded).context.readFailures).toEqual({ team: failure, group: failure });
    expect(loaded.unavailableDefaults).toEqual([failure]);
    expect(teamReads).toEqual(['owner-team']);
    expect(loaded.canManageSource).toBe(false);
  });
});

describe('scoped detached Run setting reads', () => {
  const id = 'coordinationHelperQuietReport';
  const failure: ActionExecuteFailure = { ok: false, effectAttempted: false, errorCode: 'team_not_found',
    error: 'team_not_found', details: { teamId: 'owner-team' } };
  const capture = () => loadScopedRunManagedDefaultsV1({
    projectContext: { sourceRef: { serverId: 'home', sourceId: 'shared-project' } },
    memberDefaults: { settings: { [id]: { afterMinutes: 5 } } },
  }, {
    readSource: async () => ({ ok: true, source: { id: 'shared-project', name: 'Shared Project', revision: 1,
      owner: { kind: 'team', teamId: 'owner-team' } }, canManage: false }),
    readTeam: async () => failure,
    readHome: async () => ({ homeDefaults: null }),
  });

  it('carries a refused Team read across the scoped Run carrier and keeps the lower Account value unapplied', async () => {
    const context = ManagedSessionDefaultsContextV1Schema.parse(JSON.parse(JSON.stringify(await capture())));
    expect(resolveLeveledSettingV1({ ...context, id })).toMatchObject({
      status: 'unavailable', source: 'team', failure,
    });
  });

  const projectRef = { serverId: 'home', projectKey: 'named-project' };

  it.each([
    { source: 'personal-project', errorCode: 'project_storage_unavailable' },
    { source: 'home', errorCode: 'home_governance_unavailable' },
  ] as const)('carries the typed $source refusal', async ({ source, errorCode }) => {
    const refusal = { ok: false as const, effectAttempted: false as const, errorCode, error: errorCode };
    const refuse = () => { throw createActionExecuteFailureError(refusal); };
    const context = await loadScopedRunManagedDefaultsV1({
      projectContext: { projectRef }, memberDefaults: {},
    }, {
      readPersonalDefaults: async () => source === 'personal-project' ? refuse() : null,
      readSource: async () => { throw new Error('No Source selected'); },
      readTeam: async () => { throw new Error('No Team selected'); },
      readHome: async () => source === 'home' ? refuse() : { homeDefaults: null },
    });
    expect(resolveLeveledSettingV1({ ...context, id })).toMatchObject({
      status: 'unavailable', source, failure: refusal,
    });
  });

  it('keeps missing requester custody as the requester refusal', async () => {
    await expect(loadScopedRunManagedDefaultsV1({
      projectContext: { projectRef }, memberDefaults: {},
    }, {
      readSource: async () => { throw new Error('No Source selected'); },
      readTeam: async () => { throw new Error('No Team selected'); },
      readHome: async () => ({ homeDefaults: null }),
    })).rejects.toMatchObject({ errorCode: 'project_requester_credentials_unavailable', effectAttempted: false });
  });

  it('lets the receiving computer apply a readable Company lock after that same refusal', async () => {
    const context = ManagedSessionDefaultsContextV1Schema.parse(JSON.parse(JSON.stringify(await capture())));
    const value = { afterMinutes: 15 };
    expect(resolveLeveledSettingV1({ ...context, id, policyDefaults: {
      organization: 'Example Company', locked: true, values: { settings: { [id]: value } },
    } })).toMatchObject({ status: 'available', source: 'policy', value, lock: { organization: 'Example Company' } });
  });
});
