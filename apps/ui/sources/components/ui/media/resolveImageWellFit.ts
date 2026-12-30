/** Icons and sprites: enlarging shows their pixels. */
export function isTinyPicture(width: number, height: number): boolean {
    return width <= 64 && height <= 64;
}

export function resolveImageWellFit(input: Readonly<{
    imageWidth: number;
    imageHeight: number;
    wellWidth: number;
    wellHeight: number;
    /** The picture fills its box: one smaller than the box is drawn larger. */
    enlarge?: boolean;
}>): Readonly<{ width: number; height: number; scale: number; pixelated: boolean }> {
    const { imageWidth, imageHeight, wellWidth, wellHeight } = input;
    if (![imageWidth, imageHeight, wellWidth, wellHeight].every(value => Number.isFinite(value) && value > 0)) {
        return { width: 0, height: 0, scale: 0, pixelated: false };
    }
    const pixelated = isTinyPicture(imageWidth, imageHeight);
    const availableScale = Math.min(wellWidth / imageWidth, wellHeight / imageHeight);
    const scale = pixelated && availableScale >= 1
        ? Math.min(4, Math.floor(availableScale))
        : input.enlarge ? availableScale : Math.min(1, availableScale);
    return { width: imageWidth * scale, height: imageHeight * scale, scale, pixelated };
}
