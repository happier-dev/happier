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

function readClaudeDirectSessionLink(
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
  return source.data;
}

/** A link that names the project holding the transcript. */
export function readRecordedClaudeDirectSessionSource(
  ...args: Parameters<typeof readClaudeDirectSessionLink>
): ReturnType<typeof readClaudeDirectSessionLink> {
  const source = readClaudeDirectSessionLink(...args);
  return source && resolvePreferredProjectId(source) ? source : null;
}

/** A link that names only the config directory, as links created from the browse list do. */
export function readProjectlessClaudeDirectSessionSource(
  metadata: Record<string, unknown>,
  sessionId: string,
): ReturnType<typeof readClaudeDirectSessionLink> {
  const source = readClaudeDirectSessionLink(metadata.directSessionV1, sessionId, metadata.claudeSessionId)
    ?? readClaudeDirectSessionLink(metadata.externalHistoryImportV1, sessionId, metadata.claudeSessionId);
  return source && !source.projectId?.trim() ? source : null;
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

  if (preferredProjectId) {
    const resolved = await resolveClaudeSessionFileInProject(projectsDir, preferredProjectId, remoteSessionId);
    if (resolved) return resolved;
  }
  if (params.lookup === 'recorded-project') return null;

  return (await listClaudeDirectSessionFiles({ source: params.source, env, remoteSessionId }))[0] ?? null;
}

async function resolveClaudeSessionFileInProject(
  projectsDir: string,
  projectId: string,
  remoteSessionId: string,
): Promise<(ResolvedClaudeDirectSessionFile & Readonly<{ mtimeMs: number }>) | null> {
  if (!isSafePathSegment(projectId)) return null;
  const fileRelPath = join('projects', projectId, `${remoteSessionId}.jsonl`).replace(/\\/g, '/');
  const filePath = join(projectsDir, projectId, `${remoteSessionId}.jsonl`);
  try {
    const s = await stat(filePath);
    if (!s.isFile()) return null;
    return { filePath, fileRelPath, projectId, mtimeMs: Math.trunc(s.mtimeMs) };
  } catch {
    return null;
  }
}

/** Every project file named after this session, most recently modified first. */
export async function listClaudeDirectSessionFiles(params: Readonly<{
  source: DirectSessionsSource;
  env?: NodeJS.ProcessEnv;
  remoteSessionId: string;
}>): Promise<readonly ResolvedClaudeDirectSessionFile[]> {
  const remoteSessionId = params.remoteSessionId.trim();
  if (!isSafePathSegment(remoteSessionId)) return [];
  const projectsDir = join(resolveClaudeConfigDir({ source: params.source, env: params.env ?? process.env }), 'projects');

  let projectEntries: any[];
  try {
    projectEntries = await readdir(projectsDir, { withFileTypes: true });
  } catch {
    projectEntries = [];
  }

  const files: (ResolvedClaudeDirectSessionFile & Readonly<{ mtimeMs: number }>)[] = [];
  for (const entry of projectEntries) {
    if (!entry.isDirectory()) continue;
    if (entry.isSymbolicLink()) continue;
    const projectId = typeof entry.name === 'string' ? entry.name : String(entry.name);
    const file = await resolveClaudeSessionFileInProject(projectsDir, projectId, remoteSessionId);
    if (file) files.push(file);
  }
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs);
}
