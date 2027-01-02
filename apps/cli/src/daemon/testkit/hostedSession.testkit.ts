import { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { onTestFinished, vi } from 'vitest';

import * as hostRpc from '@/session/transport/rpc/localSessionRpcChannel';
import type { TrackedSession } from '../types';

type Hosted = NonNullable<TrackedSession['hostedSession']>;

/** Stand in for the local host transport in tests that do not start a host process. */
export function hostedSessionFixture({
  end = async () => ({ status: 'termination_requested' } as const),
  observed = Promise.resolve(),
  hasReportedCommandEnd = () => false,
}: Partial<Pick<Hosted, 'end' | 'observed' | 'hasReportedCommandEnd'>> = {}): Hosted {
  return {
    end, observed, hasReportedCommandEnd,
    observesCommandEnd: () => !hasReportedCommandEnd(),
    waitForCommandEnd: async () => { await observed; return hasReportedCommandEnd(); },
    reportHostMissing: () => {},
    readReportedExit: () => undefined,
  };
}

/** Keep the daemon's real launch admission. Simulate only its host process and IPC. */
export function observeSessionHostAdd(observeAdd: (request: hostRpc.SessionHostAddRequest) => void) {
  vi.spyOn(hostRpc, 'addLocalSessionHostSession').mockImplementation(({ request }) => {
    observeAdd(request);
    return {
      admitted: Promise.resolve(false),
      ended: Promise.resolve({ exitCode: null, closing: false, notHosted: true }),
    };
  });

  // This child never starts an OS process. READY lets the daemon reach the
  // per-Session fence even when a shared host needed to be started first.
  return () => {
    const child = new ChildProcess();
    const pid = 2_147_482_922;
    Object.defineProperty(child, 'pid', { value: pid });
    const stdout = new PassThrough();
    child.stdout = stdout;
    child.stderr = new PassThrough();
    const exit = () => {
      if (child.exitCode !== null) return;
      Object.defineProperty(child, 'exitCode', { value: 0 });
      child.emit('exit', 0, null);
      child.emit('close', 0, null);
      stdout.destroy();
      child.stderr?.destroy();
    };
    child.kill = () => { exit(); return true; };
    onTestFinished(exit);
    stdout.write(`${hostRpc.SESSION_HOST_READY_LINE} ${pid}\n`);
    return child;
  };
}
