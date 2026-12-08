import { describe, expect, it } from 'vitest';

import { resolveSideChatSheetDetent } from './sideChatSheetDetent';

const sheetHeightPx = 400;

describe('resolveSideChatSheetDetent', () => {
  it('steps between the medium and large detents on a decided vertical drag', () => {
    expect(
      resolveSideChatSheetDetent({
        large: false,
        translationY: -200,
        velocityY: 0,
        sheetHeightPx,
      }),
    ).toBe('large');
    expect(
      resolveSideChatSheetDetent({
        large: true,
        translationY: 200,
        velocityY: 0,
        sheetHeightPx,
      }),
    ).toBe('medium');
  });

  it('minimizes from the medium detent instead of closing the conversation', () => {
    expect(
      resolveSideChatSheetDetent({
        large: false,
        translationY: 200,
        velocityY: 0,
        sheetHeightPx,
      }),
    ).toBe('minimize');
  });

  it('takes a deliberate flick as decided even when the drag is short', () => {
    expect(
      resolveSideChatSheetDetent({
        large: false,
        translationY: -20,
        velocityY: -1,
        sheetHeightPx,
      }),
    ).toBe('large');
    expect(
      resolveSideChatSheetDetent({
        large: true,
        translationY: 20,
        velocityY: 1,
        sheetHeightPx,
      }),
    ).toBe('medium');
  });

  it('settles back on an undecided drag or a drag past the top detent', () => {
    expect(
      resolveSideChatSheetDetent({
        large: false,
        translationY: -20,
        velocityY: 0,
        sheetHeightPx,
      }),
    ).toBeNull();
    expect(
      resolveSideChatSheetDetent({
        large: true,
        translationY: -300,
        velocityY: -1,
        sheetHeightPx,
      }),
    ).toBeNull();
    expect(
      resolveSideChatSheetDetent({
        large: false,
        translationY: 20,
        velocityY: -1,
        sheetHeightPx,
      }),
    ).toBeNull();
  });
});
