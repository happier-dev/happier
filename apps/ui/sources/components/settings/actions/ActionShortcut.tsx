import * as React from 'react';

import { useKeyboardShortcutAssignment } from '@/components/settings/keyboard/useKeyboardShortcutAssignment';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { KeyCombinationHint } from '@/components/ui/keyboard/KeyHint';
import { getKeyboardCommand } from '@/keyboard/commands';
import { formatKeybindingLabel } from '@/keyboard/bindings';
import {
  getEffectiveKeyboardBindings,
  resolveKeyboardPlatform,
} from '@/keyboard/runtime';
import type { KeyboardCommandId } from '@/keyboard/types';
import { useSettingsSelector } from '@/sync/domains/state/storage';
import { t } from '@/text';

/** The Action's first shortcut as the keyboard owner labels it, or null when it has none or is turned off. */
export function useActionShortcutLabel(
  commandId: KeyboardCommandId | null,
): string | null {
  const platform = React.useMemo(() => resolveKeyboardPlatform(), []);
  return useSettingsSelector(
    (settings) => {
      if (
        commandId === null ||
        settings.keyboardShortcutDisabledCommandIdsV1.includes(commandId)
      )
        return null;
      const binding = getEffectiveKeyboardBindings(
        commandId,
        settings.keyboardShortcutOverridesV1,
      )[0];
      return binding ? formatKeybindingLabel(binding, platform) : null;
    },
    ['keyboardShortcutDisabledCommandIdsV1', 'keyboardShortcutOverridesV1'],
  );
}

/** A row's keys, read-only: drawn only when the Action has a shortcut. Assigning one is the Action page's. */
export function ActionShortcutKeys(
  props: Readonly<{ commandId: KeyboardCommandId; testID: string }>,
) {
  const label = useActionShortcutLabel(props.commandId);
  return label ? (
    <KeyCombinationHint label={label} testID={props.testID} />
  ) : null;
}

/**
 * Where an Action's shortcut is set: its keys (or that it has none), and the row opens the shared capture prompt.
 * Drawn only for an Action the keyboard can run; the Actions list shows the keys and never a control for them.
 */
export function ActionShortcutSection(props: Readonly<{ actionId: string; title: string }>) {
    const command = getKeyboardCommand(`action:${props.actionId}`);
    const label = useActionShortcutLabel(command?.id ?? null);
    const { assignShortcut } = useKeyboardShortcutAssignment();
    if (!command) return null;
    const testID = `settings-actions:action:${props.actionId}:shortcut`;
    return (
        <ItemGroup title={t('settingsKeyboard.title')}>
            <Item
                testID={testID}
                title={t('settingsKeyboard.keysTitle')}
                accessibilityLabel={t('settingsKeyboard.setCommandAccessibility', { command: props.title })}
                {...(label ? { rightElement: <KeyCombinationHint label={label} testID={`${testID}:keys`} /> }
                    : { detail: t('settingsKeyboard.noShortcut') })}
                onPress={() => { void assignShortcut(command.id, props.title); }}
                // Bound or not, the row reads as the way in to its keys, as Keyboard settings' rows do.
                keepChevronWithRightElement
            />
        </ItemGroup>
    );
}
