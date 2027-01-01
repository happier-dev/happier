import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrokerOAuthStartErrorCodeV1Schema } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { ManagedIdentityProviderErrorCodeV1Schema, ManagedIdentityProviderV1Schema, type ManagedIdentityProviderErrorCodeV1, type ManagedIdentityProviderV1 } from '@happier-dev/protocol/identity/providers';
import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { findTestInstanceByTypeContainingText } from '@/dev/testkit/render/renderScreen';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

const announceMock = vi.hoisted(() => vi.fn());
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const native = await createReactNativeWebMock();
    return { ...native, Platform: { ...native.Platform, OS: 'ios' }, AccessibilityInfo: { ...native.AccessibilityInfo, announceForAccessibility: announceMock } };
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
// Resolve the real Action and review graphs before per-case interaction deadlines.
const restoreActionExecutorLoader = await (await import('@/dev/testkit/harness/actionHomesHttpHarness')).installRealActionExecutorModuleLoader();
await import('@/components/approvals/ActionConfirmationReview');
afterAll(restoreActionExecutorLoader);
const { ManagedOidcProviderEditorContent } = await import('./ManagedIdentityProviderEditorScreen');
const { Modal } = await import('@/modal');
let serverId: string;
const updatePath = '/v1/identity/providers/update';
const validatePath = '/v1/identity/providers/validate';
const settledValidationRefusals = [
    { status: 400, code: 'identity_provider_invalid', message: 'identityAdministration.errorInvalid' },
    { status: 403, code: 'identity_provider_forbidden', message: 'homeGovernance.forbiddenBody' },
    { status: 404, code: 'identity_provider_not_found', message: 'identityAdministration.errorMissing' },
    { status: 409, code: 'identity_provider_unreadable', message: 'identityAdministration.oidcConfigurationUnreadable' },
    { status: 409, code: 'identity_provider_disabled', message: 'identityAdministration.oidcValidationUnavailable' },
    { status: 409, code: 'oidc_endpoint_forbidden', message: 'identityAdministration.oidcEndpointForbidden' },
    { status: 409, code: 'oidc_issuer_mismatch', message: 'identityAdministration.oidcIssuerMismatch' },
] as const;
const validationConflict = 'identity_provider_revision_conflict';
const validationDiscoveryFailed = 'oidc_discovery_failed';

function provider(revision: number): ManagedIdentityProviderV1 {
    return ManagedIdentityProviderV1Schema.parse({
        v: 1,
        owner: { kind: 'home' },
        id: 'provider-1',
        kind: 'oidc',
        displayName: 'Corporate OIDC',
        enabled: false,
        firstEnabledAt: null,
        securityRevision: 3,
        revision,
        config: {
            v: 1,
            kind: 'oidc',
            issuer: 'https://id.example',
            clientId: 'client-1',
            clientAuthenticationMethod: 'client_secret_post',
            scopes: 'openid profile email',
            httpTimeoutSeconds: 15,
            claims: { login: 'preferred_username', email: 'email', groups: 'groups' },
            allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] },
            fetchUserInfo: true,
            storeRefreshToken: false,
            ui: { buttonColor: null, iconHint: null },
        },
        secret: { configured: true, health: 'configured' },
        teamConsumers: [],
        lastSuccessfulTest: null,
        createdByAccountId: 'account-1',
        createdAt: 1,
        updatedAt: 1,
    });
}

function renderEditor(onSaved = vi.fn(() => ({ kind: 'completed' as const }))) {
    return renderScreen(<ManagedOidcProviderEditorContent
        scope={{ serverId, accountId: 'account-1' }} owner={{ kind: 'home' }}
        provider={provider(4)} mutationsAvailable onSaved={onSaved}
    />);
}

beforeEach(async () => {
    standardCleanup();
    await harness.reset();
    serverId = await harness.addHome({ name: 'Identity Home', serverUrl: 'https://identity-home.example', accountId: 'account-1' });
    announceMock.mockClear();
    vi.mocked(Modal.confirm).mockReset().mockResolvedValue(true);
});

