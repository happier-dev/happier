// Production web/Tauri Expo Router context excluding unreachable `/dev/*`
// and `/(app)/dev/*` route trees (see scripts/metroWebRouteExclusion.cjs).
// Mirrors `app.config.js` (`root: "./sources/app"`, `asyncRoutes: { web: "production" }`).
export const ctx = require.context(
  "../sources/app",
  true,
  /^(?:\.\/)(?!(?:(?:\(app\)\/)?dev\/|(?:(?:.*\+api)|(?:\+middleware)|(?:\+(html|native-intent)))\.[tj]sx?$)).*(?:\.android|\.ios|\.native)?\.[tj]sx?$/,
  "lazy"
);
