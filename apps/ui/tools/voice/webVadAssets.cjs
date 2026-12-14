const { createHash } = require('node:crypto');
const { createReadStream, readFileSync, statSync } = require('node:fs');
const { copyFile, mkdir, writeFile } = require('node:fs/promises');
const { createRequire } = require('node:module');
const { basename, dirname, join, resolve } = require('node:path');
const { pipeline } = require('node:stream');

const assetPrefix = 'assets/voice-vad';
const entryFile = 'voice-vad.mjs';
const entrySource = "export { MicVAD } from '@ricky0123/vad-web';";
const appDir = resolve(__dirname, '../..');

function resolveWebVadAssets(directory = appDir) {
    const appRequire = createRequire(join(directory, 'package.json'));
    const vadEntry = appRequire.resolve('@ricky0123/vad-web');
    const vadRequire = createRequire(vadEntry);
    const ortModule = vadRequire.resolve('onnxruntime-web/ort-wasm-simd-threaded.mjs');
    const versionAt = entry => JSON.parse(readFileSync(join(dirname(entry), '../package.json'), 'utf8')).version;
    const revision = createHash('sha256')
        .update(readFileSync(__filename))
        // The workspace patch can change this implementation at the same version.
        .update(readFileSync(vadRequire.resolve('./real-time-vad')))
        .update(JSON.stringify([versionAt(vadEntry), versionAt(ortModule), appRequire('esbuild/package.json').version]))
        .digest('hex').slice(0, 20);
    return {
        directory: `${assetPrefix}/${revision}`,
        appRequire,
        sources: [
            join(dirname(vadEntry), 'silero_vad_v5.onnx'),
            join(dirname(vadEntry), 'vad.worklet.bundle.min.js'),
            ortModule,
            vadRequire.resolve('onnxruntime-web/ort-wasm-simd-threaded.wasm'),
        ],
    };
}

function resolveWebVadAssetDirectory(directory) {
    return resolveWebVadAssets(directory).directory;
}

async function buildWebVadEntry(directory, appRequire) {
    const { outputFiles, metafile } = await appRequire('esbuild').build({
        bundle: true,
        format: 'esm',
        platform: 'browser',
        target: 'es2022',
        minify: true,
        legalComments: 'eof',
        metafile: true,
        stdin: { contents: entrySource, resolveDir: directory },
        write: false,
    });
    if (!Object.keys(metafile.inputs).some(path => path.includes('onnxruntime-web/dist/ort.wasm.min.'))) {
        throw new Error('Web Voice detector requires the WASM-only ONNX Runtime export');
    }
    return outputFiles[0].contents;
}

async function stageWebVadAssets({ outputRoot, uiPackageDir = appDir }) {
    const { directory, sources, appRequire } = resolveWebVadAssets(uiPackageDir);
    const destination = join(outputRoot, directory);
    const entry = await buildWebVadEntry(uiPackageDir, appRequire);
    await mkdir(destination, { recursive: true });
    await Promise.all([
        writeFile(join(destination, entryFile), entry),
        ...sources.map(source => copyFile(source, join(destination, basename(source)))),
    ]);
}

function verifyWebVadAssets({ outputRoot, uiPackageDir = appDir }) {
    const { directory, sources } = resolveWebVadAssets(uiPackageDir);
    for (const name of [entryFile, ...sources.map(source => basename(source))]) {
        const path = join(outputRoot, directory, name);
        const entry = statSync(path, { throwIfNoEntry: false });
        if (!entry?.isFile() || entry.size === 0) {
            throw new Error(`[release] Web Voice detector asset is missing or empty: ${path}`);
        }
    }
}

/** Expose the same assets from Metro without copying them into the shared Expo public tree. */
function createWebVadAssetResponse(upstream) {
    let layout;
    let entry;
    return (request, response, next) => {
        if (request.method !== 'GET' || !request.url?.startsWith(`/${assetPrefix}/`)) {
            return upstream(request, response, next);
        }
        layout ??= resolveWebVadAssets();
        const path = request.url.split('?', 1)[0];
        const prefix = `/${layout.directory}/`;
        if (!path.startsWith(prefix)) return upstream(request, response, next);
        const name = path.slice(prefix.length);
        if (name === entryFile) {
            entry ??= buildWebVadEntry(appDir, layout.appRequire).catch(error => {
                entry = undefined;
                throw error;
            });
            void entry.then(bytes => {
                response.setHeader('content-type', 'text/javascript; charset=utf-8');
                response.end(bytes);
            }, next);
            return;
        }

        const source = layout.sources.find(file => basename(file) === name);
        if (!source) return upstream(request, response, next);
        const contentType = name.endsWith('.wasm') ? 'application/wasm'
            : name.endsWith('.onnx') ? 'application/octet-stream' : 'text/javascript; charset=utf-8';
        response.setHeader('content-type', contentType);
        pipeline(createReadStream(source), response, error => { if (error) next(error); });
    };
}

module.exports = { createWebVadAssetResponse, resolveWebVadAssetDirectory, stageWebVadAssets, verifyWebVadAssets };

if (require.main === module) {
    const outputRoot = process.argv[2];
    if (!outputRoot) throw new Error('Web Voice detector requires an explicit web output directory');
    stageWebVadAssets({ outputRoot }).catch(error => {
        console.error(error);
        process.exitCode = 1;
    });
}
