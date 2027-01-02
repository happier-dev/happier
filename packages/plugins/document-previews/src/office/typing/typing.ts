import type { OpenableContentSaveResult } from '@happier-dev/plugin-sdk/ui';

import type { OfficePlace } from '../address.js';

/** What stands at one place, as the person sees and types it. */
export type OfficeEditable =
    | Readonly<{
        ok: true;
        /** 'number' opens the number keyboard on a phone. */
        input: 'number' | 'text' | 'lines';
        /** What the field starts with: "24" for a cell that shows "€24". */
        typed: string;
        /** The same value as the file shows it: "€24". */
        shown: string;
        /** The row's name for a cell ("Porcelain"), when there is one. */
        name?: string;
        /** The slide part and OOXML shape ID survive a reorder. Viewer IDs are positional. */
        slideShape?: Readonly<{ part: string; sourceId: number }>;
        /** Number and date formats come from the workbook. */
        numberFormat?: string;
        /** The stored spreadsheet value, independent of its displayed text. */
        cellValue?: string | number | boolean | null;
        date1904?: boolean;
    }>
    | Readonly<{ ok: false; reason: 'locked' | 'formula' | 'macros' | 'layout' | 'unsupported' }>;

/** A formula result that follows from what was typed. `broken`: it shows an error now and didn't before. */
export type OfficeFollowing = Readonly<{ place: OfficePlace; label: string; before: string; after: string; total: boolean; broken: boolean }>;

/** One place the person typed in. Kept until Save, Cancel or their choice in a conflict. */
export type OfficeDraft = Readonly<{
    place: OfficePlace;
    label: string;
    name?: string;
    /** The words in the field. */
    typed: string;
    /** The value as the file would show it, and as it was in the opened version. */
    shown: string;
    before: string;
    /** Words typed where a number stood. `number` is the one in them, if there is exactly one. */
    words?: Readonly<{ number: Readonly<{ typed: string; shown: string }> | null }>;
}>;

/** One typed place beside the latest file. `now` is null when that place isn't in the latest file any more. */
export type OfficeConflictPlace = Readonly<{ draft: OfficeDraft; now: string | null }>;

type UnconfirmedCurrent = Extract<OpenableContentSaveResult, { status: 'unconfirmed' }>['current'];

/** Why nothing at all can be typed: in this workbook, or in the sheet that shows. */
export type OfficeCannotType = Readonly<{ reason: 'macros' } | { reason: 'locked'; sheet: string }>;

export type OfficeTypingState = Readonly<{
    /** The host lets this file be saved from here. */
    canSave: boolean;
    /** Known when the file opens: it can only be viewed here, so Edit isn't offered. */
    viewOnly?: boolean;
    /** Said after somebody wanted to type where nothing can be typed. */
    cannot?: OfficeCannotType;
    /** null: not editing. `place` is null while nothing is selected yet. */
    editing: Readonly<{ place: OfficePlace | null; editable: OfficeEditable | null }> | null;
    drafts: readonly OfficeDraft[];
    following: readonly OfficeFollowing[];
    /** The device didn't take the words: they stand in this page only. */
    onlyHere?: boolean;
    /** The version these words were typed on isn't here any more, so no copy can be made of it. */
    noCopy?: boolean;
    phase:
        | Readonly<{ kind: 'ready' }>
        | Readonly<{ kind: 'saving' }>
        | Readonly<{ kind: 'changed'; reviewing: false; by?: string }>
        | Readonly<{ kind: 'changed'; reviewing: true; by?: string; places: readonly OfficeConflictPlace[] }>
        | Readonly<{ kind: 'unconfirmed'; as: 'replace' | 'copy'; current: UnconfirmedCurrent; canApplyAgain: boolean }>
        | Readonly<{ kind: 'refused'; result: Exclude<OpenableContentSaveResult, { status: 'saved' | 'changed' | 'unconfirmed' }> }>
        /** `copyName` after Save a copy, `topFolder` when the copy doesn't lie beside the file; `broken` when words were saved where a number is counted. */
        | Readonly<{ kind: 'saved'; copyName?: string; topFolder?: true; broken?: OfficeDraft }>;
}>;

export type OfficeTyping = Readonly<{
    get(): OfficeTypingState;
    subscribe(listener: () => void): () => void;
    /** Edit in the header (no place yet) or Type at a selection. */
    begin(place?: OfficePlace, label?: string): Promise<void>;
    type(text: string): void;
    cancel(): Promise<void>;
    save(): Promise<void>;
    saveCopy(): Promise<void>;
    reviewLatest(): Promise<void>;
    /** Puts what was typed into the latest file and saves that. */
    useMine(): Promise<void>;
    /** Drops what was typed; the latest file stays open. */
    useLatest(): Promise<void>;
    applyAgain(): Promise<void>;
    checkAgain(): Promise<void>;
    /** After words were saved in a counted cell: save the number that is in them. */
    useNumber(): Promise<void>;
    dismiss(): void;
    /** A confirmed host refresh may yield ownership of the viewer to this draft. */
    fileChanged(revision: string): boolean;
}>;
