const HIDDEN = '•••••';

/**
 * A public link's address as a screen may show it: where it leads, never the secret that opens it. The secret is the
 * fragment's key; a link from before fragment keys carries it as the last part of its path. Copy, Open and the QR
 * code use the whole link.
 */
export function describePublicLinkAddress(shareUrl: string): string {
    const { host, pathname, hash } = new URL(shareUrl);
    return hash ? `${host}${pathname}#k=${HIDDEN}` : `${host}${pathname.slice(0, pathname.lastIndexOf('/') + 1)}${HIDDEN}`;
}
