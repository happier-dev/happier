const { resolve, dirname, basename } = require('node:path');

exports.LOCALE_MAP_OUTPUT_PATHS = Object.freeze({
    native: 'sources/text/localeAssets.generated.js',
    web: 'sources/text/localeAssets.generated.web.js',
});
const bundleName = /^[a-f0-9]{64}(?:\.web)?\.locale\.bundle$/u;
exports.isLocaleBundleName = name => bundleName.test(name);
exports.localeStorePath = uiPackageDir => resolve(uiPackageDir, '.expo/hstack/locales');
exports.isLocaleBundlePath = (uiPackageDir, filePath) =>
    exports.isLocaleBundleName(basename(filePath)) && dirname(filePath) === exports.localeStorePath(uiPackageDir);
