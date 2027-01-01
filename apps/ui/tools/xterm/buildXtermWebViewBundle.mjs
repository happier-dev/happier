import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import url from 'node:url';
import { createRequire } from 'node:module';
import esbuild from 'esbuild';

const require = createRequire(import.meta.url);

function writeIfChanged(filePath, contents) {
    const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null;
    if (existing === contents) return false;
    const directory = path.dirname(filePath);
    fs.mkdirSync(directory, { recursive: true });
    const temporaryDirectory = fs.mkdtempSync(path.join(directory, '.xterm-'));
    const temporaryFile = path.join(temporaryDirectory, path.basename(filePath));
    try {
        fs.writeFileSync(temporaryFile, contents, 'utf8');
        fs.renameSync(temporaryFile, filePath);
    } finally {
        fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    }
    return true;
}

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

function createEntrySource() {
    // Note: this bundle is executed inside a WebView. Keep it browser-compatible and avoid Node globals.
    return `
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { SearchAddon } from '@xterm/addon-search';

globalThis.HAPPIER_XTERM_WEBVIEW = {
  Terminal,
  FitAddon,
  WebLinksAddon,
  SearchAddon,
};
`;
}

function readXtermCss({ expoAppDir, repoRootDir }) {
    const candidatePaths = [
        path.resolve(expoAppDir, 'node_modules', '@xterm', 'xterm', 'css', 'xterm.css'),
        path.resolve(repoRootDir, 'node_modules', '@xterm', 'xterm', 'css', 'xterm.css'),
    ];

    const resolvedCandidate = candidatePaths.find((p) => fs.existsSync(p));
    if (resolvedCandidate) {
        return { css: fs.readFileSync(resolvedCandidate, 'utf8'), cssPath: resolvedCandidate };
    }

    try {
        const resolved = require.resolve('@xterm/xterm/css/xterm.css');
        if (fs.existsSync(resolved)) {
            return { css: fs.readFileSync(resolved, 'utf8'), cssPath: resolved };
        }
    } catch {
        // ignore
    }

    return { css: '', cssPath: null };
}

const OUTPUT_RELATIVE_PATH = path.join(
    'sources',
    'components',
    'terminal',
    'xterm',
    'webview',
    'xtermWebViewAssets.generated.ts',
);
const ASSET_FILE_NAME = 'xtermWebViewAssets.generated.bundle';
const ASSET_RELATIVE_PATH = path.join(path.dirname(OUTPUT_RELATIVE_PATH), ASSET_FILE_NAME);
const HELPERS_RELATIVE_PATH = path.join(path.dirname(OUTPUT_RELATIVE_PATH), 'xtermWebViewHelpers.generated.ts');

export const XTERM_WEBVIEW_BUNDLE_OUTPUT_RELATIVE_PATHS = Object.freeze([
    OUTPUT_RELATIVE_PATH,
    ASSET_RELATIVE_PATH,
    HELPERS_RELATIVE_PATH,
]);

