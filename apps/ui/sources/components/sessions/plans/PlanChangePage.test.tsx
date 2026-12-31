import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { act, pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import { storage } from '@/sync/domains/state/storage';

import { PlanChangePage } from './PlanChangePage';
import { mountPlanSaveHome } from './planSaveHomeTestHelpers';

const router = vi.hoisted(() => ({ current: null as null | ReturnType<typeof createExpoRouterMock> }));
vi.mock('expo-router', async () => {
    router.current = (await import('@/dev/testkit/mocks/router')).createExpoRouterMock();
    return router.current.module;
});

installDisconnectedServerSocketBoundary();
afterEach(standardCleanup);

const SOURCE = { kind: 'native_exit_plan', id: 'plan-request' } as const;

/** A job saved from an Agent's plan, and the same request as the Session now has it: with a changed plan. */
async function openChange(revised: boolean = false, firstReadFails: boolean = false) {
    const home = await mountPlanSaveHome({ versioned: true });
    const card = await home.mount({ ...home.offer, title: undefined, source: SOURCE });
    await act(async () => { await card.getCurrent().save(); });
    const saved = card.getCurrent().saved!;
    await card.unmount();
    const requestId = revised ? 'revised-plan-request' : SOURCE.id;
    storage.getState().applySessions([createSessionFixture({
        id: 'lead', serverId: home.offer.serverId!,
        agentState: { controlledByUser: false, requests: { [requestId]: { tool: 'ExitPlanMode', createdAt: 2,
            ...(revised ? { revisesPlanRequestId: SOURCE.id } : {}), arguments: {
            plan: '# Kontor Pay brings its own payment page\n\nSo we show theirs instead of building one.',
            milestones: [{ id: 'shop', title: 'Open the shop' }],
            tasks: [{ id: 'build', title: 'Build' }, { id: 'pay', title: 'Show their payment page', milestoneId: 'shop' }],
        } } } },
    })]);
    if (firstReadFails) home.onNextLookup(async () => Response.json({ error: 'unavailable' }, { status: 503 }));
    const screen = await renderScreen(<PlanChangePage sessionId="lead" serverId={home.offer.serverId!} source={SOURCE} />);
    await vi.waitFor(() => expect(screen.findByTestId(firstReadFails ? 'plan-change-again' : 'plan-change-use')).toBeTruthy());
    return { home, saved, screen, words: () => screen.getTextContent() };
}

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

it('changes nothing and says who began when the job moved on while the person was reading', async () => {
    const { home, saved, screen, words } = await openChange();
    home.begin(saved.tasks[1]!.taskId);
    await pressTestInstanceAsync(screen.findByTestId('plan-change-use')!);
    await vi.waitFor(() => expect(screen.findByTestId('plan-change-note')).toBeTruthy());
    expect(words()).toContain('Nothing was changed yet');
    expect(words()).toContain('“Review” began while you were looking');
    expect(words()).toContain('Somebody works on it, and it doesn’t change');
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
