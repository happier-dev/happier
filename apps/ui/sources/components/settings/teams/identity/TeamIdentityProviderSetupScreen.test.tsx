import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ManagedIdentityProviderV1Schema } from '@happier-dev/protocol/identity/providers';
import { TeamIdentityConnectionListResultV1Schema, TeamIdentityConnectionCreateInputV1Schema } from '@happier-dev/protocol/teams';
import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { managedIdentityProviderFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { teamCapabilitiesFixture, teamSummaryFixture, teamIdentityConnectionFixture } from '@/dev/testkit/fixtures/teamFixtures';

const routerPushMock = vi.hoisted(() => vi.fn());
const routerReplaceMock = vi.hoisted(() => vi.fn());
const openExternalUrlMock = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@/utils/url/openExternalUrl', () => ({ openExternalUrl: openExternalUrlMock }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { replace: routerReplaceMock, push: routerPushMock } }).module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
// Generated app bytes are a build boundary; no identity catalog or owner is replaced.
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', () => ({
    BUNDLED_PLUGIN_UI_APP_ARTIFACTS: [], BUNDLED_PLUGIN_UI_APP_DECLARATIONS: [],
}));
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { TeamIdentityProviderSetupScreen, TeamManagedIdentityProviderEditorScreen } = await import('./TeamIdentityProviderSetupScreen');
const { Modal } = await import('@/modal');
const { getActiveUnsavedChangesGuard, runUnsavedChangesGuard } = await import('@/utils/navigation/runGuardedNavigation');
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');
let serverId: string;
const providerCreatePath = '/v1/identity/providers/create';
const providerUpdatePath = '/v1/identity/providers/update';
const providerSecretPath = '/v1/identity/providers/secret/replace';
const providerValidatePath = '/v1/identity/providers/validate';
const connectionCreatePath = '/v1/teams/identity/connections/create';
const workosCreatePath = '/v1/teams/identity/workos/connection/create';
const portalPath = '/v1/teams/identity/workos/admin-portal-link/create';
function connection(id = 'connection-1', kind: 'oidc' | 'workos_sso' = 'oidc') {
    return teamIdentityConnectionFixture({
        v: 1, id, teamId: 'team-1', provider: { id: 'provider-1', kind, displayName: 'Corporate OIDC' },
        externalReference: kind === 'oidc' ? { v: 1, kind } : { v: 1, kind, organizationId: 'org-1', connectionId: null },
        settings: kind === 'oidc' ? { v: 1, kind, allowedUsers: [], allowedEmailDomains: [], groupsAny: [], groupsAll: [] } : { v: 1, kind },
        enabled: false, firstEnabledAt: null, revision: 1, state: 'disabled', allowedActions: [],
        lastObservation: null, lastSuccessfulTest: null, createdAt: 1, updatedAt: 1,
    });
}
function answerTeam(teamId = 'team-1', archived = false) {
    harness.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture({ id: teamId,
        archivedAt: archived ? 1 : null, capabilities: teamCapabilitiesFixture({ manageAuthentication: true }) }) });
}
async function renderSetup(providerKind: 'oidc' | 'workos_sso' = 'oidc') {
    const screen = await renderScreen(<TeamIdentityProviderSetupScreen serverId={serverId} teamId="team-1" providerKind={providerKind} />);
    await waitForHomeGovernance(() => expect(screen.findByTestId(providerKind === 'oidc' ? 'team-oidc-name' : 'identity-workos-company-name')).not.toBeNull());
    return screen;
}
async function fillOidc(screen: Awaited<ReturnType<typeof renderScreen>>) {
    await act(async () => {
        screen.changeTextByTestId('team-oidc-name', 'Corporate OIDC');
        screen.changeTextByTestId('team-oidc-issuer', 'https://id.example');
        screen.changeTextByTestId('team-oidc-client-id', 'client-1');
        screen.changeTextByTestId('team-oidc-client-secret', 'secret-1');
    });
}

const provider = (revision = 4) => managedIdentityProviderFixture({ owner: { kind: 'team', teamId: 'team-1' }, revision });

