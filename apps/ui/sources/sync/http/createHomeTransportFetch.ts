import type { HomeCarrier } from '@/sync/runtime/homeCarrier';
import { runtimeFetch, runtimeFetchManualResponse, type RuntimeFetchAtIssue } from '@/utils/system/runtimeFetch';

/**
 * Issues a Home request on its selected carrier or the platform transport.
 * Bearer recovery runs only at physical issue, after the platform has prepared the request.
 */
export function createHomeTransportFetch(
    homeCarrier: HomeCarrier | null | undefined,
    onIssued?: () => void,
    prepareBearer?: (headers: Headers) => void,
    options?: Readonly<{ redirectPolicy: 'platform' }>,
): typeof fetch {
    const issue: RuntimeFetchAtIssue = homeCarrier
        ? (input, init, beforeIssue) => homeCarrier.request(String(input), init ?? {}, beforeIssue)
        : !prepareBearer && options?.redirectPolicy === 'platform' ? runtimeFetch : runtimeFetchManualResponse;

    if (!prepareBearer) return onIssued ? (input, init) => issue(input, init, onIssued) : issue;

    let initialHop = true;
    return (input, init) => {
        const original = init?.headers ?? (input instanceof Request ? input.headers : undefined);
        const headers = original instanceof Headers ? original : new Headers(original);
        const request = headers === original ? init : { ...init, headers };
        const beforeIssue = (headersAtIssue = headers) => {
            // The redirect owner already stripped credentials on an off-Home hop.
            if (initialHop || headersAtIssue.has('Authorization')) prepareBearer(headersAtIssue);
            initialHop = false;
            onIssued?.();
        };
        return issue(input, request, beforeIssue);
    };
}
