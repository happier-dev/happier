// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
const LEFT_TO_RIGHT = 'Should this be Wednesday instead? The store review usually takes a day longer.';
const RIGHT_TO_LEFT = 'האם זה צריך להיות יום רביעי במקום? הבדיקה של החנות נמשכת בדרך כלל יום נוסף.';

it('starts every line of a Markdown body inside a pressable at the reading edge, not centred by the button around it', async () => {
    // Load the installed web renderer in the test context, then expose its public exports to the adapter.
    vi.stubGlobal('React', React);
    const { preloadMarkdownRuntime } = await import('react-native-enriched-markdown/src/web/parseMarkdown.ts');
    const { EnrichedMarkdownText } = await import('react-native-enriched-markdown/src/web/EnrichedMarkdownText.tsx');
    vi.doMock('react-native-enriched-markdown', () => ({ EnrichedMarkdownText, preloadMarkdownRuntime }));
    const { preloadEnrichedMarkdownRuntime } = await import('./preloadEnrichedMarkdownRuntime');
    await preloadEnrichedMarkdownRuntime();
    const { EnrichedMarkdownTextAdapter } = await import('./EnrichedMarkdownTextAdapter');
    const body = (markdown: string) => <button type="button" style={{ width: 220 }}>
        <EnrichedMarkdownTextAdapter markdown={markdown} profile="transcript" selectable streamingAnimated={false} agentTexMath={false} />
    </button>;
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<div>{body(LEFT_TO_RIGHT)}<div dir="rtl">{body(RIGHT_TO_LEFT)}</div></div>));
        // The premise: this body really sits in a browser button.
        expect(host.querySelectorAll('button p')).toHaveLength(2);
        const layout = await measureWebLayout(host, { viewport: { width: 480, height: 600 }, texts: [LEFT_TO_RIGHT, RIGHT_TO_LEFT] });
        const [ltr] = layout.textRects(LEFT_TO_RIGHT);
        const [rtl] = layout.textRects(RIGHT_TO_LEFT);
        expect(ltr!.textFragments!.length).toBeGreaterThan(1);
        expect(rtl!.textFragments!.length).toBeGreaterThan(1);
        for (const line of ltr!.textFragments!) expect(Math.abs(line.left - ltr!.left)).toBeLessThan(1);
        for (const line of rtl!.textFragments!) expect(Math.abs(line.right - rtl!.right)).toBeLessThan(1);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        vi.doUnmock('react-native-enriched-markdown');
        vi.unstubAllGlobals();
    }
});
