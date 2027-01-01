import { act } from 'react';
import { router } from 'expo-router';
import { beforeEach, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';
import { useInboxPanePage } from './useInboxPanePage';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const TASK = '/plugins/happier.triage/tasks/e%2Cfence';
const TASK_IN_LIST = '/plugins/happier.triage/tasks/tasks%2Cmine/e%2Cfence';

beforeEach(() => { vi.mocked(router.replace).mockClear(); });

it('keeps the Inbox open while the page beside it settles its own address, and closes the pane with the entry', async () => {
    const onClose = vi.fn();
    const hook = await renderHook((props: { route: string }) => useInboxPanePage(props.route, onClose), { initialProps: { route: TASK } });
    const { navigation } = hook.getCurrent();
    await act(async () => hook.getCurrent().navigation.replace(TASK_IN_LIST));
    expect(router.replace).not.toHaveBeenCalled();
    expect(hook.getCurrent().pathname).toBe(TASK_IN_LIST);
    expect(hook.getCurrent().navigation).toBe(navigation);

    await act(async () => hook.getCurrent().navigation.replace('/plugins/happier.triage/tasks/tasks%2Cmine'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalled();

    // The next item starts at its own address.
    const next = '/plugins/happier.triage/tasks/e%2Cgate';
    expect((await hook.rerender({ route: next })).pathname).toBe(next);
});

it('leaves the Inbox for another page', async () => {
    const hook = await renderHook(() => useInboxPanePage(TASK, () => {}));
    await act(async () => hook.getCurrent().navigation.replace('/'));
    expect(router.replace).toHaveBeenCalledWith('/');
    expect(hook.getCurrent().pathname).toBe(TASK);
});
