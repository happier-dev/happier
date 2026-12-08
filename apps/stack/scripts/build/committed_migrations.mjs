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
  for (const root of MIGRATION_CATALOG_PATHS) {
    const entries = await readdir(join(repoDir, root), { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const entry of entries.filter(entry => entry.isDirectory())) {
      const folder = `${root}/${entry.name}`;
      const expected = expectedByFolder.get(folder) ?? [];
      let reason = expected.length ? null : 'untracked';
      const actual = [];
      const walk = async directory => {
        for (const child of await readdir(join(repoDir, directory), { withFileTypes: true })) {
          const path = `${directory}/${child.name}`;
          if (child.isDirectory()) await walk(path);
          else actual.push(path);
        }
      };
      await walk(folder);
      if (!reason && (expected.length !== actual.length || actual.some(path => !tree[path]))) reason = 'modified';
      if (!reason) for (const path of expected) {
        if (tree[path].mode === '120000' || gitBlobId(await readFile(join(repoDir, path))) !== tree[path].id) {
          reason = 'modified'; break;
        }
      }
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
  if (await readFile(path, 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; }) === bytes) return;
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
  for (const path of [...files, ...Object.keys(selection.tree)]) {
    const folder = migrationFolder(path);
    if (folder) folders.set(folder, [...(folders.get(folder) ?? []), path]);
  }
  const present = new Set(files);
  const allowed = new Set(selection.allowedFolders);
  const excluded = new Set(selection.excluded.map(({ folder }) => folder));
  for (const exclusion of selection.excluded) {
    console.error(`HSTACK_MIGRATION_UNCOMMITTED_EXCLUDED ${JSON.stringify({ ...exclusion, revision: selection.revision })}`);
    await rm(join(captureDir, exclusion.folder), { recursive: true, force: true });
  }
  for (const [folder, paths] of folders) {
    if (excluded.has(folder)) continue;
    if (!paths.some(path => present.has(path))) continue;
    const tracked = paths.some(path => selection.tree[path]);
    let reason = tracked ? null : 'untracked';
    if (!reason && !allowed.has(folder)) reason = 'modified';
    if (tracked) for (const path of new Set(paths)) {
      const entry = selection.tree[path];
      if (!entry || !present.has(path) || entry.mode === '120000'
        || gitBlobId(await readFile(join(captureDir, path))) !== entry.id) { reason = 'modified'; break; }
    }
    if (!reason) continue;
    excluded.add(folder);
    await rm(join(captureDir, folder), { recursive: true, force: true });
    console.error(`HSTACK_MIGRATION_UNCOMMITTED_EXCLUDED ${JSON.stringify({ folder, reason, revision: selection.revision })}`);
  }
  return files.filter(path => !excluded.has(migrationFolder(path)));
}
