import React from 'react';
import { Canvas, Path, RoundedRect, DiffRect, rrect, rect, Group } from '@shopify/react-native-skia';
import { createQRMatrix, QR_PAPER_COLOR } from './qrMatrix';

// Check if point is in a locator pattern area
function isInLocatorPattern(x: number, y: number, matrixSize: number): boolean {
    // Top-left pattern
    if (x < 7 && y < 7) return true;
    // Top-right pattern  
    if (x >= matrixSize - 7 && y < 7) return true;
    // Bottom-left pattern
    if (x < 7 && y >= matrixSize - 7) return true;
    return false;
}

// Generate compact subpath string for a rectangle with selective rounded corners
function getRectPath(x: number, y: number, w: number, h: number,
    tlr: number, trr: number, brr: number, blr: number): string {
    return `M ${x} ${y + tlr} A ${tlr} ${tlr} 0 0 1 ${x + tlr} ${y} L ${x + w - trr} ${y} A ${trr} ${trr} 0 0 1 ${x + w} ${y + trr} L ${x + w} ${y + h - brr} A ${brr} ${brr} 0 0 1 ${x + w - brr} ${y + h} L ${x + blr} ${y + h} A ${blr} ${blr} 0 0 1 ${x} ${y + h - blr} Z`;
}

export interface QRCodeProps {
    data: string;
    size?: number;
    errorCorrectionLevel?: 'low' | 'medium' | 'quartile' | 'high';
    /**
     * Leave a two-module margin inside `size` (default). A caller whose own paper already gives the code its quiet
     * zone turns it off, so the modules fill the size instead of shrinking by a margin nobody sees.
     */
    quietZone?: boolean;
    /** Web snaps modules to whole pixels and may spill this far into its paper; native modules already fill `size`. */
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
    } = props;
    const margin = quietZone ? 4 : 0;

    // Generate QR matrix
    const qrMatrix = React.useMemo(() => {
        return createQRMatrix(data, errorCorrectionLevel);
    }, [data, errorCorrectionLevel]);

    // Calculate module size
    const moduleSize = size / (qrMatrix.size + margin);

    // Merge all QR modules into a single compound Skia Path to avoid mounting hundreds of per-module Skia nodes.
    const modulesPath = React.useMemo(() => {
        const subpaths: string[] = [];
        const cornerRadius = Math.min(moduleSize / 3, size * 0.01);
        const span = moduleSize + 1; // Slight overlap to avoid gaps

        for (let y = 0; y < qrMatrix.size; y++) {
            const top = y * moduleSize - 0.5;
            for (let x = 0; x < qrMatrix.size; x++) {
                // Skip locator pattern areas
                if (isInLocatorPattern(x, y, qrMatrix.size)) continue;

                const neighbors = qrMatrix.getNeighbors(x, y);

                if (neighbors.current) {
                    let tlr = 0, trr = 0, brr = 0, blr = 0;

                    // Calculate rounded corners based on neighbors
                    if (!neighbors.top && !neighbors.left) tlr = cornerRadius;    // top-left
                    if (!neighbors.top && !neighbors.right) blr = cornerRadius;   // bottom-left (when no top and no right)
                    if (!neighbors.bottom && !neighbors.left) trr = cornerRadius; // top-right (when no bottom and no left)
                    if (!neighbors.bottom && !neighbors.right) brr = cornerRadius; // bottom-right

                    const left = x * moduleSize - 0.5;
                    if (tlr || trr || brr || blr) {
                        subpaths.push(getRectPath(left, top, span, span, tlr, trr, brr, blr));
                    } else {
                        subpaths.push(`M ${left} ${top} h ${span} v ${span} h ${-span} Z`);
                    }
                }
            }
        }

        return subpaths.join(' ');
    }, [qrMatrix, moduleSize, size]);

    const baseRadius = 0.5;
    const canvasStyle = React.useMemo(() => ({ width: size, height: size }), [size]);
    const groupTransform = React.useMemo(
        () => [{ translateX: moduleSize * margin / 2 }, { translateY: moduleSize * margin / 2 }],
        [moduleSize, margin],
    );
    const locators = React.useMemo(() => {
        const innerR = moduleSize * baseRadius;
        const outerR = moduleSize * (baseRadius + 1);
        const farOffset = (qrMatrix.size - 7) * moduleSize;
        const farInner = (qrMatrix.size - 7 + 1) * moduleSize;
        return {
            topLeftInner: rrect(rect(moduleSize, moduleSize, 5 * moduleSize, 5 * moduleSize), innerR, innerR),
            topLeftOuter: rrect(rect(0, 0, 7 * moduleSize, 7 * moduleSize), outerR, outerR),
            topRightInner: rrect(rect(farInner, moduleSize, 5 * moduleSize, 5 * moduleSize), innerR, innerR),
            topRightOuter: rrect(rect(farOffset, 0, 7 * moduleSize, 7 * moduleSize), outerR, outerR),
            bottomLeftInner: rrect(rect(moduleSize, farInner, 5 * moduleSize, 5 * moduleSize), innerR, innerR),
            bottomLeftOuter: rrect(rect(0, farOffset, 7 * moduleSize, 7 * moduleSize), outerR, outerR),
        };
    }, [qrMatrix.size, moduleSize]);

    return (
        <Canvas style={canvasStyle}>
            {/* Background */}
            <RoundedRect
                x={0}
                y={0}
                width={size}
                height={size}
                color={backgroundColor}
                r={moduleSize * baseRadius * 3}
            />

            <Group transform={groupTransform}>
                {/* QR modules with rounded corners */}
                {modulesPath.length > 0 ? <Path path={modulesPath} color={foregroundColor} /> : null}

                {/* Top-left locator pattern */}
                <DiffRect
                    inner={locators.topLeftInner}
                    outer={locators.topLeftOuter}
                    color={foregroundColor}
                />
                <RoundedRect
                    x={2 * moduleSize}
                    y={2 * moduleSize}
                    width={3 * moduleSize}
                    height={3 * moduleSize}
                    r={moduleSize}
                    color={foregroundColor}
                />

                {/* Top-right locator pattern */}
                <DiffRect
                    inner={locators.topRightInner}
                    outer={locators.topRightOuter}
                    color={foregroundColor}
                />
                <RoundedRect
                    x={(qrMatrix.size - 7 + 2) * moduleSize}
                    y={2 * moduleSize}
                    width={3 * moduleSize}
                    height={3 * moduleSize}
                    r={moduleSize}
                    color={foregroundColor}
                />

                {/* Bottom-left locator pattern */}
                <DiffRect
                    inner={locators.bottomLeftInner}
                    outer={locators.bottomLeftOuter}
                    color={foregroundColor}
                />
                <RoundedRect
                    x={2 * moduleSize}
                    y={(qrMatrix.size - 7 + 2) * moduleSize}
                    width={3 * moduleSize}
                    height={3 * moduleSize}
                    r={moduleSize}
                    color={foregroundColor}
                />
            </Group>
        </Canvas>
    );
});