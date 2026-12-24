import { copyFile, mkdir, open, readdir, readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative } from 'node:path';

import { writeAtomicJsonFile } from '@happier-dev/plugin-sdk/fs';

const GEMINI_CHAT_SESSION_FILE_HEAD_BYTES = 16_384;
const SCAN_CONCURRENCY_LIMIT = 16;
const RESUME_PROBE_CONCURRENCY = 8;

export type GeminiChatSessionFileMatch = Readonly<{
  filePath: string;
  projectSlug: string;
}>;

export type GeminiChatSessionImportResult = Readonly<{
  imported: boolean;
  reason?: 'no_vendor_resume_id' | 'already_present' | 'source_session_file_not_found' | 'project_slug_unresolved';
  destinationPath?: string;
}>;

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function isOutsideRoot(root: string, candidate: string): boolean {
  const child = relative(root, candidate);
  return child === '..' || child.startsWith('../') || child.startsWith('..\\') || isAbsolute(child);
}

export function resolveGeminiDirForEnv(env: Readonly<Record<string, string | undefined>>): string {
  const home = asNonEmptyString(env.GEMINI_CLI_HOME) ?? asNonEmptyString(env.HOME) ?? homedir();
  return join(home, '.gemini');
}

export async function readGeminiProjectsMap(geminiDir: string): Promise<Record<string, string>> {
  let raw: string;
  try {
    raw = await readFile(join(geminiDir, 'projects.json'), 'utf8');
  } catch {
    return {};
  }
  try {
    const projects = readRecord(readRecord(JSON.parse(raw))?.projects);
    if (!projects) return {};
    const result: Record<string, string> = {};
    for (const [path, slug] of Object.entries(projects)) {
      const normalizedSlug = asNonEmptyString(slug);
      if (normalizedSlug) result[path] = normalizedSlug;
    }
    return result;
  } catch {
    return {};
  }
}

function isGeminiChatSessionFileName(fileName: string): boolean {
  return fileName.startsWith('session-') && /\.jsonl?$/i.test(fileName);
}

async function listGeminiChatSessionFilesForProject(
  tmpDir: string,
  projectSlug: string,
  signal?: AbortSignal,
  exactProject?: true,
): Promise<GeminiChatSessionFileMatch[]> {
  signal?.throwIfAborted();
  const chats = join(tmpDir, projectSlug, 'chats');
  const entries = await readdir(chats, { withFileTypes: true }).catch((error: unknown) => {
    if (error && typeof error === 'object' && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return [];
    throw error;
  });
  const matched: string[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (!entry.isSymbolicLink() && entry.isFile() && isGeminiChatSessionFileName(entry.name)) {
      matched.push(entry.name);
    }
  }
  if (matched.length === 0) return [];
  signal?.throwIfAborted();
  const canonicalChats = await realpath(chats);
  if (isOutsideRoot(tmpDir, canonicalChats)) {
    throw new Error('Gemini session file is outside the native history root');
  }
  if (exactProject && relative(chats, canonicalChats) !== '') return [];
  const files = matched.map(name => ({ filePath: join(canonicalChats, name), projectSlug }));
  return files.sort((a, b) => a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0);
}

/** Shared read-only inventory for resume import and External Sessions. Only the
 * native tmp/<project>/chats layout is traversed; symlink escapes are rejected. */
export async function listGeminiChatSessionFiles(geminiDir: string, signal?: AbortSignal): Promise<readonly GeminiChatSessionFileMatch[]> {
  const tmpDir = join(await realpath(geminiDir), 'tmp');
  const projects = await readdir(tmpDir, { withFileTypes: true }).catch((error: unknown) => {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  });
  const projectDirs = projects.filter(project => project.isDirectory());
  const perProject = new Array<GeminiChatSessionFileMatch[]>(projectDirs.length);
  let nextIndex = 0;
  const workerCount = Math.min(SCAN_CONCURRENCY_LIMIT, projectDirs.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < projectDirs.length) {
      signal?.throwIfAborted();
      const idx = nextIndex++;
      const project = projectDirs[idx]!;
      perProject[idx] = await listGeminiChatSessionFilesForProject(tmpDir, project.name, signal);
    }
  }));
  const files: GeminiChatSessionFileMatch[] = [];
  for (let i = 0; i < perProject.length; i += 1) {
    const batch = perProject[i];
    if (batch) for (let j = 0; j < batch.length; j += 1) files.push(batch[j]!);
  }
  return files.sort((a, b) => a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0);
}

export function geminiChatSessionFileNameMatchesSessionId(fileName: string, sessionId: string): boolean {
  if (!isGeminiChatSessionFileName(fileName)) return false;
  const shortId = sessionId.slice(0, 8);
  const stem = fileName.replace(/\.jsonl?$/i, '');
  return stem.endsWith(`-${shortId}`);
}

