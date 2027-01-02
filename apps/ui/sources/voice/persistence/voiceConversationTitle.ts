import { hasSessionTitleInMetadata } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { storage } from '@/sync/domains/state/storage';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { publishDisplayTitleMetadataMutation } from '@/sync/state/displayTitlePublish';
import { formatSessionFirstMessageTitle } from '@/sync/state/selectors';

/** Publish first human content through the ordinary Session naming authority. */
export async function publishVoiceConversationFirstHumanTitle(
    sessionId: string,
    text: string,
    accountLifetime?: ServerAccountScopeLifetime,
): Promise<void> {
    if (accountLifetime?.isCurrent() === false) return;
    const session = selectHomeQualifiedSession(
        storage.getState(), sessionId, accountLifetime?.scope.serverId, getActiveServerAccountScope()?.serverId,
    );
    const metadata = session ? readSessionOwnerMetadataView(session) : null;
    if (!session || !metadata || hasSessionTitleInMetadata(metadata)) return;
    const title = formatSessionFirstMessageTitle(text, true);
    if (!title) return;
    const { sync } = await import('@/sync/sync');
    await publishDisplayTitleMetadataMutation({
        sessionId, title, preserveExistingValue: true,
        updateSessionMetadataWithRetry: (id, updater) => sync.patchSessionMetadataWithRetry(id, updater, {
            serverId: session.serverId,
            ...(accountLifetime ? { accountLifetime } : {}),
        }),
    });
}
