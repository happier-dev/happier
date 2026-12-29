import { randomUUID } from 'node:crypto';
import nacl from 'tweetnacl';
import { decodeBase64 } from 'privacy-kit';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { openMachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import type { MachineSessionFollowSourceGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { createSessionDataKeyCipher } from '../../../../../cli/src/api/encryption';
import { installationRecipientAnswerFixture, installationXWingSeedFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';

export async function createGuestFollowPair() {
    const [requester, custodian] = await Promise.all([
        db.account.create({ data: { encryptionMode: 'e2ee' } }),
        db.account.create({ data: { encryptionMode: 'plain' } }),
    ]);
    const createSession = (accountId: string) => db.session.create({ data: {
        accountId, tag: randomUUID(), encryptionMode: 'e2ee', metadata: 'opaque',
    } });
    const { id: sourceSessionId } = await createSession(requester.id);
    const { id: destinationSessionId } = await createSession(requester.id);
    const keys = nacl.sign.keyPair();
    const publicRecipient = installationRecipientAnswerFixture(keys, randomUUID());
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: custodian.id,
        installationId: publicRecipient.installationId, installationPublicKey: Uint8Array.from(keys.publicKey),
        installationXWingPublicKey: decodeBase64(publicRecipient.installationXWingPublicKey, 'base64url'),
        installationXWingKeySignature: decodeBase64(publicRecipient.installationXWingKeySignature!, 'base64url'),
        metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'fixture',
            homeDir: '/home/shared', happyHomeDir: '/home/shared/.happier' }),
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
    } });
    const target = { actorAccountId: custodian.id, machineId: machine.id,
        principal: { kind: 'account' as const, accountId: requester.id }, level: 'view' as const };
    if ((await inTx(tx => setEligibleMachineAccessGrantInTx(tx, target))).kind !== 'saved') throw new Error('Expected to share fixture Machine');
    const homeId = await getOrCreateServerIdentityId();
    await db.accessKey.create({ data: { accountId: requester.id, machineId: machine.id, sessionId: destinationSessionId, data: 'opaque' } });
    await db.session.update({ where: { id: destinationSessionId }, data: { runtimeMachineTarget: {
        homeId, accountId: requester.id, sessionId: destinationSessionId, machineId: machine.id, installationId: publicRecipient.installationId,
    } } });
    return { accountId: requester.id, requester, custodian, homeId, machine, keys, publicRecipient, grant: target,
        sourceSessionId, destinationSessionId };
}

export { createSessionDataKeyCipher };

export async function openGuestFollowFixtureGrant(input: {
    grant: MachineSessionFollowSourceGrantV1;
    homeId: string;
    accountId: string;
    machineId: string;
    installationId: string;
    sessionId: string;
    installationPublicKey: Uint8Array;
    destinationDataKey: Uint8Array;
}): Promise<Uint8Array | null> {
    const { homeId, accountId, installationPublicKey, destinationDataKey, ...grantTarget } = input;
    const content = await openMachineSessionSecretGrantV1({
        ...grantTarget, issuer: { homeId, accountId },
        installationXWingSeed: installationXWingSeedFixture(installationPublicKey),
        sessionCipher: createSessionDataKeyCipher(destinationDataKey),
    });
    return content?.kind === 'followSource' ? decodeBase64(content.sourceDataEncryptionKeyBase64) : null;
}
