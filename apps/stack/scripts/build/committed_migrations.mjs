import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { gitBlobId } from './source_revision.mjs';

// The controller publishes this capture descriptor through the existing source
// mirror. Workers consume its decision; their mirrors have no authoritative Git.
export const COMMITTED_MIGRATIONS_DESCRIPTOR = 'apps/server/committed-migrations.capture.json';
export const MIGRATION_CATALOG_PATHS = ['apps/server/prisma/migrations', 'apps/server/prisma/mysql/migrations', 'apps/server/prisma/sqlite/migrations'];
const git = promisify(execFile);
const migrationFolder = path => path.match(/^(apps\/server\/prisma\/(?:mysql\/|sqlite\/)?migrations\/[^/]+)\//)?.[1];

export async function readCommittedMigrationSelection({ repoDir }) {
  const { stdout: head } = await git('git', ['-C', repoDir, 'rev-parse', 'HEAD']);
  const revision = head.trim();
  const { stdout } = await git('git', ['-C', repoDir, 'ls-tree', '-r', '-z', revision, '--', ...MIGRATION_CATALOG_PATHS], { maxBuffer: 1 << 30 });
  const tree = {};
  for (const entry of stdout.split('\0').filter(Boolean)) {
    const [header, path] = entry.split('\t');
    const [mode, type, id] = header.split(' ');
    if (type === 'blob' && migrationFolder(path)) tree[path] = { mode, id };
  }
  const allowedFolders = [];
  const excluded = [];
  const expectedByFolder = new Map();
  for (const path of Object.keys(tree)) {
    const folder = migrationFolder(path);
    if (!expectedByFolder.has(folder)) expectedByFolder.set(folder, []);
    expectedByFolder.get(folder).push(path);
  }
  const catalogResults = await Promise.all(MIGRATION_CATALOG_PATHS.map(async root => {
    const entries = await readdir(join(repoDir, root), { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const dirs = entries.filter(entry => entry.isDirectory());
    return await Promise.all(dirs.map(async entry => {
      const folder = `${root}/${entry.name}`;
      const expected = expectedByFolder.get(folder) ?? [];
      let reason = expected.length ? null : 'untracked';
      const actual = [];
      const walk = async directory => {
        const children = await readdir(join(repoDir, directory), { withFileTypes: true });
        await Promise.all(children.map(async child => {
          const path = `${directory}/${child.name}`;
          if (child.isDirectory()) await walk(path);
          else actual.push(path);
        }));
      };
      await walk(folder);
      if (!reason && (expected.length !== actual.length || actual.some(path => !tree[path]))) reason = 'modified';
      if (!reason) {
        if (expected.some(path => tree[path].mode === '120000')) {
          reason = 'modified';
        } else {
          const hashesMatch = await Promise.all(
            expected.map(async path => gitBlobId(await readFile(join(repoDir, path))) === tree[path].id),
          );
          if (hashesMatch.some(matched => !matched)) reason = 'modified';
        }
      }
      return { folder, reason };
    }));
  }));
  for (const entries of catalogResults) {
    for (const { folder, reason } of entries) {
      if (reason) excluded.push({ folder, reason });
      else allowedFolders.push(folder);
    }
  }
  return { revision, tree, allowedFolders, excluded };
}

export async function publishCommittedMigrationSelection({ repoDir, env = process.env }) {
  if (env.HAPPIER_STACK_SOURCE_MIRROR === '1' || !existsSync(join(repoDir, '.git'))) return;
  const selection = await readCommittedMigrationSelection({ repoDir });
  const path = join(repoDir, COMMITTED_MIGRATIONS_DESCRIPTOR);
  const bytes = JSON.stringify(selection);
  const previous = await readFile(path, 'utf8').then(JSON.parse).catch(error => {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    return null;
  });
  // The revision records which commit supplied the selection. Moving HEAD
  // alone must not publish a Prisma input change or invalidate server cutover.
  if (previous && JSON.stringify({ ...previous, revision: selection.revision }) === bytes) return;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.${process.pid}.tmp`, bytes);
  await rename(`${path}.${process.pid}.tmp`, path);
}

export async function resolveCommittedMigrationSelection({ repoDir, env = process.env, required = false }) {
  if (env.HAPPIER_STACK_SOURCE_MIRROR !== '1' && existsSync(join(repoDir, '.git'))) {
    return await readCommittedMigrationSelection({ repoDir });
  } else {
    try { return JSON.parse(await readFile(join(repoDir, COMMITTED_MIGRATIONS_DESCRIPTOR), 'utf8')); }
    catch (error) {
      if (!required && error.code === 'ENOENT') return null; // Non-checkout fixture/artifact.
      throw Object.assign(new Error('Controller migration capture descriptor unavailable', { cause: error }), { code: 'HSTACK_MIGRATION_SELECTION_UNAVAILABLE' });
    }
  }
}

/** Filter captured bytes, never mutate authored SQL. One diagnostic per folder. */
export async function filterCommittedMigrations({ repoDir, captureDir, files, env = process.env }) {
  if (!files.some(path => migrationFolder(path))) return files;
  const mirrored = env.HAPPIER_STACK_SOURCE_MIRROR === '1';
  const selection = await resolveCommittedMigrationSelection({ repoDir: mirrored ? captureDir : repoDir, env, required: mirrored });
  if (!selection) return files;
  const folders = new Map();
  const appendFolderPath = (path) => {
    const folder = migrationFolder(path);
    if (!folder) return;
    let list = folders.get(folder);
    if (!list) {
      list = [];
      folders.set(folder, list);
    }
    list.push(path);
  };
  for (const path of files) appendFolderPath(path);
  for (const path of Object.keys(selection.tree)) appendFolderPath(path);
  const present = new Set(files);
  const allowed = new Set(selection.allowedFolders);
  const excluded = new Set(selection.excluded.map(({ folder }) => folder));
  for (const exclusion of selection.excluded) {
    console.error(`HSTACK_MIGRATION_UNCOMMITTED_EXCLUDED ${JSON.stringify({ ...exclusion, revision: selection.revision })}`);
  }
  await Promise.all(
    selection.excluded.map(exclusion => rm(join(captureDir, exclusion.folder), { recursive: true, force: true })),
  );
  const candidateEntries = [];
  for (const [folder, paths] of folders) {
    if (excluded.has(folder)) continue;
    if (!paths.some(path => present.has(path))) continue;
    candidateEntries.push([folder, paths]);
  }
  const evaluations = await Promise.all(candidateEntries.map(async ([folder, paths]) => {
    const tracked = paths.some(path => selection.tree[path]);
    let reason = tracked ? null : 'untracked';
    if (!reason && !allowed.has(folder)) reason = 'modified';
    if (tracked) {
      const uniquePaths = [...new Set(paths)];
      const missingOrSymlink = uniquePaths.some(path => {
        const entry = selection.tree[path];
        return !entry || !present.has(path) || entry.mode === '120000';
      });
      if (missingOrSymlink) {
        reason = 'modified';
      } else {
        const hashesMatch = await Promise.all(
          uniquePaths.map(async path => gitBlobId(await readFile(join(captureDir, path))) === selection.tree[path].id),
        );
        if (hashesMatch.some(matched => !matched)) reason = 'modified';
      }
    }
    return { folder, reason };
  }));
  const newlyExcluded = evaluations.filter(entry => entry.reason);
  await Promise.all(newlyExcluded.map(({ folder }) => rm(join(captureDir, folder), { recursive: true, force: true })));
  for (const { folder, reason } of newlyExcluded) {
    excluded.add(folder);
    console.error(`HSTACK_MIGRATION_UNCOMMITTED_EXCLUDED ${JSON.stringify({ folder, reason, revision: selection.revision })}`);
  }
  return files.filter(path => !excluded.has(migrationFolder(path)));
}
