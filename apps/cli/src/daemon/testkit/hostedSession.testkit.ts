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
