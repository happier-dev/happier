import { useEffect } from 'react';
import {
    COMPUTER_PNG_NATIVE_GEOMETRY_PREFIX_BYTES,
    readComputerPngNativeGeometry,
    type ComputerNativeGeometryV1,
} from '@happier-dev/protocol/computer/v1';
import { decodeCanonicalPaddedBase64 } from '@happier-dev/protocol/crypto/base64';

export type ComputerScreenPicture = Readonly<{
    up: boolean;
    size: Readonly<{ width: number; height: number }> | null;
    nativeGeometry?: ComputerNativeGeometryV1;
    /** The live frame now shown, while the picture is up and live; a region watch samples these. */
    frameUrl?: string;
}>;

const geometryBase64Length = Math.ceil(COMPUTER_PNG_NATIVE_GEOMETRY_PREFIX_BYTES / 3) * 4;

function readComputerPictureNativeGeometry(frameUrl: string | null | undefined): ComputerNativeGeometryV1 | undefined {
    if (!frameUrl) return undefined;
    // The shared image codec also labels PNG bytes as JPEG. Check the actual PNG signature.
    const header = /^data:image\/(?:png|jpeg);base64,iVBORw0KGgo/.exec(frameUrl);
    if (!header) return undefined;
    const offset = header[0].length - 'iVBORw0KGgo'.length;
    const bytes = decodeCanonicalPaddedBase64(frameUrl.slice(offset, offset + geometryBase64Length),
        COMPUTER_PNG_NATIVE_GEOMETRY_PREFIX_BYTES, Math.ceil(COMPUTER_PNG_NATIVE_GEOMETRY_PREFIX_BYTES / 3) * 3);
    return bytes ? readComputerPngNativeGeometry(bytes) : undefined;
}

export function ComputerPictureReporter({ up, width, height, frameUrl, onChange }: Readonly<{
    up: boolean;
    width?: number;
    height?: number;
    frameUrl?: string | null;
    onChange: (picture: ComputerScreenPicture) => void;
}>): null {
    const geometry = up ? readComputerPictureNativeGeometry(frameUrl) : undefined;
    const kind = geometry?.kind;
    const { x = 0, y = 0, width: nativeWidth = 0, height: nativeHeight = 0 } = geometry?.bounds ?? {};
    const scaleFactor = geometry?.scaleFactor ?? 0;
    const frame = up && frameUrl ? frameUrl : undefined;
    useEffect(() => {
        const size = width && height ? { width, height } : null;
        onChange({
            up, size,
            ...(kind ? { nativeGeometry: { kind, bounds: { x, y, width: nativeWidth, height: nativeHeight }, scaleFactor } } : {}),
            ...(frame ? { frameUrl: frame } : {}),
        });
    }, [frame, height, kind, nativeHeight, nativeWidth, onChange, scaleFactor, up, width, x, y]);
    return null;
}
