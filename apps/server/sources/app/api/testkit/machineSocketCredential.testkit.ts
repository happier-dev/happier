import { installationXWingPublicKeyFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { buildMachineScopedSocketAuth } from '@happier-dev/protocol/machines/ownership/daemonOwnership';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import tweetnacl from 'tweetnacl';

import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';

/** Give a seeded Machine its own terminal sign-in, as enrollment does, and return that sign-in's token. */
export async function createMachineSocketToken(machineId: string): Promise<string> {
    const { accountId, updatedAt } = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
    const { id: signInId } = await db.accountSignIn.create({ data: { accountId, kind: 'terminal' } });
    // Keep the seeded content time: enrollment is not a content change of this fixture.
    await db.machine.update({ where: { id: machineId }, data: { signInId, updatedAt } });
    return auth.createToken(accountId, undefined, {
        signIn: { existing: signInId }, kind: 'terminal', authority: 'account_automation',
    });
}

/** Enroll a seeded Machine and return the handshake its daemon sends: its own token and installation proof. */
export async function enrollMachineForSocket(machineId: string): Promise<Record<string, unknown> & { token: string }> {
    const token = await createMachineSocketToken(machineId);
    const { accountId, updatedAt } = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
    const keys = tweetnacl.sign.keyPair();
    const installationId = `installation-${machineId}`;
    await db.machine.update({ where: { id: machineId }, data: {
        installationId, installationPublicKey: new Uint8Array(keys.publicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(keys.publicKey), updatedAt,
    } });
    return { ...buildMachineScopedSocketAuth({
        token, machineId, installationId, installationPublicKey: encodeBase64(keys.publicKey, 'base64url'),
        installationProof: signMachineInstallationProof({
            payload: { version: 1, installationId, machineId, accountId }, privateKey: keys.secretKey,
        }),
    }), token };
}
