/**
 * Which stack presentations sit over the app rather than in it. One list for every platform: the stack
 * header keeps its bar for these, and on the web the root navigator lifts these routes out of the page
 * stack into the route-modal presenter (`WebRouteModalStack`).
 */
const MODAL_ROUTE_PRESENTATIONS: ReadonlySet<string> = new Set([
  'modal',
  'transparentModal',
  'fullScreenModal',
  'formSheet',
  'pageSheet',
  'containedModal',
  'containedTransparentModal',
]);

const TRANSPARENT_ROUTE_PRESENTATIONS: ReadonlySet<string> = new Set([
  'transparentModal',
  'containedTransparentModal',
]);

type PresentationOptions = Readonly<{ presentation?: string }> | undefined;

export function isModalRoutePresentation(
  options: PresentationOptions,
): boolean {
  return (
    options?.presentation !== undefined &&
    MODAL_ROUTE_PRESENTATIONS.has(options.presentation)
  );
}

/** A transparent route paints its own ground: the presenter adds no card, scrim or sizing. */
export function isTransparentRoutePresentation(
  options: PresentationOptions,
): boolean {
  return (
    options?.presentation !== undefined &&
    TRANSPARENT_ROUTE_PRESENTATIONS.has(options.presentation)
  );
}

type StackRoute = Readonly<{ key: string }>;

/**
 * Splits a stack's routes on the web: the page stack keeps every route that is not modal (its focus
 * staying on the same page, or the last page when a modal is focused), and every route above the last
 * page is presented over it.
 */
const EMPTY_MODAL_ROUTES: readonly never[] = Object.freeze([]);

export function splitWebRouteModalState<TRoute extends StackRoute>(
  state: Readonly<{ routes: readonly TRoute[]; index: number }>,
  optionsOf: (route: TRoute) => PresentationOptions,
): Readonly<{
  pageRoutes: TRoute[];
  pageIndex: number;
  modalRoutes: TRoute[];
}> {
  let hasModal = false;
  for (let index = 0; index < state.routes.length; index += 1) {
    if (isModalRoutePresentation(optionsOf(state.routes[index]))) {
      hasModal = true;
      break;
    }
  }
  if (!hasModal) {
    return {
      pageRoutes: state.routes as TRoute[],
      pageIndex: Math.min(Math.max(state.index, 0), Math.max(state.routes.length - 1, 0)),
      modalRoutes: EMPTY_MODAL_ROUTES as TRoute[],
    };
  }
  const pageRoutes = state.routes.filter(
    (route) => !isModalRoutePresentation(optionsOf(route)),
  );
  const focusedKey = state.routes[state.index]?.key;
  const focusedPage = pageRoutes.findIndex((route) => route.key === focusedKey);
  const pageIndex =
    focusedPage >= 0 ? focusedPage : Math.max(pageRoutes.length - 1, 0);
  let lastPage = -1;
  for (let index = state.routes.length - 1; index >= 0; index -= 1) {
    if (!isModalRoutePresentation(optionsOf(state.routes[index]))) {
      lastPage = index;
      break;
    }
  }
  return {
    pageRoutes,
    pageIndex,
    modalRoutes: state.routes.slice(lastPage + 1),
  };
}
