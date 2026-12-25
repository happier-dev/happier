import React from 'react';
import { View } from 'react-native';
import { createQRMatrix, QR_PAPER_COLOR } from './qrMatrix';
import { qrSvgShapes } from './qrSvgShapes';

export interface QRCodeProps {
    data: string;
    size?: number;
    errorCorrectionLevel?: 'low' | 'medium' | 'quartile' | 'high';
    /**
     * Leave a two-module margin inside `size` (default). A caller whose own paper already gives the code its quiet
     * zone turns it off, so the modules fill the size instead of shrinking by a margin nobody sees.
     */
    quietZone?: boolean;
    /**
     * Pixels the code may spill past `size` on each side, into a quiet zone its paper draws around it, so a code a
     * few pixels too wide for whole-pixel modules keeps the larger module instead of halving it.
     */
    bleed?: number;
    foregroundColor?: string;
    backgroundColor?: string;
}

export const QRCode = React.memo((props: QRCodeProps) => {
    const {
        data,
        size = 200,
        errorCorrectionLevel = 'medium',
        foregroundColor = '#000000',
        backgroundColor = QR_PAPER_COLOR,
        quietZone = true,
        bleed = 0,
    } = props;
    const margin = quietZone ? 4 : 0;

    // Generate QR matrix
    const qrMatrix = React.useMemo(() => {
        return createQRMatrix(data, errorCorrectionLevel);
    }, [data, errorCorrectionLevel]);

    // One module is a whole number of device pixels, and the code sits centred on the pixel grid,
    // so edges stay sharp at any size (a 72 px store code smeared when modules were fractional and
    // overlapped their neighbours by a pixel to hide antialiasing seams).
    const pixelRatio = typeof window !== 'undefined' && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
    const modulesAcross = qrMatrix.size + margin;
    const snappedModule = Math.max(1, Math.floor(((size + 2 * bleed) * pixelRatio) / modulesAcross)) / pixelRatio;
    // A pairing card already has a quiet zone. If whole-pixel snapping still undersizes its ink,
    // rasterize evenly spaced edges across the paper instead of dropping to the next smaller grid.
    const fillPaper = bleed > 0 && snappedModule * modulesAcross < size;
    const moduleSize = fillPaper ? size / modulesAcross : snappedModule;
    const origin = Math.round(((size - moduleSize * qrMatrix.size) / 2) * pixelRatio) / pixelRatio;

    // The modules and finder patterns come from the one QR geometry owner, laid on this snapped grid.
    const shapes = React.useMemo(
        () => qrSvgShapes(qrMatrix, { moduleSize, origin, cornerRadius: Math.min(moduleSize / 3, size * 0.01) }),
        [qrMatrix, moduleSize, origin, size],
    );

    return (
        <View
            style={{
                width: size,
                height: size,
            }}
        >
            <svg
                data-qr-ink=""
                width={size}
                height={size}
                viewBox={`0 0 ${size} ${size}`}
                shapeRendering={fillPaper ? 'crispEdges' : undefined}
                style={{ display: 'block', borderRadius: moduleSize, overflow: bleed > 0 ? 'visible' : undefined }}
            >
                {/* The quiet zone is the only shape painted in the background colour. */}
                <rect
                    x={0}
                    y={0}
                    width={size}
                    height={size}
                    fill={backgroundColor}
                />
                {shapes.map((shape, index) => shape.kind === 'path'
                    ? <path key={index} d={shape.d} fill={foregroundColor} fillRule={shape.evenOdd ? 'evenodd' : undefined} />
                    : <rect key={index} x={shape.x} y={shape.y} width={shape.width} height={shape.height} rx={shape.radius} ry={shape.radius} fill={foregroundColor} />)}
            </svg>
        </View>
    );
});
