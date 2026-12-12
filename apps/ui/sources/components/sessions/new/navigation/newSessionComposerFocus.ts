import { requestRegisteredComposerFocus, subscribeComposerPresentationTarget } from '@/components/sessions/presentation/sessionComposerPresentationTargets';

let homeFocus: (() => void) | null = null;

/** The presented Home field owns focus even before its heavy editor is demanded. */
export function registerHomeNewSessionComposerFocus(focus: () => void): () => void {
    homeFocus = focus;
    return () => { if (homeFocus === focus) homeFocus = null; };
}

export function requestHomeNewSessionComposerFocus(): boolean {
    if (!homeFocus) return false;
    homeFocus();
    return true;
}

/** Focuses a draft's composer as soon as it registers (a draft switch remounts it). Returns the cancel. */
export function focusNewSessionComposerWhenPresented(draftId: string): () => void {
    const ref = { kind: 'newSession' as const, instanceId: draftId };
    if (requestRegisteredComposerFocus(ref)) return () => {};

    let focusing = false;
    const unsubscribe = subscribeComposerPresentationTarget(ref, () => {
        // Focus may publish synchronously. Keep this subscription in place until the request succeeds.
        if (focusing) return;
        focusing = true;
        try {
            if (requestRegisteredComposerFocus(ref)) unsubscribe();
        } finally {
            focusing = false;
        }
    });
    return unsubscribe;
}
