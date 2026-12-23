import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import {
    ExternalSessionOperationSharedPresentationV1Schema,
} from '@happier-dev/protocol/sessions/external/operationV1';

import { renderScreen } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

const accessibilityPlatform = vi.hoisted(() => ({
    os: 'web' as 'web' | 'ios' | 'android',
}));
const announceForAccessibilityMock = vi.hoisted(() => vi.fn());
const controlFocusMock = vi.hoisted(() => vi.fn());

vi.mock('react-native', async () => {
    const { createReactNativeWebMock, createFocusablePressableMock } = await import('@/dev/testkit/mocks/reactNative');
    const base = await createReactNativeWebMock({
        View: 'View',
        Pressable: createFocusablePressableMock(controlFocusMock),
    });
    return {
        ...base,
        AccessibilityInfo: {
            ...base.AccessibilityInfo,
            announceForAccessibility: announceForAccessibilityMock,
        },
        Platform: {
            ...base.Platform,
            get OS() {
                return accessibilityPlatform.os;
            },
        },
    };
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string) => key,
    });
});

// Resolve the cold UI graph during collection, before any renderer act scope.
const { ExternalSessionOperationSharedCard } = await import('./ExternalSessionOperationSharedCard');
const { storage } = await import('@/sync/domains/state/storageStore');
const { RoundButton } = await import('@/components/ui/buttons/RoundButton');

function createPresentation(overrides: Record<string, unknown> = {}) {
    return ExternalSessionOperationSharedPresentationV1Schema.parse({
        v: 1,
        operationId: 'private-operation-id',
        revision: 41,
        kind: 'materialize',
        status: 'running',
        phase: 'importing',
        ...overrides,
    });
}

describe('ExternalSessionOperationSharedCard title', () => {
    const imported = 'externalSessions.operationTitleMaterialize';
    const continued = 'externalSessions.operationTitleContinuedInNewSession';

    it.each([
        { child: 'a replay of this Session', fork: { parentSessionId: 'source', strategy: 'replay' }, kind: 'materialize', status: 'completed', title: continued },
        { child: 'a first-prompt copy, which carries nothing over', fork: { parentSessionId: 'source', strategy: 'first_prompt' }, kind: 'materialize', status: 'completed', title: imported },
        { child: 'a fork of another Session', fork: { parentSessionId: 'other', strategy: 'replay' }, kind: 'materialize', status: 'completed', title: imported },
        { child: 'a replay, but the import failed', fork: { parentSessionId: 'source', strategy: 'replay' }, kind: 'materialize', status: 'failed', title: imported },
        { child: 'a replay after a takeover', fork: { parentSessionId: 'source', strategy: 'replay' }, kind: 'takeover_persisted', status: 'completed', title: 'externalSessions.operationTitleTakeoverPersisted' },
    ] as const)('names what the person did beside $child', async ({ fork, kind, status, title }) => {
        accessibilityPlatform.os = 'web';
        const before = storage.getState();
        const home = (id: string) => createSessionFixture({ id, serverId: 'home-1' });
        storage.getState().applySessions([
            home('source'),
            { ...home('child'), metadata: { path: '/repo', host: 'h', forkV1: { v: 1, parentCutoffSeqInclusive: 2, createdAtMs: 1, ...fork } } },
        ]);
        expect(storage.getState().sessionListRowsByServerId['home-1']?.child?.forkV1?.strategy).toBe(fork.strategy);
        const screen = await renderScreen(<ExternalSessionOperationSharedCard sessionId="source"
            presentation={createPresentation({ kind, status, phase: 'publishing' })} />);
        const text = screen.getTextContent();
        expect([imported, continued, 'externalSessions.operationTitleTakeoverPersisted'].filter((key) => text.includes(key))).toEqual([title]);
        await screen.unmount();
        storage.setState(before, true);
    });
});

