export type ArtifactReadOnlyViewerInputV1 = Readonly<{
    title: string;
    header: Readonly<Record<string, unknown>>;
    body: Readonly<{ kind: 'text'; text: string } | { kind: 'binary'; bytes: Uint8Array; mime: string }> | null;
    networkOff: boolean;
    signal: AbortSignal;
    /** A read-only pane in a version comparison, where the surrounding surface owns the decision. */
    mode?: 'compare';
    /** Present when the share admits review comments; a viewer without anchors may ignore it. */
    review?: ArtifactReviewLayerV1;
    /** Present on a page of its own; an embedded preview has no page around it. */
    page?: ArtifactReadOnlyPageV1;
}>;

/** The page around a viewer that fills it. */
export type ArtifactReadOnlyPageV1 = Readonly<{
    /** Room in the page header for the viewer's one action or a short notice. */
    headerSlot: HTMLElement;
    /** Where this Home's app opens, when it has one. */
    appUrl?: string;
}>;

/** A point a review comment is pinned to; the viewer that drew the Artifact owns what the ids mean. */
export type ArtifactReviewAnchorV1 = Readonly<{ frameId: string; nodeId: string; x: number; y: number }>;
export type ArtifactReviewPinV1 = Readonly<{ id: string; label: string; anchor: ArtifactReviewAnchorV1; selected: boolean }>;
/** What the viewer can say about an anchor in the version it shows. */
export type ArtifactReviewAnchorsV1 = Readonly<{
    /** Photos in display order, present when the opened Artifact supports photo selection. */
    album?: readonly Readonly<{ frameId: string; nodeId: string; title: string; mount(root: HTMLElement): (() => void) | undefined }>[];
    /** A readable place ("Pricing · Desktop · Team card"), or null when this version no longer has it. */
    describe(anchor: ArtifactReviewAnchorV1): string | null;
    /** Bring the anchored place into view. */
    reveal(anchor: ArtifactReviewAnchorV1): void;
    /** Show or withdraw the viewer's comment tool as the mounted link's review policy changes. */
    setPickingEnabled?(enabled: boolean): void;
}>;
/** The host's review layer. The host owns the comments; the viewer draws their pins and reports picks. */
export type ArtifactReviewLayerV1 = Readonly<{
    /** The viewer can now resolve anchors (called once its content is ready). */
    connect(anchors: ArtifactReviewAnchorsV1): void;
    /** Called with the current pins now and on every change; returns its unsubscribe. */
    observePins(listener: (pins: readonly ArtifactReviewPinV1[]) => void): () => void;
    selectPin(id: string, anchor?: ArtifactReviewAnchorV1): void;
    /** Change a photo selection by the frame id supplied in the opened album. */
    toggleAlbumPhoto?(frameId: string): void;
    /** Receive the current draft marks, in album order, and any subsequent changes. */
    observeAlbumSelection?(listener: (pins: readonly ArtifactReviewAnchorV1[]) => void): () => void;
    /** Report a place picked by the comment tool. The host can control the tool through setPickingEnabled. */
    pick?: (anchor: ArtifactReviewAnchorV1, label: string) => void;
}>;

/** A portable browser presentation of opened Artifact bytes. The host owns authentication and reads. */
export type ArtifactReadOnlyViewerV1 = Readonly<{
    /** What the reader is looking at ("Workflow"), for the line under the title on a page of its own. */
    label?: string;
    /** Mount in the supplied element. Return a cleanup, or null to leave presentation to the host. */
    mount(root: HTMLElement, input: ArtifactReadOnlyViewerInputV1): (() => void) | null;
}>;
