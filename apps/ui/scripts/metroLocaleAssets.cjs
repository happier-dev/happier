const { statSync } = require('node:fs');
const { readFile } = require('node:fs/promises');
const { resolve, dirname } = require('node:path');
const { isLocaleBundlePath } = require('./localeAssetPaths.cjs');

// CI Metro does not watch. A concurrent source preparation can publish a map
// after its crawl, so these exact opaque assets consume disk, not that crawl.
exports.resolveLocaleAsset = (projectRoot, originModulePath, moduleName) => {
    if (!moduleName.endsWith('.locale.bundle') || !moduleName.startsWith('.')) return null;
    const filePath = resolve(dirname(originModulePath), moduleName);
    if (!isLocaleBundlePath(projectRoot, filePath)) return null;
    try {
        return statSync(filePath).isFile() ? { type: 'assetFiles', filePaths: [filePath] } : null;
    } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
    }
};

exports.consumeLocaleAssetsFromDisk = (bundler, projectRoot) => {
    const transformFile = bundler.transformFile.bind(bundler);
    bundler.transformFile = async (filePath, options, fileBuffer) => {
        // Metro's supported buffer input supplies its transform/cache hash too;
        // resolving alone would still ask the stale file map for a SHA-1.
        if (options.type === 'asset' && isLocaleBundlePath(projectRoot, filePath)) {
            fileBuffer ??= await readFile(filePath);
        }
        return transformFile(filePath, options, fileBuffer);
    };
};
