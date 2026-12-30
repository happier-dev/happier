import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import type { FeaturesResponse as ServerFeatures } from '@happier-dev/protocol';

export function parseServerFeatures(raw: unknown): ServerFeatures | null {
  const parsed = FeaturesResponseSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

type ServerFeaturesBodyReader = Readonly<{
  read(): Promise<Readonly<{ done: boolean; value?: unknown }>>;
  cancel(): Promise<void>;
  release(): void;
}>;

function responseBodyReader(body: unknown): ServerFeaturesBodyReader | null {
  if (typeof body !== 'object' || body === null) return null;
  const webBody = body as {
    getReader?: unknown;
  };
  if (typeof webBody.getReader === 'function') {
    const reader = webBody.getReader() as {
      read(): Promise<Readonly<{ done: boolean; value?: unknown }>>;
      cancel(): Promise<void>;
      releaseLock(): void;
    };
    return {
      read: async () => await reader.read(),
      cancel: async () => await reader.cancel(),
      release: () => reader.releaseLock(),
    };
  }

  const iterable = body as {
    [Symbol.asyncIterator]?: unknown;
    destroy?: unknown;
  };
  const createIterator = iterable[Symbol.asyncIterator];
  if (typeof createIterator !== 'function') return null;
  const iterator = createIterator.call(body) as AsyncIterator<unknown>;
  return {
    read: async () => {
      const next = await iterator.next();
      return next.done ? { done: true } : { done: false, value: next.value };
    },
    cancel: async () => {
      if (typeof iterable.destroy === 'function') iterable.destroy();
      else await iterator.return?.(undefined);
    },
    release: () => {},
  };
}

/**
 * Canonical CLI feature-response receive boundary for both Fetch and Node streams.
 * Bytes are charged before UTF-8 decoding, and a declared length is never trusted as the only bound.
 */
export async function decodeBoundedResponseText(
  body: unknown,
  declaredContentLength: unknown,
  maxUtf8Bytes: number,
): Promise<string | null> {
  const reader = responseBodyReader(body);
  if (!reader) return null;
  if (typeof declaredContentLength === 'string' && /^\d+$/u.test(declaredContentLength)) {
    const length = Number(declaredContentLength);
    if (!Number.isSafeInteger(length) || length > maxUtf8Bytes) {
      await reader.cancel().catch(() => undefined);
      reader.release();
      return null;
    }
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = typeof next.value === 'string'
        ? new TextEncoder().encode(next.value)
        : next.value instanceof Uint8Array
          ? next.value
          : null;
      if (!chunk) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      totalBytes += chunk.byteLength;
      if (totalBytes > maxUtf8Bytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(chunk);
    }
  } finally {
    reader.release();
  }

  const encoded = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    encoded.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(encoded);
  } catch {
    return null;
  }
}

export function parseFeatureResponseJson(text: string | null): unknown | null {
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export async function decodeBoundedJsonResponseBody(
  body: unknown,
  declaredContentLength: unknown,
  maxUtf8Bytes: number,
): Promise<unknown | null> {
  return parseFeatureResponseJson(await decodeBoundedResponseText(body, declaredContentLength, maxUtf8Bytes));
}
