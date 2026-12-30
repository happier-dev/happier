import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

export type PictureInfo = Readonly<{
    localId: string;
    kind: 'user' | 'builtin';
    createdAtMs: number;
    size: number;
}>;
export type PictureRecord = PictureInfo & Readonly<{ data: Blob | string; thumb?: Blob | string; source?: BuiltinPicture['src'] }>;
export type PictureInput = Readonly<{ localId: string; data: Blob | string; thumb?: Blob | string; source?: BuiltinPicture['src'] }> &
    (Readonly<{ kind: 'builtin' }> | Readonly<{ kind: 'user'; accountScope: ServerAccountScope }>);
export type BuiltinPicture = Readonly<{ id: string; src: Readonly<{ full: string; thumb: string }> }>;
export type PicturePreparationOptions = Readonly<{ format?: 'webp' | 'png' }>;
export type PictureSubscription = string | Readonly<{ kind: PictureInfo['kind'] }>;
export interface PictureStore {
    /** Prepare image bytes once before ingress; put only persists already-prepared bytes. */
    prepare(data: Blob | string, options?: PicturePreparationOptions): Promise<Blob | string>;
    put(input: PictureInput): Promise<PictureRecord>;
    /** A backdrop may read its exact thumbnail when full bytes for the current source are unavailable. */
    get(localId: string, thumbnailLocalId?: string, expectedSource?: BuiltinPicture['src']): Promise<PictureRecord | undefined>;
    remove(localId: string, scope?: ServerAccountScope): Promise<boolean>;
    list(kind?: PictureInfo['kind'], scope?: ServerAccountScope | null): Promise<PictureInfo[]>;
    forgetAccounts(matches: (accountKey: string) => boolean): Promise<void>;
    ensureBuiltin(picture: BuiltinPicture): Promise<PictureRecord>;
    ensureBuiltinThumbnail(picture: BuiltinPicture): Promise<Blob | string>;
    /** An exact picture, one library kind, or the whole device library when omitted. */
    subscribe(listener: () => void, selection?: PictureSubscription): () => void;
    getRevision(kind?: PictureInfo['kind']): number;
}
