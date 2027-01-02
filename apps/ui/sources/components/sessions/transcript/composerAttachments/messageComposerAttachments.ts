import * as React from 'react';

import { readHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/sessions/userMessageRpc';
import { readComposerExpressionV1, type ComposerAttachmentInputV1, type ComposerAttachmentViewV1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import type { ExpressionRefV1 } from '@happier-dev/protocol/expressions/expressionRefV1';
import { readSessionInputForgeEvidenceAttachmentV1 } from '@happier-dev/protocol/sessions/messages/sessionInputForgeEvidenceV1';
import type { SessionMessageRefV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageRefV1';
import type { MessageStructuredReferences } from '../references/messageStructuredReferences';
import type { SessionTranscriptSource } from '../source/types';

export type TranscriptComposerAttachment = Readonly<{
    instanceId: string;
    typeLabel: string;
    label: string;
    description: string | null;
    icon: string | null;
    tone: string | null;
    source?: SessionMessageRefV1;
    /** The file this attachment names a place in. */
    filePath?: string;
    display?: TranscriptComposerAttachmentDisplay;
    inline?: true;
}>;

type TranscriptComposerAttachmentDisplay = Readonly<{ content: React.ReactNode; onPress?: () => void }>;
export type RenderTranscriptComposerAttachment = (instance: ComposerAttachmentViewV1) => TranscriptComposerAttachmentDisplay | undefined;
export type TranscriptComposerAttachmentSource = Pick<SessionTranscriptSource, 'sessionId' | 'serverId'> & Readonly<{ canOpenFiles: boolean }>;
export type RenderPostedComposerAttachment = (instance: ComposerAttachmentViewV1, source: TranscriptComposerAttachmentSource) => TranscriptComposerAttachmentDisplay | undefined;
export const TranscriptComposerAttachmentDisplayContext = React.createContext<RenderPostedComposerAttachment | undefined>(undefined);

/** A posted core expression (`COMPOSER_EXPRESSION_ATTACHMENT_V1`): its exact reference, for the core expression presenter. */
export type TranscriptComposerExpression = Readonly<{
    instanceId: string;
    expression: ExpressionRefV1;
    expressionItemType?: ComposerAttachmentInputV1['presentation']['expressionItemType'];
}>;

const NO_COMPOSER_ATTACHMENTS: readonly TranscriptComposerAttachment[] = Object.freeze([]);
const NO_COMPOSER_EXPRESSIONS: readonly TranscriptComposerExpression[] = Object.freeze([]);

/**
 * The host row uses the admitted presentation facts. The optional display
 * receives the immutable instance without the durable media reference.
 */
function projectTranscriptComposerAttachment(
    attachment: ComposerAttachmentInputV1,
    renderDisplay?: RenderTranscriptComposerAttachment,
    inline = false,
): TranscriptComposerAttachment {
    const { content: _content, ...record } = attachment;
    const display = renderDisplay?.({ ...record, availability: { status: 'ready' } });
    return Object.freeze({
        instanceId: attachment.instanceId,
        // Evidence travels in another attachment's kind, whose name would say the wrong thing about it.
        typeLabel: readSessionInputForgeEvidenceAttachmentV1(attachment.value) ? '' : attachment.presentation.typeLabel,
        label: attachment.presentation.label,
        description: attachment.presentation.description ?? null,
        icon: attachment.presentation.icon ?? null,
        tone: attachment.presentation.tone ?? null,
        ...(attachment.presentation.source ? { source: attachment.presentation.source } : {}),
        ...(attachment.presentation.openFile ? { filePath: attachment.presentation.openFile.path } : {}),
        ...(display ? { display } : {}),
        ...(inline ? { inline: true as const } : {}),
    });
}

function readPlacedComposerAttachmentIds(inline?: MessageStructuredReferences['inline']): ReadonlySet<string> {
    return new Set(Array.from(inline?.values() ?? []).flatMap(reference => reference.attachmentId ? [reference.attachmentId] : []));
}

function readUnplacedComposerAttachments(meta: unknown, inline?: MessageStructuredReferences['inline']): readonly ComposerAttachmentInputV1[] {
    const placed = readPlacedComposerAttachmentIds(inline);
    const attachments = readHappierStructuredInputV1FromMeta(meta)?.composerAttachments ?? [];
    return attachments.filter(attachment => !placed.has(attachment.instanceId));
}

/** Generic attachments only: a core expression is drawn by the core expression presenter instead. */
export function resolveMessageComposerAttachments(meta: unknown, inline?: MessageStructuredReferences['inline'],
    renderDisplay?: RenderTranscriptComposerAttachment): readonly TranscriptComposerAttachment[] {
    const placed = readPlacedComposerAttachmentIds(inline);
    const generic = (readHappierStructuredInputV1FromMeta(meta)?.composerAttachments ?? []).flatMap(attachment => {
        if (readComposerExpressionV1(attachment) !== null) return [];
        const isInline = placed.has(attachment.instanceId);
        // A placed file keeps its chip in the prose and renders its full display in the attachment row.
        if (isInline && !attachment.presentation.openFile) return [];
        return [projectTranscriptComposerAttachment(attachment, renderDisplay, isInline)];
    });
    return generic.length === 0
        ? NO_COMPOSER_ATTACHMENTS
        : Object.freeze(generic);
}

/** The exact core expression references a message posted, read through the Protocol's expression owner. */
export function resolveMessageComposerExpressions(meta: unknown, inline?: MessageStructuredReferences['inline']): readonly TranscriptComposerExpression[] {
    const expressions = readUnplacedComposerAttachments(meta, inline).flatMap((attachment) => {
        const expression = readComposerExpressionV1(attachment);
        const { expressionItemType } = attachment.presentation;
        return expression ? [Object.freeze({ instanceId: attachment.instanceId, expression,
            ...(expressionItemType ? { expressionItemType } : {}),
        })] : [];
    });
    return expressions.length === 0 ? NO_COMPOSER_EXPRESSIONS : Object.freeze(expressions);
}

export function useMessageComposerAttachments(meta: unknown, inline?: MessageStructuredReferences['inline'],
    renderDisplay?: RenderTranscriptComposerAttachment): readonly TranscriptComposerAttachment[] {
    return React.useMemo(() => resolveMessageComposerAttachments(meta, inline, renderDisplay), [meta, inline, renderDisplay]);
}

export function useMessageComposerExpressions(meta: unknown, inline?: MessageStructuredReferences['inline']): readonly TranscriptComposerExpression[] {
    return React.useMemo(() => resolveMessageComposerExpressions(meta, inline), [meta, inline]);
}

/** A piece cut out of a file stands above the bubble, and a placed attachment in the words. */
export function standsInBubble(attachment: TranscriptComposerAttachment): boolean {
    return !attachment.inline && attachment.display?.content == null;
}
