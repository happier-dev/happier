import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createWorkspaceState, createWorkspaceEmptyTab } from '@/components/appShell/workspace/workspaceState';

/** The Serde-shaped settlement the native crate's own test proves crosses its result type unchanged. */
const settledRefusal = JSON.parse(readFileSync(resolve(__dirname,
    '../../../src-tauri/tests/fixtures/desktop_window_action_result_refusal.json'), 'utf8')) as {
    windowLabel: string; requestId: string; execution: ActionExecuteResult;
};

const native = vi.hoisted(() => ({
    label: 'main',
    listeners: new Map<string, Set<(payload: unknown) => void>>(),
    results: [] as Array<Record<string, unknown>>,
    refusal: undefined as unknown,
    asked: undefined as unknown,
}));
vi.mock('@/utils/platform/desktopHost', async importOriginal => ({
    ...await importOriginal<typeof import('@/utils/platform/desktopHost')>(),
    desktopHostKind: () => 'tauri',
    isDesktopHost: () => true,
    getDesktopHostWindowLabel: () => native.label,
    getDesktopHostAvailability: async () => ({ windows: { kind: 'available' } }),
    invokeDesktopHost: async (command: string, args: { payload: Record<string, unknown> }) => {
        if (command === 'desktop_app_window_restore') return [];
        if (command === 'desktop_window_emit_action') {
            native.listeners.get('desktopWindow://action')?.forEach(listener => listener(args.payload));
        }
        if (command === 'desktop_window_emit_action_result') {
            native.results.push(args.payload);
            native.listeners.get('desktopWindow://action-result')?.forEach(listener => listener(args.payload));
        }
    },
    listenDesktopHostEvent: async (event: string, listener: (payload: unknown) => void) => {
        const listeners = native.listeners.get(event) ?? new Set();
        native.listeners.set(event, listeners);
        listeners.add(listener);
        return () => { listeners.delete(listener); };
    },
}));
// The Account-bound Action executor is the producer of the refusal, not the unit under test.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', () => ({
    createFrontDoorActionExecute: () => async (_actionId: string, input: unknown) => { native.asked = input; return native.refusal; },
}));

import { presentDesktopSessionInMain, registerDesktopAppWindowWorkspace } from './appWindowRuntime';

afterEach(() => { native.label = 'main'; native.listeners.clear(); native.results.length = 0; native.refusal = undefined; });

describe('typed refusal from Open in Happier', () => {
    it('hands the Session window the main-window refusal with its cause and recovery operands', async () => {
        native.refusal = settledRefusal.execution;
        const state = createWorkspaceState(createWorkspaceEmptyTab('main-empty'));
        // Main answers: its workspace registration installs the Open in Happier responder.
        const release = registerDesktopAppWindowWorkspace({ windowId: 'main-layout', scope: { serverId: 'home', accountId: 'alice' },
            getState: () => state, dispatch: () => {}, catalog: [], activateTab: () => {},
            placementMetrics: { cascadeOffset: 24, screenInset: 24 } });
        try {
            await vi.waitFor(() => expect(native.listeners.get('desktopWindow://action')?.size).toBeGreaterThan(0));
            native.label = 'destination_session';
            const refused = await presentDesktopSessionInMain({ sessionId: 'bot', serverId: 'home', destination: { kind: 'message', seq: 7 } });
            expect(native.asked).toMatchObject({ sessionId: 'bot', destination: { kind: 'message', seq: 7 } });
            const settled = native.results.find(payload => payload.phase === 'settled');
            expect({ ...settled, windowLabel: settledRefusal.windowLabel, requestId: settledRefusal.requestId }).toEqual(settledRefusal);
            expect(refused).toEqual(settledRefusal.execution);
        } finally { release(); }
    });
});
