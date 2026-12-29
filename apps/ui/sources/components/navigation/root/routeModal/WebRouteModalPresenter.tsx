import * as React from 'react';
import type { CSSProperties } from 'react';
import { Drawer } from 'vaul';

import { readDocumentFocusReturnRef, readDocumentFocusReturnTarget, restoreFocusToBestTarget } from '@/keyboard/focusReturn';

import { AppShellContentPaneContext } from '@/components/navigation/shell/appShellContentPane';

import { isTransparentRoutePresentation } from './routeModalPresentation';

type CssLength = number | string;

/** The stack options a web route modal reads; the route declares them once in the root stack options. */
export type WebRouteModalOptions = Readonly<{
  presentation?: string;
  title?: string;
  headerTitle?: unknown;
  gestureEnabled?: boolean;
  sheetAllowedDetents?: unknown;
  sheetCornerRadius?: CssLength;
  sheetLargestUndimmedDetentIndex?: unknown;
  webModalStyle?: Readonly<{
    width?: CssLength;
    minWidth?: CssLength;
    height?: CssLength;
    minHeight?: CssLength;
    border?: string;
    shadow?: string;
    overlayBackground?: string;
  }>;
}>;

export type WebRouteModalPresenterProps = Readonly<{
  /** The route this presentation belongs to: a new route gets a new presentation and screen. */
  routeKey: string;
  options: WebRouteModalOptions;
  /** `false` while the route prevents its removal; otherwise the route's `gestureEnabled` decides. */
  dismissible?: boolean;
  /** The card's ground: solid, because a page lies behind it. The navigation theme's background clears for the atmosphere. */
  background: string;
  renderScreen: () => React.ReactNode;
  /** Called once the presentation has closed (scrim, Escape, drag); the caller pops the route. */
  onDismiss: () => void;
}>;

/** Wider than this, a route modal is a centred card; narrower, a bottom sheet. */
const WEB_ROUTE_MODAL_CARD_MIN_WIDTH = 768;
const DEFAULT_CORNER_RADIUS = 24;

function readIsCardViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function')
    return false;
  return window.matchMedia(`(min-width: ${WEB_ROUTE_MODAL_CARD_MIN_WIDTH}px)`)
    .matches;
}

/**
 * Card or sheet, from the viewport. The first render already reads it: starting as a sheet and
 * switching after mount would re-present a desktop card and mount its screen twice.
 */
