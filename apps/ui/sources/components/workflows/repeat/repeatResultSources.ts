import { readSessionAttachmentDescriptorsV1 } from '@happier-dev/protocol/messages/structured/sessionAttachmentsInputV1';
import type { PortableComposerAttachmentV1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { MENTION_KIND_V1, readMentionRefOpaqueForKindV1, type MentionRefV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { readAdmittedHappierStructuredInputV1FromMeta, readStructuredInputMentionSourcesV1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import type { WorkflowRunAcceptedContextV1, WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';
import type { Message } from '@happier-dev/session-core/messages';

import { readStoredSessionMediaMessageMeta } from '@/sync/domains/session/media/sessionMediaMessageMeta';

export type RepeatResultSource = Readonly<{
    name: string;
    icon?: string;
    pluginId?: string;
}>;

export type RepeatResultSourceRecord =
    | Readonly<{
        kind: 'workflow_run';
        run: Pick<WorkflowRunGetResultV1, 'definition'> & Readonly<{
            acceptedContext: Pick<WorkflowRunAcceptedContextV1, 'inputs' | 'frozenChildren'>;
        }>;
    }>
    | Readonly<{ kind: 'session_turn'; turn: SessionTurnV1; messages: readonly Message[] }>;

function readComposerSource(attachment: PortableComposerAttachmentV1): RepeatResultSource {
    const { label, icon } = attachment.presentation;
    return { name: label, ...(icon === undefined ? {} : { icon }), pluginId: attachment.attachment.pluginId };
}

function readFileReferences(references: readonly MentionRefV1[]): RepeatResultSource[] {
    return references.flatMap(reference => {
        if (reference.kind !== MENTION_KIND_V1.file) return [];
        const path = readMentionRefOpaqueForKindV1(MENTION_KIND_V1.file, reference.ref);
        return path === null ? [] : [{ name: reference.label ?? path, icon: 'file' }];
    });
}

function readRunSources(run: Extract<RepeatResultSourceRecord, { kind: 'workflow_run' }>['run']): RepeatResultSource[] {
    const sources: RepeatResultSource[] = [];
    const seen = new Set<string>();
    const visit = (blocks: readonly WorkflowBlock[]) => {
        for (const block of walkWorkflowBlocks(blocks)) {
            if (block.kind === 'step' && block.inputMode !== 'none') {
                sources.push(...block.document.attachments.map(readComposerSource), ...readFileReferences(block.document.references));
            }
            if (block.kind === 'workflow' && !seen.has(block.workflowRef)) {
                seen.add(block.workflowRef);
                const child = run.acceptedContext.frozenChildren[block.workflowRef];
                if (child) visit(workflowDefinitionInvocationBlocksV1(child));
            }
        }
    };
    visit(workflowDefinitionInvocationBlocksV1(run.definition));
    return sources;
}

function readTurnSources(turn: SessionTurnV1, messages: readonly Message[]): RepeatResultSource[] {
    const anchors = turn.transcriptAnchors;
    const seqs = new Set([anchors?.startUserMessageSeq, ...anchors?.userMessageSeqs ?? []]);
    const sources: RepeatResultSource[] = [];
    for (const message of messages) {
        if (message.kind !== 'user-text' || typeof message.seq !== 'number' || !seqs.has(message.seq)) continue;
        const uploads = readSessionAttachmentDescriptorsV1(message.meta);
        for (const upload of uploads) sources.push({ name: upload.name, icon: 'file' });
        const admitted = readAdmittedHappierStructuredInputV1FromMeta(message.meta);
        const structured = admitted.status === 'admitted' ? admitted.structuredInput : undefined;
        const composerMedia = new Set<string>();
        for (const attachment of structured?.composerAttachments ?? []) {
            sources.push(readComposerSource(attachment));
            if (attachment.content?.kind === 'sessionMedia') composerMedia.add(attachment.content.mediaId);
        }
        for (const item of readStoredSessionMediaMessageMeta(message.meta)?.inlineMedia ?? []) {
            if (item.role === 'input' && item.category === 'attachment' && !composerMedia.has(item.id)
                && !uploads.some(upload => upload.id === item.id)) sources.push({ name: item.name, icon: 'file' });
        }
        sources.push(...readFileReferences(readStructuredInputMentionSourcesV1(structured).mentions));
    }
    return sources;
}

export function readRepeatResultSources(source?: RepeatResultSourceRecord): readonly RepeatResultSource[] {
    if (!source) return [];
    return source.kind === 'workflow_run' ? readRunSources(source.run) : readTurnSources(source.turn, source.messages);
}
