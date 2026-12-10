import { bytesToHex } from '@noble/hashes/utils.js';
import { decodeBase64 } from '@/encryption/base64';
import { isBinaryContent } from '@/scm/utils/filePresentation';
import { digest } from '@/platform/digest';

const sharedTextEncoder = new TextEncoder();
const sharedFatalUtf8Decoder = new TextDecoder('utf-8', { fatal: true });
const sharedLenientUtf8Decoder = new TextDecoder('utf-8');

export type WorkspaceFileTextDecoding =
    | Readonly<{ kind: 'text'; text: string; hasBom: boolean; hash: string }>
    | Readonly<{ kind: 'notUtf8'; hash: string }>
    | Readonly<{ kind: 'binary' }>;

/** Restore only the BOM removed by the UTF8 decoder; callers own EOL policy. */
export function restoreWorkspaceFileTextBom(text: string, encoding?: Readonly<{ hasBom: boolean }>): string {
    return (encoding?.hasBom ? '\uFEFF' : '') + text;
}

/** Reconstruct an already-held complete text read for a byte-preserving export. */
export function reconstructWorkspaceFileTextBytes(input: Readonly<{
    text: string;
    complete: boolean;
    encoding?: Readonly<{ hasBom: boolean; editable: boolean; reason?: 'notUtf8' }>;
}>): Uint8Array | null {
    if (!input.complete || input.encoding?.editable !== true || input.encoding.reason === 'notUtf8') return null;
    return sharedTextEncoder.encode(restoreWorkspaceFileTextBom(input.text, input.encoding));
}

export async function decodeWorkspaceFileText(base64: string): Promise<WorkspaceFileTextDecoding> {
    const bytes = decodeBase64(base64);
    const hash = bytesToHex(await digest('SHA-256', bytes));
    let text: string;
    try {
        text = sharedFatalUtf8Decoder.decode(bytes);
    } catch {
        // Not UTF-8: a legacy-encoded text file (shown read-only) or a binary file (NULs, control bytes).
        return isBinaryContent(sharedLenientUtf8Decoder.decode(bytes)) ? { kind: 'binary' } : { kind: 'notUtf8', hash };
    }
    if (isBinaryContent(text)) return { kind: 'binary' };
    const hasBom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    return { kind: 'text', text, hasBom, hash };
}
