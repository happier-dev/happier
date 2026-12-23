import * as React from 'react';
import { readActionErrorCodeV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { createCurrentAccountApiTokenEncryptedContentProof, updateCurrentAccountApiToken } from '@/sync/api/account/apiTokens';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import type { ApiTokenSettingsController } from '../apiTokenSettingsController';

/** Save encrypted-content consent and apply the Home's acknowledged token to Manage. */
export function useEncryptedContentConsentWrite(controller: ApiTokenSettingsController, tokenId: string, scope: ServerAccountScope | null) {
    const [state, setState] = React.useState<Readonly<{ pending: boolean; failure: ActionExecuteFailure | null }>>({
        pending: false, failure: null,
    });
    const inFlight = React.useRef(false);
    const write = React.useCallback(async (allow: boolean) => {
        if (inFlight.current || !scope) return;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime || !areServerAccountScopesEqual(lifetime.scope, scope)) return;
        inFlight.current = true;
        setState({ pending: true, failure: null });
        let failure: ActionExecuteFailure | null = null;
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
                failure = result;
                if (result.errorCode === 'outcome_unknown') await controller.refreshAfterChange(scope);
            }
        } catch (error) {
            const errorCode = readActionErrorCodeV1(error) ?? 'unavailable';
            failure ??= { ok: false, errorCode, error: errorCode };
        } finally {
            inFlight.current = false;
            setState({ pending: false, failure: lifetime.isCurrent() ? failure : null });
        }
    }, [controller, scope, tokenId]);
    return { ...state, write };
}
