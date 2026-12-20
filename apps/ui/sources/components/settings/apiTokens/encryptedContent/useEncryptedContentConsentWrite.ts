import * as React from 'react';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { AccountApiTokenSummaryV1 } from '@happier-dev/protocol/auth/accountApiTokens';

import { createCurrentAccountApiTokenEncryptedContentProof, updateCurrentAccountApiToken } from '@/sync/api/account/apiTokens';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';

import type { ApiTokenSettingsController } from '../apiTokenSettingsController';

function isFailure(result: unknown): result is ActionExecuteFailure {
    return typeof result === 'object' && result !== null && 'ok' in result && (result as { ok: unknown }).ok === false;
}

/**
 * Manage's save-at-once for one connection's encrypted-content consent. On: the person's app writes the proof (the one
 * owner beside the token update) and sends it with the consent. Off: the consent and its proof are cleared together.
 * The row adopts the recorded token directly on success and only refreshes the whole list when the outcome is uncertain.
 */
export function useEncryptedContentConsentWrite(controller: ApiTokenSettingsController, tokenId: string) {
    const scope = useActiveServerAccountScope();
    const [state, setState] = React.useState<Readonly<{ pending: boolean; failed: boolean }>>({ pending: false, failed: false });
    const inFlight = React.useRef(false);
    const write = React.useCallback(async (allow: boolean) => {
        if (inFlight.current) return;
        inFlight.current = true;
        setState({ pending: true, failed: false });
        let failed = false;
        let updatedToken: AccountApiTokenSummaryV1 | null = null;
        try {
            const result = await updateCurrentAccountApiToken(allow
                ? { tokenId, oauthEncryptedContent: 'via_home', oauthEncryptedContentProof: await createCurrentAccountApiTokenEncryptedContentProof(tokenId) }
                : { tokenId, oauthEncryptedContent: null });
            failed = isFailure(result);
            if (!failed) updatedToken = result.apiToken;
        } catch {
            failed = true;
        } finally {
            inFlight.current = false;
        }
        // Adopt the recorded row directly on success; on a failed or lost response, read back what Home recorded.
        if (updatedToken && scope) {
            const adopted = await controller.adoptUpdatedTokens(scope, [updatedToken]);
            if (!adopted) await controller.refresh();
        } else {
            await controller.refresh();
        }
        setState({ pending: false, failed });
    }, [controller, scope, tokenId]);
    return { ...state, write };
}
