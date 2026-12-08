import { describe, expect, it } from 'vitest';

import { readHostedDatabaseNetworkPolicy } from './hostedDatabaseNetworkPolicy';

describe('hosted database Home network policy', () => {
    it('defaults to public PostgreSQL and MySQL ports', () => {
        expect(readHostedDatabaseNetworkPolicy({}, 'postgresql')).toMatchObject({
            address: { kind: 'publicOnly' }, allowedPorts: [5432],
        });
        expect(readHostedDatabaseNetworkPolicy({}, 'mysql')).toMatchObject({
            address: { kind: 'publicOnly' }, allowedPorts: [3306],
        });
    });

    it('admits only a valid operator hostname and CIDR selection while keeping the engine port pinned', () => {
        const env = { HAPPIER_HOSTED_DATABASE_PRIVATE_ALLOWLIST: JSON.stringify({
            hostnames: ['database.internal'], cidrs: ['10.0.0.0/8'],
        }) };
        expect(readHostedDatabaseNetworkPolicy(env, 'postgresql')).toMatchObject({
            address: { kind: 'privateAllowlist', hostnames: ['database.internal'], cidrs: ['10.0.0.0/8'] },
            allowedPorts: [5432],
        });
    });

    it('fails closed on malformed allowlist content', () => {
        for (const raw of [
            '{',
            JSON.stringify({ hostnames: ['database.internal'], cidrs: ['not-a-cidr'] }),
            JSON.stringify({ hostnames: ['database.internal'], cidrs: [] }),
            JSON.stringify({ hostnames: ['database.internal:5432'], cidrs: ['10.0.0.0/8'] }),
        ]) {
            expect(readHostedDatabaseNetworkPolicy({ HAPPIER_HOSTED_DATABASE_PRIVATE_ALLOWLIST: raw }, 'postgresql')
                .address.kind).toBe('publicOnly');
        }
    });
});
