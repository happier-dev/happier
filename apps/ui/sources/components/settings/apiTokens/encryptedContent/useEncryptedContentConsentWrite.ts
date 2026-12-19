import * as React from 'react';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { createCurrentAccountApiTokenEncryptedContentProof, updateCurrentAccountApiToken } from '@/sync/api/account/apiTokens';

import type { ApiTokenSettingsController } from '../apiTokenSettingsController';

function isFailure(result: unknown): result is ActionExecuteFailure {
    return typeof result === 'object' && result !== null && 'ok' in result && (result as { ok: unknown }).ok === false;
}

/**
 * Manage's save-at-once for one connection's encrypted-content consent. On: the person's app writes the proof (the one
 * owner beside the token update) and sends it with the consent. Off: the consent and its proof are cleared together.
 * The row then shows what the Home recorded, read back by the collection's next list.
 */
export function useEncryptedContentConsentWrite(controller: ApiTokenSettingsController, tokenId: string) {
    const [state, setState] = React.useState<Readonly<{ pending: boolean; failed: boolean }>>({ pending: false, failed: false });
    const inFlight = React.useRef(false);
    const write = React.useCallback(async (allow: boolean) => {
        if (inFlight.current) return;
        inFlight.current = true;
        setState({ pending: true, failed: false });
        let failed = false;
        try {
            const result = await updateCurrentAccountApiToken(allow
                ? { tokenId, oauthEncryptedContent: 'via_home', oauthEncryptedContentProof: await createCurrentAccountApiTokenEncryptedContentProof(tokenId) }
                : { tokenId, oauthEncryptedContent: null });
            failed = isFailure(result);
        } catch {
            failed = true;
        } finally {
            inFlight.current = false;
        }
        // Read back what was recorded, whatever the answer was: a lost response may still have been saved.
        await controller.refresh();
        setState({ pending: false, failed });
    }, [controller, tokenId]);
    return { ...state, write };
}
