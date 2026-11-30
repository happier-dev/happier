import { createQRMatrix } from './qrMatrix';

/**
 * The vector drawing of a QR code in a `size` × `size` box: rounded modules and rounded finder
 * rings, with a two-module quiet zone. The web QR component draws these shapes as elements and the
 * exported pass (`renderPassSvg`) writes them as markup, so both encode and look the same.
 */
export type QrSvgShape =
    | Readonly<{ kind: 'path'; d: string; evenOdd?: boolean }>
    | Readonly<{ kind: 'rect'; x: number; y: number; width: number; height: number; radius?: number }>;

export type QrErrorCorrectionLevel = 'low' | 'medium' | 'quartile' | 'high';

function isInLocatorPattern(x: number, y: number, matrixSize: number): boolean {
    if (x < 7 && y < 7) return true;
    if (x >= matrixSize - 7 && y < 7) return true;
    if (x < 7 && y >= matrixSize - 7) return true;
    return false;
}

/** A rectangle with each corner rounded on its own. */
function rectPath(x: number, y: number, w: number, h: number, tlr: number, trr: number, brr: number, blr: number): string {
    return `M ${x} ${y + tlr} A ${tlr} ${tlr} 0 0 1 ${x + tlr} ${y} L ${x + w - trr} ${y} A ${trr} ${trr} 0 0 1 ${x + w} ${y + trr} `
        + `L ${x + w} ${y + h - brr} A ${brr} ${brr} 0 0 1 ${x + w - brr} ${y + h} L ${x + blr} ${y + h} A ${blr} ${blr} 0 0 1 ${x} ${y + h - blr} Z`;
}

/**
 * A finder ring as one even-odd path: the outer 7×7 rounded square with the inner 5×5 punched out,
 * painted in the foreground alone so a transparent background cannot erase it.
 */
function locatorRingPath(x: number, y: number, moduleSize: number, baseRadius: number): string {
    const outerRadius = moduleSize * (baseRadius + 1);
    const innerRadius = moduleSize * baseRadius;
    const outer = rectPath(x, y, 7 * moduleSize, 7 * moduleSize, outerRadius, outerRadius, outerRadius, outerRadius);
    const inner = rectPath(x + moduleSize, y + moduleSize, 5 * moduleSize, 5 * moduleSize, innerRadius, innerRadius, innerRadius, innerRadius);
    return `${outer} ${inner}`;
}

export function qrSvgShapes(data: string, size: number, errorCorrectionLevel: QrErrorCorrectionLevel = 'medium'): Readonly<{
    moduleSize: number;
    shapes: readonly QrSvgShape[];
}> {
    const matrix = createQRMatrix(data, errorCorrectionLevel);
    const moduleSize = size / (matrix.size + 4);
    const shapes: QrSvgShape[] = [];
    const cornerRadius = Math.min(moduleSize / 3, size * 0.01);

    for (let y = 0; y < matrix.size; y++) {
        for (let x = 0; x < matrix.size; x++) {
            if (isInLocatorPattern(x, y, matrix.size)) continue;
            const neighbors = matrix.getNeighbors(x, y);
            if (!neighbors.current) continue;
            let tlr = 0, trr = 0, brr = 0, blr = 0;
            if (!neighbors.top && !neighbors.left) tlr = cornerRadius;
            if (!neighbors.top && !neighbors.right) blr = cornerRadius;
            if (!neighbors.bottom && !neighbors.left) trr = cornerRadius;
            if (!neighbors.bottom && !neighbors.right) brr = cornerRadius;
            // Each module overlaps its neighbours by half a unit so no hairline seams show.
            const left = x * moduleSize - 0.5 + 2 * moduleSize;
            const top = y * moduleSize - 0.5 + 2 * moduleSize;
            shapes.push(tlr || trr || brr || blr
                ? { kind: 'path', d: rectPath(left, top, moduleSize + 1, moduleSize + 1, tlr, trr, brr, blr) }
                : { kind: 'rect', x: left, y: top, width: moduleSize + 1, height: moduleSize + 1 });
        }
    }

    const baseRadius = 0.5;
    const far = (matrix.size - 7 + 2) * moduleSize;
    for (const [x, y] of [[2 * moduleSize, 2 * moduleSize], [far, 2 * moduleSize], [2 * moduleSize, far]] as const) {
        shapes.push({ kind: 'path', d: locatorRingPath(x, y, moduleSize, baseRadius), evenOdd: true });
        shapes.push({ kind: 'rect', x: x + 2 * moduleSize, y: y + 2 * moduleSize, width: 3 * moduleSize, height: 3 * moduleSize, radius: moduleSize });
    }
    return { moduleSize, shapes };
}
