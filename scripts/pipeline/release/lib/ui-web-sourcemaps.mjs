// @ts-check

// The release coordinator reads these names before dependencies are installed.
// Keep them out of ui-web-bundle.mjs, which loads built workspace packages.
export const UI_WEB_SOURCEMAPS_DIR = 'sentry';
export const UI_WEB_SOURCEMAPS_ARCHIVE = 'ui-web-sourcemaps.tar.gz';
