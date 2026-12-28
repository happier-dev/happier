import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import {
  accountSettingsParse,
  readExternalSessionFollowPolicyV1,
  readNonAuthoritativeLinkedExternalSessionV1FromMetadata,
} from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { upsertEncryptedAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { createTestAuth, type TestAuth } from '../../src/testkit/auth';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import {
  readDaemonDiagnostics,
  replaceTestDaemonWithoutStoppingSessions,
  startTestDaemon,
  type StartedDaemon,
} from '../../src/testkit/daemon/daemon';
import { fetchSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { createTestAccountMachineRpcClient, unwrapDataKeyRpcResult } from '../../src/testkit/syntheticAgent/rpcClient';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: direct OpenCode sessions browse/link/tail', () => {
  let appServer: StartedServer | null = null;
  let daemon: StartedDaemon | null = null;
  let retiredDaemon: StartedDaemon | null = null;
  let fakeOpenCodeServer: Server | null = null;
  const daemonStartupTimeoutMs = 90_000;

  type OpenCodeV1Session = Readonly<{
    id: string;
    title: string;
    directory: string;
    time: { created: number; updated: number };
  }>;

  function openCodeV1TextMessage(
    sessionID: string,
    id: string,
    role: 'user' | 'assistant',
    text: string,
    created: number,
  ) {
    return {
      info: {
        id,
        sessionID,
        role,
        time: role === 'assistant' ? { created, completed: created } : { created },
      },
      parts: [{ id: `part-${id}`, sessionID, messageID: id, type: 'text', text }],
    };
  }

  const openCodeMessages: Array<ReturnType<typeof openCodeV1TextMessage>> = [];
  const openCodeSseClients = new Set<ServerResponse>();
  const openCodeRequests: string[] = [];
  let openCodeObserverConnectionCount = 0;
  let openCodeMessageReadCount = 0;
  let holdNextOpenCodeMessageRead: Promise<void> | null = null;

  async function startOpenCodeV1Fixture(session: OpenCodeV1Session, status: 'busy' | 'idle') {
    const sessionPath = `/session/${session.id}`;
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      openCodeRequests.push(`${req.method} ${url.pathname}`);
      const json = (body: unknown) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.method === 'GET') {
        switch (url.pathname) {
          case '/global/health':
            return json({ healthy: true, version: '1.19.6' });
          case '/experimental/session':
            return json([session]);
          case '/session/status':
            return json({ [session.id]: { type: status } });
          case sessionPath:
            return json(session);
          case `${sessionPath}/message`: {
            openCodeMessageReadCount += 1;
            const before = url.searchParams.get('before');
            const end = before === null ? openCodeMessages.length : openCodeMessages.findIndex(message => message.info.id === before);
            const limit = Number(url.searchParams.get('limit') ?? openCodeMessages.length);
            const start = Math.max(0, end - limit);
            const page = openCodeMessages.slice(start, end);
            const hold = holdNextOpenCodeMessageRead;
            holdNextOpenCodeMessageRead = null;
            if (hold) await hold;
            if (res.destroyed) return;
            if (start > 0) res.setHeader('x-next-cursor', page[0]!.info.id);
            return json(page);
          }
          case '/global/event':
            res.writeHead(200, {
              'cache-control': 'no-cache',
              connection: 'keep-alive',
              'content-type': 'text/event-stream',
            });
            openCodeSseClients.add(res);
            openCodeObserverConnectionCount += 1;
            res.write('data: {"payload":{"type":"server.connected","properties":{}}}\n\n');
            res.once('close', () => openCodeSseClients.delete(res));
            return;
        }
      }
      res.writeHead(404).end();
    });
    fakeOpenCodeServer = server;
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing OpenCode fixture address');
    return { kind: 'opencodeServer', baseUrl: `http://127.0.0.1:${address.port}` } as const;
  }

  async function configureOpenCodeFixture(
    baseUrl: string,
    auth: TestAuth,
    openCodeBaseUrl: string,
    keepPassivelyFollowingAfterRestart = false,
  ) {
    await upsertEncryptedAccountSettingsV2({
      baseUrl,
      token: auth.token,
      material: { type: 'dataKey', machineKey: auth.accountMachineKey },
      settings: accountSettingsParse({
        opencodeServerBaseUrl: openCodeBaseUrl,
        externalSessionsSettingsV1: { v: 1, keepPassivelyFollowingAfterRestart },
      }),
    });
  }

  const emitOpenCodeEvent = (event: Record<string, unknown>) => {
    const frame = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of openCodeSseClients) client.write(frame);
  };

  const closeFakeOpenCodeServer = async (): Promise<void> => {
    const server = fakeOpenCodeServer;
    fakeOpenCodeServer = null;
    for (const client of openCodeSseClients) client.end();
    openCodeSseClients.clear();
    if (!server) return;
    await new Promise<void>((resolveClose) => {
      server.close(() => resolveClose());
      server.closeAllConnections();
    });
  };

  afterEach(async () => {
    const cleanupErrors: Error[] = [];
    await daemon?.stop().catch((error: unknown) => {
      cleanupErrors.push(error instanceof Error ? error : new Error(String(error)));
    });
    daemon = null;
    await retiredDaemon?.proc.stop().catch((error: unknown) => {
      cleanupErrors.push(error instanceof Error ? error : new Error(String(error)));
    });
    retiredDaemon = null;
    await closeFakeOpenCodeServer().catch(() => {});
    openCodeMessages.length = 0;
    openCodeRequests.length = 0;
    openCodeObserverConnectionCount = 0;
    openCodeMessageReadCount = 0;
    holdNextOpenCodeMessageRead = null;
    await appServer?.stop().catch(() => {});
    appServer = null;
    if (cleanupErrors.length === 1) throw cleanupErrors[0];
    if (cleanupErrors.length > 1) throw new AggregateError(cleanupErrors, 'OpenCode restart teardown failed');
  });

  afterAll(async () => {
    await daemon?.stop().catch(() => {});
    await retiredDaemon?.proc.stop().catch(() => {});
    await appServer?.stop().catch(() => {});
    await closeFakeOpenCodeServer().catch(() => {});
  });

  it('lists provider-backed OpenCode sessions, links one idempotently, and tails appended server messages', async () => {
    const testDir = run.testDir('direct-sessions-opencode-browse-tail');
    const daemonHomeDir = resolve(join(testDir, 'daemon-home'));

    await mkdir(daemonHomeDir, { recursive: true });

    const remoteSessionId = 'sess-opencode-direct-core';
    const directory = '/tmp/opencode-direct-core-project';
    const startedAt = Date.parse('2026-03-05T10:00:00.000Z');
    openCodeMessages.push(
      openCodeV1TextMessage(remoteSessionId, 'oc-user-1', 'user', 'older opencode direct message', startedAt + 1_000),
      openCodeV1TextMessage(remoteSessionId, 'oc-agent-1', 'assistant', 'older opencode direct reply', startedAt + 2_000),
      openCodeV1TextMessage(remoteSessionId, 'oc-user-2', 'user', 'latest opencode direct message', startedAt + 3_000),
      openCodeV1TextMessage(remoteSessionId, 'oc-agent-2', 'assistant', 'latest opencode direct reply', startedAt + 4_000),
    );
    const source = await startOpenCodeV1Fixture({
      id: remoteSessionId,
      title: 'OpenCode direct core session',
      directory,
      time: { created: startedAt, updated: startedAt + 4_000 },
    }, 'busy');

    appServer = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1',
        HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
      },
    });
    const auth = await createTestAuth(appServer.baseUrl);
    await configureOpenCodeFixture(appServer.baseUrl, auth, source.baseUrl);

    const seeded = await seedCliAuthForTestAccount({
      cliHome: daemonHomeDir,
      serverUrl: appServer.baseUrl,
      auth,
      mode: 'dataKey',
    });

    daemon = await startTestDaemon({
      testDir,
      happyHomeDir: daemonHomeDir,
      startupTimeoutMs: daemonStartupTimeoutMs,
      env: {
        ...process.env,
        CI: '1',
        HAPPIER_HOME_DIR: daemonHomeDir,
        HAPPIER_SERVER_URL: appServer.baseUrl,
        HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
      },
    });

    const machineRpc = createTestAccountMachineRpcClient({ auth, token: seeded.token, serverUrl: appServer.baseUrl });

    let candidatesResult: any = null;
    await waitFor(
      async () => {
        const res = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST}`, {
          machineId: seeded.machineId,
          providerId: 'opencode',
          source,
          limit: 20,
        });
        if (!res.ok) return false;
        candidatesResult = res.result;
        if ((candidatesResult as { ok?: unknown })?.ok === false) {
          throw new Error(`direct OpenCode candidates rpc returned ${JSON.stringify(candidatesResult)}`);
        }
        return Array.isArray((candidatesResult as any)?.candidates) && (candidatesResult as any).candidates.length > 0;
      },
      { timeoutMs: 30_000, context: 'direct OpenCode candidates available' },
    );

    expect(candidatesResult).toEqual(expect.objectContaining({
      ok: true,
      candidates: expect.arrayContaining([
        expect.objectContaining({
          remoteSessionId,
          title: 'OpenCode direct core session',
          cwd: directory,
          updatedAtMs: startedAt + 4_000,
        }),
      ]),
    }));

    const firstLink = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE}`, {
      machineId: seeded.machineId,
      providerId: 'opencode',
      remoteSessionId,
      titleHint: 'OpenCode direct core session',
      directoryHint: directory,
      source,
    });
    const firstLinkResult = unwrapDataKeyRpcResult(firstLink, 'direct OpenCode first link');
    expect(firstLinkResult).toEqual(expect.objectContaining({
      ok: true,
      created: true,
    }));

    const secondLink = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE}`, {
      machineId: seeded.machineId,
      providerId: 'opencode',
      remoteSessionId,
      titleHint: 'OpenCode direct core session',
      directoryHint: directory,
      source,
    });
    const secondLinkResult = unwrapDataKeyRpcResult(secondLink, 'direct OpenCode second link');
    expect((secondLinkResult as any)?.sessionId).toBe((firstLinkResult as any)?.sessionId);
    expect(secondLinkResult).toEqual(expect.objectContaining({
      ok: true,
      created: false,
    }));

    const page = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_PAGE}`, {
      machineId: seeded.machineId,
      providerId: 'opencode',
      remoteSessionId,
      source,
      direction: 'older',
      maxItems: 2,
    });
    const pageResult = unwrapDataKeyRpcResult(page, 'direct OpenCode transcript page');
    expect(pageResult).toEqual(expect.objectContaining({
      ok: true,
      hasMore: true,
      items: expect.arrayContaining([
        expect.objectContaining({
          raw: expect.objectContaining({
            role: 'user',
          }),
        }),
      ]),
    }));
    expect(((pageResult as any).items as any[]).some((item) => item?.raw?.content?.text === 'latest opencode direct message')).toBe(true);

    const tailStart = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER}`, {
      machineId: seeded.machineId,
      providerId: 'opencode',
      remoteSessionId,
      source,
      cursor: 'tail',
    });
    const tailStartResult = unwrapDataKeyRpcResult(tailStart, 'direct OpenCode transcript tail start');
    expect(tailStartResult).toEqual(expect.objectContaining({
      ok: true,
      items: [],
    }));

    openCodeMessages.push(openCodeV1TextMessage(
      remoteSessionId, 'oc-user-3', 'user', 'appended opencode direct message', startedAt + 5_000,
    ));

    let tailResult: any = null;
    await waitFor(
      async () => {
        const res = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER}`, {
          machineId: seeded.machineId,
          providerId: 'opencode',
          remoteSessionId,
          source,
          cursor: (pageResult as { tailCursor: string }).tailCursor,
        });
        if (!res.ok) return false;
        tailResult = unwrapDataKeyRpcResult(res, 'direct OpenCode transcript tail read_after');
        return Array.isArray((tailResult as any)?.items) && (tailResult as any).items.some((item: any) => item?.raw?.content?.text === 'appended opencode direct message');
      },
      { timeoutMs: 20_000, context: 'direct OpenCode tail catches appended message' },
    );

    expect(tailResult).toEqual(expect.objectContaining({
      ok: true,
      items: expect.arrayContaining([
        expect.objectContaining({
          raw: expect.objectContaining({
            role: 'user',
            content: expect.objectContaining({
              text: 'appended opencode direct message',
            }),
          }),
        }),
      ]),
    }));
  }, 300_000);

  it('drops an in-flight pre-restart observation read and restores one current OpenCode demand before applying a bounded refresh', async () => {
    const testDir = run.testDir('direct-sessions-opencode-observation-restart-refresh');
    const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
    const remoteSessionId = 'sess-opencode-observation-restart';
    const directory = '/tmp/opencode-observation-restart-project';
    await mkdir(daemonHomeDir, { recursive: true });

    const startedAt = Date.parse('2026-07-25T10:00:00.000Z');
    const staleMessageAt = startedAt + 1_000;
    const currentMessageAt = startedAt + 2_000;
    openCodeMessages.push(openCodeV1TextMessage(
      remoteSessionId, 'oc-observe-seed', 'assistant', 'OpenCode observation seed', startedAt,
    ));
    const source = await startOpenCodeV1Fixture({
      id: remoteSessionId,
      title: 'OpenCode observation restart fixture',
      directory,
      time: { created: startedAt, updated: startedAt },
    }, 'idle');

    appServer = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1',
        HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
      },
    });
    const auth = await createTestAuth(appServer.baseUrl);
    await configureOpenCodeFixture(appServer.baseUrl, auth, source.baseUrl, true);
    const seeded = await seedCliAuthForTestAccount({
      cliHome: daemonHomeDir,
      serverUrl: appServer.baseUrl,
      auth,
      mode: 'dataKey',
    });
    const daemonEnv = {
      ...process.env,
      CI: '1',
      HAPPIER_HOME_DIR: daemonHomeDir,
      HAPPIER_SERVER_URL: appServer.baseUrl,
      HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
      HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
    };
    daemon = await startTestDaemon({
      testDir,
      happyHomeDir: daemonHomeDir,
      startupTimeoutMs: daemonStartupTimeoutMs,
      env: daemonEnv,
    });
    const originalDaemonPid = daemon.state.pid;
    const machineRpc = createTestAccountMachineRpcClient({ auth, token: seeded.token, serverUrl: appServer.baseUrl });
    const route = (method: string) => `${seeded.machineId}:${method}`;
    const link = unwrapDataKeyRpcResult(await machineRpc.call(route(RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE), {
      machineId: seeded.machineId,
      providerId: 'opencode',
      remoteSessionId,
      titleHint: 'OpenCode observation restart fixture',
      directoryHint: directory,
      source,
    }), 'OpenCode observation restart link') as { ok: boolean; sessionId: string };
    expect(link, link.ok ? undefined : JSON.stringify({
      requests: openCodeRequests,
      daemon: await readDaemonDiagnostics(daemon),
    })).toEqual(expect.objectContaining({ ok: true }));
    expect(openCodeRequests).toContain(`GET /session/${remoteSessionId}`);
    const linkedMetadata = await fetchSessionMetadataV2({
      baseUrl: appServer.baseUrl,
      token: auth.token,
      sessionId: link.sessionId,
      machineKeys: [auth.accountMachineKey],
    });
    const linkedSource = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(linkedMetadata)?.source;
    expect(linkedSource).toEqual({ ...source, directory });

    const attach = unwrapDataKeyRpcResult(await machineRpc.call(route(RPC_METHODS.DAEMON_EXTERNAL_SESSION_ATTACH), {
      machineId: seeded.machineId,
      sessionId: link.sessionId,
      providerId: 'opencode',
      remoteSessionId,
      source: linkedSource,
      ttlMs: 60_000,
    }), 'OpenCode observation restart attach') as { ok: boolean; leaseId: string };
    expect(attach).toEqual(expect.objectContaining({ ok: true }));
    await waitFor(() => openCodeSseClients.size === 1, { timeoutMs: 20_000, context: 'one pooled OpenCode observer acquired' });

    const enableBackground = unwrapDataKeyRpcResult(await machineRpc.call(route(RPC_METHODS.DAEMON_EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET), {
      machineId: seeded.machineId,
      sessionId: link.sessionId,
      providerId: 'opencode',
      remoteSessionId,
      source: linkedSource,
      enabled: true,
    }), 'OpenCode observation restart background demand') as { ok: boolean; enabled: boolean };
    expect(enableBackground).toEqual(expect.objectContaining({ ok: true, enabled: true }));
    const followedMetadata = await fetchSessionMetadataV2({
      baseUrl: appServer.baseUrl,
      token: auth.token,
      sessionId: link.sessionId,
      machineKeys: [auth.accountMachineKey],
    });
    const followedLink = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(followedMetadata);
    expect(readExternalSessionFollowPolicyV1(followedLink?.followPolicyV1, 'stored')?.policy).toBe('background_follow');

    const readCountAfterBaseline = openCodeMessageReadCount;
    let releaseOldRead: (() => void) | undefined;
    holdNextOpenCodeMessageRead = new Promise<void>((resolveHold) => { releaseOldRead = resolveHold; });
    const staleMessage = openCodeV1TextMessage(
      remoteSessionId, 'oc-observe-stale', 'assistant', 'must not apply after restart', staleMessageAt,
    );
    openCodeMessages.push(staleMessage);
    emitOpenCodeEvent({
      directory,
      payload: { type: 'message.part.updated', properties: { part: staleMessage.parts[0] } },
    });
    await waitFor(() => openCodeMessageReadCount === readCountAfterBaseline + 1, {
      timeoutMs: 20_000,
      context: 'pre-restart authoritative OpenCode read entered flight',
    });

    const replacement = await replaceTestDaemonWithoutStoppingSessions({
      testDir,
      happyHomeDir: daemonHomeDir,
      env: daemonEnv,
      originalDaemon: daemon,
    });
    retiredDaemon = daemon;
    daemon = replacement;
    expect(replacement.state.pid).not.toBe(originalDaemonPid);
    releaseOldRead?.();

    await waitFor(() => openCodeObserverConnectionCount === 2 && openCodeSseClients.size === 1, {
      timeoutMs: 30_000,
      context: 'restart restores exactly one current pooled OpenCode observer',
    }).catch(async (error: unknown) => {
      throw new Error(JSON.stringify({
        observerConnections: openCodeObserverConnectionCount,
        activeObservers: openCodeSseClients.size,
        requests: openCodeRequests,
        daemon: await readDaemonDiagnostics(replacement),
      }), { cause: error });
    });
    let relinkResult: { ok?: unknown; created?: unknown; sessionId?: unknown } | null = null;
    await waitFor(async () => {
      const relink = await machineRpc.call(route(RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE), {
        machineId: seeded.machineId,
        providerId: 'opencode',
        remoteSessionId,
        titleHint: 'OpenCode observation restart fixture',
        directoryHint: directory,
        source,
      });
      if (!relink.ok) return false;
      relinkResult = unwrapDataKeyRpcResult(relink, 'OpenCode observation restart relink') as typeof relinkResult;
      return relinkResult?.ok === true;
    }, { timeoutMs: 30_000, context: 'restarted daemon relinks the current OpenCode session' });
    expect(relinkResult).toEqual(expect.objectContaining({
      ok: true,
      created: false,
      sessionId: link.sessionId,
    }));
    const metadataBeforeCurrentEvent = await fetchSessionMetadataV2({
      baseUrl: appServer.baseUrl,
      token: auth.token,
      sessionId: link.sessionId,
      machineKeys: [auth.accountMachineKey],
    });
    expect(readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadataBeforeCurrentEvent)?.lastKnownActivityAtMs)
      .not.toBe(staleMessageAt);

    const currentMessage = openCodeV1TextMessage(
      remoteSessionId, 'oc-observe-current', 'assistant', 'current bounded authoritative refresh', currentMessageAt,
    );
    openCodeMessages.push(currentMessage);
    const readsBeforeCurrentEvent = openCodeMessageReadCount;
    const currentEvent = {
      directory,
      payload: { type: 'message.part.updated', properties: { part: currentMessage.parts[0] } },
    };
    emitOpenCodeEvent(currentEvent);
    emitOpenCodeEvent(currentEvent);
    await waitFor(() => openCodeMessageReadCount === readsBeforeCurrentEvent + 1, {
      timeoutMs: 30_000,
      context: 'coalesced current OpenCode event causes one bounded readAfter',
    });
    await waitFor(async () => {
      const metadata = await fetchSessionMetadataV2({
        baseUrl: appServer!.baseUrl,
        token: auth.token,
        sessionId: link.sessionId,
        machineKeys: [auth.accountMachineKey],
      });
      return readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadata)?.lastKnownActivityAtMs === currentMessageAt;
    }, { timeoutMs: 30_000, context: 'current bounded read advances only current observation progress' });
  }, 300_000);
});
