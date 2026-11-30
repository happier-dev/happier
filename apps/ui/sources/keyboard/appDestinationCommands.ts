import type { KeyboardCommand, KeyboardCommandId } from './types';
import { readAppDestinationKeyboardCommandId } from '@happier-dev/protocol/actions/settings/keyboardCommandMetadata';

// Shift separates destination keys from workspace tabs (Mod+Alt+digits).
const defaultDestinationBindings: Readonly<Record<string, string>> = {
    sessions: 'Mod+Alt+Shift+1', inbox: 'Mod+Alt+Shift+2',
    machines: 'Mod+Alt+Shift+3', projects: 'Mod+Alt+Shift+4',
};

/** Destination identity comes from the app catalog, including qualified plugin destinations. */
export function appDestinationKeyboardCommandId(destination: Readonly<{ id: string; shortcut?: KeyboardCommandId }>): KeyboardCommandId {
    return destination.shortcut ?? `app.destination:${encodeURIComponent(destination.id)}`;
}

/** A saved binding remains editable when its destination is no longer offered. */
export function readAppDestinationKeyboardCommand(commandId: string): KeyboardCommand | undefined {
    const id = readAppDestinationKeyboardCommandId(commandId);
    return id === null ? undefined : { id: `app.destination:${encodeURIComponent(id)}`, settingsTitleKey: 'settingsKeyboard.groupApp',
        settingsTitle: id, available: false, nativeConsumable: true,
        ...(Object.hasOwn(defaultDestinationBindings, id) ? {
            defaultBinding: { binding: defaultDestinationBindings[id]!, platforms: ['web'], nativeConsumable: true },
        } : {}),
    };
}

/** Seed dispatch with the same commands that catalog discovery enriches with titles and availability. */
export const defaultAppDestinationKeyboardCommands: readonly KeyboardCommand[] = Object.keys(defaultDestinationBindings)
    .map(id => readAppDestinationKeyboardCommand(`app.destination:${id}`)!);
