import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { renderScreen, standardCleanup } from '@/dev/testkit';

import type { McpOAuthConsentState } from '@/auth/routing/useMcpOAuthConsent';
import { McpOAuthConsentProblemSheet, McpOAuthConsentReviewSheet, McpOAuthConsentSheet, type McpOAuthConsentContext } from './McpOAuthConsentSheet';
import { buildMcpOAuthConsentGrant, mcpOAuthConsentReachesComputer } from './mcpOAuthConsentAccess';

const windowDimensions = vi.hoisted(() => ({ width: 1440, height: 900, fontScale: 1, scale: 1 }));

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

afterEach(() => {
    Object.assign(windowDimensions, { width: 1440, height: 900 });
    standardCleanup();
});

const INFO = {
    clientName: 'Claude',
    nameOrigin: 'app' as const,
    returnsTo: { host: 'localhost:33418', loopback: true },
    resource: 'https://home.example.test/mcp',
    expiresAt: '2026-12-14T14:32:00.000Z',
    tokenLifetimeDays: 30,
};

function review(overrides: Partial<Extract<McpOAuthConsentState, { kind: 'review' }>> = {}) {
    const submit = vi.fn<Extract<McpOAuthConsentState, { kind: 'review' }>['submit']>(async () => undefined);
    const state: McpOAuthConsentState = {
        kind: 'review', info: INFO, submitting: false, submit, readProfileEligibility: async () => null, ...overrides,
    };
    return { state, submit };
}

describe('Connect an assistant consent sheet', () => {
    it('connects with the built-in Read only profile by default, and permission answering off', async () => {
        const { state, submit } = review();
        const screen = await renderScreen(<McpOAuthConsentSheet state={state} />);
        await screen.pressByTestIdAsync('mcp-oauth-consent-connect');
        expect(submit).toHaveBeenCalledTimes(1);
        const choice = submit.mock.calls[0]![0] as { decision: 'approve'; grant: unknown };
        expect(choice.decision).toBe('approve');
        expect(screen.getTextContent()).toContain('mcpOAuthConsent.factLasts');
        const grant = ApiTokenGrantV1Schema.parse(choice.grant);
        expect(grant.approvalProfile).toEqual({ profileId: READ_ONLY_APPROVAL_PROFILE_ID });
        expect(grant.approve).toBe(false);
        // The return address is a visible fact of the request, with the device it returns to.
        expect(screen.getTextContent()).toContain('localhost:33418');
        expect(screen.getTextContent()).toContain('mcpOAuthConsent.factReturnsTo');
    });

    it('sends Full access with permission answering when the person chooses both', async () => {
        const { state, submit } = review();
        const screen = await renderScreen(<McpOAuthConsentSheet state={state} />);
        await screen.pressByTestIdAsync('mcp-oauth-consent-full');
        await act(async () => { screen.findByTestId('api-token-grant-approve-switch')?.props.onValueChange(true); });
        await screen.pressByTestIdAsync('mcp-oauth-consent-connect');
        const grant = ApiTokenGrantV1Schema.parse((submit.mock.calls[0]![0] as { grant: unknown }).grant);
        expect(grant.approvalProfile).toBeUndefined();
        expect(grant.actions).toBeNull();
        expect(grant.approve).toBe(true);
    });

    it('keeps Connect unavailable while Limited has no profile', async () => {
        const { state, submit } = review();
        const screen = await renderScreen(<McpOAuthConsentSheet state={state} />);
        await screen.pressByTestIdAsync('mcp-oauth-consent-limited');
        expect(screen.findByTestId('mcp-oauth-consent-connect')?.props.disabled).toBe(true);
        expect(submit).not.toHaveBeenCalled();
    });

    it('denies without a grant', async () => {
        const { state, submit } = review();
        const screen = await renderScreen(<McpOAuthConsentSheet state={state} />);
        await screen.pressByTestIdAsync('mcp-oauth-consent-deny');
        expect(submit).toHaveBeenCalledWith({ decision: 'deny' });
    });

    it('says why Home refused a profile and keeps the choices open', async () => {
        const { state } = review({ refusal: { error: 'invalid_request', reason: 'invalid_access_selection' } });
        const screen = await renderScreen(<McpOAuthConsentSheet state={state} />);
        expect(screen.getTextContent()).toContain('mcpOAuthConsent.refusals.profileUnusable');
        expect(screen.findByTestId('mcp-oauth-consent-connect')).not.toBeNull();
    });

    it('offers Try again on an expired or used request, with a way home and no Connect', async () => {
        const retry = vi.fn();
        const screen = await renderScreen(<McpOAuthConsentSheet state={{
            kind: 'problem', retry, cause: { kind: 'oauth', error: 'invalid_request', reason: 'consent_expired' },
        }} />);
        expect(screen.getTextContent()).toContain('mcpOAuthConsent.problems.expiredTitle');
        expect(screen.findByTestId('mcp-oauth-consent-home')).not.toBeNull();
        expect(screen.findByTestId('mcp-oauth-consent-connect')).toBeNull();
        await screen.pressByTestIdAsync('mcp-oauth-consent-retry');
        expect(retry).toHaveBeenCalledTimes(1);
    });

    it('offers Try again when Home cannot be reached', async () => {
        const retry = vi.fn();
        const screen = await renderScreen(<McpOAuthConsentSheet state={{ kind: 'problem', retry, cause: { kind: 'home_unreachable' } }} />);
        await screen.pressByTestIdAsync('mcp-oauth-consent-retry');
        expect(retry).toHaveBeenCalledTimes(1);
    });

    it('draws nothing pressable inside another site’s frame', async () => {
        const screen = await renderScreen(<McpOAuthConsentSheet state={{ kind: 'problem', retry: vi.fn(), cause: { kind: 'framed' } }} />);
        expect(screen.getTextContent()).toContain('mcpOAuthConsent.problems.framedTitle');
        expect(screen.findByTestId('mcp-oauth-consent-home')).toBeNull();
        expect(screen.findByTestId('mcp-oauth-consent-retry')).toBeNull();
    });
});

