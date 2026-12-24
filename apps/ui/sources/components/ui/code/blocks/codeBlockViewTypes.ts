import type * as React from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import type { FindTextRange } from '@happier-dev/plugin-ui/presentation';

export type CodeBlockViewProps = Readonly<{
    code: string;
    language?: string | null;
    showHeaderRow?: boolean;
    selectable?: boolean;
    wrap?: boolean;
    showCopyButton?: boolean;
    headerLeft?: React.ReactNode;
    headerRight?: React.ReactNode;
    scrollTestID?: string;
    containerStyle?: StyleProp<ViewStyle>;
    findRanges?: readonly FindTextRange[];
    /** 1-based lines drawn on a failure band (the line a stack frame threw at); unwrapped blocks only. */
    markedLines?: readonly number[];
    /**
     * More code is still arriving. Web highlights a block as a whole, so it keeps plain code text until
     * the block stops growing; native highlights per line and repeats only the changed line.
     */
    growing?: boolean;
    /** How much of long code shows first, where what stands beneath it must stay in view. Copy takes all of it. */
    firstPartCharacters?: number;
}>;
