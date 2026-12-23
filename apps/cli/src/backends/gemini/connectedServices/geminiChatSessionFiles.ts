import { constants } from 'node:fs';
import { copyFile, mkdir, open, readdir, readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

import { resolveGeminiConfigPaths } from '@/backends/gemini/utils/resolveGeminiConfigPaths';
import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';

/**
 * Gemini CLI chat session storage layout (home-scoped):
 *
 *   <home>/.gemini/projects.json                      -> { "projects": { [cwd]: <slug> } }
 *   <home>/.gemini/tmp/<slug>/chats/
 *     session-<timestamp>-<first8-of-sessionId>.json[l] -> contains the full `sessionId` UUID
 *
 * ACP `loadSession(resumeId)` resolves the chat by `sessionId` inside the home it runs with, so
 * native->connected (and re-homed connected->connected) continuity requires the chat file to be
 * carried into the isolated materialized home before spawn. Filename short-id matching is only a
 * pre-filter; the session document or first JSONL record contains the full identifier.
 */

const GEMINI_CHAT_SESSION_FILE_HEAD_BYTES = 16_384;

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
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function normalizeProjectPath(path: string): string {
  const absolute = resolve(path);
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}

async function readGeminiProjectsMap(geminiDir: string): Promise<Record<string, string>> {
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
      if (normalizedSlug && normalizedSlug !== '.' && normalizedSlug !== '..' && basename(normalizedSlug) === normalizedSlug) {
        result[normalizeProjectPath(path)] = normalizedSlug;
      }
    }
    return result;
  } catch {
    return {};
  }
}

function isGeminiChatSessionFileName(fileName: string): boolean {
  return fileName.startsWith('session-') && /\.jsonl?$/.test(fileName);
}

function chatSessionFileNameMatchesSessionId(fileName: string, sessionId: string): boolean {
  const shortId = sessionId.slice(0, 8);
  return isGeminiChatSessionFileName(fileName)
    && (fileName.endsWith(`-${shortId}.jsonl`) || fileName.endsWith(`-${shortId}.json`));
}

/**
 * Read the `sessionId` from a legacy JSON document or the first record of a JSONL session.
 * Returns null when the file is missing/unreadable or the head is not a session record.
 */
