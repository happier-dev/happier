import * as React from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { formatHappierAsOfTime } from './state/asOfTime.js';
import { formatMinorAmount } from '../components/alwaysOn/alwaysOnOffer.js';
import { LookedAfterByField } from '../components/alwaysOn/LookedAfterBy.js';
import { OverlayFieldTriggerContext } from '../components/overlayFieldTrigger.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const observedTriggerValues = vi.hoisted(() => [] as unknown[]);

vi.mock('../components/Form.js', () => ({
  Field: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}));

vi.mock('../components/Overlay.js', async () => {
  const ReactMod = await import('react');
  const { OverlayFieldTriggerContext: Ctx } = await import('../components/overlayFieldTrigger.js');
  return {
    Dropdown: () => {
      observedTriggerValues.push(ReactMod.useContext(Ctx));
      return null;
    },
  };
});

vi.mock('../components/PluginUiProvider.js', () => ({
  usePluginTheme: () => ({}),
  usePluginTranslation: () => (_key: string, fallback: string) => fallback,
}));

vi.mock('../components/alwaysOn/AlwaysOnPlacementChoice.js', () => ({
  useAlwaysOnPriceUnit: () => '/mo',
}));

describe('W60-UI-P4 plugin-ui performance cost contracts', () => {
  afterEach(() => {
    observedTriggerValues.length = 0;
    vi.restoreAllMocks();
  });

  it('caches Intl.DateTimeFormat in formatHappierAsOfTime with Hermes-safe constructor identity', () => {
    const RealDateTimeFormat = Intl.DateTimeFormat;
    let ctorCalls = 0;
    const SpyDateTimeFormat = function (this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
      ctorCalls += 1;
      return new RealDateTimeFormat(...args);
    } as unknown as typeof Intl.DateTimeFormat;
    SpyDateTimeFormat.supportedLocalesOf = RealDateTimeFormat.supportedLocalesOf;

    vi.stubGlobal('Intl', { ...Intl, DateTimeFormat: SpyDateTimeFormat });
    try {
      const now = new Date(2026, 8, 29, 11, 0).getTime();
      const sameDay = new Date(2026, 8, 29, 10, 42).getTime();
      const older = new Date(2026, 8, 25, 18, 44).getTime();
      for (let i = 0; i < 100; i += 1) {
        expect(formatHappierAsOfTime(sameDay, now, 'en-US')).toBe('10:42 AM');
        expect(formatHappierAsOfTime(older, now, 'en-US')).toBe('Sep 25, 6:44 PM');
      }
      expect(ctorCalls).toBe(2);
      // Verify constructor-identity invalidation when Intl.DateTimeFormat is replaced.
      const SecondCtor = function (this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
        ctorCalls += 1;
        return new RealDateTimeFormat(...args);
      } as unknown as typeof Intl.DateTimeFormat;
      SecondCtor.supportedLocalesOf = RealDateTimeFormat.supportedLocalesOf;
      vi.stubGlobal('Intl', { ...Intl, DateTimeFormat: SecondCtor });
      formatHappierAsOfTime(sameDay, now, 'en-US');
      expect(ctorCalls).toBe(3);
      // Safe fallback when Intl.DateTimeFormat is unavailable (Hermes without full Intl).
      vi.stubGlobal('Intl', {});
      expect(typeof formatHappierAsOfTime(sameDay, now, 'en-US')).toBe('string');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('caches Intl.NumberFormat in formatMinorAmount with Hermes-safe constructor identity', () => {
    const RealNumberFormat = Intl.NumberFormat;
    let ctorCalls = 0;
    const SpyNumberFormat = function (this: unknown, ...args: ConstructorParameters<typeof Intl.NumberFormat>) {
      ctorCalls += 1;
      return new RealNumberFormat(...args);
    } as unknown as typeof Intl.NumberFormat;
    SpyNumberFormat.supportedLocalesOf = RealNumberFormat.supportedLocalesOf;

    vi.stubGlobal('Intl', { ...Intl, NumberFormat: SpyNumberFormat });
    try {
      for (let i = 0; i < 100; i += 1) {
        expect(formatMinorAmount(1900, 'USD', 'en-US')).toBe('$19');
        expect(formatMinorAmount(1999, 'USD', 'en-US')).toBe('$19.99');
      }
      expect(ctorCalls).toBe(2);
      const SecondCtor = function (this: unknown, ...args: ConstructorParameters<typeof Intl.NumberFormat>) {
        ctorCalls += 1;
        return new RealNumberFormat(...args);
      } as unknown as typeof Intl.NumberFormat;
      SecondCtor.supportedLocalesOf = RealNumberFormat.supportedLocalesOf;
      vi.stubGlobal('Intl', { ...Intl, NumberFormat: SecondCtor });
      formatMinorAmount(1900, 'USD', 'en-US');
      expect(ctorCalls).toBe(3);
      vi.stubGlobal('Intl', {});
      expect(formatMinorAmount(1900, 'USD', 'en-US')).toBe('19 USD');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps OverlayFieldTriggerContext value referentially stable across unchanged LookedAfterByField renders', () => {
    const offer = { kind: 'selfHosted' as const, homeName: 'Home' };
    const machines = [{ id: 'm1', name: 'MacBook', online: true }];
    const value = { kind: 'machine' as const, machineId: 'm1' };
    const onChange = () => {};
    let renderer!: ReturnType<typeof create>;
    act(() => {
      renderer = create(
        React.createElement(LookedAfterByField, {
          offer,
          machines,
          canControlPower: true,
          value,
          onChange,
        }),
      );
    });
    act(() => {
      renderer.update(
        React.createElement(LookedAfterByField, {
          offer,
          machines,
          canControlPower: true,
          value,
          onChange,
        }),
      );
    });
    expect(observedTriggerValues.length).toBe(2);
    expect(observedTriggerValues[1]).toBe(observedTriggerValues[0]);
    void OverlayFieldTriggerContext;
    act(() => {
      renderer.unmount();
    });
  });
});
