import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TeamIdentityConnectionV1 } from '@happier-dev/protocol/teams';
import { HOME_BROKER_ENTRIES_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { HomeIdentityConnectionV1Schema, HomeIdentityConnectionListResultV1Schema } from '@happier-dev/protocol/home';
import { TeamIdentityConnectionListResultV1Schema, TeamGroupsPageV1Schema } from '@happier-dev/protocol/teams';
import { homeDomainActionTransportV1, homeDomainActionOutputSchemaV1, type HomeDomainActionIdV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { findTestInstanceByTypeContainingText } from '@/dev/testkit/render/renderScreen';
import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { reactNativeWebAppState } from '@/dev/testkit/mocks/reactNative';
import { managedIdentityProviderFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { teamCapabilitiesFixture, teamSummaryFixture, teamIdentityConnectionFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { t } from '@/text';
const routerReplaceMock = vi.hoisted(() => vi.fn());
const routerSetParamsMock = vi.hoisted(() => vi.fn());
const routerPushMock = vi.hoisted(() => vi.fn());
const announceMock = vi.hoisted(() => vi.fn());
const openExternalUrlMock = vi.hoisted(() => vi.fn(async () => true));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { replace: routerReplaceMock, push: routerPushMock, setParams: routerSetParamsMock } }).module);
vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const ReactModule = await import('react');
    return { ...(await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock(),
        NavigationContext: ReactModule.createContext({}),
        useFocusEffect: (effect: () => void | (() => void)) => ReactModule.useEffect(effect, [effect]),
    };
});
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/utils/url/openExternalUrl', () => ({ openExternalUrl: openExternalUrlMock }));
vi.mock('@/components/ui/accessibility/announceAccessibilityMessage', () => ({ announceAccessibilityMessage: announceMock }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', () => ({ BUNDLED_PLUGIN_UI_APP_ARTIFACTS: [], BUNDLED_PLUGIN_UI_APP_DECLARATIONS: [] }));
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { IdentityConnectionDetailContent, IdentityConnectionDetailScreen } = await import('./IdentityConnectionDetailScreen');
const { Modal } = await import('@/modal');
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');
let serverId: string;
let connection: TeamIdentityConnectionV1;
let readOnly = false;
// Resource routes bind this suite's exact Team at the HTTP boundary.
const path = (actionId: HomeDomainActionIdV1) => homeDomainActionTransportV1(actionId).path.replace(':teamId', 'team-1');
const listPath = path('teams.identity.connections.list');
const updatePath = path('teams.identity.connections.settings.update');
const consumePath = path('teams.identity.connections.test.consume');
const groupsPath = path('teams.groups.list');
const bindingPath = path('teams.externalGroupBindings.list');
function answer(actionId: HomeDomainActionIdV1, value: unknown) {
    harness.answer(serverId, path(actionId), { body: homeDomainActionOutputSchemaV1(actionId).parse(value) });
}
function serveConnection() {
    harness.answer(serverId, listPath, { select: () => ({ body: TeamIdentityConnectionListResultV1Schema.parse({
        items: [connection], eligibleProviders: [], memberSignInUrl: null,
        admissionModeApplicability: { v: 1, modes: { invite_only: { status: 'available' }, provisioned: { status: 'available' }, jit: { status: 'available' } } },
    }) }) });
}
async function publishConnection() {
    const reads = harness.requestsFor(listPath).length;
    await act(async () => publishHomeAccountChange(serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1]));
    await waitForHomeGovernance(() => expect(harness.requestsFor(listPath).length).toBeGreaterThan(reads));
}
async function renderDetail(testReturn?: Readonly<{ purpose: 'identity_connection_test'; resultHandle: string | null; error: string | null }>) {
    harness.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture({ archivedAt: readOnly ? 1 : null,
        capabilities: teamCapabilitiesFixture({ manageAuthentication: true }) }) });
    const screen = await renderScreen(<IdentityConnectionDetailScreen serverId={serverId} teamId="team-1" connectionId="connection-1" testReturn={testReturn} />);
    await waitForHomeGovernance(() => expect(screen.findByTestId('identity-connection-status')
        ?? screen.findByTestId('identity-workos-setup-steps') ?? screen.findByTestId('identity-workos-current-connection')).not.toBeNull());
    return screen;
}
function workos(overrides: Partial<TeamIdentityConnectionV1> = {}) {
    connection = teamIdentityConnectionFixture({ provider: { id: 'provider-1', kind: 'workos_sso', displayName: 'WorkOS' },
        externalReference: { v: 1, kind: 'workos_sso', organizationId: 'organization-1', connectionId: null },
        settings: { v: 1, kind: 'workos_sso' }, lastObservation: null, enabled: false, firstEnabledAt: null,
        state: 'setting_up', ...overrides });
}
beforeEach(async () => {
    standardCleanup();
    resetTeamsSnapshotsForTests();
    resetTeamsDirectoryEngineForTests();
    resetTeamActionClientForTests();
    await harness.reset();
    serverId = await harness.addHome({ name: 'Identity Home', serverUrl: 'https://identity-home.example', accountId: 'account-1', teamsEnabled: true });
    await harness.selectHomes([serverId]);
    connection = teamIdentityConnectionFixture(); readOnly = false; serveConnection();
    answer('identity.providers.list', { items: [], unreadableCount: 0 });
    answer('teams.externalGroupBindings.list', { items: [], nextCursor: null });
    answer('teams.groups.list', { items: [], nextCursor: null });
    routerReplaceMock.mockReset(); routerPushMock.mockReset(); routerSetParamsMock.mockReset(); announceMock.mockReset();
    openExternalUrlMock.mockReset().mockResolvedValue(true);
    vi.mocked(Modal.confirm).mockReset().mockResolvedValue(true); vi.mocked(Modal.alertAsync).mockClear();
});

