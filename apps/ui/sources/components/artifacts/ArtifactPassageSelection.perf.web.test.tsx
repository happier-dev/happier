// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { View } from 'react-native';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';

const projectionStats = vi.hoisted(() => ({ calls: 0 }));

vi.mock('@/components/markdown/rendering/markdownFindProjection', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/markdown/rendering/markdownFindProjection')>();
    return {
        ...actual,
        projectMarkdownFindText: ((markdown: string) => {
            projectionStats.calls += 1;
            return actual.projectMarkdownFindText(markdown);
        }) as typeof actual.projectMarkdownFindText,
    };
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

const { ArtifactPassageSelection } = await import('./ArtifactPassageSelection');

function build50KbDocWithPassages(passageCount: number): {
    markdown: string;
    rendered: string;
    passages: Array<{ id: string; location: { state: 'exact'; range: { start: number; end: number } } }>;
} {
    const paragraphs: string[] = [];
    const renderedParts: string[] = [];
    const passages: Array<{ id: string; location: { state: 'exact'; range: { start: number; end: number } } }> = [];
    let offset = 0;

    for (let i = 0; i < 200; i += 1) {
        const token = `passage-anchor-${i}`;
        const para = `Paragraph ${i}: Detailed technical specification covering **${token}** and streaming invariants across devices so every client converges predictably without redundant parsing.`;
        const renderedPara = `Paragraph ${i}: Detailed technical specification covering ${token} and streaming invariants across devices so every client converges predictably without redundant parsing.`;
        if (i < passageCount) {
            const relStart = para.indexOf(token);
            passages.push({
                id: `thread-${i}`,
                location: {
                    state: 'exact',
                    range: { start: offset + relStart, end: offset + relStart + token.length },
                },
            });
        }
        paragraphs.push(para);
        renderedParts.push(renderedPara);
        offset += para.length + 2; // '\n\n'
    }

    return {
        markdown: paragraphs.join('\n\n'),
        rendered: renderedParts.join(''),
        passages,
    };
}

let home: Awaited<ReturnType<typeof activateStorageAccountScope>> | null = null;
let body: HTMLDivElement;
let frames: Map<number, FrameRequestCallback>;

beforeEach(async () => {
    home = await activateStorageAccountScope({ serverId: 'home', accountId: 'alice' });
    body = document.createElement('div');
    document.body.append(body);
    let nextFrame = 0;
    frames = new Map();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        frames.set(++nextFrame, callback);
        return nextFrame;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    vi.spyOn(body, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 50, 600, 3000));
    Object.defineProperty(Range.prototype, 'getClientRects', {
        configurable: true,
        value: function (this: Range) {
            return [new DOMRect(100 + this.startOffset, 50 + 20, Math.max(8, (this.endOffset - this.startOffset) * 4), 18)];
        },
    });
});

afterEach(() => {
    standardCleanup();
    document.getSelection()?.removeAllRanges();
    home?.dispose();
    home = null;
    body.remove();
    Reflect.deleteProperty(Range.prototype, 'getClientRects');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('ArtifactPassageSelection 50 KB Doc passage & selection cost contracts', () => {
    it('does no card work for 200 existing findings on an unrelated rerender', async () => {
        const { markdown, passages } = build50KbDocWithPassages(200);
        const renderCard = vi.fn((id: string) => <View testID={`card:${id}`} />);
        const margin = { passages: passages.map(passage => ({ ...passage, inline: true })),
            focusedId: null, onFocus: vi.fn(), onOpen: vi.fn(), renderCard };
        const layout = (headerVersion: number) => <ArtifactPassageSelection artifactId="large-doc" markdown={markdown}
            revision={{ headerVersion, bodyVersion: 1 }} margin={margin} />;
        const screen = await renderScreen(layout(1), { createNodeMock: () => body });
        try {
            expect(screen.findHostByTestId('card:thread-199')).not.toBeNull();
            expect(renderCard.mock.calls.length).toBeGreaterThanOrEqual(200);
            renderCard.mockClear();
            await screen.update(layout(1));
            expect(screen.findHostByTestId('card:thread-199')).not.toBeNull();
            expect(renderCard).not.toHaveBeenCalled();
        } finally { await screen.unmount(); }
    });

    it('projects Markdown once and walks DOM text nodes once for 50 passage marks on a ~40 KB Doc (50x reduction)', async () => {
        const { markdown, rendered, passages } = build50KbDocWithPassages(50);
        expect(markdown.length).toBeGreaterThan(35_000);
        // Populate body with realistic multi-node paragraph DOM (200 <p> elements).
        for (let i = 0; i < 200; i += 1) {
            const p = document.createElement('p');
            const token = `passage-anchor-${i}`;
            p.textContent = `Paragraph ${i}: Detailed technical specification covering ${token} and streaming invariants across devices so every client converges predictably without redundant parsing.`;
            body.appendChild(p);
        }
        expect(body.textContent).toBe(rendered);

        projectionStats.calls = 0;
        const treeWalkerSpy = vi.spyOn(document, 'createTreeWalker');

        const screen = await renderScreen(
            <ArtifactPassageSelection
                artifactId="large-doc"
                markdown={markdown}
                revision={{ headerVersion: 1, bodyVersion: 1 }}
                margin={{
                    passages,
                    focusedId: null,
                    onFocus: vi.fn(),
                    onOpen: vi.fn(),
                    renderCard: (id) => <View testID={`card:${id}`} />,
                }}
            />,
            { createNodeMock: () => body },
        );

        await act(async () => {
            screen.findAllByType('View').find((node) => typeof node.props.onLayout === 'function')!.props.onLayout({
                nativeEvent: { layout: { width: 1000, height: 3000, x: 0, y: 0 } },
            });
        });
        await act(async () => {
            const pending = [...frames.values()];
            frames.clear();
            pending.forEach((cb) => cb(0));
        });

        // All 50 passage marks must be rendered accurately.
        expect(screen.findAllHostsByTestId('artifact:passage-mark:thread-0')).toHaveLength(1);
        expect(screen.findAllHostsByTestId('artifact:passage-mark:thread-49')).toHaveLength(1);

        // Cost contract: 50 passages must project Markdown AT MOST 1 time (not 50!)
        // and traverse the DOM text nodes AT MOST 1 time (not 50!).
        expect(projectionStats.calls).toBe(1);
        expect(treeWalkerSpy).toHaveBeenCalledTimes(1);

        // Cost contract: 40 drag selectionchange events on the same Doc reuse the cached projection (0 new parses!).
        projectionStats.calls = 0;
        const firstTextNode = body.firstChild!.firstChild!;
        for (let step = 0; step < 40; step += 1) {
            const range = document.createRange();
            range.setStart(firstTextNode, 0);
            range.setEnd(firstTextNode, Math.min(firstTextNode.textContent!.length, 10 + step));
            const selection = document.getSelection()!;
            selection.removeAllRanges();
            selection.addRange(range);
            await act(async () => {
                document.dispatchEvent(new Event('selectionchange'));
            });
        }
        expect(projectionStats.calls).toBe(0);
    });
});
