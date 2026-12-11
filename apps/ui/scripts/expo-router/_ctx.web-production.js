// Production web/Tauri Expo Router context excluding unreachable `/dev/*`
// and `/(app)/dev/*` route trees (see scripts/metroWebRouteExclusion.cjs).
//
// Lives under `expo-router/_ctx*` so `@expo/cli`'s `pruneCustomTransformOptions`
// preserves `customTransformOptions.asyncRoutes` and `routerRoot` during Metro
// transforms: `expo export` inlines `"lazy"`, `expo start --no-dev` inlines
// `"sync"`.
export const ctx = require.context(
  process.env.EXPO_ROUTER_APP_ROOT,
  true,
  /^(?:\.\/)(?!(?:(?:\(app\)\/)?dev\/|(?:(?:.*\+api)|(?:\+middleware)|(?:\+(html|native-intent)))\.[tj]sx?$)).*(?:\.android|\.ios|\.native)?\.[tj]sx?$/,
  process.env.EXPO_ROUTER_IMPORT_MODE
);
