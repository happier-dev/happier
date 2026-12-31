import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { buildUsageLimitIssueFingerprint } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

import { SessionUsageLimitRecoveryBanner } from './SessionUsageLimitRecoveryBanner';
import {
    buildSessionUsageLimitRecoveryPresentation,
    type SessionUsageLimitRecoveryState,
    type UsageLimitRecoveryGuest,
} from './sessionUsageLimitRecoveryPresentation';
import { translateUsageLimitRecoveryPresentationKey } from './translateUsageLimitRecoveryPresentationKey';

const NOW = Date.now();
const RESET_AT = NOW + 60 * 60_000;
const limitIssue = (kind: 'reset' | 'no reset' | 'credit' | 'key cap') => SessionRuntimeIssueV1Schema.parse({
    v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', agentId: 'claude', occurredAt: NOW,
    ...(kind === 'credit' ? { failureCause: { phase: 'turn', failureReason: 'usage_limit', httpStatus: 400, providerErrorCode: 'billing_error' } } : {}),
    usageLimit: { v: 1, quotaScope: 'account', retryAfterMs: null, ...(kind === 'reset' ? { recoverability: 'wait', resetAtMs: RESET_AT }
        : kind === 'no reset' ? { recoverability: 'wait', resetAtMs: null }
        : { recoverability: 'manual', resetAtMs: null, recoveryDecision: 'manual_intervention' }) },
});

/** The card as the Session shows it: the real presentation drawn by the real banner. */
async function card(input: Readonly<{
    kind: 'reset' | 'no reset' | 'credit' | 'key cap'; status: 'waiting' | 'cancelled' | null; checkNow?: boolean; pool?: boolean;
    guest?: UsageLimitRecoveryGuest; otherAccount?: () => void; manageKey?: boolean;
}>) {
    const issue = limitIssue(input.kind);
    const resetAtMs = input.kind === 'reset' ? RESET_AT : null;
    const recoveryState: SessionUsageLimitRecoveryState | null = input.status && {
        status: input.status, issueFingerprint: buildUsageLimitIssueFingerprint(issue), armedAtMs: NOW, runtimeAuthRecoveryAttemptId: 'attempt',
        resetAtMs, nextCheckAtMs: input.status === 'waiting' ? resetAtMs : null, attemptCount: 0,
        ...(input.pool ? { selectedAuth: { kind: 'group', serviceId: 'happier.voice.openai/openai', groupId: 'two-keys', profileId: 'a' } } : {}),
    };
    const presentation = buildSessionUsageLimitRecoveryPresentation({
        featureEnabled: true, lastRuntimeIssue: issue, latestTurnStatus: 'failed', nowMs: NOW, recoveryState, guest: input.guest,
        checkNowSupported: input.checkNow, settings: { v: 1, mode: 'auto_wait' }, translate: translateUsageLimitRecoveryPresentationKey,
    });
    if (!presentation) throw new Error('Expected the usage limit card');
    const pressed: (string | null)[] = [];
    const { secondaryActions, mode, ...banner } = presentation.banner;
    const screen = await renderScreen(<SessionUsageLimitRecoveryBanner {...banner} runtimeIssue={issue} waiting={presentation.waiting}
        deliveryRecovery={input.otherAccount ? 'choose_account' : null} onUseAnotherAccount={input.otherAccount}
        onActionPress={() => { pressed.push(mode); }}
        secondaryActions={[
            ...(input.manageKey ? [{ key: 'manage_key', label: 'Manage key', accessibilityLabel: 'Manage key',
                testID: 'session-usageLimit-recovery-manageKey', onPress: () => { pressed.push('manage_key'); } }] : []),
            ...secondaryActions.map(action => ({ ...action, key: action.kind, onPress: () => { pressed.push(action.kind); } })),
        ]} />);
    const buttons = () => (screen.findByTestId('session-usageLimit-recovery-actions-row')?.findAll(node => typeof node.type === 'string'
        && /^session-usageLimit-recovery-(?!actions)/.test(String(node.props.testID ?? ''))) ?? [])
        .map(node => String(node.props.testID).replace('session-usageLimit-recovery-', ''));
    return { screen, buttons, pressed, text: () => screen.getTextContent() };
}

