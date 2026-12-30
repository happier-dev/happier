import { describe, expect, it, vi } from 'vitest';

// Each of these is somebody's first import: a command that only lists comments loads no other Review module before it.
describe('Review modules as the first import', () => {
  it.each([
    ['comments', () => import('./comments/index.js')],
    ['finding', () => import('./ReviewFinding.js')],
    ['apply', () => import('./reviewApplyV1.js')],
    ['model output', () => import('./reviewModelOutputV1.js')],
    ['publication preview', () => import('./reviewPublicationPreviewV1.js')],
  ])('%s loads alone', async (_name, load) => {
    vi.resetModules();
    await expect(load()).resolves.toBeDefined();
  });
});
