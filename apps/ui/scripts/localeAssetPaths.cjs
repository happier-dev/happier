const { resolve, dirname, basename } = require('node:path');

const bundleName = /^[a-f0-9]{64}\.locale\.bundle$/u;
exports.isLocaleBundleName = name => bundleName.test(name);
exports.localeStorePath = uiPackageDir => resolve(uiPackageDir, '.expo/hstack/locales');
exports.isLocaleBundlePath = (uiPackageDir, filePath) =>
    exports.isLocaleBundleName(basename(filePath)) && dirname(filePath) === exports.localeStorePath(uiPackageDir);
