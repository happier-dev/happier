import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { AccountProfileSchema} from '@happier-dev/protocol/account/profile';
import { TeamCredentialResourceCatalogEntryV1Schema, type ManagedSessionDefaultsV1 } from '@happier-dev/protocol/teams';
import { teamPolicyFixture, teamSummaryFixture } from '@/dev/testkit';
import { teamCredentialDisplayNameFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { projectSessionSpawnStartV1 } from '@happier-dev/protocol/sessions/creation/projectSessionSpawnStartV1';
import { type ConnectedServiceBindingsV2} from '@happier-dev/protocol/connect/connected-service-bindings';
import { type PluginProjectedAgentConnectedAccountPurposeV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { buildServerFeaturesResponse } from '@/hooks/server/serverFeaturesTestUtils';
import { storage } from '@/sync/domains/state/storage';
import { installConnectedAccountDescriptorProjection } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import type { ConnectedAccountDescriptorProjectionState } from '@/sync/domains/connectedServices/connectedAccountDescriptorProjection';
import { applyConnectedAccountCatalogSnapshot } from '@/sync/store/settings/connectedAccountCatalogSnapshot';
import { AgentInputContentPopover } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { SelectionList } from '@/components/ui/selectionList';
import { AuthProvider } from '@/auth/context/AuthContext';
import type { SessionSetupBodyV1 } from '@happier-dev/protocol/sessions/creation/sessionSetupBodyV1';
import { t } from '@/text';
import { projectMachineAgent } from '@/agents/machineAgents/machineAgentModel';
import { projectMachineAgentConnectedServices } from '@/agents/machineAgents/machineAgentConnectedServices';
import { getConnectedServiceRegistrySnapshot } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import type { SessionAuthoringControlFacts } from './sessionAuthoringFieldControls';
import { SessionAuthoringControls } from './SessionAuthoringControls';
import { SessionAuthoringConnectedServicesField } from './SessionAuthoringConnectedServicesField';
import { useSessionAuthoringControlFacts } from './useSessionAuthoringControlFacts';

vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness'))
    .createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
type SetupAccounts = SessionSetupBodyV1['connectedAccounts'];
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

const consumer = { pluginId: 'happier.agent.codex', localId: 'codex' };
const service = { pluginId: consumer.pluginId, localId: 'openai-codex' };
const serviceKey = 'happier.agent.codex/openai-codex';
const codexTargetKey = 'agent:happier.agent.codex/codex';

/** One signed-in Home whose person has a connected Codex account, "Work account", and a Team that offers its own. */
async function openAuthoringHome(options: Readonly<{ savedAccount?: boolean; teamAccount?: boolean; teamDefaults?: ManagedSessionDefaultsV1 }> = {}) {
    const bridge = await loadSyncSingletonForTests();
    const previous = storage.getState();
    const accountId = 'authoring-purpose';
    const features = buildServerFeaturesResponse();
    features.features.teams.enabled = true;
    features.features.teams.credentialResources.enabled = true;
    features.capabilities.connectedServices.qualifiedAccounts = { protocolVersion: 4 };
    const profile = AccountProfileSchema.parse({ id: accountId,
        connectedAccountsV4: [{ revisionSemantics: 'revisioned', ref: { service, accountId: 'work' },
            status: 'connected', authenticationModeId: 'oauth', configurationReady: true, configurationRevision: null,
            credentialRevision: `csr_${'a'.repeat(22)}`, kind: 'oauth', expiresAt: null, lastUsedAt: null, displayName: 'Work account', providerIdentity: {} }],
    });
    const http = createHomeHubArtifactHttpBoundary(accountId, profile);
    const brokered = { source: 'team_resource', resourceId: 'team-codex', deliveryMode: 'brokered' } as const;
    const direct = { ...brokered, deliveryMode: 'direct', disclosedMember: { service, accountId: 'studio' } } as const;
    const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({ id: 'team-codex', teamId: 'engineering',
        displayName: teamCredentialDisplayNameFixture('Team Codex'), resourceRevision: 1,
        readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: true,
        directMaterialState: 'current', sessionUsePolicy: 'personal_allowed', providerModels: [],
        connectedServiceSelections: [brokered, direct],
        sourcePresentation: { kind: 'connected_service', service } });
    const declarations = [{ purpose: 'primary', service }] satisfies readonly PluginProjectedAgentConnectedAccountPurposeV2[];
    const value = { v: 1 as const, bindings: options.savedAccount === false ? [] : [{ purpose: { consumer, purpose: 'primary' },
        target: { kind: 'account' as const, account: { service, accountId: 'work' } } }] };
    const access = { purposesDenied: false };
    const discoverBodies: { executionMachineId?: string }[] = [];
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://authoring-purpose.test', accountId,
        request: (input, init) => {
            const pathname = new URL(String(input)).pathname;
            if (pathname === '/v1/features') return Promise.resolve(Response.json(features));
            if (pathname === '/v1/teams/list') return Promise.resolve(Response.json({
                items: [teamSummaryFixture({ id: 'engineering' })], nextCursor: null,
            }));
            if (pathname === '/v1/teams/get') return Promise.resolve(Response.json(teamSummaryFixture({ id: 'engineering',
                policy: teamPolicyFixture({ managedDefaults: options.teamDefaults ? { team: options.teamDefaults, groups: {} } : null }) })));
            if (pathname === '/v1/teams/credential-resources/entitled/discover') {
                discoverBodies.push(JSON.parse(String(init?.body)) as { executionMachineId?: string });
                return Promise.resolve(Response.json({ resources: options.teamAccount === false ? [] : [resource], nextCursor: null, failures: [] }));
            }
            if (pathname === '/v1/account/entity-rows/connected-accounts/purposes') return Promise.resolve(access.purposesDenied
                ? new Response(null, { status: 403 })
                : Response.json({ status: 'present', revision: 5, content: { t: 'plain', v: { key: 'purposes', value } } }));
            return http.request(input, init);
        } });
    const scope = { serverId: connection.home.id, accountId };
    storage.setState({ profileScope: scope, profile });
    installConnectedAccountDescriptorProjection({ scopeKey: 'authoring-purpose', status: 'ready', descriptors: [{
        id: service.localId, serviceId: service.localId, pluginId: service.pluginId, provenance: 'first_party', sourceKind: 'bundled', title: 'Codex',
        authentication: { defaultModeId: 'oauth', modes: [{ id: 'oauth', kind: 'oauthAuthorizationCode', callbackUrl: 'http://127.0.0.1:4000/auth/callback', scopes: ['openid'],
            pkce: 'required', outcomeReconciliation: 'none' }] }, capabilities: [], availability: { state: 'available', reason: 'resolved' }, diagnostics: [],
    }], conflicts: [], errorReason: null } satisfies ConnectedAccountDescriptorProjectionState);
    applyConnectedAccountCatalogSnapshot(scope, 'purposes', { status: 'ready', revision: 5, record: { key: 'purposes', value } }, true);
    const wrapper = ({ children }: React.PropsWithChildren) => <AuthProvider initialCredentials={connection.credentials}>{children}</AuthProvider>;
    return { connection, scope, value, access, resource, brokered, direct, declarations, discoverBodies, wrapper,
        close: async () => { storage.setState(previous, true); await connection.dispose(); bridge.dispose(); } };
}

