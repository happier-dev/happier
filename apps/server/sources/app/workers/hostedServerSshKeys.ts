import { randomBytes } from 'node:crypto';
import { createManagedBootstrapSshKeyPair } from '@happier-dev/cli-common/machines/managed';
import { deriveEd25519SigningSeed } from '@/app/crypto/derivedEd25519SigningKey';
import { ManagedMachineError } from '@/app/machines/managed/managedRows';
import { createServerAuthPurposeKeyReader, readLegacyServerMasterSecret } from '@/modules/serverKeyring';

const SERVER_LOGIN_PURPOSE = 'happier.managed-server.ssh-login.v1';
const SERVER_HOST_PURPOSE = 'happier.managed-server.ssh-host.v1';

/**
 * The two SSH keys of a server this Home makes by itself: the one it logs in with and the one the server proves itself with.
 * They come from the Home's own secret and the computer's id, so a restart or a lost create answer finds the same keys and
 * nothing is stored. The login key stays valid on the server for its whole life, like on a server a person's device makes.
 * Replacing the Home's secret only affects a server that is being set up at that moment.
 */
export function deriveHostedServerSshKeys(env: NodeJS.ProcessEnv, managedId: string) {
    const derive = (purpose: string) => {
        const domain = `${purpose}:${managedId}`;
        const master = readLegacyServerMasterSecret(env);
        const seed = createServerAuthPurposeKeyReader(domain)(env)?.active ?? (master && deriveEd25519SigningSeed(master, domain));
        if (!seed) throw new ManagedMachineError('credential_unavailable');
        // The key pair owner asks for its 32-byte seed first and clears it; its other bytes are not secret.
        return createManagedBootstrapSshKeyPair({ randomBytes: size => size === seed.length ? seed : randomBytes(size) });
    };
    return { login: derive(SERVER_LOGIN_PURPOSE), host: derive(SERVER_HOST_PURPOSE) };
}
export type HostedServerSshKeys = ReturnType<typeof deriveHostedServerSshKeys>;
