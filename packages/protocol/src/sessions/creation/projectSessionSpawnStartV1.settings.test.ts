import { describe, expect, it } from 'vitest';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '../../profiles/v2/schema.js';
import { readSessionBotSettingsV1 } from '../identity/sessionBotV1.js';
import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { readAiLaunchProfileRecords } from '../../profiles/read.js';
import { readLeveledSettingStartRefusalV1, readLeveledSettingStartValueV1, resolveLeveledSettingV1 } from '../../teams/managedDefaults.js';
import { SessionStartSettingsV1Schema } from './sessionStartProvenanceV1.js';
import { prepareSessionSpawnStartV1, projectSessionSpawnStartV1 } from './projectSessionSpawnStartV1.js';
import {
  admitSessionSpawnNewActionInputV2,
  projectSessionSpawnNewActionInputV2,
  SessionSpawnNewMachineActionInputV2Schema,
} from './sessionSpawnNewInputV2.js';

const agentTarget = { kind: 'agent', identity: { pluginId: 'test.agent', localId: 'agent' } } as const;
const key = buildBackendTargetKeyV2(agentTarget);
const routingFor = (candidate: string) => candidate === key ? { target: agentTarget, key } : undefined;
const startSettings = {
  coordinationHelperQuietReport: { afterMinutes: 3 },
  coordinationCoordinatorKeep: 'none',
  coordinationWorkAtOnce: { limit: 4 },
};
const collectChoice = { afterMinutes: 5 };
const directory = { kind: 'path', path: '/test' } as const;
const executionTarget = { serverId: 'test-server', machineId: 'test-machine' };

function projectStart(managed: Parameters<typeof projectSessionSpawnStartV1>[1]['managed'], choices: Record<string, unknown> | undefined) {
  const authored = SessionSpawnNewMachineActionInputV2Schema.parse({ agentTarget, executionTarget, directory, startSettings: choices });
  const input = projectSessionSpawnNewActionInputV2(admitSessionSpawnNewActionInputV2(authored));
  expect(input.startSettings).toEqual(choices);
  return projectSessionSpawnStartV1(authored, { managed, routingFor });
}

