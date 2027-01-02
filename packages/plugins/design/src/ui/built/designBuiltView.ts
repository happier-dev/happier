import type { HappierPictureComparisonProps } from '@happier-dev/plugin-ui/components';

/** A place in a picture, in shares of it (0 to 1). */
export type DesignBuiltPlace = Readonly<{ x: number; y: number; width: number; height: number }>;
/** The part both pictures show: its top-left corner and its width, all in widths of the picture. */
export type DesignBuiltLook = NonNullable<HappierPictureComparisonProps['look']>;
/** Lines drawn on a picture, in shares of it. */
export type DesignBuiltDrawing = readonly (readonly (readonly [x: number, y: number])[])[];
export type DesignBuiltAudience = 'agent' | 'design';

/** One built version as the list names it; its pictures are read when it is opened. */
export type DesignBuiltVersion = Readonly<{
    number: number;
    createdAt: number;
    bytes: number;
    /** Who saved it and the version of the design it answers, once it was opened. */
    by?: Readonly<{ name: string; you?: boolean }>;
    designVersion?: number;
    /** It is somebody's own picture, from a real phone for one. */
    added?: boolean;
}>;

export type DesignBuiltPicture = Readonly<{ width: number; height: number }>;
export type DesignBuiltPictureTarget = Readonly<{ number: number; viewId: string }>
    | Readonly<{ frameId: string; viewportId?: string; modeId?: string }>;
export type DesignBuiltSide = 'design' | 'built';

/** The screen recorded with a pair, with retained picture dimensions for earlier records. */
export function designBuiltScreen({ reference, built }: Readonly<{
    reference?: DesignBuiltPicture;
    built?: DesignBuiltPicture & Readonly<{ measuredViewport?: DesignBuiltPicture; seen?: DesignBuiltPicture }>;
}>): DesignBuiltPicture {
    const { width, height } = built?.measuredViewport ?? built?.seen ?? reference ?? built ?? { width: 1, height: 1 };
    return { width, height };
}

/** What a view is called, down to its saved viewport when neither picture was taken. */
export function designBuiltViewName(view: Parameters<typeof designBuiltScreen>[0] & Readonly<{ label?: string; frameTitle?: string; viewportId: string }>,
    severalFrames: boolean): string {
    if (view.label?.trim()) return view.label;
    const width = view.reference || view.built ? `${designBuiltScreen(view).width}` : undefined;
    const parts = [severalFrames || !width ? view.frameTitle : undefined, width].filter(Boolean);
    return parts.length ? parts.join(', ') : view.viewportId;
}

/** One screen at one size: the design it was given and the picture of the work. */
export type DesignBuiltPair = Readonly<{
    id: string;
    frameId: string;
    viewportId?: string;
    modeId?: string;
    label: string;
    /** One screen of the design at this size, in its own pixels. */
    screen: Readonly<{ width: number; height: number }>;
    /** Absent when the design's own picture couldn't be made. */
    design?: DesignBuiltPicture;
    built?: DesignBuiltPicture & Readonly<{
        /** Where the picture begins on the page, in the picture's own pixels, and whether it shows the page to its end. */
        top: number;
        wholePage: boolean;
        /** Where it was taken. An agent may not say; `added` is a person's own picture. */
        source?: Readonly<{ kind: 'browser' | 'simulator' | 'computer' | 'added'; name?: string }> | undefined;
    }>;
    /** Why there is no picture of a side. */
    missing?: Readonly<{ design?: string; built?: string }>;
}>;

/** Something that was seen or drawn. Its number counts through every size. */
export type DesignBuiltObservation = Readonly<{
    id: string;
    viewId: string;
    text: string;
    reason?: string;
    /** The thing itself. `at` is where its number stands and `look` what both pictures show of it, when whoever saw it named them. */
    place?: DesignBuiltPlace;
    at?: Readonly<{ x: number; y: number }>;
    look?: DesignBuiltLook;
    /** What the design shows of it, beside a picture of another shape. */
    designLook?: DesignBuiltLook;
    /** The same thing at other sizes. */
    also?: readonly Readonly<{ viewId: string } & Pick<DesignBuiltObservation, 'place' | 'at' | 'look'>>[];
    drawing?: DesignBuiltDrawing;
    /** What a person wrote with the drawing. */
    words?: string;
    state: 'open' | 'fine' | 'repairing' | 'repaired';
    /** Somebody said it's fine in an earlier version, and it looks different enough now to ask again. */
    fineBefore?: Readonly<{ number: number; note?: string }>;
    /** The later built version it is right in. */
    rightSince?: number;
}>;

export type DesignBuiltComment = Readonly<{ id: string; viewId: string; text: string; place: DesignBuiltPlace; mine: boolean; cleared: boolean; canClear?: boolean }>;

export type DesignBuiltOpened = Readonly<{
    pairs: readonly DesignBuiltPair[];
    observations: readonly DesignBuiltObservation[];
    comments?: readonly DesignBuiltComment[];
    /** What was said in other versions could not all be read, so something fine or right may stand here as open. */
    answersMissing?: true;
}>;

