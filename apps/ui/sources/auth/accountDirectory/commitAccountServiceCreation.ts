import { deriveAccountDirectoryCredentialRetention } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { normalizeAccountDirectoryEndpoint } from '@/sync/domains/accountDirectory/accountDirectoryEndpoint';
import {
    prepareAccountServiceEndpointSelection,
    resolveSelectedAccountServiceEndpoint,
} from '@/sync/domains/server/serverProfiles';

/**
 * Records the Directory credential of an Account just created on an account service from its mail
 * landing. Custody is keyed by the selected service's address and identity, so the credential is
 * stored under the selected service when it is this one (whatever address form the mail link
 * used); when another service is selected on this device (the link was opened elsewhere), the
 * service the person just signed in to becomes the selected one after its credential is saved.
 */
export async function commitAccountServiceCreation(input: Readonly<{
    endpointUrl: string;
    serverIdentityId: string;
} & ({ credentials: AuthCredentials } | { token: string })>): Promise<boolean> {
    const serverIdentityId = input.serverIdentityId.trim();
    const endpointUrl = normalizeAccountDirectoryEndpoint(input.endpointUrl);
    const token = ('credentials' in input ? input.credentials.token : input.token).trim();
    if (!serverIdentityId || !endpointUrl || !token) return false;
    const selected = resolveSelectedAccountServiceEndpoint();
    const selectedUrl = selected.serverIdentityId === serverIdentityId
        ? normalizeAccountDirectoryEndpoint(selected.url)
        : null;
    const selectEndpoint = selectedUrl ? null
        : prepareAccountServiceEndpointSelection({ url: endpointUrl, serverIdentityId, source: 'user' });
    const stored = await TokenStorage.accountDirectoryAuthCredentials.set(
        { endpoint: selectedUrl ?? endpointUrl, serverIdentityId },
        { token },
        'credentials' in input ? deriveAccountDirectoryCredentialRetention(input.credentials) : undefined,
    );
    if (!stored) return false;
    if (selectEndpoint) await selectEndpoint();
    return true;
}
