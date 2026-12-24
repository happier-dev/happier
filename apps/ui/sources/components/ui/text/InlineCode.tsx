import * as React from 'react';
import type { StyleProp, TextStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HappierInlineCode, renderHappierInlineCodeText, type HappierInlineCodeTextProps } from '@happier-dev/plugin-ui/presentation';

import { Typography } from '@/constants/Typography';
import { Text } from '@/components/ui/text/Text';
import { resolveInlineCodePaint } from './inlineCodePaint';

/** Core's text owner, so the chip follows the user's font scale. */
function InlineCodeText(props: HappierInlineCodeTextProps) {
    return <Text {...{ dataSet: props.dataSet }} testID={props.testID} style={props.style as StyleProp<TextStyle>}>{props.children}</Text>;
}

/**
 * Happier core's binding of the shared inline code chip (`@happier-dev/plugin-ui/presentation`, the same
 * owner plugin surfaces draw with): it supplies only core's text owner, mono face, inks and the
 * density-aware `s4` inset.
 */
export const InlineCode = React.memo((props: Readonly<{
    children: React.ReactNode;
    style?: StyleProp<TextStyle>;
    testID?: string;
    /** Code inside a larger line, such as a page title, at that line's own scale. */
    fontSizePx?: number;
    /** Code words in a title: they keep the title's ink, and may break onto the next line, so the title is read whole. */
    inTitle?: boolean;
}>) => {
    const { theme } = useUnistyles();
    const paint = resolveInlineCodePaint(theme);
    return (
        <HappierInlineCode
            Text={InlineCodeText}
            testID={props.testID}
            fontSizePx={props.fontSizePx}
            inTitle={props.inTitle}
            fontFamily={Typography.mono().fontFamily}
            ink={paint.foreground.color}
            // Ink, not a surface step: the dark raised card is `surface.elevated` itself, so a chip filled
            // with it vanished on every card. The same selection ink the transcript's Markdown code uses.
            fill={paint.background.color}
            paddingHorizontalPx={theme.space.s4}
            {...(props.style === undefined ? {} : { style: props.style as HappierInlineCodeTextProps['style'] })}
        >
            {props.children}
        </HappierInlineCode>
    );
});

/** A finding's title, or a sentence around one, as its Text's children: the words between backticks are code. */
export function withInlineCode(text: string, fontSizePx?: number): React.ReactNode {
    return renderHappierInlineCodeText(text, (code) => <InlineCode inTitle fontSizePx={fontSizePx}>{code}</InlineCode>);
}
