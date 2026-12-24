import { describe, expect, it, vi } from 'vitest';
import { DaemonProviderTeamCredentialBrokerEligibilityRequestV1Schema } from '@happier-dev/protocol/rpc/providers';
import { createTeamCredentialPoolSourceEligibilityReader } from './poolSourceEligibility';

describe('createTeamCredentialPoolSourceEligibilityReader', () => {
    it('asks each Pool Machine about the exact purpose of a plugin Action', async () => {
        const purpose = { consumer: { pluginId: 'happier.deployment.vercel', localId: 'hosting' }, purpose: 'deploy' };
        // The daemon's request schema decides what a Machine can answer.
        const forwardRpcForUser = vi.fn(async ({ params }: Readonly<{ userId: string; method: string; params: unknown }>) => ({ ok: true as const,
            result: DaemonProviderTeamCredentialBrokerEligibilityRequestV1Schema.safeParse(params).success
                ? { status: 'eligible' } : { status: 'invalid_request' } }));

        const eligibility = await createTeamCredentialPoolSourceEligibilityReader(forwardRpcForUser)({
            custodianAccountId: 'custodian', machineIds: ['machine-a', 'machine-b'], teamId: 'team', resourceId: 'resource', resourceRevision: 1,
            source: { v: 1, kind: 'connected_account', credentialIncarnation: 'credential-1', target: { kind: 'account',
                account: { service: { pluginId: 'happier.deployment.vercel', localId: 'vercel' }, accountId: 'account-1' } } },
            scope: 'action_purpose', purpose, signal: new AbortController().signal,
        });

        expect([...eligibility.eligibleMachineIds]).toEqual(['machine-a', 'machine-b']);
        expect(forwardRpcForUser.mock.calls.map(([call]) => call.params)).toEqual([
            expect.objectContaining({ machineId: 'machine-a', purpose }), expect.objectContaining({ machineId: 'machine-b', purpose }),
        ]);
    });
});
