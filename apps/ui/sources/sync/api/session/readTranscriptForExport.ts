import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import {
    buildSessionMessagesPath,
    SessionMessageSelectionAbsentV1Schema,
    type SessionMessagesPageV1,
} from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { isSideQuestionTranscriptCallId } from '@happier-dev/protocol/execution/runs/index';
import { serializeTranscript, type TranscriptExportFormat } from './serializeTranscript';
import { openPlainToolOutput, readSessionToolOutputResult } from './sessionToolOutput';
import { runSessionMessagesPagePipeline, type SessionMessagesEncryption } from '@/sync/engine/sessions/sessionMessagesPagePipeline';
import type { SessionToolOutputOpenResult } from '@/sync/encryption/sessionEncryption';
import { createReducer, projectSidechainMessages, reducer } from '@happier-dev/session-core/reducer';
import type { Message } from '@happier-dev/session-core/messages';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';
import { log } from '@/log';
import { readTranscriptExecutionRunToolFields } from '@/sync/domains/session/subagents/executionRuns/deriveTranscriptExecutionRunStateIndex';

const sessionMessagesPageAnswer = answerReader(SessionMessagesPageV1Schema);

export type HostedTranscriptExport = Readonly<{
    sessionId: string;
    agentId?: string | null;
    seqs?: readonly number[];
    format: TranscriptExportFormat;
    encryptionMode: 'plain' | 'e2ee';
    request: (path: string) => Promise<Response>;
    getSessionEncryption: (sessionId: string) => SessionMessagesEncryption | null;
    signal?: AbortSignal;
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

function readUnpairedSelectedTools(
    observations: readonly NormalizedMessage[],
    selectedSequences: ReadonlySet<number>,
    includeSubagents: boolean,
): ReadonlyArray<{ id: string; seq: number }> {
    const presentToolResults = new Set(observations.flatMap(message => message.role === 'agent'
        ? message.content.flatMap(block => block.type === 'tool-result' ? [block.tool_use_id] : [])
        : []));
    const unpaired: Array<{ id: string; seq: number }> = [];
    for (const message of observations) {
        const { seq } = message;
        if (message.role !== 'agent' || seq === undefined || !selectedSequences.has(seq)
            || (!includeSubagents && message.isSidechain)) continue;
        for (const block of message.content) {
            if (block.type === 'tool-call' && !isSideQuestionTranscriptCallId(block.id)
                && !presentToolResults.has(block.id)) unpaired.push({ id: block.id, seq });
        }
    }
    return unpaired;
}

export type TranscriptExportRead = Readonly<{
    text: string;
    historicalToolFallbackUsed?: true;
    selectedToolContextIncomplete?: true;
}>;

export async function readTranscriptForExport(params: HostedTranscriptExport): Promise<TranscriptExportRead> {
    const sessionReceivedMessages = new Map<string, Map<string, number>>();
    const assertCurrent = () => {
        if (params.shouldContinue?.() === false) throw new Error('Transcript export canceled');
    };
    const request = async (path: string) => {
        assertCurrent();
        const response = await params.request(path);
        assertCurrent();
        return response;
    };
    const readPage = async (requestPath: string, beforeSeq?: number, prefetchedPage?: SessionMessagesPageV1) => {
        const openedParts = new Map<string, { shell: unknown; output: SessionToolOutputOpenResult }>();
        const result = await runSessionMessagesPagePipeline({
            sessionId: params.sessionId,
            agentId: params.agentId,
            sessionEncryptionMode: params.encryptionMode,
            page: { direction: 'older', scope: 'all', beforeSeq, requestPath },
            prefetchedPage,
            purpose: 'older',
            // The whole page at once: opening a Session from before a new recovery key costs one history read per batch.
            messageDecryptBatchSize: Number.MAX_SAFE_INTEGER,
            lifecyclePolicy: 'suppress',
            signal: params.signal,
            getSessionEncryption: params.getSessionEncryption,
            onOpenedToolOutput: (row, shell, output) => {
                openedParts.set(row.id, { shell, output });
            },
            sessionReceivedMessages,
            request: async path => {
                const response = await request(path);
                if (!response.ok) throw new Error(`Could not read transcript (HTTP ${response.status})`);
                return response;
            },
            shouldContinue: params.shouldContinue,
            isHistoricalSessionDemandCurrent: () => params.shouldContinue?.() !== false,
            applyMessages: () => {},
            log,
        });
        if (result.skippedSuperseded || result.skippedMissingSession) throw new Error('Transcript export canceled');
        assertCurrent();
        const plainRows = params.encryptionMode === 'plain' ? new Map(result.page.messages.map(row => [row.id, row])) : null;
        for (const observation of result.normalizedMessages) {
            if (observation.role !== 'agent' || (params.includeSubagents === false && observation.isSidechain)) continue;
            const block = observation.content[0];
            if (block?.type !== 'tool-result') continue;
            const row = plainRows?.get(observation.id);
            const opened = row?.content.t === 'plain'
                ? { shell: row.content.v, output: openPlainToolOutput(params.sessionId, row, row.content.v) }
                : openedParts.get(observation.id);
            if (!opened || opened.output.status === 'inline') continue;
            const output = readSessionToolOutputResult(opened.shell, opened.output, block.tool_use_id);
            if (output.status === 'available') {
                block.content = output.result;
                delete observation.toolOutputAvailability;
            } else if (output.status !== 'expired' && !observation.toolOutputAvailability) {
                // A bound shell can survive the loss of its detached part.
                observation.toolOutputAvailability = { status: 'available' };
            }
        }
        return result;
    };

    let historyStartRead = false;
    const readPagedHistory = async (oldestToolSeq?: number): Promise<NormalizedMessage[]> => {
        const pages: NormalizedMessage[][] = [];
        let beforeSeq: number | undefined;
        for (;;) {
            const path = buildSessionMessagesPath({ sessionId: params.sessionId, scope: 'all', beforeSeq, includeToolOutput: true });
            const { page, normalizedMessages } = await readPage(path, beforeSeq);
            pages.push([...normalizedMessages]);
            if (!page.hasMore) {
                historyStartRead = true;
                break;
            }
            const next = page.nextBeforeSeq;
            if (typeof next !== 'number' || (beforeSeq !== undefined && next >= beforeSeq)) {
                throw new Error('Transcript paging did not advance');
            }
            if (oldestToolSeq !== undefined && oldestToolSeq >= next) break;
            beforeSeq = next;
        }
        return pages.reverse().flat();
    };

    const wanted = params.seqs && new Set<number>();
    let observations: NormalizedMessage[];
    let historicalToolFallbackUsed: true | undefined;
    if (wanted) {
        observations = [];
        for (const messageSeq of new Set(params.seqs)) {
            const path = buildSessionMessagesPath({ sessionId: params.sessionId, scope: 'all', messageSeq, includeToolOutput: true });
            const response = await request(path);
            if (!response.ok) {
                if (response.status === 404 && SessionMessageSelectionAbsentV1Schema.safeParse(await response.json().catch(() => null)).success) continue;
                throw new Error(`Could not read transcript selection (HTTP ${response.status})`);
            }
            const exact = sessionMessagesPageAnswer.parse(await response.json());
            if (exact.selectedMessageSeq !== messageSeq) {
                throw new Error('This Home cannot read exact transcript selections');
            }
            // Paged Tool context can arrive after this admission. It cannot change which sequences were admitted.
            wanted.add(messageSeq);
            observations.push(...(await readPage(path, undefined, exact)).normalizedMessages);
        }

        const unpairedTools = readUnpairedSelectedTools(observations, wanted, params.includeSubagents !== false);
        if (params.encryptionMode === 'e2ee' && unpairedTools.length > 0) {
            const oldest = Math.min(...unpairedTools.map(tool => tool.seq));
            const unpairedIds = new Set(unpairedTools.map(tool => tool.id));
            const history = await readPagedHistory(oldest);
            // Recover only the missing Tool results. Paged text and markers cannot replace exact observations.
            for (const observation of history) {
                if (observation.role !== 'agent') continue;
                const results = observation.content.filter(block => block.type === 'tool-result'
                    && unpairedIds.has(block.tool_use_id));
                if (results.length) observations.push({ ...observation, content: results });
            }
            historicalToolFallbackUsed = true;
        }
        observations.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    } else {
        observations = await readPagedHistory();
    }
    const state = createReducer();
    const messages = reducer(state, observations, null, [], { mainHistoryStartLoaded: historyStartRead }).messages;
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
    const serialize = (selected: readonly Message[], includeSubagents: boolean) =>
        serializeTranscript(selected, params.format, { includeSubagents, requestedToolOutput: true });
    if (wanted) {
        const selected = new Map<string, Message>();
        const visit = (message: Message) => {
            if (message.seq !== undefined && wanted.has(message.seq)) selected.set(message.id, message);
            if (includeSubagents && message.kind === 'tool-call') message.children.forEach(visit);
        };
        [...messages, ...sidechainMessages].forEach(visit);
        return {
            text: serialize([...selected.values()], false),
            ...(historicalToolFallbackUsed ? { historicalToolFallbackUsed } : {}),
            ...(readUnpairedSelectedTools(observations, wanted, includeSubagents).length > 0
                ? { selectedToolContextIncomplete: true } : {}),
        };
    }
    if (!includeSubagents) return { text: serialize(messages, false) };
    const nestedIds = new Set<string>();
    for (const message of messages) collectNestedMessageIds(message, nestedIds);
    for (const message of sidechainMessages) {
        if (!nestedIds.has(message.id)) collectNestedMessageIds(message, nestedIds);
    }
    return { text: serialize([...messages, ...sidechainMessages.filter(message => !nestedIds.has(message.id))], true) };
}
