import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';


declare global {
    // eslint-disable-next-line no-var
    var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('./MermaidRenderer', () => ({
    MermaidRenderer: () => null,
}));

describe('MarkdownView (span styles)', () => {
    it('passes bold/italic/code typography through the enriched markdown style contract', async () => {
        const { MarkdownView } = await import('./MarkdownView');

        const markdown = '**Exploring Reasoning Options** *Considering tools* `git diff`';
        const textStyle = {
            fontStyle: 'italic' as const,
            fontSize: 14,
            lineHeight: 20,
            color: 'rgb(120, 120, 120)',
            marginTop: 0,
            marginBottom: 0,
        };

        const screen = await renderScreen(<MarkdownView markdown={markdown} profile="transcript" textStyle={textStyle} />);

        const enrichedRun = screen.findByType('EnrichedMarkdownText');
        const markdownStyle = enrichedRun.props.markdownStyle;

        expect(markdownStyle.strong.fontFamily).toBe('Inter-SemiBold');
        expect(markdownStyle.em.fontFamily).toBe('Inter-Italic');
        expect(markdownStyle.code.fontFamily).toBe('IBMPlexMono-Regular');
        expect(markdownStyle.code.fontSize).toBeLessThan(markdownStyle.paragraph.fontSize);
        expect(markdownStyle.code.color).toBe('rgb(120, 120, 120)');
        expect(markdownStyle.code.borderColor).toBe('transparent');
        expect(markdownStyle.inlineMath.color).toBe(markdownStyle.paragraph.color);
        expect(markdownStyle.math.fontSize).toBe(markdownStyle.paragraph.fontSize);
        expect(markdownStyle.math.color).toBe(markdownStyle.paragraph.color);
        expect(markdownStyle.math.backgroundColor).toBe('transparent');
        expect(markdownStyle.list.marginLeft).toBeGreaterThan(0);
        expect(markdownStyle.paragraph.marginTop).toBe(0);
        expect(markdownStyle.paragraph.marginBottom).toBe(8);
        expect(markdownStyle.paragraph.lineHeight).toBe(20);
        expect(markdownStyle.h2.fontSize).toBeGreaterThan(markdownStyle.paragraph.fontSize);
        expect(markdownStyle.h2.marginTop).toBe(16);
        expect(markdownStyle.h2.marginBottom).toBe(8);
        expect(markdownStyle.math.marginTop).toBe(8);
        expect(markdownStyle.math.marginBottom).toBe(8);
    }, 60_000);

    // DESIGN-ACCEPT-1215 D3: a plugin's Markdown keeps a Review finding's weights through the host's one mapping.
    it('draws a plugin Markdown lead line in the semibold face and a secondary line in the secondary ink', async () => {
        const { PluginUiMarkdown } = await import('@/components/plugins/surfaces/PluginUiMarkdown');
        const styleFor = async (emphasis?: 'lead' | 'secondary') => {
            const screen = await renderScreen(<PluginUiMarkdown input={{ value: 'An edit is lost', selectable: true,
                ...(emphasis === undefined ? {} : { emphasis }) }} />);
            return screen.findByType('EnrichedMarkdownText').props.markdownStyle;
        };
        const prose = await styleFor();
        const lead = await styleFor('lead');
        const secondary = await styleFor('secondary');

        expect(lead.paragraph.fontFamily).toBe(lead.strong.fontFamily);
        expect(prose.paragraph.fontFamily).not.toBe(prose.strong.fontFamily);
        expect(secondary.paragraph.fontFamily).toBe(prose.paragraph.fontFamily);
        expect(secondary.paragraph.color).not.toBe(prose.paragraph.color);
        expect(secondary.paragraph.color).not.toBe(lead.paragraph.color);
    }, 60_000);
});
