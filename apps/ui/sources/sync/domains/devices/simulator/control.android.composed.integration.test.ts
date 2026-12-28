import { describe, expect, it } from 'vitest';

import { createAndroidScrcpyBinaryControlCommandWriter, createAndroidScrcpyControlSender } from '../../../../../../cli/src/daemon/devices/simulator/android/control';
import { dispatchAndroidSimulatorInput } from '../../../../../../cli/src/daemon/devices/simulator/android/input';
import { createLiveStreamGestureMapper } from '../../../../../../../packages/plugin-ui/src/presentation/media/gestureMapping';
import { buildSimulatorPreviewControl } from './control';

type Point = Readonly<{ x: number; y: number }>;

const context = {
    mode: 'direct',
    localZoom: false,
    supports: (kind: string) => ['pinch', 'rotate', 'tap', 'drag'].includes(kind),
    viewport: { width: 420, height: 380 },
    content: { x: 40, y: 100, width: 320, height: 160 },
    orientation: 'landscapeLeft',
} as const;

const streamId = 'stream-1';
const sourceId = 'simulator:android:emulator-5554:screen';
const viewerId = 'viewer-1';
const screen = { widthPx: 1001, heightPx: 1001 };
const middle = { x: 200, y: 180 };

function buildStroke(start: Point, end: Point, touchPairs?: readonly [readonly Point[], readonly Point[]]) {
    const mapper = createLiveStreamGestureMapper();
    mapper.map({ phase: 'start', point: start, touches: touchPairs?.[0], at: 100 }, context);
    mapper.map({ phase: 'move', point: end, touches: touchPairs?.[1], at: 150 }, context);
    const { actions: [action] } = mapper.map({ phase: 'end', point: end, at: 200 }, context);
    if (!action) throw new Error('The preview did not emit a gesture');
    const target = { platform: 'android' } as const;
    const result = buildSimulatorPreviewControl({
        ...target,
        streamId,
        sourceId,
        viewerId,
        eventId: 'gesture-1',
        activeLease: {
            v: 1, leaseId: 'lease-1', streamId, sourceId, holderId: viewerId,
            mode: 'exclusive', acquiredAtMs: 1, expiresAtMs: 1_000,
        },
        action,
    });
    if (!result.ok) throw new Error(result.reasonCode);
    return { type: 'simulator.control.send', control: result.control } as const;
}

describe('Android simulator control through a rotated, letterboxed preview', () => {
    it.each([
        { kind: 'pinch', start: [{ x: 168, y: 180 }, { x: 232, y: 180 }], end: [{ x: 136, y: 180 }, { x: 264, y: 180 }],
            contacts: [[500, 600], [500, 400], [500, 700], [500, 300]] },
        { kind: 'rotate', start: [{ x: 152, y: 180 }, { x: 248, y: 180 }], end: [{ x: 200, y: 132 }, { x: 200, y: 228 }],
            contacts: [[500, 650], [500, 350], [350, 500], [650, 500]] },
    ])('writes in-frame scrcpy contacts for $kind', async ({ start, end, contacts }) => {
        const points: number[][] = [];
        const sendScrcpyControl = createAndroidScrcpyControlSender({
            writeCommand: createAndroidScrcpyBinaryControlCommandWriter({
                screenSize: screen,
                writePacket: async (packet) => {
                    const bytes = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
                    if (bytes.getUint8(1) !== 1) points.push([bytes.getInt32(10), bytes.getInt32(14)]);
                },
            }),
        });
        const event = buildStroke(start[0] ?? middle, end[0] ?? middle, [start, end]);
        await expect(dispatchAndroidSimulatorInput({ event, sendScrcpyControl })).resolves.toMatchObject({ status: 'accepted' });
        expect(points).toEqual(contacts);
    });

    it('sends a tap and a drag to the same device coordinates as ordinary ADB input', async () => {
        const commands: (readonly string[])[] = [];
        const dispatch = (event: ReturnType<typeof buildStroke>) => dispatchAndroidSimulatorInput({
            event,
            displaySize: screen,
            resolveAdbTooling: async () => ({ ok: true, command: 'adb', source: 'path' }),
            runAdb: async ({ args }) => {
                commands.push(args);
                return { exitCode: 0, stdout: '', stderr: '' };
            },
        });
        const start = { x: 120, y: 140 };
        await expect(dispatch(buildStroke(start, start))).resolves.toMatchObject({ status: 'accepted' });
        await expect(dispatch(buildStroke(start, { x: 280, y: 220 }))).resolves.toMatchObject({ status: 'accepted' });
        expect(commands).toEqual([
            ['-s', 'emulator-5554', 'shell', 'input', 'tap', '250', '750'],
            ['-s', 'emulator-5554', 'shell', 'input', 'swipe', '250', '750', '750', '250', '100'],
        ]);
    });
});
