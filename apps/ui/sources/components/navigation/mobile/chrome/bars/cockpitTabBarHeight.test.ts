import { describe, expect, it } from 'vitest';

import { resolveCockpitTabBarHeight } from './CockpitTabBar';
import { darkTheme, lightTheme } from '@/theme';
import { resolveGlassRimStyle } from '@/shadowElevation';

describe('the cockpit tab bar height reserved before it draws', () => {
    it('counts the glass edge the capsule draws, so the first reservation is the measured bar in light and dark', () => {
        const metrics = { tabPaddingVertical: 6, iconSize: 24, showLabels: false } as const;
        const height = (theme: typeof lightTheme, platformOS: string) => resolveCockpitTabBarHeight({ metrics, bottomInset: 0, platformOS, theme });
        // The dark capsule's even edge adds its width above and below the row (2026-12-02: 58 drawn on web, 56 reserved).
        expect(height(lightTheme, 'web')).toBe(56);
        expect(height(darkTheme, 'web')).toBe(58);
        // Natively the edge draws at its own width.
        expect(height(darkTheme, 'android') - height(lightTheme, 'android')).toBe(2 * (resolveGlassRimStyle(darkTheme).borderWidth ?? 0));
    });
});
