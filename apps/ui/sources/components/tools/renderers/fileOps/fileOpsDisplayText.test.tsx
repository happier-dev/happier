import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import type { Message, ToolCall } from '@happier-dev/session-core/messages';
import { createTranscriptFindModel } from '@/components/sessions/transcript/find/useTranscriptFind';
import { collectHostText, collectNodeText, makeToolViewProps, renderScreen } from '@/dev/testkit';
import { makeCompletedTool } from '../core/truncationView.testHelpers';
import { TranscriptFindProvider } from '@/components/sessions/transcript/find/TranscriptFindContext';
import { createTranscriptFindRowStore } from '@/components/sessions/transcript/find/transcriptFindRowStore';
import { buildCodeLinesFromTextDiff } from '@/components/ui/code/model/buildCodeLinesFromTextDiff';

function findInToolDiff(tool: ToolCall) {
    const message: Message = { kind: 'tool-call', id: 'message', createdAt: 1, localId: null, children: [], tool };
    const model = createTranscriptFindModel({
        readCorpus: () => ({ messages: [message], history: { isLoaded: true, hasOlder: false, isLoadingOlder: false } }),
        loadPage: null,
        jumpToTarget: async () => ({ status: 'not-found', reason: 'unsupported' }),
        reveal: async () => {},
    });
    return { message, model };
}

// Load the renderer graph during collection, outside interaction deadlines.
const { ReadView, projectReadDisplayText } = await import('./ReadView');

describe('file-operation display text', () => {
    it('projects only selected read content and renders a match past the full-view cap', async () => {
        const content = Array.from({ length: 450 }, (_, index) => `line ${index}`).join('\n');
        const tool = makeCompletedTool('Read', { file_path: '/tmp/a' }, {
            file: { content }, content: 'unused content', _raw: { secret: 'hidden metadata' },
        });
        const start = content.indexOf('line 449');
        const store = createTranscriptFindRowStore();
        store.publish(new Map([['message', { blocks: [{ id: 'tool-read', sourceRanges: [{ start, end: start + 8, current: true }] }], reveal: { blockId: 'tool-read', requestId: 1 } }]]));
        const screen = await renderScreen(<TranscriptFindProvider store={store}><ReadView {...makeToolViewProps(tool, { messageId: 'message', detailLevel: 'full' })} /></TranscriptFindProvider>);
        expect(collectHostText(screen.tree).join(' ').replace(/\s+/g, ' ')).toContain('line 449');
        const current = screen.tree.root.findAll((node) => node.props.testID === 'find-match-current');
        expect(current.length).toBeGreaterThan(0);
        expect(current[current.length - 1].children.join('')).toBe('line 449');
        expect(projectReadDisplayText(tool)).toEqual([{ id: 'tool-read', text: content, format: 'plain', kind: 'toolBody' }]);
    });

    it('projects the rendered path/line label and every excerpt while excluding arbitrary result fields', async () => {
        const { projectGrepDisplayText } = await import('./GrepView');
        const tool = makeCompletedTool('Grep', {}, { matches: [{ filePath: 'a.ts', line: 42, excerpt: 'visible', secret: 'hidden' }], secret: 'hidden' });
        expect(projectGrepDisplayText(tool)).toEqual([
            { id: 'tool-grep-0-label', text: 'a.ts:42', format: 'plain', kind: 'toolBody' },
            { id: 'tool-grep-0-excerpt', text: 'visible', format: 'plain', kind: 'toolBody' },
        ]);
    });

    it('renders the current edited-text match after the compact line clamp', async () => {
        const { EditView } = await import('./EditView');
        const oldText = Array.from({ length: 30 }, (_, index) => `old ${index}`).join('\n');
        const newText = Array.from({ length: 30 }, (_, index) => `new ${index}`).join('\n');
        const tool = makeCompletedTool('Edit', { file_path: '/tmp/a.ts', old_string: oldText, new_string: newText }, {});
        const line = buildCodeLinesFromTextDiff({ oldText, newText, contextLines: 30 }).find((line) => line.renderCodeText === 'new 29')!;
        const blockId = `tool-edit-line-${line.id}`;
        const store = createTranscriptFindRowStore();
        store.publish(new Map([['message', { blocks: [{ id: blockId, sourceRanges: [{ start: 0, end: 6, current: true }] }], reveal: { blockId, requestId: 1 } }]]));
        const screen = await renderScreen(<TranscriptFindProvider store={store}><EditView {...makeToolViewProps(tool, { messageId: 'message' })} /></TranscriptFindProvider>);
        expect(screen.findAllHostsByTestId('find-match-current').flatMap(collectNodeText).join('')).toBe('new 29');
    });

    it('reveals the current grep result past the full-view result cap', async () => {
        const { GrepView } = await import('./GrepView');
        const tool = makeCompletedTool('Grep', {}, { matches: Array.from({ length: 32 }, (_, index) => ({ excerpt: `result ${index}` })) });
        const blockId = 'tool-grep-31-excerpt';
        const store = createTranscriptFindRowStore();
        store.publish(new Map([['message', { blocks: [{ id: blockId, sourceRanges: [{ start: 0, end: 9, current: true }] }], reveal: { blockId, requestId: 1 } }]]));
        const screen = await renderScreen(<TranscriptFindProvider store={store}><GrepView {...makeToolViewProps(tool, { messageId: 'message', detailLevel: 'full' })} /></TranscriptFindProvider>);
        expect(collectHostText(screen.tree).join(' ')).toContain('result 31');
        expect(screen.findAllHostsByTestId('find-match-current').flatMap(collectNodeText).join('')).toBe('result 31');
    });

    it('reveals the last result in a collapsed file when advancing within the same diff', async () => {
        const { DiffView, projectDiffDisplayText } = await import('./DiffView');
        const tool = makeCompletedTool('Diff', { files: [
            { file_path: 'first.ts', oldText: 'shared\nold', newText: 'shared\nneedle-first', secret: 'hidden' },
            { file_path: 'last.ts', oldText: 'before', newText: 'context\nneedle-last' },
        ], secret: 'hidden' }, {});
        const blocks = projectDiffDisplayText(tool);
        expect(blocks.filter((block) => block.text === 'shared')).toHaveLength(1);
        expect(blocks.map((block) => block.text).join(' ')).not.toContain('hidden');

        const { message, model } = findInToolDiff(tool);
        const screen = await renderScreen(<TranscriptFindProvider store={model.rowStore}>
            <DiffView {...makeToolViewProps(tool, { messageId: message.id })} />
        </TranscriptFindProvider>);
        const scrollTo = vi.fn<(id: string) => void>();
        vi.stubGlobal('document', {
            getElementById: (id: string) => ({ scrollIntoView: () => scrollTo(id) }),
        });
        try {
            await act(async () => {
                model.setQuery('@@');
                await model.settled();
            });
            expect(model.status).toMatchObject({ kind: 'results', total: 0 });
            await act(async () => {
                model.setOptions({ matchCase: false, regex: true });
                model.setQuery('needle-(first|last)');
                await model.settled();
            });
            expect(screen.findAllHostsByTestId('find-match-current').flatMap(collectNodeText).join('')).toBe('needle-first');
            expect(collectHostText(screen.tree).join(' ')).not.toContain('needle-last');

            scrollTo.mockClear();
            await act(async () => { model.step(1); await model.settled(); });

            const [mark] = screen.findAllHostsByTestId('find-match-current');
            expect(mark).toBeDefined();
            expect(collectNodeText(mark!).join('')).toBe('needle-last');
            let line = mark!.parent;
            while (line && typeof line.props.nativeID !== 'string') line = line.parent;
            expect(line).not.toBeNull();
            expect(scrollTo).toHaveBeenCalledWith(line!.props.nativeID);
        } finally {
            vi.unstubAllGlobals();
            await screen.unmount();
            model.dispose();
        }
    });
});

