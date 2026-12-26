import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const uiDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** `public/index.html`'s inline theme script: the element the generator owns. */
const launchThemeScript = /<script data-launch-shell-theme>[\s\S]*?<\/script>/;
/** Its canvas colours: the launch canvas style, and the browser bar's two `theme-color` tags. */
const launchCanvasStyle = /<style data-launch-shell-canvas>[\s\S]*?<\/style>/;
const browserBarColour = /(<meta name="theme-color" content=")[^"]*("[^>]* data-launch-theme="(light|dark)")/g;

/**
 * The HTML shell's theme (`sources/boot/launchShellTheme.web.ts`) and its load-failure answer
 * (`sources/boot/launchShellLoadFailure.web.ts`) as one inline script for `public/index.html`'s head,
 * so the first frame is in the app's theme before any request. It reads the theme owner's stored key and rule, so it
 * is built from them, never written by hand: `node tools/launch/buildLaunchShellTheme.mjs` rewrites it in place.
 */
export async function buildLaunchShellTheme({ uiDirectory = uiDir } = {}) {
  const entry = resolve(uiDirectory, 'sources/boot/launchShellTheme.web.ts');
  const loadFailure = resolve(uiDirectory, 'sources/boot/launchShellLoadFailure.web.ts');
  const result = await build({
    stdin: {
      contents: `import { applyLaunchShellTheme, showLaunchShell } from ${JSON.stringify(entry)};\nimport { watchLaunchShellLoadFailure } from ${JSON.stringify(loadFailure)};\napplyLaunchShellTheme();\nshowLaunchShell();\nwatchLaunchShellLoadFailure();\n`,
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

/**
 * `page` (`public/index.html`) with everything it takes from the theme filled in: the theme script, and the canvas the
 * app draws as it takes over (`sources/theme/navigationCanvas.json`), so the launch never changes shade.
 */
export async function fillLaunchShell(page, { uiDirectory = uiDir } = {}) {
  for (const owned of [launchThemeScript, launchCanvasStyle]) {
    if (!owned.test(page)) throw new Error(`The launch page has no ${owned.source} to fill`);
  }
  const canvas = JSON.parse(await readFile(resolve(uiDirectory, 'sources/theme/navigationCanvas.json'), 'utf8'));
  const script = await buildLaunchShellTheme({ uiDirectory });
  const style = `<style data-launch-shell-canvas>
      html.launch-planet { --launch-canvas: ${canvas.light}; }
      html.launch-planet[data-launch-theme="dark"] { --launch-canvas: ${canvas.dark}; }
    </style>`;
  return page
    .replace(launchThemeScript, () => script)
    .replace(launchCanvasStyle, () => style)
    .replace(browserBarColour, (_tag, before, after, theme) => `${before}${canvas[theme]}${after}`);
}

/** The launch page as it stands. */
export async function readLaunchShell({ indexFile = resolve(uiDir, 'public/index.html') } = {}) {
  return readFile(indexFile, 'utf8');
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const page = await readLaunchShell();
  const filled = await fillLaunchShell(page);
  if (filled !== page) await writeFile(resolve(uiDir, 'public/index.html'), filled);
}
