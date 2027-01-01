import * as React from 'react';
import type { TranscriptSessionPort } from '../../../../../cli/src/api/session/transcriptPort';
import type { SessionPlanOfferV1 } from '@happier-dev/protocol/messages/structured/sessionPlanOfferV1';
import { TodoItemV1StoredSchema } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import { act, createTestSessionTranscriptSource, makeToolCall, makeToolViewProps, pressTestInstanceAsync, renderHook, renderScreen, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { PlanChangePage } from './PlanChangePage';
import { useOfferedPlan } from './useOfferedPlan';
import { mountPlanSaveHome } from './planSaveHomeTestHelpers';

const router = vi.hoisted(() => ({ current: null as null | ReturnType<typeof createExpoRouterMock> }));
vi.mock('expo-router', async () => {
    router.current = (await import('@/dev/testkit/mocks/router')).createExpoRouterMock();
    return router.current.module;
});

vi.mock('@/components/ui/popover/Popover', async importOriginal => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal);
});

installDisconnectedServerSocketBoundary();
afterEach(standardCleanup);

const SOURCE = { kind: 'native_exit_plan', id: 'plan-request' } as const;

/** A job saved from an Agent's plan, and the same request as the Session now has it: with a changed plan. */
async function openChange(revised: boolean = false, firstReadFails: boolean = false, chooseFromCard: boolean = false) {
    const requestId = revised ? 'revised-plan-request' : SOURCE.id;
    const request = { tool: 'ExitPlanMode', createdAt: 2,
        ...(revised ? { revisesPlanRequestId: SOURCE.id } : {}), arguments: {
            plan: '# Kontor Pay brings its own payment page\n\nSo we show theirs instead of building one.',
            milestones: [{ id: 'shop', title: 'Open the shop' }],
            tasks: [{ id: 'build', title: 'Build' }, { id: 'pay', title: 'Show their payment page', milestoneId: 'shop',
                ...(chooseFromCard ? { agent: 'at_start' } : {}) },
            ...(chooseFromCard ? [{ id: 'confirm', title: 'Confirm the payment', agent: 'at_start' }] : [])],
        },
    };
    const agentState = { controlledByUser: false, requests: { [requestId]: request } };
    const session = createSessionFixture({ id: 'lead', active: chooseFromCard, agentState });
    const home = await mountPlanSaveHome({ versioned: true,
        readSession: async () => Response.json(createPlainSessionByIdResponseFixture(session)),
    });
    const card = await home.mount({ ...home.offer, title: undefined, source: SOURCE });
    await act(async () => { await card.getCurrent().save(); });
    const saved = card.getCurrent().saved!;
    await card.unmount();
    const serverId = home.offer.serverId!;
    const scopedSession = { ...session, serverId };
    storage.getState().applySessions([scopedSession]);
    if (chooseFromCard) {
        const { ExitPlanToolView } = await import('@/components/tools/renderers/workflow/ExitPlanToolView');
        const { ModalProvider } = await import('@/modal/ModalProvider');
        const { deriveTranscriptInteractionFromSession } = await import('@/utils/sessions/deriveTranscriptInteraction');
        const navigate = vi.fn<(href: string) => void>();
        const source = createTestSessionTranscriptSource({
            serverId, sessionId: 'lead', agentState, navigate, interaction: deriveTranscriptInteractionFromSession(scopedSession),
            actions: { respondToPermission: async () => {}, answerUserAction: async () => {}, abort: async () => {}, submitMessage: async () => {} },
        });
        const tool = makeToolCall({ name: 'ExitPlanMode', input: request.arguments, state: 'running', completedAt: null,
            permission: { id: requestId, status: 'pending', requestCreatedAt: 2,
                ...(revised ? { revisesPlanRequestId: SOURCE.id } : {}) } });
        const offer = await renderWithSessionTranscriptSource(<ModalProvider>
            <ExitPlanToolView {...makeToolViewProps(tool, { sessionId: 'lead', serverId })} />
        </ModalProvider>, { ...source, kind: 'app' });
        await vi.waitFor(() => expect(offer.findByTestId('plan-task-save-compare')).toBeTruthy());
        await offer.pressByTestIdAsync('plan-step-agent:pay');
        await vi.waitFor(() => expect(offer.findByTestId('plan-step-agent-option:lead')).toBeTruthy());
        await offer.pressByTestIdAsync('plan-step-agent-option:lead');
        await vi.waitFor(() => expect(offer.getTextContent(offer.findByTestId('plan-step-agent:pay')!)).toContain(t('session.planOutput.thisChat')));
        await offer.pressByTestIdAsync('plan-task-save-compare');
        const href = new URL(navigate.mock.calls[0]![0], 'https://app.test');
        expect(href.searchParams.get('plan')).toBe(requestId);
        router.current!.module.router.setParams({ id: 'lead', serverId: href.searchParams.get('serverId')!,
            from: href.searchParams.get('from')!, plan: href.searchParams.get('plan')! });
        await offer.unmount();
        const { WorkspaceRouteBody } = await import('@/app/(app)/session/[id]/plan-change');
        const screen = await renderScreen(<WorkspaceRouteBody />);
        await vi.waitFor(() => expect(screen.findByTestId('plan-change-use')).toBeTruthy());
        return { home, saved, screen, words: () => screen.getTextContent() };
    }
    if (firstReadFails) home.onNextLookup(async () => Response.json({ error: 'unavailable' }, { status: 503 }));
    const screen = await renderScreen(<PlanChangePage sessionId="lead" serverId={home.offer.serverId!} source={{ ...SOURCE, id: requestId }} />);
    await vi.waitFor(() => expect(screen.findByTestId(firstReadFails ? 'plan-change-again' : 'plan-change-use')).toBeTruthy());
    return { home, saved, screen, words: () => screen.getTextContent() };
}

