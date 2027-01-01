import { describe, expect, it } from 'vitest';

import {
  LocalServiceInventoryEntryV1Schema,
  LocalServiceInventoryLabelPatchV1Schema,
  LocalServiceInventorySnapshotV1Schema,
  LocalServiceInventoryUpdateEventV1Schema,
  DaemonLocalServiceInventorySnapshotRequestV1Schema,
  LocalServiceInventoryCountResponseV1Schema,
  projectLocalServiceMachineSummaryV1,
} from './v1.js';

it('admits a scalar inventory read without changing the ordinary snapshot request', () => {
  expect(DaemonLocalServiceInventorySnapshotRequestV1Schema.parse({ machineId: 'machine-a', projection: 'count' }))
    .toEqual({ machineId: 'machine-a', projection: 'count' });
  expect(DaemonLocalServiceInventorySnapshotRequestV1Schema.parse({ machineId: 'machine-a' })).toEqual({ machineId: 'machine-a' });
  expect(DaemonLocalServiceInventorySnapshotRequestV1Schema.safeParse({ machineId: 'machine-a', projection: 'full' }).success).toBe(false);
  expect(LocalServiceInventoryCountResponseV1Schema.parse({ summary: { v: 1, state: 'ready', runningCount: 0 } }))
    .toEqual({ summary: { v: 1, state: 'ready', runningCount: 0 } });
  for (const runningCount of [-1, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(LocalServiceInventoryCountResponseV1Schema.safeParse({ summary: { v: 1, state: 'ready', runningCount } }).success).toBe(false);
  }
  expect(LocalServiceInventoryCountResponseV1Schema.parse({ summary: { v: 1, state: 'error', runningCount: 0 } })).toEqual({ summary: { v: 1, state: 'error' } });
  expect(LocalServiceInventoryCountResponseV1Schema.parse({ summary: { v: 1, state: 'ready', runningCount: 1 }, snapshot: {} })).toEqual({ summary: { v: 1, state: 'ready', runningCount: 1 } });
});

describe('LocalServiceInventoryEntryV1Schema', () => {
  it('separates observed listener facts from label annotations and sanitized provenance', () => {
    const parsed = LocalServiceInventoryEntryV1Schema.parse({
      id: 'machine-a:tcp:127.0.0.1:5173:pid-123',
      machineId: 'machine-a',
      address: { kind: 'loopback', host: '127.0.0.1', family: 'ipv4' },
      port: 5173,
      protocol: 'tcp',
      detectedAt: 1_000,
      lastSeenAt: 2_000,
      state: 'listening',
      source: 'detected',
      provenance: {
        process: {
          pid: 123,
          ppid: 88,
          processStartTimeMs: 1_717_171_717_000,
          lineagePids: [123, 88, 1],
          command: 'npm run dev -- --token=[REDACTED]',
          cwd: '/repo/app',
          redacted: true,
        },
        workspace: {
          id: 'workspace-a',
          path: '/repo',
          association: 'cwd_containment',
        },
      },
      classification: {
        kind: 'vite',
        displayName: 'Vite',
        confidence: 'high',
        signals: ['command:vite'],
      },
      presentation: {
        pageTitle: 'Happier Web',
        pageTitleSource: 'html_title',
        displayName: 'Happier Web',
        folderLabel: 'app',
        addressLabel: 'localhost:5173',
      },
      labels: [{ id: 'label-a', text: 'Main preview', source: 'user', updatedAt: 2_100 }],
      confidence: 'high',
      processOwnershipConfidence: 'high',
      workspaceAssociationConfidence: 'high',
      diagnostics: [],
    });

    expect(parsed.provenance?.process?.redacted).toBe(true);
    expect(parsed.provenance?.process?.processStartTimeMs).toBe(1_717_171_717_000);
    expect(parsed.provenance?.process?.lineagePids).toEqual([123, 88, 1]);
    expect(parsed.labels[0]?.text).toBe('Main preview');
    expect(parsed.presentation?.displayName).toBe('Happier Web');
  });

  it('rejects label patches that try to create authoritative service facts', () => {
    const result = LocalServiceInventoryLabelPatchV1Schema.safeParse({
      inventoryId: 'machine-a:tcp:127.0.0.1:5173',
      label: { text: 'Preview' },
      port: 5173,
      source: 'managed',
    });

    expect(result.success).toBe(false);
  });
});

describe('LocalServiceInventorySnapshotV1Schema', () => {
  it('models stale-while-revalidate snapshots without clearing existing entries', () => {
    const snapshot = LocalServiceInventorySnapshotV1Schema.parse({
      v: 1,
      machineId: 'machine-a',
      generatedAt: 3_000,
      refreshState: 'refreshing',
      entries: [
        {
          id: 'machine-a:tcp:127.0.0.1:5173:pid-123',
          machineId: 'machine-a',
          address: { kind: 'loopback', host: '127.0.0.1', family: 'ipv4' },
          port: 5173,
          protocol: 'tcp',
          detectedAt: 1_000,
          lastSeenAt: 2_000,
          state: 'stale',
          source: 'detected',
          labels: [],
          confidence: 'medium',
          processOwnershipConfidence: 'low',
          workspaceAssociationConfidence: 'medium',
          diagnostics: [],
        },
      ],
      diagnostics: [],
    });

    expect(snapshot.refreshState).toBe('refreshing');
    expect(snapshot.entries).toHaveLength(1);
    expect(snapshot.entries[0]?.state).toBe('stale');
  });

  it('allows incremental entry upsert and removal events only for observed entries', () => {
    const upsert = LocalServiceInventoryUpdateEventV1Schema.parse({
      v: 1,
      kind: 'entry_upserted',
      machineId: 'machine-a',
      generatedAt: 4_000,
      entry: {
        id: 'machine-a:tcp:127.0.0.1:5173:pid-123',
        machineId: 'machine-a',
        address: { kind: 'loopback', host: '127.0.0.1', family: 'ipv4' },
        port: 5173,
        protocol: 'tcp',
        detectedAt: 1_000,
        lastSeenAt: 4_000,
        state: 'listening',
        source: 'detected',
        labels: [],
        confidence: 'high',
        processOwnershipConfidence: 'high',
        workspaceAssociationConfidence: 'high',
        diagnostics: [],
      },
    });

    expect(upsert.kind).toBe('entry_upserted');
  });

  it('rejects stale planned source arms that have no producer', () => {
    for (const source of ['managed', 'registered', 'system']) {
      const result = LocalServiceInventoryEntryV1Schema.safeParse({
        id: `machine-a:tcp:127.0.0.1:5173:${source}`,
        machineId: 'machine-a',
        address: { kind: 'loopback', host: '127.0.0.1', family: 'ipv4' },
        port: 5173,
        protocol: 'tcp',
        detectedAt: 1_000,
        lastSeenAt: 2_000,
        state: 'listening',
        source,
        labels: [],
        confidence: 'high',
        processOwnershipConfidence: 'high',
        workspaceAssociationConfidence: 'high',
        diagnostics: [],
      });

      expect(result.success).toBe(false);
    }
  });

  it('carries Session backgroundPrograms in snapshots and counts non-listening background programs in machine summary', () => {
    const parsed = LocalServiceInventorySnapshotV1Schema.parse({
      v: 1,
      machineId: 'machine-a',
      generatedAt: 4_000,
      refreshState: 'idle',
      entries: [],
      backgroundPrograms: [
        {
          id: 'bg:sess-1:term-1:4401',
          sessionId: 'sess-1',
          terminalId: 'term-1',
          workspacePath: '/repo',
          pid: 4401,
          ppid: 4400,
          command: 'node scripts/worker.js',
          label: 'node worker.js',
          startedAt: 1_000,
          uptimeMs: 3_000,
          status: 'running',
          ports: [],
        },
      ],
      diagnostics: [],
    });

    expect(parsed.backgroundPrograms).toHaveLength(1);
    expect(parsed.backgroundPrograms?.[0]?.pid).toBe(4401);
    expect(projectLocalServiceMachineSummaryV1(parsed)).toEqual({
      v: 1,
      state: 'ready',
      runningCount: 1,
    });
  });
});
