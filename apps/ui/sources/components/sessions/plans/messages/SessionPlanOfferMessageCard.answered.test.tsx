import * as React from 'react';
import { changeTodoAskV1, TodoItemV1Schema } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { afterEach, expect, it, vi } from 'vitest';

import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { Icon } from '@/components/ui/icons/Icon';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { act, createTestSessionTranscriptSource, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { ModalProvider } from '@/modal/ModalProvider';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { mountPlanSaveHome } from '../planSaveHomeTestHelpers';
import { SessionPlanOfferMessageCard } from './SessionPlanOfferMessageCard';

installDisconnectedServerSocketBoundary();
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
afterEach(standardCleanup);

it('follows a colleague taking work on a started card only while its pane is presented', async () => {
    const home = await mountPlanSaveHome({ versioned: true });
    const serverId = home.offer.serverId!;
    const offerId = 'started-offer';
    const tasks = [{ id: 'build', title: 'Build the shop page' }];
    storage.getState().applySessions([createSessionFixture({ id: 'lead', serverId })]);
    const writer = await home.mount({ ...home.offer, title: undefined,
        source: { kind: 'session_plan_offer', id: offerId }, tasks, visible: false });
    await act(async () => {
        await writer.getCurrent().save(undefined, undefined, new Map([
            ['build', { kind: 'person', id: 'peer', name: 'Taylor' }],
        ]));
    });
    const taskId = writer.getCurrent().saved!.tasks[0]!.taskId;
    await writer.unmount();

    const offer: React.ComponentProps<typeof SessionPlanOfferMessageCard>['offer'] = { offerId, mode: 'wait', held: true, status: 'started',
        plan: { summary: 'Open the shop', sections: [], tasks } };
    const card = (presented: boolean) => <PluginSurfaceFocusEligibilityProvider active={presented}>
        <ModalProvider>
            <SessionPlanOfferMessageCard offer={offer} sessionId="lead" serverId={serverId} canSendMessages />
        </ModalProvider>
    </PluginSurfaceFocusEligibilityProvider>;
    const beforeMount = home.lookups;
    const screen = await renderWithSessionTranscriptSource(card(true), createTestSessionTranscriptSource({ sessionId: 'lead', serverId }));
    const name = t('common.unknown');
    const asked = t('session.planOutput.stepAsked', { name });
    const taken = t('session.planOutput.stepHasIt', { name });
    const open = screen.find(node => node.props.expanded === false && typeof node.props.onPress === 'function');
    await act(async () => open.props.onPress());
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(asked));
    expect(home.lookups - beforeMount).toBe(2);

    const row = await home.taskStore.read(`todo.${taskId}`);
    const answer = changeTodoAskV1(TodoItemV1Schema.parse(row.value), 'take', 'peer', 10);
    if (!answer.ok) throw new Error(answer.reason);
    await home.taskStore.mutate([{ ...row, value: answer.todo }]);

    const beforeChange = home.lookups;
    await act(async () => home.pushTaskChange(1, taskId));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(taken));
    expect(screen.getTextContent()).not.toContain(asked);
    expect(home.lookups - beforeChange).toBe(1);

    const afterChange = home.lookups;
    await act(async () => home.pushTaskChange(2, 'unrelated-task'));
    expect(home.lookups).toBe(afterChange);

    await screen.update(card(false));
    const beforeHidden = home.lookups;
    await act(async () => home.pushTaskChange(3, taskId));
    expect(home.lookups - beforeHidden).toBe(0);
});

it('shows the Bot\'s own face for a saved step and the neutral mark for an unreadable Session', async () => {
    const home = await mountPlanSaveHome({ versioned: true });
    const serverId = home.offer.serverId!;
    const offerId = 'bot-offer';
    const tasks = [{ id: 'build', title: 'Build the shop page' }, { id: 'paint', title: 'Paint the shop' }];
    const lead = createSessionFixture({ id: 'lead', serverId });
    const bot = createSessionFixture({ id: 'bot', serverId, metadata: { ...lead.metadata!, name: 'Shop Bot', bot: { kind: 'bot' } } });
    storage.getState().applySessions([lead, bot]);
    const writer = await home.mount({ ...home.offer, title: undefined,
        source: { kind: 'session_plan_offer', id: offerId }, tasks, visible: false });
    await act(async () => { await writer.getCurrent().save(); });
    const saved = writer.getCurrent().saved!.tasks;
    home.begin(saved.find(task => task.planTaskId === 'build')!.taskId, 'bot');
    home.begin(saved.find(task => task.planTaskId === 'paint')!.taskId, 'unreadable-session');
    await writer.unmount();

    const offer: React.ComponentProps<typeof SessionPlanOfferMessageCard>['offer'] = { offerId, mode: 'wait', held: true, status: 'started',
        plan: { summary: 'Open the shop', sections: [], tasks } };
    const screen = await renderWithSessionTranscriptSource(<ModalProvider>
        <SessionPlanOfferMessageCard offer={offer} sessionId="lead" serverId={serverId} canSendMessages />
    </ModalProvider>, createTestSessionTranscriptSource({ sessionId: 'lead', serverId }));
    const open = screen.find(node => node.props.expanded === false && typeof node.props.onPress === 'function');
    await act(async () => open.props.onPress());
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('session.planOutput.stepHasIt', { name: 'Shop Bot' })));
    expect(screen.getTextContent()).toContain(t('session.planOutput.stepHasIt', { name: t('common.unknown') }));
    const marks = screen.findAllByType(Icon).map(node => node.props.name);
    expect(marks).toContain('chat-circle');
    expect(marks).not.toContain('robot');
    expect(screen.findAllByType(SessionBotFace).length).toBeGreaterThan(0);
});
