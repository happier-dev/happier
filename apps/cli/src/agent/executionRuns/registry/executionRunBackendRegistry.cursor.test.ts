import { describe, expect, it } from 'vitest';

import {
  getExecutionRunBackendDescriptor,
  getExecutionRunBackendFactory,
} from './executionRunBackendRegistry';

describe('cursor execution-run backend registration', () => {
  it('registers cursor descriptor and backend factory', () => {
    const descriptor = getExecutionRunBackendDescriptor('cursor');
    const factory = getExecutionRunBackendFactory('cursor');

    expect(descriptor).not.toBeNull();
    expect(factory).toBeTypeOf('function');
    expect(descriptor?.factory).toBe(factory);
  });
});
