// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import type { AccountServiceEntryOptions } from '@/components/account/auth/useAccountServiceEntryOptions';
import type { AuthEntryOptions } from '@/components/account/auth/useAuthEntryOptions';
import { createDirectoryHttpFixture } from '@/sync/ops/accountDirectory/accountDirectoryTestFixtures';
import { lastSignInMethodState, onboardingAuthHistoryState } from '@/sync/domains/state/onboardingUiState';

import { WelcomeDecisionPanel } from './WelcomeDecisionPanel';

vi.mock('react-native', () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedWebHostsMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedWebHostsMock();
});
vi.mock('@shopify/react-native-skia', async () => {
    const { createReactNativeSkiaWebHostsMock } = await import('@/dev/testkit/mocks/reactNativeSkia');
    return createReactNativeSkiaWebHostsMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

it('replaces both service email controls when the same Home finishes loading after reload', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    onboardingAuthHistoryState.set('completed', true);
    lastSignInMethodState.set('method', 'key_challenge');
    const { service } = createDirectoryHttpFixture({ sameServiceHome: true });
    const target = { kind: 'saved_profile', profileRef: service.serverIdentityId } as const;
    const methods = {
        key: { id: 'key_challenge', enabledActions: [{ id: 'login', mode: 'keyed' }, { id: 'provision', mode: 'keyed' }] },
        github: { id: 'github', enabledActions: [{ id: 'login', mode: 'keyless' }] },
        email: { id: 'email_password', enabledActions: [{ id: 'login', mode: 'either' }, { id: 'provision', mode: 'either' }] },
    } as const;
    const authenticationActions = [
        { method: methods.key, action: methods.key.enabledActions[1], execution: { kind: 'generated_key' } },
        { method: methods.key, action: methods.key.enabledActions[0], execution: { kind: 'key_entry' } },
        { method: methods.github, action: methods.github.enabledActions[0], execution: { kind: 'oauth', providerId: 'github', mode: 'keyless' } },
        { method: methods.email, action: methods.email.enabledActions[0], execution: { kind: 'email_password', action: 'login', mode: 'either' } },
        { method: methods.email, action: methods.email.enabledActions[1], execution: { kind: 'email_password', action: 'provision', mode: 'either' } },
    ] as const satisfies NonNullable<AuthEntryOptions['authenticationActions']>;
    const accountServiceEntry: AccountServiceEntryOptions = {
        effectiveSignInService: { kind: 'self', target },
        endpoint: { url: service.endpointUrl, source: 'default' },
        status: 'ready',
        transport: {},
        retry: () => {},
        discovery: { ...service, keyLoginAvailable: true, oauthProviderIds: ['github'],
            preferredProvisionProviderId: null, accountServiceDisplayName: 'Home',
            authenticationCatalog: { provenance: 'structured', methods: Object.values(methods) },
            authenticationActions },
    };
    const onHomeAuthentication = vi.fn();
    const onOpenRecovery = vi.fn();
    const render = (ready: boolean) => <WelcomeDecisionPanel
        showGreeting={false}
        accountServiceEntry={accountServiceEntry}
        authEntryOptions={{
            homeTarget: target, serverUrlForCopy: service.endpointUrl, homeLabel: 'Home',
            serverAvailability: ready ? 'ready' : 'loading', showAuthActions: true,
            authEntryUnavailable: false, retryServerCheck: () => {},
            authenticationActions: ready ? authenticationActions : [],
            observedHomeServerIdentityId: ready ? service.serverIdentityId : undefined,
        }}
        onOpenRestore={onOpenRecovery}
        onChangeRelay={() => {}}
        onContinueWithHomeAuthentication={onHomeAuthentication}
        onContinueWithAccountServiceProvider={() => {}}
        onContinueWithAccountServiceKey={() => {}}
    />;

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const emailControls = () => Array.from(host.querySelectorAll<HTMLElement>(
        '[data-testid*="email_password"][aria-label], [data-testid*="email-password"][aria-label]',
    ));
    try {
        await act(async () => root.render(render(false)));
        expect(emailControls().map(button => button.getAttribute('aria-label'))).toEqual(['Email and password', 'Sign up with email']);

        await act(async () => root.render(render(true)));

        expect(emailControls().map(button => button.getAttribute('aria-label'))).toEqual(['Email and password']);
        await act(async () => emailControls()[0]!.click());
        expect(onHomeAuthentication).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ action: { id: 'login', mode: 'either' }, authority: { purpose: 'home', target } }),
            expect.objectContaining({ action: { id: 'provision', mode: 'either' } }),
        );
        expect(onOpenRecovery).not.toHaveBeenCalled();
    } finally {
        await act(async () => root.unmount());
        host.remove();
        onboardingAuthHistoryState.remove('completed');
        lastSignInMethodState.remove('method');
        vi.unstubAllGlobals();
    }
});
