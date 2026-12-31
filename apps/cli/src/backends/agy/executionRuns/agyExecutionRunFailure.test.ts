import { chmod, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createExecutionRunBackend } from '@/agent/executionRuns/runtime/createExecutionRunBackend';
import { withTempDir } from '@/testkit/fs/tempDir';
import { openSqliteDatabaseSync } from '@/utils/sqlite/sqliteSync';

const PARENT_SELECTIONS = JSON.stringify([{ kind: 'profile', serviceId: 'antigravity', profileId: 'parent' }]);
const CHILD_SELECTIONS = JSON.stringify([{ kind: 'profile', serviceId: 'antigravity', profileId: 'child-b' }]);

afterEach(() => vi.unstubAllEnvs());

async function writeRefusingAgyFixture(dir: string): Promise<string> {
  const script = writeAcpTestAgentScript({
    dir,
    fileName: 'agy-refuse-probe',
    source: `#!${process.execPath}
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const request = JSON.parse(line);
        if (request.method === 'initialize') {
          process.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: request.id,
            result: {
              protocolVersion: 1,
              agentInfo: { name: 'Antigravity ACP Server', version: '1.6.4' },
              agentCapabilities: { loadSession: true },
            },
          }) + '\\n');
        } else if (request.method === 'session/new') {
          process.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: request.id,
            result: {
              sessionId: 'agy-err-session',
              modes: {
                currentModeId: 'default',
                availableModes: [
                  { id: 'default', name: 'Default' },
                  { id: 'accept-edits', name: 'Accept edits' },
                  { id: 'plan', name: 'Plan' },
                ],
              },
            },
          }) + '\\n');
        } else if (request.method === 'session/prompt') {
          process.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: request.id,
            result: { stopReason: 'refusal' },
          }) + '\\n');
        } else {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: {} }) + '\\n');
        }
      });
    `,
  });
  await chmod(script, 0o755);
  return script;
}

async function writeErrorStepDatabase(profileDir: string, sessionId: string, body: string): Promise<void> {
  const convDir = join(profileDir, 'antigravity-cli', 'conversations');
  await mkdir(convDir, { recursive: true });
  const db = openSqliteDatabaseSync(join(convDir, `${sessionId}.db`));
  try {
    db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL, step_payload BLOB)');
    const insert = db.prepare('INSERT INTO steps (idx, step_type, step_payload) VALUES (?, ?, ?)');
    insert.run(1, 14, Buffer.from('user prompt'));
    insert.run(2, 17, Buffer.from(body));
  } finally {
    db.close();
  }
}

describe.skipIf(process.platform === 'win32')('agy execution-run failure classification', () => {
  it('propagates refusal outcome and reads error details from the child profile rather than the stripped parent profile', async () => {
    await withTempDir('agy-exec-run-failure-', async (dir) => {
      const agy = await writeRefusingAgyFixture(dir);
      const parentProfile = join(dir, 'parent-cs');
      const childProfile = join(dir, 'child-cs');
      await writeErrorStepDatabase(
        parentProfile,
        'agy-err-session',
        JSON.stringify({ reason: 'API_KEY_INVALID' }),
      );
      await writeErrorStepDatabase(
        childProfile,
        'agy-err-session',
        JSON.stringify({
          reason: 'VALIDATION_REQUIRED',
          validation_url: 'https://accounts.google.com/o/oauth2/auth?verify=child',
        }),
      );

      vi.stubEnv('HAPPIER_AGY_PATH', agy);
      vi.stubEnv('GEMINI_HOME', parentProfile);
      vi.stubEnv('HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON', PARENT_SELECTIONS);
      vi.stubEnv('HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON', JSON.stringify(['GEMINI_HOME']));

      const backend = createExecutionRunBackend({
        cwd: dir,
        runId: 'run_agy_err_record',
        backendId: 'agy',
        backendTarget: { kind: 'builtInAgent', agentId: 'agy' },
        permissionMode: 'workspace_write',
        start: { intent: 'delegate', retentionPolicy: 'ephemeral' },
        connectedServicesEnv: {
          GEMINI_HOME: childProfile,
          HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: CHILD_SELECTIONS,
        },
      });
      try {
        const { sessionId } = await backend.startSession();
        await backend.sendPrompt(sessionId, 'trigger refusal');
        const outcome = await backend.waitForResponseComplete?.();
        expect(outcome).toEqual({ kind: 'refused', stopReason: 'refusal' });

        const failure = await backend.classifyAssistantTurnFailure?.({
          text: '\n⚠ Verification required\n',
          lastMessageText: '\n⚠ Verification required\n',
          turnText: '\n⚠ Verification required\n',
          stopReason: outcome?.kind === 'refused' ? outcome.stopReason : null,
          providerSessionId: sessionId,
        });
        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error & { runtimeAuthClassification?: unknown }).runtimeAuthClassification).toMatchObject({
          kind: 'validation',
          serviceId: 'antigravity',
          action: {
            kind: 'open_url',
            url: 'https://accounts.google.com/o/oauth2/auth?verify=child',
          },
        });
      } finally {
        await backend.dispose();
      }
    });
  });

  it('reads native machine-profile error details when parent connected-service env is stripped', async () => {
    await withTempDir('agy-exec-run-native-failure-', async (dir) => {
      const agy = await writeRefusingAgyFixture(dir);
      const fakeHome = join(dir, 'home');
      const machineProfile = join(fakeHome, '.gemini');
      const parentProfile = join(dir, 'parent-cs');
      await mkdir(fakeHome, { recursive: true });
      await writeErrorStepDatabase(
        parentProfile,
        'agy-err-session',
        JSON.stringify({ reason: 'API_KEY_INVALID' }),
      );
      await writeErrorStepDatabase(
        machineProfile,
        'agy-err-session',
        JSON.stringify({
          reason: 'VALIDATION_REQUIRED',
          validation_url: 'https://accounts.google.com/o/oauth2/auth?verify=native',
        }),
      );

      vi.stubEnv('HOME', fakeHome);
      vi.stubEnv('HAPPIER_AGY_PATH', agy);
      vi.stubEnv('GEMINI_HOME', parentProfile);
      vi.stubEnv('HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON', PARENT_SELECTIONS);
      vi.stubEnv('HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON', JSON.stringify(['GEMINI_HOME']));

      const backend = createExecutionRunBackend({
        cwd: dir,
        runId: 'run_agy_native_err_record',
        backendId: 'agy',
        backendTarget: { kind: 'builtInAgent', agentId: 'agy' },
        permissionMode: 'workspace_write',
        start: { intent: 'delegate', retentionPolicy: 'ephemeral' },
      });
      try {
        const { sessionId } = await backend.startSession();
        const failure = await backend.classifyAssistantTurnFailure?.({
          text: '\n⚠ Verification required\n',
          lastMessageText: '\n⚠ Verification required\n',
          turnText: '\n⚠ Verification required\n',
          stopReason: 'end_turn',
          providerSessionId: sessionId,
        });
        expect((failure as Error & { runtimeAuthClassification?: unknown }).runtimeAuthClassification).toMatchObject({
          kind: 'validation',
          action: {
            kind: 'open_url',
            url: 'https://accounts.google.com/o/oauth2/auth?verify=native',
          },
        });
      } finally {
        await backend.dispose();
      }
    });
  });
});
