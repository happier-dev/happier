import * as React from 'react';
import type { AccountApiTokenSummaryV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { readActionErrorCodeV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { createCurrentAccountApiTokenEncryptedContentProof, isCurrentAccountRemoteAssistantGrantProven, updateCurrentAccountApiToken } from '@/sync/api/account/apiTokens';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import type { ApiTokenSettingsController } from '../apiTokenSettingsController';

/** Save encrypted-content consent and apply the Home's acknowledged token to Manage. */
export function useEncryptedContentConsentWrite(controller: ApiTokenSettingsController, { tokenId, grant }: Pick<AccountApiTokenSummaryV1, 'tokenId' | 'grant'>, scope: ServerAccountScope | null) {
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
            if (!grant.oauth) return;
            const { encryptedContent: _consent, ...oauth } = grant.oauth;
            const choice = allow ? 'via_home' as const : null;
            let proof: string | null = null;
            try {
                if (await isCurrentAccountRemoteAssistantGrantProven({ tokenId, grant }, { lifetime })) {
                    proof = await createCurrentAccountApiTokenEncryptedContentProof(tokenId, {
                        ...grant, oauth: { ...oauth, ...(choice ? { encryptedContent: choice } : {}) },
                    }, { lifetime });
                } else if (allow) {
                    failure = { ok: false, errorCode: 'client_required', error: 'client_required' };
                    return;
                }
            } catch (error) {
                if (allow) throw error;
            }
            if (!lifetime.isCurrent()) return;
            const result = await updateCurrentAccountApiToken({
                tokenId, oauthEncryptedContent: choice,
                ...(proof === null ? {} : { grant, oauthEncryptedContentProof: proof }),
            });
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
    }, [controller, grant, scope, tokenId]);
    return { ...state, write };
}
