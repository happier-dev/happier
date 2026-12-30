import { describe, expect, it, vi } from 'vitest';
import * as widgetInputAdmission from './widgetInputAdmissionV1.js';
import {
    createUsageSessionWidgetPresets,
    createUsageWidgetPresets,
    USAGE_WIDGET_PRESET_IDS,
} from './usageWidgetPresetsV1.js';

describe('usageWidgetPresetsV1 cost & parity contracts', () => {
    it('reuses static builtin widget defaults for repeated Usage presets', () => {
        const proposeDefaultsSpy = vi.spyOn(widgetInputAdmission, 'proposeWidgetInputDefaultBindingsV1');
        try {
            const first = createUsageWidgetPresets();
            const defaultsAfterFirst = proposeDefaultsSpy.mock.calls.length;
            const second = createUsageWidgetPresets();
            const sessionPresets = createUsageSessionWidgetPresets();

            expect(first.map(preset => preset.id)).toEqual([...USAGE_WIDGET_PRESET_IDS]);
            expect(second).toEqual(first);
            expect(sessionPresets).toHaveLength(1);
            expect(sessionPresets[0]!.id).toBe('session');

            expect(proposeDefaultsSpy.mock.calls.length - defaultsAfterFirst).toBe(0);
        } finally {
            proposeDefaultsSpy.mockRestore();
        }
    });
});
