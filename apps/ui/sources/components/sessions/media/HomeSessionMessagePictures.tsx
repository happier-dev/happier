import * as React from 'react';
import { HomePictureUploadIdsV1Schema } from '@happier-dev/protocol/sessions/messages/homePictureUploadIdsV1';
import { SESSION_MEDIA_IMAGE_MIME_TYPES_V1 } from '@happier-dev/protocol/sessions/messages/sessionMediaV1';

import { SessionMediaInlineImages, type SessionMediaInlinePicturePreview, type SessionMediaInlinePreviewSource } from '@/components/sessions/media/SessionMediaInlineImages';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { serverAccountScopedResourceKey } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { t } from '@/text';

const NO_OPEN_PATH = () => {};

export function readHomeSessionPictureUploadIds(refs: unknown): readonly string[] | null {
    if (refs == null) return null;
    const parsed = HomePictureUploadIdsV1Schema.safeParse(refs);
    return parsed.success ? parsed.data : null;
}

async function readPicture(response: Response) {
    const contentType = response.headers.get('content-type');
    const mimeType = SESSION_MEDIA_IMAGE_MIME_TYPES_V1.find(type => type === contentType);
    if (!response.ok || !mimeType) throw new Error(t('files.fileReadFailed'));
    return { bytes: new Uint8Array(await response.arrayBuffer()), mimeType };
}

export const HomeSessionMessagePictures = React.memo(function HomeSessionMessagePictures(props: Readonly<{
    serverId: string;
    sessionId: string;
    messageId: string;
    uploadIds: readonly string[];
    pending?: true;
}>) {
    const { serverId, sessionId, messageId, uploadIds, pending } = props;
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const media = React.useMemo((): readonly SessionMediaInlinePicturePreview[] => uploadIds.map(id => ({
        id,
        path: id,
        name: t('files.file'),
        mimeType: 'image/*',
        role: 'input',
        category: 'attachment',
    })), [uploadIds]);
    const previewSource = React.useMemo((): SessionMediaInlinePreviewSource | null => {
        if (!binding) return null;
        return item => ({
            enabled: true,
            cacheKey: item.id,
            mimeType: item.mimeType,
            source: {
                kind: 'resource',
                id: serverAccountScopedResourceKey(binding.scope, pending ? 'home-session-pending-picture' : 'home-session-picture', sessionId, messageId, item.id),
                name: item.name,
                lifetime: binding,
                readBytes: async signal => {
                    const [session, message, picture] = [sessionId, messageId, item.id].map(encodeURIComponent);
                    const path = pending
                        ? `/v2/sessions/${session}/pending/${message}/pictures/${picture}`
                        : `/v1/sessions/${session}/messages/${message}/pictures/${picture}`;
                    if (isEmbedWindowContext()) {
                        const transcript = getSyncSingleton().getEmbedSessionRequestContext();
                        if (!transcript || transcript.serverId !== binding.scope.serverId
                            || transcript.sessionId !== sessionId || !binding.isCurrent()) {
                            throw new Error(t('files.fileReadFailed'));
                        }
                        return await transcript.request(path, { signal }, undefined, readPicture);
                    }
                    return await runWithServerRequestAuthorityForServerAccountScope({
                        scope: binding.scope,
                        signal,
                        activeRequest: async () => { throw new Error(t('files.fileReadFailed')); },
                    }, async ({ request }) => readPicture(await request(path, { signal })));
                },
            },
        });
    }, [binding, sessionId, messageId, pending]);
    return previewSource ? (
        <SessionMediaInlineImages
            media={media}
            previewSource={previewSource}
            onOpenPath={NO_OPEN_PATH}
            fileOpenEnabled={false}
            mediaPreviewEnabled
            testIdPrefix="message-attachments"
        />
    ) : null;
});
