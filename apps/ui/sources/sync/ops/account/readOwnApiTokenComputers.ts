import type { EmbedSessionRecipientBindingV2 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV2';
import { readOwnMachineRecipientV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 } from '@happier-dev/protocol/machines/machineReadBatchV1';

import { readMachineCensus, readMachineRows } from '@/sync/api/machines/machineRowsApi';

/** The person's own computers whose keys their Account confirmed. A limited API token can call only these. */
export async function readOwnApiTokenComputers(input: Readonly<{
    request: Parameters<typeof readMachineCensus>[0]['request'];
    homeId: string;
    accountId: string;
    contentRoot: Uint8Array;
    signal?: AbortSignal;
}>): Promise<EmbedSessionRecipientBindingV2['computers']> {
    const { request, signal, homeId, accountId, contentRoot } = input;
    const { rows } = await readMachineCensus({ request, headers: {}, fresh: true, signal });
    const machineIds = (rows ?? []).filter(machine => !machine.revokedAt && !machine.replacedByMachineId).map(machine => machine.id);
    if (!machineIds.length) return [];
    // The list doesn't carry the keys. A read of chosen computers does.
    const machines = await readMachineRows({ request, machineIds, projection: MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1, fresh: true, signal });
    return [...machines.values()].flatMap(machine => machine && readOwnMachineRecipientV1({ homeId, accountId, contentRoot, machine }) || []);
}
