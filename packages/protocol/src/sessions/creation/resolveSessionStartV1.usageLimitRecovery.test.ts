import { describe, expect, it } from 'vitest';

import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { DEFAULT_USAGE_LIMIT_RECOVERY_SETTINGS_V1 } from '../../account/settings/accountSettings.js';
import { projectStoredAccountLeveledSettingsV1 } from '../../teams/leveledSettingsV1.js';
import { UsageLimitRecoveryPreferenceDecisionV1Schema } from '../../teams/managedDefaults.js';
import { BotSetInputSchema, readSessionBotSettingsV1, writeSessionBotSettingsV1 } from '../identity/sessionBotV1.js';
import { prepareSessionStartV1, resolveSessionStartV1, type ResolveSessionStartV1Input } from './resolveSessionStartV1.js';

const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
const routing = { target, key: buildBackendTargetKeyV2(target) };
const startInput = { composer: { target: routing }, account: {}, managed: {}, routingFor: () => routing };
const choice = (usageLimitRecoveryPreference: string) => ({ settings: { usageLimitRecoveryPreference } });
const stored = (raw: Readonly<Record<string, unknown>>) => ({ settings: projectStoredAccountLeveledSettingsV1(raw) });
const resolve = (choices: Partial<ResolveSessionStartV1Input> = {}) => {
  const start = resolveSessionStartV1({ ...startInput, ...choices });
  if (!start.ok) throw new Error('start refused');
  return start;
};
const decision = (choices?: Partial<ResolveSessionStartV1Input>) => resolve(choices).usageLimitRecoveryPreference;

