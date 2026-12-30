import * as React from 'react';
import { act } from 'react-test-renderer';
import { Platform } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ManagedGitHubAppsListOutputV1Schema, MANAGED_GITHUB_APP_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/identity/githubApps';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDeferred } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { renderScreen, findTestInstanceByTypeContainingText } from '@/dev/testkit/render/renderScreen';
import type { ManagedGitHubAppSurface } from './managedGitHubAppSurface';
import { homeAdministrationGitHubAppPath, homeAdministrationGitHubAppEditPath, homeAdministrationPoliciesPath, homeAdministrationSignInProvidersPath } from '../governance/homeAdministrationRoutes';
import { teamAuthenticationPath, teamDirectoryPath, teamGitHubAppEditPath, teamGitHubAppPath } from '../../teams/teamsRoutes';

const routeParams = vi.hoisted(() => ({ value: {} as Record<string, string> }));
const replaceMock = vi.hoisted(() => vi.fn());
const pushMock = vi.hoisted(() => vi.fn());
const openPopup = vi.fn(() => null);
const assignLocation = vi.fn();
const previousPlatform = Platform.OS;
const approvalPendingMock = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ params: () => routeParams.value, router: { replace: replaceMock, push: pushMock } }).module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { ManagedGitHubAppDetailContent } = await import('./ManagedGitHubAppDetailScreen');
const { ManagedGitHubAppEditorContent } = await import('./ManagedGitHubAppEditorScreen');
const { consumePendingGitHubAppManifestSetup, consumePendingGitHubAppVerification } = await import('./githubAppOAuthReturn');
const { Modal } = await import('@/modal');
const listPath = '/v1/identity/github-apps/list';
/** A page about one App asks for that App in the address (`?registrationId=`). */
const listReads = () => harness.requests.filter(request => request.path.split('?')[0] === listPath);
const createPath = '/v1/identity/github-apps/create';
const manifestPath = '/v1/identity/github-apps/manifest-setup/start';
const manifestUrl = 'https://github-home.test/manifest/setup';
const verifyPath = '/v1/identity/github-apps/verify-installation';
const removePath = '/v1/identity/github-apps/remove';
const apps = ManagedGitHubAppsListOutputV1Schema.parse({
    registrations: [{
        id: 'registration-1', owner: { kind: 'home' }, githubHost: 'https://github.com',
        githubAppId: '12', githubClientId: 'Iv1.client', githubAppSlug: 'happier',
        githubOwnerId: '22', githubOwnerLogin: 'happier-dev', revision: 2, securityRevision: 1,
        state: 'verified',
        secretHealth: { clientSecretConfigured: true, privateKeyConfigured: true, webhookSecretConfigured: true },
        lastVerifiedAt: '2026-09-01T10:00:00.000Z', createdAt: '2026-08-01T10:00:00.000Z',
        updatedAt: '2026-09-01T10:00:00.000Z',
    }],
    installations: [{
        id: 'installation-1', registrationId: 'registration-1', githubInstallationId: '1',
        githubOrganizationId: '2', githubOrganizationLogin: 'happier-dev', repositorySelection: 'all',
        revision: 1, state: 'verified', verifiedPermissions: {}, verifiedEvents: [],
        suspendedAt: null, lastVerifiedAt: null,
        teamConsumers: [
            {
                team: { id: 'team-1', name: 'Acme' },
                binding: {
                    kind: 'identity_connection', id: 'connection-1',
                    providerInstanceId: 'provider-1', enabled: true,
                },
            },
            {
                team: { id: 'team-1', name: 'Acme' },
                binding: { kind: 'directory_source', id: 'source-1', state: 'active' },
            },
        ],
    }],
});

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
const surface: Mutable<Omit<ManagedGitHubAppSurface, "scope" | "routes">> & { scope: Mutable<ManagedGitHubAppSurface["scope"]>; routes: Mutable<ManagedGitHubAppSurface["routes"]> } = {
    scope: { serverId: '', accountId: 'account-1' },
    owner: { kind: 'home' as const },
    mutationsAvailable: true,
    routes: {
        detail: (id: string) => homeAdministrationGitHubAppPath(surface.scope.serverId, id),
        edit: (id: string) => homeAdministrationGitHubAppEditPath(surface.scope.serverId, id),
        signIn: homeAdministrationPoliciesPath(''),
    },
    githubEnterpriseOriginPolicyPath: homeAdministrationSignInProvidersPath(''),
    onApprovalPending: approvalPendingMock,
};

