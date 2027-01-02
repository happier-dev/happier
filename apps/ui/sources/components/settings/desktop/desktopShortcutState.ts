import type { SettingRef } from '@/components/settings/catalog/settingDeclarations';
import { showKeyboardShortcutCapturePrompt } from '@/components/settings/keyboard/showKeyboardShortcutCapturePrompt';
import { configureNativeCaptureShortcuts, type NativeCaptureBindingKey, type NativeCaptureShortcutSnapshot } from '@/desktop/capture/nativeCapture';
import { formatKeybindingLabel, parseKeybindingRule } from '@/keyboard/bindings';
import type { resolveKeyboardPlatform } from '@/keyboard/runtime';
import { t } from '@/text';

import { recordDesktopCaptureShortcut } from './desktopCapturePreferenceBinding';
import { DESKTOP_SETTINGS } from './desktopSettings';
import type { CaptureSettingsRead } from './useScreenCaptureSettings';

export type DesktopShortcutsRead = CaptureSettingsRead<NativeCaptureShortcutSnapshot>;
export type DesktopShortcutPlatform = ReturnType<typeof resolveKeyboardPlatform>;

/** Native bindings spell the primary modifier CmdOrCtrl; everything the person reads says it their way. */
export function formatNativeBinding(binding: string, platform: DesktopShortcutPlatform): string {
    return formatKeybindingLabel(parseKeybindingRule(binding.split('+').map((token) => token === 'CmdOrCtrl' ? 'Mod' : token).join('+')), platform);
}

export function requiresDesktopShortcutSettings(snapshot: NativeCaptureShortcutSnapshot | null): boolean {
    return snapshot?.backend === 'portal' && snapshot.availability === 'ready' && !snapshot.configureSupported;
}

export function readDesktopShortcutStatus(read: DesktopShortcutsRead): DesktopShortcutsRead['status'] {
    const snapshot = read.status === 'ready' ? read.value : null;
    return read.status !== 'ready' ? read.status : snapshot?.availability === 'ready' ? 'ready'
        : snapshot?.availability === 'pending' ? 'loading' : 'failed';
}

export function projectDesktopShortcut(
    read: DesktopShortcutsRead, key: NativeCaptureBindingKey, platform: DesktopShortcutPlatform,
) {
    const snapshot = read.status === 'ready' ? read.value : null;
    const binding = snapshot?.bindings.find(candidate => candidate.key === key);
    const portal = snapshot?.backend === 'portal';
    const portalSettings = requiresDesktopShortcutSettings(snapshot);
    const availability = readDesktopShortcutStatus(read);
    const olderApp = availability === 'ready' && !binding;
    const status = olderApp ? 'failed' : availability;
    const active = status === 'ready' ? binding?.active : null;
    const row = {
        status,
        label: active ? (portal ? active : formatNativeBinding(active, platform)) : null,
        note: olderApp ? t('settingsDesktop.mainWindow.updateApp')
            : describeDesktopShortcutFailure(binding),
        editable: status === 'ready' && !portalSettings,
    };
    return { snapshot, portal, row, removable: Boolean(active && !portal) };
}

/** What stopped the keys the person asked for, and whether their earlier ones still work. */
export function describeDesktopShortcutFailure(binding: NativeCaptureShortcutSnapshot['bindings'][number] | undefined): string | null {
    if (!binding?.failure) return null;
    if (binding.failure === 'conflict' && binding.conflictingKey) {
        const owner = DESKTOP_SETTINGS.settings[binding.conflictingKey];
        const shortcut = t(owner.titleKey);
        return binding.active ? t('settingsDesktop.shortcutRefusal.usedByHappierKept', { shortcut })
            : t('settingsDesktop.shortcutRefusal.usedByHappier', { shortcut });
    }
    if (binding.failure === 'conflict') {
        return binding.active ? t('screenCapture.settings.conflict') : t('settingsDesktop.shortcutRefusal.usedByApp');
    }
    return binding.active ? t('screenCapture.settings.refused') : t('settingsDesktop.shortcutRefusal.refused');
}

/** New keys from the recorder, or null. A Wayland desktop owns the choice, so its own settings open instead. */
export async function recordDesktopShortcut(
    setting: SettingRef, snapshot: NativeCaptureShortcutSnapshot | null, platform: DesktopShortcutPlatform,
): Promise<string | null> {
    if (snapshot?.backend === 'portal') {
        await configureNativeCaptureShortcuts();
        return null;
    }
    return recordDesktopCaptureShortcut(() => showKeyboardShortcutCapturePrompt({
        title: setting.title ?? t(setting.titleKey),
        platform,
    }));
}
