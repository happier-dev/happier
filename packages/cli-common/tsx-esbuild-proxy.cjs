// tsx's legacy CommonJS transformer reads its resolved module from disk.
// The registrar installs this adapter's exports before redirecting tsx to it.
module.exports = function initializeTsxEsbuildProxy(transforms) {
  module.exports.version = transforms.version;
  module.exports.transform = transforms.transform;
  module.exports.transformSync = transforms.transformSync;
};
