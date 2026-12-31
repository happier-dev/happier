import { useCallback, useEffect, useRef, useState } from 'react';
import { usePluginSurfaceActivity } from '@happier-dev/plugin-ui';
import type { SocialDraft } from '../../drafts.js';

/** What a draft says, without the id it is saved under. */
export type SocialDraftContent = Omit<SocialDraft, 'id'>;

/** Where one post is saved: a save that finds newer text from another device goes on under an id of its own. */
export type SocialDraftSlot = { id: string; revision?: number };

export type SocialDraftStore = Readonly<{
  /** Say whether this post holds changes that are not saved, so the App asks before the page is left. */
  edit: (slot: SocialDraftSlot, unsaved: boolean) => Promise<void>;
  /** Save the draft, or delete it (`null`); false when it did not happen. The Drafts list shows it at once. */
  write: (slot: SocialDraftSlot, draft: SocialDraftContent | null) => Promise<boolean>;
}>;

const PAUSE_MS = 1_000;

/**
 * Keeps the open post saved: one write after a pause in typing and one when the Composer closes, never per key. Writes run one after
 * another, so the last one is what stays. `saved` says the draft opened exactly as it is stored.
 */
export function useDraftAutosave(slot: SocialDraftSlot, draft: SocialDraftContent | null, saved: boolean, store: SocialDraftStore | undefined) {
  const { active } = usePluginSurfaceActivity();
  const key = JSON.stringify(draft);
  const latest = useRef({ draft, store });
  useEffect(() => { latest.current = { draft, store }; });
  const [initialKey] = useState(saved ? key : 'null');
  const written = useRef<string | undefined>(initialKey);
  const writing = useRef(Promise.resolve(true));
  const finished = useRef(false);
  const [state, setState] = useState<'empty' | 'saved' | 'failed'>(saved ? 'saved' : 'empty');

  const flush = useCallback(() => {
    writing.current = writing.current.then(async () => {
      const { draft: current, store } = latest.current;
      const next = finished.current ? null : current;
      const nextKey = JSON.stringify(next);
      if (!store) return true;
      if (nextKey === written.current) {
        // Sent before its first save: nothing is stored, and nothing is left to ask about.
        if (finished.current) await store.edit(slot, false);
        return true;
      }
      const done = await store.write(slot, next);
      // After a failed write nobody knows what is stored, and the list still shows the text: a sent post must delete it.
      written.current = done ? nextKey : undefined;
      if (!finished.current && JSON.stringify(latest.current.draft) !== nextKey) await store.edit(slot, true);
      setState(!done ? 'failed' : next ? 'saved' : 'empty');
      return done;
    });
    return writing.current;
  }, [slot]);

  useEffect(() => {
    // Leaving with unsaved text asks first, so a page out of sight holds what the person discarded.
    if (finished.current || !active) return;
    void latest.current.store?.edit(slot, key !== written.current);
    if (key === written.current) return;
    const timer = setTimeout(() => { void flush(); }, PAUSE_MS);
    return () => clearTimeout(timer);
  }, [active, flush, key, slot]);
  // The Composer closes.
  const shown = useRef(active);
  useEffect(() => { shown.current = active; }, [active]);
  useEffect(() => () => { if (shown.current) void flush(); }, [flush]);

  /** What was sent decides what stays: `null` drops the draft for good, whatever this Composer still shows. */
  const settle = useCallback((rest: SocialDraftContent | null) => {
    finished.current = rest === null;
    latest.current = { ...latest.current, draft: rest };
    return flush();
  }, [flush]);
  return { state, flush, settle };
}
