// Canonical build-time decision owner for excluding unreachable `/dev/*` routes
// from production web/Tauri Expo Router exports.
//
// Honors `sources/auth/routing/devRoutePolicy.ts`: `/dev/*` is denied in
// production unless `EXPO_PUBLIC_DEBUG === "1"`.
const path = require("node:path");

// Path MUST match `@expo/cli`'s `pruneCustomTransformOptions` pattern
// (`/\/expo-router\/_ctx/`) so Metro preserves `customTransformOptions.asyncRoutes`
// and `routerRoot` instead of stripping `asyncRoutes` to `"sync"` during
// `expo export --platform web`.
const WEB_PRODUCTION_DEV_EXCLUDED_CTX_PATH = path.join(
  __dirname,
  "expo-router",
  "_ctx.web-production.js",
);

function shouldExcludeWebProductionDevRoutes({ platform, env = process.env } = {}) {
  if (platform !== "web") return false;
  const nodeEnv = String(env.NODE_ENV ?? "").trim().toLowerCase();
  if (nodeEnv !== "production") return false;
  if (String(env.EXPO_PUBLIC_DEBUG ?? "").trim() === "1") return false;
  return true;
}

function resolveWebProductionRouterCtx(moduleName, platform, options = {}) {
  if (moduleName !== "expo-router/_ctx" || platform !== "web") return null;
  const excluded = typeof options.excluded === "boolean"
    ? options.excluded
    : shouldExcludeWebProductionDevRoutes({ platform, env: options.env });
  if (!excluded) return null;
  return { type: "sourceFile", filePath: WEB_PRODUCTION_DEV_EXCLUDED_CTX_PATH };
}

module.exports = {
  WEB_PRODUCTION_DEV_EXCLUDED_CTX_PATH,
  shouldExcludeWebProductionDevRoutes,
  resolveWebProductionRouterCtx,
};
