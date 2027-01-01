// Canonical build-time decision owner for excluding unreachable `/dev/*` routes
// (and `/desktop/*` routes on mobile platforms) from production Expo Router exports.
//
// Honors `sources/auth/routing/devRoutePolicy.ts`: `/dev/*` is denied in
// production unless `EXPO_PUBLIC_DEBUG === "1"`.
const path = require("node:path");

// Paths MUST match `@expo/cli`'s `pruneCustomTransformOptions` pattern
// (`/\/expo-router\/_ctx/`) so Metro preserves `customTransformOptions.asyncRoutes`
// and `routerRoot` instead of stripping `asyncRoutes` to `"sync"` during exports.
const WEB_PRODUCTION_DEV_EXCLUDED_CTX_PATH = path.join(
  __dirname,
  "expo-router",
  "_ctx.web-production.js",
);
const ANDROID_PRODUCTION_DEV_EXCLUDED_CTX_PATH = path.join(
  __dirname,
  "expo-router",
  "_ctx.android-production.js",
);
const IOS_PRODUCTION_DEV_EXCLUDED_CTX_PATH = path.join(
  __dirname,
  "expo-router",
  "_ctx.ios-production.js",
);

const PRODUCTION_CTX_PATH_BY_PLATFORM = Object.freeze({
  web: WEB_PRODUCTION_DEV_EXCLUDED_CTX_PATH,
  android: ANDROID_PRODUCTION_DEV_EXCLUDED_CTX_PATH,
  ios: IOS_PRODUCTION_DEV_EXCLUDED_CTX_PATH,
});

function shouldExcludeProductionDevRoutes({ platform, dev, env = process.env } = {}) {
  if (!Object.hasOwn(PRODUCTION_CTX_PATH_BY_PLATFORM, platform)) return false;
  if (String(env.EXPO_PUBLIC_DEBUG ?? "").trim() === "1") return false;
  if (typeof dev === "boolean") return !dev;
  const nodeEnv = String(env.NODE_ENV ?? "").trim().toLowerCase();
  return nodeEnv === "production";
}

function shouldExcludeWebProductionDevRoutes(options = {}) {
  return shouldExcludeProductionDevRoutes(options);
}

function resolveWebProductionRouterCtx(moduleName, platform, options = {}) {
  if (moduleName !== "expo-router/_ctx" || !Object.hasOwn(PRODUCTION_CTX_PATH_BY_PLATFORM, platform)) {
    return null;
  }
  const excluded = typeof options.excluded === "boolean"
    ? options.excluded
    : shouldExcludeProductionDevRoutes({ platform, dev: options.dev, env: options.env });
  if (!excluded) return null;
  return { type: "sourceFile", filePath: PRODUCTION_CTX_PATH_BY_PLATFORM[platform] };
}

module.exports = {
  WEB_PRODUCTION_DEV_EXCLUDED_CTX_PATH,
  ANDROID_PRODUCTION_DEV_EXCLUDED_CTX_PATH,
  IOS_PRODUCTION_DEV_EXCLUDED_CTX_PATH,
  shouldExcludeProductionDevRoutes,
  shouldExcludeWebProductionDevRoutes,
  resolveWebProductionRouterCtx,
};
