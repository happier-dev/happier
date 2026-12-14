import { describe, expect, it } from 'vitest';
import {
    mountedRenderMethodV1,
    type MountedRenderRequestV1,
    type MountedRenderResponseV1,
} from '@happier-dev/protocol/plugins/ui/mountedRenderV1';

import { createHostedMountedRenderBridge, type HostedMountedRenderScope } from './mountedRenderReceiver';

const opened: MountedRenderRequestV1 = {
    v: 1,
    requesterAccountId: 'owner',
    target: {
        ref: { serverId: 'home', artifactId: 'work' },
        revision: { headerVersion: 4, bodyVersion: 5 },
        frameId: 'frame', frameRevision: 7, viewportId: 'phone', modeId: 'light',
    },
    operation: { kind: 'styles', nodeIds: ['heading'], properties: ['color'] },
};

const measured: MountedRenderResponseV1 = {
    v: 1, status: 'rendered', target: opened.target, requesterAccountId: opened.requesterAccountId,
    engine: 'chromium', viewport: { width: 390, height: 844 },
    observation: { kind: 'styles', observation: {
        nodes: [{ nodeId: 'heading', bounds: { x: 0, y: 0, width: 200, height: 32 }, properties: { color: 'rgb(0, 0, 0)' } }],
        missingNodeIds: [], unsupportedProperties: [], unavailableFonts: [],
    } },
};

function mount(signal = new AbortController().signal, initiallyAdmitted = true, initiallyBound = true) {
    let admitted = initiallyAdmitted;
    const watchers = new Set<(admitted: boolean) => void>();
    const handlers = new Map<string, (request: unknown, signal?: AbortSignal) => Promise<MountedRenderResponseV1>>();
    const pushed: Array<{ kind: string; requestId: string }> = [];
    const registrations = { register: 0, unregister: 0 };
    const scope: HostedMountedRenderScope = {
        machineId: 'machine', accountId: 'owner', serverId: 'home',
        onRetire(cancel) {
            if (signal.aborted) cancel();
            else signal.addEventListener('abort', cancel, { once: true });
            return { dispose: () => signal.removeEventListener('abort', cancel) };
        },
        watchArtifactAccess(_artifactId: string, listener: (admitted: boolean) => void) {
            watchers.add(listener);
            listener(admitted);
            return () => { watchers.delete(listener); };
        },
        register(method, handler) {
            registrations.register++;
            handlers.set(method, handler);
            return () => {
                registrations.unregister++;
                handlers.delete(method);
            };
        },
    };
    const bridge = createHostedMountedRenderBridge({
        serverId: 'home', scope: initiallyBound ? scope : undefined,
        push(message) {
            pushed.push(message);
        },
    });
    const invoke = (request: unknown = opened) => handlers.get(mountedRenderMethodV1(opened))!(request, new AbortController().signal);
    return { handlers, pushed, bridge, invoke, registrations, scope,
        setAccess(next: boolean) { admitted = next; for (const watcher of watchers) watcher(next); } };
}

