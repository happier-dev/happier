import type { Stats } from 'node:fs';
import { lstat, opendir, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import type { JsonlScannerFileSystem } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { isCanonicalAbsolutePathInsideRoot } from '@happier-dev/plugin-sdk/fs';
import { projectExternalSessionCandidateTitle, readSessionInputPromptUserTextV1 } from '@happier-dev/plugin-sdk/sessions/external';

import { ANTIGRAVITY_APP_DATA_DIR } from '../install/cliRuntime.js';
import {
  readAntigravityTranscriptHeadRecord,
  snapshotAntigravityTranscriptSource,
  snapshotAntigravityTranscriptSourceFromStats,
} from './transcript/jsonl.js';
import { mapAntigravityTranscriptRecordToSteps } from './transcript/mapper.js';

export type AntigravityConversationDiscovery =
  | Readonly<{ status: 'found'; conversationId: string }>
  | Readonly<{ status: 'not_found' }>
  | Readonly<{ status: 'ambiguous'; candidates: readonly string[] }>;

function readNonEmptyEnv(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function resolveAntigravityBrainDir(
  env: Readonly<Record<string, string | undefined>> = {},
  nativeProfile?: string | null,
): string {
  const home = readNonEmptyEnv(env.HOME)
    ?? readNonEmptyEnv(env.USERPROFILE)
    ?? homedir();
  return join(nativeProfile ?? join(home, '.gemini'), ANTIGRAVITY_APP_DATA_DIR, 'brain');
}

export function resolveAntigravityTranscriptFullPath(
  brainDir: string,
  conversationId: string,
): string {
  return join(brainDir, conversationId, '.system_generated', 'logs', 'transcript_full.jsonl');
}

export function isSafeAntigravityConversationId(value: string): boolean {
  return value.length > 0
    && value !== '.'
    && value !== '..'
    && !value.includes('/')
    && !value.includes('\\')
    && !value.includes('\0');
}

/**
 * The single physical authorization decision for an Antigravity transcript.
 * A configured brain root may itself be a symlink, but every identity below it
 * has to resolve to one regular file inside that root's physical tree. Exact
 * lookups, transcript reads, and observation all consume the returned path so
 * candidate discovery cannot be bypassed with a syntactically safe alias.
 */
export type AntigravityConversationTranscriptAuthorization =
  | Readonly<{ status: 'authorized'; transcriptPath: string }>
  | Readonly<{ status: 'unavailable' }>
  | Readonly<{ status: 'unauthorized' }>;

type AntigravityConversationTranscriptAuthorizationInternal =
  | Readonly<{ status: 'authorized'; transcriptPath: string; stats: Stats }>
  | Readonly<{ status: 'unavailable' }>
  | Readonly<{ status: 'unauthorized' }>;

async function authorizeAntigravityConversationTranscriptFileInternal(params: Readonly<{
  brainDir: string;
  conversationId: string;
  canonicalBrainDir?: string;
}>): Promise<AntigravityConversationTranscriptAuthorizationInternal> {
  if (!isSafeAntigravityConversationId(params.conversationId)) {
    return { status: 'unauthorized' };
  }
  const canonicalBrainDir = params.canonicalBrainDir
    ?? await realpath(params.brainDir).catch(() => resolve(params.brainDir));
  const pathSegments = [
    params.conversationId,
    '.system_generated',
    'logs',
    'transcript_full.jsonl',
  ] as const;
  let currentPath = canonicalBrainDir;
  let finalEntry: Stats | null = null;
  for (const [index, segment] of pathSegments.entries()) {
    currentPath = join(currentPath, segment);
    const entry = await lstat(currentPath).catch(() => null);
    const isTranscript = index === pathSegments.length - 1;
    if (!entry) return { status: 'unavailable' };
    if (isTranscript ? !entry.isFile() : !entry.isDirectory()) {
      return { status: 'unauthorized' };
    }
    if (isTranscript) finalEntry = entry;
  }
  if (!finalEntry) return { status: 'unavailable' };
  const physicalTranscriptPath = await realpath(currentPath).catch(() => null);
  if (!physicalTranscriptPath) return { status: 'unavailable' };
  return isCanonicalAbsolutePathInsideRoot(canonicalBrainDir, physicalTranscriptPath)
    ? { status: 'authorized', transcriptPath: physicalTranscriptPath, stats: finalEntry }
    : { status: 'unauthorized' };
}

export async function authorizeAntigravityConversationTranscriptFile(params: Readonly<{
  brainDir: string;
  conversationId: string;
}>): Promise<AntigravityConversationTranscriptAuthorization> {
  const result = await authorizeAntigravityConversationTranscriptFileInternal(params);
  return result.status === 'authorized'
    ? { status: 'authorized', transcriptPath: result.transcriptPath }
    : result;
}

export type AntigravityConversationCandidate = Readonly<{
  conversationId: string;
  transcriptPath: string;
  sourceRevision: string;
  updatedAtMs: number;
  title?: string;
}>;

const CONVERSATION_TITLE_MAX_CHARS = 120;

/**
 * The classified user step already carries the user-authored request body: the
 * mapper owns stripping Antigravity's prompt scaffolding, so the title only has
 * to normalize whitespace and bound the length.
 */
function formatAntigravityConversationTitle(text: string): string | null {
  const normalized = projectExternalSessionCandidateTitle(readSessionInputPromptUserTextV1(text), { source: 'prompt' });
  if (!normalized) return null;
  return normalized.length <= CONVERSATION_TITLE_MAX_CHARS
    ? normalized
    : `${normalized.slice(0, CONVERSATION_TITLE_MAX_CHARS - 3).trimEnd()}...`;
}

async function readAntigravityConversationTitle(params: Readonly<{
  transcriptPath: string;
  fileSystem?: JsonlScannerFileSystem;
}>): Promise<string | null> {
  const record = await readAntigravityTranscriptHeadRecord({
    path: params.transcriptPath,
    ...(params.fileSystem ? { fileSystem: params.fileSystem } : {}),
  });
  if (!record) return null;
  const [step] = mapAntigravityTranscriptRecordToSteps(record);
  return step?.kind === 'user_message' ? formatAntigravityConversationTitle(step.text) : null;
}

export class AntigravityCandidateSourceChangedError extends Error {
  readonly name = 'AntigravityCandidateSourceChangedError';
}

async function resolveAntigravityCandidateSourceGeneration(brainDir: string): Promise<string | null> {
  try {
    const root = await stat(brainDir, { bigint: true });
    if (!root.isDirectory()) return null;
    return [
      root.dev,
      root.ino,
      root.birthtimeNs,
      root.mtimeNs,
      root.ctimeNs,
    ].join(':');
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

export const ANTIGRAVITY_CANDIDATE_RESOLVE_CONCURRENCY = 16;

export async function readAntigravityConversationFacts(params: Readonly<{
  brainDir: string;
  conversationId: string;
  canonicalBrainDir?: string;
}>) {
  const authorization = await authorizeAntigravityConversationTranscriptFileInternal(params);
  if (authorization.status !== 'authorized') return null;
  const snapshot = snapshotAntigravityTranscriptSourceFromStats(authorization.stats);
  if (!snapshot) return null;
  return {
    conversationId: params.conversationId,
    transcriptPath: authorization.transcriptPath,
    sourceRevision: snapshot.sourceRevision,
    updatedAtMs: snapshot.mtimeMs,
    sizeBytes: snapshot.sizeBytes,
  };
}

export async function resolveAntigravityConversationCandidate(params: Readonly<{
  brainDir: string;
  conversationId: string;
  canonicalBrainDir?: string;
  fileSystem?: JsonlScannerFileSystem;
}>): Promise<AntigravityConversationCandidate | null> {
  const facts = await readAntigravityConversationFacts(params);
  if (!facts) return null;
  const { sizeBytes: _sizeBytes, ...candidate } = facts;
  const title = await readAntigravityConversationTitle({
    transcriptPath: candidate.transcriptPath,
    ...(params.fileSystem ? { fileSystem: params.fileSystem } : {}),
  });
  return { ...candidate, ...(title ? { title } : {}) };
}

/**
 * Browse's cheap activity fact for every conversation: the transcript's mtime,
 * which is also the published `updatedAtMs`. One readdir plus one stat per
 * conversation; no transcript is opened here.
 */
export async function listAntigravityConversationActivity(params: Readonly<{
  brainDir: string;
  signal?: AbortSignal;
  logFacts?: boolean;
}>): Promise<readonly Readonly<{
  remoteSessionId: string;
  updatedAtMs: number;
  facts?: NonNullable<Awaited<ReturnType<typeof readAntigravityConversationFacts>>>;
}>[]> {
  let entries;
  try {
    entries = await readdir(params.brainDir, { withFileTypes: true });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
  params.signal?.throwIfAborted();
  const rows = await Promise.all(entries.map(async (entry) => {
    if (!entry.isDirectory() || !isSafeAntigravityConversationId(entry.name)) return null;
    if (params.logFacts) {
      const facts = await readAntigravityConversationFacts({
        brainDir: params.brainDir, canonicalBrainDir: params.brainDir, conversationId: entry.name,
      });
      return facts ? { remoteSessionId: entry.name, updatedAtMs: facts.updatedAtMs, facts } : null;
    }
    const snapshot = await snapshotAntigravityTranscriptSource(resolveAntigravityTranscriptFullPath(params.brainDir, entry.name));
    return snapshot ? { remoteSessionId: entry.name, updatedAtMs: snapshot.mtimeMs } : null;
  }));
  params.signal?.throwIfAborted();
  return rows.filter((row): row is NonNullable<typeof row> => row !== null);
}

export async function pageAntigravityConversationCandidates(params: Readonly<{
  brainDir: string;
  afterDirectoryEntryOffset?: number | null;
  expectedSourceGeneration?: string | null;
  maxItems: number;
  signal?: AbortSignal;
  fileSystem?: JsonlScannerFileSystem;
}>): Promise<Readonly<{
  candidates: readonly (AntigravityConversationCandidate & Readonly<{
    directoryEntryOffset: number;
  }>)[];
  nextDirectoryEntryOffset: number | null;
  scanned: number;
  sourceGeneration: string | null;
}>> {
  const limit = Math.max(1, Math.trunc(params.maxItems));
  const afterDirectoryEntryOffset = Math.max(
    0,
    Math.trunc(params.afterDirectoryEntryOffset ?? 0),
  );
  const sourceGeneration = await resolveAntigravityCandidateSourceGeneration(params.brainDir);
  if (
    params.expectedSourceGeneration
    && params.expectedSourceGeneration !== sourceGeneration
  ) {
    throw new AntigravityCandidateSourceChangedError(
      'Antigravity candidate source changed while building its exact index.',
    );
  }
  const selected: Readonly<{ conversationId: string; directoryEntryOffset: number }>[] = [];
  let directoryEntryOffset = 0;
  let scanned = 0;
  let directory;
  try {
    directory = await opendir(params.brainDir);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return {
        candidates: [],
        nextDirectoryEntryOffset: null,
        scanned: afterDirectoryEntryOffset,
        sourceGeneration: null,
      };
    }
    throw error;
  }
  for await (const entry of directory) {
    params.signal?.throwIfAborted();
    directoryEntryOffset += 1;
    if (directoryEntryOffset <= afterDirectoryEntryOffset) continue;
    scanned += 1;
    if (
      !entry.isDirectory()
      || !isSafeAntigravityConversationId(entry.name)
    ) {
      if (scanned >= limit) break;
      continue;
    }
    selected.push({
      conversationId: entry.name,
      directoryEntryOffset,
    });
    if (scanned >= limit) break;
  }

  const resolved = new Array<
    (AntigravityConversationCandidate & Readonly<{ directoryEntryOffset: number }>) | null
  >(selected.length);
  if (selected.length > 0) {
    const canonicalBrainDir = await realpath(params.brainDir).catch(() => resolve(params.brainDir));
    let nextIndex = 0;
    const workerCount = Math.min(ANTIGRAVITY_CANDIDATE_RESOLVE_CONCURRENCY, selected.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (nextIndex < selected.length) {
          params.signal?.throwIfAborted();
          const index = nextIndex;
          nextIndex += 1;
          const selectedEntry = selected[index]!;
          const candidate = await resolveAntigravityConversationCandidate({
            brainDir: params.brainDir,
            canonicalBrainDir,
            conversationId: selectedEntry.conversationId,
            ...(params.fileSystem ? { fileSystem: params.fileSystem } : {}),
          });
          resolved[index] = candidate
            ? { ...candidate, directoryEntryOffset: selectedEntry.directoryEntryOffset }
            : null;
        }
      }),
    );
  }
  const candidates = resolved.filter(
    (candidate): candidate is NonNullable<typeof candidate> => candidate !== null,
  );
  const finalSourceGeneration = await resolveAntigravityCandidateSourceGeneration(params.brainDir);
  if (finalSourceGeneration !== sourceGeneration) {
    throw new AntigravityCandidateSourceChangedError(
      'Antigravity candidate source changed during the bounded scan chunk.',
    );
  }
  const cumulativeScanned = afterDirectoryEntryOffset + scanned;
  return {
    candidates,
    nextDirectoryEntryOffset: scanned >= limit ? cumulativeScanned : null,
    scanned: cumulativeScanned,
    sourceGeneration,
  };
}

export async function snapshotAntigravityConversations(brainDir: string): Promise<ReadonlySet<string>> {
  const conversations = new Set<string>();
  let entries: string[];
  try {
    entries = await readdir(brainDir);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return conversations;
    throw error;
  }
  await Promise.all(entries.map(async (entry) => {
    const transcriptPath = join(brainDir, entry, '.system_generated', 'logs', 'transcript_full.jsonl');
    try {
      const transcriptStat = await stat(transcriptPath);
      if (transcriptStat.isFile()) conversations.add(entry);
    } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error;
    }
  }));
  return conversations;
}

export function discoverNewAntigravityConversationId(
  before: ReadonlySet<string>,
  after: ReadonlySet<string>,
): AntigravityConversationDiscovery {
  const candidates = [...after].filter((conversationId) => !before.has(conversationId)).sort();
  if (candidates.length === 1) return { status: 'found', conversationId: candidates[0] ?? '' };
  if (candidates.length === 0) return { status: 'not_found' };
  return { status: 'ambiguous', candidates };
}

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function readAntigravityConversationAffinity(metadata: Readonly<Record<string, unknown>>): string | null {
  const antigravity = readRecord(metadata.antigravity);
  const cliPrint = readRecord(antigravity?.cliPrint);
  return readNonEmptyString(cliPrint?.agyConversationId)
    ?? readNonEmptyString(antigravity?.agyConversationId)
    ?? null;
}

export function writeAntigravityConversationAffinity(
  metadata: Readonly<Record<string, unknown>>,
  conversationId: string,
): Readonly<Record<string, unknown>> {
  const antigravity = readRecord(metadata.antigravity) ?? {};
  return {
    ...metadata,
    antigravity: {
      ...antigravity,
      cliPrint: {
        ...(readRecord(antigravity.cliPrint) ?? {}),
        agyConversationId: conversationId,
      },
    },
  };
}
