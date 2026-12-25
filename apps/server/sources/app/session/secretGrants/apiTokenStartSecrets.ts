import { randomBytes } from 'node:crypto';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { MachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { sealMachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';

import { readOwnedHomeCloudCredentialSecretValuesInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { areSavedSecretRevisionsCurrentInTx } from '@/app/account/savedSecrets/savedSecretCurrentness';
import { readMachineInstallationRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import type { Tx } from '@/storage/inTx';

import { accessSessionSecretGrantsInTx } from './sessionSecretGrants';

type StartSavedSecrets = NonNullable<ExternalActionExecutionAuthorizationBindingV1['startSavedSecrets']>;

/** The named secrets of the person's own plain Account at exactly these revisions, or `null` when one of them isn't there. */
export async function openStartSavedSecretsInTx(tx: Tx, accountId: string, named: StartSavedSecrets) {
    if (!await areSavedSecretRevisionsCurrentInTx(tx, named.map(secret => ({ ...secret, ownerAccountId: accountId })))) return null;
    const refs = named.map(({ resourceId }) => formatSharedSavedSecretRefV1(resourceId));
    const values = await readOwnedHomeCloudCredentialSecretValuesInTx(tx, { ownerAccountId: accountId, references: refs });
    const opened = named.flatMap((secret, index) => {
        const value = values.get(refs[index]!);
        return value === undefined ? [] : [{ credential: { kind: 'savedSecret' as const, ...secret }, value }];
    });
    return opened.length === named.length ? opened : null;
}

/**
 * No device of the person follows a start by their API key, so the Home seals the saved secrets that start names, once,
 * when the started Machine first asks. The names come from the start the Home signed, never from the Machine.
 */
export async function publishApiTokenStartSecretsInTx(tx: Tx, input: Readonly<{
    binding: ExternalActionExecutionAuthorizationBindingV1; token: string; sessionId: string;
}>): Promise<void> {
    const { binding: { accountId, machineId, installationId, serverIdentityId: homeId, startSavedSecrets }, sessionId } = input;
    if (!startSavedSecrets) return;
    const target = { sessionId, machineId, installationId };
    if (await tx.machineSecretGrant.count({ where: { kind: 'session', ...target, resourceId: { not: null } } }) > 0) return;
    const recipient = await readMachineInstallationRecipientInTx(tx, { machineId });
    const opened = recipient.status === 'available' ? await openStartSavedSecretsInTx(tx, accountId, startSavedSecrets) : null;
    if (recipient.status !== 'available' || !opened) return;
    const grants: MachineSessionSecretGrantV1[] = [];
    for (const { credential, value } of opened) {
        grants.push(await sealMachineSessionSecretGrantV1({ issuer: { homeId, accountId }, subject: { v: 1, kind: 'session', ...target, credential },
            content: { kind: 'savedSecret', value }, installationXWingPublicKey: recipient.installationXWingPublicKey, sessionCipher: null, randomBytes }));
    }
    await accessSessionSecretGrantsInTx(tx, { accountId, presentUserIssuer: false, apiTokenStartIssuer: true, restrictedSpawnPublicationProof: input.token },
        { operation: 'set', ...target, grants });
}