describe('hosted mount and its exact reverse RPC method', () => {
    it('retains guest readiness until Machine A arrives and retires its capture when Machine B takes over', async () => {
        const { bridge, handlers, invoke, scope, pushed } = mount(undefined, true, false);
        expect(bridge.handle({ kind: 'ready', targets: [opened.target] })).toBe(true);
        expect(handlers.size).toBe(0);
        bridge.updateScope(scope);
        expect(handlers.size).toBe(1);
        const captureOnA = invoke();
        const handlersOnB = new Map<string, (request: unknown, signal?: AbortSignal) => Promise<MountedRenderResponseV1>>();
        bridge.updateScope({ ...scope, machineId: 'machine-b', register(method, handler) {
            handlersOnB.set(method, handler);
            return () => { handlersOnB.delete(method); };
        } });
        await expect(captureOnA).resolves.toMatchObject({ status: 'unavailable', reason: 'stale_renderer' });
        expect(handlers.size).toBe(0);
        expect(handlersOnB.size).toBe(1);
        const captureOnB = handlersOnB.get(mountedRenderMethodV1(opened))!(opened);
        bridge.handle({ kind: 'result', requestId: pushed.at(-1)!.requestId, response: measured });
        await expect(captureOnB).resolves.toEqual(measured);
        bridge.dispose();
        expect(handlersOnB.size).toBe(0);
    });

    it('only registers or withdraws the placement that changed, preserving pending captures for siblings', async () => {
        const { bridge, registrations, pushed, invoke } = mount();
        const tablet = { ...opened.target, viewportId: 'tablet' };
        const desktop = { ...opened.target, viewportId: 'desktop' };
        bridge.handle({ kind: 'ready', targets: [opened.target, tablet] });
        expect(registrations).toEqual({ register: 2, unregister: 0 });
        const inFlight = invoke();
        bridge.handle({ kind: 'ready', targets: [opened.target, tablet, desktop] });
        const afterAddition = { ...registrations };
        bridge.handle({ kind: 'ready', targets: [opened.target, desktop] });
        const afterRemoval = { ...registrations };
        bridge.handle({ kind: 'result', requestId: pushed[0]!.requestId, response: measured });
        await expect({
            afterAddition, afterRemoval, pendingResult: await inFlight,
        }).toEqual({
            afterAddition: { register: 3, unregister: 0 },
            afterRemoval: { register: 3, unregister: 1 },
            pendingResult: measured,
        });
        bridge.handle({ kind: 'retired' });
        const revision = { ...opened.target.revision, bodyVersion: 6 };
        bridge.handle({ kind: 'ready', targets: [opened.target, desktop].map(target => ({ ...target, revision })) });
        expect(registrations).toEqual({ register: 5, unregister: 3 });
    });

    it('serves the authenticated renderer only after readiness and retires it at edit, with no unsolicited work', async () => {
        const { bridge, handlers, pushed, invoke } = mount();
        expect(handlers.size).toBe(0);
        expect(bridge.handle({ kind: 'ready', targets: [opened.target] })).toBe(true);
        expect(pushed).toEqual([]);
        expect(handlers.size).toBe(1);

        await expect(invoke({ ...opened, requesterAccountId: 'other' })).resolves.toMatchObject({ status: 'refused', reason: 'requester_mismatch' });
        await expect(invoke({ ...opened, target: { ...opened.target, modeId: 'dark' } })).resolves.toMatchObject({ status: 'unavailable', reason: 'stale_renderer' });
        expect(pushed).toEqual([]);

        const result = invoke();
        expect(pushed).toEqual([{ kind: 'capture', requestId: expect.any(String), request: opened }]);
        expect(bridge.handle({ kind: 'result', requestId: pushed[0]!.requestId, response: measured })).toBe(true);
        await expect(result).resolves.toEqual(measured);

        const pending = invoke();
        expect(bridge.handle({ kind: 'retired' })).toBe(true);
        await expect(pending).resolves.toMatchObject({ status: 'unavailable', reason: 'stale_renderer' });
        expect(handlers.size).toBe(0);
    });

    it('waits for Artifact access and retires fresh and in-flight calls on withdrawal', async () => {
        const { bridge, handlers, invoke, setAccess, pushed } = mount(undefined, false);
        expect(bridge.handle({ kind: 'ready', targets: [opened.target] })).toBe(true);
        expect(handlers.size).toBe(0);
        setAccess(true);
        expect(handlers.size).toBe(1);
        const pending = invoke();
        setAccess(false);
        expect(handlers.size).toBe(0);
        await expect(pending).resolves.toMatchObject({ status: 'unavailable', reason: 'stale_renderer' });
        expect(pushed.map(message => message.kind)).toEqual(['capture', 'cancel']);
        expect(bridge.handle({ kind: 'ready', targets: [opened.target] })).toBe(true);
        expect(handlers.size).toBe(0);
    });

    it('rejects another Home and retires both the handler and the pending capture on logout', async () => {
        const account = new AbortController();
        const { bridge, handlers, invoke } = mount(account.signal);
        expect(bridge.handle({ kind: 'ready', targets: [{ ...opened.target, ref: { ...opened.target.ref, serverId: 'other' } }] })).toBe(false);
        expect(handlers.size).toBe(0);
        bridge.handle({ kind: 'ready', targets: [opened.target] });
        const pending = invoke();
        account.abort();
        await expect(pending).resolves.toMatchObject({ status: 'unavailable', reason: 'stale_renderer' });
        expect(handlers.size).toBe(0);
        expect(bridge.handle({ kind: 'ready', targets: [opened.target] })).toBe(false);
    });
});
