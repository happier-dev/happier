import { Platform } from 'react-native';
import {
    createRequestOrigin,
    encodeRequestOrigin,
    REQUEST_ORIGIN_HEADER,
    type RequestOriginDeclaration,
} from '@happier-dev/protocol/telemetryRequestOrigin';

export const HOME_ORIGIN_PRIVATE_HEADERS: ReadonlySet<string> = new Set([REQUEST_ORIGIN_HEADER]);

function qaHomeOrigin(): string | undefined {
    return (globalThis as typeof globalThis & { __HAPPIER_PERF_REQUEST_ORIGIN__?: string }).__HAPPIER_PERF_REQUEST_ORIGIN__;
}

/** Older cross-origin Homes may reject unknown headers in the browser preflight. */
function canSendHomeRequestOrigin(origin: string): boolean {
    return Platform.OS !== 'web' || globalThis.location?.origin === origin || qaHomeOrigin() === origin;
}

export function uiRequestOrigin(declaration?: RequestOriginDeclaration, traceId?: string) {
    return createRequestOrigin({
        process: 'ui',
        declaration,
        traceId,
        captureStack: (typeof __DEV__ !== 'undefined' && __DEV__) || qaHomeOrigin()
            ? () => new Error().stack : undefined,
    });
}

export function writeHomeRequestOrigin(headers: Headers, target: URL | null, home: URL | null,
    declaration?: RequestOriginDeclaration, traceId?: string): void {
    headers.delete(REQUEST_ORIGIN_HEADER);
    if (target && home && target.origin === home.origin && canSendHomeRequestOrigin(home.origin)) {
        headers.set(REQUEST_ORIGIN_HEADER, encodeRequestOrigin(uiRequestOrigin(declaration, traceId)));
    }
}
