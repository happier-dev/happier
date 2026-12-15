#!/usr/bin/env node

// Named release check for the 2026-10-31 owner ruling (.project/OWNER-RULINGS.md):
// unreleased 0.3 server migrations are consolidated into a minimal set on top of
// the 0.2 release baseline before any 0.3 build is published, the alpha included,
// and migrations released in 0.2 are never changed.

import { appendFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// D412 accepts the SQLite directive and MySQL backfill splits and PostgreSQL enum boundaries.
const INITIAL_CONSOLIDATION_LIMITS = new Map([
  ['apps/server/prisma/migrations', 8],
  ['apps/server/prisma/sqlite/migrations', 3],
  ['apps/server/prisma/mysql/migrations', 2],
]);
export const SERVER_MIGRATION_DIRECTORIES = Object.freeze([...INITIAL_CONSOLIDATION_LIMITS.keys()]);

const SERVER_PACKAGE_JSON = 'apps/server/package.json';
const BASELINE_TAG = /^server-v0\.2\.(0|[1-9]\d*)$/u;
const RULE =
  'releases from 0.3 on must fit the approved consolidation limits after the 0.2 release baseline, ' +
  'and 0.2 migrations are never changed';

function git(repoRoot, args) {
  const result = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `[server-migration-consolidation] git ${args.join(' ')} failed with exit ${result.status}: ` +
      String(result.stderr || result.stdout).trim(),
    );
  }
  return String(result.stdout);
}

/** True when the version is 0.3 or later (prereleases included). */
export function requiresConsolidatedMigrations(version) {
  const match = /^(\d+)\.(\d+)\.\d+(?:[-+].*)?$/u.exec(String(version ?? '').trim());
  if (!match) throw new Error(`[server-migration-consolidation] unreadable server version: ${version}`);
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > 0 || minor >= 3;
}

export function resolveBaselineTag(tags) {
  const releases = tags
    .map((tag) => ({ tag, match: BASELINE_TAG.exec(tag) }))
    .filter(({ match }) => match)
    .sort((left, right) => Number(right.match[1]) - Number(left.match[1]));
  if (releases.length === 0) {
    throw new Error(
      '[server-migration-consolidation] no stable server-v0.2.<patch> tag is available; ' +
      'fetch release tags before running this check',
    );
  }
  return releases[0].tag;
}

function readMigrationFolders(repoRoot, ref, directory) {
  const folders = new Map();
  for (const line of git(repoRoot, ['ls-tree', `${ref}^{commit}`, '--', `${directory}/`]).split('\n')) {
    const match = /^\d+ tree ([0-9a-f]+)\t(.+)$/u.exec(line);
    if (match) folders.set(match[2].slice(directory.length + 1), match[1]);
  }
  return folders;
}

/**
 * @param {{ baseline: Map<string, Map<string, string>>, candidate: Map<string, Map<string, string>> }} folders
 *   directory -> (migration folder name -> Git tree id)
 */
export function evaluateServerMigrationConsolidation({ baselineTag, folders }) {
  const violations = [];
  const added = {};
  for (const directory of SERVER_MIGRATION_DIRECTORIES) {
    const baseline = folders.baseline.get(directory) ?? new Map();
    const candidate = folders.candidate.get(directory) ?? new Map();
    const changed = [...baseline].filter(([name, tree]) => candidate.get(name) !== tree).map(([name]) => name);
    const newFolders = [...candidate.keys()].filter((name) => !baseline.has(name)).sort();
    added[directory] = newFolders;
    if (changed.length > 0) {
      violations.push(
        `${directory}: ${changed.length} migration(s) released in ${baselineTag} changed or removed: ${changed.join(', ')}`,
      );
    }
    const limit = INITIAL_CONSOLIDATION_LIMITS.get(directory);
    if (newFolders.length > limit) {
      violations.push(
        `${directory}: ${newFolders.length} migrations added after ${baselineTag} (maximum ${limit}): ${newFolders.join(', ')}`,
      );
    }
  }
  if (violations.length > 0) {
    throw new Error(
      `[server-migration-consolidation] refused: ${RULE}.\n${violations.map((line) => `- ${line}`).join('\n')}`,
    );
  }
  return { status: 'consolidated', baselineTag, added };
}

function takeArg(argv, name, defaultValue = '') {
  const direct = argv.find((arg) => arg.startsWith(`${name}=`));
  if (direct) return direct.slice(name.length + 1).trim();
  const index = argv.indexOf(name);
  return index >= 0 ? String(argv[index + 1] ?? '').trim() : defaultValue;
}

function renderSummary(lines) {
  return ['### Server migration consolidation (0.3 release check)', '', ...lines, ''].join('\n') + '\n';
}

export async function runServerMigrationConsolidationAdmission(argv = process.argv.slice(2)) {
  const repoRoot = resolve(takeArg(argv, '--repo-root', '.'));
  const candidateRef = takeArg(argv, '--candidate-ref', 'HEAD');
  const summaryFile = takeArg(argv, '--summary-file');
  const version = JSON.parse(git(repoRoot, ['show', `${candidateRef}:${SERVER_PACKAGE_JSON}`])).version;
  const emit = async (summary) => {
    process.stdout.write(summary);
    if (summaryFile) await appendFile(summaryFile, summary, 'utf8');
  };

  if (!requiresConsolidatedMigrations(version)) {
    await emit(renderSummary([`- server version: \`${version}\``, '- status: `not-applicable`']));
    return { status: 'not-applicable', version };
  }

  const baselineTag = resolveBaselineTag(git(repoRoot, ['tag', '--list', 'server-v0.2.*']).split('\n'));
  const folders = { baseline: new Map(), candidate: new Map() };
  for (const directory of SERVER_MIGRATION_DIRECTORIES) {
    folders.baseline.set(directory, readMigrationFolders(repoRoot, baselineTag, directory));
    folders.candidate.set(directory, readMigrationFolders(repoRoot, candidateRef, directory));
  }
  const result = evaluateServerMigrationConsolidation({ baselineTag, folders });
  await emit(renderSummary([
    `- server version: \`${version}\``,
    `- 0.2 baseline: \`${baselineTag}\``,
    '- status: `consolidated`',
    ...SERVER_MIGRATION_DIRECTORIES.map(
      (directory) => `- ${directory}: ${result.added[directory].join(', ') || 'no new migration'}`,
    ),
  ]));
  return { ...result, version };
}

const invokedAsMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedAsMain) {
  runServerMigrationConsolidationAdmission().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