export async function readGeminiChatSessionFileSessionId(filePath: string): Promise<string | null> {
  let head: string;
  try {
    const handle = await open(filePath, 'r');
    try {
      const buffer = Buffer.allocUnsafe(GEMINI_CHAT_SESSION_FILE_HEAD_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      head = buffer.subarray(0, bytesRead).toString('utf8');
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
  const firstLine = head.split('\n', 1)[0]?.trim();
  if (!firstLine) return null;
  try {
    const parsed = readRecord(JSON.parse(firstLine));
    if (parsed) return asNonEmptyString(parsed.sessionId);
  } catch {
    // Legacy pretty-printed or large single-line .json may not complete on line 1
    if (filePath.toLowerCase().endsWith('.json') && !/"(?:schemaVersion|version)"\s*:/.test(head)) {
      const match = head.match(/"sessionId"\s*:\s*"([^"\\]+)"/);
      if (match?.[1]) return asNonEmptyString(match[1]);
    }
  }
  return null;
}

async function findFirstMatchingSessionFile(
  files: readonly GeminiChatSessionFileMatch[],
  sessionId: string,
): Promise<GeminiChatSessionFileMatch | null> {
  for (let batchStart = 0; batchStart < files.length; batchStart += RESUME_PROBE_CONCURRENCY) {
    const batch = files.slice(batchStart, batchStart + RESUME_PROBE_CONCURRENCY);
    const ids = await Promise.all(batch.map(file => readGeminiChatSessionFileSessionId(file.filePath)));
    for (let i = 0; i < ids.length; i += 1) {
      if (ids[i] === sessionId) return batch[i]!;
    }
  }
  return null;
}

export async function findGeminiChatSessionFile(params: Readonly<{
  geminiDir: string;
  sessionId: string;
  cwd?: string | null;
  /** A wake may use only the local transcript in the named project. */
  exactProject?: true;
}>): Promise<GeminiChatSessionFileMatch | null> {
  const cwd = asNonEmptyString(params.cwd);
  const projects = cwd ? await readGeminiProjectsMap(params.geminiDir) : {};
  const cwdSlug = cwd ? projects[cwd] ?? null : null;
  if (params.exactProject && (!cwdSlug
    || Object.entries(projects).some(([directory, slug]) => directory !== cwd && slug === cwdSlug))) return null;

  if (cwdSlug && cwdSlug !== '.' && cwdSlug !== '..' && !/[\\/\0]/.test(cwdSlug)) {
    const tmpDir = await realpath(params.geminiDir).then(dir => join(dir, 'tmp')).catch(() => null);
    if (tmpDir) {
      const cwdFiles = await listGeminiChatSessionFilesForProject(tmpDir, cwdSlug, undefined, params.exactProject).catch(() => null);
      if (cwdFiles && cwdFiles.length > 0) {
        const preferred: GeminiChatSessionFileMatch[] = [];
        const fallback: GeminiChatSessionFileMatch[] = [];
        for (const file of cwdFiles) {
          if (geminiChatSessionFileNameMatchesSessionId(basename(file.filePath), params.sessionId)) {
            preferred.push(file);
          } else {
            fallback.push(file);
          }
        }
        const preferredMatch = await findFirstMatchingSessionFile(preferred, params.sessionId);
        if (preferredMatch) return preferredMatch;
        const fallbackMatch = await findFirstMatchingSessionFile(fallback, params.sessionId);
        if (fallbackMatch) return fallbackMatch;
      }
    }
  }

  if (params.exactProject) return null;
  const files = await listGeminiChatSessionFiles(params.geminiDir).catch(() => []);
  const otherPreferred = files.filter(
    file => file.projectSlug !== cwdSlug
      && geminiChatSessionFileNameMatchesSessionId(basename(file.filePath), params.sessionId),
  );
  return await findFirstMatchingSessionFile(otherPreferred, params.sessionId);
}

async function upsertGeminiProjectMapping(params: Readonly<{
  geminiDir: string;
  cwd: string;
  slug: string;
}>): Promise<void> {
  const projects = await readGeminiProjectsMap(params.geminiDir);
  if (projects[params.cwd] === params.slug) return;
  await writeAtomicJsonFile({
    path: join(params.geminiDir, 'projects.json'),
    value: { projects: { ...projects, [params.cwd]: params.slug } },
  });
}

export async function importGeminiChatSessionForResume(params: Readonly<{
  targetHomeDir: string;
  sourceEnv: Readonly<Record<string, string | undefined>>;
  cwd: string | null;
  vendorResumeId: string | null;
}>): Promise<GeminiChatSessionImportResult> {
  const sessionId = asNonEmptyString(params.vendorResumeId);
  if (!sessionId) return { imported: false, reason: 'no_vendor_resume_id' };
  const cwd = asNonEmptyString(params.cwd);
  const targetGeminiDir = join(params.targetHomeDir, '.gemini');

  const existing = await findGeminiChatSessionFile({ geminiDir: targetGeminiDir, sessionId, cwd });
  if (existing) {
    if (cwd) await upsertGeminiProjectMapping({ geminiDir: targetGeminiDir, cwd, slug: existing.projectSlug });
    return { imported: false, reason: 'already_present', destinationPath: existing.filePath };
  }

  let sourceFilePath: string | null = null;
  let sourceSlug: string | null = null;
  const sourceMatch = await findGeminiChatSessionFile({
    geminiDir: resolveGeminiDirForEnv(params.sourceEnv),
    sessionId,
    cwd,
  });
  if (sourceMatch) {
    sourceFilePath = sourceMatch.filePath;
    sourceSlug = sourceMatch.projectSlug;
  }
  if (!sourceFilePath) return { imported: false, reason: 'source_session_file_not_found' };

  const slug = sourceSlug ?? (cwd ? basename(cwd) : null);
  if (!slug) return { imported: false, reason: 'project_slug_unresolved' };

  const destinationDir = join(targetGeminiDir, 'tmp', slug, 'chats');
  await mkdir(destinationDir, { recursive: true });
  const destinationPath = join(destinationDir, basename(sourceFilePath));
  await copyFile(sourceFilePath, destinationPath);
  if (cwd) await upsertGeminiProjectMapping({ geminiDir: targetGeminiDir, cwd, slug });
  return { imported: true, destinationPath };
}
