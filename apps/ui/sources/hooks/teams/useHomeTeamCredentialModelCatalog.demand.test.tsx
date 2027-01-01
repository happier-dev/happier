import * as React from 'react';
import { act } from 'react-test-renderer';
import { router } from 'expo-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEAM_CREDENTIAL_MATERIAL_ACCOUNT_CHANGE_ENTITY_ID_V1, TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams';

import { createDeferred, renderHook, renderScreen, standardCleanup, teamSummaryFixture } from '@/dev/testkit';
import { teamCredentialDisplayNameFixture, teamPolicyFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { buildTeamCredentialModelPickerSections } from '@/components/sessions/modelPicker/buildTeamCredentialModelPickerSections';
import { resourceShortUnavailableLabel } from '@/components/settings/teams/credentials/readinessPresentation';

// Settle the native confirmation boundary while keeping Action admission real.
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { Modal } = await import('@/modal');
const { t } = await import('@/text');
const { SessionModelPicker } = await import('@/components/sessions/modelPicker/SessionModelPicker');
const { SelectionList } = await import('@/components/ui/selectionList/SelectionList');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
const { useHomeTeamCredentialModelCatalog } = await import('./useHomeTeamCredentialModelCatalog');
const { observeTeamCredentialResourceCatalog, refreshTeamCredentialResourceCatalog, resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { getTeamCredentialResourceCatalogSnapshot, resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');

const LIST = '/v1/teams/credential-resources/entitled/list';
const DISCOVER = '/v1/teams/credential-resources/entitled/discover';
const catalogRequests = () => [...home.requestsFor(LIST), ...home.requestsFor(DISCOVER)];

function answerDiscovery(serverId: string, resources: readonly unknown[]): void {
    home.answer(serverId, DISCOVER, { select: input => {
        const applications = typeof input === 'object' && input !== null && 'applications' in input
            && Array.isArray(input.applications) ? input.applications : [];
        const page = { resources, nextCursor: null };
        return { body: { ...page, failures: [],
            ...(applications.length > 0 ? { applicationPages: applications.map(() => page) } : {}),
        } };
    } });
}

beforeEach(async () => {
    vi.mocked(Modal.confirm).mockReset();
    resetTeamsDirectoryEngineForTests();
    resetTeamsSnapshotsForTests();
    resetTeamActionClientForTests();
    await home.reset();
});

afterEach(async () => {
    standardCleanup();
    resetTeamsDirectoryEngineForTests();
    resetTeamsSnapshotsForTests();
    resetTeamActionClientForTests();
    await home.reset();
});

describe('Account-scoped Team credential catalog demand', () => {
    it('keeps Session catalogues own-share-free while deployment discovery opts in', async () => {
        const serverId = await home.addHome({ name: 'Deployment picker Home', serverUrl: 'https://deployment-picker.example.test',
            accountId: 'recipient', teamsEnabled: true, credentialResourcesEnabled: true });
        home.answer(serverId, '/v1/teams/list', { body: { items: [teamSummaryFixture({ id: 'team-1' })], nextCursor: null } });
        const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
            id: 'owners-brokered-share', teamId: 'team-1', displayName: teamCredentialDisplayNameFixture('Owner share'),
            sourceOwnerDisplayName: 'Recipient', resourceRevision: 1, readiness: { kind: 'available' }, recoveryAction: null,
            mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
            connectedServiceSelections: [{ source: 'team_resource', resourceId: 'owners-brokered-share', deliveryMode: 'brokered' }],
            sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } }, providerModels: [],
        });
        answerDiscovery(serverId, []);
        home.answer(serverId, DISCOVER, { select: input => ({
            body: { resources: typeof input === 'object' && input !== null && 'includeOwnBrokeredTeamShares' in input
                && input.includeOwnBrokeredTeamShares === true ? [resource] : [],
                nextCursor: null, failures: [] },
        }) });
        const catalog = await renderHook(() => ({
            session: useHomeTeamCredentialModelCatalog({ serverId, enabled: true }),
            deployment: useHomeTeamCredentialModelCatalog({ serverId, enabled: true, includeOwnBrokeredTeamShares: true }),
        }));
        try {
            await waitForHomeGovernance(() => {
                expect(catalog.getCurrent().session.current).toBe(true);
                expect(catalog.getCurrent().deployment.current).toBe(true);
            });
            expect(catalog.getCurrent().session.resources).toEqual([]);
            expect(catalog.getCurrent().deployment.resources).toEqual([resource]);
            const ownShares = catalogRequests().map(({ input }) => typeof input === 'object' && input !== null
                && 'includeOwnBrokeredTeamShares' in input && input.includeOwnBrokeredTeamShares === true);
            expect(ownShares).toContain(true);
            expect(ownShares).toContain(false);
        } finally {
            await catalog.unmount();
        }
    });

    it('discovers and revokes a share for a recipient with no Teams', async () => {
        const serverId = await home.addHome({ name: 'Recipient Home', serverUrl: 'https://account-share.example.test',
            accountId: 'recipient', teamsEnabled: true, credentialResourcesEnabled: true });
        home.answer(serverId, '/v1/teams/list', { body: { items: [], nextCursor: null } });
        const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
            id: 'friends-share', teamId: null, displayName: teamCredentialDisplayNameFixture('Shared source'),
            sourceOwnerDisplayName: 'Ada', resourceRevision: 1, readiness: { kind: 'available' }, recoveryAction: null,
            mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
            connectedServiceSelections: [], sourcePresentation: { kind: 'connected_service',
                service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } }, providerModels: [],
        });
        let granted = true;
        home.answer(serverId, DISCOVER, { select: input => ({
            body: { resources: granted && typeof input === 'object' && input !== null
                && 'includeAccountShares' in input && input.includeAccountShares === true ? [resource] : [],
            nextCursor: null, failures: [] },
        }) });
        const catalog = await renderHook(() => useHomeTeamCredentialModelCatalog({ serverId, enabled: true }));
        try {
            await waitForHomeGovernance(() => {
                expect(catalog.getCurrent().current).toBe(true);
                expect(catalog.getCurrent().resources).toEqual([resource]);
                expect(catalog.getCurrent().teamNameById).toEqual({});
            });
            granted = false;
            await act(async () => { publishHomeAccountChange(serverId, [TEAM_CREDENTIAL_MATERIAL_ACCOUNT_CHANGE_ENTITY_ID_V1]); });
            await waitForHomeGovernance(() => {
                expect(catalog.getCurrent().current).toBe(true);
                expect(catalog.getCurrent().resources).toEqual([]);
            });
        } finally {
            await catalog.unmount();
        }
    });

    it('continues Team paging when an older Home refuses Account discovery', async () => {
        const serverId = await home.addHome({ name: 'Older Home', serverUrl: 'https://older-team-share.example.test',
            accountId: 'recipient', teamsEnabled: true, credentialResourcesEnabled: true });
        home.answer(serverId, '/v1/teams/list', { body: { items: [teamSummaryFixture({ id: 'legacy-team' })], nextCursor: null } });
        const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
            id: 'legacy-share', teamId: 'legacy-team', displayName: teamCredentialDisplayNameFixture('Shared source'),
            resourceRevision: 1, readiness: { kind: 'available' }, recoveryAction: null,
            mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
            connectedServiceSelections: [], sourcePresentation: { kind: 'connected_service',
                service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } }, providerModels: [],
        });
        home.answer(serverId, DISCOVER, { select: input => {
            if (typeof input !== 'object' || input === null || 'includeAccountShares' in input) {
                return { status: 400, body: { error: 'invalid_resource_input' } };
            }
            return 'cursor' in input && input.cursor === 'legacy-next'
                ? { body: { resources: [resource], nextCursor: null, failures: [] } }
                : { body: { resources: [], nextCursor: 'legacy-next', failures: [] } };
        } });
        const catalog = await renderHook(() => useHomeTeamCredentialModelCatalog({ serverId, enabled: true }));
        try {
            await waitForHomeGovernance(() => {
                expect(catalog.getCurrent().current).toBe(true);
                expect(catalog.getCurrent().resources).toEqual([resource]);
            });
        } finally {
            await catalog.unmount();
        }
    });

    it('completes membership paging for the mounted picker and retains known rows on a failed page', async () => {
        const serverId = await home.addHome({ name: 'Team catalog', serverUrl: 'https://team-paging.example.test',
            accountId: 'recipient', teamsEnabled: true, credentialResourcesEnabled: true });
        const memberships = '/v1/teams/list';
        const firstPage = Array.from({ length: 50 }, (_, index) => teamSummaryFixture({ id: `team-${index}` }));
        const pageTwo = createDeferred<void>();
        let fail = true;
        home.answer(serverId, memberships, { select: input => {
            if (typeof input !== 'object' || input === null || !('cursor' in input) || input.cursor === null) {
                return { body: { items: firstPage, nextCursor: 'page-two' } };
            }
            return fail
                ? { status: 503, body: { error: 'temporarily_unavailable' } }
                : { body: { items: [teamSummaryFixture({ id: 'later-team' })], nextCursor: null } };
        }, respondAfter: pageTwo.promise });
        const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
            id: 'later-source', teamId: 'later-team', displayName: teamCredentialDisplayNameFixture('Shared source'),
            resourceRevision: 1, readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
            directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
            connectedServiceSelections: [], sourcePresentation: { kind: 'connected_service',
                service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } }, providerModels: [],
        });
        home.answer(serverId, DISCOVER, { select: input => ({
            body: { resources: typeof input === 'object' && input !== null && 'teamIds' in input && Array.isArray(input.teamIds) && input.teamIds.includes('later-team') ? [resource] : [],
                nextCursor: null, failures: [] },
        }) });
        const rendered = await renderHook(() => useHomeTeamCredentialModelCatalog({ serverId, enabled: true }));
        try {
            expect(rendered.getCurrent().current).toBe(false);
            await act(async () => { pageTwo.resolve(); });
            await waitForHomeGovernance(() => expect(home.requestsFor(memberships)).toHaveLength(2));
            await waitForHomeGovernance(() => {
                expect(rendered.getCurrent().condition?.retryable).toBe(true);
                expect(Object.keys(rendered.getCurrent().teamNameById)).toHaveLength(50);
            });
            expect(rendered.getCurrent().current).toBe(false);
            expect(home.requestsFor(memberships)).toHaveLength(2);
            fail = false;
            await act(async () => { await rendered.getCurrent().reload(); });
            await waitForHomeGovernance(() => {
                expect(rendered.getCurrent().current).toBe(true);
                expect(rendered.getCurrent().resources).toEqual([resource]);
            });
        } finally {
            await act(async () => { pageTwo.resolve(); });
            await rendered.unmount();
        }
    });

    it('exposes a failed catalog through the shared picker probe and recovers through its refresh', async () => {
        const serverId = await home.addHome({ name: 'Failed Team catalog', serverUrl: 'https://failed-team-catalog.example.test',
            accountId: 'recipient', teamsEnabled: true, credentialResourcesEnabled: true });
        home.answer(serverId, '/v1/teams/list', { body: { items: [teamSummaryFixture({ id: 'team-1' })], nextCursor: null } });
        home.answer(serverId, DISCOVER, { status: 503, body: { error: 'temporarily_unavailable' } });
        const catalog = await renderHook(() => useHomeTeamCredentialModelCatalog({ serverId, enabled: true }));
        await waitForHomeGovernance(() => expect(catalog.getCurrent().condition?.retryable).toBe(true));
        expect(catalog.getCurrent().probe).toMatchObject({ phase: 'idle', failed: true, refreshErrorMessage: expect.any(String) });
        const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({ id: 'recovered-source', teamId: 'team-1',
            displayName: teamCredentialDisplayNameFixture('Shared source'), resourceRevision: 1, readiness: { kind: 'available' }, recoveryAction: null,
            mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
            connectedServiceSelections: [], sourcePresentation: { kind: 'connected_service',
                service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } }, providerModels: [] });
        home.answer(serverId, DISCOVER, { body: { resources: [resource], nextCursor: null, failures: [] } });
        await act(async () => { await catalog.getCurrent().probe?.onRefresh?.(); });
        await waitForHomeGovernance(() => {
            expect(catalog.getCurrent().current).toBe(true);
            expect(catalog.getCurrent().resources).toEqual([resource]);
            expect(catalog.getCurrent().probe?.failed).not.toBe(true);
        });
    });

    it('asks for a Team\'s own sign-in beside usable models, and lists its model once the sign-in is replaced', async () => {
        const serverId = await home.addHome({ name: 'Company Home', serverUrl: 'https://company-sign-in.example.test',
            accountId: 'recipient', teamsEnabled: true, credentialResourcesEnabled: true });
        const restricted = teamPolicyFixture({ authenticationPolicy: { v: 1, mode: 'restricted',
            accepted: [{ kind: 'team_connection', connectionId: 'company-sso' }] } });
        home.answer(serverId, '/v1/teams/list', { body: { items: [
            teamSummaryFixture({ id: 'company', name: 'Company Fixture', policy: restricted }),
            teamSummaryFixture({ id: 'agency', name: 'Agency', policy: restricted }),
            teamSummaryFixture({ id: 'open', name: 'Open Team' }),
        ], nextCursor: null } });
        const share = (teamId: string) => TeamCredentialResourceCatalogEntryV1Schema.parse({ id: `${teamId}-source`, teamId,
            displayName: teamCredentialDisplayNameFixture('Shared source'), resourceRevision: 1, readiness: { kind: 'available' }, recoveryAction: null,
            mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
            connectedServiceSelections: [], sourcePresentation: { kind: 'connected_service',
                service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } }, providerModels: [] });
        // What the Home answers an active member whose current sign-in these Teams do not accept.
        home.answer(serverId, DISCOVER, { body: { resources: [share('open')], nextCursor: null, failures: [
            { teamId: 'company', error: 'team_authentication_required' },
            { teamId: 'agency', error: 'team_authentication_required' },
        ] } });
        const onSelect = vi.fn();
        const origin = { pathname: '/new', search: '?draftId=draft-1' };
        let catalog!: ReturnType<typeof useHomeTeamCredentialModelCatalog>;
        function Picker() {
            catalog = useHomeTeamCredentialModelCatalog({ serverId, enabled: true, teamSignInOrigin: origin });
            return <SessionModelPicker agentTargetKey="agent:happier.agent.codex/codex" providerGroups={[]} providerProjectionAuthoritative
                nativeModels={[{ value: 'default', label: 'Automatic' }, { value: 'gpt-5.4', label: 'GPT-5.4' }]}
                selected={null} probe={catalog.probe} onSelect={onSelect} />;
        }
        const screen = await renderScreen(<Picker />);
        const methods = t('teams.errors.signInMethodTeamConnection');
        try {
            await waitForHomeGovernance(() => expect(screen.getTextContent())
                .toContain(t('teams.errors.signInRequired', { methods, team: 'Company Fixture' })));
            expect(t('teams.errors.signInRequired', { methods, team: 'Company Fixture' })).toContain('Company Fixture');
            expect(screen.getTextContent()).toContain(t('teams.errors.signInRequired', { methods, team: 'Agency' }));
            expect(screen.getTextContent()).not.toContain(t('errors.permissionDenied'));
            expect(screen.findByTestId('model-picker-overlay-probe-failure')).toBeNull();
            expect(catalog.resourceStatusByKey.get('open:open-source')).toEqual({ kind: 'current' });
            const own = screen.findByType(SelectionList).props.rootStep.sections
                .flatMap((section: { options: readonly { label: string; disabled?: boolean }[] }) => section.options)
                .find((option: { label: string }) => option.label === 'GPT-5.4');
            expect(own).toBeDefined();
            expect(own.disabled).not.toBe(true);

            const company = screen.findAllByType(SurfaceStateCard)
                .find(card => card.props.testID === 'model-picker-overlay-team-sign-in:company')!;
            expect(company.props.action.label).toBe(t('teams.errors.signInRequiredAction'));
            await act(async () => { company.props.action.onPress(); });
            const href = new URL(String(vi.mocked(router.push).mock.lastCall?.[0]), 'https://app.test');
            expect(href.pathname).toBe('/teams/company/sign-in');
            expect(href.searchParams.get('serverId')).toBe(resolveServerProfileScopeIdForIdentifier(serverId));
            expect(href.searchParams.get('returnTo')).toBe('/new?draftId=draft-1');

            // The same Account returns with the company's proof in a replaced credential; nobody presses Retry.
            home.answer(serverId, DISCOVER, { body: { resources: [share('open'), share('company')], nextCursor: null, failures: [
                { teamId: 'agency', error: 'team_authentication_required' },
            ] } });
            await act(async () => { await home.switchAccount(serverId, 'recipient', { currentAccount: true }); });
            await waitForHomeGovernance(() => expect(catalog.resourceStatusByKey.get('company:company-source')).toEqual({ kind: 'current' }));
            expect(screen.getTextContent()).not.toContain('Company Fixture');
            expect(screen.getTextContent()).toContain(t('teams.errors.signInRequired', { methods, team: 'Agency' }));
        } finally {
            await screen.unmount();
        }
    });

    it('uses the application refusal when unqualified discovery has no projection for a provider connection', async () => {
        const agentTargetKey = 'agent:happier.agent.pi/pi';
        const serverId = await home.addHome({ name: 'Team model Home', serverUrl: 'https://team-model.example.test',
            accountId: 'recipient', teamsEnabled: true, credentialResourcesEnabled: true });
        home.answer(serverId, '/v1/teams/list', { body: { items: [teamSummaryFixture({ id: 'team-1' })], nextCursor: null } });
        const discovery = TeamCredentialResourceCatalogEntryV1Schema.parse({
            id: 'shared-source', teamId: 'team-1', displayName: teamCredentialDisplayNameFixture('Shared source'),
            resourceRevision: 1, readiness: { kind: 'broker_unavailable', reason: 'projection_unavailable' },
            recoveryAction: 'retry', mayBroker: true, mayReceiveDirect: true, directMaterialState: 'current',
            sessionUsePolicy: 'personal_allowed', connectedServiceSelections: [], sourcePresentation: null, providerModels: [],
        });
        const incompatible = { ...discovery,
            readiness: { kind: 'broker_unavailable', reason: 'incompatible' },
            deliveryUnavailableReason: 'provider_incompatible_with_agent', recoveryAction: 'choose_another_resource',
        };
        home.answer(serverId, LIST, { body: { resources: [discovery], nextCursor: null } });
        home.answer(serverId, DISCOVER, { select: input => {
            const page = { resources: [incompatible], nextCursor: null };
            const requests = typeof input === 'object' && input !== null && 'applications' in input
                && Array.isArray(input.applications) ? input.applications : [];
            if (requests.length > 0) return { body: { resources: [discovery], nextCursor: null, failures: [], applicationPages: requests.map(() => page) } };
            return { body: typeof input === 'object' && input !== null && 'application' in input && input.application != null
                ? { ...page, failures: [] }
                : { resources: [discovery], nextCursor: null, failures: [] } };
        } });
        const catalog = await renderHook(() => ({
            models: useHomeTeamCredentialModelCatalog({ serverId, enabled: true, agentTargetKey, declarationProjection: null }),
            generic: useHomeTeamCredentialModelCatalog({ serverId, enabled: true }),
        }));

        await waitForHomeGovernance(() => {
            expect(catalog.getCurrent().generic.current).toBe(true);
            expect(catalog.getCurrent().models.current).toBe(true);
        });
        expect(catalog.getCurrent().generic.resources[0]).toMatchObject({
            readiness: discovery.readiness, recoveryAction: 'retry',
        });
        expect(catalog.getCurrent().models.resources[0]).toMatchObject({
            readiness: incompatible.readiness, deliveryUnavailableReason: 'provider_incompatible_with_agent',
            recoveryAction: 'choose_another_resource',
        });
    });

    it.each(['pi', 'codex', 'opencode'])('settles a completed empty broker catalog for %s and recovers on refresh', async agent => {
        const agentTargetKey = 'agent:happier.agent.' + agent + '/' + agent;
        const serverId = await home.addHome({ name: 'Empty broker catalog', serverUrl: 'https://empty-' + agent + '.example.test',
            accountId: 'recipient', teamsEnabled: true, credentialResourcesEnabled: true });
        home.answer(serverId, '/v1/teams/list', { body: { items: [teamSummaryFixture({ id: 'team-1' })], nextCursor: null } });
        const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({ id: 'shared-codex', teamId: 'team-1',
            displayName: teamCredentialDisplayNameFixture('Shared source'), resourceRevision: 1, readiness: { kind: 'available' }, recoveryAction: null,
            mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
            connectedServiceSelections: [{ source: 'team_resource', resourceId: 'shared-codex', deliveryMode: 'brokered' }],
            sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } },
            providerModels: [] });
        home.answer(serverId, LIST, { body: { resources: [resource], nextCursor: null } });
        answerDiscovery(serverId, [resource]);
        const catalog = await renderHook(() => ({
            models: useHomeTeamCredentialModelCatalog({ serverId, enabled: true, agentTargetKey, declarationProjection: null }),
            generic: useHomeTeamCredentialModelCatalog({ serverId, enabled: true }),
        }));
        await waitForHomeGovernance(() => expect(catalog.getCurrent().models.current).toBe(true));
        const settled = catalog.getCurrent().models;
        expect(settled.resources).toHaveLength(1);
        expect(settled.resources[0]).toMatchObject({ readiness: { kind: 'broker_unavailable', reason: 'catalog_empty' }, recoveryAction: 'retry' });
        expect(catalog.getCurrent().generic.resources[0]?.readiness.kind).toBe('available');
        const options = buildTeamCredentialModelPickerSections({ declarationContext: { kind: 'account' }, agentTargetKey,
            teamCredentialResources: settled.resources, teamCredentialResourceStatusByKey: settled.resourceStatusByKey,
            teamNameById: settled.teamNameById, homeNameByTeamId: settled.homeNameByTeamId })[0]?.options;
        expect(options?.[0]).toMatchObject({ availability: 'unavailable',
            unavailableReason: resourceShortUnavailableLabel({ kind: 'broker_unavailable' }) });
        // A later explicit refresh replaces the empty observation through the same transport.
        const repaired = { ...resource, providerModels: [{
            selection: { kind: 'team_credential_provider_model', teamId: resource.teamId, resourceId: resource.id,
                expectedResourceRevision: 1, deliveryMode: 'brokered', agentTargetKey, modelId: 'recovered-model' },
            descriptor: { id: 'recovered-model', name: 'Recovered model' }, sourceRevision: 'source-1', availability: 'available',
            application: { agentTargetKey, implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
                endpointTemplateId: 'cliproxyapi-openai-responses', protocol: 'openai-responses' },
        }] };
        home.answer(serverId, LIST, { body: { resources: [repaired], nextCursor: null } });
        answerDiscovery(serverId, [repaired]);
        await act(async () => { await catalog.getCurrent().models.reload(); });
        await waitForHomeGovernance(() => expect(catalog.getCurrent().models.resources[0]?.readiness.kind).toBe('available'));
    });

    it('separates native Connected Service purposes from exact supported Provider application models', async () => {
        const serverId = await home.addHome({ name: 'Agent-scoped Home', serverUrl: 'https://agent-catalog.example.test',
            accountId: 'account-ada', teamsEnabled: true, credentialResourcesEnabled: true });
        home.answer(serverId, '/v1/teams/list', { body: { items: [teamSummaryFixture({ id: 'team-1' })], nextCursor: null } });
        const codex = 'agent:happier.agent.codex/codex';
        const resources = [
            ['codex', 'happier.agent.codex', 'openai-codex'],
            ['claude', 'happier.agent.claude', 'claude-subscription'],
            ['foreign-service', 'foreign.plugin', 'openai-codex'],
        ].map(([id, pluginId, localId]) => TeamCredentialResourceCatalogEntryV1Schema.parse({
            id, teamId: 'team-1', displayName: { content: { t: 'plain', v: id }, recipientEnvelope: null }, resourceRevision: 1,
            readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
            directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed', connectedServiceSelections: [],
            sourcePresentation: { kind: 'connected_service', service: { pluginId, localId } },
            // The broker's exact application can serve this Agent independently
            // of the source credential's native Connected Account purpose.
            providerModels: [{ selection: { kind: 'team_credential_provider_model', teamId: 'team-1', resourceId: id,
                expectedResourceRevision: 1, deliveryMode: 'brokered', agentTargetKey: codex, modelId: `${id}-model` },
                descriptor: { id: `${id}-model`, name: `${id} model` },
                application: { agentTargetKey: codex, implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
                    endpointTemplateId: id === 'foreign-service' ? 'not-supported' : 'cliproxyapi-openai-responses', protocol: 'openai-responses' }, sourceRevision: 'source-1', availability: 'available' }],
        }));
        resources.push(TeamCredentialResourceCatalogEntryV1Schema.parse({ ...resources[1], id: 'claude-empty', providerModels: [] }));
        home.answer(serverId, LIST, { body: { resources, nextCursor: null } });
        answerDiscovery(serverId, resources);
        const catalog = await renderHook(() => ({
            codex: useHomeTeamCredentialModelCatalog({ serverId, enabled: true, agentTargetKey: codex, declarationProjection: null }),
            claude: useHomeTeamCredentialModelCatalog({ serverId, enabled: true,
                agentTargetKey: 'agent:happier.agent.claude/claude', declarationProjection: null }),
            generic: useHomeTeamCredentialModelCatalog({ serverId, enabled: true }),
        }));
        await waitForHomeGovernance(() => {
            expect(catalog.getCurrent().codex.current).toBe(true);
            expect(catalog.getCurrent().claude.current).toBe(true);
            expect(catalog.getCurrent().generic.current).toBe(true);
        });
        expect(catalog.getCurrent().codex.resources.map(resource => resource.id)).toEqual(['codex', 'claude']);
        expect(catalog.getCurrent().claude.resources.map(resource => resource.id)).toEqual(['claude', 'claude-empty']);
        expect(catalog.getCurrent().generic.resources.map(resource => resource.id)).toEqual(['codex', 'claude', 'foreign-service', 'claude-empty']);
    });

    it('reuses generic discovery across execution targets and refreshes a changed Team offer', async () => {
        const serverId = await home.addHome({ name: 'Warm catalog Home', serverUrl: 'https://catalog-warm.example.test',
            accountId: 'account-ada', teamsEnabled: true, credentialResourcesEnabled: true });
        home.answer(serverId, '/v1/teams/list', { body: { items: [teamSummaryFixture({ id: 'team-1' })], nextCursor: null } });
        const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
            id: 'shared-source', teamId: 'team-1', displayName: teamCredentialDisplayNameFixture('Shared source'),
            resourceRevision: 1, readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true,
            mayReceiveDirect: false, directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
            connectedServiceSelections: [], providerModels: [],
            sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } },
        });
        const answerCatalog = (resourceRevision: number) => home.answer(serverId, DISCOVER, {
            body: { resources: [{ ...resource, resourceRevision }], nextCursor: null, failures: [] },
        });
        answerCatalog(1);
        const catalog = await renderHook(({ machineId }: { machineId: string | null }) => useHomeTeamCredentialModelCatalog({
            serverId, enabled: true, machineId, managedPresetCatalogControllerId: 'preset-controller',
        }), { initialProps: { machineId: 'machine-a' } as { machineId: string | null } });
        await waitForHomeGovernance(() => expect(catalog.getCurrent().current).toBe(true));
        expect(catalog.getCurrent().resources).toMatchObject([{ id: resource.id, resourceRevision: 1 }]);

        await catalog.rerender({ machineId: 'machine-b' });
        await waitForHomeGovernance(() => expect(catalog.getCurrent().current).toBe(true));
        expect(home.requestsFor(DISCOVER)).toHaveLength(1);

        await catalog.rerender({ machineId: null });
        await waitForHomeGovernance(() => expect(catalog.getCurrent().current).toBe(true));
        expect(home.requestsFor(DISCOVER)).toHaveLength(1);
        expect(catalog.getCurrent().resources).toMatchObject([{ id: resource.id, resourceRevision: 1 }]);

        answerCatalog(2);
        await act(async () => { publishHomeAccountChange(serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1]); });
        await waitForHomeGovernance(() => {
            expect(catalog.getCurrent().current).toBe(true);
            expect(catalog.getCurrent().resources).toMatchObject([{ id: resource.id, resourceRevision: 2 }]);
        });
        expect(home.requestsFor(DISCOVER)).toHaveLength(2);
    });

    it('keeps execution-Machine entitlement batches and retained results separate', async () => {
        const serverId = await home.addHome({ name: 'Machine-scoped Home', serverUrl: 'https://catalog-machines.example.test',
            accountId: 'account-ada', teamsEnabled: true, credentialResourcesEnabled: true });
        const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'account-ada' };
        const address = { serverId: scope.serverId, teamId: 'team-1' };
        home.answer(serverId, DISCOVER, { body: { resources: [], failures: [], nextCursor: null } });
        const releases = ['machine-a', 'machine-b'].map(machineId =>
            observeTeamCredentialResourceCatalog(scope, address, undefined, machineId));
        try {
            await Promise.all(['machine-a', 'machine-b'].map(machineId =>
                refreshTeamCredentialResourceCatalog(scope, address, undefined, machineId)));
            expect(home.requestsFor(DISCOVER).map(request => request.input)).toEqual(expect.arrayContaining([
                expect.objectContaining({ teamIds: ['team-1'], executionMachineId: 'machine-a' }),
                expect.objectContaining({ teamIds: ['team-1'], executionMachineId: 'machine-b' }),
            ]));
            expect(home.requestsFor(DISCOVER)).toHaveLength(2);
            const first = getTeamCredentialResourceCatalogSnapshot(scope, address, undefined, 'machine-a');
            const second = getTeamCredentialResourceCatalogSnapshot(scope, address, undefined, 'machine-b');
            expect(first?.selectionCurrent).toBe(true);
            expect(second?.selectionCurrent).toBe(true);
            expect(first).not.toBe(second);
        } finally { releases.forEach(release => release()); }
    });

    it.each([6, 40])('opens %i Teams with one cross-application read and stays quiet without a Team wake', async teamCount => {
        const serverId = await home.addHome({ name: 'Catalog Home', serverUrl: `https://catalog-${teamCount}.example.test`,
            accountId: 'account-ada', teamsEnabled: true, credentialResourcesEnabled: true });
        home.answer(serverId, '/v1/teams/list', { body: {
            items: Array.from({ length: teamCount }, (_, index) => teamSummaryFixture({ id: `team-${index}` })), nextCursor: null,
        } });
        home.answer(serverId, LIST, { body: { resources: [], nextCursor: null } });
        answerDiscovery(serverId, []);
        // Real admission awaits an Account settings HTTP read. Independently
        // settled responses must not split one known catalog demand into N reads.
        home.answer(serverId, '/v2/account/settings', { select: () => ({
            respondAfter: new Promise<void>(resolve => setImmediate(resolve)),
            body: { content: null, version: 0 },
        }) });

        const catalog = await renderHook(() => useHomeTeamCredentialModelCatalog({ serverId, enabled: true,
            agentTargetKey: 'agent:happier.agent.codex/codex', declarationProjection: null }));
        await waitForHomeGovernance(() => expect(catalog.getCurrent().current).toBe(true));
        // Generic Connected Account discovery and the bundled Codex applications
        // share one admission regardless of Team membership count.
        expect(catalogRequests()).toHaveLength(1);
        expect(home.requestsFor(DISCOVER)[0]?.input).toMatchObject({
            teamIds: Array.from({ length: teamCount }, (_, index) => `team-${index}`),
            applications: expect.arrayContaining([expect.any(Object), expect.any(Object)]),
        });

        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
        try {
            await act(async () => {
                for (let minute = 0; minute < 5; minute += 1) {
                    publishHomeAccountChange(serverId, [`session-${minute}`, `machine-${minute}`]);
                    await vi.advanceTimersByTimeAsync(60_000);
                }
            });
            expect(catalogRequests()).toHaveLength(1);
            expect(catalog.getCurrent().current).toBe(true);
        } finally { vi.useRealTimers(); }

        // A real reconnect remains a freshness boundary. It revalidates every
        // demanded Team's authority, but still gathers each application once.
        await act(async () => { publishHomeAccountChange(serverId, undefined, { source: 'connected' }); });
        await waitForHomeGovernance(() => {
            expect(catalog.getCurrent().current).toBe(true);
            expect(catalogRequests()).toHaveLength(2);
        });
    });

    it('drains one shared page sequence, keeps each Team refusal and cancels abandoned continuations', async () => {
        const serverId = await home.addHome({ name: 'Catalog Home', serverUrl: 'https://catalog-pages.example.test',
            accountId: 'account-ada', teamsEnabled: true, credentialResourcesEnabled: true });
        const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'account-ada' };
        const addresses = ['team-1', 'team-2', 'team-3'].map(teamId => ({ serverId: scope.serverId, teamId }));
        const held = createDeferred<void>();
        const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({ id: 'resource-1', teamId: 'team-1', displayName: teamCredentialDisplayNameFixture('Shared'), resourceRevision: 1,
            readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
            directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
            providerModels: [], connectedServiceSelections: [],
            sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.service.test', localId: 'chat' } } });
        home.answer(serverId, DISCOVER, { select: input => {
            const cursor = typeof input === 'object' && input !== null && 'cursor' in input ? input.cursor : null;
            return cursor ? { respondAfter: held.promise, body: { resources: [{ ...resource, id: 'resource-2', teamId: 'team-2' }],
                failures: [], nextCursor: null } }
                : { body: { resources: [resource], failures: [{ teamId: 'team-3', error: 'not_found_or_not_visible' }], nextCursor: 'next-page' } };
        } });
        const releases = addresses.map(address => observeTeamCredentialResourceCatalog(scope, address));
        await waitForHomeGovernance(() => expect(home.requestsFor(DISCOVER)).toHaveLength(2));
        expect(getTeamCredentialResourceCatalogSnapshot(scope, addresses[0]!)?.selectionCurrent).toBe(false);
        await act(async () => { held.resolve(); });
        await waitForHomeGovernance(() => {
            expect(getTeamCredentialResourceCatalogSnapshot(scope, addresses[0]!)?.data?.map(row => row.id)).toEqual(['resource-1']);
            expect(getTeamCredentialResourceCatalogSnapshot(scope, addresses[1]!)?.data?.map(row => row.id)).toEqual(['resource-2']);
            expect(getTeamCredentialResourceCatalogSnapshot(scope, addresses[2]!)?.error).toMatchObject({ kind: 'forbidden', code: 'not_found_or_not_visible' });
        });
        releases.forEach(release => release());

        // A later observer gap owns a new read. Leaving all targets while its
        // second page is pending must not launch the advertised third page.
        const pending = createDeferred<void>();
        home.answer(serverId, DISCOVER, { select: input => {
            const cursor = typeof input === 'object' && input !== null && 'cursor' in input ? input.cursor : null;
            return cursor ? { respondAfter: pending.promise, body: { resources: [], failures: [], nextCursor: 'unused-third-page' } }
                : { body: { resources: [], failures: [], nextCursor: 'next-page' } };
        } });
        const resumed = addresses.map(address => observeTeamCredentialResourceCatalog(scope, address));
        await waitForHomeGovernance(() => expect(home.requestsFor(DISCOVER)).toHaveLength(4));
        resumed.forEach(release => release());
        await act(async () => { pending.resolve(); });
        expect(home.requestsFor(DISCOVER)).toHaveLength(4);
    });

    it('keeps unsupported and refused discovery typed without retrying a different transport', async () => {
        const serverId = await home.addHome({ name: 'Older Home', serverUrl: 'https://catalog-old.example.test',
            accountId: 'account-ada', teamsEnabled: true, credentialResourcesEnabled: true });
        const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'account-ada' };
        home.answer(serverId, DISCOVER, { status: 404, body: { statusCode: 404, error: 'Not Found', message: 'Route not found' } });
        home.answer(serverId, LIST, { body: { resources: [], nextCursor: null } });
        const addresses = ['team-1', 'team-2'].map(teamId => ({ serverId: scope.serverId, teamId }));
        const releases = addresses.map(address => observeTeamCredentialResourceCatalog(scope, address));
        await Promise.all(addresses.map(address => refreshTeamCredentialResourceCatalog(scope, address)));
        expect(addresses.map(address => getTeamCredentialResourceCatalogSnapshot(scope, address)?.error?.kind)).toEqual(['unsupported', 'unsupported']);
        expect(home.requestsFor(DISCOVER)).toHaveLength(1);
        expect(home.requestsFor(LIST)).toHaveLength(0);
        releases.forEach(release => release());

        home.answer(serverId, DISCOVER, { status: 403, body: { error: 'forbidden' } });
        const next = addresses.map(address => observeTeamCredentialResourceCatalog(scope, address));
        await Promise.all(addresses.map(address => refreshTeamCredentialResourceCatalog(scope, address)));
        expect(addresses.map(address => getTeamCredentialResourceCatalogSnapshot(scope, address)?.error?.kind)).toEqual(['forbidden', 'forbidden']);
        expect(home.requestsFor(DISCOVER)).toHaveLength(2);
        expect(home.requestsFor(LIST)).toHaveLength(0);
        next.forEach(release => release());

        home.answer(serverId, DISCOVER, { body: { resources: [], nextCursor: null,
            failures: addresses.map(address => ({ teamId: address.teamId, error: 'team_authentication_policy_unavailable' })) } });
        const temporary = addresses.map(address => observeTeamCredentialResourceCatalog(scope, address));
        await Promise.all(addresses.map(address => refreshTeamCredentialResourceCatalog(scope, address)));
        for (const address of addresses) {
            expect(getTeamCredentialResourceCatalogSnapshot(scope, address)?.error).toMatchObject({
                code: 'team_authentication_policy_unavailable', retryable: true,
            });
        }
        expect(home.requestsFor(LIST)).toHaveLength(0);
        temporary.forEach(release => release());
    });

    it('withdraws an abandoned set while real asynchronous Action admission is pending', async () => {
        const serverId = await home.addHome({ name: 'Pending Home', serverUrl: 'https://catalog-abandoned.example.test',
            accountId: 'account-ada', teamsEnabled: true, credentialResourcesEnabled: true });
        const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'account-ada' };
        const held = createDeferred<void>();
        home.answer(serverId, '/v2/account/settings', { respondAfter: held.promise, body: { content: null, version: 0 } });
        home.answer(serverId, DISCOVER, { body: { resources: [], nextCursor: null, failures: [] } });
        const addresses = ['team-1', 'team-2'].map(teamId => ({ serverId: scope.serverId, teamId }));
        const releases = addresses.map(address => observeTeamCredentialResourceCatalog(scope, address));
        try {
            await waitForHomeGovernance(() => expect(home.requestsFor('/v2/account/settings').length).toBeGreaterThan(0));
            releases.forEach(release => release());
            expect(catalogRequests()).toHaveLength(0);
            for (const address of addresses) expect(getTeamCredentialResourceCatalogSnapshot(scope, address)?.selectionCurrent).toBe(false);

            // Only the fresh explicit demand may reach discovery after both admissions settle.
            const completed = Promise.all(addresses.map(address => refreshTeamCredentialResourceCatalog(scope, address)));
            held.resolve();
            await completed;
            expect(catalogRequests()).toHaveLength(1);
            for (const address of addresses) expect(getTeamCredentialResourceCatalogSnapshot(scope, address)?.selectionCurrent).toBe(true);
        } finally {
            releases.forEach(release => release());
            held.resolve();
        }
    });

    it('settles an independent Home without waiting for another Home catalog', async () => {
        const scopes: Parameters<typeof refreshTeamCredentialResourceCatalog>[0][] = [];
        for (const name of ['held', 'ready']) {
            const serverId = await home.addHome({ name, serverUrl: `https://catalog-${name}.example.test`,
                accountId: 'account-ada', teamsEnabled: true, credentialResourcesEnabled: true });
            scopes.push({ serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'account-ada' });
        }
        const held = createDeferred<void>();
        home.answer(scopes[0]!.serverId, DISCOVER, { respondAfter: held.promise, body: { resources: [], failures: [], nextCursor: null } });
        home.answer(scopes[1]!.serverId, DISCOVER, { body: { resources: [], failures: [], nextCursor: null } });
        const addresses = scopes.map(scope => ({ serverId: scope.serverId, teamId: 'team-1' }));
        const releases = scopes.map((scope, index) => observeTeamCredentialResourceCatalog(scope, addresses[index]!));
        const waiting = refreshTeamCredentialResourceCatalog(scopes[0]!, addresses[0]!);
        let completed = false;
        const ready = refreshTeamCredentialResourceCatalog(scopes[1]!, addresses[1]!).then(() => { completed = true; });
        try {
            await waitForHomeGovernance(() => {
                expect(getTeamCredentialResourceCatalogSnapshot(scopes[1]!, addresses[1]!)?.selectionCurrent).toBe(true);
                expect(completed).toBe(true);
            });
        } finally {
            releases.forEach(release => release());
            held.resolve();
            await Promise.all([waiting, ready]);
        }
    });

    it('keeps the original read Action policy ahead of discovery transport', async () => {
        const serverId = await home.addHome({ name: 'Policy Home', serverUrl: 'https://catalog-policy.example.test',
            accountId: 'account-ada', teamsEnabled: true, credentialResourcesEnabled: true, currentAccount: true });
        await home.requireUiApproval(serverId, 'teams.credentials.entitled.list');
        const confirmation = createDeferred<boolean>();
        vi.mocked(Modal.confirm).mockReturnValue(confirmation.promise);
        const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'account-ada' };
        const addresses = Array.from({ length: 6 }, (_, index) => ({ serverId: scope.serverId, teamId: `team-${index}` }));
        const releases = addresses.map(address => observeTeamCredentialResourceCatalog(scope, address));
        try {
            await waitForHomeGovernance(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
            expect(home.requestsFor(DISCOVER)).toHaveLength(0);
            expect(home.requestsFor(LIST)).toHaveLength(0);
            for (const address of addresses) expect(getTeamCredentialResourceCatalogSnapshot(scope, address))
                .toMatchObject({ status: 'loading', selectionCurrent: false });
            confirmation.resolve(false);
            await waitForHomeGovernance(() => {
                for (const address of addresses) expect(getTeamCredentialResourceCatalogSnapshot(scope, address))
                    .toMatchObject({ status: 'error', selectionCurrent: false, error: { code: 'approval_canceled' } });
            });
            expect(catalogRequests()).toHaveLength(0);
            expect(Modal.confirm).toHaveBeenCalledTimes(1);
            expect(home.artifacts(serverId).list()).toHaveLength(0);
        } finally {
            releases.forEach(release => release());
            confirmation.resolve(false);
        }
    });
});