describe('IdentityConnectionDetailScreen test return', () => {
    it.each([
        { status: 403, body: { error: 'team_authentication_required' }, message: 'session.access.authenticationRequired', action: 'team', stale: false },
        { status: 403, body: { error: 'team_forbidden' }, message: 'errors.permissionDenied', action: null, stale: false },
        { status: 404, body: { error: 'team_not_found' }, message: 'teams.errors.notFound', action: null, stale: false },
        { status: 403, body: { error: 'team_forbidden', details: { reason: 'legacy_home_credential' } }, message: 'teams.errors.signInOutdated', action: 'home', stale: false },
        { status: 503, body: { error: 'team_authentication_unavailable' }, message: 'teams.credentials.externalApi.authenticationUnavailable', action: null, stale: true },
        { status: 503, body: { error: 'unavailable' }, message: 'teams.errors.loadFailed', action: 'retry', stale: false },
    ] as const)('shows the settled identity connection read $body.error ($status)', async ({ status, body, message, action, stale }) => {
        const ready = stale ? await renderDetail() : null;
        harness.answer(serverId, listPath, { status, body });
        harness.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageAuthentication: true }) }) });
        const screen = ready ?? await renderScreen(<IdentityConnectionDetailScreen serverId={serverId} teamId="team-1" connectionId="connection-1" />);
        if (ready) await publishConnection();
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t(message)));
        expect(screen.findByTestId('identity-connection-retry') !== null).toBe(action === 'retry');
        const signIn = screen.findByTestId('identity-connection-sign-in');
        expect(signIn !== null).toBe(action === 'home' || action === 'team');
        if (signIn) {
            await screen.pressByTestIdAsync('identity-connection-sign-in');
            const destination = new URL(String(routerPushMock.mock.lastCall?.[0]), 'https://happier.test');
            expect(destination.pathname).toBe(action === 'home' ? '/settings/account' : '/teams/team-1/sign-in');
            if (action === 'team') expect(destination.searchParams.get('serverId')).toBe(serverId);
        }
        if (action === 'retry') {
            serveConnection();
            await screen.pressByTestIdAsync('identity-connection-retry');
            await waitForHomeGovernance(() => expect(screen.findByTestId('identity-connection-status')).not.toBeNull());
        }
    });

    it('shows the Home connection owner’s access refusal without Retry', async () => {
        harness.answer(serverId, path('home.identity.connections.list'), { status: 403, body: { error: 'home_forbidden' } });
        const screen = await renderScreen(<IdentityConnectionDetailContent scope={{ serverId, accountId: 'account-1' }} teamId={null} connectionId="connection-1" mutationsAvailable />);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('homeGovernance.forbiddenBody')));
        expect(screen.findByTestId('identity-connection-retry')).toBeNull();
        expect(screen.findByTestId('identity-connection-sign-in')).toBeNull();
    });

    it('keeps edited Team rules on secret prompt cancellation and when the device cannot sign', async () => {
        const owner = { kind: 'team' as const, teamId: 'team-1' };
        const fixture = managedIdentityProviderFixture({ owner });
        if (fixture.kind !== 'oidc') throw new Error('Expected the Team OpenID fixture');
        const allow = {
            usersAllowlist: ['member'], emailDomains: ['example.test'], groupsAny: ['platform'], groupsAll: ['employees'],
        };
        connection = teamIdentityConnectionFixture({
            provider: { id: fixture.id, kind: 'oidc', displayName: fixture.displayName },
            allowedActions: ['teams.identity.connections.settings.update'],
            settings: { v: 1, kind: 'oidc', allowedUsers: [], allowedEmailDomains: ['legacy.test'], groupsAny: [], groupsAll: [] },
        });
        serveConnection();
        const digest = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
        const provider = {
            ...fixture, revision: 6, config: { ...fixture.config, allow },
            brokerCredential: {
                v: 1 as const, homeId: 'home-id', brokerId: 'private-id', owner, entryDigest: digest,
                permission: { permissionId: '2ea589ea-5c45-47c7-ab55-22107e42d441', permissionDigest: digest },
                callbackUrl: 'https://private.example/v1/broker/oauth/callback',
                returnUrl: 'https://identity-home.example/oauth/' + fixture.id + '/callback',
            },
        };
        answer('identity.providers.list', { items: [provider], unreadableCount: 0 });
        const providerUpdate = path('identity.providers.update');
        const secret = 'issuer-fixture-reentered-secret';
        vi.mocked(Modal.prompt).mockReset().mockResolvedValueOnce(null).mockResolvedValueOnce(secret);
        try {
            const screen = await renderDetail();
            await waitForHomeGovernance(() => expect(screen.findByTestId('identity-settings-allowed-domains')?.props.value).toBe('example.test'));
            expect(screen.findByTestId('identity-settings-allowed-users')?.props.value).toBe('member');
            expect(screen.findByTestId('identity-settings-groups-any')?.props.value).toBe('platform');
            expect(screen.findByTestId('identity-settings-groups-all')?.props.value).toBe('employees');
            await act(async () => screen.changeTextByTestId('identity-settings-allowed-domains', 'other.test'));
            await screen.pressByTestIdAsync('identity-settings-save');
            expect(Modal.prompt).toHaveBeenCalledWith(t('identityAdministration.clientSecret'),
                expect.stringContaining(provider.config.issuer), expect.objectContaining({ inputType: 'secure-text' }));
            expect(vi.mocked(Modal.prompt).mock.calls[0]?.[1]).toContain(provider.config.clientId);
            expect(vi.mocked(Modal.prompt).mock.calls[0]?.[1]).toContain(t('identityAdministration.oidcSecretAgainForRules'));
            expect(harness.requestsFor(providerUpdate)).toHaveLength(0);
            expect(harness.requestsFor(HOME_BROKER_ENTRIES_PATH_V1)).toHaveLength(0);
            expect(screen.findByTestId('identity-settings-allowed-domains')?.props.value).toBe('other.test');
            expect(screen.findByTestId('identity-settings-save')?.props.disabled).toBe(false);

            await harness.requireUiApproval(serverId, 'identity.providers.update');
            vi.mocked(Modal.confirm).mockClear();
            await screen.pressByTestIdAsync('identity-settings-save');
            await waitForHomeGovernance(() => {
                expect(screen.findByTestId('identity-connection-failure')).not.toBeNull();
                expect(screen.getTextContent()).toContain(t('identityAdministration.errorKeysOtherDevice'));
            });
            expect(Modal.confirm).toHaveBeenCalledOnce();
            expect(harness.artifacts(serverId).list()).toHaveLength(0);
            expect(screen.findByTestId('identity-provider-withdrawal-warning')).toBeNull();
            expect(screen.findByTestId('identity-settings-allowed-domains')?.props.value).toBe('other.test');
            expect(screen.findByTestId('identity-settings-save')?.props.disabled).toBe(false);
            expect(harness.requestsFor(updatePath)).toHaveLength(0);
            expect(harness.requestsFor(providerUpdate)).toHaveLength(0);
            expect(harness.requestsFor(HOME_BROKER_ENTRIES_PATH_V1)).toHaveLength(0);
        } finally {
            vi.mocked(Modal.prompt).mockReset();
        }
    });

    it('keeps both saved OIDC group lists when editing an allowed user', async () => {
        const action = 'teams.identity.connections.settings.update';
        const groupsAny = ['Platform, Infra, Core', 'Product'];
        const groupsAll = ['Ops, On-call, East', 'Employees'];
        connection = teamIdentityConnectionFixture({
            allowedActions: [action],
            settings: { v: 1, kind: 'oidc', allowedUsers: [], allowedEmailDomains: [], groupsAny, groupsAll },
        });
        harness.answer(serverId, updatePath, { select: input => {
            const update = input as { settings: TeamIdentityConnectionV1['settings'] };
            connection = { ...connection, revision: connection.revision + 1, settings: update.settings };
            return { body: homeDomainActionOutputSchemaV1(action).parse({ connection }) };
        } });
        const screen = await renderDetail();
        await act(async () => screen.changeTextByTestId('identity-settings-allowed-users', 'alice@example.com'));
        await screen.pressByTestIdAsync('identity-settings-save');
        expect(harness.requestsFor(updatePath)[0]?.input).toMatchObject({
            settings: { allowedUsers: ['alice@example.com'], groupsAny, groupsAll },
        });
        await screen.unmount();
        const reopened = await renderDetail();
        expect(reopened.findByTestId('identity-settings-groups-any')?.props.value).toBe(groupsAny.join('\n'));
        expect(reopened.findByTestId('identity-settings-groups-all')?.props.value).toBe(groupsAll.join('\n'));
    });

    it('keeps a failed mapping read distinct from an empty mapping list', async () => {
        harness.answer(serverId, bindingPath, { status: 503, body: { error: 'home_unreachable' } });
        const screen = await renderDetail();
        await waitForHomeGovernance(() => expect(screen.findByTestId('identity-group-bindings-retry')).not.toBeNull());
        expect(screen.getTextContent()).not.toContain(t('identityAdministration.unmapped'));
    });

    it('loads native Groups only for the open mapping chooser and distinguishes loading, empty, and retryable failure', async () => {
        const held = createDeferred<void>();
        harness.answer(serverId, groupsPath, { body: TeamGroupsPageV1Schema.parse({ items: [], nextCursor: null }), respondAfter: held.promise });
        const screen = await renderDetail();
        expect(harness.requestsFor(groupsPath)).toHaveLength(0);
        await screen.pressByTestIdAsync('identity-group-map-existing');
        await waitForHomeGovernance(() => expect(screen.findByTestId('identity-group-native-loading')).not.toBeNull());
        await act(async () => held.resolve());
        await waitForHomeGovernance(() => expect(screen.findByTestId('identity-group-native-empty')).not.toBeNull());
        harness.answer(serverId, groupsPath, { status: 503, body: { error: 'home_unreachable' } });
        await publishConnection();
        await waitForHomeGovernance(() => expect(screen.findByTestId('identity-group-native-error')).not.toBeNull());
        harness.answer(serverId, groupsPath, { body: TeamGroupsPageV1Schema.parse({ items: [], nextCursor: null }) });
        const reads = harness.requestsFor(groupsPath).length;
        await screen.pressByTestIdAsync('identity-group-native-retry');
        await waitForHomeGovernance(() => expect(screen.findByTestId('identity-group-native-empty')).not.toBeNull());
        expect(harness.requestsFor(groupsPath)).toHaveLength(reads + 1);
    });

    it('asks for the connection to be enabled before a Group can be mapped', async () => {
        connection = teamIdentityConnectionFixture({ enabled: false, firstEnabledAt: null, state: 'disabled' });
        const screen = await renderDetail();
        expect(screen.findByTestId('identity-group-map-existing')?.props.disabled).toBe(true);
        expect(screen.getTextContent()).toContain(t('identityAdministration.mapAfterEnable'));

        connection = teamIdentityConnectionFixture({ revision: 2 });
        await publishConnection();
        await waitForHomeGovernance(() => expect(screen.findByTestId('identity-group-map-existing')?.props.disabled).toBe(false));
        expect(screen.getTextContent()).not.toContain(t('identityAdministration.mapAfterEnable'));
    });

    it('gives every Team identity restriction field its translated accessible name', async () => {
        const screen = await renderDetail();

        expect(screen.findByTestId('identity-settings-allowed-users')?.props.accessibilityLabel)
            .toBe(t('teams.authentication.detail.allowedUsers'));
        expect(screen.findByTestId('identity-settings-allowed-domains')?.props.accessibilityLabel)
            .toBe(t('teams.authentication.detail.allowedDomains'));
        expect(screen.findByTestId('identity-settings-groups-any')?.props.accessibilityLabel)
            .toBe(t('identityAdministration.groupsAny'));
        expect(screen.findByTestId('identity-settings-groups-all')?.props.accessibilityLabel)
            .toBe(t('identityAdministration.groupsAll'));

        connection = {
            ...connection,
            provider: { id: 'provider-github', kind: 'github_app_identity', displayName: 'GitHub' },
            externalReference: { v: 1, kind: 'github_app_identity', installationId: 'installation-1' },
            settings: { v: 1, kind: 'github_app_identity', organizationLogin: 'example' },
            lastObservation: { v: 1, kind: 'github_app_identity' },
        };
        await publishConnection();
        await waitForHomeGovernance(() => expect(screen.findByTestId('identity-settings-organization')).not.toBeNull());

        expect(screen.findByTestId('identity-settings-organization')?.props.accessibilityLabel)
            .toBe(t('teams.authentication.detail.organization'));
    });

    it('presents WorkOS provider, strategy, and status values without exposing raw wire enums', async () => {
        connection = {
            ...connection,
            provider: { id: 'provider-workos', kind: 'workos_sso', displayName: 'Acme SSO' },
            externalReference: {
                v: 1,
                kind: 'workos_sso',
                organizationId: 'organization-1',
                connectionId: null,
            },
            settings: { v: 1, kind: 'workos_sso' },
            allowedActions: ['teams.identity.workos.reconcile'],
            lastObservation: {
                v: 1,
                kind: 'workos_sso',
                presentation: {
                    displayName: 'Ok',
                    strategy: 'SAML',
                    status: 'active',
                    lastCheckedAt: 1,
                },
            },
        };
        answer('teams.identity.workos.reconcile', {
                connection, outcome: 'selection_required',
                candidates: [
                    { connectionId: 'candidate-1', displayName: 'Primary', strategy: 'SAML', status: 'active' },
                    { connectionId: 'candidate-2', displayName: 'Backup', strategy: 'SAML', status: 'active' },
                ],
        });
        const screen = await renderDetail();

        expect(screen.findByTestId('identity-connection-provider')).toBeNull();
        expect(screen.getTextContent()).toContain(t('identityAdministration.providerWorkosSso'));
        expect(findTestInstanceByTypeContainingText(screen.findByTestId('identity-workos-current-connection')!, 'Text',
            `Ok · ${t('identityAdministration.workosStrategySaml')} · ${t('identityAdministration.active')}`)).toBeDefined();

        await screen.pressByTestIdAsync('team-identity-workos-reconcile');
        const candidate = screen.findByTestId('identity-workos-candidate:candidate-1');
        expect(findTestInstanceByTypeContainingText(candidate!, 'Text',
            `${t('identityAdministration.workosStrategySaml')} · ${t('identityAdministration.active')}`)).toBeDefined();
        expect(screen.getTextContent()).not.toContain('SAML · active');
    });

    it('explains a blocked removal through each typed blocker and labels the sole-login count truthfully', async () => {
        connection = {
            ...connection,
            allowedActions: ['teams.identity.connections.remove'],
        };
        answer('teams.identity.connections.remove.preview', {
                v: 1, canRemove: false,
                connection: connection,
                impact: { linkedAccounts: 3, accountsRequiringAlternateLogin: 2, directorySources: 1, externalGroupBindings: 0, managedMemberships: 0 },
                blockers: ['account_would_lose_login', 'directory_source_in_use'],
        });
        const { Modal } = await import('@/modal');
        const { identityAdministrationFailureMessage, identityAdministrationFailureRecoveryLabel } = await import('@/components/settings/identity/identityAdministrationFailure');
        const screen = await renderDetail();

        await screen.pressByTestIdAsync('team-identity-remove');

        expect(harness.requestsFor(path('teams.identity.connections.remove.preview'))).toHaveLength(1);
        expect(Modal.confirm).not.toHaveBeenCalled();
        expect(Modal.alertAsync).toHaveBeenCalledTimes(1);
        const body = String(vi.mocked(Modal.alertAsync).mock.calls[0]?.[1]);
        // Each blocker leads with its own count when the preview carries one,
        // then names where it is resolved; zero counts never appear.
        expect(body).toContain(t('identityAdministration.removeBlockedAlternateLogins', { count: 2 }));
        expect(body).toContain(identityAdministrationFailureRecoveryLabel('alternate_login'));
        expect(body).toContain(t('identityAdministration.removeBlockedDirectories', { count: 1 }));
        expect(body).toContain(identityAdministrationFailureRecoveryLabel('directory'));
        expect(body).not.toContain(t('identityAdministration.removeBlockedGroups', { count: 0 }));
        expect(body).not.toContain(identityAdministrationFailureMessage('account_would_lose_login'));
        expect(body).not.toContain(t('identityAdministration.needsTest'));
    });

    it('does not consume or refresh when the callback has no result handle', async () => {
        await renderDetail({ purpose: 'identity_connection_test', resultHandle: null, error: null });
        await waitForHomeGovernance(() => expect(routerSetParamsMock).toHaveBeenCalledOnce());
        expect(harness.requestsFor(consumePath)).toHaveLength(0);
        expect(harness.requestsFor(listPath)).toHaveLength(1);
    });

    it('shows the sanitized diagnostics the consumed result carried', async () => {
        answer('teams.identity.connections.test.consume', { connection, diagnostics: {
            subjectPresent: true, loginAvailable: true, emailAvailable: true, emailVerified: false,
            groups: { state: 'complete', count: 2 }, eligibility: { status: 'ineligible', rules: [{ kind: 'email_domains', matched: false }] },
            mappedGroups: [{ id: 'group-1', name: { kind: 'available', label: { content: { t: 'plain', v: 'Engineering' }, recipientEnvelope: null } } }],
        } });
        const screen = await renderDetail({ purpose: 'identity_connection_test', resultHandle: 'result-1', error: null });
        await waitForHomeGovernance(() => expect(findTestInstanceByTypeContainingText(screen.findByTestId('identity-test-diagnostics:mappedGroups')!, 'Text', 'Engineering')).toBeDefined());
        expect(screen.findByTestId('identity-test-diagnostics:rule:email_domains')).not.toBeNull();
        expect(harness.requestsFor(consumePath)).toHaveLength(1);
        expect(harness.requestsFor(listPath).length).toBeGreaterThan(1);
    });

    it('applies returned diagnostics after native Ask confirmation without replaying the consume mutation', async () => {
        await harness.requireUiApproval(serverId, 'teams.identity.connections.test.consume');
        answer('teams.identity.connections.test.consume', { connection, diagnostics: {
            subjectPresent: true, loginAvailable: true, emailAvailable: true, emailVerified: true,
            groups: { state: 'complete', count: 0 }, eligibility: { status: 'eligible', rules: [] }, mappedGroups: [],
        } });
        const screen = await renderDetail({ purpose: 'identity_connection_test', resultHandle: 'result-1', error: null });
        await waitForHomeGovernance(() => expect(screen.findByTestId('identity-test-diagnostics:subject')).not.toBeNull());
        expect(Modal.confirm).toHaveBeenCalledOnce();
        expect(harness.requestsFor(consumePath)).toHaveLength(1);
        expect(harness.requestsFor(listPath).length).toBeGreaterThan(1);
    });

    it('shows the returned provider refusal after clearing the browser or installed App callback', async () => {
        const refused = { purpose: 'identity_connection_test', resultHandle: null, error: 'oidc_client_authentication_failed' } as const;
        const message = 'The provider didn’t accept this connection’s client ID or client secret.';
        const screen = await renderDetail(refused);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(message));
        expect(routerReplaceMock).not.toHaveBeenCalled();
        expect(routerSetParamsMock).toHaveBeenCalledWith({
            flow: undefined, purpose: undefined, resultHandle: undefined, error: undefined,
        });
        await screen.update(<IdentityConnectionDetailScreen serverId={serverId} teamId="team-1" connectionId="connection-1" />);
        expect(screen.getTextContent()).toContain(message);
        announceMock.mockClear();
        await screen.update(<IdentityConnectionDetailScreen serverId={serverId} teamId="team-1" connectionId="connection-1" testReturn={refused} />);
        await waitForHomeGovernance(() => expect(announceMock).toHaveBeenCalledWith(message));
        expect(harness.requestsFor(consumePath)).toHaveLength(0);
    });

    it('does not publish a refresh when the Home refuses the result', async () => {
        harness.answer(serverId, consumePath, { status: 403, body: { error: 'team_forbidden' } });
        await renderDetail({ purpose: 'identity_connection_test', resultHandle: 'result-1', error: null });
        await waitForHomeGovernance(() => expect(routerSetParamsMock).toHaveBeenCalledOnce());
        expect(harness.requestsFor(consumePath)).toHaveLength(1);
        expect(harness.requestsFor(listPath)).toHaveLength(1);
    });

    it('shows a busy return state and blocks mutations while a test result is being consumed', async () => {
        connection.allowedActions = ['teams.identity.connections.test.start', 'teams.identity.connections.disable'];
        const held = createDeferred<void>();
        harness.answer(serverId, consumePath, { body: { connection }, respondAfter: held.promise });
        const screen = await renderDetail({ purpose: 'identity_connection_test', resultHandle: 'result-1', error: null });
        await waitForHomeGovernance(() => expect(harness.requestsFor(consumePath)).toHaveLength(1));
        expect(screen.findByTestId('identity-connection-test-status')?.props.accessibilityState?.busy).toBe(true);
        expect(screen.findByTestId('team-identity-test')?.props.disabled).toBe(true);
        expect(screen.findByTestId('team-identity-disable')?.props.disabled).toBe(true);
        await act(async () => held.resolve());
        await waitForHomeGovernance(() => expect(routerSetParamsMock).toHaveBeenCalledOnce());
    });

    it('opens the exact Team test URL after native Ask confirmation through the immediate completion', async () => {
        connection.allowedActions = ['teams.identity.connections.test.start'];
        await harness.requireUiApproval(serverId, 'teams.identity.connections.test.start');
        answer('teams.identity.connections.test.start', { authorizeUrl: 'https://id.example/approved', attemptId: 'attempt-1' });
        const screen = await renderDetail();
        await screen.pressByTestIdAsync('team-identity-test');
        expect(Modal.confirm).toHaveBeenCalledOnce();
        expect(openExternalUrlMock).toHaveBeenCalledWith('https://id.example/approved');
    });

    it('opens and marks the WorkOS portal after native Ask confirmation and refreshes on return', async () => {
        workos({ externalReference: { v: 1, kind: 'workos_sso', organizationId: null, connectionId: null }, allowedActions: ['teams.identity.workos.adminPortalLink.create'] });
        await harness.requireUiApproval(serverId, 'teams.identity.workos.adminPortalLink.create');
        answer('teams.identity.workos.adminPortalLink.create', { url: 'https://workos.example/approved' });
        const screen = await renderDetail();
        await screen.pressByTestIdAsync('team-identity-workos-sso');
        expect(Modal.confirm).toHaveBeenCalledOnce();
        expect(openExternalUrlMock).toHaveBeenCalledWith('https://workos.example/approved');
        const reads = harness.requestsFor(listPath).length;
        await act(async () => reactNativeWebAppState.emit('active'));
        await waitForHomeGovernance(() => expect(harness.requestsFor(listPath).length).toBeGreaterThan(reads));
    });

    it('hands Directory Sync setup to the directory journey instead of opening a second portal return flow', async () => {
        connection = {
            ...connection,
            provider: { id: 'provider-1', kind: 'workos_sso', displayName: 'WorkOS' },
            externalReference: { v: 1, kind: 'workos_sso', organizationId: 'organization-1', connectionId: 'workos-connection-a' },
            settings: { v: 1, kind: 'workos_sso' },
            lastObservation: null,
            allowedActions: ['teams.identity.workos.adminPortalLink.create'],
        };
        const screen = await renderDetail();

        await screen.pressByTestIdAsync('team-identity-workos-directory');

        expect(routerPushMock).toHaveBeenCalledWith(
            `/settings/teams/${serverId}/team-1/authentication/directory`,
        );
        expect(harness.requestsFor(updatePath)).toHaveLength(0);
        expect(openExternalUrlMock).not.toHaveBeenCalled();
    });

    it.each([
        { kind: 'oidc', ask: false },
        { kind: 'github_app_identity', ask: false },
        { kind: 'oidc', ask: true },
        { kind: 'github_app_identity', ask: true },
    ] as const)('keeps later $kind edits after Save (confirmation: $ask)', async ({ kind, ask }) => {
        const action = 'teams.identity.connections.settings.update';
        const oidc = kind === 'oidc';
        const field = oidc ? 'identity-settings-allowed-users' : 'identity-settings-organization';
        const submitted = oidc ? 'first@example.com' : 'first-org';
        const later = oidc ? 'second@example.com' : 'second-org';
        connection.allowedActions = [action];
        if (!oidc) {
            connection = {
                ...connection,
                provider: { id: 'provider-github', kind, displayName: 'GitHub' },
                externalReference: { v: 1, kind, installationId: 'installation-1' },
                settings: { v: 1, kind, organizationLogin: 'original-org' },
                lastObservation: { v: 1, kind },
            };
        }
        if (ask) await harness.requireUiApproval(serverId, action);

        const held = createDeferred<void>();
        harness.answer(serverId, updatePath, { select: async input => {
            await held.promise;
            const update = input as { settings: TeamIdentityConnectionV1['settings'] };
            connection = { ...connection, revision: connection.revision + 1, settings: update.settings };
            return { body: homeDomainActionOutputSchemaV1(action).parse({ connection }) };
        } });
        const screen = await renderDetail();
        await act(async () => screen.changeTextByTestId(field, submitted));
        screen.pressByTestId('identity-settings-save');
        await waitForHomeGovernance(() => expect(harness.requestsFor(updatePath)).toHaveLength(1));
        if (ask) expect(Modal.confirm).toHaveBeenCalledOnce();
        expect(screen.findByTestId(field)?.props.editable).toBe(true);
        await act(async () => screen.changeTextByTestId(field, later));

        const reads = harness.requestsFor(listPath).length;
        await act(async () => held.resolve());
        await waitForHomeGovernance(() => expect(harness.requestsFor(listPath).length).toBeGreaterThan(reads));
        await waitForHomeGovernance(() => expect(screen.findByTestId(field)?.props.editable).toBe(true));
        expect(screen.findByTestId(field)?.props.value).toBe(later);
        expect(screen.findByTestId('identity-settings-save')?.props.disabled).toBe(false);

        await screen.pressByTestIdAsync('identity-settings-save');
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(updatePath).map(request => request.input)).toMatchObject([
                { expectedRevision: 1, settings: oidc ? { allowedUsers: [submitted] } : { organizationLogin: submitted } },
                { expectedRevision: 2, settings: oidc ? { allowedUsers: [later] } : { organizationLogin: later } },
            ]);
        });
    });

    it.each([
        { kind: 'oidc', changedElsewhere: false },
        { kind: 'github_app_identity', changedElsewhere: false },
        { kind: 'oidc', changedElsewhere: true },
        { kind: 'github_app_identity', changedElsewhere: true },
    ] as const)('keeps $kind fields open while the list is read again after Save (changed elsewhere: $changedElsewhere)', async ({ kind, changedElsewhere }) => {
        const action = 'teams.identity.connections.settings.update';
        const oidc = kind === 'oidc';
        const fields = oidc
            ? ['identity-settings-allowed-users', 'identity-settings-allowed-domains', 'identity-settings-groups-any', 'identity-settings-groups-all']
            : ['identity-settings-organization'];
        const field = fields[0]!;
        const later = oidc ? 'second@example.com' : 'second-org';
        connection.allowedActions = [action];
        if (!oidc) {
            connection = {
                ...connection,
                provider: { id: 'provider-github', kind, displayName: 'GitHub' },
                externalReference: { v: 1, kind, installationId: 'installation-1' },
                settings: { v: 1, kind, organizationLogin: 'original-org' },
                lastObservation: { v: 1, kind },
            };
        }
        harness.answer(serverId, updatePath, { select: input => {
            const update = input as { settings: TeamIdentityConnectionV1['settings'] };
            connection = { ...connection, revision: connection.revision + 1, settings: update.settings };
            return { body: homeDomainActionOutputSchemaV1(action).parse({ connection }) };
        } });
        const screen = await renderDetail();
        await act(async () => screen.changeTextByTestId(field, oidc ? 'first@example.com' : 'first-org'));
        const reread = createDeferred<void>();
        harness.answer(serverId, listPath, { select: async () => {
            await reread.promise;
            return { body: TeamIdentityConnectionListResultV1Schema.parse({
                items: [connection], eligibleProviders: [], memberSignInUrl: null,
                admissionModeApplicability: { v: 1, modes: { invite_only: { status: 'available' }, provisioned: { status: 'available' }, jit: { status: 'available' } } },
            }) };
        } });
        // The Home also announces the saved change, so the Team itself is read again.
        const teamReread = createDeferred<void>();
        harness.answer(serverId, '/v1/teams/get', { select: async () => {
            await teamReread.promise;
            return { body: teamSummaryFixture({ archivedAt: null, capabilities: teamCapabilitiesFixture({ manageAuthentication: true }) }) };
        } });
        const reads = harness.requestsFor(listPath).length;
        const teamReads = harness.requestsFor('/v1/teams/get').length;
        await screen.pressByTestIdAsync('identity-settings-save');
        await act(async () => publishHomeAccountChange(serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1]));
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(listPath).length).toBeGreaterThan(reads);
            expect(harness.requestsFor('/v1/teams/get').length).toBeGreaterThan(teamReads);
        });

        for (const testID of [...fields, 'identity-external-group-id']) expect(screen.findByTestId(testID)?.props.editable).toBe(true);
        await act(async () => screen.changeTextByTestId(field, later));
        // Another Save waits until the list is current again.
        expect(screen.findByTestId('identity-settings-save')?.props.disabled).toBe(true);
        if (changedElsewhere) connection = { ...connection, revision: connection.revision + 1 };
        await act(async () => { reread.resolve(); teamReread.resolve(); });

        if (changedElsewhere) {
            await waitForHomeGovernance(() => expect(screen.findByTestId('identity-settings-reload-conflict')).not.toBeNull());
            expect(screen.findByTestId('identity-settings-save')?.props.disabled).toBe(true);
        } else {
            await waitForHomeGovernance(() => expect(screen.findByTestId('identity-settings-save')?.props.disabled).toBe(false));
        }
        expect(screen.findByTestId(field)?.props.value).toBe(later);
        if (changedElsewhere) {
            expect(harness.requestsFor(updatePath)).toHaveLength(1);
            return;
        }
        await screen.pressByTestIdAsync('identity-settings-save');
        await waitForHomeGovernance(() => expect(harness.requestsFor(updatePath)).toHaveLength(2));
        expect(harness.requestsFor(updatePath)[1]?.input).toMatchObject({
            expectedRevision: 2, settings: oidc ? { allowedUsers: [later] } : { organizationLogin: later },
        });
    });

    it('requires reloading and reapplying a preserved draft before saving against a refreshed revision', async () => {
        connection.allowedActions = ['teams.identity.connections.settings.update'];
        harness.answer(serverId, updatePath, { status: 409, body: { error: 'identity_connection_conflict' } });
        const screen = await renderDetail();
        await act(async () => {
            screen.changeTextByTestId('identity-settings-allowed-users', 'alice@example.com');
        });

        await act(async () => {
            connection = { ...connection, revision: 2 };
            publishHomeAccountChange(serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1]);
        });
        expect(screen.findByTestId('identity-settings-save')?.props.disabled).toBe(true);
        expect(harness.requestsFor(updatePath)).toHaveLength(0);

        await waitForHomeGovernance(() => expect(screen.findByTestId('identity-settings-reload-conflict')).not.toBeNull());
        await screen.pressByTestIdAsync('identity-settings-reload-conflict');
        expect(screen.findByTestId('identity-settings-allowed-users')?.props.value).toBe('');
        expect(screen.findByTestId('identity-settings-save')?.props.disabled).toBe(true);
        await act(async () => {
            screen.changeTextByTestId('identity-settings-allowed-users', 'alice@example.com');
        });
        await screen.pressByTestIdAsync('identity-settings-save');

        expect(harness.requestsFor(updatePath)[0]?.input).toMatchObject({
            expectedRevision: 2,
            settings: expect.objectContaining({
                kind: 'oidc',
                allowedUsers: ['alice@example.com'],
            }),
        });
    });

    it('refreshes a server CAS conflict and waits for the newer connection revision before retry', async () => {
        connection.allowedActions = ['teams.identity.connections.settings.update'];
        harness.answer(serverId, updatePath, { status: 409, body: { error: 'identity_connection_conflict' } });
        const screen = await renderDetail();
        await act(async () => screen.changeTextByTestId('identity-settings-allowed-users', 'alice@example.com'));
        const reads = harness.requestsFor(listPath).length;
        await screen.pressByTestIdAsync('identity-settings-save');
        await waitForHomeGovernance(() => expect(harness.requestsFor(listPath).length).toBeGreaterThan(reads));
        expect(screen.findByTestId('identity-settings-save')?.props.disabled).toBe(true);
        expect(screen.findByTestId('identity-settings-reload-conflict')).toBeNull();
        await screen.pressByTestIdAsync('identity-settings-refresh-conflict');
        connection = teamIdentityConnectionFixture({ ...connection, revision: 2 });
        await publishConnection();
        await waitForHomeGovernance(() => expect(screen.findByTestId('identity-settings-reload-conflict')).not.toBeNull());
        expect(screen.findByTestId('identity-settings-refresh-conflict')).toBeNull();
        answer('teams.identity.connections.settings.update', { connection: { ...connection, revision: 3 } });
        await screen.pressByTestIdAsync('identity-settings-reload-conflict');
        expect(screen.findByTestId('identity-settings-allowed-users')?.props.value).toBe('');
        await act(async () => screen.changeTextByTestId('identity-settings-allowed-users', 'alice@example.com'));
        await screen.pressByTestIdAsync('identity-settings-save');
        expect(harness.requestsFor(updatePath).at(-1)?.input).toMatchObject({ expectedRevision: 2, settings: { allowedUsers: ['alice@example.com'] } });
    });

    it('refreshes the authoritative projection when a lifecycle CAS loses', async () => {
        connection.allowedActions = ['teams.identity.connections.disable'];
        harness.answer(serverId, path('teams.identity.connections.disable'), { status: 409, body: { error: 'identity_connection_conflict' } });
        const screen = await renderDetail();
        const reads = harness.requestsFor(listPath).length;
        await screen.pressByTestIdAsync('team-identity-disable');
        await waitForHomeGovernance(() => expect(harness.requestsFor(listPath).length).toBeGreaterThan(reads));
        expect(screen.findByTestId('identity-connection-failure')).not.toBeNull();
    });

    it('disables every connection mutation when the Team is read-only', async () => {
        readOnly = true;
        connection = {
            ...connection,
            allowedActions: [
                'teams.identity.connections.settings.update',
                'teams.identity.connections.test.start',
                'teams.identity.connections.enable',
                'teams.identity.workos.adminPortalLink.create',
                'teams.identity.workos.reconcile',
                'teams.identity.connections.remove',
            ],
        };
        const screen = await renderDetail();

        expect(screen.findByTestId('identity-settings-allowed-users')?.props.editable).toBe(false);
        expect(screen.findByTestId('identity-external-group-id')?.props.editable).toBe(false);
        for (const testID of [
            'identity-settings-save',
            'identity-group-map-existing',
            'team-identity-test',
            'team-identity-enable',
            'team-identity-remove',
        ]) {
            expect(screen.findByTestId(testID)?.props.disabled).toBe(true);
        }
    });

    it('disables the WorkOS setup step and connection controls when the Team is read-only', async () => {
        readOnly = true;
        connection = {
            ...connection,
            provider: { id: 'provider-1', kind: 'workos_sso', displayName: 'WorkOS' },
            externalReference: { v: 1, kind: 'workos_sso', organizationId: null, connectionId: null },
            settings: { v: 1, kind: 'workos_sso' },
            lastObservation: null,
            enabled: false,
            firstEnabledAt: null,
            state: 'setting_up',
            allowedActions: ['teams.identity.workos.adminPortalLink.create', 'teams.identity.connections.remove'],
        };
        const screen = await renderDetail();

        for (const testID of ['team-identity-workos-sso', 'team-identity-workos-directory', 'team-identity-remove']) {
            expect(screen.findByTestId(testID)?.props.disabled).toBe(true);
        }
    });

    it('blocks stale allowed actions while the authoritative connection projection refreshes', async () => {
        connection.allowedActions = ['teams.identity.connections.settings.update', 'teams.identity.connections.test.start', 'teams.identity.connections.disable'];
        const screen = await renderDetail();
        const held = createDeferred<void>();
        harness.answer(serverId, listPath, { body: TeamIdentityConnectionListResultV1Schema.parse({ items: [connection], eligibleProviders: [], memberSignInUrl: null,
            admissionModeApplicability: { v: 1, modes: { invite_only: { status: 'available' }, provisioned: { status: 'available' }, jit: { status: 'available' } } } }), respondAfter: held.promise });
        await act(async () => publishHomeAccountChange(serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1]));
        await waitForHomeGovernance(() => expect(screen.findByTestId('team-identity-test')?.props.disabled).toBe(true));
        expect(screen.findByTestId('identity-settings-save')?.props.disabled).toBe(true);
        expect(screen.findByTestId('team-identity-disable')?.props.disabled).toBe(true);
        await act(async () => held.resolve());
    });

    it('opens the shared editor for the Team-owned provider attached to this connection', async () => {
        const provider = (await import('@/dev/testkit/fixtures/homeGovernanceFixtures')).managedIdentityProviderFixture({ owner: { kind: 'team', teamId: 'team-1' }, id: 'provider-1' });
        answer('identity.providers.list', { items: [provider], unreadableCount: 0 });
        const screen = await renderDetail();
        await waitForHomeGovernance(() => expect(screen.findByTestId('team-identity-provider-edit')).not.toBeNull());
        await screen.pressByTestIdAsync('team-identity-provider-edit');
        expect(routerPushMock).toHaveBeenCalledWith(`/settings/teams/${serverId}/team-1/authentication/connection-1/edit?providerId=provider-1`);
    });

    it.each([
        { enabled: false, state: 'unavailable', says: true },
        { enabled: true, state: 'unavailable', says: false },
        { enabled: true, state: 'connected', says: false },
    ] as const)('says the next steps beside Unavailable only while the Team-owned provider was never validated ($enabled, $state)', async ({ enabled, state, says }) => {
        const provider = (await import('@/dev/testkit/fixtures/homeGovernanceFixtures')).managedIdentityProviderFixture({ owner: { kind: 'team', teamId: 'team-1' }, id: 'provider-1', enabled });
        answer('identity.providers.list', { items: [provider], unreadableCount: 0 });
        connection = teamIdentityConnectionFixture({ state });
        const screen = await renderDetail();
        await waitForHomeGovernance(() => expect(screen.findByTestId('team-identity-provider-edit')).not.toBeNull());
        expect(screen.getTextContent().includes(t('identityAdministration.oidcValidateNext'))).toBe(says);
    });

    it('puts the only setup action on the current WorkOS step and keeps later steps inert', async () => {
        connection = {
            ...connection,
            provider: { id: 'provider-1', kind: 'workos_sso', displayName: 'WorkOS' },
            externalReference: { v: 1, kind: 'workos_sso', organizationId: 'organization-1', connectionId: null },
            settings: { v: 1, kind: 'workos_sso' },
            lastObservation: null,
            enabled: false,
            firstEnabledAt: null,
            state: 'connected',
            allowedActions: [
                'teams.identity.workos.reconcile',
                'teams.identity.workos.adminPortalLink.create',
                'teams.identity.connections.test.start',
                'teams.identity.connections.enable',
            ],
        };
        answer('teams.identity.workos.reconcile', { outcome: 'setting_up', connection });
        const screen = await renderDetail();

        // Step 1 is done: the portal stays reachable as a quiet reopen, not as the next step.
        expect(screen.findByTestId('team-identity-workos-sso')).not.toBeNull();
        // Steps 3 and 4 are upcoming: neither offers its action yet.
        expect(screen.findByTestId('team-identity-test')).toBeNull();
        expect(screen.findByTestId('team-identity-enable')).toBeNull();

        await screen.pressByTestIdAsync('team-identity-workos-reconcile');
        expect(harness.requestsFor(path('teams.identity.workos.reconcile'))[0]?.input).toMatchObject({ connectionId: 'connection-1' });
    });

    it.each([false, true])('requires explicit WorkOS selection when a draft candidate is also offered (%s)', async (hasDraft) => {
        // Choosing a candidate permanently fixes the provider namespace for
        // every future identity under this binding, so the commit is the
        // explicit "Use <name>" action, not a tap on a row.
        connection = {
            ...connection,
            provider: { id: 'provider-1', kind: 'workos_sso', displayName: 'WorkOS' },
            externalReference: { v: 1, kind: 'workos_sso', organizationId: 'organization-1', connectionId: null },
            settings: { v: 1, kind: 'workos_sso' },
            lastObservation: null,
            enabled: false,
            firstEnabledAt: null,
            allowedActions: ['teams.identity.workos.reconcile', 'teams.identity.workos.connection.set'],
        };
        answer('teams.identity.workos.reconcile', {
                connection, outcome: 'selection_required',
                candidates: [
                    { connectionId: 'workos-connection-a', displayName: 'Acme SAML', strategy: 'saml', status: 'active' },
                    ...(hasDraft ? [{ connectionId: 'workos-connection-b', displayName: 'Acme OIDC', strategy: 'oidc', status: 'draft' }] : []),
                ],
        });
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockClear();
        const screen = await renderDetail();

        await screen.pressByTestIdAsync('team-identity-workos-reconcile');

        expect(announceMock).toHaveBeenCalledWith(t('identityAdministration.workosChooseConnection'));
        const candidate = screen.findByTestId('identity-workos-candidate:workos-connection-a');
        expect(candidate?.props.role).toBe('radio');
        expect(candidate?.props['aria-checked']).toBe(false);
        const draft = screen.findByTestId('identity-workos-candidate:workos-connection-b');
        if (hasDraft) expect(draft?.props.disabled).toBe(true);
        else expect(draft).toBeNull();
        // Nothing is committed until a candidate is chosen.
        expect(screen.findByTestId('team-identity-workos-use')?.props.disabled).toBe(true);

        answer('teams.identity.workos.connection.set', { connection });
        await screen.pressByTestIdAsync('identity-workos-candidate:workos-connection-a');
        expect(harness.requestsFor(path('teams.identity.workos.connection.set'))).toHaveLength(0);
        expect(screen.findByTestId('identity-workos-candidate:workos-connection-a')?.props['aria-checked']).toBe(true);

        await screen.pressByTestIdAsync('team-identity-workos-use');
        expect(Modal.confirm).not.toHaveBeenCalled();
        expect(harness.requestsFor(path('teams.identity.workos.connection.set'))[0]?.input).toMatchObject({ connectionId: 'connection-1', workosConnectionId: 'workos-connection-a' });
    });

    it('names the Teams that accept a Home sign-in connection, and says so when none do', async () => {
        const render = async (teamsUsingIt?: { teamId: string; name: string }[]) => {
            const homeConnection = HomeIdentityConnectionV1Schema.parse({ ...connection, teamId: null,
                provider: { id: 'provider-workos', kind: 'workos_sso', displayName: 'Northwind' },
                externalReference: { v: 1, kind: 'workos_sso', organizationId: 'organization-1', connectionId: 'workos-connection-1' },
                settings: { v: 1, kind: 'workos_sso' }, lastObservation: null, ...(teamsUsingIt ? { teamsUsingIt } : {}) });
            harness.answer(serverId, path('home.identity.connections.list'), { body: HomeIdentityConnectionListResultV1Schema.parse({
                items: [homeConnection], eligibleProviders: [],
            }) });
            const screen = await renderScreen(<IdentityConnectionDetailContent scope={{ serverId, accountId: 'account-1' }} teamId={null} connectionId="connection-1" mutationsAvailable />);
            await waitForHomeGovernance(() => expect(screen.findByTestId('identity-workos-current-connection')).not.toBeNull());
            return screen;
        };
        const used = await render([{ teamId: 'platform', name: 'Platform' }, { teamId: 'design', name: 'Design' }]);
        expect(findTestInstanceByTypeContainingText(used.findByTestId('identity-connection-teams-using-it')!, 'Text', 'Platform, Design')).toBeDefined();
        await used.unmount();
        const unused = await render([]);
        expect(findTestInstanceByTypeContainingText(unused.findByTestId('identity-connection-teams-using-it')!, 'Text', t('identityAdministration.homeTeamsUsingItNone'))).toBeDefined();
        await unused.unmount();
        const unknown = await render(undefined);
        expect(unknown.findByTestId('identity-connection-teams-using-it')).toBeNull();
    });


});
