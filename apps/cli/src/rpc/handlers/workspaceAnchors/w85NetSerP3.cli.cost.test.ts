import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS, computeLineContentHashV1, type WorkspaceAnchorsResolveResponseV1 } from '@happier-dev/protocol';
import { managedAcpAccountNamespace, managedAcpInstallId } from '@happier-dev/cli-common/agents';

import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource, type WorkspaceSource } from '@/workspaces/source/workspaceSource';
import { registerWorkspaceAnchorHandlers } from './registerWorkspaceAnchorHandlers';
import { listManagedAcpInstalls } from '@/agent/acp/catalog/registry/managedAgentInstalls';
import { registerMachineDiagnosticsRpcHandlers } from '@/api/machine/rpcHandlers.diagnostics';
import * as bugReportDiagnosticsRecipe from '@/diagnostics/bugReportMachineDiagnosticsRecipe';
import * as bugReportMachineDiagnostics from '@/diagnostics/bugReportMachineDiagnostics';
import { loadScmPullRequestDraftEvidence } from '@/agent/runtime/bridges/executionRun/kinds/scmDiffSummary/loadScmDiffSummaryContext';
import { scmDiffSummaryResultStore } from '@/agent/executionRuns/tasks/scmDiffSummary/results/resultStore';

type Handler = (payload: unknown) => unknown | Promise<unknown>;

