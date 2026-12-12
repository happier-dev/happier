import * as React from 'react';
import { useRouter } from 'expo-router';
import { normalizeLiteralFileSystemPath } from '@happier-dev/protocol';

import { AttachmentsMessageRow, type MessageAttachmentSummary } from '@/components/sessions/attachments/messages/AttachmentsMessageRow';
import { Text } from '@/components/ui/text/Text';
import { decodeSessionFilePathParam } from '@/scm/utils/filePathParam';
import { readNonBlankPath } from '@/utils/path/pathUtils';
import { isSafeWorkspaceRelativePath } from '@/utils/path/isSafeWorkspaceRelativePath';
import { resolvePathRelativeToRoot } from '@/utils/path/resolvePathRelativeToRoot';
import { buildSessionFileDeepLink } from '@/utils/url/sessionFileDeepLink';

import type { ToolViewProps } from '../core/_registry';
import { coerceToolResultRecord } from '../../legacy/coerceToolResultRecord';
import { ToolSectionView } from '../../shell/presentation/ToolSectionView';
import { UnknownToolView } from '../system/UnknownToolView';

function readDelivery(result: unknown) {
    const record = coerceToolResultRecord(result);
    // SDK sessions nest the same native metadata carried at the top level by direct sessions.
    const delivery = record && 'tool_use_result' in record
        ? coerceToolResultRecord(record.tool_use_result)
        : record;
    if (!Array.isArray(delivery?.attachments)) return null;

    const attachments = new Map<string, MessageAttachmentSummary>();
    for (const entry of delivery.attachments) {
        const attachment = coerceToolResultRecord(entry);
        const path = readNonBlankPath(attachment?.path);
        if (!attachment || !path || !readNonBlankPath(attachment.file_uuid) || attachments.has(path)) continue;

        const name = normalizeLiteralFileSystemPath(path).split('/').at(-1);
        if (!name) continue;
        const sizeBytes = typeof attachment.size === 'number' && Number.isSafeInteger(attachment.size) && attachment.size >= 0
            ? attachment.size
            : undefined;
        const mimeType = typeof attachment.media_type === 'string' ? attachment.media_type : undefined;
        attachments.set(path, { name, path, sizeBytes, mimeType });
    }
    return attachments.size > 0
        ? { attachments: [...attachments.values()], caption: typeof delivery.caption === 'string' ? delivery.caption : null }
        : null;
}

export const SendUserFileView = React.memo<ToolViewProps>(function SendUserFileView(props) {
    const router = useRouter();
    if (props.detailLevel === 'title') return null;
    const delivery = props.tool.state === 'completed' ? readDelivery(props.tool.result) : null;
    if (!delivery) return <UnknownToolView {...props} />;

    const { sessionId } = props;
    const root = props.metadata?.path;
    const openPaths = new Map<string, string>();
    if (props.interaction?.canOpenFiles === true && sessionId && root) {
        for (const { path } of delivery.attachments) {
            const filePath = resolvePathRelativeToRoot({ path, root, preservePathSpelling: true });
            // The legacy file route trims and decodes its route parameter. Link only when it
            // will resolve the same spelling that was checked against the session root.
            if (filePath && filePath === filePath.trim() && decodeSessionFilePathParam(filePath) === filePath
                && isSafeWorkspaceRelativePath(filePath)) openPaths.set(path, filePath);
        }
    }

    return (
        <ToolSectionView>
            {delivery.caption ? <Text>{delivery.caption}</Text> : null}
            <AttachmentsMessageRow
                attachments={delivery.attachments}
                canOpenPath={(path) => openPaths.has(path)}
                onOpenPath={(path) => {
                    const filePath = openPaths.get(path);
                    if (sessionId && filePath) router.push(buildSessionFileDeepLink({ sessionId, filePath }) as never);
                }}
            />
        </ToolSectionView>
    );
});
