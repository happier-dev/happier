// @happier-test-preparation host-native
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { readNonAuthoritativeLinkedExternalSessionV1FromMetadata } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { decryptDataKeyBase64, encryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';
import { callMachineRpc } from '../../../../apps/cli/src/session/transport/rpc/machineRpc';

const run = createRunDirs({ runLabel: 'released-link' });

describe('a conversation linked in release 0.2', () => {
  let home: ProjectDaemonFixture | undefined;
  afterEach(async () => { await home?.stop(); home = undefined; });

  // 'predecessor' is an encrypted Account as release 0.2 made it.
  it.each(['plain', 'predecessor'] as const)('is opened and imported on its computer (%s Account)', async (kind) => {
    const testDir = run.testDir(`claude-${kind}`);
    const project = join(testDir, 'project');
    const configDir = join(testDir, 'claude-config');
    const remoteSessionId = '88888888-8888-4888-8888-888888888888';
    const day = join(configDir, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'));
    await mkdir(project, { recursive: true });
    await mkdir(day, { recursive: true });
    const line = (role: 'user' | 'assistant', uuid: string, parentUuid: string | null, text: string, second: number) => JSON.stringify({
      type: role, uuid, parentUuid, sessionId: remoteSessionId, cwd: project, timestamp: `2026-12-24T00:00:0${second}.000Z`,
      message: role === 'user' ? { role, content: text } : { role, id: `msg-${uuid}`, type: 'message', model: 'stand-in', content: [{ type: 'text', text }] } });
    await writeFile(join(day, `${remoteSessionId}.jsonl`), `${line('user', 'u1', null, 'ASKED_BEFORE', 1)}\n${line('assistant', 'a1', 'u1', 'REPLIED_BEFORE', 2)}\n`);

    home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal', serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: kind === 'plain' ? 'plain' : 'e2ee' } });
    const { server } = home;
    const account = await home.createAccount('owner', kind === 'plain' ? { encryptionMode: 'plain' } : { encryption: 'predecessor' });
    const machine = await home.enrollDaemon(account, { workspaceDir: project, env: { HAPPIER_CLAUDE_CONFIG_DIR: configDir } });
    const machineId = machine.target.machineId;
    const databases = (await readdir(server.dataDir, { recursive: true })).map(String).filter(name => name.endsWith('.sqlite'));
    const database = <Result>(readOnly: boolean, use: (db: DatabaseSync) => Result) => {
      const db = new DatabaseSync(join(server.dataDir, databases[0]!), { readOnly, timeout: 30_000 });
      try { return use(db); } finally { db.close(); }
    };
    // The product's own call finds the key this computer is reached with.
    const call = async (method: string, request: unknown) => await callMachineRpc({ credentials: account.credentials, serverUrl: server.baseUrl,
      machineId, method, request, timeoutMs: 300_000 })
      .then(result => ({ ok: true as const, result }), (error: unknown) => ({ ok: false as const, error: String(error) }));
    const source = { kind: 'claudeConfig' as const, configDir };
    type Candidate = Readonly<{ remoteSessionId: string; linkData?: unknown }>;
    let candidate: Candidate | undefined;
    let answer: Awaited<ReturnType<typeof call>> | undefined;
    await waitFor(async () => {
      answer = await call(RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST, { machineId, agentId: 'claude', source, limit: 20 });
      candidate = answer.ok ? (answer.result as { candidates?: Candidate[] })?.candidates?.find(entry => entry.remoteSessionId === remoteSessionId) : undefined;
      return candidate !== undefined;
    }, { timeoutMs: 120_000, intervalMs: 5_000, context: 'the conversation is listed' })
      .catch((error: unknown) => { throw new Error(JSON.stringify(answer), { cause: error }); });
    const opened = await call(RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE, { machineId, agentId: 'claude', remoteSessionId,
      titleHint: 'Garden', directoryHint: project, source, ...(candidate?.linkData ? { linkData: candidate.linkData } : {}) });
    expect(opened, JSON.stringify(opened)).toMatchObject({ ok: true, result: { ok: true, sessionId: expect.any(String) } });
    const sessionId = (opened as { result: { sessionId: string } }).result.sessionId;

    // The row as a released 0.2.29 Home left it: the link names neither the Agent's plugin nor the project.
    const linkedAtMs = 1_700_000_000_000;
    const released = { tag: `direct:v1:${'a'.repeat(64)}`, path: project, host: 'workstation', machineId, flavor: 'claude',
      directSessionV1: { v: 1, providerId: 'claude', machineId, remoteSessionId, source, linkedAtMs },
      name: 'Garden', claudeSessionId: remoteSessionId };
    const { selectedSecret } = await account.readSessionCrypto(sessionId);
    const stored = selectedSecret ? encryptDataKeyBase64(released, selectedSecret) : JSON.stringify(released);
    await machine.restart(async () => { database(false, db => db.prepare(`update Session set metadata = ?, metadataLayoutVersion = 0, metadataBytes = null, ownerMetadata = null,
      displayProjectionV1 = null, metadataVersion = metadataVersion + 1 where id = ?`).run(stored, sessionId)); });

    let status: Awaited<ReturnType<typeof call>> | undefined;
    await waitFor(async () => {
      status = await call(RPC_METHODS.DAEMON_EXTERNAL_SESSION_STATUS_GET, { machineId, sessionId, agentId: 'claude', remoteSessionId, source });
      return status.ok;
    }, { timeoutMs: 300_000, intervalMs: 5_000, context: 'the link is opened on its computer' });
    expect(status, JSON.stringify(status)).toMatchObject({ ok: true, result: { ok: true, canTakeOverPersist: true } });
    const metadata = await account.readSessionMetadata(sessionId).catch(async (error: unknown) => {
      const logs = (await readdir(testDir, { recursive: true })).filter(name => /server\.attempt-\d+\.std(out|err)\.log$/.test(name));
      const lines = (await Promise.all(logs.map(async name => await readFile(join(testDir, name), 'utf8')))).join('\n').split('\n');
      throw new Error(lines.filter(line => /error/i.test(line)).slice(-12).join('\n').slice(-6_000), { cause: error });
    });
    const linked = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadata);
    expect(linked).toMatchObject({ remoteSessionId, qualifiedIdentity: { agent: { localId: 'claude' } } });

    const started = await call(RPC_METHODS.DAEMON_EXTERNAL_SESSION_MATERIALIZE_START, { request: { v: 1, idempotencyKey: `released-${randomUUID()}`, sessionId,
      plan: 'materialize', targetStorageMode: 'external-linked', targetRuntimeMode: null } });
    expect(started, JSON.stringify(started)).toMatchObject({ ok: true, result: { ok: true } });
    const rows = () => database(true, db => ({
      state: (db.prepare('select currentStorageState as state from Session where id = ?').get(sessionId) as { state: string }).state,
      text: db.prepare('select content, contentBytes from SessionMessage where sessionId = ? order by seq').all(sessionId)
        .map(({ content, contentBytes }) => selectedSecret
          ? JSON.stringify(decryptDataKeyBase64(Buffer.from(contentBytes as Uint8Array).toString('base64'), selectedSecret))
          : typeof content === 'string' ? content : Buffer.from(content as Uint8Array).toString('utf8')),
    }));
    await waitFor(() => rows().state === 'snapshot_complete', { timeoutMs: 300_000, intervalMs: 1_000, context: 'the conversation is imported' });
    const { text } = rows();
    expect(text).toHaveLength(2);
    expect(text[0]).toContain('ASKED_BEFORE');
    expect(text[1]).toContain('REPLIED_BEFORE');
  }, 1_800_000);
});
