import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import type { AccountApiTokenSummaryV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1, materializeApiTokenApprovalProfileGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import type { McpOAuthConsentState } from '@/auth/routing/useMcpOAuthConsent';
import type { ApiTokenSettingsController, ApiTokenSettingsToken } from '@/components/settings/apiTokens/apiTokenSettingsController';

const windowDimensions = vi.hoisted(() => ({ width: 1440, height: 900, fontScale: 1, scale: 1 }));
const TEST_SCOPE = vi.hoisted(() => ({ serverId: 'srv-connect-perf', accountId: 'acc-connect-perf' } as const));
const mockApiTokens = vi.hoisted(() => ({
    listCurrentAccountApiTokens: vi.fn(),
    updateCurrentAccountApiToken: vi.fn(),
    createCurrentAccountApiTokenEncryptedContentProof: vi.fn(async () => 'proof-1'),
}));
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
vi.mock('@/sync/api/account/apiTokens', () => mockApiTokens);
vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/state/storage')>();
    return {
        ...actual,
        useActiveServerAccountScope: () => TEST_SCOPE,
    };
});
vi.mock('@/hooks/approvals/useApprovalProfiles', () => ({
    useApprovalProfiles: () => {
        const snap = React.useSyncExternalStore(
            mockApprovalProfilesStore.subscribe,
            mockApprovalProfilesStore.get,
            mockApprovalProfilesStore.get,
        );
        return {
            ready: snap.ready,
            unavailable: snap.unavailable,
            profileRows: snap.profileRows,
            profiles: snap.profileRows.map((row) => row.profile),
            displayProfiles: [],
            selectedDescriptor: null,
            binding: null,
            machineApprovalProfiles: {},
        };
    },
}));

const {
    applySavedApprovalProfileToConnections,
    subscribeApprovalProfileApplyProgress,
} = await import('@/sync/engine/settings/approvalProfileConnections');
const { useApiTokenProfileState } = await import('@/components/settings/apiTokens/profile/approvalProfileConnectionPresentation');
const { useEncryptedContentConsentWrite } = await import('@/components/settings/apiTokens/encryptedContent/useEncryptedContentConsentWrite');
const { McpOAuthConsentSheet } = await import('@/components/auth/mcpOAuth/McpOAuthConsentSheet');

afterEach(() => {
    vi.clearAllMocks();
    mockApprovalProfilesStore.set({ ready: false, unavailable: false, profileRows: [] });
    standardCleanup();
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
    it('isolates per-token approval profile progress subscriptions and coalesces listing->updating publication', async () => {
        const profileP = makeProfile('prof-p', 'Profile P', 1, 2);
        const profileQ = makeProfile('prof-q', 'Profile Q', 1, 1);
        const summary1 = makeTokenSummary('tok-1', profileP, true);
        const summary2 = makeTokenSummary('tok-2', profileP, true);
        const summary3 = makeTokenSummary('tok-3', profileP, true);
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

        const listDeferred = createDeferred<{ tokens: readonly AccountApiTokenSummaryV1[] }>();
        const update1 = createDeferred<{ apiToken: AccountApiTokenSummaryV1 }>();
        const update2 = createDeferred<{ apiToken: AccountApiTokenSummaryV1 }>();
        const update3 = createDeferred<{ apiToken: AccountApiTokenSummaryV1 }>();
        const updateByToken = new Map([['tok-1', update1], ['tok-2', update2], ['tok-3', update3]]);

        mockApiTokens.listCurrentAccountApiTokens.mockImplementationOnce(() => listDeferred.promise);
        mockApiTokens.updateCurrentAccountApiToken.mockImplementation(({ tokenId }: { tokenId: string }) => updateByToken.get(tokenId)!.promise);

        let notifications = 0;
        const unsubscribe = subscribeApprovalProfileApplyProgress(() => { notifications += 1; });

        const fakeAccount = {
            accountLifetime: { scope: TEST_SCOPE },
            credentials: { token: 'test-token', secret: 'test-secret' },
        } as unknown as Parameters<typeof applySavedApprovalProfileToConnections>[0];

        let runPromise!: Promise<void>;
        await act(async () => {
            runPromise = applySavedApprovalProfileToConnections(fakeAccount, profileP);
            await Promise.resolve();
        });
        // Listing started -> 1 publish.
        expect(notifications).toBe(1);

        notifications = 0;
        await act(async () => {
            listDeferred.resolve({ tokens: [summary1, summary2, summary3, summaryQ, summaryUnbound] });
            await Promise.resolve();
            await Promise.resolve();
        });
        // Transition from listing to updating must publish once atomically (not startUpdates + finishListing back-to-back).
        expect(notifications).toBe(1);

        // Reset per-row render counts once all 3 bound rows on Profile P are in 'updating'.
        for (const key of Object.keys(renders)) renders[key] = 0;

        // Settling tok-1 must re-render ONLY tok-1; tok-2, tok-3 (still updating on same profile), tok-q, and tok-u must stay at 0 renders.
        await act(async () => {
            update1.resolve({ apiToken: makeTokenSummary('tok-1', profileP, false) });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(renders['tok-1']).toBe(1);
        expect(renders['tok-2']).toBe(0);
        expect(renders['tok-3']).toBe(0);
        expect(renders['tok-q']).toBe(0);
        expect(renders['tok-u']).toBe(0);

        await act(async () => {
            update2.resolve({ apiToken: makeTokenSummary('tok-2', profileP, false) });
            update3.resolve({ apiToken: makeTokenSummary('tok-3', profileP, false) });
            await runPromise;
        });
        unsubscribe();
    });

    it('adopts the updated token directly on encrypted-content consent toggle instead of refreshing the whole list', async () => {
        const updatedSummary = makeTokenSummary('tok-consent', null, false);
        mockApiTokens.updateCurrentAccountApiToken.mockResolvedValueOnce({ apiToken: updatedSummary });

        const adoptUpdatedTokens = vi.fn(async () => true);
        const refresh = vi.fn(async () => undefined);
        const controller = { adoptUpdatedTokens, refresh } as unknown as ApiTokenSettingsController;

        let triggerWrite!: (allow: boolean) => Promise<void>;
        function Harness() {
            const { write } = useEncryptedContentConsentWrite(controller, 'tok-consent');
            triggerWrite = write;
            return null;
        }
        await renderScreen(React.createElement(Harness));

        await act(async () => { await triggerWrite(true); });
        expect(adoptUpdatedTokens).toHaveBeenCalledTimes(1);
        expect(adoptUpdatedTokens).toHaveBeenCalledWith(TEST_SCOPE, [updatedSummary]);
        expect(refresh).toHaveBeenCalledTimes(0);

        // On an uncertain/failed write, refresh must still run to read back what Home recorded.
        mockApiTokens.updateCurrentAccountApiToken.mockResolvedValueOnce({ ok: false, errorCode: 'network_error', error: 'offline' });
        await act(async () => { await triggerWrite(false); });
        expect(refresh).toHaveBeenCalledTimes(1);
    });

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
