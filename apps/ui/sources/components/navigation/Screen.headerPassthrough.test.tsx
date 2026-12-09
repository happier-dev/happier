// @vitest-environment jsdom
import * as React from 'react';
import { useNavigation, type NavigationProp, type ParamListBase } from 'expo-router/build/react-navigation/native/index';
import { SafeAreaProviderCompat, Screen } from 'expo-router/build/react-navigation/elements/index';
import { Pressable, View } from 'react-native';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit/render/renderScreen';

vi.unmock('expo-router/build/react-navigation/native/index');
vi.mock('expo-router', async () => await vi.importActual('expo-router'));
const { ExpoRoot } = await import('expo-router');
const { getMockContext } = await import('expo-router/build/testing-library/mock-config');

function Subject({ transparent }: { transparent: boolean }) {
    // The elements Screen takes a navigator's navigation object; name that view through the library's typed hook.
    const navigation = useNavigation<NavigationProp<ParamListBase>>();
    return (
        <SafeAreaProviderCompat>
            <Screen
                focused
                navigation={navigation}
                route={{ key: 'home', name: 'home' }}
                headerTransparent={transparent}
                header={<Pressable testID="header-control" />}
            >
                <Pressable testID="content-control" />
            </Screen>
        </SafeAreaProviderCompat>
    );
}

describe('installed navigation Screen header hit testing', () => {
    // The host renderer has no native/browser hit testing. Assert the actual
    // wrapper's platform contract; loaded-browser QA verifies pointer delivery.
    it.each([true, false])('passes through only a transparent header (%s)', async (transparent) => {
        const context = getMockContext({ index: () => <Subject transparent={transparent} /> });
        const screen = await renderScreen(
            <ExpoRoot context={context} location={new URL('http://localhost/')} />,
        );
        try {
            const control = screen.findByTestId('header-control');
            expect(control).not.toBeNull();
            let innerHeader = control!.parent;
            while (innerHeader && innerHeader.type !== View) innerHeader = innerHeader.parent;
            expect(innerHeader?.type).toBe(View);
            expect(innerHeader?.props.pointerEvents).toBe('box-none');
            let outerHeader = innerHeader?.parent;
            while (outerHeader && outerHeader.type !== View) outerHeader = outerHeader.parent;
            expect(outerHeader?.type).toBe(View);
            expect(outerHeader?.props.pointerEvents).toBe(transparent ? 'box-none' : undefined);
            expect(screen.findByTestId('content-control')).not.toBeNull();
        } finally {
            await screen.unmount();
        }
    });
});
