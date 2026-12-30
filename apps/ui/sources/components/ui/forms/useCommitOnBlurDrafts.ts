import * as React from 'react';

import type { CommitOnBlurDraft } from './useCommitOnBlurDraft';

/** The mounted text drafts on a detail page. A group can leave on its own when a row collapses. */
export function useCommitOnBlurDrafts(writable: boolean) {
    const drafts = React.useRef(new Map<CommitOnBlurDraft, string | undefined>());
    const registerDraft = React.useCallback((draft: CommitOnBlurDraft, group?: string) => {
        drafts.current.set(draft, group);
        return () => { drafts.current.delete(draft); };
    }, []);
    const readDirty = React.useCallback(() => {
        for (const draft of drafts.current.keys()) if (draft.readDirty()) return true;
        return false;
    }, []);
    const save = React.useCallback(async (waitForSave: boolean, group?: string) => {
        const dirty = [...drafts.current].filter(([draft, member]) => (group === undefined || member === group) && draft.readDirty());
        const saved = await Promise.all(dirty.map(([draft]) => draft.save(waitForSave)));
        return saved.every(Boolean);
    }, []);
    React.useEffect(() => {
        if (writable) void save(false);
    }, [writable, save]);
    return { registerDraft, readDirty, save };
}
