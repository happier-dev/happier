import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { sealAccountScopedBlobCiphertext, admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { DEFAULT_PRISMA_SQLITE_BUSY_TIMEOUT_MS } from '@happier-dev/cli-common/firstPartyRuntime';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createPqEnrolledTestAccount, createTestAccountRecoveryAuth } from '../../src/testkit/auth';
import { buildTestAccountCliAuthCredentials } from '../../src/testkit/cliAuth';
import { startTestDaemon, stopDaemonFromHomeDir, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { enrollProjectDaemonHome } from '../../src/testkit/daemon/projectDaemonEnrollment';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { repoRootDir } from '../../src/testkit/paths';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';
import { initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: a schedule made in 0.2 on an encrypted Account', () => {
  let server: StartedServer | null = null;
  let daemon: StartedDaemon | null = null;
  let daemonHomeDir: string | null = null;

  afterEach(async () => {
    if (daemonHomeDir) await stopDaemonFromHomeDir(daemonHomeDir).catch(() => {});
    await daemon?.stop().catch(() => {});
    await server?.stop().catch(() => {});
    daemon = null;
    server = null;
    daemonHomeDir = null;
  });

  it('starts its new Session from the Run 0.2 had queued and from the next one', async () => {
    const testDir = run.testDir('automations-retained-new-session-encrypted');
    const port = await reserveAvailablePort();
    server = await startServerLight({ testDir, port, dbProvider: 'sqlite', extraEnv: { HAPPIER_PUBLIC_SERVER_URL: `http://127.0.0.1:${port}`,
      HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'required_e2ee' } });
    const features = await fetchJson<unknown>(`${server.baseUrl}/v1/features`);
    const homeId = FeaturesResponseSchema.parse(features.data).capabilities.serverIdentity.serverIdentityId;
    if (!homeId) throw new Error('Expected a Home identity');
    const enrolled = await createPqEnrolledTestAccount(server.baseUrl, homeId);
    // Enrollment retires the earlier sign-in proof.
    const auth = await createTestAccountRecoveryAuth(server.baseUrl, enrolled.auth, 'ml-dsa-65');
    const accountId = readAccountIdFromToken(auth.token);
    if (!accountId) throw new Error('Expected the test Account id');

    daemonHomeDir = resolve(join(testDir, 'daemon-home'));
    const workspaceDir = resolve(join(testDir, 'workspace'));
    await Promise.all([mkdir(daemonHomeDir, { recursive: true }), mkdir(workspaceDir, { recursive: true })]);
    // Its own repository: otherwise the Session's checkpoint covers the source checkout around this folder.
    await initGitRepo({ repoDir: workspaceDir });
    const { machineId } = await enrollProjectDaemonHome({ testDir, homeDir: daemonHomeDir, serverUrl: server.baseUrl, serverId: homeId,
      sourceOptions: ['--import', pathToFileURL(join(repoRootDir(), 'packages/cli-common/registerSourceRuntime.mjs')).href].join(' '),
      account: { auth, uiCredentials: buildTestAccountCliAuthCredentials({ auth, mode: 'dataKey' }) } });
    const startDaemon = (dir: string) => startTestDaemon({ testDir: dir, happyHomeDir: daemonHomeDir!, startupTimeoutMs: 180_000, env: {
      ...process.env, CI: '1', HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1', HAPPIER_HOME_DIR: daemonHomeDir!,
      HAPPIER_SERVER_URL: server!.baseUrl, HAPPIER_WEBAPP_URL: server!.baseUrl, HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(),
      HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
      HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'required_e2ee' } });
    daemon = await startDaemon(testDir);

    const sqlite = new DatabaseSync(join(server.dataDir, 'happier-server-light.sqlite'));
    try {
      sqlite.exec(`PRAGMA busy_timeout = ${DEFAULT_PRISMA_SQLITE_BUSY_TIMEOUT_MS}`);
      await waitFor(() => Boolean(sqlite.prepare('SELECT "installationId" AS id FROM "Machine" WHERE "id" = ?').get(machineId)?.id),
        { timeoutMs: 60_000, context: 'daemon machine registration' });

      // The rows an upgraded 0.2 Home holds: no recipe version, no admitted installation, a template sealed by 0.2.
      const [automationId, triggerId, queuedRunId] = ['retained-automation', 'retained-automation', 'retained-queued-run'];
      const now = Date.now();
      const templateCiphertext = JSON.stringify({ kind: 'happier_automation_template_encrypted_v1',
        payloadCiphertext: sealAccountScopedBlobCiphertext({ kind: 'automation_template_payload',
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
          material: { type: 'dataKey', machineKey: auth.accountMachineKey },
          payload: { directory: workspaceDir, prompt: 'RETAINED_NEW_SESSION_SCHEDULE', agent: 'claude', permissionMode: 'default' },
          randomBytes: length => new Uint8Array(randomBytes(length)) }) });
      sqlite.prepare(`INSERT INTO "Automation" ("id","accountId","name","enabled","targetType","templateCiphertext","templateVersion","createdAt","updatedAt")
        VALUES (?,?,?,1,'new_session',?,1,?,?)`).run(automationId, accountId, 'Made in 0.2', templateCiphertext, now, now);
      sqlite.prepare(`INSERT INTO "AutomationTrigger" ("id","automationId","kind","enabled","revision","scheduleKind","everyMs","nextRunAt","createdAt","updatedAt")
        VALUES (?,?,'schedule',1,0,'interval',1800000,?,?,?)`).run(triggerId, automationId, now - 1_000, now, now);
      sqlite.prepare(`INSERT INTO "AutomationAssignment" ("id","automationId","machineId","enabled","priority","createdAt","updatedAt")
        VALUES ('retained-assignment',?,?,1,100,?,?)`).run(automationId, machineId, now, now);
      sqlite.prepare(`INSERT INTO "AutomationRun" ("id","accountId","linkedAccountId","automationId","triggerId","state","scheduledAt","dueAt","causeKind","causeTriggerKind",
        "causeTriggerRevision","causeOccurredAt","causeScheduledFor","occurrenceKey","originKind","createdAt","updatedAt")
        VALUES (?,?,?,?,?,'queued',?,?,'trigger','schedule',0,?,?,substr(? || '_' || ? || '___________________________________________', 1, 43),'automation',?,?)`)
        .run(queuedRunId, accountId, accountId, automationId, triggerId, now, now, now, now, queuedRunId, triggerId, now, now);
      sqlite.prepare('INSERT INTO "AutomationRunAssignment" ("runId","machineId","priority") VALUES (?,?,100)').run(queuedRunId, machineId);

      const settledRuns = async (count: number) => {
        try {
          await waitFor(() => sqlite.prepare(`SELECT COUNT(*) AS n FROM "AutomationRun" WHERE "automationId" = ? AND "state" IN ('succeeded','failed')`)
            .get(automationId)?.n === count, { timeoutMs: 180_000, context: `retained schedule Run ${count}` });
        } catch (error) {
          const rows = sqlite.prepare('SELECT "id", "state", "errorCode" FROM "AutomationRun" WHERE "automationId" = ? ORDER BY "createdAt"')
            .all(automationId);
          throw new Error(`Retained schedule Run wait failed. Runs: ${JSON.stringify(rows)}`, { cause: error });
        }
        return sqlite.prepare('SELECT "state","errorCode","producedSessionId" FROM "AutomationRun" WHERE "automationId" = ? AND "state" <> \'queued\' ORDER BY "createdAt"')
          .all(automationId);
      };
      // A restart reads the queued work the way the first start after an upgrade does.
      await daemon.stop();
      daemon = await startDaemon(resolve(join(testDir, 'daemon-after-upgrade')));
      // The schedule is due as well: settling the queued Run lets this Home create the next one.
      const runs = await settledRuns(2);
      expect(runs).toEqual([1, 2].map(() => ({ state: 'succeeded', errorCode: null, producedSessionId: expect.any(String) })));

      for (const { producedSessionId } of runs) {
        const session = sqlite.prepare(`SELECT s."encryptionMode" AS mode, e."encryptedDataKey" AS key FROM "Session" s
          JOIN "SessionDataKeyEnvelope" e ON e."sessionId" = s."id" AND e."recipientAccountId" = s."accountId" WHERE s."id" = ?`).get(producedSessionId!);
        expect(session?.mode).toBe('e2ee');
        expect(readEncryptedDataKeyEnvelopeV1Tag(session!.key as Uint8Array)).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
      }
    } finally {
      sqlite.close();
    }
  }, 480_000);
});
