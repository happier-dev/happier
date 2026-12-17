import { describe, expect, it } from 'vitest';

import { partitionProviderSessionArgs } from './providerSessionArgPartition';
import { readStartedByArg } from './readStartedByArg';

describe('readStartedByArg', () => {
  it('reads the wrapper option before the option terminator', () => {
    expect(readStartedByArg(['claude', '--started-by', 'daemon'])).toEqual({ present: true, value: 'daemon' });
    expect(readStartedByArg(['claude', '--started-by=terminal'])).toEqual({ present: true, value: 'terminal' });
  });

  it('ignores arguments after the option terminator, which belong to the provider', () => {
    expect(readStartedByArg(['claude', '--', '--started-by=daemon'])).toEqual({ present: false, value: null });
    expect(readStartedByArg(['claude', '--', '--started-by', 'daemon'])).toEqual({ present: false, value: null });
  });

  it('does not read a provider option value as the wrapper option', () => {
    const optionValueCount = (argv: readonly string[], index: number) => (argv[index] === '--append-system-prompt' ? 1 : 0);
    expect(readStartedByArg(['claude', '--append-system-prompt', '--started-by=daemon'], optionValueCount))
      .toEqual({ present: false, value: null });
    expect(readStartedByArg(['claude', '--append-system-prompt', 'x', '--started-by', 'daemon'], optionValueCount))
      .toEqual({ present: true, value: 'daemon' });
  });

  it('uses the last wrapper origin in both dispatch and the provider session', () => {
    const args = ['claude', '--started-by', 'terminal', '--started-by=daemon', '--', '--started-by=terminal'];

    expect(readStartedByArg(args)).toEqual({ present: true, value: 'daemon' });
    expect(partitionProviderSessionArgs({ args, providerSubcommand: 'claude' })).toMatchObject({
      startedBy: 'daemon',
      providerArgs: ['--', '--started-by=terminal'],
    });
  });
});
