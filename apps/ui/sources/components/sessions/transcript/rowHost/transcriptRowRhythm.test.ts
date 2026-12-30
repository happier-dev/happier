import { describe, expect, it } from 'vitest';
import type { Message } from '@happier-dev/session-core/messages';

import { createToolCallMessageFixture } from '@/dev/testkit';
import type { ChatTranscriptListItem } from '@/components/sessions/transcript/chatListTypes';

import { buildTranscriptFoldBodyHeaders, buildTranscriptRunRowTrailingGaps, createThinkingFoldedPredicate } from './transcriptRowRhythm';

const SPACE = { s4: 4, s12: 12, s16: 16 };

function agentText(id: string, isThinking: boolean): Message {
    return { kind: 'agent-text', id, localId: null, createdAt: 1, text: 'Reading the config', isThinking };
}

const MESSAGES: Readonly<Record<string, Message>> = {
    thinking: agentText('thinking', true),
    tool: createToolCallMessageFixture({ id: 'tool' }),
    reply: agentText('reply', false),
};

function messageRow(messageId: string): ChatTranscriptListItem {
    return { kind: 'message', id: `msg:${messageId}`, messageId, createdAt: 1, seq: null };
}

function groupRow(kind: 'tool-group-header' | 'tool-group-footer', groupId: string): ChatTranscriptListItem {
    return kind === 'tool-group-header'
        ? { kind, id: `${groupId}#header`, groupId, toolMessageIds: ['a', 'b'], expanded: false, hiddenCount: 2, createdAt: 1 }
        : { kind, id: `${groupId}#footer`, groupId, toolMessageIds: ['a', 'b'], expanded: false, hasVisibleTools: false, createdAt: 1 };
}

function gapsFor(items: readonly ChatTranscriptListItem[], overrides: Partial<Parameters<typeof buildTranscriptRunRowTrailingGaps>[0]> = {}) {
    return buildTranscriptRunRowTrailingGaps({
        items,
        orientation: 'standard',
        getMessageById: (id) => MESSAGES[id] ?? null,
        toolRowsAreRuns: true,
        layout: 'desktop',
        space: SPACE,
        ...overrides,
    });
}

describe('buildTranscriptRunRowTrailingGaps', () => {
    it('stacks run rows with no gap and leaves the paragraph gap where the run meets prose', () => {
        const items = [
            messageRow('thinking'),
            groupRow('tool-group-header', 'g1'),
            groupRow('tool-group-footer', 'g1'),
            messageRow('tool'),
            messageRow('reply'),
        ];
        const gaps = gapsFor(items);
        expect(gaps.get('g1#header')).toBe(0);
        expect(gaps.get('g1#footer')).toBe(0);
        expect(gaps.get('msg:tool')).toBe(16);
        // Thinking and prose draw their own action band; the list decides no space for them.
        expect(gaps.has('msg:thinking')).toBe(false);
        expect(gaps.has('msg:reply')).toBe(false);
    });

    it('uses the phone paragraph gap on a phone and reads the newer neighbour in an inverted list', () => {
        const items = [messageRow('reply'), groupRow('tool-group-footer', 'g1'), groupRow('tool-group-header', 'g1')];
        const gaps = gapsFor(items, { orientation: 'inverted', layout: 'phone' });
        expect(gaps.get('g1#header')).toBe(0);
        expect(gaps.get('g1#footer')).toBe(12);
    });

    it('joins a folded thought to its run: no action band, so no gap before a run row and the paragraph gap before prose', () => {
        const isThinkingFolded = (messageId: string) => messageId === 'thinking';
        const beforeRun = gapsFor([messageRow('thinking'), groupRow('tool-group-header', 'g1')], { isThinkingFolded });
        expect(beforeRun.get('msg:thinking')).toBe(0);
        const beforeProse = gapsFor([messageRow('thinking'), messageRow('reply')], { isThinkingFolded, layout: 'phone' });
        expect(beforeProse.get('msg:thinking')).toBe(12);
        // Opened, the thought draws its action row and keeps the band below it.
        const opened = gapsFor([messageRow('thinking'), groupRow('tool-group-header', 'g1')], { isThinkingFolded: () => false });
        expect(opened.has('msg:thinking')).toBe(false);
    });

    it('folds a thought the same way inside a turn: its turn content follows the one predicate (turns grouping)', () => {
        const isThinkingFolded = createThinkingFoldedPredicate('inline', () => false);
        // A turn's content rows: the thought, then the turn's Tool calls group drawn as one row, then prose.
        const turn = [
            { id: 'thinking', kind: 'message', messageId: 'thinking' },
            { id: 'turn-tools', kind: 'tool_calls' },
            { id: 'reply', kind: 'message', messageId: 'reply' },
        ];
        const gaps = gapsFor(turn as never, { isThinkingFolded });
        expect(gaps.get('thinking')).toBe(0);
        expect(gaps.get('turn-tools')).toBe(16);
        // Thinking drawn as a tool card, or not controlled by its host, keeps its own band.
        expect(createThinkingFoldedPredicate('tool', () => false)).toBeUndefined();
        expect(gapsFor(turn as never, { isThinkingFolded: createThinkingFoldedPredicate('inline', () => true) }).has('thinking')).toBe(false);
    });

    it('puts prose directly under an open plan step header at s4; a folded step meets prose with the paragraph gap', () => {
        const step = (expanded: boolean) => ({ id: 'step', kind: 'transcript-plan-step', expanded });
        expect(gapsFor([step(true), messageRow('reply')] as never, { layout: 'phone' }).get('step')).toBe(4);
        expect(gapsFor([step(true), messageRow('reply')] as never).get('step')).toBe(4);
        expect(gapsFor([step(false), messageRow('reply')] as never, { layout: 'phone' }).get('step')).toBe(12);
        expect(gapsFor([step(true), messageRow('tool')] as never).get('step')).toBe(0);
    });

    it('leaves tool cards out of the run outside the activity feed', () => {
        const gaps = gapsFor([messageRow('tool'), messageRow('reply')], { toolRowsAreRuns: false });
        expect(gaps.size).toBe(0);
    });
});

describe('buildTranscriptFoldBodyHeaders', () => {
    const step = (id: string, expanded: boolean, memberMessageIds: string[]) =>
        ({ id, kind: 'transcript-plan-step', stepId: id, expanded, memberMessageIds });

    it('puts the rows an open plan step holds in its body, and no row of a folded step or outside the step', () => {
        const items = [
            messageRow('intro'),
            step('s1', false, ['x']),
            step('s2', true, ['thinking', 'a', 'b', 'reply']),
            messageRow('thinking'),
            groupRow('tool-group-header', 'g1'),
            { kind: 'tool-group-tool', id: 'msg:a', groupId: 'g1', toolMessageId: 'a', toolMessageIds: ['a', 'b'] },
            groupRow('tool-group-footer', 'g1'),
            messageRow('reply'),
            messageRow('after'),
        ];
        expect([...buildTranscriptFoldBodyHeaders(items as never)].map(([rowId, header]) => [rowId, header.id]).sort())
            .toEqual(['g1#footer', 'g1#header', 'msg:a', 'msg:reply', 'msg:thinking'].map(rowId => [rowId, 's2']));
    });

    it('has no body rows without an open step', () => {
        expect(buildTranscriptFoldBodyHeaders([messageRow('reply'), step('s1', false, ['reply'])] as never).size).toBe(0);
    });
});
