import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { sessionListRuntimeClock } from '@/hooks/session/sessionListRuntimeClock';
import { createReactNativeAppStateEmitter } from '@/dev/testkit/mocks/reactNative';
import { AppState } from 'react-native';
import { t } from '@/text';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { buildUsageLimitIssueFingerprint, SessionUsageLimitRecoveryV1Schema } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { readAgentSessionUsageLimitRecoveryOperations } from '@/agents/backendCatalog/currentAgentCapabilities';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@hugeicons/react-native', () => ({
    HugeiconsIcon: (props: Record<string, unknown>) => React.createElement('HugeiconsIcon', props),
}));

import { SessionUsageLimitRecoveryBanner } from './SessionUsageLimitRecoveryBanner';
import { buildSessionUsageLimitRecoveryPresentation } from './sessionUsageLimitRecoveryPresentation';
import { translateUsageLimitRecoveryPresentationKey } from './translateUsageLimitRecoveryPresentationKey';

describe('overload recovery countdown', () => {
    const appState = createReactNativeAppStateEmitter();
    let restoreAppState: (() => void) | null = null;
    beforeAll(() => { restoreAppState = appState.install(AppState); });
    afterAll(() => { restoreAppState?.(); });
    afterEach(async () => { await act(async () => { appState.emit('active'); }); vi.useRealTimers(); });
    const futureReset = () => Date.now() + 60 * 60 * 1000;
    it.each(['manual', 'reset', 'cancelled'] as const)('shows a real action for the Pi pool wait (%s)', async (mode) => {
        const now = Date.now();
        const resetAtMs = mode === 'reset' ? now + 60 * 60_000 : null;
        const connectedService = { serviceId: 'happier.voice.openai/openai', profileId: 'second', groupId: 'two-keys' };
        const issue = SessionRuntimeIssueV1Schema.parse({
            v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit',
            agentId: 'pi', occurredAt: now,
            usageLimit: {
                v: 1, recoverability: 'switch_account', quotaScope: 'account', resetAtMs, retryAfterMs: null, connectedService,
            },
        });
        const recoveryState = SessionUsageLimitRecoveryV1Schema.parse({
            v: 1, status: mode === 'cancelled' ? 'cancelled' : 'waiting', issueFingerprint: buildUsageLimitIssueFingerprint(issue),
            runtimeAuthRecoveryAttemptId: 'pool-wait', armedAtMs: now, resetAtMs, nextCheckAtMs: resetAtMs,
            attemptCount: 0, maxAttempts: 0, lastProbeError: 'pool_used_up',
            selectedAuth: { kind: 'group', ...connectedService },
        });
        const operations = readAgentSessionUsageLimitRecoveryOperations({
            agentId: 'pi', sessionActive: true, currentAgentCapabilities: null,
            metadata: { sessionUsageLimitRecoveryV1: recoveryState },
        });
        const presentation = buildSessionUsageLimitRecoveryPresentation({
            featureEnabled: true, lastRuntimeIssue: issue, latestTurnStatus: 'failed', nowMs: now, recoveryState,
            checkNowSupported: operations.includes('checkNow'), settings: { v: 1, mode: 'auto_wait' },
            translate: translateUsageLimitRecoveryPresentationKey,
        });
        if (!presentation) throw new Error('Expected the pool wait');
        const { secondaryActions, ...banner } = presentation.banner;
        const checkNow = vi.fn();
        const screen = await renderScreen(<SessionUsageLimitRecoveryBanner {...banner} runtimeIssue={issue}
            waiting={presentation.waiting} onActionPress={() => checkNow(banner.mode)}
            secondaryActions={secondaryActions.map(action => ({ ...action, key: action.kind, onPress: () => checkNow(action.kind) }))} />);
        if (mode === 'cancelled') {
            expect(screen.getTextContent()).toContain(t('session.usageLimitRecovery.banner.retryManually'));
            expect(screen.getTextContent()).toContain(t('session.usageLimitRecovery.actions.resumeNow'));
            await screen.pressByTestIdAsync('session-usageLimit-recovery-enable');
            expect(checkNow).toHaveBeenCalledExactlyOnceWith('enable');
            return;
        }
        expect(screen.getTextContent()).toContain(t(mode === 'manual'
            ? 'multiProviderPools.exhausted' : 'session.usageLimitRecovery.banner.waitingBody'));
        if (mode === 'manual') {
            expect(screen.getTextContent()).not.toContain(t('session.usageLimitRecovery.banner.waitingBody'));
            expect(screen.getTextContent()).not.toContain(t('session.usageLimitRecovery.banner.retryManually'));
        }
        expect(screen.getTextContent()).toContain(t('session.usageLimitRecovery.actions.checkNow'));
        await screen.pressByTestIdAsync('session-usageLimit-recovery-checkNow');
        expect(checkNow).toHaveBeenCalledExactlyOnceWith('check_now');
    });

    it.each(['waiting', 'cancelled'] as const)('offers a check only while a wait runs, also when the Agent can always be asked (%s)', async status => {
        const now = Date.now();
        const resetAtMs = now + 60 * 60_000;
        const issue = SessionRuntimeIssueV1Schema.parse({
            v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', agentId: 'claude', occurredAt: now,
            usageLimit: { v: 1, recoverability: 'wait', quotaScope: 'account', resetAtMs, retryAfterMs: null },
        });
        const presentation = buildSessionUsageLimitRecoveryPresentation({
            featureEnabled: true, lastRuntimeIssue: issue, latestTurnStatus: 'failed', nowMs: now,
            recoveryState: SessionUsageLimitRecoveryV1Schema.parse({
                v: 1, status, issueFingerprint: buildUsageLimitIssueFingerprint(issue), runtimeAuthRecoveryAttemptId: 'wait',
                armedAtMs: now, resetAtMs, nextCheckAtMs: status === 'waiting' ? resetAtMs : null, attemptCount: 0, maxAttempts: 0,
                lastProbeError: null, selectedAuth: { kind: 'native' },
            }),
            checkNowSupported: true, settings: { v: 1, mode: 'ask' }, translate: translateUsageLimitRecoveryPresentationKey,
        });
        if (!presentation) throw new Error('Expected the usage limit card');
        const { secondaryActions, ...banner } = presentation.banner;
        const screen = await renderScreen(<SessionUsageLimitRecoveryBanner {...banner} runtimeIssue={issue}
            waiting={presentation.waiting} onActionPress={vi.fn()}
            secondaryActions={secondaryActions.map(action => ({ ...action, key: action.kind, onPress: vi.fn() }))} />);
        expect(screen.findByTestId('session-usageLimit-recovery-checkNow') !== null).toBe(status === 'waiting');
        expect(screen.findByTestId(`session-usageLimit-recovery-${status === 'waiting' ? 'cancel' : 'enable'}`)).not.toBeNull();
    });

    it('says the OpenAI API key has spent its credit when Codex reports a billing refusal', async () => {
        const { createCodexAppServerTurnFailure, readCodexAppServerFailureCause } = await import('../../../../../../packages/plugins/codex/src/agent/runtime/appServer/turns/failure');
        const { CODEX_OPENAI_API_KEY_SERVICE_ID } = await import('../../../../../../packages/plugins/codex/src/agent/runtime/connectedAccountKeys');
        const error = createCodexAppServerTurnFailure({
            value: { message: 'Quota exceeded. Check your plan and billing details.', codexErrorInfo: 'usageLimitExceeded' },
            sourceAccountIdentity: { serviceId: CODEX_OPENAI_API_KEY_SERVICE_ID, profileId: 'spent' },
        });
        const issue = SessionRuntimeIssueV1Schema.parse({
            v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit',
            agentId: 'codex', occurredAt: Date.now(), sanitizedPreview: 'Usage limit reached',
            failureCause: readCodexAppServerFailureCause(error),
            usageLimit: { v: 1, recoverability: 'manual', quotaScope: 'account', resetAtMs: null, retryAfterMs: null,
                recoveryDecision: 'manual_intervention' },
        });
        const presentation = buildSessionUsageLimitRecoveryPresentation({
            featureEnabled: true, lastRuntimeIssue: issue, latestTurnStatus: 'failed', recoveryState: null,
            settings: { v: 1, mode: 'auto_wait' }, translate: translateUsageLimitRecoveryPresentationKey,
        });
        if (!presentation) throw new Error('Expected the usage limit card');
        const { secondaryActions: _actions, ...banner } = presentation.banner;
        const screen = await renderScreen(<SessionUsageLimitRecoveryBanner {...banner} runtimeIssue={issue}
            waiting={presentation.waiting} onActionPress={vi.fn()} />);
        expect(screen.getTextContent()).toContain(t('session.runtimeFailure.providerCreditExhausted'));
        expect(screen.getTextContent()).not.toContain(t('usage.board.plans.resetNotGiven').slice(1));
        expect(screen.getTextContent()).not.toContain(t('session.usageLimitRecovery.banner.waitingTitle'));
        // No reset will come for spent credit: the way on is "Resume now", once the person has added some.
        expect(screen.findByTestId('session-usageLimit-recovery-enable')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('session.usageLimitRecovery.actions.resumeNow'));
    });
    it('shows the typed quota cause and reset, opens account recovery, and discloses the request ID only under Details', async () => {
        const resetAtMs = futureReset();
        const runtimeIssue = SessionRuntimeIssueV1Schema.parse({
            v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit',
            agentId: 'codex', occurredAt: 1_700_000_000_000, sanitizedPreview: 'Usage limit reached',
            failureCause: { phase: 'turn', failureReason: 'usage_limit', providerErrorCode: 'UsageLimitExceeded',
                requestId: 'req-session-quota-fixture', retryable: false },
            usageLimit: { v: 1, recoverability: 'wait', quotaScope: 'account', resetAtMs,
                retryAfterMs: null, connectedService: { serviceId: 'openai-codex', profileId: 'exhausted-profile', groupId: null } },
        });
        const openAccountSwitcher = vi.fn();
        const screen = await renderScreen(<SessionUsageLimitRecoveryBanner testID="recovery"
            title="Usage limit" body="Wait and resume" runtimeIssue={runtimeIssue} resetAtMs={resetAtMs} onUseAnotherAccount={openAccountSwitcher} />);
        expect(screen.getTextContent()).toContain('Resets');
        expect(screen.getTextContent()).not.toContain('req-session-quota-fixture');
        await act(async () => { screen.pressByTestId('recovery-switch-account'); });
        expect(openAccountSwitcher).toHaveBeenCalledOnce();
        expect(screen.findByTestId('recovery-details-toggle')?.props.accessibilityState).toMatchObject({ expanded: false });
        await act(async () => { screen.pressByTestId('recovery-details-toggle'); });
        expect(screen.getTextContent()).toContain('req-session-quota-fixture');
        expect(screen.getTextContent()).toContain('UsageLimitExceeded');
        expect(screen.findByTestId('recovery-details-code')?.props.selectable).toBe(true);
        await act(async () => { screen.tree.update(<SessionUsageLimitRecoveryBanner testID="recovery"
            title="Usage limit" body="Switch accounts" runtimeIssue={runtimeIssue}
            actionTestID="recovery-primary" actionLabel="Switch account now" onActionPress={vi.fn()}
            accountRecoveryIsPrimary onUseAnotherAccount={openAccountSwitcher} />); });
        expect(screen.findByTestId('recovery-switch-account')).toBeNull();
        await act(async () => { screen.pressByTestId('recovery-primary'); });
        expect(openAccountSwitcher).toHaveBeenCalledTimes(2);
    });
    it.each([
        ['while the Session waits', 'group', false, 'recovery-switch-account', 'switch'],
        ['as the primary action', 'group', true, 'recovery-primary', 'switch'],
        ['but opens the picker for a single account', null, false, 'recovery-switch-account', 'picker'],
    ] as const)('switches a pool at once %s', async (_name, groupId, accountRecoveryIsPrimary, pressed, expected) => {
        const runtimeIssue = SessionRuntimeIssueV1Schema.parse({
            v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit',
            agentId: 'claude', occurredAt: 1_700_000_000_000, sanitizedPreview: 'Usage limit reached',
            usageLimit: { v: 1, recoverability: 'switch_account', quotaScope: 'account', resetAtMs: null, retryAfterMs: null,
                connectedService: { serviceId: 'claude-subscription', profileId: 'first', groupId } },
        });
        const calls: string[] = [];
        const screen = await renderScreen(<SessionUsageLimitRecoveryBanner testID="recovery" title="Usage limit" body="Waiting" runtimeIssue={runtimeIssue}
            actionTestID="recovery-primary" actionLabel="Primary" onActionPress={() => { calls.push(accountRecoveryIsPrimary ? 'switch' : 'cancel'); }}
            accountRecoveryIsPrimary={accountRecoveryIsPrimary} onUseAnotherAccount={() => { calls.push('picker'); }}
            onSwitchAccountNow={() => { calls.push('switch'); }} />);
        await act(async () => { screen.pressByTestId(pressed); });
        expect(calls).toEqual([expected]);
    });
    it('keeps one primary and one secondary action while no wait runs, and names the account and its reset in the description', async () => {
        const resetAtMs = futureReset();
        const runtimeIssue = SessionRuntimeIssueV1Schema.parse({
            v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit',
            agentId: 'codex', occurredAt: 1_700_000_000_000, sanitizedPreview: 'Usage limit reached',
            usageLimit: { v: 1, recoverability: 'wait', quotaScope: 'account', resetAtMs,
                retryAfterMs: null, connectedService: { serviceId: 'openai-codex', profileId: 'exhausted-profile', groupId: null } },
        });
        const hide = { key: 'hide', testID: 'recovery-hide', label: 'Hide', accessibilityLabel: 'Hide', variant: 'quiet' as const, onPress: vi.fn() };
        const candidates = [
            { key: 'check_now', testID: 'recovery-checkNow', label: 'Check limit now', accessibilityLabel: 'Check limit now', onPress: vi.fn() },
            { key: 'remember', testID: 'recovery-remember', label: 'Always wait and resume', accessibilityLabel: 'Always wait and resume', onPress: vi.fn() },
        ];
        const screen = await renderScreen(<SessionUsageLimitRecoveryBanner testID="recovery"
            title="Usage limit reached" body="Wait and resume" runtimeIssue={runtimeIssue} resetAtMs={resetAtMs} accountLabel="Leeroy Brun"
            actionTestID="recovery-primary" actionLabel="Resume when limit resets" onActionPress={vi.fn()}
            secondaryActions={[hide, ...candidates]} onUseAnotherAccount={vi.fn()} />);
        expect(screen.getTextContent()).toContain('Leeroy Brun reached its usage limit');
        expect(screen.getTextContent()).toContain('resets');
        expect(screen.findByTestId('recovery-hide')).not.toBeNull();
        expect(screen.findByTestId('recovery-switch-account')).not.toBeNull();
        expect(screen.findByTestId('recovery-checkNow')).toBeNull();
        expect(screen.findByTestId('recovery-remember')).toBeNull();
        expect(screen.getTextContent()).not.toContain('usage_limit');
        await act(async () => { screen.tree.update(<SessionUsageLimitRecoveryBanner testID="recovery"
            title="Usage limit reached" body="Wait and resume" runtimeIssue={runtimeIssue}
            actionTestID="recovery-primary" actionLabel="Resume when limit resets" onActionPress={vi.fn()}
            secondaryActions={[hide, ...candidates]} />); });
        expect(screen.findByTestId('recovery-checkNow')).not.toBeNull();
        expect(screen.findByTestId('recovery-remember')).toBeNull();
    });
    it('renders the reset and lets the owner cancel a running Pi account pool wait', async () => {
        vi.useFakeTimers();
        const now = Math.max(Date.now(), sessionListRuntimeClock.getNowMs());
        vi.setSystemTime(now);
        const resetAtMs = now + 60 * 60_000;
        // The daemon's Pi request-auth refusal and wait projection, with times relative to the test clock.
        const connectedService = { serviceId: 'happier.agent.codex/openai-codex', profileId: 'second', groupId: 'two-keys' };
        const issue = SessionRuntimeIssueV1Schema.parse({
            v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit',
            agentId: 'pi', occurredAt: now, sanitizedPreview: 'Usage limit reached',
            failureCause: { phase: 'turn', failureReason: 'usage_limit', retryable: false },
            usageLimit: {
                v: 1, resetAtMs, retryAfterMs: null, quotaScope: 'account', recoverability: 'switch_account',
                limitCategory: 'usage_limit', planType: null, connectedService,
            },
        });
        const issueFingerprint = `usage-limit:pi:unknown-turn:${now}:${resetAtMs}`;
        const recoveryState = SessionUsageLimitRecoveryV1Schema.parse({
            v: 1, status: 'waiting', issueFingerprint, armedAtMs: now, resetAtMs, nextCheckAtMs: resetAtMs,
            runtimeAuthRecoveryAttemptId: `runtime-auth-attempt:${issueFingerprint}`,
            attemptCount: 1, maxAttempts: 0, lastProbeError: 'pool_used_up', resumePromptMode: 'standard',
            selectedAuth: { kind: 'group', ...connectedService },
        });
        const presentation = buildSessionUsageLimitRecoveryPresentation({
            featureEnabled: true, lastRuntimeIssue: issue, latestTurnStatus: 'failed', nowMs: now, recoveryState,
            checkNowSupported: true, settings: { v: 1, mode: 'auto_wait' }, translate: translateUsageLimitRecoveryPresentationKey,
        });
        if (!presentation) throw new Error('Expected the pool wait');
        const { secondaryActions, ...banner } = presentation.banner;
        const cancel = vi.fn();
        const switchAccount = vi.fn();
        const checkNow = vi.fn();
        const screen = await renderScreen(<SessionUsageLimitRecoveryBanner
            {...banner} runtimeIssue={issue} waiting={presentation.waiting} onActionPress={cancel}
            onSwitchAccountNow={switchAccount}
            secondaryActions={secondaryActions.map(action => ({ ...action, key: action.kind, onPress: checkNow }))} />);
        expect(screen.getTextContent()).toContain(formatMoment(resetAtMs, now));
        await screen.pressByTestIdAsync('session-usageLimit-recovery-cancel');
        await screen.pressByTestIdAsync('session-usageLimit-recovery-checkNow');
        expect(cancel).toHaveBeenCalledOnce();
        // The whole pool is used up, so there is no account to switch to.
        expect(screen.findByTestId('session-usageLimit-recovery-switch-account')).toBeNull();
        expect(checkNow).toHaveBeenCalledOnce();
    });

    it('offers Stop, account selection and Retry now together during a short wait', async () => {
        const now = Date.now();
        const issue = SessionRuntimeIssueV1Schema.parse({
            v: 1, scope: 'primary_session', status: 'failed', source: 'agent_status_error', code: 'agent_status_error',
            agentId: 'claude', occurredAt: now, sanitizedPreview: 'Rate limited',
            temporaryThrottle: { v: 1, retryAfterMs: 30_000, recoverability: 'retry' },
        });
        const presentation = buildSessionUsageLimitRecoveryPresentation({
            featureEnabled: true, lastRuntimeIssue: issue, latestTurnStatus: 'failed', nowMs: now,
            recoveryState: { status: 'waiting', issueFingerprint: 'temporary-throttle:test', armedAtMs: now,
                nextCheckAtMs: now + 30_000, attemptCount: 0, resetAtMs: null },
            checkNowSupported: true, settings: { v: 1, mode: 'ask' }, translate: translateUsageLimitRecoveryPresentationKey,
        });
        if (!presentation) throw new Error('Expected recovery');
        const { secondaryActions, ...banner } = presentation.banner;
        const stop = vi.fn();
        const pickAccount = vi.fn();
        const retry = vi.fn();
        const renderBanner = (onUseAnotherAccount?: () => void) => <SessionUsageLimitRecoveryBanner
            {...banner} runtimeIssue={issue} deliveryRecovery="choose_account" waiting={presentation.waiting}
            onActionPress={stop} onUseAnotherAccount={onUseAnotherAccount}
            secondaryActions={secondaryActions.map(action => ({ ...action, key: action.kind, onPress: retry }))} />;
        const screen = await renderScreen(renderBanner(pickAccount));
        await screen.pressByTestIdAsync('session-usageLimit-recovery-cancel');
        await screen.pressByTestIdAsync('session-usageLimit-recovery-switch-account');
        await screen.pressByTestIdAsync('session-usageLimit-recovery-retryTemporaryThrottle');
        expect(stop).toHaveBeenCalledOnce();
        expect(pickAccount).toHaveBeenCalledOnce();
        expect(retry).toHaveBeenCalledOnce();

        await act(async () => { screen.tree.update(renderBanner()); });
        expect(screen.findByTestId('session-usageLimit-recovery-switch-account')).toBeNull();
        expect(screen.findAllByTestId('session-usageLimit-recovery-retryTemporaryThrottle')
            .filter(node => typeof node.type === 'string')).toHaveLength(1);
        await screen.pressByTestIdAsync('session-usageLimit-recovery-retryTemporaryThrottle');
        expect(retry).toHaveBeenCalledTimes(2);
    });

    it('shows the reset it is given, and says when the provider gave none', async () => {
        const banner = (resetAtMs?: number | null) => <SessionUsageLimitRecoveryBanner testID="recovery"
            title="Usage limit reached" body="Wait and resume" resetAtMs={resetAtMs} />;
        const screen = await renderScreen(banner(futureReset()));
        expect(screen.getTextContent()).toContain('Resets');
        await act(async () => { screen.tree.update(banner(null)); });
        expect(screen.getTextContent()).toContain(t('usage.board.plans.resetNotGiven').slice(1));
        // An overload is not a usage limit: it has no reset to speak of.
        await act(async () => { screen.tree.update(banner()); });
        expect(screen.getTextContent()).not.toContain(t('usage.board.plans.resetNotGiven'));
    });
    it('moves an elapsed reset out of the card body into Details', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(Math.max(Date.now(), sessionListRuntimeClock.getNowMs()));
        const screen = await renderScreen(<SessionUsageLimitRecoveryBanner testID="recovery"
            title="Usage limit" body="" accountLabel="Fixture Account" resetAtMs={Date.now() + 2_000} />);
        expect(screen.getTextContent()).toContain('resets');
        await act(async () => { vi.advanceTimersByTime(2_000); });
        expect(screen.getTextContent()).toContain('Fixture Account');
        expect(screen.getTextContent()).not.toContain('resets');
        expect(screen.getTextContent()).not.toContain('Reset at');
        await screen.pressByTestIdAsync('recovery-details-toggle');
        expect(screen.getTextContent()).toContain('Reset at');
    });
    it('offers the Session\'s account recovery itself and does not repeat a generic runtime preview', async () => {
        const runtimeIssue = SessionRuntimeIssueV1Schema.parse({
            v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit',
            agentId: 'claude', occurredAt: 1_700_000_000_000, sanitizedPreview: 'Session runtime failed',
            usageLimit: { v: 1, recoverability: 'wait', quotaScope: 'account', resetAtMs: 1_794_056_400_000, retryAfterMs: null },
        });
        const openAccountSwitcher = vi.fn();
        const screen = await renderScreen(<SessionUsageLimitRecoveryBanner testID="recovery"
            title="Usage limit reached" body="Wait and resume" runtimeIssue={runtimeIssue}
            deliveryRecovery="choose_account" onUseAnotherAccount={openAccountSwitcher} />);
        expect(screen.getTextContent()).not.toContain('Session runtime failed');
        await act(async () => { screen.pressByTestId('recovery-switch-account'); });
        expect(openAccountSwitcher).toHaveBeenCalledOnce();
    });
    it('opens the account picker on terminal pool exhaustion even when the Settings link is unavailable', async () => {
        const openAccountSwitcher = vi.fn();
        const screen = await renderScreen(<SessionUsageLimitRecoveryBanner testID="recovery"
            title="Provider pool exhausted" body="Choose another provider" hasPinnedPool
            onUseAnotherAccount={openAccountSwitcher} />);
        await act(async () => { screen.pressByTestId('recovery-switch-account'); });
        expect(openAccountSwitcher).toHaveBeenCalledOnce();
    });
    it('renders the quota retry time and a live duration together, then returns to wait copy', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(Math.max(Date.now(), sessionListRuntimeClock.getNowMs()));
        const screen = await renderScreen(<SessionUsageLimitRecoveryBanner testID="quota" title="Usage limit"
            body="Waiting for quota" resetAtMs={null} quotaRetryAtMs={Date.now() + 2_000} />);
        expect(screen.getTextContent()).toContain('(2 s)');
        expect(screen.getTextContent().toLocaleLowerCase()).not.toContain(t('usage.board.plans.resetNotGiven').toLocaleLowerCase());
        await act(async () => { vi.advanceTimersByTime(1_000); });
        expect(screen.getTextContent()).toContain('(1 s)');
        await act(async () => { vi.advanceTimersByTime(1_000); });
        expect(screen.getTextContent()).toContain('Waiting for quota');
        expect(vi.getTimerCount()).toBe(0);
    });

    it.each([
        ['rate_limit', 429, 'Rate limited', 'The provider is limiting requests for Fixture Account'],
        ['capacity', 529, 'Model overloaded', 'Fixture Account'],
    ] as const)('uses the typed %s cause for a short retry before and after the deadline', async (cause, httpStatus, title, accountLine) => {
        vi.useFakeTimers();
        vi.setSystemTime(Math.max(Date.now(), sessionListRuntimeClock.getNowMs()));
        const now = Date.now();
        const issue = SessionRuntimeIssueV1Schema.parse({
            v: 1, scope: 'primary_session', status: 'failed', source: 'agent_status_error', code: 'agent_status_error',
            agentId: 'claude', occurredAt: now - 1, sanitizedPreview: 'Usage limit reached',
            temporaryThrottle: { v: 1, retryAfterMs: 30_000, recoverability: 'retry' },
            usageLimit: {
                v: 1, limitCategory: cause, retryAfterMs: 30_000, resetAtMs: null, quotaScope: 'provider', recoverability: 'wait',
                connectedService: { serviceId: 'claude-subscription', profileId: 'primary', groupId: null },
            },
            failureCause: { phase: 'turn', failureReason: cause, httpStatus },
        });
        const presentation = buildSessionUsageLimitRecoveryPresentation({
            featureEnabled: true, lastRuntimeIssue: issue, latestTurnStatus: 'failed', nowMs: now,
            recoveryState: { status: 'waiting', issueFingerprint: 'temporary-throttle:test', armedAtMs: now,
                nextCheckAtMs: now + 30_000, attemptCount: 0, resetAtMs: null },
            settings: { v: 1, mode: 'ask' }, translate: translateUsageLimitRecoveryPresentationKey,
        });
        if (!presentation) throw new Error('Expected a recovery card');
        const { testID, title: cardTitle, body, temporaryThrottle, resetAtMs } = presentation.banner;
        const screen = await renderScreen(<SessionUsageLimitRecoveryBanner testID={testID} title={cardTitle} body={body}
            temporaryThrottle={temporaryThrottle} resetAtMs={resetAtMs}
            runtimeIssue={issue} accountLabel="Fixture Account" />);
        expect(screen.getTextContent()).toContain(`${title} — retrying in 30 seconds · attempt 1`);
        expect(screen.getTextContent()).toContain(accountLine);
        expect(screen.getTextContent()).not.toContain('reached its usage limit');
        await act(async () => { vi.advanceTimersByTime(30_000); });
        expect(screen.getTextContent()).toContain(title);
        expect(screen.getTextContent()).toContain(accountLine);
        expect(screen.getTextContent()).not.toContain('retrying in');
    });

    it('offers the wait and its end quietly beside the other account while a reset is awaited, and keeps the card', async () => {
        const cancel = vi.fn(), openAccounts = vi.fn();
        const action = (key: string) => ({ key, label: key, accessibilityLabel: key, testID: `limit-${key}`, onPress: vi.fn() });
        const issue = SessionRuntimeIssueV1Schema.parse({
            v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit',
            agentId: 'claude', occurredAt: 1_700_000_000_000, sanitizedPreview: 'Usage limit reached',
            usageLimit: { v: 1, recoverability: 'switch_account', quotaScope: 'account', resetAtMs: futureReset(), retryAfterMs: null,
                connectedService: { serviceId: 'claude-subscription', profileId: 'first', groupId: null } },
        });
        const card = (waiting: boolean) => <SessionUsageLimitRecoveryBanner testID="limit" title="Waiting" body="" runtimeIssue={issue} waiting={waiting}
            actionLabel="Cancel wait" actionTestID="limit-cancel" onActionPress={cancel} onUseAnotherAccount={openAccounts}
            secondaryActions={[action('hide'), action('check_now')]} />;
        const screen = await renderScreen(card(true));
        const order = () => screen.findByTestId('limit-actions-row')!.findAll(node => typeof node.type === 'string' && /^limit-(?!actions)/.test(String(node.props.testID ?? '')))
            .map(node => node.props.testID);
        expect(order()).toEqual(['limit-check_now', 'limit-cancel', 'limit-switch-account']);
        await screen.pressByTestIdAsync('limit-cancel');
        await screen.pressByTestIdAsync('limit-switch-account');
        expect(cancel).toHaveBeenCalledOnce();
        expect(openAccounts).toHaveBeenCalledOnce();
        await screen.update(card(false));
        expect(order()).toContain('limit-hide');
    });

    it('keeps its sentence and offers nothing while the window above it asks', async () => {
        const card = (deciding: boolean) => <SessionUsageLimitRecoveryBanner testID="recovery" title="Usage limit reached" body="Waiting" deciding={deciding}
            actionLabel="Check now" actionTestID="recovery-check" onActionPress={() => undefined} onUseAnotherAccount={() => undefined}
            secondaryActions={[{ key: 'cancel', label: 'Cancel wait', accessibilityLabel: 'Cancel wait', testID: 'recovery-cancel', onPress: () => undefined }]} />;
        const screen = await renderScreen(card(false));
        expect(screen.findByTestId('recovery-check')).toBeTruthy();
        await screen.update(card(true));
        expect(screen.getTextContent()).toContain('Usage limit reached');
        expect(screen.findByTestId('recovery-check')).toBeNull();
        expect(screen.findByTestId('recovery-cancel')).toBeNull();
    });

    it('updates only the banner leaf and removes its timer when no scheduled retry remains', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(Math.max(Date.now(), sessionListRuntimeClock.getNowMs()));
        let parentRenders = 0;
        const unfocused = { get: () => false, subscribe: () => () => {} };
        function Parent({ deadline, focused = true }: { deadline: number | null; focused?: boolean }) {
            parentRenders += 1;
            return <SessionUsageLimitRecoveryBanner testID="recovery" title="Model overloaded" body="Waiting"
                {...(focused ? {} : { surfaceFocus: unfocused })} temporaryThrottle={{ kind: 'overload', nextCheckAtMs: deadline, attemptCount: 2 }} />;
        }
        const screen = await renderScreen(<Parent deadline={Date.now() + 12_000} />);
        expect(screen.getTextContent()).toContain('12 seconds');
        expect(screen.getTextContent()).toContain('attempt 3');
        const parentBeforeTick = parentRenders;
        await act(async () => { vi.advanceTimersByTime(1_000); });
        expect(screen.getTextContent()).toContain('11 seconds');
        expect(parentRenders).toBe(parentBeforeTick);
        await act(async () => { appState.emit('background'); });
        expect(vi.getTimerCount()).toBe(0);
        await act(async () => { appState.emit('active'); });
        await act(async () => { screen.tree.update(<Parent deadline={null} />); });
        expect(screen.getTextContent()).not.toContain('seconds');
        expect(vi.getTimerCount()).toBe(0);
        await act(async () => { screen.tree.update(<Parent deadline={Date.now() + 12_000} focused={false} />); });
        expect(vi.getTimerCount()).toBe(0);
    });
});
