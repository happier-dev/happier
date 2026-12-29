/** @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import {
    createEmptyAccountBootstrapHttpResponse,
    createEmptyAccountMigrationCensusHttpResponse,
} from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installModalComponentCommonModuleMocks } from '@/modal/components/modalComponentTestHelpers';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
installModalComponentCommonModuleMocks({
    reactNative: async () => {
        const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
        const { createRequire } = getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>('node:module');
        return await vi.importActual(createRequire(import.meta.url).resolve('react-native-web'));
    },
    text: async () => await vi.importActual('@/text'),
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/components/ui/forms/Switch', async () => await vi.importActual('@/components/ui/forms/Switch.web'));
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
installDisconnectedServerSocketBoundary();

const { serveActionHomes, createServedHomeAccountToken, installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
const { createDeferred, installBrowserStorageLockBoundary } = await import('@/dev/testkit');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { ModalProvider } = await import('@/modal/ModalProvider');
const { AccountEncryptionSettingsSection } = await import('./AccountEncryptionSettingsSection');

it('returns focus to the same encryption switch after Escape and confirmation', async () => {
    const accountId = 'encryption-focus';
    const credentials = { token: createServedHomeAccountToken(accountId, true), secret: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc', custody: 'historical' as const };
    const restoreLocks = installBrowserStorageLockBoundary();
    const restoreExecutor = await installRealActionExecutorModuleLoader();
    let homeAnswers = createDeferred<void>();
    homeAnswers.resolve();
    const homes = await serveActionHomes({
        homes: [{ key: 'home', serverUrl: 'https://encryption-focus.test', serverIdentityId: 'srv_encryption_focus', accountId, credentials, currentAccount: true }],
        route: async request => {
            await homeAnswers.promise;
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse({ features: {
                    encryption: { accountOptOut: { enabled: true }, plaintextStorage: { enabled: true } },
                } }));
            }
            if (request.path === '/v1/account/security') return Response.json({ v: 1, encryptionMode: 'plain', nativeEmail: null,
                password: { status: 'not_enrolled', revision: null } });
            if (request.path === '/v1/account/encryption/artifacts') {
                return Response.json({ ownerAccountId: accountId, encryptionMode: 'plain', items: [], nextCursor: null });
            }
            if (request.path === '/v1/account/encryption/migrate/automations/inventory') {
                return Response.json({ templates: [], runs: [] });
            }
            const init = { method: request.method, headers: request.headers,
                ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) };
            return createEmptyAccountBootstrapHttpResponse(request.path, init)
                ?? createEmptyAccountMigrationCensusHttpResponse(request.path, init) ?? undefined;
        },
    });
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    try {
        await act(async () => root.render(<InjectedAuthProvider credentials={credentials}><ModalProvider>
            <AccountEncryptionSettingsSection />
        </ModalProvider></InjectedAuthProvider>));
        const trigger = await vi.waitFor(() => {
            const button = find('settings-account-encryption-mode-switch')?.closest<HTMLElement>('[role="switch"]');
            expect(button).not.toBeNull();
            expect(button?.hasAttribute('disabled')).toBe(false);
            expect(button?.getAttribute('aria-checked')).toBe('false');
            return button!;
        });
        for (const answer of ['escape', 'confirm']) {
            await act(async () => {
                trigger.focus();
                expect(document.activeElement).toBe(trigger);
                trigger.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
            });
            const approve = await vi.waitFor(() => {
                const button = find('actions.confirmation-review.decision-approve');
                expect(button, document.body.textContent ?? '').not.toBeNull();
                return button!;
            });
            await act(async () => {
                approve.focus();
                // Until the Home answers the switch stays busy; its refusal then opens a dialog that takes the focus.
                if (answer === 'confirm') { homeAnswers = createDeferred<void>(); approve.click(); }
                else approve.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            });
            await vi.waitFor(() => expect(document.activeElement === trigger, answer).toBe(true));
        }
    } finally {
        homeAnswers.resolve();
        await act(async () => root.unmount());
        container.remove();
        try { await homes.dispose(); } finally { restoreExecutor(); restoreLocks(); }
    }
});
