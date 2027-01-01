import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import url from 'node:url';
import { createRequire } from 'node:module';
import esbuild from 'esbuild';

import {
    EMBEDDED_FEATURE_POLICIES_OUTPUT,
    writeEmbeddedFeaturePolicies,
} from '../../../../packages/protocol/scripts/generate-embedded-feature-policies.mjs';

const require = createRequire(import.meta.url);

function writeIfChanged(filePath, contents) {
    const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null;
    if (existing === contents) return false;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, contents, 'utf8');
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

// The esbuild entry: bundle the headless TipTap WebView entry, which assigns
// `globalThis.HAPPIER_TIPTAP_WEBVIEW`. No React (D4).
const ENTRY_RELATIVE_PATH = path.join(
    'sources',
    'components',
    'ui',
    'markdown',
    'editor',
    'bridge',
    'tiptapWebViewEntry.ts',
);

const OUTPUT_RELATIVE_PATH = path.join(
    'sources',
    'components',
    'ui',
    'markdown',
    'editor',
    'bridge',
    'tiptapWebViewBundle.generated.ts',
);

const ASSET_FILE_NAME = 'tiptapWebViewBundle.generated.bundle';
const ASSET_RELATIVE_PATH = path.join(path.dirname(OUTPUT_RELATIVE_PATH), ASSET_FILE_NAME);

export const TIPTAP_WEBVIEW_BUNDLE_OUTPUT_RELATIVE_PATHS = Object.freeze([
    OUTPUT_RELATIVE_PATH,
    ASSET_RELATIVE_PATH,
]);

/**
 * Reads + concatenates the ProseMirror base CSS needed for a usable
 * contenteditable surface (caret, gapcursor). TipTap ships no CSS of its own;
 * these are the canonical ProseMirror stylesheets.
 */
function readProseMirrorCss({ expoAppDir, repoRootDir }) {
    const cssModules = [
        'prosemirror-view/style/prosemirror.css',
        'prosemirror-gapcursor/style/gapcursor.css',
    ];

    let css = '';
    for (const moduleId of cssModules) {
        const candidatePaths = [
            path.resolve(expoAppDir, 'node_modules', moduleId),
            path.resolve(repoRootDir, 'node_modules', moduleId),
        ];
        let resolved = candidatePaths.find((p) => fs.existsSync(p));
        if (!resolved) {
            try {
                const r = require.resolve(moduleId);
                if (fs.existsSync(r)) resolved = r;
            } catch {
                // ignore
            }
        }
        if (resolved) {
            css += `\n/* ${moduleId} */\n${fs.readFileSync(resolved, 'utf8')}`;
        }
    }
    return css.trim();
}

function applyThemeVariablesToProseMirrorCss(css) {
    return css
        .replace(
            /outline:\s*2px solid #8cf;/g,
            'outline: 2px solid var(--happier-tiptap-selection-accent-color);',
        )
        .replace(
            /border:\s*2px solid #8cf;/g,
            'border: 2px solid var(--happier-tiptap-selection-accent-color);',
        )
        .replace(
            /border-top:\s*1px solid black;/g,
            'border-top: 1px solid var(--happier-tiptap-gap-cursor-color);',
        );
}

export async function buildTiptapWebViewBundle({ expoAppDir, repoRootDir, check = false }) {
    const entryPath = path.resolve(expoAppDir, ENTRY_RELATIVE_PATH);
    if (!fs.existsSync(entryPath)) {
        throw new Error(`TipTap WebView entry not found at ${entryPath}`);
    }

    // UI postinstall can bundle workspace sources before Protocol has built.
    if (!fs.existsSync(path.resolve(repoRootDir, EMBEDDED_FEATURE_POLICIES_OUTPUT))) {
        await writeEmbeddedFeaturePolicies({ repoRoot: repoRootDir });
    }

    const result = await esbuild.build({
        absWorkingDir: expoAppDir,
        entryPoints: [entryPath],
        bundle: true,
        write: false,
        format: 'iife',
        platform: 'browser',
        target: ['es2020'],
        minify: true,
        legalComments: 'eof',
        sourcemap: false,
        treeShaking: true,
        conditions: ['happier-source'],
        // The shared Find matcher comes from plugin-ui's public presentation barrel. Its UI-only
        // exports tree-shake away; React Native's Flow sources must not be parsed for this DOM runtime.
        external: ['react', 'react-native', 'react-native-svg'],
    });

    const js = result.outputFiles?.[0]?.text ?? '';
    // D9: there is NO CDN fallback. An empty bundle is fatal at build time so a
    // broken build can never ship an unusable native editor.
    if (!js.trim()) {
        throw new Error('esbuild produced an empty TipTap WebView bundle');
    }

    const css = applyThemeVariablesToProseMirrorCss(readProseMirrorCss({ expoAppDir, repoRootDir }));

    const bundleBytes = Buffer.byteLength(js, 'utf8');
    const ts = `/**
 * Generated by \`apps/ui/tools/tiptap/buildTiptapWebViewBundle.mjs\`.
 *
 * The native headless TipTap WebView runtime (assigns
 * \`globalThis.HAPPIER_TIPTAP_WEBVIEW\`) ships as a packaged asset beside this file,
 * read when the first rich markdown editor opens, so its ~475 KB stays out of the
 * app's JavaScript bundle (Hermes bytecode on native). Unlike CodeMirror/Xterm
 * there is NO CDN fallback (D9): when unavailable the native surface fails closed
 * to raw mode.
 */
import type { Asset } from 'expo-asset';

/** Called on demand so importing this module never loads the asset outside a bundler. */
export function requireTiptapWebViewBundleAsset(): Parameters<typeof Asset.fromModule>[0] {
    return require('./${ASSET_FILE_NAME}');
}

export const TIPTAP_WEBVIEW_BUNDLE_BYTES = ${bundleBytes};

export const TIPTAP_WEBVIEW_CSS = ${JSON.stringify(css)};
`;

    const outFile = path.resolve(expoAppDir, OUTPUT_RELATIVE_PATH);
    const assetFile = path.resolve(expoAppDir, ASSET_RELATIVE_PATH);
    if (check && (
        !fs.existsSync(outFile) || fs.readFileSync(outFile, 'utf8') !== ts
        || !fs.existsSync(assetFile) || fs.readFileSync(assetFile, 'utf8') !== js
    )) {
        throw new Error('TipTap WebView bundle is out of date; run its canonical generator');
    }
    const assetWrote = check ? false : writeIfChanged(assetFile, js);
    const wrapperWrote = check ? false : writeIfChanged(outFile, ts);
    return {
        wrote: assetWrote || wrapperWrote,
        outFile,
        assetFile,
        bundleBytes,
        cssBytes: Buffer.byteLength(css, 'utf8'),
    };
}

if (process.argv[1] && import.meta.url === url.pathToFileURL(process.argv[1]).href) {
    const toolsDir = path.dirname(fs.realpathSync(url.fileURLToPath(import.meta.url)));
    const expoAppDir = path.resolve(toolsDir, '..', '..');
    const repoRootDir = findRepoRoot(expoAppDir);

    buildTiptapWebViewBundle({ expoAppDir, repoRootDir, check: process.argv.includes('--check') })
        .then((result) => {
            // eslint-disable-next-line no-console
            console.log(
                `[tiptap] webview bundle ${result.wrote ? 'written' : 'up to date'}: ${path.relative(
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
