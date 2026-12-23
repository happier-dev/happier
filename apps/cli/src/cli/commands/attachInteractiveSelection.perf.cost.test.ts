import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { evaluateCliSessionAttachEligibility } from '@/session/attach/evaluateCliSessionAttachEligibility';
import { buildAttachSelectionModelFromSessions } from './attachInteractiveSelection';

const sessionHostBridgeState = vi.hoisted(() => ({
  evaluateAttachEligibility: vi.fn(),
  resolveExecutionSurfaces: vi.fn(),
}));

vi.mock('@/agent/runtime/bridges/session/SessionHostBridge', () => ({
  getSessionHostBridge: () => ({
    evaluateAttachEligibility: sessionHostBridgeState.evaluateAttachEligibility,
    resolveExecutionSurfaces: sessionHostBridgeState.resolveExecutionSurfaces,
  }),
}));

afterEach(() => {
  sessionHostBridgeState.evaluateAttachEligibility.mockReset();
  sessionHostBridgeState.resolveExecutionSurfaces.mockReset();
});

function createConcurrencyTracker() {
  let inFlight = 0;
  let maxInFlight = 0;
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
  return {
    get maxInFlight() {
      return maxInFlight;
    },
    async track<T>(fn: () => Promise<T>): Promise<T> {
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      try {
        await tick();
        return await fn();
      } finally {
        inFlight -= 1;
      }
    },
  };
}

describe('buildAttachSelectionModelFromSessions performance cost contracts (W15)', () => {
  it('runs isTmuxAvailableFn, terminal attachment reads, and eligibility evaluations concurrently while skipping system sessions', async () => {
    const attachmentTracker = createConcurrencyTracker();
    const combinedTracker = createConcurrencyTracker();
    const credentials = {
      token: 'token-w15-parallel',
      encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) },
    };

    const nonSystemSessions = Array.from({ length: 8 }, (_, index) =>
      createSessionRecordFixture({
        id: `sid_w15_attach_${index}`,
        active: true,
        encryptionMode: 'plain',
        updatedAt: 1000 + index * 10,
        metadata: JSON.stringify({
          machineId: 'machine-local',
          host: 'workstation.local',
          flavor: 'codex',
          path: `/repo/project-${index}`,
          tag: `proj-${index}`,
        }),
      }),
    );
    const systemSession = createSessionRecordFixture({
      id: 'sid_w15_system_skip',
      active: true,
      encryptionMode: 'plain',
      updatedAt: 9999,
      metadata: JSON.stringify({
        machineId: 'machine-local',
        flavor: 'codex',
        path: '/repo/system',
        systemSessionV1: { v: 1, key: 'daemon_memory', hidden: true },
      }),
    });

    const readAttachmentIds: string[] = [];
    sessionHostBridgeState.evaluateAttachEligibility.mockImplementation(async (params) => {
      return await evaluateCliSessionAttachEligibility({
        ...params,
        resolveExecutionSurfaces: async () => ({
          terminalRuntime: null,
          externalSession: null,
          attach: null,
          handoff: null,
          fork: null,
          checkpoint: null,
        }),
      });
    });

    const model = await buildAttachSelectionModelFromSessions({
      credentials,
      accountEncryptionMode: 'plain',
      currentMachineId: 'machine-local',
      currentMachineHost: 'workstation.local',
      sessions: [systemSession, ...nonSystemSessions],
      isTmuxAvailableFn: () => combinedTracker.track(async () => true),
      readTerminalAttachmentInfoFn: async ({ sessionId }) => {
        readAttachmentIds.push(sessionId);
        return await combinedTracker.track(() =>
          attachmentTracker.track(async () => ({
            version: 1 as const,
            sessionId,
            terminal: {
              mode: 'tmux' as const,
              tmux: { target: `happy:${sessionId}` },
            },
            updatedAt: 1000,
          })),
        );
      },
    });

    // System sessions must be filtered before any terminal attachment I/O.
    expect(readAttachmentIds).not.toContain('sid_w15_system_skip');
    expect(readAttachmentIds).toHaveLength(8);
    expect(model.rows).toHaveLength(8);
    // Output order remains deterministic: attachable rows sorted descending by updatedAt.
    expect(model.rows.map((row) => row.sessionId)).toEqual(
      [...nonSystemSessions].reverse().map((session) => session.id),
    );
    // All 8 terminal attachment reads must overlap in one parallel wave (1 -> 8),
    // and isTmuxAvailableFn must overlap with the attachment reads (combined >= 9).
    expect(attachmentTracker.maxInFlight).toBe(8);
    expect(combinedTracker.maxInFlight).toBeGreaterThanOrEqual(9);
  });

  it('opens each session metadata once and passes ownerMetadataView to evaluateAttachEligibility without re-decrypting', async () => {
    const credentials = {
      token: 'token-w15-single-open',
      encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(9) },
    };

    const metadataReadCounts = new Map<string, number>();
    const sessions = Array.from({ length: 6 }, (_, index) => {
      const id = `sid_w15_meta_${index}`;
      const raw = createSessionRecordFixture({
        id,
        active: true,
        encryptionMode: 'plain',
        updatedAt: 2000 + index,
        metadata: JSON.stringify({
          machineId: 'machine-local',
          host: 'workstation.local',
          flavor: 'claude',
          path: `/repo/meta-${index}`,
        }),
      });
      const serialized = raw.metadata;
      Object.defineProperty(raw, 'metadata', {
        enumerable: true,
        get() {
          metadataReadCounts.set(id, (metadataReadCounts.get(id) ?? 0) + 1);
          return serialized;
        },
      });
      return raw;
    });

    const receivedOwnerViews: Array<Record<string, unknown> | null | undefined> = [];
    sessionHostBridgeState.evaluateAttachEligibility.mockImplementation(async (params) => {
      receivedOwnerViews.push(params.ownerMetadataView);
      return await evaluateCliSessionAttachEligibility({
        ...params,
        resolveExecutionSurfaces: async () => ({
          terminalRuntime: null,
          externalSession: null,
          attach: null,
          handoff: null,
          fork: null,
          checkpoint: null,
        }),
      });
    });

    let metadataParseCalls = 0;
    const realJsonParse = JSON.parse;
    const parseSpy = vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => {
      if (typeof text === 'string' && text.includes('/repo/meta-')) metadataParseCalls += 1;
      return realJsonParse(text, reviver);
    });
    let model;
    try {
      model = await buildAttachSelectionModelFromSessions({
        credentials,
        accountEncryptionMode: 'plain',
        currentMachineId: 'machine-local',
        currentMachineHost: 'workstation.local',
        sessions,
        isTmuxAvailableFn: async () => true,
        readTerminalAttachmentInfoFn: async () => null,
      });
    } finally {
      parseSpy.mockRestore();
    }

    expect(model.rows).toHaveLength(6);
    expect(receivedOwnerViews).toHaveLength(6);
    for (const view of receivedOwnerViews) {
      expect(view).toEqual(expect.objectContaining({ machineId: 'machine-local', flavor: 'claude' }));
    }
    // Single canonical metadata open per session: readSessionMetadataContent reads the property twice per open
    // (typeof + String), so 1 open/session = 12 property reads vs 24 (2 opens/session) before.
    const totalReads = [...metadataReadCounts.values()].reduce((sum, count) => sum + count, 0);
    expect(metadataParseCalls).toBe(6);
    expect(totalReads).toBe(12);
  });
});
