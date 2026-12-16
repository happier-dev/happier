import { describe, expect, it } from 'vitest';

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
});
