import { readFile, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MachineGuardPolicyV1Schema } from '@happier-dev/protocol/machines/guard/guardPolicyV1';
import { createGuardRuntime } from './guard/guardRuntime';
import type { GuardFacts } from './guard/guardPlanner';
import { publishAgentLaunchMaterials } from './agentIsolation/agentLaunchShim';
import { legacyPidSessionTrackingKey } from './sessions/sessionTrackingKey';
import type { HappierProcessRoot } from './processes/ownership/types';
import type { TrackedSession } from './types';

describe('W57-B CLI Daemon Guard retention, AgentLaunchShim & cold-import hygiene contracts', () => {
  it('1. guardRuntime evicts dead sessions from keepRunningAnchors when they leave live targets', async () => {
    // settledAt=1_000, afterMs=60_000 -> stopAt=61_000, warnBeforeMs=10_000 -> warnAt=51_000.
    // nowMs=55_000 sits strictly inside the warning window [51_000, 61_000).
    let nowMs = 305_000;
    const activeIds = new Set<string>(['sess-live', ...Array.from({ length: 10 }, (_, i) => `sess-dead-${i}`)]);
    let factsVersion = 0;

    const makeFacts = (): GuardFacts => {
      const ids = [...activeIds];
      const trackedList: TrackedSession[] = ids.map((id, idx) => ({
        trackingKey: legacyPidSessionTrackingKey(1000 + idx),
        pid: 1000 + idx,
        happySessionId: id,
        startedBy: 'daemon' as const,
      }));
      const roots: HappierProcessRoot[] = ids.map((id, idx) => ({
        owner: { kind: 'session' as const, sessionId: id },
        pid: 1000 + idx,
        start: { startTimeMs: 1 },
        live: true,
        ownerCreatedAtMs: 0,
        stop: async () => {},
      }));
      return {
        ownership: {
          status: 'ok',
          roots,
          rows: roots.map((r) => ({ pid: r.pid, start: r.start, owner: r.owner, level: 'proven' as const })),
          snapshot: {
            status: 'ok',
            rows: roots.map((r) => ({ pid: r.pid, ppid: 1, start: r.start, command: 'codex', memory: { bytes: 100_000 } })),
          },
        },
        inventory: {
          v: 1,
          observedAt: nowMs,
          items: trackedList.map((tracked, idx) => ({
            ownerRef: tracked,
            category: 'session' as const,
            state: 'settled' as const,
            settledAt: 1_000,
            attribution: { kind: 'session' as const, sessionId: ids[idx]!, title: ids[idx]! },
          })),
        },
        targets: ids.map((id, idx) => ({
          kind: 'session' as const,
          root: roots[idx]!,
          label: id,
          tracked: trackedList[idx]!,
          eligibility: { eligible: true as const, settledAt: 1_000, reasons: [] },
        })),
      } as unknown as GuardFacts;
    };

    const policy = MachineGuardPolicyV1Schema.parse({
      memoryGuard: { enabled: false },
      idleSessions: { enabled: true, afterMs: 600_000 },
    });

    const controller = new AbortController();
    const runtime = createGuardRuntime({
      vitals: {
        latest: () => null,
        state: () => ({ state: 'idle' }),
        subscribe: () => () => {},
      } as unknown as Parameters<typeof createGuardRuntime>[0]['vitals'],
      readPolicy: () => policy,
      subscribePolicy: () => () => {},
      subscribe: () => () => {},
      readFacts: async () => {
        factsVersion += 1;
        return makeFacts();
      },
      activity: {
        append: async () => {},
      } as unknown as Parameters<typeof createGuardRuntime>[0]['activity'],
      notifyEpisode: async () => {},
      notice: async () => true,
      stop: async () => ({ status: 'stopped' as const }),
      nowMs: () => nowMs,
      onError: (err) => { throw err; },
    });

    const runPromise = runtime.run(controller.signal);
    for (let i = 0; i < 60 && !runtime.readSessionWarning('sess-dead-0'); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(runtime.readSessionWarning('sess-live')).toBeDefined();
    expect(runtime.readSessionWarning('sess-dead-0')).toBeDefined();

    expect(await runtime.keepRunning('sess-live')).toBe('kept');
    expect(await runtime.keepRunning('sess-dead-0')).toBe('kept');
    expect(runtime.readKeepRunningAnchor('sess-live')).toBe(nowMs);
    expect(runtime.readKeepRunningAnchor('sess-dead-0')).toBe(nowMs);

    // Remove dead sessions from live targets and let the guard loop observe updated facts.
    for (let i = 0; i < 10; i++) activeIds.delete(`sess-dead-${i}`);
    const beforeVersion = factsVersion;
    nowMs += 1_000;
    runtime.invalidate();
    for (let i = 0; i < 60 && factsVersion <= beforeVersion; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => setTimeout(r, 30));
    controller.abort();
    await runPromise;

    // Live session anchor survives; ended session anchor MUST be evicted.
    expect(runtime.readKeepRunningAnchor('sess-live')).toBeDefined();
    expect(runtime.readKeepRunningAnchor('sess-dead-0')).toBeUndefined();
  });

  it('2. clean isPluginError-only daemon files import @happier-dev/cli-common/plugins/errors instead of @happier-dev/plugin-sdk root barrel', async () => {
    const files = [
      join(process.cwd(), 'src/daemon/connectedServices/diagnostics/buildConnectedServiceDiagnosticSpawnErrorResult.ts'),
      join(process.cwd(), 'src/daemon/connectedServices/refresh/ConnectedServiceRefreshCoordinator.ts'),
      join(process.cwd(), 'src/daemon/local/services/launch/projectDeclarations.ts'),
    ];
    for (const file of files) {
      const text = await readFile(file, 'utf8');
      expect(text).not.toMatch(/import\s+\{[^}]*isPluginError[^}]*\}\s+from\s+['"]@happier-dev\/plugin-sdk['"]/);
      expect(text).toMatch(/import\s+\{[^}]*isPluginError[^}]*\}\s+from\s+['"]@happier-dev\/cli-common\/plugins\/errors['"]/);
    }
  });

  it('3. publishAgentLaunchMaterials writes multiple files across shared subdirs atomically and idempotently', async () => {
    const root = await mkdtemp(join(tmpdir(), 'w57b-launch-shim-'));
    try {
      const runtimeHome = join(root, 'runtime-home');
      const selectedMaterials = Array.from({ length: 8 }, (_, i) => ({
        relativePath: `sub-${i % 2}/file-${i}.json`,
        contentBase64: Buffer.from(`{"idx":${i}}`).toString('base64'),
      }));
      await publishAgentLaunchMaterials({
        v: 1,
        executable: process.execPath,
        args: ['-e', 'process.exit(0)'],
        cwd: root,
        runtimeHome,
        environment: {},
        selectedMaterials,
      }, root);

      for (const item of selectedMaterials) {
        const full = join(runtimeHome, item.relativePath);
        const content = await readFile(full, 'utf8');
        expect(content).toBe(Buffer.from(item.contentBase64, 'base64').toString('utf8'));
        const st = await stat(full);
        expect(st.mode & 0o777).toBe(0o600);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
