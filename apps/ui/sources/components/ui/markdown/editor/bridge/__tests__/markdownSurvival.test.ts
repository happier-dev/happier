/** @vitest-environment jsdom */
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import type { Editor } from '@tiptap/core';
import { parseMarkdown } from 'react-native-enriched-markdown/src/web/parseMarkdown';
import type { ASTNode } from 'react-native-enriched-markdown/src/web/types';
import { describe, expect, it, vi } from 'vitest';

import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { resolveEnrichedMarkdownMd4cFlags } from '@/components/markdown/enriched/enrichedMarkdownConstants';

import type { MarkdownEditorSurfaceRef } from '../../MarkdownEditor';
import { extractFrontMatter, reattachFrontMatter } from '../../core/eligibility/markdownFrontmatter';
import { evaluateMarkdownRichEligibility, RICH_MARKDOWN_MAX_BYTES, RICH_MARKDOWN_HTML_ROUND_TRIP_MAX_BYTES } from '../../core/eligibility/markdownRichEligibility';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getRichMarkdownRoundTripOutput } from '../../core/tiptap/markdownRoundTrip.web';
import type { TiptapWebViewApi } from '../tiptapWebViewEntry';

const TIPTAP_WEBVIEW_BUNDLE_JS = readFileSync(resolve(__dirname, '../tiptapWebViewBundle.generated.bundle'), 'utf8');

vi.mock('react-native', async () => import('react-native-web'));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

installHomeGovernanceBoundaries(createHomeGovernanceHarness());
const { TiptapEditorSurface } = await import('../../surfaces/TiptapEditorSurface.web');