it('uses one saved job across Session plan offers and reloads their change page from the transcript', async () => {
    const { AgentStateRequestStore } = await import('../../../../../cli/src/agent/permissions/agentStateRequestStore');
    const { SessionPlanOfferV1Schema } = await import('@happier-dev/protocol/messages/structured/sessionPlanOfferV1');
    const { SessionPlanOfferMessageCard } = await import('./messages/SessionPlanOfferMessageCard');
    const { ModalProvider } = await import('@/modal/ModalProvider');
    const { deriveTranscriptInteractionFromSession } = await import('@/utils/sessions/deriveTranscriptInteraction');
    type SessionPort = NonNullable<ConstructorParameters<typeof AgentStateRequestStore>[0]['session']>;
    let agentState: NonNullable<ReturnType<NonNullable<SessionPort['getAgentStateSnapshot']>>> = { controlledByUser: false };
    const rows = new Map<string, { id: string; localId: string; seq: number; createdAt: number; updatedAt: number; content: unknown }>();
    const updateAgentState: SessionPort['updateAgentState'] = updater => { agentState = updater(agentState); };
    const enqueueAgentMessageCommitted: NonNullable<TranscriptSessionPort['enqueueAgentMessageCommitted']> =
        async (agentId, data, options) => {
            const { localId, createdAt, updatedAt, meta } = options ?? {};
            if (!localId || createdAt === undefined) throw new Error('Expected a stable offer row');
            const seq = rows.get(localId)?.seq ?? rows.size + 1;
            rows.set(localId, { id: localId, localId, seq, createdAt, updatedAt: updatedAt ?? createdAt,
                content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId, data }, meta } } });
            return { persisted: true, delivered: true };
        };
    const store = new AgentStateRequestStore({
        logPrefix: '[plan change test]',
        session: {
            sessionId: 'lead', getAgentStateSnapshot: () => agentState,
            updateAgentState, updateAgentStateRequestSettlement: async updater => { await updateAgentState(updater); },
            enqueueAgentMessageCommitted,
        },
    });
    const readMessages = async () => Response.json({
        messages: [...rows.values()].reverse(), hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
    });
    const home = await mountPlanSaveHome({ versioned: true, readMessages });
    const serverId = home.offer.serverId!;
    const navigate = vi.fn<(href: string) => void>();
    const trackerDestination = {
        source: { pluginId: 'happier.linear', localId: 'issues' },
        sourceInstanceId: '199bcf49-ad27-419a-9954-7a2c661b313d', kindId: 'issue',
    };
    const publish = async (offerId: string, createdAt: number, title: string) => {
        const revisionOf = agentState.waitingSessionPlanOfferV1?.offer;
        await store.publishSessionPlanOffer({ createdAt, offer: { offerId, mode: 'continue', held: false, status: 'continuing',
            plan: { summary: title, sections: [], ...(offerId === 'third' ? { trackerDestination } : {}),
                tasks: [{ id: 'build', title }, { id: 'review', title: 'Review', blockedBy: ['build'] }] } } }, { revisionOf });
        const offer = SessionPlanOfferV1Schema.parse(agentState.waitingSessionPlanOfferV1?.offer);
        const session = createSessionFixture({ id: 'lead', serverId, active: true, agentState: AgentStateSchema.parse(agentState) });
        storage.getState().applySessions([session]);
        const source = createTestSessionTranscriptSource({
            serverId, sessionId: 'lead', agentState: session.agentState, navigate, interaction: deriveTranscriptInteractionFromSession(session),
            actions: { respondToPermission: async () => {}, answerUserAction: async () => {}, abort: async () => {}, submitMessage: async () => {} },
        });
        return renderWithSessionTranscriptSource(<ModalProvider>
            <SessionPlanOfferMessageCard offer={offer} sessionId="lead" serverId={serverId} canSendMessages />
        </ModalProvider>, { ...source, kind: 'app' });
    };

    const first = await publish('first', 1, 'Build our checkout');
    await vi.waitFor(() => expect(first.findByTestId('plan-card-save')).toBeTruthy());
    await first.pressByTestIdAsync('plan-card-save');
    await vi.waitFor(() => expect(first.findByTestId('plan-task-save-open')).toBeTruthy());
    const originalIds = home.taskIds();
    expect(originalIds).toHaveLength(3);
    await first.pressByTestIdAsync('plan-task-save-open');
    const originalJob = navigate.mock.calls[0]![0];
    navigate.mockClear();
    await first.unmount();

    const writes = home.writes;
    const second = await publish('second', 2, 'Build our checkout');
    await vi.waitFor(() => expect(second.findByTestId('plan-task-save-open')).toBeTruthy());
    expect(second.findByTestId('plan-task-save-compare')).toBeNull();
    expect(second.findByTestId('plan-card-save')).toBeNull();
    expect(home.writes).toBe(writes);
    await second.unmount();

    const third = await publish('third', 3, 'Use their payment page');
    const compareId = 'plan-task-save-compare';
    await vi.waitFor(() => expect(third.findByTestId(compareId) ?? third.findByTestId('plan-card-save')).toBeTruthy());
    if (third.findByTestId('plan-card-save')) {
        await third.pressByTestIdAsync('plan-card-save');
        await vi.waitFor(() => expect(third.findByTestId('plan-task-save-open')).toBeTruthy());
    }
    expect(home.taskIds()).toEqual(originalIds);
    await third.pressByTestIdAsync(compareId);
    const href = new URL(navigate.mock.calls[0]![0], 'https://app.test');
    const from = href.searchParams.get('from')!;
    const plan = href.searchParams.get('plan')!;
    expect({ from, plan }).toEqual({ from: 'session_plan_offer', plan: 'first' });
    await third.unmount();

    const source = { kind: 'session_plan_offer', id: 'first' } as const;
    const owner = await renderHook(() => useOfferedPlan('lead', serverId, source));
    await vi.waitFor(() => expect(owner.getCurrent()).toMatchObject({ kind: 'read', plan: { trackerDestination } }));
    await owner.unmount();

    const latest = agentState.waitingSessionPlanOfferV1!;
    await store.updateSessionPlanOffer(latest, { ...latest, offer: { ...latest.offer, status: 'started' } });
    await store.publishSessionPlanOffer({ createdAt: 4, offer: { ...latest.offer, offerId: 'unrelated', status: 'continuing',
        revisesOfferId: undefined, plan: { ...latest.offer.plan, summary: 'An unrelated new plan' } } }, {});

    storage.getState().applySessions([createSessionFixture({ id: 'lead', serverId, agentState: null, accessLevel: 'edit' })]);
    expect(JSON.stringify([...rows.values()])).not.toContain(trackerDestination.sourceInstanceId);
    const { WorkspaceRouteBody } = await import('@/app/(app)/session/[id]/plan-change');
    router.current!.module.router.setParams({ id: 'lead', serverId, from, plan });
    const screen = await renderScreen(<WorkspaceRouteBody />);
    await vi.waitFor(() => expect(screen.findByTestId('plan-change-use')).toBeTruthy());
    expect(screen.getTextContent()).toContain('Use their payment page');
    expect(home.batches).toHaveLength(0);
    await screen.pressByTestIdAsync('plan-change-use');
    await vi.waitFor(() => expect(router.current!.spies.replace).toHaveBeenCalledWith(originalJob));
    expect(home.batches).toHaveLength(1);
    expect(home.batches[0]!.removals).toHaveLength(1);
    expect(home.taskIds()).toHaveLength(originalIds.length);
    const written = home.batches[0]!.writes.flatMap(({ content }) =>
        content.t === 'plain' ? [TodoItemV1StoredSchema.parse(content.v)] : []);
    expect(written.map(task => task.title)).toContain('Use their payment page');
});

