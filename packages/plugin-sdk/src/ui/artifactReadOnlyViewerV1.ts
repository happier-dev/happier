export type ArtifactReadOnlyViewerInputV1 = Readonly<{
    title: string;
    header: Readonly<Record<string, unknown>>;
    body: Readonly<{ kind: 'text'; text: string } | { kind: 'binary'; bytes: Uint8Array; mime: string }> | null;
    networkOff: boolean;
    signal: AbortSignal;
}>;

/** A portable browser presentation of opened Artifact bytes. The host owns authentication and reads. */
export type ArtifactReadOnlyViewerV1 = Readonly<{
    /** Mount in the supplied element. Return a cleanup, or null to leave presentation to the host. */
    mount(root: HTMLElement, input: ArtifactReadOnlyViewerInputV1): (() => void) | null;
}>;
