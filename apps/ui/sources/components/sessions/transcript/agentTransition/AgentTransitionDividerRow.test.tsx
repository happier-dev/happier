import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { createSessionFixture, renderScreen as renderBaseScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { applyAcknowledgedAcpCatalog } from '@/sync/store/settings/acpCatalogSnapshot';
import { AcpBackendDefinitionV1Schema } from '@happier-dev/protocol/acp/catalog/settingsV1';
import { AppSessionTranscriptSourceProvider } from '../source/appSessionTranscriptSource';
import { t } from '@/text';
import { formatProviderReasoningEffortLevelLabel } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import type { AgentEvent } from "@happier-dev/session-core/raw";

import { TranscriptEventRow } from '@/components/sessions/transcript/events/TranscriptEventRow';

const MARK_TEST_ID_PREFIX = 'transcript-agent-transition-divider-mark-';
const DIVIDER_LOCAL_ID = 'agent-transition:local-1';

function renderScreen(element: React.ReactElement) {
    return renderBaseScreen(
        <AppSessionTranscriptSourceProvider sessionId="sess-1" serverId="server-1">
            {element}
        </AppSessionTranscriptSourceProvider>,
    );
}

/**
 * The divider's label, read the way it is laid out: every word in order, with
 * `mark:<agentId>` standing in for an Agent's logo wherever one is drawn.
 *
 * Reading the run rather than a single string is the point — the request is
 * about WHERE each mark sits, and a rendered-text snapshot cannot tell a logo
 * beside the right name from a logo beside the wrong one.
 */
function titleRun(node: unknown): string[] {
    if (typeof node === 'string') return [node];
    if (Array.isArray(node)) return node.flatMap((child) => titleRun(child));
    if (!node || typeof node !== 'object') return [];
    const instance = node as { props?: Record<string, unknown>; children?: unknown };
    const testID = instance.props?.testID;
    if (typeof testID === 'string' && testID.startsWith(MARK_TEST_ID_PREFIX)) {
        return [`mark:${testID.slice(MARK_TEST_ID_PREFIX.length)}`];
    }
    return titleRun(instance.children);
}

vi.mock('@/sync/ops/actions/defaultActionExecutor', () => ({
    createDefaultActionExecutor: () => ({ execute: vi.fn() }),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId', () => ({
    resolveServerIdForSessionIdFromLocalCache: () => 'server-1',
    resolvePreferredServerIdForSessionId: () => 'server-1',
}));

vi.mock('@/components/sessions/presentation/SessionAgentCatalogIdentityIcon', () => ({
    SessionAgentCatalogIdentityIcon: (props: Record<string, unknown>) => (
        React.createElement('SessionAgentCatalogIdentityIcon', props)
    ),
}));

type ShownHandedOverContextModal = Readonly<{
    props: Readonly<{
        sessionId: string;
        sourceCutoffSeqInclusive: number;
        returningAgentLastSeenSeqInclusive: number | null;
        onJumpToCutoff: unknown;
    }>;
}>;

const { setParams } = vi.hoisted(() => ({ setParams: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    pathname: '/session/sess-1',
    router: { setParams },
}).module);

const modalMock = vi.hoisted(() => ({
    show: vi.fn((_config: unknown) => 'modal-id'),
}));

function shownModals(): readonly ShownHandedOverContextModal[] {
    return modalMock.show.mock.calls.map(([config]) => config as ShownHandedOverContextModal);
}

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { show: modalMock.show } }).module;
});

/**
 * The divider is written as an ordinary informational message so that a reader
 * predating the feature still shows something truthful. A reader that knows the
 * sidecar must not settle for that: the row marks where the Session changed
 * Agent, and the transcript renders boundaries as separators.
 *
 * It is also the only place a reader can ask what crossed the boundary, so the
 * chip opens the handed-over context card.
 */
