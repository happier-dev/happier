// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

vi.mock('react-native', async () => (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

it('gives each rendered prose block its own reading direction and isolates code as LTR', async () => {
    vi.stubGlobal('React', React);
    const { preloadMarkdownRuntime } = await import('react-native-enriched-markdown/src/web/parseMarkdown.ts');
    const { EnrichedMarkdownText } = await import('react-native-enriched-markdown/src/web/EnrichedMarkdownText.tsx');
    vi.doMock('react-native-enriched-markdown', () => ({ EnrichedMarkdownText, preloadMarkdownRuntime }));
    const { preloadEnrichedMarkdownRuntime } = await import('./preloadEnrichedMarkdownRuntime');
    await preloadEnrichedMarkdownRuntime();
    const { EnrichedMarkdownTextAdapter } = await import('./EnrichedMarkdownTextAdapter');
    const markdown = [
        'مرحبا بالعالم\nموعد الإصدار QA-42 الساعة 09:30',
        'A Latin paragraph starts here and wraps in narrow layouts.',
        '> موعد الإصدار QA-42 والرمز `printf "مرحبا"`',
        '- שעת הפרסום של QA-42 היא 09:30\n- Latin list item',
        '```text\nprintf "مرحبا"\n```',
    ].join('\n\n');
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <EnrichedMarkdownTextAdapter markdown={markdown} profile="transcript" selectable streamingAnimated={false} agentTexMath={false} />,
        ));
        const paragraphs = [...host.querySelectorAll('p')];
        expect(paragraphs[0]?.textContent).toContain('موعد الإصدار QA-42 الساعة 09:30');
        expect(paragraphs[1]?.textContent).toContain('A Latin paragraph');
        expect(paragraphs.map(paragraph => paragraph.getAttribute('dir'))).toEqual(['auto', 'auto', 'auto']);
        expect(host.querySelector('blockquote')?.getAttribute('dir')).toBe('auto');
        expect(host.querySelector('ul')?.getAttribute('dir')).toBe('auto');
        const code = [...host.querySelectorAll('code')];
        expect(code.map(element => getComputedStyle(element).direction)).toEqual(['ltr', 'ltr']);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        vi.doUnmock('react-native-enriched-markdown');
        vi.unstubAllGlobals();
    }
});
