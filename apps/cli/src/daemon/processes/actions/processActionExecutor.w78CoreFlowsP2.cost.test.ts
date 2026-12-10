import { describe, expect, it } from 'vitest';
import { createProcessOwnershipRuntime } from '../ownership/processOwnershipRuntime';
import { resolveProcessOwnerRequester } from '../ownership/resolveProcessOwnerRequester';
import { createLeftBehindTracker } from '../leftBehind/leftBehindTracker';
import { processRef } from '../view/processRef';
import { createProcessActionExecutor } from './processActionExecutor';
import type { HappierProcessRoot, ProcessOwnerRef } from '../ownership/types';
import type { ProcessCensusDependencies, ProcessCensusRow } from '@/processes/census/processCensus';

describe('processActionExecutor W78 cost contracts', () => {
  it('validates multi-member process tree kills in O(P + M) instead of quadratic O(M * P) scans', async () => {
    const scope = '123456789abc';
    const principal = { kind: 'uid', value: '501' } as const;
    const custodian = { accountId: 'custodian', isCustodian: true };
    const machineTarget = { serverId: 'server', machineId: 'machine', installationId: 'install' };
    const owner = { kind: 'session', sessionId: 'guest-session' } as const;

    const makeRow = (pid: number, ppid: number, ownerTag?: string): ProcessCensusRow => ({
      pid,
      ppid,
      pgid: pid,
      start: { startTimeMs: pid * 10, native: `darwin-proc:${pid}:0:${pid}` },
      principal,
      name: 'tool',
      memory: { bytes: 1024, kind: 'rss' },
      cpuTimeUs: 0,
      argv: ['tool'],
      ...(ownerTag ? { ownerTag } : {}),
    });

    const totalProcs = 240;
    const treeMembers = 60;
    const rows = new Map<number, ProcessCensusRow>();
    rows.set(process.pid, makeRow(process.pid, 1));
    rows.set(1000, makeRow(1000, 1, `v1.${scope}.session.guest-session`));
    for (let i = 1; i < treeMembers; i += 1) {
      rows.set(1000 + i, makeRow(1000 + i, 1000, `v1.${scope}.session.guest-session`));
    }
    for (let i = 0; i < totalProcs - treeMembers; i += 1) {
      rows.set(2000 + i, makeRow(2000 + i, 1));
    }

    const roots: HappierProcessRoot[] = [
      { owner: { kind: 'happier' }, pid: process.pid, start: rows.get(process.pid)!.start, live: true, ownerCreatedAtMs: 0 },
      { owner, pid: 1000, start: rows.get(1000)!.start, live: true, ownerCreatedAtMs: 0, requesterWorkAttributionV1: { ...machineTarget, accountId: 'custodian' } },
    ];

    const censusDependencies: ProcessCensusDependencies = {
      platform: 'darwin',
      selfPid: process.pid,
      helperExecutablePath: '/fixture/helper',
      now: () => 100_000,
      async execFile() {
        return { stdout: JSON.stringify({ v: 1, capturedAtMs: 100_000, logicalCpus: 4, rows: [...rows.values()], partial: [] }) };
      },
    };
    const baseOwnership = createProcessOwnershipRuntime({
      platform: 'darwin',
      selfPid: process.pid,
      daemonScopeKey: scope,
      listRoots: () => roots,
      censusDependencies,
    });

    let resolvedRowIndexReads = 0;
    const wrapView = <T extends { status: string; rows?: readonly unknown[] }>(view: T): T => {
      if (view.status !== 'ok' || !Array.isArray(view.rows)) return view;
      const proxiedRows = new Proxy(view.rows, {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && /^\d+$/.test(prop)) resolvedRowIndexReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });
      return { ...view, rows: proxiedRows };
    };
    const ownership = {
      ...baseOwnership,
      readOwners: async (opts: Parameters<typeof baseOwnership.readOwners>[0]) => wrapView(await baseOwnership.readOwners(opts)),
      resolveSnapshot: async (snap: Parameters<typeof baseOwnership.resolveSnapshot>[0]) => wrapView(await baseOwnership.resolveSnapshot(snap)),
    } as typeof baseOwnership;

    const signals: number[] = [];
    const executor = createProcessActionExecutor({
      ownership,
      leftBehind: createLeftBehindTracker(),
      platform: 'darwin',
      selfPid: process.pid,
      allProcessesVisible: () => false,
      requesterForOwner: (value: ProcessOwnerRef, currentRoots: readonly HappierProcessRoot[]) =>
        resolveProcessOwnerRequester(value, currentRoots, { target: machineTarget, custodianAccountId: custodian.accountId }),
      systemBoundary: {
        platform: 'darwin',
        censusDependencies,
        kill(pid) {
          signals.push(pid);
          rows.delete(pid);
        },
        async wait() {},
      },
    });

    const res = await executor.executeKill(
      {
        machineId: 'machine',
        tree: true,
        targets: [{ ref: processRef(1000, rows.get(1000)!.start), expect: { level: 'proven', owner } }],
      },
      custodian,
    );
    expect(res.status).toBe('ended');
    expect(signals.length).toBe(treeMembers);
    expect(resolvedRowIndexReads).toBeLessThanOrEqual(totalProcs * 6);
  });
});
