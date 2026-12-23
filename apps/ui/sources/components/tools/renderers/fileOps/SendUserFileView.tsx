import * as React from 'react';
import type { View } from 'react-native';
import { SendUserFileAttachmentV2Schema, SendUserFileDeliveryV2Schema } from '@happier-dev/protocol/tools/v2/schemas';
import { isWindowsAbsoluteWorkspacePathV1 } from '@happier-dev/protocol/workspaces/workspacePathSpellingV1';

import { AttachmentsMessageRow, type MessageAttachmentSummary } from '@/components/sessions/attachments/messages/AttachmentsMessageRow';
import { useTranscriptFileLinks } from '@/components/sessions/transcript/useTranscriptFileLinks';
import { ImageWell } from '@/components/ui/media/ImageWell';
import { buildWorkspacePreviewIdentity } from '@/components/ui/media/buildWorkspacePreviewIdentity';
import { createImagePreviewAcquisition } from '@/components/ui/media/imagePreviewCache';
import { isMediaStageKind, type MediaStageItem } from '@/components/ui/media/stage/mediaStageItems';
import { useMediaStage } from '@/components/ui/media/stage/useMediaStage';
import { useSessionWorkspaceTarget } from '@/hooks/session/useSessionWorkspaceTarget';
import { resolveFileViewerKind } from '@/scm/utils/filePresentation';
import { resolveMachineAbsolutePath } from '@/sync/domains/fileSystem/resolveMachineAbsolutePath';
import { isSafeWorkspaceRelativePath } from '@/utils/path/isSafeWorkspaceRelativePath';
import { resolvePathRelativeToRoot } from '@/utils/path/resolvePathRelativeToRoot';

import { coerceToolResultRecord } from '../../legacy/coerceToolResultRecord';
import { ToolSectionView } from '../../shell/presentation/ToolSectionView';
import { ToolFindText } from '../core/ToolFindText';
import type { ToolViewProps } from '../core/_registry';
import { toolTextBlock, type ToolDisplayTextProjector } from '../core/toolDisplayTextTypes';
import { UnknownToolView, projectUnknownDisplayText } from '../system/UnknownToolView';

const captionBlockId = 'tool-send-user-file-caption';

function readDelivery(tool: ToolViewProps['tool']) {
    if (tool.state !== 'completed') return null;
    const result = coerceToolResultRecord(tool.result);
    // Native and SDK projections can wrap the metadata. Some saved results contain it directly.
    const parsed = SendUserFileDeliveryV2Schema.safeParse(result && 'tool_use_result' in result ? result.tool_use_result : result);
    if (!parsed.success) return null;
    const delivery = parsed.data;

    const attachments = new Map<string, MessageAttachmentSummary>();
    for (const entry of delivery.attachments) {
        const attachment = SendUserFileAttachmentV2Schema.safeParse(entry);
        if (!attachment.success) continue;
        const { path, size, media_type: mimeType } = attachment.data;
        if (attachments.has(path)) continue;
        const name = path.split(isWindowsAbsoluteWorkspacePathV1(path) ? /[\\/]/u : '/').at(-1);
        if (name) attachments.set(path, { name, path, sizeBytes: size, mimeType });
    }
    if (attachments.size === 0) return null;

    const display = delivery.display ?? coerceToolResultRecord(tool.input)?.display;
    return {
        attachments: [...attachments.values()],
        caption: typeof delivery.caption === 'string' ? delivery.caption : null,
        previewMedia: display !== 'attach',
    };
}

export const projectSendUserFileDisplayText: ToolDisplayTextProjector = (tool, metadata, context) => {
    const delivery = readDelivery(tool);
    return delivery ? toolTextBlock(captionBlockId, delivery.caption) : projectUnknownDisplayText(tool, metadata, context);
};

function DeliveredImage({ item, kind, open }: Readonly<{
    item: MediaStageItem;
    kind: 'image' | 'svg';
    open: (originRef: React.RefObject<View | null>) => void;
}>) {
    const originRef = React.useRef<View | null>(null);
    return <ImageWell kind={kind} title={item.title} source={item.source} alphaCapable={item.alphaCapable === true}
        layout="inline" originRef={originRef} onOpenStage={() => open(originRef)} testID="send-user-file-image" />;
}

