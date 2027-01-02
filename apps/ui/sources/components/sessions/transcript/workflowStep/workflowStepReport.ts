import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isReturnedItemReferenceV1 } from '@happier-dev/protocol/artifacts/returnedItemArtifactV1';
import type { AgentTextMessage, Message } from '@happier-dev/session-core/messages';
import {
    formatWorkerSourceItemV1,
    readWorkerReportTextV1,
    type SessionUpdatePostInputV1,
    type WorkerDeliverableReferenceV1,
} from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

import type { ReturnedResultRow } from '@/components/results/useReturnedResults';
import { presentReturnedResult, readReturnedArtifactReference, readReturnedItem } from '@/components/results/returnedResult';
import { readWorkflowTurnProvenance } from '@/sync/domains/session/input/readWorkflowTurnProvenance';

/**
 * A Workflow step that returns files writes its report as JSON, and that text is the step's result: it stays as it was
 * written. A person reads the report here. Only an answer that begins like one looks for its turn.
 */
export function mayBeWorkflowStepReport(message: Message | null | undefined): message is AgentTextMessage {
    return message?.kind === 'agent-text' && !message.isThinking && message.peer === undefined && /^\s*[{`]/u.test(message.text);
}

/** The Workflow turn whose final answer this message is. Null for an earlier message of it and for any other turn. */
export function readWorkflowStepOfAnswer(index: number, count: number, messageAt: (index: number) => Message | null | undefined) {
    if (index < 0) return null;
    for (let later = index + 1; later < count; later += 1) {
        const message = messageAt(later);
        if (message?.kind === 'user-text') break;
        if (message?.kind === 'agent-text' && !message.isThinking && message.peer === undefined) return null;
    }
    for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
        const message = messageAt(earlier);
        if (message?.kind === 'user-text') return readWorkflowTurnProvenance(message);
    }
    return null;
}

const reports = new WeakMap<Message, Readonly<{ text: string; report: SessionUpdatePostInputV1 | null }>>();

/** The report in this text, read once per message. */
export function readWorkflowStepReport(message: AgentTextMessage): SessionUpdatePostInputV1 | null {
    const known = reports.get(message);
    if (known?.text === message.text) return known.report;
    const answer = readWorkerReportTextV1(message.text);
    const report = answer !== null && 'report' in answer ? answer.report : null;
    reports.set(message, { text: message.text, report });
    return report;
}

/** The report a row of this ordered transcript shows in place of its text. */
export function readWorkflowStepReportAt(messages: readonly Message[], index: number): SessionUpdatePostInputV1 | null {
    const message = messages[index];
    if (!mayBeWorkflowStepReport(message)) return null;
    const report = readWorkflowStepReport(message);
    return report && readWorkflowStepOfAnswer(index, messages.length, at => messages[at]) ? report : null;
}

/** What a person copies: the words of the row, then what came back by its name or address. */
export function readWorkflowStepReportWords(report: SessionUpdatePostInputV1): string {
    const returned = (report.deliverables ?? []).map(item => 'url' in item ? item.url
        : item.kind === 'source_item' ? formatWorkerSourceItemV1(item)
            : item.kind === 'check_outcome' ? item.name : presentReturnedResult(item).title);
    return [report.summary, report.deviations, report.nextStep, returned.join('\n')].filter(Boolean).join('\n\n');
}

/** An answer read outside its conversation (an export, the Inbox): a report in its words, any other text as it is. */
export function readWorkflowStepReportText(message: AgentTextMessage): string {
    const report = mayBeWorkflowStepReport(message) ? readWorkflowStepReport(message) : null;
    return report ? readWorkflowStepReportWords(report) : message.text;
}

/**
 * A file of the report as the entry it was kept as, which is what the Run's results list. A step that ran again in the
 * same Session returned the file again: the first one kept after this answer belongs to it.
 */
export function resolveKeptDeliverables(
    deliverables: readonly WorkerDeliverableReferenceV1[],
    results: readonly ReturnedResultRow[],
    answeredAt: number,
    sessionId: string,
) {
    const keptLinks = new Set<WorkerDeliverableReferenceV1>();
    const resolved = deliverables.map(item => {
        if (isReturnedItemReferenceV1(item) && results.some(({ artifact, returned }) => {
            if (returned.by.kind !== 'workflow_run' || returned.by.sessionId !== sessionId) return false;
            const kept = readReturnedItem(artifact);
            if (item.kind === 'pull_request') return kept?.kind === 'pull_request' && kept.url === item.url;
            return kept?.kind === 'source_item' && sameStrictJsonValue(kept.address, item.address);
        })) keptLinks.add(item);
        if (item.kind !== 'workspace_file') return item;
        const kept = results.filter(({ artifact, returned }) => returned.by.kind === 'workflow_run'
            && returned.by.sessionId === item.sessionId && artifact.provenance?.source?.path === item.path);
        // Newest first.
        const row = kept.slice().reverse().find(({ returned }) => returned.at >= answeredAt) ?? kept[0];
        return row ? { ...readReturnedArtifactReference(row.artifact, row.returnedVersion), ...(item.checks ? { checks: item.checks } : {}) } : item;
    });
    return { deliverables: resolved, keptLinks };
}
