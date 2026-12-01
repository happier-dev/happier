import { afterEach, describe, expect, it, vi } from 'vitest';
import { HAPPIER_TYPE_SCALE } from '@happier-dev/plugin-ui/presentation';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { useTranscriptMarkdownTextStyle } from './transcriptMarkdownTypography';

// A browser's primary pointer is a boundary: a desktop reports a fine, hovering pointer; a phone browser neither.
function stubPrimaryPointer(fine: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: fine
      ? query === '(pointer: fine)' || query === '(hover: hover)'
      : query === '(pointer: coarse)' || query === '(hover: none)',
  }));
}

describe('transcript body size by primary pointer', () => {
  afterEach(async () => {
    await standardCleanup();
    vi.unstubAllGlobals();
  });

  it('reads at the interface reading role under a precise pointer (desktop web)', async () => {
    stubPrimaryPointer(true);
    const hook = await renderHook(() => useTranscriptMarkdownTextStyle());

    expect(hook.getCurrent()).toEqual({
      fontSize: HAPPIER_TYPE_SCALE.reading.fontSize,
      lineHeight: HAPPIER_TYPE_SCALE.reading.lineHeight,
    });
  });

  it('keeps the 16/24 touch size under a finger (phone browser)', async () => {
    stubPrimaryPointer(false);
    const hook = await renderHook(() => useTranscriptMarkdownTextStyle());

    expect(hook.getCurrent()).toEqual({ fontSize: 16, lineHeight: 24 });
  });
});
