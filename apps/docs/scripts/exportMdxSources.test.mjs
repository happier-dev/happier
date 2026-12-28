import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { register } from 'fumadocs-mdx/node';
import { JSDOM } from 'jsdom';
import { act, Children } from 'react';
import ts from 'typescript';

import { relocateMdxSources } from './exportMdxSources.mjs';

test('exports Markdown for the homepage, a section, and a child at their public paths', async (t) => {
    const packageRoot = fileURLToPath(new URL('../', import.meta.url));
    const previousDirectory = process.cwd();
    const scratch = await mkdtemp(join(tmpdir(), 'docs-markdown-export-'));
    const outDir = join(scratch, 'out');
    process.chdir(packageRoot);
    t.after(async () => {
        process.chdir(previousDirectory);
        await rm(scratch, { recursive: true, force: true });
    });

    register({ outDir: join(scratch, 'source'), macro: { include: ['src/lib/source.ts'] } });
    const sourceRoot = new URL('../src/', import.meta.url);
    const aliases = registerHooks({
        load(url, context, next) {
            if (!url.startsWith(sourceRoot.href) || !url.endsWith('.tsx')) return next(url, context);
            const { outputText } = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
                compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext },
            });
            return { format: 'module', source: outputText, shortCircuit: true };
        },
        resolve(specifier, context, next) {
            if (specifier.startsWith('@/')) {
                const stem = new URL(specifier.slice(2), sourceRoot).href;
                specifier = existsSync(new URL(`${stem}.tsx`)) ? `${stem}.tsx` : `${stem}.ts`;
            }
            if (specifier === './site' && context.parentURL === new URL('lib/site-links.ts', sourceRoot).href) {
                specifier = './site.ts';
            }
            if (specifier === 'next/navigation' || specifier === 'next/link') specifier += '.js';
            return next(specifier, context);
        },
    });
    t.after(() => aliases.deregister());
    const route = await import('../src/app/llms.mdx/docs/[...slug]/route.ts');
    const { getPageMarkdown, source } = await import('../src/lib/source.ts');
    const pages = new Map([
        ['index.mdx', { slug: [], title: 'Happier Docs' }],
        ['agents.mdx', { slug: ['agents'], title: 'Coding agents' }],
        ['agents/claude.mdx', { slug: ['agents', 'claude'], title: 'Claude' }],
    ]);
    // Feed Next's static route responses through the real relocation step.
    for (const { slug } of route.generateStaticParams()) {
        const path = slug.join('/');
        if (!pages.has(path)) continue;
        const response = await route.GET(new Request(`https://docs.example.test/llms.mdx/docs/${path}`), {
            params: Promise.resolve({ slug }),
        });
        assert.equal(response.headers.get('Content-Type'), 'text/markdown');
        const staged = join(outDir, 'llms.mdx', 'docs', path);
        await mkdir(dirname(staged), { recursive: true });
        await writeFile(staged, await response.text());
    }
    await relocateMdxSources({ outDir });

    for (const [path, { slug, title }] of pages) {
        const page = source.getPage(slug);
        assert.ok(page);
        const { url } = getPageMarkdown(page.slugs);
        assert.equal(url, `/${path}`);
        const markdown = await readFile(join(outDir, url.slice(1)), 'utf8');
        assert.equal(markdown.split('\n')[0], `# ${title}`);
    }

    await t.test('copies the exported homepage after a 404 and points Open at the same file', async (t) => {
        const homepage = source.getPage([]);
        assert.ok(homepage);
        const { url } = getPageMarkdown(homepage.slugs);
        const markdown = await readFile(join(outDir, url.slice(1)), 'utf8');
        const browser = new JSDOM('<div id="actions"></div>', { url: 'https://docs.example.test/', pretendToBeVisual: true });
        const copied = [];
        const responses = [
            new Response('<html>Page not found</html>', { status: 404 }),
            new Response(markdown),
        ];
        class TestClipboardItem {
            constructor(data) { this.data = data; }
        }
        Object.defineProperty(browser.window.navigator, 'clipboard', { value: {
            write: async ([item]) => { copied.push(await item.data['text/plain']); },
            writeText: async (content) => { copied.push(content); },
        } });
        const globals = {
            window: browser.window,
            document: browser.window.document,
            navigator: browser.window.navigator,
            Event: browser.window.Event,
            CustomEvent: browser.window.CustomEvent,
            HTMLElement: browser.window.HTMLElement,
            HTMLInputElement: browser.window.HTMLInputElement,
            Element: browser.window.Element,
            Node: browser.window.Node,
            NodeFilter: browser.window.NodeFilter,
            MutationObserver: browser.window.MutationObserver,
            getComputedStyle: browser.window.getComputedStyle.bind(browser.window),
            IS_REACT_ACT_ENVIRONMENT: true,
            ClipboardItem: TestClipboardItem,
        };
        const before = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
        for (const [key, value] of Object.entries(globals)) {
            Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        }
        let root;
        t.after(async () => {
            try {
                if (root) await act(async () => root.unmount());
            } finally {
                for (const [key, descriptor] of before) {
                    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                    else delete globalThis[key];
                }
                browser.window.close();
            }
        });
        t.mock.method(globalThis, 'fetch', async (requested) => {
            assert.equal(requested, url);
            const response = responses.shift();
            assert.ok(response);
            return response;
        });

        const { createRoot } = await import('react-dom/client');
        const { LLMCopyButton } = await import('../src/components/ai/page-actions.tsx');
        const { default: Page } = await import('../src/app/[[...slug]]/page.tsx');
        const home = await Page({ params: Promise.resolve({}) });
        const actionRow = Children.toArray(home.props.children).find(child =>
            Children.toArray(child.props.children).some(control => control.type === LLMCopyButton),
        );
        assert.ok(actionRow);
        root = createRoot(document.getElementById('actions'));
        await act(async () => root.render(actionRow));
        const [copy, open] = document.querySelectorAll('button');

        await act(async () => copy.click());
        assert.deepEqual(copied, []);
        assert.equal(copy.disabled, false);
        await act(async () => copy.click());
        assert.deepEqual(copied, [markdown]);
        await act(async () => copy.click());
        assert.deepEqual(copied, [markdown, markdown]);
        assert.equal(responses.length, 0);

        await act(async () => open.click());
        const links = [...document.querySelectorAll('a')];
        const github = links.find(link => new URL(link.href).hostname === 'github.com');
        assert.ok(github);
        assert.equal(new URL(github.href).pathname, '/happier-dev/happier/blob/main/apps/docs/content/docs/index.mdx');
        const assistants = links.filter(link => link !== github);
        assert.equal(assistants.length, 4);
        for (const link of assistants) {
            assert.ok(new URL(link.href).searchParams.get('q')?.includes(new URL(url, browser.window.location.href).href));
        }
    });
});