/** What the Built page reads and what can be done on it; an absent operation is one this person may not do here. */
export type DesignBuiltControls = Readonly<{
    /** Newest first, without the deleted ones. */
    versions: readonly DesignBuiltVersion[];
    /** Fills in attribution when somebody opens the version list. */
    onListOpen?: () => Promise<void>;
    /** The highest number ever given, so a link to a deleted one says so. */
    lastNumber: number;
    /** Follows the built versions; a new one or an answer calls back. */
    open(number: number, signal: AbortSignal): Promise<DesignBuiltOpened>;
    /** An address the page can show, for one picture of the opened pair. */
    picture(number: number, viewId: string, side: DesignBuiltSide, signal: AbortSignal): Promise<string>;
    /** Who changed the design after the newest version was built, and when. `takenOver`: it only took over what was built, so there is nothing to build again. */
    designChanged?: Readonly<{ at: number; by?: Readonly<{ name: string; you?: boolean }>; takenOver?: true }>;
    /** The name of the part of the design at a place: “Basket”. */
    partAt?(pair: DesignBuiltPair, place: DesignBuiltPlace): string | undefined;
    /** An agent is at work on it now: repairing it, or building it anew. */
    working?: Readonly<{
        agent: string;
        anew?: boolean;
        /** The accepted item repair, available while the open build's saved answers refresh. */
        repair?: Readonly<{ number: number; observationId: string }>;
        onOpen?: () => void;
    }>;
    /** A look that didn't work, after the newest version. */
    missed?: Readonly<{ title: string; reason: string; appliesTo?(viewId: string): boolean }>;
    /** This person may not edit the design, so the page says who decides. */
    onlyLook?: true;
    onBuild?: () => Promise<void>;
    onTryAgain?: () => Promise<void>;
    /** Saves the picture as a new version and names its number. */
    onAddPicture?: (file: File, target?: DesignBuiltPictureTarget) => Promise<number>;
    canAddCurrentPicture?: true;
    onRepair?: (number: number, observationId: string) => Promise<void>;
    onFine?: (number: number, observationId: string, fine: boolean) => Promise<void>;
    onChangeDesign?: (number: number, observationId: string) => Promise<void>;
    /** Who a drawing can go to; both when it isn't said. */
    audiences?: readonly DesignBuiltAudience[];
    prepareSay?: (number: number, said: Readonly<{ viewId: string; drawing: DesignBuiltDrawing; place: DesignBuiltPlace; text: string; to: DesignBuiltAudience }>) => () => Promise<void>;
    onClearComment?: (commentId: string, cleared: boolean) => Promise<void>;
    onDelete?: (number: number) => Promise<void>;
}>;

/** The part of the picture a drawing is about. */
export function designDrawingPlace(drawing: DesignBuiltDrawing): DesignBuiltPlace {
    const points = drawing.flat();
    if (!points.length) return { x: 0, y: 0, width: 1, height: 1 };
    const xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** Where a picture begins on its page, in its own pixels: `seen` counts in the page's. */
export const designBuiltTop = ({ width, seen }: Readonly<{ width: number; seen?: Readonly<{ y: number; width: number }> }>) => seen ? seen.y * width / seen.width : 0;

const inside = (value: number, most: number) => Math.min(Math.max(value, 0), Math.max(most, 0));
/** Narrower than this, a page is looked at across its whole width. */
const NARROW_SCREEN = 700;
/** Of a wider page, the part around one thing. */
const WIDE_LOOK = 640 / 1440;

type SeenThing = Pick<DesignBuiltObservation, 'place' | 'at' | 'look' | 'designLook'>;

/** Where a thing stands at one size; nothing when it isn't there. */
export function designBuiltSeen(item: DesignBuiltObservation, viewId: string | undefined): SeenThing | undefined {
    return item.viewId === viewId ? item : item.also?.find((other) => other.viewId === viewId);
}

/** Its number stands where whoever saw it put it, else at the end of the thing, on its middle. */
export function designBuiltMark({ at, place }: SeenThing): Readonly<{ x: number; y: number }> | undefined {
    if (at) return at;
    return place && { x: Math.min(place.x + place.width, 0.97), y: place.y + place.height / 2 };
}

/** The part of both pictures around one thing, for a frame of this shape (width over height). */
export function designBuiltLook({ look, place }: SeenThing, pair: DesignBuiltPair, shape: number): DesignBuiltLook | undefined {
    if (look || !place || !pair.built) return look;
    // Its number stands at its end, so a wider thing is looked at from further away.
    const width = pair.screen.width < NARROW_SCREEN ? 1 : Math.min(1, Math.max(WIDE_LOOK, place.width * 1.6));
    const { width: picture, height, top } = pair.built;
    return { x: inside(place.x + place.width / 2 - width / 2, 1 - width), y: Math.max(0, (top + (place.y + place.height / 2) * height) / picture - width / shape / 2), width };
}

/** The part around what was drawn: near enough to see it, wide enough to know where it is. */
export function designDrawingLook(drawing: DesignBuiltDrawing, built: Readonly<{ width: number; height: number; top: number }>): DesignBuiltLook {
    const place = designDrawingPlace(drawing);
    const width = Math.min(1, Math.max(0.66, place.width * 1.6));
    return { x: inside(place.x + place.width / 2 - width / 2, 1 - width), y: Math.max(0, (built.top + (place.y + place.height / 2) * built.height) / built.width - width / 2), width };
}
