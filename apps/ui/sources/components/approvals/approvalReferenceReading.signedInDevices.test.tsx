import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, AccountSignInsListOutputSchema, type AccountSignIn } from '@happier-dev/protocol/auth/accountSignIns';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { formatCalendarDate } from '@/utils/datetime/cachedIntlFormatters';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';

installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import('@/text')>('@/text') });
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { ApprovalReviewFacts } = await import('./ApprovalReviewFacts');
const { useApprovalRequestTitle } = await import('./approvalRequestTitle');
const { useActionApprovalReview, readActionApprovalReview, readApprovalCannotRunReason } = await import('./actionApprovalReview');

beforeEach(async () => { standardCleanup(); await harness.reset(); });
afterEach(() => { setPreferredLanguageFromSettings('en'); standardCleanup(); });

// The shape GET-by-POST `/v1/account/sign-ins/list` serves; the composed Home test reads the rows the server writes.
const signedInAt = new Date(2024, 2, 9, 12).getTime();
const device = (id: string, facts: Partial<AccountSignIn>): AccountSignIn => ({ id, kind: 'account', method: 'email_password',
    label: null, createdAt: signedInAt, lastSeenAt: null, machineId: null, current: false, ...facts });
type HomeAnswer = Parameters<typeof harness.answer>[2];
const listed = (...signIns: AccountSignIn[]): HomeAnswer => ({ body: AccountSignInsListOutputSchema.parse({ signIns, legacySignIns: 'none' }) });
const day = () => formatCalendarDate(signedInAt, 'en');

async function review(answer: HomeAnswer, signInId = 'asked-device') {
    const serverId = await harness.addHome({ name: 'Home', serverUrl: 'https://device-sign-out.test', accountId: 'person', accountEncryptionMode: 'plain' });
    harness.answer(serverId, `POST ${ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1}`, answer);
    const actionId = ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1;
    const actionArgs = { signInId };
    const screen = await renderScreen(<ApprovalReviewFacts actionId={actionId} actionArgs={actionArgs} preview={null}
        status="open" serverId={serverId} testID="device-sign-out-review" />);
    const title = await renderHook(() => useApprovalRequestTitle({ storedTitle: null, actionId, actionArgs }, serverId));
    // The shared review every deciding surface reads (page, Session card, inline and Inbox rows).
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, requestedSurface: 'agent',
        createdBy: { surface: 'agent', sessionId: 's1' },
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'session', sessionId: 's1', starterDepth: 0, turnDepth: 0 },
            accountId: 'person', serverId, sessionId: 's1', actionId, requestId: `ask-${signInId}` },
        actionId, actionArgs, summary: 'Sign out device' });
    const review = await renderHook(() => useActionApprovalReview(request, serverId));
    return { screen, title: () => title.getCurrent().title, review: () => review.getCurrent(), request };
}

it.each([
    ['its name', () => listed(device('asked-device', { label: 'Spare phone' }), device('other', { label: 'Chrome' })),
        (): string => 'Spare phone'],
    ['the day it signed in when it has no name', () => listed(device('asked-device', {}), device('other', { label: 'Chrome' })),
        (): string => `A device you signed in on ${day()}`],
    ['its name and day when another device has the same name', () => listed(device('asked-device', { label: 'Chrome' }), device('other', { label: 'Chrome' })),
        (): string => `Chrome · Signed in ${day()}`],
    ['that it is the device in hand', () => listed(device('asked-device', { label: 'Safari', current: true })),
        (): string => 'Safari, the device you’re using now'],
] as const)('names the device a sign-out request is about by %s', async (_case, answer, expected) => {
    const { screen, title, review: reviewed, request } = await review(answer());
    await vi.waitFor(() => {
        expect(screen.getTextContent()).toContain(expected());
        expect(title()).toBe(`Sign out device · ${expected()}`);
    });
    expect(screen.getTextContent()).not.toContain('asked-device');
    // A named device can be approved, but only where it is named: never from a one-tap Inbox row or quick action.
    expect(reviewed()?.admission?.status).toBe('available');
    expect(reviewed()?.simple).toBe(false);
    expect(readActionApprovalReview(request).simple).toBe(false);
    await screen.pressByTestIdAsync('approvals.technical-details.header');
    expect(screen.getTextContent()).toContain('asked-device');
});

it.each([
    ['is not in the person’s list', () => listed(device('other', { label: 'Chrome' })), 'requestNotListed'],
    ['cannot be checked because the list is refused', () => ({ status: 500, body: { error: 'internal' } }), 'requestNotNamed'],
] as const)('says so when the device %s', async (_case, answer, reason) => {
    const { screen, title, review: reviewed } = await review(answer());
    const said = t(`settingsAccount.deviceSignIns.${reason}`);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(said));
    expect(title()).toBe('Sign out device');
    // A device the card can't name can't be approved from it; one the Home no longer lists can (the Home answers not found).
    await vi.waitFor(() => expect(readApprovalCannotRunReason(reviewed()?.admission)).toBe(reason === 'requestNotNamed' ? said : null));
    expect(screen.getTextContent()).not.toContain('asked-device');
});

it('names the device in the person’s language', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    const { screen } = await review(listed(device('asked-device', {})));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(`Ein Gerät, angemeldet am ${formatCalendarDate(signedInAt, 'de')}`));
});

it('keeps Approve off while the person’s list is still being read', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    const { review: reviewed } = await review({ ...listed(device('asked-device', { label: 'Spare phone' })), respondAfter: held });
    expect(reviewed()?.admission?.status).toBe('unavailable');
    release();
    await vi.waitFor(() => expect(reviewed()?.admission?.status).toBe('available'));
});
