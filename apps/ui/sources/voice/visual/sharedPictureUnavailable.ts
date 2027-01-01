import type { VoiceVisualObservationUnavailable } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

export const SHARED_PICTURE_UNAVAILABLE_GUIDANCE =
    'The shared picture for this turn is unavailable. If the current question needs the picture, say that you could not see it. Do not describe it from earlier pictures. This only applies to this turn.';

const PROTECTED_FIELD_GUIDANCE =
    'This page holds a filled-in password or other protected field, so no picture of it is taken. If the current question needs the picture, tell the person exactly that, and that you can look again once the field is empty or another page is open. Do not describe the page from earlier pictures. This only applies to this turn.';

export function readSharedPictureUnavailableGuidance(reason?: VoiceVisualObservationUnavailable['reason']): string {
    return reason === 'sensitiveFieldsPresent' ? PROTECTED_FIELD_GUIDANCE : SHARED_PICTURE_UNAVAILABLE_GUIDANCE;
}