describe('managed provider failures through the real Action client', () => {
    it.each([
        ['forbidden', 403, 'identityAdministration.errorForbidden'],
        ['identity_provider_not_found', 404, 'identityAdministration.errorMissing'],
        ['identity_provider_invalid', 400, 'identityAdministration.errorInvalid'],
    ])('explains a %s save failure in its own terms', async (code, status, expected) => {
        harness.answer(serverId, updatePath, { status, body: { error: code } });
        const screen = await renderEditor();
        await act(async () => screen.changeTextByTestId('identity-provider-name', 'Edited OIDC'));
        await screen.pressByTestIdAsync('identity-provider-save');
        expect(screen.getTextContent()).toContain(expected);
    });

    it('keeps a dispatched save with a lost response distinct from an offline preflight', async () => {
        harness.answer(serverId, updatePath, { dispatchThenFail: true });
        const screen = await renderEditor();
        await act(async () => screen.changeTextByTestId('identity-provider-name', 'Edited OIDC'));
        await screen.pressByTestIdAsync('identity-provider-save');
        // An issued write without a response reads as outcome-unknown, the typed cause, not a generic error.
        expect(screen.getTextContent()).toContain('homeGovernance.errorOutcomeUnknown');
        expect(screen.findByTestId('identity-provider-name')?.props.value).toBe('Edited OIDC');
        expect(harness.requestsFor(updatePath)).toHaveLength(1);
    });

    it('announces a failed save through the native accessibility boundary', async () => {
        harness.answer(serverId, updatePath, { status: 403, body: { error: 'forbidden' } });
        const screen = await renderEditor();
        await act(async () => screen.changeTextByTestId('identity-provider-name', 'Edited OIDC'));
        await screen.pressByTestIdAsync('identity-provider-save');
        expect(announceMock).toHaveBeenCalledWith('identityAdministration.errorForbidden');
    });

    it('covers all managed provider refusals the validation route can emit', () => {
        // These codes belong to provider update, removal and the sign-in test. Validation can
        // emit every other managed-provider code through its declared boundary.
        const lifecycleOnly = new Set<ManagedIdentityProviderErrorCodeV1>([
            'identity_provider_issuer_immutable', 'identity_provider_credential_required', 'identity_provider_in_use',
            ...BrokerOAuthStartErrorCodeV1Schema.options,
        ]);
        expect(new Set([
            ...settledValidationRefusals.map(refusal => refusal.code),
            validationConflict,
            validationDiscoveryFailed,
        ])).toEqual(new Set(ManagedIdentityProviderErrorCodeV1Schema.options.filter(code => !lifecycleOnly.has(code))));
    });

    it.each(settledValidationRefusals)('shows the settled $code from configuration validation once and without Retry', async ({ status, code, message }) => {
        harness.answer(serverId, validatePath, { status, body: { error: code } });
        const screen = await renderEditor();
        await screen.pressByTestIdAsync('identity-provider-test');
        expect(screen.getTextContent().split(message)).toHaveLength(2);
        expect(screen.findByTestId('identity-provider-validation-retry')).toBeNull();
        expect(screen.findByTestId('identity-provider-test')?.props.disabled).toBe(true);
        expect(harness.requestsFor(validatePath)).toHaveLength(1);
    });

    it('retries discovery only after an actual upstream failure', async () => {
        harness.answer(serverId, validatePath, { status: 502, body: { error: validationDiscoveryFailed } });
        const screen = await renderEditor();
        await screen.pressByTestIdAsync('identity-provider-test');
        expect(screen.getTextContent().split('identityAdministration.oidcDiscoveryFailed')).toHaveLength(2);
        expect(screen.findByTestId('identity-provider-test')).toBeNull();
        harness.answer(serverId, validatePath, { body: provider(4) });
        await screen.pressByTestIdAsync('identity-provider-validation-retry');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('identityAdministration.validated'));
        expect(harness.requestsFor(validatePath)).toHaveLength(2);
    });

    it('uses the provider returned with a validation revision conflict before allowing another check', async () => {
        const current = { ...provider(5), displayName: 'Current sign-in provider' };
        harness.answer(serverId, validatePath, { status: 409, body: { error: validationConflict, current } });
        const screen = await renderEditor();
        await screen.pressByTestIdAsync('identity-provider-test');
        expect(screen.getTextContent().split('identityAdministration.settingsChangedElsewhere')).toHaveLength(2);
        expect(screen.findByTestId('identity-provider-test')?.props.disabled).toBe(true);
        expect(screen.findByTestId('identity-provider-validation-retry')).toBeNull();
        await screen.pressByTestIdAsync('identity-provider-reload-conflict');
        expect(screen.findByTestId('identity-provider-name')?.props.value).toBe('Current sign-in provider');
        expect(harness.requestsFor(validatePath)).toHaveLength(1);
    });

    it('keeps local field validation ahead of network dispatch', async () => {
        const screen = await renderEditor();
        await act(async () => screen.changeTextByTestId('identity-provider-issuer', 'http://insecure.example'));
        await screen.pressByTestIdAsync('identity-provider-save');
        expect(screen.getTextContent()).toContain('identityAdministration.invalidIssuer');
        expect(harness.requestsFor(updatePath)).toHaveLength(0);
    });

    it('completes an Ask save from the native confirmation without manufacturing an Inbox approval', async () => {
        await harness.requireUiApproval(serverId, 'identity.providers.update');
        harness.answer(serverId, updatePath, { body: { ...provider(5), displayName: 'Edited OIDC' } });
        const onSaved = vi.fn(() => ({ kind: 'completed' as const }));
        const screen = await renderEditor(onSaved);
        await act(async () => screen.changeTextByTestId('identity-provider-name', 'Edited OIDC'));
        await screen.pressByTestIdAsync('identity-provider-save');
        expect(Modal.confirm).toHaveBeenCalledOnce();
        expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ revision: 5, displayName: 'Edited OIDC' }), expect.objectContaining({ onApprovalFailed: expect.any(Function) }));
        expect(harness.artifacts(serverId).list()).toHaveLength(0);
    });

    it('keeps a declined Ask save as an editable draft without dispatching it', async () => {
        await harness.requireUiApproval(serverId, 'identity.providers.update');
        vi.mocked(Modal.confirm).mockResolvedValue(false);
        const onSaved = vi.fn(() => ({ kind: 'completed' as const }));
        const screen = await renderEditor(onSaved);
        await act(async () => screen.changeTextByTestId('identity-provider-name', 'Edited OIDC'));
        await screen.pressByTestIdAsync('identity-provider-save');
        expect(Modal.confirm).toHaveBeenCalledOnce();
        expect(harness.requestsFor(updatePath)).toHaveLength(0);
        expect(onSaved).not.toHaveBeenCalled();
        expect(screen.findByTestId('identity-provider-name')?.props.value).toBe('Edited OIDC');
        expect(screen.findByTestId('identity-provider-save')?.props.disabled).toBe(false);
    });

    it('asks once and rotates the secret at the original revision without updating configuration', async () => {
        await harness.requireUiApproval(serverId, 'identity.providers.update');
        await harness.requireUiApproval(serverId, 'identity.providers.secret.replace');
        harness.answer(serverId, updatePath, { body: provider(5) });
        harness.answer(serverId, '/v1/identity/providers/secret/replace', { body: { ...provider(5), securityRevision: 4 } });
        const onSaved = vi.fn(() => ({ kind: 'completed' as const }));
        const screen = await renderEditor(onSaved);
        await act(async () => screen.changeTextByTestId('identity-provider-client-secret', 'replacement-secret'));
        await screen.pressByTestIdAsync('identity-provider-save');
        expect(Modal.confirm).toHaveBeenCalledOnce();
        expect(harness.requestsFor(updatePath)).toHaveLength(0);
        expect(harness.requestsFor('/v1/identity/providers/secret/replace')).toEqual([
            expect.objectContaining({ input: expect.objectContaining({ expectedRevision: 4, clientSecret: 'replacement-secret' }) }),
        ]);
        expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ revision: 5, securityRevision: 4 }), expect.objectContaining({ onApprovalFailed: expect.any(Function) }));
        expect(harness.artifacts(serverId).list()).toHaveLength(0);
    });

    it('keeps Team binding and secret edits for retry if the Home Broker signer is unavailable', async () => {
        const owner = { kind: 'team', teamId: 'team-1' } as const;
        const entryDigest = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
        const current = ManagedIdentityProviderV1Schema.parse({
            ...provider(4),
            owner,
            brokerCredential: {
                v: 1, owner, homeId: 'home-id', brokerId: 'private-id', entryDigest,
                permission: { permissionId: '2ea589ea-5c45-47c7-ab55-22107e42d441', permissionDigest: entryDigest },
                returnUrl: 'https://identity-home.example/oauth/provider-1/callback',
                callbackUrl: 'https://private.example/v1/broker/oauth/callback',
            },
        });
        harness.answer(serverId, updatePath, { status: 409, body: { error: 'identity_provider_credential_required' } });
        const onSaved = vi.fn(() => ({ kind: 'completed' as const }));
        const screen = await renderScreen(<ManagedOidcProviderEditorContent
            scope={{ serverId, accountId: 'account-1' }} owner={owner}
            provider={current} mutationsAvailable onSaved={onSaved}
        />);
        expect(screen.getTextContent()).toContain('identityAdministration.oidcSecretAgainForSettings');
        expect(screen.getTextContent()).not.toContain('identityAdministration.secretRetain');
        // The secret confirms the rules with it, so they are on screen without opening the advanced settings.
        for (const rule of ['allowed-users', 'allowed-domains', 'groups-any', 'groups-all']) {
            expect(screen.findByTestId(`identity-provider-${rule}`)).not.toBeNull();
        }
        await screen.pressByTestIdAsync('identity-provider-advanced-toggle');
        expect(screen.findByTestId('identity-provider-store-refresh-token')).toBeNull();
        const reentered = 'new-issuer-secret';
        await act(async () => {
            screen.changeTextByTestId('identity-provider-client-id', 'changed-client');
            screen.changeTextByTestId('identity-provider-client-secret', reentered);
        });

        await screen.pressByTestIdAsync('identity-provider-save');

        expect(screen.getTextContent()).toContain('identityAdministration.errorKeysOtherDevice');
        expect(harness.requestsFor(updatePath)).toHaveLength(0);
        expect(harness.requestsFor('/v1/identity/providers/secret/replace')).toHaveLength(0);
        expect(onSaved).not.toHaveBeenCalled();
        expect(screen.findByTestId('identity-provider-client-id')?.props.value).toBe('changed-client');
        expect(screen.findByTestId('identity-provider-client-secret')?.props.value).toBe(reentered);
    });

    it('keeps the fields closed while a secret is being replaced and open again after a failure', async () => {
        const held = createDeferred<void>();
        const secretPath = '/v1/identity/providers/secret/replace';
        harness.answer(serverId, secretPath, { status: 403, body: { error: 'forbidden' }, respondAfter: held.promise });
        const screen = await renderEditor();
        const editable = () => screen.findByTestId('identity-provider-name')?.props.editable;
        await act(async () => screen.changeTextByTestId('identity-provider-client-secret', 'replacement-secret'));
        expect(editable()).toBe(true);
        const saving = screen.pressByTestIdAsync('identity-provider-save');
        await waitForHomeGovernance(() => expect(harness.requestsFor(secretPath)).toHaveLength(1));
        expect(editable()).toBe(false);
        await act(async () => held.resolve());
        await saving;
        expect(editable()).toBe(true);
        expect(screen.findByTestId('identity-provider-client-secret')?.props.value).toBe('replacement-secret');
    });

    it('opens the fields for a retry when the secret is refused after an approved update', async () => {
        await harness.requireUiApproval(serverId, 'identity.providers.update');
        const secretPath = '/v1/identity/providers/secret/replace';
        harness.answer(serverId, updatePath, { body: { ...provider(5), displayName: 'Edited OIDC' } });
        harness.answer(serverId, secretPath, { status: 403, body: { error: 'forbidden' } });
        const screen = await renderEditor();
        await act(async () => {
            screen.changeTextByTestId('identity-provider-name', 'Edited OIDC');
            screen.changeTextByTestId('identity-provider-client-secret', 'replacement-secret');
        });
        await screen.pressByTestIdAsync('identity-provider-save');
        await waitForHomeGovernance(() => expect(harness.requestsFor(secretPath)).toHaveLength(1));
        await waitForHomeGovernance(() => expect(screen.findByTestId('identity-provider-name')?.props.editable).toBe(true));
        expect(screen.findByTestId('identity-provider-save')?.props.disabled).toBe(false);
    });

    it('marks configuration validated only when the real response settles', async () => {
        const held = createDeferred<void>();
        harness.answer(serverId, validatePath, { body: provider(5), respondAfter: held.promise });
        const screen = await renderEditor();
        const validating = screen.pressByTestIdAsync('identity-provider-test');
        await waitForHomeGovernance(() => expect(harness.requestsFor(validatePath)).toHaveLength(1));
        expect(findTestInstanceByTypeContainingText(screen.findByTestId('identity-provider-test')!, 'Text', 'identityAdministration.validated')).toBeUndefined();
        await act(async () => held.resolve());
        await validating;
        expect(findTestInstanceByTypeContainingText(screen.findByTestId('identity-provider-test')!, 'Text', 'identityAdministration.validated')).toBeDefined();
    });

    it('finishes a created provider from the real create response', async () => {
        harness.answer(serverId, '/v1/identity/providers/create', { body: provider(1) });
        const onSaved = vi.fn(() => ({ kind: 'completed' as const }));
        const screen = await renderScreen(<ManagedOidcProviderEditorContent
            scope={{ serverId, accountId: 'account-1' }} owner={{ kind: 'home' }}
            provider={null} mutationsAvailable onSaved={onSaved}
        />);
        await act(async () => {
            screen.changeTextByTestId('identity-provider-name', 'Corporate OIDC');
            screen.changeTextByTestId('identity-provider-issuer', 'https://id.example');
            screen.changeTextByTestId('identity-provider-client-id', 'client-1');
            screen.changeTextByTestId('identity-provider-client-secret', 'secret-1');
        });
        await screen.pressByTestIdAsync('identity-provider-save');
        expect(onSaved).toHaveBeenCalledWith(provider(1), expect.objectContaining({ onApprovalFailed: expect.any(Function) }));
    });

    it('does not resume a late save response after its editor unmounts', async () => {
        const held = createDeferred<void>();
        harness.answer(serverId, updatePath, { body: { ...provider(5), displayName: 'Edited OIDC' }, respondAfter: held.promise });
        const onSaved = vi.fn(() => ({ kind: 'completed' as const }));
        const screen = await renderEditor(onSaved);
        await act(async () => screen.changeTextByTestId('identity-provider-name', 'Edited OIDC'));
        const saving = screen.pressByTestIdAsync('identity-provider-save');
        await waitForHomeGovernance(() => expect(harness.requestsFor(updatePath)).toHaveLength(1));
        await screen.unmount();
        await act(async () => held.resolve());
        await saving;
        expect(onSaved).not.toHaveBeenCalled();
    });
});
