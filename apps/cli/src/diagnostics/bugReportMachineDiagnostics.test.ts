import { afterEach, describe, expect, it, vi } from 'vitest';

const {
  readDaemonStateMock,
  listDaemonLogFilesMock,
  buildDoctorSnapshotMock,
} = vi.hoisted(() => ({
  readDaemonStateMock: vi.fn(),
  listDaemonLogFilesMock: vi.fn(),
  buildDoctorSnapshotMock: vi.fn(),
}));

vi.mock('@/persistence', () => ({
  readDaemonState: readDaemonStateMock,
}));

vi.mock('@/ui/logger', () => ({
  listDaemonLogFiles: listDaemonLogFilesMock,
}));

vi.mock('@/ui/doctorSnapshot', () => ({
  buildDoctorSnapshot: buildDoctorSnapshotMock,
}));

import { collectBugReportMachineDiagnosticsSnapshot } from './bugReportMachineDiagnostics';

describe('collectBugReportMachineDiagnosticsSnapshot', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('starts independent daemon state, log listing, and doctor snapshot reads concurrently', async () => {
    let daemonStateEntered!: () => void;
    const daemonStateStarted = new Promise<void>((resolve) => { daemonStateEntered = resolve; });
    let releaseDaemonState!: () => void;
    const daemonStateGate = new Promise<void>((resolve) => { releaseDaemonState = resolve; });

    readDaemonStateMock.mockImplementation(async () => {
      daemonStateEntered();
      await daemonStateGate;
      return {
        pid: 4242,
        httpPort: 5050,
        startedAt: 1000,
        startedWithCliVersion: '0.3.0',
        controlToken: 'secret-token',
        daemonLogPath: '/tmp/daemon.log',
      };
    });

    const modified = new Date('2026-10-10T00:00:00.000Z');
    listDaemonLogFilesMock.mockResolvedValue([
      { file: 'daemon.log', path: '/tmp/daemon.log', modified },
    ]);

    const fakeDoctorSnapshot = { server: { serverUrl: 'https://example.test' }, accountId: null };
    buildDoctorSnapshotMock.mockResolvedValue(fakeDoctorSnapshot);

    const pending = collectBugReportMachineDiagnosticsSnapshot({ daemonLogLimit: 5 });
    await daemonStateStarted;

    // Independent reads must start concurrently while readDaemonState is still pending.
    expect(listDaemonLogFilesMock).toHaveBeenCalledTimes(1);
    expect(listDaemonLogFilesMock).toHaveBeenCalledWith(5);
    await vi.waitFor(() => expect(buildDoctorSnapshotMock).toHaveBeenCalledTimes(1), { timeout: 200 });

    releaseDaemonState();
    const snapshot = await pending;
    expect(snapshot.daemonState).toEqual({
      pid: 4242,
      httpPort: 5050,
      startedAt: 1000,
      startedWithCliVersion: '0.3.0',
      hasControlToken: true,
      daemonLogPath: '/tmp/daemon.log',
    });
    expect(snapshot.daemonLogs).toEqual([
      { file: 'daemon.log', path: '/tmp/daemon.log', modifiedAt: modified.toISOString() },
    ]);
    expect(snapshot.doctorSnapshot).toEqual(fakeDoctorSnapshot);
  });
});
