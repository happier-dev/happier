import * as React from 'react';
import { Pressable, View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { HappierUiPlatformProvider } from '@happier-dev/plugin-ui/environment';
import { renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { iconOnlyComposerChipCases } = await import('./iconOnlyComposerChipCases.fixture');

afterEach(standardCleanup);

it('exposes an accessible name for each pinned icon-only composer button on native', async () => {
    const cases = iconOnlyComposerChipCases();
    const screen = await renderScreen(<HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}>
        {cases.map(([name, , chip]) => <View testID={name} key={name}>{chip}</View>)}
    </HappierUiPlatformProvider>);
    for (const [name, label] of cases) {
        const button = screen.findByTestId(name)?.findAllByType(Pressable)[0];
        expect.soft(button?.props.accessibilityRole, name).toBe('button');
        expect.soft(button?.props.accessibilityLabel, name).toBe(label);
    }
});