const TRACKER = { source: { pluginId: 'happier.linear', localId: 'issues' }, sourceInstanceId: '199bcf49-ad27-419a-9954-7a2c661b313d', kindId: 'issue' };
/** The Session's own plan, waiting for its owner. */
function offerPlan(serverId: string, ids: readonly string[], tracked: boolean) {
    const offer = { offerId: 'second', revisesOfferId: 'first', mode: 'wait', held: true, status: 'waiting', plan: {
        summary: 'Open the shop', sections: [], tasks: ids.map(id => ({ id, title: `Do ${id}` })), ...(tracked ? { trackerDestination: TRACKER } : {}),
    } } satisfies SessionPlanOfferV1;
    const session = createSessionFixture({ id: 'lead', serverId, active: true, agentState: { controlledByUser: false, waitingSessionPlanOfferV1: { createdAt: 2, offer } } });
    storage.getState().applySessions([session]);
    return { offer, session };
}
/** Whether any Task was saved to go out as an issue. */
const goesToTracker = (tasks: readonly unknown[]) => tasks.some(task => JSON.stringify(task).includes('"creationIntent":"tracker_copy"'));

it.each([true, false])('saves for the tracker from the card only where the card names it (%s)', async (tracked) => {
    const { SessionPlanOfferMessageCard } = await import('./messages/SessionPlanOfferMessageCard');
    const { ModalProvider } = await import('@/modal/ModalProvider');
    const { deriveTranscriptInteractionFromSession } = await import('@/utils/sessions/deriveTranscriptInteraction');
    const home = await mountPlanSaveHome({ versioned: true });
    const serverId = home.offer.serverId!;
    const { offer, session } = offerPlan(serverId, ['build', 'review'], tracked);
    const source = createTestSessionTranscriptSource({
        serverId, sessionId: 'lead', agentState: session.agentState!, navigate: vi.fn(), interaction: deriveTranscriptInteractionFromSession(session),
        actions: { respondToPermission: async () => {}, answerUserAction: async () => {}, abort: async () => {}, submitMessage: async () => {} },
    });
    // The public copy of the offer never carries the destination.
    const { trackerDestination: _private, ...plan } = { trackerDestination: undefined, ...offer.plan };
    const screen = await renderWithSessionTranscriptSource(<ModalProvider>
        <SessionPlanOfferMessageCard offer={{ ...offer, plan: { ...plan, tasks: [...plan.tasks], sections: [] } }} sessionId="lead" serverId={serverId} canSendMessages />
    </ModalProvider>, { ...source, kind: 'app' });
    await vi.waitFor(() => expect(screen.findByTestId('plan-card-save')).toBeTruthy());
    if (tracked) await vi.waitFor(() => expect(screen.findByTestId('plan-card-tracker')).toBeTruthy());
    else expect(screen.findByTestId('plan-card-tracker')).toBeNull();
    await screen.pressByTestIdAsync('plan-card-save');
    await vi.waitFor(() => expect(home.taskIds()).toHaveLength(3));
    expect(goesToTracker(await home.taskStore.list())).toBe(tracked);
});

