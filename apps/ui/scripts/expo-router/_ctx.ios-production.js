// Production iOS Expo Router context excluding unreachable `/dev/*`,
// `/(app)/dev/*`, `/desktop/*`, and `/(app)/desktop/*` route trees
// (see scripts/metroWebRouteExclusion.cjs).
//
// Lives under `expo-router/_ctx*` so `@expo/cli`'s `pruneCustomTransformOptions`
// preserves `customTransformOptions.asyncRoutes` and `routerRoot` during Metro
// transforms.
export const ctx = require.context(
  process.env.EXPO_ROUTER_APP_ROOT,
  true,
  /^(?:\.\/)(?!(?:(?:\(app\)\/)?(?:dev|desktop)\/|(?:(?:.*\+api)|(?:\+html)|(?:\+middleware))\.[tj]sx?$)).*(?:\.android|\.web)?\.[tj]sx?$/,
  process.env.EXPO_ROUTER_IMPORT_MODE
);
