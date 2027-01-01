import type { CloudRunsPreset } from '@/components/settings/machines/managed/machinePresetCloudRuns';
import { Modal } from '@/modal';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { joinList } from '@/utils/text/joinList';

export function presentSharedReadersEncryptionNotice(): void {
    presentEncryptionOnNotice({ sharedReadersAwaitingEncryption: true });
}

/** What is left to do once encryption is on. `cloudRuns` names the presets that have to allow cloud runs again and leads there. */
export function presentEncryptionOnNotice({ sharedReadersAwaitingEncryption, keyChange, cloudRuns }: Readonly<{
    sharedReadersAwaitingEncryption?: true;
    /** What didn't go over to the Account's next key, also after encryption was turned off. */
    keyChange?: Readonly<{ message: string; mode: 'e2ee' | 'plain'; open?: () => void }>;
    cloudRuns?: Readonly<{ presets: readonly CloudRunsPreset[]; open: () => void }>;
}>): void {
    const message = [...(sharedReadersAwaitingEncryption ? [t('settingsAccount.encryptionSetupRequiredForSharedReaders')] : []),
        ...(keyChange ? [keyChange.message] : []),
        ...(cloudRuns ? [t('settingsAccount.encryptionCloudRunsStopped', { presets: joinList(cloudRuns.presets.map(preset => preset.name)) })] : [])].join('\n\n');
    fireAndForget(Modal.alertAsync(keyChange
        ? t(keyChange.mode === 'plain' ? 'standingPermissions.encryptionIsOff' : 'standingPermissions.encryptionIsOn') : t('common.success'),
    message, ...(cloudRuns || keyChange?.open ? [[
        { text: t('common.ok'), style: 'cancel' as const },
        ...(keyChange?.open ? [{ text: t('standingPermissions.openAccounts'), onPress: keyChange.open }] : []),
        ...(cloudRuns ? [{ text: t(cloudRuns.presets.length === 1 ? 'machinePresets.openPreset' : 'managedMachines.picker.presets'), onPress: cloudRuns.open }] : []),
    ]] : [])), { tag: 'accountEncryption.onNotice' });
}
