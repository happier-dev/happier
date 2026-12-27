import { access, stat } from 'node:fs/promises';
import { readRecordedClaudeDirectSessionSource, resolveClaudeDirectSessionFile } from '../directSessions/resolveClaudeDirectSessionFile';
import { resolveClaudeSessionTranscriptPath } from '../utils/claudeCheckSession';
import { resolveProjectlessLinkedClaudeTranscript } from '../utils/resolveClaudeNativeSessionLogPath';
import { resolveConfiguredClaudeConfigDir } from '../utils/resolveConfiguredClaudeConfigDir';
import type { ClaudeSessionBundle } from '../../../session/handoff/types';

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function resolveReadableTranscriptPath(params: Readonly<{
  metadata: Record<string, unknown>;
  remoteSessionId: string;
  env: NodeJS.ProcessEnv;
}>): Promise<string> {
  const { metadata, remoteSessionId, env } = params;
  const source = readRecordedClaudeDirectSessionSource(metadata.directSessionV1, remoteSessionId, metadata.claudeSessionId);
  if (source) {
    const direct = await resolveClaudeDirectSessionFile({ source, remoteSessionId, env, lookup: 'recorded-project' });
    if (direct) return direct.filePath;
  } else {
    const projectless = await resolveProjectlessLinkedClaudeTranscript({ sessionId: remoteSessionId, metadata, env });
    if (projectless === null) throw new Error('Missing linked Claude transcript for handoff export');
    if (projectless !== undefined) return projectless;
  }
  const explicit = typeof metadata.claudeTranscriptPath === 'string' ? metadata.claudeTranscriptPath.trim() : '';
  if (explicit && await fileExists(explicit)) return explicit;

  const fakeTranscriptLog = [
    params.env.HAPPIER_E2E_FAKE_CLAUDE_LOG,
    params.env.HAPPY_E2E_FAKE_CLAUDE_LOG,
  ].find((value) => typeof value === 'string' && value.trim().length > 0);
  if (typeof fakeTranscriptLog === 'string' && (await fileExists(fakeTranscriptLog))) {
    return fakeTranscriptLog;
  }

  if (source) throw new Error('Missing linked Claude transcript for handoff export');
  if (explicit) return explicit;
  const workingDirectory = typeof metadata.path === 'string' ? metadata.path.trim() : '';
  if (!workingDirectory) throw new Error('Missing Claude working directory for handoff export');
  return resolveClaudeSessionTranscriptPath(remoteSessionId, workingDirectory, null, resolveConfiguredClaudeConfigDir({ env }));
}

export async function exportClaudeSessionBundle(params: Readonly<{
  metadata: Record<string, unknown>;
  remoteSessionId: string;
  env: NodeJS.ProcessEnv;
}>): Promise<ClaudeSessionBundle> {
  const transcriptPath = await resolveReadableTranscriptPath(params);
  return {
    providerId: 'claude',
    remoteSessionId: params.remoteSessionId,
    transcriptFile: {
      t: 'happier.handoff.file.v1',
      filePath: transcriptPath,
      offsetBytes: 0,
      sizeBytes: (await stat(transcriptPath)).size,
    },
  };
}
