import * as React from 'react';

import { createCurrentAccountApiTokenEncryptedContentProof, updateCurrentAccountApiToken } from '@/sync/api/account/apiTokens';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import type { ApiTokenSettingsController } from '../apiTokenSettingsController';

/** Save encrypted-content consent and apply the Home's acknowledged token to Manage. */
export function useEncryptedContentConsentWrite(controller: ApiTokenSettingsController, tokenId: string, scope: ServerAccountScope | null) {
    const [state, setState] = React.useState<Readonly<{ pending: boolean; failed: boolean }>>({ pending: false, failed: false });
    const inFlight = React.useRef(false);
    const write = React.useCallback(async (allow: boolean) => {
        if (inFlight.current || !scope) return;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime || !areServerAccountScopesEqual(lifetime.scope, scope)) return;
        inFlight.current = true;
        setState({ pending: true, failed: false });
        let failed = false;
        try {
            const proof = allow ? await createCurrentAccountApiTokenEncryptedContentProof(tokenId, { lifetime }) : null;
            if (!lifetime.isCurrent()) return;
            const result = await updateCurrentAccountApiToken(proof === null
                ? { tokenId, oauthEncryptedContent: null }
                : { tokenId, oauthEncryptedContent: 'via_home', oauthEncryptedContentProof: proof });
            if (!lifetime.isCurrent()) return;
            if ('apiToken' in result) {
                await controller.adoptUpdatedTokens(scope, [result.apiToken]);
            } else {
                failed = true;
                if (result.errorCode === 'outcome_unknown') await controller.refreshAfterChange(scope);
            }
        } catch {
            failed = true;
        } finally {
            inFlight.current = false;
            setState({ pending: false, failed });
        }
    }, [controller, scope, tokenId]);
    return { ...state, write };
}