describe('consent sheet ways on', () => {
    const shared: ReadableApprovalProfileV1 = {
        id: 'release-reviews', access: 'edit', revision: { headerVersion: 1, bodyVersion: 1 },
        profile: { id: 'release-reviews', name: 'Release reviews', unlistedDefault: 'off', actions: {} },
    };
    const context: McpOAuthConsentContext = {
        homeName: 'Mira’s Home', homeHost: 'home.example.test', accountName: 'Mira', accountHint: 'mira', encrypted: false,
        profiles: {
            rows: [shared], ready: true, unavailable: false,
            eligibility: { profiles: [], unlistedReason: 'profile_unavailable' },
        },
    };

    it('offers Not you? under the person and a copy of a profile someone else can change', async () => {
        const { state } = review();
        const onNotYou = vi.fn();
        const onCopyProfile = vi.fn();
        const screen = await renderScreen(<McpOAuthConsentReviewSheet state={state as Extract<McpOAuthConsentState, { kind: 'review' }>}
            context={context} draft={{ access: 'limited', profileId: null, approve: false, encryptedContent: false }} onDraft={vi.fn()}
            onNotYou={onNotYou} onCopyProfile={onCopyProfile} />);
        await screen.pressByTestIdAsync('mcp-oauth-consent-not-you');
        expect(onNotYou).toHaveBeenCalledTimes(1);
        await screen.pressByTestIdAsync('mcp-oauth-consent-profile-copy:release-reviews');
        expect(onCopyProfile).toHaveBeenCalledWith(shared);
    });

    it('uses the Home’s eligibility even for an owned profile and offers a copy', async () => {
        const { state, submit } = review();
        const ownerRow = { ...shared, access: 'owner' as const };
        const profiles = {
            rows: [ownerRow], ready: true, unavailable: false,
            eligibility: { profiles: [{ profileId: ownerRow.id, ownerExclusive: false as const, reason: 'not_owner_exclusive' as const }],
                unlistedReason: 'profile_unavailable' as const },
        };
        const copy = vi.fn();
        const screen = await renderScreen(<McpOAuthConsentReviewSheet state={state as Extract<McpOAuthConsentState, { kind: 'review' }>}
            context={{ ...context, profiles }} draft={{ access: 'limited', profileId: ownerRow.id, approve: false, encryptedContent: false }}
            onDraft={vi.fn()} onCopyProfile={copy} />);
        expect(screen.findByTestId('mcp-oauth-consent-connect')?.props.disabled).toBe(true);
        expect(screen.getTextContent()).toContain('mcpOAuthConsent.profiles.notOwnerExclusive');
        await screen.pressByTestIdAsync('mcp-oauth-consent-profile-copy:release-reviews');
        expect(copy).toHaveBeenCalledWith(ownerRow);
        expect(submit).not.toHaveBeenCalled();
    });

    it('on an encrypted Account, says what reaching the computer means only when the answer reaches it', async () => {
        const { state } = review();
        const props = { state: state as Extract<McpOAuthConsentState, { kind: 'review' }>, context: { ...context, encrypted: true }, onDraft: vi.fn() };
        const readOnly = await renderScreen(<McpOAuthConsentReviewSheet {...props} draft={{ access: 'read_only', profileId: null, approve: false, encryptedContent: false }} />);
        expect(readOnly.getTextContent()).toContain('mcpOAuthConsent.encryptedAccount');
        expect(readOnly.getTextContent()).not.toContain('mcpOAuthConsent.encryptedComputer');
        standardCleanup();
        const full = await renderScreen(<McpOAuthConsentReviewSheet {...props} draft={{ access: 'full', profileId: null, approve: false, encryptedContent: false }} />);
        expect(full.getTextContent()).toContain('mcpOAuthConsent.encryptedComputer');
    });

    it.each([
        { window: 'a short phone', width: 390, height: 667, noteScrolls: true },
        { window: 'a wide window', width: 1440, height: 900, noteScrolls: false },
    ])('keeps access choices visible and consent answers pinned on $window', async ({ width, height, noteScrolls }) => {
        Object.assign(windowDimensions, { width, height });
        const { state } = review();
        const screen = await renderScreen(
            <McpOAuthConsentReviewSheet
                state={state as Extract<McpOAuthConsentState, { kind: 'review' }>}
                context={{ ...context, encrypted: true }}
                draft={{ access: 'read_only', profileId: null, approve: false, encryptedContent: false }}
                onDraft={vi.fn()}
            />,
        );
        const footer = screen.findByTestId('modal-card-footer');
        const body = screen.findByTestId('modal-card-body-scroll');
        expect(footer).not.toBeNull();
        expect(body).not.toBeNull();
        const choice = 'mcp-oauth-consent-read-only';
        const facts = 'mcp-oauth-consent-facts';
        const bodyOrder = body?.findAll(node => node.props.testID === choice || node.props.testID === facts)
            .map(node => node.props.testID) ?? [];
        expect(bodyOrder).toContain(choice);
        expect(bodyOrder).toContain(facts);
        expect(bodyOrder.indexOf(choice) < bodyOrder.indexOf(facts)).toBe(noteScrolls);
        const encryptedNote = 'mcp-oauth-consent-encrypted';
        expect(footer?.findAll(node => node.props.testID === encryptedNote).length !== 0).toBe(!noteScrolls);
        expect(body?.findAll(node => node.props.testID === encryptedNote).length !== 0).toBe(noteScrolls);
        for (const id of ['summary', 'connect', 'deny']) {
            expect(footer?.findAll(node => node.props.testID === `mcp-oauth-consent-${id}`).length).toBeGreaterThan(0);
        }
    });

    it('sends the encrypted-content consent only from an encrypted Account whose person turned it on', async () => {
        const { state, submit } = review();
        const props = { state: state as Extract<McpOAuthConsentState, { kind: 'review' }>, onDraft: vi.fn() };
        const on = { access: 'read_only' as const, profileId: null, approve: false, encryptedContent: true };
        const encrypted = await renderScreen(<McpOAuthConsentReviewSheet {...props} context={{ ...context, encrypted: true }} draft={on} />);
        expect(encrypted.getTextContent()).toContain('mcpOAuthConsent.summaryEncryptedAllowed');
        await encrypted.pressByTestIdAsync('mcp-oauth-consent-connect');
        expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({ decision: 'approve', encryptedContent: true }));
        standardCleanup();
        const plain = await renderScreen(<McpOAuthConsentReviewSheet {...props} context={context} draft={on} />);
        await plain.pressByTestIdAsync('mcp-oauth-consent-connect');
        expect(submit.mock.calls.at(-1)?.[0]).not.toHaveProperty('encryptedContent');
    });

    it('shows Allow encrypted content only on an encrypted Account, off, and its switch changes the draft', async () => {
        const { state } = review();
        const onDraft = vi.fn();
        const draft = { access: 'read_only' as const, profileId: null, approve: false, encryptedContent: false };
        const plain = await renderScreen(<McpOAuthConsentReviewSheet state={state as Extract<McpOAuthConsentState, { kind: 'review' }>}
            context={context} draft={draft} onDraft={onDraft} />);
        expect(plain.findByTestId('mcp-oauth-consent-encrypted-content')).toBeNull();
        standardCleanup();
        const encrypted = await renderScreen(<McpOAuthConsentReviewSheet state={state as Extract<McpOAuthConsentState, { kind: 'review' }>}
            context={{ ...context, encrypted: true }} draft={draft} onDraft={onDraft} />);
        expect(encrypted.findByTestId('mcp-oauth-consent-encrypted-content:switch')?.props.value).toBe(false);
        // Heard once: the summary line announces the change, not the row.
        expect(encrypted.findByTestId('mcp-oauth-consent-encrypted-content')?.props.accessibilityLiveRegion).not.toBe('polite');
        await act(async () => { encrypted.findByTestId('mcp-oauth-consent-encrypted-content:switch')?.props.onValueChange(true); });
        expect(onDraft).toHaveBeenLastCalledWith({ ...draft, encryptedContent: true });
    });

    it('keeps the review open and says why when this device can’t write the proof', async () => {
        const { state } = review({ refusal: { error: 'invalid_request', reason: 'encrypted_content_unavailable' } });
        const screen = await renderScreen(<McpOAuthConsentSheet state={state} />);
        expect(screen.getTextContent()).toContain('mcpOAuthConsent.refusals.encryptedContentUnavailable');
        expect(screen.findByTestId('mcp-oauth-consent-connect')).not.toBeNull();
    });

    it('names the Home another request belongs to', async () => {
        const screen = await renderScreen(<McpOAuthConsentProblemSheet cause={{ kind: 'other_home' }} retry={vi.fn()}
            homeName="Mira’s Home" requestHost="other.example.test" onGoHome={vi.fn()} />);
        expect(screen.getTextContent()).toContain('mcpOAuthConsent.problems.otherHomeBody');
    });

    it('blames the app only for app-side codes', async () => {
        const appFault = await renderScreen(<McpOAuthConsentProblemSheet cause={{ kind: 'oauth', error: 'invalid_client' }}
            retry={vi.fn()} homeName="Home" onGoHome={vi.fn()} />);
        expect(appFault.getTextContent()).toContain('mcpOAuthConsent.problems.refusedTitle');
        standardCleanup();
        const untyped = await renderScreen(<McpOAuthConsentProblemSheet cause={{ kind: 'oauth', error: 'server_error' }}
            retry={vi.fn()} homeName="Home" onGoHome={vi.fn()} />);
        expect(untyped.getTextContent()).toContain('mcpOAuthConsent.problems.brokenTitle');
        expect(untyped.getTextContent()).not.toContain('mcpOAuthConsent.problems.refusedTitle');
    });
});

