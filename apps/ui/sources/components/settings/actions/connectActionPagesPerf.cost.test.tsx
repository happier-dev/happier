import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import type { AccountApiTokenSummaryV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1, materializeApiTokenApprovalProfileGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import {
    apiTokenReadWireFixture,
    createApiTokenSettingsControllerHarness,
    disposeApiTokenSettingsControllerHarnesses,
} from '@/components/settings/apiTokens/apiTokenSettingsControllerTestHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import type { McpOAuthConsentState } from '@/auth/routing/useMcpOAuthConsent';
import type { ApiTokenSettingsToken } from '@/components/settings/apiTokens/apiTokenSettingsController';

const windowDimensions = vi.hoisted(() => ({ width: 1440, height: 900, fontScale: 1, scale: 1 }));
const TEST_SCOPE = vi.hoisted(() => ({ serverId: 'srv-connect-perf', accountId: 'acc-connect-perf' } as const));
const mockApiTokens = vi.hoisted(() => ({
    reapplyCurrentAccountApiTokensProfile: vi.fn(),
}));
const profileScopeOverride = vi.hoisted(() => ({ enabled: false }));
const mockApprovalProfilesStore = vi.hoisted(() => {
    let snapshot: Readonly<{
        ready: boolean;
        unavailable: boolean;
        profileRows: readonly ReadableApprovalProfileV1[];
    }> = { ready: false, unavailable: false, profileRows: [] };
    const listeners = new Set<() => void>();
    return {
        get: () => snapshot,
        set(next: typeof snapshot) {
            snapshot = next;
            for (const listener of [...listeners]) listener();
        },
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
    };
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ useWindowDimensions: () => ({ ...windowDimensions }) });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});
vi.mock('@/sync/api/account/apiTokens', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/api/account/apiTokens')>(),
    reapplyCurrentAccountApiTokensProfile: mockApiTokens.reapplyCurrentAccountApiTokensProfile,
}));
vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/state/storage')>();
    return {
        ...actual,
        useActiveServerAccountScope: () => {
            const scope = actual.useActiveServerAccountScope();
            return profileScopeOverride.enabled ? TEST_SCOPE : scope;
        },
    };
});
vi.mock('@/hooks/approvals/useApprovalProfiles', () => ({
    useApprovalProfiles: () => {
        const snap = React.useSyncExternalStore(
            mockApprovalProfilesStore.subscribe,
            mockApprovalProfilesStore.get,
            mockApprovalProfilesStore.get,
        );
        return React.useMemo(() => ({
            ready: snap.ready,
            unavailable: snap.unavailable,
            profileRows: snap.profileRows,
            profiles: snap.profileRows.map((row) => row.profile),
            displayProfiles: [],
            selectedDescriptor: null,
            binding: null,
            machineApprovalProfiles: {},
        }), [snap]);
    },
}));

const {
    applySavedApprovalProfileToConnections,
} = await import('@/sync/engine/settings/approvalProfileConnections');
const { useApiTokenProfileState } = await import('@/components/settings/apiTokens/profile/approvalProfileConnectionPresentation');
const { useEncryptedContentConsentWrite } = await import('@/components/settings/apiTokens/encryptedContent/useEncryptedContentConsentWrite');
const { McpOAuthConsentSheet } = await import('@/components/auth/mcpOAuth/McpOAuthConsentSheet');

afterEach(async () => {
    profileScopeOverride.enabled = false;
    vi.clearAllMocks();
    mockApprovalProfilesStore.set({ ready: false, unavailable: false, profileRows: [] });
    standardCleanup();
    await disposeApiTokenSettingsControllerHarnesses();
});

function makeProfile(id: string, name: string, headerVersion = 1, bodyVersion = 1): ReadableApprovalProfileV1 {
    return {
        id,
        access: 'owner',
        revision: { headerVersion, bodyVersion },
        profile: { id, name, unlistedDefault: 'off', actions: {} },
    };
}

