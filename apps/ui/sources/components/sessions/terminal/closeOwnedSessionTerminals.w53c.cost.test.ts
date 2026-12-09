import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionTerminalMemberV1 } from '@happier-dev/protocol/terminal';

const mocks = vi.hoisted(() => ({
  resolveSessionTerminalRequest: vi.fn(),
  machineTerminalList: vi.fn(),
  machineTerminalClose: vi.fn(),
  awaitPendingMachineTerminalCreation: vi.fn(async () => undefined),
  readSessionTerminalWorkspaceForScope: vi.fn(),
}));

vi.mock('./sessionTerminalRequest', () => ({
  resolveSessionTerminalRequest: mocks.resolveSessionTerminalRequest,
}));
vi.mock('@/sync/ops/machineTerminal', () => ({
  awaitPendingMachineTerminalCreation: mocks.awaitPendingMachineTerminalCreation,
  machineTerminalList: mocks.machineTerminalList,
  machineTerminalClose: mocks.machineTerminalClose,
}));
vi.mock('./sessionTerminalWorkspaceRuntime', () => ({
  readSessionTerminalWorkspaceForScope: mocks.readSessionTerminalWorkspaceForScope,
}));

const { closeOwnedSessionTerminals } = await import('./closeOwnedSessionTerminals');

describe('closeOwnedSessionTerminals W53-C parallel RTT cost contract', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('overlaps resolve, census list, and close RPCs across 4 owned workspace shells', async () => {
    const scopeId = 'session:address:srv-1:sess-1';
    const terminals: SessionTerminalMemberV1[] = Array.from({ length: 4 }, (_, index) => ({
      id: `term-member-${index}`,
      target: { kind: 'machine_shell', machineId: `machine-${index}` },
    })) as unknown as SessionTerminalMemberV1[];

    mocks.readSessionTerminalWorkspaceForScope.mockReturnValue({
      tabs: [{ id: 'tab-1', terminals }],
    });

    const stats = {
      resolveInFlight: 0,
      maxResolveInFlight: 0,
      listInFlight: 0,
      maxListInFlight: 0,
      closeInFlight: 0,
      maxCloseInFlight: 0,
    };

    mocks.resolveSessionTerminalRequest.mockImplementation(async (_scopeId: string, terminal: SessionTerminalMemberV1) => {
      stats.resolveInFlight += 1;
      stats.maxResolveInFlight = Math.max(stats.maxResolveInFlight, stats.resolveInFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      stats.resolveInFlight -= 1;
      const machineId = (terminal.target as { machineId: string }).machineId;
      return {
        machineId,
        terminalKey: `key:${machineId}:${terminal.id}`,
        isCurrent: () => true,
        request: { cwd: '/repo', sessionId: 'sess-1' },
      };
    });

    mocks.machineTerminalList.mockImplementation(async (machineId: string) => {
      stats.listInFlight += 1;
      stats.maxListInFlight = Math.max(stats.maxListInFlight, stats.listInFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      stats.listInFlight -= 1;
      const index = Number(machineId.replace('machine-', ''));
      return {
        ok: true,
        terminals: [{
          terminalId: `pty-${index}`,
          terminalKey: `key:${machineId}:term-member-${index}`,
          sessionId: 'sess-1',
          cwd: '/repo',
        }],
      };
    });

    mocks.machineTerminalClose.mockImplementation(async () => {
      stats.closeInFlight += 1;
      stats.maxCloseInFlight = Math.max(stats.maxCloseInFlight, stats.closeInFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      stats.closeInFlight -= 1;
      return { ok: true };
    });

    const result = await closeOwnedSessionTerminals({ scopeId, terminals });
    expect(result).toEqual({ ok: true });
    expect(mocks.machineTerminalList).toHaveBeenCalledTimes(4);
    expect(mocks.machineTerminalClose).toHaveBeenCalledTimes(4);
    expect(stats.maxResolveInFlight).toBe(4);
    expect(stats.maxListInFlight).toBe(4);
    expect(stats.maxCloseInFlight).toBe(4);
  });
});
