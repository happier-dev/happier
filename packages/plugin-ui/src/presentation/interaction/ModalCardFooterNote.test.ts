import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ StyleSheet: { create: <T>(styles: T) => styles }, View: 'View' }));

const { resolveHappierModalCardFooterNoteLines } = await import('./ModalCardFooterActions.js');

describe('footer note lines', () => {
  it('stacks a two-line note on a wide footer', () => {
    expect(resolveHappierModalCardFooterNoteLines(['$19 a month', 'Cancel any time'], false))
      .toEqual(['$19 a month', 'Cancel any time']);
  });

  it('joins a two-line note into one line on a phone', () => {
    expect(resolveHappierModalCardFooterNoteLines(['$19 a month', 'Cancel any time'], true))
      .toEqual(['$19 a month · Cancel any time']);
  });

  it('keeps a one-line note as it is and draws nothing for no note', () => {
    expect(resolveHappierModalCardFooterNoteLines('Nothing is created until you deploy.', true))
      .toEqual(['Nothing is created until you deploy.']);
    expect(resolveHappierModalCardFooterNoteLines(null, false)).toEqual([]);
    expect(resolveHappierModalCardFooterNoteLines(['', 'Cancel any time'], false)).toEqual(['Cancel any time']);
  });
});