it('offers Home-scoped Team accounts while preserving personal inheritance and controlled echoes', async () => {
    const { connection, scope, value, access, resource, brokered, direct, declarations, discoverBodies, wrapper, close } = await openAuthoringHome();
    const onChange = vi.fn<(value: ConnectedServiceBindingsV2 | null) => void>();
    function Field(props: Readonly<{ authored: ConnectedServiceBindingsV2 | null | undefined; mixedLabel?: string; machineId?: string | null;
        setup?: SetupAccounts; onSetup?: (accounts: SetupAccounts) => void }>) {
        const facts = useSessionAuthoringControlFacts({ serverId: connection.home.id, machineId: props.machineId ?? null });
        if (!facts.connectedServices) throw new Error('Expected the authoring Connected Services context');
        return <SessionAuthoringConnectedServicesField
            mixedLabel={props.mixedLabel} agentId="codex" agentIdentity={consumer} connectedAccounts={declarations}
            context={facts.connectedServices}
            {...(props.onSetup ? { setupAccounts: { value: props.setup, onChange: props.onSetup, agentTargetKey: 'agent:happier.agent.codex/codex' } }
                : { value: props.authored, onChange })} testID="authoring-auth" chipRenderContext={{ chipStyle: () => null, iconColor: '#000',
                showLabel: true, textStyle: null, countTextStyle: null, chipAnchorRef: { current: null }, popoverAnchorRef: { current: null } }} />;
    }
    const renderField = (authored: ConnectedServiceBindingsV2 | null | undefined, mixedLabel?: string, machineId: string | null = 'review-machine') => <Field
        mixedLabel={mixedLabel} authored={authored} machineId={machineId} />;
    const screen = await renderScreen(renderField(undefined), { wrapper });
    let picker: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        expect(screen.findHostByTestId('new-session-connected-services-auth-chip')?.props.dataSet?.authSource).toBe('connected');
        expect(onChange).not.toHaveBeenCalled();
        access.purposesDenied = true;
        await act(async () => { applyConnectedAccountCatalogSnapshot(scope, 'purposes', { status: 'unavailable', reason: 'forbidden' }, true); });
        expect(screen.findHostByTestId('new-session-connected-services-auth-chip')?.props.dataSet?.authSource).toBe('unknown');
        const content = screen.findByType(AgentInputContentPopover).props.content;
        if (typeof content !== 'function') throw new Error('Expected the shared Connected Services picker');
        picker = await renderScreen(content({ maxHeight: 420, requestClose() {} }), { wrapper });
        const rootStep = picker.findByType(SelectionList).props.rootStep;
        const options = rootStep.sections.flatMap((section: { options: readonly { id: string; selected?: boolean; onSelect?: () => void }[] }) => section.options);
        const connected = options.find((option: { id: string }) => option.id.endsWith(':profile:work'));
        if (!connected?.onSelect) throw new Error('Expected the actual Work account option');
        await vi.waitFor(async () => {
            const currentContent = screen.findByType(AgentInputContentPopover).props.content;
            await picker?.update(currentContent({ maxHeight: 420, requestClose() {} }));
            expect(picker?.getTextContent()).toContain('Team Codex');
        });
        await act(async () => { await connected.onSelect(); });
        expect(onChange.mock.calls.at(-1)?.[0]).toEqual({ v: 2, bindingsByServiceId: {
            [serviceKey]: { source: 'connected', selection: 'profile', profileId: 'work' },
        } });
        expect(screen.findHostByTestId('new-session-connected-services-auth-chip')?.props.dataSet?.authSource).toBe('connected');
        const authored = onChange.mock.calls.at(-1)?.[0];
        if (!authored) throw new Error('The pick must remain an explicit authored binding');
        onChange.mockClear();
        await screen.update(renderField(authored));
        expect(screen.getTextContent()).toContain(t('connectedServices.authChip.runsThrough', { source: 'Codex · Work account' }));
        await screen.update(renderField({ v: 2, bindingsByServiceId: {
            [serviceKey]: { source: 'connected', selection: 'profile', profileId: 'removed' },
        } }));
        expect(screen.getTextContent()).toContain(t('common.unavailable'));
        expect(screen.getTextContent()).not.toContain(t('connectedServices.authChip.runsThroughOwnSignIn'));
        expect(onChange).not.toHaveBeenCalled();
        await screen.update(renderField(undefined));
        expect(screen.findHostByTestId('new-session-connected-services-auth-chip')?.props.dataSet?.authSource).toBe('unknown');
        expect(onChange).not.toHaveBeenCalled();
        await screen.update(renderField(null));
        expect(screen.findHostByTestId('new-session-connected-services-auth-chip')?.props.dataSet?.authSource).toBe('native');
        expect(onChange).not.toHaveBeenCalled();

        // Several Sessions whose routes differ: the chip says Mixed and its popover chooses no row, whatever the lead's route.
        access.purposesDenied = false;
        await act(async () => { applyConnectedAccountCatalogSnapshot(scope, 'purposes', { status: 'ready', revision: 6, record: { key: 'purposes', value } }, true); });
        const chosenRows = async (mixedLabel?: string) => {
            await picker?.unmount();
            await screen.update(renderField(authored, mixedLabel));
            const content = screen.findByType(AgentInputContentPopover).props.content;
            if (typeof content !== 'function') throw new Error('Expected the shared Connected Services picker');
            picker = await renderScreen(content({ maxHeight: 420, requestClose() {} }), { wrapper });
            const options = picker.findByType(SelectionList).props.rootStep.sections
                .flatMap((section: { options: readonly { id: string; selected?: boolean }[] }) => section.options);
            expect(options.length).toBeGreaterThan(0);
            return options.filter((option: { selected?: boolean }) => option.selected === true).map((option: { id: string }) => option.id);
        };
        expect(await chosenRows()).not.toEqual([]);
        expect(await chosenRows('Mixed')).toEqual([]);
        expect(screen.getTextContent()).toContain('Mixed');

        // Generic discovery is Home-scoped: the Machine neither adds nor removes Team accounts.
        await picker.unmount();
        await screen.update(renderField(authored, undefined, null));
        const genericContent = screen.findByType(AgentInputContentPopover).props.content;
        picker = await renderScreen(genericContent({ maxHeight: 420, requestClose() {} }), { wrapper });
        expect(picker.getTextContent()).toContain('Team Codex');
        expect(discoverBodies.every(body => body.executionMachineId === undefined)).toBe(true);
        const genericOptions = picker.findByType(SelectionList).props.rootStep.sections
            .flatMap((section: { options: readonly { id: string }[] }) => section.options);
        expect(genericOptions.some((option: { id: string }) => option.id.endsWith(':profile:work'))).toBe(true);

        // A reusable Setup is started by other people too: it offers whoever starts it their own account, or the Team's,
        // and never this person's connected account, although that is what their own Session would use.
        await picker.unmount();
        const choices: SetupAccounts[] = [];
        const setup = (accounts: SetupAccounts) => <Field authored={undefined} setup={accounts} onSetup={next => { choices.push(next); }} />;
        await screen.update(setup(undefined));
        expect(screen.getTextContent()).toContain(t('connectedServices.authModal.requesterAccountTitle'));
        const setupContent = screen.findByType(AgentInputContentPopover).props.content;
        picker = await renderScreen(setupContent({ maxHeight: 420, requestClose() {} }), { wrapper });
        const optionsAt = (view: NonNullable<typeof picker>) => view.findByType(SelectionList).props.rootStep.sections
            .flatMap((section: { options: readonly { id: string; selected?: boolean; label: string; onSelect?: () => void }[] }) => section.options);
        const setupOptions = optionsAt(picker);
        const teamOptions = setupOptions.filter((option: { label: string }) => option.label.includes('Team Codex'));
        expect(teamOptions).toHaveLength(2);
        expect(setupOptions.map((option: { label: string }) => option.label)).toContain(t('connectedServices.authModal.requesterAccountTitle'));

        const agentTarget = { kind: 'agent', identity: consumer } as const;
        const key = 'agent:happier.agent.codex/codex';
        const purpose = { consumer, purpose: 'primary' };
        for (const [index, option] of teamOptions.entries()) {
            await act(async () => { await option.onSelect(); });
            const preset = LaunchProfileV2Schema.parse(JSON.parse(JSON.stringify({
                v: SESSION_PRESET_BODY_VERSION, id: 'team', name: 'Team', createdAt: 1, updatedAt: 1,
                connectedAccounts: choices.at(-1),
            })));
            const choice = preset.connectedAccounts?.[0]?.choice;
            const expected = option.id.includes('direct') ? direct : brokered;
            const launch = (offered: typeof resource.connectedServiceSelections) => projectSessionSpawnStartV1({ agentTarget }, {
                documents: { preset }, routingFor: candidate => candidate === key ? { target: agentTarget, key } : undefined,
                managed: {}, setupConnectedServiceFacts: { purposes: [{ purpose, service, teamResource: null, target: null }],
                    resources: [{ ...resource, connectedServiceSelections: offered }] },
            });
            expect.soft(launch(resource.connectedServiceSelections)).toMatchObject({ ok: true, input: {
                connectedServices: { bindingsByServiceId: { [serviceKey]: expected } },
                teamCredentialBindings: [{ resourceId: resource.id, deliveryMode: expected.deliveryMode }],
            } });
            expect.soft(launch(resource.connectedServiceSelections.filter(selection => selection.deliveryMode !== expected.deliveryMode)))
                .toMatchObject({ ok: false, refusal: { code: 'resource_unavailable', purpose } });
            // The setup may be shared, so it names no member's own account.
            expect.soft(choice).toEqual({ account: 'team', resourceId: resource.id, deliveryMode: expected.deliveryMode });
            await screen.update(setup(preset.connectedAccounts));
            const reopened = screen.findByType(AgentInputContentPopover).props.content;
            await picker.update(reopened({ maxHeight: 420, requestClose() {} }));
            expect.soft(optionsAt(picker).filter((entry: { selected?: boolean }) => entry.selected).map((entry: { id: string }) => entry.id))
                .toEqual([option.id]);
            expect(choices).toHaveLength(index + 1);
        }
        await screen.update(setup([{ purpose, choice: { account: 'team', resourceId: resource.id } }]));
        const legacyContent = screen.findByType(AgentInputContentPopover).props.content;
        await picker.update(legacyContent({ maxHeight: 420, requestClose() {} }));
        const legacySelected = optionsAt(picker).filter((entry: { selected?: boolean }) => entry.selected);
        expect(legacySelected.map((entry: { id: string }) => entry.id))
            .toEqual([teamOptions.find((option: { id: string }) => option.id.includes(':brokered:'))?.id]);
    } finally { await picker?.unmount(); await screen.unmount(); await close(); }
});

