import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readStoredCredentials: vi.fn(),
  readSettings: vi.fn(),
  readServerProfileObservations: vi.fn(),
  readAccountChangesCursors: vi.fn(),
  readDaemonState: vi.fn(),
  collectBugReportMachineDiagnosticsOnHost: vi.fn(),
  readBugReportLogTail: vi.fn(),
  listDaemonLogFiles: vi.fn(),
  resolveSessionTransportContext: vi.fn(),
  tryDecryptSessionOwnerMetadataView: vi.fn(),
  readActiveMachineId: vi.fn(),
  resolveCurrentExecutionSurfacesForCatalogAgent: vi.fn(),
}));

vi.mock('@/configuration', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/configuration')>();
  const os = await import('node:os');
  return {
    ...actual,
    configuration: new Proxy(actual.configuration, {
      get(target, prop, receiver) {
        if (prop === 'logsDir') return os.tmpdir();
        return Reflect.get(target, prop, receiver);
      },
    }),
  };
});

vi.mock('@/persistence', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/persistence')>()),
  readStoredCredentials: mocks.readStoredCredentials,
  readSettings: mocks.readSettings,
  readServerProfileObservations: mocks.readServerProfileObservations,
  readAccountChangesCursors: mocks.readAccountChangesCursors,
  readDaemonState: mocks.readDaemonState,
}));

vi.mock('@/diagnostics/bugReportMachineDiagnosticsLocalDaemon', () => ({
  collectBugReportMachineDiagnosticsOnHost: mocks.collectBugReportMachineDiagnosticsOnHost,
}));

vi.mock('@/diagnostics/bugReportMachineDiagnostics', () => ({
  collectBugReportMachineDiagnosticsSnapshot: vi.fn(),
  readBugReportLogTail: mocks.readBugReportLogTail,
}));

vi.mock('@/ui/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/ui/logger')>()),
  listDaemonLogFiles: mocks.listDaemonLogFiles,
}));

vi.mock('@/daemon/machineIdentity/machineRegistrationStore', () => ({
  readActiveMachineId: mocks.readActiveMachineId,
}));

vi.mock('@/session/services/resolveSessionTransportContext', () => ({
  resolveSessionTransportContext: mocks.resolveSessionTransportContext,
}));

vi.mock('@/session/transport/encryption/sessionEncryptionContext', () => ({
  tryDecryptSessionOwnerMetadataView: mocks.tryDecryptSessionOwnerMetadataView,
}));

vi.mock('@/agent/runtime/bridges/session/SessionHostBridge', () => ({
  getSessionHostBridge: () => ({
    resolveCurrentExecutionSurfacesForCatalogAgent: mocks.resolveCurrentExecutionSurfacesForCatalogAgent,
  }),
}));

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectBugReportDiagnosticsArtifacts } from './bugReportArtifacts';
import { collectBugReportMachineDiagnosticsSnapshotForBugReport } from './bugReportMachineDiagnosticsRecipe';
import { applyManagedNativeCredentialPolicy } from '@/machines/managed/nativeCredentialComposer';
import { createNativeCredentialComposerFixture } from '@/machines/managed/nativeCredentialComposer.testkit';

