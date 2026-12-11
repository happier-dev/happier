import React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { clearPendingSetupIntent } from '@/sync/domains/pending/pendingSetupIntent';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { resetSessionDraftRepositoryForTests } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { resolveWizardAuthReturnToRoute } from '@/components/onboarding/state/wizardResume';
import { Home } from './index';

// Expo is the navigation boundary: a retained root owns local params while
// global params can belong to a different machine/person/session destination.
const route = vi.hoisted(() => ({
    local: {} as Record<string, string>, global: {} as Record<string, string>,
    replace: vi.fn(),
}));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const boundary = createExpoRouterMock({ params: () => route.local, router: { replace: route.replace } });
    return { ...boundary.module, useGlobalSearchParams: () => route.global };
});
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

let home: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
afterEach(async () => {
    await standardCleanup();
    clearPendingSetupIntent();
    await home?.dispose(); home = undefined;
    resetSessionDraftRepositoryForTests();
    route.local = {}; route.global = {}; route.replace.mockReset();
});

async function renderRoot(handleMcpRequest?: (path: string, init?: RequestInit) => Response) {
    const url = 'https://root-route-params.test';
    const catalog = createPromptLibraryCatalogBoundary();
    home = await createPlainArtifactHomeFixture(url, { handleRequest: async (path, init) => {
        if (handleMcpRequest && path.startsWith('/oauth/mcp/authorize?')) return handleMcpRequest(path, init);
        if (path === '/v1/kv/bulk' && init?.method === 'POST') return Response.json({ values: [] });
        return catalog.handle(path, init);
    } });
    await prepareSessionDraftPersistenceStorage();
    clearPendingSetupIntent();
    const credentials = await TokenStorage.getCredentialsForServerUrl(url);
    if (!credentials) throw new Error('Expected fixture Home credentials');
    return renderScreen(<InjectedAuthProvider credentials={credentials}>
        <MainAppTabStateProvider><Home /></MainAppTabStateProvider>
    </InjectedAuthProvider>);
}

it('returns a signed-in browser to the authorizing Home with only the bound consent token', async () => {
    const authorize = new URL('https://root-route-params.test/oauth/mcp/authorize?response_type=code&state=connector-state');
    const browser = await installBrowserRuntimeForTests({ url: `https://root-route-params.test/?returnTo=${encodeURIComponent(authorize.href)}` });
    const request = vi.fn(() => Response.json({ consentToken: 'consent-fixture' }));
    const submit = vi.spyOn(browser.window.HTMLFormElement.prototype, 'submit').mockImplementation(() => {});
    try {
        expect(new URL(resolveWizardAuthReturnToRoute(), browser.window.location.href).searchParams.get('returnTo')).toBe(authorize.href);
        await renderRoot(request);
        await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce());
        expect(request).toHaveBeenCalledWith(expect.stringContaining('state=connector-state&resume=1'), expect.anything());
        const form = submit.mock.contexts[0] as HTMLFormElement;
        expect(form.action).toBe('https://root-route-params.test/oauth/mcp/authorize/continue');
        expect(form.method).toBe('post');
        expect([...form.querySelectorAll('input')].map(input => [input.name, input.value])).toEqual([['consent_token', 'consent-fixture']]);
    } finally {
        await standardCleanup();
        browser.restore();
    }
});

it('does not send Home credentials or submit consent to another origin', async () => {
    const authorize = 'https://other-home.test/oauth/mcp/authorize?response_type=code';
    const browser = await installBrowserRuntimeForTests({ url: `https://root-route-params.test/?returnTo=${encodeURIComponent(authorize)}` });
    const request = vi.fn(() => Response.json({ consentToken: 'consent-fixture' }));
    const submit = vi.spyOn(browser.window.HTMLFormElement.prototype, 'submit').mockImplementation(() => {});
    try {
        await renderRoot(request);
        expect(request).not.toHaveBeenCalled();
        expect(submit).not.toHaveBeenCalled();
    } finally {
        await standardCleanup();
        browser.restore();
    }
});

it('does not reinterpret another destination global id as a root Session deep link', async () => {
    route.global = { id: 'machine-a', serverId: 'other-home' };
    await renderRoot();
    expect(route.replace).not.toHaveBeenCalled();
});

it('still follows the root own legacy Session/message link with its exact Home and child', async () => {
    route.local = { id: 'session-a', serverId: 'named-home', messageId: 'message-a', jumpChildId: 'child-a' };
    route.global = { ...route.local };
    await renderRoot();
    expect(route.replace).toHaveBeenCalledWith('/session/session-a/message/message-a?serverId=named-home&jumpChildId=child-a');
});

it.each([
    ['follows it from the web root', '/', ['/session/session-a']],
    ['does not collapse it from a non-root web path', '/session/session-a/message/message-a', []],
])('%s for a legacy Session deep link', async (_label, pathname, expectedReplaces) => {
    // The browser location is the boundary that tells a Root link from a deeper web route.
    const browser = await installBrowserRuntimeForTests({ url: `https://root-route-params.test${pathname}` });
    try {
        route.local = { id: 'session-a' };
        route.global = { ...route.local };
        await renderRoot();
        expect(route.replace.mock.calls.map(([href]) => href)).toEqual(expectedReplaces);
    } finally {
        await standardCleanup();
        browser.restore();
    }
});
