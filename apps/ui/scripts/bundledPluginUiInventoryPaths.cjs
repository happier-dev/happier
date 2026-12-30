const { basename, dirname, join } = require('node:path');

function nativeBundledPluginUiInventoryPath(path) {
  return join(dirname(path), basename(path, '.js') + '.native.js');
}

module.exports = { nativeBundledPluginUiInventoryPath };
