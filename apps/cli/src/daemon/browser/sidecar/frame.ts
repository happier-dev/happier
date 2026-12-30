/** CDP Frame.unreachableUrl names the attempted page when Chromium renders its error document. */
export function readSidecarFrameUnreachableUrl(frame: object): string | undefined {
    return 'unreachableUrl' in frame && typeof frame.unreachableUrl === 'string' && frame.unreachableUrl.length > 0
        ? frame.unreachableUrl : undefined;
}

export function readSidecarFrameAddress(frame: unknown): string | undefined {
    if (!frame || typeof frame !== 'object') return undefined;
    return readSidecarFrameUnreachableUrl(frame) ?? ('url' in frame && typeof frame.url === 'string' ? frame.url : undefined);
}