function makeTokenSummary(tokenId: string, profile: ReadableApprovalProfileV1 | null, updating = false): AccountApiTokenSummaryV1 {
    const baseGrant = profile ? materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, profile) : API_TOKEN_FULL_GRANT_V1;
    return {
        tokenId,
        label: { t: 'plain', v: { v: 1, value: `Token ${tokenId}` } } as unknown as AccountApiTokenSummaryV1['label'],
        displayPrefix: `hap_${tokenId.slice(0, 6)}`,
        createdAt: '2026-12-19T00:00:00.000Z',
        lastUsedAt: null,
        expiresAt: null,
        hasEncryptionAccess: false,
        hasUnattendedTeamAccess: false,
        grant: updating && profile ? { ...baseGrant, approvalProfileUpdating: true } : baseGrant,
        parentTokenId: null,
        activeChildCount: 0,
        embedConfig: null,
    };
}

function toSettingsToken(summary: AccountApiTokenSummaryV1): ApiTokenSettingsToken {
    return { ...summary, label: `Token ${summary.tokenId}` };
}

describe('Connect & Action Pages performance cost contracts', () => {
    it('redraws only the stopped keys of the profile being updated, once per step', async () => {
        profileScopeOverride.enabled = true;
        const profileP = makeProfile('prof-p', 'Profile P', 1, 2);
        const profileQ = makeProfile('prof-q', 'Profile Q', 1, 1);
        const summary1 = makeTokenSummary('tok-1', profileP, true);
        const summary2 = makeTokenSummary('tok-2', profileP, true);
        // Already on the current rules, so an update has nothing to say about it.
        const summary3 = makeTokenSummary('tok-3', profileP, false);
        const summaryQ = makeTokenSummary('tok-q', profileQ, true);
        const summaryUnbound = makeTokenSummary('tok-u', null, false);

        const row1 = toSettingsToken(summary1);
        const row2 = toSettingsToken(summary2);
        const row3 = toSettingsToken(summary3);
        const rowQ = toSettingsToken(summaryQ);
        const rowU = toSettingsToken(summaryUnbound);

        const renders: Record<string, number> = { 'tok-1': 0, 'tok-2': 0, 'tok-3': 0, 'tok-q': 0, 'tok-u': 0 };
        const RowProbe = React.memo(function RowProbe(props: Readonly<{ token: ApiTokenSettingsToken }>) {
            renders[props.token.tokenId] = (renders[props.token.tokenId] ?? 0) + 1;
            const { state } = useApiTokenProfileState(props.token);
            return React.createElement('Text', { testID: `row:${props.token.tokenId}` }, state.status);
        });

        await renderScreen(React.createElement(
            React.Fragment,
            null,
            React.createElement(RowProbe, { token: row1 }),
            React.createElement(RowProbe, { token: row2 }),
            React.createElement(RowProbe, { token: row3 }),
            React.createElement(RowProbe, { token: rowQ }),
            React.createElement(RowProbe, { token: rowU }),
        ));

        const reapply = createDeferred<{ updatedCount: number }>();
        mockApiTokens.reapplyCurrentAccountApiTokensProfile.mockImplementationOnce(() => reapply.promise);
        const fakeAccount = {
            accountLifetime: { scope: TEST_SCOPE },
            credentials: { token: 'test-token', secret: 'test-secret' },
        } as unknown as Parameters<typeof applySavedApprovalProfileToConnections>[0];
        const drawn = async (step: () => void | Promise<void>) => {
            for (const key of Object.keys(renders)) renders[key] = 0;
            await act(async () => { await step(); });
            return { ...renders };
        };

        let runPromise!: Promise<void>;
        expect(await drawn(() => { runPromise = applySavedApprovalProfileToConnections(fakeAccount, profileP); }))
            .toEqual({ 'tok-1': 1, 'tok-2': 1, 'tok-3': 0, 'tok-q': 0, 'tok-u': 0 });
        expect(await drawn(async () => { reapply.resolve({ updatedCount: 2 }); await runPromise; }))
            .toEqual({ 'tok-1': 1, 'tok-2': 1, 'tok-3': 0, 'tok-q': 0, 'tok-u': 0 });
        expect(mockApiTokens.reapplyCurrentAccountApiTokensProfile).toHaveBeenCalledTimes(1);
    });

    it.each([undefined, 'lost-response'] as const)(
        'adopts the updated token without reloading the list unless the Home response is lost (%s)',
        async (updateFailure) => {
            const summary = makeTokenSummary('11111111-1111-4111-8111-111111111111', null);
            const token = apiTokenReadWireFixture({
                ...summary,
                label: 'Assistant',
                displayPrefix: 'hap_v1_11111111',
                grant: { ...summary.grant, oauth: { resource: 'https://home.example.test/mcp', scope: 'mcp', encryptedContent: 'via_home' } },
            });
            const home = await createApiTokenSettingsControllerHarness({ mode: 'plain', rows: [token], updateFailure });
            await home.controller.refresh();
            const row = home.controller.getState().tokens[0]!;
            expect(row.grant.oauth?.encryptedContent).toBe('via_home');
            const before = home.requests.length;
            const consent = await renderHook(() => useEncryptedContentConsentWrite(home.controller, row, home.scope));
            await act(async () => { await consent.getCurrent().write(false); });

            expect(home.controller.getState().tokens[0]?.grant.oauth?.encryptedContent).toBeUndefined();
            const requests = home.requests.slice(before);
            expect(requests.filter(({ path }) => path === '/v1/auth/api-tokens/update')).toHaveLength(1);
            expect(requests.filter(({ path }) => path === '/v1/auth/api-tokens/list')).toHaveLength(updateFailure ? 1 : 0);
        },
    );

    it('overlaps readProfileEligibility with approval profile loading when Limited is selected and avoids duplicate fetches on ready', async () => {
        const profile1 = makeProfile('prof-1', 'Docs bot', 1, 1);
        const profile2 = makeProfile('prof-2', 'Docs bot copy', 1, 1);
        const readProfileEligibility = vi.fn(async () => ({
            profiles: [{ profileId: profile1.id, ownerExclusive: true as const }],
            unlistedReason: 'profile_unavailable' as const,
        }));
        const state: McpOAuthConsentState = {
            kind: 'review',
            info: {
                clientName: 'Claude',
                nameOrigin: 'app',
                returnsTo: { host: 'localhost:33418', loopback: true },
                resource: 'https://home.example.test/mcp',
                expiresAt: '2026-12-20T12:00:00.000Z',
                tokenLifetimeDays: 30,
            },
            submitting: false,
            submit: vi.fn(async () => undefined),
            readProfileEligibility,
        };

        const screen = await renderScreen(React.createElement(McpOAuthConsentSheet, { state }));
        // Read-only default makes zero eligibility requests.
        expect(readProfileEligibility).toHaveBeenCalledTimes(0);

        // Opening Limited starts eligibility immediately while useApprovalProfiles is still pending (ready=false).
        await screen.pressByTestIdAsync('mcp-oauth-consent-limited');
        expect(readProfileEligibility).toHaveBeenCalledTimes(1);

        // When useApprovalProfiles finishes loading, the sheet reuses the in-flight/completed eligibility result without a second fetch.
        await act(async () => {
            mockApprovalProfilesStore.set({ ready: true, unavailable: false, profileRows: [profile1] });
            await Promise.resolve();
        });
        expect(readProfileEligibility).toHaveBeenCalledTimes(1);
        await screen.pressByTestIdAsync('api-token-grant-actions');
        expect(screen.getTextContent()).toContain('Docs bot');

        // If a new profile appears later (e.g., Make a copy or remote push), eligibility re-checks once.
        await act(async () => {
            mockApprovalProfilesStore.set({ ready: true, unavailable: false, profileRows: [profile1, profile2] });
            await Promise.resolve();
        });
        expect(readProfileEligibility).toHaveBeenCalledTimes(2);
        expect(screen.getTextContent()).toContain('Docs bot copy');
    });
});
