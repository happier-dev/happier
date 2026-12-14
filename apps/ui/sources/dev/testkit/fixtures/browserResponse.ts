/**
 * An HTTP answer as a browser's own `fetch` hands it over, for tests whose wire is not a browser.
 *
 * Node gives a 304 a `null` body. Chromium gives it an empty stream, which no script can construct, so the
 * status is set on a finished response. `bufferResponse.browser.real.integration.test.ts` checks the real one.
 */
export function createBrowserResponse(bytes: Uint8Array<ArrayBuffer>, status: number, headers?: HeadersInit): Response {
    return Object.defineProperties(new Response(bytes, { headers }), {
        status: { value: status },
        ok: { value: status >= 200 && status < 300 },
    });
}
