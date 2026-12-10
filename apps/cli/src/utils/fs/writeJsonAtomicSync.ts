import { randomUUID } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { readdir, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { renameForPublicationSync } from './renameForPublicationSync';

function bestEffortChmod0600Sync(path: string): void {
  if (process.platform === 'win32') return;
  try {
    chmodSync(path, 0o600);
  } catch {
    // best-effort
  }
}

function isAtomicWriteTempFileName(fileName: string, path: string): boolean {
  const tempPrefix = `${basename(path)}.tmp`;
  return fileName === tempPrefix || fileName.startsWith(`${tempPrefix}-`);
}

function resolveAtomicWriteTempPath(path: string): string {
  return join(dirname(path), `${basename(path)}.tmp-${process.pid}-${randomUUID()}`);
}

function isUnchangedPrivateRegularFileSync(path: string, serialized: string): boolean {
  try {
    const info = lstatSync(path);
    if (!info.isFile()) return false;
    if (process.platform !== 'win32' && (info.mode & 0o077) !== 0) return false;
    if (info.size !== Buffer.byteLength(serialized, 'utf-8')) return false;
    return readFileSync(path, 'utf-8') === serialized;
  } catch {
    return false;
  }
}

export function writeJsonAtomicSync(path: string, value: unknown): void {
  const serialized = JSON.stringify(value, null, 2);
  if (isUnchangedPrivateRegularFileSync(path, serialized)) return;
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const tmpPath = resolveAtomicWriteTempPath(path);
  try {
    writeFileSync(tmpPath, serialized, { encoding: 'utf-8', mode: 0o600 });
    bestEffortChmod0600Sync(tmpPath);
    renameForPublicationSync(tmpPath, path, {
      retryableCodes: new Set(['EACCES', 'EBUSY', 'EPERM', 'EEXIST']),
    });
    bestEffortChmod0600Sync(path);
  } catch (error) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }
}

export function cleanupAtomicWriteTempFilesSync(path: string): void {
  const dir = dirname(path);
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !isAtomicWriteTempFileName(entry.name, path)) {
      continue;
    }
    try {
      unlinkSync(join(dir, entry.name));
    } catch {
      // best-effort
    }
  }
}

export async function cleanupAtomicWriteTempFiles(path: string): Promise<void> {
  const dir = dirname(path);
  let entries: Dirent<string>[];
  try {
    entries = await readdir(dir, { encoding: 'utf8', withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !isAtomicWriteTempFileName(entry.name, path)) {
      continue;
    }
    await unlink(join(dir, entry.name)).catch(() => {});
  }
}