export async function readGeminiChatSessionFileSessionId(filePath: string): Promise<string | null> {
  if (filePath.endsWith('.json')) {
    try {
      return asNonEmptyString(readRecord(JSON.parse(await readFile(filePath, 'utf8')))?.sessionId);
    } catch {
      return null;
    }
  }

  let head: string;
  try {
    const handle = await open(filePath, 'r');
    try {
      const buffer = Buffer.alloc(GEMINI_CHAT_SESSION_FILE_HEAD_BYTES);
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
    return asNonEmptyString(readRecord(JSON.parse(firstLine))?.sessionId);
  } catch {
    return null;
  }
}

async function readDirEntriesBestEffort(dirPath: string): Promise<string[]> {
  try {
    return await readdir(dirPath);
  } catch {
    return [];
  }
}

async function readProjectOwner(tmpDir: string, slug: string): Promise<string | null | undefined> {
  try {
    const owner = asNonEmptyString(await readFile(join(tmpDir, slug, '.project_root'), 'utf8'));
    return owner === null ? undefined : normalizeProjectPath(owner);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined;
  }
}

async function readGeminiJournal(geminiDir: string, cwd: string | null) {
  const tmpDir = join(geminiDir, 'tmp');
  const projectPath = cwd ? normalizeProjectPath(cwd) : null;
  let cwdSlug: string | null = null;
  const entries = await readDirEntriesBestEffort(tmpDir);
  if (projectPath) {
    const mappedSlug = (await readGeminiProjectsMap(geminiDir))[projectPath];
    if (mappedSlug) {
      const owner = await readProjectOwner(tmpDir, mappedSlug);
      if (owner === null || owner === projectPath) cwdSlug = mappedSlug;
    }
    if (!cwdSlug) {
      for (const entry of entries) {
        if (await readProjectOwner(tmpDir, entry) === projectPath) {
          cwdSlug = entry;
          break;
        }
      }
    }
  }
  return { tmpDir, cwdSlug, entries };
}

async function findGeminiChatInJournal(
  { tmpDir, cwdSlug, entries }: Awaited<ReturnType<typeof readGeminiJournal>>,
  sessionId: string,
  targetProjectOnly: boolean,
): Promise<GeminiChatSessionFileMatch | null> {
  const slugs = cwdSlug ? [cwdSlug] : [];
  if (!targetProjectOnly) slugs.push(...entries.filter((entry) => entry !== cwdSlug));

  for (const slug of slugs) {
    const chatsDir = join(tmpDir, slug, 'chats');
    const files = await readDirEntriesBestEffort(chatsDir);
    const nameMatches = files.filter((file) => chatSessionFileNameMatchesSessionId(file, sessionId));
    // Filename short-id matching is a pre-filter only; when it misses inside the cwd-mapped
    // project, fall back to content-confirming every session file in that project.
    const candidates = nameMatches.length > 0
      ? nameMatches
      : slug === cwdSlug
        ? files.filter(isGeminiChatSessionFileName)
        : [];
    for (const file of candidates) {
      const filePath = join(chatsDir, file);
      if (await readGeminiChatSessionFileSessionId(filePath) === sessionId) {
        return { filePath, projectSlug: slug };
      }
    }
  }
  return null;
}

/**
 * Source discovery may search every Gemini project for the conversation. Launch
 * admission checks only the project selected by Gemini's registry and ownership markers.
 */
export async function findGeminiChatSessionFile(params: Readonly<{
  geminiDir: string;
  sessionId: string;
  cwd?: string | null;
  targetProjectOnly?: boolean;
}>): Promise<GeminiChatSessionFileMatch | null> {
  const cwd = asNonEmptyString(params.cwd);
  if (params.targetProjectOnly && !cwd) return null;
  const journal = await readGeminiJournal(params.geminiDir, cwd);
  return findGeminiChatInJournal(journal, params.sessionId, params.targetProjectOnly ?? false);
}

async function upsertGeminiProjectMapping(params: Readonly<{
  geminiDir: string;
  cwd: string;
  slug: string;
}>): Promise<void> {
  const projects = await readGeminiProjectsMap(params.geminiDir);
  const projectPath = normalizeProjectPath(params.cwd);
  if (projects[projectPath] === params.slug) return;
  await writeJsonAtomic(join(params.geminiDir, 'projects.json'), {
    projects: { ...projects, [projectPath]: params.slug },
  });
}

/**
 * One-shot continuity import: carry the chat session for `vendorResumeId` from its source
 * (candidate persisted file hint, previous managed home, then the source env's native home)
 * into the isolated target home, and register the cwd->slug project
 * mapping so Gemini CLI resolves the same project tmp dir there.
 *
 * Best-effort by design: a miss returns a structured reason instead of throwing; the resume
 * reachability verifier stays the fail-closed authority for whether a restart-and-resume may
 * proceed (Rule A).
 */
export async function importGeminiChatSessionForResume(params: Readonly<{
  targetHomeDir: string;
  previousHomeDir?: string | null;
  sourceEnv: Readonly<Record<string, string | undefined>>;
  cwd: string | null;
  vendorResumeId: string | null;
  candidatePersistedSessionFile?: string | null;
}>): Promise<GeminiChatSessionImportResult> {
  const sessionId = asNonEmptyString(params.vendorResumeId);
  if (!sessionId) return { imported: false, reason: 'no_vendor_resume_id' };
  const cwd = asNonEmptyString(params.cwd);
  const targetGeminiDir = join(params.targetHomeDir, '.gemini');

  const targetJournal = await readGeminiJournal(targetGeminiDir, cwd);
  const existing = await findGeminiChatInJournal(targetJournal, sessionId, cwd !== null);
  if (existing) {
    return { imported: false, reason: 'already_present', destinationPath: existing.filePath };
  }

  let sourceFilePath: string | null = null;
  let sourceSlug: string | null = null;
  const candidate = asNonEmptyString(params.candidatePersistedSessionFile);
  if (candidate && await readGeminiChatSessionFileSessionId(candidate) === sessionId) {
    sourceFilePath = candidate;
  }
  const sourceGeminiDirs = [
    ...(params.previousHomeDir ? [join(params.previousHomeDir, '.gemini')] : []),
    resolveGeminiConfigPaths(params.sourceEnv).geminiDir,
  ];
  for (const geminiDir of sourceGeminiDirs) {
    if (sourceFilePath) break;
    const sourceMatch = await findGeminiChatSessionFile({ geminiDir, sessionId, cwd });
    if (sourceMatch) {
      sourceFilePath = sourceMatch.filePath;
      sourceSlug = sourceMatch.projectSlug;
    }
  }
  if (!sourceFilePath) return { imported: false, reason: 'source_session_file_not_found' };

  const slug = targetJournal.cwdSlug ?? sourceSlug ?? (cwd ? basename(cwd) : null);
  if (!slug) return { imported: false, reason: 'project_slug_unresolved' };
  if (!targetJournal.cwdSlug && cwd && targetJournal.entries.includes(slug)) {
    return { imported: false, reason: 'project_slug_unresolved' };
  }

  if (cwd && !targetJournal.cwdSlug) {
    // Reserve the project before creating its journal so an interrupted copy can be retried.
    await upsertGeminiProjectMapping({ geminiDir: targetGeminiDir, cwd, slug });
  }
  const destinationDir = join(targetJournal.tmpDir, slug, 'chats');
  await mkdir(destinationDir, { recursive: true });
  const destinationPath = join(destinationDir, basename(sourceFilePath));
  await copyFile(sourceFilePath, destinationPath, constants.COPYFILE_EXCL);
  return { imported: true, destinationPath };
}
