import * as React from 'react';
import { Image, type ImageStyle, type StyleProp } from 'react-native';

const DEFAULT_FRAME_ACCESSIBILITY_LABEL = 'Live screen';

export function MjpegImageRenderer(props: Readonly<{
    frameUrl: string;
    testID: string;
    accessibilityLabel?: string;
    style?: StyleProp<ImageStyle>;
    onImageSize?: (width: number, height: number) => void;
}>): React.ReactElement {
    const { onImageSize } = props;
    const onLoad = React.useCallback<NonNullable<React.ComponentProps<typeof Image>['onLoad']>>(({ nativeEvent }) => {
        // React Native Web forwards the event from the image it already decoded.
        const source = nativeEvent.source;
        if (source) onImageSize?.(source.width, source.height);
        else if ('target' in nativeEvent && typeof HTMLImageElement !== 'undefined' && nativeEvent.target instanceof HTMLImageElement) {
            onImageSize?.(nativeEvent.target.naturalWidth, nativeEvent.target.naturalHeight);
        }
    }, [onImageSize]);
    return (
        <Image
            accessibilityRole="image"
            // The live picture is the content: a named image, never an unnamed one.
            accessibilityLabel={props.accessibilityLabel || DEFAULT_FRAME_ACCESSIBILITY_LABEL}
            resizeMode="contain"
            onLoad={onImageSize ? onLoad : undefined}
            source={{ uri: props.frameUrl }}
            style={props.style}
            testID={props.testID}
        />
    );
}
