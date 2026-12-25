import { beforeAll, describe, expect, it, vi } from 'vitest';

// Only native styling, icon rendering and navigation are platform boundaries.
// Keep the disclosure, text, storage and all internal presentation/domain owners real.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

describe('buildNewSessionLaunchStatus', () => {
    let buildNewSessionLaunchStatus: typeof import('./newSessionLaunchStatusBadges').buildNewSessionLaunchStatus;
    let describeNewSessionStart: typeof import('./newSessionLaunchStatusBadges').describeNewSessionStart;
    let pendingActivationLineCopy: typeof import('@/components/sessions/pending/pendingActivationLineCopy').pendingActivationLineCopy;
    let t: typeof import('@/text').t;
    beforeAll(async () => {
        ({ buildNewSessionLaunchStatus, describeNewSessionStart } = await import('./newSessionLaunchStatusBadges'));
        ({ pendingActivationLineCopy } = await import('@/components/sessions/pending/pendingActivationLineCopy'));
        ({ t } = await import('@/text'));
    }, 120_000);

    it('states why creation is blocked on the status line, not as a badge, and withdraws it once ready', () => {
        const blocked = buildNewSessionLaunchStatus({
            isCreating: false,
            disabledReason: 'Selected credentials are unavailable',
            requesterDisclosure: { owner: 'Alice', machine: 'devbox', signIn: 'full' },
            startingText: 'Starting',
        });
        // The status line above the card carries the cause (left, like a session's status);
        // badges on the right keep only facts with their own detail.
        expect(blocked.line).toEqual({ kind: 'blocked', text: 'Selected credentials are unavailable' });
        expect(blocked.badges.map((badge) => badge.key)).toEqual(['machine-requester-disclosure']);

        expect(buildNewSessionLaunchStatus({ isCreating: false, disabledReason: null, startingText: 'Starting' }))
            .toEqual({ line: null, badges: [] });
    });

    it('says an agent that cannot start once, with its actions, instead of the generic disabled reason', () => {
        const action = { label: 'Use Claude (work)', onPress: vi.fn() };
        const secondaryAction = { label: 'Sign in', onPress: vi.fn() };
        const line = buildNewSessionLaunchStatus({
            isCreating: false, disabledReason: 'Claude · Needs sign-in',
            agentStartBlock: { text: 'Claude needs to sign in on Devbox.', action, secondaryAction },
            startingText: 'Starting',
        }).line;
        expect(line).toEqual({ kind: 'blocked', text: 'Claude needs to sign in on Devbox.', action, secondaryAction });
        // Once creation is underway, progress replaces the blocker.
        expect(buildNewSessionLaunchStatus({ isCreating: true, agentStartBlock: { text: 'x', action }, startingText: 'Starting' }).line)
            .toEqual({ kind: 'starting', text: 'Starting' });
    });

    it('keeps the requester disclosure as a badge with its detail popover', () => {
        const status = buildNewSessionLaunchStatus({
            isCreating: false,
            requesterDisclosure: { owner: 'Alice', machine: 'devbox', signIn: 'full' },
            startingText: 'Starting',
        });
        expect(status.line).toBeNull();
        expect(status.badges).toEqual([expect.objectContaining({
            key: 'machine-requester-disclosure',
            label: 'Runs on Alice’s devbox',
            renderPopover: expect.any(Function),
        })]);
    });

    it('says the launch is in progress on the status line while a spawn request is unresolved', () => {
        const status = buildNewSessionLaunchStatus({
            isCreating: true,
            disabledReason: 'Selected credentials are unavailable',
            startingText: 'Starting',
        });
        expect(status).toEqual({ line: { kind: 'starting', text: 'Starting' }, badges: [] });
    });
    it('names the sleeping computer while the start wakes it, and only then', () => {
        const starting = (wakingMachine: string | null) => buildNewSessionLaunchStatus({
            isCreating: true, startingText: describeNewSessionStart(wakingMachine),
        }).line?.text;
        expect(starting('studio')).toBe(pendingActivationLineCopy('waking', 'studio').text);
        expect(starting(null)).toBe(t('newSession.startingSession'));
        expect(starting('studio')).not.toBe(starting(null));
    });
    it('says no start beside the card of a creation that is being stopped', () => {
        expect(buildNewSessionLaunchStatus({ isCreating: true, stopping: true, startingText: 'Starting' }).line).toBeNull();
    });
    it.each(['machine', 'temporary_computer'] as const)('leaves progress to the active %s launch presentation', (launchPresentation) => {
        const status = buildNewSessionLaunchStatus({
            isCreating: true, launchPresentation,
            requesterDisclosure: { owner: 'Alice', machine: 'devbox', signIn: 'full' },
            startingText: 'Starting',
        });
        expect(status.line).toBeNull();
        expect(status.badges.map(badge => badge.key)).toEqual(['machine-requester-disclosure']);
    });
});
