import * as React from 'react';
import { act } from 'react-test-renderer';
import type { HomeSettingEntryV1 } from '@happier-dev/protocol/home/governance';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
    homeGovernanceProjectionFixture,
    homeReachabilityFixture,
    homeSettingEntryFixture,
    homeSettingsProjectionFixture,
} from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { createCommittedFiberRenderCounter, readTestRendererRoot } from '@/dev/testkit/performance/committedFiberCounts';
import { installBrowserClipboardBoundary } from '@/dev/testkit/harness/browserClipboardBoundary';
import { reportPopoverContentLayout, withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { teamCapabilitiesFixture, teamPolicyFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { REMOTE_HOST_ROWS_ROUTE_V1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { buildSettingHref } from '@/components/settings/catalog/settingDeclarations';
import { TEAM_AUTHENTICATION_SETTINGS } from '../../teams/identity/teamAuthenticationSettings';
import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

const workosClientId = (overrides?: Partial<HomeSettingEntryV1>) => homeSettingEntryFixture('WORKOS_CLIENT_ID', {
    apply: 'restart',
    declaration: { type: 'string', section: 'policies', group: 'workos' },
    applied: { value: null, pending: false },
    ...overrides,
});
const workosApiKey = (overrides?: Partial<HomeSettingEntryV1>) => homeSettingEntryFixture('WORKOS_API_KEY', {
    apply: 'restart',
    secretSet: false,
    declaration: { type: 'string', section: 'policies', group: 'workos' },
    applied: { value: null, pending: false },
    ...overrides,
});

const githubEntry = (key: string, overrides?: Partial<HomeSettingEntryV1>) => homeSettingEntryFixture(key, {
    apply: 'restart',
    declaration: { type: key === 'GITHUB_REDIRECT_URL' ? 'url' : 'string', section: 'policies', group: 'github' },
    applied: { value: null, pending: false },
    ...overrides,
});
const githubEntries = (callback?: Partial<HomeSettingEntryV1>) => [
    githubEntry('GITHUB_CLIENT_ID', { value: 'Iv1.client', source: 'home' }),
    githubEntry('GITHUB_CLIENT_SECRET', { secretSet: true, source: 'home' }),
    githubEntry('GITHUB_REDIRECT_URL', callback),
];

const routeParams = vi.hoisted(() => ({ value: {} as Record<string, string> }));
// Opening an external page is the OS/browser boundary.
const openExternalUrlMock = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@/utils/url/openExternalUrl', () => ({ openExternalUrl: openExternalUrlMock }));
const routerPush = vi.hoisted(() => vi.fn());
const routerReplace = vi.hoisted(() => vi.fn());
installSettingsViewCommonModuleMocks({
    storage: 'real',
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({ confirmResult: true, renderCustomModals: true }).module;
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ params: () => routeParams.value, navigation: { setOptions: () => undefined }, router: { push: routerPush, replace: routerReplace, dismissTo: vi.fn() } }).module;
    },
});
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { CertificateSpecimen } = await import('@/components/dev/homeSignIn/CertificateSpecimen');
const { HomeAdministrationSignInProvidersScreen } = await import('./HomeAdministrationSignInProvidersScreen');
const { TeamAuthenticationSettingsScreen } = await import('../../teams/identity/TeamAuthenticationSettingsScreen');
const { TeamIdentityProviderSetupScreen } = await import('../../teams/identity/TeamIdentityProviderSetupScreen');
const { IdentityConnectionDetailScreen } = await import('../../teams/identity/IdentityConnectionDetailScreen');
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');
const { resetHomeGovernanceEngineForTests } = await import('@/sync/engine/home/governance/homeGovernanceEngine');
const { resetHomeGovernanceSnapshotsForTests } = await import('@/sync/store/home/governance/homeGovernanceSnapshots');
const { resetHomeSettingsEngineForTests } = await import('@/sync/engine/home/governance/homeSettingsEngine');
const { resetHomeSettingsSnapshotsForTests } = await import('@/sync/store/home/governance/homeSettingsSnapshots');
const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { resetRemoteHostCatalogEngineForTests } = await import('@/sync/engine/settings/remoteHostCatalogEngine');
const { resetRemoteHostCatalogSnapshotsForTests } = await import('@/sync/store/settings/remoteHostCatalogSnapshot');
const { storage } = await import('@/sync/domains/state/storage');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { Modal, ModalProvider } = await import('@/modal');
let restorePopoverGlobals: (() => void) | undefined;

beforeEach(async () => {
    standardCleanup();
    routeParams.value = {};
    routerPush.mockReset();
    routerReplace.mockReset();
    resetTeamsSnapshotsForTests();
    resetTeamsDirectoryEngineForTests();
    resetTeamActionClientForTests();
    resetHomeGovernanceEngineForTests();
    resetHomeGovernanceSnapshotsForTests();
    resetHomeSettingsEngineForTests();
    resetHomeSettingsSnapshotsForTests();
    resetServerFeaturesClientForTests();
    resetRemoteHostCatalogEngineForTests();
    resetRemoteHostCatalogSnapshotsForTests();
    await harness.reset();
    // The real menu needs the browser frame/window boundary; leave selection,
    // availability and the scoped Action path running inside the process.
    restorePopoverGlobals = withPopoverWebGlobals();
});
afterEach(async () => {
    await act(async () => { Modal.hideAll(); });
    standardCleanup();
    storage.getState().clearProfileScope();
    publishAppliedActiveServerRuntimeAvailability(false);
    restorePopoverGlobals?.();
    restorePopoverGlobals = undefined;
});

