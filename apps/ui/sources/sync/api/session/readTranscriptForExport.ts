import { buildSessionMessagesPath } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { isSideQuestionTranscriptCallId } from '@happier-dev/protocol/execution/runs/index';
import { serializeTranscript, type TranscriptExportFormat } from './serializeTranscript';
import { runSessionMessagesPagePipeline, type SessionMessagesEncryption } from '@/sync/engine/sessions/sessionMessagesPagePipeline';
import { createReducer, projectSidechainMessages, reducer } from '@happier-dev/session-core/reducer';
import type { Message } from '@happier-dev/session-core/messages';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';
import { log } from '@/log';
import { readTranscriptExecutionRunToolFields } from '@/sync/domains/session/subagents/executionRuns/deriveTranscriptExecutionRunStateIndex';

export type HostedTranscriptExport = Readonly<{
    sessionId: string;
    seqs?: readonly number[];
    format: TranscriptExportFormat;
    encryptionMode: 'plain' | 'e2ee';
    request: (path: string) => Promise<Response>;
    getSessionEncryption: (sessionId: string) => SessionMessagesEncryption | null;
    shouldContinue?: () => boolean;
    /** Off leaves every subagent transcript out: nested ones and standalone sidechains alike. */
    includeSubagents?: boolean;
}>;

function collectNestedMessageIds(message: Message, ids: Set<string>): void {
    if (message.kind !== 'tool-call') return;
    for (const child of message.children) {
        if (ids.has(child.id)) continue;
        ids.add(child.id);
        collectNestedMessageIds(child, ids);
    }
}

export async function readTranscriptForExport(params: HostedTranscriptExport): Promise<string> {
    const pages: NormalizedMessage[][] = [];
    const sessionReceivedMessages = new Map<string, Map<string, number>>();
    let beforeSeq: number | undefined;
    // A selection needs only the pages down to its oldest message: later pages hold seqs below the cursor.
    const oldestSelected = params.seqs && params.seqs.length > 0 ? Math.min(...params.seqs) : undefined;
    let historyStartRead = false;
    for (;;) {
        if (params.shouldContinue?.() === false) throw new Error('Transcript export canceled');
        const pagePath = { sessionId: params.sessionId, scope: 'all' as const, beforeSeq };
        const result = await runSessionMessagesPagePipeline({
            sessionId: params.sessionId,
            sessionEncryptionMode: params.encryptionMode,
            page: { direction: 'older', ...pagePath, requestPath: buildSessionMessagesPath(pagePath) },
            purpose: 'older',
            lifecyclePolicy: 'suppress',
            getSessionEncryption: params.getSessionEncryption,
            sessionReceivedMessages,
            request: async (path) => {
                const response = await params.request(path);
                if (!response.ok) throw new Error(`Could not read transcript (HTTP ${response.status})`);
                return response;
            },
            shouldContinue: params.shouldContinue,
            isHistoricalSessionDemandCurrent: () => params.shouldContinue?.() !== false,
            applyMessages: (_sessionId, messages) => { pages.push(messages); },
            log,
        });
        if (result.skippedSuperseded || result.skippedMissingSession) throw new Error('Transcript export canceled');
        if (!result.page.hasMore) {
            historyStartRead = true;
            break;
        }
        const next = result.page.nextBeforeSeq;
        if (typeof next !== 'number' || (beforeSeq !== undefined && next >= beforeSeq)) {
            throw new Error('Transcript paging did not advance');
        }
        if (oldestSelected !== undefined && oldestSelected >= next) break;
        beforeSeq = next;
    }
    const state = createReducer();
    const messages = reducer(state, pages.reverse().flat(), null, [], { mainHistoryStartLoaded: historyStartRead }).messages;
    const includeSubagents = params.includeSubagents !== false;
    // A side question's marker is the transcript projection of its promotion.
    const promotedSidechains = new Set<string>();
    if (includeSubagents) {
        for (const message of messages) {
            if (message.kind !== 'tool-call' || message.tool.name !== 'SubAgentRun') continue;
            const fields = readTranscriptExecutionRunToolFields(message.tool);
            if (fields.intent === 'side_question' && fields.sidechainId) promotedSidechains.add(fields.sidechainId);
        }
    }
    const sidechainMessages = includeSubagents
        ? Array.from(state.sidechains.keys()).flatMap(sidechainId =>
            isSideQuestionTranscriptCallId(sidechainId) && !promotedSidechains.has(sidechainId)
                ? []
                : projectSidechainMessages(state, sidechainId))
        : [];
    if (params.seqs) {
        const wanted = new Set(params.seqs);
        const selected = new Map<string, Message>();
        const visit = (message: Message) => {
            if (message.seq !== undefined && wanted.has(message.seq)) selected.set(message.id, message);
            if (includeSubagents && message.kind === 'tool-call') message.children.forEach(visit);
        };
        [...messages, ...sidechainMessages].forEach(visit);
        return serializeTranscript([...selected.values()], params.format, { includeSubagents: false });
    }
    if (!includeSubagents) return serializeTranscript(messages, params.format, { includeSubagents: false });
    const nestedIds = new Set<string>();
    for (const message of messages) collectNestedMessageIds(message, nestedIds);
    for (const message of sidechainMessages) {
        if (!nestedIds.has(message.id)) collectNestedMessageIds(message, nestedIds);
    }
    return serializeTranscript([...messages, ...sidechainMessages.filter(message => !nestedIds.has(message.id))], params.format);
}