const editable = 'Status is draft.';
const edited = 'Status is ready.';
// A: exact bytes after the unrelated edit. B: equivalent rendered structure.
// C: changed rendered structure; a file with this fixture must open in Raw.
const cases: ReadonlyArray<readonly [name: string, outcome: 'A' | 'B' | 'C', markdown: string, expected?: string]> = [
    ['task list', 'B', '- [ ] Install\n- [x] Configure'],
    ['nested bullets', 'B', '- Setup\n  - Linux\n    - Debian\n- Run'],
    ['ordered list starting at 3', 'B', '3. Prepare\n4. Install'],
    ['ordered list with closing parenthesis', 'B', '1) Prepare\n2) Install'],
    ['mixed lists', 'B', '- Setup\n  1. Prepare\n  2. Install\n- Run\n\n1. Confirm\n   - Check'],
    ['task siblings inside an ordered list', 'C', '1. Prepare\n2. Verify:\n   - [x] Environment\n   - [ ] Permissions'],
    ['loose list', 'C', '- Setup\n\n- Run'],
    ['tight list', 'B', '- Setup\n- Run'],
    ['code inside a list', 'C', '- Run this:\n\n  ```sh\n  pnpm test\n  ```\n\n- Read the output.'],
    ['hard break with two spaces', 'A', 'First line  \nSecond line'],
    ['hard break with backslash', 'B', 'First line\\\nSecond line'],
    ['soft break', 'C', 'A long sentence\nwrapped in source.'],
    ['heading 4', 'B', '#### Details'],
    ['heading 5', 'B', '##### Details'],
    ['heading 6', 'B', '###### Details'],
    ['setext heading 1', 'B', 'Overview\n========'],
    ['setext heading 2', 'B', 'Overview\n--------'],
    ['front matter', 'B', '---\ntitle: "Install"\nowner: docs\n---\n\n{{edit}}\n\n# Install'],
    ['HTML comment', 'A', 'Before <!-- hidden note --> after.\n\n<!-- maintainer note -->\n\nDone.'],
    ['footnote', 'B', 'Install once.[^setup]\n\n[^setup]: See the installation guide.'],
    ['reference link', 'B', 'Read [the guide][setup].\n\n[setup]: https://example.test/guide "Install"'],
    ['reference definition in list', 'C', 'Read [the guide][setup].\n\n- Setup\n\n  [setup]: https://example.test/guide'],
    ['reference definition in quote', 'C', 'Read [the guide][setup].\n\n> [setup]: https://example.test/guide'],
    ['angle autolink', 'B', 'Read <https://example.test/guide>.'],
    ['bare URL', 'B', 'Read https://example.test/guide.'],
    ['link with title', 'A', 'Read [the guide](https://example.test/guide "Install").'],
    ['link with brackets', 'B', 'Read [the [setup] guide](https://example.test/guide).'],
    ['escaped punctuation', 'B', 'Literal \\*stars\\*, \\_underscores\\_, \\#hash and \\|pipe.'],
    ['named entity', 'C', 'Keep&nbsp;these together.'],
    ['star emphasis', 'A', 'Use *these* and **those**.'],
    ['underscore emphasis', 'B', 'Use _these_ and __those__.'],
    ['nested emphasis', 'B', 'Use **very _careful_ instructions**.'],
    ['strikethrough', 'A', 'Install ~~globally~~ locally.'],
    ['quote with paragraphs', 'B', '> First paragraph.\n>\n> Second paragraph.'],
    ['nested quote', 'B', '> Outer quote.\n>\n> > Inner quote.'],
    ['tilde code fence', 'B', '~~~sh\npnpm test\n~~~'],
    ['four-character code fence', 'B', '````markdown\n```sh\npnpm test\n```\n````'],
    ['indented code', 'B', '    pnpm test\n    pnpm build'],
    ['star horizontal rule', 'B', 'Above.\n\n***\n\nBelow.'],
    ['dash horizontal rule', 'A', 'Above.\n\n---\n\nBelow.'],
    ['dollar math', 'C', 'Use $x_i + y_i$ and $a*b*c$.'],
    ['emoji', 'A', 'Build passed ✅.'],
    ['Windows line endings', 'A', '{{edit}}\r\n\r\n# Setup\r\n\r\nRun the installer.\r\n'],
    ['consecutive blank lines', 'A', 'Before.\n\n\n\nAfter.'],
    ['no final newline', 'A', '# Setup\n\nRun the installer.'],
    ['final newline', 'A', '# Setup\n\nRun the installer.\n'],
    ['two final newlines', 'A', '# Setup\n\nRun the installer.\n\n'],
    ['CRLF without a final newline', 'A', '{{edit}}\r\n\r\nRun the installer.'],
    ['list and final newline', 'A', '- Setup\n- Run\n'],
    ['list without a final newline', 'A', '- Setup\n- Run'],
    ['heading 4 and final newline', 'A', '#### Details\n'],
    ['code fence and final newline', 'A', '```sh\npnpm test\n```\n'],
    ['mixed line endings keep the serializer body and source tail', 'A', '{{edit}}\r\n\r\nFirst.\n\nLast.\r\n', '{{edit}}\n\nFirst.\n\nLast.\r\n'],
    ['very long line', 'A', 'Option '.repeat(4000) + 'end.'],
    ['list item with paragraphs', 'B', '- First paragraph.\n\n  Second paragraph in the same item.\n\n- Another item.'],
    ['wiki link', 'B', 'Read [[Installation Guide]].'],
    ['GitHub alert', 'C', '> [!NOTE]\n> Keep the configuration file.'],
    ['README', 'C', '# Setup Kit\n\n{{edit}}\n\n## Install\n\n1. Run [the installer](https://example.test/install "Installer").\n2. Verify:\n   - [x] Environment\n   - [ ] Permissions\n\n> [!NOTE]\n> Run *locally* first.\n\n~~~sh\npnpm test\n~~~\n'],
];

function mountedEditor(root: HTMLElement) {
    // Tiptap attaches its mounted Editor to the contenteditable DOM element.
    const element = root.querySelector<HTMLElement & { editor?: Editor }>('.tiptap');
    const editor = element?.editor;
    if (!editor) throw new Error('Tiptap editor did not mount');
    return editor;
}

function editUnrelatedParagraph(editor: Editor, time = Date.now()) {
    let position: number | undefined;
    editor.state.doc.forEach((node, offset) => {
        if (node.type.name === 'paragraph' && node.textContent === editable) position = offset + 1;
    });
    if (position === undefined) throw new Error('The unrelated paragraph was not seeded');
    const from = position + 'Status is '.length;
    editor.view.dispatch(editor.state.tr.insertText('ready', from, from + 'draft'.length).setTime(time));
}

type ExerciseSurface<T> = (surface: {
    editor: Editor;
    read: () => Promise<string>;
    replace: (edit: Parameters<NonNullable<MarkdownEditorSurfaceRef['replaceDocumentIfCurrent']>>[0]) => Promise<unknown>;
    undo: () => Promise<void>;
    echo: (value: string) => Promise<void>;
    lastChange: () => string | undefined;
}) => Promise<T>;

