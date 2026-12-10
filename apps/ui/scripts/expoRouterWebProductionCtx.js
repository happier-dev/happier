// Production web/Tauri Expo Router context excluding unreachable `/dev/*`
// and `/(app)/dev/*` route trees (see scripts/metroWebRouteExclusion.cjs).
// Mirrors `app.config.js` (`root: "./sources/app"`). The import mode is the one
// babel-preset-expo inlines for this bundle, as in expo-router's own `_ctx`:
// `expo export` bundles async routes (lazy), `expo start --no-dev` does not (sync).
export const ctx = require.context(
  "../sources/app",
  true,
  /^(?:\.\/)(?!(?:(?:\(app\)\/)?dev\/|(?:(?:.*\+api)|(?:\+middleware)|(?:\+(html|native-intent)))\.[tj]sx?$)).*(?:\.android|\.ios|\.native)?\.[tj]sx?$/,
  process.env.EXPO_ROUTER_IMPORT_MODE
);
