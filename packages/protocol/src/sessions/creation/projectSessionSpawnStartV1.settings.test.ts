import { describe, expect, it } from 'vitest';
import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { prepareSessionSpawnStartV1, projectSessionSpawnStartV1 } from './projectSessionSpawnStartV1.js';
import {
  admitSessionSpawnNewActionInputV2,
  projectSessionSpawnNewActionInputV2,
  SessionSpawnNewMachineActionInputV2Schema,
} from './sessionSpawnNewInputV2.js';

const agentTarget = { kind: 'agent', identity: { pluginId: 'test.agent', localId: 'agent' } } as const;
const key = buildBackendTargetKeyV2(agentTarget);
const routingFor = (candidate: string) => candidate === key ? { target: agentTarget, key } : undefined;
const startSettings = { coordinationHelperQuietReport: { afterMinutes: 3 }, coordinationCoordinatorKeep: 'none' };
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
    } } }, startSettings);
    expect(result).toMatchObject({ ok: true,
      quietReport: { status: 'available', value: { afterMinutes: 3 }, source: 'request' },
      startSettingsApplied: {
        coordinationHelperQuietReport: { value: { afterMinutes: 3 }, source: 'request' },
        coordinationCoordinatorKeep: { value: 'none', source: 'request' },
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
