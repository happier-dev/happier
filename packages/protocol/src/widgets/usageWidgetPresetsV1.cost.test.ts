import { describe, expect, it, vi } from 'vitest';
import * as widgetInputAdmission from './widgetInputAdmissionV1.js';
import * as jsonSchemaModule from '../plugins/contributions/jsonSchema.js';
import {
    createUsageSessionWidgetPresets,
    createUsageWidgetPresetFragments,
    createUsageWidgetPresets,
    USAGE_WIDGET_PRESET_IDS,
} from './usageWidgetPresetsV1.js';

describe('usageWidgetPresetsV1 cost & parity contracts', () => {
    it('builds Usage widget presets without running scopeSchema Zod parses and caches static builtin widget defaults across calls', () => {
        const schemaParseSpy = vi.spyOn(jsonSchemaModule.PluginJsonSchemaV2Schema, 'parse');
        const proposeDefaultsSpy = vi.spyOn(widgetInputAdmission, 'proposeWidgetInputDefaultBindingsV1');
        try {
            const first = createUsageWidgetPresets();
            const parsesAfterFirst = schemaParseSpy.mock.calls.length;
            const defaultsAfterFirst = proposeDefaultsSpy.mock.calls.length;
            const second = createUsageWidgetPresets();
            const sessionPresets = createUsageSessionWidgetPresets();

            expect(first.map(preset => preset.id)).toEqual([...USAGE_WIDGET_PRESET_IDS]);
            expect(second).toEqual(first);
            expect(sessionPresets).toHaveLength(1);
            expect(sessionPresets[0]!.id).toBe('session');

            // Repeated createUsageWidgetPresets() / createUsageSessionWidgetPresets() calls must do
            // 0 additional PluginJsonSchemaV2Schema.parse calls and 0 additional proposeWidgetInputDefaultBindingsV1 calls
            // (static builtin widget defaults & follow bindings are cached once, and scopeSchema is skipped).
            expect(schemaParseSpy.mock.calls.length - parsesAfterFirst).toBe(0);
            expect(proposeDefaultsSpy.mock.calls.length - defaultsAfterFirst).toBe(0);

            // Fragment construction parses scopeSchema at most once across all 10 presets and repeated calls.
            const names = Object.fromEntries(USAGE_WIDGET_PRESET_IDS.map(id => [id, id])) as Record<typeof USAGE_WIDGET_PRESET_IDS[number], string>;
            const parsesBeforeFragments = schemaParseSpy.mock.calls.length;
            const fragments1 = createUsageWidgetPresetFragments(names);
            const fragments2 = createUsageWidgetPresetFragments(names);
            expect(Object.keys(fragments1)).toEqual([...USAGE_WIDGET_PRESET_IDS]);
            expect(fragments2).toEqual(fragments1);
            expect(schemaParseSpy.mock.calls.length - parsesBeforeFragments).toBe(1);
        } finally {
            schemaParseSpy.mockRestore();
            proposeDefaultsSpy.mockRestore();
        }
    });
});
