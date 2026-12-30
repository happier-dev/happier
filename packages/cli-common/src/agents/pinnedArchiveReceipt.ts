import { createHash } from 'node:crypto';
import { constants as fsConstants, createReadStream } from 'node:fs';
import { access, readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { z } from 'zod/mini';

import { resolveManagedToolsRoot } from './managedToolsRoot.js';
import { readManagedAcpInstallNamespace } from './managedAcpInstallIdentity.js';

/**
 * The read side of a managed pinned-archive installation: its receipt and verified executable.
 * The CLI installs these; the CLI and the Home both find what was installed through this owner.
 */
export const PINNED_ARCHIVE_MANAGED_VERSION_FILENAME = '.happier-managed-version';
export const PINNED_ARCHIVE_MANAGED_EXECUTABLE_DIGEST_FILENAME = '.happier-managed-executable-sha256';

type Env = Readonly<Record<string, string | undefined>>;

export function resolvePinnedArchiveInstallRoot(installId: string, env: Env = process.env): string {
  return join(resolveManagedToolsRoot(env), installId);
}

export function resolvePinnedArchiveCurrentRoot(installId: string, env: Env = process.env): string {
  return join(resolvePinnedArchiveInstallRoot(installId, env), 'current');
}

export const PinnedArchiveManagedDefinitionReceiptSchema = z.strictObject({
  version: z.string().check(z.minLength(1)),
  definitionId: z.string().check(z.trim(), z.minLength(1)),
  title: z.string().check(z.trim(), z.minLength(1)),
  kind: z.literal('archive'),
  sha256: z.optional(z.nullable(z.string().check(z.regex(/^[a-f0-9]{64}$/)))),
});
const PinnedArchiveManagedDefinitionStoredReceiptSchema = (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: undefined }) as z.ZodMiniObject<T['shape'], z.core.$strip>)(PinnedArchiveManagedDefinitionReceiptSchema);

export const ArchiveReleaseReceiptSchema = z.strictObject({
  version: z.string().check(z.minLength(1)),
  kind: z.literal('archiveRelease'),
  archiveIntegrityDigest: z.string().check(z.regex(/^sha256:[0-9a-f]{64}$/)),
});

export type PinnedArchiveManagedVersion =
  | Readonly<{ version: string; kind?: undefined; definitionId?: undefined; title?: undefined }>
  | Readonly<z.infer<typeof PinnedArchiveManagedDefinitionReceiptSchema> & { accountNamespace?: string }>
  | Readonly<z.infer<typeof ArchiveReleaseReceiptSchema> & { definitionId?: undefined; title?: undefined }>;

export async function readPinnedArchiveManagedVersion(params: Readonly<{
  installId: string;
  env?: Env;
}>): Promise<PinnedArchiveManagedVersion | null> {
  try {
    const stored = await readFile(join(resolvePinnedArchiveCurrentRoot(params.installId, params.env), PINNED_ARCHIVE_MANAGED_VERSION_FILENAME), 'utf8');
    if (!stored) return null;
    const managedAcp = params.installId.startsWith('dep.acp.');
    // Built-in artifacts can still write their plain version.
    if (!stored.trimStart().startsWith('{')) return managedAcp ? null : { version: stored };
    const decoded: unknown = JSON.parse(stored);
    const parsed = PinnedArchiveManagedDefinitionStoredReceiptSchema.safeParse(decoded);
    if (parsed.success) {
      if (!managedAcp) return parsed.data;
      const { definitionId, version, sha256 } = parsed.data;
      const accountNamespace = readManagedAcpInstallNamespace(params.installId.slice(4), definitionId, version, sha256);
      return accountNamespace ? { ...parsed.data, accountNamespace } : null;
    }
    if (managedAcp) return null;
    const release = ArchiveReleaseReceiptSchema.safeParse(decoded);
    return release.success ? release.data : null;
  } catch {
    return null;
  }
}

/** Replacement guards observe physical current bytes, including an older pin or damaged receipt. */
export async function hasPinnedArchiveManagedInstall(params: Readonly<{ installId: string; env?: Env }>): Promise<boolean> {
  try { await access(resolvePinnedArchiveCurrentRoot(params.installId, params.env)); return true; }
  catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function computePinnedArchiveFileSha256Hex(path: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal })) {
    signal?.throwIfAborted();
    hash.update(chunk);
  }
  return hash.digest('hex');
}

export function safePinnedArchiveExecutablePath(root: string, executableSubpath: string): string | null {
  if (isAbsolute(executableSubpath)) return null;
  const candidate = join(root, executableSubpath);
  const fromRoot = relative(root, candidate);
  if (!fromRoot || fromRoot === '..' || fromRoot.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || isAbsolute(fromRoot)) {
    return null;
  }
  return candidate;
}

/**
 * The last check of each executable, by the file it read. These files reach hundreds of megabytes and are looked up
 * several times per launch (a 356 MB CLI was read four times), so an unchanged file is not read again.
 */
const checkedExecutables = new Map<string, Readonly<{ file: string; matches: Promise<boolean> }>>();

async function matchesDigest(path: string, digest: string): Promise<boolean> {
  const { dev, ino, size, mtimeNs, ctimeNs } = await stat(path, { bigint: true });
  const file = [dev, ino, size, mtimeNs, ctimeNs, digest].join(':');
  const checked = checkedExecutables.get(path);
  if (checked?.file === file) return checked.matches;
  const matches = computePinnedArchiveFileSha256Hex(path).then(actual => `sha256:${actual}` === digest);
  const entry = { file, matches };
  checkedExecutables.set(path, entry);
  matches.catch(() => { if (checkedExecutables.get(path) === entry) checkedExecutables.delete(path); });
  return matches;
}

export async function resolveInstalledPinnedArchiveExecutable(params: Readonly<{
  installId: string;
  executableSubpath: string;
  version?: string;
  platform?: NodeJS.Platform | string;
  env?: Env;
}>): Promise<string | null> {
  if (params.version) {
    const installedVersion = await readPinnedArchiveManagedVersion(params);
    if (installedVersion?.version !== params.version) return null;
  }
  const currentRoot = resolvePinnedArchiveCurrentRoot(params.installId, params.env);
  const candidate = safePinnedArchiveExecutablePath(currentRoot, params.executableSubpath);
  if (!candidate) return null;
  try {
    await access(candidate, (params.platform ?? process.platform) === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
  } catch {
    return null;
  }
  try {
    const storedDigest = (await readFile(join(currentRoot, PINNED_ARCHIVE_MANAGED_EXECUTABLE_DIGEST_FILENAME), 'utf8')).trim();
    if (!/^sha256:[0-9a-f]{64}$/i.test(storedDigest)) return null;
    return await matchesDigest(candidate, storedDigest.toLowerCase()) ? candidate : null;
  } catch {
    return null;
  }
}
