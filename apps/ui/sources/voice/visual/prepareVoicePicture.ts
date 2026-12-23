import type { VoiceMediaImagePart } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { VOICE_REALTIME_CONTROL_LIMITS } from '@/voice/runtime/connection/VoiceRealtimeConnection';

/**
 * One request to the service can hold the person's picture and a tool's newer one, beside the instructions, tools and
 * words. Each gets a third of a control message; base64 writes 3 bytes as 4 characters.
 */
const VOICE_PICTURE_BYTES = Math.floor(VOICE_REALTIME_CONTROL_LIMITS.outboundControlBytes / 3 / 4) * 3;

/** The picture as it goes to the Voice service. Its capture and marks keep naming the real capture's pixels. */
export async function prepareVoicePicture(picture: VoiceMediaImagePart): Promise<VoiceMediaImagePart> {
    if (picture.bytes.length <= VOICE_PICTURE_BYTES) return picture;
    const { encodeImageToFit } = await import('@/components/ui/media/encodeImageToFit');
    return { ...picture, ...await encodeImageToFit(picture.bytes, picture.mimeType, VOICE_PICTURE_BYTES) };
}
