import { expect, it } from 'vitest';
import { defaultKeyboardCommands, getKeyboardCommand, resolveKeyboardCommands } from './commands';
import { buildKeyboardShortcutSettingsModel } from '@/components/settings/keyboard/keyboardShortcutsSettingsModel';
import { resolveKeyboardCommandSetting } from '@/components/settings/keyboard/keyboardSettings';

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
