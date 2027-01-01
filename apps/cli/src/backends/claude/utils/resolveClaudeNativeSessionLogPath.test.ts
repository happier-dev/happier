import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

import { getProjectPath } from './path';
import { resolveClaudeNativeSessionLogPath, resolveRecordedClaudeResumeTranscript } from './resolveClaudeNativeSessionLogPath';

it('resolves the linked native transcript after a different workspace is selected', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-claude-linked-resume-'));
  const configDir = join(root, 'claude');
  const workspace = join(root, 'selected');
  const projectId = 'C--Users-me';
  const sessionId = 'linked-session';
  const linkedProject = join(configDir, 'projects', projectId);
  const selectedProject = getProjectPath(workspace, configDir);
  const transcriptPath = join(linkedProject, `${sessionId}.jsonl`);
  const row = JSON.stringify({ type: 'user', uuid: 'first-message', sessionId, cwd: 'C:\\Users\\me' }) + '\n';
  try {
    vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
    await mkdir(linkedProject, { recursive: true });
    await mkdir(selectedProject, { recursive: true });
    await writeFile(transcriptPath, `${row}{"type":`);
    await writeFile(join(selectedProject, `${sessionId}.jsonl`), row);
    const metadata = {
      path: workspace,
      directSessionV1: {
        v: 1, providerId: 'claude', remoteSessionId: sessionId, machineId: 'machine', linkedAtMs: 1,
        source: { kind: 'claudeConfig', projectId },
      },
    };

    const nativePath = await realpath(transcriptPath);
    await expect(resolveClaudeNativeSessionLogPath({ vendorResumeId: sessionId, metadata })).resolves.toBe(nativePath);
    await expect(resolveRecordedClaudeResumeTranscript({
      sessionId, metadata, configDir, importedHandoffProjectId: 'missing-imported-project',
    })).resolves.toBeNull();
    await rm(transcriptPath);
    await expect(resolveClaudeNativeSessionLogPath({ vendorResumeId: sessionId, metadata })).resolves.toBeNull();
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { force: true, recursive: true });
  }
});

it.each(['directSessionV1', 'externalHistoryImportV1'] as const)('finds a moved session by its ID when %s records no project', async (binding) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-claude-moved-resume-'));
  const configDir = join(root, 'claude');
  const workspace = join(root, 'work', 'project');
  const sessionId = 'moved-session';
  const transcriptDir = getProjectPath(root, configDir);
  const transcriptPath = join(transcriptDir, `${sessionId}.jsonl`);
  const copyDir = join(configDir, 'projects', 'newer-copy');
  const row = JSON.stringify({ type: 'user', uuid: 'first-message', sessionId, cwd: workspace }) + '\n';
  const metadata = {
    path: workspace,
    claudeSessionId: sessionId,
    [binding]: { v: 1, providerId: 'claude', remoteSessionId: sessionId, source: { kind: 'claudeConfig', configDir } },
  };
  try {
    await mkdir(transcriptDir, { recursive: true });
    await writeFile(transcriptPath, row);
    const nativePath = await realpath(transcriptPath);
    await expect(resolveRecordedClaudeResumeTranscript({ sessionId, metadata, configDir })).resolves.toBe(nativePath);

    // The exact path Claude reported stays authoritative over a search by session ID.
    await mkdir(copyDir, { recursive: true });
    await writeFile(join(copyDir, `${sessionId}.jsonl`), row);
    await utimes(transcriptPath, 1, 1);
    await expect(resolveRecordedClaudeResumeTranscript({
      sessionId, metadata: { ...metadata, claudeTranscriptPath: transcriptPath }, configDir,
    })).resolves.toBe(nativePath);

    // A newer file that is not this conversation must not hide the valid transcript, nor may a reported path that is gone.
    await writeFile(join(copyDir, `${sessionId}.jsonl`), JSON.stringify({ type: 'user', uuid: 'other', sessionId: 'other-session' }) + '\n');
    await expect(resolveRecordedClaudeResumeTranscript({ sessionId, metadata, configDir })).resolves.toBe(nativePath);
    await expect(resolveRecordedClaudeResumeTranscript({
      sessionId, metadata: { ...metadata, claudeTranscriptPath: join(configDir, 'projects', 'gone', `${sessionId}.jsonl`) }, configDir,
    })).resolves.toBe(nativePath);

    await rm(transcriptPath);
    await expect(resolveRecordedClaudeResumeTranscript({ sessionId, metadata, configDir })).resolves.toBeNull();
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
