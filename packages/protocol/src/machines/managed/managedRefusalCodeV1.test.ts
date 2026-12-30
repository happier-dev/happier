import { describe, expect, it } from 'vitest';

import { ManagedRefusalCodeV1Schema } from './managedRefusalCodeV1.js';

describe('managed computer refusals', () => {
    it.each(['broker_operation_unavailable', 'broker_ssh_custody_unverified'])('preserves private Broker refusal %s', code => {
        expect(ManagedRefusalCodeV1Schema.parse(code)).toBe(code);
    });
});
