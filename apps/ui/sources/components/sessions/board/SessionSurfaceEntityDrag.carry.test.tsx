// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-gesture-handler', async () => (await import('@/dev/testkit/mocks/gestureHandler')).createGestureHandlerMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
afterEach(() => { standardCleanup(); });
const { useSessionSurfaceEntityDrag } = await import('./SessionSurfaceEntityDrag');

const SCOPE = { serverId: 'home-1', accountId: 'account-1' };
const KINDS = ['home-section'] as const;

let drag!: ReturnType<typeof useSessionSurfaceEntityDrag>;

/** A card that is both the carried source and a drop target, as the Home widget cards are. */
function Card(props: Readonly<{ title: string; accountId?: string; freshKinds?: boolean }>) {
    const scope = { serverId: SCOPE.serverId, accountId: props.accountId ?? SCOPE.accountId };
    drag = useSessionSurfaceEntityDrag({
        scope, isCurrent: () => true, title: props.title,
        getItem: () => ({ kind: 'home-section', scope, sectionId: 'card' }),
        target: {
            acceptedKinds: props.freshKinds ? [...KINDS] : KINDS,
            resolve: () => ({ status: 'refused', reason: { code: 'test', message: 'test' } }),
            execute: async () => ({ status: 'applied' }),
        },
    });
    return null;
}

async function pickUp() {
    await act(async () => { expect(drag.runtime.begin(drag.sourceId, 'keyboard')).not.toBeNull(); });
    expect(drag.runtime.getSnapshot()).toMatchObject({ phase: 'carrying', sourceId: drag.sourceId });
}

it.each([false, true])('keeps the active carry through an equivalent target rerender (new kinds array: %s)', async freshKinds => {
    const screen = await renderScreen(<Card title="Card" freshKinds={freshKinds} />);
    await pickUp();
    await screen.update(<Card title="Renamed card" freshKinds={freshKinds} />);
    await screen.update(<Card title="Renamed again" freshKinds={freshKinds} />);
    expect(drag.runtime.getSnapshot()).toMatchObject({ phase: 'carrying', sourceId: drag.sourceId });
    await act(async () => { drag.runtime.cancel(); });
});

it('retires the carry when the source unmounts', async () => {
    const screen = await renderScreen(<Card title="Card" freshKinds />);
    await pickUp();
    const { runtime } = drag;
    await screen.update(<></>);
    expect(runtime.getSnapshot().phase).toBe('idle');
});

it('retires the carry when the Account changes', async () => {
    const screen = await renderScreen(<Card title="Card" />);
    await pickUp();
    await screen.update(<Card title="Card" accountId="account-2" />);
    expect(drag.runtime.getSnapshot().phase).toBe('idle');
});
