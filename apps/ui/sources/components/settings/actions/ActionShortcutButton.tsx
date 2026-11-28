import * as React from 'react';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { formatKeybindingLabel } from '@/keyboard/bindings';
import { getEffectiveKeyboardBindings, resolveKeyboardPlatform } from '@/keyboard/runtime';
import type { KeyboardCommandId } from '@/keyboard/types';
import { useSettingsSelector } from '@/sync/domains/state/storage';
import { t } from '@/text';

/** A row reads only its own shortcut label; assigning it uses the page's existing keyboard writer. */
export function ActionShortcutButton(props: Readonly<{
    commandId: KeyboardCommandId;
    title: string;
    testID: string;
    onAssign: (commandId: KeyboardCommandId, title: string) => Promise<void>;
}>) {
    const platform = React.useMemo(() => resolveKeyboardPlatform(), []);
    const label = useSettingsSelector(settings => {
        if (settings.keyboardShortcutDisabledCommandIdsV1.includes(props.commandId)) return null;
        const binding = getEffectiveKeyboardBindings(props.commandId, settings.keyboardShortcutOverridesV1)[0];
        return binding ? formatKeybindingLabel(binding, platform) : null;
    }, ['keyboardShortcutDisabledCommandIdsV1', 'keyboardShortcutOverridesV1']);
    return <RoundButton
        testID={props.testID}
        size="small"
        display="inverted"
        title={label ?? t('settingsKeyboard.addShortcut')}
        accessibilityLabel={t('settingsKeyboard.setCommandAccessibility', { command: props.title })}
        onPress={() => { void props.onAssign(props.commandId, props.title); }}
    />;
}
