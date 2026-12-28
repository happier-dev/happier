import * as React from 'react';
import { StyleSheet, View } from 'react-native';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { PhoneFloatingChromeFixture } from '@/dev/testkit/fixtures/phoneFloatingChromeFixture';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';

installSettingsViewCommonModuleMocks();

const { SessionCockpitFullscreenSurface } = await import('./SessionCockpitFullscreenSurface');
const { AgentContentView } = await import('@/components/sessions/transcript/AgentContentView');

describe('a Session scene on a phone', () => {
    it.each([
        { bar: 56, voice: 70 },
        { bar: 56, voice: 0 },
        { bar: 0, voice: 70 },
    ])('keeps its composer above the tab bar ($bar) and the Voice bar ($voice), each cleared once', async ({ bar, voice }) => {
        const screen = await renderScreen(<PhoneFloatingChromeFixture bar={bar} voice={voice}>
            <SessionCockpitFullscreenSurface screenTestID="scene" safeAreaPadding={false}>
                <AgentContentView input={<View testID="composer" />} content={<View />} />
            </SessionCockpitFullscreenSurface>
        </PhoneFloatingChromeFixture>);
        let cleared = 0;
        for (let node = screen.findHostByTestId('composer'); node; node = node.parent) {
            if (typeof node.type === 'string') cleared += Number(StyleSheet.flatten(node.props.style)?.paddingBottom ?? 0);
        }
        expect(cleared).toBe(bar + voice);
        expect(StyleSheet.flatten(screen.findHostByTestId('scene')?.props.style)?.paddingBottom).toBe(bar + voice);
        await screen.unmount();
    });
});
