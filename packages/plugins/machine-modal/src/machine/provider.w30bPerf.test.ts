import { describe, expect, it, vi } from 'vitest';
import type { Image } from 'modal';
import type { ModalNativeClient, ModalSandboxHandle } from './nativeClient.js';
import { createModalNativeProvider, MODAL_MAX_TIMEOUT_MS } from './provider.js';

describe('W30-B Modal provider Pass 3 cost contract', () => {
  it('overlaps preparedImageId lookup with app resolution during prepared-preset acquire() while preserving refusal precedence', async () => {
    const app = { appId: 'ap-w30b' };
    const image = { imageId: 'im-prepared-1' } as Image;
    const sandbox: ModalSandboxHandle = {
      sandboxId: 'sb-w30b',
      poll: vi.fn(async () => null),
      terminate: vi.fn(async () => {}),
      exec: vi.fn(),
      filesystem: { writeBytes: vi.fn() },
    };

    let activePreflight = 0;
    let peakPreflight = 0;
    const delayed = async <T>(value: T): Promise<T> => {
      activePreflight += 1;
      peakPreflight = Math.max(peakPreflight, activePreflight);
      await new Promise(resolve => setTimeout(resolve, 25));
      activePreflight -= 1;
      return value;
    };

    const client: ModalNativeClient = {
      version: vi.fn(() => '0.11.0'),
      apps: { fromName: vi.fn(async () => delayed(app)) },
      images: {
        fromRegistry: vi.fn(() => image),
        fromId: vi.fn(async () => delayed(image)),
      },
      sandboxes: {
        create: vi.fn(async () => sandbox),
        fromId: vi.fn(async () => sandbox),
        list: vi.fn(async function* () {}),
      },
    };

    const provider = createModalNativeProvider(client);
    const result = await provider.acquire({
      appReference: 'happier',
      imageReference: 'ubuntu:24.04',
      preparedImageId: 'im-prepared-1',
      resources: { cpu: 0.5, memoryMb: 512 },
      timeoutMs: MODAL_MAX_TIMEOUT_MS - 1000,
    }, undefined, 'managed-w30b');

    expect(result).toEqual({ ok: true, resource: { appId: 'ap-w30b', sandboxId: 'sb-w30b' } });
    // apps.fromName and images.fromId must overlap (peakPreflight === 2) instead of serializing (peakPreflight === 1).
    expect(peakPreflight).toBe(2);

    // Verify refusal precedence: app lookup failure still returns modal_app_unavailable even if images.fromId also rejects.
    vi.mocked(client.apps.fromName).mockRejectedValueOnce(new Error('app missing'));
    vi.mocked(client.images.fromId).mockRejectedValueOnce(new Error('image missing'));
    const failed = await provider.acquire({
      appReference: 'happier',
      imageReference: 'ubuntu:24.04',
      preparedImageId: 'im-prepared-1',
      resources: { cpu: 0.5, memoryMb: 512 },
      timeoutMs: MODAL_MAX_TIMEOUT_MS - 1000,
    });
    expect(failed).toEqual({ ok: false, code: 'modal_app_unavailable' });
  });
});
