import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { Session } from '@/sync/domains/state/storageTypes';

(
    globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT?: boolean;
    }
).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
    standardCleanup();
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string) => key,
        translateLoose: (key: string) => key,
    });
});

function buildSession(): Session {
    return {
        id: 'session-empty',
        seq: 0,
        encryptionMode: 'e2ee',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        active: true,
        activeAt: Date.now(),
        metadata: null,
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
    };
}

describe('EmptyMessages', () => {
    it('exposes a stable empty transcript selector for native e2e', async () => {
        const { EmptyMessages } = await import('./EmptyMessages');

        const screen = await renderScreen(<EmptyMessages session={buildSession()} />);

        expect(screen.findByTestId('session-empty-messages')).not.toBeNull();
    });

    it('leaves an empty metadata field out of the identity line instead of an empty segment', async () => {
        const { EmptyMessages } = await import('./EmptyMessages');
        const session = {
            ...buildSession(),
            metadata: { host: 'leeroy-mbp', path: '' },
        } satisfies Session;

        const screen = await renderScreen(<EmptyMessages session={session} />);
        const identity = screen.findHostByTestId('session-empty-messages.identity');

        expect(identity?.children.join('')).toBe('leeroy-mbp · components.emptyMessages.created');
    });

    it('leads with a saved goal that waits for its start, and keeps the plain state without one', async () => {
        const { EmptyMessages } = await import('./EmptyMessages');
        const withGoal = (status: string) => ({
            ...buildSession(),
            metadata: {
                host: 'leeroy-mbp', path: '',
                sessionWorkStateV1: {
                    v: 1, backendId: 'claude', updatedAt: 1,
                    items: [{ id: 'goal', kind: 'goal', origin: 'happier', title: 'Prove the exit condition', status, updatedAt: 1 }],
                },
            },
        }) as Session;

        const waiting = await renderScreen(<EmptyMessages session={withGoal('active')} />);
        expect(waiting.findHostByTestId('session-goal-not-started.title')?.children.join('')).toBe('Prove the exit condition');
        expect(waiting.findByTestId('session-empty-messages.identity')).toBeNull();

        const paused = await renderScreen(<EmptyMessages session={withGoal('paused')} />);
        expect(paused.findHostByTestId('session-goal-not-started.line')?.children.join('')).toBe('goalControl.standing.thisIsTheGoalPaused');

        const reached = await renderScreen(<EmptyMessages session={withGoal('complete')} />);
        expect(reached.findByTestId('session-goal-not-started.title')).toBeNull();
        expect(reached.findByTestId('session-empty-messages.identity')).not.toBeNull();
    });
});
