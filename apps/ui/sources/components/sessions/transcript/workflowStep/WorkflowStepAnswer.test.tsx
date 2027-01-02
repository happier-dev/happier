import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentTextMessage, Message } from '@happier-dev/session-core/messages';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import type { WorkerDeliverableReferenceV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { act } from 'react-test-renderer';
import { RETURNED_ITEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/returnedItemArtifactV1';
import { t } from '@/text';
import { createTestSessionTranscriptSource, renderScreen, standardCleanup, wrapWithSessionTranscriptSource } from '@/dev/testkit';
import type { ReturnedResultRow } from '@/components/results/useReturnedResults';
import { storage } from '@/sync/domains/state/storage';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { projectTranscriptFindText } from '../find/transcriptFindText';
import { resolveTranscriptSelectionToolbarMessages } from '../messageSelection/resolveTranscriptSelectionToolbarMessages';
import { QuietWorkflowTurn } from '../turns/QuietWorkflowTurn';
import { TurnView } from '../turns/TurnView';
import { readWorkflowStepReportAt, readWorkflowStepReportWords, resolveKeptDeliverables } from './workflowStepReport';

// Enriched Markdown's browser-only WASM adapter is outside this presentation's process boundary.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => [] }));
// The Home's list of entries arrives over the network; the stored rows below stand for it.
vi.mock('@/sync/sync', async importOriginal => ({ ...await importOriginal<typeof import('@/sync/sync')>(), sync: { observeArtifactInventory: () => () => {} } }));
const signedOut = storage.getState();
afterEach(() => { standardCleanup(); storage.setState(signedOut); });

const file = (path: string, title?: string): WorkerDeliverableReferenceV1 => ({ kind: 'workspace_file', sessionId: 'step-session', path, ...(title ? { title } : {}) });
const reportText = JSON.stringify({ summary: 'The stock list is ready.', deviations: 'Counted twice.', nextStep: 'Order more tea.',
    deliverables: [file('stock-list.html', 'Stock list'), file('shelves/two.md')] });
const asked: Message = { kind: 'user-text', id: 'asked', localId: null, createdAt: 1, text: 'Make the weekly stock list.',
    meta: { happierProvenanceV1: { v: 2, kind: 'workflow_invocation', runId: 'run', invocationRecordId: 'step' } } };
const replied: Message = { kind: 'user-text', id: 'replied', localId: null, createdAt: 3, text: 'Reply in this step' };
const answer = (text: string, extra: Partial<AgentTextMessage> = {}): AgentTextMessage =>
    ({ kind: 'agent-text', id: 'answer', localId: null, createdAt: 2, text, ...extra });
const segment = (segmentState: 'streaming' | 'complete' | 'interrupted') => ({ happierStreamSegmentV1: { v: 1 as const, segmentKind: 'assistant' as const, segmentLocalId: 'segment', segmentState } });

async function show(messages: readonly Message[], turns: readonly SessionTurnV1[] = []) {
    const source = { ...createTestSessionTranscriptSource({ messages: [...messages], serverId: 'home' }), useSessionTurns: () => turns, navigate: () => {} };
    const screen = await renderScreen(wrapWithSessionTranscriptSource(<>{messages.map(message => (
        <TurnView key={message.id} turn={{ id: `turn:${message.id}`, userMessageId: null, content: [{ kind: 'message', messageId: message.id }] }}
            sessionId={source.sessionId} metadata={null} activeThinkingMessageId={null}
            getMessageById={id => messages.find(({ id: known }) => known === id) ?? null}
            hideUserProvenanceAttribution expandedToolCallsAnchorMessageIds={new Set()}
            setToolCallsGroupExpanded={() => {}} interaction={{ canSendMessages: false, canApprovePermissions: false }} />
    ))}</>, source));
    return screen;
}

describe('The answer of a Workflow step that returned files', () => {
    it.each([['as it is', reportText], ['in a code fence', `\`\`\`json\n${reportText}\n\`\`\``]])('reads as its report, written %s', async (_, text) => {
        const screen = await show([asked, answer(text)]);
        const shown = screen.getTextContent();
        for (const words of ['The stock list is ready.', 'Counted twice.', 'Order more tea.', 'Stock list', 'two.md']) expect(shown).toContain(words);
        expect(shown).not.toContain('"summary"');
        expect(screen.findAllHostsByTestId('worker-deliverable:0')).not.toHaveLength(0);
    });

    it('says that a file was not kept once the Run is done with the step, and before that only its name', async () => {
        const run = (lifecycle: string) => ({ [workflowRunStoreKey('run')]: { factsById: { step: { id: 'step', lifecycle } } } });
        const put = async (state: object) => { await act(async () => { storage.setState(state as never); }); };
        const screen = await show([asked, answer(reportText)]);
        const says = () => screen.getTextContent();
        const opens = () => screen.findByTestId('worker-deliverable:0')?.props.accessibilityRole === 'link';
        expect(opens()).toBe(true);
        expect(says()).not.toContain('worker’s computer');
        expect(says()).not.toContain('Not kept');
        await put({ sessions: { s1: { id: 's1', accessLevel: null } }, settingsScope: { serverId: 'home', accountId: 'account' }, isDataReady: true, artifactBrowserLoaded: true,
            workflowRunInvocationsByRunId: run('running') });
        expect(says()).not.toContain('Not kept');
        await put({ workflowRunInvocationsByRunId: run('waiting_for_review') });
        expect(says()).toContain('Not kept.');
        expect(says()).not.toContain('worker’s computer');
        expect(opens()).toBe(false);
    });

    it.each([
        { kind: 'pull_request', url: 'https://code.example.test/pull/42' },
        { kind: 'source_item', title: 'Checklist', address: { kind: 'url', url: 'https://work.example.test/checklist?token=[redacted]' } },
    ] as const)('shows a missing $kind only after the step and its results settle, and leaves it openable', async item => {
        const text = JSON.stringify({ summary: 'Done.', deliverables: [item] });
        const report = answer(text, { createdAt: 2 });
        const screen = await show([asked, report]);
        const warning = t('sessionWork.cameBack.notKept.notListed');
        const says = () => screen.getTextContent();
        const put = async (state: object) => { await act(async () => { storage.setState(state as never); }); };
        const run = (lifecycle: string) => ({ [workflowRunStoreKey('run')]: { factsById: { step: { id: 'step', lifecycle } } } });
        const kept = (at: number, sessionId: string, runId = 'run') => {
            const header = { kind: RETURNED_ITEM_ARTIFACT_KIND_V1, title: 'Saved link', item };
            return { id: `item-${at}-${sessionId}-${runId}`, title: header.title, header, rawHeader: header, kindHint: header.kind,
                isDecrypted: true, headerVersion: 1, bodyVersion: 1, seq: at, createdAt: at, updatedAt: at,
                provenance: { returned: { v: 1, at, by: { kind: 'workflow_run', id: runId, sessionId } } } };
        };
        await put({ sessions: { s1: { id: 's1', accessLevel: null } }, settingsScope: { serverId: 'home', accountId: 'account' },
            isDataReady: true, artifactBrowserLoaded: true, workflowRunInvocationsByRunId: run('waiting_for_review') });
        expect(says()).not.toContain(warning);
        await act(async () => { storage.getState().applyArtifacts([
            kept(4, 's1', 'another-run'), kept(4, 'another-session'),
        ] as never); });
        await put({ artifactInventoryKindsLoaded: [RETURNED_ITEM_ARTIFACT_KIND_V1], workflowRunInvocationsByRunId: run('running') });
        expect(says()).not.toContain(warning);
        await put({ workflowRunInvocationsByRunId: run('waiting_for_review') });
        expect(says()).toContain(warning);
        expect(screen.findHostByTestId('worker-deliverable:0')?.props.accessibilityRole).toBe('link');
        await put({ sessions: { s1: { id: 's1', accessLevel: 'view' } } });
        expect(says()).not.toContain(warning);
        await put({ sessions: { s1: { id: 's1', accessLevel: null } } });
        expect(says()).toContain(warning);
        // A worker clock behind the answer timestamp still produced a kept link.
        await act(async () => { storage.getState().applyArtifacts([kept(1, 's1')] as never); });
        expect(says()).not.toContain(warning);
    });

    it('reaches every file of a long report', async () => {
        const text = JSON.stringify({ summary: 'All shelves.', deliverables: Array.from({ length: 24 }, (_, index) => file(`shelf-${index}.md`, `Shelf ${index}`)) });
        const screen = await show([asked, answer(text)]);
        expect(screen.getTextContent()).toContain('Shelf 0');
        expect(screen.getTextContent()).not.toContain('Shelf 23');
        await screen.pressByTestIdAsync('worker-deliverables-all');
        expect(screen.getTextContent()).toContain('Shelf 23');
    });

    it.each([
        ['prose above it', [asked, answer(`Here it is:\n${reportText}`)]],
        ['a report that does not fit', [asked, answer(reportText.replace('"summary"', '"title"'))]],
        ['JSON without files', [asked, answer('{"summary":"ready"}')]],
        ['an unfinished one', [asked, answer(reportText.slice(0, 40), { meta: segment('interrupted') })]],
        ['an answer to a reply in the step', [asked, replied, answer(reportText, { createdAt: 4 })]],
        ['an earlier message of the same turn', [asked, answer(reportText), { ...answer('Done.'), id: 'last', createdAt: 3 }]],
        ['a conversation without a Workflow', [{ ...asked, meta: {} }, answer(reportText)]],
    ] as const)('stays as it was written: %s', async (_, messages) => {
        const screen = await show(messages);
        expect(screen.getTextContent()).toContain('{"');
        expect(screen.findAllHostsByTestId('worker-deliverables')).toHaveLength(0);
    });

    it('shows nothing of it while the step writes, also when its text is held, and what was written once the turn is over', async () => {
        const started = answer('{"summary":"The st', { meta: segment('streaming') });
        const turn = { turnId: 't', status: 'in_progress', startedAt: 1, updatedAt: 1, workflowInvocation: { runId: 'run', invocationRecordId: 'step' } } as const;
        expect((await show([asked, started], [turn])).getTextContent()).not.toContain('{"');
        expect((await show([asked, started], [{ ...turn, status: 'failed', terminalAt: 9 }])).getTextContent()).toContain('{"');
        expect((await show([asked, answer(reportText, { meta: segment('complete') })], [turn])).getTextContent()).toContain('The stock list is ready.');
    });

    it('shows and copies the title and address of an outside result in a step report', async () => {
        const url = 'https://inventory.example.test/stock/42';
        const text = JSON.stringify({ summary: 'The stock count is ready.', deliverables: [
            { kind: 'source_item', title: 'December count', address: { kind: 'url', url } },
        ] });
        const messages = [asked, answer(text)];
        const screen = await show(messages);
        expect(screen.findHostByTestId('worker-deliverable:0')).toBeDefined();
        expect(screen.getTextContent()).toContain('December count');
        expect(readWorkflowStepReportAt(messages, 1)).toMatchObject({ summary: 'The stock count is ready.' });
        expect(readWorkflowStepReportWords(readWorkflowStepReportAt(messages, 1)!)).toContain(`December count (${url})`);
    });

    it('gives the same words to a copy, to Find and to a folded turn', async () => {
        const messages = [asked, answer(reportText)];
        expect(resolveTranscriptSelectionToolbarMessages(messages, undefined, undefined, undefined, undefined).at(-1)?.text)
            .toBe('The stock list is ready.\n\nCounted twice.\n\nOrder more tea.\n\nStock list\ntwo.md');
        expect(projectTranscriptFindText(messages[1]!, { workflowStepReport: readWorkflowStepReportAt(messages, 1)! }).map(({ text }) => text))
            .toEqual(['The stock list is ready.', 'Counted twice.', 'Order more tea.']);
        const source = createTestSessionTranscriptSource({ messages });
        const quiet = await renderScreen(wrapWithSessionTranscriptSource(
            <QuietWorkflowTurn turnId="t" userMessage={asked} messages={messages} reducedMotion>{null}</QuietWorkflowTurn>, source));
        expect(quiet.tree.findByTestId('quiet-workflow-turn-toggle:t')?.props.accessibilityLabel).toBe('Expand: The stock list is ready.');
    });
});

describe('The files of a step report as the entries they were kept as', () => {
    const row = (id: string, path: string, at: number, sessionId = 'step-session'): ReturnedResultRow => ({
        key: id, serverId: 'home', returnedVersion: 1, latestVersion: 1, returned: { v: 1, at, by: { kind: 'workflow_run', id: 'run', sessionId } },
        artifact: { id, title: `Kept ${id}`, isDecrypted: true, header: null, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: at, updatedAt: at,
            provenance: { savedBy: { kind: 'person', accountId: 'account' }, source: { machineId: 'machine', sessionId, path, sha: 'a'.repeat(64) } } },
    });

    it('gives each answer of a repeated step the entry kept after it, and leaves a file without one alone', () => {
        const rows = [row('second', 'stock.html', 30), row('first', 'stock.html', 12), row('other', 'other.html', 12, 'another-session')];
        const files = [file('stock.html', 'Stock'), file('other.html'), { kind: 'preview_url' as const, url: 'https://example.test/' }];
        expect(resolveKeptDeliverables(files, rows, 10, 'step-session').deliverables).toMatchObject([
            { kind: 'artifact', artifactId: 'first', bodyVersion: 1 }, files[1], files[2],
        ]);
        expect(resolveKeptDeliverables(files, rows, 20, 'step-session').deliverables[0]).toMatchObject({ artifactId: 'second' });
        expect(resolveKeptDeliverables(files, [], 10, 'step-session').deliverables).toEqual(files);
    });
});
