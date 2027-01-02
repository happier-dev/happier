import * as React from 'react';
import { Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HAPPIER_FOCUS_RING_V1, isHappierFocusVisible } from '@happier-dev/plugin-ui/presentation';

import { focusNamedPaneRegion } from '@/components/appShell/panes/paneRegionFocus';
import { visuallyHiddenDomStyle } from '@/components/ui/accessibility/visuallyHiddenStyle';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { APP_SHELL_CONTENT_SHEET_TEST_ID } from './desktopChrome/desktopChromeMetrics';

/**
 * The first shell tab stop; its native anchor also serves pages without a pane host. It shows only to a
 * keyboard walk (`isHappierFocusVisible`): focus a webview or script places on it at launch stays hidden.
 * Shown, it stands at the top centre, clear of the window controls every desktop host draws at a corner.
 */
export function AppShellSkipLink({ topInset = 0 }: Readonly<{ topInset?: number }>) {
    const { theme } = useUnistyles();
    const [focused, setFocused] = React.useState(false);
    if (Platform.OS !== 'web') return null;

    return <a href={`#${APP_SHELL_CONTENT_SHEET_TEST_ID}`}
        onFocus={(event) => setFocused(isHappierFocusVisible(event.currentTarget))} onBlur={() => setFocused(false)}
        onClick={(event) => {
            if (focusNamedPaneRegion('main')) event.preventDefault();
        }}
        style={focused ? {
            position: 'absolute',
            top: topInset + theme.space.s8,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 4,
            maxWidth: `calc(100% - ${theme.space.s16}px)`,
            padding: `${theme.space.s8}px ${theme.space.s12}px`,
            backgroundColor: theme.colors.surface.base,
            borderRadius: theme.parts.secondaryButton.radius,
            outline: `${HAPPIER_FOCUS_RING_V1.widthPx}px solid ${theme.colors.border.focus}`,
            outlineOffset: HAPPIER_FOCUS_RING_V1.gapPx,
            textDecoration: 'none',
        } : visuallyHiddenDomStyle}>
        <Text variant="body" emphasis="semiBold" style={{ color: theme.colors.text.primary }}>{t('onboardingJourney.accessibility.skipToContent')}</Text>
    </a>;
}
