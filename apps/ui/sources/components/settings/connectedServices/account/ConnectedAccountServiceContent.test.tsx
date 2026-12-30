import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { ConnectedServiceAuthGroupPolicyV2Schema} from '@happier-dev/protocol/connect/connected-service-schemas';
import { PluginConnectedAccountAuthenticationModeV2Schema } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { ConnectedAccountUiProjectionEntryV1Schema } from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { ConnectedAccountServiceContent } from './ConnectedAccountServiceContent';
import { QualifiedAccountDetailView } from './QualifiedAccountDetailView';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import type { UseQualifiedConnectedAccountGroupsResult } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountGroups';
import type { QualifiedConnectedAccountUiGroup } from '@/sync/domains/connectedServices/qualifiedConnectedAccountUiSource';
import { connectedEntitySubjectKeyV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { captureActiveServerAccountScopeCurrentness } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { installConnectedAccountDescriptorProjection } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import {
    advanceConnectedAccountDescriptorProjectionState,
    createConnectedAccountDescriptorProjectionLoadingState,
} from '@/sync/domains/connectedServices/connectedAccountDescriptorProjection';

const boundary = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), confirm: vi.fn(async () => true) }));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// These account journeys do not render Markdown; fail if the unavailable third-party export is used.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Unexpected streaming Markdown in account detail'); },
}));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    router: { push: boundary.push, replace: boundary.replace, canGoBack: () => false },
}).module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    spies: { confirm: boundary.confirm },
}).module);
// Keep HTTP clients, envelope preparation and domain owners real. The Home harness
// owns the network boundary and rejects any route this injected journey did not declare.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

afterEach(async () => { standardCleanup(); await homes.reset(); });

function renderContent(element: React.ReactElement) {
    return renderScreen(element, {
        wrapper: ({ children }) => <InjectedAuthProvider credentials={null}>{children}</InjectedAuthProvider>,
    });
}

const service = { pluginId: 'acme.accounts', localId: 'gateway' };
const account = QualifiedConnectedAccountProfileV4Schema.parse({
    ref: { service, accountId: 'work' }, status: 'connected', authenticationModeId: 'token',
    revisionSemantics: 'revisioned', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
    configurationReady: false, configurationRevision: null, scopes: [],
});

function makeGroup(): QualifiedConnectedAccountUiGroup {
    return {
        ref: { service, groupId: 'team' }, displayName: 'Team', activeAccountId: 'work',
        policy: ConnectedServiceAuthGroupPolicyV2Schema.parse({}), state: {},
        revision: { protocol: 'v4', incarnation: 'group-team', generation: 1, runtimeStateRevision: 1 },
        members: ['work', 'other'].map((accountId, priority) => ({
            ref: { service, accountId }, priority, enabled: true, state: {},
        })),
    };
}

function makeGroups(overrides: Partial<UseQualifiedConnectedAccountGroupsResult> = {}): UseQualifiedConnectedAccountGroupsResult {
    return {
        status: 'loaded', source: { protocol: 'v4' }, groups: [makeGroup()], error: null, observationError: null, mutating: false,
        refresh: async () => {}, refreshObservedGroup: async () => {}, create: async () => null, patch: async () => null, delete: async () => false,
        addMember: async () => null, patchMember: async () => null, removeMember: async () => null,
        setActiveAccount: async () => null, ...overrides,
    };
}
const modes = [{
    id: 'token', kind: 'manual', title: 'Token', outcomeReconciliation: 'none',
    fields: [{ id: 'token', title: 'Token', schema: { type: 'string', minLength: 1 }, secret: true }],
    configuration: { scope: 'account', changeBehavior: 'refresh', fields: [
        { id: 'organization', title: 'Organization', schema: { type: 'string' }, secret: false },
    ] },
}, {
    id: 'enterprise', kind: 'manual', title: 'Enterprise', outcomeReconciliation: 'none',
    fields: [{ id: 'token', title: 'Token', schema: { type: 'string', minLength: 1 }, secret: true }],
    configuration: { scope: 'service', changeBehavior: 'refresh', fields: [
        { id: 'organization', title: 'Organization', schema: { type: 'string' }, secret: false },
    ] },
}].map(mode => PluginConnectedAccountAuthenticationModeV2Schema.parse(mode));

