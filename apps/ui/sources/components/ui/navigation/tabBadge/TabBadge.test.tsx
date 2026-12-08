import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { flattenTestStyle, renderScreen } from '@/dev/testkit';
import { parseThemeColor, themeContrastRatio } from '@/theme/themeContrastMath';

// The dark theme is where an accent fill turns light; render the badge against the real palette.
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit');
    const { darkTheme } = await import('@/theme');
    return createUnistylesMock({ theme: darkTheme as unknown as Record<string, unknown> });
});

describe('TabBadge', () => {
    it('keeps a neutral count legible on its accent fill in the dark theme', async () => {
        const { TabBadge } = await import('./TabBadge');
        const screen = await renderScreen(<TabBadge variant="count" value={3} tone="neutral" testID="badge" />);

        const badge = screen.findAll((node) => typeof node.type === 'string' && node.props?.testID === 'badge')[0];
        const label = screen.findAll((node) => typeof node.type === 'string' && String(node.type) === 'Text')[0];
        const fill = String(flattenTestStyle(badge?.props?.style).backgroundColor);
        const ink = String(flattenTestStyle(label?.props?.style).color);

        expect(themeContrastRatio(parseThemeColor(ink), parseThemeColor(fill))).toBeGreaterThanOrEqual(4.5);
    });
});
