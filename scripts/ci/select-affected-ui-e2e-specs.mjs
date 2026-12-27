#!/usr/bin/env node
// @ts-check

import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SPEC_DIRECTORY = 'packages/tests/suites/ui-e2e';
const UI_SOURCE_DIRECTORY = 'apps/ui/sources';
const SOURCE_FILE = /(?<!\.(?:test|spec))\.tsx?$/u;
// The smoke run alone uses four shards. A wide change gets about as many specs per shard as the nightly run.
const SMOKE_SHARDS = 4;
const SPECS_PER_SHARD = 8;
const RESOLVED_SUFFIXES = ['', '.ts', '.tsx', '.web.ts', '.web.tsx', '/index.ts', '/index.tsx'];

/** @param {string} text */
function readSpecTestIds(text) {
  const pattern = /(?:TestId\(\s*|testid[\^*$|~]?=\\?)(['"`])([^'"`$]{4,}?)(?:\\?\1|\$\{)/gu;
  return new Set([...text.matchAll(pattern)].map((match) => match[2]));
}

/** @param {string} text */
function readSourceTestIds(text) {
  const literals = new Set();
  const prefixes = new Set();
  for (const match of text.matchAll(/(['"`])([A-Za-z][\w.:-]{3,}?)(\1|\$\{)/gu)) {
    literals.add(match[2]);
    if (match[3] === '${' && /[-.:]$/u.test(match[2])) prefixes.add(match[2]);
  }
  return { literals, prefixes };
}

/** @param {string} repoRoot @param {string} directory */
function listFiles(repoRoot, directory) {
  if (!existsSync(join(repoRoot, directory))) return [];
  return readdirSync(join(repoRoot, directory), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(resolve(repoRoot).length + 1).replaceAll('\\', '/'));
}

/**
 * Browser specs for the area a change touches: they use a test id found in a changed App file, or in a
 * file that imports one. Ids used by the smoke specs are left to the smoke run, which every change gets.
 * Behavior reached only through the server, the daemon or shared state is left to the nightly full run.
 *
 * @param {{ repoRoot: string; changedPaths: string[] }} input
 */
export function selectAffectedUiE2eSpecs({ repoRoot, changedPaths }) {
  const changed = new Set(changedPaths);
  const read = (/** @type {string} */ path) => readFileSync(join(repoRoot, path), 'utf8');
  const specs = listFiles(repoRoot, SPEC_DIRECTORY).filter((path) => path.endsWith('.spec.ts')).sort()
    .map((path) => ({ path, text: read(path) }))
    .map(({ path, text }) => ({ path, ids: readSpecTestIds(text), smoke: text.includes('@smoke') }));
  const smokeIds = new Set(specs.filter((spec) => spec.smoke).flatMap((spec) => [...spec.ids]));

  const sources = new Map(listFiles(repoRoot, UI_SOURCE_DIRECTORY).filter((path) => SOURCE_FILE.test(path))
    .map((path) => [path, read(path)]));
  const reachesChange = (/** @type {string} */ path, /** @type {string} */ text) => changed.has(path)
    || [...text.matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/gu)].some(([, specifier]) => {
      const base = specifier.startsWith('@/') ? posix.join(UI_SOURCE_DIRECTORY, specifier.slice(2))
        : specifier.startsWith('.') ? posix.join(posix.dirname(path), specifier) : '';
      return base !== '' && RESOLVED_SUFFIXES.some((suffix) => changed.has(base + suffix));
    });
  const touched = [...sources].filter(([path, text]) => reachesChange(path, text)).map(([, text]) => readSourceTestIds(text));
  const literals = new Set(touched.flatMap((ids) => [...ids.literals]));
  const prefixes = [...new Set(touched.flatMap((ids) => [...ids.prefixes]))];

  return specs.filter((spec) => changed.has(spec.path) || (!spec.smoke && [...spec.ids].some((id) => !smokeIds.has(id)
    && (literals.has(id) || prefixes.some((prefix) => id.startsWith(prefix)))))).map((spec) => spec.path);
}

/** @param {number} specCount */
export function resolveUiE2eShards(specCount) {
  return Array.from({ length: Math.max(SMOKE_SHARDS, Math.ceil(specCount / SPECS_PER_SHARD)) }, (_, index) => index + 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const specs = selectAffectedUiE2eSpecs({ repoRoot, changedPaths: JSON.parse(process.env.CHANGED_PATHS_JSON || '[]') });
  process.stdout.write(`Browser specs for the changed area (${specs.length}):\n${specs.join('\n')}\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `specs=${specs.join(',')}\nshards=${JSON.stringify(resolveUiE2eShards(specs.length))}\n`);
}
