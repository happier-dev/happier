import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import renderer from 'react-test-renderer';
import { makeToolViewProps } from '@/dev/testkit';
import { expectListSummary, makeCompletedTool } from '../core/listView.testHelpers';
import { renderScreen } from '@/dev/testkit';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../../shell/presentation/ToolSectionView', () => ({
    ToolSectionView: ({ children }: any) => React.createElement(React.Fragment, null, children),
}));

describe('GrepView', () => {
    it('renders Grok match locations and excerpts and makes them available to transcript Find', async () => {
        const { normalizeGrepResult } = await import('../../../../../../cli/src/agent/tools/normalization/families/search');
        const { normalizeToolCallForRendering } = await import('@happier-dev/session-core/tools');
        const { GrepView, projectGrepDisplayText } = await import('./GrepView');

        const result = normalizeGrepResult({
            type: 'GrepSearch',
            stdout: [102, 111, 111, 10],
            file_matches: [
                { path: '/repo/example.ts', matches: [
                    { line_number: 3, content: 'foo' },
                    { line_number: 8, content: 'foo again' },
                ] },
                { path: '/repo/other.ts', matches: [{ line_number: 2, content: 'another foo' }] },
            ],
        });
        const tool = normalizeToolCallForRendering(makeCompletedTool('Grep', { pattern: 'foo' }, result));
        const { tree } = await renderScreen(React.createElement(GrepView, makeToolViewProps(tool)));

        expectListSummary({
            tree,
            visibleValues: ['/repo/example.ts:3', 'foo', '/repo/example.ts:8', 'foo again', '/repo/other.ts:2', 'another foo'],
        });
        expect(projectGrepDisplayText(tool).map((block) => block.text)).toEqual([
            '/repo/example.ts:3', 'foo',
            '/repo/example.ts:8', 'foo again',
            '/repo/other.ts:2', 'another foo',
        ]);
    });

    it('shows a compact subset of matches by default', async () => {
        const { GrepView } = await import('./GrepView');

        const matches = Array.from({ length: 10 }, (_, i) => ({ excerpt: `match-${i}` }));
        const tool = makeCompletedTool('Grep', { pattern: 'test' }, { matches });

        let tree!: renderer.ReactTestRenderer;
        tree = (await renderScreen(React.createElement(GrepView, makeToolViewProps(tool)))).tree;

        expectListSummary({
            tree,
            visibleValues: ['match-0', 'match-5'],
            hiddenValues: ['match-6'],
            moreLabel: '+4 more',
        });
    });

    it('expands to show more matches when detailLevel=full', async () => {
        const { GrepView } = await import('./GrepView');

        const matches = Array.from({ length: 10 }, (_, i) => ({ excerpt: `match-${i}` }));
        const tool = makeCompletedTool('Grep', { pattern: 'test' }, { matches });

        let tree!: renderer.ReactTestRenderer;
        tree = (await renderScreen(React.createElement(GrepView, makeToolViewProps(tool, { detailLevel: 'full' })))).tree;

        expectListSummary({
            tree,
            visibleValues: ['match-0', 'match-9'],
            hiddenValues: ['+4 more'],
        });
    });
});
