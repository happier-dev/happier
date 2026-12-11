// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { WidgetGroupFrame } from './WidgetGroupFrame';

vi.mock('react-native', async () => vi.importActual<typeof import('react-native-web')>('react-native-web'));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

installWebLayoutBridge();
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('keeps an unchanged grouped widget at its held height when the widget below it grows', async () => {
    const viewport = { width: 1200, height: 800 };
    const container = document.createElement('div');
    container.style.width = `${viewport.width}px`;
    document.body.append(container);
    const root = createRoot(container);
    const cells = [
        { id: 'daily', columnSpan: 1, rowSpan: 4 },
        { id: 'summary', columnSpan: 1, rowSpan: 2 },
        { id: 'capacity', columnSpan: 1, rowSpan: 2 },
    ];
    const render = (capacityHeight: number) => root.render(
        <WidgetGroupFrame testID="overview" group={{ id: 'overview', frameStyle: 'card', dividers: 'hairline' }}
            placement="board" cells={cells} columns={2} customizing={false} title={null} accessibilityLabel="Overview"
            renderChild={id => (
                <WidgetFrame testID={id} placement="board" frameStyle="plain" title={id}
                    grouped fill bodyHeight="content" body={{ kind: 'content', children: (
                        <View testID={`${id}.content`} style={{ height: id === 'daily' ? 360 : id === 'summary' ? 156 : capacityHeight }} />
                    ) }} />
            )}
        />,
    );
    try {
        await act(async () => render(44));
        const held = await measureWebLayout(container, { viewport, settle: replay => act(replay) });
        await act(async () => render(236));
        const settled = await measureWebLayout(container, { viewport, settle: replay => act(replay) });
        expect(held.rect('daily').left).toBeLessThan(held.rect('summary').left);
        expect(held.rect('summary').left).toBe(held.rect('capacity').left);
        expect(settled.rect('capacity.content').height).toBeGreaterThan(held.rect('capacity.content').height);
        expect(settled.rect('summary.content').height).toBe(held.rect('summary.content').height);
        expect.soft(settled.rect('summary').height).toBe(held.rect('summary').height);
        expect.soft(settled.rect('capacity').top).toBe(held.rect('capacity').top);
        expect(settled.rect('daily').bottom).toBeCloseTo(settled.rect('capacity').bottom, 0);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
