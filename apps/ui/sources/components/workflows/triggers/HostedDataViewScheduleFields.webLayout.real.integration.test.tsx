// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View: Host, ScrollView, Text } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return createReanimatedModuleMock({ hostComponents: { View: Host, ScrollView, Text } });
});
vi.mock('@shopify/react-native-skia', async () =>
    (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaWebHostsMock(),
);
// `SCHEDULE_FIELDS_THEME=dark` renders the same fields on the dark theme for the side-by-side with the lab.
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(
        process.env.SCHEDULE_FIELDS_THEME === 'dark' ? { theme: (await import('@/theme')).darkTheme as never } : undefined));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

installWebLayoutBridge();

const { HostedDataViewScheduleFields, initialHostedScheduleDelivery } = await import('./HostedDataViewScheduleFields');
const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
const { useUnistyles } = await import('react-native-unistyles');
const { ModalProvider } = await import('@/modal');
const { AppPresentationPlatformProvider } = await import('@/components/ui/presentation/AppPresentationPlatformProvider');

const CONDITIONS = ['Goes above or below a value', 'Percentage change', 'Outside its recent normal range'];
// A row's title and the rules' heading: one text edge.
const EDGES = ['When it runs', 'When should we tell you?'];
const FIELD = 'workflows-column-new-trigger-condition-value';

function Fields({ outcome }: { outcome: 'alert' | 'digest' }) {
    const [draft, setDraft] = useState<Parameters<typeof HostedDataViewScheduleFields>[0]['draft']>({ ...initialHostedScheduleDelivery, outcome });
    const { theme } = useUnistyles();
    // The trigger popover's own frame: its surface and its ungrouped rows.
    return <ListPresentationProvider value="page" pageInsets="contained">
    <View style={{ backgroundColor: theme.colors.surface.base, paddingHorizontal: theme.space.s16 }}><ItemGroup surface="none">
        <HostedDataViewScheduleFields lifetime={null} artifactId="checkout-conversion" draft={draft} onChange={setDraft} />
    </ItemGroup></View></ListPresentationProvider>;
}

it.each([
    { width: 440, outcome: 'alert' as const }, { width: 358, outcome: 'alert' as const },
    { width: 440, outcome: 'digest' as const }, { width: 358, outcome: 'digest' as const },
])('lays out the $outcome choices at $width px', async ({ width, outcome }) => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <AppPresentationPlatformProvider><ModalProvider>
                <View style={{ width, margin: 16 }}><Fields outcome={outcome} /></View>
            </ModalProvider></AppPresentationPlatformProvider>));
        const measure = (shot: string) => measureWebLayout(host, {
            viewport: { width: width + 32, height: 960 }, settle: (replay) => act(replay), texts: [...CONDITIONS, ...EDGES],
            ...(process.env.SCHEDULE_FIELDS_SHOTS
                ? { screenshotPath: `${process.env.SCHEDULE_FIELDS_SHOTS}/${shot}-${width}-${process.env.SCHEDULE_FIELDS_THEME ?? 'light'}.png` } : {}),
        });
        const layout = await measure(outcome);
        if (outcome === 'digest') {
            expect(layout.rects.has(FIELD)).toBe(false);
            return;
        }
        // Every rule is on the page, and the chosen one opens its value before the next rule (lab data-views v6).
        const [chosen, next, last] = CONDITIONS.map((title) => layout.textRects(title)[0]);
        const value = layout.rect(FIELD);
        expect(value.top).toBeGreaterThan(chosen!.bottom - 1);
        expect(value.bottom).toBeLessThan(next!.top);
        expect(next!.bottom).toBeLessThan(last!.top);
        const [row, heading] = EDGES.map((title) => layout.textRects(title)[0]);
        expect(heading!.left).toBeCloseTo(row!.left, 0);
        expect(value.right).toBeLessThanOrEqual(width + 16);

        // Another rule opens its own numbers in its place, all of them inside the form.
        await act(async () => host.querySelector<HTMLElement>('[data-testid="workflows-column-new-trigger-condition:percent_change"]')!.click());
        const percent = await measure('percent');
        expect(percent.rect(FIELD).top).toBeGreaterThan(percent.textRects(CONDITIONS[1]!)[0]!.bottom - 1);
        for (const id of ['minAbsoluteChange', 'minPercentChange']) {
            const box = percent.rect(`workflows-column-new-trigger-condition-${id}`);
            expect(box.bottom).toBeLessThan(percent.textRects(CONDITIONS[2]!)[0]!.top);
            expect(box.right).toBeLessThanOrEqual(width + 16);
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
