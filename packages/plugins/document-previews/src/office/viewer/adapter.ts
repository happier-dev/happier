import type { OfficePlace } from '../address.js';
import type { OfficeCannotType, OfficeEditable, OfficeFollowing } from '../typing/typing.js';

/** Relative to the adapter's container, in CSS pixels. */
export type OfficeRect = Readonly<{ x: number; y: number; width: number; height: number }>;

/** Text as the viewer laid it out. Lengths are in CSS pixels at the current zoom. */
export type OfficeTextLook = Readonly<{
    fontFamily?: string;
    fontSize?: number;
    fontWeight?: number;
    italic?: boolean;
    color?: string;
    background?: string;
    align?: 'left' | 'center' | 'right' | 'justify';
    vertical?: 'top' | 'middle' | 'bottom';
    lineHeight?: number;
    letterSpacing?: number;
    /** False where the viewer sets each letter at its own width: most Word files don't ask for pairs. */
    kerning?: boolean;
    direction?: 'ltr' | 'rtl';
    padding?: Readonly<{ top?: number; right?: number; bottom?: number; left?: number }>;
    rect?: OfficeRect;
}>;

/** How a reader names a paragraph: its number among those under the same heading. */
export type OfficeParagraphName = Readonly<{ nth: number; of: number; heading?: string }>;

export type OfficeSelection = Readonly<{
    place: OfficePlace;
    paragraph?: OfficeParagraphName;
    /** What was pressed, in the format's own words: 'cells', 'paragraph', 'text', 'picture'. */
    kind: string;
    rects: readonly OfficeRect[];
    look?: OfficeTextLook;
    cells?: readonly Readonly<{ ref: string; value: string | number | boolean | null; text: string; name?: string }>[];
    /** The code of why this part can only be viewed; the page puts it in words. */
    readOnlyReason?: string;
}>;

/** What somebody wrote beside a place of the file. A reply stands under what it answers. */
export type OfficeRemark = Readonly<{ id: number; author: string; date: string | null; text: string; reply: boolean; resolved: boolean }>;
/** The remarks at the place that was pressed, and where that is. `placeless` ones belong to no words of the file; its first place has them too. */
export type OfficeRemarks = Readonly<{ remarks: readonly OfficeRemark[]; placeless: readonly OfficeRemark[]; rects: readonly OfficeRect[] }>;

/** A place the change card talks about. `before` is what stood there, when the format shows it in place. `asked`: two people typed there. */
export type OfficeMark = Readonly<{
    place: OfficePlace;
    kind: 'change' | 'consequence' | 'asked';
    before?: string | number | boolean | null;
    after?: string | number | boolean | null;
    name?: string;
    beforeText?: string;
    afterText?: string;
    current?: boolean;
}>;

/** One correction typed in the viewer; the same operations office.edit takes. */
export type OfficeTypedEdit =
    | Readonly<{ kind: 'setCells'; sheet: string; cells: readonly Readonly<{ ref: string; value: string | number | boolean | null }>[] }>
    | Readonly<{ kind: 'replaceText'; place: OfficePlace; text: string; match?: string }>;

/** Sheets of a workbook or slides of a deck: what the seat beside the document lists. */
export type OfficeParts = Readonly<{
    labels: readonly string[];
    current: number;
    /** Slides only: width by height, so the slide gets a seat of its own shape. */
    shape?: number;
    /** Slides only: draws the small picture of one part. */
    thumbnail?: (index: number, width: number) => Promise<Blob>;
    /** Slides only: a PNG of one picture by itself, with its turn, cut and effects; its slide needn’t be the one that shows. */
    drawing?: (place: OfficePlace) => Promise<Blob>;
}>;

/** The editor operations consumed by the device-local typing controller. */
export type OfficeTypingAdapter = Readonly<{
    open(bytes: Uint8Array): Promise<void>;
    read(place: OfficePlace, mode?: 'current'): Promise<OfficeEditable>;
    /** Asked when the file opens and when somebody wants to type: why nothing can be typed where they are, or null. */
    cannotType?(): Promise<OfficeCannotType | null>;
    edit(edit: OfficeTypedEdit): Promise<void>;
    following(edits: readonly OfficeTypedEdit[]): Promise<readonly OfficeFollowing[]>;
    save(): Promise<Uint8Array>;
    mark?(marks: readonly OfficeMark[]): void;
    formatNumber?(place: OfficePlace, value: number): Promise<string | undefined>;
    /** The accepted Word body story, in the same index space as OfficePlace. */
    paragraphs?(): Promise<readonly string[]>;
    /** Finds the original cell or shape in the latest edition before a conflict can be applied. */
    relocate?(place: OfficePlace, base: Extract<OfficeEditable, { ok: true }>): Promise<OfficePlace | null>;
}>;

export type OfficeWorkbookFind = Readonly<{
    kind: 'workbook';
    search(query: string, matchCase: boolean): Promise<Readonly<{ places: readonly OfficePlace[]; truncated: boolean }> | null>;
    reveal(place: OfficePlace): Promise<void>;
    clear(): void;
}>;

export type OfficeFind = OfficeWorkbookFind | Readonly<{ kind: 'document'; open(): Promise<void> }>;

/** Supplies the opening review and replaces it if another one is inspected while the document is drawing. */
type OpeningMarks = (replace: (marks: Promise<readonly OfficeMark[]>) => void) => void;

/** One per format. The page owns everything around the document and never reads the viewer library itself. */
export type OfficeAdapter = Readonly<{
    /** Called again with newer bytes: the document stays at the same place on the screen. */
    open(bytes: Uint8Array, openingMarks?: OpeningMarks): Promise<void>;
    onSelect(listener: (selection: OfficeSelection | null) => void): () => void;
    /** Takes the viewer's own frame around the selection away, until somebody points again. */
    clearSelection?(): void;
    /** Word comments: the page shows them, the viewer only says which were pressed. */
    onRemarks?(listener: (pressed: OfficeRemarks | null, allPlaceless: boolean) => void): () => void;
    /** Where not one comment has a place to press, this opens them. */
    openRemarks?(): void;
    closeRemarks?(): void;
    /** The page's own field: what is typed in it stays in view while the document gets less room; null once it is gone. */
    followField?(field: HTMLElement | null): void;
    onParts(listener: (parts: OfficeParts) => void): () => void;
    showPart(index: number): Promise<void>;
    goTo(place: OfficePlace): Promise<void>;
    mark(marks: readonly OfficeMark[]): void | Promise<void>;
    find?: OfficeFind;
    nameParagraph?(place: OfficePlace): Promise<OfficeParagraphName | undefined>;
    edit(edit: OfficeTypedEdit): Promise<void>;
    save(): Promise<Uint8Array>;
    read?: OfficeTypingAdapter['read'];
    cannotType?: OfficeTypingAdapter['cannotType'];
    formatNumber?: OfficeTypingAdapter['formatNumber'];
    following?: OfficeTypingAdapter['following'];
    paragraphs?: OfficeTypingAdapter['paragraphs'];
    relocate?: OfficeTypingAdapter['relocate'];
    dispose(): void;
}>;

export type OfficeFontSubstitution = Readonly<{ wanted: string; shown: string }>;
export type OfficeMissingFont = string | OfficeFontSubstitution;

/** Each `viewer/<format>.ts` exports one of these; the page loads that module only when such a file opens. */
export type CreateOfficeAdapter = (container: HTMLElement, options: Readonly<{ signal: AbortSignal; beforeLabel?: string; remarksLabel?: string; onMissingFonts?: (families: readonly OfficeMissingFont[]) => void }>) => OfficeAdapter;
