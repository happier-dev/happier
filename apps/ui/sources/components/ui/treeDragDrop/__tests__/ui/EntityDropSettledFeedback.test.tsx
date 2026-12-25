import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import type { EntityDropAdmissionV1, EntityDropOutcomeV1 } from '@happier-dev/protocol/plugins/ui';
import { Platform, Text } from 'react-native';

import { renderScreen } from '@/dev/testkit';
import { createEntityDragDropRuntime } from '../../entityDragDropRuntime';
import { EntityDropSettledFeedback } from '../../ui/EntityDropSettledFeedback';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock();
});

const scope = { serverId: 'home-a', accountId: 'account-a' };
const originalWindow = (globalThis as { window?: unknown }).window;
const originalPlatform = Platform.OS;

afterEach(() => {
    (globalThis as { window?: unknown }).window = originalWindow;
    Object.defineProperty(Platform, 'OS', { value: originalPlatform, configurable: true });
});

/** A Session row carried onto a lead whose owner answers later (DnD lab ST4). */
async function lateSettlement(outcome: EntityDropOutcomeV1, options: Readonly<{ window?: object }> = {}) {
    const runtime = createEntityDragDropRuntime();
    const source = { id: 'source', scope,
        getItem: () => ({ kind: 'session' as const, scope, address: { serverId: scope.serverId, sessionId: 'review' } }),
        isCurrent: () => true, describe: () => ({ title: 'Review #2481' }) };
    const retireSource = runtime.registerSource(source);
    const admission: EntityDropAdmissionV1 = { status: 'allowed', effect: { actionId: 'session.manager.set', input: {},
        preview: { verb: 'Report to Fix settings', target: 'Fix settings', consequence: 'Reports to it · both keep running' } } };
    let finish = (_outcome: EntityDropOutcomeV1) => {};
    runtime.registerTarget({ id: 'lead', scope, acceptedKinds: ['session'], getBounds: () => ({ x: 0, y: 0, width: 100, height: 100 }),
        resolve: () => admission, execute: () => new Promise<EntityDropOutcomeV1>(resolve => { finish = resolve; }) });
    const screen = await renderScreen(
        <EntityDropSettledFeedback runtime={runtime} match={{ item: item => item.kind === 'session' && item.address.sessionId === 'review' }} testID="row">
            <Text>Review #2481</Text>
        </EntityDropSettledFeedback>,
    );
    // Install the platform window after the host renderer has mounted the row.
    if (options.window) (globalThis as { window?: unknown }).window = options.window;
    await act(async () => {
        const carry = runtime.begin('source')!;
        carry.move({ x: 50, y: 50 });
        const release = carry.release();
        finish(outcome);
        await release;
    });
    // The owner's source retires and the spring-back finishes: the runtime itself returns to idle.
    await act(async () => { retireSource(); runtime.cancel('feedback-finished'); });
    return { runtime, screen, source, answer: (next: EntityDropOutcomeV1) => finish(next) };
}

