import * as React from 'react';

import { readHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/sessions/userMessageRpc';
import { readComposerExpressionV1, type ComposerAttachmentInputV1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import type { ExpressionRefV1 } from '@happier-dev/protocol/expressions/expressionRefV1';
import { readSessionInputForgeEvidenceAttachmentV1 } from '@happier-dev/protocol/sessions/messages/sessionInputForgeEvidenceV1';
import type { SessionMessageRefV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageRefV1';
import type { MessageStructuredReferences } from '../references/messageStructuredReferences';

export type TranscriptComposerAttachment = Readonly<{
    instanceId: string;
    typeLabel: string;
    label: string;
    description: string | null;
    icon: string | null;
    tone: string | null;
    source?: SessionMessageRefV1;
}>;

/** A posted core expression (`COMPOSER_EXPRESSION_ATTACHMENT_V1`): its exact reference, for the core expression presenter. */
export type TranscriptComposerExpression = Readonly<{
    instanceId: string;
    expression: ExpressionRefV1;
    expressionItemType?: ComposerAttachmentInputV1['presentation']['expressionItemType'];
}>;

const NO_COMPOSER_ATTACHMENTS: readonly TranscriptComposerAttachment[] = Object.freeze([]);
const NO_COMPOSER_EXPRESSIONS: readonly TranscriptComposerExpression[] = Object.freeze([]);

/**
 * The transcript only retains immutable, author-supplied presentation facts for
 * composer attachments. It neither resolves the attachment value nor invokes
 * plugin UI after admission.
 */
function projectTranscriptComposerAttachment(
    attachment: ComposerAttachmentInputV1,
): TranscriptComposerAttachment {
    return Object.freeze({
        instanceId: attachment.instanceId,
        // Evidence travels in another attachment's kind, whose name would say the wrong thing about it.
        typeLabel: readSessionInputForgeEvidenceAttachmentV1(attachment.value) ? '' : attachment.presentation.typeLabel,
        label: attachment.presentation.label,
        description: attachment.presentation.description ?? null,
        icon: attachment.presentation.icon ?? null,
        tone: attachment.presentation.tone ?? null,
        ...(attachment.presentation.source ? { source: attachment.presentation.source } : {}),
    });
}

function readUnplacedComposerAttachments(meta: unknown, inline?: MessageStructuredReferences['inline']): readonly ComposerAttachmentInputV1[] {
    const placed = new Set(Array.from(inline?.values() ?? []).flatMap(reference => reference.attachmentId ? [reference.attachmentId] : []));
    const attachments = readHappierStructuredInputV1FromMeta(meta)?.composerAttachments ?? [];
    return attachments.filter(attachment => !placed.has(attachment.instanceId));
}

/** Generic attachments only: a core expression is drawn by the core expression presenter instead. */
export function resolveMessageComposerAttachments(meta: unknown, inline?: MessageStructuredReferences['inline']): readonly TranscriptComposerAttachment[] {
    const generic = readUnplacedComposerAttachments(meta, inline).filter(attachment => readComposerExpressionV1(attachment) === null);
    return generic.length === 0
        ? NO_COMPOSER_ATTACHMENTS
        : Object.freeze(generic.map(projectTranscriptComposerAttachment));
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

export function useMessageComposerAttachments(meta: unknown, inline?: MessageStructuredReferences['inline']): readonly TranscriptComposerAttachment[] {
    return React.useMemo(() => resolveMessageComposerAttachments(meta, inline), [meta, inline]);
}

export function useMessageComposerExpressions(meta: unknown, inline?: MessageStructuredReferences['inline']): readonly TranscriptComposerExpression[] {
    return React.useMemo(() => resolveMessageComposerExpressions(meta, inline), [meta, inline]);
}
