import { inspectPetAtlasRgbaPixelsV1 } from '@happier-dev/protocol/pets/atlasPixelInspection';
import type { PetAtlasInspectorV1 } from '@happier-dev/protocol/pets/accountPetCreateValidation';

import { decodeImageRgba } from '@/utils/image/decodeImageRgba';

/**
 * Decoder-backed protocol atlas check. A decoder that cannot tell (the browser canvas) reports alpha, so transparency is
 * enforced by the protocol's transparent-background facts.
 */
export const inspectPetAtlasImage: PetAtlasInspectorV1 = async (bytes, mediaType) => {
    const { width, height, rgba, opaque } = await decodeImageRgba(new Uint8Array(bytes), mediaType);
    return {
        width,
        height,
        hasAlpha: opaque !== true,
        ...inspectPetAtlasRgbaPixelsV1({ data: rgba, width, height, channels: 4 }),
    };
};
