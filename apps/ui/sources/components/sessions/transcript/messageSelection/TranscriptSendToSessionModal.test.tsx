import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    createSessionFixture,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { Session } from '@/sync/domains/state/storageTypes';
import { storage } from '@/sync/domains/state/storage';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { t } from '@/text';

import { TranscriptSendToSessionModal } from './TranscriptSendToSessionModal';

const initialStorage = storage.getState();
function seedSessions(sessions: readonly Session[], membership: Readonly<Record<string, readonly string[]>> = {}) {
    storage.setState({
        isDataReady: true,
        sessions: Object.fromEntries(sessions.map(session => [session.id, session])),
        ordinarySessionListMembershipByServerId: membership,
    });
}

const keyboardLayoutState = vi.hoisted(() => ({
    keyboardHeight: 0,
    windowHeight: 800,
    windowWidth: 390,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        useWindowDimensions: () => ({
            width: keyboardLayoutState.windowWidth,
            height: keyboardLayoutState.windowHeight,
            scale: 1,
            fontScale: 1,
        }),
    });
});

vi.mock('@/hooks/ui/useKeyboardHeight', () => ({
    useKeyboardHeight: () => keyboardLayoutState.keyboardHeight,
}));

vi.mock('@/components/sessions/presentation/SessionAgentCatalogIdentityIcon', () => ({
    SessionAgentCatalogIdentityIcon: 'SessionAgentCatalogIdentityIcon',
}));


function createNamedMetadata(name: string): Session['metadata'] {
    return {
        path: `/Users/tester/${name.toLowerCase().replace(/\s+/g, '-')}`,
        host: 'tester.local',
        name,
    };
}

function createSessionListIndexItem(session: Session, serverId: string): SessionListIndexItem {
    return {
        type: 'session',
        sessionId: session.id,
        serverId,
    };
}

function flattenStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) {
        return Object.assign({}, ...style.filter(Boolean).map(flattenStyle));
    }
    return style && typeof style === 'object' ? style as Record<string, unknown> : {};
}