async function renderReady(content: React.ReactElement) {
    const screen = await renderScreen(content);
    await waitForHomeGovernance(() => expect(listReads().length).toBeGreaterThan(0));
    // Lists settle through the real Action client before a registration is available.
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('github-app-loading')).toBeNull();
        expect(screen.findByTestId('github-app-editor-loading')).toBeNull();
    });
    return screen;
}

async function changeText(screen: Awaited<ReturnType<typeof renderScreen>>, values: Readonly<Record<string, string>>) {
    await act(async () => {
        for (const [testID, value] of Object.entries(values)) screen.changeTextByTestId(testID, value);
    });
}

async function addGitHubHome() {
    surface.scope.serverId = await harness.addHome({ name: 'GitHub Home', serverUrl: 'https://github-home.test', accountId: 'account-1' });
    surface.routes.signIn = homeAdministrationPoliciesPath(surface.scope.serverId);
    surface.routes.directory = teamDirectoryPath({ serverId: surface.scope.serverId, teamId: 'team-1' });
    surface.githubEnterpriseOriginPolicyPath = homeAdministrationSignInProvidersPath(surface.scope.serverId);
    harness.answer(surface.scope.serverId, listPath, { body: apps });
}

beforeEach(async () => {
    standardCleanup();
    routeParams.value = {};
    Platform.OS = 'web';
    openPopup.mockClear();
    assignLocation.mockReset();
    vi.stubGlobal('open', openPopup);
    vi.stubGlobal('window', Object.assign(new EventTarget(), globalThis.window, {
        localStorage: globalThis.localStorage,
        location: { assign: assignLocation },
    }));
    await harness.reset();
    await addGitHubHome();
    replaceMock.mockReset(); pushMock.mockReset(); approvalPendingMock.mockReset();
    vi.mocked(Modal.confirm).mockReset().mockResolvedValue(true);
    consumePendingGitHubAppManifestSetup(); consumePendingGitHubAppVerification('registration-1');
});

afterEach(async () => {
    if (Platform.OS === 'ios') await harness.reset();
    standardCleanup();
    vi.unstubAllGlobals();
    Platform.OS = previousPlatform;
});

