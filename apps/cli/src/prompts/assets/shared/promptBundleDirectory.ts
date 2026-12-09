import { computePromptBundleDigestV1 } from '@happier-dev/protocol/prompts/library/promptLibraryDigests';
import { isUtf8 } from 'node:buffer';
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync, type Stats } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';

import type {
  PromptBundleBodyV1,
  PromptBundleEntryV1,
} from '@happier-dev/protocol';

import { configuration } from '@/configuration';

type CollectedPromptBundleEntry = Readonly<{
  entry: PromptBundleEntryV1;
  createdAtMs: number;
  updatedAtMs: number;
}>;

const PROMPT_BUNDLE_BODY_OVERHEAD_BYTES = 8 * 1024;
const PROMPT_BUNDLE_ENTRY_OVERHEAD_BASE_BYTES = 256;
const PROMPT_BUNDLE_ENTRY_PATH_OVERHEAD_PER_CHAR_BYTES = 6;

function assertNoSymlink(path: string): Stats {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) {
    throw new Error(`symlinks are not supported: ${path}`);
  }
  return stat;
}

function resolvePromptTransferMaxBytes(maxBytes?: number | null): number {
  const raw = typeof maxBytes === 'number' ? maxBytes : Number(maxBytes);
  if (Number.isFinite(raw)) {
    const normalized = Math.floor(raw);
    if (normalized > 0) return normalized;
  }
  return configuration.promptTransferJsonMaxBytes;
}

function estimateBase64LengthBytes(rawBytes: number): number {
  if (!Number.isFinite(rawBytes) || rawBytes <= 0) return 0;
  return 4 * Math.ceil(rawBytes / 3);
}

function detectPromptBundleContentKind(buffer: Buffer): PromptBundleEntryV1['contentKind'] {
  return isUtf8(buffer) ? 'utf8' : 'binary';
}

function collectPromptBundleEntryMetadata(rootDirectory: string, maxPayloadBytes: number): CollectedPromptBundleEntry[] {
  const output: CollectedPromptBundleEntry[] = [];
  assertNoSymlink(rootDirectory);
  const stack = [rootDirectory];
  let remainingBytes = Math.max(0, Math.floor(maxPayloadBytes) - PROMPT_BUNDLE_BODY_OVERHEAD_BYTES);

  while (stack.length > 0) {
    const current = stack.pop()!;
    const dirents = readdirSync(current, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name));
    for (const dirent of dirents) {
      const absolutePath = join(current, dirent.name);
      const stat = assertNoSymlink(absolutePath);
      if (stat.isDirectory()) {
        stack.push(absolutePath);
        continue;
      }
      if (!stat.isFile()) continue;

      const relativePath = relative(rootDirectory, absolutePath).split(sep).join('/');
      const base64Bytes = estimateBase64LengthBytes(stat.size);
      const pathOverheadBytes = PROMPT_BUNDLE_ENTRY_OVERHEAD_BASE_BYTES
        + (PROMPT_BUNDLE_ENTRY_PATH_OVERHEAD_PER_CHAR_BYTES * relativePath.length);
      if (base64Bytes + pathOverheadBytes > remainingBytes) {
        throw new Error('Prompt transfer payload exceeds size limit');
      }
      remainingBytes -= base64Bytes + pathOverheadBytes;

      const buffer = readFileSync(absolutePath);

      output.push({
        entry: {
          path: relativePath,
          contentBase64: buffer.toString('base64'),
          contentKind: detectPromptBundleContentKind(buffer),
          unixMode: stat.mode & 0o7777,
        },
        createdAtMs: Math.max(0, Math.trunc(Number.isFinite(stat.birthtimeMs) ? stat.birthtimeMs : stat.mtimeMs)),
        updatedAtMs: Math.max(0, Math.trunc(stat.mtimeMs)),
      });
    }
  }

  return output.sort((left, right) => left.entry.path.localeCompare(right.entry.path));
}

function orderPromptBundleEntries(
  entries: readonly PromptBundleEntryV1[],
  preferredFirstPath?: string | null,
): PromptBundleEntryV1[] {
  const preferredPath = typeof preferredFirstPath === 'string' ? preferredFirstPath.trim() : '';
  if (!preferredPath) return [...entries];

  const preferred = entries.filter((entry) => entry.path === preferredPath);
  const remaining = entries.filter((entry) => entry.path !== preferredPath);
  return [...preferred, ...remaining];
}

export function collectPromptBundleDirectoryEntries(rootDirectory: string): PromptBundleEntryV1[] {
  return collectPromptBundleEntryMetadata(rootDirectory, configuration.promptTransferJsonMaxBytes).map((item) => item.entry);
}

async function assertNoSymlinkAsync(path: string): Promise<Stats> {
  const stat = await lstat(path);
  if (stat.isSymbolicLink()) {
    throw new Error(`symlinks are not supported: ${path}`);
  }
  return stat;
}

