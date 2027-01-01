import type { DesignBuildManifestV1 } from '../../artifacts/designBuildManifestV1.js';
import { designBuiltLook, designBuiltScreen, designBuiltTop, type DesignBuiltLook, type DesignBuiltPair, type DesignBuiltPictureReference } from './designBuiltView.js';

type View = DesignBuildManifestV1['views'][number];
type Seen = Pick<NonNullable<DesignBuildManifestV1['observations']>[number], 'id' | 'viewId' | 'place' | 'look' | 'designLook'>;
type Size = Readonly<{ width: number; height: number; top?: number }>;

/** The small pair a saved build stands as in the conversation: one size, and the part of it that is talked about. */
export type DesignBuiltPairPicture = Readonly<{
    viewId: string;
    design: Size;
    built: Size;
    references?: Readonly<{ reference: DesignBuiltPictureReference; built: DesignBuiltPictureReference }>;
    look?: DesignBuiltLook;
    designLook?: DesignBuiltLook;
    /** Width over height of both pictures. */
    shape: number;
}>;

/** A place across the page, a place within it, one on a wide screen, and the whole page. */
const ACROSS = 1.05, WITHIN = 1.5, WIDE = 1.9, WHOLE = 0.8;

const comparable = (view: View): view is View & Required<Pick<View, 'reference' | 'built'>> => Boolean(view.reference && view.built);

/**
 * What is new in this build comes first, then what the one before it had and this one has right, then the first size.
 * Several things that don't fit one look show the whole page.
 */
export function designBuiltPairPicture(build: Pick<DesignBuildManifestV1, 'views' | 'observations'>,
    settled: readonly Seen[] = [], known: ReadonlySet<string> = new Set()): DesignBuiltPairPicture | null {
    const views = build.views.filter(comparable);
    const fresh = (build.observations ?? []).filter(({ id }) => !known.has(id));
    const told = [fresh, settled].map((things) => ({ things, view: views.find(({ id }) => things.some(({ viewId }) => viewId === id)) })).find(({ view }) => view);
    const view = told?.view ?? views[0];
    if (!view) return null;
    const { reference, built } = view;
    const design = { width: reference.width, height: reference.height };
    const top = designBuiltTop(built);
    const pair: DesignBuiltPair = {
        id: view.id, frameId: view.frameId, label: view.label ?? '', screen: designBuiltScreen(view), design,
        built: { width: built.width, height: built.height, top, wholePage: built.wholePage ?? false },
    };
    const things = told?.things.filter(({ viewId }) => viewId === view.id) ?? [];
    const within = design.width > design.height ? WIDE : WITHIN;
    const look = things.length === 1 ? designBuiltLook(things[0]!, pair, within) : lookAcross(things, pair);
    const designLook = things.length === 1 ? things[0]!.designLook : undefined;
    return {
        viewId: view.id, design, built: { width: built.width, height: built.height, ...(top ? { top } : {}) },
        references: {
            reference: { blobId: reference.blobId, sha256: reference.sha256, sizeBytes: reference.sizeBytes, mime: reference.mime },
            built: { blobId: built.blobId, sha256: built.sha256, sizeBytes: built.sizeBytes, mime: built.mime },
        },
        ...(look ? { look } : {}), ...(designLook ? { designLook } : {}),
        shape: !look ? WHOLE : look.width > 0.95 ? ACROSS : within,
    };
}

/** The part of the page that holds all of them, when it is no longer than one look. */
function lookAcross(things: readonly Seen[], { built }: DesignBuiltPair): DesignBuiltLook | undefined {
    const places = things.flatMap(({ place }) => place ?? []);
    if (!built || !places.length || places.length < things.length) return undefined;
    const from = Math.min(...places.map(({ y }) => y)), to = Math.max(...places.map(({ y, height }) => y + height));
    const share = built.height / built.width, height = 1 / ACROSS;
    if ((to - from) * share > height) return undefined;
    return { x: 0, y: Math.max(0, built.top / built.width + (from + to) / 2 * share - height / 2), width: 1 };
}
