import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: {
            OS: 'ios',
            select: (options: any) => options?.ios ?? options?.native ?? options?.default,
        },
    });
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key) });
});

import { formatVitalsLoad, formatVitalsPercent } from '@/components/machines/vitals/vitalsFormat';
import { formatCachedMachineDateTime } from '@/components/machines/machineDateFormatCache';
import { useAttachmentRowFocus } from '@/components/sessions/agentInput/components/useAttachmentRowFocus';
import { useEventComposerPickerDisclosure } from '@/components/automations/editor/AutomationEventFilterFields';

describe('W79 Mobile P15 — Hermes-safe Intl caching & steady-state useRef(new Map/Set) lazy init', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('vitalsFormat caches Intl.NumberFormat with Hermes constructor-identity guard and missing-Intl fallback', () => {
        const OrigNF = Intl.NumberFormat;
        let ctorCalls = 0;
        const SpyNF = function (this: any, locales?: any, options?: any) {
            ctorCalls += 1;
            return new OrigNF(locales, options);
        } as unknown as typeof Intl.NumberFormat;
        (SpyNF as any).prototype = OrigNF.prototype;

        try {
            (Intl as any).NumberFormat = SpyNF;
            for (let i = 0; i < 100; i += 1) {
                formatVitalsPercent(i % 2 === 0 ? 0.4 : 42 + i);
                formatVitalsLoad(1.23 + i * 0.01);
            }
            expect(ctorCalls).toBeGreaterThan(0);
            expect(ctorCalls).toBeLessThanOrEqual(3);

            let ctor2Calls = 0;
            const SpyNF2 = function (this: any, locales?: any, options?: any) {
                ctor2Calls += 1;
                return new OrigNF(locales, options);
            } as unknown as typeof Intl.NumberFormat;
            (SpyNF2 as any).prototype = OrigNF.prototype;
            (Intl as any).NumberFormat = SpyNF2;

            formatVitalsLoad(2.5);
            expect(ctor2Calls).toBe(1);

            (Intl as any).NumberFormat = undefined;
            expect(formatVitalsLoad(2.5)).toBeTruthy();
            expect(formatVitalsPercent(12)).toBeTruthy();
        } finally {
            (Intl as any).NumberFormat = OrigNF;
        }
    });

    it('AccountDetailSections, AgentSourceAndUpdatesSection & ComputerScreenViewer use Hermes-safe cached Intl.DateTimeFormat', async () => {
        const fs = await import('node:fs');
        const path = await import('node:path');
        for (const rel of [
            'sources/components/settings/connectedServices/account/AccountDetailSections.tsx',
            'sources/components/settings/agents/detail/AgentSourceAndUpdatesSection.tsx',
            'sources/components/computer/ComputerScreenViewer.tsx',
        ]) {
            const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
            expect(src).toContain('formatWithCachedDateTimeFormatter');
            expect(src).not.toMatch(/\.toLocale(?:Date|Time)String\s*\(/);
        }

        const OrigDTF = Intl.DateTimeFormat;
        let dtfCtorCalls = 0;
        const SpyDTF = function (this: any, locales?: any, options?: any) {
            dtfCtorCalls += 1;
            return new OrigDTF(locales, options);
        } as unknown as typeof Intl.DateTimeFormat;
        (SpyDTF as any).prototype = OrigDTF.prototype;

        try {
            (Intl as any).DateTimeFormat = SpyDTF;
            const base = 1_760_000_000_000;
            for (let i = 0; i < 60; i += 1) {
                formatCachedMachineDateTime(base + i * 86_400_000, [], { day: 'numeric', month: 'short' });
                formatCachedMachineDateTime(base + i * 60_000, [], { hour: '2-digit', minute: '2-digit' });
            }
            expect(dtfCtorCalls).toBe(2);
        } finally {
            (Intl as any).DateTimeFormat = OrigDTF;
        }
    });

    it('useAttachmentRowFocus and useEventComposerPickerDisclosure perform 0 steady-state Map/Set allocations on rerender', async () => {
        const items = [{ key: 'a' }, { key: 'b' }];
        const collapse = vi.fn();

        let tracking = false;
        let hookMapAllocs = 0;
        const OrigMap = globalThis.Map;
        const TrackedMap = function (this: any, ...args: any[]) {
            if (tracking) hookMapAllocs += 1;
            return new OrigMap(...args);
        } as unknown as MapConstructor;
        (TrackedMap as any).prototype = OrigMap.prototype;

        function Probe(props: { tick: number }) {
            if (props.tick > 0) tracking = true;
            useAttachmentRowFocus(items);
            useEventComposerPickerDisclosure({ anyPickerOpen: false, collapseAllPickers: collapse });
            tracking = false;
            return React.createElement('Probe', { tick: props.tick });
        }

        const screen = await renderScreen(<Probe tick={0} />);
        globalThis.Map = TrackedMap;
        try {
            for (let i = 1; i <= 5; i += 1) {
                await screen.update(<Probe tick={i} />);
            }
        } finally {
            globalThis.Map = OrigMap;
        }

        expect(hookMapAllocs).toBe(0);
    });
});
