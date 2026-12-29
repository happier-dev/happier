#!/usr/bin/env node
/**
 * Writes public/r11/passes/<style>-<finish>.svg: the Supporter pass as the app itself saves it (Save SVG, apps/ui renderPassSvg.ts), in every style
 * and finish, for an example person, own.svg for the page of a real one, and src/r11/generated/supporterPasses.js: the styles' names and swatches as the app's picker has them. Run it after the pass changes in the app (`pnpm run generate:supporter-passes`); the files are committed,
 * because the website is also built where apps/ui isn't there.
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

import { syncGeneratedDirectorySync, writeChangedFileSync } from './writeChangedFile.mjs';

const site = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), ui = path.join(site, '../ui/sources');
/** The words and the two formatters the drawing asks for. The modules they live in bring the whole app with them. */
const STUBS = {
    '@/text': 'const WORDS = { passSupporterNo: "Supporter No.", passContributorNo: "Contributor No.", passName: "Name", passSince: "Since", passYou: "You", passToday: "Today" }; export const t = (key) => WORDS[key.split(".")[1]] ?? key;',
    '../planSurfaceCopy': 'export const formatSupporterNumber = (n) => String(n).padStart(4, "0"); export const formatMonthYear = (ms) => new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" }).format(ms);',
};
const { outputFiles } = await build({
    stdin: { contents: 'export { renderPassSvg } from "@/components/plans/pass/renderPassSvg"; export { SUPPORTER_PASS_STYLE_IDS, SUPPORTER_PASS_FINISH_IDS } from "@/sync/domains/settings/registry/local/supporterPassStyleSetting"; export { passMaterialForFinish } from "@/components/plans/pass/passArt"; export { PASS_STYLE_SWATCHES } from "@/components/plans/pass/passArtStyles";', resolveDir: ui },
    bundle: true, format: 'cjs', platform: 'node', write: false,
    plugins: [{ name: 'words', setup(b) {
        b.onResolve({ filter: /^(@\/text|\.\.\/planSurfaceCopy)$/ }, ({ path: p }) => ({ path: p, namespace: 'words' }));
        b.onLoad({ filter: /.*/, namespace: 'words' }, ({ path: p }) => ({ contents: STUBS[p] }));
        b.onResolve({ filter: /^@\// }, ({ path: p, kind }) => b.resolve(`./${p.slice(2)}`, { kind, resolveDir: ui }));
    } }],
});
const loaded = { exports: {} };
new Function('module', 'exports', 'require', outputFiles[0].text)(loaded, loaded.exports, createRequire(import.meta.url));
const app = loaded.exports;

const files = new Map();
for (const style of app.SUPPORTER_PASS_STYLE_IDS) for (const finish of app.SUPPORTER_PASS_FINISH_IDS) {
    files.set(`${style}-${finish}.svg`, app.renderPassSvg({ card: 'supporter', style, material: app.passMaterialForFinish(finish), editionLabel: 'Supporter', identity: { number: 42, name: 'Maya', sinceMs: Date.UTC(2026, 10, 15) }, width: 360 }));
}
// The pass on somebody's own page (/s/<number>): a style whose art doesn't draw the number, with places for the three facts and without the example's code.
const own = files.get('holo-foil-dark.svg'), code = /<rect[^>]*\/><g transform="[^"]*">(?:<(?:path|rect)[^>]*\/>){2,}<\/g>/g;
if (own.match(code)?.length !== 1) throw new Error('The code on the pass was not found.');
files.set('own.svg', own.replace(code, '').replace('>0042<', '>{number}<').replace('>Maya<', '>{name}<').replace('>Nov 2026<', '>{since}<').replace('/s/0042<', '/s/{number}<'));

const english = readFileSync(path.join(ui, 'text/translations/en.ts'), 'utf8');
const styles = app.SUPPORTER_PASS_STYLE_IDS.map((id) => ({
    id,
    name: english.match(new RegExp(`passStyle${id.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join('')}: '([^']+)'`))[1],
    swatch: Object.fromEntries(app.SUPPORTER_PASS_FINISH_IDS.map((finish) => [finish, app.PASS_STYLE_SWATCHES[id][app.passMaterialForFinish(finish)]])),
}));
writeChangedFileSync(path.join(site, 'src/r11/generated/supporterPasses.js'), `// Written by scripts/generate-supporter-passes.mjs from the app's pass styles.\nexport const PASS_STYLES = ${JSON.stringify(styles, null, 2)};\n`);
console.log(files.size, 'passes', syncGeneratedDirectorySync(path.join(site, 'public/r11/passes'), files));
