import * as React from 'react';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { partEntries as entriesForPart } from '@/sync/domains/browser/pageEdits/draft';
import type { PageEditor, PageEditorNewPart, PageEditorPart, PageEditorPartReference, PageEditorPayload, PageEditorPick, PageEditorPoint, PageEditorResult } from '@/sync/domains/browser/pageEdits/types';
import { randomUUID } from '@/platform/randomUUID';
import { t } from '@/text';

export type PageEditorTab = 'change' | 'changes' | 'code';

/** What the person looks at in the editor. Nothing here is part of the page or its draft. */
export type PageEditorScreen = Readonly<{
    editor: PageEditor;
    tab: PageEditorTab;
    showTab: (tab: PageEditorTab) => void;
    /** Something new that waits for its place: the next press says where it stands. */
    placing: PageEditorNewPart | null;
    place: (part: PageEditorNewPart | null) => void;
    press: (point: PageEditorPoint) => Promise<PageEditorPick | PageEditorResult>;
    put: (payload: PageEditorPayload, part: PageEditorPartReference | null, options?: Readonly<{ id?: string; gesture?: string }>) => string;
    wish: string;
    setWish: (wish: string) => void;
    /** The phone's sheet is up. */
    open: boolean;
    setOpen: (open: boolean) => void;
}>;

/** `wish` is null until the person writes, chooses or sends one. */
type Look = Readonly<{ tab: PageEditorTab; placing: PageEditorNewPart | null; wish: string | null; open: boolean }>;
const FIRST_LOOK: Look = Object.freeze({ tab: 'change', placing: null, wish: null, open: false });

export function usePageEditorScreen(editor: PageEditor, initial?: Partial<Look>): PageEditorScreen {
    return usePageEditorScreenOf(editor, null, initial)!;
}

/** The screen of whichever draft is open; another draft (another `subject`) starts with a fresh look. */
export function usePageEditorScreenOf(editor: PageEditor | null, subject: object | null, initial?: Partial<Look>, pagePress?: PageEditorScreen['press'], preparedWish = ''): PageEditorScreen | null {
    const [held, setHeld] = React.useState<Readonly<{ subject: object | null; look: Look }>>(() => ({ subject, look: { ...FIRST_LOOK, ...initial } }));
    const { tab, placing, open, wish: ownWish } = held.subject === subject ? held.look : FIRST_LOOK;
    const wish = ownWish ?? preparedWish;
    const look = useEventCallback((next: Partial<Look>) => setHeld((was) => ({ subject, look: { ...(was.subject === subject ? was.look : FIRST_LOOK), ...next } })));
    const showTab = useEventCallback((next: PageEditorTab) => look({ tab: next, open: true }));
    const place = useEventCallback((next: PageEditorNewPart | null) => look({ placing: next }));
    const setWish = useEventCallback((next: string) => look({ wish: next }));
    const setOpen = useEventCallback((next: boolean) => look({ open: next }));
    const put = useEventCallback((payload: PageEditorPayload, part: PageEditorPartReference | null, options?: Readonly<{ id?: string; gesture?: string }>) => {
        const id = options?.id ?? randomUUID();
        if (!editor) return id;
        const before = editor.draft.entries.find((entry) => entry.id === id);
        editor.change({ kind: 'put', ...(options?.gesture ? { gesture: options.gesture } : {}),
            entry: { id, hidden: before?.hidden ?? false, device: before?.device ?? deviceOf(editor, part), partKind: part?.kind ?? null, partName: part?.partName ?? null, payload } });
        return id;
    });
    const press = useEventCallback(async (point: PageEditorPoint): Promise<PageEditorPick | PageEditorResult> => {
        if (!editor) return { kind: 'unavailable' };
        const result = await (placing || !pagePress ? editor.pick(point) : pagePress(point));
        if (result.kind !== 'picked') return result;
        if (placing) {
            place(null);
            put({ kind: 'insert', target: result.part.target, position: 'after', part: placing }, result.part);
            showTab('changes');
        } else showTab('change');
        return result;
    });
    return React.useMemo(() => editor ? { editor, tab, showTab, placing, place, press, put, wish, setWish, open, setOpen } : null,
        [editor, open, place, placing, press, put, setOpen, setWish, showTab, tab, wish]);
}

/** A part's changes share one device, so its next change starts with the same one. */
function deviceOf(editor: PageEditor, part: PageEditorPartReference | null) {
    return (part ? partEntries(editor, part)[0]?.device : undefined) ?? 'both';
}

export function partEntries(editor: Pick<PageEditor, 'draft'>, part: Pick<PageEditorPartReference, 'target'>) {
    return entriesForPart(editor.draft.entries, part);
}

export function partKindWords(kind: PageEditorPartReference['kind'] | null): string {
    switch (kind) {
        case 'heading': return t('pageEditor.kindHeading');
        case 'text': return t('pageEditor.kindText');
        case 'button': return t('pageEditor.kindButton');
        case 'link': return t('pageEditor.kindLink');
        case 'image': return t('pageEditor.kindImage');
        case 'form': return t('pageEditor.kindForm');
        case 'box': return t('pageEditor.kindBox');
        case null: return t('pageEditor.wholePage');
    }
}

/** What a pressed part is called: what it is, and an area by its own name. */
export function partTitle(part: Readonly<{ kind: PageEditorPartReference['kind'] | null; partName: string | null }>): string {
    return part.kind === 'box' && part.partName ? part.partName : partKindWords(part.kind);
}

/** The words the visitors see on it; a part without words is named by what it is. */
export function partWords(part: PageEditorPartReference | null): string {
    if (!part) return '';
    const words = 'words' in part ? (part as PageEditorPart).words?.trim() : null;
    return words ? t('pageEditor.quoted', { words: words.length > 60 ? `${words.slice(0, 59).trimEnd()}…` : words }) : part.partName ?? partKindWords(part.kind);
}

/** How often the event of this draft would have counted on the page in front of the person. */
export function eventTries({ draft, preview }: Pick<PageEditor, 'draft' | 'preview'>): number {
    const entry = draft.entries.find((candidate) => candidate.payload.kind === 'event');
    const result = entry ? preview[entry.id] : undefined;
    return result?.kind === 'eventCount' ? result.count : 0;
}

/** How the page's own code names the part. */
export function partSelector(part: Pick<PageEditorPartReference, 'target'>): string {
    const { target } = part;
    return target.kind === 'id' ? `#${target.id}` : target.kind === 'data' ? `[${target.attribute}="${target.value}"]` : target.selector;
}
