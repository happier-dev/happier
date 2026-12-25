import { waitForDaemonMachineId } from '../../src/testkit/uiE2e/daemonMachineId';
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import {
  ScmBackendDescribeResponseSchema,
  ScmCommitCreateResponseSchema,
  ScmDiffCommitResponseSchema,
  ScmDiffFileResponseSchema,
  ScmLogListResponseSchema,
  ScmStatusSnapshotResponseSchema,
} from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createTestAuth } from '../../src/testkit/auth';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { waitFor } from '../../src/testkit/timing';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { unwrapSerializedJsonValue } from '../../src/testkit/unwrapSerializedJsonValue';
import { createTestAccountMachineRpcClient } from '../../src/testkit/syntheticAgent/rpcClient';

const run = createRunDirs({ runLabel: 'core' });

type SafeParseResult<T> = { success: true; data: T } | { success: false };
type ParseSchema<T> = { safeParse: (input: unknown) => SafeParseResult<T> };

function runSapling(cwd: string, args: string[]): string {
  return execFileSync('sl', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function shouldRunSaplingIntegration(): boolean {
  const probe = spawnSync('sl', ['--version'], { encoding: 'utf8', stdio: 'ignore' });
  return probe.error == null;
}

type MachineListRow = { id?: unknown; dataEncryptionKey?: unknown };

function truncate(value: string, max = 220): string {
  const raw = String(value ?? '');
  if (raw.length <= max) return raw;
  return `${raw.slice(0, max)}…`;
}

async function callMachineRpc<TReq, TRes>(params: {
  rpc: ReturnType<typeof createTestAccountMachineRpcClient>;
  machineId: string;
  method: string;
  req: TReq;
  schema: ParseSchema<TRes>;
  timeoutMs?: number;
}): Promise<TRes> {
  let out: TRes | null = null;
  const fullMethod = `${params.machineId}:${params.method}`;

  await waitFor(
    async () => {
      const res = await params.rpc.call(fullMethod, params.req);
      if (!res) throw new Error('rpcCall returned null/undefined');
      if (res.ok !== true) {
        const errorCode = typeof res.errorCode === 'string' ? res.errorCode : '';
        const error = typeof res.error === 'string' ? res.error : '';
        throw new Error(`rpc ack not ok (errorCode=${errorCode || 'none'} error=${truncate(error) || 'none'})`);
      }
      const decrypted = res.result;
      if (!decrypted) throw new Error('failed to decrypt rpc result');
      const parsed = params.schema.safeParse(decrypted);
      if (!parsed.success) {
        throw new Error(
          `failed to parse rpc result as ${params.method} response: ${truncate(JSON.stringify(decrypted))}`,
        );
      }
      out = parsed.data;
      return true;
    },
    { timeoutMs: params.timeoutMs ?? 25_000, context: fullMethod },
  );

  if (!out) throw new Error(`RPC call did not return a valid response: ${params.method}`);
  return out;
}

describe.skipIf(!shouldRunSaplingIntegration())('core e2e: scm sapling machine RPC', () => {
  let server: StartedServer | null = null;
  let daemon: StartedDaemon | null = null;

  afterAll(async () => {
    await daemon?.stop().catch(() => {});
    await server?.stop();
  });

  it('returns live sapling backend snapshot/diff/log over encrypted machine RPC', async () => {
    const testDir = run.testDir('scm-session-rpc-sapling');
    server = await startServerLight({ testDir, dbProvider: 'sqlite' });
    const serverBaseUrl = server.baseUrl;
    const auth = await createTestAuth(serverBaseUrl);

    const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
    const workspaceDir = resolve(join(testDir, 'workspace'));
    await mkdir(daemonHomeDir, { recursive: true });
    await mkdir(workspaceDir, { recursive: true });

    const seeded = await seedCliAuthForTestAccount({ cliHome: daemonHomeDir, serverUrl: serverBaseUrl, auth, mode: 'legacy' });

    runSapling(workspaceDir, ['init']);
    runSapling(workspaceDir, ['config', '--local', 'ui.username', 'Test User <test@example.com>']);
    await writeFile(join(workspaceDir, 'README.md'), '# SCM e2e\n', 'utf8');
    runSapling(workspaceDir, ['commit', '-A', '-m', 'initial commit']);
    await writeFile(join(workspaceDir, 'README.md'), '# SCM e2e\n\npending line\n', 'utf8');

    daemon = await startTestDaemon({
      testDir,
      happyHomeDir: daemonHomeDir,
      env: {
        ...process.env,
        // The CLI source-entrypoint path is already covered by cliDist tests; this lane
        // only needs the daemon/bootstrap contract and is more stable on the source path.
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        CI: '1',
        HAPPIER_VARIANT: 'dev',
        HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_HOME_DIR: daemonHomeDir,
        HAPPIER_SERVER_URL: serverBaseUrl,
        HAPPIER_WEBAPP_URL: serverBaseUrl,
      },
    });
    const machineId = await waitForDaemonMachineId({ cliHomeDir: daemonHomeDir });
    const rpc = createTestAccountMachineRpcClient({ auth, token: seeded.token, serverUrl: serverBaseUrl, mode: 'legacy' });

    const describeRes = await callMachineRpc({
      rpc,
      machineId,
      method: RPC_METHODS.SCM_BACKEND_DESCRIBE,
      req: { cwd: workspaceDir },
      schema: ScmBackendDescribeResponseSchema,
    });
    expect(describeRes.success).toBe(true);
    if (describeRes.success) {
      expect(describeRes.backendId).toBe('sapling');
    }

    const snapshotRes = await callMachineRpc({
      rpc,
      machineId,
      method: RPC_METHODS.SCM_STATUS_SNAPSHOT,
      req: { cwd: workspaceDir },
      schema: ScmStatusSnapshotResponseSchema,
    });
    expect(snapshotRes.success).toBe(true);
    if (snapshotRes.success) {
      expect(snapshotRes.snapshot).toBeDefined();
      const snapshot = snapshotRes.snapshot;
      if (!snapshot) throw new Error('Missing snapshot payload');
      expect(snapshot.repo.isRepo).toBe(true);
      expect(snapshot.repo.backendId).toBe('sapling');
      expect(snapshot.totals.pendingFiles).toBeGreaterThanOrEqual(1);
    }

    const diffRes = await callMachineRpc({
      rpc,
      machineId,
      method: RPC_METHODS.SCM_DIFF_FILE,
      req: { cwd: workspaceDir, path: 'README.md', area: 'pending' },
      schema: ScmDiffFileResponseSchema,
    });
    expect(diffRes.success).toBe(true);
    if (diffRes.success) {
      expect(diffRes.diff).toContain('pending line');
    }

    await writeFile(join(workspaceDir, 'NOTES.md'), 'leftover file\n', 'utf8');

    const pathScopedCommitRes = await callMachineRpc({
      rpc,
      machineId,
      method: RPC_METHODS.SCM_COMMIT_CREATE,
      req: {
        cwd: workspaceDir,
        message: 'e2e path-scoped commit',
        scope: { kind: 'paths', include: ['README.md'] },
      },
      schema: ScmCommitCreateResponseSchema,
    });
    expect(pathScopedCommitRes.success).toBe(true);

    const snapshotAfterPathScopedCommitRes = await callMachineRpc({
      rpc,
      machineId,
      method: RPC_METHODS.SCM_STATUS_SNAPSHOT,
      req: { cwd: workspaceDir },
      schema: ScmStatusSnapshotResponseSchema,
    });
    expect(snapshotAfterPathScopedCommitRes.success).toBe(true);
    if (snapshotAfterPathScopedCommitRes.success) {
      const snapshot = snapshotAfterPathScopedCommitRes.snapshot;
      expect(snapshot?.totals.untrackedFiles).toBeGreaterThanOrEqual(1);
    }

    const commitRes = await callMachineRpc({
      rpc,
      machineId,
      method: RPC_METHODS.SCM_COMMIT_CREATE,
      req: {
        cwd: workspaceDir,
        message: 'e2e atomic commit',
        scope: { kind: 'all-pending' },
      },
      schema: ScmCommitCreateResponseSchema,
    });
    expect(commitRes.success).toBe(true);

    const snapshotAfterCommitRes = await callMachineRpc({
      rpc,
      machineId,
      method: RPC_METHODS.SCM_STATUS_SNAPSHOT,
      req: { cwd: workspaceDir },
      schema: ScmStatusSnapshotResponseSchema,
    });
    expect(snapshotAfterCommitRes.success).toBe(true);
    if (snapshotAfterCommitRes.success) {
      const snapshot = snapshotAfterCommitRes.snapshot;
      expect(snapshot?.totals.pendingFiles).toBe(0);
      expect(snapshot?.totals.includedFiles).toBe(0);
      expect(snapshot?.totals.untrackedFiles).toBe(0);
    }

    const logRes = await callMachineRpc({
      rpc,
      machineId,
      method: RPC_METHODS.SCM_LOG_LIST,
      req: { cwd: workspaceDir, limit: 10, skip: 0 },
      schema: ScmLogListResponseSchema,
    });
    expect(logRes.success).toBe(true);
    if (!logRes.success || !logRes.entries || logRes.entries.length === 0) {
      throw new Error('Missing log entries');
    }
    expect(logRes.entries[0]?.subject).toBe('e2e atomic commit');

    const commitDiffRes = await callMachineRpc({
      rpc,
      machineId,
      method: RPC_METHODS.SCM_DIFF_COMMIT,
      req: { cwd: workspaceDir, commit: logRes.entries[0]!.sha },
      schema: ScmDiffCommitResponseSchema,
    });
    expect(commitDiffRes.success).toBe(true);
    if (commitDiffRes.success) {
      expect(commitDiffRes.diff).toContain('diff --git');
    }
  }, 150_000);
});
