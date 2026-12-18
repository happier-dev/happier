import type { HomeCarrier } from '@/sync/runtime/homeCarrier';
import { runtimeFetchManualResponse } from '@/utils/system/runtimeFetch';

/** Let a bound Home request supply its bearer at the platform or carrier's physical issue boundary. */
export function createHomeTransportFetch(
    homeCarrier: HomeCarrier | null | undefined,
    onIssued?: () => void,
    prepareBearer?: (headers: Headers) => void,
): typeof fetch {
    if (!prepareBearer) {
        return homeCarrier
            ? (input, init) => homeCarrier.request(String(input), init ?? {}, onIssued)
            : (input, init) => runtimeFetchManualResponse(input, init, onIssued);
    }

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
        return homeCarrier
            ? homeCarrier.request(String(input), request ?? {}, beforeIssue)
            : runtimeFetchManualResponse(input, request, beforeIssue);
    };
}
