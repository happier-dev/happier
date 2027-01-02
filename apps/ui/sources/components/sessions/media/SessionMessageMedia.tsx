import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { AttachmentsInlineImages } from '@/components/sessions/attachments/messages/AttachmentsInlineImages';
import { AttachmentsMessageRow } from '@/components/sessions/attachments/messages/AttachmentsMessageRow';
import { resolveSessionMediaInlineRenderableImageMimeType } from '@/components/sessions/media/presentation';
import type { AttachmentsMessageMetaV1 } from '@/sync/domains/attachments/attachmentsMessageMeta';
import type { ParsedSessionMediaMessageMeta } from '@/sync/domains/session/media/sessionMediaMessageMeta';
import type { MessageInlinePictures } from '@/components/sessions/transcript/references/useMessageInlineReferences';

import { SessionMediaInlineImages } from './SessionMediaInlineImages';
import { HomeSessionMessagePictures } from './HomeSessionMessagePictures';

/** The attachments a message names as files, because they are not shown as pictures. */
export function listMessageFiles(attachments: AttachmentsMessageMetaV1 | null) {
    return attachments?.attachments.filter((attachment) => resolveSessionMediaInlineRenderableImageMimeType(attachment) == null) ?? [];
}

/**
 * The media a user utterance carries: its picture thumbnails (uploaded attachments and session
 * media) and its non-image attachment chips. One owner for the committed transcript row and the
 * queued row that becomes it, so a queued message never paints fewer attachments than its twin.
 *
 * `parts` lets a row that lays pictures out apart from its bubble (inline composition) place the
 * two halves separately while still painting both through this owner.
 */
export const SessionMessageMedia = React.memo(function SessionMessageMedia(props: Readonly<{
    sessionId: string;
    serverId?: string | null;
    attachments: AttachmentsMessageMetaV1 | null;
    sessionMedia: ParsedSessionMediaMessageMeta | null;
    committedHomePictures?: Omit<React.ComponentProps<typeof HomeSessionMessagePictures>, 'sessionId'> | null;
    onOpenPath: (path: string) => void;
    canOpenFiles: boolean;
    canPreviewMedia: boolean;
    parts?: 'all' | 'pictures' | 'files';
    /** "Image #N" numbering a message composed with inline references draws on its pictures (D5). */
    pictureNumbering?: MessageInlinePictures;
}>) {
    const parts = props.parts ?? 'all';
    const attachments = props.attachments;
    const nonImageAttachments = React.useMemo(() => listMessageFiles(attachments), [attachments]);
    const numbering = props.pictureNumbering;
    const showPictures = parts !== 'files';
    const showFiles = parts !== 'pictures';

    return (
        <>
            {showPictures && attachments ? (
                <AttachmentsInlineImages
                    sessionId={props.sessionId}
                    serverId={props.serverId}
                    attachments={attachments.attachments}
                    onOpenPath={props.onOpenPath}
                    fileOpenEnabled={props.canOpenFiles}
                    mediaPreviewEnabled={props.canPreviewMedia}
                    {...(numbering ? { numbers: numbering.numbers, ringedPath: numbering.ringedPath, onPreviewLoaded: numbering.onPreviewLoaded } : {})}
                />
            ) : null}
            {showPictures && props.sessionMedia ? (
                <SessionMediaInlineImages
                    sessionId={props.sessionId}
                    serverId={props.serverId}
                    media={props.sessionMedia.inlineMedia}
                    onOpenPath={props.onOpenPath}
                    fileOpenEnabled={props.canOpenFiles}
                    mediaPreviewEnabled={props.canPreviewMedia}
                    {...(numbering ? { numbers: numbering.numbers, ringedPath: numbering.ringedPath, onPreviewLoaded: numbering.onPreviewLoaded } : {})}
                />
            ) : null}
            {showPictures && props.committedHomePictures ? (
                <HomeSessionMessagePictures sessionId={props.sessionId} {...props.committedHomePictures} />
            ) : null}
            {showFiles && nonImageAttachments.length > 0 ? (
                <AttachmentsMessageRow
                    attachments={nonImageAttachments}
                    onOpenPath={props.canOpenFiles ? props.onOpenPath : undefined}
                />
            ) : null}
        </>
    );
});

type SessionMessageMediaProps = React.ComponentProps<typeof SessionMessageMedia>;

/** The numbered pictures of a message composed with inline references, above its bubble and right-aligned with it. */
export function SessionMessagePicturesRow(props: Omit<SessionMessageMediaProps, 'parts'> & Readonly<{ testID: string }>) {
    const { testID, ...media } = props;
    return (
        <View style={styles.pictures} testID={testID}>
            <SessionMessageMedia {...media} parts="pictures" />
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    pictures: {
        alignSelf: 'flex-end',
        flexDirection: 'row',
        justifyContent: 'flex-end',
        marginBottom: theme.space.s6,
    },
}));
