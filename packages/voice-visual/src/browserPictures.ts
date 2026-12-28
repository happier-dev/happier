import type {
    VoiceVisualBrowserPicture,
    VoiceVisualBrowserPictureDraft,
    VoiceVisualBrowserPictures,
    VoiceVisualFeatureHost,
    VoiceVisualSelection,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { createVoicePictureMarks, readComputerPictureConcealment } from './computerSharing.js';

export function createBrowserPictures(selection: VoiceVisualSelection, host: VoiceVisualFeatureHost['browserPictures']) {
    const marks = createVoicePictureMarks<VoiceVisualBrowserPicture>(selection.signal);
    let navigation: number | undefined;
    const unsubscribe = host?.subscribe(() => {
        // A tab that renders again is unregistered for a moment. Only another page retires its picture.
        const shown = host.readNavigation(selection);
        if (shown !== undefined && shown !== navigation) marks.present(null);
    });
    if (unsubscribe) selection.signal.addEventListener('abort', unsubscribe, { once: true });

    function readCompatiblePicture(draft: VoiceVisualBrowserPictureDraft | null) {
        const held = marks.read();
        if (!held || !draft) return held;
        const { uri, image } = held.picture;
        if (draft.source.uri === uri && draft.source.width === image.width && draft.source.height === image.height
            && !readComputerPictureConcealment(draft.document)) return held;
        return null;
    }

    const viewer: VoiceVisualBrowserPictures = {
        present(picture, navigationGeneration) {
            if (selection.signal.aborted || host?.readNavigation(selection) !== navigationGeneration) return false;
            navigation = navigationGeneration;
            marks.present(picture);
            return true;
        },
        readGuidance(draft) {
            const held = readCompatiblePicture(draft);
            return held?.voice.marks.length ? held : null;
        },
        subscribe: marks.subscribe,
        dismiss() {
            if (marks.read()?.voice.marks.length) marks.present(null);
        },
        editGuidance(picture, next) {
            if (next.length) marks.update(picture, 'voice', next);
            else viewer.dismiss();
        },
    };
    return {
        viewer,
        readAnnotationTarget: () => host?.readNavigation(selection) === navigation
            && readCompatiblePicture(host?.readDraft(selection) ?? null) ? marks : undefined,
    };
}
