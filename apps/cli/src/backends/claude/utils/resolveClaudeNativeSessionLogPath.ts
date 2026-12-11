import { realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  readRecordedClaudeDirectSessionSource,
  resolveClaudeDirectSessionFile,
} from '../directSessions/resolveClaudeDirectSessionFile';
import { resolveClaudeSessionTranscriptPath } from './claudeCheckSession';
import { resolveConfiguredClaudeConfigDir } from './resolveConfiguredClaudeConfigDir';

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

/** Undefined means there is no recorded transcript for this identity. Null means its file is unavailable. */
export async function resolveRecordedClaudeResumeTranscript(input: Readonly<{
  sessionId: string;
  metadata: Record<string, unknown>;
  configDir: string;
}>): Promise<string | null | undefined> {
  const { sessionId, metadata, configDir } = input;
  const linkedSource = readRecordedClaudeDirectSessionSource(metadata.directSessionV1, sessionId, metadata.claudeSessionId);
  const recordedPath = (metadata.claudeSessionId == null || metadata.claudeSessionId === sessionId)
    && typeof metadata.claudeTranscriptPath === 'string' ? metadata.claudeTranscriptPath.trim() : '';
  const importedSource = recordedPath ? null : readRecordedClaudeDirectSessionSource(metadata.externalHistoryImportV1, sessionId, metadata.claudeSessionId);
  const source = linkedSource ?? importedSource;
  if (source) {
    const file = await resolveClaudeDirectSessionFile({ source, remoteSessionId: sessionId, lookup: 'recorded-project' });
    if (!file) return null;
    return await resolveClaudeNativeTranscriptFile({ sessionId, candidate: resolve(file.filePath), configDir });
  }
  if (!recordedPath) return undefined;
  return await resolveClaudeNativeTranscriptFile({ sessionId, candidate: recordedPath, configDir });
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
