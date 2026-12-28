import { describe, expect, it } from 'vitest';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { ProviderConnectionSecurityFingerprintV1Schema } from '@happier-dev/protocol/providers/fingerprints';

import { teamCredentialSourceCandidateFixture } from '@/dev/testkit';
import type { TeamCredentialSourceCandidatePresentationV1 } from '@/hooks/teams/composeTeamCredentialProviderSourceOffer';

import type { TeamCredentialSourceHint } from '../teamsRoutes';
import { findTeamCredentialResourceOfferingHint, findTeamCredentialSourceCandidateForHint } from './teamCredentialSourceHint';

const SERVER_ID = 'server-a';

function providerRow(input: Readonly<{ machineId: string; fingerprint: string; offeredByResourceId?: string }>): TeamCredentialSourceCandidatePresentationV1 {
    const candidate = teamCredentialSourceCandidateFixture({
        source: { v: 1, kind: 'provider_connection', connectionId: 'pc_work', credentialSlotId: 'apiKey', connectionSecurityFingerprint: input.fingerprint },
        candidateId: `candidate:${input.machineId}:${input.fingerprint}`,
        label: 'Work Provider',
        memberCount: null,
        offeredByResourceId: input.offeredByResourceId ?? null,
    } as Parameters<typeof teamCredentialSourceCandidateFixture>[0]);
    return {
        selectionId: candidate.candidateId,
        candidate,
        providerSourceOffer: {
            connectionId: ProviderConnectionIdSchema.parse('pc_work'),
            connectionSecurityFingerprint: ProviderConnectionSecurityFingerprintV1Schema.parse(input.fingerprint),
            credentialSlotId: 'apiKey',
            label: 'Work Provider',
            machineId: input.machineId,
            serverId: SERVER_ID,
            machineDisplayName: null,
        },
    };
}

function hint(machineId: string, fingerprint: string): TeamCredentialSourceHint {
    return { kind: 'provider_connection', serverId: SERVER_ID, machineId, connectionId: 'pc_work', credentialSlotId: 'apiKey', connectionSecurityFingerprint: fingerprint };
}

describe('Team credential source hint', () => {
    const current = 'connection-security:v1:current';

    it('finds the exact pinned Provider connection the person chose', () => {
        const row = providerRow({ machineId: 'machine-a', fingerprint: current });
        expect(findTeamCredentialSourceCandidateForHint([row], hint('machine-a', current))).toBe(row);
    });

    it('never answers with the same connection from another Machine or after its fingerprint rotated', () => {
        const rows = [providerRow({ machineId: 'machine-a', fingerprint: current })];
        expect(findTeamCredentialSourceCandidateForHint(rows, hint('machine-stale', current))).toBeNull();
        expect(findTeamCredentialSourceCandidateForHint(rows, hint('machine-a', 'connection-security:v1:retired'))).toBeNull();
    });

    it('reports the offer that already shares it instead of a candidate to offer again', () => {
        const rows = [providerRow({ machineId: 'machine-a', fingerprint: current, offeredByResourceId: 'resource-existing' })];
        expect(findTeamCredentialSourceCandidateForHint(rows, hint('machine-a', current))).toBeNull();
        expect(findTeamCredentialResourceOfferingHint(rows, hint('machine-a', current))).toBe('resource-existing');
    });

    it('finds an offer already held as Gateway for an ordinary Account hint', () => {
        const account = {
            service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' },
            accountId: 'vercel-team-one',
        };
        const candidate = teamCredentialSourceCandidateFixture({
            source: {
                v: 1, kind: 'connected_account', credentialIncarnation: 'vercel-account-incarnation',
                target: { kind: 'account', account },
                providerPurpose: {
                    consumer: { pluginId: 'happier.provider.vercel-ai-gateway', localId: 'vercel-ai-gateway' },
                    purpose: 'model-inference',
                },
            },
            offeredByResourceId: 'resource-gateway',
        });
        const rows = [{ selectionId: 'gateway', candidate, providerSourceOffer: null }];
        expect(findTeamCredentialResourceOfferingHint(rows, { kind: 'connected_account', serverId: SERVER_ID, account }))
            .toBe('resource-gateway');
    });

    it('matches a Pool by its service and group', () => {
        const row: TeamCredentialSourceCandidatePresentationV1 = {
            selectionId: 'pool', candidate: teamCredentialSourceCandidateFixture(), providerSourceOffer: null,
        };
        const source = row.candidate.source;
        if (source.kind !== 'connected_pool') throw new Error('expected a pool fixture');
        const poolHint: TeamCredentialSourceHint = { kind: 'connected_pool', serverId: SERVER_ID, service: source.target.service, groupId: source.target.groupId };
        expect(findTeamCredentialSourceCandidateForHint([row], poolHint)).toBe(row);
        expect(findTeamCredentialSourceCandidateForHint([row], { ...poolHint, groupId: 'another' })).toBeNull();
    });
});