describe('TranscriptSendToSessionModal', () => {
    afterEach(() => {
        keyboardLayoutState.keyboardHeight = 0;
        keyboardLayoutState.windowHeight = 800;
        keyboardLayoutState.windowWidth = 390;
        standardCleanup();
        storage.setState(initialStorage, true);
    });

    it('selects readable existing Sessions only in reference mode without offering creation or sending', async () => {
        seedSessions([
            createSessionFixture({ id: 'readable', serverId: 'server-a', accessLevel: 'view', metadata: createNamedMetadata('Readable') }),
            createSessionFixture({ id: 'other-home', serverId: 'server-b', metadata: createNamedMetadata('Other home') }),
        ]);
        const onResolve = vi.fn();
        const setChrome = vi.fn();
        const screen = await renderScreen(<TranscriptSendToSessionModal selectionOnly sourceServerId="server-a"
            onResolve={onResolve} onClose={vi.fn()} setChrome={setChrome} />);
        // The value-returning presenter owns its anchored chrome throughout the mounted list.
        expect(setChrome).not.toHaveBeenCalled();
        expect(screen.findAllByTestId('transcript-send-to-session-option-new-session')).toHaveLength(0);
        expect(screen.findAllByTestId('transcript-send-to-session-option-other-home')).toHaveLength(0);
        await screen.pressByTestIdAsync('transcript-send-to-session-option-readable');
        expect(onResolve).toHaveBeenCalledWith({ kind: 'existingSession', serverId: 'server-a', sessionId: 'readable' });
    });

    it('lists the new-session action first, hides the preview, and lists only destinations with a concrete same-server scope', async () => {
        seedSessions([
            createSessionFixture({ id: 'source', serverId: 'server-a', metadata: createNamedMetadata('Source') }),
            createSessionFixture({ id: 'same-server', serverId: 'server-a', accessLevel: 'edit', metadata: createNamedMetadata('Same server') }),
            createSessionFixture({ id: 'cached-same-server', accessLevel: 'edit', metadata: createNamedMetadata('Cached same server') }),
            createSessionFixture({ id: 'unknown-server', accessLevel: 'edit', metadata: createNamedMetadata('Unknown server') }),
            createSessionFixture({ id: 'other-server', serverId: 'server-b', accessLevel: 'edit', metadata: createNamedMetadata('Other server') }),
        ], { 'server-a': ['cached-same-server'] });

        const screen = await renderScreen(
            <TranscriptSendToSessionModal
                sourceSessionId="source"
                sourceServerId="server-a"
                previewText="Prompt preview that should not render"
                onResolve={vi.fn()}
                onClose={vi.fn()}
            />,
        );

        const renderedText = screen.getTextContent();
        expect(renderedText).toContain('New session');
        expect(renderedText.indexOf('New session')).toBeLessThan(renderedText.indexOf('Same server'));
        expect(renderedText).toContain('Same server');
        expect(renderedText).toContain('Cached same server');
        expect(renderedText).not.toContain('Prompt preview that should not render');
        expect(renderedText).not.toContain('Unknown server');
        expect(renderedText).not.toContain('Other server');
        expect(renderedText).not.toContain('Source');
    });

    it('Select switches to checkbox rows, and Compose resolves with every chosen Session for the bulk composer', async () => {
        seedSessions([
            createSessionFixture({ id: 'source', serverId: 'server-a', metadata: createNamedMetadata('Source') }),
            createSessionFixture({ id: 'first', serverId: 'server-a', accessLevel: 'edit', metadata: createNamedMetadata('First') }),
            createSessionFixture({ id: 'second', serverId: 'server-a', accessLevel: 'edit', metadata: createNamedMetadata('Second') }),
        ]);
        const onResolve = vi.fn();
        const onClose = vi.fn();
        const setChrome = vi.fn();
        const screen = await renderScreen(<TranscriptSendToSessionModal sourceSessionId="source" sourceServerId="server-a"
            previewText="Preview" selectedCount={2} onResolve={onResolve} onClose={onClose} setChrome={setChrome} />);
        const select = setChrome.mock.lastCall?.[0]?.actions as React.ReactElement<{ onPress: () => void }>;
        await act(async () => { select.props.onPress(); });
        expect(setChrome.mock.lastCall?.[0]).toEqual(expect.objectContaining({
            subtitle: t('transcript.selection.sendTo.multipleSubtitle', { count: 2 }) }));
        // Null clears Select from the merged card chrome; an absent key would keep it drawn.
        expect(setChrome.mock.lastCall?.[0]?.actions).toBeNull();
        expect(screen.findAllByTestId('transcript-send-to-session-option-new-session')).toHaveLength(0);
        await screen.pressByTestIdAsync('transcript-send-to-session-option-first');
        await screen.pressByTestIdAsync('transcript-send-to-session-option-second');
        expect(onResolve).not.toHaveBeenCalled();
        const compose = screen.findByProps({ testID: 'transcript-send-to-session-selection-submit' });
        await act(async () => { compose.props.onPress(); });
        expect(onResolve).toHaveBeenCalledWith({ kind: 'bulk', targets: [
            { serverId: 'server-a', sessionId: 'first' }, { serverId: 'server-a', sessionId: 'second' },
        ] });
        expect(onClose).toHaveBeenCalled();
    });

    it('Cancel in the selection bar returns to tap-to-choose', async () => {
        seedSessions([
            createSessionFixture({ id: 'source', serverId: 'server-a', metadata: createNamedMetadata('Source') }),
            createSessionFixture({ id: 'first', serverId: 'server-a', accessLevel: 'edit', metadata: createNamedMetadata('First') }),
        ]);
        const onResolve = vi.fn();
        const setChrome = vi.fn();
        const screen = await renderScreen(<TranscriptSendToSessionModal sourceSessionId="source" sourceServerId="server-a"
            previewText="Preview" onResolve={onResolve} onClose={vi.fn()} setChrome={setChrome} />);
        await act(async () => { (setChrome.mock.lastCall?.[0]?.actions as React.ReactElement<{ onPress: () => void }>).props.onPress(); });
        const cancel = screen.findByProps({ testID: 'transcript-send-to-session-selection-cancel' });
        await act(async () => { cancel.props.onPress(); });
        await screen.pressByTestIdAsync('transcript-send-to-session-option-first');
        expect(onResolve).toHaveBeenCalledWith({ kind: 'existingSession', serverId: 'server-a', sessionId: 'first' });
    });

    it('names the card in the shared title band instead of a line inside the body', async () => {
        seedSessions([createSessionFixture({ id: 'source', serverId: 'server-a', metadata: createNamedMetadata('Source') })]);
        const setChrome = vi.fn();

        const screen = await renderScreen(
            <TranscriptSendToSessionModal
                sourceSessionId="source"
                sourceServerId="server-a"
                previewText="Preview"
                onResolve={vi.fn()}
                onClose={vi.fn()}
                setChrome={setChrome}
            />,
        );

        expect(setChrome).toHaveBeenLastCalledWith(expect.objectContaining({
            kind: 'card',
            title: 'Send to session',
            subtitle: 'Append selected messages to another session draft',
        }));
        expect(screen.getTextContent()).not.toContain('Append selected messages to another session draft');
    });

    it('lists destination sessions from the session-list cache when full sessions are not loaded', async () => {
        const source = createSessionFixture({ id: 'source', metadata: createNamedMetadata('Source') });
        const cachedDestination = createSessionFixture({
            id: 'list-only-destination',
            accessLevel: 'edit',
            metadata: createNamedMetadata('List only destination'),
        });
        seedSessions([source]);
        storage.setState({
            sessionListIndexByServerId: { 'server-a': [
                createSessionListIndexItem(source, 'server-a'),
                createSessionListIndexItem(cachedDestination, 'server-a'),
            ] },
            sessionListRowsByServerId: { 'server-a': {
                [source.id]: buildSessionListRenderableFromSession(source),
                [cachedDestination.id]: buildSessionListRenderableFromSession(cachedDestination),
            } },
        });

        const screen = await renderScreen(
            <TranscriptSendToSessionModal
                sourceSessionId="source"
                sourceServerId="server-a"
                previewText="Preview"
                onResolve={vi.fn()}
                onClose={vi.fn()}
            />,
        );

        expect(screen.getTextContent()).toContain('List only destination');
    });

    it('resolves the new-session action from the top option', async () => {
        seedSessions([
            createSessionFixture({ id: 'source', serverId: 'server-a', metadata: createNamedMetadata('Source') }),
            createSessionFixture({ id: 'same-server', serverId: 'server-a', accessLevel: 'edit', metadata: createNamedMetadata('Same server') }),
        ]);
        const onResolve = vi.fn();
        const onClose = vi.fn();

        const screen = await renderScreen(
            <TranscriptSendToSessionModal
                sourceSessionId="source"
                sourceServerId="server-a"
                previewText="Preview"
                onResolve={onResolve}
                onClose={onClose}
            />,
        );

        await screen.pressByTestIdAsync('transcript-send-to-session-option-new-session');

        expect(onResolve).toHaveBeenCalledWith({ kind: 'newSession' });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('shows provider logos plus status and meaningful activity on the right of session rows', async () => {
        const nowMs = Date.now();
        const activityAt = nowMs - 2 * 60 * 60 * 1000;
        const sameServerMetadata = createNamedMetadata('Same server');
        if (!sameServerMetadata) throw new Error('expected session metadata fixture');
        seedSessions([
            createSessionFixture({ id: 'source', serverId: 'server-a', metadata: createNamedMetadata('Source') }),
            createSessionFixture({
                id: 'same-server',
                serverId: 'server-a',
                accessLevel: 'edit',
                active: true,
                activeAt: nowMs,
                thinking: true,
                thinkingAt: nowMs,
                latestTurnStatus: 'in_progress',
                latestTurnStatusObservedAt: nowMs,
                meaningfulActivityAt: activityAt,
                metadata: {
                    ...sameServerMetadata,
                    flavor: 'claude',
                    machineId: 'machine-a',
                },
            }),
        ]);

        const screen = await renderScreen(
            <TranscriptSendToSessionModal
                sourceSessionId="source"
                sourceServerId="server-a"
                previewText="Preview"
                onResolve={vi.fn()}
                onClose={vi.fn()}
            />,
        );

        expect(screen.findByTestId('transcript-send-to-session-agent-logo-same-server')?.props).toMatchObject({
            agentId: 'claude',
            machineId: 'machine-a',
            serverId: 'server-a',
        });
        const meta = screen.findByTestId('transcript-send-to-session-meta-same-server');
        expect(meta).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('status.working'));
        expect(screen.getTextContent()).toContain('2h');
    });

    it('uses a native-safe fixed-height scroll viewport that grows with the modal and exposes scroll affordances', async () => {
        keyboardLayoutState.windowHeight = 1000;
        keyboardLayoutState.windowWidth = 1200;
        seedSessions([
            createSessionFixture({ id: 'source', serverId: 'server-a', metadata: createNamedMetadata('Source') }),
            ...Array.from({ length: 12 }, (_, index) => createSessionFixture({
                id: `same-server-${index}`,
                serverId: 'server-a',
                accessLevel: 'edit',
                metadata: createNamedMetadata(`Same server ${index}`),
            })),
        ]);

        const screen = await renderScreen(
            <TranscriptSendToSessionModal
                sourceSessionId="source"
                sourceServerId="server-a"
                previewText="Preview"
                onResolve={vi.fn()}
                onClose={vi.fn()}
            />,
        );

        const list = screen.findByTestId('transcript-send-to-session-list');
        if (!list) throw new Error('expected transcript send-to session list to render');
        const listStyle = flattenStyle(list.props.style);
        expect(listStyle.height).toBe(listStyle.maxHeight);
        expect(listStyle.height).toBeGreaterThanOrEqual(500);

        const bodyScroll = screen.findByTestId('transcript-send-to-session-list:bodyScroll');
        expect(bodyScroll).not.toBeNull();
        expect(bodyScroll?.props.showsVerticalScrollIndicator).toBe(true);
        const fadeHost = screen.findByTestId('transcript-send-to-session-list:bodyScroll:fadeHost');
        const bottomFade = screen.findByTestId('transcript-send-to-session-list:bodyScroll:fadeBottom');
        expect(fadeHost).not.toBeNull();
        expect(bottomFade?.props.pointerEvents).toBe('none');
    });

    it('reduces the destination list height while the native keyboard is open', async () => {
        keyboardLayoutState.keyboardHeight = 320;
        keyboardLayoutState.windowHeight = 760;
        seedSessions([
            createSessionFixture({ id: 'source', serverId: 'server-a', metadata: createNamedMetadata('Source') }),
            createSessionFixture({ id: 'same-server', serverId: 'server-a', accessLevel: 'edit', metadata: createNamedMetadata('Same server') }),
        ]);

        const screen = await renderScreen(
            <TranscriptSendToSessionModal
                sourceSessionId="source"
                sourceServerId="server-a"
                previewText="Preview"
                onResolve={vi.fn()}
                onClose={vi.fn()}
            />,
        );

        const list = screen.findByTestId('transcript-send-to-session-list');
        if (!list) throw new Error('expected transcript send-to session list to render');
        const listStyle = flattenStyle(list.props.style);
        expect(listStyle.maxHeight).toBeLessThan(360);
        expect(listStyle.maxHeight).toBeGreaterThanOrEqual(160);
    });
});
