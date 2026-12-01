import { readFileSync, statSync, type Stats } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';

export type SettingsFileSnapshot = Readonly<{ raw: unknown }>;

type SettingsFileRevision = Readonly<{ path: string; stats: Stats }>;

let cached: (SettingsFileRevision & { snapshot: SettingsFileSnapshot }) | undefined;
let pending: (SettingsFileRevision & { read: Promise<SettingsFileSnapshot> }) | undefined;

function matches(revision: SettingsFileRevision | undefined, path: string, stats: Stats): boolean {
  return revision?.path === path && revision.stats.dev === stats.dev && revision.stats.ino === stats.ino
    && revision.stats.size === stats.size && revision.stats.mtimeMs === stats.mtimeMs && revision.stats.ctimeMs === stats.ctimeMs;
}

function parseSettingsFile(path: string, stats: Stats, content: string, stillCurrent: boolean): SettingsFileSnapshot {
  if (stillCurrent && matches(cached, path, stats) && cached) return cached.snapshot;
  const snapshot = { raw: JSON.parse(content) };
  if (stillCurrent) cached = { path, stats, snapshot };
  return snapshot;
}

export function readSettingsFileSnapshotSync(path: string): SettingsFileSnapshot {
  const stats = statSync(path);
  if (!stats.isFile()) throw new TypeError('Expected settings file');
  if (matches(cached, path, stats) && cached) return cached.snapshot;
  const content = readFileSync(path, 'utf8');
  return parseSettingsFile(path, stats, content, matches({ path, stats }, path, statSync(path)));
}

export async function readSettingsFileSnapshot(path: string): Promise<SettingsFileSnapshot> {
  const stats = await stat(path);
  if (!stats.isFile()) throw new TypeError('Expected settings file');
  if (matches(cached, path, stats) && cached) return cached.snapshot;
  if (matches(pending, path, stats) && pending) return pending.read;
  const read = (async () => {
    const content = await readFile(path, 'utf8');
    const current = await stat(path);
    return parseSettingsFile(path, stats, content, matches({ path, stats }, path, current));
  })();
  pending = { path, stats, read };
  try {
    return await read;
  } finally {
    if (pending?.read === read) pending = undefined;
  }
}
