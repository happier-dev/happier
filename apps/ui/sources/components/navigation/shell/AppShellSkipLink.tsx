import * as React from 'react';
import { Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HAPPIER_FOCUS_RING_V1 } from '@happier-dev/plugin-ui/presentation';

import { focusNamedPaneRegion } from '@/components/appShell/panes/paneRegionFocus';
import { visuallyHiddenDomStyle } from '@/components/ui/accessibility/visuallyHiddenStyle';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { APP_SHELL_CONTENT_SHEET_TEST_ID } from './desktopChrome/desktopChromeMetrics';

/** The first shell tab stop; its native anchor also serves pages without a pane host. */
export function AppShellSkipLink() {
    const { theme } = useUnistyles();
    const [focused, setFocused] = React.useState(false);
    if (Platform.OS !== 'web') return null;

    return <a href={`#${APP_SHELL_CONTENT_SHEET_TEST_ID}`}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onClick={(event) => {
            if (focusNamedPaneRegion('main')) event.preventDefault();
        }}
        style={focused ? {
            position: 'absolute',
            top: theme.space.s8,
            left: theme.space.s8,
            zIndex: 4,
            maxWidth: `calc(100% - ${theme.space.s16}px)`,
            padding: `${theme.space.s8}px ${theme.space.s12}px`,
            backgroundColor: theme.colors.surface.base,
            color: theme.colors.text.primary,
            borderRadius: theme.parts.secondaryButton.radius,
            outline: `${HAPPIER_FOCUS_RING_V1.widthPx}px solid ${theme.colors.border.focus}`,
            outlineOffset: HAPPIER_FOCUS_RING_V1.gapPx,
            textDecoration: 'none',
        } : visuallyHiddenDomStyle}>
        <Text variant="body" emphasis="semiBold">{t('onboardingJourney.accessibility.skipToContent')}</Text>
    </a>;
}
