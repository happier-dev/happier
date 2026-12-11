import { constants } from 'node:fs';
import { lstat, open, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { ensureProtectedLocalStateFileParentDirectory, verifyProtectedLocalStatePath, writeProtectedLocalStateFileAtomic } from '@/utils/fs/protectedLocalState';

function isCanonicalRelativeCredentialPath(path: string): boolean {
  return path.length > 0
    && path === path.trim()
    && !isAbsolute(path)
    && !path.includes('\\')
    && !/^[A-Za-z]:/u.test(path)
    && path.split('/').every((segment) => (
      segment.length > 0 && segment !== '.' && segment !== '..'
    ));
}

function declaredNativeHomeFiles(input: Readonly<{ targetRoot: string; declaredSecretEntries: readonly string[] }>) {
  const paths = new Map<string, string>();
  for (const entry of input.declaredSecretEntries) {
    if (!isCanonicalRelativeCredentialPath(entry) || paths.has(entry)) {
      throw new Error('connected_service_native_home_secret_entry_invalid');
    }
    paths.set(entry, resolve(input.targetRoot, entry));
  }
  return paths;
}

/** Revocation removes declared secrets without discarding retained native history. */
export async function removeConnectedServiceNativeHomeCredentials(input: Readonly<{
  targetRoot: string;
  declaredSecretEntries: readonly string[];
}>): Promise<void> {
  await Promise.all(
    Array.from(declaredNativeHomeFiles(input).values(), (path) => rm(path, { recursive: true, force: true })),
  );
}

/** Snapshot only this prepared home's declared files; no source-home or arbitrary-path reads. */
export async function readConnectedServiceNativeHomeCredentialFiles(input: Readonly<{
  targetRoot: string;
  declaredSecretEntries: readonly string[];
}>): Promise<Readonly<Record<string, Uint8Array>>> {
  const entries = await Promise.all(
    Array.from(declaredNativeHomeFiles(input).entries(), async ([fileId, path]): Promise<readonly [string, Uint8Array] | null> => {
      try {
        let parent = input.targetRoot;
        for (const segment of fileId.split('/').slice(0, -1)) {
          parent = join(parent, segment);
          const stats = await lstat(parent);
          if (stats.isSymbolicLink() || !stats.isDirectory()) {
            throw new Error('connected_service_native_home_credential_path_unsafe');
          }
        }
        const stats = await lstat(path);
        if (stats.isSymbolicLink()) {
          throw new Error('connected_service_native_home_credential_path_unsafe');
        }
        // Secret declarations can also name credential-store directories (e.g. Codex accounts).
        // Only declared files are callback inputs; never traverse credential directories.
        if (stats.isDirectory()) return null;
        if (!stats.isFile()) throw new Error('connected_service_native_home_credential_path_unsafe');
        const file = await open(path, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW));
        try {
          return [fileId, await file.readFile()] as const;
        } finally {
          await file.close();
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return null;
      }
    }),
  );
  const files: Record<string, Uint8Array> = Object.create(null);
  for (const entry of entries) {
    if (entry) files[entry[0]] = entry[1];
  }
  return Object.freeze(files);
}

/**
 * Publishes producer-returned opaque credential bytes at their declared native-home paths.
 * The caller owns the already-private, lifecycle-scoped root and its exact cleanup.
 */
export async function materializeConnectedServiceNativeHomeCredentials(input: Readonly<{
  targetRoot: string;
  declaredSecretEntries: readonly string[];
  files: Readonly<Record<string, Uint8Array>>;
  /** Snapshot read after configuration preparation by the serialized home owner. */
  existingFiles?: Readonly<Record<string, Uint8Array>>;
}>): Promise<void> {
  const targetRoot = resolve(input.targetRoot);
  const declaredEntries = declaredNativeHomeFiles(input);
  const existingFiles: Readonly<Record<string, Uint8Array>> = Object.keys(input.files).length === 0 ? {} : input.existingFiles
    ?? await readConnectedServiceNativeHomeCredentialFiles(input);

  const validatedEntries: Array<Readonly<{ fileId: string; contents: Uint8Array; path: string }>> = [];
  for (const [fileId, contents] of Object.entries(input.files)) {
    if (!declaredEntries.has(fileId) || !isCanonicalRelativeCredentialPath(fileId)) {
      throw new Error('connected_service_native_home_credential_file_undeclared');
    }
    const path = resolve(join(targetRoot, fileId));
    const relativePath = relative(targetRoot, path);
    if (
      relativePath.length === 0
      || relativePath.startsWith('..')
      || isAbsolute(relativePath)
    ) {
      throw new Error('connected_service_native_home_credential_path_unsafe');
    }
    validatedEntries.push({ fileId, contents, path });
  }
  const unchangedEntries: Array<Readonly<{ index: number; path: string }>> = [];
  const needsWrite = new Array<boolean>(validatedEntries.length).fill(false);
  for (let index = 0; index < validatedEntries.length; index += 1) {
    const entry = validatedEntries[index]!;
    const existing = existingFiles[entry.fileId];
    if (existing && Buffer.from(existing).equals(entry.contents)) {
      unchangedEntries.push({ index, path: entry.path });
    } else {
      needsWrite[index] = true;
    }
  }
  if (unchangedEntries.length > 0) {
    const ensuredParentDirs = new Map<string, Promise<void>>();
    const ensureParentDirOnce = (parentDir: string): Promise<void> => {
      let pending = ensuredParentDirs.get(parentDir);
      if (!pending) {
        pending = ensureProtectedLocalStateFileParentDirectory(parentDir);
        ensuredParentDirs.set(parentDir, pending);
      }
      return pending;
    };
    const verifiedResults = await Promise.all(unchangedEntries.map(async ({ path }) => {
      try {
        await ensureParentDirOnce(dirname(path));
        await verifyProtectedLocalStatePath(path, 'file');
        return true;
      } catch {
        // The existing writer repairs missing/private-mode drift and rejects unsafe identities.
        return false;
      }
    }));
    for (let i = 0; i < unchangedEntries.length; i += 1) {
      if (!verifiedResults[i]) {
        needsWrite[unchangedEntries[i]!.index] = true;
      }
    }
  }
  // Atomic writes execute sequentially to avoid ext4 directory/fsync lock contention
  // while preserving deterministic validated input order.
  for (let index = 0; index < validatedEntries.length; index += 1) {
    if (!needsWrite[index]) continue;
    const entry = validatedEntries[index]!;
    await writeProtectedLocalStateFileAtomic(entry.path, entry.contents, { authority: 'owned' });
  }
}