function DeliveredFiles({ delivery, sessionId, serverId, interaction, messageId }: Pick<ToolViewProps, 'sessionId' | 'serverId' | 'interaction' | 'messageId'> & Readonly<{
    delivery: NonNullable<ReturnType<typeof readDelivery>>;
}>) {
    const canPreview = delivery.previewMedia && interaction?.canPreviewMedia === true;
    const canOpenFiles = interaction?.canOpenFiles === true;
    const scope = useSessionWorkspaceTarget(canOpenFiles || canPreview ? sessionId : undefined, serverId);
    const fileLinks = useTranscriptFileLinks({
        sessionId: sessionId ?? '', serverId: scope?.serverId ?? serverId,
        workspacePath: scope?.rootPath, canOpenFiles, routeMessageId: messageId,
    });
    const acquisitionKey = React.useMemo(() => canPreview && scope ? createImagePreviewAcquisition() : undefined,
        [canPreview, delivery, scope]);
    const stage = useMediaStage();
    const openPaths = new Map<string, string>();
    const galleryItems: MediaStageItem[] = [];
    const galleryIndices = new Map<string, number>();
    if (scope && sessionId) {
        const windows = isWindowsAbsoluteWorkspacePathV1(scope.rootPath)
            || (scope.agentRootPath != null && isWindowsAbsoluteWorkspacePathV1(scope.agentRootPath));
        for (const attachment of delivery.attachments) {
            // In a POSIX workspace a backslash is a literal character. The workspace opener
            // treats it as a separator, so this path cannot identify the original file.
            if (!windows && attachment.path.includes('\\')) continue;
            if (!attachment.path.startsWith('/') && !isWindowsAbsoluteWorkspacePathV1(attachment.path)) continue;
            const machinePath = resolveMachineAbsolutePath({
                rootPath: scope.rootPath, agentRootPath: scope.agentRootPath,
                requestPath: attachment.path, pathKind: 'workspace_entry',
            });
            const filePath = resolvePathRelativeToRoot({ path: machinePath, root: scope.rootPath, preservePathSpelling: true });
            if (!filePath || !isSafeWorkspaceRelativePath(filePath)) continue;
            if (fileLinks.canOpen) openPaths.set(attachment.path, filePath);
            if (!canPreview) continue;

            const viewer = resolveFileViewerKind({ path: filePath, mimeType: attachment.mimeType });
            if (!isMediaStageKind(viewer.kind)) continue;
            galleryIndices.set(attachment.path, galleryItems.length);
            galleryItems.push({
                kind: viewer.kind,
                title: attachment.name,
                sizeBytes: attachment.sizeBytes,
                alphaCapable: viewer.alphaCapable,
                source: {
                    enabled: true,
                    source: { kind: 'workspace', scope, filePath },
                    mimeType: viewer.mimeType,
                    acquisitionKey,
                    ...buildWorkspacePreviewIdentity(scope, filePath),
                },
                openFile: fileLinks.canOpen ? () => openWorkspaceFile(filePath) : undefined,
            });
        }
    }

    function openGallery(index: number, originRef?: React.RefObject<View | null>) {
        const items = originRef ? galleryItems.map((item, itemIndex) => itemIndex === index ? { ...item, originRef } : item) : galleryItems;
        stage.open(items, index);
    }

    function openWorkspaceFile(path: string) {
        fileLinks.openPath(path, { intent: 'preview' });
    }

    return (
        <ToolSectionView>
            {[...galleryIndices].map(([path, index]) => {
                const item = galleryItems[index]!;
                return (item.kind === 'image' || item.kind === 'svg') ? (
                    <DeliveredImage key={path} item={item} kind={item.kind} open={(originRef) => openGallery(index, originRef)} />
                ) : null;
            })}
            <AttachmentsMessageRow
                attachments={delivery.attachments}
                canOpenPath={(path) => openPaths.has(path) || galleryIndices.has(path)}
                onOpenPath={(path) => {
                    const index = galleryIndices.get(path);
                    if (index !== undefined) openGallery(index);
                    else {
                        const filePath = openPaths.get(path);
                        if (filePath) openWorkspaceFile(filePath);
                    }
                }}
            />
            {delivery.caption ? <ToolFindText text={delivery.caption} blockId={captionBlockId} messageId={messageId} /> : null}
        </ToolSectionView>
    );
}

export const SendUserFileView = React.memo<ToolViewProps>(function SendUserFileView(props) {
    const delivery = React.useMemo(() => readDelivery(props.tool), [props.tool]);
    if (props.detailLevel === 'title') return null;
    if (!delivery) return <UnknownToolView {...props} />;
    return <DeliveredFiles delivery={delivery} sessionId={props.sessionId} serverId={props.serverId}
        interaction={props.interaction} messageId={props.messageId} />;
});
