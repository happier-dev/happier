import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HOME_PICTURE_UPLOAD_IDS_META_KEY } from '@happier-dev/protocol/sessions/messages/homePictureUploadIdsV1';

import { readPendingMessageMeta } from './pendingMessageUserText';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import { userMessageBubbleContentPadding } from '@/components/sessions/transcript/UserMessageBubble';
import { ComposerExpressionRow } from '@/components/sessions/transcript/composerAttachments/ComposerExpressionRow';
import { ComposerAttachmentCutouts } from '@/components/sessions/transcript/composerAttachments/ComposerAttachmentFallbackRow';
import { TranscriptComposerAttachmentDisplayContext, useMessageComposerAttachments, useMessageComposerExpressions } from '@/components/sessions/transcript/composerAttachments/messageComposerAttachments';
import { HomeSessionMessagePictures, readHomeSessionPictureUploadIds } from '@/components/sessions/media/HomeSessionMessagePictures';
import { SessionMessageMedia, SessionMessagePicturesRow } from '@/components/sessions/media/SessionMessageMedia';
import { resolveMessageMediaComposition } from '@/components/sessions/media/messageMediaComposition';
import { readTranscriptAttachmentsMeta, readTranscriptSessionMediaMeta } from '@/components/sessions/transcript/structured/happierMetaEnvelope';
import { useMessageStructuredReferences } from '@/components/sessions/transcript/references/messageStructuredReferences';
import { numberMessagePictures, type MessageInlinePictures } from '@/components/sessions/transcript/references/useMessageInlineReferences';
import { useTranscriptFileLinks } from '@/components/sessions/transcript/useTranscriptFileLinks';
import type { AttachmentsMessageMetaV1 } from '@/sync/domains/attachments/attachmentsMessageMeta';
import type { ParsedSessionMediaMessageMeta } from '@/sync/domains/session/media/sessionMediaMessageMeta';

type PendingMessageMediaLinks = Readonly<{
    sessionId: string;
    serverId?: string | null;
    workspacePath: string | null | undefined;
    canOpenFiles: boolean;
    canPreviewMedia: boolean;
}>;

/** Whether a queued utterance carries media, so its bubble hands its bottom padding to the media part. */
export function pendingMessageHasMedia(message: Pick<PendingMessage, 'rawRecord'>): boolean {
    const meta = readPendingMessageMeta(message);
    return readTranscriptAttachmentsMeta(meta) !== null || readTranscriptSessionMediaMeta(meta) !== null;
}

/**
 * A queued utterance's attachments, laid out by the committed row's own decision
 * (`resolveMessageMediaComposition`) so they do not move when the message commits: `pictures` is the
 * numbered row above the bubble, `files` sits inside it as a sibling of the message button, never
 * within it.
 */
