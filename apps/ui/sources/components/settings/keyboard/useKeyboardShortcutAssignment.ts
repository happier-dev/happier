import * as React from 'react';

import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { parseKeybindingRule } from '@/keyboard/bindings';
import { useKeyboardShortcutContextSnapshot } from '@/keyboard/KeyboardShortcutProvider';
import { getEffectiveKeyboardBindings, resolveKeyboardPlatform } from '@/keyboard/runtime';
import type { KeyboardCommandId } from '@/keyboard/types';
import { Modal } from '@/modal';
import { getStorage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';

import { resolveKeyboardCommandSetting } from './keyboardSettings';
import { showKeyboardShortcutCapturePrompt } from './showKeyboardShortcutCapturePrompt';

/** All shortcut authoring surfaces use the same capture and declared keyboard preference writer. */
export function useKeyboardShortcutAssignment() {
    const { setSetting } = useSettingActionFeedback();
    const platform = React.useMemo(() => resolveKeyboardPlatform(), []);
    const keyboardContext = useKeyboardShortcutContextSnapshot();
    const captureShortcut = React.useCallback(async (title: string, message: string, defaultValue = '') => {
        const nextBinding = await showKeyboardShortcutCapturePrompt({
            title, message, defaultValue,
            placeholder: t('settingsKeyboard.setShortcutPromptPlaceholder'),
            platform, keyboardContext,
        });
        if (nextBinding == null) return null;
        const parsed = parseKeybindingRule(nextBinding);
        if (!parsed.key && !parsed.code) {
            await Modal.alertAsync(t('settingsKeyboard.setShortcutInvalidTitle'), t('settingsKeyboard.setShortcutInvalidMessage'));
            return null;
        }
        return nextBinding.trim();
    }, [platform, keyboardContext]);

    const assignShortcut = React.useCallback(async (commandId: KeyboardCommandId, title: string, index: number | null = 0) => {
        const setting = resolveKeyboardCommandSetting(commandId);
        if (!setting) return;
        const current = getStorage().getState().settings.keyboardShortcutOverridesV1;
        const currentBindings = current[commandId] ?? getEffectiveKeyboardBindings(commandId, current);
        const nextBinding = await captureShortcut(
            t('settingsKeyboard.setShortcutPromptTitle', { command: title }),
            t('settingsKeyboard.setShortcutPromptMessage'),
            index === null ? '' : currentBindings[index]?.binding ?? '',
        );
        if (nextBinding === null) return;
        const overrides = getStorage().getState().settings.keyboardShortcutOverridesV1;
        const bindings = [...(overrides[commandId] ?? getEffectiveKeyboardBindings(commandId, overrides))];
        if (index === null) bindings.push({ binding: nextBinding });
        else bindings[index] = { ...bindings[index], binding: nextBinding };
        await setSetting(setting, { enabled: true, bindings });
    }, [captureShortcut, setSetting]);

    return { setSetting, captureShortcut, assignShortcut };
}
