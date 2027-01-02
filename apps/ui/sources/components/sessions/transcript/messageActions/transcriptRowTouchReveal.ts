import { WEB_MENU_ROW_SELECTOR } from '@/keyboard/webFocusableElements';
import * as React from 'react';
import { Platform, type GestureResponderEvent } from 'react-native';
import { gestureTokens } from '@/components/ui/motion/gestureTokens';

/**
 * Which transcript message has its timestamp and actions opened on a touch host (a phone or a
 * coarse-pointer browser), where there is no hover. One message is open at a time: opening another
 * closes the previous one. On web a tap outside the open message or a touch drag (a scroll) closes it;
 * native closes it when the transcript list starts a drag (`closeTranscriptRowTouchActions`).
 *
 * The document listeners exist only while a message is open, so an idle transcript pays nothing.
 */
type OpenRow = Readonly<{ key: string; host: unknown }>;

let openRow: OpenRow | null = null;
const listeners = new Set<() => void>();
let detachDocumentDismissal: (() => void) | null = null;

function publish(next: OpenRow | null): void {
  if (openRow?.key === next?.key && openRow?.host === next?.host) return;
  openRow = next;
  detachDocumentDismissal?.();
  detachDocumentDismissal = next ? attachDocumentDismissal(next.host) : null;
  for (const listener of [...listeners]) listener();
}

function isDomNode(value: unknown): value is Node {
  return typeof Node !== 'undefined' && value instanceof Node;
}

function attachDocumentDismissal(host: unknown): (() => void) | null {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return null;
  const onPointerDown = (event: Event) => {
    if (
      isDomNode(host) &&
      isDomNode(event.target) &&
      host.contains(event.target)
    )
      return;
    publish(null);
  };
  const onTouchMove = () => publish(null);
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('touchmove', onTouchMove, {
    capture: true,
    passive: true,
  });
  return () => {
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('touchmove', onTouchMove, true);
  };
}

/** Opens `key`'s actions (closing any other message's). `host` is the message's web element, for outside-tap dismissal. */
export function openTranscriptRowTouchActions(
  key: string,
  host?: unknown,
): void {
  publish({ key, host });
}

/** A tap on an open message closes it; on another message it opens that one. */
export function toggleTranscriptRowTouchActions(
  key: string,
  host?: unknown,
): void {
  publish(openRow?.key === key ? null : { key, host });
}

export function closeTranscriptRowTouchActions(): void {
  clearPendingAndroidTap();
  if (openRow !== null) publish(null);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether this message's actions are opened by touch. Only the closing and the opening row re-render. */
export function useTranscriptRowTouchOpened(key: string): boolean {
  return React.useSyncExternalStore(
    subscribe,
    () => openRow?.key === key,
    () => false,
  );
}

type AndroidTouch = Pick<GestureResponderEvent['nativeEvent'], 'pageX' | 'pageY' | 'timestamp'>;
let pendingAndroidTap: Readonly<{ key: string; touch: AndroidTouch; timer: ReturnType<typeof setTimeout> }> | null = null;

function clearPendingAndroidTap(): void {
  if (!pendingAndroidTap) return;
  clearTimeout(pendingAndroidTap.timer);
  pendingAndroidTap = null;
}

function movedBeyondTapSlop(start: AndroidTouch, end: AndroidTouch): boolean {
  return Math.hypot(end.pageX - start.pageX, end.pageY - start.pageY) >= gestureTokens.slopPx;
}

/**
 * Whether a tap on the message body should toggle its actions: not when it lands on a control inside the
 * message (a link, a button, a field) and not when the person just selected text.
 */
export function isTranscriptRowBodyTap(
  target: unknown,
  host: unknown,
): boolean {
  if (
    typeof window !== 'undefined' &&
    (window.getSelection?.()?.toString() ?? '') !== ''
  )
    return false;
  if (typeof Element === 'undefined' || !(target instanceof Element))
    return true;
  const control = target.closest(
    `a,button,input,textarea,select,[role="button"],[role="link"],[role="checkbox"],[role="switch"],${WEB_MENU_ROW_SELECTOR},[contenteditable="true"]`,
  );
  return (
    control === null ||
    (isDomNode(host) && !host.contains(control)) ||
    control === host
  );
}

/**
 * Native: a tap on the message itself toggles its actions; a tap that a control inside the message takes (a link,
 * a chip, a button) only presses that control. React Native asks this host whether it wants the touch only when no
 * view inside it claimed the touch first. The host answers no, so it never holds the responder and child scrolling
 * stays free, and remembers that the touch was its own. Android observes the release so a native child can
 * take the touch stream and cancel JS delivery. On iOS the non-cancelling gesture-handler Tap observes it.
 */
export function useTranscriptRowNativeTap(key: string | null) {
  const bodyTouch = React.useRef(false);
  const androidStart = React.useRef<AndroidTouch | null>(null);
  React.useEffect(() => {
    if (Platform.OS !== 'android' || key === null) return;
    return () => { if (pendingAndroidTap?.key === key) clearPendingAndroidTap(); };
  }, [key]);
  const onTapEnd = React.useCallback((success: boolean) => {
    if (success && key !== null && bodyTouch.current) toggleTranscriptRowTouchActions(key);
    bodyTouch.current = false;
  }, [key]);
  const hostProps = React.useMemo(() => {
    if (key === null) return {};
    return {
      onStartShouldSetResponderCapture: () => {
        bodyTouch.current = false;
        return false;
      },
      onStartShouldSetResponder: () => {
        bodyTouch.current = true;
        return false;
      },
      ...(Platform.OS === 'android' ? {
        onTouchStart: ({ nativeEvent }: GestureResponderEvent) => {
          const previous = pendingAndroidTap;
          if (previous?.key === key && nativeEvent.timestamp - previous.touch.timestamp <= gestureTokens.doubleTapMs
            && !movedBeyondTapSlop(previous.touch, nativeEvent)) {
            // A second nearby down belongs to native text selection. Neither tap reveals actions.
            clearPendingAndroidTap();
            androidStart.current = null;
            return;
          }
          androidStart.current = bodyTouch.current && nativeEvent.touches.length === 1 ? nativeEvent : null;
        },
        onTouchMove: ({ nativeEvent }: GestureResponderEvent) => {
          if (androidStart.current && movedBeyondTapSlop(androidStart.current, nativeEvent)) androidStart.current = null;
        },
        onTouchEnd: ({ nativeEvent }: GestureResponderEvent) => {
          const start = androidStart.current;
          androidStart.current = null;
          bodyTouch.current = false;
          if (!start || nativeEvent.touches.length !== 0 || nativeEvent.timestamp - start.timestamp >= gestureTokens.longPressMs
            || movedBeyondTapSlop(start, nativeEvent)) return;
          clearPendingAndroidTap();
          const timer = setTimeout(() => {
            pendingAndroidTap = null;
            toggleTranscriptRowTouchActions(key);
          }, gestureTokens.doubleTapMs);
          pendingAndroidTap = { key, touch: nativeEvent, timer };
        },
        onTouchCancel: () => {
          androidStart.current = null;
          onTapEnd(false);
        },
      } : {}),
    };
  }, [key, onTapEnd]);
  return { hostProps, onTapEnd };
}
