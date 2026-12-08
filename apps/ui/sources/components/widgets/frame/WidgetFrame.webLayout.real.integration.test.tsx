// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Text, View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { WidgetFrame } from './WidgetFrame';

vi.mock('react-native', async () => vi.importActual<typeof import('react-native-web')>('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

installWebLayoutBridge();
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it.each([390, 1440])('right-aligns the Machine action in the title row at %i px', async width => {
    const header = await import('./widgetFrameHeaderBinding');
    const { WidgetFrameBodyMetaContext } = await import('./widgetFrameBodyCaption');
    const { SelectionListFilterChip } = await import('@/components/ui/selectionList');
    const open = () => {};
    function Body() {
        const binding = header.useWidgetFrameHeaderBinding();
        const input = { line: null, actions: null, caption: 'PRs & Issues', open, openAttention: '5 need you' };
        return <>
            <header.WidgetFrameHeaderAction>{() => <SelectionListFilterChip filter={{
                id: 'run-on', label: 'Run on', valueLabel: 'Studio Mac', testID: 'machine-chip',
                options: [{ id: 'studio', label: 'Studio Mac' }], onChange: () => {},
            }} />}</header.WidgetFrameHeaderAction>
            {binding?.renderPaneHeader(input)}
            <View testID="source-attention"><Text>Could not read ledger</Text></View>
        </>;
    }
    function Placement() {
        const [meta, setMeta] = React.useState<React.ReactNode>(null);
        return <WidgetFrameBodyMetaContext.Provider value={setMeta}>
            <WidgetFrame testID="triage-frame" placement="home" frameStyle="card" title="New for you"
                source="PRs & Issues" meta={meta} body={{ kind: 'content', children: <Body /> }} />
        </WidgetFrameBodyMetaContext.Provider>;
    }
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    container.style.width = `${width}px`;
    try {
        await act(async () => root.render(<Placement />));
        const layout = await measureWebLayout(container, { viewport: { width, height: 800 }, settle: replay => act(replay) });
        const chip = layout.rect('machine-chip');
        const title = layout.rect('triage-frame.title');
        const notice = layout.rect('source-attention');
        expect(chip.left).toBeGreaterThan(title.left);
        expect(chip.top).toBeLessThan(title.bottom);
        expect(chip.bottom).toBeGreaterThan(title.top);
        expect(chip.bottom).toBeLessThanOrEqual(notice.top);
        expect(chip.right).toBeCloseTo(notice.right, 0);
        expect(chip.receivesPointer).toBe(true);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
