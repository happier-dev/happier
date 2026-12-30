import type { ServerFetch } from '@/sync/http/client';
import * as React from 'react';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { fetchAccountEncryptionMode } from '@/sync/api/account/apiAccountEncryptionMode';
import { HappyError } from '@/utils/errors/errors';

export type CredentialScopedAccountMode = 'plain' | 'e2ee';

export function useCredentialScopedAccountModeResolver(params: Readonly<{
    credentials: AuthCredentials | null | undefined;
    credentialScope: string;
    request?: ServerFetch;
}>): () => Promise<CredentialScopedAccountMode> {
    const { credentials, credentialScope, request } = params;
    const credentialScopeRef = React.useRef(credentialScope);
    credentialScopeRef.current = credentialScope;
    return React.useCallback(async (): Promise<CredentialScopedAccountMode> => {
        if (!credentials) return 'e2ee';
        const requestCredentialScope = credentialScope;
        const read = () => fetchAccountEncryptionMode(credentials, { usage: 'identity', ...(request ? { request } : {}) }).then(
            result => credentialScopeRef.current === requestCredentialScope ? result.mode : 'e2ee');
        try {
            return await read();
        } catch (error) {
            if (!(error instanceof HappyError && error.code === 'account-encryption-mode-read-retired')) return 'e2ee';
        }
        // An invalidation retired that read, so it answered a superseded question: ask the owner once more.
        return await read().catch((): CredentialScopedAccountMode => 'e2ee');
    }, [credentialScope, credentials, request]);
}
