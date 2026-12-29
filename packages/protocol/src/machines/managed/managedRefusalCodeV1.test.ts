import { describe, expect, it } from 'vitest';

import { ManagedRefusalCodeV1Schema } from './managedRefusalCodeV1.js';

describe('managed computer refusals', () => {
    it('preserves a private Broker refusal when the operation is unavailable', () => {
        expect(ManagedRefusalCodeV1Schema.parse('broker_operation_unavailable')).toBe('broker_operation_unavailable');
    });
});
