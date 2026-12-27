import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { renderScreen, standardCleanup } from '@/dev/testkit';

import { setApiTokenGrantProfile } from '@/components/settings/apiTokens/grant/apiTokenGrantDraft';
import type { McpOAuthConsentState } from '@/auth/routing/useMcpOAuthConsent';
import { McpOAuthConsentProblemSheet, McpOAuthConsentReviewSheet, McpOAuthConsentSheet, MCP_OAUTH_CONSENT_INITIAL_DRAFT, type McpOAuthConsentContext, type McpOAuthConsentDraft } from './McpOAuthConsentSheet';
import { resolveMcpOAuthConsentGrant } from './mcpOAuthConsentAccess';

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
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true, memoizeItems: true }));

afterEach(() => {
    Object.assign(windowDimensions, { width: 1440, height: 900 });
    standardCleanup();
});

const CHOICE = 'api-token-grant-actions-choice';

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

    it('lets Full access answer permission requests unless the person turned that off', async () => {
        const connect = async (press: (screen: Awaited<ReturnType<typeof renderScreen>>) => Promise<void>) => {
            const { state, submit } = review();
            const screen = await renderScreen(<McpOAuthConsentSheet state={state} />);
            await press(screen);
            await screen.pressByTestIdAsync('mcp-oauth-consent-connect');
            return ApiTokenGrantV1Schema.parse((submit.mock.calls[0]![0] as { grant: unknown }).grant).approve;
        };
        expect(await connect(async screen => { await screen.pressByTestIdAsync('mcp-oauth-consent-full'); })).toBe(true);
        // Looking at Full access gives the other choices nothing.
        expect(await connect(async screen => {
            await screen.pressByTestIdAsync('mcp-oauth-consent-full');
            await screen.pressByTestIdAsync('mcp-oauth-consent-read-only');
        })).toBe(false);
        expect(await connect(async screen => {
            await act(async () => { screen.findByTestId('api-token-grant-approve-switch')?.props.onValueChange(true); });
            await act(async () => { screen.findByTestId('api-token-grant-approve-switch')?.props.onValueChange(false); });
            await screen.pressByTestIdAsync('mcp-oauth-consent-full');
        })).toBe(false);
    });

    it('keeps Connect unavailable while Limited has nothing chosen', async () => {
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

    it.each([
        ['approval_profile_changed', 'profileChanged'],
        ['approval_profile_unavailable', 'profileUnavailable'],
        ['approval_profile_not_owner_exclusive', 'notOwnerExclusive'],
    ] as const)('says why Home refused a profile (%s) in the words Manage uses and keeps the choices open', async (reason, text) => {
        const { state } = review({ refusal: { error: 'invalid_request', reason } });
        const screen = await renderScreen(<McpOAuthConsentSheet state={state} />);
        expect(screen.getTextContent()).toContain(`approvalProfileConnections.failure.${text}`);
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

/** The sheet over a draft that takes its edits, as the live one does. */
function Sheet(props: Readonly<{ state: McpOAuthConsentState; context: McpOAuthConsentContext; draft?: Partial<McpOAuthConsentDraft>; onNotYou?: () => void }>) {
    const [draft, setDraft] = React.useState<McpOAuthConsentDraft>({ ...MCP_OAUTH_CONSENT_INITIAL_DRAFT, ...props.draft });
    return <McpOAuthConsentReviewSheet state={props.state as Extract<McpOAuthConsentState, { kind: 'review' }>} context={props.context}
        draft={draft} onDraft={(patch) => setDraft((current) => ({ ...current, ...patch }))} onNotYou={props.onNotYou} />;
}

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

    it('includes background Runs in the Full access consent when Approve is on', async () => {
        const screen = await renderScreen(<Sheet state={review().state} context={context} draft={{ access: 'full', approve: true }} />);
        expect(screen.getTextContent()).toContain('mcpOAuthConsent.approveOnWithBackgroundRuns');
    });

    it('keeps the existing session wording in the Limited consent when Approve is on', async () => {
        const screen = await renderScreen(<Sheet state={review().state} context={context} draft={{ access: 'limited', approve: true }} />);
        expect(screen.getTextContent()).toContain('mcpOAuthConsent.approveOn');
        expect(screen.getTextContent()).not.toContain('mcpOAuthConsent.approveOnWithBackgroundRuns');
    });

    it('offers Not you? under the person', async () => {
        const onNotYou = vi.fn();
        const screen = await renderScreen(<Sheet state={review().state} context={context} onNotYou={onNotYou} />);
        await screen.pressByTestIdAsync('mcp-oauth-consent-not-you');
        expect(onNotYou).toHaveBeenCalledTimes(1);
    });

    it('binds only a profile the Home said can decide here, and offers a copy of the others', async () => {
        const { state, submit } = review();
        const mine = { ...shared, id: 'docs', access: 'owner' as const, profile: { ...shared.profile, id: 'docs', name: 'Docs bot' } };
        const editable = { ...shared, access: 'owner' as const };
        const profiles = {
            rows: [mine, editable], ready: true, unavailable: false,
            eligibility: { profiles: [{ profileId: 'docs', ownerExclusive: true as const },
                { profileId: editable.id, ownerExclusive: false as const, reason: 'not_owner_exclusive' as const }],
                unlistedReason: 'profile_unavailable' as const },
        };
        const screen = await renderScreen(<Sheet state={state} context={{ ...context, profiles }} draft={{ access: 'limited' }} />);
        await screen.pressByTestIdAsync('api-token-grant-actions');
        expect(screen.getTextContent()).toContain('mcpOAuthConsent.profiles.notOwnerExclusive');
        expect(screen.findByTestId(`${CHOICE}:profile:release-reviews`)?.props.accessibilityState?.disabled).toBe(true);
        expect(screen.findByTestId(`${CHOICE}:copy:release-reviews`)).not.toBeNull();
        await screen.pressByTestIdAsync(`${CHOICE}:profile:docs`);
        await screen.pressByTestIdAsync('mcp-oauth-consent-step-done');
        await screen.pressByTestIdAsync('mcp-oauth-consent-connect');
        const grant = ApiTokenGrantV1Schema.parse((submit.mock.calls[0]![0] as { grant: unknown }).grant);
        expect(grant.approvalProfile).toEqual({ profileId: 'docs', profileRevision: mine.revision });
    });

    it('keeps Connect unavailable once the Home refuses the chosen profile', async () => {
        const editable = { ...shared, access: 'owner' as const };
        const profiles = {
            rows: [editable], ready: true, unavailable: false,
            eligibility: { profiles: [{ profileId: editable.id, ownerExclusive: false as const, reason: 'not_owner_exclusive' as const }],
                unlistedReason: 'profile_unavailable' as const },
        };
        const screen = await renderScreen(<Sheet state={review().state} context={{ ...context, profiles }}
            draft={{ access: 'limited', limited: setApiTokenGrantProfile(API_TOKEN_FULL_GRANT_V1, editable) }} />);
        expect(screen.findByTestId('mcp-oauth-consent-connect')?.props.disabled).toBe(true);
    });

    it('sends Actions picked for this connection with its other limits', async () => {
        const { state, submit } = review();
        const screen = await renderScreen(<Sheet state={state} context={context} draft={{ access: 'limited' }} />);
        await screen.pressByTestIdAsync('api-token-grant-actions');
        // Custom opens the shared Action list; its way back is the choice, and Done returns to the question.
        await expect(screen.pressByTestIdAsync(`${CHOICE}:custom`)).resolves.toBeUndefined();
        expect(screen.findByTestId('api-token-grant-actions-picker')).not.toBeNull();
        await screen.pressByTestIdAsync('mcp-oauth-consent-step-back');
        expect(screen.findByTestId(`${CHOICE}:custom`)).not.toBeNull();
        standardCleanup();
        const limited = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.list'] }, targets: { sessions: [], machines: ['devbox'] } };
        const chosen = await renderScreen(<Sheet state={state} context={context} draft={{ access: 'limited', limited, approve: true }} />);
        await chosen.pressByTestIdAsync('mcp-oauth-consent-connect');
        expect(ApiTokenGrantV1Schema.parse((submit.mock.calls[0]![0] as { grant: unknown }).grant)).toEqual({ ...limited, approve: true });
    });

    it('goes Back from one Action’s details to the list, with the picked Actions kept', async () => {
        const { state, submit } = review();
        const limited = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.list'] } };
        const screen = await renderScreen(<Sheet state={state} context={context} draft={{ access: 'limited', limited, picker: 'actionList',
            steps: [{ picker: 'actionList', start: API_TOKEN_FULL_GRANT_V1 }] }} />);
        await screen.pressByTestIdAsync('action-picker.details:session.list');
        expect(screen.findByTestId('api-token-grant-actions-picker.details')).not.toBeNull();
        await screen.pressByTestIdAsync('mcp-oauth-consent-step-back');
        expect(screen.findByTestId('api-token-grant-actions-picker.details')).toBeNull();
        expect(screen.findByTestId('api-token-grant-actions-picker')).not.toBeNull();
        await screen.pressByTestIdAsync('mcp-oauth-consent-step-done');
        await screen.pressByTestIdAsync('mcp-oauth-consent-connect');
        expect(ApiTokenGrantV1Schema.parse((submit.mock.calls[0]![0] as { grant: unknown }).grant).actions).toEqual(limited.actions);
    });

    it('on an encrypted Account, says what reaching the computer means only when the answer reaches it', async () => {
        const { state } = review();
        const props = { state: state as Extract<McpOAuthConsentState, { kind: 'review' }>, context: { ...context, encrypted: true }, onDraft: vi.fn() };
        const readOnly = await renderScreen(<McpOAuthConsentReviewSheet {...props} draft={MCP_OAUTH_CONSENT_INITIAL_DRAFT} />);
        expect(readOnly.getTextContent()).toContain('mcpOAuthConsent.encryptedAccount');
        expect(readOnly.getTextContent()).not.toContain('settingsApiTokens.encryptedContentConsent.reachesComputer');
        standardCleanup();
        const full = await renderScreen(<McpOAuthConsentReviewSheet {...props} draft={{ ...MCP_OAUTH_CONSENT_INITIAL_DRAFT, access: 'full' }} />);
        expect(full.getTextContent()).toContain('settingsApiTokens.encryptedContentConsent.reachesComputer');
        standardCleanup();
        // The sentence is the row's, so it stands beside the switch it is not governed by.
        const row = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.getTextContent();
        const limited = (ids: string[]) => ({ ...MCP_OAUTH_CONSENT_INITIAL_DRAFT, access: 'limited' as const, limited: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids } } });
        const write = await renderScreen(<McpOAuthConsentReviewSheet {...props} draft={limited(['session.list', 'session.tags.set', 'session.stop'])} />);
        expect(row(write)).not.toContain('settingsApiTokens.encryptedContentConsent.reachesComputer');
        standardCleanup();
        const files = await renderScreen(<McpOAuthConsentReviewSheet {...props} draft={limited(['daemon.filesystem.readFile'])} />);
        expect(row(files)).toContain('settingsApiTokens.encryptedContentConsent.reachesComputer');
        standardCleanup();
        const filesDraft = limited(['daemon.filesystem.readFile']);
        const noTargets = await renderScreen(<McpOAuthConsentReviewSheet {...props} draft={{
            ...filesDraft,
            limited: { ...filesDraft.limited, targets: { sessions: [], machines: [] } },
        }} />);
        expect(row(noTargets)).toContain('settingsApiTokens.encryptedContentConsent.reachesComputer');
        expect(noTargets.findByTestId('mcp-oauth-consent-connect')?.props.disabled).toBe(true);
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
                draft={MCP_OAUTH_CONSENT_INITIAL_DRAFT}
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
        const on = { ...MCP_OAUTH_CONSENT_INITIAL_DRAFT, encryptedContent: true };
        const encrypted = await renderScreen(<McpOAuthConsentReviewSheet {...props} context={{ ...context, encrypted: true }} draft={on} />);
        expect(encrypted.getTextContent()).toContain('mcpOAuthConsent.summaryEncryptedAllowed');
        // With the consent, plugin Actions run on the person's own computer: the limit no longer applies.
        expect(encrypted.getTextContent()).not.toContain('mcpOAuthConsent.encryptedAccount');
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
        const draft = MCP_OAUTH_CONSENT_INITIAL_DRAFT;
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
        expect(onDraft).toHaveBeenLastCalledWith({ encryptedContent: true });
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

    it('lets the person retry when the Home could not finish reading client metadata', async () => {
        const retry = vi.fn();
        const screen = await renderScreen(<McpOAuthConsentProblemSheet
            cause={{ kind: 'oauth', error: 'invalid_client', reason: 'client_metadata_timeout' }}
            retry={retry} homeName="Home" onGoHome={vi.fn()} />);
        expect(screen.getTextContent()).toContain('mcpOAuthConsent.problems.clientMetadataTimeoutTitle');
        await screen.pressByTestIdAsync('mcp-oauth-consent-retry');
        expect(retry).toHaveBeenCalledOnce();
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
    it('binds the profile at the revision the person saw, with only its listed Actions when everything else is off', () => {
        const profile: ReadableApprovalProfileV1 = {
            id: 'profile-docs', access: 'owner', revision: { headerVersion: 3, bodyVersion: 7 },
            profile: { id: 'profile-docs', name: 'Docs bot', unlistedDefault: 'off',
                actions: { 'session.list': { enabled: true }, 'session.stop': { enabled: false } } },
        };
        const { grant } = resolveMcpOAuthConsentGrant({ access: 'limited', approve: false, profile, limited: setApiTokenGrantProfile(API_TOKEN_FULL_GRANT_V1, profile) });
        const parsed = ApiTokenGrantV1Schema.parse(grant);
        expect(parsed.approvalProfile).toEqual({ profileId: 'profile-docs', profileRevision: { headerVersion: 3, bodyVersion: 7 } });
        expect(parsed.actions).toEqual({ families: [], ids: ['session.list'] });
    });
});