beforeEach(async () => {
    standardCleanup();
    resetTeamsSnapshotsForTests();
    resetTeamsDirectoryEngineForTests();
    resetTeamActionClientForTests();
    await harness.reset();
    serverId = await harness.addHome({ name: 'Identity Home', serverUrl: 'https://identity-home.example', accountId: 'account-1', teamsEnabled: true });
    await harness.selectHomes([serverId]);
    answerTeam();
    harness.answer(serverId, providerCreatePath, { body: provider() });
    harness.answer(serverId, providerUpdatePath, { body: provider(5) });
    harness.answer(serverId, providerSecretPath, { body: provider(6) });
    harness.answer(serverId, providerValidatePath, { body: provider(5) });
    harness.answer(serverId, connectionCreatePath, { body: { connection: connection() } });
    routerReplaceMock.mockReset();
    routerPushMock.mockReset();
    openExternalUrlMock.mockReset().mockResolvedValue(true);
    vi.mocked(Modal.confirm).mockReset().mockResolvedValue(true);
});

describe('Team-managed provider editor observation', () => {
    it('replaces only the secret on the Team-owned provider at its original revision', async () => {
        harness.answer(serverId, '/v1/identity/providers/list', { body: { items: [provider()], unreadableCount: 0 } });
        harness.answer(serverId, providerSecretPath, { body: { ...provider(5), securityRevision: 4 } });
        const screen = await renderScreen(<TeamManagedIdentityProviderEditorScreen
            serverId={serverId} teamId="team-1" connectionId="connection-1" providerId="provider-1"
        />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('identity-provider-name')?.props.value).toBe(provider().displayName));
        await act(async () => screen.changeTextByTestId('identity-provider-client-secret', 'replacement-secret'));
        await screen.pressByTestIdAsync('identity-provider-save');
        await waitForHomeGovernance(() => expect(routerReplaceMock).toHaveBeenCalledOnce());

        expect(harness.requestsFor(providerUpdatePath)).toHaveLength(0);
        expect(harness.requestsFor(providerSecretPath).map((request) => request.input)).toEqual([
            { owner: { kind: 'team', teamId: 'team-1' }, id: 'provider-1', expectedRevision: 4, clientSecret: 'replacement-secret' },
        ]);
    });

    it.each([
        { status: 400, code: 'identity_provider_invalid', message: 'homeGovernance.invalidRead', signIn: false },
        { status: 403, code: 'identity_provider_forbidden', message: 'teams.errors.forbidden', signIn: false },
        { status: 403, code: 'team_authentication_required', message: 'session.access.authenticationRequired', signIn: true },
        { status: 503, code: 'team_authentication_unavailable', message: 'teams.credentials.externalApi.authenticationUnavailable', signIn: false },
    ])('shows the exact $code without a Retry', async ({ status, code, message, signIn }) => {
        harness.answer(serverId, '/v1/identity/providers/list', { status, body: { error: code } });
        const screen = await renderScreen(<TeamManagedIdentityProviderEditorScreen
            serverId={serverId} teamId="team-1" connectionId="connection-1" providerId="provider-1"
        />);

        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(message));
        expect(screen.getTextContent().split(message)).toHaveLength(2);
        expect(screen.findByTestId('team-identity-provider-editor-retry')).toBeNull();
        expect(screen.findByTestId('identity-provider-name')).toBeNull();
        if (signIn) {
            await screen.pressByTestIdAsync('team-identity-provider-editor-sign-in');
            const href = routerPushMock.mock.lastCall?.[0];
            expect(new URL(href, 'https://app.example').pathname).toBe('/teams/team-1/sign-in');
        } else {
            expect(screen.findByTestId('team-identity-provider-editor-sign-in')).toBeNull();
        }
        expect(harness.requestsFor('/v1/identity/providers/list')).toHaveLength(1);
    });
});