function useIsCardViewport(): boolean {
  const [isCard, setIsCard] = React.useState(readIsCardViewport);
  React.useEffect(() => {
    if (
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    )
      return;
    const query = window.matchMedia(
      `(min-width: ${WEB_ROUTE_MODAL_CARD_MIN_WIDTH}px)`,
    );
    const onChange = (event: MediaQueryListEvent) => setIsCard(event.matches);
    setIsCard(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return isCard;
}

const cssLength = (value: CssLength): string =>
  typeof value === 'number' ? `${value}px` : value;

type CssVariables = CSSProperties & Record<`--${string}`, string>;

/** The card's size and corners: the route's `webModalStyle` and sheet options, as CSS variables and fallbacks. */
export function resolveWebRouteModalFrameStyle(
  options: WebRouteModalOptions,
  isSheet: boolean,
  background: string,
): CssVariables {
  const style: CssVariables = { backgroundColor: background };
  const web = options.webModalStyle;
  if (!isSheet) {
    if (web?.width) {
      const width = cssLength(web.width);
      style['--expo-router-modal-width'] = width;
      style['--expo-router-modal-max-width'] = width;
      style.width = width;
    }
    if (web?.minWidth) {
      const minWidth = cssLength(web.minWidth);
      style['--expo-router-modal-min-width'] = minWidth;
      style.minWidth = minWidth;
    }
    if (web?.height) {
      const height = cssLength(web.height);
      style['--expo-router-modal-height'] = height;
      style.maxHeight = height;
      style.height = height;
      style.minHeight = height;
    }
    if (web?.minHeight) {
      const minHeight = cssLength(web.minHeight);
      style['--expo-router-modal-min-height'] = minHeight;
      style.minHeight = minHeight;
    }
  }
  if (options.sheetAllowedDetents === 'fitToContents') {
    style.height = 'auto';
    style.minHeight = 'auto';
    // `dvh`: the sheet never grows past the visible viewport.
    style.maxHeight = '100dvh';
  }
  const radius = cssLength(options.sheetCornerRadius ?? DEFAULT_CORNER_RADIUS);
  if (web?.border) style['--expo-router-modal-border'] = web.border;
  if (web?.shadow) style['--expo-router-modal-shadow'] = web.shadow;
  if (isSheet) {
    style.borderTopLeftRadius = radius;
    style.borderTopRightRadius = radius;
  }
  style['--expo-router-modal-border-radius'] = radius;
  return style;
}

// The critical layout is inline, above Vaul's own drawer rules; the `happier-route-modal-*` rules in
// `theme.css` hold the rest, and its `[data-presentation]` rules own the size cap, shadow and motion.
const overlayStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  backgroundColor:
    'var(--expo-router-modal-overlay-background, rgba(0, 0, 0, 0.25))',
};
const drawerContentStyle: CSSProperties = {
  position: 'fixed',
  display: 'flex',
  flexDirection: 'column',
  bottom: 0,
  left: 0,
  right: 0,
  height: '100%',
  maxHeight: '100%',
  outline: 'none',
  pointerEvents: 'none',
};
const cardBaseStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  pointerEvents: 'auto',
  boxSizing: 'border-box',
  overflow: 'auto',
  willChange: 'transform',
};
const sheetStyle: CSSProperties = {
  position: 'relative',
  width: '100%',
  maxWidth: 'none',
  transform: 'none',
};
const centredCardStyle: CSSProperties = {
  position: 'fixed',
  left: '50%',
  top: '50%',
  transform: 'translate(-50%, -50%)',
  width: 'var(--expo-router-modal-width, 83vw)',
  minWidth: 'var(--expo-router-modal-min-width, auto)',
  maxWidth: 'var(--expo-router-modal-max-width, min(936px, 83vw))',
  height: 'var(--expo-router-modal-height, 79dvh)',
  maxHeight:
    'min(var(--expo-router-modal-height, min(586px, 79dvh)), calc(100dvh - 2rem))',
  minHeight:
    'min(var(--expo-router-modal-min-height, var(--expo-router-modal-height, min(586px, 79dvh))), calc(100dvh - 2rem))',
  borderRadius: 'var(--expo-router-modal-border-radius, 24px)',
  filter:
    'var(--expo-router-modal-shadow, drop-shadow(0px 25px 50px rgba(0, 0, 0, 0.3)))',
};
const bodyStyle: CSSProperties = {
  display: 'flex',
  flex: 1,
  overflow: 'auto',
  boxSizing: 'border-box',
};

function resolveAccessibilityTitle(options: WebRouteModalOptions): string {
  // Match the header's named option; custom header renderers supply their text in `title`.
  if (typeof options.headerTitle === 'string' && options.headerTitle.trim()) {
    return options.headerTitle;
  }
  return typeof options.title === 'string' ? options.title : '';
}

function readSheetSnapPoints(
  options: WebRouteModalOptions,
): readonly number[] | undefined {
  const allowed = options.sheetAllowedDetents;
  if (
    !Array.isArray(allowed) ||
    !allowed.every((value): value is number => typeof value === 'number')
  )
    return undefined;
  return allowed.length === 1 && allowed[0] === 1 ? undefined : allowed;
}

function readFadeFromIndex(
  options: WebRouteModalOptions,
  snapPointCount: number,
): number {
  const undimmed = options.sheetLargestUndimmedDetentIndex;
  if (undimmed === 'last') return snapPointCount;
  return typeof undimmed === 'number' ? undimmed + 1 : 0;
}

type WebRouteModalLayerProps = WebRouteModalPresenterProps & Readonly<{
  onCloseAutoFocus: (event: Event) => void;
}>;

/**
 * A card or bottom sheet around a modal route: centred over a scrim when the window is wide, a sheet
 * that drags down to close when narrow. Changing between the two keeps the same screen and its state.
 */
function WebRouteModalCard(props: WebRouteModalLayerProps) {
  const { options } = props;
  const [open, setOpen] = React.useState(true);
  const isSheet = !useIsCardViewport();
  const customSnapPoints = readSheetSnapPoints(options);
  const firstSnapPoint = customSnapPoints?.[0] ?? 1;
  const [snap, setSnap] = React.useState<number | string | null>(
    firstSnapPoint,
  );
  React.useEffect(() => {
    setSnap(isSheet ? firstSnapPoint : 1);
  }, [isSheet, firstSnapPoint]);
  const fitToContents = options.sheetAllowedDetents === 'fitToContents';
  const frameStyle = resolveWebRouteModalFrameStyle(
    options,
    isSheet,
    props.background,
  );
  const overlayBackground = options.webModalStyle?.overlayBackground;
  // Keep Vaul's fade/snap-points union intact; absent route detents stay absent.
  const sheetProps: React.ComponentProps<typeof Drawer.Root> =
    isSheet && customSnapPoints ? {
      activeSnapPoint: snap,
      setActiveSnapPoint: setSnap,
      snapPoints: [...customSnapPoints],
      fadeFromIndex: readFadeFromIndex(options, customSnapPoints.length),
    } : isSheet ? { activeSnapPoint: snap, setActiveSnapPoint: setSnap } : {};
  // An explicit container renders the screen in the first commit (Radix otherwise mounts the portal one
  // commit late, and a cold-loaded nested route would register after linking had already resolved it).
  const container = typeof document === 'undefined' ? undefined : document.body;
  return (
    <Drawer.Root
      key={props.routeKey}
      open={open}
      onOpenChange={setOpen}
      dismissible={props.dismissible ?? options.gestureEnabled ?? true}
      onAnimationEnd={(isOpen) => {
        if (!isOpen) props.onDismiss();
      }}
      shouldScaleBackground
      autoFocus
      {...sheetProps}
    >
      <Drawer.Portal container={container}>
        <Drawer.Overlay
          className="happier-route-modal-overlay"
          style={
            overlayBackground
              ? {
                  ...overlayStyle,
                  ['--expo-router-modal-overlay-background' as string]:
                    overlayBackground,
                }
              : overlayStyle
          }
        />
        <Drawer.Content
          aria-describedby={undefined}
          className="happier-route-modal-content"
          onCloseAutoFocus={props.onCloseAutoFocus}
          style={
            isSheet && fitToContents
              ? { ...drawerContentStyle, height: 'auto' }
              : drawerContentStyle
          }
        >
          <div
            className="happier-route-modal-card"
            data-presentation={isSheet ? 'formSheet' : 'modal'}
            style={{
              ...cardBaseStyle,
              ...(isSheet ? sheetStyle : centredCardStyle),
              ...frameStyle,
            }}
          >
            <Drawer.Title className="happier-route-modal-hidden">
              {resolveAccessibilityTitle(options)}
            </Drawer.Title>
            <div className="happier-route-modal-body" style={bodyStyle}>
              {/* The card is its own sheet: what its screen paints must not measure the shell's page behind it. */}
              <AppShellContentPaneContext.Provider value={null}>{props.renderScreen()}</AppShellContentPaneContext.Provider>
            </div>
          </div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

/** A transparent route: a bare full-window layer that the screen paints itself. */
function WebRouteModalTransparentLayer(props: WebRouteModalLayerProps) {
  return (
    <Drawer.Root
      key={`${props.routeKey}-transparent`}
      defaultOpen
      autoFocus
      dismissible={props.dismissible ?? props.options.gestureEnabled ?? false}
      onAnimationEnd={(isOpen) => {
        if (!isOpen) props.onDismiss();
      }}
    >
      <Drawer.Portal>
        <Drawer.Content
          aria-describedby={undefined}
          className="happier-route-modal-transparent"
          onCloseAutoFocus={props.onCloseAutoFocus}
        >
          <Drawer.Title className="happier-route-modal-hidden">
            {resolveAccessibilityTitle(props.options)}
          </Drawer.Title>
          <div className="happier-route-modal-body">{props.renderScreen()}</div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

/**
 * The one web presenter for stack routes declared with a modal presentation. The root navigator
 * (`WebRouteModalStack`) renders one per presented route; native platforms present these routes
 * natively and never reach it.
 */
export function WebRouteModalPresenter(
  props: WebRouteModalPresenterProps,
): React.ReactElement {
  // The navigation control lives outside the drawer, so capture it before the drawer takes focus.
  const [opener] = React.useState(() =>
    typeof document === 'undefined' ? null : readDocumentFocusReturnRef(document),
  );
  const onCloseAutoFocus = (event: Event) => {
    if (!readDocumentFocusReturnTarget(document) && restoreFocusToBestTarget(opener)) {
      event.preventDefault();
    }
  };
  return isTransparentRoutePresentation(props.options) ? (
    <WebRouteModalTransparentLayer {...props} onCloseAutoFocus={onCloseAutoFocus} />
  ) : (
    <WebRouteModalCard {...props} onCloseAutoFocus={onCloseAutoFocus} />
  );
}