async function withWebSurface<T>(body: string, exercise: ExerciseSurface<T>): Promise<T> {
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const ref = React.createRef<MarkdownEditorSurfaceRef>();
    const onChange = vi.fn<(markdown: string) => void>();
    const render = (value: string) => React.act(async () => {
        root.render(React.createElement(TiptapEditorSurface, { ref, resetKey: 'survival', value, onChange }));
    });
    try {
        await render(body);
        const surface = ref.current;
        if (!surface?.replaceDocumentIfCurrent || !surface.runTextCommand) throw new Error('Web surface did not mount');
        const { replaceDocumentIfCurrent, runTextCommand } = surface;
        return await exercise({
            editor: mountedEditor(container),
            read: async () => {
                await React.act(async () => { await surface.flushPendingChange(); });
                return surface.getValue();
            },
            replace: async (edit) => {
                let result: Awaited<ReturnType<typeof replaceDocumentIfCurrent>> | undefined;
                await React.act(async () => { result = await replaceDocumentIfCurrent(edit); });
                if (!result) throw new Error('Web surface did not return a replacement result');
                return result;
            },
            undo: async () => { await React.act(async () => { runTextCommand('undo'); }); },
            echo: async (value) => { await render(value); },
            lastChange: () => onChange.mock.lastCall?.[0],
        });
    } finally {
        await React.act(async () => { root.unmount(); });
        container.remove();
    }
}

async function withNativeSurface<T>(api: TiptapWebViewApi, body: string, exercise: ExerciseSurface<T>): Promise<T> {
    const root = document.body.appendChild(document.createElement('div'));
    const messages: Array<{ type: string; payload?: unknown }> = [];
    const runtime = api.createRuntime({
        root,
        config: { readOnly: false, changeDebounceMs: 0 },
        postEnvelope: (message) => messages.push(message),
    });
    const requestDoc = (replacement?: Parameters<NonNullable<MarkdownEditorSurfaceRef['replaceDocumentIfCurrent']>>[0]) => {
        const requestId = String(messages.length);
        runtime.onEnvelope({ v: 1, type: 'requestDoc', payload: { requestId, replacement } });
        const payload = messages.filter(({ type }) => type === 'docSnapshot').at(-1)?.payload;
        if (typeof payload !== 'object' || !payload || !('requestId' in payload) || payload.requestId !== requestId
            || !('doc' in payload) || typeof payload.doc !== 'string') throw new Error('WebView did not return a document snapshot');
        return { doc: payload.doc, replacement: 'replacement' in payload ? payload.replacement : undefined };
    };
    try {
        runtime.onEnvelope({ v: 1, type: 'init', payload: { doc: body } });
        return await exercise({
            editor: mountedEditor(root),
            read: async () => requestDoc().doc,
            replace: async (edit) => {
                const result = requestDoc(edit).replacement;
                if (!result) throw new Error('WebView did not return a replacement result');
                return result;
            },
            undo: async () => { runtime.onEnvelope({ v: 1, type: 'text.command', payload: { command: 'undo' } }); },
            echo: async (doc) => { runtime.onEnvelope({ v: 1, type: 'setDoc', payload: { doc } }); },
            lastChange: () => {
                const payload = messages.filter(({ type }) => type === 'docChanged').at(-1)?.payload;
                return typeof payload === 'object' && payload && 'doc' in payload && typeof payload.doc === 'string'
                    ? payload.doc : undefined;
            },
        });
    } finally {
        runtime.destroy();
        root.remove();
    }
}

// The code fence delimiter is source notation. Keep all other attributes,
// including the code language, and retain every child, mark, break and target.
function renderedStructure(node: ASTNode): ASTNode {
    const { attributes, children, ...rest } = node;
    const visibleAttributes = attributes && { ...attributes };
    if (node.type === 'CodeBlock' && visibleAttributes) delete visibleAttributes.fenceChar;
    return {
        ...rest,
        ...(visibleAttributes && Object.keys(visibleAttributes).length > 0 ? { attributes: visibleAttributes } : {}),
        ...(children ? { children: children.map(renderedStructure) } : {}),
    };
}

async function rendered(markdown: string) {
    return renderedStructure(await parseMarkdown(extractFrontMatter(markdown).body, resolveEnrichedMarkdownMd4cFlags(false)));
}

function loadGeneratedWebView(): TiptapWebViewApi {
    const previous = globalThis.HAPPIER_TIPTAP_WEBVIEW;
    try {
        new Function(TIPTAP_WEBVIEW_BUNDLE_JS)();
        const api = globalThis.HAPPIER_TIPTAP_WEBVIEW;
        if (!api) throw new Error('Generated TipTap WebView did not register its API');
        return api;
    } finally {
        globalThis.HAPPIER_TIPTAP_WEBVIEW = previous;
    }
}

