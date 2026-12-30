import { readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';
import { decodeBase64 } from '@/encryption/base64';
import type { PdfPasswordReason } from './pdfDocumentLoader';
import type { PdfIncompleteFindCoverage } from './pdfFindModel';
import type { PdfZoom } from './pdfZoom';

/** PDF.js imports its bundled worker from a local Blob on opaque WebView origins. */
export const PDF_WEBVIEW_CSP = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; media-src 'none'; font-src data: blob:; worker-src blob:; frame-src 'none'; base-uri 'none'; form-action 'none'";

export type PdfWebViewMessage =
    | Readonly<{ type: 'ready'; pages: number }>
    | Readonly<{ type: 'page'; page: number }>
    | Readonly<{ type: 'location'; page: number; top: number; left: number }>
    | Readonly<{ type: 'zoom'; zoom: PdfZoom }>
    | Readonly<{ type: 'find'; current: number; total: number } & (
        { complete: false } | { complete: true; coverage?: PdfIncompleteFindCoverage }
    )>
    | Readonly<{ type: 'password'; reason: PdfPasswordReason }>
    | Readonly<{ type: 'state'; state: 'loading' | 'protected' | 'invalid' | 'error' }>;

const integer = (value: unknown, minimum: number): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;

/** Only metadata from the current WebView document crosses this exact-shape boundary. */
export function parsePdfWebViewMessage(raw: unknown, documentId: string): PdfWebViewMessage | null {
    if (typeof raw !== 'string') return null;
    let value: unknown;
    try { value = JSON.parse(raw); } catch { return null; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (record.documentId !== documentId) return null;
    let keyCount = 0;
    for (const key in record) {
        if (Object.prototype.hasOwnProperty.call(record, key)) keyCount += 1;
    }
    switch (record.type) {
        case 'ready':
            if (keyCount === 3 && integer(record.pages, 1)) return { type: 'ready', pages: record.pages };
            return null;
        case 'page':
            if (keyCount === 3 && integer(record.page, 1)) return { type: 'page', page: record.page };
            return null;
        case 'location':
            if (
                keyCount === 5
                && integer(record.page, 1)
                && typeof record.top === 'number' && Number.isFinite(record.top) && record.top >= 0
                && typeof record.left === 'number' && Number.isFinite(record.left) && record.left >= 0
            ) {
                return { type: 'location', page: record.page, top: record.top, left: record.left };
            }
            return null;
        case 'zoom':
            if (
                keyCount === 3
                && (record.zoom === 'fit-width' || record.zoom === 'fit-page'
                    || (typeof record.zoom === 'number' && Number.isFinite(record.zoom) && record.zoom > 0))
            ) {
                return { type: 'zoom', zoom: record.zoom };
            }
            return null;
        case 'find': {
            if (!integer(record.current, 0) || !integer(record.total, 0) || record.current > record.total) return null;
            const counts = { current: record.current, total: record.total };
            if (record.complete === false && keyCount === 5) return { type: 'find', ...counts, complete: false };
            if (record.complete === true) {
                if (keyCount === 5) return { type: 'find', ...counts, complete: true };
                if (keyCount === 6 && (record.coverage === 'partialErrors' || record.coverage === 'limited')) {
                    return { type: 'find', ...counts, complete: true, coverage: record.coverage };
                }
            }
            return null;
        }
        case 'password':
            if (keyCount === 3 && (record.reason === 'required' || record.reason === 'incorrect')) {
                return { type: 'password', reason: record.reason };
            }
            return null;
        case 'state':
            if (
                keyCount === 3
                && (record.state === 'loading' || record.state === 'protected' || record.state === 'invalid' || record.state === 'error')
            ) {
                return { type: 'state', state: record.state };
            }
            return null;
    }
    return null;
}

export function shouldAllowPdfWebViewNavigation(url: string): boolean { return url === 'about:blank'; }

/** Preallocate exactly the stat'd file length; the sender never encodes a whole document. */
export function createPdfSliceAssembler(size: number) {
    if (!Number.isSafeInteger(size) || size < 0) throw new Error('Invalid PDF byte length');
    let bytes: Uint8Array | null = new Uint8Array(size);
    let offset = 0;
    return {
        append(base64: string) {
            if (!bytes) throw new Error('PDF byte assembly already finished');
            const length = readCanonicalPaddedBase64DecodedLength(base64);
            if (!base64 || length === null) throw new Error('Invalid PDF byte slice');
            if (offset + length > size) throw new Error('PDF file changed during download');
            const decoded = decodeBase64(base64, 'base64');
            bytes.set(decoded, offset);
            offset += decoded.length;
        },
        finish(): Uint8Array {
            if (!bytes || offset !== size) throw new Error('Incomplete PDF byte assembly');
            const result = bytes; bytes = null;
            return result;
        },
    };
}
