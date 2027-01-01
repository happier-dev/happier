import { accountSettingsParse } from '../account/settings/accountSettings.js';
import { resolveWorkStartPreferencesV1 } from '../sessions/workStartPreferencesV1.js';
import { projectStoredAccountLeveledSettingsV1 } from './leveledSettingsV1.js';
import { loadManagedSessionDefaultsContextV1 } from '../projects/loadManagedSessionDefaultsContextV1.js';
import { describe, expect, it } from 'vitest';
import { ManagedDefaultsV1Schema, projectSessionBirthWorkCapacityLimitV1, projectSessionMessageCollectBirthV1, resolveSessionBirthSettingsV1, retainSessionBirthSettingHoldV1, resolveLeveledSettingV1 } from './managedDefaults.js';
import { ManagedSessionDefaultsV1Schema } from './managedSessionDefaultsV1.js';

const id = 'coordinationHelperQuietReport' as const;
const quiet = (afterMinutes: number | null) => ({ settings: { [id]: { afterMinutes } } });

describe('a work setting on several levels', () => {
  const contributedId = 'example.agent/settings/account/preferences/fields/summaries';
  const descriptor = {
    scope: 'agent' as const,
    settingsTargets: ['home', 'team', 'group'] as const,
    sessionStartTargets: ['preset'] as const,
    defaultValue: 'auto',
    read: (value: unknown) => value === 'enabled' || value === 'disabled' || value === null
      ? { ok: true as const, value }
      : { ok: false as const },
  };
  const valueAt = (value: string | null) => ({ settings: { [contributedId]: value } });

  it('honors eligible fixed values and keeps a refused Team read ahead of authored or personal choices', () => {
    const failure = { ok: false as const, effectAttempted: false, errorCode: 'permission_denied', error: 'Team read refused' };
    const input = {
      id: contributedId, descriptor, teamName: 'Release',
      nearer: [{ source: 'preset' as const, ...valueAt('enabled') }],
      memberDefaults: valueAt(null),
    };
    const teamDefaults = { team: { fixedSettings: valueAt('disabled').settings }, groups: {} };
    expect(resolveLeveledSettingV1({ ...input, teamDefaults })).toMatchObject({
      status: 'available', value: 'disabled', source: 'team', lock: { organization: 'Release' },
    });
    expect(resolveLeveledSettingV1({ ...input, readFailures: { team: failure } })).toMatchObject({
      status: 'unavailable', source: 'team', failure,
    });
    expect(resolveLeveledSettingV1({
      ...input, readFailures: { team: failure }, policyDefaults: { locked: true, organization: 'Company', values: valueAt(null) },
    })).toMatchObject({
      status: 'available', value: null, source: 'policy', lock: { organization: 'Company' },
    });
    expect(resolveLeveledSettingV1({ ...input, nearer: [] })).toMatchObject({
      status: 'available', value: null, source: 'member',
    });
  });

  it('uses the Preset only for an opted-in setting, between the request and Project', () => {
    const input = {
      id: contributedId,
      descriptor: { ...descriptor, settingsTargets: ['project', 'team'] as const, sessionStartTargets: [] },
      projectDefaults: valueAt('disabled'),
      nearer: [{ source: 'preset' as const, ...valueAt('enabled') }],
    };
    expect(resolveLeveledSettingV1(input)).toMatchObject({ value: 'disabled', source: 'project' });
    const optedIn = { ...input, descriptor: { ...input.descriptor, sessionStartTargets: ['preset'] as const } };
    expect(resolveLeveledSettingV1(optedIn)).toMatchObject({ value: 'enabled', source: 'preset' });
    expect(resolveLeveledSettingV1({ ...optedIn, nearer: [
      ...optedIn.nearer, { source: 'request', ...valueAt(null) },
    ] })).toMatchObject({ value: null, source: 'request' });
    expect(resolveLeveledSettingV1({ ...optedIn, teamDefaults: {
      team: { fixedSettings: valueAt('disabled').settings }, groups: {},
    } })).toMatchObject({ value: 'disabled', source: 'team', lock: expect.any(Object) });
  });

  it('ignores a forbidden Project value or failure and refuses an invalid eligible choice', () => {
    const failure = { ok: false as const, effectAttempted: false, errorCode: 'permission_denied', error: 'Project read refused' };
    const input = { id: contributedId, descriptor, memberDefaults: valueAt('disabled') };
    expect(resolveLeveledSettingV1({ ...input, projectDefaults: valueAt('enabled') })).toMatchObject({
      status: 'available', value: 'disabled', source: 'member',
    });
    expect(resolveLeveledSettingV1({ ...input, readFailures: { project: failure } })).toMatchObject({
      status: 'available', value: 'disabled', source: 'member',
    });
    expect(resolveLeveledSettingV1({
      ...input, descriptor: { ...descriptor, settingsTargets: ['home'] },
      teamDefaults: { team: { fixedSettings: valueAt('enabled').settings }, groups: {} },
      readFailures: { team: failure },
    })).toMatchObject({ status: 'available', value: 'disabled', source: 'member' });
    expect(resolveLeveledSettingV1({ ...input, memberDefaults: valueAt('invalid'), homeDefaults: valueAt('enabled') })).toMatchObject({
      status: 'repair_required', source: 'member',
    });
    expect(resolveLeveledSettingV1({ id: contributedId, descriptor, memberDefaults: {
      settings: { 'example.other/settings/account/preferences/fields/summaries': 'disabled' },
    } })).toMatchObject({ status: 'available', value: 'auto', source: 'default' });
  });

  it('reads the Account choice only when the ordered decision reaches Me', async () => {
    let accountReads = 0;
    const readMember = async () => {
      accountReads += 1;
      return { choices: valueAt(null).settings };
    };
    const failure = { ok: false as const, effectAttempted: false, errorCode: 'permission_denied', error: 'Team read refused' };
    const input = {
      id: contributedId, descriptor, readMember,
      teamDefaults: { team: { settings: valueAt('enabled').settings }, groups: {} },
    };
    expect(await resolveLeveledSettingV1({
      ...input, teamDefaults: { team: { fixedSettings: valueAt('disabled').settings }, groups: {} },
    })).toMatchObject({ status: 'available', value: 'disabled', source: 'team' });
    expect(await resolveLeveledSettingV1({ ...input, readFailures: { team: failure } })).toMatchObject({
      status: 'unavailable', source: 'team', failure,
    });
    expect(await resolveLeveledSettingV1({ ...input, nearer: [{ source: 'preset', ...valueAt('enabled') }] })).toMatchObject({
      status: 'available', value: 'enabled', source: 'preset',
    });
    expect(accountReads).toBe(0);
    expect(await resolveLeveledSettingV1(input)).toMatchObject({ status: 'available', value: null, source: 'member' });
    expect(accountReads).toBe(1);
    expect(await resolveLeveledSettingV1({ ...input, readMember: async () => ({}) })).toMatchObject({
      status: 'available', value: 'enabled', source: 'team',
    });
    expect(await resolveLeveledSettingV1({ ...input, readMember: async () => ({ failure }) })).toMatchObject({
      status: 'unavailable', source: 'member', failure,
    });
  });

  it('resolves automatic fix rounds for the job and keeps an unreadable choice distinct from no choice', () => {
    const id = 'automaticFixRounds' as const;
    const project = (maxRounds: number | null) => ({ settings: { [id]: { maxRounds } } });
    const parsedDefaults = accountSettingsParse({});
    expect(parsedDefaults.automaticFixRounds).toEqual({ maxRounds: 3 });
    expect(resolveLeveledSettingV1({ id })).toMatchObject({
      status: 'available', source: 'default', value: { maxRounds: 3 },
    });

    const memberDefaults = { settings: projectStoredAccountLeveledSettingsV1({ [id]: { maxRounds: 8 } }) };
    expect(resolveLeveledSettingV1({ id, memberDefaults, projectDefaults: project(5) })).toMatchObject({
      status: 'available', source: 'project', value: { maxRounds: 5 },
    });
    expect(resolveLeveledSettingV1({ id, memberDefaults, projectDefaults: project(null) })).toMatchObject({
      status: 'available', source: 'project', value: { maxRounds: null },
    });
    expect(resolveLeveledSettingV1({ id, memberDefaults, projectDefaults: project(0) })).toMatchObject({
      status: 'available', source: 'project', value: { maxRounds: 0 },
    });
    expect(resolveLeveledSettingV1({ id, memberDefaults, projectDefaults: project(-1) })).toMatchObject({
      status: 'repair_required', source: 'project',
    });
  });

  it('takes the nearest choice and falls back place by place as each one is cleared', () => {
    const all = {
      id, personalProjectDefaults: quiet(1), projectDefaults: quiet(2), memberDefaults: quiet(3),
      teamDefaults: { team: quiet(5), groups: { release: quiet(4) } }, groupIds: ['release'], homeDefaults: quiet(6),
      policyDefaults: { values: quiet(7), locked: false, organization: 'Acme' },
    };
    const nearer = [{ source: 'preset' as const, settings: quiet(20).settings }];
    const read = (input: Parameters<typeof resolveLeveledSettingV1<typeof id>>[0]) => {
      const { value, source } = resolveLeveledSettingV1(input);
      return [value?.afterMinutes, source];
    };
    expect(read({ ...all, nearer })).toEqual([20, 'preset']);
    expect(read({ ...all, nearer: [{ source: 'preset', settings: undefined }] })).toEqual([1, 'personal-project']);
    expect(read({ ...all, inheritBelowProjectScope: 'personal-project' })).toEqual([2, 'project']);
    expect(read({ ...all, inheritBelowProjectScope: 'project' })).toEqual([3, 'member']);
    const others = { ...all, personalProjectDefaults: null, projectDefaults: null, memberDefaults: null };
    expect(read(others)).toEqual([4, 'group']);
    expect(read({ ...others, groupIds: [] })).toEqual([5, 'team']);
    expect(read({ ...others, teamDefaults: null })).toEqual([6, 'home']);
    expect(read({ ...others, teamDefaults: null, homeDefaults: null })).toEqual([7, 'policy']);
    expect(read({ id })).toEqual([10, 'default']);
  });

  it('resolves the first work capacity from Project, Me and fixed company choices', () => {
    const id = 'coordinationWorkAtOnce';
    const capacity = (limit: number | null) => ({ settings: { [id]: { limit } } });
    const memberDefaults = capacity(5);
    const projectDefaults = capacity(2);
    expect(resolveLeveledSettingV1({ id, memberDefaults, projectDefaults }))
      .toMatchObject({ status: 'available', source: 'project', value: { limit: 2 } });
    expect(resolveLeveledSettingV1({ id, memberDefaults, projectDefaults,
      nearer: [{ source: 'request', settings: capacity(4).settings }],
      policyDefaults: { values: capacity(7), locked: true, organization: 'Acme' } }))
      .toMatchObject({ status: 'available', source: 'policy', value: { limit: 7 }, lock: { organization: 'Acme' } });
    expect(resolveLeveledSettingV1({ id, memberDefaults, projectDefaults: capacity(null) }))
      .toMatchObject({ status: 'available', source: 'project', value: { limit: null } });
    expect(resolveLeveledSettingV1({ id, memberDefaults, projectDefaults: capacity(0) }))
      .toMatchObject({ status: 'repair_required', source: 'project' });
    expect(resolveLeveledSettingV1({ id }))
      .toMatchObject({ status: 'available', source: 'default', value: { limit: null } });
    const birthLimit = (input: Parameters<typeof resolveSessionBirthSettingsV1>[0]) =>
      projectSessionBirthWorkCapacityLimitV1(resolveSessionBirthSettingsV1(input).workCapacity);
    expect(birthLimit({ projectDefaults, nearer: [{ source: 'request', settings: capacity(4).settings }] })).toBe(4);
    expect(birthLimit({ rawAccountSettings: null })).toBeUndefined();
    expect(birthLimit({ rawAccountSettings: null, homeDefaults: capacity(6) })).toBe(6);
    expect(birthLimit({ nearer: [{ source: 'request', settings: capacity(null).settings }] })).toBeNull();
  });

  it.each([
    { secondLimit: 0, expected: { status: 'repair_required', source: 'group', groupConflict: false } },
    { secondLimit: 3, expected: { status: 'available', source: 'team', groupConflict: true, value: { limit: 9 } } },
  ])('distinguishes an unreadable Group from known disagreement for work capacity ($secondLimit)', ({ secondLimit, expected }) => {
    const id = 'coordinationWorkAtOnce';
    const capacity = (limit: number) => ({ settings: { [id]: { limit } } });
    const context = {
      groupIds: ['first', 'second'],
      teamDefaults: { team: capacity(9), groups: { first: capacity(2), second: capacity(secondLimit) } },
    };
    expect(resolveLeveledSettingV1({ ...context, id })).toMatchObject(expected);
  });

  it('lets a company requirement win over the request and keeps Never as a choice', () => {
    const nearer = [{ source: 'request' as const, settings: quiet(3).settings }];
    expect(resolveLeveledSettingV1({ id, nearer, policyDefaults: { values: quiet(15), locked: true, organization: 'Acme' } }))
      .toMatchObject({ value: { afterMinutes: 15 }, source: 'policy', lock: { organization: 'Acme' } });
    expect(resolveLeveledSettingV1({ id, projectDefaults: quiet(null), memberDefaults: quiet(3) }))
      .toMatchObject({ value: { afterMinutes: null }, source: 'project' });
  });

  it('keeps a refused Project read unknown only when that level could supply the choice of a known Team', async () => {
    const failure = { ok: false as const, effectAttempted: false, errorCode: 'permission_denied', error: 'Project read refused' };
    const { context } = await loadManagedSessionDefaultsContextV1({
      sourceRef: { serverId: 'home', sourceId: 'source' }, primaryTeamId: 'team-a', memberDefaults: quiet(6),
    }, {
      readSource: async () => failure,
      readTeam: async teamId => ({ id: teamId, policy: { managedDefaults: { team: quiet(9), groups: {} } } }),
    });
    expect(resolveLeveledSettingV1({ ...context, id })).toMatchObject({
      status: 'unavailable', source: 'project', failure,
    });
    expect(resolveLeveledSettingV1({ ...context, id, nearer: [{ source: 'preset', settings: quiet(4).settings }] }))
      .toMatchObject({ status: 'available', source: 'preset', value: { afterMinutes: 4 } });
    expect(resolveLeveledSettingV1({ ...context, id, policyDefaults: { values: quiet(2), locked: true, organization: 'Acme' } }))
      .toMatchObject({ status: 'available', source: 'policy', value: { afterMinutes: 2 } });
  });

  it('does not claim a Team fallback when the selected Group cannot be read', () => {
    const failure = { ok: false as const, effectAttempted: false, errorCode: 'setting_value_unavailable', error: 'Group settings unavailable' };
    const context = { id, readFailures: { group: failure }, groupIds: ['hidden'],
      teamDefaults: { team: quiet(9), groups: {} } };
    expect(resolveLeveledSettingV1(context)).toMatchObject({ status: 'unavailable', source: 'group', failure });
    expect(resolveLeveledSettingV1({ ...context, memberDefaults: quiet(3) }))
      .toMatchObject({ status: 'available', source: 'member', value: { afterMinutes: 3 } });
  });

  it('skips Groups that disagree and says so', () => {
    const teamDefaults = { team: quiet(9), groups: { a: quiet(1), b: quiet(2) } };
    expect(resolveLeveledSettingV1({ id, teamDefaults, groupIds: ['a', 'b'] }))
      .toMatchObject({ value: { afterMinutes: 9 }, source: 'team', groupConflict: true });
  });

  it('keeps what a newer release stored and names the place it cannot read instead of using a farther value', () => {
    const newer = { settings: { [id]: { afterHours: 1 }, someLaterSetting: { deep: [1] } } };
    expect(ManagedSessionDefaultsV1Schema.parse(newer)).toEqual(newer);
    expect(ManagedDefaultsV1Schema.parse({ team: newer, groups: {} })).toEqual({ team: newer, groups: {} });
    expect(resolveLeveledSettingV1({ id, projectDefaults: newer, memberDefaults: quiet(3) }))
      .toMatchObject({ status: 'repair_required', source: 'project' });
    expect(resolveLeveledSettingV1({ id, projectDefaults: newer, policyDefaults: { values: quiet(8), locked: true, organization: 'Acme' } }))
      .toMatchObject({ status: 'available', value: { afterMinutes: 8 }, source: 'policy' });
  });
});

