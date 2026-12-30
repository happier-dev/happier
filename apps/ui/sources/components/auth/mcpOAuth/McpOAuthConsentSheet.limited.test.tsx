import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import type { ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';

import type { McpOAuthConsentState } from '@/auth/routing/useMcpOAuthConsent';
import { createSecretSettingsTestHarness, type SecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { settingsParse } from '@/sync/domains/settings/settings';
import type { McpOAuthConsentDraft } from './McpOAuthConsentSheet';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true, memoizeItems: true }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

await loadSyncSingletonForTests();
const { McpOAuthConsentSheet, McpOAuthConsentReviewSheet, MCP_OAUTH_CONSENT_INITIAL_DRAFT } = await import('./McpOAuthConsentSheet');
const { storage } = await import('@/sync/domains/state/storageStore');
const { executeUiApprovalProfileChange } = await import('@/sync/engine/settings/approvalProfileCatalog');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');

let account: SecretSettingsTestHarness;
beforeEach(async () => {
    account = await createSecretSettingsTestHarness({ settings: settingsParse({ actionsSettingsV1: { v: 1 } }) });
});
afterEach(async () => { standardCleanup(); await account.dispose(); });

const INFO = {
    clientName: 'Claude', nameOrigin: 'app' as const, returnsTo: { host: 'localhost:33418', loopback: true },
    resource: 'https://home.example.test/mcp', expiresAt: '2026-12-14T14:32:00.000Z', tokenLifetimeDays: 30,
};

describe('Limited, chosen in the sheet’s own steps', () => {
    it('brings its choices into view when chosen, since Connect waits for them', async () => {
        const state = { kind: 'review' as const, info: INFO, submitting: false, submit: async () => undefined, readProfileEligibility: async () => null };
        function Sheet() {
            const [draft, setDraft] = React.useState<McpOAuthConsentDraft>(MCP_OAUTH_CONSENT_INITIAL_DRAFT);
            return <McpOAuthConsentReviewSheet state={state} draft={draft} onDraft={(patch) => setDraft((current) => ({ ...current, ...patch }))}
                context={{ homeName: 'Home', homeHost: 'home.example.test', accountName: 'Mira', accountHint: 'mira', encrypted: false,
                    profiles: { rows: [], ready: true, unavailable: false } }} />;
        }
        const revealed: unknown[] = [];
        const createNodeMock = (element: { props?: { testID?: string } }) => ({
            scrollIntoView: () => revealed.push(element.props?.testID),
            measureInWindow: () => undefined,
        });
        const screen = await renderScreen(<Sheet />, { createNodeMock: createNodeMock as never });
        expect(revealed).not.toContain('mcp-oauth-consent-limited-rows');
        await screen.pressByTestIdAsync('mcp-oauth-consent-limited');
        expect(revealed).toContain('mcp-oauth-consent-limited-rows');
    });

    it.each(['eligible', 'refused'] as const)('uses the %s Home answer for the first saved profile', async outcome => {
        type Review = Extract<McpOAuthConsentState, { kind: 'review' }>;
        let saved: ReadableApprovalProfileV1 | undefined;
        const submit = vi.fn<Review['submit']>(async () => undefined);
        const readProfileEligibility = vi.fn<Review['readProfileEligibility']>(async () => ({
            unlistedReason: 'profile_unavailable',
            profiles: !saved ? [] : outcome === 'eligible' ? [{ profileId: saved.id, ownerExclusive: true }]
                : [{ profileId: saved.id, ownerExclusive: false, reason: 'not_owner_exclusive' }],
        }));
        const screen = await renderScreen(<McpOAuthConsentSheet state={{ kind: 'review', info: INFO,
            submitting: false, submit, readProfileEligibility }} />);
        await screen.pressByTestIdAsync('mcp-oauth-consent-limited');
        expect(screen.findByTestId('mcp-oauth-consent-connect')?.props.disabled).toBe(true);
        await screen.pressByTestIdAsync('api-token-grant-actions');
        await vi.waitFor(() => {
            expect(readProfileEligibility).toHaveBeenCalledOnce();
            expect(screen.findByTestId('api-token-grant-actions-choice:profiles')).toBeNull();
        });

        const context = await captureLazyActionAccountContext(account.scope.serverId);
        try {
            await React.act(async () => {
                const result = await executeUiApprovalProfileChange(context, { kind: 'create',
                    profile: { name: 'First profile', unlistedDefault: 'off' } });
                if (!result.ok || !result.profile) throw new Error('Could not save the first profile');
                saved = result.profile;
            });
        } finally { context.dispose(); }
        if (!saved) throw new Error('The saved profile is missing');

        const profileChoice = `api-token-grant-actions-choice:profile:${saved.id}`;
        await vi.waitFor(() => expect(screen.findByTestId(profileChoice)).not.toBeNull());
        if (outcome === 'eligible') {
            expect(screen.findByTestId(profileChoice)?.props.accessibilityState?.disabled).not.toBe(true);
            await screen.pressByTestIdAsync(profileChoice);
        } else {
            expect(screen.getTextContent()).toContain('mcpOAuthConsent.profiles.notOwnerExclusive');
            expect(screen.findByTestId(profileChoice)?.props.accessibilityState?.disabled).toBe(true);
        }
        await screen.pressByTestIdAsync('mcp-oauth-consent-step-done');
        const connect = screen.findByTestId('mcp-oauth-consent-connect');
        expect(connect?.props.disabled).toBe(outcome === 'refused');
        if (outcome === 'eligible') {
            await screen.pressByTestIdAsync('mcp-oauth-consent-connect');
            expect(submit).toHaveBeenCalledWith(expect.objectContaining({ decision: 'approve', grant: expect.objectContaining({
                approvalProfile: { profileId: saved.id, profileRevision: saved.revision },
            }) }));
        } else {
            expect(submit).not.toHaveBeenCalled();
        }
    });

    it('posts the Actions ticked in the real picker, the one set to Ask first, and the machine it keeps to', async () => {
        await React.act(async () => storage.getState().applyMachines([createMachineFixture({ id: 'devbox', activeAt: Date.now() })]));
        const submit = vi.fn<Extract<McpOAuthConsentState, { kind: 'review' }>['submit']>(async () => undefined);
        const state = { kind: 'review' as const, info: INFO, submitting: false, submit, readProfileEligibility: async () => null };
        function Sheet() {
            const [draft, setDraft] = React.useState<McpOAuthConsentDraft>({ ...MCP_OAUTH_CONSENT_INITIAL_DRAFT, access: 'limited' });
            return <McpOAuthConsentReviewSheet state={state} draft={draft} onDraft={(patch) => setDraft((current) => ({ ...current, ...patch }))}
                context={{ homeName: 'Home', homeHost: 'home.example.test', accountName: 'Mira', accountHint: 'mira', encrypted: false,
                    profiles: { rows: [], ready: true, unavailable: false } }} />;
        }
        const screen = await renderScreen(<Sheet />);
        expect(screen.findByTestId('mcp-oauth-consent-connect')?.props.disabled).toBe(true);

        expect(screen.findByTestId('api-token-grant-actions')).not.toBeNull();
        await screen.pressByTestIdAsync('api-token-grant-actions');
        await screen.pressByTestIdAsync('api-token-grant-actions-choice:custom');
        await vi.waitFor(() => expect(screen.findByTestId('action-picker.action:projects.list')).not.toBeNull());
        await screen.pressByTestIdAsync('action-picker.action:projects.list');
        await screen.pressByTestIdAsync('action-picker.action:session.list');
        await screen.pressByTestIdAsync('action-picker.mode:session.list:ask_first');
        await screen.pressByTestIdAsync('mcp-oauth-consent-step-done');

        await screen.pressByTestIdAsync('api-token-grant-targets');
        await screen.pressByTestIdAsync('api-token-grant-targets-scope-only');
        await vi.waitFor(() => expect(screen.findByTestId('api-token-grant-machine:devbox')).not.toBeNull());
        await screen.pressByTestIdAsync('api-token-grant-machine:devbox');
        await screen.pressByTestIdAsync('mcp-oauth-consent-step-done');

        // Back takes back only the open step's changes.
        await screen.pressByTestIdAsync('api-token-grant-targets');
        await screen.pressByTestIdAsync('api-token-grant-targets-scope-all');
        await screen.pressByTestIdAsync('mcp-oauth-consent-step-back');
        expect(screen.findByTestId('mcp-oauth-consent-step-done')).toBeNull();

        await screen.pressByTestIdAsync('mcp-oauth-consent-connect');
        const posted = submit.mock.calls[0]![0] as { decision: string; grant: unknown };
        expect(posted.decision).toBe('approve');
        // The same grant registerRemoteMcpOAuthRoutes.integration.spec.ts issues and calls with.
        expect(ApiTokenGrantV1Schema.parse(posted.grant)).toEqual({
            ...API_TOKEN_FULL_GRANT_V1,
            actions: { families: [], ids: ['projects.list', 'session.list'] },
            actionPolicy: { 'session.list': { approvalRequiredSurfaces: ['api', 'mcp'] } },
            targets: { sessions: [], machines: ['devbox'] },
        });
    });
});
