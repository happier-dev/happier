import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { DirectSessionsSourceSchema, type DirectSessionsSource } from '@happier-dev/protocol';

import { resolveClaudeConfigDir } from './resolveClaudeConfigDir';

type ResolvedClaudeDirectSessionFile = Readonly<{
  filePath: string;
  fileRelPath: string;
  projectId: string;
}>;

function isSafePathSegment(value: string): boolean {
  if (!value) return false;
  if (value.includes('/') || value.includes('\\')) return false;
  if (value === '.' || value === '..') return false;
  return true;
}

function resolvePreferredProjectId(source: DirectSessionsSource): string | null {
  if (source.kind !== 'claudeConfig') return null;
  const raw = typeof source.projectId === 'string' ? source.projectId.trim() : '';
  if (!raw) return null;
  return isSafePathSegment(raw) ? raw : null;
}

function readRecordedClaudeDirectSessionSource(
  binding: unknown,
  sessionId: string,
  metadataSessionId: unknown,
): Extract<DirectSessionsSource, { kind: 'claudeConfig' }> | null {
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)) return null;
  const record = binding as Record<string, unknown>;
  if (record.providerId !== undefined && record.providerId !== 'claude') return null;
  if ((record.remoteSessionId ?? metadataSessionId) !== sessionId) return null;
  const source = DirectSessionsSourceSchema.safeParse(record.source);
  if (!source.success || source.data.kind !== 'claudeConfig') return null;
  if (source.data.projectId?.trim() && !resolvePreferredProjectId(source.data)) return null;
  return source.data;
}

/**
 * Select the transcript evidence recorded for a conversation. A link that names its project wins, then the
 * exact path Claude reported, then a link that only names the config directory (browse links record no project).
 */
export function readRecordedClaudeTranscript(
  metadata: Record<string, unknown>,
  sessionId: string,
): Readonly<{ source: Extract<DirectSessionsSource, { kind: 'claudeConfig' }> | null; path: string | null }> {
  const path = (metadata.claudeSessionId == null || metadata.claudeSessionId === sessionId)
    && typeof metadata.claudeTranscriptPath === 'string' ? metadata.claudeTranscriptPath.trim() || null : null;
  const linked = readRecordedClaudeDirectSessionSource(metadata.directSessionV1, sessionId, metadata.claudeSessionId);
  if (linked && (!path || resolvePreferredProjectId(linked))) return { source: linked, path };
  if (path) return { source: null, path };
  return {
    source: readRecordedClaudeDirectSessionSource(metadata.externalHistoryImportV1, sessionId, metadata.claudeSessionId),
    path,
  };
}

export async function resolveClaudeDirectSessionFile(params: Readonly<{
  source: DirectSessionsSource;
  env?: NodeJS.ProcessEnv;
  remoteSessionId: string;
  /** Resuming a recorded conversation must not silently select a different project's file. */
  lookup?: 'recorded-project';
}>): Promise<ResolvedClaudeDirectSessionFile | null> {
  const env = params.env ?? process.env;
  const remoteSessionId = String(params.remoteSessionId ?? '').trim();
  if (!isSafePathSegment(remoteSessionId)) return null;

  const configDir = resolveClaudeConfigDir({ source: params.source, env });
  const projectsDir = join(configDir, 'projects');
  const preferredProjectId = resolvePreferredProjectId(params.source);

  const resolveInProject = async (projectId: string): Promise<ResolvedClaudeDirectSessionFile | null> => {
    if (!isSafePathSegment(projectId)) return null;
    const fileRelPath = join('projects', projectId, `${remoteSessionId}.jsonl`).replace(/\\/g, '/');
    const filePath = join(projectsDir, projectId, `${remoteSessionId}.jsonl`);
    try {
      const s = await stat(filePath);
      if (!s.isFile()) return null;
      return { filePath, fileRelPath, projectId };
    } catch {
      return null;
    }
  };

  if (preferredProjectId) {
    const resolved = await resolveInProject(preferredProjectId);
    if (resolved) return resolved;
    if (params.lookup === 'recorded-project') return null;
  }

  let projectEntries: any[];
  try {
    projectEntries = await readdir(projectsDir, { withFileTypes: true });
  } catch {
    projectEntries = [];
  }

  let best: { resolved: ResolvedClaudeDirectSessionFile; mtimeMs: number } | null = null;
  for (const entry of projectEntries) {
    if (!entry.isDirectory()) continue;
    if (entry.isSymbolicLink()) continue;
    const projectId = typeof entry.name === 'string' ? entry.name : String(entry.name);
    if (!isSafePathSegment(projectId)) continue;
    const candidate = await resolveInProject(projectId);
    if (!candidate) continue;
    try {
      const s = await stat(candidate.filePath);
      const mtimeMs = Math.trunc(s.mtimeMs);
      if (!best || mtimeMs > best.mtimeMs) {
        best = { resolved: candidate, mtimeMs };
      }
    } catch {
      // ignore
    }
  }

  return best?.resolved ?? null;
}

