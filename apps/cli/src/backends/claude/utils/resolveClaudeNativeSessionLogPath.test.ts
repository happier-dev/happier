import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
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
