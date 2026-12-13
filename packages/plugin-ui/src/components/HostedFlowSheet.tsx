import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import { View, useWindowDimensions } from 'react-native';

import { PLUGIN_UI_PRIVATE_HOSTED_WEB_GUEST_CONTROLLER_KEY } from '../privateCarrierKeys.js';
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
import { resolveHappierViewportClass } from '../presentation/layout/viewportClass.js';
import { ModalHeader } from './ModalHeader.js';
import { usePluginTheme } from './PluginUiProvider.js';
import { Surface } from './Surface.js';
import type { FlowSheetProps } from './FlowSheet.js';

/** The SDK bootstrap installs one controller per hosted guest realm; its presence is the one signal a document is hosted. */
export function isHostedGuestRealm(): boolean {
  return (
    typeof document !== 'undefined' &&
    typeof window !== 'undefined' &&
    Reflect.has(window, PLUGIN_UI_PRIVATE_HOSTED_WEB_GUEST_CONTROLLER_KEY)
  );
}

/**
 * A hosted guest's FlowSheet: the same framed sheet the app presents (question head, bounded body, pinned footer,
 * a phone's bottom sheet) in the guest's own document. A native modal dialog owns focus containment, the close
 * request (Escape, and a phone's Back gesture) and the top layer; this draws the frame and the exit motion.
 * Keeps the dialog mounted through its exit, as the app's modal does.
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
          <ModalHeader
            presentation="question"
            title={props.title}
            subtitle={props.subtitle}
            top={props.headerTop}
            compact={sheet}
            onClose={close}
          />
          <HappierScrollArea
            style={{ flexShrink: 1, minHeight: 0 }}
            contentContainerStyle={{
              paddingHorizontal: geometry.gutterPx,
              paddingBottom: geometry.bodyBottomPx,
            }}
          >
            {props.children}
          </HappierScrollArea>
          {props.footer == null ? null : (
            <View style={geometry.footerPadding}>{props.footer}</View>
          )}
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
