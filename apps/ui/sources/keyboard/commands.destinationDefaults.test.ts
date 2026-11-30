import { describe, expect, it, vi } from 'vitest';
import { resolveKeyboardCommands } from './commands';
import { readAppDestinationKeyboardCommand } from './appDestinationCommands';
import { buildKeyboardShortcutLabels, createKeyboardShortcutDispatcher } from './runtime';
import { buildKeyboardShortcutSettingsModel } from '@/components/settings/keyboard/keyboardShortcutsSettingsModel';

const destinations = ['sessions', 'inbox', 'machines', 'projects'] as const;
describe('top destination defaults', () => {
    it('produces defaults at the destination command owner', () => {
        for (const [index, destination] of destinations.entries()) {
            expect(readAppDestinationKeyboardCommand(`app.destination:${destination}`)?.defaultBinding?.binding)
                .toBe(`Mod+Alt+Shift+${index + 1}`);
        }
    });
    it('avoids GNOME workspace arrows in the Linux desktop host', () => {
        const labels = buildKeyboardShortcutLabels('linux', 'web', { webHost: 'desktop' });
        expect(labels['workspace.focusLeft']).toBe('Ctrl+Alt+Shift+H');
        expect(labels['workspace.focusDown']).toBe('Ctrl+Alt+Shift+J');
        expect(labels['workspace.focusUp']).toBe('Ctrl+Alt+Shift+K');
        expect(labels['workspace.focusRight']).toBe('Ctrl+Alt+Shift+L');
    });

    it.each(['macos', 'windows', 'linux'] as const)('dispatches distinct defaults without registry conflicts on %s', platform => {
        for (const webHost of ['browser', 'desktop'] as const) {
            const model = buildKeyboardShortcutSettingsModel({ platform, surface: 'web', webHost, settings: {
                keyboardSingleKeyShortcutsEnabled: false, keyboardShortcutDisabledCommandIdsV1: [], keyboardShortcutOverridesV1: {},
            } });
            expect(model.conflicts.filter(conflict => conflict.commandIds.some(id => id.startsWith('app.destination:')))).toEqual([]);
            for (const [index, destination] of destinations.entries()) {
                const id = `app.destination:${destination}` as const;
                const open = vi.fn();
                const dispatch = createKeyboardShortcutDispatcher({ platform, surface: 'web', webHost,
                    singleKeyShortcutsEnabled: false, disabledCommandIds: [], overrides: {},
                    handlers: { [id]: open }, getContext: () => ({ isEditableTarget: false, isComposing: false }) });
                expect(dispatch({ key: `${index + 1}`, code: `Digit${index + 1}`, ctrlKey: platform !== 'macos', metaKey: platform === 'macos',
                    altKey: true, shiftKey: true, repeat: false, isComposing: false })).toBe(true);
                expect(open).toHaveBeenCalledOnce();
                expect(readAppDestinationKeyboardCommand(id)).toBeDefined();
                expect(resolveKeyboardCommands({}, [{ id, settingsTitleKey: 'settingsKeyboard.groupApp', settingsTitle: destination, available: false }])
                    .find(command => command.id === id)?.defaultBinding?.binding).toBe(`Mod+Alt+Shift+${index + 1}`);
            }
        }
    });
});
