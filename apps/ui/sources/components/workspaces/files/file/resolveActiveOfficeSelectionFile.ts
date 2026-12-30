import { OFFICE_ACTION_REFS } from '@happier-dev/plugins-document-previews/action-ids';
import { readAdmittedHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { hasProjectedActiveTurnV1 } from '@happier-dev/protocol/sessions/awareness/runtime';
import { normalizeRepositoryFilePath } from '@happier-dev/protocol/sessions/changes/reconcileWithScmSnapshot';
import type { UserTextMessage } from '@happier-dev/session-core/messages';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { SessionMessages } from '@/sync/store/domains/messages';

export type OfficeSelectionFile = Readonly<{
    workspaceId: string;
    machineId: string;
    rootPath: string;
    path: string;
}>;

export function readActiveOfficeSelectionMessage(
    session: Pick<Session, 'latestTurnStatus' | 'latestTurnId' | 'latestTurnAuthorityInput'>,
    transcript: Pick<SessionMessages, 'reducerState' | 'messagesById'> | undefined,
): UserTextMessage | null {
    const input = session.latestTurnAuthorityInput;
    if (!hasProjectedActiveTurnV1(session.latestTurnStatus) || !input || input.turnId !== session.latestTurnId) return null;
    const messageId = transcript?.reducerState.localIds.get(input.localId);
    const message = messageId ? transcript?.messagesById[messageId] : undefined;
    return message?.kind === 'user-text' ? message : null;
}

export function resolveActiveOfficeSelectionFile(message: UserTextMessage | null, file: OfficeSelectionFile | null): string | null {
    if (!message || !file) return null;
    const admitted = readAdmittedHappierStructuredInputV1FromMeta(message.meta);
    if (admitted.status !== 'admitted') return null;

    const path = normalizeRepositoryFilePath(file.path, file.rootPath);
    for (const attachment of admitted.structuredInput.composerAttachments ?? []) {
        const open = attachment.presentation.openFile;
        if (attachment.attachment.pluginId !== OFFICE_ACTION_REFS.inspect.pluginId
            || open?.kind !== 'workspace_file' || open.workspaceId !== file.workspaceId || open.machineId !== file.machineId
            || open.filePosition?.pluginId !== attachment.attachment.pluginId
            || normalizeRepositoryFilePath(open.path, file.rootPath) !== path) continue;
        const position = open.filePosition.position;
        if (position && typeof position === 'object' && !Array.isArray(position) && 'format' in position) {
            if (position.format === 'xlsx' && 'sheet' in position && typeof position.sheet === 'string') return position.sheet;
            if (position.format === 'docx' || position.format === 'pptx') return path.split('/').at(-1) ?? path;
        }
    }
    return null;
}
