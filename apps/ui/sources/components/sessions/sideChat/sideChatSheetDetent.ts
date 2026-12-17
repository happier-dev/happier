import { resolveSheetDragRelease } from '@/modal/components/card/sheetDragDismiss';

/** The phone sheet's detents as screen fractions (Plan F OF-5): medium by default, large on expansion. */
export const SIDE_CHAT_SHEET_MEDIUM = 0.56;
export const SIDE_CHAT_SHEET_LARGE = 0.74;

export type SideChatSheetDetentChange = 'large' | 'medium' | 'minimize';

/**
 * Where a drag on the phone Side Chat sheet's grabber lands. It uses the app sheet's own perception thresholds
 * (`resolveSheetDragRelease`) in both directions: up steps medium → large, down steps large → medium, and down
 * from medium minimizes to the bar. The Session keeps running; closing stays the header's explicit control.
 * `null` settles back where the sheet was.
 */
export function resolveSideChatSheetDetent(
  input: Readonly<{
    large: boolean;
    translationY: number;
    velocityY: number;
    sheetHeightPx: number;
  }>,
): SideChatSheetDetentChange | null {
  const { large, translationY, velocityY, sheetHeightPx } = input;
  if (
    resolveSheetDragRelease({ translationY, velocityY, sheetHeightPx }) ===
    'dismiss'
  )
    return large ? 'medium' : 'minimize';
  const up = resolveSheetDragRelease({
    translationY: -translationY,
    velocityY: -velocityY,
    sheetHeightPx,
  });
  return up === 'dismiss' && !large ? 'large' : null;
}
