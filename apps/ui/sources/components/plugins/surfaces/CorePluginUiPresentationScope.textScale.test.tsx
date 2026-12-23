import * as React from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';

// The system text size is the Unistyles runtime's platform fact; everything below it stays real.
const runtime = vi.hoisted(() => ({ fontScale: 1.2 }));
vi.mock('react-native-unistyles', async () => {
    const base = await (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock();
    return { ...base, useUnistyles: () => ({ ...base.useUnistyles(), rt: { ...base.useUnistyles().rt, fontScale: runtime.fontScale } }) };
});
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const { StyleSheet } = await import('react-native');
const { CorePluginUiPresentationScope } = await import('./CorePluginUiPresentationScope');
const { readPluginUiHostTypography } = await import('./pluginUiThemeProjection');
const { storage } = await import('@/sync/domains/state/storageStore');
const { useHappierUiAccessibility } = await import('@happier-dev/plugin-ui/environment');
const { HappierText, resolveHappierWidgetSummaryHeightPx } = await import('@happier-dev/plugin-ui/presentation');
const { useWidgetSummaryHeightPx } = await import('@/components/widgets/frame/WidgetSummary');

describe('the text size shared plugin text is drawn and laid out at', () => {
    it('is the in-app size times the system size, for the words and for the room reserved for them', async () => {
        const previous = storage.getState();
        onTestFinished(() => storage.setState(previous, true));
        storage.setState({ localSettings: { ...previous.localSettings, uiFontScale: 1.5 } });
        const resolved = 1.5 * runtime.fontScale;
        const seen: { textScale?: number; summaryHeight?: number } = {};
        function Probe() {
            seen.textScale = useHappierUiAccessibility().textScale;
            seen.summaryHeight = useWidgetSummaryHeightPx({ unit: true, sentence: true });
            return null;
        }
        const screen = await renderScreen(<CorePluginUiPresentationScope>
            <Probe />
            <HappierText variant="body" testID="words">Agentenzeit</HappierText>
        </CorePluginUiPresentationScope>);
        onTestFinished(() => screen.unmount());

        expect(seen.textScale).toBeCloseTo(resolved, 5);
        const words = screen.findHostByTestId('words');
        const drawn = StyleSheet.flatten(words?.props.style) as { fontSize?: number };
        expect(drawn.fontSize).toBeCloseTo(readPluginUiHostTypography().body.fontSize * resolved, 1);
        // The words carry the whole size, so the system must not scale them a second time.
        expect(words?.props.allowFontScaling).toBe(false);
        expect(seen.summaryHeight).toBeCloseTo(
            resolveHappierWidgetSummaryHeightPx({ unit: true, sentence: true, textScale: resolved }), 5);
    });
});