it.each([
    { version: 'with a new part', tasks: ['build', 'pay'], sends: true },
    { version: 'that only leaves one out', tasks: ['build'], sends: false },
])('names the tracker on the change page and saves for it only for a version $version', async ({ tasks, sends }) => {
    const home = await mountPlanSaveHome({ versioned: true });
    const source = { kind: 'session_plan_offer', id: 'first' } as const;
    const card = await home.mount({ ...home.offer, title: undefined, source, tasks: ['build', 'review', 'send'].map(id => ({ id, title: `Do ${id}` })) });
    await act(async () => { await card.getCurrent().save(); });
    await card.unmount();
    offerPlan(home.offer.serverId!, tasks, true);
    const screen = await renderScreen(<PlanChangePage sessionId="lead" serverId={home.offer.serverId!} source={source} />);
    await vi.waitFor(() => expect(screen.findByTestId('plan-change-use')).toBeTruthy());
    if (sends) await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('session.planOutput.trackerPlannedNew', { place: 'Linear', count: 1 })));
    else expect(screen.findByTestId('plan-change-tracker')).toBeNull();
    await pressTestInstanceAsync(screen.findByTestId('plan-change-use')!);
    await vi.waitFor(() => expect(home.batches).toHaveLength(1));
    expect(goesToTracker(home.batches[0]!.writes)).toBe(sends);
});

it('reads the changed plan from its address, says what it would do, and goes to the job once it is used', async () => {
    const { home, saved, screen, words } = await openChange();
    for (const text of ['Kontor Pay brings its own payment page', 'So we show theirs instead of building one.', 'Show their payment page', 'Review', 'Open the shop']) {
        expect(words()).toContain(text);
    }
    expect(home.batches).toHaveLength(0);
    await pressTestInstanceAsync(screen.findByTestId('plan-change-use')!);
    await vi.waitFor(() => expect(router.current!.spies.replace).toHaveBeenCalledWith(expect.stringContaining(saved.jobTaskId!)));
    expect(home.batches[0]!.removals.map(({ taskId }) => taskId)).toEqual([saved.tasks[1]!.taskId]);
});

