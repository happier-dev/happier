// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import type { TriggerWhenValue } from './sessionTriggerForm';

const viewport = vi.hoisted(() => ({ width: 1440, height: 1000 }));
// Only the physical/native boundaries are replaced; the card, schedule commands, fields and menu stay real.
vi.mock('react-native', async () => ({
    ...await (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
    useWindowDimensions: () => ({ ...viewport, scale: 1, fontScale: 1 }),
    Dimensions: {
        get: () => ({ ...viewport, scale: 1, fontScale: 1 }),
        addEventListener: () => ({ remove: () => {} }),
    },
}));
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View: Host, ScrollView, Text } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return createReanimatedModuleMock({ hostComponents: { View: Host, ScrollView, Text } });
});
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

installWebLayoutBridge();
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { WorkflowTriggerBlock } = await import('./WorkflowTriggerBlock');
const { WorkflowKindCard } = await import('@/components/workflows/editor/WorkflowKindCard');
const { WorkflowDocumentGridContext } = await import('@/components/workflows/editor/workflowEditorStyles');
const { ModalProvider } = await import('@/modal');
const { AppPresentationPlatformProvider } = await import('@/components/ui/presentation/AppPresentationPlatformProvider');
const { t } = await import('@/text');

const ID = 'vx1-schedule';

it('keeps all six repeat choices readable and selectable when the grid context switches wide → phone → wide while preserving the mounted schedule draft', async () => {
    const options = [
        { id: 'once', label: t('workflows.triggers.once.label') },
        { id: 'interval', label: t('workflows.triggers.popover.interval.mode') },
        { id: 'daily', label: t('workflows.triggers.popover.everyDay') },
        { id: 'weekdays', label: t('workflows.triggers.popover.weekdays') },
        { id: 'weekly', label: t('workflows.triggers.popover.weekly') },
        { id: 'custom', label: t('newSession.automationChip.cron') },
    ];
    // Read the real composed locale bundle: a raw key is a separate failure from clipped controls.
    expect(options[5]!.label).not.toBe('newSession.automationChip.cron');
    let current: TriggerWhenValue = { kind: 'schedule', schedule: { repeat: 'daily', hour: 9, minute: 0, day: 1 },
        expression: '0 9 * * *', timezone: 'UTC' };
    function Harness({ phone }: { phone: boolean }) {
        const [when, setWhen] = useState<TriggerWhenValue>(current);
        current = when;
        return <AppPresentationPlatformProvider><ModalProvider>
            <View style={{ width: phone ? 358 : 720, margin: 16 }}>
                <WorkflowDocumentGridContext.Provider value={phone ? 'compact' : 'wide'}>
                    <WorkflowKindCard testID="vx1-card" title="Schedule" header={false}>
                        <WorkflowTriggerBlock testID={ID} title="Schedule" when={when} enabled incomplete={false}
                            startOptions={[]} onSelectStart={() => {}} onChangeWhen={setWhen} onRemove={() => {}}
                            machineId={null} serverId={null} accountLifetime={null} savedNextRunAt={null} />
                    </WorkflowKindCard>
                </WorkflowDocumentGridContext.Provider>
            </View>
        </ModalProvider></AppPresentationPlatformProvider>;
    }
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const field = () => host.querySelector<HTMLInputElement>(`[data-testid="${ID}-at"]`)!;
    const render = async (phone: boolean) => {
        viewport.width = phone ? 390 : 1440;
        await act(async () => root.render(<Harness phone={phone} />));
    };
    const measure = () => measureWebLayout(document.body, {
        viewport: { ...viewport }, settle: replay => act(replay), texts: options.map(option => option.label),
    });
    try {
        await render(false);
        await measure();
        const time = field();
        expect(time).not.toBeNull();
        const draft = '06:17';
        await act(async () => {
            time.focus();
            // Genuine DOM input boundary, including React's controlled-input value tracking.
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(time, draft);
            time.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(time.value).toBe(draft);
        await render(true);
        await measure();
        expect(field()).toBe(time);
        expect(field().value).toBe(draft);
        await act(async () => time.blur());
        expect(current).toMatchObject({ kind: 'schedule', schedule: { repeat: 'daily', hour: 6, minute: 17 } });

        // A fitting segmented control or a select is acceptable; exercise whichever the real owner presents.
        const repeatTrigger = host.querySelector<HTMLElement>(`[data-testid="${ID}-repeat.trigger"]`);
        if (repeatTrigger !== null) await act(async () => repeatTrigger.click());
        const phone = await measure();
        for (const option of options) {
            const control = phone.rect(`${ID}-repeat:${option.id}`);
            expect(control.width, option.id).toBeGreaterThan(0);
            expect(control.left, option.id).toBeGreaterThanOrEqual(0);
            expect(control.right, option.id).toBeLessThanOrEqual(390);
            expect(control.clipped, option.id).toBe(false);
            expect(control.receivesPointer, option.id).toBe(true);
            const label = phone.textRects(option.label).find(rect =>
                rect.top >= control.top - 1 && rect.bottom <= control.bottom + 1);
            expect(label, option.id).toBeDefined();
            expect(label!.textFragments!.length, option.id).toBeGreaterThan(0);
            for (const fragment of label!.textFragments!) {
                expect(fragment.left, option.id).toBeGreaterThanOrEqual(control.left - 1);
                expect(fragment.right, option.id).toBeLessThanOrEqual(control.right + 1);
            }
        }
        await act(async () => document.querySelector<HTMLElement>(`[data-testid="${ID}-repeat:weekly"]`)!.click());
        expect(current).toMatchObject({ kind: 'schedule', schedule: { repeat: 'weekly', hour: 6, minute: 17 } });
        await render(false);
        await measure();
        expect(field()).toBe(time);
        expect(field().value).toBe(draft);
        expect(host.querySelector(`[data-testid="${ID}-repeat:weekly"]`)?.getAttribute('aria-checked')).toBe('true');
    } finally {
        await act(async () => root.unmount());
        host.remove();
        viewport.width = 1440;
    }
});
