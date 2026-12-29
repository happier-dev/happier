// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout, resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-unistyles', async () => {
    const { darkTheme } = await import('@/theme');
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock(process.env.HAPPIER_TEST_WEB_LAYOUT_DARK === '1' ? { theme: darkTheme, rt: { themeName: 'dark' } } : undefined);
});
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('@/utils/web/reactDomCjs', async () => {
    const dom = await import('react-dom');
    return { requireReactDOM: () => dom };
});
vi.mock('react-native-keyboard-controller', async () => {
    const { View } = await import('react-native');
    return { KeyboardAvoidingView: View };
});
installWebLayoutBridge();

it('keeps the footer reachable on a phone sheet with a searchable list', async () => {
    const { DropdownMenu } = await import('./DropdownMenu');
    const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
    const { PoolMembersSelectField } = await import('@/components/settings/connectedServices/pools/PoolMembersSelectField');
    const { Text } = await import('@/components/ui/text/Text');
    const { chromium } = await import('playwright');
    const viewport = { width: 390, height: 844 };
    const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
    const spies = [
        vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(viewport.width),
        vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(viewport.height),
    ];
    window.dispatchEvent(new Event('resize'));
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const read = async (testID: string) => {
        const layout = await measureWebLayout(document.body, {
            viewport, browser, settle: replay => act(replay), edgeProbeTestIds: [testID],
        });
        const { top, bottom, receivesPointer, receivesPointerAtEdges } = layout.rect(testID);
        return { top, bottom, pointer: receivesPointer && receivesPointerAtEdges?.bottom };
    };
    const outcomes: { label: string; top: number; bottom: number; pointer: boolean | undefined }[] = [];
    function Picker({ count }: { count: number }) {
        return <DropdownMenu open onOpenChange={() => {}} onSelect={() => {}} closeOnSelect={false}
            popoverPhonePresentation="sheet" popoverAccessibilityLabel="Watch a service"
            showCategoryTitles search searchPlaceholder="Search services" matchTriggerWidth={false}
            items={Array.from({ length: count }, (_, i) => ({
                id: String(i), title: `Service ${i + 1}`, subtitle: `127.0.0.1:${3100 + i} · Present`,
                category: 'Listeners', checked: i === 0,
            }))}
            footer={<View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12 }}>
                <Text variant="meta" style={{ flex: 1 }}>Watch services already running on this machine.</Text>
                <RoundButton size="small" title="Watch 1" testID="watch-confirm" onPress={() => {}} />
            </View>}
            trigger={<View style={{ width: 80, height: 30 }} />}
        />;
    }
    try {
        for (const count of [3, 30, 100]) {
            await act(async () => root.render(<Picker key={count} count={count} />));
            outcomes.push({ label: `${count} choices before filtering`, ...await read('watch-confirm') });
            const input = document.querySelector<HTMLInputElement>('input[placeholder="Search services"]')!;
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Service 1');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            });
            expect(input.value).toBe('Service 1');
            expect(document.body.textContent).not.toContain('Service 2');
            outcomes.push({ label: `${count} choices after filtering`, ...await read('watch-confirm') });
        }
        await act(async () => root.render(<PoolMembersSelectField
            candidates={Array.from({ length: 30 }, (_, i) => ({
                accountId: String(i + 1), title: `Account ${i + 1}`, subtitle: 'API key',
            }))}
            selectedAccountIds={[]} onCommit={() => {}} onConnectAccount={() => {}}
            serviceLabel="Service" testID="pool-members" open onOpenChange={() => {}}
            renderTrigger={() => <View style={{ width: 80, height: 30 }} />}
        />));
        outcomes.push({ label: 'Pool members', ...await read('pool-members:done') });
        for (const { label, pointer, top, bottom } of outcomes) {
            expect(pointer, label).toBe(true);
            expect(top, label).toBeGreaterThanOrEqual(0);
            expect(bottom, label).toBeLessThanOrEqual(viewport.height);
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
        spies.forEach(spy => spy.mockRestore());
        window.dispatchEvent(new Event('resize'));
        await browser.close();
    }
}, 120_000);