/** The editor's own set of controls over the exact computer's Codex, which is signed in there or not. */
async function openCodexControls(home: Awaited<ReturnType<typeof openAuthoringHome>>, native: 'signedIn' | 'signedOut',
    overrides: Readonly<{ facts?: Partial<SessionAuthoringControlFacts>; primaryTeamId?: string }> = {}) {
    const machineAgent = projectMachineAgent({ agentId: 'codex', title: 'Codex', checking: false, stale: false, job: null,
        connectedServices: projectMachineAgentConnectedServices({ agents: [{ agentId: 'codex', connectedAccounts: home.declarations }],
            profile: storage.getState().profile, accountTransport: 'advertised-v4',
            entries: getConnectedServiceRegistrySnapshot().entries, now: Date.now() }).codex,
        facts: { agentId: 'codex', title: 'Codex', installed: true, version: '1', latestVersion: '1', update: { supported: false, command: null },
            signIn: { status: native, loginSupport: 'login_terminal' }, platform: { supported: true },
            install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [] } });
    const target = { kind: 'agent', identity: consumer } as const;
    const facts: SessionAuthoringControlFacts = {
        agentTargets: [{ id: codexTargetKey, label: 'Codex', target, agentId: 'codex', connectedAccounts: home.declarations, machineAgent }],
        connectedServices: { serverId: home.connection.home.id, machineId: 'devbox', machineName: 'Devbox',
            sessionDefaults: { primaryTeamId: overrides.primaryTeamId ?? null } },
        ...overrides.facts,
    };
    const onChangeField = vi.fn();
    const controls = (connectedServices?: ConnectedServiceBindingsV2 | null) => <SessionAuthoringControls testIDPrefix="editor"
        fields={['connectedServices']} values={{ agentTarget: target, ...(connectedServices === undefined ? {} : { connectedServices }) }}
        facts={facts} onChangeField={onChangeField} />;
    const screen = await renderScreen(controls(), { wrapper: home.wrapper });
    return { screen, onChangeField, controls,
        source: () => screen.findHostByTestId('new-session-connected-services-auth-chip')?.props.dataSet?.authSource,
        offer: () => screen.findByTestId('new-session-agent-blocker.connected') };
}

