import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, matchesGlob, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { registerCommitIndexScratch } from './commitGateScratch.mjs';
import { readTreeSourcesBatch } from './commitSourceSyntax.mjs';

const exec = promisify(execFile);
// Let each lint subprocess follow the checkout's current dependency generation.
const oxlint = fileURLToPath(new URL('../../node_modules/oxlint/bin/oxlint', import.meta.url));
const ignoredSourcePatterns = ['**/*.generated.*', '**/generated*/**', '**/generatedBundled*'];
const oxlintConfig = {
  categories: { correctness: 'off' },
  rules: { 'no-undef': 'error' },
  env: { node: true, browser: true, es2024: true },
  globals: { JSX: 'readonly', React: 'readonly', NodeJS: 'readonly', __DEV__: 'readonly' },
};

function writeSources(repo, revision, paths, root) {
  mkdirSync(root);
  const sources = readTreeSourcesBatch(repo, revision, paths);
  const lines = new Map();
  for (const [index, path] of paths.entries()) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, sources[index]);
    lines.set(path, sources[index].split(/\r?\n/u));
  }
  return lines;
}

async function lintSources(cwd) {
  const { stdout } = await exec(process.execPath, [
    oxlint, '--config', 'config.json', '--format', 'json', '--threads', '2', 'before', 'after',
  ], { cwd, maxBuffer: 32 * 1024 * 1024 }).catch(error => {
    // Exit 1 is also the normal lint result when there are findings.
    if (error.code === 1 && error.stdout) return error;
    throw error;
  });
  return JSON.parse(stdout).diagnostics;
}

function newLocations(before, after) {
  if (!before?.length) return after;
  // Match retained source lines first so that a new occurrence above an old
  // one receives the correct location. Edits to old lines still use the baseline.
  const retained = new Map();
  for (const { sourceLine } of before) retained.set(sourceLine, (retained.get(sourceLine) ?? 0) + 1);
  const unmatched = after.filter(({ sourceLine }) => {
    const count = retained.get(sourceLine);
    if (!count) return true;
    retained.set(sourceLine, count - 1);
    return false;
  });
  const changedOldLines = [...retained.values()].reduce((sum, count) => sum + count, 0);
  return unmatched.slice(changedOldLines);
}

/** Compare unresolved value references in the exact parent and candidate blobs. */
export async function commitMissingNames({ repo, base, tree, paths }) {
  const sources = paths.filter(({ status, path }) => status !== 'D' && !/\.d\.[cm]?ts$/u.test(path)
    && !ignoredSourcePatterns.some(pattern => matchesGlob(path, pattern)));
  if (!sources.length) return [];

  const scratch = mkdtempSync(join(tmpdir(), 'happier-commit-missing-names-'));
  const cleanup = registerCommitIndexScratch(scratch);
  try {
    writeFileSync(join(scratch, 'config.json'), JSON.stringify(oxlintConfig));
    const lines = {
      before: writeSources(repo, base, sources.filter(({ status }) => status !== 'A').map(({ path }) => path), join(scratch, 'before')),
      after: writeSources(repo, tree, sources.map(({ path }) => path), join(scratch, 'after')),
    };
    const uses = { before: new Map(), after: new Map() };
    const unreadableBaseline = new Map();
    for (const row of await lintSources(scratch)) {
      const filename = row.filename.split(sep).join('/');
      const separator = filename.indexOf('/');
      const revision = filename.slice(0, separator);
      const path = filename.slice(separator + 1);
      if (row.code !== 'eslint(no-undef)') {
        if (row.severity !== 'error') continue;
        if (revision !== 'before' || !lines.before.has(path)) {
          throw new Error(`Missing names check could not lint ${row.filename}: ${row.message}`);
        }
        unreadableBaseline.set(path, row.message);
        continue;
      }
      const { line } = row.labels[0].span;
      const key = JSON.stringify([path, row.message]);
      const locations = uses[revision].get(key) ?? [];
      locations.push({ path, line, sourceLine: lines[revision].get(path)[line - 1], message: row.message });
      uses[revision].set(key, locations);
    }
    return [...uses.after].flatMap(([key, locations]) => {
      const { path } = locations[0];
      if (unreadableBaseline.has(path)) {
        throw new Error(`Missing names check could not lint parent of ${path}: ${unreadableBaseline.get(path)}`);
      }
      return newLocations(uses.before.get(key), locations)
        .map(({ line, message }) => `${path}:${line}: ${message}`);
    }).sort();
  } finally {
    cleanup();
  }
}
