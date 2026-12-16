import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';

import {
  resolveHappierUiPalette,
  useOptionalHappierUiAccessibility,
  useOptionalHappierUiPalette,
} from '../environment/context.js';
import { HappierScrollArea } from '../presentation/layout/Layout.js';
import { HAPPIER_MOTION_V1 } from '../presentation/interaction/motion.js';
import {
  HAPPIER_FLOW_SHEET_PLACEMENT,
  HAPPIER_PAGE_METRICS,
  resolveHappierFlowSheetGeometry,
} from '../presentation/layout/pageMetrics.js';
import { HAPPIER_SPACE_STEPS } from '../environment/spacing.js';
import type { HappierScrollEvent } from '../presentation/portableTypes.js';
import { HAPPIER_MODAL_HEADER_METRICS } from '../presentation/layout/ModalHeader.js';
import { resolveHappierViewportClass } from '../presentation/layout/viewportClass.js';
import { ModalCardPhoneSheetContext } from './ModalCardFooterActions.js';
import { ModalHeader, ModalHeaderClose } from './ModalHeader.js';
import { scrollEventMetric } from './Overlay.js';
import { usePluginTheme } from './PluginUiProvider.js';
import { Surface } from './Surface.js';
import type { FlowSheetProps } from './FlowSheet.js';

/**
 * A hosted guest's FlowSheet: the same framed sheet the app presents (question head, bounded body, pinned footer,
 * a phone's bottom sheet) in the guest's own document. A native modal dialog owns focus containment, the close
 * request (Escape, and a phone's Back gesture) and the top layer; this draws the frame and the exit motion.
 * Keeps the dialog mounted through its exit, as the app's modal does. On a phone it is the app's phone flow sheet
 * (`ModalCardFrame`): the head stands under the grabber's zone and scrolls with the body while the close stays
 * pinned, and the footer's actions take the phone layout (`ModalCardFooterActions`).
 */
export function HostedFlowSheet(props: FlowSheetProps): ReactElement | null {
  const [mounted, setMounted] = useState(props.open);
  if (props.open && !mounted) setMounted(true);
  const exited = useCallback(() => setMounted(false), []);
  return mounted ? <HostedFlowSheetDialog {...props} onExited={exited} /> : null;
}