describe('ExternalSessionOperationSharedCard accessibility', () => {
    it('draws its decisions as buttons: Check again moves it forward, Dismiss is secondary', async () => {
        accessibilityPlatform.os = 'web';
        const screen = await renderScreen(
            <ExternalSessionOperationSharedCard
                sessionId="source"
                presentation={createPresentation({ status: 'completed', phase: 'publishing' })}
                onDismiss={vi.fn()}
                onCheckAgain={vi.fn()}
            />,
        );

        const checkAgain = screen.findByTestId('external-session-operation-action-check-again');
        const dismiss = screen.findByTestId('external-session-operation-action-dismiss');
        expect(checkAgain?.props.role).toBe('button');
        expect(dismiss?.props.role).toBe('button');
        const decisions = screen.findAllByType(RoundButton);
        expect(decisions.map((decision) => decision.props.display)).toEqual([undefined, 'secondary']);
        // Why Check again is offered stays on the status it explains.
        expect(screen.getTextContent()).toContain('externalSessions.operationStatusOwnerReadFailed');
    });

    it('offers local Dismiss for a terminal shared presentation with the exact identity', async () => {
        accessibilityPlatform.os = 'web';
        const onDismiss = vi.fn();
        const presentation = createPresentation({
            status: 'completed',
            phase: 'publishing',
        });
        const screen = await renderScreen(
            <ExternalSessionOperationSharedCard
                sessionId="source"
                presentation={presentation}
                onDismiss={onDismiss}
            />,
        );

        expect(
            screen.findByTestId('external-session-operation-action-dismiss')?.props,
        ).toMatchObject({
            role: 'button',
            accessibilityLabel: 'externalSessions.operationActionDismiss',
        });
        await screen.pressByTestIdAsync(
            'external-session-operation-action-dismiss',
        );
        expect(onDismiss).toHaveBeenCalledWith({
            operationId: 'private-operation-id',
            revision: 41,
        });
    });

    it('leaves check-again focus ownership to the transcript row host', async () => {
        // One activation owns one focus transition. The row host arms, settles, and
        // disarms the transition (moving focus to the viewport only on the exact
        // action-caused card replacement); the card must not keep a second armed
        // owner that could fire on a later unrelated revision.
        accessibilityPlatform.os = 'web';
        controlFocusMock.mockClear();
        const onCheckAgain = vi.fn(async () => true);
        const onDismiss = vi.fn();
        const screen = await renderScreen(
            <ExternalSessionOperationSharedCard
                sessionId="source"
                presentation={createPresentation({ status: 'completed', phase: 'publishing' })}
                onDismiss={onDismiss}
                onCheckAgain={onCheckAgain}
            />,
        );
        expect(screen.findByTestId('external-session-operation-action-check-again')).not.toBeNull();

        await screen.pressByTestIdAsync('external-session-operation-action-check-again');
        expect(onCheckAgain).toHaveBeenCalledTimes(1);

        await screen.update(
            <ExternalSessionOperationSharedCard
                sessionId="source"
                presentation={createPresentation({ status: 'completed', phase: 'publishing' })}
                onDismiss={onDismiss}
            />,
        );

        expect(screen.findByTestId('external-session-operation-action-check-again')).toBeNull();
        expect(controlFocusMock).not.toHaveBeenCalled();
    });

    it.each([
        ['a running shared presentation', createPresentation(), vi.fn()],
        [
            'a terminal presentation without a mounted dismissal owner',
            createPresentation({ status: 'completed', phase: 'publishing' }),
            undefined,
        ],
    ] as const)('does not offer Dismiss for %s', async (
        _label,
        presentation,
        onDismiss,
    ) => {
        accessibilityPlatform.os = 'web';
        const screen = await renderScreen(
            <ExternalSessionOperationSharedCard
                sessionId="source"
                presentation={presentation}
                onDismiss={onDismiss}
            />,
        );

        expect(
            screen.findByTestId('external-session-operation-action-dismiss'),
        ).toBeNull();
    });

    it.each(['web', 'android'] as const)(
        'publishes one polite shared-safe status region on %s',
        async (platformOS) => {
            accessibilityPlatform.os = platformOS;
            announceForAccessibilityMock.mockClear();
            const screen = await renderScreen(
                <ExternalSessionOperationSharedCard
                    sessionId="source"
                    presentation={createPresentation()}
                />,
            );

            const status = screen.findByTestId(
                'external-session-operation-shared-a11y-status',
            );
            expect(status?.props).toMatchObject({
                accessibilityLiveRegion: 'polite',
                role: 'status',
                'aria-live': 'polite',
                'aria-atomic': true,
            });
            const announcement = String(status?.props.children.props.children);
            expect(announcement).toContain(
                'externalSessions.operationTitleMaterialize',
            );
            expect(announcement).toContain(
                'externalSessions.operationStatusRunning',
            );
            expect(announcement).toContain(
                'externalSessions.operationPhaseImporting',
            );
            expect(announcement).not.toContain('private-operation-id');
            expect(announcement).not.toContain('41');
            expect(announceForAccessibilityMock).not.toHaveBeenCalled();
        },
    );

    it('announces only bounded shared semantic transitions on iOS', async () => {
        accessibilityPlatform.os = 'ios';
        announceForAccessibilityMock.mockClear();
        const screen = await renderScreen(
            <ExternalSessionOperationSharedCard
                sessionId="source"
                presentation={createPresentation()}
            />,
        );

        // The shared announcer never speaks the state a card mounts with.
        expect(announceForAccessibilityMock).not.toHaveBeenCalled();

        await screen.update(
            <ExternalSessionOperationSharedCard
                sessionId="source"
                presentation={createPresentation({ revision: 42 })}
            />,
        );
        expect(announceForAccessibilityMock).not.toHaveBeenCalled();

        await screen.update(
            <ExternalSessionOperationSharedCard
                sessionId="source"
                presentation={createPresentation({
                    revision: 43,
                    status: 'completed',
                    phase: 'publishing',
                })}
            />,
        );
        expect(announceForAccessibilityMock).toHaveBeenCalledTimes(1);
        const finalAnnouncement = String(
            announceForAccessibilityMock.mock.lastCall?.[0],
        );
        expect(finalAnnouncement).toContain(
            'externalSessions.operationStatusCompleted',
        );
        expect(finalAnnouncement).not.toContain(
            'externalSessions.operationPhasePublishing',
        );
        expect(finalAnnouncement).not.toContain('private-operation-id');
        expect(finalAnnouncement).not.toContain('43');
    });
});
