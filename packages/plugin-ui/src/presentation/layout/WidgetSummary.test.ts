import { describe, expect, it } from 'vitest';
import { Platform } from 'react-native';

import { resolveHappierTypeScale } from '../text/typeScale.js';
import { resolveHappierWidgetSummaryGeometry } from './WidgetFrame.js';
import { resolveHappierWidgetSummaryHeightPx } from './WidgetSummary.js';

describe('the widget summary height a body fits its rows under', () => {
  it('is the figure line plus the sentence line and both ink gaps around the hairline', () => {
    const figure = resolveHappierTypeScale('display', Platform.OS).lineHeight;
    const withSentence = resolveHappierWidgetSummaryHeightPx({ sentence: true });
    const figureOnly = resolveHappierWidgetSummaryHeightPx({ sentence: false });
    expect(withSentence).toBeGreaterThan(figureOnly);
    expect(resolveHappierWidgetSummaryHeightPx({ sentence: false, hairline: false })).toBe(figure);
    expect(figureOnly).toBe(resolveHappierWidgetSummaryGeometry(
      { content: null, heightPx: figure, lastLine: 'display', firstBodyLine: 'label' }, Platform.OS, 1).height);
  });

  it('grows with the reader’s text size and gives back the first row’s own air', () => {
    expect(resolveHappierWidgetSummaryHeightPx({ sentence: true, textScale: 1.5 }))
      .toBeGreaterThan(resolveHappierWidgetSummaryHeightPx({ sentence: true }));
    expect(resolveHappierWidgetSummaryHeightPx({ sentence: true, firstBodyInsetPx: 8 }))
      .toBe(resolveHappierWidgetSummaryHeightPx({ sentence: true }) - 8);
  });

  it('reserves the scaled text lines and the same fixed gap drawn between them', () => {
    const textScale = 2;
    const figure = resolveHappierTypeScale('display', Platform.OS).lineHeight;
    const sentence = resolveHappierTypeScale('body', Platform.OS).lineHeight;
    const standard = resolveHappierWidgetSummaryHeightPx({ sentence: true, hairline: false });
    const enlarged = resolveHappierWidgetSummaryHeightPx({ sentence: true, hairline: false, textScale });
    expect(enlarged - standard).toBe((textScale - 1) * (figure + sentence));
  });
});
