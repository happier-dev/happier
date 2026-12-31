import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { computeMachineRepairSetupReceiptDigestV1 } from '@happier-dev/protocol/machines/managed/repairCredentialV1';

import { beginManagedRepairSetup, finishManagedRepairSetup } from './managedRepairCustody';

export async function prepareSignedManagedRepairSetupFixture(input: Parameters<typeof beginManagedRepairSetup>[0],
    installation: { accountId: string; installationId: string; privateKey: Uint8Array }) {
    const begun = await beginManagedRepairSetup(input);
    if (!begun.ok) throw new Error(begun.error);
    const body = { ...begun.setup, hostKey: begun.setup.publicKey };
    const proof = signMachineInstallationProof({
        privateKey: installation.privateKey,
        payload: { version: 1, installationId: installation.installationId, machineId: input.machineId,
            accountId: installation.accountId,
            machineRepairSetup: { requestBodyDigest: computeMachineRepairSetupReceiptDigestV1(body) } },
    });
    return () => finishManagedRepairSetup({ ...input, receipt: { body, proof } });
}