it('offers the connected account in one press where the Agent is signed out on the computer', async () => {
    const home = await openAuthoringHome({ savedAccount: false, teamAccount: false });
    const { screen, onChangeField, controls, source, offer } = await openCodexControls(home, 'signedOut');
    try {
        await vi.waitFor(() => expect(offer()).not.toBeNull());
        expect(source()).toBe('native');
        expect(screen.getTextContent()).toContain(t('machineAgents.blockSignedOutShort', { agent: 'Codex' }));
        expect(screen.getTextContent()).toContain('Work account');
        expect(onChangeField).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('new-session-agent-blocker.connected');
        const picked = { v: 2 as const, bindingsByServiceId: { [serviceKey]: { source: 'connected' as const, selection: 'profile' as const, profileId: 'work' } } };
        expect(onChangeField.mock.calls).toEqual([['connectedServices', picked]]);
        await screen.update(controls(picked));
        expect(source()).toBe('connected');
        expect(offer()).toBeNull();
        expect(screen.getTextContent()).not.toContain(t('machineAgents.blockSignedOutShort', { agent: 'Codex' }));
        // Its own sign-in, chosen here, can't start either.
        await screen.update(controls(null));
        await vi.waitFor(() => expect(offer()).not.toBeNull());
    } finally { await screen.unmount(); await home.close(); }
});

