import { expect, it, vi } from 'vitest';

import { bindHostedSessionId, readHostedSessionScope, runAddedHostedSession, saveHostedSessionForHandover, type HostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { handOverSessionHolderClients, pauseSessionHolderDelivery, SESSION_HOLDER_ADOPT_ENV_KEY } from '@/subprocess/supervision/sessionHolder';
import { withGeminiEngine } from './acp';
import { openSession } from './host';

type HeldAgent = Readonly<{ socketPath: string; holderPid: number; agentPid: number }>;
// The runner tells the daemon which Agent it holds (the control API is the boundary).
const reports = vi.hoisted(() => [] as Array<Readonly<{ heldAgentsV1: readonly HeldAgent[] }>>);
vi.mock('@/daemon/controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  notifyDaemonSessionHolder: async (report: (typeof reports)[number]) => { reports.push(report); },
}));

// Home's boundary: it keeps the last version of each row, and the next host reads there what is already saved.
const saved = vi.hoisted(() => new Map<string, Readonly<{ body: unknown; meta: unknown; seq: number }>>());
vi.mock('@/testkit/backends/sessionFixtures', async importOriginal => {
  const actual = await importOriginal<typeof import('@/testkit/backends/sessionFixtures')>();
  return { ...actual, createMutableApiSessionClientFixture: (input: Parameters<typeof actual.createMutableApiSessionClientFixture>[0]) => {
    const session = actual.createMutableApiSessionClientFixture(input);
    const commit = session.enqueueAgentMessageCommitted.bind(session);
    session.enqueueAgentMessageCommitted = (async (...row: Parameters<typeof commit>) => {
      const receipt = await commit(...row);
      const id = row[2]?.localId ?? `row-${saved.size}`;
      saved.set(id, { body: row[1], meta: row[2]?.meta, seq: saved.get(id)?.seq ?? saved.size + 1 });
      return receipt;
    }) as typeof session.enqueueAgentMessageCommitted;
    session.flushDurableMutationDelivery = async () => undefined as never;
    session.fetchCommittedTranscriptLocalIdBaseline = (async ({ observeCommittedMeta }: { observeCommittedMeta?: (meta: unknown, seq: number) => void }) => {
      for (const { meta, seq } of saved.values()) observeCommittedMeta?.(meta, seq);
      return { complete: true };
    }) as unknown as typeof session.fetchCommittedTranscriptLocalIdBaseline;
    return session;
  } };
});

const isRunning = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

it('hands a working Agent to the next host: it stays, and everything it says is written once', () =>
  withGeminiEngine(async engine => {
    const { vendor } = engine;
    const environment = { ...readHostedSessionScope()!.environment };
    let scope: HostedSessionScope | undefined;
    const first = await runAddedHostedSession({ environment, workingDirectory: engine.cwd, end() {} }, () => {
      scope = readHostedSessionScope()!;
      bindHostedSessionId('engine-session');
      return openSession(engine, 'First message');
    });
    let second: Awaited<ReturnType<typeof openSession>> | undefined;
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 30_000 });
      await vi.waitFor(() => expect(reports).not.toHaveLength(0), { timeout: 15_000 });
      const held = reports.at(-1)!.heldAgentsV1[0]!;
      await vendor.say('Before the handover. ');
      await vi.waitFor(() => expect(first.working).toBe(true), { timeout: 15_000 });

      // The steps of a session host that gives way to a newer one.
      pauseSessionHolderDelivery();
      await vendor.say('During the handover. ');
      await saveHostedSessionForHandover(scope!);
      await handOverSessionHolderClients();
      const { turnId } = (JSON.parse(first.shown()) as { action?: string; turnId?: string }[]).find(row => row.action === 'begin')!;
      await vendor.say('While nobody listens. ');
      expect({ holder: isRunning(held.holderPid), agent: isRunning(held.agentPid), vendor: vendor.running }).toEqual({ holder: true, agent: true, vendor: 1 });

      second = await runAddedHostedSession({ environment: { ...environment, [SESSION_HOLDER_ADOPT_ENV_KEY]: JSON.stringify({ ...held, turnId }) },
        workingDirectory: engine.cwd, end() {} }, () => {
        bindHostedSessionId('engine-session');
        return openSession(engine, null, first.readMetadata()!);
      });
      await vendor.say('After the handover.');
      await vendor.finishTurn();
      expect(await second.outcome()).toEqual({ status: 'completed', reason: '' });
      expect({ holder: isRunning(held.holderPid), agent: isRunning(held.agentPid), vendor: vendor.running }).toEqual({ holder: true, agent: true, vendor: 1 });
      const written = JSON.stringify([...saved.values()].map(row => row.body));
      expect(['Before the handover.', 'During the handover.', 'While nobody listens.', 'After the handover.']
        .map(sentence => [sentence, written.split(sentence).length - 1])).toEqual([
        ['Before the handover.', 1], ['During the handover.', 1], ['While nobody listens.', 1], ['After the handover.', 1]]);
    } finally {
      await second?.dispose();
      await first.dispose();
    }
  }), 120_000);
