// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { enrichedMarkdownPackageFileUrl } from '@/dev/testkit/harness/enrichedMarkdownPackage';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

async function readListStarts(kind: 'source' | 'emitted', markdown: string): Promise<readonly number[]> {
    const file = (name: string, extension = 'ts') => enrichedMarkdownPackageFileUrl(kind === 'source'
        ? `src/web/${name}.${extension}` : `lib/module/web/${name}.js`);
    const parser = await import(/* @vite-ignore */ file('parseMarkdown')) as { preloadMarkdownRuntime(): Promise<void> };
    await parser.preloadMarkdownRuntime();
    const { EnrichedMarkdownText } = await import(/* @vite-ignore */ file('EnrichedMarkdownText', 'tsx')) as {
        EnrichedMarkdownText: React.ComponentType<{ markdown: string }> };
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
        await act(async () => { root.render(<EnrichedMarkdownText markdown={markdown} />); });
        return [...container.querySelectorAll('ol')].map(list => list.start);
    } finally {
        await act(async () => { root.unmount(); });
    }
}

describe.each(['source', 'emitted'] as const)('the numbers of an ordered list, drawn by the %s web view', kind => {
    it.each([
        { name: 'a message that continues an earlier one', markdown: '3. Third\n4. Fourth', starts: [3] },
        { name: 'a list a code block interrupts', markdown: '1. Install\n\n```sh\nnpm i\n```\n\n2. Run', starts: [1, 2] },
        { name: 'a nested list with its own numbers', markdown: '2. Outer\n\n   5. Inner', starts: [2, 5] },
        { name: 'a list that starts at zero', markdown: '0. Zero\n1. One', starts: [0] },
    ])('keeps them for $name', async ({ markdown, starts }) => {
        expect(await readListStarts(kind, markdown)).toEqual(starts);
    });
});
