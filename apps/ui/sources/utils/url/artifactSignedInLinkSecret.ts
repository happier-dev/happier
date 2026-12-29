import { readStoredContentPublicShareSecretV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';

/** The opening surface owns this single-use fragment; no Account or device store receives it. */
export function captureArtifactSignedInLinkSecret(input: Readonly<{
    lookupId: string;
    url: string;
    replaceUrl(path: string): void;
}>) {
    const { lookupId: addressedLookupId } = input;
    const url = new URL(input.url, 'https://native.invalid');
    input.replaceUrl(`${url.pathname}${url.search}`);
    let secret = readStoredContentPublicShareSecretV1(url.hash);
    if (!secret) return null;
    return {
        consumeSecret: async (lookupId: string) => {
            if (lookupId !== addressedLookupId) return null;
            const captured = secret;
            secret = null;
            return captured;
        },
        dispose: () => { secret = null; },
    };
}

type CapturedSecret = NonNullable<ReturnType<typeof captureArtifactSignedInLinkSecret>>;
/** An opening whose page isn't mounted yet: a native link, or one waiting in this App's memory for its sign-in. */
let pendingOpening: Readonly<{ lookupId: string; captured: CapturedSecret }> | null = null;

export function holdArtifactSignedInLinkSecret(lookupId: string, captured: CapturedSecret | null): void {
    if (pendingOpening?.captured !== captured) pendingOpening?.captured.dispose();
    pendingOpening = captured ? { lookupId, captured } : null;
}

/** Recognize Artifact routes even when unusable; their fragments never reach routing. */
export function captureNativeArtifactSignedInLinkSecret(url: string, href: string): boolean {
    const path = new URL(href, 'https://native.invalid').pathname;
    const match = /\/share\/artifact\/([^/]+)\/?$/.exec(path);
    if (!match) return false;
    let lookupId: string;
    try { lookupId = decodeURIComponent(match[1]!); } catch { return true; }
    holdArtifactSignedInLinkSecret(lookupId, captureArtifactSignedInLinkSecret({ lookupId, url, replaceUrl: () => {} }));
    return true;
}

export function takePendingArtifactSignedInLinkSecret(lookupId: string): CapturedSecret | null {
    if (pendingOpening?.lookupId !== lookupId) return null;
    const captured = pendingOpening.captured;
    pendingOpening = null;
    return captured;
}
