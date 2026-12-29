/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

installWebLayoutBridge();
vi.mock('react-native', async () => (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock());

let root: Root | null = null;
let container: HTMLDivElement | null = null;
afterEach(async () => {
    await act(async () => { root?.unmount(); });
    container?.remove();
    vi.resetModules();
});

it.each([['wide', 'xl', 640], ['phone', 'xs', 340]] as const)('shows the failure of every row in one place, whatever its title takes (%s)', async (_name, breakpoint, width) => {
    vi.doMock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles'))
        .createUnistylesMock({ rt: { breakpoint } }));
    const { ToolTimelineRowHeader } = await import('./ToolTimelineRowHeader');
    const { ToolOutcomeStatus } = await import('../../presentation/ToolOutcomeStatus');
    const paths = ['README.md', '.happier/stacks/main-live/work-cr31-guest/QA Orchard 31/README.md',
        '.happier/stacks/main-live/work-cr31-guest/QA Orchard 31/sub folder/pear.txt'];
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(<div style={{ width }}>{paths.map((path, index) => (
        <div key={path} data-testid={`row-${index}`}>
            <ToolTimelineRowHeader testID={`title-${index}`} density="compact" icon={null} title={path} compactPath={path} onPress={() => {}} canOpen onOpen={() => {}}
                terminalStatusFails terminalStatus={<ToolOutcomeStatus testID={`status-${index}`} glyph="warning-circle" tone="danger" reason
                    label={index === 0 ? 'File not found' : 'Invalid arguments for tool "read": filePath: Required'} />} />
        </div>
    ))}</div>));
    const layout = await measureWebLayout(container, { viewport: { width, height: 844 }, settle: (replay) => act(replay) });
    const places = paths.map((_, index) => {
        const row = layout.rect(`row-${index}`);
        const status = layout.rect(`status-${index}`);
        expect(status.right).toBeLessThanOrEqual(row.right + 0.5);
        // Beside the title every reason ends at the row's edge; under it every reason starts below the title.
        return { top: Math.round(status.top - row.top), edge: Math.round(breakpoint === 'xs' ? status.left - row.left : row.right - status.right) };
    });
    expect(new Set(places.map((place) => JSON.stringify(place))).size).toBe(1);
});