describe('Sign-in providers page', () => {
    const companyConnection = (teamId: string | null) => ({
        v: 1, id: 'company-connection', teamId,
        provider: { id: 'company-provider', kind: 'workos_sso', displayName: 'Acme' },
        externalReference: { v: 1, kind: 'workos_sso', organizationId: null, connectionId: null },
        settings: { v: 1, kind: 'workos_sso' }, enabled: false, firstEnabledAt: null,
        revision: 1, state: 'setting_up', lastObservation: null, lastSuccessfulTest: null,
        allowedActions: [`${teamId === null ? 'home' : 'teams'}.identity.workos.adminPortalLink.create`], createdAt: 1, updatedAt: 1,
    });
    const companyChoice = (owner: 'home' | 'team') => ({
        v: 1, providerKind: 'workos_sso', providerId: null, displayName: null, owner,
        availability: { status: 'available', setupChoice: { kind: 'create_managed', actionId: `${owner === 'home' ? 'home' : 'teams'}.identity.workos.connection.create` } },
    });

    it('opens a Home company connection and offers WorkOS setup from the existing provider collection', async () => {
        const serverId = await harness.addHome({ name: 'Company Home', serverUrl: 'https://company-home.example', accountId: 'owner-1' });
        harness.answer(serverId, '/v1/home/governance/get', { body: homeGovernanceProjectionFixture() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture() });
        harness.answer(serverId, '/v1/identity/providers/list', { body: { items: [], unreadableCount: 0 } });
        harness.answer(serverId, '/v1/home/identity/connections/list', { body: { items: [companyConnection(null)], eligibleProviders: [companyChoice('home')] } });
        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-identity-connection:company-connection')).not.toBeNull());
        await act(async () => { screen.pressByTestId('home-identity-connection:company-connection'); });
        expect(routerPush).toHaveBeenLastCalledWith(`/settings/home/${serverId}/sign-in-providers/connections/company-connection`);
        await act(async () => { screen.pressByTestId('home-identity-provider-add'); });
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('home-eligible-provider:workos')).not.toBeNull());
        await act(async () => { reportPopoverContentLayout(screen.tree, { width: 320, height: 180 }); });
        await act(async () => { screen.pressByTestId('home-eligible-provider:workos'); });
        expect(routerPush).toHaveBeenLastCalledWith(`/settings/home/${serverId}/sign-in-providers/connections/new`);
        expect(harness.requestsFor('/v1/home/identity/workos/connection/create')).toHaveLength(0);
    });

    it('navigates Team WorkOS creation to the same named setup and creates nothing until the portal opens', async () => {
        const serverId = await harness.addHome({ name: 'Company Home', serverUrl: 'https://company-team.example', accountId: 'owner-1', teamsEnabled: true });
        harness.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageAuthentication: true }) }) });
        harness.answer(serverId, '/v1/teams/identity/connections/list', { body: {
            items: [], eligibleProviders: [companyChoice('team')], memberSignInUrl: null,
            admissionModeApplicability: { v: 1, modes: { invite_only: { status: 'available' }, provisioned: { status: 'unavailable', reason: 'directory_source_required' }, jit: { status: 'unavailable', reason: 'team_connection_required' } } },
        } });
        harness.answer(serverId, '/v1/teams/identity/workos/connection/create', { body: { connection: companyConnection('team-1') } });
        harness.answer(serverId, '/v1/teams/identity/workos/admin-portal-link/create', { body: { url: 'https://portal.workos.example/setup' } });
        openExternalUrlMock.mockClear();
        const screen = await renderScreen(<TeamAuthenticationSettingsScreen serverId={serverId} teamId="team-1" />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('team-authentication-add-connection')).not.toBeNull());
        await act(async () => { screen.pressByTestId('team-authentication-add-connection'); });
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('team-eligible-provider:workos_sso')).not.toBeNull());
        await act(async () => { reportPopoverContentLayout(screen.tree, { width: 320, height: 180 }); });
        await act(async () => { screen.pressByTestId('team-eligible-provider:workos_sso'); });
        expect(routerPush).toHaveBeenLastCalledWith(`/settings/teams/${serverId}/team-1/authentication/new?kind=workos_sso`);
        expect(harness.requestsFor('/v1/teams/identity/workos/connection/create')).toHaveLength(0);
        await screen.update(<TeamIdentityProviderSetupScreen serverId={serverId} teamId="team-1" providerKind="workos_sso" />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('identity-workos-company-name')?.props.editable).toBe(true));
        await act(async () => { screen.changeTextByTestId('identity-workos-company-name', 'Acme'); });
        await screen.pressByTestIdAsync('identity-workos-create');
        await waitForHomeGovernance(() => expect(routerReplace).toHaveBeenCalledWith(`/settings/teams/${serverId}/team-1/authentication/company-connection`));
        expect(harness.requestsFor('/v1/teams/identity/workos/connection/create').map((request) => request.input)).toEqual([{ v: 1, teamId: 'team-1', displayName: 'Acme' }]);
        // The one submit is opening the portal: the draft and its portal link are made together.
        expect(harness.requestsFor('/v1/teams/identity/workos/admin-portal-link/create').map((request) => request.input))
            .toEqual([{ v: 1, teamId: 'team-1', connectionId: 'company-connection', intent: 'sso' }]);
        expect(openExternalUrlMock).toHaveBeenCalledWith('https://portal.workos.example/setup');
    });

    it('explains why WorkOS cannot be set up instead of offering a form that cannot succeed', async () => {
        const serverId = await harness.addHome({ name: 'Company Home', serverUrl: 'https://company-team-blocked.example', accountId: 'owner-1', teamsEnabled: true });
        harness.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageAuthentication: true }) }) });
        harness.answer(serverId, '/v1/teams/identity/connections/list', { body: {
            items: [],
            eligibleProviders: [{ ...companyChoice('team'), availability: { status: 'unavailable', code: 'workos_platform_unavailable' } }],
            memberSignInUrl: null,
            admissionModeApplicability: { v: 1, modes: { invite_only: { status: 'available' }, provisioned: { status: 'unavailable', reason: 'directory_source_required' }, jit: { status: 'unavailable', reason: 'team_connection_required' } } },
        } });
        const screen = await renderScreen(<TeamIdentityProviderSetupScreen serverId={serverId} teamId="team-1" providerKind="workos_sso" />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('identity-workos-unavailable')).not.toBeNull());
        expect(screen.findByTestId('identity-workos-company-name')).toBeNull();
        expect(screen.findByTestId('identity-workos-create')).toBeNull();
        expect(harness.requestsFor('/v1/teams/identity/workos/connection/create')).toHaveLength(0);
    });

    it('keeps WorkOS setup available while the managed-provider read is unavailable, without admitting OIDC creation', async () => {
        const serverId = await harness.addHome({ name: 'Company Home', serverUrl: 'https://company-home-read-failure.example', accountId: 'owner-1' });
        harness.answer(serverId, '/v1/home/governance/get', { body: homeGovernanceProjectionFixture() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture() });
        harness.answer(serverId, '/v1/identity/providers/list', { status: 503, body: { error: 'unavailable' } });
        harness.answer(serverId, '/v1/home/identity/connections/list', { body: { items: [companyConnection(null)], eligibleProviders: [companyChoice('home')] } });
        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-identity-providers-unavailable')).not.toBeNull());
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-identity-connection:company-connection')).not.toBeNull());
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('home-identity-provider-add')?.props.accessibilityState).toMatchObject({ disabled: false }));
        await act(async () => { screen.pressByTestId('home-identity-provider-add'); });
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('home-eligible-provider:oidc')).not.toBeNull());
        await act(async () => { reportPopoverContentLayout(screen.tree, { width: 320, height: 180 }); });
        await act(async () => { screen.pressByTestId('home-eligible-provider:oidc'); });
        expect(routerPush).not.toHaveBeenCalled();
        await act(async () => { screen.pressByTestId('home-eligible-provider:workos'); });
        expect(routerPush).toHaveBeenLastCalledWith(`/settings/home/${serverId}/sign-in-providers/connections/new`);
    });

    it('says a failed Home read once per section, as a read, without repeating it in child rows', async () => {
        const serverId = await harness.addHome({ name: 'Company Home', serverUrl: 'https://company-home-outage.example', accountId: 'owner-1' });
        harness.answer(serverId, '/v1/home/governance/get', { body: homeGovernanceProjectionFixture() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture() });
        harness.answer(serverId, '/v1/identity/providers/list', { status: 503, body: { error: 'unavailable' } });
        harness.answer(serverId, '/v1/home/identity/connections/list', { status: 503, body: { error: 'unavailable' } });
        harness.answer(serverId, '/v1/identity/github-apps/list', { status: 503, body: { error: 'unavailable' } });
        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-identity-providers-unavailable')).not.toBeNull());
        await waitForHomeGovernance(() => expect(screen.findByTestId('managed-github-apps-unavailable')).not.toBeNull());
        const text = screen.getTextContent();
        expect(text).toContain('identityAdministration.companySignInReadFailed');
        expect(text).toContain('identityAdministration.githubAppsReadFailed');
        // A read is never presented as a change that did not go through.
        expect(text).not.toContain('identityAdministration.error');
        // The section already says its read failed: its connection rows do not say it again.
        expect(screen.findByTestId('home-workos-connections-unavailable')).toBeNull();
        expect(screen.findByTestId('home-identity-providers-unavailable-retry')).not.toBeNull();
    });

    it.each([
        { endpoint: 'managed provider', providerStatus: 403, connectionStatus: 200, testID: 'home-identity-providers-unavailable', message: 'homeGovernance.forbiddenBody' },
        { endpoint: 'WorkOS connection', providerStatus: 200, connectionStatus: 403, testID: 'home-workos-connections-unavailable', message: 'homeGovernance.forbiddenBody' },
    ])('presents the $endpoint access refusal once and without Retry', async ({ providerStatus, connectionStatus, testID, message }) => {
        const serverId = await harness.addHome({ name: 'Company Home', serverUrl: 'https://company-home-denied.example', accountId: 'admin-1' });
        harness.answer(serverId, '/v1/home/governance/get', { body: homeGovernanceProjectionFixture() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture() });
        harness.answer(serverId, '/v1/identity/providers/list', { status: providerStatus,
            body: providerStatus === 403 ? { error: 'identity_provider_forbidden' } : { items: [], unreadableCount: 0 } });
        harness.answer(serverId, '/v1/home/identity/connections/list', { status: connectionStatus,
            body: connectionStatus === 403 ? { error: 'home_forbidden' } : { items: [], eligibleProviders: [] } });
        harness.answer(serverId, '/v1/identity/github-apps/list', { body: { items: [], unreadableCount: 0 } });

        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(testID)).not.toBeNull());
        expect(screen.getTextContent().split(message)).toHaveLength(2);
        expect(screen.findByTestId(`${testID}-retry`)).toBeNull();
    });

    it('shows current Team accepted-sign-in policy on the shared active connection and opens its existing owner', async () => {
        const serverId = await harness.addHome({ name: 'Company Home', serverUrl: 'https://company-team-policy.example', accountId: 'owner-1', teamsEnabled: true });
        const team = teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageAuthentication: true }), policy: teamPolicyFixture({
            authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'team_connection', connectionId: 'company-connection' }, { kind: 'home_method', methodId: 'github' }] },
        }) });
        harness.answer(serverId, '/v1/teams/get', { body: team });
        harness.answer(serverId, '/v1/teams/identity/connections/list', { body: {
            items: [{ ...companyConnection('team-1'), enabled: true, firstEnabledAt: 1, state: 'connected', externalReference: { v: 1, kind: 'workos_sso', organizationId: 'org_acme', connectionId: 'conn_acme' } }],
            eligibleProviders: [], memberSignInUrl: null,
            admissionModeApplicability: { v: 1, modes: { invite_only: { status: 'available' }, provisioned: { status: 'unavailable', reason: 'directory_source_required' }, jit: { status: 'unavailable', reason: 'team_connection_required' } } },
        } });
        const screen = await renderScreen(<IdentityConnectionDetailScreen serverId={serverId} teamId="team-1" connectionId="company-connection" />);
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('identity-workos-current-connection')).not.toBeNull());
        expect(screen.findHostByTestId('identity-workos-required-for-team')).not.toBeNull();
        expect(screen.getTextContent()).toContain('common.yes');
        expect(screen.getTextContent()).not.toContain('identityAdministration.homeWorkosCompanyName');
        await screen.pressByTestIdAsync('identity-workos-required-for-team');
        expect(routerPush).toHaveBeenLastCalledWith(buildSettingHref(`/settings/teams/${serverId}/team-1/authentication`, TEAM_AUTHENTICATION_SETTINGS.settings.acceptedMethods));

        harness.answer(serverId, '/v1/teams/get', { body: { ...team, policy: teamPolicyFixture() } });
        await act(async () => { publishHomeAccountChange(serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1]); });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('common.no'));
        harness.answer(serverId, '/v1/teams/get', { body: { ...team, policy: teamPolicyFixture({ authenticationPolicyStatus: 'repair_required' }) } });
        await act(async () => { publishHomeAccountChange(serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1]); });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('teams.authentication.policy.repairRequired'));
    });

    it('lists what the deployment provides beside the Home\'s own providers, with the key that sets it', async () => {
        const serverId = await harness.addHome({ name: 'Acme Home', serverUrl: 'https://acme-home.example', accountId: 'owner-1' });
        harness.answer(serverId, '/v1/home/governance/get', {
            body: homeGovernanceProjectionFixture({
                identityServices: {
                    workos: 'partially_configured',
                    privateIdentityNetworkAllowed: false,
                    teamProviderKinds: ['oidc'],
                    deploymentOidcProviders: [
                        { id: 'acme-sso', displayName: 'Acme SSO', sourceKey: 'AUTH_PROVIDERS_CONFIG_PATH' },
                    ],
                },
            }),
        });
        harness.answer(serverId, '/v1/home/settings/get', {
            body: homeSettingsProjectionFixture({
                entries: [
                    workosApiKey({ source: 'deployment', fixed: true, secretSet: true }),
                    workosClientId(),
                    homeSettingEntryFixture('HAPPIER_FEATURE_AUTH_MANAGED_IDENTITY__PRIVATE_NETWORK_ENABLED', { source: 'deployment', fixed: true }),
                ],
            }),
        });

        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);

        await waitForHomeGovernance(() => expect(screen.findByTestId('home-sign-in-deployment-oidc:acme-sso')).not.toBeNull());
        expect(screen.getTextContent()).toContain('Acme SSO');
        // Read-only and from the deployment, without its env key as body copy (DR-17).
        expect(screen.getTextContent()).toContain('homeGovernance.signInProviders.fromDeploymentReadOnly');
        expect(screen.getTextContent()).not.toContain('AUTH_PROVIDERS_CONFIG_PATH');
        // WorkOS is a sign-in platform, never a row of the OIDC list; the deployment locks per key.
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-sign-in-platform:workos')).not.toBeNull());
        expect(screen.findByTestId('home-sign-in-workos')).toBeNull();
        expect(screen.getTextContent()).not.toContain('WORKOS_API_KEY, WORKOS_CLIENT_ID');
        expect(screen.findByTestId('home-sign-in-private-endpoints-unavailable.fixed-key:0')).not.toBeNull();
        expect(screen.findByTestId('home-sign-in-providers-owners-only')).toBeNull();
    });

    it('shows already-authorised sign-in facts to an admin without requesting managed providers or offering mutations', async () => {
        const serverId = await harness.addHome({ name: 'Acme Home', serverUrl: 'https://acme-home-admin.example', accountId: 'admin-1' });
        const projection = homeGovernanceProjectionFixture();
        projection.viewer = { ...projection.viewer, homeRole: 'admin' };
        projection.capabilities = { ...projection.capabilities, manageAuthentication: false };
        projection.identityServices = {
            workos: 'partially_configured', privateIdentityNetworkAllowed: true, teamProviderKinds: ['oidc'],
            deploymentOidcProviders: [{ id: 'acme-sso', displayName: 'Acme SSO', sourceKey: 'AUTH_PROVIDERS_CONFIG_PATH' }],
        };
        harness.answer(serverId, '/v1/home/governance/get', { body: projection });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture() });

        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);

        await waitForHomeGovernance(() => expect(screen.findByTestId('home-sign-in-providers-owners-only')).not.toBeNull());
        expect(screen.findByTestId('home-sign-in-deployment-oidc:acme-sso')).not.toBeNull();
        expect(screen.findByTestId('home-identity-provider-add')).toBeNull();
        expect(screen.findByTestId('home-policy-team-jit')).not.toBeNull();
        expect(screen.findHostByTestId('home-policy-team-jit')?.props.accessibilityState).toMatchObject({ disabled: true });
        expect(harness.requestsFor('/v1/identity/providers/list')).toHaveLength(0);
        expect(harness.requestsFor('/v1/identity/github-apps/list')).toHaveLength(0);
        expect(screen.findByTestId('home-policy-identity-network-mode:public_only')).not.toBeNull();
        expect(screen.findHostByTestId('home-policy-identity-network-mode:public_only')?.props.accessibilityState).toMatchObject({ disabled: true });
        expect(screen.findByTestId('home-policy-identity-network-save')).toBeNull();
    });

    it.each([true, false])('leads from the Team sign-in rules to the Home’s Teams only for a viewer who has that page (%s)', async (manageAllTeams) => {
        const serverId = await harness.addHome({ name: 'Acme Home', serverUrl: `https://acme-home-teams-${manageAllTeams}.example`, accountId: 'admin-1' });
        const projection = homeGovernanceProjectionFixture();
        projection.capabilities = { ...projection.capabilities, manageAuthentication: false, manageAllTeams };
        projection.identityServices = { workos: 'configured', privateIdentityNetworkAllowed: false, teamProviderKinds: ['oidc'], deploymentOidcProviders: [] };
        harness.answer(serverId, '/v1/home/governance/get', { body: projection });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture() });

        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);

        await waitForHomeGovernance(() => expect(screen.findByTestId('home-policy-team-jit')).not.toBeNull());
        if (!manageAllTeams) { expect(screen.findByTestId('home-policy-team-providers-teams')).toBeNull(); return; }
        await screen.pressByTestIdAsync('home-policy-team-providers-teams');
        expect(routerPush).toHaveBeenCalledWith(`/settings/home/${serverId}/teams`);
    });

    it('edits WorkOS in place: nothing is written until Save, then one write carries the field and the secret', async () => {
        const serverId = await harness.addHome({ name: 'Acme Home', serverUrl: 'https://acme-home-workos.example', accountId: 'owner-1' });
        // The executor consumes the real active Account and applied-runtime owners. With no
        // pending change it must not demand that Account's remote-host catalog at all.
        storage.getState().activateProfileScope({ serverId, accountId: 'owner-1' });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        harness.answer(serverId, REMOTE_HOST_ROWS_ROUTE_V1, { body: {
            status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, hosts: [] } },
        } });
        harness.answer(serverId, '/v1/home/governance/get', { body: homeGovernanceProjectionFixture() });
        harness.answer(serverId, '/v1/home/settings/get', {
            body: homeSettingsProjectionFixture({ revision: 4, entries: [workosApiKey(), workosClientId()] }),
        });
        harness.answer(serverId, '/v1/home/settings/set', {
            body: homeSettingsProjectionFixture({
                revision: 5,
                entries: [
                    workosApiKey({ secretSet: true, source: 'home', applied: { value: null, pending: true } }),
                    workosClientId({ value: 'client_01', source: 'home', applied: { value: null, pending: true } }),
                ],
            }),
        });

        const screen = await renderScreen(<ModalProvider><HomeAdministrationSignInProvidersScreen serverId={serverId} /></ModalProvider>);
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-sign-in-platform:workos')).not.toBeNull());
        expect(screen.getTextContent()).toContain('homeGovernance.signInProviders.notSetWorkos');

        await act(async () => { screen.pressByTestId('home-sign-in-platform:workos.header'); });
        await act(async () => {
            screen.findByTestId('home-sign-in-platform-setting:WORKOS_CLIENT_ID.input')?.props.onChangeText('client_01');
        });
        await act(async () => { screen.findByTestId('home-sign-in-platform-setting:WORKOS_CLIENT_ID.input')?.props.onBlur?.(); });
        // An unset key is an open masked field, never a "Set" step before it (lab `hcSignin-RN`).
        expect(screen.findByTestId('home-sign-in-platform-setting:WORKOS_API_KEY-set')).toBeNull();
        // Each key says where its value comes from and what happens to it.
        expect(screen.getTextContent()).toContain('homeGovernance.signInProviders.workosClientIdHint');
        expect(screen.getTextContent()).toContain('homeGovernance.signInProviders.secretHintUnset');
        await act(async () => {
            screen.findByTestId('home-sign-in-platform-setting:WORKOS_API_KEY-input')?.props.onChangeText('sk_test_1');
        });
        // Leaving a field never writes; only the row's Save does.
        expect(harness.requestsFor('/v1/home/settings/set')).toHaveLength(0);
        expect(harness.requestsFor(REMOTE_HOST_ROWS_ROUTE_V1)).toHaveLength(0);
        expect(screen.findByTestId('home-sign-in-platform-setting:WORKOS_API_KEY-save')).toBeNull();

        const { runGuardedNavigation } = await import('@/utils/navigation/runGuardedNavigation');
        const { Modal } = await import('@/modal');
        const leave = vi.fn();
        const alert = vi.mocked(Modal.alert).mockImplementationOnce((_title, _message, buttons) => {
            buttons?.find((button) => button.style === 'cancel')?.onPress?.();
        });
        await act(async () => { await runGuardedNavigation(leave); });
        expect(leave).not.toHaveBeenCalled();
        expect(alert).toHaveBeenCalled();

        await act(async () => { screen.pressByTestId('home-sign-in-platform:workos.save'); });
        // Replacing a secret asks the owner first; the write waits for that answer.
        await waitForHomeGovernance(() => expect(screen.findByTestId('actions.confirmation-review.decision-approve')).not.toBeNull());
        expect(harness.requestsFor('/v1/home/settings/set')).toHaveLength(0);
        await screen.pressByTestIdAsync('actions.confirmation-review.decision-approve');

        await waitForHomeGovernance(() => {
            expect(harness.requestsFor('/v1/home/settings/set').map((request) => request.input)).toEqual([{
                expectedRevision: 4,
                values: { WORKOS_CLIENT_ID: 'client_01' },
                secrets: { WORKOS_API_KEY: { replace: 'sk_test_1' } },
            }]);
            expect(screen.getTextContent()).toContain('homeSettings.row.appliesAfterRestart');
            expect(screen.getTextContent()).not.toContain('homeGovernance.signInProviders.pendingSummaryWorkos');
            expect(screen.findByTestId('home-runtime-pending-restart')).not.toBeNull();
        });
        await waitForHomeGovernance(() => expect(harness.requestsFor(REMOTE_HOST_ROWS_ROUTE_V1)).toHaveLength(1));
        await act(async () => { await runGuardedNavigation(leave); });
        expect(leave).toHaveBeenCalledOnce();
    });

    it('discards all unsaved edits on the page with one decision and no writes', async () => {
        const serverId = await harness.addHome({ name: 'Acme', serverUrl: 'https://acme-draft.example', accountId: 'owner-1' });
        const projection = homeGovernanceProjectionFixture({
            identityServices: {
                workos: 'configured', privateIdentityNetworkAllowed: true, teamProviderKinds: ['github_app_identity'],
            },
        });
        projection.policy = {
            ...projection.policy,
            teamProviders: {
                status: 'narrowed',
                policy: { v: 1, allowedTeamProviderKinds: ['github_app_identity'], teamJitAllowed: false, approvedGitHubEnterpriseOrigins: [] },
            },
        };
        harness.answer(serverId, '/v1/home/governance/get', { body: projection });
        harness.answer(serverId, '/v1/home/settings/get', {
            body: homeSettingsProjectionFixture({ entries: [...githubEntries(), workosApiKey(), workosClientId()] }),
        });
        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-sign-in-platform:workos.header')).not.toBeNull());
        await screen.pressByTestIdAsync('home-sign-in-platform:github.header');
        await screen.pressByTestIdAsync('home-sign-in-platform:workos.header');
        await screen.pressByTestIdAsync('home-policy-identity-network-mode:private_allowlist');
        const fields = {
            'home-sign-in-platform-setting:GITHUB_CLIENT_ID.input': 'changed-github-id',
            'home-sign-in-platform-setting:WORKOS_CLIENT_ID.input': 'changed-workos-id',
            'home-policy-identity-network-hostnames': 'idp.corp.example',
            'home-policy-team-provider-origins': 'https://github.corp.example',
        };
        await act(async () => {
            for (const [id, value] of Object.entries(fields)) screen.changeTextByTestId(id, value);
        });
        const { runGuardedNavigation } = await import('@/utils/navigation/runGuardedNavigation');
        const { Modal } = await import('@/modal');
        const alert = vi.mocked(Modal.alert);
        alert.mockClear();
        alert.mockImplementationOnce((_title, _message, buttons) => {
            buttons?.find((button) => button.style === 'destructive')?.onPress?.();
        });
        const leave = vi.fn();
        await act(async () => { await runGuardedNavigation(leave); });
        expect(alert).toHaveBeenCalledOnce();
        expect(leave).toHaveBeenCalledOnce();
        for (const [id, value] of Object.entries(fields)) {
            expect(screen.findByTestId(id)?.props.value).not.toBe(value);
        }
        expect(harness.requestsFor('/v1/home/settings/set')).toHaveLength(0);
        expect(harness.requestsFor('/v1/home/policy/set')).toHaveLength(0);
    });

    it('says at the top of the page that the last start ignored a sign-in setting, and leads to its row', async () => {
        const serverId = await harness.addHome({ name: 'Acme Home', serverUrl: 'https://acme-home-ignored.example', accountId: 'owner-1' });
        harness.answer(serverId, '/v1/home/governance/get', { body: homeGovernanceProjectionFixture() });
        harness.answer(serverId, '/v1/home/settings/get', {
            body: homeSettingsProjectionFixture({
                entries: [
                    workosApiKey({ secretSet: true, source: 'home', applied: { value: null, pending: false, ignoredReason: 'secret_unreadable' } }),
                    workosClientId({ value: 'client_01', source: 'home' }),
                ],
            }),
        });

        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-sign-in-ignored')).not.toBeNull());
        await act(async () => { screen.pressByTestId('home-sign-in-ignored.action'); });
        expect(routerPush).toHaveBeenLastCalledWith(`/settings/home/${serverId}/sign-in-providers?setting=${encodeURIComponent(
            'homeAdministration.signInProviders.workos',
        )}`);
    });

    it('shows no ignored notice while every sign-in setting was applied', async () => {
        const serverId = await harness.addHome({ name: 'Acme Home', serverUrl: 'https://acme-home-applied.example', accountId: 'owner-1' });
        harness.answer(serverId, '/v1/home/governance/get', { body: homeGovernanceProjectionFixture() });
        harness.answer(serverId, '/v1/home/settings/get', {
            body: homeSettingsProjectionFixture({ entries: [workosApiKey({ secretSet: true, source: 'home' }), workosClientId({ value: 'client_01', source: 'home' })] }),
        });

        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-sign-in-platform:workos')).not.toBeNull());
        expect(screen.findByTestId('home-sign-in-ignored')).toBeNull();
    });

    it('locks per key: a deployment-set API key is read-only while the client ID stays editable', async () => {
        const serverId = await harness.addHome({ name: 'Acme Home', serverUrl: 'https://acme-home-locked.example', accountId: 'owner-1' });
        harness.answer(serverId, '/v1/home/governance/get', { body: homeGovernanceProjectionFixture() });
        harness.answer(serverId, '/v1/home/settings/get', {
            body: homeSettingsProjectionFixture({
                entries: [
                    workosApiKey({ source: 'deployment', fixed: true, secretSet: true }),
                    workosClientId({ value: 'client_01', source: 'home' }),
                ],
            }),
        });

        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-sign-in-platform:workos')).not.toBeNull());
        expect(screen.getTextContent()).toContain('homeGovernance.signInProviders.readyPartlyLocked');
        await act(async () => { screen.pressByTestId('home-sign-in-platform:workos.header'); });

        expect(screen.findByTestId('home-sign-in-platform-setting:WORKOS_CLIENT_ID.input')).not.toBeNull();
        expect(screen.findByTestId('home-sign-in-platform-setting:WORKOS_API_KEY.fixed-key:0')).not.toBeNull();
        expect(screen.findByTestId('home-sign-in-platform-setting:WORKOS_API_KEY-replace')).toBeNull();
        expect(screen.findByTestId('home-sign-in-platform-setting:WORKOS_API_KEY-input')).toBeNull();
    });

    // TH-OWNER-UI-1123 (owner 2026-11-23): the GitHub row offers the address this Home's callback answers at.
    describe.each(['AUTH_GITHUB_ALLOWED_USERS', 'AUTH_GITHUB_ALLOWED_ORGS'])('GitHub access list %s', (key) => {
        const card = 'home-sign-in-platform:github';
        const disclosure = `${card}.access.header`;
        const list = `home-sign-in-platform-setting:${key}.list`;

        async function openList(savedValues?: string[]) {
            const serverId = await harness.addHome({ name: 'Acme Home', serverUrl: 'https://acme-github-list.example', accountId: 'owner-1' });
            harness.answer(serverId, '/v1/home/governance/get', { body: homeGovernanceProjectionFixture() });
            const entries = [
                ...githubEntries(),
                githubEntry(key, {
                    value: ['first-entry'], source: 'home',
                    declaration: { type: 'list', section: 'policies', group: 'oauth' },
                }),
            ];
            harness.answer(serverId, '/v1/home/settings/get', {
                body: homeSettingsProjectionFixture({ revision: 4, entries }),
            });
            harness.answer(serverId, '/v1/home/settings/set', {
                body: homeSettingsProjectionFixture({
                    revision: 5,
                    entries: entries.map(entry => savedValues && entry.key === key ? { ...entry, value: savedValues } : entry),
                }),
            });
            const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${card}.header`)).not.toBeNull());
            await screen.pressByTestIdAsync(`${card}.header`);
            await screen.pressByTestIdAsync(disclosure);
            expect(screen.findByTestId(`${list}.item.0`)?.props.value).toBe('first-entry');
            return screen;
        }

        it('keeps in-progress input and shows the staged entries on reopening before Save', async () => {
            const screen = await openList();
            await screen.pressByTestIdAsync(`${list}.add`);
            expect(screen.findByTestId(`${list}.item.1`)?.props.value).toBe('');
            await act(async () => { screen.changeTextByTestId(`${list}.item.1`, '   sec'); });
            expect(screen.findByTestId(`${list}.item.1`)?.props.value).toBe('   sec');
            await act(async () => { screen.changeTextByTestId(`${list}.item.1`, 'second-entry'); });
            await screen.pressByTestIdAsync(disclosure);
            expect(screen.findByTestId(`${list}.item.0`)).toBeNull();
            await screen.pressByTestIdAsync(disclosure);
            const shown = [0, 1].map((index) => screen.findByTestId(`${list}.item.${index}`)?.props.value);
            expect(shown).toEqual(['first-entry', 'second-entry']);
            await screen.pressByTestIdAsync(`${card}.save`);
            await waitForHomeGovernance(() => {
                expect(harness.requestsFor('/v1/home/settings/set').map((request) => request.input)).toEqual([
                    { expectedRevision: 4, values: { [key]: shown } },
                ]);
            });
        });

        it('shows the saved list and clears the duplicate warning after Save', async () => {
            const saved = ['first-entry', 'second-entry'];
            const screen = await openList(saved);
            await screen.pressByTestIdAsync(`${list}.add`);
            await act(async () => { screen.changeTextByTestId(`${list}.item.1`, 'second-entry'); });
            await screen.pressByTestIdAsync(`${list}.add`);
            await act(async () => {
                screen.changeTextByTestId(`${list}.item.2`, 'first-entry');
                screen.findByTestId(`${list}.item.2`)?.props.onBlur?.();
            });
            expect(screen.findByTestId(`${list}.item.2.error`)).not.toBeNull();

            await screen.pressByTestIdAsync(`${card}.save`);
            await waitForHomeGovernance(() => {
                expect(harness.requestsFor('/v1/home/settings/set').map((request) => request.input)).toEqual([
                    { expectedRevision: 4, values: { [key]: saved } },
                ]);
                expect([0, 1, 2].map((index) => screen.findByTestId(`${list}.item.${index}`)?.props.value))
                    .toEqual(['first-entry', 'second-entry', undefined]);
                expect(screen.findByTestId(`${list}.item.2.error`)).toBeNull();
            });
        });

        it('discards the open list edits on Cancel and excludes them from the next Save', async () => {
            const screen = await openList();
            await screen.pressByTestIdAsync(`${list}.add`);
            await act(async () => { screen.changeTextByTestId(`${list}.item.1`, 'canceled-entry'); });
            await screen.pressByTestIdAsync(`${card}.cancel`);
            expect(harness.requestsFor('/v1/home/settings/set')).toHaveLength(0);
            expect(screen.findByTestId(`${list}.item.0`)?.props.value).toBe('first-entry');
            expect(screen.findByTestId(`${list}.item.1`)?.props.value).toBeUndefined();
            await screen.pressByTestIdAsync(`${list}.add`);
            await act(async () => { screen.changeTextByTestId(`${list}.item.1`, 'next-entry'); });
            const shown = [0, 1].map((index) => screen.findByTestId(`${list}.item.${index}`)?.props.value);
            expect(shown).toEqual(['first-entry', 'next-entry']);
            await screen.pressByTestIdAsync(`${card}.save`);
            await waitForHomeGovernance(() => {
                expect(harness.requestsFor('/v1/home/settings/set').map((request) => request.input)).toEqual([
                    { expectedRevision: 4, values: { [key]: shown } },
                ]);
            });
        });
    });

    describe('GitHub callback address', () => {
        const CALLBACK_ROW = 'home-sign-in-platform-setting:GITHUB_REDIRECT_URL';
        async function openGithub(entries: HomeSettingEntryV1[], viewer: 'owner' | 'admin' = 'owner') {
            const serverId = await harness.addHome({ name: 'Acme Home', serverUrl: `https://acme-home-callback-${viewer}-${entries.length}.example`, accountId: `${viewer}-1` });
            const projection = homeGovernanceProjectionFixture();
            if (viewer === 'admin') {
                projection.viewer = { ...projection.viewer, homeRole: 'admin' };
                projection.capabilities = { ...projection.capabilities, manageAuthentication: false, manageHomeSettings: false };
            }
            harness.answer(serverId, '/v1/home/governance/get', { body: projection });
            const settings = homeSettingsProjectionFixture({ entries, githubOAuthCallbackUrl: 'https://acme.example.test/v1/oauth/github/callback' });
            harness.answer(serverId, '/v1/home/settings/get', { body: settings });
            const writes: string[] = [];
            installBrowserClipboardBoundary(async (text) => { writes.push(text); });
            const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
            await waitForHomeGovernance(() => expect(screen.findByTestId('home-sign-in-platform:github')).not.toBeNull());
            await act(async () => { screen.pressByTestId('home-sign-in-platform:github.header'); });
            return { screen, writes, expected: settings.githubOAuthCallbackUrl! };
        }

        it('offers the Home\'s own callback address with Copy when none is saved', async () => {
            const { screen, writes, expected } = await openGithub(githubEntries());
            expect(screen.findByTestId(`${CALLBACK_ROW}.input`)?.props.placeholder).toBe(expected);
            expect(screen.getTextContent()).toContain('homeGovernance.signInProviders.callbackAddressSuggestedHint');
            await screen.pressByTestIdAsync(`${CALLBACK_ROW}.copy`);
            expect(writes).toEqual([expected]);
        });

        it('copies the saved callback address when the owner has set one', async () => {
            const saved = 'https://login.acme.example.test/v1/oauth/github/callback';
            const { screen, writes } = await openGithub(githubEntries({ value: saved, source: 'home' }));
            expect(screen.getTextContent()).toContain('homeGovernance.signInProviders.callbackAddressHint');
            await screen.pressByTestIdAsync(`${CALLBACK_ROW}.copy`);
            expect(writes).toEqual([saved]);
        });

        it('shows an admin the suggested address as a fact they can copy', async () => {
            const { screen, writes, expected } = await openGithub(githubEntries(), 'admin');
            expect(screen.findByTestId(`${CALLBACK_ROW}.input`)).toBeNull();
            // The address is one value (drawn on the web as a head run and a whole tail run around its ellipsis).
            const textOf = (node: unknown): string => typeof node === 'string' ? node
                : ((node as { children?: unknown[] } | null)?.children ?? []).map(textOf).join('');
            expect(textOf(screen.findHostByTestId(`${CALLBACK_ROW}.value`))).toBe(expected);
            await screen.pressByTestIdAsync(`${CALLBACK_ROW}.copy`);
            expect(writes).toEqual([expected]);
        });
    });

    it('shows an admin the platforms as facts, without fields or Save', async () => {
        const serverId = await harness.addHome({ name: 'Acme Home', serverUrl: 'https://acme-home-platform-admin.example', accountId: 'admin-1' });
        const projection = homeGovernanceProjectionFixture();
        projection.viewer = { ...projection.viewer, homeRole: 'admin' };
        projection.capabilities = { ...projection.capabilities, manageAuthentication: false, manageHomeSettings: false };
        harness.answer(serverId, '/v1/home/governance/get', { body: projection });
        harness.answer(serverId, '/v1/home/settings/get', {
            body: homeSettingsProjectionFixture({ entries: [workosApiKey({ secretSet: true, source: 'home' }), workosClientId()] }),
        });

        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-sign-in-platform:workos')).not.toBeNull());
        await act(async () => { screen.pressByTestId('home-sign-in-platform:workos.header'); });

        expect(screen.findByTestId('home-sign-in-platform-setting:WORKOS_CLIENT_ID')).not.toBeNull();
        expect(screen.findByTestId('home-sign-in-platform-setting:WORKOS_CLIENT_ID.input')).toBeNull();
        expect(screen.findByTestId('home-sign-in-platform-setting:WORKOS_API_KEY-replace')).toBeNull();
        expect(screen.findByTestId('home-sign-in-platform:workos.save')).toBeNull();
    });
});

