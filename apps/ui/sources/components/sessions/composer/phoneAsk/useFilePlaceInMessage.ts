import * as React from 'react';

import { ComposerAttachmentDraftV1Schema } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getSessionComposerDraftSnapshot, subscribeSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';

/** Whether the Session's unsent message holds a place somebody pointed at in this file. */
export function useFilePlaceInMessage(input: Readonly<{ sessionId: string; serverId: string | null; path: string | null }>): boolean {
    const { path, sessionId } = input;
    const binding = useServerCredentialAccountScopeBinding(input.serverId).binding;
    const scope = path !== null && binding?.isCurrent() ? binding.scope : null;
    const address = React.useMemo(() => ({ kind: 'session' as const, sessionId }), [sessionId]);
    const subscribe = React.useCallback(
        (listener: () => void) => (scope ? subscribeSessionDraft(scope, address, listener) : () => undefined),
        [address, scope],
    );
    const read = React.useCallback(() => scope !== null && (getSessionComposerDraftSnapshot(scope, address)?.composer.attachments.value ?? []).some(value => {
        const openFile = ComposerAttachmentDraftV1Schema.safeParse(value).data?.presentation.openFile;
        return openFile?.path === path && openFile.filePosition !== undefined;
    }),
    [address, path, scope]);
    return React.useSyncExternalStore(subscribe, read, read);
}