describe('EntityDropSettledFeedback (lab ST4 late refusal)', () => {
    it('keeps a refused put-under release and its unavailable reason after the source retires, without dispatch', async () => {
        const runtime = createEntityDragDropRuntime();
        const retire = runtime.registerSource({ id: 'source', scope, isCurrent: () => true,
            getItem: () => ({ kind: 'session', scope, address: { serverId: scope.serverId, sessionId: 'review' } }),
            describe: () => ({ title: 'Review #2481' }) });
        const execute = vi.fn(async (): Promise<EntityDropOutcomeV1> => ({ status: 'applied' }));
        runtime.registerTarget({ id: 'lead', scope, acceptedKinds: ['session'], getBounds: () => ({ x: 0, y: 0, width: 100, height: 100 }),
            resolve: () => ({ status: 'refused', reason: { code: 'unavailable', message: 'Couldn’t check this session just now' },
                preview: { glyph: 'refused', verb: 'Can’t report to Fix settings', target: 'Fix settings' } }), execute });
        const screen = await renderScreen(<EntityDropSettledFeedback runtime={runtime}
            match={{ item: item => item.kind === 'session' && item.address.sessionId === 'review' }} testID="row"><Text>Review #2481</Text></EntityDropSettledFeedback>);
        await act(async () => {
            const carry = runtime.begin('source')!;
            carry.move({ x: 50, y: 50 });
            await carry.release();
            retire();
            runtime.cancel('feedback-finished');
        });
        expect(execute).not.toHaveBeenCalled();
        expect(screen.findHostByTestId('row-settled')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Can’t report to Fix settings');
        expect(screen.getTextContent()).toContain('Couldn’t check this session just now');
        await screen.unmount();
    });
    it('keeps the late refusal under its source row after the carry ends, naming verb, target and reason', async () => {
        const { runtime, screen } = await lateSettlement({ status: 'refused', reason: { code: 'changed', message: 'This session was just moved. Try again' } });
        expect(runtime.getSnapshot().phase).toBe('idle');
        const text = screen.getTextContent();
        expect(text).toContain('Review #2481 couldn’t report to Fix settings');
        expect(text).toContain('This session was just moved. Try again');
        await screen.unmount();
    });

    it('says an unknown result in the same quiet line instead of a blocking alert', async () => {
        const { screen } = await lateSettlement({ status: 'unknown', reason: { code: 'effect-outcome-unknown', message: 'x' } });
        expect(screen.findHostByTestId('row-settled')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Not sure “Report to Fix settings” went through');
        await screen.unmount();
    });

    it.each(['cancelled', 'applied'] as const)('keeps its room through the next carry and leaves when that carry ends (%s)', async (end) => {
        const { runtime, screen, source, answer } = await lateSettlement({ status: 'refused', reason: { code: 'changed', message: 'Moved' } });
        await act(async () => { runtime.registerSource({ ...source, id: 'other', describe: () => ({ title: 'Other' }),
            getItem: () => ({ kind: 'session' as const, scope, address: { serverId: scope.serverId, sessionId: 'other' } }) }); });
        // Rows below the line must not move under the pointer while something is carried over them.
        let carry: ReturnType<typeof runtime.begin> = null;
        await act(async () => { carry = runtime.begin('other'); carry!.move({ x: 50, y: 50 }); });
        expect(screen.findHostByTestId('row-settled')).not.toBeNull();
        if (end === 'cancelled') await act(async () => { runtime.cancel('gesture-cancelled'); });
        else {
            await act(async () => { void carry!.release(); });
            expect(runtime.getSnapshot().phase).toBe('pending');
            expect(screen.findHostByTestId('row-settled')).not.toBeNull();
            await act(async () => { answer({ status: 'applied' }); });
        }
        expect(screen.findHostByTestId('row-settled')).toBeNull();
        await screen.unmount();
    });

    it('keeps its room while the next press is down, and leaves with the completed click', async () => {
        const target = new EventTarget();
        const { screen } = await lateSettlement({ status: 'refused', reason: { code: 'changed', message: 'Moved' } }, { window: target });
        // A browser drag starts from the row under the resting pointer, so the press itself may move nothing.
        for (const type of ['pointerdown', 'pointercancel', 'pointerup']) await act(async () => { target.dispatchEvent(new Event(type)); });
        expect(screen.findHostByTestId('row-settled')).not.toBeNull();
        await act(async () => { target.dispatchEvent(new Event('click')); });
        expect(screen.findHostByTestId('row-settled')).toBeNull();
        await screen.unmount();
    });

    it('leaves with the next key on web, but not with a key pressed while something is carried', async () => {
        const target = new EventTarget();
        const { runtime, screen, source } = await lateSettlement({ status: 'refused', reason: { code: 'changed', message: 'Moved' } }, { window: target });
        await act(async () => { runtime.registerSource(source); runtime.begin('source'); });
        await act(async () => { target.dispatchEvent(new Event('keydown')); });
        expect(screen.findHostByTestId('row-settled')).not.toBeNull();
        await act(async () => { runtime.cancel(); });
        expect(screen.findHostByTestId('row-settled')).toBeNull();
        await screen.unmount();

        const idle = await lateSettlement({ status: 'refused', reason: { code: 'changed', message: 'Moved' } }, { window: target });
        await act(async () => { target.dispatchEvent(new Event('keydown')); });
        expect(idle.screen.findHostByTestId('row-settled')).toBeNull();
        await idle.screen.unmount();
    });

    it('shows and dismisses a refused drop on native when window has no event listeners', async () => {
        Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
        const { screen } = await lateSettlement({ status: 'refused', reason: { code: 'changed', message: 'Moved' } }, { window: {} });
        expect(screen.findHostByTestId('row-settled')).not.toBeNull();
        await screen.pressByTestIdAsync('row-settled-action');
        expect(screen.findHostByTestId('row-settled')).toBeNull();
        await screen.unmount();
    });

    it('answers an applied move with one flash on the landed row and no line (lab ST6)', async () => {
        const { screen } = await lateSettlement({ status: 'applied' });
        expect(screen.findHostByTestId('row-settled')).toBeNull();
        expect(screen.findHostByTestId('row-landed')).not.toBeNull();
        await screen.unmount();
    });

    it('flashes nothing for a refusal that never left its place', async () => {
        const { screen } = await lateSettlement({ status: 'refused', reason: { code: 'changed', message: 'Moved' } });
        expect(screen.findHostByTestId('row-landed')).toBeNull();
        await screen.unmount();
    });
});
