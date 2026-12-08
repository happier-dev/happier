import * as React from 'react';
import { useRouter } from 'expo-router';

import { AttachmentsMessageRow } from '@/components/sessions/attachments/messages/AttachmentsMessageRow';
import { getImageMimeTypeFromPath } from '@/scm/utils/filePresentation';
import type { ParsedSessionMediaMessageMeta } from '@/sync/domains/sessionMedia/sessionMediaMessageMeta';
import { buildSessionFileDeepLink } from '@/utils/url/sessionFileDeepLink';

import { SessionMediaInlineImages } from './SessionMediaInlineImages';
import { SessionMediaUnavailableItems } from './SessionMediaUnavailableItems';

/**
 * The media a user utterance carries: inline image thumbnails, unavailable-media notices and
 * non-image attachment chips. One owner for the committed transcript row and the pending queue row
 * that becomes it, so a queued message never paints fewer attachments than its committed twin.
 */
export const SessionMessageMedia = React.memo(function SessionMessageMedia(props: Readonly<{
    sessionId: string;
    media: ParsedSessionMediaMessageMeta;
    canOpenFiles: boolean;
    canPreviewMedia: boolean;
}>) {
    const router = useRouter();
    const { sessionId } = props;
    const legacyAttachments = props.media.legacyAttachments;
    const nonImageAttachments = React.useMemo(() => {
        if (!legacyAttachments) return [];
        return legacyAttachments.attachments.filter((attachment) => {
            if (attachment.mimeType && attachment.mimeType.startsWith('image/')) return false;
            return getImageMimeTypeFromPath(attachment.path) == null;
        });
    }, [legacyAttachments]);
    const handleOpenPath = React.useCallback((filePath: string) => {
        router.push(buildSessionFileDeepLink({ sessionId, filePath }) as never);
    }, [router, sessionId]);

    return (
        <>
            {props.media.inlineImages.length > 0 ? (
                <SessionMediaInlineImages
                    sessionId={sessionId}
                    media={props.media.inlineImages}
                    onOpenPath={handleOpenPath}
                    fileOpenEnabled={props.canOpenFiles}
                    mediaPreviewEnabled={props.canPreviewMedia}
                />
            ) : null}
            <SessionMediaUnavailableItems items={props.media.unavailableMedia} />
            {nonImageAttachments.length > 0 ? (
                <AttachmentsMessageRow
                    attachments={nonImageAttachments}
                    onOpenPath={props.canOpenFiles ? handleOpenPath : undefined}
                />
            ) : null}
        </>
    );
});
