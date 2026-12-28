import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { useFeatureDecisions } from '@/hooks/server/useFeatureDecision';

import { browserSurfaceFeatureScope, resolveBrowserSurfaceUnavailableReason } from './browserSurfaceAvailability';
import { resolveReasonCopy } from '@/sync/domains/surfaces/copy';
import { t } from '@/text';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';

const LAUNCHER_FEATURES = ['browser', 'browser.viewTargets'] as const;

/**
 * Opens the browser's launchpad in Details. The canonical `IconButton` (plain), so it has the
 * tooltip, hover, pressed and keyboard focus ring every neighbouring header action has, and its
 * disabled state says why (H-UX F-7). Callers choose only the size of their row and, in coloured
 * chrome, the glyph colour.
 */
export function BrowserSurfaceOpenButton(props: Readonly<{
    onPress: () => void;
    serverId?: string | null;
    testID: string;
    size: number;
    /** The chrome's own glyph colour (the session header); omitted, the button's default tint. */
    iconColor?: string;
    /** Horizontal gap the caller's row leaves to the neighbouring actions; the hit area reaches half of it. */
    interactiveTargetGapPx?: number;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const decisions = useFeatureDecisions(LAUNCHER_FEATURES, browserSurfaceFeatureScope(props.serverId));
    const disabledReason = resolveBrowserSurfaceUnavailableReason({
        browserEnabled: decisions.browser?.state === 'enabled',
        viewTargetsEnabled: decisions['browser.viewTargets']?.state === 'enabled',
    });
    const disabled = disabledReason !== null;
    const label = disabled ? t('browserSurface.openDisabledA11y') : t('browserSurface.openA11y');
    const glyphProps = props.iconColor
        ? { icon: <Icon name="globe" size={ICON_SIZE.sm} color={disabled ? theme.colors.text.disabled : props.iconColor} /> }
        : { iconName: 'globe' as const, iconSize: ICON_SIZE.sm };

    return (
        <IconButton
            testID={props.testID}
            variant="plain"
            size={props.size}
            interactiveTargetGapPx={props.interactiveTargetGapPx}
            accessibilityLabel={label}
            tooltip={t('browserSurface.openHint')}
            disabled={disabled}
            disabledReason={disabled && disabledReason
                ? resolveReasonCopy({ reasonCode: disabledReason, kind: 'browserSurface' }).message
                : undefined}
            onPress={props.onPress}
            {...glyphProps}
        />
    );
}
