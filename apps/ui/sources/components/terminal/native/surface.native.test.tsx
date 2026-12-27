import * as React from 'react';
import { expect, it, vi } from 'vitest';

import { act, renderScreen } from '@/dev/testkit';
import type {
    EmbeddedTerminalRendererHandle,
    EmbeddedTerminalWriteCompleteEvent,
} from '@/components/terminal/embedded/embeddedTerminalRendererHandle';

import { GhosttyTerminalSurface } from '@/components/terminal/ghostty/surface.native';
import { TermuxTerminalSurface } from '@/components/terminal/termux/surface.native';
import { useTerminalSurfaceState } from '@/components/sessions/terminal/useTerminalSurfaceState';
import {
    createEmptyTerminalSurfaceState,
    replaceTerminalSurfaceState,
} from '@/components/sessions/terminal/terminalSurfaceStateCache';
import { TERMINAL_OUTPUT_GAP_MARKER } from '@/sync/domains/terminal/stream/runtime';

import { NativeTerminalSurface } from './surface.native';

const { writeBytes, writeDisplayText, clearSurface } = vi.hoisted(() => ({
    writeBytes: vi.fn(), writeDisplayText: vi.fn(), clearSurface: vi.fn(),
}));

vi.mock('@happier-dev/terminal-native', async (importOriginal) => ({
    ...await importOriginal<typeof import('@happier-dev/terminal-native')>(),
    getOptionalHappierTerminalNativeModule: () => ({ writeBytes, writeDisplayText, clearSurface }),
    getOptionalHappierTerminalNativeViewManager: () => 'View',
}));

it('reports each asynchronous native write with its own offset and generation', async () => {
    const pending: Array<(ack: { accepted: true; byteOffset: number }) => void> = [];
    writeBytes.mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
    const completed: EmbeddedTerminalWriteCompleteEvent[] = [];
    const ref = React.createRef<EmbeddedTerminalRendererHandle>();
    const screen = await renderScreen(
        <NativeTerminalSurface
            ref={ref}
            surfaceId="surface"
            fontSize={13}
            lineHeightPx={18}
            onInput={() => {}}
            onResize={() => {}}
            onReady={() => {}}
            onWriteComplete={(event) => completed.push(event)}
        />,
    );
    const bytes = new Uint8Array([65, 66, 67]);
    ref.current!.writeBytes!({ terminalId: 'terminal', seq: 1, byteOffset: 0, bytes, writeGeneration: 7 });
    ref.current!.writeBytes!({ terminalId: 'terminal', seq: 2, byteOffset: 3, bytes, writeGeneration: 7 });

    await act(async () => pending[1]({ accepted: true, byteOffset: 6 }));
    await act(async () => pending[0]({ accepted: true, byteOffset: 3 }));

    expect(completed).toEqual([
        { terminalId: 'terminal', seq: 2, byteOffset: 3, byteLength: 3, ackedByteOffset: 6, writeGeneration: 7 },
        { terminalId: 'terminal', seq: 1, byteOffset: 0, byteLength: 3, ackedByteOffset: 3, writeGeneration: 7 },
    ]);
    await screen.unmount();
});

it.each([
    ['Ghostty', GhosttyTerminalSurface],
    ['Termux', TermuxTerminalSurface],
] as const)('replays retained Shell output and displays a live gap on %s without acknowledging bytes', async (name, Surface) => {
    const terminalKey = `exited-shell-${name}`;
    const retainedOutput = '\u001b[32mprior result 🦀\u001b[0m\r\n';
    const gap = `\u0018${TERMINAL_OUTPUT_GAP_MARKER}`;
    const writeComplete = vi.fn();
    writeBytes.mockClear();
    writeDisplayText.mockClear();
    clearSurface.mockClear();
    writeDisplayText.mockResolvedValue(true);
    replaceTerminalSurfaceState(terminalKey, {
        ...createEmptyTerminalSurfaceState(),
        terminalId: 'exited-shell',
        cursor: 120,
        output: retainedOutput,
        exit: { exitCode: 3, signal: null, scope: null },
    });
    let displayGap: (() => boolean) | undefined;
    function ShellView() {
        const terminalRef = React.useRef<EmbeddedTerminalRendererHandle>(null);
        const terminalIdRef = React.useRef<string | null>(null);
        const cursorRef = React.useRef(0);
        const terminalRendererHandleRef = React.useRef<EmbeddedTerminalRendererHandle | null>(null);
        const clearNonceRef = React.useRef(0);
        const owner = useTerminalSurfaceState({ terminalKey, terminalRef, terminalIdRef, cursorRef,
            terminalRendererHandleRef, clearNonceRef });
        displayGap = () => owner.writeTerminalOutput(gap);
        return <Surface ref={terminalRef} surfaceId={terminalKey} fontSize={13} lineHeightPx={18}
            onInput={() => {}} onResize={() => {}} onReady={() => {}} onWriteComplete={writeComplete} />;
    }
    const screen = await renderScreen(<ShellView />);
    try {
        expect(clearSurface).toHaveBeenCalledWith(terminalKey);
        expect(writeDisplayText).toHaveBeenCalledExactlyOnceWith(terminalKey, retainedOutput);
        expect(displayGap?.()).toBe(true);
        expect(writeDisplayText).toHaveBeenLastCalledWith(terminalKey, gap);
        expect(writeBytes).not.toHaveBeenCalled();
        expect(writeComplete).not.toHaveBeenCalled();
    } finally {
        await screen.unmount();
        replaceTerminalSurfaceState(terminalKey, createEmptyTerminalSurfaceState());
    }
});
