import * as React from 'react';
import { expect, it, vi } from 'vitest';

import { act, renderScreen } from '@/dev/testkit';
import type {
    EmbeddedTerminalRendererHandle,
    EmbeddedTerminalWriteCompleteEvent,
} from '@/components/terminal/embedded/embeddedTerminalRendererHandle';

import { NativeTerminalSurface } from './surface.native';

const { writeBytes } = vi.hoisted(() => ({ writeBytes: vi.fn() }));

vi.mock('@happier-dev/terminal-native', async (importOriginal) => ({
    ...await importOriginal<typeof import('@happier-dev/terminal-native')>(),
    getOptionalHappierTerminalNativeModule: () => ({ writeBytes }),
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
