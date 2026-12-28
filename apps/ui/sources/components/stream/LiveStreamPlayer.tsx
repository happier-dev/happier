import * as React from 'react';
import { View } from 'react-native';
import { HappierLiveStreamPlayer, type HappierLiveStreamPlayerHost } from '@happier-dev/plugin-ui/presentation';
import { reduceLiveStreamPlayerDisplayState, type LiveStreamPlayerDisplayState } from '@/sync/domains/machines/peer/mediation/stream/player';
import { t } from '@/text';
import { StreamDiagnosticsOverlay } from './StreamDiagnosticsOverlay';
import { StreamFallbackRenderer } from './StreamFallbackRenderer';
import { AvccWebCodecsRenderer, type AvccWebCodecsRendererProps } from './renderers/AvccWebCodecsRenderer';
import { MjpegImageRenderer } from './renderers/MjpegImageRenderer';
import { streamPlayerStyles } from './styles';

export type { LiveStreamPlayerDisplayState };
type AvccInput = Omit<AvccWebCodecsRendererProps, 'style' | 'testID'>;

type StreamHost = HappierLiveStreamPlayerHost<LiveStreamPlayerDisplayState, AvccInput>;
type OnImageSize = NonNullable<React.ComponentProps<typeof MjpegImageRenderer>['onImageSize']>;

function renderImage(input: Parameters<StreamHost['renderImage']>[0], onImageSize?: OnImageSize) {
    return <MjpegImageRenderer {...input} onImageSize={onImageSize}
        accessibilityLabel={t('streamPlayer.frameAccessibilityLabel')} style={streamPlayerStyles.frame} />;
}

const host: StreamHost = {
    reduceDisplayState: reduceLiveStreamPlayerDisplayState,
    renderRoot: (children, input) => <View testID={input.testID} style={streamPlayerStyles.root}>{children}</View>,
    renderSurface: (children) => <View style={streamPlayerStyles.surface}>{children}</View>,
    renderImage,
    renderAvcc: (input) => (
        <AvccWebCodecsRenderer
            {...input}
            frameAccessibilityLabel={input.frameAccessibilityLabel ?? t('streamPlayer.frameAccessibilityLabel')}
            style={streamPlayerStyles.frame}
        />
    ),
    renderFallback: (input) => <StreamFallbackRenderer {...input} />,
    renderDiagnostics: (input) => <StreamDiagnosticsOverlay {...input} />,
};

/** Host transport, decoder and themed leaves bind the shared presentation owner. */
export function LiveStreamPlayer(props: Readonly<{
    state: LiveStreamPlayerDisplayState;
    avcc?: AvccInput;
    statusOwnedByHost?: boolean;
    testID: string;
    onImageSize?: OnImageSize;
}>): React.ReactElement {
    const { onImageSize, ...player } = props;
    const playerHost = React.useMemo(() => onImageSize
        ? { ...host, renderImage: (input: Parameters<StreamHost['renderImage']>[0]) => renderImage(input, onImageSize) }
        : host, [onImageSize]);
    return <HappierLiveStreamPlayer {...player} host={playerHost} />;
}

/** Only dimensions that change what is visible update the viewer's geometry. */
export function useDisplayedFrameSize() {
    type FrameSize = Readonly<{ width: number; height: number }>;
    const [frameSize, setFrameSize] = React.useState<FrameSize | null>(null);
    const previous = React.useRef<FrameSize | null>(null);
    const onImageSize = React.useCallback((width: number, height: number) => {
        if (!(width > 0 && height > 0) || (previous.current?.width === width && previous.current.height === height)) return;
        const size = { width, height };
        previous.current = size;
        setFrameSize(size);
    }, []);
    return { frameSize, onImageSize };
}
