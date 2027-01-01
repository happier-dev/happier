import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { readDiscussionContextBlockV1, type DiscussionPromptContextEntryV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { projectInlineReferenceLabelsV1 } from '@happier-dev/protocol/sessions/messages/sessionInputReferenceProjectionV1';
import { readWorkflowStepInputIndexV1, WorkflowValueReferenceSchema, type WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import type { WorkflowAuthoredInputV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import type { AgentInputDocumentPreviewReference } from '@/components/sessions/agentInput/components/agentInputDocumentPreviewTypes';
import { projectAuthoringDocumentPreview } from '@/components/sessions/authoring/authoringDocumentPreview';
import { t } from '@/text';

import { isEmptyWorkflowSessionContext, readWorkflowSessionContext } from './workflowSessionContextReading';

/** A value that reads under the words: one a chip stands for, or one the words never mention. */
export type WorkflowReceivedValue = Readonly<{ key: string; label: string | null; reference: WorkflowValueReference; value: JsonValue }>;
export type WorkflowReceivedInput = Readonly<{
    text: string;
    references: readonly AgentInputDocumentPreviewReference[];
    values: readonly WorkflowReceivedValue[];
}>;

type ReceivedGroup = { readonly key: string; readonly reference: WorkflowValueReference; readonly token: string | null; readonly values: JsonValue[] };

function readMetadata(entry: DiscussionPromptContextEntryV1): Record<string, unknown> | null {
    if (!('kind' in entry) || entry.kind !== 'host_reference_metadata') return null;
    try {
        const metadata: unknown = JSON.parse(entry.text);
        return metadata !== null && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata as Record<string, unknown> : null;
    } catch { return null; }
}

/** Values are read from the prompt itself: `input` alone doesn't say which of its values an optional reference left out. */
function readReceivedGroups({ document, input, renderedText }: WorkflowAuthoredInputV1): readonly ReceivedGroup[] {
    const entries = renderedText === undefined ? null : readDiscussionContextBlockV1(renderedText, document.text);
    const groups: ReceivedGroup[] = [];
    for (let index = 0; entries !== null && index + 1 < entries.length; index += 2) {
        const metadata = readMetadata(entries[index]!);
        // What the host adds on its own stands between the pairs; look at the next entry.
        if (metadata === null) { index -= 1; continue; }
        const parsed = WorkflowValueReferenceSchema.safeParse(metadata.reference);
        // The conversation around a message is what the host adds, not what this step was given.
        if (!parsed.success || parsed.data.kind === 'discussion_context') continue;
        const { text } = entries[index + 1]!;
        let value: JsonValue = metadata.incomplete === true ? `…${text}` : text;
        if (!input.includes(text)) {
            try { value = JSON.parse(text) as JsonValue; } catch { /* Shortened or plain text stays as received. */ }
        }
        if (parsed.data.kind === 'session_context') {
            const context = readWorkflowSessionContext(value);
            // A context that no longer fits arrives as the cut end of a record, which nobody can read.
            if (metadata.incomplete === true) value = t('workflows.input.sessionContextCut');
            else if (context !== null && isEmptyWorkflowSessionContext(context)) value = null;
        }
        const key = JSON.stringify(metadata.reference);
        const last = groups.at(-1);
        // One reference to a round or a loop arrives as several entries in a row.
        if (last?.key === key) last.values.push(value);
        else groups.push({ key, reference: parsed.data, token: typeof metadata.token === 'string' ? metadata.token : null, values: [value] });
    }
    return groups;
}

/**
 * A step's Input as its Agent got it: the authored words with each short value where its chip stood. Longer text,
 * a record and an empty value keep their chip in the sentence and read under its name.
 * The role, the result contract and the host's metadata around them stay out. A step that has received
 * nothing yet reads as authored, with its chips.
 */
export function readWorkflowReceivedInput(authored: WorkflowAuthoredInputV1): WorkflowReceivedInput {
    const preview = projectAuthoringDocumentPreview(authored.document);
    const groups = readReceivedGroups(authored);
    if (groups.length === 0) return { ...preview, values: [] };

    const chips = new Map<number, Readonly<{ ref: string; label: string }>>();
    for (const { kind, ref, token } of authored.document.references) {
        const index = kind === MENTION_KIND_V1.workflowInput ? readWorkflowStepInputIndexV1(ref) : null;
        if (index !== null && !chips.has(index)) chips.set(index, { ref, label: projectInlineReferenceLabelsV1(token) });
    }
    const placed = [...chips].sort(([left], [right]) => left - right).map(([, chip]) => chip);
    const inline = new Map<string, string>();
    const values: WorkflowReceivedValue[] = [];
    for (const { key, reference, token, values: received } of groups) {
        const value = received.length === 1 ? received[0]! : received;
        let label: string | null = null;
        if (token !== null) {
            const sameName = placed.filter(chip => chip.label === token);
            const named = groups.filter(group => group.token === token);
            // Two chips of one name and only one value: the prompt doesn't say whose it is, so both keep their chip.
            const chip = sameName.length === named.length ? sameName[named.findIndex(group => group.key === key)] : undefined;
            if (chip && value !== null && value !== '' && typeof value !== 'object' && !String(value).trim().includes('\n')) {
                inline.set(chip.ref, String(value));
                continue;
            }
            label = token;
        }
        // A chip whose value was empty says so; an empty value the words never mention has nothing to say.
        if (value !== null && value !== '') values.push({ key, label, reference, value });
        else if (label !== null) values.push({ key, label, reference, value: null });
    }

    let text = '';
    let cursor = 0;
    const references: AgentInputDocumentPreviewReference[] = [];
    for (const reference of [...preview.references].sort((left, right) => left.start - right.start)) {
        text += preview.text.slice(cursor, reference.start);
        const value = inline.get(reference.ref);
        const start = text.length;
        text += value ?? preview.text.slice(reference.start, reference.end);
        if (value === undefined) references.push({ ...reference, start, end: text.length });
        cursor = reference.end;
    }
    return { text: text + preview.text.slice(cursor), references, values };
}
