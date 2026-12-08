import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const uiDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** `public/index.html`'s inline theme script: the element the generator owns. */
const launchThemeScript = /<script data-launch-shell-theme>[\s\S]*?<\/script>/;

/**
 * The HTML shell's theme (`sources/boot/launchShellTheme.web.ts`) as one inline script for `public/index.html`'s head,
 * so the first frame is in the app's theme before any request. It reads the theme owner's stored key and rule, so it
 * is built from them, never written by hand: `node tools/launch/buildLaunchShellTheme.mjs` rewrites it in place.
 */
export async function buildLaunchShellTheme({ uiDirectory = uiDir } = {}) {
  const entry = resolve(uiDirectory, 'sources/boot/launchShellTheme.web.ts');
  const result = await build({
    stdin: {
      contents: `import { applyLaunchShellTheme } from ${JSON.stringify(entry)};\napplyLaunchShellTheme();\n`,
      resolveDir: uiDirectory,
      sourcefile: 'launch-theme-entry.js',
      loader: 'js',
    },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: ['es2020'],
    minify: true,
    write: false,
  });
  return `<script data-launch-shell-theme>${result.outputFiles[0].text.trim()}</script>`;
}

/** Rewrites `indexFile`'s theme script from its source; returns whether it changed. */
export async function writeLaunchShellTheme({ uiDirectory = uiDir, indexFile = resolve(uiDirectory, 'public/index.html') } = {}) {
  const page = await readFile(indexFile, 'utf8');
  if (!launchThemeScript.test(page)) throw new Error(`${indexFile} has no <script data-launch-shell-theme> to fill`);
  const next = page.replace(launchThemeScript, await buildLaunchShellTheme({ uiDirectory }));
  if (next === page) return false;
  await writeFile(indexFile, next);
  return true;
}

/** The theme script `indexFile` carries now. */
export async function readLaunchShellTheme({ uiDirectory = uiDir, indexFile = resolve(uiDirectory, 'public/index.html') } = {}) {
  return launchThemeScript.exec(await readFile(indexFile, 'utf8'))?.[0] ?? null;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  await writeLaunchShellTheme();
}