describe('consent grant for a saved profile', () => {
    it('counts a profile as reaching the computer unless it lists only Read only Actions with everything else off', () => {
        const row = (unlistedDefault: 'off' | 'inherit', actions: Record<string, { enabled: boolean }>): ReadableApprovalProfileV1 => ({
            id: 'p', access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 }, profile: { id: 'p', name: 'P', unlistedDefault, actions },
        });
        expect(mcpOAuthConsentReachesComputer('limited', row('inherit', {}))).toBe(true);
        expect(mcpOAuthConsentReachesComputer('limited', row('off', { 'session.list': { enabled: true } }))).toBe(false);
        expect(mcpOAuthConsentReachesComputer('limited', row('off', { 'plugin.unknown:thing': { enabled: true } }))).toBe(true);
        expect(mcpOAuthConsentReachesComputer('read_only', null)).toBe(false);
        expect(mcpOAuthConsentReachesComputer('full', null)).toBe(true);
    });

    it('binds the profile at the revision the person saw, with only its listed Actions when everything else is off', () => {
        const grant = buildMcpOAuthConsentGrant({
            access: 'limited',
            approve: false,
            profile: {
                id: 'profile-docs', access: 'owner', revision: { headerVersion: 3, bodyVersion: 7 },
                profile: { id: 'profile-docs', name: 'Docs bot', unlistedDefault: 'off',
                    actions: { 'session.list': { enabled: true }, 'session.stop': { enabled: false } } },
            } satisfies ReadableApprovalProfileV1,
        });
        const parsed = ApiTokenGrantV1Schema.parse(grant);
        expect(parsed.approvalProfile).toEqual({ profileId: 'profile-docs', profileRevision: { headerVersion: 3, bodyVersion: 7 } });
        expect(parsed.actions).toEqual({ families: [], ids: ['session.list'] });
    });
});
