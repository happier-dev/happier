import { Modal } from '@/modal';
import { resolveCliInvokerNameForCurrentApp } from '@/sync/runtime/resolvePublicReleaseRing';
import { t } from '@/text';

export function openMachinePairingHelp(): void {
    const command = `${resolveCliInvokerNameForCurrentApp()} auth login --force --keep-machine-id`;
    Modal.alert(t('machineDetailPage.pairAgain.action'), `${t('machineDetailPage.pairAgain.instruction')}\n\n${command}`);
}
