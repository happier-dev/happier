import type { KeyboardCommand, KeyboardCommandId } from './types';
import { readAppDestinationKeyboardCommandId } from '@happier-dev/protocol/actions/settings/keyboardCommandMetadata';

/** Destination identity comes from the app catalog, including qualified plugin destinations. */
export function appDestinationKeyboardCommandId(destination: Readonly<{ id: string; shortcut?: KeyboardCommandId }>): KeyboardCommandId {
    return destination.shortcut ?? `app.destination:${encodeURIComponent(destination.id)}`;
}

/** A saved binding remains editable when its destination is no longer offered. */
export function readAppDestinationKeyboardCommand(commandId: string): KeyboardCommand | undefined {
    const id = readAppDestinationKeyboardCommandId(commandId);
    return id === null ? undefined : { id: `app.destination:${encodeURIComponent(id)}`, settingsTitleKey: 'settingsKeyboard.groupApp',
        settingsTitle: id, available: false, nativeConsumable: true };
}