describe('work settings at Session start', () => {
  it.each([
    { source: 'request', maxRounds: 0, afterTurns: 1 },
    { source: 'preset', maxRounds: null, afterTurns: 10 },
    { source: 'bot', maxRounds: 5, afterTurns: null },
  ] as const)('reopens the admitted $source choice ahead of Project but below the next request or Fixed choice', ({ source, maxRounds, afterTurns }) => {
    const settings = { automaticFixRounds: { maxRounds }, coordinationAutonomousCheckIn: { afterTurns } };
    const projectDefaults = { settings: { automaticFixRounds: { maxRounds: 2 }, coordinationAutonomousCheckIn: { afterTurns: 3 } } };
    const managed = { projectDefaults, memberDefaults: { settings: { automaticFixRounds: { maxRounds: 6 }, coordinationAutonomousCheckIn: { afterTurns: 5 } } } };
    const profileId = 'repair-and-check-in';
    const input = SessionSpawnNewMachineActionInputV2Schema.parse({
      agentTarget, executionTarget, directory,
      ...(source === 'preset' ? { profileId } : {}),
      startSettings: source === 'request' ? settings : undefined,
    });
    const documents = source === 'preset' ? (() => {
      const [entry] = readAiLaunchProfileRecords([{
        v: 1, id: profileId, enabled: true, secretBindings: {},
        definition: { kind: 'inline', profile: {
          v: SESSION_PRESET_BODY_VERSION, id: profileId, name: 'Repair and check in',
          createdAt: 1, updatedAt: 1, settings,
        } },
      }]).entries;
      if (entry?.kind !== 'slim') throw new Error('Expected to open the saved Preset');
      return { preset: entry.profile };
    })() : undefined;
    const result = projectSessionSpawnStartV1(input, {
      managed, routingFor, documents,
      nearerSettings: source === 'bot' ? [{ source, settings }] : undefined,
    });
    if (!result.ok) throw new Error('Expected the authored start to succeed');
    const start = SessionStartSettingsV1Schema.parse(JSON.parse(JSON.stringify(result.startSettingsApplied)));
    const rounds = { ...managed, id: 'automaticFixRounds' as const, sessionStartSetting: start.automaticFixRounds };
    const checkIn = { ...managed, id: 'coordinationAutonomousCheckIn' as const, sessionStartSetting: start.coordinationAutonomousCheckIn };
    expect(resolveLeveledSettingV1(rounds)).toMatchObject({ status: 'available', source, value: { maxRounds } });
    expect(resolveLeveledSettingV1(checkIn)).toMatchObject({ status: 'available', source, value: { afterTurns } });
    const review = { ...rounds, nearer: [{ source: 'request' as const, settings: { automaticFixRounds: { maxRounds: 1 } } }] };
    expect(resolveLeveledSettingV1(review)).toMatchObject({ status: 'available', source: 'request', value: { maxRounds: 1 } });
    expect(resolveLeveledSettingV1({ ...review,
      teamDefaults: { team: { fixedSettings: { automaticFixRounds: { maxRounds: 8 } } }, groups: {} },
    })).toMatchObject({ status: 'available', source: 'team', value: { maxRounds: 8 }, lock: expect.any(Object) });
  });

  it('keeps an unreadable start choice distinct from inheritance and preserves a Fixed refusal', () => {
    const id = 'automaticFixRounds' as const;
    const value = { maxRounds: 3 };
    const ordinary = projectStart({ projectDefaults: { settings: { [id]: { maxRounds: 5 } } } }, { [id]: { maxRounds: -1 } });
    const fixed = projectStart({ teamDefaults: { team: { fixedSettings: { [id]: { maxRounds: -2 } } }, groups: {} } }, undefined);
    if (!ordinary.ok || !fixed.ok) throw new Error('Expected the Session to start');
    const ordinaryChoice = resolveLeveledSettingV1({ id, sessionStartSetting: ordinary.startSettingsApplied?.[id] });
    expect(readLeveledSettingStartValueV1(ordinaryChoice, value)).toMatchObject({
      ok: true, value, issue: { status: 'repair_required', source: 'request' },
    });
    const sessionStartSetting = fixed.startSettingsApplied?.[id];
    expect(readLeveledSettingStartValueV1(resolveLeveledSettingV1({ id, sessionStartSetting }), value)).toMatchObject({
      ok: false, issue: { status: 'repair_required', source: 'team' },
    });
    const failure = { ok: false as const, errorCode: 'permission_denied', error: 'Team settings refused', effectAttempted: false };
    const refused = resolveLeveledSettingV1({ id, sessionStartSetting, readFailures: { team: failure } });
    expect(readLeveledSettingStartValueV1(refused, value)).toMatchObject({
      ok: false, issue: { status: 'unavailable', source: 'team', failure },
    });
  });

  it('admits a first input with the one-start work choices and their sources', () => {
    const input = SessionSpawnNewMachineActionInputV2Schema.parse({ agentTarget, executionTarget, directory,
      initialInput: { text: 'Start this work' }, startSettings: { coordinationBigWork: 'show_plan_first' } });
    const first = projectSessionSpawnStartV1(input, { routingFor, managed: {
      memberDefaults: { settings: { coordinationBigWork: 'start_right_away', coordinationSaveAsTasks: 'only_when_i_ask' } },
      projectDefaults: { settings: { coordinationSaveAsTasks: 'when_it_helps' } },
      teamDefaults: { team: { fixedSettings: { coordinationSaveAsTasks: 'always' } }, groups: {} },
    } });
    expect(first).toMatchObject({ ok: true, input: { initialInput: { workStartPreferencesV1: {
      v: 1, bigWork: 'show_plan_first', saveAsTasks: 'always', fixedSaveAsTasks: true,
    } } }, startSettingsApplied: {
      coordinationBigWork: { value: 'show_plan_first', source: 'request' },
      coordinationSaveAsTasks: { value: 'always', source: 'team', fixed: true },
    } });
  });

  it.each(['preset', 'bot'] as const)('uses the %s choice, holds the accepted input, and inherits after reset', source => {
    const settings = { coordinationBigWork: 'show_plan_first', coordinationSaveAsTasks: 'only_when_i_ask' } as const;
    const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'authored', name: 'Authored',
      extraEnvironmentVariables: [], defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {},
      compatibilityByTargetKey: {}, createdAt: 1, updatedAt: 1, settings });
    const input = SessionSpawnNewMachineActionInputV2Schema.parse({ agentTarget, executionTarget, directory,
      initialInput: { text: 'Start this work' }, ...(source === 'preset' ? { profileId: preset.id } : {}) });
    const managed = {
      memberDefaults: { settings: { coordinationSaveAsTasks: 'when_it_helps' as const } },
      projectDefaults: { settings: { coordinationSaveAsTasks: 'always' as const } },
      teamDefaults: { team: { fixedSettings: { coordinationBigWork: 'start_right_away' } }, groups: {} },
    };
    const start = () => ({
      routingFor, managed, ...(source === 'preset' ? { documents: { preset } } : {
        nearerSettings: [{ source, settings: readSessionBotSettingsV1({ bot: { kind: 'bot' }, work: { settings } }) }],
      }),
    });
    const result = projectSessionSpawnStartV1(input, start());
    if (!result.ok) throw new Error(JSON.stringify(result.refusal));
    const accepted = result.input.initialInput?.workStartPreferencesV1;
    expect(accepted).toMatchObject({ v: 1, bigWork: 'start_right_away', bigWorkSource: 'team', fixedBigWork: true,
      saveAsTasks: 'only_when_i_ask', saveAsTasksSource: source });
    const reopened = prepareSessionSpawnStartV1(input, { routingFor, managed: {} });
    if (!reopened.ok) throw new Error(JSON.stringify(reopened.refusal));
    expect(reopened.complete({ admittedInitialWorkStart: { preferences: JSON.parse(JSON.stringify(accepted)) },
      admittedStartSettingsApplied: result.startSettingsApplied,
    })).toMatchObject({ ok: true, input: { initialInput: { workStartPreferencesV1: accepted } } });
    expect(projectSessionSpawnStartV1({ ...input, profileId: undefined }, { routingFor, managed })).toMatchObject({
      ok: true, input: { initialInput: { workStartPreferencesV1: { saveAsTasks: 'always', saveAsTasksSource: 'project' } } },
    });
  });

  it.each([
    { state: 'saved by a newer Happier', choice: null, readFailures: undefined, errorCode: 'settings_repair_required' },
    { state: 'refused by the Home', choice: 'show_plan_first', readFailures: { team: {
      ok: false as const, errorCode: 'permission_denied', error: 'permission_denied', effectAttempted: false, details: { retryable: true } } },
      errorCode: 'permission_denied' },
  ])('refuses a first input and names the setting and its Team when a known lock is $state', ({ choice, readFailures, errorCode }) => {
    const input = SessionSpawnNewMachineActionInputV2Schema.parse({ agentTarget, executionTarget, directory,
      initialInput: { text: 'Start this work' } });
    let refusal: unknown;
    try {
      projectSessionSpawnStartV1(input, { routingFor, managed: { readFailures,
        teamName: 'Engineering', teamDefaults: { team: { fixedSettings: { coordinationBigWork: choice } }, groups: {} } } });
    } catch (error) { refusal = error; }
    expect(refusal).toMatchObject({ errorCode, settingSource: 'team',
      details: { ...readFailures?.team.details, settingId: 'coordinationBigWork' } });
    expect(readLeveledSettingStartRefusalV1((refusal as { details: unknown }).details))
      .toEqual({ settingId: 'coordinationBigWork', source: 'team', organization: 'Engineering' });
  });

  it('runs with the one-start Collect choice and records the same value over the Account default', () => {
    const result = projectStart({ memberDefaults: { settings: { sessionMessageCollect: { afterMinutes: 9 } } } },
      { sessionMessageCollect: collectChoice });
    expect(result).toMatchObject({ ok: true,
      sessionMessageCollect: { status: 'available', value: collectChoice, source: 'request' },
      startSettingsApplied: { sessionMessageCollect: { value: collectChoice, source: 'request' } },
    });
  });

  it.each(['team', 'policy'] as const)('uses the fixed %s Collect value in the Session and its record', source => {
    const value = { afterMinutes: 12 };
    const settings = { sessionMessageCollect: value };
    const result = projectStart(source === 'team'
      ? { primaryTeamId: 'team-one', teamName: 'Work', teamDefaults: { team: { fixedSettings: settings }, groups: {} } }
      : { policyDefaults: { organization: 'Company', locked: true, values: { settings } } },
    { sessionMessageCollect: collectChoice });
    expect(result).toMatchObject({ ok: true,
      sessionMessageCollect: { status: 'available', value, source },
      startSettingsApplied: { sessionMessageCollect: { value, source, fixed: true } },
    });
  });

  it('keeps both admitted values and their record when defaults change before replay', () => {
    const input = SessionSpawnNewMachineActionInputV2Schema.parse({ agentTarget, executionTarget, directory });
    const first = projectSessionSpawnStartV1(input, { routingFor, managed: { memberDefaults: { settings: {
      coordinationHelperQuietReport: { afterMinutes: 7 }, sessionMessageCollect: collectChoice,
    } } } });
    expect(first).toMatchObject({ ok: true, startSettingsApplied: {
      coordinationHelperQuietReport: { value: { afterMinutes: 7 }, source: 'member' },
      sessionMessageCollect: { value: collectChoice, source: 'member' },
    } });
    const replay = prepareSessionSpawnStartV1(input, { routingFor, managed: { memberDefaults: { settings: {
      coordinationHelperQuietReport: { afterMinutes: 18 }, sessionMessageCollect: { afterMinutes: 23 },
      coordinationCoordinatorSuggestProjectRule: false,
    } } } });
    if (!first.ok || !replay.ok) throw new Error('Expected both start preparations to succeed');
    expect(replay.complete({ admittedQuietReport: first.quietReport,
      admittedSessionMessageCollect: first.sessionMessageCollect,
      admittedStartSettingsApplied: first.startSettingsApplied,
    })).toMatchObject({ ok: true, quietReport: first.quietReport, sessionMessageCollect: first.sessionMessageCollect,
      startSettingsApplied: first.startSettingsApplied,
    });
  });

  it('records an inherited Project value with no choice for the start', () => {
    const result = projectStart({ projectDefaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 5 } } } }, undefined);
    expect(result).toMatchObject({ ok: true, startSettingsApplied: {
      coordinationHelperQuietReport: { value: { afterMinutes: 5 }, source: 'project' },
    } });
    if (!result.ok) throw new Error('Expected the Project start to succeed');
    expect(result.startSettingsApplied).not.toHaveProperty('coordinationCoordinatorKeep');
  });

  it('starts with no owner record when all settings are untouched', () => {
    const result = projectStart({}, undefined);
    expect(result).toMatchObject({ ok: true, quietReport: { status: 'available', source: 'default' } });
    if (!result.ok) throw new Error('Expected the untouched start to succeed');
    expect(result.startSettingsApplied).toBeUndefined();
  });

  it('keeps an unreadable fixed level held when the request makes a choice', () => {
    const failure = { ok: false as const, errorCode: 'permission_denied', error: 'permission_denied', effectAttempted: false };
    const result = projectStart({ primaryTeamId: 'team-one', readFailures: { team: failure } }, startSettings);
    expect(result).toMatchObject({ ok: true, quietReport: { status: 'unavailable', source: 'team', failure } });
    if (!result.ok) throw new Error('Expected the held setting to leave the start available');
    expect(result.startSettingsApplied ?? {}).not.toHaveProperty('coordinationHelperQuietReport');
  });

  it('records a fixed Team value with no choice for the start', () => {
    const result = projectStart({
      primaryTeamId: 'team-one', teamName: 'Work',
      teamDefaults: { team: { fixedSettings: { coordinationHelperQuietReport: { afterMinutes: 10 } } }, groups: {} },
    }, undefined);
    expect(result).toMatchObject({ ok: true, startSettingsApplied: {
      coordinationHelperQuietReport: { value: { afterMinutes: 10 }, source: 'team', fixed: true },
    } });
  });

  it('carries authored values through the Action and records the request and member sources', () => {
    const result = projectStart({ memberDefaults: { settings: {
      coordinationHelperQuietReport: { afterMinutes: 21 }, coordinationCoordinatorSuggestProjectRule: false,
      coordinationWorkAtOnce: { limit: 9 },
    } } }, startSettings);
    expect(result).toMatchObject({ ok: true,
      quietReport: { status: 'available', value: { afterMinutes: 3 }, source: 'request' },
      startSettingsApplied: {
        coordinationHelperQuietReport: { value: { afterMinutes: 3 }, source: 'request' },
        coordinationCoordinatorKeep: { value: 'none', source: 'request' },
        coordinationWorkAtOnce: { value: { limit: 4 }, source: 'request' },
        coordinationCoordinatorSuggestProjectRule: { value: false, source: 'member' },
      },
    });
    if (!result.ok) throw new Error('Expected the authored start to succeed');
    expect(result.startSettingsApplied).not.toHaveProperty('coordinationCoordinatorSuggestHomeRule');
  });

  it.each([
    { company: false, afterMinutes: 15, source: 'team' },
    { company: true, afterMinutes: 8, source: 'policy' },
  ] as const)('records the fixed $source value that counted for this start', ({ company, afterMinutes, source }) => {
    const result = projectStart({
      primaryTeamId: 'team-one', teamName: 'Work',
      teamDefaults: { team: { fixedSettings: { coordinationHelperQuietReport: { afterMinutes: 15 } } }, groups: {} },
      ...(company ? { policyDefaults: {
        organization: 'Company', locked: true,
        values: { settings: { coordinationHelperQuietReport: { afterMinutes: 8 } } },
      } } : {}),
    }, startSettings);
    expect(result).toMatchObject({ ok: true,
      quietReport: { status: 'available', value: { afterMinutes }, source },
      startSettingsApplied: {
        coordinationHelperQuietReport: { value: { afterMinutes }, source, fixed: true },
        coordinationCoordinatorKeep: { value: 'none', source: 'request' },
      },
    });
  });
});