describe('ConnectedAccountServiceContent focused ownership', () => {
    it('offers opt-in quota consent on a Connected Account whose service is not used by an Agent', async () => {
        const descriptor = ConnectedAccountUiProjectionEntryV1Schema.parse({
            id: service.localId, pluginId: service.pluginId, serviceId: service.localId,
            provenance: 'external', sourceKind: 'plugin', title: 'HTTP quota source',
            authentication: { defaultModeId: 'token', modes },
            capabilities: ['usage'], availability: { state: 'available', reason: 'enabled' }, diagnostics: [],
            accountStatusConsent: { notice: 'Read usage from the configured endpoint.', learnMoreUrl: 'https://quota.example.test/help' },
        });
        const loading = createConnectedAccountDescriptorProjectionLoadingState('quota-consent-test');
        installConnectedAccountDescriptorProjection(advanceConnectedAccountDescriptorProjectionState(loading,
            { kind: 'ready', descriptors: [descriptor], conflicts: [] }));
        try {
            const screen = await renderContent(<ConnectedAccountServiceContent isControllerCurrent={captureActiveServerAccountScopeCurrentness().isCurrent}
                title="Acme" service={service} focus={{ kind: 'account', accountId: 'work' }}
                modes={modes} accounts={[account]} busy={false} />);
            expect(screen.findByTestId('qualified-account-detail:usage-reads.switch')?.props.value).toBe(false);
        } finally {
            installConnectedAccountDescriptorProjection(loading);
        }
    });

    it('feeds held sign-in provenance and refresh time to the account detail without a credential read', async () => {
        const authenticationProvenance = { authenticatedAt: 1_000, machine: { serverId: 'home-a', machineId: 'machine-a' } };
        const held = { ...account, authenticationProvenance, lastRefreshSuccessAt: 2_000 };
        const screen = await renderContent(<ConnectedAccountServiceContent isControllerCurrent={captureActiveServerAccountScopeCurrentness().isCurrent}
            title="Acme" service={service} focus={{ kind: 'account', accountId: 'work' }}
            modes={modes} accounts={[held]} busy={false} />);
        const facts = screen.findByType(QualifiedAccountDetailView).props;
        expect(facts.authenticationProvenance).toBe(authenticationProvenance);
        expect(facts.lastRefreshSuccessAt).toBe(2_000);
        const old = await renderContent(<ConnectedAccountServiceContent isControllerCurrent={captureActiveServerAccountScopeCurrentness().isCurrent}
            title="Acme" service={service} focus={{ kind: 'account', accountId: 'work' }}
            modes={modes} accounts={[account]} busy={false} />);
        expect(old.findByType(QualifiedAccountDetailView).props.authenticationProvenance).toBeUndefined();
        expect(old.findByType(QualifiedAccountDetailView).props.lastRefreshSuccessAt).toBeUndefined();
    });

    beforeEach(() => {
        boundary.push.mockClear();
        boundary.replace.mockClear();
        boundary.confirm.mockReset().mockResolvedValue(true);
        resetServerFeaturesClientForTests();
        primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse({
            features: {
                connectedServices: { enabled: true, accountGroups: { enabled: true }, accountFallback: { enabled: true } },
                sessions: { usageLimitRecovery: { enabled: true } },
            },
        }) } });
    });
    it('prefills rename only with a saved user name, never a provider identity fallback', async () => {
        const onRenameAccount = vi.fn();
        const identified = { ...account, providerIdentity: { accountId: 'provider-account-42' } };
        const screen = await renderContent(<ConnectedAccountServiceContent isControllerCurrent={captureActiveServerAccountScopeCurrentness().isCurrent}
            title="Acme" service={service} focus={{ kind: 'account', accountId: 'work' }}
            modes={modes} accounts={[identified]} busy={false} onRenameAccount={onRenameAccount}
        />);
        await screen.pressByTestIdAsync('qualified-account-detail:action:edit-label');
        expect(screen.findHostByTestId('qualified-account-detail:rename:input')?.props.value).toBe('');

        const named = await renderContent(<ConnectedAccountServiceContent isControllerCurrent={captureActiveServerAccountScopeCurrentness().isCurrent}
            title="Acme" service={service} focus={{ kind: 'account', accountId: 'work' }}
            modes={modes} accounts={[identified]} busy={false} onRenameAccount={onRenameAccount}
            accountLabels={{ work: 'provider-account-42' }}
        />);
        await named.pressByTestIdAsync('qualified-account-detail:action:edit-label');
        expect(named.findHostByTestId('qualified-account-detail:rename:input')?.props.value).toBe('provider-account-42');
        expect(onRenameAccount).not.toHaveBeenCalled();
    });

    it.each([{ kind: 'account', accountId: 'work' }, { kind: 'newPool' }] as const)(
        'hides the provider name in the qualified credential surface $kind', async (focus) => {
            const previous = storage.getState().localSettings.hideConnectedAccountIdentities;
            storage.getState().applyLocalSettings({ hideConnectedAccountIdentities: true }, { source: 'ui' });
            try {
                const screen = await renderContent(<ConnectedAccountServiceContent
                    isControllerCurrent={captureActiveServerAccountScopeCurrentness().isCurrent}
                    title="Acme" service={service} focus={focus} modes={modes}
                    accounts={[{ ...account, displayName: 'Provider Person' }]} busy={false}
                    groups={makeGroups()} />);
                expect(screen.getTextContent()).toContain('connectedServicesCollection.accountLabel(service=Acme)');
                expect(screen.getTextContent()).not.toContain('Provider Person');
                await screen.unmount();
            } finally {
                storage.getState().applyLocalSettings({ hideConnectedAccountIdentities: previous }, { source: 'ui' });
            }
        },
    );

    it('keeps declared account and service configuration reachable from the Collection account detail', async () => {
        const onConfigureAccount = vi.fn();
        const onConfigureService = vi.fn();
        const screen = await renderContent(<ConnectedAccountServiceContent isControllerCurrent={captureActiveServerAccountScopeCurrentness().isCurrent}
            title="Acme" service={service} focus={{ kind: 'account', accountId: 'work' }}
            modes={modes} accounts={[account]} busy={false}
            onConfigureAccount={onConfigureAccount} onConfigureService={onConfigureService}
            serviceConfigurationStatusByModeId={{ enterprise: 'configurationRequired' }}
        />);
        await screen.pressByTestIdAsync('qualified-account-detail:configuration');
        expect(onConfigureAccount).toHaveBeenCalledWith(account.ref);
        await screen.pressByTestIdAsync('connected-service-configuration-settings:enterprise');
        expect(onConfigureService).toHaveBeenCalledWith('enterprise');
    });

    it('does not present an optional profile choice as blocked on a retained native import', async () => {
        const nativeImport = PluginConnectedAccountAuthenticationModeV2Schema.parse({
            id: 'native-import', kind: 'manual', credentialOrigin: 'native_import', fields: [], outcomeReconciliation: 'none',
            configuration: { scope: 'account', changeBehavior: 'reconnect', fields: [{
                id: 'legacyProfile', title: 'Happier profile', schema: { type: 'string' },
                required: false, secret: false, presentation: { hidden: true },
            }] },
        });
        const retained = { ...account, authenticationModeId: nativeImport.id };
        const onConfigureAccount = vi.fn();
        const screen = await renderContent(<ConnectedAccountServiceContent isControllerCurrent={captureActiveServerAccountScopeCurrentness().isCurrent}
            title="Acme" service={service} focus={{ kind: 'account', accountId: 'work' }}
            modes={[nativeImport]} accounts={[retained]} busy={false} onConfigureAccount={onConfigureAccount}
        />);
        const row = 'qualified-account-detail:configuration';
        expect(screen.findByTestId(row)).toBeTruthy();
        expect(screen.root.findAll(node => node.props.testID === row && node.props.detail !== undefined)).toHaveLength(0);
        await screen.pressByTestIdAsync(row);
        expect(onConfigureAccount).toHaveBeenCalledWith(retained.ref);
    });

    it.each([
        ['any service', service, 'connectedServicesSettings.signInRetired', 'connectedServicesSettings.signInRetiredNext', false],
        ['Gemini', { pluginId: 'happier.agent.gemini', localId: 'gemini-account' },
            'connectedServicesSettings.signInRetiredGemini', 'connectedServicesSettings.signInRetiredGeminiNext', true],
    ] as const)('says that a sign-in kept from an older version no longer works and what does instead (%s)', async (_name, retiredService, title, next, agent) => {
        // What a Home publishes for a kept sign-in whose method is gone: signed out, no method to run again.
        const retired = QualifiedConnectedAccountProfileV4Schema.parse({ ...account, ref: { service: retiredService, accountId: 'work' },
            status: 'needs_reauth', authenticationModeId: null });
        const onBeginReconnect = vi.fn();
        const onDisconnectAccount = vi.fn(async () => true);
        const screen = await renderContent(<ConnectedAccountServiceContent isControllerCurrent={captureActiveServerAccountScopeCurrentness().isCurrent}
            title="Acme" service={retiredService} focus={{ kind: 'account', accountId: 'work' }}
            modes={modes} accounts={[retired]} busy={false} onBeginReconnect={onBeginReconnect} onDisconnectAccount={onDisconnectAccount} />);
        const text = screen.getTextContent();
        expect(text).toContain(title);
        expect(text).toContain(next);
        expect(text).not.toContain('connectedServicesSettings.signedOut');
        expect(text).not.toContain('connectedServicesSettings.signInAgain');
        expect(text).not.toContain('connectedServicesSettings.detailSignInNeeded');
        expect(text).not.toContain('connectedServicesSettings.detailSignInTitle');
        const action = 'qualified-account-detail:signed-out-banner:sign-in-again';
        expect(screen.findHostByTestId(action)?.props.accessibilityLabel ?? text).toContain('connectedServicesSettings.signInRetiredAction');
        await screen.pressByTestIdAsync(action);
        expect(onBeginReconnect).toHaveBeenCalledWith(retired, 'reconnect');
        const agentLink = 'qualified-account-detail:signed-out-banner:agent';
        expect(screen.findHostByTestId(agentLink) !== null).toBe(agent);
        if (agent) {
            await screen.pressByTestIdAsync(agentLink);
            expect(boundary.push).toHaveBeenLastCalledWith('/(app)/settings/agents/antigravity?pluginId=happier.agent.antigravity');
        }
        await screen.pressByTestIdAsync('qualified-account-detail:action:disconnect');
        expect(onDisconnectAccount).toHaveBeenCalledWith(retired);
    });

    it('omits account configuration for an unfenced account', async () => {
        const onConfigureAccount = vi.fn();
        const screen = await renderContent(<ConnectedAccountServiceContent isControllerCurrent={captureActiveServerAccountScopeCurrentness().isCurrent}
            title="Acme" service={service} focus={{ kind: 'account', accountId: 'work' }}
            modes={modes} accounts={[{ ...account, revisionSemantics: 'legacy_unfenced', credentialRevision: null }]}
            busy onConfigureAccount={onConfigureAccount}
        />);
        expect(screen.findHostByTestId('qualified-account-detail:configuration')).toBeNull();
        expect(onConfigureAccount).not.toHaveBeenCalled();
    });

    it('reports a missing focused account instead of recreating the old per-service list', async () => {
        const screen = await renderContent(<ConnectedAccountServiceContent isControllerCurrent={captureActiveServerAccountScopeCurrentness().isCurrent}
            title="Acme" service={service} focus={{ kind: 'account', accountId: 'missing' }}
            modes={modes} accounts={[account]} busy={false}
        />);
        expect(screen.findHostByTestId('qualified-account-detail:missing')).toBeTruthy();
    });

    it('keeps a focused pool activation fenced behind the explicit cooldown override confirmation', async () => {
        const group = makeGroup();
        const cooldown = Object.assign(new Error('runtime cooldown'), { code: 'connect_group_profile_runtime_cooldown', resetAtMs: Date.now() + 10_000 });
        const setActiveAccount = vi.fn<UseQualifiedConnectedAccountGroupsResult['setActiveAccount']>()
            .mockRejectedValueOnce(cooldown).mockResolvedValueOnce({ applied: true });
        const screen = await renderContent(<ConnectedAccountServiceContent isControllerCurrent={captureActiveServerAccountScopeCurrentness().isCurrent}
            title="Acme" service={service} focus={{ kind: 'group', groupId: 'team' }}
            modes={modes} accounts={[account, { ...account, ref: { service, accountId: 'other' } }]}
            groups={makeGroups({ groups: [group], setActiveAccount })} busy={false}
            labelsByKey={{ [connectedEntitySubjectKeyV1({ kind: 'group', ...group.ref })]: 'Personal team' }}
        />);
        expect(screen.getTextContent()).toContain('Personal team');
        // Make active is the first action in the member's ⋯ menu.
        const member = screen.root.findAll((node) => node.props?.testID === 'connected-services-pool-detail:member:other'
            && typeof node.props?.onMakeActive === 'function')[0]!;
        await act(async () => { member.props.onMakeActive(); });
        await vi.waitFor(() => expect(setActiveAccount).toHaveBeenLastCalledWith({
            group, account: { service, accountId: 'other' }, overrideRuntimeCooldown: true,
        }));
        expect(boundary.confirm).toHaveBeenCalledOnce();
    });

    it('creates a pool from the real draft and threads the returned group through member writes', async () => {
        const created = { ...makeGroup(), activeAccountId: null, members: [] };
        const withMember = { ...created, members: makeGroup().members.slice(0, 1) };
        const create = vi.fn<UseQualifiedConnectedAccountGroupsResult['create']>().mockResolvedValue(created);
        const addMember = vi.fn<UseQualifiedConnectedAccountGroupsResult['addMember']>().mockResolvedValue(withMember);
        const screen = await renderContent(<ConnectedAccountServiceContent isControllerCurrent={captureActiveServerAccountScopeCurrentness().isCurrent}
            title="Acme" service={service} focus={{ kind: 'newPool' }} modes={modes} accounts={[account]}
            groups={makeGroups({ groups: [], create, addMember })} busy={false}
        />);
        await act(async () => screen.changeTextByTestId('connected-services-pool-draft:name:field', 'Team'));
        await screen.pressByTestIdAsync('connected-services-pool-draft:member:work');
        await screen.pressByTestIdAsync('connected-services-pool-draft:create');
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith(expect.objectContaining({
            params: expect.objectContaining({ groupId: 'team' }),
        })));
        expect(create).toHaveBeenCalledWith({ groupId: expect.any(String), displayName: 'Team' });
        expect(addMember).toHaveBeenCalledWith({ group: created, account: account.ref });
    });

    it('selects the exact deep-linked pool among other groups and leaves its deletion for the Collection', async () => {
        const group = makeGroup();
        const unrelated = { ...makeGroup(), ref: { service, groupId: 'unrelated' }, displayName: 'Unrelated pool' };
        const deleteGroup = vi.fn<UseQualifiedConnectedAccountGroupsResult['delete']>().mockResolvedValue({ applied: true, metadataCleanup: { status: 'complete' } });
        const screen = await renderContent(<ConnectedAccountServiceContent isControllerCurrent={captureActiveServerAccountScopeCurrentness().isCurrent}
            title="Acme" service={service} focus={{ kind: 'group', groupId: 'team' }}
            modes={modes} accounts={[account]} groups={makeGroups({ groups: [unrelated, group], delete: deleteGroup })} busy={false}
        />);
        await screen.pressByTestIdAsync('connected-services-pool-detail:delete');
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith({ pathname: '/(app)/settings/connected-services', params: {} }));
        expect(deleteGroup).toHaveBeenCalledWith(group);
    });

    it('fails pool creation closed when the server has not enabled account groups', async () => {
        primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse() } });
        const screen = await renderContent(<ConnectedAccountServiceContent isControllerCurrent={captureActiveServerAccountScopeCurrentness().isCurrent}
            title="Acme" service={service} focus={{ kind: 'newPool' }} modes={modes} accounts={[account]}
            groups={makeGroups()} busy={false}
        />);
        expect(screen.findHostByTestId('connected-services-pool-draft:unavailable')).toBeTruthy();
        expect(screen.findHostByTestId('connected-services-pool-draft:create')).toBeNull();
    });
});
