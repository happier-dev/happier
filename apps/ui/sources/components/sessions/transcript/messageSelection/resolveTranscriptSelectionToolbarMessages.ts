import type { Message } from "@happier-dev/session-core/messages";
import { readUnsupportedContentMeta } from "@happier-dev/session-core/messages";
import { resolveUnsupportedContentLabel } from '@/sync/domains/messages/resolveUnsupportedContentLabel';
import { resolveUnsupportedContentPresentation } from "@happier-dev/session-core/messages";
import type { Metadata } from '@happier-dev/session-core/state';
import { isCommittedMessageDiscarded } from '@/utils/sessions/discardedCommittedMessages';

import type { TranscriptSelectionToolbarMessage } from './TranscriptSelectionToolbar';
import { readWorkflowStepReportAt, readWorkflowStepReportWords } from '../workflowStep/workflowStepReport';
import { resolveSelectableMessageText } from './resolveSelectableMessageText';
import {
    shouldExcludeMessageFromTranscriptSelection,
    type TranscriptSelectionMessageVisibilityOptions,
} from './transcriptSelectionMessageVisibility';

export function resolveTranscriptSelectionToolbarMessages(
    messagesInOrder: ReadonlyArray<Message>,
    metadata: Metadata | null | undefined,
    visibilityOptions: TranscriptSelectionMessageVisibilityOptions | null | undefined,
    sessionRestart: 'unavailable' | undefined,
    ownerAccountId: string | undefined,
): ReadonlyArray<TranscriptSelectionToolbarMessage> {
    const selectableMessages: TranscriptSelectionToolbarMessage[] = [];
    for (const [index, message] of messagesInOrder.entries()) {
        if (message.kind !== 'user-text' && message.kind !== 'agent-text') continue;
        if (shouldExcludeMessageFromTranscriptSelection(message, visibilityOptions)) continue;
        if (message.kind === 'user-text' && isCommittedMessageDiscarded(metadata ?? null, message.localId ?? null)) continue;
        const selectable = resolveSelectableMessageText({
            message,
            isStructuredOnly: false,
            sessionRestart,
            ownerAccountId,
        });
        if (!selectable) continue;
        const unsupportedContentMeta = readUnsupportedContentMeta(message.meta);
        // Copying a placeholder yields what the row shows: the raw diagnostic when developer
        // diagnostics are on, the localized label otherwise.
        const keepRawDiagnostic = unsupportedContentMeta != null
            && resolveUnsupportedContentPresentation({
                kind: unsupportedContentMeta,
                debugInformationEnabled: visibilityOptions?.debugInformationEnabled === true,
            }) === 'diagnostic'
            && selectable.text.trim().length > 0;
        const report = readWorkflowStepReportAt(messagesInOrder, index);
        const resolved = report ? { ...selectable, text: readWorkflowStepReportWords(report) } : unsupportedContentMeta && !keepRawDiagnostic
            ? { ...selectable, text: resolveUnsupportedContentLabel(unsupportedContentMeta) }
            : selectable;
        selectableMessages.push({ id: message.id, ...resolved });
    }
    return selectableMessages;
}