it.each([400, 4_000])('prepares highlights with linear work for %i matching diff lines', async (lineCount) => {
    const { DiffView } = await import('./DiffView');
    const tool = makeCompletedTool('Diff', { files: [
        { file_path: 'first.ts', unified_diff: '@@ -0,0 +1,2 @@\n+needle 1\n+needle 2' },
        {
            file_path: 'rest.ts',
            unified_diff: [`@@ -0,0 +1,${lineCount - 2} @@`,
                ...Array.from({ length: lineCount - 2 }, (_, index) => `+needle ${index + 3}`)].join('\n'),
        },
    ] }, {});
    const { message, model } = findInToolDiff(tool);

    // Count each visit to a matched block ID while keeping the real publication and renderer.
    let blockIdReads = 0;
    const publish = model.rowStore.publish;
    vi.spyOn(model.rowStore, 'publish').mockImplementation((rows) => publish(new Map(
        [...rows].map(([id, row]) => [id, {
            ...row,
            blocks: row.blocks.map(({ id: blockId, sourceRanges }) => ({
                get id() { blockIdReads += 1; return blockId; },
                sourceRanges,
            })),
        }]),
    )));
    const screen = await renderScreen(<TranscriptFindProvider store={model.rowStore}>
        <DiffView {...makeToolViewProps(tool, { messageId: message.id })} />
    </TranscriptFindProvider>);
    try {
        await act(async () => { model.open(); model.setQuery('needle'); await model.settled(); });
        expect(model.status).toMatchObject({ current: 1, total: lineCount });
        expect(screen.findAllHostsByTestId('find-match-current')).not.toHaveLength(0);
        const openReads = blockIdReads;

        await act(async () => { model.step(1); await model.settled(); });
        expect(model.status).toMatchObject({ current: 2, total: lineCount });
        expect(model.getOverview().currentMessageId).toBe(message.id);
        expect(screen.findAllHostsByTestId('find-match-current')).not.toHaveLength(0);

        // A publication can inspect matches to reconcile the row and prepare its ranges.
        expect(openReads).toBeLessThanOrEqual(2 * lineCount);
        expect(blockIdReads - openReads).toBeLessThanOrEqual(2 * lineCount);
    } finally {
        await screen.unmount();
        model.dispose();
    }
});
