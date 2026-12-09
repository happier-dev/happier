/** @moduleRealm daemon */
import type { ManagedServiceResponse } from './contract.js';

function toNativeResponseBody(body: ManagedServiceResponse['body']): ReadableStream<Uint8Array> | null {
  // Hosts still return native streams. Adapt only structural/cross-realm bodies.
  if (body === null || body instanceof ReadableStream) return body;
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (chunk.done) {
          controller.close();
          reader.releaseLock();
        } else {
          controller.enqueue(chunk.value);
        }
      } catch (error) {
        controller.error(error);
        reader.releaseLock();
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } finally {
        reader.releaseLock();
      }
    },
  });
}

export function toManagedServiceResponse(response: Pick<ManagedServiceResponse, 'body' | 'status' | 'statusText' | 'headers'>): Response {
  return new Response(toNativeResponseBody(response.body), {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