describe('what the usage limit card offers', () => {
    afterEach(standardCleanup);

    it('ends with Check now, not with Cancel wait, while one account waits for its reset', async () => {
        const { screen, buttons, pressed } = await card({ kind: 'reset', status: 'waiting', checkNow: true });
        expect(buttons()).toEqual(['cancel', 'checkNow']);
        await screen.pressByTestIdAsync('session-usageLimit-recovery-checkNow');
        await screen.pressByTestIdAsync('session-usageLimit-recovery-cancel');
        expect(pressed).toEqual(['check_now', 'cancel']);
    });

    it('keeps ending the wait before the choice about later waits where a pool offers no check', async () => {
        expect((await card({ kind: 'reset', status: 'waiting', pool: true })).buttons()).toEqual(['cancel', 'forget']);
    });

    it.each(['no_eligible_member', 'pool_used_up'])('checks the limit first where no account of the pool is free (%s)', async lastProbeError => {
        const retryAt = NOW + 30 * 60_000;
        const connectedService = { serviceId: 'happier.agent.claude/claude-subscription', profileId: 'second', groupId: 'team' };
        const base = limitIssue('reset');
        const issue = SessionRuntimeIssueV1Schema.parse({ ...base, usageLimit: { ...base.usageLimit, recoverability: 'switch_account', connectedService } });
        const presentation = buildSessionUsageLimitRecoveryPresentation({
            featureEnabled: true, lastRuntimeIssue: issue, latestTurnStatus: 'failed', nowMs: NOW, checkNowSupported: true,
            recoveryState: { status: 'waiting', issueFingerprint: buildUsageLimitIssueFingerprint(issue), armedAtMs: NOW, runtimeAuthRecoveryAttemptId: 'attempt',
                resetAtMs: RESET_AT, nextCheckAtMs: retryAt, attemptCount: 0, lastProbeError, selectedAuth: { kind: 'group', ...connectedService } },
            settings: { v: 1, mode: 'auto_wait' }, translate: translateUsageLimitRecoveryPresentationKey,
        });
        if (!presentation) throw new Error('Expected the pool wait');
        const pressed: string[] = [];
        const draw = async (otherAccount?: () => void) => {
            const { secondaryActions, mode, ...banner } = presentation.banner;
            return renderScreen(<SessionUsageLimitRecoveryBanner {...banner} runtimeIssue={issue} waiting={presentation.waiting} accountLabel="Second"
                onSwitchAccountNow={() => { pressed.push('switch'); }} onUseAnotherAccount={otherAccount} onActionPress={() => { pressed.push(mode ?? ''); }}
                secondaryActions={secondaryActions.map(action => ({ ...action, key: action.kind, onPress: () => { pressed.push(action.kind); } }))} />);
        };
        const buttons = (screen: Awaited<ReturnType<typeof draw>>) => (screen.findByTestId('session-usageLimit-recovery-actions-row')
            ?.findAll(node => typeof node.type === 'string' && /^session-usageLimit-recovery-(?!actions)/.test(String(node.props.testID ?? ''))) ?? [])
            .map(node => String(node.props.testID).replace('session-usageLimit-recovery-', ''));

        const alone = await draw();
        expect(buttons(alone)).toEqual(['cancel', 'checkNow']);
        await alone.pressByTestIdAsync('session-usageLimit-recovery-checkNow');
        await alone.pressByTestIdAsync('session-usageLimit-recovery-cancel');
        expect(pressed).toEqual(['check_now', 'cancel']);
        expect(alone.getTextContent()).not.toContain(t('session.usageLimitRecovery.actions.switchAccountNow'));
        expect(alone.getTextContent()).toContain(t('session.usageLimitRecovery.banner.accountReached', { account: 'Second' }));
        if (lastProbeError === 'no_eligible_member') {
            // One time: when Happier goes on by itself, not when one account of the pool resets.
            expect(alone.getTextContent().split(formatMoment(retryAt, NOW))).toHaveLength(2);
            expect(alone.getTextContent()).not.toContain(formatMoment(RESET_AT, NOW));
            expect(alone.getTextContent().split(t('multiProviderPools.exhausted'))).toHaveLength(2);
        }

        const elsewhere = vi.fn();
        const screen = await draw(elsewhere);
        expect(buttons(screen)).toEqual(['switch-account', 'cancel', 'checkNow']);
        await screen.pressByTestIdAsync('session-usageLimit-recovery-switch-account');
        expect(elsewhere).toHaveBeenCalledOnce();
        expect(pressed).not.toContain('switch');
    });

    it.each(['credit', 'key cap'] as const)('leads with Resume when the %s can be raised by the person', async kind => {
        const { screen, buttons, pressed, text } = await card({ kind, status: 'waiting', checkNow: true });
        expect(buttons()).toEqual(['cancel', 'resumeNow']);
        await screen.pressByTestIdAsync('session-usageLimit-recovery-resumeNow');
        expect(pressed).toEqual(['resume_now']);
        for (const promise of ['connectedServices.diagnostics.status.recovery_retry_scheduled', 'session.usageLimitRecovery.banner.waitingTitle',
            'session.usageLimitRecovery.banner.waitingBody'] as const) expect(text()).not.toContain(t(promise));
    });

    it.each(['cancelled', null] as const)('asks at once, and says so, when the limit names no reset (%s)', async status => {
        const undated = await card({ kind: 'no reset', status });
        expect(undated.text()).toContain(t('session.usageLimitRecovery.actions.resumeNow'));
        expect(undated.text()).toContain(t('session.usageLimitRecovery.banner.retryManually'));
        for (const promise of ['session.usageLimitRecovery.actions.enable', 'session.usageLimitRecovery.banner.body'] as const)
            expect(undated.text()).not.toContain(t(promise));
        await undated.screen.pressByTestIdAsync('session-usageLimit-recovery-enable');
        expect(undated.pressed).toEqual(['enable']);
        expect((await card({ kind: 'reset', status })).text()).toContain(t('session.usageLimitRecovery.actions.enable'));
    });

    it('keeps the way to the key beside Resume when its cap is spent', async () => {
        const { screen, buttons, pressed } = await card({ kind: 'key cap', status: 'waiting', checkNow: true, manageKey: true });
        expect(buttons()).toEqual(['cancel', 'manageKey', 'resumeNow']);
        await screen.pressByTestIdAsync('session-usageLimit-recovery-manageKey');
        expect(pressed).toEqual(['manage_key']);
    });

    it('offers another account beside Resume', async () => {
        const otherAccount = vi.fn();
        const { screen, buttons } = await card({ kind: 'credit', status: 'waiting', otherAccount });
        expect(buttons()).toEqual(['cancel', 'switch-account', 'resumeNow']);
        await screen.pressByTestIdAsync('session-usageLimit-recovery-switch-account');
        expect(otherAccount).toHaveBeenCalledOnce();
    });

    it.each((['credit', 'key cap'] as const).flatMap(kind => (['cancelled', null] as const).map(status => ({ kind, status }))))(
        'still offers Resume when no wait runs, by starting one ($kind, $status)', async ({ kind, status }) => {
            const { screen, buttons, pressed, text } = await card({ kind, status });
            expect(buttons()).toEqual(['enable']);
            expect(text()).toContain(t('session.usageLimitRecovery.actions.resumeNow'));
            await screen.pressByTestIdAsync('session-usageLimit-recovery-enable');
            expect(pressed).toEqual(['enable']);
        });

    it.each([
        ['may use the computer', { maySteer: true, mayUseComputer: true, sessionActive: true }, ['cancel', 'resumeNow']],
        ['may only steer', { maySteer: true, mayUseComputer: false, sessionActive: true }, ['cancel']],
        ['may only read', { maySteer: false, mayUseComputer: false, sessionActive: true }, []],
    ] as const)('offers a guest who %s what they may do', async (_case, guest, expected) => {
        expect((await card({ kind: 'credit', status: 'waiting', guest })).buttons()).toEqual(expected);
        // Starting a wait is the owner's choice.
        expect((await card({ kind: 'credit', status: 'cancelled', guest })).buttons()).toEqual([]);
    });
});