const nativeApi = loadGeneratedWebView();
const platforms = [
    { name: 'web', withSurface: withWebSurface, htmlRoundTrip: getRichMarkdownRoundTripOutput },
    { name: 'native bundle', withSurface: <T,>(body: string, exercise: ExerciseSurface<T>) => withNativeSurface(nativeApi, body, exercise), htmlRoundTrip: undefined },
];

describe.each(platforms)('rich Markdown ($name)', ({ withSurface, htmlRoundTrip }) => {
    it.each(cases)('%s [%s]', async (_name, outcome, fixture, expectedFixture) => {
        const original = fixture!.includes('{{edit}}') ? fixture!.replace('{{edit}}', editable) : editable + '\n\n' + fixture;
        const expected = expectedFixture?.replace('{{edit}}', edited) ?? original.replace(editable, edited);
        const { frontmatter, body } = extractFrontMatter(original);
        const { before, after } = await withSurface(body, async ({ editor, read, lastChange }) => {
            const before = await read();
            expect(lastChange()).toBeUndefined();
            await React.act(async () => { editUnrelatedParagraph(editor); });
            return { before, after: await read() };
        });
        expect(reattachFrontMatter(frontmatter, before)).toBe(original);

        const actual = reattachFrontMatter(frontmatter, after);
        expect(actual).toContain(edited);
        if (outcome === 'A') {
            expect(actual).toBe(expected);
            return;
        }

        const actualStructure = await rendered(actual);
        const expectedStructure = await rendered(expected);
        if (outcome === 'B') {
            expect(actualStructure).toEqual(expectedStructure);
            return;
        }

        // Prove the fixture exercises a loss before requiring the admission gate to catch it.
        expect(actualStructure).not.toEqual(expectedStructure);
        expect(evaluateMarkdownRichEligibility(original, {
            language: 'markdown',
            maxBytes: RICH_MARKDOWN_MAX_BYTES,
            htmlRoundTripMaxBytes: RICH_MARKDOWN_HTML_ROUND_TRIP_MAX_BYTES,
            ...(htmlRoundTrip ? { htmlRoundTrip } : {}),
        })).toMatchObject({ eligible: false });
    });

    const listDocument = editable + '\n\n- Setup\n- Run\n';

    it('replaces against the published text of an edited list document', async () => {
        await withSurface(listDocument, async ({ editor, read, replace, lastChange }) => {
            await React.act(async () => { editUnrelatedParagraph(editor); });
            const expectedText = listDocument.replace(editable, edited);
            const replacement = expectedText.replace('Setup', 'Prepare');

            const after = await read();
            await vi.waitFor(() => expect(lastChange()).toBe(after));
            expect(await replace({ expectedText, replacement })).toEqual({ ok: true, before: expectedText, after: replacement });
            expect(await read()).toBe(replacement);
        });
    });

    it('returns to the exact source after undo without losing editor history on echo', async () => {
        await withSurface(listDocument, async ({ editor, read, echo, undo, lastChange }) => {
            // Keep the user's edit in a separate history group from seeding the editor.
            await React.act(async () => { editUnrelatedParagraph(editor, Date.now() + 1000); });
            const after = await read();
            await vi.waitFor(() => expect(lastChange()).toBe(after));
            await echo(after);
            await undo();
            expect(await read()).toBe(listDocument);
        });
    });

    it('keeps the caret in the trailing empty paragraph when the host echoes the edit', async () => {
        await withSurface(editable + '\n', async ({ editor, read, echo, lastChange }) => {
            await React.act(async () => {
                editUnrelatedParagraph(editor);
                editor.commands.setTextSelection(editor.state.doc.content.size - 1);
                expect(editor.commands.splitBlock()).toBe(true);
            });
            const caret = editor.state.selection.from;
            const after = await read();
            await vi.waitFor(() => expect(lastChange()).toBe(after));
            const paragraph = editor.view.dom.lastElementChild;
            await echo(after);
            expect(editor.view.dom.lastElementChild).toBe(paragraph);
            expect(editor.state.selection.from).toBe(caret);
            expect(editor.state.selection.$from.parent.textContent).toBe('');
            await React.act(async () => { editor.commands.insertContent('Next'); });
            expect(await read()).toBe(edited + '\n\nNext\n');
        });
    });

    it('reads a new empty document as empty text', async () => {
        await withSurface('', async ({ read, lastChange }) => {
            expect(await read()).toBe('');
            expect(lastChange()).toBeUndefined();
        });
    });

    it('saves an emptied document as empty text', async () => {
        await withSurface(editable + '\n', async ({ editor, read }) => {
            await React.act(async () => { editor.commands.clearContent(); });
            expect(await read()).toBe('');
        });
    });
});
