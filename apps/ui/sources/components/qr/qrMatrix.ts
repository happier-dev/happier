import qrlib from 'qrcode';

const QR_BORDER = 7;

/** A code's paper: scanners read dark modules on a light ground, so it stays white in every theme. */
export const QR_PAPER_COLOR = '#FFFFFF';

export class QRMatrix {
    readonly bits: number[];
    readonly size: number;

    constructor(bits: number[]) {
        this.bits = bits;
        this.size = Math.sqrt(bits.length);
    }

    getPixel(x: number, y: number) {
        if (x < QR_BORDER && y < QR_BORDER) {
            return false;
        }
        if (x >= this.size - QR_BORDER && y < QR_BORDER) {
            return false;
        }
        if (x < QR_BORDER && y >= this.size - QR_BORDER) {
            return false;
        }

        // Out of bounds
        if (x >= this.size || y >= this.size || x < 0 || y < 0) {
            return false;
        }

        // Read pixel
        return !!this.bits[y * this.size + x];
    }

    getNeighbors(x: number, y: number) {
        return {
            top: this.getPixel(x - 1, y),
            right: this.getPixel(x, y + 1),
            bottom: this.getPixel(x + 1, y),
            left: this.getPixel(x, y - 1),
            current: this.getPixel(x, y)
        };
    }
}

export function createQRMatrix(data: string, errorCorrectionLevel: 'low' | 'medium' | 'quartile' | 'high') {
    let bits = qrlib.create(data, { errorCorrectionLevel }).modules.data;
    return new QRMatrix(Array.from(bits));
}

export type QRMatrixCreationResult =
    | Readonly<{ ok: true; matrix: QRMatrix }>
    | Readonly<{ ok: false; reason: 'qr_unavailable' }>;

/**
 * Non-throwing admission boundary for data that will be handed to the QR
 * renderer. The qrcode package owns the actual version/capacity calculation;
 * callers must not approximate that limit from string or payload byte counts.
 */
export function tryCreateQRMatrix(
    data: string,
    errorCorrectionLevel: 'low' | 'medium' | 'quartile' | 'high',
): QRMatrixCreationResult {
    try {
        return { ok: true, matrix: createQRMatrix(data, errorCorrectionLevel) };
    } catch {
        return { ok: false, reason: 'qr_unavailable' };
    }
}
