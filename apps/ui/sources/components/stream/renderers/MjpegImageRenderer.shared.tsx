import * as React from 'react';
import { Image, type ImageStyle, type StyleProp } from 'react-native';

const DEFAULT_FRAME_ACCESSIBILITY_LABEL = 'Live screen';

export function MjpegImageRenderer(props: Readonly<{
    frameUrl: string;
    testID: string;
    accessibilityLabel?: string;
    style?: StyleProp<ImageStyle>;
}>): React.ReactElement {
    return (
        <Image
            accessibilityRole="image"
            // The live picture is the content: a named image, never an unnamed one.
            accessibilityLabel={props.accessibilityLabel || DEFAULT_FRAME_ACCESSIBILITY_LABEL}
            resizeMode="contain"
            source={{ uri: props.frameUrl }}
            style={props.style}
            testID={props.testID}
        />
    );
}
