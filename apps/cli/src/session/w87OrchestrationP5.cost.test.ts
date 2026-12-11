import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';

import {
  resolveExternalSessionOperationTimelineV1,
  type ExternalSessionOperationRecordV1,
  type ExternalSessionOperationSemanticRequestV1,
} from '@happier-dev/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const hoisted = vi.hoisted(() => ({
  readStoredCredentials: vi.fn(),
  resolveCurrentExecutionSurfacesForCatalogAgent: vi.fn(),
  streamDelayMs: 0,
  inFlightStreams: 0,
  peakInFlightStreams: 0,
}));

vi.mock('@/persistence', () => ({
  readStoredCredentials: hoisted.readStoredCredentials,
}));

vi.mock('@/agent/runtime/bridges/session/SessionHostBridge', () => ({
  getSessionHostBridge: () => ({
    resolveCurrentExecutionSurfacesForCatalogAgent: hoisted.resolveCurrentExecutionSurfacesForCatalogAgent,
  }),
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    createReadStream: ((...args: Parameters<typeof actual.createReadStream>) => {
      if (hoisted.streamDelayMs <= 0) {
        return actual.createReadStream(...args);
      }
      const realStream = actual.createReadStream(...args);
      realStream.pause();
      hoisted.inFlightStreams += 1;
      hoisted.peakInFlightStreams = Math.max(hoisted.peakInFlightStreams, hoisted.inFlightStreams);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        hoisted.inFlightStreams -= 1;
      };
      realStream.once('end', release);
      realStream.once('close', release);
      realStream.once('error', release);
      setTimeout(() => {
        if (!realStream.destroyed) realStream.resume();
      }, hoisted.streamDelayMs);
      return realStream;
    }) as typeof actual.createReadStream,
  };
});

import { repairExternalSessionOperationProgressProjections } from './actions/externalSessions/operationProgressPublisher';
import {
  abandonExternalSessionOperationsForDeletedSession,
  readExternalSessionOperationRecord,
  resolveExternalSessionOperationAccountScope,
  writeExternalSessionOperationRecord,
} from './actions/externalSessions/operationRecordStore';
import { readSessionHandoffAgentBundleRecords } from './handoff/agentBundle/records';

const tempDirs: string[] = [];

function makeAccountScope(activeServerDir: string) {
  return { activeServerDir, accountSubject: 'acct-w87' };
}

function makeOperationRecord(params: {
  operationId: string;
  sessionId: string;
  status: ExternalSessionOperationRecordV1['status'];
  phase: ExternalSessionOperationRecordV1['phase'];
  claimId: string;
}): ExternalSessionOperationRecordV1 {
  const req: ExternalSessionOperationSemanticRequestV1 = {
    v: 1,
    idempotencyKey: `idem-${params.operationId}`,
    sessionId: params.sessionId,
    source: {
      machineId: 'machine-1',
      remoteSessionId: `remote-${params.operationId}`,
      qualifiedIdentity: {
        v: 1,
        agent: { pluginId: 'com.example.agent', localId: 'example' },
        source: { kind: 'jsonl', contractVersion: 1 },
      },
      linkGeneration: 'link-1',
      sourceGeneration: 'source-1',
      sourceCustody: { kind: 'development', registeredRootId: 'contribution-1' },
    },
    plan: 'takeover',
    targetStorageMode: 'persisted',
    targetDirectory: '/local/selected/workspace',
    targetRuntimeMode: 'terminal',
  };
  return {
    v: 1,
    operationId: params.operationId,
    revision: 0,
    request: req,
    status: params.status,
    phase: params.phase,
    timeline: resolveExternalSessionOperationTimelineV1(req),
    createdAtMs: 1_000,
    updatedAtMs: 1_000,
    ...(params.status === 'failed' ? {
      error: {
        code: 'internal_error' as const,
        message: 'Operation failed',
        retryable: false,
        occurredAtMs: 1_000,
      },
    } : {}),
    priorStableStorage: { state: 'machine_only' },
    currentStorageState: params.status === 'completed' ? 'hosted' : 'machine_only',
    checkpoint: {
      sourcePagesRead: 0,
      stagedItemCount: 0,
      importedItemCount: 0,
      requiredItemFailures: {
        total: 0,
        record: 0,
        media: 0,
        conversion: 0,
        diagnosticsTruncated: false,
        diagnostics: [],
      },
    },
    bindings: { operationClaimId: params.claimId },
    progressProjection: { acknowledgedRevision: null },
    canonicalOwnerEvidence: { linkedSessionRevision: 1 },
    fence: { kind: 'none' },
    ...(params.status === 'completed' ? { terminalResult: { kind: 'completed' as const } } : { retryTargetPhase: 'validating' as const }),
  };
}

