import { describe, expect, it } from 'vitest';
import { parseMarkdown as parseEnrichedMarkdown } from 'react-native-enriched-markdown/src/web/parseMarkdown';
import type { ASTNode } from 'react-native-enriched-markdown/src/web/types';

import * as workspaceReferences from '@/utils/workspaceFileReferences/resolveWorkspaceFileReference';
import { normalizeMarkdownLinkUrl, sanitizeEnrichedMarkdownLinkTargets } from './enriched/enrichedMarkdownLinkHandling';
import { parseMarkdownSpans } from './parseMarkdownSpans';

const workspaceFileLinks = { workspaceFileLinks: true };

it('preserves authored artifact links for both renderers only when file links are enabled', async () => {
    const url = 'sandbox:/mnt/data/July%20report.md#L3';
    const source = `[Report](${url}) [Other](sandbox://host/mnt/data/report.md)`;
    const links = (node: ASTNode): string[] => node.type === 'Link'
        ? [node.attributes?.url ?? '']
        : (node.children ?? []).flatMap(links);

    expect(parseMarkdownSpans(source, false, workspaceFileLinks).flatMap(span => span.url ?? [])).toEqual([url]);
    expect(links(await parseEnrichedMarkdown(sanitizeEnrichedMarkdownLinkTargets(source, workspaceFileLinks)))).toEqual([url]);
    expect(links(await parseEnrichedMarkdown(sanitizeEnrichedMarkdownLinkTargets(source)))).toEqual([]);
});

describe('inline code workspace file links', () => {
    it('recognizes paths and line anchors while leaving common code and identifiers inert', () => {
        const files = [
            'src/media/chef/kiss.svg', 'src/main.ts:12:4', 'src/main.ts:12-15', 'src/main.ts#L12-L15',
            'foo.ts:12', 'foo.ts#L12', './Makefile', '../README', '/tmp/report', '~/src/main.ts',
            'C:\\work\\README', 'D:/work/main.ts#L12', 'src\\main.ts',
        ];
        for (const file of files) {
            expect(workspaceReferences.readInlineCodeWorkspaceFileReference(file), file).toBe(file);
        }
        for (const code of [
            'origin/dev', '@scope/pkg', 'text/html', 'console.log', 'React.useMemo', 'index.ts', 'npm run build',
            'a.b.c', 'https://example.com/a.ts', 'file:///tmp/x.ts', 'www.example.com/a.ts', '//example.com/a.ts', '1/2',
            './', '../', '/', '~/', 'C:\\', './src/', './src/main.ts:0', './a b.ts', 'src/main.ts?x=y',
        ]) {
            expect(workspaceReferences.readInlineCodeWorkspaceFileReference(code), code).toBeNull();
        }
    });

    it('links whole web and mail addresses in inline code across both renderers', async () => {
        const source = [
            '`http://localhost:5173` ``www.example.com/report.,`` `mailto:dev@example.com`',
            '[`https://example.com`](https://happier.dev)',
            '`curl https://example.com` `javascript:alert(1)` `ftp://example.com`',
        ].join(' ');
        const expected = [
            'http://localhost:5173', 'https://www.example.com/report',
            'mailto:dev@example.com', 'https://happier.dev',
        ];
        expect(parseMarkdownSpans(source, false).flatMap(span => span.url ?? [])).toEqual(expected);
        const ast = await parseEnrichedMarkdown(sanitizeEnrichedMarkdownLinkTargets(source));
        const links = (node: ASTNode): string[] => node.type === 'Link'
            ? [node.attributes?.url ?? '']
            : (node.children ?? []).flatMap(links);
        expect(links(ast)).toEqual(expected);
    });

    it('resolves home-relative links on the Session machine with the authored anchor', () => {
        expect(workspaceReferences.resolveWorkspaceFileReference({
            url: '~\\src\\README#L4-L8', workspacePath: 'C:\\work', homeDir: 'C:\\Users\\alice', allowOutsideWorkspace: true,
        })).toMatchObject({ filePath: 'C:/Users/alice/src/README', anchor: { kind: 'range', startLine: 4, endLine: 8 } });
    });

    it('keeps projected spans styled as code and admits their targets under file-link policy', () => {
        const markdown = '`foo.ts:12` and `console.log`';
        expect(parseMarkdownSpans(markdown, false, workspaceFileLinks)).toEqual([
            { text: 'foo.ts:12', styles: ['code'], url: 'foo.ts:12' },
            { text: ' and ', styles: [], url: null },
            { text: 'console.log', styles: ['code'], url: null },
        ]);
        expect(parseMarkdownSpans(markdown, false).every(span => span.url === null)).toBe(true);
        expect(normalizeMarkdownLinkUrl('foo.ts:12', workspaceFileLinks)).toBe('foo.ts:12');
    });

    it('renders enriched file links with a code label and respects authored links and code blocks', async () => {
        const source = [
            '`src/media/chef/kiss.svg` `foo.ts:12` `C:\\work\\a(x).ts:3` `console.log`', '',
            '[`src/existing.ts`](https://example.com)', '', '[`src/reference.ts`][site]', '',
            '[site]: https://example.net', '',
            '```text', '`src/fenced.ts`', '```', '', '    `src/indented.ts`',
        ].join('\n');
        const links = (node: ASTNode): ASTNode[] => node.type === 'Link' ? [node] : (node.children ?? []).flatMap(links);
        const projectLink = (node: ASTNode) => ({ url: node.attributes?.url, code: node.children?.map(child => ({
            type: child.type, text: child.content ?? child.children?.map(text => text.content).join(''),
        })) });
        const ast = await parseEnrichedMarkdown(sanitizeEnrichedMarkdownLinkTargets(source, workspaceFileLinks));
        expect(links(ast).map(projectLink)).toEqual([
            { url: 'src/media/chef/kiss.svg', code: [{ type: 'Code', text: 'src/media/chef/kiss.svg' }] },
            { url: 'foo.ts:12', code: [{ type: 'Code', text: 'foo.ts:12' }] },
            { url: 'C:\\work\\a(x).ts:3', code: [{ type: 'Code', text: 'C:\\work\\a(x).ts:3' }] },
            { url: 'https://example.com', code: [{ type: 'Code', text: 'src/existing.ts' }] },
            { url: 'https://example.net', code: [{ type: 'Code', text: 'src/reference.ts' }] },
        ]);
        const disabled = await parseEnrichedMarkdown(sanitizeEnrichedMarkdownLinkTargets(source));
        expect(links(disabled).map(link => link.attributes?.url)).toEqual(['https://example.com', 'https://example.net']);
    });
});