describe('Team-managed provider validation', () => {
    it.each([
        { status: 403, code: 'team_authentication_required', message: 'session.access.authenticationRequired', signIn: true },
        { status: 503, code: 'team_authentication_unavailable', message: 'teams.credentials.externalApi.authenticationUnavailable', signIn: false },
    ])('keeps the exact $code from validating the saved provider', async ({ status, code, message, signIn }) => {
        harness.answer(serverId, '/v1/identity/providers/list', { body: { items: [provider()], unreadableCount: 0 } });
        harness.answer(serverId, providerValidatePath, { status, body: { error: code } });
        const screen = await renderScreen(<TeamManagedIdentityProviderEditorScreen
            serverId={serverId} teamId="team-1" connectionId="connection-1" providerId="provider-1"
        />);

        await waitForHomeGovernance(() => expect(screen.findByTestId('identity-provider-test')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('identity-provider-test');
        expect(screen.getTextContent().split(message)).toHaveLength(2);
        expect(screen.findByTestId('identity-provider-validation-retry')).toBeNull();
        if (signIn) {
            await screen.pressByTestIdAsync('identity-provider-validation-sign-in');
            const href = routerPushMock.mock.lastCall?.[0];
            expect(new URL(href, 'https://app.example').pathname).toBe('/teams/team-1/sign-in');
        } else {
            expect(screen.findByTestId('identity-provider-test')?.props.disabled).toBe(true);
        }
        expect(harness.requestsFor(providerValidatePath)).toHaveLength(1);
    });
});

describe('TeamIdentityProviderSetupScreen through its real Action clients', () => {
    it('creates nothing for WorkOS until the portal opens, then opens it on the new connection', async () => {
        harness.answer(serverId, '/v1/teams/identity/connections/list', { body: TeamIdentityConnectionListResultV1Schema.parse({
            items: [], memberSignInUrl: null,
            admissionModeApplicability: { v: 1, modes: { invite_only: { status: 'available' }, provisioned: { status: 'available' }, jit: { status: 'available' } } },
            eligibleProviders: [{ v: 1, providerKind: 'workos_sso', providerId: null, displayName: null, owner: 'team',
                availability: { status: 'available', setupChoice: { kind: 'create_managed', actionId: 'teams.identity.workos.connection.create' } } }],
        }) });
        harness.answer(serverId, workosCreatePath, { body: { connection: connection('connection-1', 'workos_sso') } });
        harness.answer(serverId, portalPath, { body: { url: 'https://portal.workos.example/setup' } });
        const screen = await renderSetup('workos_sso');
        await waitForHomeGovernance(() => expect(screen.findByTestId('identity-workos-company-name')?.props.editable).toBe(true));
        await act(async () => screen.changeTextByTestId('identity-workos-company-name', 'Northwind Studio'));
        expect(harness.requestsFor(workosCreatePath)).toHaveLength(0);
        await screen.pressByTestIdAsync('identity-workos-create');
        expect(harness.requests.filter(request => request.path === workosCreatePath || request.path === portalPath)
            .map(request => [request.path, request.input])).toEqual([
            [workosCreatePath, { v: 1, teamId: 'team-1', displayName: 'Northwind Studio' }],
            [portalPath, { v: 1, teamId: 'team-1', connectionId: 'connection-1', intent: 'sso' }],
        ]);
        expect(openExternalUrlMock).toHaveBeenCalledWith('https://portal.workos.example/setup');
        expect(routerReplaceMock).toHaveBeenCalledWith(`/settings/teams/${serverId}/team-1/authentication/connection-1`);
    });

    it.each([
        ['workos_platform_unavailable', 'identityAdministration.errorWorkosPlatformUnavailable'],
        ['identity_provider_unavailable', 'identityAdministration.workosPortalProviderUnavailable'],
    ] as const)('keeps the created connection when opening WorkOS is refused with %s', async (error, message) => {
        harness.answer(serverId, '/v1/teams/identity/connections/list', { body: TeamIdentityConnectionListResultV1Schema.parse({
            items: [], memberSignInUrl: null,
            admissionModeApplicability: { v: 1, modes: { invite_only: { status: 'available' }, provisioned: { status: 'available' }, jit: { status: 'available' } } },
            eligibleProviders: [{ v: 1, providerKind: 'workos_sso', providerId: null, displayName: null, owner: 'team',
                availability: { status: 'available', setupChoice: { kind: 'create_managed', actionId: 'teams.identity.workos.connection.create' } } }],
        }) });
        harness.answer(serverId, workosCreatePath, { body: { connection: connection('connection-1', 'workos_sso') } });
        harness.answer(serverId, portalPath, { status: 503, body: { error } });
        const screen = await renderSetup('workos_sso');
        await act(async () => screen.changeTextByTestId('identity-workos-company-name', 'Northwind Studio'));
        await waitForHomeGovernance(() => expect(screen.findByTestId('identity-workos-create')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('identity-workos-create');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(message));
        expect(screen.findByTestId('identity-workos-create')).toBeNull();
        expect(screen.findByTestId('identity-workos-company-name')).toBeNull();
        expect(routerReplaceMock).not.toHaveBeenCalled();
        expect(openExternalUrlMock).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('identity-workos-continue');
        expect(routerReplaceMock).toHaveBeenCalledWith(`/settings/teams/${serverId}/team-1/authentication/connection-1`);
        expect(harness.requests.filter(request => request.path === workosCreatePath)).toHaveLength(1);
    });

    it('keeps Team-owned provider fields read-only when Team mutations are unavailable', async () => {
        answerTeam('team-1', true);
        const screen = await renderSetup();
        expect(screen.findByTestId('team-oidc-name')?.props.editable).toBe(false);
        expect(screen.findByTestId('team-oidc-allowed-users')?.props.editable).toBe(false);
        expect(screen.findByTestId('team-oidc-create')?.props.disabled).toBe(true);
    });

    it('closes every field, the Team restrictions included, while the provider is being created', async () => {
        const held = createDeferred<void>();
        harness.answer(serverId, providerCreatePath, { body: provider(), respondAfter: held.promise });
        const screen = await renderSetup();
        await fillOidc(screen);
        const saving = screen.pressByTestIdAsync('team-oidc-create');
        await waitForHomeGovernance(() => expect(harness.requestsFor(providerCreatePath)).toHaveLength(1));
        expect(screen.findByTestId('team-oidc-name')?.props.editable).toBe(false);
        expect(screen.findByTestId('team-oidc-allowed-users')?.props.editable).toBe(false);
        await act(async () => held.resolve());
        await saving;
    });

    it('does not carry a provider draft across an exact Team route change', async () => {
        const screen = await renderSetup();
        await fillOidc(screen);
        answerTeam('team-2');
        await screen.update(<TeamIdentityProviderSetupScreen serverId={serverId} teamId="team-2" providerKind="oidc" />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('team-oidc-name')?.props.value).toBe(''));
        expect(screen.findByTestId('team-oidc-client-secret')?.props.value).toBe('');
    });

    it('labels Team-specific restriction fields for screen readers', async () => {
        const screen = await renderSetup();
        expect(screen.findByTestId('team-oidc-allowed-users')?.props.accessibilityLabel).toBe('teams.authentication.detail.allowedUsers');
        expect(screen.findByTestId('team-oidc-allowed-domains')?.props.accessibilityLabel).toBe('teams.authentication.detail.allowedDomains');
        expect(screen.findByTestId('team-oidc-groups-any')?.props.accessibilityLabel).toBe('identityAdministration.groupsAny');
        expect(screen.findByTestId('team-oidc-groups-all')?.props.accessibilityLabel).toBe('identityAdministration.groupsAll');
    });

    it('asks who may sign in once, with the advanced settings open too', async () => {
        const screen = await renderSetup();
        await screen.pressByTestIdAsync('team-oidc-advanced-toggle');
        expect(screen.findByTestId('team-oidc-scopes')).not.toBeNull();
        const shown = (name: string) => screen.findAllByProps({ testID: `team-oidc-${name}` }).length;
        for (const rule of ['allowed-users', 'allowed-domains', 'groups-any', 'groups-all']) expect(shown(rule)).toBe(shown('scopes'));
    });

    it.each([
        ['this Home', 'srv_home_one', 'https://service-home.example'],
        ['another Home at the same address', 'srv_home_two', 'https://service-home.example'],
    ])('with a secret service pinned to %s, shows the callback address or says the App cannot reach it', async (_which, pinnedHomeId, homeOrigin) => {
        const appConfig = await import('@/sync/runtime/appConfig');
        const { resolveBrokerOAuthCallbackV1 } = await import('@happier-dev/protocol/broker/brokerOAuthV1');
        const { encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
        const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
        const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(7));
        const callbackUrl = 'https://broker.test/v1/broker/oauth/callback';
        const pin = vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ ...appConfig.loadAppConfig(), happierCloudBrokerPin: {
            v: 1, brokerId: 'secret-service', homeId: pinnedHomeId, homeOrigin, callbackUrl,
            appCallbackUrl: 'https://app.test/oauth/connected-account/callback', proofLifetimeMs: 55_000,
            wrappingKey: { keyId: 'key-1', publicKey: encodeBase64(recipient.publicKey, 'base64url') },
        } });
        try {
            serverId = await harness.addHome({ name: 'Service Home', serverUrl: homeOrigin, accountId: 'account-1',
                teamsEnabled: true, serverIdentityId: 'srv_home_one' });
            await harness.selectHomes([serverId]);
            answerTeam();
            const screen = await renderScreen(<TeamIdentityProviderSetupScreen serverId={serverId} teamId="team-1" providerKind="oidc" />);
            if (pinnedHomeId === 'srv_home_two') {
                await waitForHomeGovernance(() => expect(screen.findByTestId('team-oidc-secret-service-missing')).not.toBeNull());
                expect(screen.getTextContent()).toContain('identityAdministration.oidcSecretServiceMissingHint');
                expect(screen.findByTestId('team-oidc-client-secret')).toBeNull();
                return;
            }
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('identityAdministration.oidcCallbackAfterIssuer'));
            await act(async () => screen.changeTextByTestId('team-oidc-issuer', 'https://id.example/tenant'));
            const addressFor = (issuer: string) => resolveBrokerOAuthCallbackV1(callbackUrl, issuer)!.href;
            expect(screen.getTextContent()).toContain(addressFor('https://id.example/tenant'));

            // A saved provider moved to another issuer needs that issuer's address, not the saved one.
            const owner = { kind: 'team', teamId: 'team-1' } as const;
            const savedAddress = addressFor('https://id.example');
            const entryDigest = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
            const saved = ManagedIdentityProviderV1Schema.parse({ ...provider(), callbackUrl: savedAddress, brokerCredential: {
                v: 1, owner, homeId: pinnedHomeId, brokerId: 'secret-service', entryDigest,
                permission: { permissionId: '2ea589ea-5c45-47c7-ab55-22107e42d441', permissionDigest: entryDigest },
                returnUrl: `${homeOrigin}/oauth/provider-1/callback`, callbackUrl: savedAddress,
            } });
            harness.answer(serverId, '/v1/identity/providers/list', { body: { items: [saved], unreadableCount: 0 } });
            const editor = await renderScreen(<TeamManagedIdentityProviderEditorScreen
                serverId={serverId} teamId="team-1" connectionId="connection-1" providerId="provider-1" />);
            await waitForHomeGovernance(() => expect(editor.getTextContent()).toContain(savedAddress));
            await act(async () => editor.changeTextByTestId('identity-provider-issuer', 'https://moved.example'));
            expect(editor.getTextContent()).toContain(addressFor('https://moved.example'));
            expect(editor.getTextContent()).not.toContain(savedAddress);
        } finally {
            pin.mockRestore();
        }
    });

    it('creates the Team-owned OIDC provider and attaches that exact provider to the Team', async () => {
        const screen = await renderSetup();
        await fillOidc(screen);
        await act(async () => {
            screen.changeTextByTestId('team-oidc-groups-any', 'Platform, Infra, Core\nProduct');
            screen.changeTextByTestId('team-oidc-groups-all', 'Ops, On-call, East\nEmployees');
        });
        await screen.pressByTestIdAsync('team-oidc-create');
        expect(harness.requestsFor(providerCreatePath)).toHaveLength(1);
        expect(harness.requestsFor(providerCreatePath)[0]?.input).toMatchObject({ owner: { kind: 'team', teamId: 'team-1' } });
        expect(TeamIdentityConnectionCreateInputV1Schema.parse(harness.requestsFor(connectionCreatePath)[0]?.input))
            .toMatchObject({ teamId: 'team-1', providerInstanceId: 'provider-1', settings: {
                groupsAny: ['Platform, Infra, Core', 'Product'],
                groupsAll: ['Ops, On-call, East', 'Employees'],
            } });
        expect(routerReplaceMock).toHaveBeenCalledWith(`/settings/teams/${serverId}/team-1/authentication/connection-1`);
    });

    it.each([
        ['at once', (): void => undefined],
        ['after an Ask', () => harness.requireUiApproval(serverId, 'teams.identity.connections.create')],
    ] as const)('opens the saved connection %s without asking about unsaved changes', async (_when, prepare) => {
        await prepare();
        const opened = vi.fn();
        // The workspace router asks the page's own unsaved-changes guard before it leaves.
        routerReplaceMock.mockImplementation((href: string) => {
            const guard = getActiveUnsavedChangesGuard();
            if (guard) void runUnsavedChangesGuard(guard, () => opened(href)); else opened(href);
        });
        vi.mocked(Modal.alert).mockClear();
        const screen = await renderSetup();
        await fillOidc(screen);
        expect(getActiveUnsavedChangesGuard()?.isDirtyRef.current).toBe(true);
        await screen.pressByTestIdAsync('team-oidc-create');
        await waitForHomeGovernance(() => expect(opened).toHaveBeenCalled());
        expect(opened).toHaveBeenCalledExactlyOnceWith(`/settings/teams/${serverId}/team-1/authentication/connection-1`);
        expect(Modal.alert).not.toHaveBeenCalled();
    });

    it('finishes Team attachment after its native Ask confirmation without an Inbox approval', async () => {
        await harness.requireUiApproval(serverId, 'teams.identity.connections.create');
        const screen = await renderSetup();
        await fillOidc(screen);
        await screen.pressByTestIdAsync('team-oidc-create');
        await waitForHomeGovernance(() => expect(routerReplaceMock).toHaveBeenCalledTimes(1));
        expect(Modal.confirm).toHaveBeenCalledOnce();
        expect(routerReplaceMock).toHaveBeenCalledWith(`/settings/teams/${serverId}/team-1/authentication/connection-1`);
        expect(harness.artifacts(serverId).list()).toHaveLength(0);
    });

    it('makes Team attachment retryable when the native Ask confirmation is declined', async () => {
        await harness.requireUiApproval(serverId, 'teams.identity.connections.create');
        vi.mocked(Modal.confirm).mockResolvedValueOnce(false);
        const screen = await renderSetup();
        await fillOidc(screen);
        await screen.pressByTestIdAsync('team-oidc-create');
        await waitForHomeGovernance(() => expect(Boolean(screen.findByTestId('team-oidc-create')?.props.disabled)).toBe(false));
        expect(harness.requestsFor(connectionCreatePath)).toHaveLength(0);
        expect(routerReplaceMock).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('team-oidc-create');
        await waitForHomeGovernance(() => expect(routerReplaceMock).toHaveBeenCalledOnce());
        expect(harness.requestsFor(providerCreatePath)).toHaveLength(1);
        expect(harness.requestsFor(connectionCreatePath)).toHaveLength(1);
    });

    it('starts Team attachment once when the held provider response settles', async () => {
        const held = createDeferred<void>();
        harness.answer(serverId, providerCreatePath, { body: provider(), respondAfter: held.promise });
        const screen = await renderSetup();
        await fillOidc(screen);
        const saving = screen.pressByTestIdAsync('team-oidc-create');
        await waitForHomeGovernance(() => expect(harness.requestsFor(providerCreatePath)).toHaveLength(1));
        expect(harness.requestsFor(connectionCreatePath)).toHaveLength(0);
        expect(screen.findByTestId('team-oidc-create')?.props.disabled).toBe(true);
        await screen.pressByTestIdAsync('team-oidc-create');
        expect(harness.requestsFor(providerCreatePath)).toHaveLength(1);
        await act(async () => held.resolve());
        await saving;
        expect(harness.requestsFor(connectionCreatePath)).toHaveLength(1);
        expect(routerReplaceMock).toHaveBeenCalledOnce();
    });

    it('settles provider then connection Ask phases without replaying either phase', async () => {
        await harness.requireUiApproval(serverId, 'identity.providers.create');
        await harness.requireUiApproval(serverId, 'teams.identity.connections.create');
        const held = createDeferred<void>();
        harness.answer(serverId, connectionCreatePath, { body: { connection: connection() }, respondAfter: held.promise });
        const screen = await renderSetup();
        await fillOidc(screen);
        const saving = screen.pressByTestIdAsync('team-oidc-create');
        await waitForHomeGovernance(() => expect(harness.requestsFor(connectionCreatePath)).toHaveLength(1));
        expect(Modal.confirm).toHaveBeenCalledTimes(2);
        expect(routerReplaceMock).not.toHaveBeenCalled();
        expect(screen.findByTestId('team-oidc-create')?.props.disabled).toBe(true);
        await screen.pressByTestIdAsync('team-oidc-create');
        expect(harness.requestsFor(providerCreatePath)).toHaveLength(1);
        expect(harness.requestsFor(connectionCreatePath)).toHaveLength(1);
        await act(async () => held.resolve());
        await saving;
        expect(routerReplaceMock).toHaveBeenCalledOnce();
    });

    it('reuses a created provider when attaching the connection is retried', async () => {
        harness.answer(serverId, connectionCreatePath, { status: 503, body: { error: 'home_unreachable' } });
        const screen = await renderSetup();
        await fillOidc(screen);
        await screen.pressByTestIdAsync('team-oidc-create');
        harness.answer(serverId, connectionCreatePath, { body: { connection: connection() } });
        await screen.pressByTestIdAsync('team-oidc-create');
        expect(harness.requestsFor(providerCreatePath)).toHaveLength(1);
        expect(harness.requestsFor(connectionCreatePath)).toHaveLength(2);
        expect(routerReplaceMock).toHaveBeenCalledOnce();
    });

    it('keeps a created provider retryable after the connection response is lost', async () => {
        harness.answer(serverId, connectionCreatePath, { dispatchThenFail: true });
        const screen = await renderSetup();
        await fillOidc(screen);
        await screen.pressByTestIdAsync('team-oidc-create');
        await waitForHomeGovernance(() => expect(screen.findByTestId('team-oidc-create')?.props.disabled).toBe(false));
        harness.answer(serverId, connectionCreatePath, { body: { connection: connection() } });
        await screen.pressByTestIdAsync('team-oidc-create');
        expect(harness.requestsFor(providerCreatePath)).toHaveLength(1);
        expect(harness.requestsFor(connectionCreatePath)).toHaveLength(2);
        expect(routerReplaceMock).toHaveBeenCalledWith(`/settings/teams/${serverId}/team-1/authentication/connection-1`);
    });

    it('uses the shared editor test action for a saved provider awaiting Team attachment', async () => {
        harness.answer(serverId, connectionCreatePath, { status: 503, body: { error: 'home_unreachable' } });
        const screen = await renderSetup();
        await fillOidc(screen);
        await screen.pressByTestIdAsync('team-oidc-create');
        await screen.pressByTestIdAsync('team-oidc-test');
        expect(harness.requestsFor(providerValidatePath)).toHaveLength(1);
        expect(harness.requestsFor(providerValidatePath)[0]?.input).toMatchObject({
            owner: { kind: 'team', teamId: 'team-1' }, id: 'provider-1', expectedRevision: 4, expectedSecurityRevision: 1,
        });
    });

    it('applies provider edits before retrying a failed Team attachment', async () => {
        harness.answer(serverId, connectionCreatePath, { status: 503, body: { error: 'home_unreachable' } });
        const screen = await renderSetup();
        await fillOidc(screen);
        await screen.pressByTestIdAsync('team-oidc-create');
        expect(harness.requestsFor(connectionCreatePath)).toHaveLength(1);
        await waitForHomeGovernance(() => expect(screen.findByTestId('team-oidc-create')?.props.disabled).toBe(false));
        await act(async () => {
            screen.changeTextByTestId('team-oidc-issuer', 'https://new-id.example');
            screen.changeTextByTestId('team-oidc-client-id', 'client-2');
            screen.changeTextByTestId('team-oidc-client-secret', 'secret-2');
            screen.pressByTestId('team-oidc-advanced-toggle');
        });
        await act(async () => screen.changeTextByTestId('team-oidc-scopes', 'openid email'));
        const changed = { ...provider(5), config: { ...provider(5).config, issuer: 'https://new-id.example', clientId: 'client-2', scopes: 'openid email' } };
        harness.answer(serverId, providerUpdatePath, { body: ManagedIdentityProviderV1Schema.parse(changed) });
        harness.answer(serverId, providerSecretPath, { body: ManagedIdentityProviderV1Schema.parse({ ...changed, revision: 6 }) });
        harness.answer(serverId, connectionCreatePath, { body: { connection: connection() } });
        await screen.pressByTestIdAsync('team-oidc-create');
        expect(harness.requestsFor(providerUpdatePath)[0]?.input).toMatchObject({ owner: { kind: 'team', teamId: 'team-1' }, id: 'provider-1', expectedRevision: 4,
            config: { issuer: 'https://new-id.example', clientId: 'client-2', scopes: 'openid email' } });
        expect(harness.requestsFor(providerSecretPath)[0]?.input).toMatchObject({ id: 'provider-1', expectedRevision: 5, clientSecret: 'secret-2' });
        expect(harness.requestsFor(connectionCreatePath)).toHaveLength(2);
        expect(harness.requestsFor(connectionCreatePath)[1]?.input).toMatchObject({ providerInstanceId: 'provider-1' });
    });
});
