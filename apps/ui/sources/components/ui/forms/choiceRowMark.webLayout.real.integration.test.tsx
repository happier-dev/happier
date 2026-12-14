// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

installWebLayoutBridge();

const { HappierRadioChoiceList } = await import('@happier-dev/plugin-ui/presentation');
const { projectPluginUiTheme } = await import('@/components/plugins/surfaces/pluginUiThemeProjection');
const { lightTheme } = await import('@/theme');

const TITLE = 'OpenAI-compatible endpoint';

// A phone's Dictation page wraps this title beside its state; the mark and the radio belong to its first line.
it.each([{ width: 520, lines: 1 }, { width: 330, lines: 2 }])('keeps a row\'s mark on the first line of a $lines-line title', async ({ width, lines }) => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <View style={{ width, margin: 16 }}>
                <HappierRadioChoiceList
                    presentation="rows" accessibilityLabel="Speech engine" theme={projectPluginUiTheme(lightTheme)} value="endpoint" onChange={() => undefined}
                    options={[{
                        id: 'endpoint', title: TITLE, description: 'Your own server', trailing: 'Needs setup', trailingTone: 'quiet',
                        leading: <View testID="mark" style={{ width: 16, height: 16, backgroundColor: 'black' }} />,
                    }]}
                />
            </View>));
        const layout = await measureWebLayout(host, { viewport: { width: width + 32, height: 300 }, settle: (replay) => act(replay), texts: [TITLE] });
        const titleLines = layout.textRects(TITLE)[0]?.textFragments ?? [];
        expect(new Set(titleLines.map((line) => Math.round(line.top))).size).toBe(lines);
        const first = titleLines[0]!;
        const mark = layout.rect('mark');
        expect(Math.abs((mark.top + mark.bottom) / 2 - (first.top + first.bottom) / 2)).toBeLessThanOrEqual(1);
    } finally {
        act(() => root.unmount());
        host.remove();
    }
});