async function collectPromptBundleEntryMetadataAsync(
  rootDirectory: string,
  maxPayloadBytes: number,
  preloadedFiles?: ReadonlyMap<string, Buffer>,
): Promise<CollectedPromptBundleEntry[]> {
  const output: CollectedPromptBundleEntry[] = [];
  await assertNoSymlinkAsync(rootDirectory);
  const stack = [rootDirectory];
  let remainingBytes = Math.max(0, Math.floor(maxPayloadBytes) - PROMPT_BUNDLE_BODY_OVERHEAD_BYTES);

  while (stack.length > 0) {
    const current = stack.pop()!;
    const dirents = (await readdir(current, { withFileTypes: true })).sort((left, right) => left.name.localeCompare(right.name));
    const stats = await Promise.all(dirents.map(async dirent => {
      const absolutePath = join(current, dirent.name);
      return { absolutePath, stat: await assertNoSymlinkAsync(absolutePath) };
    }));
    const fileCandidates: Array<{ absolutePath: string; relativePath: string; stat: Stats }> = [];
    for (const { absolutePath, stat } of stats) {
      if (stat.isDirectory()) {
        stack.push(absolutePath);
        continue;
      }
      if (!stat.isFile()) continue;
      const relativePath = relative(rootDirectory, absolutePath).split(sep).join('/');
      const base64Bytes = estimateBase64LengthBytes(stat.size);
      const pathOverheadBytes = PROMPT_BUNDLE_ENTRY_OVERHEAD_BASE_BYTES
        + (PROMPT_BUNDLE_ENTRY_PATH_OVERHEAD_PER_CHAR_BYTES * relativePath.length);
      if (base64Bytes + pathOverheadBytes > remainingBytes) {
        throw new Error('Prompt transfer payload exceeds size limit');
      }
      remainingBytes -= base64Bytes + pathOverheadBytes;
      fileCandidates.push({ absolutePath, relativePath, stat });
    }
    const buffers = await Promise.all(fileCandidates.map(({ absolutePath, relativePath }) =>
      preloadedFiles?.get(relativePath) ?? readFile(absolutePath),
    ));
    for (let i = 0; i < fileCandidates.length; i += 1) {
      const { relativePath, stat } = fileCandidates[i]!;
      const buffer = buffers[i]!;
      output.push({
        entry: {
          path: relativePath,
          contentBase64: buffer.toString('base64'),
          contentKind: detectPromptBundleContentKind(buffer),
          unixMode: stat.mode & 0o7777,
        },
        createdAtMs: Math.max(0, Math.trunc(Number.isFinite(stat.birthtimeMs) ? stat.birthtimeMs : stat.mtimeMs)),
        updatedAtMs: Math.max(0, Math.trunc(stat.mtimeMs)),
      });
    }
  }

  return output.sort((left, right) => left.entry.path.localeCompare(right.entry.path));
}

function finalizePromptBundleBody(
  collected: readonly CollectedPromptBundleEntry[],
  preferredFirstPath?: string | null,
): PromptBundleBodyV1 {
  let createdAtMs = 0;
  let updatedAtMs = 0;
  if (collected.length > 0) {
    createdAtMs = collected[0]!.createdAtMs;
    updatedAtMs = collected[0]!.updatedAtMs;
    for (let i = 1; i < collected.length; i += 1) {
      const item = collected[i]!;
      if (item.createdAtMs < createdAtMs) createdAtMs = item.createdAtMs;
      if (item.updatedAtMs > updatedAtMs) updatedAtMs = item.updatedAtMs;
    }
  }

  return {
    v: 1,
    entries: orderPromptBundleEntries(
      collected.map((item) => item.entry),
      preferredFirstPath ?? null,
    ),
    createdAtMs,
    updatedAtMs,
  };
}

export function buildPromptBundleBodyFromDirectory(params: Readonly<{
  rootDirectory: string;
  preferredFirstPath?: string | null;
  maxPayloadBytes?: number | null;
}>): PromptBundleBodyV1 {
  const collected = collectPromptBundleEntryMetadata(
    params.rootDirectory,
    resolvePromptTransferMaxBytes(params.maxPayloadBytes ?? null),
  );
  return finalizePromptBundleBody(collected, params.preferredFirstPath ?? null);
}

/** Async non-blocking bundle reader for daemon discovery; reuses any preloaded file bytes (e.g. SKILL.md). */
export async function buildPromptBundleBodyFromDirectoryAsync(params: Readonly<{
  rootDirectory: string;
  preferredFirstPath?: string | null;
  maxPayloadBytes?: number | null;
  preloadedFiles?: ReadonlyMap<string, Buffer>;
}>): Promise<PromptBundleBodyV1> {
  const collected = await collectPromptBundleEntryMetadataAsync(
    params.rootDirectory,
    resolvePromptTransferMaxBytes(params.maxPayloadBytes ?? null),
    params.preloadedFiles,
  );
  return finalizePromptBundleBody(collected, params.preferredFirstPath ?? null);
}

export function computePromptBundleDigest(bundleBody: PromptBundleBodyV1): string {
  return computePromptBundleDigestV1(bundleBody);
}

export function materializePromptBundleBodyToDirectory(params: Readonly<{
  rootDirectory: string;
  bundleBody: PromptBundleBodyV1;
}>): void {
  for (const entry of params.bundleBody.entries) {
    const absolutePath = join(params.rootDirectory, entry.path.split('/').join(sep));
    mkdirSync(dirname(absolutePath), { recursive: true });
    writeFileSync(absolutePath, Buffer.from(entry.contentBase64, 'base64'));
    if (typeof entry.unixMode === 'number') {
      chmodSync(absolutePath, entry.unixMode);
    }
  }
}