it('repair 2 shows both the authored and the picked Agent and saves the choices on See changes', async () => {
    const { home, screen, words } = await openChange(true, false, true);
    expect(words()).toContain(t('session.planOutput.thisChat'));
    expect(words()).toContain(t('session.planOutput.chosenAtStart'));
    expect(screen.findByTestId('plan-step-agent:pay')).toBeTruthy();
    await screen.pressByTestIdAsync('plan-step-agent:confirm');
    await vi.waitFor(() => expect(screen.findByTestId('plan-step-agent-option:lead')).toBeTruthy());
    await screen.pressByTestIdAsync('plan-step-agent-option:lead');
    await vi.waitFor(() => expect(screen.getTextContent(screen.findByTestId('plan-step-agent:confirm')!)).toContain(t('session.planOutput.thisChat')));
    await screen.pressByTestIdAsync('plan-change-use');
    await vi.waitFor(() => expect(home.batches).toHaveLength(1));
    const written = home.batches[0]!.writes.flatMap(({ content }) =>
        content.t === 'plain' ? [TodoItemV1StoredSchema.parse(content.v)] : []);
    expect(written.filter(task => task.planWorker).map(task => [task.title, task.planWorker?.agent]))
        .toEqual(expect.arrayContaining([['Show their payment page', 'lead'], ['Confirm the payment', 'lead']]));
});

it('names where the change belongs, and leads back to the Tasks page and to the job', async () => {
    const { saved, screen } = await openChange();
    expect(screen.findByTestId('plan-change-place.title')).toBeTruthy();
    await pressTestInstanceAsync(screen.findByTestId('plan-change-job')!);
    expect(router.current!.spies.push).toHaveBeenLastCalledWith(expect.stringContaining(saved.jobTaskId!));
    await pressTestInstanceAsync(screen.findByTestId('plan-change-tasks')!);
    expect(router.current!.spies.push).toHaveBeenLastCalledWith(expect.not.stringContaining(saved.jobTaskId!));
});

it('opens the newest revision from the saved job address with only the new request loaded', async () => {
    const { home, saved, screen, words } = await openChange(true);
    expect(words()).toContain('Show their payment page');
    expect(home.batches).toHaveLength(0);
    await pressTestInstanceAsync(screen.findByTestId('plan-change-use')!);
    await vi.waitFor(() => expect(router.current!.spies.replace).toHaveBeenCalledWith(expect.stringContaining(saved.jobTaskId!)));
    expect(home.batches).toHaveLength(1);
});

it('keeps reading while its Session is not there, and leads back when the Session is gone', async () => {
    const readSession = vi.fn(async () => Response.json({ error: 'Session not found' }, { status: 404 }));
    const home = await mountPlanSaveHome({ versioned: true, readSession, readMessages: () => new Promise<Response>(() => {}) });
    const serverId = home.offer.serverId!;
    const page = await renderScreen(<PlanChangePage sessionId="not-loaded" serverId={serverId} source={SOURCE} />);
    expect(page.findByTestId('plan-change-page')).toBeTruthy();
    expect(page.getTextContent()).not.toContain(t('session.planOutput.changesUnavailable'));
    await page.unmount();

    storage.getState().applySessions([createSessionFixture({ id: 'lead', serverId, accessLevel: 'edit', agentState: null })]);
    const { WorkspaceRouteBody } = await import('@/app/(app)/session/[id]/plan-change');
    router.current!.module.router.setParams({ id: 'lead', serverId, from: SOURCE.kind, plan: SOURCE.id });
    const screen = await renderScreen(<WorkspaceRouteBody />);
    expect(screen.findByTestId('plan-change-page')).toBeTruthy();
    await act(async () => { storage.getState().deleteSession('lead', serverId); });
    await vi.waitFor(() => expect(screen.findByTestId('session-invalid-link')).toBeTruthy());
});

