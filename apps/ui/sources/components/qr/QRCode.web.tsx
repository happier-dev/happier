import React from 'react';
import { View } from 'react-native';

import { qrSvgShapes } from './qrSvgShapes';

interface QRCodeProps {
    data: string;
    size?: number;
    errorCorrectionLevel?: 'low' | 'medium' | 'quartile' | 'high';
    foregroundColor?: string;
    backgroundColor?: string;
}

export const QRCode = React.memo((props: QRCodeProps) => {
    const {
        data,
        size = 200,
        errorCorrectionLevel = 'medium',
        foregroundColor = '#000000',
        backgroundColor = '#FFFFFF'
    } = props;

    const { moduleSize, shapes } = React.useMemo(() => qrSvgShapes(data, size, errorCorrectionLevel), [data, size, errorCorrectionLevel]);

    return (
        <View style={{ width: size, height: size }}>
            <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ display: 'block', borderRadius: moduleSize }}>
                {/* The quiet zone is the only shape painted in the background colour. */}
                <rect x={0} y={0} width={size} height={size} fill={backgroundColor} />
                {shapes.map((shape, index) => shape.kind === 'path'
                    ? <path key={index} d={shape.d} fill={foregroundColor} fillRule={shape.evenOdd ? 'evenodd' : undefined} />
                    : <rect key={index} x={shape.x} y={shape.y} width={shape.width} height={shape.height} rx={shape.radius} ry={shape.radius} fill={foregroundColor} />)}
            </svg>
        </View>
    );
});