export const PendingMessageMedia = React.memo(function PendingMessageMedia(props: PendingMessageMediaLinks & Readonly<{
    part: 'pictures' | 'files';
    message: Pick<PendingMessage, 'id' | 'localId' | 'source' | 'text' | 'displayText' | 'rawRecord'>;
}>) {
    const meta = readPendingMessageMeta(props.message);
    const attachments = React.useMemo(() => readTranscriptAttachmentsMeta(meta), [meta]);
    const sessionMedia = React.useMemo(() => readTranscriptSessionMediaMeta(meta), [meta]);
    const expressions = useMessageComposerExpressions(props.part === 'files' ? meta : undefined);
    const renderPosted = React.useContext(TranscriptComposerAttachmentDisplayContext);
    const { canOpenFiles, serverId, sessionId } = props;
    const renderCutout = React.useMemo(() => renderPosted && serverId ? (
        (instance: Parameters<typeof renderPosted>[0]) => renderPosted(instance, { sessionId, serverId, canOpenFiles })
    ) : undefined, [canOpenFiles, renderPosted, serverId, sessionId]);
    const composerAttachments = useMessageComposerAttachments(props.part === 'pictures' && renderCutout ? meta : undefined, undefined, renderCutout);
    const homePictureRefs = props.part === 'pictures' && props.canPreviewMedia && props.message.source === 'server_pending'
        ? meta?.[HOME_PICTURE_UPLOAD_IDS_META_KEY]
        : undefined;
    const homePictureUploadIds = React.useMemo(() => readHomeSessionPictureUploadIds(homePictureRefs), [homePictureRefs]);
    const homePictures = homePictureUploadIds && props.serverId && props.message.localId
        ? <HomeSessionMessagePictures pending sessionId={props.sessionId} serverId={props.serverId}
            messageId={props.message.localId} uploadIds={homePictureUploadIds} />
        : null;
    const hasFiles = attachments !== null || sessionMedia !== null;
    if (!hasFiles && !homePictures && expressions.length === 0 && composerAttachments.length === 0) return null;
    // The prompt as sent, where inline reference tokens still stand; they number the pictures.
    const text = String((props.message.displayText ?? props.message.text) ?? '');
    const fileMedia = hasFiles
        ? <PendingMessageMediaContent {...props} meta={meta} text={text} attachments={attachments} sessionMedia={sessionMedia} />
        : null;
    if (props.part === 'pictures') return <>
        <ComposerAttachmentCutouts messageId={props.message.id} attachments={composerAttachments} />
        {fileMedia}{homePictures}
    </>;
    // The bubble pads its parts. Keep file links and pack controls outside the message button.
    return (
        <View style={styles.files}>
            {fileMedia}
            <ComposerExpressionRow
                sessionId={props.sessionId}
                serverId={props.serverId}
                messageId={props.message.id}
                expressions={expressions}
            />
        </View>
    );
});

const ignorePreview = () => {};

/** Mounted only for a row that carries media, so text-only rows hold no reference or file-link hooks. */
function PendingMessageMediaContent(props: PendingMessageMediaLinks & Readonly<{
    part: 'pictures' | 'files';
    message: Pick<PendingMessage, 'id'>;
    meta: unknown;
    text: string;
    attachments: AttachmentsMessageMetaV1 | null;
    sessionMedia: ParsedSessionMediaMessageMeta | null;
}>) {
    const { openPath } = useTranscriptFileLinks({
        sessionId: props.sessionId,
        serverId: props.serverId,
        workspacePath: props.workspacePath,
        canOpenFiles: props.canOpenFiles,
    });
    const references = useMessageStructuredReferences({ meta: props.meta, text: props.text, ownSessionId: props.sessionId });
    const { inlineComposition, pictureKeys } = React.useMemo(() => resolveMessageMediaComposition({
        attachments: props.attachments, sessionMedia: props.sessionMedia, references,
    }), [props.attachments, props.sessionMedia, references]);
    // A queued prompt's chips aren't pressed, so its pictures carry numbers but no ring or chip previews.
    const pictureNumbering = React.useMemo<MessageInlinePictures>(
        () => ({ numbers: numberMessagePictures(references.imageNumbers, pictureKeys), ringedPath: null, onPreviewLoaded: ignorePreview }),
        [pictureKeys, references.imageNumbers],
    );
    const media = {
        sessionId: props.sessionId,
        attachments: props.attachments,
        sessionMedia: props.sessionMedia,
        onOpenPath: openPath,
        canOpenFiles: props.canOpenFiles,
        canPreviewMedia: props.canPreviewMedia,
    };
    if (props.part === 'pictures') {
        return inlineComposition
            ? <SessionMessagePicturesRow {...media} testID={`pendingMessages.pictures:${props.message.id}`} pictureNumbering={pictureNumbering} />
            : null;
    }
    return <SessionMessageMedia {...media} parts={inlineComposition ? 'files' : 'all'} />;
}

const styles = StyleSheet.create(theme => ({
    files: {
        paddingHorizontal: userMessageBubbleContentPadding(theme).paddingHorizontal,
        paddingBottom: userMessageBubbleContentPadding(theme).paddingVertical,
    },
}));
