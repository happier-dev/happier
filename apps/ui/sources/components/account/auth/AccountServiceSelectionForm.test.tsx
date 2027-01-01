import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred, createRootLayoutFeaturesResponse, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { accountDirectoryAuthCredentials } from '@/auth/storage/tokenStorage';
import type { AuthEntryOptions } from '@/components/account/auth/useAuthEntryOptions';

const network = vi.hoisted(() => ({ request: vi.fn() }));

import { setRuntimeFetch, resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { AuthEntryProjectionV1Schema } from '@happier-dev/protocol/auth/entry';
import { selectAccountServiceEndpoint } from '@/sync/ops/accountDirectory/selectAccountServiceEndpoint';
import { getAccountServiceEndpointSnapshot } from '@/sync/domains/server/serverProfiles';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

// Load the real owner graph before installing a native runtime-config boundary fixture.
await import('./AccountServiceSelectionForm');

describe('AccountServiceSelectionForm', () => {
    beforeEach(() => setRuntimeFetch((input, init) => {
        const url = new URL(String(input));
        return network.request(url.origin, `${url.pathname}${url.search}`, init);
    }));
    afterEach(() => {
        resetRuntimeFetch();
        network.request.mockReset();
        standardCleanup();
        vi.unstubAllGlobals();
    });

    it.each(['?', '#'])('reuses the saved sign-in after selecting an address ending in %s', async (delimiter) => {
        const browser = await installBrowserRuntimeForTests({ url: 'https://app.example.test' });
        try {
            const endpoint = 'https://saved-service.example.test/sign-in';
            const serverIdentityId = 'srv_saved_service';
            const credentials = { token: 'saved-account-service-token' };
            expect(await accountDirectoryAuthCredentials.set({ endpoint, serverIdentityId }, credentials)).toBe(true);
            network.request.mockImplementation(async (_endpoint: string, path: string) => path === '/sign-in/v1/auth/entry'
                ? authEntryResponse() : Response.json(supportedAccountService(serverIdentityId)));

            const { AccountServiceSelectionForm } = await import('./AccountServiceSelectionForm');
            const onSelect = vi.fn(selectAccountServiceEndpoint);
            const screen = await renderScreen(
                <AccountServiceSelectionForm currentEndpoint={null} onBack={vi.fn()} onSelect={onSelect} />,
            );
            const input = screen.findByTestId('account-service-url-input');
            if (!input) throw new Error('Expected service URL form');
            await act(async () => input.props.onChangeText(`${endpoint}${delimiter}`));
            await screen.pressByTestIdAsync('account-service-url-submit');

            await expect(onSelect.mock.results[0]?.value).resolves.toEqual({ kind: 'selected' });
            const selected = getAccountServiceEndpointSnapshot();
            if (!selected) throw new Error('Expected a selected Account service');
            expect(selected).toMatchObject({ serverIdentityId });
            await expect(accountDirectoryAuthCredentials.get({
                endpoint: selected.url,
                serverIdentityId,
            })).resolves.toEqual(credentials);
            expect(selected.url).toBe(endpoint);
        } finally {
            browser.restore();
        }
    });

    it.each(['?region=test', '#sign-in'])('refuses an address with a populated delimiter %s', async (suffix) => {
        await expect(selectAccountServiceEndpoint(`https://saved-service.example.test${suffix}`, {
            signal: new AbortController().signal,
        })).resolves.toEqual({ kind: 'invalid' });
    });

    it.each(['selected', 'unavailable'] as const)('shows a %s result with the managed URL editor hidden', async (outcome) => {
        vi.stubGlobal('isTauri', true);
        vi.stubGlobal('document', {});
        vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), __HAPPIER_WEB_RUNTIME_CONFIG__: {
            organizationPolicyJson: JSON.stringify({ schemaVersion: 1, organization: 'Example Co',
                supportUrl: 'https://support.example.test',
                accountService: { url: 'https://directory.example.test', locked: true } }),
        } });
        network.request.mockImplementation(async (_endpoint: string, requestPath: string) => {
            if (outcome === 'unavailable') throw new TypeError('Service is offline');
            return requestPath === '/v1/auth/entry'
                ? authEntryResponse() : Response.json(supportedAccountService('srv_managed_service'));
        });
        const onBack = vi.fn();
        const onSelect = vi.fn(selectAccountServiceEndpoint);
        const selectedPreference = getAccountServiceEndpointSnapshot();
        const { AccountServiceSelectionForm } = await import('./AccountServiceSelectionForm');
        const screen = await renderScreen(<AccountServiceSelectionForm
            currentEndpoint={{ url: 'https://directory.example.test', source: 'default' }}
            onBack={onBack} onSelect={onSelect}
        />);
        expect(screen.findByTestId('account-service-current-choice')?.props.disabled).toBe(false);
        expect(screen.getTextContent()).toContain('organizationPolicy.lockedExplanation');
        expect(screen.findByTestId('account-service-another-choice')?.props.disabled).toBe(true);
        expect(screen.findByTestId('account-service-url-input')).toBeNull();
        expect(screen.findByTestId('organization-policy-accountService')).not.toBeNull();
        expect(screen.findByTestId('organization-policy-accountService-support')).not.toBeNull();
        await screen.pressByTestIdAsync('account-service-current-choice');
        await expect(onSelect.mock.results[0]?.value).resolves.toEqual({ kind: outcome });
        expect(getAccountServiceEndpointSnapshot()).toEqual(selectedPreference);
        const notice = screen.findByTestId('account-service-url-error');
        if (outcome === 'unavailable') expect(notice).not.toBeNull();
        else expect(notice).toBeNull();
        expect(screen.findByTestId('account-service-url-input')).toBeNull();

        await screen.pressByTestIdAsync('unauth-shell-back-chevron');
        expect(onBack).toHaveBeenCalledOnce();
    });

    it('disables URL entry when the organization policy is invalid', async () => {
        vi.stubGlobal('isTauri', true);
        vi.stubGlobal('document', {});
        vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), __HAPPIER_WEB_RUNTIME_CONFIG__: { organizationPolicyJson: '{' } });
        const { AccountServiceSelectionForm } = await import('./AccountServiceSelectionForm');
        const screen = await renderScreen(<AccountServiceSelectionForm
            currentEndpoint={null} onBack={vi.fn()} onSelect={vi.fn()}
        />);
        expect(screen.findByTestId('account-service-url-input')?.props.editable).toBe(false);
        expect(screen.findByTestId('account-service-url-submit')?.props.disabled).toBe(true);
        expect(screen.findByTestId('account-service-another-choice')?.props.disabled).toBe(true);
    });

    function supportedAccountService(serverIdentityId: string) {
        return createRootLayoutFeaturesResponse({
            capabilities: {
                serverIdentity: { serverIdentityId },
                server: { canonicalServerUrl: 'https://canonical-directory.example.test' },
                accountDirectory: {
                    version: 1,
                    homeDirectory: true,
                    homeEnrollment: true,
                    homeLoginAssertion: {
                        keyId: 'a'.repeat(64),
                        publicKeyBase64Url: 'A'.repeat(2603),
                    },
                },
                auth: {
                    methods: [
                        {
                            id: 'key_challenge',
                            actions: [
                                { id: 'provision', enabled: true, mode: 'keyed' },
                                { id: 'login', enabled: true, mode: 'keyed' },
                            ],
                        },
                    ],
                    keyChallenge: { v2: true },
                },
            },
        });
    }

    function supportedAuthEntry() {
        return AuthEntryProjectionV1Schema.parse({
            v: 1,
            state: 'ready',
            scope: { kind: 'home' },
            actions: [{
                kind: 'authenticate',
                methodId: 'key_challenge',
                action: 'login',
                mode: 'keyed',
                origin: 'home',
                presentation: { displayName: 'Recovery key' },
            }],
            autoRedirect: null,
        });
    }

    function authEntryResponse(): Response {
        return new Response(JSON.stringify(supportedAuthEntry()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });
    }

    const authEntryOptions = {
        authenticationCatalog: { provenance: 'structured' as const, methods: [] },
        authenticationActions: [],
        serverAvailability: 'ready' as const,
        authEntryUnavailable: false,
        serverUrlForCopy: 'https://home.example.test',
        showAuthActions: false,
        retryServerCheck: () => {},
    } satisfies AuthEntryOptions;

    it('retains the address of a verified Home with sign-in service disabled and explains why it cannot be selected', async () => {
        const features = createRootLayoutFeaturesResponse({
            capabilities: {
                serverIdentity: { serverIdentityId: 'srv_home_only' },
                server: { canonicalServerUrl: 'https://home.example.test' },
            },
        });
        network.request.mockImplementation(async (_endpoint: string, path: string) => path === '/v1/auth/entry'
            ? new Response('', { status: 404 }) : Response.json(features));
        const onSelect = vi.fn(selectAccountServiceEndpoint);
        const { AccountServiceSelectionForm } = await import('./AccountServiceSelectionForm');
        const screen = await renderScreen(
            <AccountServiceSelectionForm currentEndpoint={null} onBack={vi.fn()} onSelect={onSelect} />,
        );
        const input = screen.findByTestId('account-service-url-input');
        const submit = screen.findByTestId('account-service-url-submit');
        if (!input || !submit) throw new Error('Expected service URL form');

        await act(async () => {
            input.props.onChangeText('https://home.example.test');
        });
        await screen.pressByTestIdAsync('account-service-url-submit');
        // The check's answer is the step's error notice, not a second line of copy under the field.
        await vi.waitFor(() => expect(screen.findByTestId('account-service-url-error')).not.toBeNull());
        expect(screen.getTextContent()).toContain('welcome.signInServiceUnsupportedBody');

        expect(onSelect).toHaveBeenCalledWith(
            'https://home.example.test',
            expect.objectContaining({
                signal: expect.any(Object),
            }),
        );
        expect(screen.findByTestId('account-service-url-input')?.props.value).toBe('https://home.example.test');
        expect(screen.getTextContent()).toContain('welcome.signInServiceUnsupportedBody');
    });

    it('opens URL entry without discovery when the source build has no default service', async () => {
        const { AccountServiceSelectionForm } = await import('./AccountServiceSelectionForm');
        const screen = await renderScreen(<AccountServiceSelectionForm
            currentEndpoint={{ url: '', source: 'default' }} onBack={vi.fn()} onSelect={vi.fn()}
        />);
        expect(screen.findByTestId('account-service-url-input')).toBeTruthy();
        expect(screen.findByTestId('account-service-current-choice')).toBeNull();
        expect(network.request).not.toHaveBeenCalled();
    });

    it('selects the current service from its own choice without opening the address form', async () => {
        const selection = createDeferred<Response>();
        network.request.mockImplementation(async (_endpoint: string, path: string) => path === '/v1/auth/entry'
            ? authEntryResponse() : await selection.promise);
        const onSelect = vi.fn(selectAccountServiceEndpoint);
        const currentEndpoint = {
            url: 'https://current.example.test',
            serverIdentityId: 'srv_current_service',
            source: 'user' as const,
        };
        const { AccountServiceSelectionForm } = await import('./AccountServiceSelectionForm');
        const screen = await renderScreen(
            <AccountServiceSelectionForm
                currentEndpoint={currentEndpoint}
                onBack={vi.fn()}
                onSelect={onSelect}
            />,
        );
        await act(async () => {
            screen.findByTestId('account-service-current-choice')?.props.onPress();
        });

        expect(onSelect).toHaveBeenCalledWith('https://current.example.test', expect.objectContaining({ signal: expect.any(Object) }));
        await act(async () => {
            selection.resolve(Response.json(supportedAccountService(currentEndpoint.serverIdentityId)));
            await onSelect.mock.results[0]!.value;
        });
        expect(screen.findByTestId('account-service-url-input')).toBeNull();
        expect(screen.findByTestId('account-service-url-error')).toBeNull();
    });

    it('deduplicates sibling controls and prevents an older selection from overwriting its successor', async () => {
        const priorEndpoint = {
            url: 'https://prior.example.test',
            serverIdentityId: 'srv_prior_service',
            displayName: 'Prior Service',
            source: 'user' as const,
        };
        const olderResponse = createDeferred<Response>();
        const newerResponse = createDeferred<Response>();
        network.request.mockImplementation(async (endpointUrl: string, path: string) => {
            if (path === '/v1/auth/entry') return authEntryResponse();
            if (endpointUrl === 'https://next.example.test') return await olderResponse.promise;
            if (endpointUrl === 'https://newest.example.test') return await newerResponse.promise;
            throw new Error(`Unexpected endpoint ${endpointUrl}`);
        });
        const { setAccountServiceEndpoint, resolveSelectedAccountServiceEndpoint } = await import('@/sync/domains/server/serverProfiles');
        const { selectAccountServiceEndpoint } = await import('@/sync/ops/accountDirectory/selectAccountServiceEndpoint');
        const { AccountServiceSelectionForm } = await import('./AccountServiceSelectionForm');
        await setAccountServiceEndpoint(priorEndpoint);
        const screen = await renderScreen(
            <AccountServiceSelectionForm
                currentEndpoint={priorEndpoint}
                onBack={vi.fn()}
                onSelect={selectAccountServiceEndpoint}
            />,
        );
        const input = screen.findByTestId('account-service-url-input');
        if (!input) {
            await screen.pressByTestIdAsync('account-service-another-choice');
        }
        const visibleInput = screen.findByTestId('account-service-url-input');
        const submit = screen.findByTestId('account-service-url-submit');
        if (!visibleInput || !submit) throw new Error('Expected all service selection controls');

        await act(async () => {
            visibleInput.props.onChangeText('https://next.example.test');
        });
        act(() => {
            submit.props.onPress();
            visibleInput.props.onSubmitEditing();
        });

        await vi.waitFor(() => expect(network.request).toHaveBeenCalledTimes(1));
        await act(async () => {
            visibleInput.props.onChangeText('https://newest.example.test');
        });
        const updatedInput = screen.findByTestId('account-service-url-input');
        expect(updatedInput?.props.value).toBe('https://newest.example.test');
        act(() => {
            updatedInput?.props.onSubmitEditing();
        });
        await vi.waitFor(() => expect(network.request).toHaveBeenCalledTimes(2));
        newerResponse.resolve(new Response(JSON.stringify(supportedAccountService('srv_newest_service')), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        }));
        await act(async () => {
            await newerResponse.promise;
        });
        await vi.waitFor(() => expect(resolveSelectedAccountServiceEndpoint()).toMatchObject({
            url: 'https://newest.example.test',
            serverIdentityId: 'srv_newest_service',
        }));
        olderResponse.resolve(new Response(JSON.stringify(supportedAccountService('srv_next_service')), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        }));
        await act(async () => {
            await olderResponse.promise;
        });
        expect(resolveSelectedAccountServiceEndpoint()).toMatchObject({
            url: 'https://newest.example.test',
            serverIdentityId: 'srv_newest_service',
        });
    });

    it('does not persist an abandoned selection after Back', async () => {
        const priorEndpoint = {
            url: 'https://retained.example.test',
            serverIdentityId: 'srv_retained_service',
            displayName: 'Retained Service',
            source: 'user' as const,
        };
        const response = createDeferred<Response>();
        network.request.mockImplementation(async (_endpointUrl: string, path: string) => (
            path === '/v1/auth/entry' ? authEntryResponse() : await response.promise
        ));
        const { setAccountServiceEndpoint, resolveSelectedAccountServiceEndpoint } = await import('@/sync/domains/server/serverProfiles');
        const { selectAccountServiceEndpoint } = await import('@/sync/ops/accountDirectory/selectAccountServiceEndpoint');
        const { AccountServiceSelectionForm } = await import('./AccountServiceSelectionForm');
        await setAccountServiceEndpoint(priorEndpoint);
        const onBack = vi.fn();
        // Await the abandoned operation itself, so a selection that Back failed to cancel has time to persist.
        let abandoned: Promise<unknown> | undefined;
        const screen = await renderScreen(
            <AccountServiceSelectionForm
                currentEndpoint={priorEndpoint}
                onBack={onBack}
                onSelect={(url, options) => (abandoned = selectAccountServiceEndpoint(url, options))}
            />,
        );
        await screen.pressByTestIdAsync('account-service-another-choice');
        const input = screen.findByTestId('account-service-url-input');
        const submit = screen.findByTestId('account-service-url-submit');
        if (!input || !submit) throw new Error('Expected service URL form');
        await act(async () => {
            input.props.onChangeText('https://abandoned.example.test');
        });
        act(() => {
            submit.props.onPress();
        });
        await vi.waitFor(() => expect(network.request).toHaveBeenCalledTimes(1));

        await screen.pressByTestIdAsync('unauth-shell-back-chevron');
        response.resolve(new Response(JSON.stringify(supportedAccountService('srv_abandoned_service')), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        }));
        await act(async () => {
            await abandoned;
        });

        expect(onBack).toHaveBeenCalledTimes(1);
        expect(resolveSelectedAccountServiceEndpoint()).toEqual(priorEndpoint);
    });

    it.each(['journey-service', 'journey-home', 'settings', 'wizard'] as const)(
        'retires discovery on address edit before checking the new address in %s',
        async (surface) => {
            const previous = getAccountServiceEndpointSnapshot();
            const first = `https://first-${surface}.example.test`;
            const second = `https://second-${surface}.example.test`;
            const secondIdentity = `srv_second_${surface.replace('-', '_')}`;
            const firstResponse = createDeferred<Response>();
            const firstRequest = createDeferred<AbortSignal | null | undefined>();
            network.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
                if (path === '/v1/auth/entry') return authEntryResponse();
                if (endpoint === first) {
                    firstRequest.resolve(init?.signal);
                    return firstResponse.promise;
                }
                if (endpoint === second) return Response.json(supportedAccountService(secondIdentity));
                return new Response(null, { status: 404 });
            });
            const onUseService = vi.fn();
            const onConnectAsHome = vi.fn();
            const onClose = vi.fn();
            const onSelect = vi.fn(selectAccountServiceEndpoint);
            const { OtherServicePathPane } = await import('@/components/homes/journeys/alreadyUse/OtherServicePathPane');
            const { AccountServiceChooser } = await import('@/components/settings/account/AccountServiceChooser');
            const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
            const wizard = surface === 'wizard';
            const settings = surface === 'settings';
            const inputId = wizard ? 'account-service-url-input' : settings ? 'settings-account-service-address'
                : 'already-use-happier.service-address';
            const checkId = wizard ? 'account-service-url-submit' : settings ? 'settings-account-service-check'
                : 'already-use-happier.service-check';
            const screen = await renderScreen(wizard ? (
                <OnboardingWizardSurface layout="portrait" isDesktopShell={false} wizardChromeMode="bare"
                    initialStepId="auth_service_select" authEntryOptions={authEntryOptions} onSelectAccountService={onSelect} />
            ) : settings ? (
                <AccountServiceChooser currentEndpoint={{ url: 'https://current-service.example.test', source: 'user' }}
                    profiles={[]} homeTitle={(profile) => profile.name} activeServerId={null} signedIn={false}
                    showHeading={false} onClose={onClose} />
            ) : (
                <OtherServicePathPane onUseService={onUseService} onConnectAsHome={onConnectAsHome} />
            ));
            try {
                if (settings) await screen.pressByTestIdAsync('settings-account-service-choice-another');
                if (wizard && !screen.findByTestId(inputId)) await screen.pressByTestIdAsync('account-service-another-choice');
                await act(async () => screen.changeTextByTestId(inputId, first));
                act(() => screen.pressByTestId(checkId));
                const firstSignal = await firstRequest.promise;
                await act(async () => screen.changeTextByTestId(inputId, second));

                await act(async () => {
                    firstResponse.resolve(Response.json(surface === 'journey-home' ? createRootLayoutFeaturesResponse({
                        capabilities: { serverIdentity: { serverIdentityId: 'srv_first_home' }, server: { canonicalServerUrl: first } },
                    }) : supportedAccountService('srv_first_service')));
                    if (wizard) await onSelect.mock.results[0]?.value;
                });
                await flushHookEffects();
                expect(getAccountServiceEndpointSnapshot()).toEqual(previous);
                if (wizard) expect(screen.findByTestId(inputId)?.props.value).toBe(second);
                else if (settings) expect(screen.findByTestId('settings-account-service-chooser-verified')).toBeNull();
                else {
                    expect(screen.findByTestId('already-use-happier.service-use')).toBeNull();
                    expect(screen.findByTestId('already-use-happier.connect-as-home')).toBeNull();
                }
                expect(firstSignal?.aborted).toBe(true);
                expect(onConnectAsHome).not.toHaveBeenCalled();

                await screen.pressByTestIdAsync(checkId);
                if (settings) {
                    await vi.waitFor(() => expect(screen.findByTestId('settings-account-service-chooser-verified')).toBeTruthy());
                    await screen.pressByTestIdAsync('settings-account-service-use');
                    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
                } else if (!wizard) {
                    await vi.waitFor(() => expect(screen.findByTestId('already-use-happier.service-use')).toBeTruthy());
                    await screen.pressByTestIdAsync('already-use-happier.service-use');
                    await vi.waitFor(() => expect(onUseService).toHaveBeenCalledOnce());
                }
                await vi.waitFor(() => expect(getAccountServiceEndpointSnapshot()).toMatchObject({
                    url: second, serverIdentityId: secondIdentity,
                }));
            } finally {
                firstResponse.resolve(new Response(null, { status: 503 }));
                await screen.unmount();
            }
        },
    );

    it('persists a verified selection through the real onboarding surface and controller', async () => {
        network.request.mockImplementation(async (_endpointUrl: string, path: string) => (
            path === '/v1/auth/entry'
                ? authEntryResponse()
                : new Response(JSON.stringify(supportedAccountService('srv_composed_service')), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                })
        ));
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const { selectAccountServiceEndpoint } = await import('@/sync/ops/accountDirectory/selectAccountServiceEndpoint');
        const { resolveSelectedAccountServiceEndpoint } = await import('@/sync/domains/server/serverProfiles');
        const screen = await renderScreen(
            <OnboardingWizardSurface
                layout="portrait"
                isDesktopShell={false}
                wizardChromeMode="bare"
                initialStepId="auth_service_select"
                authEntryOptions={authEntryOptions}
                onSelectAccountService={selectAccountServiceEndpoint}
            />,
        );
        const input = screen.findByTestId('account-service-url-input');
        if (!input) throw new Error('Expected composed service URL form');
        await act(async () => {
            input.props.onChangeText('https://composed.example.test');
        });
        await screen.pressByTestIdAsync('account-service-url-submit');

        expect(resolveSelectedAccountServiceEndpoint()).toMatchObject({
            url: 'https://composed.example.test',
            serverIdentityId: 'srv_composed_service',
        });
    });
});
