import * as React from 'react';
import { Platform } from 'react-native';

import { Text, type AppTextProps } from './Text';
import {
    WEB_START_ELLIPSIS_CONTAINER_TEXT_STYLE,
    WEB_START_ELLIPSIS_CONTENT_TEXT_STYLE,
} from './webStartEllipsisTextStyles';

/** A single line that keeps the end of a path or other value in view. */
export function StartEllipsisText({ children, style, ...props }: Omit<AppTextProps, 'children' | 'numberOfLines' | 'ellipsizeMode'> & Readonly<{
    children: string;
}>): React.ReactElement {
    const isWeb = Platform.OS === 'web';
    return (
        <Text
            {...props}
            numberOfLines={1}
            ellipsizeMode="head"
            style={[style, isWeb ? WEB_START_ELLIPSIS_CONTAINER_TEXT_STYLE : null]}
        >
            {isWeb ? <Text style={WEB_START_ELLIPSIS_CONTENT_TEXT_STYLE}>{children}</Text> : children}
        </Text>
    );
}