describe('Certificate on Sign-in platforms', () => {
    const MTLS = 'HAPPIER_FEATURE_AUTH_MTLS__';
    const certificateEntries = (overrides: Readonly<Record<string, Partial<HomeSettingEntryV1>>> = {}) => Object.entries({
        [`${MTLS}IDENTITY_SOURCE`]: { value: 'san_email', source: 'home', declaration: { type: 'enum', section: 'features', group: 'mtls', bounds: { values: ['san_email', 'fingerprint'] } } },
        [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: false, declaration: { type: 'boolean', section: 'features', group: 'mtls' } },
        [`${MTLS}AUTO_PROVISION`]: { value: false, declaration: { type: 'boolean', section: 'features', group: 'mtls' } },
        HAPPIER_SERVER_TRUST_PROXY: { apply: 'restart', applied: { value: null, pending: false }, declaration: { type: 'string', section: 'server' } },
    } satisfies Record<string, Partial<HomeSettingEntryV1>>).map(([key, base]) => homeSettingEntryFixture(key, { ...base, ...overrides[key] } as Partial<HomeSettingEntryV1>));
    const governanceWithCertificate = () => {
        const projection = homeGovernanceProjectionFixture();
        projection.authenticationOptions = {
            ...projection.authenticationOptions,
            methods: [...projection.authenticationOptions.methods, { id: 'mtls', actions: [{ id: 'login', enabled: false, mode: 'either' }] }],
        };
        return projection;
    };
    const ROW = 'home-sign-in-platform:certificate';
    const PROXIES = `${ROW}.section:gateway.body.proxies`;

    it('describes automatic sign-in when no specific method is set', async () => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-automatic-preference.example', accountId: 'owner-1' });
        const { HOME_AUTOMATIC_SIGN_IN_KEYS } = await import('@happier-dev/protocol/serverConfig/homeSettingsOwnership');
        const entries = [
            ...certificateEntries(),
            homeSettingEntryFixture(HOME_AUTOMATIC_SIGN_IN_KEYS.enabled, { value: true, declaration: { type: 'boolean', section: 'policies' } }),
            homeSettingEntryFixture(HOME_AUTOMATIC_SIGN_IN_KEYS.providerId, { value: '', declaration: { type: 'string', section: 'policies' } }),
        ];
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ entries }) });
        routeParams.value = { setting: 'homeAdministration.signInProviders.certificateOpening' };

        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.section:opening.body.automatic`)).not.toBeNull());
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.openingImplicitBody');
        await screen.pressByTestIdAsync(`${ROW}.section:opening.header`);
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.automaticWhenOnlyChoice');
    });


    it.each([
        { preferred: 'mtls', effective: 'mtls', explanation: 'openingOnBody', showsDecision: false },
        { preferred: 'mtls', effective: null, explanation: null, showsDecision: true },
        { preferred: 'mtls', effective: undefined, explanation: 'openingOnBody', showsDecision: false },
        { preferred: 'github', effective: 'github', explanation: 'openingOtherBody', showsDecision: false },
        { preferred: 'github', effective: null, explanation: 'openingOtherBody', showsDecision: true },
    ])('describes automatic sign-in when $preferred is preferred and the decision is $effective', async ({
        preferred, effective, explanation, showsDecision,
    }) => {
        const serverId = await harness.addHome({
            name: 'Harbor', serverUrl: 'https://harbor-automatic-preview.example',
            serverIdentityId: 'srv_harbor_automatic', accountId: 'owner-1',
        });
        const { HOME_AUTOMATIC_SIGN_IN_KEYS } = await import('@happier-dev/protocol/serverConfig/homeSettingsOwnership');
        const entries = [
            ...certificateEntries(),
            homeSettingEntryFixture(HOME_AUTOMATIC_SIGN_IN_KEYS.enabled, { value: true, declaration: { type: 'boolean', section: 'policies' } }),
            homeSettingEntryFixture(HOME_AUTOMATIC_SIGN_IN_KEYS.providerId, { value: preferred, declaration: { type: 'string', section: 'policies' } }),
        ];
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ entries }) });
        const selected = effective ? { methodId: effective, action: 'login', mode: 'keyed' } : null;
        harness.answer(serverId, '/v1/auth/entry', effective === undefined
            ? { status: 503, body: { error: 'unavailable' } }
            : { body: {
                v: 1, state: 'ready', scope: { kind: 'home' },
                actions: selected ? [{ ...selected, kind: 'authenticate', origin: 'home', presentation: { displayName: effective } }] : [],
                autoRedirect: selected,
            } });
        routeParams.value = { setting: 'homeAdministration.signInProviders.certificateOpening' };

        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        const opening = `${ROW}.section:opening.body`;
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId(`${opening}.automatic-switch`)?.props.value).toBe(preferred === 'mtls');
        });
        if (showsDecision) {
            await waitForHomeGovernance(() => {
                expect(screen.getTextContent()).toContain('homeGovernance.certificate.openingEffective');
                expect(screen.getTextContent()).toContain('homeGovernance.certificate.showAllWays');
            });
        }
        await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/auth/entry')).toHaveLength(1));
        await act(async () => {});
        const text = screen.getTextContent();
        if (explanation) expect(text).toContain(`homeGovernance.certificate.${explanation}`);
        else expect(text).not.toContain('homeGovernance.certificate.openingOnBody');
        expect(text.includes('homeGovernance.certificate.openingEffective')).toBe(showsDecision);
    });

    it.each([
        { provider: 'mtls', enabled: false, writable: true },
        { provider: 'mtls', enabled: true, writable: true },
        { provider: 'github', enabled: false, writable: false },
    ])('honors a deployment-fixed automatic provider ($provider, enabled $enabled)', async ({ provider, enabled, writable }) => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-automatic-fixed.example', accountId: 'owner-1' });
        const { HOME_AUTOMATIC_SIGN_IN_KEYS: keys } = await import('@happier-dev/protocol/serverConfig/homeSettingsOwnership');
        const entries = (automatic: boolean) => [
            ...certificateEntries(),
            homeSettingEntryFixture(keys.enabled, { value: automatic, source: 'home', declaration: { type: 'boolean', section: 'policies' } }),
            homeSettingEntryFixture(keys.providerId, {
                value: provider, source: 'deployment', fixed: true, declaration: { type: 'string', section: 'policies' },
            }),
        ];
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ revision: 7, entries: entries(enabled) }) });
        harness.answer(serverId, '/v1/home/settings/set', { body: homeSettingsProjectionFixture({ revision: 8, entries: entries(!enabled) }) });
        routeParams.value = { setting: 'homeAdministration.signInProviders.certificateOpening' };

        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        const control = () => screen.findByTestId(`${ROW}.section:opening.body.automatic-switch`);
        await waitForHomeGovernance(() => expect(control()).not.toBeNull());
        expect(control()?.props.disabled).toBe(!writable);
        expect(control()?.props.value).toBe(enabled);
        if (!writable) return;

        await act(async () => { control()?.props.onValueChange(!enabled); });
        expect(control()?.props.value).toBe(!enabled);
        await screen.pressByTestIdAsync(`${ROW}.save`);
        await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/home/settings/set').map(({ input }) => input)).toEqual([
            { expectedRevision: 7, values: { [keys.enabled]: !enabled } },
        ]));
    });

    it('opens the Certificate card at the setting a search or link asks for', async () => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate-anchor.example', accountId: 'owner-1' });
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ entries: certificateEntries() }) });
        routeParams.value = { setting: 'homeAdministration.signInProviders.certificateRecognise' };

        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.section:recognise.body.source:fingerprint`)).not.toBeNull());
        expect(screen.findByTestId(`${PROXIES}.add`)).toBeNull();
    });

    it('shows the saved domain restriction after switching from email to UPN', async () => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate-upn.example', accountId: 'owner-1' });
        const source = `${MTLS}IDENTITY_SOURCE`;
        const entries = [
            ...certificateEntries({
                [source]: { declaration: { type: 'enum', section: 'features', group: 'mtls', bounds: { values: ['san_email', 'san_upn'] } } },
            }),
            homeSettingEntryFixture(`${MTLS}ALLOWED_EMAIL_DOMAINS`, {
                value: 'staff.example.test',
                source: 'home',
                declaration: { type: 'string', section: 'features', group: 'mtls' },
            } as Partial<HomeSettingEntryV1>),
        ];
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ revision: 7, entries }) });
        harness.answer(serverId, '/v1/home/settings/set', { body: homeSettingsProjectionFixture({ revision: 8, entries }) });
        routeParams.value = { setting: 'homeAdministration.signInProviders.certificateRecognise' };

        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        const recognise = `${ROW}.section:recognise.body`;
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${recognise}.domains.add`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${recognise}.source:san_upn`);
        expect(screen.findByTestId(`${recognise}.domains.add`)).not.toBeNull();
        expect(screen.findByTestId(`${recognise}.email-warning`)).toBeNull();

        await screen.pressByTestIdAsync(`${ROW}.save`);
        await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/home/settings/set').map(request => request.input)).toEqual([
            { expectedRevision: 7, values: { [source]: 'san_upn' } },
        ]));
    });

    it('keeps the original certificate revision when a refresh adopts a newer setting while editing', async () => {
        const accountId = 'owner-1';
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate-conflict.example', accountId });
        const identitySource = `${MTLS}IDENTITY_SOURCE`;
        const settingsPath = '/v1/home/settings/get';
        const savePath = '/v1/home/settings/set';
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, settingsPath, { body: homeSettingsProjectionFixture({ revision: 7, entries: certificateEntries() }) });
        harness.answer(serverId, savePath, { status: 409, body: { error: 'home_settings_revision_conflict' } });
        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.body.source:fingerprint`);

        const { refreshHomeSettings } = await import('@/sync/engine/home/governance/homeSettingsEngine');
        const { getHomeSettingsSnapshot } = await import('@/sync/store/home/governance/homeSettingsSnapshots');
        const scope = { serverId, accountId };
        harness.answer(serverId, settingsPath, { body: homeSettingsProjectionFixture({
            revision: 8,
            entries: certificateEntries({ [identitySource]: { value: 'fingerprint' } }),
        }) });
        await act(async () => { await refreshHomeSettings(scope); });
        expect(getHomeSettingsSnapshot(scope)?.settings?.revision).toBe(8);

        await screen.pressByTestIdAsync(`${ROW}.save`);
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(savePath).map(({ input }) => input)).toEqual([
                { expectedRevision: 7, values: { [identitySource]: 'fingerprint' } },
            ]);
            expect(screen.getTextContent()).toContain('homeSettings.page.conflictBody');
            expect(screen.getTextContent()).toContain('homeGovernance.certificate.notSavedFooter');
        });

        await screen.pressByTestIdAsync(`${ROW}.cancel`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.body.source:san_email`);
        harness.answer(serverId, savePath, { body: homeSettingsProjectionFixture({ revision: 9, entries: certificateEntries() }) });
        await screen.pressByTestIdAsync(`${ROW}.save`);
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(savePath).at(-1)?.input).toEqual({ expectedRevision: 8, values: { [identitySource]: 'san_email' } });
            expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.notSavedFooter');
        });
    });

    it('reviews a changed certificate mapping, keeps the edits on Back, and commits only after confirmation', async () => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate-remap.example', accountId: 'owner-1' });
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ revision: 7, entries: certificateEntries() }) });
        const confirmation = 'a'.repeat(64);
        const settingsPath = '/v1/home/settings/set';
        const draftValues = { [`${MTLS}IDENTITY_SOURCE`]: 'fingerprint' };
        const initialAttempt = { expectedRevision: 7, values: draftValues };
        const review = (blocked: boolean, laterPage = false) => ({
            status: 409,
            body: {
                error: 'home_mtls_mapping_review',
                confirmation: blocked ? null : confirmation,
                impact: {
                    counts: { automatic: blocked ? 0 : 2, needsAttention: blocked ? 1 : 0, blocked: 0 },
                    items: [{
                        accountId: laterPage ? 'member-2' : 'member-1',
                        displayName: laterPage ? 'Jordan Reed' : 'Maya Chen',
                        status: blocked ? 'needs_attention' : 'automatic',
                        reason: blocked ? 'relink_required' : null,
                    }],
                    nextCursor: blocked || laterPage ? null : 'member-1',
                },
            },
        });
        harness.answer(serverId, settingsPath, review(true));

        const screen = await renderScreen(<ModalProvider><HomeAdministrationSignInProvidersScreen serverId={serverId} /></ModalProvider>);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.body.source:fingerprint`);
        expect(harness.requestsFor(settingsPath)).toHaveLength(0);

        await screen.pressByTestIdAsync(`${ROW}.save`);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Maya Chen'));
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.mappingReview.relinkFingerprint');
        // It names the new rule and only the groups with someone in them.
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.identityFingerprint');
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.mappingReview.untilThen');
        expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.mappingReview.blocked');
        expect(screen.findHostByTestId('home-certificate-mapping-review-confirm')?.props.accessibilityState).toMatchObject({ disabled: true });
        await screen.pressByTestIdAsync('home-certificate-mapping-review-back');
        expect(screen.getTextContent()).not.toContain('Maya Chen');
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.notSavedFooter');
        expect(harness.requestsFor(settingsPath).map(({ input }) => input)).toEqual([initialAttempt]);

        harness.answer(serverId, settingsPath, { select: (input) => {
            if (input && typeof input === 'object' && 'mtlsMappingCursor' in input && input.mtlsMappingCursor === 'member-1') return review(false, true);
            if (!input || typeof input !== 'object' || !('mtlsMappingConfirmation' in input) || input.mtlsMappingConfirmation !== confirmation) return review(false);
            return { body: homeSettingsProjectionFixture({ revision: 8, entries: certificateEntries({
                [`${MTLS}IDENTITY_SOURCE`]: { value: 'fingerprint' },
            }) }) };
        } });
        await screen.pressByTestIdAsync(`${ROW}.save`);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Maya Chen'));
        expect(harness.requestsFor(settingsPath).map(({ input }) => input)).toEqual([initialAttempt, initialAttempt]);
        await screen.pressByTestIdAsync('home-certificate-mapping-review-load-more');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Jordan Reed'));
        expect(screen.getTextContent()).toContain('Maya Chen');
        await screen.pressByTestIdAsync('home-certificate-mapping-review-confirm');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.notSavedFooter'));
        expect(screen.getTextContent()).not.toContain('Maya Chen');
        expect(harness.requestsFor(settingsPath).map(({ input }) => input)).toEqual([
            initialAttempt,
            initialAttempt,
            { ...initialAttempt, mtlsMappingCursor: 'member-1' },
            { ...initialAttempt, mtlsMappingConfirmation: confirmation },
        ]);
        expect(harness.requestsFor('/v1/home/governance/set')).toHaveLength(0);
    });

    it('reveals more affected people from the current review before applying it', async () => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate-page.example', accountId: 'owner-1' });
        const settingsPath = '/v1/home/settings/set';
        const source = `${MTLS}IDENTITY_SOURCE`;
        const confirmation = 'a'.repeat(64);
        const items = Array.from({ length: 51 }, (_, index) => ({
            accountId: `member-${index}`, displayName: `Person ${index}`, status: 'automatic', reason: null,
        }));
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ revision: 7, entries: certificateEntries() }) });
        harness.answer(serverId, settingsPath, { select: (input) => {
            if (input && typeof input === 'object' && 'mtlsMappingConfirmation' in input) {
                return { body: homeSettingsProjectionFixture({ revision: 8, entries: certificateEntries({ [source]: { value: 'fingerprint' } }) }) };
            }
            return { status: 409, body: {
                error: 'home_mtls_mapping_review', confirmation,
                impact: { counts: { automatic: items.length, needsAttention: 0, blocked: 0 }, items, nextCursor: null },
            } };
        } });
        const screen = await renderScreen(<ModalProvider><HomeAdministrationSignInProvidersScreen serverId={serverId} /></ModalProvider>);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.body.source:fingerprint`);
        await screen.pressByTestIdAsync(`${ROW}.save`);

        const review = 'home-certificate-mapping-review';
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${review}-person:member-49`)).not.toBeNull());
        expect(screen.findByTestId(`${review}-person:member-50`)).toBeNull();
        await screen.pressByTestIdAsync(`${review}-load-more`);
        expect(screen.findByTestId(`${review}-person:member-50`)).not.toBeNull();
        expect(harness.requestsFor(settingsPath)).toHaveLength(1);
        await screen.pressByTestIdAsync(`${review}-confirm`);
        await waitForHomeGovernance(() => expect(harness.requestsFor(settingsPath).map(({ input }) => input)).toEqual([
            { expectedRevision: 7, values: { [source]: 'fingerprint' } },
            { expectedRevision: 7, values: { [source]: 'fingerprint' }, mtlsMappingConfirmation: confirmation },
        ]));
    });

    describe('confirming how people are recognised', () => {
        const SOURCE = `${MTLS}IDENTITY_SOURCE`;
        const FORMAT = `${MTLS}FORWARDED_FORMAT`;
        const PAGE = 'home-certificate-page:recognise';
        const settingsPath = '/v1/home/settings/set';
        const unrecorded = { value: 'san_email', source: 'default' } as const;
        const locked = { value: 'san_email', source: 'deployment', fixed: true } as const;
        const lockedFormat = { value: 'nginx_escaped_pem', source: 'deployment', fixed: true } as const;
        const entriesWith = (source: Partial<HomeSettingEntryV1>, autoProvision = true, format: Partial<HomeSettingEntryV1> = {}) => [
            ...certificateEntries({ [SOURCE]: source, [`${MTLS}AUTO_PROVISION`]: { value: autoProvision, source: 'home' } }),
            homeSettingEntryFixture(FORMAT, {
                value: 'legacy_headers', source: source.source === 'home' ? 'home' : 'default',
                declaration: { type: 'enum', section: 'features', group: 'mtls', bounds: { values: ['legacy_headers', 'nginx_escaped_pem'] } },
                ...format,
            }),
        ];
        const governance = (on = true) => {
            const projection = governanceWithCertificate();
            projection.authenticationOptions.methods = projection.authenticationOptions.methods.map((method) => method.id === 'mtls'
                ? { ...method, actions: [{ id: 'login', enabled: on, mode: 'either' }] } : method);
            return projection;
        };

        it.each([
            { surface: 'wide card', source: unrecorded, recorded: { value: 'san_email', source: 'home' } },
            { surface: 'phone page', source: unrecorded, recorded: { value: 'san_email', source: 'home' } },
            { surface: 'phone page', source: locked, recorded: { ...locked, recordedMappingValue: 'san_email' } },
        ] as const)('asks for it on the $surface ($source.source), opens the review and is gone once saved', async ({ surface, source, recorded }) => {
            const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate-confirm.example', accountId: 'owner-1' });
            harness.answer(serverId, '/v1/home/governance/get', { body: governance() });
            harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ revision: 7, entries: entriesWith(source) }) });
            const confirmation = 'c'.repeat(64);
            harness.answer(serverId, settingsPath, { select: (input) => input && typeof input === 'object' && 'mtlsMappingConfirmation' in input
                ? { body: homeSettingsProjectionFixture({ revision: 8, entries: entriesWith(recorded) }) }
                : { status: 409, body: {
                    error: 'home_mtls_mapping_review',
                    confirmation,
                    impact: {
                        counts: { automatic: 1, needsAttention: 0, blocked: 0 },
                        items: [{ accountId: 'member-1', displayName: 'Maya Chen', status: 'automatic', reason: null }],
                        nextCursor: null,
                    },
                } } });
            const { HomeCertificateSectionScreen } = await import('./certificate/HomeCertificateSectionScreen');
            const wide = surface === 'wide card';
            if (wide) routeParams.value = { setting: 'homeAdministration.signInProviders.certificateRecognise' };
            const body = wide ? `${ROW}.section:recognise.body` : `${PAGE}.body`;
            const screen = await renderScreen(<ModalProvider>
                {wide ? <HomeAdministrationSignInProvidersScreen serverId={serverId} /> : <HomeCertificateSectionScreen serverId={serverId} section="recognise" />}
            </ModalProvider>);
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${body}.confirm`)).not.toBeNull());
            expect(screen.getTextContent()).toContain('homeGovernance.certificate.confirmRecognise');

            await screen.pressByTestIdAsync(`${body}.confirm`);
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Maya Chen'));
            await screen.pressByTestIdAsync('home-certificate-mapping-review-confirm');
            await waitForHomeGovernance(() => expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.notSavedFooter'));
            const attempt = { expectedRevision: 7, values: { [SOURCE]: 'san_email', [FORMAT]: 'legacy_headers' } };
            expect(harness.requestsFor(settingsPath).map(({ input }) => input)).toEqual([attempt, { ...attempt, mtlsMappingConfirmation: confirmation }]);
            expect(screen.findByTestId(`${body}.source:san_email`)).not.toBeNull();
            expect(screen.findByTestId(`${body}.confirm`)).toBeNull();
        });

        it('records a locked gateway format together with another identity field', async () => {
            const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate-locked-format.example', accountId: 'owner-1' });
            harness.answer(serverId, '/v1/home/governance/get', { body: governance() });
            harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ revision: 7, entries: entriesWith(unrecorded, true, lockedFormat) }) });
            // Like the Home: what the write names is recorded, the rest stays as it was.
            harness.answer(serverId, settingsPath, { select: (input) => {
                const values = (input as { values: Record<string, unknown> }).values;
                return { body: homeSettingsProjectionFixture({ revision: 8, entries: entriesWith(
                    { value: values[SOURCE], source: 'home' }, true,
                    FORMAT in values ? { ...lockedFormat, recordedMappingValue: String(values[FORMAT]) } : lockedFormat,
                ) }) };
            } });
            const { HomeCertificateSectionScreen } = await import('./certificate/HomeCertificateSectionScreen');
            const screen = await renderScreen(<HomeCertificateSectionScreen serverId={serverId} section="recognise" />);
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${PAGE}.body.source:fingerprint`)).not.toBeNull());
            await screen.pressByTestIdAsync(`${PAGE}.body.source:fingerprint`);
            await screen.pressByTestIdAsync(`${PAGE}.save`);
            await waitForHomeGovernance(() => expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.notSavedFooter'));
            expect(harness.requestsFor(settingsPath).map(({ input }) => input)).toEqual([
                { expectedRevision: 7, values: { [SOURCE]: 'fingerprint', [FORMAT]: 'nginx_escaped_pem' } },
            ]);
            expect(screen.findByTestId(`${PAGE}.body.confirm`)).toBeNull();
        });

        it('asks when only a locked gateway format is unrecorded', async () => {
            const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate-format-only.example', accountId: 'owner-1' });
            const recorded = { value: 'san_email', source: 'home' } as const;
            harness.answer(serverId, '/v1/home/governance/get', { body: governance() });
            harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ revision: 7, entries: entriesWith(recorded, true, lockedFormat) }) });
            harness.answer(serverId, settingsPath, { body: homeSettingsProjectionFixture({ revision: 8, entries: entriesWith(recorded, true, { ...lockedFormat, recordedMappingValue: 'nginx_escaped_pem' }) }) });
            const { HomeCertificateSectionScreen } = await import('./certificate/HomeCertificateSectionScreen');
            const screen = await renderScreen(<HomeCertificateSectionScreen serverId={serverId} section="recognise" />);
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${PAGE}.body.confirm`)).not.toBeNull());
            await screen.pressByTestIdAsync(`${PAGE}.body.confirm`);
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${PAGE}.body.confirm`)).toBeNull());
            expect(harness.requestsFor(settingsPath).map(({ input }) => input)).toEqual([{ expectedRevision: 7, values: { [FORMAT]: 'nginx_escaped_pem' } }]);
            expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.notSavedFooter');
        });

        it('leaves the choice somebody else recorded meanwhile alone', async () => {
            const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate-recorded-meanwhile.example', accountId: 'owner-1' });
            harness.answer(serverId, '/v1/home/governance/get', { body: governance() });
            harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ revision: 7, entries: entriesWith(unrecorded) }) });
            harness.answer(serverId, settingsPath, { status: 409, body: { error: 'home_settings_revision_conflict' } });
            const { HomeCertificateSectionScreen } = await import('./certificate/HomeCertificateSectionScreen');
            const { getHomeSettingsSnapshot } = await import('@/sync/store/home/governance/homeSettingsSnapshots');
            const screen = await renderScreen(<HomeCertificateSectionScreen serverId={serverId} section="recognise" />);
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${PAGE}.body.confirm`)).not.toBeNull());
            harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ revision: 8, entries: entriesWith({ value: 'fingerprint', source: 'home' }) }) });
            await screen.pressByTestIdAsync(`${PAGE}.body.confirm`);
            await waitForHomeGovernance(() => {
                expect(screen.getTextContent()).toContain('homeSettings.page.conflictBody');
                expect(getHomeSettingsSnapshot({ serverId, accountId: 'owner-1' })).toMatchObject({ loading: false, settings: { revision: 8 } });
            });
            await screen.pressByTestIdAsync(`${PAGE}.save`);
            await waitForHomeGovernance(() => expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.notSavedFooter'));
            expect(harness.requestsFor(settingsPath)).toHaveLength(1);
        });

        it.each([
            { reason: 'only the default gateway format is unrecorded', source: { value: 'san_email', source: 'home' }, on: true, autoProvision: true, format: { source: 'default' } },
            { reason: 'it is recorded', source: { value: 'san_email', source: 'home' }, on: true, autoProvision: true },
            { reason: 'the lock hides a recorded one', source: { ...locked, recordedMappingValue: 'san_email' }, on: true, autoProvision: true },
            { reason: 'certificates create no accounts', source: unrecorded, on: true, autoProvision: false },
            { reason: 'certificate sign-in is off', source: unrecorded, on: false, autoProvision: true },
        ] as const)('does not ask when $reason', async ({ source, on, autoProvision, ...rest }) => {
            const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate-quiet.example', accountId: 'owner-1' });
            harness.answer(serverId, '/v1/home/governance/get', { body: governance(on) });
            harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ entries: entriesWith(source, autoProvision, 'format' in rest ? rest.format : {}) }) });
            const { HomeCertificateSectionScreen } = await import('./certificate/HomeCertificateSectionScreen');
            const screen = await renderScreen(<HomeCertificateSectionScreen serverId={serverId} section="recognise" />);
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${PAGE}.body.source:san_email`)).not.toBeNull());
            expect(screen.findByTestId(`${PAGE}.body.confirm`)).toBeNull();
        });
    });

    it('withdraws confirmation when the next page of a mapping review has a stale revision', async () => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-review-refresh.example', accountId: 'owner-1' });
        const settingsPath = '/v1/home/settings/set';
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ revision: 7, entries: certificateEntries() }) });
        harness.answer(serverId, settingsPath, { status: 409, body: {
            error: 'home_mtls_mapping_review',
            confirmation: 'a'.repeat(64),
            impact: {
                counts: { automatic: 2, needsAttention: 0, blocked: 0 },
                items: [{ accountId: 'member-1', displayName: 'Maya Chen', status: 'automatic', reason: null }],
                nextCursor: 'member-1',
            },
        } });
        const screen = await renderScreen(<ModalProvider><HomeAdministrationSignInProvidersScreen serverId={serverId} /></ModalProvider>);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.body.source:fingerprint`);
        await screen.pressByTestIdAsync(`${ROW}.save`);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Maya Chen'));

        harness.answer(serverId, settingsPath, { status: 409, body: { error: 'home_settings_revision_conflict' } });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ revision: 8, entries: certificateEntries() }) });
        await screen.pressByTestIdAsync('home-certificate-mapping-review-load-more');
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-certificate-mapping-review-failure')).not.toBeNull());
        expect(screen.findHostByTestId('home-certificate-mapping-review-confirm')?.props.accessibilityState).toMatchObject({ disabled: true });
        await screen.pressByTestIdAsync('home-certificate-mapping-review-back');
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.notSavedFooter');
        expect(harness.requestsFor(settingsPath).map(({ input }) => input)).toEqual([
            { expectedRevision: 7, values: { [`${MTLS}IDENTITY_SOURCE`]: 'fingerprint' } },
            { expectedRevision: 7, values: { [`${MTLS}IDENTITY_SOURCE`]: 'fingerprint' }, mtlsMappingCursor: 'member-1' },
        ]);
    });

    it.each([
        { source: 'fingerprint', relink: 'relinkFingerprint', lastLogin: 'lastLoginFingerprint', instead: false },
        { source: 'san_upn', relink: 'relinkRequired', lastLogin: 'lastLogin', instead: true },
    ])('says what clears each person for a change to $source, and tells unnamed accounts apart', async ({ source, relink, lastLogin, instead }) => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: `https://harbor-remedy-${source}.example`, accountId: 'owner-1' });
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ revision: 7, entries: certificateEntries({
            [`${MTLS}IDENTITY_SOURCE`]: { declaration: { type: 'enum', section: 'features', group: 'mtls', bounds: { values: ['san_email', 'san_upn', 'fingerprint'] } } },
        }) }) });
        harness.answer(serverId, '/v1/home/settings/set', { status: 409, body: {
            error: 'home_mtls_mapping_review',
            confirmation: null,
            impact: {
                counts: { automatic: 0, needsAttention: 2, blocked: 1 },
                items: [
                    { accountId: 'member-aaaaa', displayName: null, status: 'needs_attention', reason: 'relink_required' },
                    { accountId: 'member-bbbbb', displayName: null, status: 'needs_attention', reason: 'relink_required' },
                    { accountId: 'member-ccccc', displayName: 'Maya Chen', status: 'blocked', reason: 'last_login' },
                ],
                nextCursor: null,
            },
        } });
        const screen = await renderScreen(<ModalProvider><HomeAdministrationSignInProvidersScreen serverId={serverId} /></ModalProvider>);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.body.source:${source}`);
        await screen.pressByTestIdAsync(`${ROW}.save`);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Maya Chen'));

        const REVIEW = 'homeGovernance.certificate.mappingReview';
        const lines = (accountId: string) => screen.findByTestId(`home-certificate-mapping-review-person:${accountId}`)!
            .findAll((node) => typeof node.type === 'string' && node.children.every((child) => typeof child === 'string'))
            .map((node) => node.children.join(''));
        expect(lines('member-aaaaa')).toContain(`${REVIEW}.${relink}`);
        expect(lines('member-ccccc')).toContain(`${REVIEW}.${lastLogin}`);
        expect(screen.getTextContent().includes(`${REVIEW}.disconnectInstead`)).toBe(instead);
        expect(screen.getTextContent()).toContain(`${REVIEW}.earlierChoice`);
        expect(lines('member-aaaaa')).toContain('accountDisplay.unnamed');
        expect(lines('member-aaaaa')).not.toEqual(lines('member-bbbbb'));

        routerPush.mockClear();
        await screen.pressByTestIdAsync('home-certificate-mapping-review-open:member-bbbbb');
        expect(routerPush.mock.calls.at(-1)?.[0]).toBe(`/settings/home/${serverId}/people/member-bbbbb`);
        expect(screen.getTextContent()).not.toContain('Maya Chen');
    });

    it.each([7, 8])('starts a new certificate review after a conflict and refresh to revision %s', async (refreshedRevision) => {
        const accountId = 'owner-1';
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-review-refresh.example', accountId });
        const settingsPath = '/v1/home/settings/get';
        const savePath = '/v1/home/settings/set';
        const values = { [`${MTLS}IDENTITY_SOURCE`]: 'fingerprint' };
        const confirmation = 'a'.repeat(64);
        const nextConfirmation = 'b'.repeat(64);
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, settingsPath, { body: homeSettingsProjectionFixture({ revision: 7, entries: certificateEntries() }) });
        harness.answer(serverId, savePath, { status: 409, body: {
            error: 'home_mtls_mapping_review',
            confirmation,
            impact: {
                counts: { automatic: 1, needsAttention: 0, blocked: 0 },
                items: [{ accountId: 'member-1', displayName: 'Maya Chen', status: 'automatic', reason: null }],
                nextCursor: null,
            },
        } });

        const screen = await renderScreen(<ModalProvider><HomeAdministrationSignInProvidersScreen serverId={serverId} /></ModalProvider>);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.body.source:fingerprint`);
        await screen.pressByTestIdAsync(`${ROW}.save`);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Maya Chen'));

        const { refreshHomeSettings } = await import('@/sync/engine/home/governance/homeSettingsEngine');
        const { getHomeSettingsSnapshot } = await import('@/sync/store/home/governance/homeSettingsSnapshots');
        const scope = { serverId, accountId };
        harness.answer(serverId, settingsPath, { body: homeSettingsProjectionFixture({ revision: refreshedRevision, entries: certificateEntries() }) });
        await act(async () => { await refreshHomeSettings(scope); });
        expect(getHomeSettingsSnapshot(scope)?.settings?.revision).toBe(refreshedRevision);
        const readsBeforeConflict = harness.requestsFor(settingsPath).length;
        harness.answer(serverId, savePath, { status: 409, body: { error: 'home_settings_revision_conflict' } });

        await screen.pressByTestIdAsync('home-certificate-mapping-review-confirm');
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(savePath).map(({ input }) => input)).toEqual([
                { expectedRevision: 7, values },
                { expectedRevision: 7, values, mtlsMappingConfirmation: confirmation },
            ]);
            expect(harness.requestsFor(settingsPath).length).toBeGreaterThan(readsBeforeConflict);
            expect(getHomeSettingsSnapshot(scope)?.loading).toBe(false);
            expect(screen.getTextContent()).toContain('homeSettings.page.conflictBody');
            expect(screen.getTextContent()).toContain('homeGovernance.certificate.notSavedFooter');
        });

        const proposed = { expectedRevision: refreshedRevision, values };
        harness.answer(serverId, savePath, { select: (input) => {
            if (input && typeof input === 'object' && 'mtlsMappingConfirmation' in input
                && input.mtlsMappingConfirmation === nextConfirmation) {
                return { body: homeSettingsProjectionFixture({
                    revision: refreshedRevision + 1,
                    entries: certificateEntries({ [`${MTLS}IDENTITY_SOURCE`]: { value: 'fingerprint' } }),
                }) };
            }
            return { status: 409, body: {
                error: 'home_mtls_mapping_review',
                confirmation: nextConfirmation,
                impact: {
                    counts: { automatic: 1, needsAttention: 0, blocked: 0 },
                    items: [{ accountId: 'member-2', displayName: 'Jordan Reed', status: 'automatic', reason: null }],
                    nextCursor: null,
                },
            } };
        } });
        await screen.pressByTestIdAsync(`${ROW}.save`);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Jordan Reed'));
        await screen.pressByTestIdAsync('home-certificate-mapping-review-back');
        const attempts = [
            { expectedRevision: 7, values },
            { expectedRevision: 7, values, mtlsMappingConfirmation: confirmation },
            proposed,
        ];
        expect(harness.requestsFor(savePath).map(({ input }) => input)).toEqual(attempts);

        await screen.pressByTestIdAsync(`${ROW}.save`);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Jordan Reed'));
        await screen.pressByTestIdAsync('home-certificate-mapping-review-confirm');
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(savePath).map(({ input }) => input)).toEqual([
                ...attempts,
                proposed,
                { ...proposed, mtlsMappingConfirmation: nextConfirmation },
            ]);
            expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.notSavedFooter');
        });
    });

    it.each([
        { trust: false, source: 'default', saved: { [`${MTLS}TRUST_FORWARDED_HEADERS`]: true } },
        { trust: false, source: 'home', saved: {} },
        { trust: true, source: 'home', saved: {} },
        { trust: false, source: 'deployment', saved: {} },
    ] as const)('trusts the first gateway unless forwarded trust was already decided ($source: $trust)', async ({ trust, source, saved }) => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate.example', accountId: 'owner-1' });
        const fixed = source === 'deployment';
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ revision: 7, entries: certificateEntries({
            [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: trust, source, fixed },
        }) }) });
        harness.answer(serverId, '/v1/home/settings/set', {
            body: homeSettingsProjectionFixture({
                revision: 8,
                entries: certificateEntries({
                    [`${MTLS}TRUST_FORWARDED_HEADERS`]: {
                        value: trust || source === 'default',
                        source: source === 'default' ? 'home' : source,
                        fixed,
                    },
                    HAPPIER_SERVER_TRUST_PROXY: { value: '10.20.0.4', source: 'home', applied: { value: null, pending: true } },
                }),
            }),
        });

        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.stateNeedsAddress');

        await screen.pressByTestIdAsync(`${ROW}.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:gateway.header`);
        await screen.pressByTestIdAsync(`${PROXIES}.add`);
        await act(async () => { screen.changeTextByTestId(`${PROXIES}.item.0`, '10.20.0.4'); });
        const trustControl = screen.findByTestId(`${ROW}.section:gateway.body.forwarded-trust`);
        expect(trustControl?.props.value).toBe(trust || source === 'default');
        if (fixed) expect(trustControl?.props.disabled).toBe(true);
        // Staging writes nothing; the card says what is not saved yet.
        expect(harness.requestsFor('/v1/home/settings/set')).toHaveLength(0);
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.notSavedFooter');

        await screen.pressByTestIdAsync(`${ROW}.save`);
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor('/v1/home/settings/set').map((request) => request.input)).toEqual([{
                expectedRevision: 7,
                values: { HAPPIER_SERVER_TRUST_PROXY: '10.20.0.4', ...saved },
            }]);
            expect(screen.getTextContent()).toContain('homeGovernance.certificate.stateRestartNeeded');
        });
        expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.notSavedFooter');
    });

    it.each(['typing', 'paste'] as const)('saves whole issuer names after %s and restores saved rows on Cancel', async (method) => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-issuers.example', accountId: 'owner-1' });
        const key = `${MTLS}ALLOWED_ISSUERS`;
        const saved = 'Original Issuer';
        const issuer = 'Studio Issuing CA';
        const dn = 'CN=Studio Issuing CA, O=Studio, C=DE';
        const persisted = `${issuer}; ${dn}`;
        const settings = (revision: number, value: string) => homeSettingsProjectionFixture({
            revision,
            entries: [...certificateEntries(), homeSettingEntryFixture(key, {
                value, source: 'home', declaration: { type: 'string', section: 'features', group: 'mtls' },
            })],
        });
        const settingsPath = '/v1/home/settings/get';
        const writePath = '/v1/home/settings/set';
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, settingsPath, { body: settings(7, saved) });
        harness.answer(serverId, writePath, { body: settings(8, persisted) });
        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        const gateway = `${ROW}.section:gateway`;
        const issuers = `${gateway}.body.issuers`;
        const row = (index: number) => `${issuers}.item.${index}`;
        const type = async (index: number, value: string) => {
            await act(async () => { screen.changeTextByTestId(row(index), value); });
            expect(screen.findByTestId(row(index))?.props.value).toBe(value);
        };

        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.header`);
        await screen.pressByTestIdAsync(`${gateway}.header`);
        expect(screen.findByTestId(row(0))?.props.value).toBe(saved);
        if (method === 'typing') {
            await type(0, '');
            for (let length = 1; length <= issuer.length; length += 1) {
                const visible = screen.findByTestId(row(0))!.props.value;
                await act(async () => { screen.changeTextByTestId(row(0), visible + issuer[length - 1]); });
                expect(screen.findByTestId(row(0))?.props.value).toBe(issuer.slice(0, length));
            }
        } else {
            await type(0, issuer);
        }
        await screen.pressByTestIdAsync(`${issuers}.add`);
        await type(1, dn);

        await screen.pressByTestIdAsync(`${ROW}.save`);
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(writePath).map(({ input }) => input)).toEqual([
                { expectedRevision: 7, values: { [key]: persisted } },
            ]);
            expect(screen.findByTestId(`${ROW}.save`)).toBeNull();
        });
        await screen.pressByTestIdAsync(`${gateway}.header`);
        await screen.pressByTestIdAsync(`${gateway}.header`);
        expect(screen.findByTestId(row(0))?.props.value).toBe(issuer);
        expect(screen.findByTestId(row(1))?.props.value).toBe(dn);

        await type(0, 'Discard this ');
        await screen.pressByTestIdAsync(`${ROW}.cancel`);
        expect(screen.findByTestId(row(0))?.props.value).toBe(issuer);
        expect(screen.findByTestId(row(1))?.props.value).toBe(dn);

        await type(0, issuer + ' ');
        harness.answer(serverId, settingsPath, { body: settings(9, 'Issuer from reload') });
        const { refreshHomeSettings } = await import('@/sync/engine/home/governance/homeSettingsEngine');
        await act(async () => { await refreshHomeSettings({ serverId, accountId: 'owner-1' }); });
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId(row(0))?.props.value).toBe('Issuer from reload');
            expect(screen.findByTestId(row(1))).toBeNull();
        });
    });

    it('keeps inherited Off when the saved gateway address is removed and re-entered', async () => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate-inherited-off.example', accountId: 'owner-1' });
        const savedProxy = '10.20.0.4';
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', {
            body: homeSettingsProjectionFixture({ revision: 7, entries: certificateEntries({
                HAPPIER_SERVER_TRUST_PROXY: { value: savedProxy, source: 'home', applied: { value: savedProxy, pending: false } },
            }) }),
        });

        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:gateway.header`);
        const trust = () => screen.findByTestId(`${ROW}.section:gateway.body.forwarded-trust`)?.props;
        await waitForHomeGovernance(() => expect(trust()?.value).toBe(false));

        await screen.pressByTestIdAsync(`${PROXIES}.remove.0`);
        await screen.pressByTestIdAsync(`${PROXIES}.add`);
        await act(async () => { screen.changeTextByTestId(`${PROXIES}.item.0`, savedProxy); });
        expect(trust()?.value).toBe(false);
        expect(screen.findByTestId(`${ROW}.save`)).toBeNull();
        expect(harness.requestsFor('/v1/home/settings/set')).toHaveLength(0);
    });

    it.each(['previously trusted', 'first address'] as const)('keeps a saved Off after clearing and re-entering the gateway ($0)', async (initial) => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate-off.example', accountId: 'owner-1' });
        const TRUST = `${MTLS}TRUST_FORWARDED_HEADERS`;
        const PROXY = 'HAPPIER_SERVER_TRUST_PROXY';
        // The Home as its settings owner keeps it: null removes the saved value, and the entry is back at its default.
        const firstProxy = '10.20.0.4';
        const firstAddress = initial === 'first address';
        const saved: Record<string, unknown> = firstAddress ? {} : { [TRUST]: true, [PROXY]: firstProxy };
        let revision = 7;
        const settings = () => homeSettingsProjectionFixture({ revision, entries: certificateEntries({
            [TRUST]: {
                value: saved[TRUST] ?? false, source: TRUST in saved ? 'home' : 'default',
                declaration: { type: 'boolean', section: 'features', group: 'mtls', default: false },
            } as Partial<HomeSettingEntryV1>,
            [PROXY]: {
                value: saved[PROXY] ?? null, source: PROXY in saved ? 'home' : 'default',
            } as Partial<HomeSettingEntryV1>,
        }) });
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', { select: () => ({ body: settings() }) });
        harness.answer(serverId, '/v1/home/settings/set', { select: (input) => {
            for (const [key, value] of Object.entries((input as { values: Record<string, unknown> }).values)) {
                if (value === null) delete saved[key];
                else saved[key] = value;
            }
            revision += 1;
            return { body: settings() };
        } });
        const open = async () => {
            const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
            await screen.pressByTestIdAsync(`${ROW}.header`);
            await screen.pressByTestIdAsync(`${ROW}.section:gateway.header`);
            const trust = () => screen.findByTestId(`${ROW}.section:gateway.body.forwarded-trust`)?.props;
            await waitForHomeGovernance(() => expect(typeof trust()?.value).toBe('boolean'));
            return { screen, trust };
        };

        const first = await open();
        if (firstAddress) {
            expect(first.trust()?.value).toBe(false);
            await first.screen.pressByTestIdAsync(`${PROXIES}.add`);
            await act(async () => { first.screen.changeTextByTestId(`${PROXIES}.item.0`, firstProxy); });
        }
        expect(first.trust()?.value).toBe(true);
        await act(async () => { first.trust()?.onValueChange(false); });
        await first.screen.pressByTestIdAsync(`${ROW}.save`);
        const writes = () => harness.requestsFor('/v1/home/settings/set').map(({ input }) => input);
        const firstWrite = { expectedRevision: 7, values: { [TRUST]: false, ...(firstAddress ? { [PROXY]: firstProxy } : {}) } };
        await waitForHomeGovernance(() => expect(writes()).toEqual([firstWrite]));
        await waitForHomeGovernance(() => expect(first.screen.getTextContent()).not.toContain('homeGovernance.certificate.notSavedFooter'));
        standardCleanup();
        resetHomeSettingsEngineForTests();
        resetHomeSettingsSnapshotsForTests();

        const reopened = await open();
        expect(reopened.trust()?.value).toBe(false);
        await reopened.screen.pressByTestIdAsync(`${PROXIES}.remove.0`);
        await reopened.screen.pressByTestIdAsync(`${ROW}.save`);
        const clearWrite = { expectedRevision: 8, values: { [PROXY]: null } };
        await waitForHomeGovernance(() => expect(writes()).toEqual([firstWrite, clearWrite]));

        await reopened.screen.pressByTestIdAsync(`${PROXIES}.add`);
        await act(async () => { reopened.screen.changeTextByTestId(`${PROXIES}.item.0`, '10.20.0.5'); });
        expect(reopened.trust()?.value).toBe(false);
        await reopened.screen.pressByTestIdAsync(`${ROW}.save`);
        await waitForHomeGovernance(() => expect(writes()).toEqual([
            firstWrite,
            clearWrite,
            { expectedRevision: 9, values: { [PROXY]: '10.20.0.5' } },
        ]));
        expect(saved).toEqual({ [TRUST]: false, [PROXY]: '10.20.0.5' });
    });

    it('updates the visible gateway without rendering sibling sections or the Save bar', async () => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate-count.example', accountId: 'owner-1' });
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ entries: certificateEntries() }) });
        harness.answer(serverId, '/v1/identity/providers/list', { body: { items: [], unreadableCount: 0 } });
        harness.answer(serverId, '/v1/home/identity/connections/list', { body: { items: [], eligibleProviders: [] } });
        harness.answer(serverId, '/v1/identity/github-apps/list', { body: { items: [] } });
        harness.answer(serverId, '/v1/home/reachability/get', { body: homeReachabilityFixture() });
        const counts = createCommittedFiberRenderCounter();
        let readRoot: ReturnType<typeof readTestRendererRoot> | undefined;
        const screen = await renderScreen(
            <React.Profiler id="certificate" onRender={() => { if (readRoot) counts.onCommitRoot(readRoot()); }}>
                <HomeAdministrationSignInProvidersScreen serverId={serverId} />
            </React.Profiler>,
        );
        readRoot = readTestRendererRoot(screen.tree.root);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.header`);
        expect(harness.requestsFor('/v1/home/reachability/get')).toHaveLength(0);

        counts.start();
        await screen.pressByTestIdAsync(`${ROW}.section:gateway.header`);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.section:gateway.body.iroh`)).not.toBeNull());
        const measured = counts.read();
        expect(harness.requestsFor('/v1/home/reachability/get')).toHaveLength(1);
        expect(harness.requestsFor('/v1/home/settings/get')).toHaveLength(1);
        expect(measured.commits).toBeGreaterThan(0);
        expect(measured.renders.get('SignInProvidersContent') ?? 0).toBe(0);
        expect(measured.renders.get('HomeCertificateSaveBar') ?? 0).toBe(0);
        counts.stop();

        const reachLink = `${ROW}.section:gateway.body.reach`;
        await screen.pressByTestIdAsync(reachLink);
        expect(routerPush).toHaveBeenLastCalledWith(`/settings/home/${serverId}/reach`);

        routerPush.mockClear();
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.body.source:fingerprint`);
        await screen.pressByTestIdAsync(`${ROW}.section:gateway.header`);
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.notSavedFooter');
        const alert = vi.mocked(Modal.alert);
        alert.mockImplementationOnce((_title, _message, buttons) => {
            buttons?.find((button) => button.style === 'cancel')?.onPress?.();
        });
        await screen.pressByTestIdAsync(reachLink);
        expect(routerPush).not.toHaveBeenCalled();
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.notSavedFooter');

        alert.mockImplementationOnce((_title, _message, buttons) => {
            buttons?.find((button) => button.style === 'destructive')?.onPress?.();
        });
        await screen.pressByTestIdAsync(reachLink);
        await waitForHomeGovernance(() => {
            expect(routerPush).toHaveBeenLastCalledWith(`/settings/home/${serverId}/reach`);
            expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.notSavedFooter');
        });
        expect(harness.requestsFor('/v1/home/settings/set')).toHaveLength(0);
    });

    it('lets the Home choose how its gateway sends the certificate, offering only the identities that format carries', async () => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate-format.example', accountId: 'owner-1' });
        const formatEntries = () => [
            ...certificateEntries({
                [`${MTLS}IDENTITY_SOURCE`]: { declaration: { type: 'enum', section: 'features', group: 'mtls', bounds: { values: ['san_email', 'fingerprint', 'ad_sid'] } } },
            }),
            homeSettingEntryFixture(`${MTLS}FORWARDED_FORMAT`, {
                value: 'legacy_headers',
                declaration: { type: 'enum', section: 'features', group: 'mtls', bounds: { values: ['legacy_headers', 'nginx_escaped_pem', 'rfc9440_client_cert'] } },
            } as Partial<HomeSettingEntryV1>),
        ];
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ revision: 4, entries: formatEntries() }) });
        harness.answer(serverId, '/v1/home/settings/set', { body: homeSettingsProjectionFixture({ revision: 5, entries: formatEntries() }) });
        harness.answer(serverId, '/v1/home/reachability/get', { body: homeReachabilityFixture() });

        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.header`);
        // Separate headers carry no directory ID.
        expect(screen.findByTestId(`${ROW}.section:recognise.body.source:fingerprint`)).not.toBeNull();
        expect(screen.findByTestId(`${ROW}.section:recognise.body.source:ad_sid`)).toBeNull();

        await screen.pressByTestIdAsync(`${ROW}.section:gateway.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:gateway.body.format:rfc9440_client_cert`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.header`);
        expect(screen.findByTestId(`${ROW}.section:recognise.body.source:ad_sid`)).not.toBeNull();

        await screen.pressByTestIdAsync(`${ROW}.save`);
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor('/v1/home/settings/set').map((request) => request.input)).toEqual([{
                expectedRevision: 4,
                values: { [`${MTLS}FORWARDED_FORMAT`]: 'rfc9440_client_cert' },
            }]);
        });
    });

    it('requires a new identity field before saving a gateway format that cannot carry Directory ID', async () => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-directory-format.example', accountId: 'owner-1' });
        const entries = [
            ...certificateEntries({
                [`${MTLS}IDENTITY_SOURCE`]: { value: 'ad_sid', declaration: { type: 'enum', section: 'features', group: 'mtls', bounds: { values: ['san_email', 'fingerprint', 'ad_sid'] } } },
            }),
            homeSettingEntryFixture(`${MTLS}FORWARDED_FORMAT`, {
                value: 'rfc9440_client_cert',
                declaration: { type: 'enum', section: 'features', group: 'mtls', bounds: { values: ['legacy_headers', 'rfc9440_client_cert'] } },
            }),
        ];
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ revision: 4, entries }) });
        harness.answer(serverId, '/v1/home/settings/set', { body: homeSettingsProjectionFixture({ revision: 5, entries }) });
        harness.answer(serverId, '/v1/home/reachability/get', { body: homeReachabilityFixture() });
        routeParams.value = { setting: 'homeAdministration.signInProviders.certificateGateway' };
        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        const legacy = `${ROW}.section:gateway.body.format:legacy_headers`;
        await waitForHomeGovernance(() => expect(screen.findByTestId(legacy)).not.toBeNull());
        await screen.pressByTestIdAsync(legacy);
        await screen.pressByTestIdAsync(`${ROW}.save`);
        expect(harness.requestsFor('/v1/home/settings/set')).toHaveLength(0);

        await screen.pressByTestIdAsync(`${ROW}.section:recognise.header`);
        expect(screen.findByTestId(`${ROW}.section:recognise.body.source.incompatible-format`)).not.toBeNull();
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.body.source:fingerprint`);
        await screen.pressByTestIdAsync(`${ROW}.save`);
        await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/home/settings/set').map(({ input }) => input)).toEqual([{
            expectedRevision: 4,
            values: { [`${MTLS}FORWARDED_FORMAT`]: 'legacy_headers', [`${MTLS}IDENTITY_SOURCE`]: 'fingerprint' },
        }]));
    });

    it('says when Direct connections could not be read, with Retry, beside the gateway', async () => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate-reach.example', accountId: 'owner-1' });
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ entries: certificateEntries() }) });
        harness.answer(serverId, '/v1/home/reachability/get', { status: 503, body: { error: 'unavailable' } });

        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:gateway.header`);
        const reach = `${ROW}.section:gateway.body.iroh`;
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${reach}-retry`)).not.toBeNull());
        expect(harness.requestsFor('/v1/home/reachability/get')).toHaveLength(1);

        harness.answer(serverId, '/v1/home/reachability/get', { body: homeReachabilityFixture() });
        await screen.pressByTestIdAsync(`${reach}-retry`);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${reach}-retry`)).toBeNull());
        expect(screen.findByTestId(reach)).not.toBeNull();
        expect(harness.requestsFor('/v1/home/reachability/get')).toHaveLength(2);
    });

    it('cancels every staged certificate edit with no write and asks before leaving with one', async () => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate-cancel.example', accountId: 'owner-1' });
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ revision: 2, entries: certificateEntries() }) });
        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.body.source:fingerprint`);
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.notSaved');

        const { runGuardedNavigation } = await import('@/utils/navigation/runGuardedNavigation');
        const { Modal } = await import('@/modal');
        const alert = vi.mocked(Modal.alert);
        alert.mockClear();
        alert.mockImplementationOnce((_title, _message, buttons) => {
            buttons?.find((button) => button.style === 'cancel')?.onPress?.();
        });
        const leave = vi.fn();
        await act(async () => { await runGuardedNavigation(leave); });
        expect(alert).toHaveBeenCalledOnce();
        expect(leave).not.toHaveBeenCalled();

        await screen.pressByTestIdAsync(`${ROW}.cancel`);
        expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.notSaved');
        await act(async () => { await runGuardedNavigation(leave); });
        expect(leave).toHaveBeenCalledOnce();
        expect(harness.requestsFor('/v1/home/settings/set')).toHaveLength(0);
    });

    it('explains both account types, and the recommended one, on a Home that allows both', async () => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate-types.example', accountId: 'owner-1' });
        const governance = governanceWithCertificate();
        governance.authenticationOptions = { ...governance.authenticationOptions, permittedAccountModes: ['plain', 'e2ee'], recommendedProvisioningMode: null };
        governance.policy.authentication = {
            status: 'narrowed', enabledMethodIds: null, signInServiceDisabled: false, permittedAccountModes: null,
            recommendedProvisioningMode: 'plain', admission: null, anonymousSignup: null, storagePolicy: null,
        };
        harness.answer(serverId, '/v1/home/governance/get', { body: governance });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ entries: certificateEntries() }) });
        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:accountType.header`);
        const text = screen.getTextContent();
        expect(text).toContain('homeGovernance.certificate.accountBothBody');
        expect(text).toContain('homeGovernance.certificate.accountE2eeBody');
        expect(text).toContain('homeGovernance.certificate.accountPlainBody');
        expect(text).toContain('homeGovernance.certificate.accountRecommended');
    });

    it.each([false, true])('guards Back from New accounts according to whether the draft has another editor (%s)', async (retained) => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-new-accounts-back.example', accountId: 'owner-1' });
        const governance = governanceWithCertificate();
        governance.policy.authentication = {
            status: 'narrowed', enabledMethodIds: null, signInServiceDisabled: false, permittedAccountModes: null,
            recommendedProvisioningMode: null, admission: 'invitation_only', anonymousSignup: null, storagePolicy: null,
        };
        harness.answer(serverId, '/v1/home/governance/get', { body: governance });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ entries: certificateEntries() }) });
        const { HomeCertificateSectionScreen } = await import('./certificate/HomeCertificateSectionScreen');
        const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
        const screen = await renderScreen(<>
            {retained ? <DestinationInstanceContext.Provider value={{
                tabId: 'sign-in-platforms', ref: { kind: 'settings', params: {} }, pathname: '/settings',
                focused: false, visible: false, isFocused: () => false, stackOwned: true,
            }}>
                <HomeAdministrationSignInProvidersScreen serverId={serverId} />
            </DestinationInstanceContext.Provider> : null}
            <HomeCertificateSectionScreen serverId={serverId} section="newAccounts" />
        </>);
        const control = 'home-certificate-page:newAccounts.body.create-switch';
        await waitForHomeGovernance(() => expect(screen.findByTestId(control)).not.toBeNull());
        expect(screen.findByTestId(control)?.props.disabled).toBe(false);
        await act(async () => { screen.findByTestId(control)?.props.onValueChange(true); });
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.notSaved');

        const { runGuardedNavigation } = await import('@/utils/navigation/runGuardedNavigation');
        const { Modal } = await import('@/modal');
        const alert = vi.mocked(Modal.alert);
        alert.mockClear();
        alert.mockImplementationOnce((_title, _message, buttons) => {
            buttons?.find((button) => button.style === 'cancel')?.onPress?.();
        });
        const leave = vi.fn();
        await act(async () => { await runGuardedNavigation(leave, 'history'); });
        expect(alert).toHaveBeenCalledTimes(retained ? 0 : 1);
        expect(leave).toHaveBeenCalledTimes(retained ? 1 : 0);
        expect(screen.findByTestId(control)?.props.value).toBe(true);
        expect(harness.requestsFor('/v1/home/settings/set')).toHaveLength(0);
    });

    it('opens Policies at the setting each Certificate link is about', async () => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate-policies.example', accountId: 'owner-1' });
        const governance = governanceWithCertificate();
        governance.policy.authentication = {
            status: 'narrowed', enabledMethodIds: null, signInServiceDisabled: false, permittedAccountModes: null,
            recommendedProvisioningMode: null, admission: 'invitation_only', anonymousSignup: null, storagePolicy: null,
        };
        harness.answer(serverId, '/v1/home/governance/get', { body: governance });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ entries: certificateEntries() }) });
        const { homeAdministrationPoliciesPath } = await import('../governance/homeAdministrationRoutes');
        const { HOME_AUTHENTICATION_SETTINGS } = await import('../governance/homeAuthenticationSettings');
        const policies = homeAdministrationPoliciesPath(serverId);
        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.header`);
        routerPush.mockClear();

        await screen.pressByTestIdAsync(`${ROW}.policies`);
        await screen.pressByTestIdAsync(`${ROW}.section:newAccounts.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:newAccounts.body.policies`);
        await screen.pressByTestIdAsync(`${ROW}.section:accountType.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:accountType.body.policies`);
        expect(routerPush.mock.calls.map(([href]) => href)).toEqual([
            buildSettingHref(policies, HOME_AUTHENTICATION_SETTINGS.settings.enabledMethodIds),
            buildSettingHref(policies, HOME_AUTHENTICATION_SETTINGS.settings.admission),
            buildSettingHref(policies, HOME_AUTHENTICATION_SETTINGS.settings.permittedAccountModes),
        ]);
    });

    it('tests the saved setup on this connection and says what it found, one answer per result', async () => {
        // Test reads the certificate on the HTTPS connection itself, so the Home is one whose identity this device has
        // verified: without it the request never leaves the device.
        const serverId = await harness.addHome({
            name: 'Harbor', serverUrl: 'https://harbor-certificate-test.example', accountId: 'owner-1', serverIdentityId: 'srv_harbor-certificate-test',
        });
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ revision: 3, entries: certificateEntries({
            [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: true, source: 'home' },
            HAPPIER_SERVER_TRUST_PROXY: { value: '10.20.0.4', source: 'home', applied: { value: '10.20.0.4', pending: false } },
        }) }) });
        harness.answer(serverId, '/v1/home/mtls/test', { body: { status: 'recognized', identity: { displayName: 'Maya Chen' }, eligibility: 'would_provision' } });

        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.header`);
        // Testing is a read the person starts: nothing is checked until they ask.
        expect(harness.requestsFor('/v1/home/mtls/test')).toHaveLength(0);
        await screen.pressByTestIdAsync(`${ROW}.test`);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('homeGovernance.certificate.testRecognisedTitle'));
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.testNewAccount');
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.testScope');
        expect(harness.requestsFor('/v1/home/mtls/test')).toHaveLength(1);
        // A pass never reaches the state line.
        expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.stateLastTestFailed');

        harness.answer(serverId, '/v1/home/mtls/test', { status: 403, body: { error: 'home_governance_forbidden' } });
        await screen.pressByTestIdAsync(`${ROW}.test`);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('homeGovernance.forbiddenBody'));
        expect(screen.findByTestId(`${ROW}.test`)?.props.disabled).toBe(false);

        harness.answer(serverId, '/v1/home/mtls/test', { body: { status: 'unavailable', reason: 'connection_required' } });
        await screen.pressByTestIdAsync(`${ROW}.test`);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('homeGovernance.certificate.testConnectionBody'));
        expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.testScope');
        expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.stateLastTestFailed');
        expect(harness.requestsFor('/v1/home/mtls/test')).toHaveLength(3);

        for (const [eligibility, words] of [
            ['not_connected', 'homeGovernance.certificate.testNotConnectedTitle'],
            ['restore_required', 'homeGovernance.certificate.testEncryptedAccount'],
        ]) {
            harness.answer(serverId, '/v1/home/mtls/test', { body: { status: 'recognized', identity: { displayName: 'Ana' }, eligibility } });
            await screen.pressByTestIdAsync(`${ROW}.test`);
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(words));
        }

        harness.answer(serverId, '/v1/home/mtls/test', { body: { status: 'unavailable', reason: 'not_eligible' } });
        await screen.pressByTestIdAsync(`${ROW}.test`);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('homeGovernance.certificate.testNotEligibleTitle'));
        expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.testRecognisedTitle');
        // HC1: the failed answer stays on the Certificate row's state line after the card closes.
        await screen.pressByTestIdAsync(`${ROW}.header`);
        expect(screen.findByTestId(`${ROW}.test`)).toBeNull();
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.stateLastTestFailed');

        await screen.pressByTestIdAsync(`${ROW}.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.body.source:fingerprint`);
        await screen.pressByTestIdAsync(`${ROW}.cancel`);
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.stateLastTestFailed');

        await screen.pressByTestIdAsync(`${ROW}.section:recognise.body.source:fingerprint`);
        harness.answer(serverId, '/v1/home/settings/set', { body: homeSettingsProjectionFixture({ revision: 4, entries: certificateEntries({
            [`${MTLS}IDENTITY_SOURCE`]: { value: 'fingerprint', source: 'home' },
            [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: true, source: 'home' },
            HAPPIER_SERVER_TRUST_PROXY: { value: '10.20.0.4', source: 'home', applied: { value: '10.20.0.4', pending: false } },
        }) }) });
        await screen.pressByTestIdAsync(`${ROW}.save`);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.stateLastTestFailed'));
    });

    it('lets a read-only administrator Test the saved setup without offering edits', async () => {
        const accountId = 'admin-1';
        const serverId = await harness.addHome({
            name: 'Harbor', serverUrl: 'https://harbor-admin-test.example', accountId, serverIdentityId: 'srv_harbor-admin-test',
        });
        const projection = governanceWithCertificate();
        projection.viewer = { ...projection.viewer, accountId, homeRole: 'admin' };
        projection.capabilities = { ...projection.capabilities, manageAuthentication: false, manageHomeSettings: false };
        harness.answer(serverId, '/v1/home/governance/get', { body: projection });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ entries: certificateEntries({
            [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: true, source: 'home' },
            HAPPIER_SERVER_TRUST_PROXY: { value: '10.20.0.4', source: 'home', applied: { value: '10.20.0.4', pending: false } },
        }) }) });
        harness.answer(serverId, '/v1/home/mtls/test', {
            body: { status: 'recognized', identity: { displayName: 'Ana' }, eligibility: 'existing' },
        });

        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.header`);
        await screen.pressByTestIdAsync(`${ROW}.test`);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('homeGovernance.certificate.testRecognisedTitle'));
        expect(screen.findByTestId(`${ROW}.save`)).toBeNull();
        expect(harness.requestsFor('/v1/home/mtls/test')).toHaveLength(1);
        expect(harness.requestsFor('/v1/home/settings/set')).toHaveLength(0);
    });

    it('discards a certificate Test answer when admission changes while the request is in flight', async () => {
        const accountId = 'owner-1';
        const serverId = await harness.addHome({
            name: 'Harbor', serverUrl: 'https://harbor-test-policy.example', accountId, serverIdentityId: 'srv_harbor-test-policy',
        });
        const governancePath = '/v1/home/governance/get';
        const testPath = '/v1/home/mtls/test';
        const projection = governanceWithCertificate();
        harness.answer(serverId, governancePath, { body: projection });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ entries: certificateEntries({
            [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: true, source: 'home' },
            HAPPIER_SERVER_TRUST_PROXY: { value: '10.20.0.4', source: 'home', applied: { value: '10.20.0.4', pending: false } },
        }) }) });
        const response = createDeferred<void>();
        harness.answer(serverId, testPath, { select: async () => {
            await response.promise;
            return { body: { status: 'recognized', identity: { displayName: 'Ana' }, eligibility: 'would_provision' } };
        } });
        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.header`);
        const pressed = screen.pressByTestIdAsync(`${ROW}.test`);
        await waitForHomeGovernance(() => expect(harness.requestsFor(testPath)).toHaveLength(1));

        const narrowed = governanceWithCertificate();
        narrowed.policy.revision = projection.policy.revision + 1;
        narrowed.policy.authentication = {
            status: 'narrowed', enabledMethodIds: null, signInServiceDisabled: false, permittedAccountModes: null,
            recommendedProvisioningMode: null, admission: 'closed', anonymousSignup: null, storagePolicy: null,
        };
        harness.answer(serverId, governancePath, { body: narrowed });
        const { refreshHomeGovernanceSnapshot } = await import('@/sync/engine/home/governance/homeGovernanceEngine');
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId };
        await act(async () => { await refreshHomeGovernanceSnapshot(scope); });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('homeGovernance.certificate.newAccountsNobody'));
        await act(async () => { response.resolve(); await pressed; });
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.test`)?.props.disabled).toBe(false));
        expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.testNewAccount');
        expect(harness.requestsFor(testPath)).toHaveLength(1);

        harness.answer(serverId, testPath, {
            body: { status: 'recognized', identity: { displayName: 'Ana' }, eligibility: 'not_connected' },
        });
        await screen.pressByTestIdAsync(`${ROW}.test`);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('homeGovernance.certificate.testNotConnectedTitle'));
    });

    it('drops the Test answer after recording the same inherited recognition choice', async () => {
        const source = `${MTLS}IDENTITY_SOURCE`;
        const settingsPath = '/v1/home/settings/set';
        const serverId = await harness.addHome({
            name: 'Harbor', serverUrl: 'https://harbor-recorded-mapping.example', accountId: 'owner-1', serverIdentityId: 'srv_harbor-recorded-mapping',
        });
        const projection = governanceWithCertificate();
        projection.authenticationOptions.methods = projection.authenticationOptions.methods.map((method) => method.id === 'mtls'
            ? { ...method, actions: [{ id: 'login', enabled: true, mode: 'either' }] } : method);
        harness.answer(serverId, '/v1/home/governance/get', { body: projection });
        const settings = (revision: number, entrySource: 'default' | 'home') => homeSettingsProjectionFixture({ revision, entries: certificateEntries({
            [source]: { value: 'san_email', source: entrySource },
            [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: true, source: 'home' },
            [`${MTLS}AUTO_PROVISION`]: { value: true, source: 'home' },
            HAPPIER_SERVER_TRUST_PROXY: { value: '10.20.0.4', source: 'home', applied: { value: '10.20.0.4', pending: false } },
        }) });
        harness.answer(serverId, '/v1/home/settings/get', { body: settings(3, 'default') });
        harness.answer(serverId, '/v1/home/mtls/test', { body: { status: 'unavailable', reason: 'not_eligible' } });
        harness.answer(serverId, settingsPath, { body: settings(4, 'home') });
        const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.header`);
        await screen.pressByTestIdAsync(`${ROW}.section:recognise.header`);
        const confirm = `${ROW}.section:recognise.body.confirm`;
        await waitForHomeGovernance(() => expect(screen.findByTestId(confirm)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.test`);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('homeGovernance.certificate.stateLastTestFailed'));

        await screen.pressByTestIdAsync(confirm);
        await waitForHomeGovernance(() => expect(harness.requestsFor(settingsPath).map(({ input }) => input)).toEqual([
            { expectedRevision: 3, values: { [source]: 'san_email' } },
        ]));
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.test`)).not.toBeNull());
        expect(screen.findByTestId(confirm)).toBeNull();
        expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.testNotEligibleTitle');
        expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.stateLastTestFailed');
        expect(harness.requestsFor('/v1/home/mtls/test')).toHaveLength(1);

        harness.answer(serverId, '/v1/home/mtls/test', { body: { status: 'recognized', identity: { displayName: 'Ana' }, eligibility: 'would_provision' } });
        await screen.pressByTestIdAsync(`${ROW}.test`);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('homeGovernance.certificate.testNewAccount'));
        expect(harness.requestsFor('/v1/home/mtls/test')).toHaveLength(2);
    });

    it.each(['other web origin', 'same web origin', 'desktop', 'phone'] as const)(
        'answers a missing certificate on the Test connection from %s', async (surface) => {
            const address = 'https://harbor-certificate-origin.example';
            const serverId = await harness.addHome({
                name: 'Harbor', serverUrl: address, accountId: 'owner-1', serverIdentityId: 'srv_harbor-certificate-origin',
            });
            harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
            harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ revision: 3, entries: certificateEntries({
                [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: true, source: 'home' },
                HAPPIER_SERVER_TRUST_PROXY: { value: '10.20.0.4', source: 'home', applied: { value: '10.20.0.4', pending: false } },
            }) }) });
            harness.answer(serverId, '/v1/home/mtls/test', { body: { status: 'unavailable', reason: 'certificate_required' } });

            const page = surface === 'same web origin' ? `${address}/settings` : 'https://happier-app.example/settings';
            vi.stubGlobal('document', surface === 'phone' ? undefined : {
                getElementById: () => null,
                createElement: () => ({}),
                head: { appendChild: vi.fn() },
            });
            await withPopoverWebGlobals(async () => {
                const screen = await renderScreen(<HomeAdministrationSignInProvidersScreen serverId={serverId} />);
                await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
                await screen.pressByTestIdAsync(`${ROW}.header`);
                await screen.pressByTestIdAsync(`${ROW}.test`);
                await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('homeGovernance.certificate.testNoCertificateTitle'));
                expect(harness.requestsFor('/v1/home/mtls/test')).toMatchObject([{ serverUrl: address }]);
                const body = surface === 'other web origin' ? `testOtherOriginBody(home=${address})` : 'testNoCertificateBody';
                expect(screen.getTextContent()).toContain(`homeGovernance.certificate.${body}`);
                expect(Boolean(screen.findByTestId(`${ROW}.answer.open`))).toBe(surface !== 'other web origin');
                await screen.unmount();
            }, { window: {
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
                setTimeout: globalThis.setTimeout.bind(globalThis),
                clearTimeout: globalThis.clearTimeout.bind(globalThis),
                location: new URL(page),
                ...(surface === 'desktop' ? { isTauri: true } : {}),
            } });
        },
    );

    it('settles a certificate Test when the scoped transport cannot find the Home', async () => {
        // The specimen reaches the real Action transport with an unsaved Home, as in the browser.
        const screen = await renderScreen(<CertificateSpecimen viewer="edit" scene="on" />);
        await screen.pressByTestIdAsync(`${ROW}.header`);
        await screen.pressByTestIdAsync(`${ROW}.test`);

        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('homeGovernance.unavailableTitle'));
        expect(screen.findByTestId(`${ROW}.test`)?.props.disabled).toBe(false);
        expect(harness.requestsFor('/v1/home/mtls/test')).toHaveLength(0);
        expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.testScope');
        expect(screen.getTextContent()).not.toContain('homeGovernance.certificate.stateLastTestFailed');
    });
});