describe('managed GitHub App present-user mutations', () => {
    it('routes identity and directory setup to their canonical owners without claiming facet state', async () => {
        const screen = await renderReady(
            <ManagedGitHubAppDetailContent surface={surface} registrationId="registration-1" />,
        );

        expect(findTestInstanceByTypeContainingText(screen.findByTestId('github-app-sign-in')!, 'Text', 'identityAdministration.githubFacetConfigure')).toBeDefined();
        expect(findTestInstanceByTypeContainingText(screen.findByTestId('github-app-directory')!, 'Text', 'identityAdministration.githubFacetConfigure')).toBeDefined();
        expect(findTestInstanceByTypeContainingText(screen.findByTestId('github-app-team-consumer:identity_connection:connection-1')!, 'Text', 'Acme')).toBeDefined();
        expect(findTestInstanceByTypeContainingText(screen.findByTestId('github-app-team-consumer:directory_source:source-1')!, 'Text', 'identityAdministration.githubFacetDirectory')).toBeDefined();
        expect(findTestInstanceByTypeContainingText(screen.findByTestId('github-app-installation:installation-1')!, 'Text', 'identityAdministration.githubVerified')).toBeDefined();

        await screen.pressByTestIdAsync('github-app-sign-in');
        await screen.pressByTestIdAsync('github-app-directory');

        expect(pushMock).toHaveBeenNthCalledWith(1, surface.routes.signIn);
        expect(pushMock).toHaveBeenNthCalledWith(2, surface.routes.directory);
    });

    it('keeps installation verification fields read-only when mutations are unavailable', async () => {
        const screen = await renderReady(
            <ManagedGitHubAppDetailContent
                surface={{ ...surface, mutationsAvailable: false }}
                registrationId="registration-1"
            />,
        );

        expect(screen.findByTestId('github-installation-id')?.props.editable).toBe(false);
        expect(screen.findByTestId('github-organization-id')?.props.editable).toBe(false);
        expect(screen.findByTestId('github-installation-verify')?.props.disabled).toBe(true);
        expect(screen.findByTestId('github-app-edit')?.props.disabled).toBe(true);
    });

    it('preserves a Home-owned create draft and opens the exact Home policy after an unapproved enterprise origin', async () => {
        harness.answer(surface.scope.serverId, createPath, { status: 409, body: { error: 'github_enterprise_origin_not_approved' } });
        const screen = await renderReady(
            <ManagedGitHubAppEditorContent
                surface={surface}
                manifestReturn={{ kind: 'home', serverId: surface.scope.serverId }}
            />,
        );
        await changeText(screen, {
            'github-app-host': 'https://github.corp.example',
            'github-app-id': '12',
            'github-app-client-id': 'Iv1.client',
            'github-app-private-key': 'private-key',
        });

        await screen.pressByTestIdAsync('github-app-save');

        expect(replaceMock).not.toHaveBeenCalled();
        expect(Boolean(screen.findByTestId('github-app-save')!.props.accessibilityState?.busy)).toBe(false);
        expect(screen.findByTestId('github-app-host')?.props.value).toBe('https://github.corp.example');
        expect(screen.findByTestId('github-app-private-key')?.props.value).toBe('connectedServicesSettings.secretDocumentAdded');
        expect(findTestInstanceByTypeContainingText(screen.findByTestId('github-enterprise-origin-policy')!, 'Text', 'homeGovernance.githubEnterpriseOrigins')).toBeDefined();
        expect(screen.findAll((node) => node.props.description
            === 'identityAdministration.githubEnterpriseOriginNotApproved')).not.toHaveLength(0);

        await screen.pressByTestIdAsync('github-enterprise-origin-policy');
        expect(pushMock).toHaveBeenCalledWith(homeAdministrationSignInProvidersPath(surface.scope.serverId));
    });

    it('offers the same exact-Home recovery from installation verification without reporting success', async () => {
        harness.answer(surface.scope.serverId, verifyPath, { status: 409, body: { error: 'github_enterprise_origin_not_approved' } });
        const screen = await renderReady(
            <ManagedGitHubAppDetailContent surface={surface} registrationId="registration-1" />,
        );
        await changeText(screen, {
            'github-installation-id': '3',
            'github-organization-id': '4',
        });

        await screen.pressByTestIdAsync('github-installation-verify');

        expect(openPopup).not.toHaveBeenCalled();
        expect(Boolean(screen.findByTestId('github-installation-verify')!.props.disabled)).toBe(false);
        expect(findTestInstanceByTypeContainingText(screen.findByTestId('github-enterprise-origin-policy')!, 'Text', 'homeGovernance.githubEnterpriseOrigins')).toBeDefined();
        await screen.pressByTestIdAsync('github-enterprise-origin-policy');
        expect(pushMock).toHaveBeenCalledWith(homeAdministrationSignInProvidersPath(surface.scope.serverId));
    });

    it('does not invent Home policy navigation for a Team-owned GitHub App', async () => {
        harness.answer(surface.scope.serverId, createPath, { status: 409, body: { error: 'github_enterprise_origin_not_approved' } });
        const { githubEnterpriseOriginPolicyPath: _homePolicyPath, ...sharedSurface } = surface;
        const teamSurface = {
            ...sharedSurface,
            owner: { kind: 'team' as const, teamId: 'team-1' },
        };
        const screen = await renderReady(
            <ManagedGitHubAppEditorContent
                surface={teamSurface}
                manifestReturn={{ kind: 'team', serverId: surface.scope.serverId, teamId: 'team-1' }}
            />,
        );
        await changeText(screen, {
            'github-app-host': 'https://github.corp.example',
            'github-app-id': '12',
            'github-app-client-id': 'Iv1.client',
            'github-app-private-key': 'private-key',
        });

        await screen.pressByTestIdAsync('github-app-save');

        expect(screen.findByTestId('github-enterprise-origin-policy')).toBeNull();
        expect(pushMock).not.toHaveBeenCalled();
    });

    it('explains an unenumerated Home failure instead of printing its code', async () => {
        harness.answer(surface.scope.serverId, verifyPath, { status: 422, body: { error: 'github_installation_unverified' } });
        const screen = await renderReady(
            <ManagedGitHubAppDetailContent surface={surface} registrationId="registration-1" />,
        );

        await changeText(screen, {
            'github-installation-id': '1',
            'github-organization-id': '2',
        });
        await screen.pressByTestIdAsync('github-installation-verify');

        // The classifier's answer, not the wire enum. A raw code here is the
        // regression: it is unlocalized and means nothing to an administrator.
        const footers = screen.findAll((node) => typeof node.props.description === 'string'
            && node.props.description.length > 0);
        expect(footers.map((node) => node.props.description))
            .not.toContain('github_installation_unverified');
        expect(footers.map((node) => node.props.description))
            .toContain('identityAdministration.error');
    });

    it.each(['save', 'manifest'] as const)('starts one %s request when pressed twice before React renders busy state', async kind => {
        const held = createDeferred<void>();
        const path = kind === 'save' ? createPath : manifestPath;
        harness.answer(surface.scope.serverId, path, { body: kind === 'save'
            ? MANAGED_GITHUB_APP_ACTION_OUTPUT_SCHEMAS_V1['identity.githubApps.create'].parse({ registration: apps.registrations[0] })
            : MANAGED_GITHUB_APP_ACTION_OUTPUT_SCHEMAS_V1['identity.githubApps.manifestSetup.start'].parse({ authorizeUrl: manifestUrl }), respondAfter: held.promise });
        const screen = await renderReady(<ManagedGitHubAppEditorContent surface={surface} manifestReturn={{ kind: 'home', serverId: surface.scope.serverId }} />);
        await changeText(screen, kind === 'save'
            ? { 'github-app-id': '12', 'github-app-client-id': 'Iv1.client', 'github-app-private-key': 'private-key' }
            : { 'github-manifest-app-name': 'Happier' });
        act(() => {
            screen.pressByTestId(kind === 'save' ? 'github-app-save' : 'github-manifest-start');
            screen.pressByTestId(kind === 'save' ? 'github-app-save' : 'github-manifest-start');
        });
        await waitForHomeGovernance(() => expect(harness.requestsFor(path)).toHaveLength(1));
        expect(assignLocation).not.toHaveBeenCalled();
        await act(async () => held.resolve());
        if (kind === 'manifest') {
            await waitForHomeGovernance(() => expect(assignLocation).toHaveBeenCalledWith(manifestUrl));
            expect(openPopup).not.toHaveBeenCalled();
            expect(consumePendingGitHubAppManifestSetup()).toEqual({ kind: 'home', serverId: surface.scope.serverId });
        }
    });

    it.each([
        { kind: 'create', path: createPath, field: 'github-app-client-id' },
        { kind: 'update', path: '/v1/identity/github-apps/update', field: 'github-app-client-id' },
        { kind: 'manifest', path: manifestPath, field: 'github-manifest-app-name' },
        { kind: 'manifest', path: manifestPath, field: 'github-manifest-organization', native: true },
    ] as const)('locks $kind fields until the Home replies and restores the draft on failure', async fixture => {
        const { kind, path, field } = fixture;
        if ('native' in fixture) {
            await harness.reset();
            Platform.OS = 'ios';
            await addGitHubHome();
        }
        const held = createDeferred<void>();
        harness.answer(surface.scope.serverId, path, { status: 500, body: { error: 'internal_error' }, respondAfter: held.promise });
        const screen = await renderReady(<ManagedGitHubAppEditorContent surface={surface}
            {...(kind === 'update' ? { registrationId: 'registration-1' } : {})}
            manifestReturn={{ kind: 'home', serverId: surface.scope.serverId }} />);
        if (kind === 'manifest') await screen.pressByTestIdAsync('github-manifest-organization-toggle');
        const values: Record<string, string> = kind === 'manifest' ? { 'github-manifest-app-name': 'Docs', 'github-manifest-organization': 'docs-org' } : kind === 'update'
            ? { 'github-app-client-id': 'Iv1.changed' }
            : { 'github-app-client-id': 'Iv1.changed', 'github-app-id': '12', 'github-app-private-key': 'private-key' };
        await changeText(screen, values);
        const input = () => screen.findByTestId(field)!;
        const organization = () => screen.findByTestId('github-manifest-organization-toggle');
        const submit = kind === 'manifest' ? 'github-manifest-start' : 'github-app-save';
        act(() => { screen.pressByTestId(submit); });
        try {
            await waitForHomeGovernance(() => expect(harness.requestsFor(path)).toHaveLength(1));
            expect(input().props.editable).toBe(false);
            if (kind === 'manifest') expect(organization()?.props.disabled).toBe(true);
        } finally {
            await act(async () => held.resolve());
        }
        await waitForHomeGovernance(() => expect(input().props.editable).toBe(true));
        expect(input().props.value).toBe(field === 'github-manifest-organization' ? 'docs-org' : kind === 'manifest' ? 'Docs' : 'Iv1.changed');
        if (kind === 'update') {
            expect(screen.findByTestId('github-app-host')?.props.editable).toBe(false);
            expect(screen.findByTestId('github-app-id')?.props.editable).toBe(false);
        }
        if (kind === 'manifest') expect(organization()!.props.disabled).toBeFalsy();
        expect(replaceMock).not.toHaveBeenCalled();
        expect(assignLocation).not.toHaveBeenCalled();
    });

    it.each(['create', 'update', 'manifest', 'verify', 'remove'] as const)('waits for native Ask before a %s effect and continues through the real success path', async kind => {
        const action = kind === 'manifest' ? 'identity.githubApps.manifestSetup.start' : kind === 'verify'
            ? 'identity.githubApps.verifyInstallation' : kind === 'update' ? 'identity.githubApps.update'
            : kind === 'remove' ? 'identity.githubApps.remove' : 'identity.githubApps.create';
        const path = kind === 'manifest' ? manifestPath : kind === 'verify' ? verifyPath
            : kind === 'update' ? '/v1/identity/github-apps/update' : kind === 'remove' ? removePath : createPath;
        await harness.requireUiApproval(surface.scope.serverId, action);
        let confirm: ((value: boolean) => void) | undefined;
        // Removing an installation first asks its destructive confirmation, then native Ask.
        if (kind === 'remove') vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        vi.mocked(Modal.confirm).mockImplementationOnce(() => new Promise(resolve => { confirm = resolve; }));
        const value = kind === 'manifest' ? { authorizeUrl: manifestUrl }
            : kind === 'verify' ? { authorizeUrl: 'https://github-home.test/verify/authorize', attemptId: 'attempt-1' }
            : kind === 'remove' ? { removed: true } : { registration: apps.registrations[0] };
        harness.answer(surface.scope.serverId, path, { body: MANAGED_GITHUB_APP_ACTION_OUTPUT_SCHEMAS_V1[action].parse(value) });
        const detail = kind === 'verify' || kind === 'remove';
        const screen = await renderReady(detail
            ? <ManagedGitHubAppDetailContent surface={surface} registrationId="registration-1" />
            : <ManagedGitHubAppEditorContent surface={surface} manifestReturn={{ kind: 'home', serverId: surface.scope.serverId }} registrationId={kind === 'update' ? 'registration-1' : undefined} />);
        await changeText(screen, kind === 'manifest' ? { 'github-manifest-app-name': 'Happier' }
            : kind === 'verify' ? { 'github-installation-id': '3', 'github-organization-id': '4' }
            : kind === 'remove' ? {} : kind === 'update' ? { 'github-app-client-id': 'Iv1.changed' }
            : { 'github-app-id': '12', 'github-app-client-id': 'Iv1.client', 'github-app-private-key': 'private-key' });
        const control = kind === 'manifest' ? 'github-manifest-start' : kind === 'verify' ? 'github-installation-verify'
            : kind === 'remove' ? 'github-app-installation-remove:installation-1' : 'github-app-save';
        const pressing = screen.pressByTestIdAsync(control);
        await waitForHomeGovernance(() => expect(confirm).toBeTypeOf('function'));
        expect(harness.requestsFor(path)).toHaveLength(0);
        expect(replaceMock).not.toHaveBeenCalled();
        expect(openPopup).not.toHaveBeenCalled();
        expect(assignLocation).not.toHaveBeenCalled();
        expect(listReads()).toHaveLength(1);
        await act(async () => confirm!(true));
        await pressing;
        expect(harness.requestsFor(path)).toHaveLength(1);
        expect(approvalPendingMock).not.toHaveBeenCalled();
        expect(harness.artifacts(surface.scope.serverId).list()).toEqual([]);
        if (kind === 'manifest') {
            expect(assignLocation).toHaveBeenCalledWith(manifestUrl);
            expect(openPopup).not.toHaveBeenCalled();
            expect(consumePendingGitHubAppManifestSetup()).toEqual({ kind: 'home', serverId: surface.scope.serverId });
        } else if (kind === 'verify') {
            expect(openPopup).toHaveBeenCalledWith('https://github-home.test/verify/authorize', '_blank', 'noopener,noreferrer');
            expect(consumePendingGitHubAppVerification('registration-1')).toEqual({ registrationId: 'registration-1', returnTo: surface.routes.detail('registration-1') });
        } else if (kind === 'remove') {
            await waitForHomeGovernance(() => expect(listReads()).toHaveLength(2));
        } else expect(replaceMock).toHaveBeenCalledWith(surface.routes.detail('registration-1'));
    });

    it.each(['home', 'team'] as const)('continues a blocked verification popup and returns to the original %s App', async kind => {
        const address = { serverId: surface.scope.serverId, teamId: 'team-1' };
        const verificationSurface: ManagedGitHubAppSurface = kind === 'home' ? surface : {
            ...surface,
            owner: { kind: 'team', teamId: address.teamId },
            routes: {
                detail: id => teamGitHubAppPath(address, id),
                edit: id => teamGitHubAppEditPath(address, id),
                signIn: teamAuthenticationPath(address),
            },
        };
        harness.answer(address.serverId, listPath, {
            body: { ...apps, registrations: [{ ...apps.registrations[0], owner: verificationSurface.owner }] },
        });
        const held = createDeferred<void>();
        const authorizeUrl = 'https://github-home.test/verify/authorize';
        harness.answer(address.serverId, verifyPath, { body: { authorizeUrl, attemptId: 'attempt-1' }, respondAfter: held.promise });
        const screen = await renderReady(<ManagedGitHubAppDetailContent surface={verificationSurface} registrationId="registration-1" />);
        await changeText(screen, { 'github-installation-id': '3', 'github-organization-id': '4' });

        const pressing = screen.pressByTestIdAsync('github-installation-verify');
        await waitForHomeGovernance(() => expect(harness.requestsFor(verifyPath)).toHaveLength(1));
        expect(screen.findByTestId('github-installation-continue')).toBeNull();
        expect(openPopup).not.toHaveBeenCalled();
        await act(async () => held.resolve());
        await pressing;

        expect(openPopup).toHaveBeenCalledExactlyOnceWith(authorizeUrl, '_blank', 'noopener,noreferrer');
        expect(screen.findByTestId('github-installation-continue')).not.toBeNull();
        expect(assignLocation).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('github-installation-continue');
        expect(assignLocation).toHaveBeenCalledExactlyOnceWith(authorizeUrl);
        expect(harness.requestsFor(verifyPath).map(request => request.input)).toEqual([
            expect.objectContaining({ owner: verificationSurface.owner, registrationId: 'registration-1' }),
        ]);

        await screen.unmount();
        routeParams.value = {
            provider: 'github-app', flow: 'connect', purpose: 'github_app_installation_verification',
            verified: '1', registrationId: 'registration-1', installationId: 'installation-1',
        };
        const { AuthProvider } = await import('@/auth/context/AuthContext');
        const { default: OAuthProviderReturn } = await import('@/app/(app)/oauth/[provider]');
        const returned = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
        await waitForHomeGovernance(() => expect(replaceMock).toHaveBeenCalledExactlyOnceWith(verificationSurface.routes.detail('registration-1')));
        expect(consumePendingGitHubAppVerification('registration-1')).toBeNull();
        await returned.unmount();
    });

    it('keeps an older verification continuation away from edited installation IDs', async () => {
        const held = createDeferred<void>();
        const authorizeUrl = 'https://github-home.test/verify/first';
        harness.answer(surface.scope.serverId, verifyPath, { body: { authorizeUrl, attemptId: 'attempt-1' }, respondAfter: held.promise });
        const screen = await renderReady(<ManagedGitHubAppDetailContent surface={surface} registrationId="registration-1" />);
        await changeText(screen, { 'github-installation-id': '3', 'github-organization-id': '4' });

        const pressing = screen.pressByTestIdAsync('github-installation-verify');
        await waitForHomeGovernance(() => expect(harness.requestsFor(verifyPath)).toHaveLength(1));
        await changeText(screen, { 'github-installation-id': '5' });
        await act(async () => held.resolve());
        await pressing;

        expect(harness.requestsFor(verifyPath).map(request => request.input)).toEqual([
            expect.objectContaining({ githubInstallationId: '3', githubOrganizationId: '4' }),
        ]);
        expect(openPopup).toHaveBeenCalledExactlyOnceWith(authorizeUrl, '_blank', 'noopener,noreferrer');
        expect(screen.findByTestId('github-installation-id')?.props.value).toBe('5');
        expect(screen.findByTestId('github-installation-continue')).toBeNull();
    });

    it.each([false, true])('preserves the mounted manifest draft after handoff (manual edit during approval: %s)', async (manualEdit) => {
        await harness.requireUiApproval(surface.scope.serverId, 'identity.githubApps.manifestSetup.start');
        const approval = createDeferred<boolean>();
        vi.mocked(Modal.confirm).mockImplementationOnce(() => approval.promise);
        harness.answer(surface.scope.serverId, manifestPath, { body: { authorizeUrl: manifestUrl } });
        const dispatchBeforeUnload = () => {
            const event = new Event('beforeunload', { cancelable: true });
            window.dispatchEvent(event);
            return event.defaultPrevented;
        };
        let handoffWasPrevented: boolean | undefined;
        // A browser can leave this screen mounted even when assign returns normally.
        assignLocation.mockImplementationOnce(() => { handoffWasPrevented = dispatchBeforeUnload(); });
        const screen = await renderReady(<ManagedGitHubAppEditorContent surface={surface} manifestReturn={{ kind: 'home', serverId: surface.scope.serverId }} />);
        await screen.pressByTestIdAsync('github-manifest-organization-toggle');
        await changeText(screen, { 'github-manifest-app-name': 'Happier', 'github-manifest-organization': 'test-org' });
        await screen.pressByTestIdAsync('github-manifest-start');
        await waitForHomeGovernance(() => expect(Modal.confirm).toHaveBeenCalledOnce());
        expect(harness.requestsFor(manifestPath)).toHaveLength(0);
        expect(dispatchBeforeUnload()).toBe(true);
        if (manualEdit) await changeText(screen, { 'github-app-id': '42' });

        await act(async () => approval.resolve(true));
        await waitForHomeGovernance(() => expect(assignLocation).toHaveBeenCalledWith(manifestUrl));
        await waitForHomeGovernance(() => expect(screen.findByTestId('github-manifest-start')?.props.disabled).toBe(false));

        expect.soft(handoffWasPrevented).toBe(manualEdit);
        expect.soft(screen.findByTestId('github-manifest-app-name')?.props.value).toBe('Happier');
        expect.soft(screen.findByTestId('github-manifest-organization')?.props.value).toBe('test-org');
        expect(consumePendingGitHubAppManifestSetup()).toEqual({ kind: 'home', serverId: surface.scope.serverId });
        expect(dispatchBeforeUnload()).toBe(manualEdit);
        await changeText(screen, { 'github-app-id': '43' });
        expect(dispatchBeforeUnload()).toBe(true);
    });

    it('keeps the organization draft and clears the return record when browser navigation fails', async () => {
        harness.answer(surface.scope.serverId, manifestPath, { body: { authorizeUrl: manifestUrl } });
        assignLocation.mockImplementationOnce(() => { throw new Error('Navigation refused'); });
        const screen = await renderReady(<ManagedGitHubAppEditorContent surface={surface} manifestReturn={{ kind: 'home', serverId: surface.scope.serverId }} />);
        await screen.pressByTestIdAsync('github-manifest-organization-toggle');
        await changeText(screen, { 'github-manifest-app-name': 'Happier', 'github-manifest-organization': 'test-org' });
        await screen.pressByTestIdAsync('github-manifest-start');
        await waitForHomeGovernance(() => expect(screen.findByTestId('github-manifest-start')?.props.disabled).toBe(false));

        expect(screen.findByTestId('github-manifest-app-name')?.props.value).toBe('Happier');
        expect(screen.findByTestId('github-manifest-organization')?.props.value).toBe('test-org');
        expect(consumePendingGitHubAppManifestSetup()).toBeNull();
        const unload = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(unload);
        expect(unload.defaultPrevented).toBe(true);
    });

    it('keeps a declined manifest draft retryable without opening GitHub', async () => {
        await harness.requireUiApproval(surface.scope.serverId, 'identity.githubApps.manifestSetup.start');
        vi.mocked(Modal.confirm).mockResolvedValueOnce(false);
        const screen = await renderReady(<ManagedGitHubAppEditorContent surface={surface} manifestReturn={{ kind: 'home', serverId: surface.scope.serverId }} />);
        await changeText(screen, { 'github-manifest-app-name': 'Happier' });
        await screen.pressByTestIdAsync('github-manifest-start');
        expect(harness.requestsFor(manifestPath)).toHaveLength(0);
        expect(openPopup).not.toHaveBeenCalled();
        expect(Boolean(screen.findByTestId('github-manifest-start')!.props.disabled)).toBe(false);
        expect(screen.findByTestId('github-manifest-app-name')?.props.value).toBe('Happier');
    });
});

