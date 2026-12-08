import { machineStorageStore } from '@/sync/domains/machines/storage/machineStorageStore';
import {
    captureServerCredentialAccountScopeLifetime,
    readCurrentServerCredentialAccountScopeLifetime,
    resolveServerCredentialAccountScope,
} from '@/sync/domains/scope/serverCredentialAccountScope';
import { resolveMachineDaemonReadServerId } from '@/sync/domains/machines/useMachineDaemonReadTarget';
import { fireAndForget } from '@/utils/system/fireAndForget';

import type { MachinePageTabParams } from './machinePageTabQuery';

/**
 * What opening a machine page tab from an attention entry does before it navigates. The person's tap
 * on "Free up space" (the popover row, a needs-you list, the page header, Home, a push or an Inbox
 * notice) is the intent to prepare the low-disk pile (plan 40 STO-23), so that tap — never the
 * Storage tab's mount — puts the quickest verified Safe items in the pile through the ordinary collect
 * Action. Every other tab opens as it is.
 */
export function beginMachinePageTabIntent(target: Readonly<{ serverId?: string | null; machineId: string }>, tab: MachinePageTabParams | null | undefined): void {
    if (tab?.id !== 'storage' || tab.prepare !== 'lowDisk' || !tab.volumeId) return;
    fireAndForget(prepareLowDisk(target, tab.volumeId), { tag: 'machinePageIntent.lowDisk' });
}

async function prepareLowDisk(target: Readonly<{ serverId?: string | null; machineId: string }>, volumeId: string): Promise<void> {
    const serverId = resolveMachineDaemonReadServerId(target.serverId);
    let account = readCurrentServerCredentialAccountScopeLifetime(serverId);
    if (!account) {
        const resolution = await resolveServerCredentialAccountScope(serverId);
        if (resolution.kind !== 'bound') return;
        account = captureServerCredentialAccountScopeLifetime(resolution);
    }
    if (!account.isCurrent()) return;
    await machineStorageStore.prepareLowDisk({
        machineId: target.machineId,
        serverId: account.scope.serverId,
        expectedAccountId: account.scope.accountId,
        volumeId,
    }, account);
}
