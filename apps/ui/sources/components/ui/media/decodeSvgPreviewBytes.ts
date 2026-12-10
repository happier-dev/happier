export function requireSvgPreviewText(text: string): string {
    if (!/<svg(?:\s|\/?>)/.test(text)) throw new Error('svg_preview_invalid_content');
    return text;
}

const sharedFatalUtf8Decoder = new TextDecoder('utf-8', { fatal: true });

export function decodeSvgPreviewBytes(bytes: Uint8Array): string {
    return requireSvgPreviewText(sharedFatalUtf8Decoder.decode(bytes));
}
