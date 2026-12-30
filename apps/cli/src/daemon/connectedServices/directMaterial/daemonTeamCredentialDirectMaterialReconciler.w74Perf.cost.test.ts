import { plainShareAdmission } from '@/providers/broker/teamCredentialShareAdmission.testkit';
import { describe, expect, it, vi } from 'vitest';
import {
    NO_TEAM_CAPABILITIES_V1,
    TeamCredentialResourcePageV1Schema,
    TeamCredentialResourceSummaryV1Schema,
    TeamsPageV1Schema,
} from '@happier-dev/protocol/teams';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const counters = vi.hoisted(() => ({
    inFlightPrep: 0,
    maxInFlightPrep: 0,
    inFlightCensus: 0,
    maxInFlightCensus: 0,
}));

vi.mock('./teamCredentialDirectMaterialHttp', () => ({
    fetchTeamCredentialDirectMaterialPreparation: vi.fn(async (req: { teamId: string; resourceId: string }) => {
        counters.inFlightPrep += 1;
        counters.maxInFlightPrep = Math.max(counters.maxInFlightPrep, counters.inFlightPrep);
        await delay(20);
        counters.inFlightPrep -= 1;
        return {
            homeServerIdentityId: 'home',
            teamId: req.teamId,
            resourceId: req.resourceId,
            resourceRevision: 1,
            source: {
                v: 1,
                kind: 'provider_connection',
                connectionId: `pc_${req.resourceId}`,
                connectionSecurityFingerprint: 'connection-security:v1:test',
                credentialSlotId: 'apiKey',
            },
            sourceMember: { kind: 'provider_credential_slot', connectionId: `pc_${req.resourceId}`, credentialSlotId: 'apiKey' },
            sourceCredentialIncarnation: 'inc-1',
            publishedSourceVersion: 'source-v1',
            recipients: [],
            nextCursor: null,
        };
    }),
    fetchTeamCredentialDirectMaterialCensus: vi.fn(async () => {
        counters.inFlightCensus += 1;
        counters.maxInFlightCensus = Math.max(counters.maxInFlightCensus, counters.inFlightCensus);
        await delay(20);
        counters.inFlightCensus -= 1;
        return { recipients: [], nextCursor: null };
    }),
    upsertTeamCredentialDirectMaterial: vi.fn(async () => ({})),
    withdrawTeamCredentialDirectMaterial: vi.fn(async () => ({})),
}));

import { createDaemonTeamCredentialDirectMaterialReconciler } from './daemonTeamCredentialDirectMaterialReconciler';

describe('daemonTeamCredentialDirectMaterialReconciler concurrency cost contract (W74)', () => {
    it('reconciles multiple team credential resources and fetches their censuses concurrently', async () => {
        const teamsPage = TeamsPageV1Schema.parse({
            items: [{
                id: 'team-1',
                name: 'Team',
                description: null,
                logo: null,
                archivedAt: null,
                recovery: null,
                policy: {
                    v: 1,
                    sessionCreationPolicy: 'private_default',
                    externalSharingPolicy: 'allowed',
                    defaultSessionHistoryAccess: 'from_membership',
                    admissionMode: 'invite_only',
                    authenticationPolicy: null,
                    authenticationPolicyStatus: 'available',
                },
                viewerRole: 'member',
                capabilities: { ...NO_TEAM_CAPABILITIES_V1, viewTeam: true },
                admission: { historyChoice: { admin: 'choice', member: 'choice', guest: 'hidden' } },
                counts: null,
            }],
            nextCursor: null,
        });

        const makeResource = (id: string) => TeamCredentialResourceSummaryV1Schema.parse({
            id,
            teamId: 'team-1',
            custodianAccountId: 'custodian',
            sourceOwnerDisplayName: null,
            displayName: { content: { t: 'plain', v: id }, recipientEnvelope: null },
            enabled: true,
            revision: 1,
            deliveryPolicy: { preferredAllowedModes: ['direct'] },
            sessionUsePolicy: 'personal_allowed',
            source: {
                v: 1,
                kind: 'provider_connection',
                connectionId: `pc_${id}`,
                connectionSecurityFingerprint: 'connection-security:v1:test',
                credentialSlotId: 'apiKey',
            },
            sourcePresentation: {
                kind: 'provider',
                provider: { identity: { pluginId: 'provider.test', localId: 'test' }, definitionRevision: 1 },
            },
            directExportSupport: 'supported',
            activeUsageLimitCount: 0,
            requestPolicy: null,
            brokerPlacement: null,
            allMembersAllowedRoutes: ['direct'],
            groupGrants: [],
            memberGrants: [],
            readiness: { kind: 'available' },
            recoveryAction: null,
            brokerPresentation: { selectedTarget: null, eligibleTargets: [], selectedPool: null, eligiblePools: [] },
            capabilities: {
                manageAudience: false, managePolicy: false, manageLimits: false, updateBrokerPlacement: false,
                narrowDisclosure: false, widenDisclosure: false, refreshDirectMaterial: false, disable: false,
                enable: false, delete: false,
            },
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
        });

        const resourcesPage = TeamCredentialResourcePageV1Schema.parse({
            resources: ['res-1', 'res-2', 'res-3', 'res-4', 'res-5'].map(makeResource),
            nextCursor: null,
            viewer: { manageCredentials: false, offerOwnCredential: true },
        });

        const reconciler = createDaemonTeamCredentialDirectMaterialReconciler({
            shareAdmission: plainShareAdmission(), token: 'tok',
            accountId: 'custodian',
            homeDomainAction: async (req) => (req.actionId === 'teams.list' ? teamsPage : resourcesPage),
            establishedRuntimeOwner: { readMaterialSnapshot: async () => { throw new Error('unused'); } },
            listAccounts: async () => ({ accounts: [] }),
            readGroup: async () => null,
            resolveProviderSource: async (source) => ({
                currentness: {
                    sourceMember: { kind: 'provider_credential_slot', connectionId: source.connectionId, credentialSlotId: source.credentialSlotId },
                    sourceVersion: 'source-v1',
                    readCurrentness: async () => 'current',
                    isCurrent: async () => true,
                },
                material: {
                    kind: 'provider_api_key',
                    value: 'source-secret',
                    runtimeBinding: {
                        provider: { identity: { pluginId: 'provider.test', localId: 'test' }, definitionRevision: 1 },
                        endpoints: [{ endpointTemplateId: 'responses', normalizedUrl: 'https://api.example.test/v1', protocol: 'openai-responses', publicHeaders: {}, credentialTransport: { id: 'api-key', protocols: ['openai-responses'], uses: ['runtime'], destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } } }],
                    },
                },
            } as unknown as NonNullable<Awaited<ReturnType<Parameters<typeof createDaemonTeamCredentialDirectMaterialReconciler>[0]['resolveProviderSource']>>>),
        });

        const outcome = await reconciler.reconcile('request');
        expect(outcome).toEqual({ prepared: 0, remaining: 0, failures: [] });
        expect(counters.maxInFlightPrep).toBeGreaterThanOrEqual(4);
        expect(counters.maxInFlightCensus).toBeGreaterThanOrEqual(4);
    });
});
