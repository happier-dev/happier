import * as React from 'react';

import { createBrowserLiveStreamWebCodecsAdapter } from '@/sync/domains/machines/peer/mediation/stream/webCodecs';

import {
    AvccWebCodecsRenderer as SharedAvccWebCodecsRenderer,
    type AvccWebCodecsRendererProps,
} from './AvccWebCodecsRenderer.shared';

type CanvasProps = React.CanvasHTMLAttributes<HTMLCanvasElement> & React.RefAttributes<HTMLCanvasElement> & Readonly<{
    'data-testid': string;
}>;

export type { AvccWebCodecsRendererProps };

export function AvccWebCodecsRenderer(props: AvccWebCodecsRendererProps): React.ReactElement {
    const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
    const onReconfiguredRef = React.useRef(props.onReconfigured);
    onReconfiguredRef.current = props.onReconfigured;
    const adapter = React.useMemo(
        () => props.adapter ?? createBrowserLiveStreamWebCodecsAdapter({
            getCanvas: () => canvasRef.current,
            onFrameSize: (size) => onReconfiguredRef.current?.({ type: 'decoderReconfigured', ...size }),
        }),
        [props.adapter],
    );
    const canvasProps: CanvasProps = {
        ref: (node: HTMLCanvasElement | null) => {
            canvasRef.current = node;
        },
        style: {
            width: '100%',
            height: '100%',
        },
        'data-testid': `${props.testID}-webcodecs-canvas`,
    };

    return (
        <SharedAvccWebCodecsRenderer
            {...props}
            adapter={adapter}
            surface={React.createElement('canvas', canvasProps)}
        />
    );
}