it.each(['none', 'transcript', 'metadata'] as const)('reads the newest offer through a cold teammate link (retry: %s)', async retry => {
    let fail = retry === 'transcript';
    let deferSession = false;
    let metadataVersion = retry === 'metadata' ? 1 : 2;
    let finishSession!: (response: Response) => void;
    const staleSession = new Promise<Response>(resolve => { finishSession = resolve; });
    let finishMessages!: (response: Response) => void;
    const messagePage = new Promise<Response>(resolve => { finishMessages = resolve; });
    const readMessages = vi.fn(() => fail
        ? Promise.resolve(Response.json({ error: 'unavailable' }, { status: 503 }))
        : messagePage);
    const readSession = vi.fn(async () => deferSession ? staleSession : sessionReply(metadataVersion));
    const home = await mountPlanSaveHome({ versioned: true, readMessages, readSession });
    function sessionReply(metadataVersion: number) {
        return Response.json(createPlainSessionByIdResponseFixture(createSessionFixture({
            id: 'lead', accessLevel: 'edit', canApprovePermissions: true, metadataVersion,
        })));
    }
    const card = await home.mount({ ...home.offer, title: undefined, source: SOURCE });
    await act(async () => { await card.getCurrent().save(); });
    const saved = card.getCurrent().saved!;
    await card.unmount();
    const offer = { tool: 'ExitPlanMode', createdAt: 2, revisesPlanRequestId: SOURCE.id, arguments: {
        plan: 'Use the shared payment page',
        tasks: [{ id: 'build', title: 'Build' }, { id: 'pay', title: 'Use their payment page' }],
    } };
    const { projectSessionMetadataForRecipient } = await import('../../../../../server/sources/app/session/metadata/sessionMetadataRecipientProjection');
    const recipient = projectSessionMetadataForRecipient({
        session: { accountId: 'session-owner', encryptionMode: 'e2ee', metadata: 'shared',
            metadataLayoutVersion: 1, metadataVersion: 1, agentState: JSON.stringify({ requests: { revised: offer } }), agentStateVersion: 1,
            ownerMetadata: { t: 'encrypted', c: 'oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==' } },
        recipient: { type: 'shared', accountId: 'owner', ownerAccountMode: 'e2ee' },
    });
    if (recipient.agentState !== null) throw new Error('Home exposed the private request ledger');
    const serverId = home.offer.serverId!;
    const observeHydration = async () => {
        const { sync } = await import('@/sync/sync');
        await expect(sync.ensureSessionVisibleForMessageRoute('lead', { serverId, hydrateMessages: false, forceRefresh: true }))
            .resolves.toMatchObject({ kind: 'available' });
        const state = storage.getState();
        const current = state.sessionListRowsByServerId[serverId]?.lead;
        expect(current).toMatchObject({ metadataVersion: 1 });
        state.mergeSessionListRowsForServerScope(serverId, [{ ...current!, metadataVersion: 2 }]);
        deferSession = true;
        readSession.mockClear();
        const calls = vi.spyOn(sync, 'ensureSessionVisibleForMessageRoute');
        onTestFinished(() => { calls.mockRestore(); });
        return calls;
    };
    const hydrate = retry === 'metadata' ? await observeHydration() : null;
    if (!hydrate) {
        storage.getState().applySessions([createSessionFixture({ id: 'lead', serverId,
            accessLevel: 'edit', canApprovePermissions: true, agentState: recipient.agentState })]);
    }
    function permissionRow(id: string, createdAt: number, status: 'pending' | 'denied', input: unknown, revisesPlanRequestId?: string) {
        const localId = `permission-request:${id}:${createdAt}:${status === 'pending' ? 'pending' : 'settled'}`;
        return { id: localId, localId, seq: status === 'pending' ? createdAt : createdAt + 1,
            createdAt: status === 'pending' ? createdAt : createdAt + 1, updatedAt: createdAt,
            content: { t: 'plain', v: {
                role: 'agent', content: { type: 'acp', agentId: 'happier', data: {
                    type: 'tool-call', callId: id, id: localId, name: 'ExitPlanMode', input,
                    permission: { id, status, ...(revisesPlanRequestId ? { revisesPlanRequestId } : {}),
                        ...(status === 'pending' ? { nativeChoices: { requirementId: id, source: 'native-test', choices: [
                            { id: 'allow', label: 'Allow', decision: 'approved', scope: 'once', response: { approved: true } },
                        ] } } : {}) },
                } },
            } },
        };
    }
    const { WorkspaceRouteBody } = await import('@/app/(app)/session/[id]/plan-change');
    router.current!.module.router.setParams({ id: 'lead', serverId: home.offer.serverId!, from: SOURCE.kind, plan: SOURCE.id });
    const screen = await renderScreen(<WorkspaceRouteBody />);
    if (hydrate) {
        await vi.waitFor(() => expect(readSession).toHaveBeenCalled());
        await act(async () => finishSession(sessionReply(1)));
        await expect(hydrate.mock.results[0]?.value).resolves.toMatchObject({ kind: 'awaiting_push' });
        const retryId = 'plan-change-metadata-retry';
        await vi.waitFor(() => expect(screen.findByTestId(retryId)).toBeTruthy());
        expect(screen.findByTestId('plan-change-page')).toBeNull();
        deferSession = false;
        metadataVersion = 2;
        await pressTestInstanceAsync(screen.findByTestId(retryId)!);
    }
    await vi.waitFor(() => expect(readMessages).toHaveBeenCalled());
    expect(screen.findByTestId('plan-change-page')).toBeTruthy();
    expect(screen.getTextContent()).not.toContain(t('session.planOutput.changesUnavailable'));
    expect(screen.findByTestId('plan-change-use')).toBeNull();
    if (retry === 'transcript') {
        const retryId = 'session.externalTranscript.loadIssue.retry';
        await vi.waitFor(() => expect(screen.findByTestId(retryId)).toBeTruthy());
        fail = false;
        await pressTestInstanceAsync(screen.findByTestId(retryId)!);
        await vi.waitFor(() => expect(readMessages.mock.calls.length).toBeGreaterThan(1));
    }
    await act(async () => finishMessages(Response.json({ messages: [
        permissionRow('unrelated', 4, 'pending', { plan: 'An unrelated new plan', tasks: [{ id: 'other', title: 'Other' }] }),
        permissionRow(SOURCE.id, 1, 'denied', {}),
        permissionRow('revised', 2, 'pending', offer.arguments, SOURCE.id),
    ], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null })));
    await vi.waitFor(() => expect(screen.findByTestId('plan-change-use')).toBeTruthy());
    expect(screen.getTextContent()).toContain('Use their payment page');
    expect(screen.getTextContent()).not.toContain('An unrelated new plan');
    await pressTestInstanceAsync(screen.findByTestId('plan-change-use')!);
    await vi.waitFor(() => expect(router.current!.spies.replace).toHaveBeenCalledWith(expect.stringContaining(saved.jobTaskId!)));
});

