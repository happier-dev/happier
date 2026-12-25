import type { CloudRunsPreset } from '@/components/settings/machines/managed/machinePresetCloudRuns';
import { Modal } from '@/modal';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { joinList } from '@/utils/text/joinList';

export function presentSharedReadersEncryptionNotice(): void {
    presentEncryptionOnNotice({ sharedReadersAwaitingEncryption: true });
}

/** What is left to do once encryption is on. `cloudRuns` names the presets that have to allow cloud runs again and leads there. */
export function presentEncryptionOnNotice({ sharedReadersAwaitingEncryption, cloudRuns }: Readonly<{
    sharedReadersAwaitingEncryption?: true;
    cloudRuns?: Readonly<{ presets: readonly CloudRunsPreset[]; open: () => void }>;
}>): void {
    const message = [...(sharedReadersAwaitingEncryption ? [t('settingsAccount.encryptionSetupRequiredForSharedReaders')] : []),
        ...(cloudRuns ? [t('settingsAccount.encryptionCloudRunsStopped', { presets: joinList(cloudRuns.presets.map(preset => preset.name)) })] : [])].join('\n\n');
    fireAndForget(Modal.alertAsync(t('common.success'), message, ...(cloudRuns ? [[
        { text: t('common.ok'), style: 'cancel' as const },
        { text: t(cloudRuns.presets.length === 1 ? 'machinePresets.openPreset' : 'managedMachines.picker.presets'), onPress: cloudRuns.open },
    ]] : [])), { tag: 'accountEncryption.onNotice' });
}
