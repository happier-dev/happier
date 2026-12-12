// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';

import { getVitestNodeBuiltin } from '@/dev/vitestNodeBuiltins';
import { sanitizeEnrichedMarkdownLinkTargets } from './enrichedMarkdownLinkHandling';
import { preprocessStreamingMarkdown } from '../streaming/preprocessStreamingMarkdown';

declare global {
    // eslint-disable-next-line no-var
    var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const REVEAL_SELECTOR = '[data-happier-enriched-markdown-reveal="text"]';
const LINK_LABEL = 'zlink-006';
const { resolve } = getVitestNodeBuiltin<{
    resolve: (...paths: string[]) => string;
}>('node:path');
const { pathToFileURL } = getVitestNodeBuiltin<{
    pathToFileURL: (path: string) => URL;
}>('node:url');

type WebEnrichedMarkdownTextModule = Readonly<{
    EnrichedMarkdownText: React.ComponentType<{
        markdown: string;
        streamingAnimation?: boolean;
    }>;
}>;

type WebParseMarkdownModule = Readonly<{
    preloadMarkdownRuntime: () => Promise<void>;
}>;

// This suite runs under jsdom (a real DOM is the whole point), where `import.meta.url`
// is an http: document URL the ESM loader refuses. Resolve the patched package from the
// Vitest project root instead, exactly as `vitest.config.ts` resolves its own aliases.
function patchedPackageModuleUrl(relativePath: string): string {
    return pathToFileURL(
        resolve(process.cwd(), 'node_modules/react-native-enriched-markdown', relativePath),
    ).href;
}

async function loadPatchedWebEnrichedMarkdownText(): Promise<WebEnrichedMarkdownTextModule> {
    const moduleUrl = patchedPackageModuleUrl('src/web/EnrichedMarkdownText.tsx');
    return import(/* @vite-ignore */ moduleUrl) as Promise<WebEnrichedMarkdownTextModule>;
}

async function loadPatchedWebParseMarkdown(): Promise<WebParseMarkdownModule> {
    const moduleUrl = patchedPackageModuleUrl('src/web/parseMarkdown.ts');
    return import(/* @vite-ignore */ moduleUrl) as Promise<WebParseMarkdownModule>;
}

/**
 * The exact transform chain a streaming transcript run renders through:
 * `MarkdownViewRenderer` repairs the streamed source, then
 * `EnrichedMarkdownTextAdapter` sanitizes link targets before the package parses it.
 */
function renderedMarkdownFor(streamedChunk: string): string {
    return sanitizeEnrichedMarkdownLinkTargets(preprocessStreamingMarkdown(streamedChunk));
}

function collectRevealSpanInserts(records: readonly MutationRecord[], into: string[]): void {
    for (const record of records) {
        record.addedNodes.forEach((node) => {
            if (!(node instanceof HTMLElement)) return;
            if (node.matches(REVEAL_SELECTOR)) into.push(node.textContent ?? '');
            node.querySelectorAll(REVEAL_SELECTOR).forEach((element) => {
                into.push(element.textContent ?? '');
            });
        });
    }
}

describe('EnrichedMarkdownText — inline links', () => {
    it('links bare development URLs in prose and emphasis without consuming punctuation', async () => {
        const parser = await loadPatchedWebParseMarkdown();
        await parser.preloadMarkdownRuntime();
        const { EnrichedMarkdownText } = await loadPatchedWebEnrichedMarkdownText();
        const globalWithReact = globalThis as typeof globalThis & { React?: typeof React };
        globalWithReact.React = React;

        const container = document.createElement('div');
        const root = createRoot(container);
        const markdown = [
            'Open http://localhost:8766.',
            'Open **http://example.test:8766**.',
            'Open (*https://devbox:8443/path?q=1#tab*).',
            'Open www.example.com:8080/path.',
            'Keep `curl http://localhost:8766`, www.localhost, and http://localhost:invalid literal.',
        ].join('\n\n');

        try {
            await act(async () => {
                root.render(<EnrichedMarkdownText markdown={renderedMarkdownFor(markdown)} />);
            });

            expect(Array.from(container.querySelectorAll('a'), (link) => ({
                href: link.getAttribute('href'),
                text: link.textContent,
                parentTag: link.parentElement?.tagName,
            }))).toEqual([
                { href: 'http://localhost:8766', text: 'http://localhost:8766', parentTag: 'P' },
                { href: 'http://example.test:8766', text: 'http://example.test:8766', parentTag: 'STRONG' },
                { href: 'https://devbox:8443/path?q=1#tab', text: 'https://devbox:8443/path?q=1#tab', parentTag: 'EM' },
                { href: 'http://www.example.com:8080/path', text: 'www.example.com:8080/path', parentTag: 'P' },
            ]);
            expect(container.querySelector('code')?.textContent).toBe('curl http://localhost:8766');
        } finally {
            await act(async () => { root.unmount(); });
        }
    });

    it('links only whole inline code URLs and preserves explicit link destinations', async () => {
        const parser = await loadPatchedWebParseMarkdown();
        await parser.preloadMarkdownRuntime();
        const { EnrichedMarkdownText } = await loadPatchedWebEnrichedMarkdownText();
        (globalThis as typeof globalThis & { React?: typeof React }).React = React;
        const container = document.createElement('div');
        const root = createRoot(container);
        const markdown = [
            'Open `http://localhost:5173`, **``www.example.com/report.,``**, or `mailto:dev@example.com`.',
            '`https://example.com/a_(b)?items[0]=1&copy;=2` and [`https://example.com`](https://happier.dev).',
            'Keep `curl https://example.com`, `javascript:alert(1)`, and `ftp://example.com` literal.',
            '> ~~~text\n> `https://example.com`\n> ~~~',
        ].join('\n\n');

        try {
            await act(async () => {
                root.render(<EnrichedMarkdownText markdown={renderedMarkdownFor(markdown)} />);
            });
            expect(Array.from(container.querySelectorAll('a > code'), (code) => [
                code.textContent, code.parentElement?.getAttribute('href'),
            ])).toEqual([
                ['http://localhost:5173', 'http://localhost:5173'],
                ['www.example.com/report.,', 'https://www.example.com/report'],
                ['mailto:dev@example.com', 'mailto:dev@example.com'],
                ['https://example.com/a_(b)?items[0]=1&copy;=2', 'https://example.com/a_(b)?items[0]=1&copy;=2'],
                ['https://example.com', 'https://happier.dev'],
            ]);
            expect(Array.from(container.querySelectorAll('code:not(a > code)'), (code) => code.textContent)).toEqual([
                'curl https://example.com', 'javascript:alert(1)', 'ftp://example.com', '`https://example.com`\n',
            ]);
        } finally {
            await act(async () => { root.unmount(); });
        }
    });

    it('inserts the reveal span for a link label exactly once across the link completing', async () => {
        // MEASURED on real Codex streams: 12/12 inline link labels were inserted as a
        // reveal span twice — legible plain text, one blank painted frame, then a re-fade
        // from opacity 0 as a link. 0/38 bold tokens ever did, because `**` is closed
        // eagerly by the streaming repair while a link's URL is unknowable until `)`.
        // This test counts the same thing the live DOM instrument counted: how many times
        // a reveal span carrying the label enters the document.
        const parser = await loadPatchedWebParseMarkdown();
        await parser.preloadMarkdownRuntime();
        const { EnrichedMarkdownText } = await loadPatchedWebEnrichedMarkdownText();
        const globalWithReact = globalThis as typeof globalThis & { React?: typeof React };
        globalWithReact.React = React;

        const container = document.createElement('div');
        document.body.appendChild(container);
        const inserts: string[] = [];
        const observer = new MutationObserver((records) => collectRevealSpanInserts(records, inserts));
        observer.observe(container, { childList: true, subtree: true });
        const root = createRoot(container);

        const paintChunk = async (streamedChunk: string) => {
            await act(async () => {
                root.render(
                    <EnrichedMarkdownText markdown={renderedMarkdownFor(streamedChunk)} streamingAnimation />,
                );
            });
            // Records already delivered to the callback are drained from the queue; this
            // picks up anything still pending when the render settled.
            collectRevealSpanInserts(observer.takeRecords(), inserts);
        };

        const settled = 'Streamed intro already on screen.';
        await paintChunk(settled);
        await paintChunk(`${settled} See [${LINK_LABEL}](https://exa`);

        const insertsAfterLabelArrived = inserts.filter((text) => text === LINK_LABEL).length;
        // The label must animate in when it arrives. Suppressing or delaying the reveal
        // until the URL completes would hide the defect instead of removing it.
        expect(insertsAfterLabelArrived).toBe(1);

        await paintChunk(`${settled} See [${LINK_LABEL}](https://example.com/docs) and more.`);

        expect(inserts.filter((text) => text === LINK_LABEL).length).toBe(1);
        expect(container.querySelector('a')?.getAttribute('href')).toBe('https://example.com/docs');

        await act(async () => {
            root.unmount();
        });
        observer.disconnect();
        container.remove();
    });
});
