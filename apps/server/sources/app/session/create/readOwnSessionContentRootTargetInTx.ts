import { isPlainMachineDataKeyMarker } from '@happier-dev/protocol/machines/machineStoredContent';

import { readCurrentAccountPqBindingInTx } from '@/app/encryption/accountContentKeyAdmission';
import { isMachineContentRootUpgradeReady } from '@/app/machines/machineContentRootReadiness';
import { ownPersistentMachineContentReaderWhere } from '@/app/machines/machinePredecessorInstallations';
import type { Tx } from '@/storage/inTx';

/** An already admitted target can use its own root only while the exact installation is ready. */
export async function readOwnSessionContentRootTargetInTx(tx: Tx, input: Readonly<{
    accountId: string;
    machineId: string;
    installationId: string;
}>): Promise<'ready' | 'upgrade-pending' | 'unavailable'> {
    const machine = await tx.machine.findFirst({
        where: { id: input.machineId, accountId: input.accountId, ...ownPersistentMachineContentReaderWhere },
        select: { id: true, installationId: true, installationPublicKey: true, installationXWingPublicKey: true,
            signInId: true, contentRootUpgradeV1: true, dataEncryptionKey: true },
    });
    if (!machine || isPlainMachineDataKeyMarker(machine.dataEncryptionKey)) return 'unavailable';

    if (machine.installationId !== input.installationId) return 'upgrade-pending';

    const current = await readCurrentAccountPqBindingInTx(tx, input.accountId);
    if (!current) return 'unavailable';
    return isMachineContentRootUpgradeReady(machine, current.binding) ? 'ready' : 'upgrade-pending';
}
