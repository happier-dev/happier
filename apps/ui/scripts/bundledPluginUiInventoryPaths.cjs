const { basename, dirname, join, resolve } = require('node:path');

function defaultSourcePluginUiInventoryPath(uiPackageDir) {
  return resolve(uiPackageDir, '.expo/hstack/plugin-ui-inputs/inventory.js');
}

function nativeBundledPluginUiInventoryPath(path) {
  return join(dirname(path), basename(path, '.js') + '.native.js');
}

module.exports = { defaultSourcePluginUiInventoryPath, nativeBundledPluginUiInventoryPath };
