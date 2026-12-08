import * as React from 'react';
import { Platform, View, type LayoutChangeEvent } from 'react-native';

import { AGENT_INPUT_POPOVER_GAP_PX } from '@/components/sessions/agentInput/selection/useAgentInputPopoverLayout';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import {
  cancelElementRectFlight,
  captureElementFlightRect,
  playElementRectDeparture,
  playElementRectFlight,
} from '@/components/ui/motion/rectFlight';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { useReportSessionCockpitTranscriptBottomClearance } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';

import {
  presentSideQuestionFix,
  type SideQuestionFix,
} from './sideQuestionPresentation';
import { useContainedTextSelection } from './useContainedTextSelection';
import type { SideQuestionCollapseMotion } from './useSessionSideQuestion';

/** The surface frame on the web DOM: the composer popover surface carrying this test id (`AgentInputPopoverSurface`). */
export const SIDE_QUESTION_SURFACE_TEST_ID = 'session-side-question-surface';
const COLLAPSE_ANIMATION_ID = 'side-question-collapse';
const OPEN_ANIMATION_ID = 'side-question-open';
const CONTENT_ANIMATION_ID = 'side-question-content';

/**
 * The single fix beside a failure line (Ask again / Try again / Sign in / Change who answers). It runs the fix the
 * caller resolved from the typed cause; the question is kept, so a re-ask carries the same words.
 */
export function SideQuestionFixAction(
  props: Readonly<{ fix: SideQuestionFix; busy: boolean; onPress: () => void }>,
) {
  return (
    <RoundButton
      testID={`session-side-question-fix-${props.fix}`}
      size="small"
      display="secondary"
      title={presentSideQuestionFix(props.fix)}
      loading={props.busy}
      onPress={() => {
        if (!props.busy) props.onPress();
      }}
    />
  );
}

/**
 * "Add to message", or "Add selection to message" while text inside the answer is selected (the label says what
 * will be added). The selection is read as the press starts, before a pointer press collapses it.
 */
export function SideQuestionAddToMessage(
  props: Readonly<{
    answerRef: React.RefObject<unknown>;
    answer: string;
    onAdd: (answer: string, selectedText?: string) => void;
  }>,
) {
  const selection = useContainedTextSelection(props.answerRef, true);
  const pressedSelection = React.useRef('');
  return (
    <View
      // react-native-web forwards pointer events on a View; the capture phase runs before the press collapses the selection.
      {...{
        onPointerDownCapture: () => {
          pressedSelection.current = selection.read();
        },
      }}
    >
      <TextLinkButton
        testID="session-side-question-add"
        tone="quiet"
        label={
          selection.hasSelection
            ? t('sideQuestion.addSelectionToMessage')
            : t('sideQuestion.addToMessage')
        }
        disabled={!props.answer}
        onPress={() => {
          const selected = pressedSelection.current || selection.read();
          pressedSelection.current = '';
          props.onAdd(props.answer, selected || undefined);
        }}
      />
    </View>
  );
}

/**
 * The open desktop surface covers the transcript's last rows above the composer: it reports that cover (its height
 * and the gap to its row) to the transcript clearance band, so the newest rows scroll clear while the composer keeps
 * its place. The phone sheet overlays and reports nothing. Withdrawn on unmount.
 */
export function useSideQuestionTranscriptClearance(
  enabled: boolean,
): (event: LayoutChangeEvent) => void {
  const report = useReportSessionCockpitTranscriptBottomClearance(enabled);
  return React.useCallback(
    (event: LayoutChangeEvent) => {
      const height = event.nativeEvent.layout.height;
      report(height > 0 ? height + AGENT_INPUT_POPOVER_GAP_PX : 0);
    },
    [report],
  );
}

function surfaceFrameElement(body: unknown): HTMLElement | null {
  if (
    Platform.OS !== 'web' ||
    typeof HTMLElement === 'undefined' ||
    !(body instanceof HTMLElement)
  )
    return null;
  return body.closest<HTMLElement>(
    `[data-testid="${SIDE_QUESTION_SURFACE_TEST_ID}"]`,
  );
}

function domElement(ref: React.RefObject<unknown>): HTMLElement | null {
  const element = ref.current;
  return typeof HTMLElement !== 'undefined' && element instanceof HTMLElement
    ? element
    : null;
}

/**
 * The open surface's motion on the web (lab btw-1129 Motion §1 and §4), compositor-only:
 * - reopen from the chip: the frame flies from the chip's rect (`inPlaceMorph.frameMs`), content after `contentDelayMs`;
 * - a question just asked: the title lifts from the status row into its line (`durationMs.base`), while the shared
 *   popover enter grows the frame (`overlay.popover`);
 * - a pointer collapse: the frame contracts into the chip (`inPlaceMorph.frameMs`), fading over `coveredFadeMs`, then
 *   the collapse commits; a keyboard collapse (Esc) commits at once and the shared popover exit fades it
 *   (`overlay.popover.exitMs`);
 * - reduced motion: nothing travels; the content cross-fades in `inPlaceMorph.reducedCrossFadeMs` and a collapse commits
 *   at once onto the shared exit fade.
 * Native keeps the shared popover and sheet motion.
 */
