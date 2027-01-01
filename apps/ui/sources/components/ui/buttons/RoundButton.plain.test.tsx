import * as React from 'react';
import { expect, it } from 'vitest';

import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { flattenTestStyle, renderScreen } from '@/dev/testkit';
import { lightTheme } from '@/theme';

import { resolveHappierButtonChrome } from '../../../../../../packages/plugin-ui/src/presentation/interaction/buttonChrome';
import { RoundButton } from './RoundButton';

// A plugin's menu holds its own Buttons and controls the host draws: their words share one left edge and one height.
it.each(['normal', 'small'] as const)('starts a plain host button\'s words where a plugin\'s plain Button starts them (%s)', async (size) => {
    const screen = await renderScreen(<RoundButton title="Delete query" display="plain" size={size} testID="plain" onPress={() => {}} />);
    const styles = screen.findByTestId('plain')!.findAll(node => node.props?.style !== undefined).map(node => flattenTestStyle(node.props.style));
    const pill = styles.find(style => style.borderWidth !== undefined)!;
    const content = styles.find(style => style.paddingHorizontal !== undefined)!;
    const plugin = resolveHappierButtonChrome({ theme: projectPluginUiTheme(lightTheme), variant: 'plain', size, disabled: false, focused: false }).style as
        Readonly<{ borderWidth: number; paddingHorizontal: number; minHeight: number }>;
    expect(Number(pill.borderWidth) + Number(content.paddingHorizontal)).toBe(plugin.borderWidth + plugin.paddingHorizontal);
    expect(pill.minHeight).toBe(plugin.minHeight);
});
