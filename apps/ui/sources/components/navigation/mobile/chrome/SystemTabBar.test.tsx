import * as React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';

const boundary = vi.hoisted(() => ({ module: null as null | { isSupported?: boolean }, view: vi.fn() }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));
vi.mock('expo-modules-core', () => ({
    requireOptionalNativeModule: () => boundary.module,
    requireNativeViewManager: () => {
        boundary.view();
        return (props: Record<string, unknown>) => React.createElement('NativeSystemTabBar', props);
    },
}));

describe('system tab bar native capability admission', () => {
    it.each([
        ['missing module', null, false],
        ['older module without a capability declaration', {}, false],
        ['unsupported native runtime', { isSupported: false }, false],
        ['supported native runtime', { isSupported: true }, true],
    ] as const)('uses the native bar only for a supported declaration: %s', async (_name, module, available) => {
        vi.resetModules();
        boundary.module = module;
        boundary.view.mockClear();
        const { SystemTabBar, systemTabBarAvailable } = await import('./SystemTabBar');
        expect(systemTabBarAvailable).toBe(available);
        const screen = await renderScreen(<SystemTabBar items={[]} selectedId="sessions" hidden={false}
            showLabels={true} tintColor="#000000" onPress={() => {}} />);
        expect(screen.tree.root.findAllByType('NativeSystemTabBar' as never)).toHaveLength(available ? 1 : 0);
        expect(boundary.view).toHaveBeenCalledTimes(available ? 1 : 0);
        standardCleanup();
    });

    it('keeps a referentially stable zero-size style and coalesces iOS prop reconciliation once per commit', async () => {
        vi.resetModules();
        boundary.module = { isSupported: true };
        boundary.view.mockClear();
        const { SystemTabBar } = await import('./SystemTabBar');
        const onPress = () => {};
        const screen = await renderScreen(<SystemTabBar items={[]} selectedId="sessions" hidden={false}
            showLabels={true} tintColor="#000000" onPress={onPress} />);
        const firstStyle = screen.tree.root.findByType('NativeSystemTabBar' as never).props.style;
        await screen.update(<SystemTabBar items={[]} selectedId="inbox" hidden={false}
            showLabels={true} tintColor="#000000" onPress={onPress} />);
        const secondStyle = screen.tree.root.findByType('NativeSystemTabBar' as never).props.style;
        expect(firstStyle).toEqual({ width: 0, height: 0 });
        expect(secondStyle).toBe(firstStyle);
        standardCleanup();

        const swiftSource = readFileSync(
            join(process.cwd(), 'modules/happier-system-tab-bar/ios/HappierSystemTabBarModule.swift'),
            'utf8',
        );
        const viewBlock = swiftSource.slice(
            swiftSource.indexOf('View(HappierSystemTabBarView.self)'),
            swiftSource.indexOf('fileprivate static var isSupported'),
        );
        const propLines = viewBlock.split('\n').filter((line) => line.includes('Prop("'));
        expect(propLines.length).toBe(7);
        for (const propLine of propLines) {
            expect(propLine).not.toContain('view.reconcile()');
        }
        expect(viewBlock).toContain('OnViewDidUpdateProps { (view: HappierSystemTabBarView) in view.reconcile() }');
    });
});
