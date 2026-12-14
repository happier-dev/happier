import { describe, expect, it } from 'vitest';

import {
  DEFAULT_MACHINE_PROFILE_V1,
  listMachineNotificationChannelDefinitions,
  resolveMachineNotificationChannelId,
  resolveMachineNotificationVibrationPatternMs,
  resolveMachineProfileV1,
} from './machineProfileV1.js';

describe('machine profile V1', () => {
  it('resolves safe defaults for unknown machines', () => {
    expect(resolveMachineProfileV1({}, 'machine-unknown')).toEqual(DEFAULT_MACHINE_PROFILE_V1);
    expect(resolveMachineProfileV1(null, null)).toEqual(DEFAULT_MACHINE_PROFILE_V1);
    expect(resolveMachineProfileV1({}, 'machine-unknown').privacyMode).toBe('standard');
  });

  it('keeps a per-machine strict local-only mode and appearance', () => {
    const profile = resolveMachineProfileV1({
      'machine-home': {
        privacyMode: 'strict_local_only',
        appearance: { tint: 'blue', vibrationPattern: 'short', sound: 'default' },
        completionQuickPrompts: ['テスト実行して'],
      },
      'machine-work': {
        privacyMode: 'standard',
        appearance: { tint: 'amber', vibrationPattern: 'double_long', sound: 'none' },
        requireLongPressToSend: true,
      },
    }, 'machine-home');

    expect(profile.privacyMode).toBe('strict_local_only');
    expect(profile.appearance.tint).toBe('blue');
    expect(profile.completionQuickPrompts).toEqual(['テスト実行して']);
    expect(profile.shareMachineTelemetry).toBe(false);
  });

  it('keeps machine telemetry sharing off unless the machine explicitly opts in', () => {
    const shared = resolveMachineProfileV1({
      'machine-home': { shareMachineTelemetry: true },
    }, 'machine-home');
    expect(shared.shareMachineTelemetry).toBe(true);
    expect(DEFAULT_MACHINE_PROFILE_V1.shareMachineTelemetry).toBe(false);
  });

  it('fails closed to strict local-only when a stored privacy mode is malformed', () => {
    const profile = resolveMachineProfileV1({
      'machine-home': { privacyMode: 'strict_local_only_typo' },
    }, 'machine-home');
    expect(profile.privacyMode).toBe('strict_local_only');
  });

  it('separates notification channels and vibration patterns by machine profile', () => {
    const home = resolveMachineProfileV1({
      'machine-home': { appearance: { vibrationPattern: 'short', sound: 'default' } },
    }, 'machine-home');
    const work = resolveMachineProfileV1({
      'machine-work': { appearance: { vibrationPattern: 'double_long', sound: 'none' } },
    }, 'machine-work');

    expect(resolveMachineNotificationChannelId(home))
      .not.toBe(resolveMachineNotificationChannelId(work));
    expect(resolveMachineNotificationVibrationPatternMs('short')).toEqual([0, 200]);
    expect(resolveMachineNotificationVibrationPatternMs('double_long')).toEqual([0, 450, 250, 450]);
    expect(resolveMachineNotificationVibrationPatternMs('none')).toBeNull();
  });

  it('defines every Android channel combination for immutable channel registration', () => {
    const definitions = listMachineNotificationChannelDefinitions();
    const channelIds = definitions.map((definition) => definition.channelId);
    expect(new Set(channelIds).size).toBe(channelIds.length);
    expect(channelIds).toEqual(expect.arrayContaining([
      'happier.machineNotifications.v1.short.default',
      'happier.machineNotifications.v1.double_long.default',
      'happier.machineNotifications.v1.short.none',
      'happier.machineNotifications.v1.double_long.none',
      'happier.machineNotifications.v1.none.default',
      'happier.machineNotifications.v1.none.none',
    ]));
    expect(definitions.find((definition) => definition.channelId.endsWith('.double_long.none'))?.vibrationPatternMs)
      .toEqual([0, 450, 250, 450]);
    expect(definitions.find((definition) => definition.channelId.endsWith('.short.none'))?.sound).toBeNull();
  });

  it('drops malformed quick prompts instead of widening the profile contract', () => {
    const profile = resolveMachineProfileV1({
      'machine-home': {
        completionQuickPrompts: ['ok', '', 'x'.repeat(500)],
      },
    }, 'machine-home');
    expect(profile.completionQuickPrompts).toEqual([]);
  });
});