it('changes nothing and says who began when the job moved on while the person was reading', async () => {
    const { home, saved, screen, words } = await openChange();
    home.finish(saved.tasks[0]!.taskId);
    home.begin(saved.tasks[1]!.taskId, 'reviewer');
    await pressTestInstanceAsync(screen.findByTestId('plan-change-use')!);
    await vi.waitFor(() => expect(screen.findByTestId('plan-change-note')).toBeTruthy());
    expect(words()).toContain('Nothing was changed yet');
    expect(words()).toContain('“Review” began while you were looking');
    const working = t('session.planOutput.versionKept', { count: 1 });
    expect(words()).toContain(working);
    const now = Date.now();
    const publish = (seq: number, latestTurnStatus: 'completed' | 'in_progress') => {
        storage.getState().applySessions([createSessionFixture({
            id: 'reviewer', serverId: home.offer.serverId!, seq, updatedAt: now + seq, active: true, activeAt: now + seq,
            latestTurnStatus, latestTurnStatusObservedAt: now + seq,
        })]);
    };
    await act(async () => publish(1, 'completed'));
    expect(words()).toContain(t('session.planOutput.versionStays', { count: 1 }));
    expect(words()).toContain(t('workStatus.pieces.stopped'));
    expect(words()).not.toContain(working);
    await act(async () => publish(2, 'in_progress'));
    expect(words()).toContain(working);
    expect(home.taskIds()).toContain(saved.tasks[1]!.taskId);
    expect(screen.findByTestId('plan-change-use')).toBeTruthy();
});

it('keeps the change in sight and says why when the Home refuses it', async () => {
    const { home, screen, words } = await openChange();
    home.onNextWrite(() => Response.json({ error: 'task_encryption_mode_mismatch' }, { status: 400 }));
    await pressTestInstanceAsync(screen.findByTestId('plan-change-use')!);
    await vi.waitFor(() => expect(screen.findByTestId('plan-change-note')).toBeTruthy());
    expect(words()).toContain('Nothing was changed yet');
    expect(words()).toContain('The tasks could not be saved. Try again.');
    expect(words()).toContain('Show their payment page');
    expect(screen.findByTestId('plan-change-use')).toBeTruthy();
});

it('compares again on Retry when its first read got no answer', async () => {
    const { screen, words } = await openChange(false, true);
    expect(words()).not.toContain('Show their payment page');
    await pressTestInstanceAsync(screen.findByTestId('plan-change-again')!);
    await vi.waitFor(() => expect(screen.findByTestId('plan-change-use')).toBeTruthy());
    expect(words()).toContain('Show their payment page');
});

function nativePlanRow({ id, seq, offered = seq, status = 'pending', input, revisesPlanRequestId }: Readonly<{
    id: string; seq: number; offered?: number; status?: 'pending' | 'approved'; input: unknown;
    revisesPlanRequestId?: string;
}>) {
    const localId = `permission-request:${id}:${offered}:${status === 'pending' ? 'pending' : 'settled'}`;
    return {
        id: localId, localId, seq, createdAt: seq, updatedAt: seq,
        content: { t: 'plain', v: {
            role: 'agent', content: { type: 'acp', agentId: 'happier', data: {
                type: 'tool-call', callId: id, id: localId, name: 'ExitPlanMode', input,
                permission: { id, status, ...(revisesPlanRequestId ? { revisesPlanRequestId } : {}),
                    nativeChoices: { requirementId: 'plan-offer', source: 'native-test', choices: [
                        { id: 'approve', label: 'Approve', decision: 'approved', scope: 'once', response: { approved: true } },
                    ] }, ...(status === 'approved' ? { nativeChoice: { requirementId: 'plan-offer', choiceId: 'approve' } } : {}) },
            } },
        } },
    };
}

