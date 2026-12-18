import { build } from 'esbuild';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import projectionOwners from './embedPlaceholderThemeInputs.json' with { type: 'json' };

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
export const EMBED_PLACEHOLDER_THEME_OUTPUT = 'packages/embed/src/placeholderTheme.ts';

/** The chat's empty composer and canvas, as the embed draws them on the host's page until the chat has loaded. */
const projection = `
import { darkTheme, lightTheme } from 'apps/ui/sources/theme/index.ts';
import { resolveThemeStyleScales } from 'apps/ui/sources/theme/themeStyleScales.ts';
import * as composer from 'apps/ui/sources/components/sessions/agentInput/components/agentInputChromeStyles.ts';
import { COMPOSER_CONTENT_HORIZONTAL_INSET } from 'apps/ui/sources/components/sessions/agentInput/composerContentInset.ts';
import { CONTENT_WIDTH_PX_BY_MODE } from 'apps/ui/sources/components/ui/layout/contentWidthMode.ts';
import { HAPPIER_MOTION_V1 } from 'packages/plugin-ui/src/presentation/interaction/motion.ts';

const paint = theme => ({ canvas: theme.colors.background.canvas, skeleton: theme.colors.surface.inset });
const scales = Object.fromEntries(['sharp', 'soft', 'round'].map(radius => [radius, resolveThemeStyleScales({ radius })]));
const perScale = read => Object.fromEntries(Object.entries(scales).map(([name, value]) => [name, read(value)]));
// One empty line over one chip rail, at the desktop rhythm. A finger's composer is a few pixels taller.
const rhythm = composer.AGENT_INPUT_FIELD_RHYTHM.precise;
module.exports = {
  light: paint(lightTheme),
  dark: paint(darkTheme),
  radiusScales: perScale(value => value.borderRadius),
  composerRadius: perScale(value => value.parts.composer.radius),
  horizontalInset: COMPOSER_CONTENT_HORIZONTAL_INSET,
  bottom: composer.resolveAgentInputBandStyle(scales.soft).paddingBottom,
  maxWidth: CONTENT_WIDTH_PX_BY_MODE.compact,
  height: composer.resolveAgentInputPanelPaddingTop(scales.soft.space.s8, rhythm) + rhythm.containerMinHeight
    + rhythm.chipRailGap + composer.AGENT_INPUT_ACTION_CHIP_HEIGHT_PX + composer.AGENT_INPUT_PANEL_PADDING_BOTTOM,
  fadeMs: HAPPIER_MOTION_V1.fastMs,
  easingCss: HAPPIER_MOTION_V1.standardEasingCss,
};
`;

// Stands for anything outside the owners: it can be called, read and destructured (a colour's four channels), and
// never becomes a string or a number.
const inert = `const inert = new Proxy(function () {}, {
  get: (_, key) => key === '__esModule' ? false : key === Symbol.toPrimitive ? () => NaN
    : key === Symbol.iterator ? () => [inert, inert, inert, inert].values() : inert,
  apply: () => inert, construct: () => inert, getPrototypeOf: () => inert });\n`;
/** A module that answers with its known exports, and with an inert value for every other name. */
const known = exports => `${inert}module.exports = Object.setPrototypeOf(${exports}, inert);`;

function boundOwners(root) {
  // Evaluate the declared owners and keep unrelated imports inert.
  const owners = new Set(projectionOwners.map(path => resolve(root, path)));
  const aliases = new Map([
    ['@happier-dev/plugin-ui/environment', 'environment'],
    ['react-native', 'react-native'],
  ]);
  return {
    name: 'placeholder-theme-owners',
    setup(bundle) {
      bundle.onResolve({ filter: /.*/ }, ({ path, importer, resolveDir, kind }) => {
        if (kind === 'entry-point') return undefined;
        if (aliases.has(path)) return { path, namespace: aliases.get(path) };
        const base = path.startsWith('@/') ? resolve(root, 'apps/ui/sources', path.slice(2))
          : path.startsWith('.') ? resolve(resolveDir, path) : resolve(root, path);
        const owner = ['', '.ts', '.tsx', '/index.ts'].map(end => base.replace(/\.js$/u, '') + end).find(file => owners.has(file));
        return owner ? { path: owner } : { path: `${path} (from ${relative(root, importer)})`, namespace: 'inert' };
      });
      bundle.onLoad({ filter: /.*/, namespace: 'inert' }, () => ({ contents: `${inert}module.exports = inert;`, loader: 'js' }));
      bundle.onLoad({ filter: /.*/, namespace: 'react-native' }, () => ({ loader: 'js',
        contents: known(`{ Platform: { OS: 'web', select: options => 'web' in options ? options.web : options.default } }`) }));
      // plugin-ui's environment barrel, down to the two scales the theme takes from it.
      bundle.onLoad({ filter: /.*/, namespace: 'environment' }, () => ({ loader: 'js', resolveDir: root,
        contents: known(`{ ...require('packages/plugin-ui/src/environment/radius.ts'), ...require('packages/plugin-ui/src/environment/spacing.ts') }`) }));
    },
  };
}

// Catches a value that came from outside the owners. A branch taken on one isn't caught; no projected value has one.
function assertKnown(value, path) {
  if (value && typeof value === 'object') return Object.entries(value).forEach(([key, entry]) => assertKnown(entry, `${path}.${key}`));
  if (typeof value === 'string' && value && !value.includes('NaN')) return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  throw new Error(`The embed placeholder's ${path.slice(1)} now depends on a file outside embedPlaceholderThemeInputs.json`);
}

export async function readEmbedPlaceholderTheme({ root = repoRoot } = {}) {
  const result = await build({
    stdin: { contents: projection, resolveDir: root, sourcefile: 'embed-placeholder-theme.js', loader: 'js' },
    absWorkingDir: root, bundle: true, write: false, format: 'cjs', platform: 'node', target: ['node22'],
    tsconfigRaw: {}, logLevel: 'silent', plugins: [boundOwners(root)],
  });
  const evaluated = { exports: {} };
  new Function('module', 'exports', result.outputFiles[0].text)(evaluated, evaluated.exports);
  assertKnown(evaluated.exports, '');
  return evaluated.exports;
}

export async function renderEmbedPlaceholderTheme(options) {
  return `// Generated from the app's theme and composer by apps/ui/scripts/generateEmbedPlaceholderTheme.mjs.
// Run pnpm --filter @happier-dev/embed generate:placeholder-theme after changing them.
export const EMBED_PLACEHOLDER_THEME = ${JSON.stringify(await readEmbedPlaceholderTheme(options), null, 2)} as const;
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const output = resolve(repoRoot, EMBED_PLACEHOLDER_THEME_OUTPUT);
  const expected = await renderEmbedPlaceholderTheme();
  if (process.argv.includes('--write')) {
    const temporary = `${output}.${process.pid}.tmp`;
    await writeFile(temporary, expected);
    await rename(temporary, output);
  } else if (await readFile(output, 'utf8') !== expected) {
    throw new Error('The embed placeholder no longer matches the app. Run pnpm --filter @happier-dev/embed generate:placeholder-theme.');
  }
}
