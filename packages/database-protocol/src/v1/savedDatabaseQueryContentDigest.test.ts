import { expect, it } from 'vitest';
import { computeSavedDatabaseQueryContentDigestV1 } from './index.js';

it('preserves the published SHA-256 digest for saved query content', () => {
    expect(computeSavedDatabaseQueryContentDigestV1({
        sql: 'select $1 /* résumé */',
        parameters: [{ defaultValue: { value: 'Montréal', type: 'text' }, name: 'city' }],
        connectionRef: { connectionId: 'sales', ownerAccountId: 'owner' },
    })).toBe('f8e95d443bf3f84aed5f6e34c51d2e96a398ac1ebb4e0ee7aef877eb4fdf90b6');
});
