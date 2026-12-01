import { expect, it } from 'vitest';
import { defaultKeyboardCommands, getKeyboardCommand, resolveKeyboardCommands } from './commands';
import { buildKeyboardShortcutSettingsModel } from '@/components/settings/keyboard/keyboardShortcutsSettingsModel';
import { resolveKeyboardCommandSetting } from '@/components/settings/keyboard/keyboardSettings';
import { settingsParse } from '@/sync/domains/settings/settings';

it('projects Next as one keyed command and migrates the duplicate Action preference', () => {
    expect(getKeyboardCommand('action:session.pending.next')?.id).toBe('session.pending.next');
    const settings = settingsParse({ keyboardShortcutOverridesV1: {
        'action:session.pending.next': [{ binding: 'Alt+Shift+N' }],
    }, keyboardShortcutDisabledCommandIdsV1: ['action:session.pending.next'] });
    expect(settings.keyboardShortcutOverridesV1).toEqual({ 'session.pending.next': [{ binding: 'Alt+Shift+N' }] });
    expect(settings.keyboardShortcutDisabledCommandIdsV1).toEqual(['session.pending.next']);
    const rows = buildKeyboardShortcutSettingsModel({ platform: 'linux', surface: 'web', settings }).commandRows;
    expect(rows.filter(row => row.commandId.endsWith('session.pending.next'))).toHaveLength(1);
    expect(rows.find(row => row.commandId === 'session.pending.next')).toMatchObject({ bindingValue: 'Alt+Shift+N', disabled: true });
    const defaults = buildKeyboardShortcutSettingsModel({ platform: 'linux', surface: 'web', settings: settingsParse({}) }).commandRows;
    expect(defaults.find(row => row.commandId === 'session.pending.next')?.bindingValue).toBe('Alt+Shift+J');
});

it('loads a configured nonpalette catalog Action without expanding default discovery', () => {
    const commandId = 'action:session.stop';
    expect(defaultKeyboardCommands.some(command => command.id === commandId)).toBe(false);
    expect(getKeyboardCommand(commandId)).toMatchObject({ id: commandId, nativeConsumable: true });
    expect(resolveKeyboardCommandSetting(commandId)).toMatchObject({ anchor: `keyboard.${commandId}` });
    const settings = { keyboardSingleKeyShortcutsEnabled: false, keyboardShortcutDisabledCommandIdsV1: [],
        keyboardShortcutOverridesV1: { [commandId]: [{ binding: 'Mod+Shift+9' }] } };
    expect(resolveKeyboardCommands(settings.keyboardShortcutOverridesV1).filter(command => command.id === commandId)).toHaveLength(1);
    expect(buildKeyboardShortcutSettingsModel({ platform: 'macos', surface: 'web', settings }).commandRows
        .find(row => row.commandId === commandId)?.bindingValue).toBe('Mod+Shift+9');
    expect(getKeyboardCommand('action:webhooks.call')).toBeUndefined();
    expect(getKeyboardCommand('action:unknown.host.action')).toBeUndefined();
});