describe('Agent transition divider', () => {
    function dividerEvent(sidecar: unknown): AgentEvent {
        return {
            type: 'message',
            message: 'Continued with another Agent.',
            sessionAgentTransitionV1: sidecar,
        } as unknown as AgentEvent;
    }

    const CLAUDE = t('agentInput.agent.claude');
    const CODEX = t('agentInput.agent.codex');

    function sentence(from: string, to: string): string {
        return t('session.agentContinuation.dividerTitle', { from, to });
    }

    it('reopens a fresh Claude continuation as one inert separator', async () => {
        const notice = 'Claude no longer has this conversation on this computer, so it continues from a summary.';
        const event = {
            ...dividerEvent({ v: 1, fromAgentId: 'claude', toAgentId: 'claude', sourceCutoffSeqInclusive: 12, reason: 'native_state_missing' }),
            message: notice,
        };
        const storedEvent: AgentEvent = JSON.parse(JSON.stringify(event));
        const screen = await renderScreen(
            <TranscriptEventRow localId={DIVIDER_LOCAL_ID} sessionId="sess-1" event={storedEvent} />,
        );

        expect(screen.findByTestId('transcript-agent-transition-divider')).not.toBeNull();
        const chip = screen.findByTestId('transcript-agent-transition-divider-chip');
        expect(chip?.props.accessibilityLabel).toBe(notice);
        expect(chip?.props.onPress).toBeUndefined();
        expect(titleRun(screen.findByTestId('transcript-agent-transition-divider-title'))).toEqual([notice]);
    });

    it('reopens a stored same-Agent model route boundary as one inert separator', async () => {
        const event = dividerEvent({
            v: 2, kind: 'route_model', agentId: 'claude',
            from: { agentTargetKey: 'claude', providerConnectionId: 'pc_first', modelId: 'model-a' },
            to: { agentTargetKey: 'claude', providerConnectionId: 'pc_second', modelId: 'model-b' },
        });
        const storedEvent: AgentEvent = JSON.parse(JSON.stringify(event));
        const screen = await renderScreen(
            <TranscriptEventRow localId={DIVIDER_LOCAL_ID} sessionId="sess-1" event={storedEvent} />,
        );
        expect(screen.findByTestId('transcript-agent-transition-divider')).not.toBeNull();
        const chip = screen.findByTestId('transcript-agent-transition-divider-chip');
        if (!chip) throw new Error('Expected the Agent transition chip');
        expect(chip.props.accessibilityLabel).toBe(sentence('model-a', 'model-b'));
        expect(chip.props.onPress).toBeUndefined();
    });

    it('renders the boundary as a separator naming both Agents, not as an informational row', async () => {
        const screen = await renderScreen(
            <TranscriptEventRow localId={DIVIDER_LOCAL_ID} event={dividerEvent({ v: 1, fromAgentId: 'claude', toAgentId: 'codex', sourceCutoffSeqInclusive: 29_979 })} />,
        );

        expect(screen.findByTestId('transcript-agent-transition-divider')).not.toBeNull();
        const run = titleRun(screen.findByTestId('transcript-agent-transition-divider-title'));
        expect(run.filter((token) => !token.startsWith('mark:')).join(' ')).toBe(sentence(CLAUDE, CODEX));
        // The stored prose exists only for old readers and must not also appear.
        expect(JSON.stringify(screen.tree.toJSON())).not.toContain('Continued with another Agent.');
    });

    /**
     * The boundary is between two Agents, and an Agent is recognised by its mark
     * long before its name is read. Each mark therefore belongs to the name it
     * introduces — not collected at one end of the sentence, where the reader
     * would have to work out which logo went with which Agent.
     */
    it('sets each Agent’s logo immediately before that Agent’s name', async () => {
        const screen = await renderScreen(
            <TranscriptEventRow localId={DIVIDER_LOCAL_ID} event={dividerEvent({ v: 1, fromAgentId: 'claude', toAgentId: 'codex', sourceCutoffSeqInclusive: 29_979 })} />,
        );

        const run = titleRun(screen.findByTestId('transcript-agent-transition-divider-title'));
        expect(run[run.indexOf(CLAUDE) - 1]).toBe('mark:claude');
        expect(run[run.indexOf(CODEX) - 1]).toBe('mark:codex');
        // Order follows the sentence, so the source Agent's mark comes first.
        expect(run.filter((token) => token.startsWith('mark:'))).toEqual(['mark:claude', 'mark:codex']);
    });

    it('uses the neutral Agent label and mark when the name is unknown', async () => {
        const screen = await renderScreen(
            <TranscriptEventRow localId={DIVIDER_LOCAL_ID} event={dividerEvent({ v: 1, fromAgentId: 'claude', toAgentId: 'retired-agent', sourceCutoffSeqInclusive: 12 })} />,
        );

        const run = titleRun(screen.findByTestId('transcript-agent-transition-divider-title'));
        expect(run.filter((token) => !token.startsWith('mark:')).join(' '))
            .toBe(sentence(CLAUDE, t('newSession.wizardSection.agent')));
        expect(run.filter((token) => token.startsWith('mark:'))).toEqual(['mark:claude', 'mark:retired-agent']);
    });

    it.each([
        ['machine-owner', 'Nora'],
        ['machine-guest', 'Nora (guest)'],
    ])('names the custom Agent from the viewing Account (%s)', async (accountId, name) => {
        const previous = storage.getState().settingsScope;
        const serverId = 'server-1';
        for (const [id, title] of [['machine-owner', 'Nora'], ['machine-guest', 'Nora (guest)']] as const) {
            applyAcknowledgedAcpCatalog({ serverId, accountId: id }, {
                v: 1,
                definitions: [AcpBackendDefinitionV1Schema.parse({
                    id: 'nora-bot', name: 'nora-bot', title, launch: { kind: 'command', command: 'nora', args: [] },
                    createdAt: 1, updatedAt: 1,
                })],
            }, 1, true);
        }
        storage.setState({ settingsScope: { serverId, accountId } });
        try {
            const screen = await renderScreen(
                <TranscriptEventRow localId={DIVIDER_LOCAL_ID} event={dividerEvent({
                    v: 1, fromAgentId: 'claude', toAgentId: 'acp:nora-bot', sourceCutoffSeqInclusive: 12,
                })} />,
            );
            const title = sentence(CLAUDE, name);
            expect(titleRun(screen.findByTestId('transcript-agent-transition-divider-title'))
                .filter(token => !token.startsWith('mark:')).join(' ')).toBe(title);
            expect(screen.findByTestId('transcript-agent-transition-divider-chip')?.props.accessibilityLabel).toBe(title);
        } finally {
            storage.setState({ settingsScope: previous });
        }
    });

    /**
     * A screen reader gets no marks and no segmentation, so the chip has to
     * carry the whole sentence as one accessible name however the label is
     * laid out.
     */
    it('keeps the whole sentence as the chip’s accessible name', async () => {
        const screen = await renderScreen(
            <TranscriptEventRow localId={DIVIDER_LOCAL_ID} event={dividerEvent({ v: 1, fromAgentId: 'claude', toAgentId: 'codex', sourceCutoffSeqInclusive: 29_979 })} />,
        );

        expect(screen.findByTestId('transcript-agent-transition-divider-chip')?.props.accessibilityLabel)
            .toContain(sentence(CLAUDE, CODEX));
    });

    it('leaves an ordinary informational message on the generic arm', async () => {
        const screen = await renderScreen(
            <TranscriptEventRow event={{ type: 'message', message: 'Just a note.' } as unknown as AgentEvent} />,
        );

        expect(screen.findByTestId('transcript-agent-transition-divider')).toBeNull();
    });

    it('shows the pool label and selected model on the committed transition only', async () => {
        const event = {
            ...dividerEvent({ v: 1, fromAgentId: 'codex', toAgentId: 'claude', sourceCutoffSeqInclusive: 4 }),
            multiProviderPoolSwitchV1: {
                v: 1, poolId: 'work', poolLabel: 'Work rotations', sourceLegIndex: 0,
                sourceServiceId: 'test.provider/first', targetServiceId: 'test.provider/second',
                modelId: 'claude-haiku-4-5', effort: { optionId: 'reasoning', valueId: 'high' },
                quotaExhaustedCount: 2, exclusionReasons: ['quota_exhausted', 'auth_invalid'],
            },
        };
        const screen = await renderScreen(<>
            <TranscriptEventRow localId={DIVIDER_LOCAL_ID} event={event} />
            <TranscriptEventRow localId="ordinary-local-id" event={event} />
        </>);
        const notice = screen.findByTestId('transcript-multi-provider-pool-switch');
        expect(notice).not.toBeNull();
        const text = titleRun(notice).join(' ');
        expect(text).toContain('Work rotations');
        expect(text).toContain('Haiku 4.5');
        // Effort reads as a person names it ("High"), never the stored option value.
        expect(text).toContain(formatProviderReasoningEffortLevelLabel('high'));
        expect(text).toContain(t('connectedServicesPool.startUnavailableUsedUp', { count: 2 }));
        expect(text).toContain(t('usage.board.plans.excludedSignIn'));
        expect(screen.findAllHostsByTestId('transcript-multi-provider-pool-switch')).toHaveLength(1);
    });

    it('offers switch back to another pinned leg when both providers use the same Agent', async () => {
        const previous = storage.getState();
        const sessionId = 'sess-1';
        const ownerMetadataView = {
            path: '/repo', host: 'dev', machineId: 'owner-machine', flavor: 'codex',
            multiProviderPoolPinV1: { v: 1, activeLegIndex: 1, pool: { id: 'work', label: 'Work rotations', models: [],
                legs: ['first', 'second'].map(localId => ({ group: { service: { pluginId: 'test.provider', localId }, groupId: 'work' } })),
            } },
        };
        storage.setState({ sessions: { ...previous.sessions, [sessionId]: createSessionFixture({
            id: sessionId, serverId: 'server-1', accessLevel: 'admin', metadataLayoutVersion: 1,
            ownerMetadataView,
        }) } });
        try {
            const event = (sourceLegIndex: number) => ({
                ...dividerEvent({ v: 1, fromAgentId: 'codex', toAgentId: 'codex', sourceCutoffSeqInclusive: 4 }),
                multiProviderPoolSwitchV1: {
                    v: 1, poolId: 'work', poolLabel: 'Work rotations', sourceLegIndex,
                    sourceServiceId: 'test.provider/first', targetServiceId: 'test.provider/second',
                    modelId: 'target-model', quotaExhaustedCount: 0, exclusionReasons: [],
                },
            });
            const screen = await renderScreen(<>
                <TranscriptEventRow localId="agent-transition:current" event={event(0)} sessionId={sessionId} />
                <TranscriptEventRow localId="agent-transition:earlier" event={event(1)} sessionId={sessionId} />
            </>);
            expect(screen.findAllHostsByTestId('transcript-multi-provider-pool-switch')).toHaveLength(2);
            expect(screen.findAllHostsByTestId('transcript-multi-provider-pool-switch-back')).toHaveLength(1);
        } finally {
            storage.setState(previous, true);
        }
    });

    it('does not trust a valid divider sidecar on an ordinary localId', async () => {
        const screen = await renderScreen(
            <TranscriptEventRow
                localId="ordinary-local-id"
                event={dividerEvent({
                    v: 1,
                    fromAgentId: 'claude',
                    toAgentId: 'codex',
                    sourceCutoffSeqInclusive: 29_979,
                })}
            />,
        );

        expect(screen.findByTestId('transcript-agent-transition-divider')).toBeNull();
    });

    it('refuses a malformed sidecar instead of rendering a half-named boundary', async () => {
        const screen = await renderScreen(
            <TranscriptEventRow localId={DIVIDER_LOCAL_ID} event={dividerEvent({ v: 1, fromAgentId: 'claude' })} />,
        );

        expect(screen.findByTestId('transcript-agent-transition-divider')).toBeNull();
    });

    /**
     * The seed text is blanked the instant the target accepts it, so the only
     * place the reader can still ask "what did the new Agent actually get?" is
     * this boundary. The chip must therefore be a control, and its accessible
     * name has to say so — a screen reader gets no caret.
     */
    it('opens the handed-over context card, carrying the recorded cutoff', async () => {
        modalMock.show.mockClear();
        const screen = await renderScreen(
            <TranscriptEventRow
                sessionId="sess-1"
                localId={DIVIDER_LOCAL_ID}
                event={dividerEvent({
                    v: 1,
                    fromAgentId: 'claude',
                    toAgentId: 'codex',
                    sourceCutoffSeqInclusive: 29_979,
                })}
            />,
        );

        const chip = screen.findByTestId('transcript-agent-transition-divider-chip');
        expect(chip?.props.accessibilityRole).toBe('button');
        expect(chip?.props.accessibilityLabel)
            .toContain(t('session.agentContinuation.handedOver.open'));

        screen.pressByTestId('transcript-agent-transition-divider-chip');

        expect(modalMock.show).toHaveBeenCalledTimes(1);
        const shown = shownModals()[0];
        expect(shown?.props.sessionId).toBe('sess-1');
        expect(shown?.props.sourceCutoffSeqInclusive).toBe(29_979);
        // A fresh-target boundary had no lower bound, and none is invented.
        expect(shown?.props.returningAgentLastSeenSeqInclusive).toBeNull();
        const jumpToCutoff = shown?.props.onJumpToCutoff;
        if (typeof jumpToCutoff !== 'function') throw new Error('Missing cutoff action');
        jumpToCutoff();
        expect(setParams).toHaveBeenCalledWith({ jumpSeq: 'at-or-before:29979' });
    });

    /**
     * A NATIVE RETURN handed over only the away-delta, and the divider is the
     * only surviving record of the bound that produced it — the device-local
     * departure record it came from is overwritten by the next departure. If the
     * row drops it here, the card rebuilds the FULL prefix and shows the reader
     * more than was actually handed over.
     */
    it('carries a native return’s recorded delta bound through to the card', async () => {
        modalMock.show.mockClear();
        const screen = await renderScreen(
            <TranscriptEventRow
                sessionId="sess-1"
                localId={DIVIDER_LOCAL_ID}
                event={dividerEvent({
                    v: 1,
                    fromAgentId: 'codex',
                    toAgentId: 'claude',
                    sourceCutoffSeqInclusive: 29_979,
                    returningAgentLastSeenSeqInclusive: 29_130,
                })}
            />,
        );
        screen.pressByTestId('transcript-agent-transition-divider-chip');

        const shown = shownModals()[0];
        expect(shown?.props.returningAgentLastSeenSeqInclusive).toBe(29_130);
        expect(shown?.props.sourceCutoffSeqInclusive).toBe(29_979);
    });

    /**
     * `0` is a recorded cutoff meaning "nothing was carried over" — a fact, not
     * an absence — so it must survive to the card, which says a different
     * sentence for it. It offers no jump: there is no earlier message to land on.
     */
    it('carries a recorded empty cutoff through as a fact, with no jump', async () => {
        modalMock.show.mockClear();
        const emptyScreen = await renderScreen(
            <TranscriptEventRow
                sessionId="sess-1"
                localId={DIVIDER_LOCAL_ID}
                event={dividerEvent({
                    v: 1,
                    fromAgentId: 'claude',
                    toAgentId: 'codex',
                    sourceCutoffSeqInclusive: 0,
                })}
            />,
        );
        emptyScreen.pressByTestId('transcript-agent-transition-divider-chip');

        const props = shownModals().map((shown) => shown.props);
        expect(props[0]?.sourceCutoffSeqInclusive).toBe(0);
        expect(props[0]?.onJumpToCutoff).toBeNull();
    });

    it('stays an inert boundary where the host renders the event without Session context', async () => {
        // Without a Session there is nothing to rebuild against, and a chip that
        // opens a card which can only fail is worse than no chip.
        const screen = await renderScreen(
            <TranscriptEventRow localId={DIVIDER_LOCAL_ID} event={dividerEvent({ v: 1, fromAgentId: 'claude', toAgentId: 'codex', sourceCutoffSeqInclusive: 29_979 })} />,
        );

        expect(screen.findByTestId('transcript-agent-transition-divider-chip')?.props.accessibilityRole)
            .not.toBe('button');
    });
});
