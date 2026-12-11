import { HAPPIER_BALANCED_TEXT_WRAP, HAPPIER_STATE_SIZE_METRICS, HappierInfoTile, type HappierStateSize } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { Typography } from '@/constants/Typography';
import { Text } from '@/components/ui/text/Text';

type CenteredInfoTileProps = Readonly<{
    icon?: React.ReactNode;
    /** The mark's gap to the title when it is not the size step's glyph (a scene keeps its own). */
    iconGap?: number;
    title: string;
    /** Optional glyph decoration within the existing title typography. */
    titleContent?: React.ReactNode;
    description: React.ReactNode;
    titleTestID?: string;
    descriptionTestID?: string;
    paddingHorizontal?: number;
    paddingVertical?: number;
    /** The container's size step (pane, details, page, phone): measure, glyph gap and type. */
    size?: HappierStateSize;
    /** An unsized state's type: a page state's hero headline and intro (`HAPPIER_EMPTY_STATE_FRAME.pageType`). */
    type?: React.ComponentProps<typeof HappierInfoTile>['type'];
    /** A wait's words: one quiet body line, the shared tile's `quietTitle`. */
    quietTitle?: boolean;
    /** The title is a heading at this level: 1 when the state is the whole page, 2 under a page's own header. */
    headingLevel?: 1 | 2;
}>;

/**
 * Happier core's centered-info-tile adapter.
 *
 * The layout — the full-width centered column, the 32/16 padding pair and the
 * 520pt readable measure — is the shared presentation owner (UI-T27), which the
 * plugin loading/empty/error states render too. This adapter supplies the one
 * thing core owns: its Unistyles typography, rendered through core's own `Text`
 * so the `uiFontScale` local setting still applies (§3.10.8).
 */
export const CenteredInfoTile = React.memo((props: CenteredInfoTileProps) => {
    const { theme } = useUnistyles();
    const metrics = props.size ? HAPPIER_STATE_SIZE_METRICS[props.size] : null;
    // A sized state takes its size step's type; an unsized page state its hero type; else core's defaults.
    const type = metrics ?? props.type ?? null;

    return (
        <HappierInfoTile
            // The glyph stands alone above the title, with room to breathe rather than touching it.
            icon={props.icon ? <View style={{ marginBottom: props.iconGap ?? metrics?.glyphGapPx ?? 12 }}>{props.icon}</View> : undefined}
            paddingHorizontal={props.paddingHorizontal}
            paddingVertical={props.paddingVertical}
            size={props.size}
            title={
                <Text
                    testID={props.titleTestID}
                    accessibilityRole={props.headingLevel ? 'header' : undefined}
                    aria-level={props.headingLevel}
                    style={{
                        fontSize: props.quietTitle ? type?.body.fontSize ?? 14 : type?.title.fontSize ?? 18,
                        ...(props.quietTitle ? { lineHeight: type?.body.lineHeight ?? 20 } : type ? { lineHeight: type.title.lineHeight } : null),
                        ...(props.type && !metrics ? { letterSpacing: props.type[props.quietTitle ? 'body' : 'title'].letterSpacing } : null),
                        ...Typography.default(props.quietTitle ? undefined : 'semiBold'),
                        color: props.quietTitle ? theme.colors.text.secondary : theme.colors.text.primary,
                        textAlign: 'center',
                        marginBottom: metrics?.bodyGapPx ?? 6,
                        ...HAPPIER_BALANCED_TEXT_WRAP,
                    }}
                >
                    {props.titleContent ?? props.title}
                </Text>
            }
            description={
                <Text
                    testID={props.descriptionTestID}
                    style={{
                        fontSize: type?.body.fontSize ?? 14,
                        ...Typography.default(),
                        color: theme.colors.text.secondary,
                        textAlign: 'center',
                        lineHeight: type?.body.lineHeight ?? 20,
                        ...(props.type && !metrics ? { letterSpacing: props.type.body.letterSpacing } : null),
                        ...HAPPIER_BALANCED_TEXT_WRAP,
                    }}
                >
                    {props.description}
                </Text>
            }
        />
    );
});

CenteredInfoTile.displayName = 'CenteredInfoTile';
