import { HappyError } from '@/utils/errors/errors';

import { authGetTokenAtEndpoint, type AuthGetTokenAtEndpointParams } from './getToken';

export type UnansweredKeySignInEndpoint = Omit<AuthGetTokenAtEndpointParams, 'secret' | 'requireExistingAccount' | 'proofSuite' | 'signal'>;

/** Ask once with the generated key. This lookup is never allowed to create an Account. */
export async function signInWithUnansweredKey(endpoint: UnansweredKeySignInEndpoint, secret: Uint8Array): Promise<string | null> {
    try {
        const { token } = await authGetTokenAtEndpoint({
            ...endpoint, secret, proofSuite: 'ed25519', requireExistingAccount: true,
        });
        return token;
    } catch (error) {
        if (error instanceof HappyError && error.code === 'account-not-found') return null;
        throw error;
    }
}
