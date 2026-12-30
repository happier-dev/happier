import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installMarkdownCommonModuleMocks } from './markdownTestHelpers';
import { MarkdownView } from './MarkdownView';

installMarkdownCommonModuleMocks({ storage: () => vi.importActual('@/sync/domains/state/storage') });

describe('Markdown Find source mapping', () => {
    it('shows both occurrences and current characters across nested formatting, links, and code', async () => {
        const markdown = '**first *needle*** and [needle](https://example.com)\n\n```ts\nconst needle = 1;\n```';
        const starts = [...markdown.matchAll(/needle/g)].map((match) => match.index);
        const findSourceRanges = starts.map((start, index) => ({ start, end: start + 6, current: index === 1 }));
        const screen = await renderScreen(<MarkdownView markdown={markdown} {...{ findSourceRanges }} />);
        expect(screen.findAllHostsByTestId('find-match-all').map((node) => node.children.join(''))).toEqual(['needle', 'needle']);
        expect(screen.findAllHostsByTestId('find-match-current').map((node) => node.children.join(''))).toEqual(['needle']);
        const link = screen.findByType('Link');
        expect(link.props.href).toBe('https://example.com');
    });

    it.each(['blocked', 'remote'] as const)('marks selectable image alt text even when the image is %s', async (kind) => {
        const markdown = 'needle in prose\r\n\r\n![😀 **needle**](https://example.test/needle.png)';
        const start = markdown.indexOf('needle', markdown.indexOf('!['));
        const screen = await renderScreen(<MarkdownView markdown={markdown} selectable
            images={{ remoteLoaded: false, resolve: () => kind === 'blocked'
                ? { kind: 'blocked' } : { kind: 'remote', url: 'https://example.test/needle.png' } }}
            findSourceRanges={[{ start, end: start + 'needle'.length, current: true }]} />);
        const marks = screen.findAllHostsByTestId('find-match-current');
        expect(marks.map((node) => node.children.join(''))).toEqual(['needle']);
        expect(screen.findAll(node => node.props.selectable === true
            && node.findAllByProps({ testID: 'find-match-current' }).length > 0).length).toBeGreaterThan(0);
    });

    it('marks the correct visible occurrence on a joined list line', async () => {
        const markdown = '- 😀 Overview\r\n  amber\r\n- amber again';
        const starts = [...markdown.matchAll(/amber/g)].map(({ index }) => index);
        const screen = await renderScreen(<MarkdownView markdown={markdown}
            findSourceRanges={starts.map((start, index) => ({ start, end: start + 5, current: index === 1 }))} />);
        expect(screen.findAllHostsByTestId('find-match-all').map(node => node.children.join(''))).toEqual(['amber']);
        expect(screen.findAllHostsByTestId('find-match-current').map(node => node.children.join(''))).toEqual(['amber']);
    });

    it('highlights matches after escaped pipes in table headers and formatted or code cells', async () => {
        const markdown = [
            '<options>',
            '<option>Choose</option>',
            '</options>',
            '| Name \\| target | Detail |',
            '|---|---|',
            '| **same \\| target** | `same \\| target` |',
            '| same \\| target | 😀 |',
            '<options>',
            '<option>target</option>',
            '</options>',
        ].join('\r\n');
        const starts = [...markdown.matchAll(/target/g)].map((match) => match.index);
        const findSourceRanges = starts.map((start, index) => ({ start, end: start + 6, current: index === starts.length - 1 }));
        const screen = await renderScreen(<MarkdownView markdown={markdown} findSourceRanges={findSourceRanges} />);
        expect(screen.findAllHostsByTestId('find-match-all').map((node) => node.children.join(''))).toEqual(['target', 'target', 'target', 'target']);
        expect(screen.findAllHostsByTestId('find-match-current').map((node) => node.children.join(''))).toEqual(['target']);
    });
});