describe('W31-Y CLI diagnostics & managed machines bounded concurrency cost contracts', () => {
  it('collectBugReportDiagnosticsArtifacts overlaps host diagnostics, server fetch, and bounded-concurrency extra attachments', async () => {
    vi.clearAllMocks();
    mocks.readStoredCredentials.mockResolvedValue({ token: 'tok', encryption: null });
    mocks.readSettings.mockResolvedValue({ activeServerId: 'cloud', servers: {} });
    mocks.readServerProfileObservations.mockResolvedValue({});
    mocks.readAccountChangesCursors.mockResolvedValue({});

    let combinedInFlight = 0;
    let combinedPeak = 0;
    let attachInFlight = 0;
    let attachPeak = 0;

    mocks.collectBugReportMachineDiagnosticsOnHost.mockImplementation(async () => {
      combinedInFlight += 1;
      combinedPeak = Math.max(combinedPeak, combinedInFlight);
      await new Promise((r) => setTimeout(r, 25));
      combinedInFlight -= 1;
      return {
        daemonState: null,
        daemonLogs: [],
        doctorSnapshot: null,
        stackContext: null,
        runtime: { cwd: '', platform: process.platform, nodeVersion: process.version },
        sessionDiagnostics: { context: { sessionId: '', metadataStatus: 'unavailable' }, logs: [] },
      };
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      combinedInFlight += 1;
      combinedPeak = Math.max(combinedPeak, combinedInFlight);
      await new Promise((r) => setTimeout(r, 25));
      combinedInFlight -= 1;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    mocks.readBugReportLogTail.mockImplementation(async (path: string) => {
      attachInFlight += 1;
      attachPeak = Math.max(attachPeak, attachInFlight);
      combinedInFlight += 1;
      combinedPeak = Math.max(combinedPeak, combinedInFlight);
      await new Promise((r) => setTimeout(r, 20));
      attachInFlight -= 1;
      combinedInFlight -= 1;
      return `content:${path}`;
    });

    try {
      const extraAttachments = Array.from({ length: 10 }, (_, idx) => ({
        path: `/tmp/att-${idx}.log`,
        sourceKind: 'attachment' as const,
      }));
      const result = await collectBugReportDiagnosticsArtifacts({
        includeDiagnostics: true,
        acceptedKinds: ['cli', 'daemon', 'server', 'attachment'],
        maxArtifactBytes: 64_000,
        serverUrl: 'https://api.happier.dev',
        activeServerId: 'cloud',
        rawArgs: [],
        extraAttachments,
      });

      // Must overlap independent IO waves and cap attachment tail reads at bounded concurrency (6).
      expect(attachPeak).toBeGreaterThanOrEqual(4);
      expect(attachPeak).toBeLessThanOrEqual(6);
      expect(combinedPeak).toBeGreaterThanOrEqual(6);

      // Deterministic artifact order preserved.
      const attachmentNames = result.artifacts
        .filter((a) => a.filename.startsWith('att-'))
        .map((a) => a.filename);
      expect(attachmentNames).toEqual(Array.from({ length: 10 }, (_, idx) => `att-${idx}.log`));
      expect(result.artifacts.at(-1)?.filename).toBe('cli-context.json');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('collectBugReportMachineDiagnosticsSnapshotForBugReport probes daemon, session, and provider logs concurrently', async () => {
    vi.clearAllMocks();
    const dir = mkdtempSync(join(tmpdir(), 'w31y-recipe-'));
    try {
      const daemonLog = join(dir, 'daemon.log');
      const sessionLog = join(dir, 'session.log');
      const providerLog = join(dir, 'provider.jsonl');
      writeFileSync(daemonLog, 'daemon-line');
      writeFileSync(sessionLog, 'session-line');
      writeFileSync(providerLog, 'provider-line');

      mocks.readActiveMachineId.mockResolvedValue('machine-1');
      mocks.readDaemonState.mockResolvedValue({
        pid: 1,
        httpPort: 1234,
        startedAt: 1,
        startedWithCliVersion: '0.3.0',
        machineId: 'machine-1',
        daemonLogPath: daemonLog,
      });
      mocks.resolveSessionTransportContext.mockResolvedValue({
        ok: true,
        sessionId: 'sess-1',
        accountEncryptionCurrentness: { mode: 'plain' },
        rawSession: {},
      });
      mocks.tryDecryptSessionOwnerMetadataView.mockReturnValue({
        machineId: 'machine-1',
        flavor: 'claude',
        claudeSessionId: 'native-1',
        sessionLogPath: sessionLog,
        agentRuntimeDescriptorV1: { v: 1, providerId: 'claude', provider: { backendMode: 'local' } },
      });
      mocks.resolveCurrentExecutionSurfacesForCatalogAgent.mockResolvedValue({
        agentId: 'claude',
        executionSurfaces: {
          handoff: {
            resolveNativeTranscriptPathCandidate: async () => ({
              path: providerLog,
              containmentRoot: dir,
            }),
          },
        },
      });

      let inFlight = 0;
      let peak = 0;
      mocks.readBugReportLogTail.mockImplementation(async (path: string) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 25));
        inFlight -= 1;
        return `body:${path}`;
      });

      const snapshot = await collectBugReportMachineDiagnosticsSnapshotForBugReport(
        { sessionId: 'sess-1', logSelection: { daemon: true, session: true, provider: true } },
        { credentials: { token: 'tok', encryption: null }, machineId: 'machine-1' },
      );

      expect(peak).toBeGreaterThanOrEqual(2);
      expect(snapshot.sessionDiagnostics?.logs.map((entry) => entry.kind)).toEqual(['daemon', 'session', 'provider']);
      expect(snapshot.sessionDiagnostics?.logs.every((entry) => entry.status === 'collected')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('applyManagedNativeCredentialPolicy prepares multiple desired bindings with bounded concurrency (<= 6) and preserves order', async () => {
    const f = await createNativeCredentialComposerFixture();
    try {
      const bindings = Array.from({ length: 8 }, (_, index) => {
        const clone = structuredClone(f.binding);
        clone.sessionId = `session-${index}`;
        clone.safeFacet = {
          ...clone.safeFacet,
          bindingKey: `binding-${index}`,
          placeholderRef: `placeholder-ref-${index}`,
        };
        clone.delivery.safeFacet = clone.safeFacet;
        clone.delivery.placeholder = `random-placeholder-${index}`;
        return clone;
      });

      let inFlight = 0;
      let peak = 0;
      const basePrepare = f.input.prepareSource;
      const timedPrepare: typeof basePrepare = async (params, signal) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 20));
        try {
          return await basePrepare(params, signal);
        } finally {
          inFlight -= 1;
        }
      };

      const result = await applyManagedNativeCredentialPolicy({
        ...f.input,
        bindings,
        desiredBindingKeys: bindings.map((b) => b.safeFacet.bindingKey),
        prepareSource: timedPrepare,
      });

      expect(result).toEqual({ kind: 'confirmed' });
      expect(peak).toBeGreaterThanOrEqual(4);
      expect(peak).toBeLessThanOrEqual(6);
      const applied = f.calls[0]?.[1] as { bindings: Array<{ bindingKey: string }> };
      expect(applied.bindings.map((b) => b.bindingKey)).toEqual(bindings.map((b) => b.safeFacet.bindingKey));
    } finally {
      await f.cleanup();
    }
  });
});
