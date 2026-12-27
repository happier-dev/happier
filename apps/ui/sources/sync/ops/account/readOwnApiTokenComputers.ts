import type { EmbedSessionRecipientBindingV2 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV2';
import { readOwnMachineRecipientV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 } from '@happier-dev/protocol/machines/machineReadBatchV1';

import { readMachineCensus, readMachineRows } from '@/sync/api/machines/machineRowsApi';

type OwnMachineRecipient = NonNullable<ReturnType<typeof readOwnMachineRecipientV1>>;

/**
 * Opens one selected Machine row, then accepts its recipient only when the
 * Account content root self-binding names these exact installation keys.
 */
export async function readOwnMachineRecipientForAccountV1(input: Readonly<{
    request: Parameters<typeof readMachineCensus>[0]['request'];
    homeId: string;
    accountId: string;
    contentRoot: Uint8Array;
    machineId: string;
    signal?: AbortSignal;
}>): Promise<OwnMachineRecipient | null> {
    const machines = await readMachineRows({ request: input.request, machineIds: [input.machineId],
        projection: MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1, fresh: true, signal: input.signal });
    const machine = machines.get(input.machineId);
    return machine ? readOwnMachineRecipientV1({ homeId: input.homeId, accountId: input.accountId,
        contentRoot: input.contentRoot, machine }) : null;
}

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
    return [...machines.values()].flatMap(machine => {
        const recipient = machine && readOwnMachineRecipientV1({ homeId, accountId, contentRoot, machine });
        return recipient ? [{ machineId: recipient.machineId, installationId: recipient.installationId,
            installationXWingPublicKey: recipient.installationXWingPublicKey }] : [];
    });
}
