/**
 * Read a whole response while its carrier is still held, and hand back a copy the caller can read later.
 *
 * The status decides whether the copy has a body. A `Response` refuses any body for these statuses,
 * even an empty one, and a browser can report an empty stream where Node reports `null`.
 */
export async function bufferResponse(response: Response): Promise<Response> {
    const bodyless = response.body === null || [204, 205, 304].includes(response.status);
    return new Response(bodyless ? null : await response.arrayBuffer(), {
        status: response.status, statusText: response.statusText, headers: response.headers,
    });
}