describe('GitHub App keys on a Home with a private credential service', () => {
    const homeUrl = 'https://service-home.test';
    const keys = { 'github-app-private-key': 'typed-private-key', 'github-app-client-secret': 'typed-client-secret', 'github-app-webhook-secret': 'typed-webhook-secret' };
    async function openServiceHome(reportedHomeId: string) {
        const browserStorage = installLocalStorageMock();
        const appConfig = await import('@/sync/runtime/appConfig');
        const { encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
        const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
        const { HOME_BROKER_ENTRIES_PATH_V1 } = await import('@happier-dev/protocol/broker/brokerJobV1');
        const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(7));
        // Only an installed App signs for an Account; this test runs in no App at all.
        const installed = vi.spyOn(await import('@/sync/runtime/installedBrokerClient'), 'readInstalledBrokerClient').mockReturnValue('desktop');
        const pin = vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ happierCloudBrokerPin: {
            v: 1, brokerId: 'github-broker', homeId: 'srv_service_home', homeOrigin: homeUrl,
            callbackUrl: 'https://broker.test/v1/broker/oauth/callback', appCallbackUrl: 'https://app.test/oauth/connected-account/callback',
            proofLifetimeMs: 55_000, wrappingKey: { keyId: 'key-1', publicKey: encodeBase64(recipient.publicKey, 'base64url') },
        } });
        surface.scope.serverId = await harness.addHome({ name: 'Service Home', serverUrl: homeUrl, accountId: 'account-1',
            currentAccount: true, accountEncryptionMode: 'plain', serverIdentityId: reportedHomeId });
        harness.answer(surface.scope.serverId, listPath, { body: apps });
        return { entriesPath: HOME_BROKER_ENTRIES_PATH_V1, close: () => { pin.mockRestore(); installed.mockRestore(); browserStorage.restore(); } };
    }
    /** The App as the person sees it, with new keys typed beside it. */
    async function editor(registrationId?: string) {
        const screen = await renderReady(<ManagedGitHubAppEditorContent surface={surface}
            manifestReturn={{ kind: 'home', serverId: surface.scope.serverId }} registrationId={registrationId} />);
        if (registrationId) await waitForHomeGovernance(() => expect(screen.findByTestId('github-app-id')?.props.value).toBe('12'));
        await changeText(screen, { ...keys, ...(registrationId ? {} : { 'github-app-id': '12', 'github-app-client-id': 'Iv1.client' }) });
        expect(screen.findByTestId('github-app-client-secret')?.props.value).toBe(keys['github-app-client-secret']);
        return screen;
    }

    it('signs the GitHub address the person saw, not one the Home names when they save', async () => {
        const home = await openServiceHome('srv_service_home');
        try {
            harness.answer(surface.scope.serverId, `POST ${home.entriesPath}`, { status: 403, body: {} });
            const screen = await editor('registration-1');
            expect(screen.findByTestId('github-app-host')?.props.value).toBe('https://github.com');
            harness.answer(surface.scope.serverId, listPath, { body: { ...apps, registrations: [
                { ...apps.registrations[0], githubHost: 'https://other-github.test', githubAppId: '99' },
            ] } });
            await screen.pressByTestIdAsync('github-app-save');
            await waitForHomeGovernance(() => expect(harness.requestsFor(home.entriesPath)).toHaveLength(1));
            expect(harness.requestsFor(home.entriesPath)[0]!.input).toMatchObject({
                entry: { destination: 'https://github.com', settings: { githubAppId: '12' } },
            });
        } finally {
            home.close();
        }
    });

    it('shows the address GitHub needs before the App is saved', async () => {
        const home = await openServiceHome('srv_service_home');
        try {
            const { resolveBrokerOAuthCallbackV1 } = await import('@happier-dev/protocol/broker/brokerOAuthV1');
            const screen = await editor();
            const address = resolveBrokerOAuthCallbackV1('https://broker.test/v1/broker/oauth/callback', 'https://github.com')!.href;
            expect(findTestInstanceByTypeContainingText(screen.findByTestId('github-app-callback-url')!, 'Text', address)).toBeDefined();
        } finally {
            home.close();
        }
    });

    it('names what is missing instead of replacing only some keys', async () => {
        const home = await openServiceHome('srv_service_home');
        try {
            const screen = await editor('registration-1');
            await changeText(screen, { 'github-app-webhook-secret': '' });
            await screen.pressByTestIdAsync('github-app-save');
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('identityAdministration.githubKeysMissing'));
            expect(harness.requestsFor(home.entriesPath)).toHaveLength(0);
        } finally {
            home.close();
        }
    });

    it('never asks the Home to create the App when the service refuses, and lets the person try again', async () => {
        const home = await openServiceHome('srv_service_home');
        try {
            harness.answer(surface.scope.serverId, `POST ${home.entriesPath}`, { status: 403, body: {} });
            const screen = await renderReady(<ManagedGitHubAppEditorContent surface={surface}
                manifestReturn={{ kind: 'home', serverId: surface.scope.serverId }} />);
            await changeText(screen, { 'github-manifest-app-name': 'Happier' });
            await screen.pressByTestIdAsync('github-manifest-start');
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('identityAdministration.errorKeyServiceRefused'));
            expect(harness.requestsFor(home.entriesPath)).toHaveLength(1);
            expect(harness.requestsFor(manifestPath)).toHaveLength(0);
            expect(screen.findByTestId('github-manifest-start')?.props.disabled).toBeFalsy();
        } finally {
            home.close();
        }
    });

    it.each(['create', 'update'] as const)('sends no key when %s finds another Home at the pinned address', async kind => {
        const home = await openServiceHome('srv_another_home');
        try {
            const screen = await editor(kind === 'update' ? 'registration-1' : undefined);
            await screen.pressByTestIdAsync('github-app-save');
            await waitForHomeGovernance(() => expect(screen.findByTestId('github-app-save')?.props.disabled).toBeFalsy());
            expect(harness.requestsFor(kind === 'create' ? createPath : '/v1/identity/github-apps/update')).toHaveLength(0);
            expect(JSON.stringify(harness.requests.map(request => request.input ?? null))).not.toMatch(/typed-/u);
            expect(replaceMock).not.toHaveBeenCalled();
        } finally {
            home.close();
        }
    });
});