describe('the choices captured for one job', () => {
  it.each(['team', 'policy'] as const)('refuses an unreadable fixed %s Big work choice', source => {
    const settings = { coordinationBigWork: null };
    expect(() => resolveWorkStartPreferencesV1({
      context: source === 'team'
        ? { teamName: 'Engineering', teamDefaults: { team: { fixedSettings: settings }, groups: {} } }
        : { policyDefaults: { organization: 'Company', locked: true, values: { settings } } },
      nearer: [{ source: 'preset', settings: { coordinationBigWork: 'start_right_away' } }],
    })).toThrow('repair_required');
  });

  it('uses the existing precedence and keeps the two choices independent', () => {
    const memberDefaults = { settings: projectStoredAccountLeveledSettingsV1({
      coordinationBigWork: 'show_plan_first', coordinationSaveAsTasks: 'only_when_i_ask',
    }) };
    const teamDefaults = {
      team: { settings: { coordinationBigWork: 'show_plan_first', coordinationSaveAsTasks: 'always' } },
      groups: { release: { settings: { coordinationBigWork: 'start_right_away' } } },
    };
    const context = { memberDefaults, teamDefaults, groupIds: ['release'] };
    expect(resolveWorkStartPreferencesV1({ context: {} })).toBeUndefined();
    expect(resolveWorkStartPreferencesV1({ context })).toEqual({
      v: 1, bigWork: 'show_plan_first', bigWorkSource: 'member',
      saveAsTasks: 'only_when_i_ask', saveAsTasksSource: 'member',
    });
    expect(resolveWorkStartPreferencesV1({
      context: { ...context, memberDefaults: null },
    })).toEqual({
      v: 1, bigWork: 'start_right_away', bigWorkSource: 'group', saveAsTasks: 'always', saveAsTasksSource: 'team',
    });
    const projectDefaults = { settings: { coordinationBigWork: 'start_right_away' } };
    expect(resolveWorkStartPreferencesV1({ context: { ...context, projectDefaults } })).toEqual({
      v: 1, bigWork: 'start_right_away', bigWorkSource: 'project',
      saveAsTasks: 'only_when_i_ask', saveAsTasksSource: 'member',
    });
    expect(resolveWorkStartPreferencesV1({
      context: { ...context, projectDefaults, teamDefaults: {
        ...teamDefaults, team: { ...teamDefaults.team, fixedSettings: { coordinationSaveAsTasks: 'always' } },
      } },
      nearer: [{ source: 'request', settings: { coordinationBigWork: 'show_plan_first', coordinationSaveAsTasks: 'only_when_i_ask' } }],
    })).toEqual({ v: 1, bigWork: 'show_plan_first', bigWorkSource: 'request', saveAsTasks: 'always', saveAsTasksSource: 'team', fixedSaveAsTasks: true });
  });
  it('carries unreadable work choices without substituting lower values and honors a readable company lock', () => {
    const failure = { ok: false as const, effectAttempted: false, errorCode: 'permission_denied', error: 'Project read refused' };
    const context = {
      readFailures: { project: failure },
      memberDefaults: { settings: { coordinationBigWork: 'show_plan_first', coordinationSaveAsTasks: 'always' } },
    };
    expect(resolveWorkStartPreferencesV1({ context })).toEqual({
      v: 1,
      notices: [
        { id: 'coordinationBigWork', status: 'unavailable', source: 'project' },
        { id: 'coordinationSaveAsTasks', status: 'unavailable', source: 'project' },
      ],
    });
    expect(resolveWorkStartPreferencesV1({ context: {
      ...context,
      projectDefaults: { settings: { coordinationBigWork: null } },
      readFailures: undefined,
      policyDefaults: {
        values: { settings: { coordinationSaveAsTasks: 'only_when_i_ask' } },
        locked: true,
        organization: 'Acme',
      },
    } })).toEqual({
      v: 1,
      notices: [{ id: 'coordinationBigWork', status: 'repair_required', source: 'project' }],
      saveAsTasks: 'only_when_i_ask',
      saveAsTasksSource: 'policy',
      fixedSaveAsTasks: true,
    });
  });

});

