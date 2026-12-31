import { describe, expect, it } from 'vitest';
import type { WidgetInstanceV1 } from '@happier-dev/protocol/widgets';

import { createWidgetSnapshotCaptureSlot } from '@/components/widgets/definitions/widgetSnapshotCapture';

import { buildBoardDigestTestInput, buildBoardDigestWrite, readBoardDigestWidgetReach, type BoardDigestValue } from './boardDigestRecord';

const installed: WidgetInstanceV1 = { v: 1, id: 'view', bindings: {},
    definition: { kind: 'installed', surface: { pluginId: 'happier.analytics-views', localId: 'view' } } } as WidgetInstanceV1;

/** A mounted card registers what it shows through the card's own capture slot, as DeclarativePluginSurface does. */
function mountedSlot(root: unknown) {
    const slot = createWidgetSnapshotCaptureSlot();
    slot.register({ read: () => ({ document: { version: 1, root }, frozenByPath: new Map(), digests: [], readIdentity: 'read',
        readAuthorized: true, current: true, refresh: async () => {} }), subscribe: () => () => {} });
    return slot;
}

describe('what a Board digest would send from each widget', () => {
    const chart = (x: Record<string, unknown>) => ({ kind: 'chart', label: 'Visits', style: 'line', rows: ['rows'],
        data: { kind: 'value', value: { rows: [] } }, x: { path: ['key'], type: 'string', ...x }, y: { path: ['value'], type: 'number' } });

    it('reads the mounted document: a period chart sends, a category axis shows text, an unmounted card is unknown', () => {
        expect(readBoardDigestWidgetReach({ instance: installed, bodyKind: undefined, capture: mountedSlot(chart({ period: true })) })).toBe('sends');
        expect(readBoardDigestWidgetReach({ instance: installed, bodyKind: undefined, capture: mountedSlot(chart({})) })).toBe('text');
        expect(readBoardDigestWidgetReach({ instance: installed, bodyKind: undefined, capture: createWidgetSnapshotCaptureSlot() })).toBe('unknown');
    });

    it('marks widgets the digest Action cannot freeze as unsendable', () => {
        const builtin = { ...installed, definition: { kind: 'builtin', id: 'usage_period_summary' } } as WidgetInstanceV1;
        expect(readBoardDigestWidgetReach({ instance: builtin, bodyKind: undefined, capture: mountedSlot(chart({ period: true })) })).toBe('unsendable');
        expect(readBoardDigestWidgetReach({ instance: installed, bodyKind: undefined, drawnByCode: true, capture: createWidgetSnapshotCaptureSlot() })).toBe('unsendable');
        const artifact = { ...installed, definition: { kind: 'artifact', artifactId: 'page' } } as WidgetInstanceV1;
        expect(readBoardDigestWidgetReach({ instance: artifact, bodyKind: 'installed', drawnByCode: true, capture: undefined })).toBe('unsendable');
        expect(readBoardDigestWidgetReach({ instance: artifact, bodyKind: 'html', capture: undefined })).toBe('unsendable');
        expect(readBoardDigestWidgetReach({ instance: artifact, bodyKind: 'declarative', capture: mountedSlot(chart({ period: true })) })).toBe('sends');
    });
});

describe('what keeps a Board digest from being sent', () => {
    const ready = { when: { kind: 'schedule', schedule: null, expression: '0 9 * * *', timezone: null }, channels: [], message: '',
        project: { kind: 'machine', machineId: 'm1' }, widgets: ['w1'], attachPdf: false, discloseToHome: false } as unknown as BoardDigestValue;

    it('names the first thing a digest still needs, and asks an encrypted Account for its consent last', () => {
        const missing = (value: BoardDigestValue, mode: 'plain' | 'e2ee' | null = 'e2ee') => {
            const built = buildBoardDigestWrite('board', value, mode);
            return built.ready ? null : built.missing;
        };
        const unscheduled = { ...ready.when, schedule: null, expression: ' ' };
        expect(missing({ ...ready, widgets: [], project: null, when: unscheduled })).toBe('widgets');
        expect(missing({ ...ready, project: null, when: unscheduled })).toBe('machine');
        expect(missing({ ...ready, when: unscheduled })).toBe('schedule');
        expect(missing(ready)).toBe('disclosure');
        expect(missing({ ...ready, discloseToHome: true })).toBeNull();
        // A plain Home already reads what it renders.
        expect(missing(ready, null)).toBe('disclosure');
        expect(missing(ready, 'plain')).toBeNull();
        expect(missing({ ...ready, discloseToHome: true }, null)).toBeNull();
    });

    it('asks for the PDF only when the person chose it, in the schedule and in the test alike', () => {
        const withPdf = { ...ready, attachPdf: true };
        const inputOf = (value: BoardDigestValue) => {
            const built = buildBoardDigestWrite('board', value, 'plain');
            if (!built.ready || built.write.target.kind !== 'inline') throw new Error('Expected a digest to write');
            const step = built.write.target.definition.blocks[0];
            return step?.kind === 'action' ? step.input : undefined;
        };
        expect(inputOf(withPdf)).toMatchObject({ attachPdf: { kind: 'literal', value: true } });
        expect(inputOf(ready)).not.toHaveProperty('attachPdf');
        expect(buildBoardDigestTestInput('board', { ...withPdf, project: { kind: 'machine', machineId: 'm1' } as never })).toMatchObject({ attachPdf: true });
    });
});
