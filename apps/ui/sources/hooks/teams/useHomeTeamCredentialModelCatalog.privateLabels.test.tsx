import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams';
import { TeamCredentialResourceDiscoverInputV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';

import { buildAgentUniverseBackendTargetKey } from '@/agents/catalog/agentUniverse';
import { renderScreen, standardCleanup, teamSummaryFixture } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { t } from '@/text';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { useHomeTeamCredentialModelCatalog } = await import('./useHomeTeamCredentialModelCatalog');
const { SessionModelPicker } = await import('@/components/sessions/modelPicker/SessionModelPicker');
const { TeamCredentialCatalogSettingsGroup } = await import('@/components/settings/teams/credentials/TeamCredentialCatalogSettingsGroup');
const { sessionModelSelectionKey } = await import('@/components/sessions/modelPicker/sessionModelSelectionKey');
const { buildNewSessionConnectedServicesSelectionListModel } = await import('@/components/sessions/new/components/buildNewSessionConnectedServicesSelectionListModel');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');

beforeEach(async () => {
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

describe('Team catalog private labels in the settings groups', () => {
    it('names a share this Account cannot open by the reason and by who shared it', async () => {
        const serverId = await home.addHome({ name: 'Muse Home', serverUrl: 'https://muse-labels.example.test',
            accountId: 'recipient', teamsEnabled: true, credentialResourcesEnabled: true });
        home.answer(serverId, '/v1/teams/list', { body: { items: [teamSummaryFixture({ id: 'team-1' })], nextCursor: null } });
        const resources = [['muse-one', 'Grace Hopper'], ['muse-two', 'Alan Turing']].map(([id, sourceOwnerDisplayName]) => TeamCredentialResourceCatalogEntryV1Schema.parse({
            id, teamId: 'team-1', resourceRevision: 1, sourceOwnerDisplayName,
            displayName: { content: { t: 'encrypted', c: encodeBase64(new Uint8Array(40).fill(7), 'base64') }, recipientEnvelope: null },
            readiness: { kind: 'broker_unavailable' }, recoveryAction: 'source_owner_action',
            mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
            connectedServiceSelections: [], providerModels: [],
            sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.muse', localId: 'muse-account' } },
        }));
        home.answer(serverId, '/v1/teams/credential-resources/entitled/list', { body: { resources, nextCursor: null } });
        home.answer(serverId, '/v1/teams/credential-resources/entitled/discover', { body: { resources, nextCursor: null, failures: [] } });
        function Group() {
            const catalog = useHomeTeamCredentialModelCatalog({ serverId, enabled: true, declarationProjection: null });
            return <TeamCredentialCatalogSettingsGroup title="Shared" sourceKind="connected_service" catalog={catalog} onOpen={vi.fn()} />;
        }
        const screen = await renderScreen(<Group />);
        const row = (id: string) => screen.findAllByTestId(`team-credential-catalog-resource:team-1:${id}`)[0];
        await waitForHomeGovernance(() => expect(row('muse-one')?.props.title).toBe(t('artifacts.browser.locked.plainTitle')));
        expect(row('muse-one')?.props.subtitle).toContain(t('session.sharing.sharedBy', { name: 'Grace Hopper' }));
        expect(row('muse-two')?.props.subtitle).toContain(t('session.sharing.sharedBy', { name: 'Alan Turing' }));
    });
});

describe('Team catalog private labels in the model picker', () => {
    const museAgents = ['pi', 'opencode', 'codex', 'copilot', 'kilo', 'ohMyPi', 'claude', 'grok'];
    const museShareCases = museAgents.flatMap(agent => [null, 'team-1'].map(teamId => ({ agent, teamId })));

    it.each(museShareCases)('shows a shared Muse model catalog refusal for $agent (team=$teamId)', async ({ agent, teamId }) => {
        const agentTargetKey = buildAgentUniverseBackendTargetKey(agent);
        const serverId = await home.addHome({ name: 'Provider Home', serverUrl: 'https://muse-catalog.example.test',
            accountId: 'recipient', accountEncryptionMode: 'plain', teamsEnabled: true, credentialResourcesEnabled: true });
        home.answer(serverId, '/v1/teams/list', {
            body: { items: teamId ? [teamSummaryFixture({ id: teamId })] : [], nextCursor: null },
        });
        const resources = [
            { id: 'muse', name: 'Research models', service: { pluginId: 'happier.agent.muse', localId: 'muse-account' } },
            { id: 'other', name: 'Unrelated models', service: { pluginId: 'example.accounts', localId: 'another-service' } },
        ].map(({ id, name, service }) => TeamCredentialResourceCatalogEntryV1Schema.parse({
            id, teamId, resourceRevision: 1, sourceOwnerDisplayName: 'Grace Hopper',
            displayName: { content: { t: 'plain', v: name }, recipientEnvelope: null, legacyPlaintext: true },
            readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
            directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed', providerModels: [],
            connectedServiceSelections: [{ source: 'team_resource', resourceId: id, deliveryMode: 'brokered' }],
            sourcePresentation: { kind: 'connected_service', service },
        }));
        const page = { resources, nextCursor: null, failures: [] };
        home.answer(serverId, '/v1/teams/credential-resources/entitled/discover', { select: input => {
            const { application, applications } = TeamCredentialResourceDiscoverInputV1Schema.parse(input);
            const qualified = (query: NonNullable<typeof application>) => ({
                nextCursor: null,
                resources: resources.map(resource => TeamCredentialResourceCatalogEntryV1Schema.parse({ ...resource,
                    readiness: { kind: 'broker_unavailable', reason: 'projection_unavailable' },
                    recoveryAction: 'retry',
                    ...('implementationIdentity' in query ? { deliveryUnavailableReason: 'provider_catalog_unavailable' } : {}),
                })),
            });
            return { body: applications ? { ...page, applicationPages: applications.map(qualified) }
                : application ? { ...page, ...qualified(application) } : page };
        } });
        function Picker() {
            const catalog = useHomeTeamCredentialModelCatalog({ serverId, enabled: true, agentTargetKey, declarationProjection: null });
            return <SessionModelPicker agentTargetKey={agentTargetKey} declarationContext={catalog.declarationContext}
                nativeModels={[]} providerGroups={[]} providerProjectionAuthoritative selected={null} onSelect={vi.fn()}
                teamCredentialResources={catalog.resources} teamCredentialDisplayNames={catalog.displayNames} />;
        }
        const screen = await renderScreen(<Picker />);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(`${t('common.unavailable')} (1)`));
        await screen.pressByTestIdAsync('selection-list-section-disclosure:unavailable');
        await waitForHomeGovernance(() => {
            expect(screen.getTextContent()).toContain('Research models');
            expect(screen.getTextContent()).toContain('Couldn’t list models on this machine.');
            expect(screen.getTextContent()).not.toContain('Unrelated models');
        });
    });

    it.each(['offline', 'catalog_unavailable'] as const)('shows readable Direct share names and the lender when %s', async outcome => {
        const agentTargetKey = 'agent:happier.agent.pi/pi';
        const serverId = await home.addHome({ name: 'Provider Home', serverUrl: 'https://direct-labels.example.test',
            accountId: 'recipient', accountEncryptionMode: 'plain', teamsEnabled: true, credentialResourcesEnabled: true });
        home.answer(serverId, '/v1/teams/list', { body: { items: [teamSummaryFixture({ id: 'team-1' })], nextCursor: null } });
        const locked = encodeBase64(new Uint8Array(40).fill(7), 'base64');
        const resources = ['direct-models', 'private-models'].map((id, index) => TeamCredentialResourceCatalogEntryV1Schema.parse({
            id, teamId: 'team-1', resourceRevision: 1, sourceOwnerDisplayName: index === 0 ? 'Grace Hopper' : 'Alan Turing',
            displayName: index === 0 ? { content: { t: 'plain', v: 'Research models' }, recipientEnvelope: null, legacyPlaintext: true }
                : { content: { t: 'encrypted', c: locked }, recipientEnvelope: null },
            readiness: { kind: 'broker_unavailable', reason: 'projection_unavailable' }, recoveryAction: 'retry',
            ...(outcome === 'catalog_unavailable' ? { deliveryUnavailableReason: 'provider_catalog_unavailable' } : {}),
            mayBroker: false, mayReceiveDirect: true, allowedRoutes: ['direct'], directMaterialState: 'never_delivered',
            sessionUsePolicy: 'personal_allowed', providerModels: [], sourcePresentation: null,
        }));
        home.answer(serverId, '/v1/teams/credential-resources/entitled/list', { body: { resources, nextCursor: null } });
        home.answer(serverId, '/v1/teams/credential-resources/entitled/discover', { body: { resources, nextCursor: null, failures: [] } });
        function Picker() {
            const catalog = useHomeTeamCredentialModelCatalog({ serverId, enabled: true, declarationProjection: null });
            return <SessionModelPicker agentTargetKey={agentTargetKey} declarationContext={{ kind: 'account' }}
                nativeModels={[]} providerGroups={[]} providerProjectionAuthoritative selected={null} onSelect={vi.fn()}
                teamCredentialResources={catalog.resources} teamCredentialDisplayNames={catalog.displayNames} />;
        }
        const screen = await renderScreen(<Picker />);
        const reason = outcome === 'offline' ? t('teams.credentials.unavailableShort.brokerOffline') : 'Models unavailable';
        const disclosure = `selection-list-section-disclosure:unavailable:${reason}`;
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(`${reason} (2)`));
        await screen.pressByTestIdAsync(disclosure);
        await waitForHomeGovernance(() => {
            const rendered = screen.getTextContent();
            expect(rendered).toContain('Research models');
            expect(rendered).toContain('Shared by Grace Hopper');
            expect(rendered).toContain('Shared by Alan Turing');
            expect(rendered).not.toContain(locked);
            if (outcome === 'offline') {
                expect(rendered.split('This share needs the lender’s computer online to deliver the key.')).toHaveLength(3);
            } else {
                expect(rendered).toContain('Couldn’t list models on this machine.');
                expect(rendered).not.toContain(t('teams.credentials.unavailableShort.brokerOffline'));
            }
        });
    });

    it.each([
        { locked: false, available: false, missing: false }, { locked: true, available: false, missing: false },
        { locked: false, available: true, missing: false }, { locked: false, available: false, missing: true },
    ])(
        'renders recipient labels and selects healthy models (locked=$locked, available=$available, missing=$missing)', async ({ locked, available, missing }) => {
        const agentTargetKey = 'agent:happier.agent.pi/pi';
        const serverId = await home.addHome({ name: 'Muse Home', serverUrl: 'https://muse-labels.example.test',
            accountId: 'recipient', teamsEnabled: true, credentialResourcesEnabled: true });
        home.answer(serverId, '/v1/teams/list', { body: { items: [teamSummaryFixture({ id: 'team-1', name: 'Research Team', viewerRole: 'member' })], nextCursor: null } });
        const resources = ['muse-one', 'muse-two'].map(id => TeamCredentialResourceCatalogEntryV1Schema.parse({
            id, teamId: 'team-1', resourceRevision: 1,
            // The recipient read carrier from READY125, including legacyPlaintext.
            displayName: missing ? null : locked
                ? { content: { t: 'encrypted', c: encodeBase64(new Uint8Array(40).fill(7), 'base64') }, recipientEnvelope: null }
                : { content: { t: 'plain', v: `Shared ${id}` }, recipientEnvelope: null, legacyPlaintext: true },
            readiness: missing ? { kind: 'resource_corrupt' } : available ? { kind: 'available' } : { kind: 'broker_unavailable' }, recoveryAction: available ? null : 'source_owner_action',
            mayBroker: !missing, mayReceiveDirect: false, directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
            connectedServiceSelections: missing ? [] : [{ source: 'team_resource', resourceId: id, deliveryMode: 'brokered' }],
            providerModels: available ? [{
                selection: { kind: 'team_credential_provider_model', teamId: 'team-1', resourceId: id,
                    expectedResourceRevision: 1, deliveryMode: 'brokered', agentTargetKey, modelId: `${id}-model` },
                descriptor: { id: `${id}-model`, name: `${id} model` }, sourceRevision: 'source-1', availability: 'available',
                application: { agentTargetKey, implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
                    endpointTemplateId: 'cliproxyapi-openai-responses', protocol: 'openai-responses' },
            }] : [],
            sourcePresentation: missing ? null : { kind: 'connected_service', service: { pluginId: 'happier.agent.muse', localId: 'muse-account' } },
        }));
        const genericResources = resources.map(resource => ({ ...resource, providerModels: [] }));
        home.answer(serverId, '/v1/teams/credential-resources/entitled/list', { body: { resources: genericResources, nextCursor: null } });
        home.answer(serverId, '/v1/teams/credential-resources/entitled/discover', { select: input => {
            const page = { resources, nextCursor: null };
            const genericPage = { resources: genericResources, nextCursor: null };
            if (typeof input === 'object' && input !== null) {
                if ('applications' in input && Array.isArray(input.applications)) {
                    return { body: { ...genericPage, failures: [], applicationPages: input.applications.map(() => page) } };
                }
                if ('application' in input && input.application != null) return { body: { ...page, failures: [] } };
            }
            return { body: { ...genericPage, failures: [] } };
        } });
        const select = vi.fn();
        function Picker() {
            const catalog = useHomeTeamCredentialModelCatalog({ serverId, enabled: true,
                agentTargetKey: available ? agentTargetKey : undefined, declarationProjection: null });
            const connected = buildNewSessionConnectedServicesSelectionListModel({
                supportedServiceIds: ['happier.agent.muse/muse-account'], profileOptionsByServiceId: {}, groupOptionsByServiceId: {},
                bindingsByServiceId: {}, teamCredentialResources: catalog.resources, teamCredentialDisplayNames: catalog.displayNames,
                nativeRoute: { agentTargetKey, active: true }, declarationContext: { kind: 'account' },
                setBindingForService: select, onOpenSettings: () => {}, translate: t,
                resolveServiceTitle: () => 'Muse', renderRowIcon: () => null, renderBrowseMark: () => null, renderSettingsIcon: () => null,
            });
            const connectedNames = connected.rootStep.sections.flatMap(section => section.kind === 'static' ? section.options.map(option => option.label) : []);
            return <><span>{connectedNames}</span><SessionModelPicker agentTargetKey={agentTargetKey} declarationContext={{ kind: 'account' }}
                nativeModels={[]} providerGroups={[]} providerProjectionAuthoritative selected={null} onSelect={vi.fn()}
                onSelectTeamCredentialModel={select}
                teamCredentialResources={catalog.resources} teamCredentialDisplayNames={catalog.displayNames}
                teamNameById={catalog.teamNameById} homeNameByTeamId={catalog.homeNameByTeamId} /></>;
        }
        const screen = await renderScreen(<Picker />);
        if (missing) {
            await waitForHomeGovernance(() => {
                expect(screen.getTextContent()).toContain(`${t('common.unavailable')} (2)`);
            });
            await screen.pressByTestIdAsync('selection-list-section-disclosure:unavailable');
        }
        await waitForHomeGovernance(() => {
            const rendered = screen.getTextContent();
            expect(rendered).toContain(missing ? t('teams.credentials.title') : locked ? t('common.unavailable') : 'Shared muse-one');
            if (!locked && !missing) expect(rendered).toContain('Shared muse-two');
            expect(rendered).not.toContain(encodeBase64(new Uint8Array(40).fill(7), 'base64'));
            expect(rendered).not.toContain('[object Object]');
            if (missing) {
                expect(rendered).not.toContain(t('teams.credentials.unavailableShort.sourceRemoved'));
                expect(rendered).not.toContain(t('teams.credentials.detail.notFound'));
            }
        });
        if (available) {
            const chosen = resources[1]!.providerModels[0]!.selection;
            await waitForHomeGovernance(() => {
                expect(screen.getTextContent()).toContain('Shared muse-one · Research Team');
                expect(screen.getTextContent()).toContain('Shared muse-two · Research Team');
                expect(screen.getTextContent()).not.toContain('Connected account · Research Team');
                expect(screen.findByTestId(`model-picker-overlay-option:${sessionModelSelectionKey(chosen)}`)?.props.accessibilityLabel)
                    .toContain('Shared muse-two');
            });
            await screen.pressByTestIdAsync(`model-picker-overlay-option:${sessionModelSelectionKey(chosen)}`);
            expect(select).toHaveBeenCalledWith(chosen);
        }
    });
});
