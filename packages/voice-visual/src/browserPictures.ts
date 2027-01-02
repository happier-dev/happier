import type { ImageMarksDocumentV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';
import type {
    VoiceVisualBrowserPicture,
    VoiceVisualBrowserPictureDraft,
    VoiceVisualBrowserPictures,
    VoiceVisualFeatureHost,
    VoiceVisualSelection,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { createVoicePictureMarks, executeComputerAnnotation, readComputerPictureConcealment, unmarkedPicture } from './computerSharing.js';

export function createBrowserPictures(selection: VoiceVisualSelection, host: VoiceVisualFeatureHost['browserPictures']) {
    const marks = createVoicePictureMarks<VoiceVisualBrowserPicture>(selection.signal);
    /** The picture Voice got last, while marks on an older one of the same page are still shown. */
    let newer: VoiceVisualBrowserPicture | null = null;
    let navigation: number | undefined;
    const unsubscribe = host?.subscribe(() => {
        // A tab that renders again is unregistered for a moment. Only another page retires its picture.
        const shown = host.readNavigation(selection);
        if (shown !== undefined && shown !== navigation) show(null);
    });
    if (unsubscribe) selection.signal.addEventListener('abort', unsubscribe, { once: true });

    function show(picture: VoiceVisualBrowserPicture | null) {
        newer = null;
        marks.present(picture);
    }

    function matchesDraft({ uri, image }: VoiceVisualBrowserPicture, draft: VoiceVisualBrowserPictureDraft) {
        return draft.source.uri === uri && draft.source.width === image.width && draft.source.height === image.height;
    }

    // Voice works on the picture it got last. Only its change there replaces the marks still shown on an older one.
    const annotationTarget = {
        read: () => newer ? unmarkedPicture(newer) : marks.read(),
        readEarlier: () => newer ? marks.read() : null,
        update(picture: VoiceVisualBrowserPicture, author: 'person' | 'voice', next: ImageMarksDocumentV1['marks']) {
            if (newer?.id === picture.id) show(newer);
            return marks.update(picture, author, next);
        },
    };

    const viewer: VoiceVisualBrowserPictures = {
        present(picture, navigationGeneration) {
            if (selection.signal.aborted || host?.readNavigation(selection) !== navigationGeneration) return false;
            const current = marks.read();
            if (navigation === navigationGeneration && current?.voice.marks.length && current.picture.id !== picture.id) {
                newer = picture;
            } else show(picture);
            navigation = navigationGeneration;
            return true;
        },
        readGuidance(draft) {
            const held = marks.read();
            return held?.voice.marks.length && (!draft || (matchesDraft(held.picture, draft)
                && !readComputerPictureConcealment(draft.document))) ? held : null;
        },
        subscribe: marks.subscribe,
        dismiss() {
            if (marks.read()?.voice.marks.length) show(newer);
        },
        editGuidance(picture, next) {
            if (next.length) marks.update(picture, 'voice', next);
            else viewer.dismiss();
        },
    };
    return {
        viewer,
        /** Voice works on the page itself now: the person watches it live, and its older pictures are out of date. */
        leaveForLivePage: () => show(null),
        readAnnotationTarget(captureRef: string) {
            if (host?.readNavigation(selection) !== navigation) return undefined;
            const current = marks.read();
            const latest = newer ?? current?.picture;
            const draft = host?.readDraft(selection);
            if (draft && current && matchesDraft(current.picture, draft)
                && (captureRef === current.picture.id || (latest?.id === captureRef && matchesDraft(latest, draft)))) {
                if (readComputerPictureConcealment(draft.document)) return 'person_marks' as const;
                // Both addresses refer to the same image. Keep edits on the frozen picture the person sees.
                return {
                    read: () => ({ ...current, person: draft.document, picture: { ...current.picture, id: captureRef } }),
                    update: (_picture, author, next) => marks.update(current.picture, author, next),
                } satisfies Pick<typeof marks, 'read' | 'update'>;
            }
            if (!latest || latest.id !== captureRef || (draft && !matchesDraft(latest, draft))) return undefined;
            if (!draft) return annotationTarget;
            if (readComputerPictureConcealment(draft.document)) return 'person_marks' as const;
            return { ...annotationTarget, read() {
                const held = annotationTarget.read();
                return held && { ...held, person: draft.document };
            } };
        },
    };
}
