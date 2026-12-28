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

    function fitsDraft({ uri, image }: VoiceVisualBrowserPicture, draft: VoiceVisualBrowserPictureDraft | null) {
        return !draft || (draft.source.uri === uri && draft.source.width === image.width && draft.source.height === image.height
            && !readComputerPictureConcealment(draft.document));
    }

    // Voice works on the picture it got last. Only its change there replaces the marks still shown on an older one.
    const annotationTarget: Pick<typeof marks, 'read' | 'update'>
        & Pick<NonNullable<Parameters<typeof executeComputerAnnotation>[0]>, 'readEarlier'> = {
        read: () => newer ? unmarkedPicture(newer) : marks.read(),
        readEarlier: () => newer ? marks.read()?.voice : undefined,
        update(picture, author, next) {
            if (newer?.id === picture.id) show(newer);
            return marks.update(picture, author, next);
        },
    };

    const viewer: VoiceVisualBrowserPictures = {
        present(picture, navigationGeneration) {
            if (selection.signal.aborted || host?.readNavigation(selection) !== navigationGeneration) return false;
            if (navigation === navigationGeneration && marks.read()?.voice.marks.length) newer = picture;
            else show(picture);
            navigation = navigationGeneration;
            return true;
        },
        readGuidance(draft) {
            const held = marks.read();
            return held?.voice.marks.length && fitsDraft(held.picture, draft) ? held : null;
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
        readAnnotationTarget() {
            const picture = annotationTarget.read()?.picture;
            return picture && host?.readNavigation(selection) === navigation
                && fitsDraft(picture, host?.readDraft(selection) ?? null) ? annotationTarget : undefined;
        },
    };
}
