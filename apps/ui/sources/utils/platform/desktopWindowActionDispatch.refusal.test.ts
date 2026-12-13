import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';

/** The Serde-shaped settlement the native crate's own test proves crosses its result type unchanged. */
const settledRefusal = JSON.parse(readFileSync(resolve(__dirname,
    '../../../src-tauri/tests/fixtures/desktop_window_action_result_refusal.json'), 'utf8')) as {
    windowLabel: string; requestId: string; execution: ActionExecuteResult;
};

const native = vi.hoisted(() => ({ results: [] as Array<Record<string, unknown>> }));
vi.mock('@/utils/platform/desktopHost', () => ({
    desktopHostKind: () => 'tauri',
    isDesktopHost: () => true,
    getDesktopHostWindowLabel: () => 'main',
    invokeDesktopHost: async (command: string, args: { payload: Record<string, unknown> }) => {
        if (command === 'desktop_window_emit_action_result') native.results.push(args.payload);
    },
    listenDesktopHostEvent: async () => () => {},
}));

import { dispatchDesktopCaptureWindowAction } from './desktopWindowActionDispatch';

afterEach(() => { native.results.length = 0; });

describe('typed refusal from a Capture window Action', () => {
    it('settles the Capture window with the executor refusal, cause and recovery included', async () => {
        await dispatchDesktopCaptureWindowAction(
            { windowLabel: 'capture', requestId: settledRefusal.requestId, actionIdentifier: 'screenCapture.send', data: { captureRef: 'c' } },
            { execute: async () => settledRefusal.execution },
        );
        const settled = native.results.find(payload => payload.phase === 'settled');
        expect({ ...settled, windowLabel: settledRefusal.windowLabel }).toEqual(settledRefusal);
    });
});
