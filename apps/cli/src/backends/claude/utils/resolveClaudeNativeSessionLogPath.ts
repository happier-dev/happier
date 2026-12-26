import { realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { readJsonlFileForward } from '@/api/directSessions/filePaging/jsonlForwardReader';
import {
  listClaudeDirectSessionFiles,
  readProjectlessClaudeDirectSessionSource,
  readRecordedClaudeDirectSessionSource,
  resolveClaudeDirectSessionFile,
} from '../directSessions/resolveClaudeDirectSessionFile';
import { resolveClaudeConfigDir } from '../directSessions/resolveClaudeConfigDir';
import { resolveClaudeSessionTranscriptPath } from './claudeCheckSession';
import { resolveConfiguredClaudeConfigDir } from './resolveConfiguredClaudeConfigDir';
import { readClaudeTranscriptRecordSessionId } from './readClaudeTranscriptRecordSessionId';

export const CLAUDE_HANDOFF_IMPORTED_PROJECT_ID_ENV = 'HAPPIER_CLAUDE_HANDOFF_IMPORTED_PROJECT_ID';

export async function resolveClaudeNativeTranscriptFile(input: Readonly<{
  sessionId: string;
  candidate: string;
  configDir: string;
}>): Promise<string | null> {
  const { sessionId, candidate, configDir } = input;
  if (!sessionId || /[\\/]/.test(sessionId) || !isAbsolute(candidate) || basename(candidate) !== `${sessionId}.jsonl`) return null;
  try {
    const [path, root] = await Promise.all([realpath(candidate), realpath(join(configDir, 'projects'))]);
    const rel = relative(root, path);
    if (isAbsolute(rel) || rel.split(sep).length !== 2 || rel.startsWith(`..${sep}`) || basename(path) !== `${sessionId}.jsonl`) return null;
    return (await stat(path)).isFile() ? path : null;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  }
}

export async function hasClaudeTranscriptSessionProof(input: Readonly<{
  path: string;
  sessionId: string;
  allowIncompleteTail?: boolean;
}>): Promise<boolean> {
  let hasMatchingRecord = false;
  let copiedHistoryTip: string | null = null;
  let offsetBytes = 0;
  try {
    while (true) {
      const page = await readJsonlFileForward({
        filePath: input.path,
        offsetBytes,
        maxBytes: 64 * 1024,
        maxItems: Number.POSITIVE_INFINITY,
        // A page budget must not make a valid first prompt ineligible for resume.
        maxOversizeLineBytes: Number.POSITIVE_INFINITY,
      });
      if (page.truncated) return false;
      for (const item of page.items) {
        const rowSessionId = readClaudeTranscriptRecordSessionId(item.value);
        if (!rowSessionId) continue;
        if (rowSessionId !== input.sessionId || (!hasMatchingRecord && copiedHistoryTip !== null)) {
          // Claude can copy conversation rows from an earlier session. The current
          // conversation must continue that main chain before its identity is proven.
          const record = item.value as Record<string, unknown>;
          const uuid = record.uuid;
          if (hasMatchingRecord || (record.type !== 'user' && record.type !== 'assistant')
            || record.isSidechain === true || typeof uuid !== 'string' || !uuid
            || record.parentUuid !== copiedHistoryTip || uuid === copiedHistoryTip) return false;
          copiedHistoryTip = uuid;
          if (rowSessionId !== input.sessionId) continue;
        }
        hasMatchingRecord = true;
      }
      if (page.reachedEnd) return hasMatchingRecord;
      if (!page.hitPageLimit) return input.allowIncompleteTail === true && hasMatchingRecord;
      if (page.nextOffsetBytes <= offsetBytes) return false;
      offsetBytes = page.nextOffsetBytes;
    }
  } catch {
    return false;
  }
}

export async function resolveProvenClaudeNativeTranscriptFile(input: Readonly<{
  sessionId: string;
  candidate: string;
  configDir: string;
  allowIncompleteTail?: boolean;
}>): Promise<string | null> {
  const path = await resolveClaudeNativeTranscriptFile(input);
  return path && await hasClaudeTranscriptSessionProof({ ...input, path }) ? path : null;
}

/**
 * Browse links record no project, and a session's first `cwd` need not match the project holding its transcript.
 * Search the linked config directory by session ID, accepting only a file proven to be this conversation.
 * Undefined means the metadata has no such link. Null means the search found no proven transcript.
 */
export async function findProjectlessLinkedClaudeTranscript(input: Readonly<{
  sessionId: string;
  metadata: Record<string, unknown>;
  configDir?: string;
  env?: NodeJS.ProcessEnv;
}>): Promise<string | null | undefined> {
  const { sessionId, metadata, env = process.env } = input;
  const source = readProjectlessClaudeDirectSessionSource(metadata, sessionId);
  if (!source) return undefined;
  const configDir = input.configDir ?? resolve(resolveClaudeConfigDir({ source, env }));
  for (const file of await listClaudeDirectSessionFiles({ source, env, remoteSessionId: sessionId })) {
    const proven = await resolveProvenClaudeNativeTranscriptFile({
      sessionId, candidate: resolve(file.filePath), configDir, allowIncompleteTail: true,
    });
    if (proven) return proven;
  }
  return null;
}

/** Undefined means there is no recorded transcript for this identity. Null means its file is unavailable. */
export async function resolveRecordedClaudeResumeTranscript(input: Readonly<{
  sessionId: string;
  metadata: Record<string, unknown>;
  configDir: string;
  importedHandoffProjectId?: string;
}>): Promise<string | null | undefined> {
  const { sessionId, metadata, configDir, importedHandoffProjectId } = input;
  const linkedSource = readRecordedClaudeDirectSessionSource(metadata.directSessionV1, sessionId, metadata.claudeSessionId);
  const recordedPath = (metadata.claudeSessionId == null || metadata.claudeSessionId === sessionId)
    && typeof metadata.claudeTranscriptPath === 'string' ? metadata.claudeTranscriptPath.trim() : '';
  const importedSource = recordedPath ? null : readRecordedClaudeDirectSessionSource(metadata.externalHistoryImportV1, sessionId, metadata.claudeSessionId);
  // Target import owns the exact project until the handoff publishes the new binding.
  const source = importedHandoffProjectId !== undefined
    ? { kind: 'claudeConfig' as const, configDir, projectId: importedHandoffProjectId }
    : linkedSource ?? importedSource;
  if (source) {
    const file = await resolveClaudeDirectSessionFile({ source, remoteSessionId: sessionId, lookup: 'recorded-project' });
    if (!file) return null;
    return await resolveProvenClaudeNativeTranscriptFile({
      sessionId, candidate: resolve(file.filePath), configDir, allowIncompleteTail: true,
    });
  }
  const reported = recordedPath ? await resolveProvenClaudeNativeTranscriptFile({
    sessionId, candidate: recordedPath, configDir, allowIncompleteTail: true,
  }) : undefined;
  if (reported) return reported;
  const found = await findProjectlessLinkedClaudeTranscript({ sessionId, metadata, configDir });
  return found === undefined ? reported : found;
}

export async function resolveClaudeNativeSessionLogPath(input: Readonly<{
  vendorResumeId: string;
  metadata?: Record<string, unknown>;
}>): Promise<string | null> {
  const id = input.vendorResumeId.trim();
  if (!id || id === '.' || id === '..' || /[\\/]/.test(id)) return null;
  const { metadata = {} } = input;
  const configDir = resolve(resolveConfiguredClaudeConfigDir({ env: process.env }));
  const recorded = await resolveRecordedClaudeResumeTranscript({ sessionId: id, metadata, configDir });
  if (recorded !== undefined) return recorded;
  const workspace = typeof metadata.path === 'string' ? metadata.path : '';
  if (!workspace) return null;
  const candidate = resolveClaudeSessionTranscriptPath(id, workspace, null, configDir);
  return await resolveClaudeNativeTranscriptFile({ sessionId: id, candidate, configDir });
}
