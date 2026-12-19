import type { ImageMarksDocumentV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';
import type {
    VoiceVisualComputerShare as ComputerShareProposal,
    VoiceVisualHeldPicture as HeldPicture,
    VoiceVisualRefusal,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

/** Admission and the installed selection belong to the attempt's existing target owner. */
export function createComputerShareDisclosure<Result>(
    proposal: ComputerShareProposal,
    signal: AbortSignal,
    admit: (proposal: ComputerShareProposal, signal: AbortSignal) => Promise<Result>,
) {
    let decided = false;
    return {
        disclosure: {
            ...proposal,
            mayIncludeNotifications: proposal.source.target.kind === 'display',
        },
        async share(): Promise<Result | VoiceVisualRefusal> {
            if (signal.aborted || decided) return { ok: false, errorCode: 'tool_cancelled', error: 'tool_cancelled' };
            if (!proposal.processingDestination.trim()) {
                return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
            }
            decided = true;
            return admit(proposal, signal);
        },
    };
}

type PictureMarks = Readonly<{
    picture: HeldPicture;
    person: ImageMarksDocumentV1;
    voice: ImageMarksDocumentV1;
}>;

/** Holds transient marks on the actual presented picture. Coordinates come from the viewer and provider codec. */
export function createVoicePictureMarks(selectionSignal: AbortSignal) {
    let current: PictureMarks | null = null;
    selectionSignal.addEventListener('abort', () => { current = null; }, { once: true });

    return {
        present(picture: HeldPicture | null) {
            if (selectionSignal.aborted || (picture && current?.picture.id === picture.id)) return;
            current = picture && {
                picture,
                person: { v: 1, image: picture.image, marks: [] },
                voice: { v: 1, image: picture.image, marks: [] },
            };
        },
        read: () => current,
        update(picture: HeldPicture, author: 'person' | 'voice', marks: ImageMarksDocumentV1['marks']): boolean {
            if (current?.picture.id !== picture.id) return false;
            current = { ...current, [author]: { ...current[author], marks } };
            return true;
        },
    };
}
