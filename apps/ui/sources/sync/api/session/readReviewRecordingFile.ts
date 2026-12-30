import { readSessionFilesMachineId, resolveSessionWorkspaceRootForMachine } from '@happier-dev/protocol/sessions/metadata/sessionWorkspaceLocationV1';
import { readWorkspacePathSpellingV1 } from '@happier-dev/protocol/workspaces/workspacePathSpellingV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readStoredSessionMediaMessageMeta, type SessionMediaInlineVideoAvailableSummary } from '@/sync/domains/session/media/sessionMediaMessageMeta';
import { t } from '@/text';

import { readSourceRow, withSourceTranscript } from './sessionMessageInvocationApi';

export async function readReviewRecordingFile(input: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    sessionId: string;
    recordingId: string;
    mediaId: string;
    signal: AbortSignal;
}>) {
    return withSourceTranscript({
        scope: input.lifetime.scope, isCurrent: input.lifetime.isCurrent, sessionId: input.sessionId, signal: input.signal,
    }, async context => {
        const row = await readSourceRow(context, input.sessionId, input.recordingId);
        const media = readStoredSessionMediaMessageMeta(row?.raw?.meta)?.inlineMedia.find(
            (item): item is SessionMediaInlineVideoAvailableSummary => item.mediaKind === 'video' && item.id === input.mediaId,
        );
        const metadata = readSessionOwnerMetadataView(context.session);
        const machineId = readSessionFilesMachineId(metadata);
        if (!media || !machineId) throw new Error(t('files.fileReadFailed'));
        const { machinePath: rootPath } = resolveSessionWorkspaceRootForMachine({
            metadata, machineId, candidatePath: readWorkspacePathSpellingV1(metadata?.path) ?? '',
        });
        if (!rootPath) throw new Error(t('files.fileReadFailed'));
        return { scope: { serverId: context.authority.scope.serverId, machineId, rootPath },
            filePath: media.path, accountScope: context.authority.scope };
    });
}
