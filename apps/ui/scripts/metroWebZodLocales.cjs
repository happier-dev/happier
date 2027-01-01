// Canonical Metro resolver owner for excluding the 63 unused `zod/v4/locales/*`
// modules from web, iOS, and Android bundles while retaining `zod/v4/locales/en.js`
// and `z.locales.en`.
//
// Zod v4 core/mini/classic entrypoints re-export `export * as locales from
// "../locales/index.js"`, which statically imports all 64 locale files into
// the initial entry script even though Happier configures only `en`
// (`sources/boot/configureZodLocale.ts`).
const path = require("node:path");

const ZOD_V4_LOCALES_WEB_SHIM_PATH = path.resolve(
  __dirname,
  "../sources/platform/shims/zodV4LocalesWebShim.ts",
);

const ZOD_V4_ORIGIN_PATTERN = /[\\/]node_modules[\\/]zod[\\/]v4[\\/]/u;
const ZOD_V4_RELATIVE_LOCALES_BARREL = /^(?:\.\.?\/)locales\/index(?:\.(?:js|cjs))?$/u;
const ZOD_BARE_LOCALES_BARREL = new Set([
  "zod/v4/locales",
  "zod/v4/locales/index",
  "zod/v4/locales/index.js",
  "zod/v4/locales/index.cjs",
  "zod/locales",
]);

function resolveWebZodLocalesShim(moduleName, originModulePath, platform) {
  if ((platform !== "web" && platform !== "ios" && platform !== "android") || typeof moduleName !== "string") {
    return null;
  }
  if (ZOD_BARE_LOCALES_BARREL.has(moduleName)) {
    return { type: "sourceFile", filePath: ZOD_V4_LOCALES_WEB_SHIM_PATH };
  }
  if (
    ZOD_V4_RELATIVE_LOCALES_BARREL.test(moduleName)
    && ZOD_V4_ORIGIN_PATTERN.test(String(originModulePath ?? ""))
  ) {
    return { type: "sourceFile", filePath: ZOD_V4_LOCALES_WEB_SHIM_PATH };
  }
  return null;
}

module.exports = {
  ZOD_V4_LOCALES_WEB_SHIM_PATH,
  resolveWebZodLocalesShim,
};
