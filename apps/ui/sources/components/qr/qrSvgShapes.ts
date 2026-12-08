import { createQRMatrix, type QRMatrix } from './qrMatrix';

/**
 * The vector drawing of a QR code: rounded modules and rounded finder rings. The web QR component
 * draws these shapes as elements and the exported pass (`renderPassSvg`) writes them as markup, so
 * both encode and look the same. The caller places the grid (`moduleSize`, `origin`), which lets the
 * web component snap it to device pixels while an exported file uses plain geometry.
 */
export type QrSvgShape =
  | Readonly<{ kind: 'path'; d: string; evenOdd?: boolean }>
  | Readonly<{
      kind: 'rect';
      x: number;
      y: number;
      width: number;
      height: number;
      radius?: number;
    }>;

export type QrErrorCorrectionLevel = 'low' | 'medium' | 'quartile' | 'high';

export type QrGridPlacement = Readonly<{
  moduleSize: number;
  /** Where the first module starts, on both axes. */
  origin: number;
  /** The rounding of a module's free corners. */
  cornerRadius: number;
}>;

function isInLocatorPattern(x: number, y: number, matrixSize: number): boolean {
  if (x < 7 && y < 7) return true;
  if (x >= matrixSize - 7 && y < 7) return true;
  if (x < 7 && y >= matrixSize - 7) return true;
  return false;
}

/** A rectangle with each corner rounded on its own. */
function rectPath(
  x: number,
  y: number,
  w: number,
  h: number,
  tlr: number,
  trr: number,
  brr: number,
  blr: number,
): string {
  return (
    `M ${x} ${y + tlr} A ${tlr} ${tlr} 0 0 1 ${x + tlr} ${y} L ${x + w - trr} ${y} A ${trr} ${trr} 0 0 1 ${x + w} ${y + trr} ` +
    `L ${x + w} ${y + h - brr} A ${brr} ${brr} 0 0 1 ${x + w - brr} ${y + h} L ${x + blr} ${y + h} A ${blr} ${blr} 0 0 1 ${x} ${y + h - blr} Z`
  );
}

/**
 * A finder ring as one even-odd path: the outer 7×7 rounded square with the inner 5×5 punched out,
 * painted in the foreground alone so a transparent background cannot erase it.
 */
function locatorRingPath(x: number, y: number, moduleSize: number): string {
  const baseRadius = 0.5;
  const outerRadius = moduleSize * (baseRadius + 1);
  const innerRadius = moduleSize * baseRadius;
  const outer = rectPath(
    x,
    y,
    7 * moduleSize,
    7 * moduleSize,
    outerRadius,
    outerRadius,
    outerRadius,
    outerRadius,
  );
  const inner = rectPath(
    x + moduleSize,
    y + moduleSize,
    5 * moduleSize,
    5 * moduleSize,
    innerRadius,
    innerRadius,
    innerRadius,
    innerRadius,
  );
  return `${outer} ${inner}`;
}

/** The shapes of `matrix` laid on the given grid: the modules, then the three finder patterns. */
export function qrSvgShapes(
  matrix: QRMatrix,
  placement: QrGridPlacement,
): readonly QrSvgShape[] {
  const { moduleSize, origin, cornerRadius } = placement;
  const shapes: QrSvgShape[] = [];
  for (let y = 0; y < matrix.size; y++) {
    for (let x = 0; x < matrix.size; x++) {
      if (isInLocatorPattern(x, y, matrix.size)) continue;
      const neighbors = matrix.getNeighbors(x, y);
      if (!neighbors.current) continue;
      let tlr = 0,
        trr = 0,
        brr = 0,
        blr = 0;
      if (!neighbors.top && !neighbors.left) tlr = cornerRadius;
      if (!neighbors.top && !neighbors.right) blr = cornerRadius;
      if (!neighbors.bottom && !neighbors.left) trr = cornerRadius;
      if (!neighbors.bottom && !neighbors.right) brr = cornerRadius;
      const left = origin + x * moduleSize;
      const top = origin + y * moduleSize;
      shapes.push(
        tlr || trr || brr || blr
          ? {
              kind: 'path',
              d: rectPath(
                left,
                top,
                moduleSize,
                moduleSize,
                tlr,
                trr,
                brr,
                blr,
              ),
            }
          : {
              kind: 'rect',
              x: left,
              y: top,
              width: moduleSize,
              height: moduleSize,
            },
      );
    }
  }
  const far = origin + (matrix.size - 7) * moduleSize;
  for (const [x, y] of [
    [origin, origin],
    [far, origin],
    [origin, far],
  ] as const) {
    shapes.push({
      kind: 'path',
      d: locatorRingPath(x, y, moduleSize),
      evenOdd: true,
    });
    shapes.push({
      kind: 'rect',
      x: x + 2 * moduleSize,
      y: y + 2 * moduleSize,
      width: 3 * moduleSize,
      height: 3 * moduleSize,
      radius: moduleSize,
    });
  }
  return shapes;
}

/**
 * A code drawn into a `size` × `size` box with a two-module quiet zone, in plain geometry: what an
 * exported file carries, where there is no device pixel grid to snap to.
 */
export function qrSvgShapesInBox(
  data: string,
  size: number,
  errorCorrectionLevel: QrErrorCorrectionLevel = 'medium',
): readonly QrSvgShape[] {
  const matrix = createQRMatrix(data, errorCorrectionLevel);
  const moduleSize = size / (matrix.size + 4);
  return qrSvgShapes(matrix, {
    moduleSize,
    origin: 2 * moduleSize,
    cornerRadius: Math.min(moduleSize / 3, size * 0.01),
  });
}