describe('the receiving Session collection choice', () => {
  it("holds an unreadable fixed receiving policy instead of using the prepared choice", () => {
    const input = {
      memberDefaults: { settings: { sessionMessageCollect: { afterMinutes: 5 } } },
    };
    const prepared = resolveSessionBirthSettingsV1(input);
    const receiverPolicy = {
      locked: true,
      organization: "Acme",
      values: { settings: { sessionMessageCollect: { afterHours: 1 } } },
    };
    expect(prepared.sessionMessageCollect).toMatchObject({
      status: "available", source: "member", value: { afterMinutes: 5 },
    });
    expect(resolveSessionBirthSettingsV1(input, prepared, { receiverPolicy }).sessionMessageCollect).toEqual({
      status: "repair_required", source: "policy", lock: { organization: "Acme" }, groupConflict: false,
    });
  });

  it('starts with Collect Off and retains the Team refusal when Me had picked five minutes', () => {
    const failure = { ok: false as const, effectAttempted: false, errorCode: 'permission_denied', error: 'Team defaults access denied' };
    const { sessionMessageCollect } = resolveSessionBirthSettingsV1({
      readFailures: { team: failure },
      memberDefaults: { settings: { sessionMessageCollect: { afterMinutes: 5 } } },
    });
    expect(sessionMessageCollect).toMatchObject({ status: 'unavailable', source: 'team', failure });
    expect(projectSessionMessageCollectBirthV1(sessionMessageCollect)).toEqual({ afterMinutes: null });
    expect(retainSessionBirthSettingHoldV1(undefined, sessionMessageCollect)).toEqual([failure]);
  });

  it('uses the declared Account default without storing a Me choice', () => {
    expect(accountSettingsParse({})).toHaveProperty('sessionMessageCollect', { afterMinutes: 2 });
    expect(projectStoredAccountLeveledSettingsV1({})).toBeUndefined();
    expect(projectStoredAccountLeveledSettingsV1({ sessionMessageCollect: { afterMinutes: null } }))
      .toEqual({ sessionMessageCollect: { afterMinutes: null } });
  });

  it('chooses a saved Off ahead of a Team value and a step value ahead of Me', () => {
    const id = 'sessionMessageCollect' as const;
    const memberDefaults = { settings: projectStoredAccountLeveledSettingsV1({ [id]: { afterMinutes: null } }) };
    const teamDefaults = { team: { settings: { [id]: { afterMinutes: 10 } } }, groups: {} };
    expect(resolveLeveledSettingV1({ id, teamDefaults })).toMatchObject({
      status: 'available', source: 'team', value: { afterMinutes: 10 },
    });
    expect(resolveLeveledSettingV1({ id, memberDefaults, teamDefaults })).toMatchObject({
      status: 'available', source: 'member', value: { afterMinutes: null },
    });
    expect(resolveLeveledSettingV1({ id, memberDefaults, teamDefaults,
      nearer: [{ source: 'step', settings: { [id]: { afterMinutes: 5 } } }] })).toMatchObject({
      status: 'available', source: 'step', value: { afterMinutes: 5 },
    });
    expect(resolveLeveledSettingV1({ id, memberDefaults: { settings: { [id]: { afterMinutes: 0 } } } }))
      .toMatchObject({ status: 'repair_required', source: 'member' });
  });
});