describe('W87 Pass #5 — CLI Session Orchestration cost contracts', () => {
  beforeEach(() => {
    hoisted.readStoredCredentials.mockReset();
    hoisted.readStoredCredentials.mockResolvedValue({ token: 'vitest', encryption: null });
    hoisted.resolveCurrentExecutionSurfacesForCatalogAgent.mockReset();
    hoisted.resolveCurrentExecutionSurfacesForCatalogAgent.mockResolvedValue(null);
    hoisted.streamDelayMs = 0;
    hoisted.inFlightStreams = 0;
    hoisted.peakInFlightStreams = 0;
  });

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('W6: repairExternalSessionOperationProgressProjections overlaps independent sessions and terminal cleanups while isolating errors', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'w87-p5-repair-'));
    tempDirs.push(activeServerDir);
    const scope = makeAccountScope(activeServerDir);
    const records: ExternalSessionOperationRecordV1[] = [];

    for (let i = 0; i < 8; i += 1) {
      const rec = makeOperationRecord({
        operationId: `external-takeover:w87-repair-${i}`,
        sessionId: `session-repair-${i}`,
        status: 'completed',
        phase: 'finalizing',
        claimId: `claim-${i}`,
      });
      await writeExternalSessionOperationRecord(activeServerDir, rec, { accountScope: scope });
      records.push(rec);
    }

    let inFlightCleanups = 0;
    let peakCleanups = 0;
    let inFlightReads = 0;
    let peakReads = 0;
    const publishedSessionIds = new Set<string>();

    const converged = await repairExternalSessionOperationProgressProjections(activeServerDir, {
      listRecords: async () => records,
      inspectOperationClaim: async ({ sessionId }) => (sessionId === 'session-repair-7' ? 'active' : 'inactive'),
      withOperationClaimBarrier: async (_input, effect) => ({
        status: 'executed',
        value: await effect(),
      }),
      cleanupTerminalStaging: async () => {
        inFlightCleanups += 1;
        peakCleanups = Math.max(peakCleanups, inFlightCleanups);
        try {
          await sleep(20);
          return 'cleaned';
        } finally {
          inFlightCleanups -= 1;
        }
      },
      readPresentation: async (sessionId) => {
        inFlightReads += 1;
        peakReads = Math.max(peakReads, inFlightReads);
        try {
          await sleep(20);
          if (sessionId === 'session-repair-6') {
            throw new Error('transient_presentation_failure');
          }
          return { kind: 'absent' };
        } finally {
          inFlightReads -= 1;
        }
      },
      publish: async ({ sessionId }) => {
        publishedSessionIds.add(sessionId);
      },
      acknowledge: async ({ operationId, projectedRevision }) => ({
        ...records.find((r) => r.operationId === operationId)!,
        progressProjection: { acknowledgedRevision: projectedRevision },
      }),
    });

    // Cost contract: independent sessions overlap for both cleanup and presentation reads (peak >= 4, was 1).
    expect(peakCleanups).toBeGreaterThanOrEqual(4);
    expect(peakReads).toBeGreaterThanOrEqual(4);

    // Behavioral parity: 6 succeeded (0..5), 1 isolated error (6), 1 active skipped (7).
    expect(converged).toBe(6);
    expect(publishedSessionIds.size).toBe(6);
    expect(publishedSessionIds.has('session-repair-6')).toBe(false);
    expect(publishedSessionIds.has('session-repair-7')).toBe(false);
  });

  it('W7a: abandonExternalSessionOperationsForDeletedSession overlaps independent private cleanups across operations', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'w87-p5-abandon-'));
    tempDirs.push(activeServerDir);
    const scope = makeAccountScope(activeServerDir);

    const opIds: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      const opId = `external-takeover:w87-abandon-${i}`;
      opIds.push(opId);
      const rec = makeOperationRecord({
        operationId: opId,
        sessionId: 'session-to-delete',
        status: 'completed',
        phase: 'finalizing',
        claimId: `claim-del-${i}`,
      });
      await writeExternalSessionOperationRecord(activeServerDir, rec, { accountScope: scope });
    }

    let inFlightCleanups = 0;
    let peakCleanups = 0;
    const cleanedOpIds = new Set<string>();

    const result = await abandonExternalSessionOperationsForDeletedSession({
      activeServerDir,
      sessionId: 'session-to-delete',
      accountScope: scope,
      withSessionOperationBarrier: async (_input, effect) => ({
        status: 'executed',
        value: await effect(),
      }),
      cleanupPrivateOperation: async (record) => {
        inFlightCleanups += 1;
        peakCleanups = Math.max(peakCleanups, inFlightCleanups);
        try {
          await sleep(15);
          cleanedOpIds.add(record.operationId);
        } finally {
          inFlightCleanups -= 1;
        }
      },
    });

    // Cost contract: independent operations overlap private cleanup (peak >= 4, was 1).
    expect(peakCleanups).toBeGreaterThanOrEqual(4);

    // Behavioral parity: all 8 deleted cleanly, 0 deferred/retained.
    expect(result).toEqual({ deleted: 8, deferred: 0, retained: 0 });
    expect(cleanedOpIds.size).toBe(8);
    for (const opId of opIds) {
      await expect(readExternalSessionOperationRecord(activeServerDir, opId)).resolves.toBeNull();
    }
  });

  it('W7b: readSessionHandoffAgentBundleRecords reads multiple JSONL file slices concurrently while preserving exact order', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'w87-p5-bundle-'));
    tempDirs.push(dir);

    const transcriptPath = join(dir, 'transcript.jsonl');
    const transcriptBody = '{"seq":"t0"}\nnot-json\n{"seq":"t1"}\n';
    await writeFile(transcriptPath, transcriptBody, 'utf8');

    const files = [];
    for (let i = 0; i < 8; i += 1) {
      const filePath = join(dir, `part-${i}.jsonl`);
      const body = `{"seq":"f${i}-a"}\n\n{"seq":"f${i}-b"}\n`;
      await writeFile(filePath, body, 'utf8');
      files.push({
        contentBase64: Buffer.from(`{"seq":"b${i}"}\n`, 'utf8').toString('base64'),
        contentFile: {
          t: 'happier.handoff.file.v1',
          filePath,
          offsetBytes: 0,
          sizeBytes: Buffer.byteLength(body, 'utf8'),
        },
      });
    }

    hoisted.streamDelayMs = 20;
    const records = await readSessionHandoffAgentBundleRecords({
      agentId: 'claude',
      remoteSessionId: 'remote-1',
      transcriptBase64: Buffer.from('{"seq":"tb0"}\n', 'utf8').toString('base64'),
      transcriptFile: {
        t: 'happier.handoff.file.v1',
        filePath: transcriptPath,
        offsetBytes: 0,
        sizeBytes: Buffer.byteLength(transcriptBody, 'utf8'),
      },
      files,
    } as unknown as Parameters<typeof readSessionHandoffAgentBundleRecords>[0]);

    // Cost contract: file slices read concurrently (peak >= 4, was 1).
    expect(hoisted.peakInFlightStreams).toBeGreaterThanOrEqual(4);

    // Behavioral parity: exact original deterministic ordering preserved!
    const expected: Array<{ seq: string }> = [
      { seq: 'tb0' },
      { seq: 't0' },
      { seq: 't1' },
    ];
    for (let i = 0; i < 8; i += 1) {
      expected.push({ seq: `b${i}` }, { seq: `f${i}-a` }, { seq: `f${i}-b` });
    }
    expect(records).toEqual(expected);
  });
});