describe('usage-limit recovery admitted for a job', () => {
  it('records the selected Preset choice for this start below a request and a fixed Team choice', () => {
    const preset = { id: 'release', ...choice('wait') };
    const managed = { memberDefaults: stored({ usageLimitRecoveryPreference: 'ask' }) };
    const start = resolve({ preset, managed });
    expect(start.startSettingsApplied?.usageLimitRecoveryPreference).toMatchObject({
      source: 'preset', value: 'wait', usageLimitRecoveryDecision: start.usageLimitRecoveryPreference,
    });
    expect(decision({ preset, managed, composer: { ...startInput.composer, ...choice('switch_then_wait') } }))
      .toMatchObject({ source: 'request', value: 'switch_then_wait' });
    expect(decision({ preset, managed: { ...managed, teamDefaults: {
      team: { fixedSettings: choice('ask').settings }, groups: {},
    } } })).toMatchObject({ source: 'team', value: 'ask' });
  });

  it('admits a Bot choice written through the existing Bot action schema', () => {
    const bot = { kind: 'bot' } as const;
    const input = BotSetInputSchema.parse({ sessionId: 'session', bot, expectedBot: bot, ...choice('wait') });
    const settings = readSessionBotSettingsV1(writeSessionBotSettingsV1({ bot }, { settings: input.settings! }));
    expect(decision({ nearerSettings: [{ source: 'bot', settings }],
      managed: { memberDefaults: stored({ usageLimitRecoveryPreference: 'ask' }) },
    })).toMatchObject({ source: 'bot', value: 'wait' });
  });

  it('lets a fixed Team choice beat an authored job choice and stored Me', () => {
    const memberDefaults = stored({ usageLimitRecoveryPreference: 'wait', usageLimitRecoverySettingsV1: { mode: 'auto_wait' } });
    expect(decision({
      nearerSettings: [{ source: 'workflow', ...choice('switch_then_wait') }],
      managed: { memberDefaults, teamName: 'Release', teamDefaults: {
        team: { fixedSettings: choice('ask').settings }, groups: {},
      } },
    })).toMatchObject({ status: 'available', source: 'team', value: 'ask', lock: { organization: 'Release' } });
  });

  it('admits nearer authored work for the whole job', () => {
    expect(decision({
      nearerSettings: [{ source: 'step', ...choice('wait') }, { source: 'workflow', ...choice('ask') }],
      managed: { memberDefaults: stored({ usageLimitRecoveryPreference: 'switch_then_wait' }) },
    })).toMatchObject({ status: 'available', source: 'step', value: 'wait' });
  });

  it('ignores a helper setup and keeps the first admission if settings change before completion', () => {
    const first = resolve({
      nearerSettings: [{ source: 'step', agentLocal: true, ...choice('ask') }],
      row: { ...choice('ask') },
      managed: { memberDefaults: stored({ usageLimitRecoveryPreference: 'switch_then_wait' }) },
    });
    expect(first.usageLimitRecoveryPreference).toMatchObject({ status: 'available', source: 'member', value: 'switch_then_wait' });

    const next = prepareSessionStartV1({
      ...startInput,
      managed: { memberDefaults: stored({ usageLimitRecoveryPreference: 'ask' }) },
    });
    if (!next.ok) throw new Error('start refused');
    expect(next.complete({ admittedStartSettingsApplied: first.startSettingsApplied })).toMatchObject({
      usageLimitRecoveryPreference: first.usageLimitRecoveryPreference,
    });
    expect(next.complete()).toMatchObject({
      usageLimitRecoveryPreference: { status: 'available', source: 'member', value: 'ask' },
    });
  });

  it.each([
    [{ usageLimitRecoverySettingsV1: { mode: 'auto_wait' } }, 'legacy_auto_wait'],
    [{ usageLimitRecoverySettingsV1: { v: 1, mode: 'ask' } }, 'legacy_ask'],
    [{ usageLimitRecoveryPreference: 'ask', usageLimitRecoverySettingsV1: { mode: 'auto_wait' } }, 'ask'],
    [{ usageLimitRecoveryPreference: 'switch_then_wait', usageLimitRecoverySettingsV1: { mode: 'ask' } }, 'switch_then_wait'],
  ] as const)('uses the stored Account choice at Me for %o', (raw, value) => {
    expect(decision({ managed: { memberDefaults: stored(raw), homeDefaults: choice('wait') } }))
      .toMatchObject({ status: 'available', source: 'member', value });
  });

  it('keeps Me sparse and carries the absence of a choice through admission', () => {
    expect(decision({ managed: {
      memberDefaults: stored({ usageLimitRecoveryPreference: 'inherit', usageLimitRecoverySettingsV1: { resumePromptMode: 'off' } }),
      homeDefaults: choice('wait'),
    } })).toMatchObject({ status: 'available', source: 'home', value: 'wait' });
    expect(decision({ managed: {
      memberDefaults: stored({ usageLimitRecoverySettingsV1: DEFAULT_USAGE_LIMIT_RECOVERY_SETTINGS_V1 }),
      homeDefaults: choice('wait'),
    } })).toMatchObject({ status: 'available', source: 'home', value: 'wait' });
    const first = resolve();
    expect(first.usageLimitRecoveryPreference).toMatchObject({ status: 'available', source: 'default', value: 'inherit' });
    expect(first.startSettingsApplied).toBeUndefined();
    const next = prepareSessionStartV1({ ...startInput,
      managed: { memberDefaults: stored({ usageLimitRecoveryPreference: 'switch_then_wait' }) },
    });
    if (!next.ok) throw new Error('start refused');
    expect(next.complete({ admittedStartSettingsApplied: first.startSettingsApplied ?? {} }).usageLimitRecoveryPreference)
      .toEqual(first.usageLimitRecoveryPreference);
  });

  it('holds a damaged stored Me recovery mode over a Home switch choice', () => {
    expect(decision({ managed: {
      memberDefaults: stored({ usageLimitRecoverySettingsV1: { mode: 'unreadable' } }),
      homeDefaults: choice('switch_then_wait'),
    } })).toMatchObject({ status: 'repair_required', source: 'member' });
  });

  it('refuses legacy admission markers stored as modern choices', () => {
    expect(decision({ managed: { memberDefaults: stored({ usageLimitRecoveryPreference: 'legacy_ask' }) } }))
      .toMatchObject({ status: 'repair_required', source: 'member' });
    expect(decision({ managed: { homeDefaults: choice('legacy_auto_wait') } }))
      .toMatchObject({ status: 'repair_required', source: 'home' });
  });

  it('uses the default move when ordinary settings cannot be read', () => {
    const failure = { ok: false as const, effectAttempted: false, errorCode: 'permission_denied', error: 'Settings read refused' };
    const readFailures = { project: failure, home: failure, team: failure };
    expect(decision({ managed: { readFailures } }))
      .toMatchObject({ status: 'available', source: 'default', value: 'inherit' });
    expect(decision({ managed: { readFailures, memberDefaults: stored({ usageLimitRecoveryPreference: 'wait' }) } }))
      .toMatchObject({ status: 'available', source: 'member', value: 'wait' });
  });

  it("holds the account when the person's own choice cannot be read", () => {
    const failure = { ok: false as const, effectAttempted: false, errorCode: 'account_unavailable', error: 'Account read refused' };
    const readFailures = { member: failure };
    expect(decision({ managed: { readFailures, homeDefaults: choice('switch_then_wait') } }))
      .toMatchObject({ status: 'unavailable', source: 'member', failure });
    expect(decision({ managed: { readFailures }, nearerSettings: [{ source: 'bot', ...choice('switch_then_wait') }] }))
      .toMatchObject({ status: 'available', source: 'bot', value: 'switch_then_wait' });
  });

  it('keeps the typed cause and lock when a fixed Team choice cannot be read', () => {
    const failure = { ok: false as const, effectAttempted: false, errorCode: 'permission_denied', error: 'Team read refused' };
    const result = decision({ managed: { readFailures: { team: failure }, teamName: 'Release',
      teamDefaults: { team: { fixedSettings: choice('ask').settings }, groups: {} },
      memberDefaults: stored({ usageLimitRecoveryPreference: 'wait' }),
    } });
    expect(result).toMatchObject({ status: 'unavailable', source: 'team', lock: { organization: 'Release' }, failure });
    expect(UsageLimitRecoveryPreferenceDecisionV1Schema.parse(JSON.parse(JSON.stringify(result)))).toEqual(result);
  });
});
