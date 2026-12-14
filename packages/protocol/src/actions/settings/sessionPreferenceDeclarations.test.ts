import { describe, expect, it } from 'vitest';
import { accountSettingsParse, NEW_SESSION_BACKDROP_STRENGTHS } from '../../account/settings/accountSettings.js';
import { connectedServiceProfileKey } from '../../connect/connectedServiceProfilePreferences.js';
import { buildBuiltInAccountSettingMutationV1, hasBuiltInAccountSettingBindingV1, parseBuiltInAccountSettingValueV1,
  readBuiltInAccountSettingValueV1, readBuiltInSettingDeclarationV1 } from './settingsDeclarations.js';

describe('portable Session and connected-account preferences', () => {
  it('offers the canonical backdrop vocabulary through the settings Action', () => {
    expect(readBuiltInSettingDeclarationV1('appearance.newSessionBackdropStrength')?.storage?.allowedValues)
      .toEqual(NEW_SESSION_BACKDROP_STRENGTHS);
  });
  it('declares reminder preset intents and preserves current presets while removing only a reviewed selection', () => {
    const declaration = readBuiltInSettingDeclarationV1('session.reminderPresets');
    expect(declaration?.storage).toMatchObject({ scope: 'account', access: 'read_write' });
    if (!declaration) throw new Error('Missing reminder presets declaration');
    const kept = { rule: { kind: 'relative_day', daysAhead: 1, minuteOfDay: 540 } } as const;
    const added = { label: 'Focus', rule: { kind: 'next_weekday', weekday: 5, minuteOfDay: 600 } } as const;
    const before = accountSettingsParse({ sessionReminderPresetsV1: [kept] });
    const delta = buildBuiltInAccountSettingMutationV1(declaration, before, { kind: 'upsert', preset: added });
    expect(delta).toEqual({ sessionReminderPresetsV1: [kept, added] });
    const current = accountSettingsParse({ ...before, ...delta });
    expect(readBuiltInAccountSettingValueV1(declaration, current)).toEqual([kept, added]);
    expect(buildBuiltInAccountSettingMutationV1(declaration, current,
      { kind: 'replace', expectedPresets: [kept, added], presets: [added] }))
      .toEqual({ sessionReminderPresetsV1: [added] });
    expect(() => buildBuiltInAccountSettingMutationV1(declaration, current,
      { kind: 'replace', expectedPresets: [kept], presets: [] })).toThrow();
    expect(buildBuiltInAccountSettingMutationV1(declaration, current,
      { kind: 'upsert', preset: { rule: { kind: 'relative_day', daysAhead: 0, minuteOfDay: 540 } } })).toBeNull();
  });

  const externalAgentTarget = 'agent:acme.agent.review/review';
  const externalProviderAccount = connectedServiceProfileKey({ serviceId: 'acme.provider.cloud/compute', profileId: 'work' });
  const cases = [
    ['appearance.newSessionBackdropStrength', 'newSessionBackdropStrengthV1', 'rich'],
    ['session.composer.presentation', 'newSessionPresentationModeV1', 'docked'],
    ['session.favoriteDirectories', 'favoriteDirectories', ['~/projects', 'C:\\code']],
    ['session.favoriteMachines', 'favoriteMachines', ['machine-work', 'machine-home']],
    ['session.favoriteAgents', 'favoriteBackendTargetKeysV1', [externalAgentTarget]],
    ['attachments.uploadsDirectory', 'attachmentsUploadsWorkspaceRelativeDir', '.happier/files'],
    ['permissions.agentStorage', 'newSessionDefaultPersistenceModeByTargetKeyV1', { [externalAgentTarget]: 'direct' }],
    ['connectedServices.pinnedUsageWindows', 'connectedServicesQuotaPinnedMeterIdsByKey', { [externalProviderAccount]: ['daily', 'monthly'] }],
  ] as const;

  it.each(cases)('admits %s and preserves unrelated Account preferences', (anchor, key, value) => {
    const declaration = readBuiltInSettingDeclarationV1(anchor);
    expect(declaration?.storage).toMatchObject({ scope: 'account', access: 'read_write' });
    if (!declaration) throw new Error(`Missing preference declaration: ${anchor}`);
    const before = accountSettingsParse({ transcriptShowToolCalls: false });
    const mutation = buildBuiltInAccountSettingMutationV1(declaration, before, value);
    expect(mutation).toEqual({ [key]: value });
    const after = accountSettingsParse({ ...before, ...mutation });
    expect(readBuiltInAccountSettingValueV1(declaration, after)).toEqual(value);
    expect(after.transcriptToolCalls).toBe('grouped');
    expect(buildBuiltInAccountSettingMutationV1(declaration, before, false)).toBeNull();
  });

  it('offers one busy-send choice that reads and writes both stored send keys', () => {
    const declaration = readBuiltInSettingDeclarationV1('session.composer.sendMode');
    if (!declaration) throw new Error('Missing busy-send declaration');
    expect(hasBuiltInAccountSettingBindingV1(declaration)).toBe(true);
    expect(declaration.storage?.allowedValues).toEqual(['add_to_turn', 'wait_for_turn', 'interrupt']);
    expect(readBuiltInSettingDeclarationV1('session.composer.busySteer')).toBeNull();
    const read = (stored: object) => readBuiltInAccountSettingValueV1(declaration, accountSettingsParse(stored));
    expect(read({})).toBe('add_to_turn');
    expect(read({ sessionMessageSendMode: 'agent_queue', sessionBusySteerSendPolicy: 'server_pending' })).toBe('wait_for_turn');
    expect(read({ sessionMessageSendMode: 'interrupt', sessionBusySteerSendPolicy: 'server_pending' })).toBe('interrupt');

    const before = accountSettingsParse({ sessionMessageSendMode: 'interrupt', sessionBusySteerSendPolicy: 'server_pending', transcriptShowToolCalls: false });
    expect(buildBuiltInAccountSettingMutationV1(declaration, before, 'add_to_turn'))
      .toEqual({ sessionMessageSendMode: 'server_pending', sessionBusySteerSendPolicy: 'steer_immediately' });
    expect(buildBuiltInAccountSettingMutationV1(declaration, before, 'wait_for_turn'))
      .toEqual({ sessionMessageSendMode: 'server_pending', sessionBusySteerSendPolicy: 'server_pending' });
    // Writing the answer already shown still returns its patch; null is reserved for a refusal.
    expect(buildBuiltInAccountSettingMutationV1(declaration, before, 'interrupt')).toEqual({ sessionMessageSendMode: 'interrupt' });
    expect(buildBuiltInAccountSettingMutationV1(declaration, before, 'pending')).toBeNull();
    expect(parseBuiltInAccountSettingValueV1(declaration, 'server_pending')).toEqual({ success: false });
  });

  it('keeps the upload folder relative and normalizes the same separators as the UI control', () => {
    // Only new writes become stricter: retained predecessor values keep the same stored reader.
    expect(accountSettingsParse({ attachmentsUploadsWorkspaceRelativeDir: '../retained' })
      .attachmentsUploadsWorkspaceRelativeDir).toBe('../retained');
    const declaration = readBuiltInSettingDeclarationV1('attachments.uploadsDirectory');
    expect(declaration?.storage).toBeDefined();
    if (!declaration) throw new Error('Missing upload directory declaration');
    const before = accountSettingsParse({});
    expect(buildBuiltInAccountSettingMutationV1(declaration, before, '  .happier\\files//images  '))
      .toEqual({ attachmentsUploadsWorkspaceRelativeDir: '.happier/files/images' });
    for (const value of ['', '/tmp/uploads', '\\uploads', '../uploads', 'files/./images', 'files/../images']) {
      expect(buildBuiltInAccountSettingMutationV1(declaration, before, value), value).toBeNull();
    }
  });

  it('keeps favorite Agent target order and rejects malformed targets without a bundled-id allowlist', () => {
    const declaration = readBuiltInSettingDeclarationV1('session.favoriteAgents');
    expect(declaration).not.toBeNull();
    if (!declaration) throw new Error('Missing favorite Agent declaration');
    const before = accountSettingsParse({});
    const bundled = 'agent:happier.agent.codex/codex';
    expect(buildBuiltInAccountSettingMutationV1(declaration, before, [externalAgentTarget, bundled, externalAgentTarget]))
      .toEqual({ favoriteBackendTargetKeysV1: [externalAgentTarget, bundled] });
    expect(buildBuiltInAccountSettingMutationV1(declaration, before, [externalAgentTarget, 'not-a-target']))
      .toBeNull();
  });
});
