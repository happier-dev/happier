import * as React from 'react';
import { readSessionStateFieldFromMetadata } from '@happier-dev/agents/session/state/bindings/publishField';
import { hasProjectedActiveTurnV1 } from '@happier-dev/protocol/sessions/awareness/runtime';
import { readSessionBotV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { useSessionSelector } from '@/sync/store/hooks';

const BotSetupBody = React.lazy(() => import('./BotSetupInConversationBody'));

type Address = Readonly<{ sessionId: string; serverId: string | null }>;
/** Only its owner sets a Bot up. */
export const readOwnedBotMetadata = (session: Session | null) =>
    session && readSessionBotV1(session.metadata?.bot)?.kind === 'bot' && isSessionAccessOwner(session.access, session.accessLevel)
        ? readSessionOwnerMetadataView(session) : null;

/**
 * What a new Bot still needs, asked for one thing at a time at the end of its conversation (lab agents-at-work-1227,
 * story 5). What was put off stays as one line; the list of it is on the Bot's page (`BotForLaterSection`).
 */
export const BotSetupInConversation = React.memo(function BotSetupInConversation({ sessionId, serverId }: Address) {
    const metadata = useSessionSelector(sessionId, serverId, readOwnedBotMetadata);
    // Only a Bot that began from a template has something to set up.
    const fromTemplate = React.useMemo(() => metadata ? Boolean(readSessionStateFieldFromMetadata(metadata, 'intent.templateInstance')) : false, [metadata]);
    const presented = useLayoutPresentationActive(fromTemplate && Boolean(serverId));
    const working = useSessionSelector(sessionId, serverId, session => hasProjectedActiveTurnV1(session?.latestTurnStatus));
    // What was asked in this visit: its card stays while the Bot works again, and it folds to a line once it is done.
    const [asked, setAsked] = React.useState<readonly string[]>([]);
    const onAsked = React.useCallback((key: string) => setAsked(before => before.includes(key) ? before : [...before, key]), []);
    if (!presented || !serverId || !fromTemplate || (working && asked.length === 0)) return null;
    return (
        <React.Suspense fallback={null}>
            <BotSetupBody sessionId={sessionId} serverId={serverId} working={working} asked={asked} onAsked={onAsked} />
        </React.Suspense>
    );
});