export function useSideQuestionSurfaceMotion(
  input: Readonly<{
    bodyRef: React.RefObject<unknown>;
    titleRef: React.RefObject<unknown>;
    chipRef: React.RefObject<unknown> | null;
    rowRef: React.RefObject<unknown>;
    openOrigin: 'field' | 'chip';
    enabled: boolean;
    registerCollapseMotion: (motion: SideQuestionCollapseMotion) => () => void;
  }>,
): Readonly<{ onFirstLayout: () => void }> {
  const reducedMotion = useReducedMotionPreference();
  const {
    bodyRef,
    titleRef,
    chipRef,
    rowRef,
    openOrigin,
    enabled,
    registerCollapseMotion,
  } = input;
  const lastInput = React.useRef<'pointer' | 'keyboard'>('pointer');
  // The opening plays once per mount with that mount's facts; later changes belong to the next opening.
  const opening = React.useRef({ reducedMotion, openOrigin });

  // Which hand asked for the collapse: a keyboard collapse never travels.
  React.useEffect(() => {
    if (!enabled || Platform.OS !== 'web' || typeof window === 'undefined')
      return;
    const onKey = () => {
      lastInput.current = 'keyboard';
    };
    const onPointer = () => {
      lastInput.current = 'pointer';
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer, true);
    };
  }, [enabled]);

  // The shared popover keeps its content hidden until it has measured and placed it, so the opening starts once the
  // body has laid out and the placement it triggers has painted (two frames), never from a pre-placement rect.
  const started = React.useRef(false);
  const playOpening = React.useCallback(() => {
    if (!enabled) return;
    const frame = surfaceFrameElement(bodyRef.current);
    const body = domElement(bodyRef);
    if (!frame || !body || typeof body.animate !== 'function') return;
    cancelElementRectFlight(frame, COLLAPSE_ANIMATION_ID);
    const morph = motionTokens.inPlaceMorph;
    if (opening.current.reducedMotion) {
      body.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: morph.reducedCrossFadeMs,
        easing: motionTokens.easingCss.standard,
      }).id = CONTENT_ANIMATION_ID;
      return;
    }
    const chip = chipRef ? domElement(chipRef) : null;
    if (opening.current.openOrigin === 'chip' && chip) {
      playElementRectFlight(frame, captureElementFlightRect(chip), {
        animationId: OPEN_ANIMATION_ID,
        durationMs: morph.frameMs,
      });
      body.animate(
        [
          { opacity: 0 },
          { opacity: 0, offset: morph.contentDelayMs / morph.frameMs },
          { opacity: 1 },
        ],
        { duration: morph.frameMs, easing: motionTokens.easingCss.standard },
      ).id = CONTENT_ANIMATION_ID;
      return;
    }
    const title = domElement(titleRef);
    const row = domElement(rowRef);
    if (title && row) {
      const titleRect = captureElementFlightRect(title);
      const rowRect = captureElementFlightRect(row);
      playElementRectFlight(
        title,
        { ...titleRect, y: rowRect.y },
        {
          animationId: OPEN_ANIMATION_ID,
          durationMs: motionTokens.durationMs.base,
          translateOnly: true,
        },
      );
    }
  }, [bodyRef, chipRef, enabled, rowRef, titleRef]);
  const onFirstLayout = React.useCallback(() => {
    if (started.current || !enabled || Platform.OS !== 'web' || typeof requestAnimationFrame !== 'function') return;
    started.current = true;
    requestAnimationFrame(() => requestAnimationFrame(playOpening));
  }, [enabled, playOpening]);

  React.useEffect(() => {
    if (!enabled) return;
    return registerCollapseMotion({
      collapse: (commit) => {
        const frame = surfaceFrameElement(bodyRef.current);
        const chip = chipRef ? domElement(chipRef) : null;
        if (
          !frame ||
          !chip ||
          reducedMotion ||
          lastInput.current === 'keyboard'
        )
          return commit();
        const morph = motionTokens.inPlaceMorph;
        const departure = playElementRectDeparture(
          frame,
          captureElementFlightRect(chip),
          {
            animationId: COLLAPSE_ANIMATION_ID,
            durationMs: morph.frameMs,
            easingCss: motionTokens.easingCss.standard,
            fadeMs: morph.coveredFadeMs,
          },
        );
        if (!departure) return commit();
        let committed = false;
        const once = () => {
          if (committed) return;
          committed = true;
          commit();
        };
        departure.finished.then(once, once);
      },
    });
  }, [bodyRef, chipRef, enabled, reducedMotion, registerCollapseMotion]);

  return { onFirstLayout };
}
