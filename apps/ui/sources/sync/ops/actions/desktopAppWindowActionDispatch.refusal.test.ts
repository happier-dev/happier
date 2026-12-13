import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  createWorkspaceState,
  createWorkspaceEmptyTab,
} from '@/components/appShell/workspace/workspaceState';
import { registerDesktopAppWindowWorkspace } from '@/desktop/window/appWindowRuntime';

/**
 * The Serde-shaped settlement. The native crate's own test (desktop_window.rs) proves this exact document
 * crosses its Rust result type unchanged, so equality here closes the loop across the process boundary.
 */
const settledRefusal = JSON.parse(
  readFileSync(
    resolve(
      __dirname,
      '../../../../src-tauri/tests/fixtures/desktop_window_action_result_refusal.json',
    ),
    'utf8',
  ),
) as {
  windowLabel: string;
  requestId: string;
  execution: ActionExecuteResult;
};

const native = vi.hoisted(() => ({
  label: 'main',
  listeners: new Map<string, Set<(payload: unknown) => void>>(),
  requests: [] as Array<Record<string, unknown>>,
  results: [] as Array<Record<string, unknown>>,
  refusal: undefined as unknown,
}));
vi.mock('@/utils/platform/desktopHost', () => ({
  desktopHostKind: () => 'tauri',
  isDesktopHost: () => true,
  getDesktopHostWindowLabel: () => native.label,
  getDesktopHostAvailability: async () => ({ windows: { kind: 'available' } }),
  invokeDesktopHost: async (
    command: string,
    args: { payload: Record<string, unknown> },
  ) => {
    if (command === 'desktop_app_window_restore')
      return [
        {
          windowId: 'addressed',
          layoutId: 'addressed',
          homeId: 'home',
          accountId: 'alice',
          selectedAddress: { kind: 'session', sessionId: 'lead' },
        },
      ];
    if (command === 'desktop_app_window_surfaces') return [];
    if (command === 'desktop_app_window_placement')
      return { workArea: null, frame: null, previousFrame: null };
    if (command === 'desktop_window_emit_action')
      native.requests.push(args.payload);
    if (command === 'desktop_window_emit_action_result') {
      native.results.push(args.payload);
      native.listeners
        .get('desktopWindow://action-result')
        ?.forEach((listener) => listener(args.payload));
    }
  },
  listenDesktopHostEvent: async (
    event: string,
    listener: (payload: unknown) => void,
  ) => {
    const listeners = native.listeners.get(event) ?? new Set();
    native.listeners.set(event, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
}));
// The Account-bound Action executor is the producer of the refusal, not the unit under test.
vi.mock('./defaultActionExecutor', () => ({
  executeAdmittedDesktopAppWindowAction: async () => native.refusal,
}));

import {
  executeDesktopAppWindowClientAction,
  registerDesktopAppWindowActionResponder,
} from './desktopAppWindowActionDispatch';

afterEach(() => {
  native.label = 'main';
  native.listeners.clear();
  native.requests.length = 0;
  native.results.length = 0;
  native.refusal = undefined;
});

describe('typed refusal across the live desktop window boundary', () => {
  it('hands the caller the destination executor refusal with its cause and recovery operands', async () => {
    native.refusal = settledRefusal.execution;
    native.label = 'destination_addressed';
    const stopResponder = await registerDesktopAppWindowActionResponder();
    native.label = 'main';
    const scope = { serverId: 'home', accountId: 'alice' };
    const state = createWorkspaceState(createWorkspaceEmptyTab('main-empty'));
    const release = registerDesktopAppWindowWorkspace({
      windowId: 'main-layout',
      scope,
      getState: () => state,
      dispatch: () => {},
      catalog: [],
      activateTab: () => {},
      placementMetrics: { cascadeOffset: 24, screenInset: 24 },
    });
    try {
      const pending = executeDesktopAppWindowClientAction({
        actionId: 'ui.find',
        input: { op: 'read' },
        context: {
          serverId: scope.serverId,
          runtimeAccountId: scope.accountId,
          surface: 'ui',
          authority: 'present_user',
          defaultSessionId: 'lead',
        },
        execute: async () => {
          throw new Error('The presenting window owns this Action');
        },
      });
      await vi.waitFor(() => expect(native.requests).toHaveLength(1));
      native.listeners
        .get('desktopWindow://action')
        ?.forEach((listener) => listener(native.requests[0]));
      await vi.waitFor(() => expect(native.results).toHaveLength(1));
      // What the destination hands to the native result command is the document the Rust type must keep.
      expect({
        ...native.results[0],
        requestId: settledRefusal.requestId,
      }).toEqual(settledRefusal);
      await expect(pending).resolves.toEqual(settledRefusal.execution);
    } finally {
      stopResponder();
      native.listeners
        .get('desktopAppWindow://records')
        ?.forEach((listener) => listener([]));
      release();
    }
  });
});
