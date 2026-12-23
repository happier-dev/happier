import * as React from 'react';
import { Platform } from 'react-native';

import { HAPPIER_MIDDLE_ELLIPSIS_STYLE, splitForWebMiddleEllipsis, type FindTextRange } from '@happier-dev/plugin-ui/presentation';

import { FindHighlightedText } from '@/components/ui/text/FindHighlightedText';
import { Text, type AppTextProps } from '@/components/ui/text/Text';

const { row: ROW_STYLE } = HAPPIER_MIDDLE_ELLIPSIS_STYLE;
/** On more than one line the end takes the last one when it does not fit beside the start. */
const WRAPPING_ROW_STYLE = [ROW_STYLE, { flexWrap: 'wrap' }] as const;

/** The split is plugin-ui's, so a plugin row and a core row give up the same middle. */
export { splitForWebMiddleEllipsis };

type OneTextProps = Omit<AppTextProps, 'children' | 'numberOfLines' | 'ellipsizeMode'> & Readonly<{
    dataSet?: Readonly<Record<string, unknown>>;
    ref?: React.Ref<React.ComponentRef<typeof Text>>;
    /** The matched parts of the words, marked in whichever run holds them. */
    highlightRanges?: readonly FindTextRange[];
}>;

/**
 * One line whose end always shows whole while the middle gives way (a branch, a folder path). The web
 * draws only a tail ellipsis, so it is two runs there: the head shrinks with its own ellipsis.
 */
export function MiddleEllipsisText({ value, numberOfLines = 1, highlightRanges, ...props }: OneTextProps & Readonly<{
    value: string;
    /** How many lines the words may take before the middle gives way (a row's title at large text). */
    numberOfLines?: number;
}>): React.ReactElement {
    const split = Platform.OS === 'web' ? splitForWebMiddleEllipsis(value) : null;
    if (!split) return <Text {...props} numberOfLines={numberOfLines} ellipsizeMode="middle">{marked(value, highlightRanges)}</Text>;
    const wraps = numberOfLines > 1;
    // A wrapped end starts its line without the word space, which stays behind the start instead.
    const [head, tail] = wraps && split.tail.startsWith('\u00a0') ? [`${split.head}\u00a0`, split.tail.slice(1)] : [split.head, split.tail];
    // Each half is its own app Text, which would set the default face: they inherit the caller's instead (a mono id
    // stays mono, U8 R6 L2).
    return (
        <Text {...props} style={[props.style, wraps ? WRAPPING_ROW_STYLE : ROW_STYLE]}>
            <Text useDefaultTypography={false} style={split.headStyle} numberOfLines={wraps ? numberOfLines - 1 : 1} ellipsizeMode="tail">{marked(head, highlightRanges)}</Text>
            <Text useDefaultTypography={false} style={split.tailStyle} numberOfLines={1}>{marked(tail, highlightRanges, head.length)}</Text>
        </Text>
    );
}

/**
 * A title on a limited number of lines. A copy is told apart from its source by its closing bracket ("Project handoff
 * (fork 1)"), so a title that ends in one gives up its middle and keeps that end; every other title keeps its plain
 * tail ellipsis.
 */
export function TitleText({ children, highlightRanges, ...props }: OneTextProps & Pick<AppTextProps, 'ellipsizeMode'> & Readonly<{
    children: string;
    numberOfLines?: number;
}>): React.ReactElement {
    const { ellipsizeMode, ...rest } = props;
    return props.numberOfLines === undefined || splitForWebMiddleEllipsis(children, 'ending') === null
        ? <Text {...rest} ellipsizeMode={ellipsizeMode}>{marked(children, highlightRanges)}</Text>
        : <MiddleEllipsisText {...rest} value={children} highlightRanges={highlightRanges} />;
}

function marked(text: string, ranges: readonly FindTextRange[] | undefined, offset = 0): React.ReactNode {
    const own = ranges?.flatMap((range) => {
        const start = Math.max(0, range.start - offset);
        const end = Math.min(text.length, range.end - offset);
        return start < end ? [{ ...range, start, end }] : [];
    });
    return own?.length ? <FindHighlightedText text={text} ranges={own} /> : text;
}
