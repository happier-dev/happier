import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { useComposerFieldTextStyle, useTranscriptMarkdownTextStyle } from './transcriptMarkdownTypography';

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

  it('reads at 15/22 under a precise pointer (desktop web; owner, 2026-12-01)', async () => {
    stubPrimaryPointer(true);
    const hook = await renderHook(() => useTranscriptMarkdownTextStyle());

    expect(hook.getCurrent()).toEqual({ fontSize: 15, lineHeight: 22 });
  });

  it('keeps the 16/24 touch size under a finger (phone browser)', async () => {
    stubPrimaryPointer(false);
    const hook = await renderHook(() => useTranscriptMarkdownTextStyle());

    expect(hook.getCurrent()).toEqual({ fontSize: 16, lineHeight: 24 });
  });

  it('sizes the composer field like the transcript, on the composer line (owner, 2026-12-01)', async () => {
    stubPrimaryPointer(true);
    const desktop = await renderHook(() => useComposerFieldTextStyle());
    expect(desktop.getCurrent()).toEqual({ fontSize: 15, lineHeight: 22 });
    await standardCleanup();

    stubPrimaryPointer(false);
    const phone = await renderHook(() => useComposerFieldTextStyle());
    expect(phone.getCurrent()).toEqual({ fontSize: 16, lineHeight: 22 });
  });
});