export async function buildXtermWebViewBundle({ expoAppDir, repoRootDir, check = false }) {
    const entry = createEntrySource();

    const webViewBuildOptions = {
        absWorkingDir: expoAppDir,
        bundle: true,
        write: false,
        format: 'iife',
        platform: 'browser',
        target: ['es2020'],
        minify: true,
        legalComments: 'eof',
        sourcemap: false,
        treeShaking: true,
    };
    const result = await esbuild.build({
        ...webViewBuildOptions,
        stdin: {
            contents: entry,
            loader: 'ts',
            resolveDir: expoAppDir,
            sourcefile: 'xterm-webview-entry.ts',
        },
    });

    const js = result.outputFiles?.[0]?.text ?? '';
    if (!js.trim()) {
        throw new Error('esbuild produced an empty Xterm bundle');
    }

    // Hermes has no function source to serialize. Compile the shared guest helpers
    // separately so they are available with either the embedded or CDN xterm libraries.
    const helpers = await esbuild.build({
        ...webViewBuildOptions,
        stdin: {
            contents: `
import { applyXtermCursorInputPolicy, registerXtermReadOnlyCursorPolicy, resolveXtermCursorAppearance } from './sources/components/terminal/xterm/cursorAppearance';
import { createXtermFindEngine } from './sources/components/terminal/xterm/findEngine';
globalThis.HAPPIER_XTERM_WEBVIEW_HELPERS = { applyXtermCursorInputPolicy, createXtermFindEngine, registerXtermReadOnlyCursorPolicy, resolveXtermCursorAppearance };
`,
            loader: 'ts',
            resolveDir: expoAppDir,
            sourcefile: 'xterm-webview-helpers-entry.ts',
        },
    });
    const helpersJs = helpers.outputFiles?.[0]?.text ?? '';
    if (!helpersJs.trim()) {
        throw new Error('esbuild produced empty Xterm WebView helpers');
    }

    const { css } = readXtermCss({ expoAppDir, repoRootDir });

    const bundleBytes = Buffer.byteLength(js, 'utf8');
    const ts = `/**
 * Generated by \`apps/ui/tools/xterm/buildXtermWebViewBundle.mjs\`.
 *
 * The native Xterm WebView runtime ships as a packaged asset beside this file, read
 * when the first terminal opens, so its ~389 KB stays out of the app's JavaScript
 * bundle (Hermes bytecode on native). In dev mode, when unavailable, the HTML
 * builder falls back to CDN ESM.
 */
import type { Asset } from 'expo-asset';

/** Called on demand so importing this module never loads the asset outside a bundler. */
export function requireXtermWebViewBundleAsset(): Parameters<typeof Asset.fromModule>[0] {
    return require('./${ASSET_FILE_NAME}');
}

export const XTERM_WEBVIEW_BUNDLE_BYTES = ${bundleBytes};

export const XTERM_WEBVIEW_CSS = ${JSON.stringify(css)};
`;

    const outFile = path.resolve(expoAppDir, OUTPUT_RELATIVE_PATH);
    const assetFile = path.resolve(expoAppDir, ASSET_RELATIVE_PATH);
    const helpersFile = path.resolve(expoAppDir, HELPERS_RELATIVE_PATH);
    const helpersTs = `// Generated by apps/ui/tools/xterm/buildXtermWebViewBundle.mjs.
export const XTERM_WEBVIEW_HELPERS_JS = ${JSON.stringify(helpersJs)};
`;
    if (check && (
        !fs.existsSync(outFile) || fs.readFileSync(outFile, 'utf8') !== ts
        || !fs.existsSync(assetFile) || fs.readFileSync(assetFile, 'utf8') !== js
        || !fs.existsSync(helpersFile) || fs.readFileSync(helpersFile, 'utf8') !== helpersTs
    )) {
        throw new Error('Xterm WebView bundle is out of date; run its canonical generator');
    }
    const wroteAsset = check ? false : writeIfChanged(assetFile, js);
    const wroteHelpers = check ? false : writeIfChanged(helpersFile, helpersTs);
    const wroteBundle = check ? false : writeIfChanged(outFile, ts);
    return {
        wrote: wroteAsset || wroteBundle || wroteHelpers,
        outFile,
        assetFile,
        helpersFile,
        bundleBytes,
        cssBytes: Buffer.byteLength(css, 'utf8'),
    };
}

if (process.argv[1] && import.meta.url === url.pathToFileURL(process.argv[1]).href) {
    const toolsDir = path.dirname(fs.realpathSync(url.fileURLToPath(import.meta.url)));
    const expoAppDir = path.resolve(toolsDir, '..', '..');
    const repoRootDir = findRepoRoot(expoAppDir);

    buildXtermWebViewBundle({ expoAppDir, repoRootDir, check: process.argv.includes('--check') })
        .then((result) => {
            // eslint-disable-next-line no-console
            console.log(
                `[xterm] webview bundle ${result.wrote ? 'written' : 'up to date'}: ${path.relative(
                    expoAppDir,
                    result.outFile,
                )} (${Math.round(result.bundleBytes / 1024)}kb js, ${Math.round(result.cssBytes / 1024)}kb css)`,
            );
        })
        .catch((err) => {
            // eslint-disable-next-line no-console
            console.error(err instanceof Error ? err.message : String(err));
            process.exit(1);
        });
}
