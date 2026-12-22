import { describe, expect, it } from 'vitest';
import type { WidgetInstanceV1 } from '@happier-dev/protocol/widgets';

import { createWidgetSnapshotCaptureSlot } from '@/components/widgets/definitions/widgetSnapshotCapture';

import { boardDigestBlockedBy, readBoardDigestWidgetReach, type BoardDigestValue } from './boardDigestRecord';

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
        const artifact = { ...installed, definition: { kind: 'artifact', artifactId: 'page' } } as WidgetInstanceV1;
        expect(readBoardDigestWidgetReach({ instance: artifact, bodyKind: 'html', capture: undefined })).toBe('unsendable');
        expect(readBoardDigestWidgetReach({ instance: artifact, bodyKind: 'declarative', capture: mountedSlot(chart({ period: true })) })).toBe('sends');
    });
});

describe('what keeps a Board digest from being sent', () => {
    const ready = { when: { kind: 'schedule', schedule: null, expression: '', timezone: null }, channels: [], message: '',
        project: { kind: 'machine', machineId: 'm1' }, widgets: ['w1'], discloseToHome: false } as unknown as BoardDigestValue;

    it('names the first thing missing: something to send, then the machine it runs on', () => {
        expect(boardDigestBlockedBy({ ...ready, widgets: [], project: null })).toBe('widgets');
        expect(boardDigestBlockedBy({ ...ready, project: null })).toBe('machine');
        expect(boardDigestBlockedBy(ready)).toBeNull();
    });
});
