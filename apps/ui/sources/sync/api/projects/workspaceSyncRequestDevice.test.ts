import { expect, it } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { MACHINE_ENDPOINT_PROOF_REQUIRED } from '@happier-dev/protocol/connectivity/iroh/endpointDescriptorV1';
import { machineInstallationEndpointSigningInputV1 } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { signMachineInstallationMessage, signMachineInstallationStatement } from '@happier-dev/protocol/machines/identity/installationSignature';
import { createMachineReadBatchResponseFixture, createOwnMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { Encryption } from '@/sync/encryption/encryption';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { readWorkspaceSyncTargetEndpointOnDevice } from './workspaceSyncRequestDevice';

/** The Home's answers are the boundary: one encrypted computer of this Account that signed its own Iroh address. */
async function accountWithSignedComputer(signerFill: number) {
    const secret = new Uint8Array(32).fill(5);
    const contentRoot = deriveAccountContentRootV2(secret);
    const homeId = 'home', accountId = 'account', machineId = 'machine', endpointId = 'a'.repeat(64);
    const encryption = await Encryption.create(secret);
    const machineKey = new Uint8Array(32).fill(6);
    const codec = await encryption.openEncryption(machineKey);
    const [daemonState] = await codec.encrypt([{ status: 'running', peerMediation: { iroh: { endpoint: { endpointId },
        endpointProof: { installationSignature: signMachineInstallationStatement(
            machineInstallationEndpointSigningInputV1({ accountId, machineId, endpointId }),
            installationKeyPairFixture(new Uint8Array(32).fill(signerFill)).secretKey, signMachineInstallationMessage) } } } }]);
    const row = { ...await createOwnMachineRowFixture({ homeId, accountId, contentRoot, machineId, fill: 7 }),
        access: { custodian: { accountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' },
        dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(machineKey, { suite: 'legacy', purpose: 'machine' })),
        daemonState: encodeBase64(daemonState!) };
    const account = { accountId, serverIdentityId: homeId, assertCurrent: () => {},
        credentials: { token: 'token', rotatedContent: { contentRoot: encodeBase64(contentRoot), recoveryLocator: encodeBase64(new Uint8Array(32).fill(8)) } },
        resolveAccountEncryption: async () => ({ accountMode: 'e2ee', encryption }),
        request: async (path: string, init?: RequestInit) => path.endsWith('/read-batch')
            ? createMachineReadBatchResponseFixture(init?.body, id => id === machineId ? row : null) : Response.json({ machine: row }),
    } as unknown as LazyActionAccountContext; // Only the facts and Home reads this owner uses.
    return { account, machineId, endpointId };
}

it('lends the address a computer signed with the key it registered', async () => {
    const { account, machineId, endpointId } = await accountWithSignedComputer(7);
    await expect(readWorkspaceSyncTargetEndpointOnDevice(account, machineId)).resolves.toBe(endpointId);
});

it('refuses an address another key signed', async () => {
    const { account, machineId } = await accountWithSignedComputer(9);
    await expect(readWorkspaceSyncTargetEndpointOnDevice(account, machineId)).rejects.toMatchObject({ errorCode: MACHINE_ENDPOINT_PROOF_REQUIRED });
});