function createRegistrar(): { handlers: Map<string, Handler>; registrar: RpcHandlerRegistrar } {
  const handlers = new Map<string, Handler>();
  return {
    handlers,
    registrar: {
      registerHandler: <TRequest, TResponse>(method: string, handler: (payload: TRequest) => TResponse | Promise<TResponse>) => {
        handlers.set(method, (payload: unknown) => handler(payload as TRequest));
      },
    },
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('W85 CLI serial waterfall cost contracts', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('resolves workspace anchors across distinct files concurrently while preserving order and deduplication', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-w85-anchors-'));
    tempDirs.push(root);
    await mkdir(join(root, 'src'), { recursive: true });
    const fileCount = 12;
    for (let i = 0; i < fileCount; i += 1) {
      await writeFile(join(root, 'src', `file-${i}.ts`), `export const value_${i} = ${i};\nexport const second_${i} = ${i + 1};\n`);
    }

    let inFlight = 0;
    let peakInFlight = 0;
    let readCalls = 0;
    const instrumentedSource: WorkspaceSource = {
      ...localWorkspaceSource,
      readFile: async (path: string) => {
        readCalls += 1;
        inFlight += 1;
        if (inFlight > peakInFlight) peakInFlight = inFlight;
        try {
          await delay(20);
          return await localWorkspaceSource.readFile(path);
        } finally {
          inFlight -= 1;
        }
      },
    };

    const { handlers, registrar } = createRegistrar();
    registerWorkspaceAnchorHandlers(registrar, {
      defaultDirectory: root,
      accessPolicy: { kind: 'restrictedRoots', roots: [root] },
    });
    const handler = handlers.get(RPC_METHODS.WORKSPACE_ANCHORS_RESOLVE)!;

    const comments = [
      ...Array.from({ length: fileCount }, (_, i) => ({
        id: `c-${i}`,
        filePath: `src/file-${i}.ts`,
        source: 'file' as const,
        anchor: {
          kind: 'line' as const,
          filePath: `src/file-${i}.ts`,
          line: 1,
          lineHash: computeLineContentHashV1(`export const value_${i} = ${i};`),
        },
      })),
      {
        id: 'c-dup-0',
        filePath: 'src/file-0.ts',
        source: 'file' as const,
        anchor: {
          kind: 'line' as const,
          filePath: 'src/file-0.ts',
          line: 2,
          lineHash: computeLineContentHashV1('export const second_0 = 1;'),
        },
      },
    ];

    const response = await runWithWorkspaceSource(instrumentedSource, () =>
      handler({ workspacePath: root, comments }) as Promise<WorkspaceAnchorsResolveResponseV1>,
    );

    expect(response.success).toBe(true);
    if (!response.success) return;
    expect(response.resolutions.map(r => r.id)).toEqual([...Array.from({ length: fileCount }, (_, i) => `c-${i}`), 'c-dup-0']);
    expect(response.resolutions.every(r => r.status === 'exact')).toBe(true);
    expect(readCalls).toBe(fileCount);
    expect(peakInFlight).toBeGreaterThanOrEqual(4);
  });

  it('lists managed ACP installs concurrently across archive and provider roots while preserving order', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-w85-acp-'));
    tempDirs.push(root);
    const installHome = join(root, 'payload');
    const tools = join(installHome, 'tools');
    const providersDir = join(tools, 'providers');
    const accountId = 'account-w85';
    const expectedArchiveIds: string[] = [];
    const expectedProviderIds: string[] = [];

    for (let i = 0; i < 6; i += 1) {
      const defId = `def-a-${i}`;
      const installId = `dep.${managedAcpInstallId({ accountId, definitionId: defId, version: '1.0.0' })}`;
      expectedArchiveIds.push(installId);
      await mkdir(join(tools, installId, 'current'), { recursive: true });
      await writeFile(join(tools, installId, 'current', '.happier-managed-version'), JSON.stringify({
        version: '1.0.0', definitionId: defId, title: `Archive ${i}`, kind: 'archive',
      }));
    }
    for (let i = 0; i < 6; i += 1) {
      const defId = `def-p-${i}`;
      const id = managedAcpInstallId({ accountId, definitionId: defId, version: '2.0.0' });
      expectedProviderIds.push(id);
      await mkdir(join(providersDir, id, 'current', 'workspace'), { recursive: true });
      await writeFile(join(providersDir, id, 'current', 'workspace', 'package.json'), JSON.stringify({
        happierManagedAcp: { version: '2.0.0', definitionId: defId, title: `Provider ${i}`, kind: 'npm' },
      }));
    }

    let inFlight = 0;
    let peakInFlight = 0;
    const realReadFile = fsPromises.readFile;
    vi.spyOn(fsPromises, 'readFile').mockImplementation((async (...args: Parameters<typeof fsPromises.readFile>) => {
      inFlight += 1;
      if (inFlight > peakInFlight) peakInFlight = inFlight;
      try {
        await delay(20);
        return await realReadFile(...args);
      } finally {
        inFlight -= 1;
      }
    }) as typeof fsPromises.readFile);

    const installs = await listManagedAcpInstalls({
      accountId,
      env: { HAPPIER_HOME_DIR: join(root, 'private'), HAPPIER_FIRST_PARTY_INSTALL_HOME: installHome },
    });

    expect(installs.filter(x => x.kind === 'archive').map(x => x.installId).sort()).toEqual([...expectedArchiveIds].sort());
    expect(installs.filter(x => x.kind === 'npm').map(x => x.installId).sort()).toEqual([...expectedProviderIds].sort());
    expect(installs.every(x => x.accountNamespace === managedAcpAccountNamespace(accountId))).toBe(true);
    expect(peakInFlight).toBeGreaterThanOrEqual(4);
  });

  it('canonicalizes allowed bug-report log paths concurrently while preserving allowlist semantics', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-w85-diag-'));
    tempDirs.push(root);
    const logPaths: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      const p = join(root, `daemon-${i}.log`);
      await writeFile(p, `line ${i}\n`);
      logPaths.push(p);
    }

    vi.spyOn(bugReportDiagnosticsRecipe, 'collectBugReportMachineDiagnosticsSnapshotForBugReport').mockResolvedValue({
      daemonState: { daemonLogPath: logPaths[0] },
      daemonLogs: logPaths.slice(1).map(path => ({ path, name: path, sizeBytes: 7, modifiedAt: new Date().toISOString() })),
      stackContext: { logCandidates: [] },
    } as never);
    vi.spyOn(bugReportMachineDiagnostics, 'readBugReportLogTail').mockResolvedValue('tail-ok');

    let inFlight = 0;
    let peakInFlight = 0;
    const realRealpath = fsPromises.realpath;
    vi.spyOn(fsPromises, 'realpath').mockImplementation((async (...args: Parameters<typeof fsPromises.realpath>) => {
      inFlight += 1;
      if (inFlight > peakInFlight) peakInFlight = inFlight;
      try {
        await delay(20);
        return await realRealpath(...args);
      } finally {
        inFlight -= 1;
      }
    }) as typeof fsPromises.realpath);

    const { handlers, registrar } = createRegistrar();
    registerMachineDiagnosticsRpcHandlers({ rpcHandlerManager: registrar as never, filesystemEffectAdmission: { rpc: async () => null, action: async () => null } as never });
    const handler = handlers.get(RPC_METHODS.BUGREPORT_GET_LOG_TAIL)!;
    const res = await handler({ path: logPaths[5], maxBytes: 4096 }) as { ok: boolean; tail?: string };
    expect(res.ok).toBe(true);
    expect(res.tail).toBe('tail-ok');
    expect(peakInFlight).toBeGreaterThanOrEqual(4);
  });

  it('overlaps diff-summary store discovery with testing-context transcript reads during PR draft evidence load', async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    const enter = async () => {
      inFlight += 1;
      if (inFlight > peakInFlight) peakInFlight = inFlight;
      await delay(25);
      inFlight -= 1;
    };

    vi.spyOn(scmDiffSummaryResultStore, 'list').mockImplementation(async () => {
      await enter();
      return {
        results: [
          { resultId: 'r-1', comparisonId: 'cmp-1', createdAt: 1, updatedAt: 1, cwd: '/tmp/repo', sessionId: 's-1' },
          { resultId: 'r-2', comparisonId: 'cmp-1', createdAt: 2, updatedAt: 2, cwd: '/tmp/repo', sessionId: 's-1' },
        ],
      } as never;
    });
    vi.spyOn(scmDiffSummaryResultStore, 'read').mockImplementation(async ({ resultId }) => {
      await delay(10);
      if (resultId === 'r-1') return { success: false, error: 'missing' } as never;
      return {
        success: true,
        result: {
          revision: 3,
          output: { success: true, summaryMarkdown: 'Summary from r-2' },
        },
      } as never;
    });

    const json = await loadScmPullRequestDraftEvidence({
      cwd: '/tmp/repo',
      sessionId: 's-1',
      comparison: {
        id: 'cmp-1',
        endpoints: { before: 'abc', after: 'def' },
      } as never,
      executeCanonicalAction: async () => ({
        ok: true,
        result: {
          success: true,
          nextAction: { kind: 'none' },
          template: { kind: 'ready', body: '## PR Template' },
        },
      }) as never,
      readTranscriptPage: async () => {
        await enter();
        return { messages: [], hasMore: false, nextAfterSeq: null };
      },
    });

    const parsed = JSON.parse(json) as { summary?: { resultId: string; summaryMarkdown: string } };
    expect(parsed.summary).toMatchObject({ resultId: 'r-2', summaryMarkdown: 'Summary from r-2' });
    expect(peakInFlight).toBeGreaterThanOrEqual(2);
  });
});
