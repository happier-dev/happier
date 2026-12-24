import { expect, it, vi } from 'vitest';
import { startInstalledDaemonFixture } from './testkit/installedDaemon.composed.testkit';

// The Home runs in this process. A computed path keeps its sources out of the CLI's compiler graph.
const homeDatabase = ['..', '..', '..', 'server', 'sources', 'storage', 'db'].join('/');
type HomeDatabase = Readonly<{ db: { machine: { findUniqueOrThrow(query: unknown): Promise<Readonly<{
  managedActivityKind: string | null; managedActivityIdleSince: Date | null }>> } } }>;

it('keeps the time a computer became unused when only its connection was lost', async () => {
  const fixture = await startInstalledDaemonFixture();
  const { db }: HomeDatabase = await import(homeDatabase);
  const readUnusedSince = async () => {
    const machine = await db.machine.findUniqueOrThrow({ where: { id: fixture.machineId },
      select: { managedActivityKind: true, managedActivityIdleSince: true } });
    expect(machine.managedActivityKind).toBe('idle');
    return machine.managedActivityIdleSince!.getTime();
  };
  // Startup work settles first: the time counts from its end.
  let first = 0;
  await vi.waitFor(async () => {
    const seen = first;
    first = await readUnusedSince();
    expect(first).toBe(seen);
  }, { timeout: 60_000, interval: 5_000 });

  const lostAt = Date.now();
  const reconnect = await fixture.home.pauseInstalledMachineNetwork();
  await reconnect();
  const reconnectedAt = Date.now();
  // The Home hears it from the daemon with the new connection, before the next ordinary beat.
  await vi.waitFor(async () => {
    expect(Date.now() - reconnectedAt).toBeGreaterThan(5_000);
    await readUnusedSince();
  }, { timeout: 30_000, interval: 500 });
  // The Home takes over the daemon's own time, which may follow the end of its last startup work. A new start would lie after the loss.
  expect(lostAt - first).toBeGreaterThanOrEqual(5_000);
  expect(await readUnusedSince()).toBeLessThan(first + 5_000);
}, 180_000);