function HostedFlowSheetDialog(
  props: FlowSheetProps & Readonly<{ onExited(): void }>,
): ReactElement {
  const { open, onOpenChange, onExited } = props;
  const theme = usePluginTheme();
  const palette =
    useOptionalHappierUiPalette(theme) ?? resolveHappierUiPalette(theme);
  const reducedMotion =
    useOptionalHappierUiAccessibility()?.reducedMotion === true;
  const viewport = useWindowDimensions();
  const sheet = resolveHappierViewportClass(viewport) === 'compact';
  const geometry = resolveHappierFlowSheetGeometry(
    HAPPIER_SPACE_STEPS,
    sheet,
  );
  const dialog = useRef<HTMLDialogElement>(null);
  const card = useRef<View>(null);
  const cardNode = () => card.current as unknown as HTMLElement | null;

  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    const entering = reducedMotion
      ? undefined
      : cardNode()?.animate?.(
          sheetKeyframes(sheet, 'enter'),
          motion(HAPPIER_MOTION_V1.modal.enterMs),
        );
    return () => {
      entering?.cancel();
      node.close();
    };
    // Opens once per mount: the sheet unmounts when its exit ends.
  }, []);

  useEffect(() => {
    if (open) return;
    const node = cardNode();
    if (reducedMotion || typeof node?.animate !== 'function') {
      onExited();
      return;
    }
    const exit = node.animate(sheetKeyframes(sheet, 'exit'), {
      ...motion(HAPPIER_MOTION_V1.modal.exitMs),
      fill: 'forwards',
    });
    let reopened = false;
    void exit.finished.then(
      () => {
        if (!reopened) onExited();
      },
      () => undefined,
    );
    return () => {
      reopened = true;
      exit.cancel();
    };
  }, [open, reducedMotion, sheet, onExited]);

  const close = () => onOpenChange(false);
  // Once rows pass under the pinned close, it stands on a round of the sheet's own paint (as the app's sheet does).
  const [scrolled, setScrolled] = useState(false);
  const onScroll = (event: HappierScrollEvent) => {
    const next = (scrollEventMetric(event.nativeEvent, 'contentOffset', 'y') ?? 0) > 0;
    setScrolled((previous) => (previous === next ? previous : next));
  };
  const head = (
    <ModalHeader
      presentation="question"
      title={props.title}
      subtitle={props.subtitle}
      top={props.headerTop}
      compact={sheet}
      onClose={sheet ? undefined : close}
    />
  );
  const compactHead = HAPPIER_MODAL_HEADER_METRICS.question.compact;
  const width = sheet
    ? '100%'
    : Math.min(
        Math.max(
          HAPPIER_FLOW_SHEET_PLACEMENT.cardMinWidthPx,
          Math.min(
            viewport.width - HAPPIER_FLOW_SHEET_PLACEMENT.viewportMarginPx * 2,
            HAPPIER_PAGE_METRICS.dialogWidthPx.wide,
          ),
        ),
        Math.max(0, viewport.width - 2 * HAPPIER_PAGE_METRICS.sheetInsetPx),
      );
  const maxHeight = sheet
    ? Math.max(0, viewport.height - HAPPIER_FLOW_SHEET_PLACEMENT.phoneTopBoundPx)
    : Math.min(
        HAPPIER_FLOW_SHEET_PLACEMENT.cardMaxHeightPx,
        Math.max(0, viewport.height - 2 * HAPPIER_FLOW_SHEET_PLACEMENT.topGapPx),
      );

  return (
    <dialog
      ref={dialog}
      aria-label={props.title}
      data-testid={props.testID}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        boxSizing: 'border-box',
        width: '100vw',
        height: '100vh',
        maxWidth: 'none',
        maxHeight: 'none',
        margin: 0,
        padding: 0,
        border: 0,
        overflow: 'hidden',
        color: 'inherit',
        background: theme.colors.overlay,
        display: 'flex',
        justifyContent: 'center',
        alignItems: sheet ? 'flex-end' : 'flex-start',
        paddingTop: sheet ? 0 : HAPPIER_FLOW_SHEET_PLACEMENT.topGapPx,
      }}
    >
      <View
        ref={card}
        style={[
          { width, maxHeight, flexShrink: 1, minHeight: 0 },
          palette.menuLift ?? null,
        ]}
      >
        <Surface padding="none" materialRole="floating" floatingRole="panel">
          <ModalCardPhoneSheetContext.Provider value={sheet}>
            {/* Pinned first, so the close leads the tab order as the head's close does on a wide card. */}
            {sheet ? (
              <View
                style={{
                  position: 'absolute',
                  zIndex: 1,
                  top: HAPPIER_FLOW_SHEET_PLACEMENT.phoneGrabberZonePx + compactHead.closeTopPx,
                  right: compactHead.closeRightPx,
                }}
              >
                {scrolled ? (
                  <View
                    pointerEvents="none"
                    style={[StyleSheet.absoluteFill, { borderRadius: 999, backgroundColor: theme.colors.surface }]}
                  />
                ) : null}
                <ModalHeaderClose onClose={close} />
              </View>
            ) : null}
            {sheet ? (
              <View aria-hidden style={{ height: HAPPIER_FLOW_SHEET_PLACEMENT.phoneGrabberZonePx }} />
            ) : (
              head
            )}
            <HappierScrollArea
              style={{ flexShrink: 1, minHeight: 0 }}
              contentContainerStyle={{ paddingBottom: geometry.bodyBottomPx }}
              {...(sheet ? { onScroll, scrollEventThrottle: 16 } : null)}
            >
              {/* The head sets its words on the phone gutter itself; the body's fields stand on the same gutter. */}
              {sheet ? head : null}
              <View style={{ paddingHorizontal: geometry.gutterPx }}>
                {props.children}
              </View>
            </HappierScrollArea>
            {props.footer == null ? null : (
              <View style={geometry.footerPadding}>{props.footer}</View>
            )}
          </ModalCardPhoneSheetContext.Provider>
        </Surface>
      </View>
    </dialog>
  );
}

function motion(duration: number): KeyframeAnimationOptions {
  return { duration, easing: HAPPIER_MOTION_V1.standardEasingCss };
}

/** The app modal's motion (`HAPPIER_MOTION_V1.modal`): a phone sheet rises whole; a card fades in and scales a little. */
function sheetKeyframes(sheet: boolean, phase: 'enter' | 'exit'): Keyframe[] {
  const { fromScale, fromTranslateY } = HAPPIER_MOTION_V1.modal;
  const away = sheet
    ? { opacity: 1, transform: 'translateY(100%)' }
    : { opacity: 0, transform: `translateY(${fromTranslateY}px) scale(${fromScale})` };
  const here = { opacity: 1, transform: 'translateY(0) scale(1)' };
  return phase === 'enter' ? [away, here] : [here, away];
}
