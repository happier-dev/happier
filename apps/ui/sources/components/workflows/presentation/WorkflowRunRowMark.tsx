import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { areSessionBotFaceFactsEqual, readSessionBotFaceFacts, type SessionBotFaceFacts } from '@/components/sessions/bots/face/sessionBotFaceFacts';
import { WORKER_KIND_GLYPHS } from '@/components/sessions/work/workerKindGlyphs';
import { Icon } from '@/components/ui/icons/Icon';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { areServerAccountScopesEqual, serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureServerProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { selectSessionDisplayNameSource, useStorage } from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';

const EMPTY_SCOPE_KEYS: readonly string[] = Object.freeze([]);
const EMPTY_BOT_FACE_SCOPE: StorageSubscriptionScope = Object.freeze({
    sessions: EMPTY_SCOPE_KEYS,
    sessionListRowsByServerId: EMPTY_SCOPE_KEYS,
    sessionListIndexByServerId: EMPTY_SCOPE_KEYS,
    concurrentSessionListCacheByServerId: EMPTY_SCOPE_KEYS,
    profileScope: EMPTY_SCOPE_KEYS,
});

/** A Run leads with its originating Bot face when available, or with the shared Workflow glyph. */
export function WorkflowRunRowMark({ serverId, scope, originSessionId, dataActive, size }: Readonly<{
    serverId: string;
    scope: ServerAccountScope | null;
    originSessionId: string | null | undefined;
    dataActive: boolean;
    size: number;
}>) {
    const { theme } = useUnistyles();
    const scopeKey = scope ? serverAccountScopeKeySuffix(scope) : null;
    const faceKey = `${scopeKey ?? ''}\u0000${originSessionId ?? ''}`;
    const retainedFace = React.useRef<Readonly<{ key: string; face: SessionBotFaceFacts | null }> | null>(null);
    const watchedOriginSessionId = dataActive && scope !== null ? originSessionId : null;
    const profilesGeneration = useServerProfilesGeneration(Boolean(watchedOriginSessionId));
    const botFaceScope = React.useMemo<StorageSubscriptionScope>(() => {
        if (!watchedOriginSessionId) return EMPTY_BOT_FACE_SCOPE;
        const homeKeys = resolveSessionListHomeSubscriptionKeys(serverId, captureServerProfileScopeResolver());
        return {
            sessions: [watchedOriginSessionId],
            sessionListRowsByServerId: homeKeys,
            sessionListIndexByServerId: homeKeys,
            concurrentSessionListCacheByServerId: homeKeys,
            profileScope: true,
        };
    }, [profilesGeneration, serverId, watchedOriginSessionId]);
    // The existing origin relation identifies the Bot; a missing or ordinary Session keeps the workflow glyph.
    // Hidden rows keep their last face without observing Session updates, just as they keep their Run body.
    const botFace = useStorage(state => {
        if (!dataActive && retainedFace.current?.key === faceKey) return retainedFace.current.face;
        const source = originSessionId && scope && areServerAccountScopesEqual(state.profileScope, scope)
            ? selectSessionDisplayNameSource(state, originSessionId, serverId) : null;
        return source ? readSessionBotFaceFacts(source, serverId) : null;
    }, botFaceScope, areSessionBotFaceFactsEqual);
    retainedFace.current = { key: faceKey, face: botFace };
    return botFace
        ? <SessionBotFace facts={botFace} size={size} motion={false} visible={dataActive} />
        : <Icon name={WORKER_KIND_GLYPHS.workflow_run} size={size} color={theme.colors.text.secondary} />;
}