it('opens the account list where several accounts could run the signed-out Agent', async () => {
    const home = await openAuthoringHome({ savedAccount: false });
    const { screen, onChangeField, offer } = await openCodexControls(home, 'signedOut');
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('projects.sources.chooseAccount')));
        expect(offer()).not.toBeNull();
        expect(screen.findByType(AgentInputContentPopover).props.open).toBe(false);
        await screen.pressByTestIdAsync('new-session-agent-blocker.connected');
        expect(screen.findByType(AgentInputContentPopover).props.open).toBe(true);
        expect(onChangeField).not.toHaveBeenCalled();
    } finally { await screen.unmount(); await home.close(); }
});

it.each([
    { name: 'the Agent is signed in there', native: 'signedIn' as const },
    { name: 'the saved account already runs it', native: 'signedOut' as const, savedAccount: true },
    { name: 'a workflow step only inherits its account', native: 'signedOut' as const, facts: { forWorkflowStep: true } },
])('offers no account where $name', async ({ native, savedAccount = false, facts }) => {
    const home = await openAuthoringHome({ savedAccount });
    const { screen, source, offer } = await openCodexControls(home, native, { facts });
    try {
        await vi.waitFor(() => expect(source()).toBe(savedAccount ? 'connected' : 'native'));
        expect(offer()).toBeNull();
        expect(screen.findByTestId('new-session-agent-blocker.action')).toBeNull();
    } finally { await screen.unmount(); await home.close(); }
});

it("shows the Team's default account that the start will use, and keeps a choice made here", async () => {
    const home = await openAuthoringHome({ savedAccount: false, teamDefaults: { connectedServicesByAgentTargetKey: { [codexTargetKey]: [{
        purpose: { consumer, purpose: 'primary' }, service, target: null,
        teamResource: { teamId: 'engineering', selection: { source: 'team_resource', resourceId: 'team-codex', deliveryMode: 'brokered' } },
    }] } } });
    const { screen, onChangeField, controls, source, offer } = await openCodexControls(home, 'signedOut', { primaryTeamId: 'engineering' });
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Team Codex'));
        expect(offer()).toBeNull();
        expect(onChangeField).not.toHaveBeenCalled();
        await screen.update(controls(null));
        expect(source()).toBe('native');
    } finally { await screen.unmount(); await home.close(); }
});
