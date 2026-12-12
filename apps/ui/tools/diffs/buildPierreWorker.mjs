import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import { isPierreWorkerAssetFile } from '../../scripts/sourceUiAssetPaths.mjs';

function readUtf8(filePath) {
    return fs.readFileSync(filePath, 'utf8');
}

function stripSourceMapComment(contents) {
    return contents.replace(/\n?\/\/# sourceMappingURL=.*?\n?$/m, '\n');
}

function writeIfChanged(filePath, contents) {
    const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null;
    if (existing === contents) return false;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, contents, 'utf8');
    return true;
}

/** The installed worker dist: app-local first, then the hoisted workspace root. */
export function resolveWorkerDistDir({ repoRootDir, expoAppDir }) {
    const candidates = [
        path.resolve(expoAppDir, 'node_modules', '@pierre', 'diffs', 'dist', 'worker'),
        path.resolve(repoRootDir, 'node_modules', '@pierre', 'diffs', 'dist', 'worker'),
    ];
    return candidates.find((p) => fs.existsSync(path.resolve(p, 'worker-portable.js'))) ?? null;
}

export function buildPierreWorkerAssets({ repoRootDir, expoAppDir }) {
    const workerDistDir = resolveWorkerDistDir({ repoRootDir, expoAppDir });
    if (!workerDistDir) {
        throw new Error('Pierre worker dist directory not found (expected worker-portable.js).');
    }
    const { version } = JSON.parse(readUtf8(path.resolve(workerDistDir, '..', '..', 'package.json')));

    const publicDir = path.resolve(expoAppDir, 'public');
    const workerFileName = `pierre-diff-worker.${version}.js`;
    const outWorkerPath = path.resolve(publicDir, workerFileName);
    // The portable worker includes its WASM runtime.
    const worker = readUtf8(path.resolve(workerDistDir, 'worker-portable.js'));
    const wroteWorker = writeIfChanged(outWorkerPath, stripSourceMapComment(worker));
    for (const entry of fs.readdirSync(publicDir, { withFileTypes: true })) {
        if (!entry.isFile() || entry.name === workerFileName) continue;
        if (isPierreWorkerAssetFile(entry.name)) {
            fs.unlinkSync(path.resolve(publicDir, entry.name));
        }
    }

    return {
        workerDistDir,
        wroteWorker,
        outWorkerPath,
    };
}

if (process.argv[1] && import.meta.url === url.pathToFileURL(process.argv[1]).href) {
    const toolsDir = path.dirname(fs.realpathSync(url.fileURLToPath(import.meta.url)));
    const expoAppDir = path.resolve(toolsDir, '..', '..');

    function findRepoRoot(startDir) {
        let dir = startDir;
        for (let i = 0; i < 8; i++) {
            if (fs.existsSync(path.resolve(dir, 'package.json')) && fs.existsSync(path.resolve(dir, 'pnpm-lock.yaml')) && fs.existsSync(path.resolve(dir, 'pnpm-workspace.yaml'))) {
                return dir;
            }
            const parent = path.dirname(dir);
            if (parent === dir) break;
            dir = parent;
        }
        return path.resolve(startDir, '..');
    }

    const repoRootDir = findRepoRoot(expoAppDir);
    const result = buildPierreWorkerAssets({ repoRootDir, expoAppDir });
    // eslint-disable-next-line no-console
    console.log(`[pierre] worker assets ready: ${path.relative(expoAppDir, result.outWorkerPath)}`);
}