it.each([
    { scenario: 'answered by me', accountId: 'owner' },
    { scenario: 'answered by another person and revised later', accountId: 'teammate', revised: true },
    { scenario: 'older than the loaded revision, with a failed older read', revised: true, older: true },
    { scenario: 'no longer in the chat', missing: true },
])('opens a cold plan link when $scenario', async ({ accountId, revised, older, missing }) => {
    const title = 'Use the shared payment page';
    const input = {
        plan: title, tasks: [{ id: 'build', title: 'Build' }, { id: 'pay', title }],
    };
    const offered = nativePlanRow({ id: SOURCE.id, seq: 2, input });
    const answered = nativePlanRow({ id: SOURCE.id, seq: 3, offered: 2, status: 'approved', input: {} });
    const newer = nativePlanRow({ id: 'revised', seq: 5, input: { ...input, plan: '# Newer revision', tasks: [{ id: 'later', title: 'Later task' }] },
        revisesPlanRequestId: revised ? SOURCE.id : undefined });
    const page = (messages: readonly unknown[], nextBeforeSeq: number | null = null) =>
        Response.json({ messages, hasMore: nextBeforeSeq !== null, nextBeforeSeq, nextAfterSeq: null });
    let olderReads = 0;
    const home = await mountPlanSaveHome({ versioned: true,
        readSession: async () => Response.json(createPlainSessionByIdResponseFixture(createSessionFixture({
            id: 'lead', seq: revised || older || missing ? 5 : 3,
            agentState: {
                controlledByUser: false,
                ...(accountId ? { completedRequests: { [SOURCE.id]: {
                    tool: 'ExitPlanMode', arguments: {}, status: 'approved', createdAt: 2, completedAt: 3,
                    permissionDecisionActorV1: { kind: 'accountUser', accountId,
                        relationship: accountId === 'owner' ? 'owner' : 'sharedApprover' },
                } } } : {}),
            },
        }))),
        readMessages: async () => missing ? page([newer]) : page(revised ? [newer, answered, offered] : [answered, offered]),
        ...(older ? { route: async ({ method, url }) => {
            if (method !== 'GET' || url.pathname !== '/v1/sessions/lead/messages') return;
            if (!url.searchParams.has('beforeSeq')) return page([newer], 5);
            return ++olderReads === 1 ? Response.json({ error: 'unavailable' }, { status: 503 }) : page([answered, offered]);
        } } : {}),
    });
    const card = await home.mount({ ...home.offer, title: undefined, source: SOURCE });
    await act(async () => { await card.getCurrent().save(); });
    await card.unmount();
    const writes = home.writes;
    const serverId = home.offer.serverId!;
    const { WorkspaceRouteBody } = await import('@/app/(app)/session/[id]/plan-change');
    router.current!.module.router.setParams({ id: 'lead', serverId, from: SOURCE.kind, plan: SOURCE.id });
    const screen = await renderScreen(<WorkspaceRouteBody />);
    if (missing) {
        const back = 'plan-change-open-session';
        await vi.waitFor(() => expect(screen.findByTestId(back)).toBeTruthy());
        expect(screen.getTextContent()).toContain(t('session.planOutput.planNoLongerInChat'));
        expect(screen.findByTestId('plan-change-transcript-retry')).toBeNull();
        await screen.pressByTestIdAsync(back);
        expect(router.current!.spies.push).toHaveBeenLastCalledWith(`/session/lead?serverId=${serverId}`);
    } else {
        if (older) {
            const retry = 'plan-change-transcript-retry';
            await vi.waitFor(() => expect(screen.findByTestId(retry)).toBeTruthy());
            expect(screen.findByTestId('plan-change-open-session')).toBeNull();
            await screen.pressByTestIdAsync(retry);
            await vi.waitFor(() => expect(olderReads).toBe(2));
        }
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(title));
        expect(screen.findByTestId('plan-change-new')).toBeTruthy();
        expect(screen.getTextContent()).toContain(t(accountId === 'owner' ? 'session.planOutput.startedByYou' : 'session.planOutput.youStarted'));
        expect(screen.getTextContent()).not.toContain('Later task');
    }
    expect(screen.findByTestId('plan-change-use')).toBeNull();
    expect(screen.findByTestId('plan-change-leave')).toBeNull();
    expect(screen.findByTestId('plan-step-agent:pay')).toBeNull();
    expect(home.writes).toBe(writes);
    expect(home.batches).toHaveLength(0);
});
