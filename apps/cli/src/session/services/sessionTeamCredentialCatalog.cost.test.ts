import { describe, expect, it, vi } from 'vitest';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1, type ProviderBrokerApplicationBindingV1 } from '@happier-dev/protocol';
import { readCapturedField } from '@/testkit/http/capturedRequest';
import {
    TeamCredentialResourceDiscoverInputV1Schema,
    TeamCredentialResourceReadInputV1Schema,
    teamCredentialDisplayNamePrivateLabelBindingV1,
    type TeamCredentialResourceCatalogEntryV1,
} from '@happier-dev/protocol/teams/credentials/resourceV1';
import {
    readCustodianTeamCredentialDirectResources,
    readSessionTeamCredentialResourceCatalog,
} from './sessionTeamCredentialCatalog';

const BASE_APPLICATION: ProviderBrokerApplicationBindingV1 = {
    agentTargetKey: 'agent:happier.agent.codex/codex',
    implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
    endpointTemplateId: 'cliproxyapi-openai-responses',
    protocol: 'openai-responses',
};

describe('sessionTeamCredentialCatalog cost contract', () => {
    it.each([2, 3])('reads one fresh exact Team offer across %i applications in one Home request', async (applicationCount) => {
        const resourceId = 'resource-1';
        const teamId = 'team-1';
        const applications = Array.from({ length: applicationCount }, (_, index) => ({
            ...BASE_APPLICATION, endpointTemplateId: `app-${index}`,
        }));
        const resource: TeamCredentialResourceCatalogEntryV1 = {
            id: resourceId,
            teamId,
            sourceOwnerDisplayName: null,
            displayName: projectPrivateLabelForRecipientV1({
                stored: sealPrivateLabelV1({ mode: 'plain', binding: teamCredentialDisplayNamePrivateLabelBindingV1(resourceId), value: 'Shared credential' }),
                recipientAccountId: 'requester',
            }),
            resourceRevision: 4,
            readiness: { kind: 'available' },
            recoveryAction: null,
            mayBroker: false,
            mayReceiveDirect: true,
            directMaterialState: 'current',
            sessionUsePolicy: 'personal_allowed',
            sourcePresentation: { kind: 'provider', provider: { identity: BASE_APPLICATION.implementationIdentity, definitionRevision: 1 } },
            connectedServiceSelections: [],
            providerModels: [],
        };
        let visible = true;
        const homeDomainAction = vi.fn(async (request: { input: unknown }) => {
            const page = { resources: visible ? [resource] : [], nextCursor: null };
            const batch = TeamCredentialResourceDiscoverInputV1Schema.safeParse(request.input);
            if (batch.success) {
                expect(batch.data).toMatchObject({ teamIds: [teamId], resourceIds: [resourceId], applications });
                return { ...page, failures: [], applicationPages: applications.map(() => page) };
            }
            expect(TeamCredentialResourceReadInputV1Schema.parse(request.input)).toMatchObject({ teamId, resourceId });
            return page;
        });
        const read = () => readSessionTeamCredentialResourceCatalog({ homeDomainAction, teamIds: [teamId], resourceId, applications });

        await expect(read()).resolves.toMatchObject([{ id: resourceId, resourceRevision: 4 }]);
        const allowedRequests = homeDomainAction.mock.calls.length;
        visible = false;
        await expect(read()).rejects.toMatchObject({ reason: 'access_removed' });
        expect([allowedRequests, homeDomainAction.mock.calls.length - allowedRequests]).toEqual([1, 1]);
    });

    it('dispatches multi-application catalog discovery concurrently while preserving declaration order', async () => {
        const applications: ProviderBrokerApplicationBindingV1[] = [
            { ...BASE_APPLICATION, endpointTemplateId: 'app-a' },
            { ...BASE_APPLICATION, endpointTemplateId: 'app-b' },
            { ...BASE_APPLICATION, endpointTemplateId: 'app-c' },
        ];

        let inFlight = 0;
        let maxConcurrency = 0;
        const releases: Array<() => void> = [];
        const startedOrder: string[] = [];

        const homeDomainAction = vi.fn(async (req: { input: unknown }) => {
            startedOrder.push(String(readCapturedField(readCapturedField(req.input, 'application'), 'endpointTemplateId') ?? 'generic'));
            inFlight += 1;
            maxConcurrency = Math.max(maxConcurrency, inFlight);
            await new Promise<void>((resolve) => {
                releases.push(() => {
                    inFlight -= 1;
                    resolve();
                });
                if (releases.length === applications.length) {
                    for (const release of releases) release();
                }
            });
            return {
                resources: [],
                nextCursor: null,
            };
        });

        const catalogPromise = readSessionTeamCredentialResourceCatalog({
            homeDomainAction,
            teamIds: ['team-1'],
            applications,
        });

        const settled = await Promise.race([
            catalogPromise.then((resources) => ({ timedOut: false as const, resources })),
            new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 250)),
        ]);

        for (const release of releases) release();

        expect(settled.timedOut).toBe(false);
        if (settled.timedOut) return;

        // All 3 application reads must launch concurrently (was serial maxConcurrency === 1 for non-exactOffer reads)
        expect(maxConcurrency).toBe(applications.length);
        expect(homeDomainAction).toHaveBeenCalledTimes(applications.length);
        expect(startedOrder).toEqual(['app-a', 'app-b', 'app-c']);
        expect(settled.resources).toEqual([]);
    });

    it('reads paginated custodian direct resources using the hoisted stored-read schema', async () => {
        const homeDomainAction = vi.fn()
            .mockResolvedValueOnce({
                resources: [],
                viewer: { manageCredentials: false, offerOwnCredential: true },
                directSources: [{
                    id: 'res-1',
                    teamId: 'team-1',
                    source: {
                        v: 1,
                        kind: 'provider_connection',
                        connectionId: 'conn-1',
                        connectionSecurityFingerprint: 'connection-security:v1:conn-1',
                        credentialSlotId: 'apiKey',
                    },
                }],
                nextCursor: 'cursor-2',
            })
            .mockResolvedValueOnce({
                resources: [],
                viewer: { manageCredentials: false, offerOwnCredential: true },
                directSources: [{
                    id: 'res-2',
                    teamId: 'team-1',
                    source: {
                        v: 1,
                        kind: 'provider_connection',
                        connectionId: 'conn-2',
                        connectionSecurityFingerprint: 'connection-security:v1:conn-2',
                        credentialSlotId: 'apiKey',
                    },
                }],
                nextCursor: null,
            });

        const direct = await readCustodianTeamCredentialDirectResources({ homeDomainAction });
        expect(direct.map((entry) => entry.id)).toEqual(['res-1', 'res-2']);
        expect(homeDomainAction).toHaveBeenCalledTimes(2);
    });
});
