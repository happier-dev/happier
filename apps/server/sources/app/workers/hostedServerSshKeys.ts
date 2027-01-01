import { randomBytes } from 'node:crypto';
import { createManagedBootstrapSshKeyPair } from '@happier-dev/cli-common/machines/managed';
import { BROKER_SSH_CUSTODY_UNVERIFIED } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { deriveEd25519SigningSeed } from '@/app/crypto/derivedEd25519SigningKey';
import { readDeploymentCredentialCustody } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { ManagedMachineError } from '@/app/machines/managed/managedRows';
import { createServerAuthPurposeKeyReader, readLegacyServerMasterSecret } from '@/modules/serverKeyring';

export function createHostedSshKeyPairFromSeed(seed: Uint8Array) {
    return createManagedBootstrapSshKeyPair({ randomBytes: size => size === seed.length ? seed : randomBytes(size) });
}

export { BROKER_SSH_CUSTODY_UNVERIFIED };

const SERVER_LOGIN_PURPOSE = 'happier.managed-server.ssh-login.v1';
const SERVER_HOST_PURPOSE = 'happier.managed-server.ssh-host.v1';

/**
 * The two SSH keys of a server this Home makes by itself: the one it logs in with and the one the server proves itself with.
 * They come from the Home's own secret and the computer's id, so a restart or a lost create answer finds the same keys and
 * nothing is stored. Restricted hosted enrollment removes the public login key after the daemon reports.
 * A new server gets the active pair. One made before the Home's key changed keeps the pair of that time, so the Home reaches
 * it as long as that key is still among its previous ones, or is its master secret.
 */
export function deriveHostedServerSshKeys(env: NodeJS.ProcessEnv, managedId: string) {
    if (readDeploymentCredentialCustody(env) === 'broker') throw new ManagedMachineError(BROKER_SSH_CUSTODY_UNVERIFIED);
    const master = readLegacyServerMasterSecret(env);
    const derive = (purpose: string) => {
        const domain = `${purpose}:${managedId}`;
        const ring = createServerAuthPurposeKeyReader(domain)(env);
        const seeds = [...(ring ? [ring.active, ...ring.previous] : []), ...(master ? [deriveEd25519SigningSeed(master, domain)] : [])];
        // The key pair owner asks for its 32-byte seed first and clears it; its other bytes are not secret.
        return seeds.map(createHostedSshKeyPairFromSeed);
    };
    const hosts = derive(SERVER_HOST_PURPOSE);
    const [active, ...previous] = derive(SERVER_LOGIN_PURPOSE).map((login, index) => ({ login, host: hosts[index]! }));
    if (!active) throw new ManagedMachineError('credential_unavailable');
    return { active, previous };
}
export type HostedServerSshKeys = ReturnType<typeof deriveHostedServerSshKeys>;
