import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import * as nodeFs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { MCP_EVENTS_EXTENSION_ID } from '@happier-dev/protocol/mcp/protocol2026V1';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { buildConnectedServiceAuthGroupCommittedGenerationFact } from './connectedServices/sessionAuthSwitch/connectedServiceAuthSwitchOutcome';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readdir: vi.fn(actual.readdir) };
});

const cleanupDirs: string[] = [];
async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(cleanupDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('W80 Daemon, Storage & MCP cost contracts', () => {
  it('T3: scanIndex reuses prepared SQLite statements across streamed directory ingestion (0 extra prepares)', async () => {
    const activeServerDir = await makeTempDir('w80-scan-index-');
    const { createStorageScanIndex } = await import('@/storage/scan/scanIndex');
    const { DatabaseSync } = await import('node:sqlite');
    const index = createStorageScanIndex({ activeServerDir });
    const volumeId = 'vol-w80';
    const root = '/w80-root';
    try {
      await index.initialize([], true);
      await index.begin({
        volumeId,
        root,
        target: { folderPath: root },
        usedBytes: 0,
        fullDiskAccess: { state: 'not_applicable', binary: { name: 'fixture', path: process.execPath } },
      });

      const makeDirRecord = (id: string, parent: string) => ({
        v: 1 as const,
        type: 'dir' as const,
        id,
        parent,
        name: id.split('/').at(-1) ?? 'd',
        streamed: true as const,
        complete: true,
        enumerated: true,
        allocatedBytes: 4096,
        logicalBytes: 4096,
        ownLogicalBytes: 0,
        items: 1,
        mtimeMs: 1_700_000_000_000,
        flags: { atLeast: false, sharedExtentsUnmeasured: false },
        ageGroupBytes: { unknown: 0, months3: 0, months6: 0, months12: 0 },
        folded: { items: 0, allocatedBytes: 0, logicalBytes: 0 },
        children: [],
        files: [],
      });

      // Warm up first directory so lazy statement preparation settles.
      index.withIngestBatch(volumeId, () => { index.ingest(volumeId, makeDirRecord(`${root}/d0`, root) as any); });

      const batch = Array.from({ length: 25 }, (_, i) => makeDirRecord(`${root}/d${i + 1}`, root));
      let ingestPrepareCount = -1;
      index.withIngestBatch(volumeId, () => {
        const prepareSpy = vi.spyOn(DatabaseSync.prototype, 'prepare');
        for (const rec of batch) index.ingest(volumeId, rec as any);
        ingestPrepareCount = prepareSpy.mock.calls.length;
        prepareSpy.mockRestore();
      });

      // Zero new SQLite statement compilations across 25 steady-state directory ingests.
      expect(ingestPrepareCount).toBe(0);
    } finally {
      index.close();
    }
  });

  it('T4: trashStore.list loads entries concurrently without re-verifying root per entry', async () => {
    const home = await makeTempDir('w80-trash-');
    const { createTrashStore } = await import('@/storage/trash/trashStore');
    const fsPromises = await import('node:fs/promises');
    const store = createTrashStore({
      happyHomeDir: home,
      osUserId: String(process.getuid?.() ?? 1000),
      target: { machineId: 'm1' },
      readVolumes: () => [{ id: 'v1', mount: '/' }],
      activityLog: { append: async () => ({} as any), markUndone: async () => ({} as any) },
      attributionFor: () => ({ kind: 'unknown' }),
      classifyRestorePath: async () => null,
      readEmptyAfterDays: () => 30,
    });

    // Seed 6 committed trash entries via real prepare+commit
    const payloadDir = await makeTempDir('w80-trash-src-');
    for (let i = 0; i < 6; i += 1) {
      const f = join(payloadDir, `file-${i}.txt`);
      await writeFile(f, `hello-${i}`);
      const prepared = await store.prepare({
        path: f,
        batchId: 'b1',
        title: `File ${i}`,
        size: { allocatedBytes: 10, freesBytes: 10, sharedBytes: 0, sharedExtentsUnmeasured: false, atLeast: false },
        movedBy: { kind: 'person', accountId: 'acct-1' },
      });
      await prepared.commit();
    }

    const protectedLocalState = await import('@/utils/fs/protectedLocalState');
    const verifySpy = vi.spyOn(protectedLocalState, 'verifyProtectedLocalStatePath');
    let inFlight = 0;
    let maxInFlight = 0;
    const resolvers: Array<() => void> = [];
    const origRead = protectedLocalState.readProtectedLocalStateFile;
    vi.spyOn(protectedLocalState, 'readProtectedLocalStateFile').mockImplementation(async (p) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise<void>((resolve) => {
        resolvers.push(resolve);
        if (resolvers.length >= 6) {
          for (const done of resolvers) done();
        } else {
          setTimeout(resolve, 60);
        }
      });
      inFlight -= 1;
      return await origRead(p);
    });

    const entries = await store.list();
    expect(entries).toHaveLength(6);
    expect(maxInFlight).toBeGreaterThanOrEqual(6);
    // Root path should be verified once (for the root), plus once per entry directory = 7, NOT 13.
    const rootTrashPath = join(await fsPromises.realpath(home), 'trash');
    const rootVerifyCalls = verifySpy.mock.calls.filter(([p]) => p === rootTrashPath).length;
    expect(rootVerifyCalls).toBe(1);
  });

  it('T5: async writeSessionExitReport performs zero blocking readFileSync calls', async () => {
    const dir = await makeTempDir('w80-exit-report-');
    const targetPath = join(dir, 'session-s1-pid-42.json');
    await writeFile(targetPath, JSON.stringify({ priorField: 'keep-me' }), 'utf8');

    // Verify source module does not invoke readFileSync inside async writeSessionExitReport
    const fsMod = await import('node:fs');
    const { writeSessionExitReport } = await import('@/session/diagnostics/sessionExitReport');
    const src = nodeFs.readFileSync(join(new URL('../', import.meta.url).pathname, 'session/diagnostics/sessionExitReport.ts'), 'utf8');
    // Extract async writeSessionExitReport body
    const fnStart = src.indexOf('export async function writeSessionExitReport(');
    const fnEnd = src.indexOf('export function writeSessionExitReportSync(');
    const asyncBody = src.slice(fnStart, fnEnd);
    expect(asyncBody).not.toContain('readExistingReportSync');
    expect(asyncBody).not.toContain('readFileSync');

    const outPath = await writeSessionExitReport({
      baseDir: dir,
      sessionId: 's1',
      pid: 42,
      report: { observedAt: 100, observedBy: 'daemon', reason: 'exited' },
    });
    const parsed = JSON.parse(fsMod.readFileSync(outPath, 'utf8'));
    expect(parsed).toMatchObject({ priorField: 'keep-me', reason: 'exited', pid: 42 });
  });

  it('T6: ConnectedServiceAuthGroupGenerationConsumer resolves scopes and enforces unavailability concurrently', async () => {
    const { ConnectedServiceAuthGroupGenerationConsumer } = await import(
      './connectedServices/accountGroups/generation/ConnectedServiceAuthGroupGenerationConsumer'
    );
    const sessions = Array.from({ length: 5 }, (_, i) => ({
      sessionId: `sess-${i}`,
      activity: 'live' as const,
    }));

    let resolveInFlight = 0;
    let resolveMax = 0;
    const resolveGates: Array<() => void> = [];

    let unavailInFlight = 0;
    let unavailMax = 0;
    const unavailGates: Array<() => void> = [];

    const consumer = new ConnectedServiceAuthGroupGenerationConsumer({
      resolveGenerationApplicationScope: async ({ sessionId }) => {
        resolveInFlight += 1;
        resolveMax = Math.max(resolveMax, resolveInFlight);
        await new Promise<void>((resolve) => {
          resolveGates.push(resolve);
          if (resolveGates.length === sessions.length) {
            for (const done of resolveGates) done();
          } else {
            setTimeout(resolve, 60);
          }
        });
        resolveInFlight -= 1;
        return { status: 'supported', scope: 'request_time_auth', ownerId: sessionId };
      },
      enforceGroupUnavailable: async () => {
        unavailInFlight += 1;
        unavailMax = Math.max(unavailMax, unavailInFlight);
        await new Promise<void>((resolve) => {
          unavailGates.push(resolve);
          if (unavailGates.length === sessions.length) {
            for (const done of unavailGates) done();
          } else {
            setTimeout(resolve, 60);
          }
        });
        unavailInFlight -= 1;
      },
      applyCommittedGeneration: async () => ({ reconciliationDisposition: 'converged', errorCode: null }),
      clearAdoptedGeneration: async () => {},
      verifySharedGenerationApplication: async () => null,
    });

    const generation = buildConnectedServiceAuthGroupCommittedGenerationFact({
      decisionId: 'dec-1',
      provenance: 'reconciliation',
      decisionCommittedTarget: {
        serviceId: 'openai-codex',
        groupId: 'grp-1',
        profileId: 'prof-1',
        generation: 1,
        credentialRevision: 'csr_2123456789ABCDEFGHJKMNPQRS',
      },
    });

    const consumed = await consumer.consume({
      committedGeneration: generation,
      switchReason: 'manual',
      executionAuthority: 'runtime_recovery',
      sessions,
    });
    expect(Object.keys(consumed.resultsBySessionId)).toHaveLength(5);
    expect(resolveMax).toBeGreaterThanOrEqual(5);

    const unavailable = await consumer.consumeUnavailable({
      serviceId: 'openai-codex',
      groupId: 'grp-1',
      sessions,
    });
    expect(unavailable).toEqual({ acknowledgeable: true, recordedSessionCount: 5 });
    expect(unavailMax).toBeGreaterThanOrEqual(5);
  });

  it('T7: listNativeHomeCredentialTargets scans selections concurrently and deduplicates catalog hook reads per agentId', async () => {
    const serverDir = await makeTempDir('w80-native-homes-');
    const runtimeEntryMod = await import('@/agent/catalog/runtimeEntry');
    const { pluginReloadController } = await import('@/plugins/runtime/reload/singleton');
    const { createAdmittedPluginRuntimeFixture } = await import('@/plugins/testkit/admittedRuntime');
    const { resolveConnectedServiceHomeDir, resolveConnectedServiceGroupHomeDir } = await import('./connectedServices/homes/resolveConnectedServiceHomeDir');
    const { listNativeHomeCredentialTargets } = await import('./connectedServices/homes/listNativeHomeCredentialTargets');

    const account = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'acct-1' };
    const home = { activeServerDir: serverDir, serviceId: 'happier.agent.codex/openai-codex', agentId: 'codex' } as const;
    const homes = [
      resolveConnectedServiceHomeDir({ ...home, profileId: account.accountId }),
      ...['g1', 'g2', 'g3', 'g4'].map(groupId => resolveConnectedServiceGroupHomeDir({ ...home, groupId })),
    ];
    await Promise.all(homes.map(directory => mkdir(directory, { recursive: true })));
    const selections = new Set(homes.map(directory => normalize(dirname(directory))));
    const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: [account.service.pluginId] } });
    const { readdir: readDirectory } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    let inFlight = 0;
    let peak = 0;
    vi.mocked(readdir).mockImplementation((async (...args: Parameters<typeof readdir>) => {
      if (typeof args[0] !== 'string' || !selections.has(normalize(args[0]))) return readDirectory(...args);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      try {
        await new Promise<void>(resolve => setImmediate(resolve));
        return await readDirectory(...args);
      } finally {
        inFlight -= 1;
      }
    }) as typeof readdir);
    const hookSpy = vi.spyOn(runtimeEntryMod, 'readCurrentCatalogHook');
    try {
      const targets = await listNativeHomeCredentialTargets({ activeServerDir: serverDir, account });
      expect(targets.map(target => target.groupId).sort()).toEqual(['g1', 'g2', 'g3', 'g4', null]);
      expect(peak).toBe(5);
      expect(hookSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.mocked(readdir).mockImplementation(readDirectory);
      await runtime.dispose();
    }
  });

  it('T8: browser profile store purgeProfiles purges independent profiles concurrently', async () => {
    const root = await makeTempDir('w80-browser-purge-');
    const { createBrowserProfileStore } = await import('./browser/profiles/store');
    let inFlight = 0;
    let maxInFlight = 0;
    const gates: Array<() => void> = [];
    const profileIds = ['p1', 'p2', 'p3', 'p4'];

    const store = createBrowserProfileStore({
      storageRootDirectory: root,
      partitionOwner: {
        purgePartitionsForProfiles: async () => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise<void>((resolve) => {
            gates.push(resolve);
            if (gates.length === profileIds.length) {
              for (const done of gates) done();
            } else {
              setTimeout(resolve, 60);
            }
          });
          inFlight -= 1;
          return { purgedPartitionIds: [], failures: [] };
        },
      } as any,
    });

    for (const profileId of profileIds) {
      store.register({ profileId, storageMode: 'ephemeral', owner: { kind: 'session', id: 's1' }, cleanupOnSessionClose: true });
      await mkdir(store.resolveProfileDirectory(profileId), { recursive: true });
    }

    const outcome = await store.purgeForSessionDeleted({ sessionId: 's1' });
    expect(outcome).toEqual({ purgedProfileIds: profileIds, failedProfileIds: [] });
    expect(maxInFlight).toBeGreaterThanOrEqual(profileIds.length);
  });

  it('T9: mcpEventActivation.reconcileDemand connects newly demanded MCP servers concurrently', async () => {
    const { createDaemonMcpEventActivationOwner } = await import('./automation/mcpEventActivation');
    const registry = await resolveExecutablePluginRuntimeRegistry({
      contributes: createResolvedContributionRegistry({}),
      pluginIds: [],
      mcpEvents: {
        resolveTransport: () => null,
        checkpointStore: { loadCursor: async () => null, saveCursor: async () => {} },
        admitOccurrence: async () => ({ kind: 'checkpointSafe' }),
      },
    });
    const { registerMcpEventTransport, reconcileMcpEventSubscriptions, getMcpEventOpenConnectionCount } = registry;
    if (!registerMcpEventTransport || !reconcileMcpEventSubscriptions || !getMcpEventOpenConnectionCount) {
      throw new Error('Expected the MCP Event runtime');
    }
    const serverIds = ['srv-1', 'srv-2', 'srv-3', 'srv-4'];
    let inFlight = 0;
    let maxInFlight = 0;
    const gates: Array<() => void> = [];

    const owner = createDaemonMcpEventActivationOwner({
      registry: { registerMcpEventTransport, reconcileMcpEventSubscriptions, getMcpEventOpenConnectionCount },
      connectServer: async (serverId) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise<void>((resolve) => {
          gates.push(resolve);
          if (gates.length === serverIds.length) {
            for (const done of gates) done();
          } else {
            setTimeout(resolve, 60);
          }
        });
        inFlight -= 1;
        const srv = new McpServer({ name: serverId, version: '1.0.0' }, { capabilities: { experimental: { [MCP_EVENTS_EXTENSION_ID]: {} } } });
        const client = new Client({ name: `client-${serverId}`, version: '1.0.0' });
        const [a, b] = InMemoryTransport.createLinkedPair();
        await srv.connect(a);
        await client.connect(b);
        return { client, close: async () => { await client.close(); } };
      },
    });

    try {
      await owner.reconcileDemand(serverIds.map((serverId, idx) => ({
        subscriptionId: `sub-${idx}`,
        serverId,
        eventName: 'evt.ping',
        mode: 'poll',
        enabled: true,
      })));
      expect(owner.getDemandedServerCount()).toBe(serverIds.length);
      expect(maxInFlight).toBeGreaterThanOrEqual(serverIds.length);
    } finally {
      await owner.dispose();
    }
  });

  it('T10: prepareRequesterMcpTestOperation.dispose cleans up request-auth attachments concurrently', async () => {
    const authCtxMod = await import('@/daemon/sessionEncryption/requesterAccountActionContext');
    const placementMod = await import('@/daemon/agentIsolation/agentIsolationLaunchPolicy');
    const materialMod = await import('@/daemon/connectedServices/purposeBindings/requesterOperationMaterial');
    const requestAuthMod = await import('@/daemon/connectedServices/requestAuth/createDaemonMcpRequestAuthForTest');
    const { prepareRequesterMcpTestOperation } = await import('@/mcp/servers/prepareRequesterMcpTestOperation');

    vi.spyOn(authCtxMod, 'readRequesterAccountActionContext').mockReturnValue({ authorization: { binding: { requestId: 'req-1' } } } as any);
    vi.spyOn(placementMod, 'resolveHostRequesterAgentPlacementForHost').mockReturnValue('daemon');
    const opCtx = { readSnapshot: () => ({ settings: {} }) } as any;
    vi.spyOn(materialMod, 'prepareRequesterOperationMaterial').mockResolvedValue({
      credentials: { token: 'tok' },
      operationContext: opCtx,
      isCurrent: async () => true,
      readRuntime: async () => ({ established: {}, purposes: { activatePurposeBindings: async () => {} } }),
      dispose: async () => {},
    } as any);

    let inFlight = 0;
    let maxInFlight = 0;
    const gates: Array<() => void> = [];
    vi.spyOn(requestAuthMod, 'createDaemonMcpRequestAuthForTest').mockReturnValue((async () => ({
      cleanup: async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise<void>((resolve) => {
          gates.push(resolve);
          if (gates.length === 4) {
            for (const done of gates) done();
          } else {
            setTimeout(resolve, 60);
          }
        });
        inFlight -= 1;
      },
    })) as any);

    const controller = new AbortController();
    const ingress = { signal: controller.signal, transportRequestId: 'req-1' } as any;
    const op = await prepareRequesterMcpTestOperation({
      ingress,
      requesterIdentity: { kind: 'isolated', homeServerIdentityId: 'h1', requester: { serverId: 'h1', accountId: 'a1', machineId: 'm1', installationId: 'i1' }, separationRequired: true },
      isolationSnapshot: undefined,
      requestAuth: { materializationBaseDir: '/tmp', registry: {} as any, getHttpPort: () => 1234 },
    });

    for (let i = 0; i < 4; i += 1) {
      await op.issueRequestAuth({} as any, opCtx, ingress);
    }
    await op.dispose();
    expect(maxInFlight).toBeGreaterThanOrEqual(4);
  });

  it('T11: registerHappierMcpBuiltInTools verifies multiple browser screenshot images concurrently', async () => {
    const attachmentsMod = await import('@/session/attachments/resolveTrustedSessionAttachmentLocalImagePaths');
    const dispatchMod = await import('@/agent/tools/happierTools/dispatchBuiltInHappierTool');
    const { registerHappierMcpBuiltInTools } = await import('@/mcp/server/registerHappierMcpBuiltInTools');

    const mediaRefs = Array.from({ length: 4 }, (_, i) => ({
      mediaKind: 'image' as const,
      mediaId: `img-${i}`,
      width: 100,
      height: 100,
      sizeBytes: 4,
      file: {
        sessionId: 'sess-1',
        storage: 'session' as const,
        path: `/tmp/img-${i}.png`,
        sha256: String(i).repeat(64).slice(0, 64),
        mimeType: 'image/png' as const,
      },
    }));

    vi.spyOn(dispatchMod, 'dispatchBuiltInHappierTool').mockResolvedValue({
      ok: true,
      result: { screenshots: mediaRefs },
    } as any);

    let inFlight = 0;
    let maxInFlight = 0;
    const gates: Array<() => void> = [];
    vi.spyOn(attachmentsMod, 'verifySessionStructuredImageInput').mockImplementation(async (params: any) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise<void>((resolve) => {
        gates.push(resolve);
        if (gates.length === mediaRefs.length) {
          for (const done of gates) done();
        } else {
          setTimeout(resolve, 60);
        }
      });
      inFlight -= 1;
      return { status: 'verified', bytes: Buffer.from(String(params.image?.path ?? params.image?.file?.path ?? '')), mimeType: 'image/png' } as any;
    });

    const handlers = new Map<string, (args: unknown, extra?: unknown) => Promise<any>>();
    registerHappierMcpBuiltInTools(
      {
        registerTool: (name, _meta, handler) => {
          handlers.set(name, handler);
        },
      },
      {
        sessionId: 'sess-1',
        workingDirectory: '/tmp',
        surface: 'agent',
        deps: {} as any,
      },
    );

    const actionExecute = handlers.get('action_execute');
    expect(actionExecute).toBeDefined();
    const result = await actionExecute!({ actionId: 'browser.context.screenshot', input: {} });
    expect(result.isError).toBe(false);
    expect(maxInFlight).toBeGreaterThanOrEqual(4);
    const images = result.content.filter((c: any) => c.type === 'image');
    expect(images).toHaveLength(4);
    expect(images.map((c: any) => Buffer.from(c.data, 'base64').toString())).toEqual(mediaRefs.map((m) => m.file.path));
  });
});
