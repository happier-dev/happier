import { MachineLiveStreamControlSidebandV1Schema, type MachineLiveStreamControlLeaseV1, type MachineLiveStreamControlSidebandV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/controlV1';
import { mapSimulatorPreviewPointToDeviceV1, type SimulatorOrientationV1 } from '@happier-dev/protocol/devices/simulator/inputV1';

import type { SimulatorPlatformV1 } from '@happier-dev/protocol/devices/simulator/v1';

import type {
    LiveStreamGestureGeometry,
    LiveStreamInputGesture,
} from '@/sync/domains/machines/peer/mediation/stream/inputGesture';

export type SimulatorPreviewControlBuildResult = Readonly<
    | { ok: true; control: MachineLiveStreamControlSidebandV1 }
    | {
        ok: false;
        reasonCode:
            | 'input_lease_required'
            | 'input_lease_mismatch'
            | 'input_lease_holder_mismatch'
            | 'input_lease_expired'
            | 'invalid_geometry'
            | 'outside_device_frame'
            | 'invalid_point'
            | 'invalid_control';
    }
>;

type SimulatorPreviewGeometryInput = LiveStreamGestureGeometry;

/** A viewer gesture (the shared stream input owner) or one of the simulator's own controls. */
export type SimulatorPreviewControlAction =
    | LiveStreamInputGesture
    | Readonly<{ kind: 'hardware_button'; button: string }>
    | Readonly<{ kind: 'orientation'; orientation: SimulatorOrientationV1 }>
    | Readonly<{ kind: 'request_keyframe' }>
    | Readonly<{
        kind: 'set_quality';
        maxBitrateBps?: number;
        maxFramesPerSecond?: number;
        maxWidth?: number;
        maxHeight?: number;
    }>;

const INPUT_ACTION_KINDS = new Set<SimulatorPreviewControlAction['kind']>([
    'tap',
    'long_press',
    'swipe',
    'drag',
    'pinch',
    'rotate',
    'keyboard_text',
    'keyboard_key',
    'hardware_button',
    'orientation',
]);

export function simulatorPreviewControlActionRequiresLease(action: SimulatorPreviewControlAction): boolean {
    return INPUT_ACTION_KINDS.has(action.kind);
}

function validateLease(input: Readonly<{
    streamId: string;
    sourceId: string;
    viewerId: string;
    activeLease: MachineLiveStreamControlLeaseV1 | null;
    nowMs?: number;
}>): Readonly<
    | { ok: true; lease: MachineLiveStreamControlLeaseV1 }
    | { ok: false; reasonCode: Exclude<SimulatorPreviewControlBuildResult, { ok: true }>['reasonCode'] }
> {
    const lease = input.activeLease;
    if (!lease) return { ok: false, reasonCode: 'input_lease_required' };
    if (typeof input.nowMs === 'number' && lease.expiresAtMs <= input.nowMs) {
        return { ok: false, reasonCode: 'input_lease_expired' };
    }
    if (lease.streamId !== input.streamId || lease.sourceId !== input.sourceId) {
        return { ok: false, reasonCode: 'input_lease_mismatch' };
    }
    if (lease.holderId !== input.viewerId) {
        return { ok: false, reasonCode: 'input_lease_holder_mismatch' };
    }
    return { ok: true, lease };
}

function mapPreviewPoint(input: SimulatorPreviewGeometryInput & Readonly<{
    point: Readonly<{ x: number; y: number }>;
}>): ReturnType<typeof mapSimulatorPreviewPointToDeviceV1> {
    return mapSimulatorPreviewPointToDeviceV1({
        x: input.point.x,
        y: input.point.y,
        orientation: input.orientation,
        viewport: input.viewport,
        content: input.content,
    });
}

/** Convert a pane-space span into the normalized device coordinates expected by scrcpy. */
function mapAndroidTouchSpan(input: SimulatorPreviewGeometryInput & Readonly<{
    center: Readonly<{ x: number; y: number }>;
}>, distance: number, radians: number) {
    const dx = Math.cos(radians) * distance / (2 * input.viewport.width);
    const dy = Math.sin(radians) * distance / (2 * input.viewport.height);
    const first = mapPreviewPoint({ ...input, point: { x: input.center.x - dx, y: input.center.y - dy } });
    if (!first.ok) return first;
    const second = mapPreviewPoint({ ...input, point: { x: input.center.x + dx, y: input.center.y + dy } });
    if (!second.ok) return second;
    const x = second.x - first.x;
    const y = second.y - first.y;
    return { ok: true as const, distance: Math.hypot(x, y), angle: Math.atan2(y, x) * 180 / Math.PI };
}

function parseControl(control: unknown): SimulatorPreviewControlBuildResult {
    const parsed = MachineLiveStreamControlSidebandV1Schema.safeParse(control);
    if (!parsed.success) return { ok: false, reasonCode: 'invalid_control' };
    return { ok: true, control: parsed.data };
}

export function supportsSimulatorPreviewTapButton(button: Extract<LiveStreamInputGesture, { kind: 'tap' }>['button']): boolean {
    return button !== 'right';
}

export function buildSimulatorPreviewControl(input: Readonly<{
    streamId: string;
    sourceId: string;
    viewerId: string;
    eventId: string;
    activeLease: MachineLiveStreamControlLeaseV1 | null;
    action: SimulatorPreviewControlAction;
    platform?: SimulatorPlatformV1;
    nowMs?: number;
}>): SimulatorPreviewControlBuildResult {
    const leaseResult = simulatorPreviewControlActionRequiresLease(input.action)
        ? validateLease(input)
        : null;
    if (leaseResult && !leaseResult.ok) return leaseResult;
    const leaseId = leaseResult?.ok ? leaseResult.lease.leaseId : undefined;

    const base = {
        v: 1,
        streamId: input.streamId,
        sourceId: input.sourceId,
        eventId: input.eventId,
        ...(leaseId ? { leaseId } : {}),
    };

    switch (input.action.kind) {
        case 'tap': {
            if (!supportsSimulatorPreviewTapButton(input.action.button)) return { ok: false, reasonCode: 'invalid_control' };
            const mapped = mapPreviewPoint({ ...input.action, point: input.action.point });
            if (!mapped.ok) return mapped;
            return parseControl({ ...base, kind: 'tap', x: mapped.x, y: mapped.y });
        }
        case 'long_press': {
            const mapped = mapPreviewPoint({ ...input.action, point: input.action.point });
            if (!mapped.ok) return mapped;
            return parseControl({
                ...base,
                kind: 'long_press',
                x: mapped.x,
                y: mapped.y,
                ...(typeof input.action.durationMs === 'number' ? { durationMs: input.action.durationMs } : {}),
            });
        }
        case 'swipe':
        case 'drag': {
            const from = mapPreviewPoint({ ...input.action, point: input.action.from });
            if (!from.ok) return from;
            const to = mapPreviewPoint({ ...input.action, point: input.action.to });
            if (!to.ok) return to;
            return parseControl({
                ...base,
                kind: input.action.kind,
                fromX: from.x,
                fromY: from.y,
                toX: to.x,
                toY: to.y,
                ...(typeof input.action.durationMs === 'number' ? { durationMs: input.action.durationMs } : {}),
            });
        }
        case 'pinch': {
            const center = mapPreviewPoint({ ...input.action, point: input.action.center });
            if (!center.ok) return center;
            let { startDistance, endDistance, angle } = input.action;
            if (input.platform === 'android') {
                const start = mapAndroidTouchSpan(input.action, startDistance, angle ?? 0);
                if (!start.ok) return start;
                const end = mapAndroidTouchSpan(input.action, endDistance, angle ?? 0);
                if (!end.ok) return end;
                startDistance = start.distance;
                endDistance = end.distance;
                angle = endDistance > 0 ? end.angle : start.angle;
            }
            return parseControl({
                ...base,
                kind: 'pinch',
                centerX: center.x,
                centerY: center.y,
                startDistance,
                endDistance,
                ...(typeof angle === 'number' ? { angle } : {}),
                ...(typeof input.action.durationMs === 'number' ? { durationMs: input.action.durationMs } : {}),
            });
        }
        case 'rotate': {
            const center = mapPreviewPoint({ ...input.action, point: input.action.center });
            if (!center.ok) return center;
            let { radius, startAngle, endAngle } = input.action;
            if (input.platform === 'android') {
                const start = mapAndroidTouchSpan(input.action, radius * 2, startAngle);
                if (!start.ok) return start;
                const end = mapAndroidTouchSpan(input.action, radius * 2, endAngle);
                if (!end.ok) return end;
                // The wire has one radius. Use the span that fits both axes on a rectangular picture.
                radius = Math.min(start.distance, end.distance) / 2;
                startAngle = start.angle;
                endAngle = end.angle;
            }
            return parseControl({
                ...base,
                kind: 'rotate',
                centerX: center.x,
                centerY: center.y,
                radius,
                startAngle,
                endAngle,
                ...(typeof input.action.durationMs === 'number' ? { durationMs: input.action.durationMs } : {}),
            });
        }
        case 'keyboard_text':
            return parseControl({ ...base, kind: 'keyboard_text', text: input.action.text });
        case 'keyboard_key':
            return input.action.modifiers?.length ? { ok: false, reasonCode: 'invalid_control' }
                : parseControl({ ...base, kind: 'keyboard_key', key: input.action.key });
        case 'move':
        case 'pointer':
        case 'wheel':
            return { ok: false, reasonCode: 'invalid_control' };
        case 'hardware_button':
            return parseControl({ ...base, kind: 'hardware_button', button: input.action.button });
        case 'orientation':
            return parseControl({ ...base, kind: 'orientation', orientation: input.action.orientation });
        case 'request_keyframe':
            return parseControl({ ...base, kind: 'request_keyframe' });
        case 'set_quality':
            return parseControl({
                ...base,
                kind: 'set_quality',
                ...(typeof input.action.maxBitrateBps === 'number' ? { maxBitrateBps: input.action.maxBitrateBps } : {}),
                ...(typeof input.action.maxFramesPerSecond === 'number' ? { maxFramesPerSecond: input.action.maxFramesPerSecond } : {}),
                ...(typeof input.action.maxWidth === 'number' ? { maxWidth: input.action.maxWidth } : {}),
                ...(typeof input.action.maxHeight === 'number' ? { maxHeight: input.action.maxHeight } : {}),
            });
    }
}
