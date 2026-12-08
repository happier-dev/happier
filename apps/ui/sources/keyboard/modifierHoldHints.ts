import { resolveModModifier } from './bindings';
import type { KeyboardPlatform } from './types';

/**
 * How long the primary modifier must be held alone before every visible control shows its key.
 * A chord's second key follows its modifier well inside this: keystroke intervals average about a
 * quarter of a second even for ordinary typists (Dhakal et al., CHI 2018, 136M keystrokes), and a
 * chord is pressed as one gesture. Half a second still reads as "a short moment" when the person
 * holds the key on purpose to look.
 */
export const MODIFIER_HOLD_HINT_DELAY_MS = 500;

type HoldTarget = Pick<
  Window,
  'addEventListener' | 'removeEventListener' | 'setTimeout' | 'clearTimeout'
>;
type HoldDocument = Pick<Document, 'addEventListener' | 'removeEventListener'>;
type HoldKeyEvent = Pick<
  KeyboardEvent,
  'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'
>;

/**
 * Holding Cmd (macOS) or Ctrl (elsewhere) alone shows the key hints; releasing it, any other key,
 * leaving the window or hiding the page puts them away. Any other key also cancels a pending hold, so
 * a chord (Cmd+K) never flashes them. Returns the detach function.
 */
export function attachModifierHoldHints(
  params: Readonly<{
    platform: KeyboardPlatform;
    target: HoldTarget;
    document: HoldDocument | null;
    setShown: (shown: boolean) => void;
  }>,
): () => void {
  const { target, setShown } = params;
  const modifierKey =
    resolveModModifier(params.platform) === 'meta' ? 'Meta' : 'Control';
  let timer: number | null = null;
  let holding = false;
  const reset = () => {
    if (timer !== null) target.clearTimeout(timer);
    timer = null;
    holding = false;
    setShown(false);
  };
  const isModifierAlone = (event: HoldKeyEvent) =>
    event.key === modifierKey &&
    !event.altKey &&
    !event.shiftKey &&
    (modifierKey === 'Meta' ? !event.ctrlKey : !event.metaKey);
  const onKeyDown = (event: KeyboardEvent) => {
    if (!isModifierAlone(event)) {
      reset();
      return;
    }
    // The modifier's own auto-repeat keeps the hold, never restarts it.
    if (holding) return;
    holding = true;
    timer = target.setTimeout(() => {
      timer = null;
      setShown(true);
    }, MODIFIER_HOLD_HINT_DELAY_MS);
  };
  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key === modifierKey) reset();
  };
  // Capture: a control that stops its own keydown (the composer, an editor) still ends the hold.
  target.addEventListener('keydown', onKeyDown, true);
  target.addEventListener('keyup', onKeyUp, true);
  target.addEventListener('blur', reset);
  params.document?.addEventListener('visibilitychange', reset);
  return () => {
    target.removeEventListener('keydown', onKeyDown, true);
    target.removeEventListener('keyup', onKeyUp, true);
    target.removeEventListener('blur', reset);
    params.document?.removeEventListener('visibilitychange', reset);
    if (timer !== null) target.clearTimeout(timer);
  };
}
