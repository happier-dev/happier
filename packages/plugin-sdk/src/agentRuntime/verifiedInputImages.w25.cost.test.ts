import { describe, expect, it, vi } from 'vitest';

import type { StructuredImageInputV1 } from '../services/sessions.js';
import type { AgentSessionInputFilesService } from './context.js';
import {
  AgentInputImageUnavailableError,
  resolveVerifiedAgentInputImages,
} from './verifiedInputImages.js';

function createImageReferences(count: number): readonly StructuredImageInputV1[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `image-${index}`,
    kind: 'localImage' as const,
    path: `.happier/uploads/messages/m1/image-${index}.png`,
    mimeType: 'image/png',
    sha256: String(index).repeat(64).slice(0, 64),
    sizeBytes: 100 + index,
  }));
}

function waitForAbortOrTimeout(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<'aborted' | 'timeout'> {
  if (signal?.aborted) return Promise.resolve('aborted');
  return new Promise<'aborted' | 'timeout'>((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve('timeout');
    }, timeoutMs);
    const onAbort = () => {
      clearTimeout(timer);
      resolve('aborted');
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

describe('resolveVerifiedAgentInputImages bounded-concurrency cost contract (W25-3)', () => {
  it('verifies multiple images concurrently with bounded concurrency (<= 4) and preserves input order despite reversed completion latencies', async () => {
    const totalImages = 8;
    const expectedConcurrency = 4;
    const images = createImageReferences(totalImages);

    let inFlight = 0;
    let peakInFlight = 0;
    let callCount = 0;
    const completedIds: string[] = [];

    let barrierOpened = false;
    let releaseScheduled = false;
    const waiters: Array<() => void> = [];
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

    const releaseAll = () => {
      if (barrierOpened) return;
      barrierOpened = true;
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      for (const wake of waiters.splice(0)) {
        wake();
      }
    };

    const inputFiles: AgentSessionInputFilesService = {
      async readVerifiedImage(image) {
        const index = Number(image.id.slice('image-'.length));
        callCount += 1;
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        try {
          if (!barrierOpened) {
            await new Promise<void>((resolve) => {
              waiters.push(resolve);
              if (waiters.length >= expectedConcurrency && !releaseScheduled) {
                releaseScheduled = true;
                if (fallbackTimer !== null) {
                  clearTimeout(fallbackTimer);
                  fallbackTimer = null;
                }
                // Hold briefly once the concurrency window fills so unbounded Promise.all would exceed 4.
                setTimeout(releaseAll, 15);
              } else if (!releaseScheduled && fallbackTimer === null) {
                // Serial execution only ever has 1 waiter; open promptly so HEAD fails on peakInFlight instead of timing out.
                fallbackTimer = setTimeout(releaseAll, 40);
              }
            });
          }

          // Reverse completion latency within each wave so later images finish before earlier ones.
          const reverseDelayMs = (totalImages - 1 - index) * 3;
          if (reverseDelayMs > 0) {
            await new Promise<void>((resolve) => setTimeout(resolve, reverseDelayMs));
          }

          completedIds.push(image.id);
          return {
            url: `data:image/png;base64,payload-${index}`,
            mimeType: 'image/png',
            filename: `image-${index}.png`,
          };
        } finally {
          inFlight -= 1;
        }
      },
    };

    const resolved = await resolveVerifiedAgentInputImages(images, inputFiles);

    expect(callCount).toBe(totalImages);
    expect(peakInFlight).toBeGreaterThanOrEqual(4);
    expect(peakInFlight).toBeLessThanOrEqual(expectedConcurrency);
    expect(completedIds).not.toEqual(images.map((image) => image.id));
    expect(resolved).toEqual(
      images.map((_, index) => ({
        url: `data:image/png;base64,payload-${index}`,
        mimeType: 'image/png',
        filename: `image-${index}.png`,
        base64: `payload-${index}`,
      })),
    );
  });

  it('preserves fail-closed refusals and aborts in-flight siblings on the first unavailable image without dispatching queued work', async () => {
    const images = createImageReferences(8);
    const started: string[] = [];
    let abortedSiblings = 0;

    const inputFiles: AgentSessionInputFilesService = {
      async readVerifiedImage(image, readOptions) {
        started.push(image.id);
        if (image.id === 'image-1') {
          await new Promise<void>((resolve) => setTimeout(resolve, 10));
          return null;
        }
        const outcome = await waitForAbortOrTimeout(readOptions?.signal, 150);
        if (outcome === 'aborted') {
          abortedSiblings += 1;
          throw new Error(`sibling-aborted:${image.id}`);
        }
        return {
          url: `data:image/png;base64,ok-${image.id}`,
          mimeType: 'image/png',
        };
      },
    };

    const rejection = await resolveVerifiedAgentInputImages(images, inputFiles).catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(AgentInputImageUnavailableError);
    expect(rejection).toMatchObject({
      code: 'browser_media_unavailable',
      retryable: false,
    });
    expect(started).toEqual(['image-0', 'image-1', 'image-2', 'image-3']);
    expect(abortedSiblings).toBe(3);
  });

  it('fails closed for missing inputFiles, unsupported model, malformed data URLs, and propagates rejected reads verbatim', async () => {
    const images = createImageReferences(6);
    const unavailable = { code: 'browser_media_unavailable', retryable: false };

    await expect(resolveVerifiedAgentInputImages(images, undefined)).rejects.toMatchObject(unavailable);
    await expect(
      resolveVerifiedAgentInputImages(images, {} as AgentSessionInputFilesService),
    ).rejects.toMatchObject(unavailable);
    await expect(
      resolveVerifiedAgentInputImages(images, {
        readVerifiedImage: async () => ({
          url: 'https://example.invalid/not-a-data-url.png',
          mimeType: 'image/png',
        }),
      }),
    ).rejects.toMatchObject(unavailable);

    const readSpy = vi.fn(async () => ({
      url: 'data:image/png;base64,unused',
      mimeType: 'image/png',
    }));
    await expect(
      resolveVerifiedAgentInputImages(images, { readVerifiedImage: readSpy }, { acceptsImageInput: false }),
    ).rejects.toMatchObject({
      ...unavailable,
      message: 'The selected model does not accept image attachments.',
    });
    expect(readSpy).not.toHaveBeenCalled();

    const readFailure = new Error('host-read-io-failure');
    const started: string[] = [];
    let abortedSiblings = 0;
    const rejection = await resolveVerifiedAgentInputImages(images, {
      async readVerifiedImage(image, readOptions) {
        started.push(image.id);
        if (image.id === 'image-2') {
          await new Promise<void>((resolve) => setTimeout(resolve, 10));
          throw readFailure;
        }
        const outcome = await waitForAbortOrTimeout(readOptions?.signal, 150);
        if (outcome === 'aborted') {
          abortedSiblings += 1;
          throw new Error('sibling-cancelled');
        }
        return { url: 'data:image/png;base64,ok', mimeType: 'image/png' };
      },
    }).catch((error: unknown) => error);

    expect(rejection).toBe(readFailure);
    expect(started).toEqual(['image-0', 'image-1', 'image-2', 'image-3']);
    expect(abortedSiblings).toBe(3);
  });

  it('forwards single-image options verbatim and propagates caller AbortSignal cancellation without starting remaining images', async () => {
    const singleImage = createImageReferences(1);
    const singleRead = vi.fn(async () => ({
      url: 'data:image/png;base64,c2luZ2xl',
      mimeType: 'image/png',
    }));
    await expect(resolveVerifiedAgentInputImages(singleImage, { readVerifiedImage: singleRead })).resolves.toEqual([
      {
        url: 'data:image/png;base64,c2luZ2xl',
        mimeType: 'image/png',
        base64: 'c2luZ2xl',
      },
    ]);
    expect(singleRead).toHaveBeenCalledWith(singleImage[0], undefined);

    const preAborted = new AbortController();
    const preAbortReason = new Error('pre-aborted');
    preAborted.abort(preAbortReason);
    const neverCalled = vi.fn(async () => ({
      url: 'data:image/png;base64,unused',
      mimeType: 'image/png',
    }));
    await expect(
      resolveVerifiedAgentInputImages(
        createImageReferences(6),
        { readVerifiedImage: neverCalled },
        { signal: preAborted.signal },
      ),
    ).rejects.toBe(preAbortReason);
    expect(neverCalled).not.toHaveBeenCalled();

    const callerAbort = new AbortController();
    const midFlightReason = new Error('caller-cancelled');
    const started: string[] = [];
    const receivedSignals: Array<AbortSignal | undefined> = [];
    const images = createImageReferences(8);

    const rejection = await resolveVerifiedAgentInputImages(
      images,
      {
        async readVerifiedImage(image, readOptions) {
          started.push(image.id);
          receivedSignals.push(readOptions?.signal);
          if (image.id === 'image-0') {
            setTimeout(() => callerAbort.abort(midFlightReason), 10);
          }
          const outcome = await waitForAbortOrTimeout(readOptions?.signal, 150);
          if (outcome === 'aborted') {
            throw readOptions?.signal?.reason ?? midFlightReason;
          }
          return { url: 'data:image/png;base64,ok', mimeType: 'image/png' };
        },
      },
      { signal: callerAbort.signal },
    ).catch((error: unknown) => error);

    expect(rejection).toBe(midFlightReason);
    expect(started).toEqual(['image-0', 'image-1', 'image-2', 'image-3']);
    expect(receivedSignals).toHaveLength(4);
    for (const signal of receivedSignals) {
      expect(signal?.aborted).toBe(true);
    }
  });
});
